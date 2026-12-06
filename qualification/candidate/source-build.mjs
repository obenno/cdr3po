import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { decodeUtf8, QUALIFICATION_PROCESS_ENVIRONMENT } from "./subprocess.mjs";
import { openRegularFilePath, readBoundedFileDescriptor } from "../controlled-files.mjs";

export const PACKED_WASM_PATH = "npm/dist/cdr3po.wasm";
export const BUILD_RECEIPT_NAME = "build-receipt.json";
export const BUILD_ARTIFACTS = Object.freeze({
  native: { file: "bin/cdr3po", receiptKey: "native_cli", role: "native-cli", surface: "native-cli" },
  rlib: { file: "lib/libcdr3po.rlib", receiptKey: "rust_library_rlib", role: "rust-library-rlib", surface: "rust-library" },
  rust_harness: { file: "bin/rust-library-runner", receiptKey: "rust_library_harness", role: "rust-library-runner", surface: "rust-library" },
  wasm: { file: "wasm/cdr3po.wasm", receiptKey: "wasm", role: "rebuilt-wasm", surface: "direct-annotator" },
});

const BUILD_SCHEMA = "cdr3po.candidate-native-build/1";
const HARNESS_SOURCE = "qualification/candidate/rust-library-runner.rs";
const ARCHIVED_INPUTS = Object.freeze({
  cargo_lock: "Cargo.lock",
  cargo_manifest: "Cargo.toml",
  harness_source: HARNESS_SOURCE,
  pixi_lock: "pixi.lock",
  pixi_manifest: "pixi.toml",
});
const BUILD_TOOLS = Object.freeze({
  cargo: "bin/cargo",
  node: "bin/node",
  npm_cli: "lib/node_modules/npm/bin/npm-cli.js",
  rustc: "bin/rustc",
});

function measurement(bytes) {
  return { bytes: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
}

function measuredFields(identity) {
  return { bytes: identity?.bytes, sha256: identity?.sha256 };
}

function assertMeasurement(value, label) {
  assert.ok(Number.isSafeInteger(value?.bytes) && value.bytes >= 0 && /^[0-9a-f]{64}$/u.test(value.sha256), `${label} is malformed`);
}

function assertAbsolutePath(value, label) {
  assert.ok(typeof value === "string" && path.isAbsolute(value) && path.normalize(value) === value, `${label} is malformed`);
}

const MAX_EVIDENCE_BYTES = 64 * 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 128 * 1024 * 1024;
const MAX_SHARED_LIBRARY_BYTES = 256 * 1024 * 1024;
const SHARED_LIBRARY_NAME = /^lib.*\.so(?:\.|$)/u;

function readRegularFile(file, limit = MAX_EVIDENCE_BYTES) {
  const fd = openRegularFilePath(file);
  try {
    return readBoundedFileDescriptor(fd, limit, "source build evidence");
  } finally {
    fs.closeSync(fd);
  }
}

export function attestBuildReceipt(file, source, artifacts, buildContext) {
  const bytes = readRegularFile(file);
  let receipt;
  try {
    receipt = JSON.parse(decodeUtf8(bytes, "source build receipt"));
  } catch {
    throw new Error("source build receipt must be valid UTF-8 JSON");
  }
  assert.equal(receipt?.schema, BUILD_SCHEMA, "source build receipt schema drift");
  assert.deepEqual(receipt.source, { commit: source.commit, tree: source.tree }, "source build receipt commit/tree drift");
  const expected = Object.fromEntries(Object.entries(BUILD_ARTIFACTS).map(([name, { receiptKey }]) => [
    receiptKey, measuredFields(artifacts[name]),
  ]));
  assert.deepEqual(receipt.artifacts, expected, "source build receipt artifact identity drift");
  if (buildContext) verifyBuildProvenance(receipt, buildContext);
  return { path: file, ...measurement(bytes) };
}

function verifyBuildProvenance(
  receipt,
  { toolchain, toolchainExact, runtimeLibraries, toolingRoot, preparedRoot, archivedRoot, buildRoot, approvePath },
) {
  assert.deepEqual(receipt.process_environment, QUALIFICATION_PROCESS_ENVIRONMENT, "source build receipt environment drift");
  assert.equal(receipt.commands?.length, 3, "source build receipt command count drift");
  const [native, wasm, harness] = receipt.commands;
  const sourceRoot = native?.cwd;
  assertAbsolutePath(sourceRoot, "source build receipt source directory");
  if (preparedRoot) {
    const stagingRoot = path.dirname(sourceRoot);
    assert.equal(path.dirname(stagingRoot), path.dirname(preparedRoot), "source build receipt staging parent drift");
    assert.ok(path.basename(stagingRoot).startsWith(`.${path.basename(preparedRoot)}.staging-`), "source build receipt staging name drift");
    assert.equal(path.basename(sourceRoot), "source", "source build receipt archive location drift");
  } else {
    assert.equal(sourceRoot, archivedRoot, "source build receipt source directory drift");
  }
  const toolingManifest = native.argv?.[3];
  assertAbsolutePath(toolingManifest, "source build receipt tooling manifest");
  assert.equal(path.basename(toolingManifest), "pixi.toml", "source build receipt tooling manifest drift");
  if (toolingRoot !== undefined || preparedRoot !== undefined) {
    assertAbsolutePath(toolingRoot, "source build provenance tooling root");
    assert.equal(
      toolingManifest,
      path.join(path.resolve(toolingRoot), "pixi.toml"),
      "source build receipt tooling manifest root drift",
    );
  }
  const toolingDir = path.dirname(toolingManifest);
  const toolingEnvironment = path.join(toolingDir, ".pixi/envs/default");
  for (const [name, relative] of Object.entries(BUILD_TOOLS)) {
    const executable = receipt.executables?.[name];
    assertMeasurement(executable, `source build receipt ${name} identity`);
    const pinnedPath = fs.realpathSync.native(path.join(toolingEnvironment, relative));
    assert.equal(executable.path, pinnedPath, `source build receipt ${name} path drift`);
    assert.deepEqual(
      measurement(readRegularFile(pinnedPath, MAX_EXECUTABLE_BYTES)),
      measuredFields(executable),
      `source build receipt ${name} digest drift against disk`,
    );
  }
  assert.ok(
    toolchainExact && typeof toolchainExact === "object" && !Array.isArray(toolchainExact),
    "source build provenance requires toolchain_exact",
  );
  for (const [receiptKey, exactKey] of [["node", "node"], ["npm_cli", "npmCli"]]) {
    const expectedTool = toolchainExact[exactKey];
    assertMeasurement(expectedTool, `toolchain_exact ${exactKey}`);
    assert.deepEqual(
      measuredFields(receipt.executables[receiptKey]),
      measuredFields(expectedTool),
      `source build receipt ${receiptKey} digest drift against toolchain_exact`,
    );
    if (typeof expectedTool.path === "string") {
      assert.equal(
        receipt.executables[receiptKey].path,
        expectedTool.path,
        `source build receipt ${receiptKey} path drift against toolchain_exact`,
      );
    }
  }
  const pixi = receipt.pixi_executable;
  assertMeasurement(pixi, "source build receipt Pixi identity");
  assertAbsolutePath(pixi.path, "source build receipt Pixi path");
  assert.deepEqual(
    measurement(readRegularFile(pixi.path, MAX_EXECUTABLE_BYTES)),
    measuredFields(pixi),
    "source build receipt Pixi digest drift against disk",
  );
  if (runtimeLibraries !== undefined || preparedRoot !== undefined || receipt.runtime_libraries !== undefined) {
    if (runtimeLibraries !== undefined || preparedRoot !== undefined) {
      assert.ok(Array.isArray(runtimeLibraries), "source build provenance requires runtime_libraries");
    }
    assert.ok(Array.isArray(receipt.runtime_libraries), "source build receipt runtime_libraries must be an array");
    const seenLibraries = new Set();
    for (const entry of receipt.runtime_libraries) {
      assert.ok(entry && typeof entry === "object" && !Array.isArray(entry), "source build receipt runtime library entry is malformed");
      assert.deepEqual(Object.keys(entry).sort(), ["bytes", "name", "path", "sha256"], "source build receipt runtime library fields drift");
      assert.ok(
        typeof entry.name === "string" && entry.name === path.basename(entry.name) && SHARED_LIBRARY_NAME.test(entry.name),
        `source build receipt runtime library name is malformed: ${entry.name}`,
      );
      assert.ok(!seenLibraries.has(entry.name), `source build receipt duplicate runtime library: ${entry.name}`);
      seenLibraries.add(entry.name);
      assertAbsolutePath(entry.path, `source build receipt runtime library path ${entry.name}`);
      assertMeasurement(entry, `source build receipt runtime library ${entry.name}`);
      assert.deepEqual(
        measurement(readRegularFile(entry.path, MAX_SHARED_LIBRARY_BYTES)),
        measuredFields(entry),
        `source build receipt runtime library digest drift against disk: ${entry.name}`,
      );
    }
    if (runtimeLibraries !== undefined || preparedRoot !== undefined) {
      assert.deepEqual(receipt.runtime_libraries, runtimeLibraries, "source build receipt runtime_libraries drift");
    }
  }
  for (const name of ["cargo", "node", "npm", "pixi", "rustc"]) {
    const declared = toolchain?.[name];
    const version = typeof declared === "string"
      ? declared.replace(new RegExp(`^(?:${name}\\s+|v(?=\\d))`, "u"), "").split(/\s+/u)[0]
      : "";
    assert.match(version, /^\d+\.\d+\.\d+$/u, `source build receipt expected ${name} version is malformed`);
    assert.equal(receipt.toolchain?.[name], version, `source build receipt ${name} version drift`);
  }
  const pixiRun = [
    pixi.path, "run", "--manifest-path", toolingManifest,
    "--frozen", "--offline", "--no-install", "--no-progress", "--executable",
  ];
  const cargoBuild = [
    ...pixiRun, receipt.executables.cargo.path, "build", "--manifest-path", path.join(sourceRoot, "Cargo.toml"),
    "--target-dir", path.join(sourceRoot, "target"),
  ];
  const release = ["--release", "--locked", "--offline"];
  assert.deepEqual(native, { cwd: sourceRoot, argv: [...cargoBuild, ...release] }, "source build receipt native command drift");
  assert.deepEqual(wasm, {
    cwd: sourceRoot,
    argv: [...cargoBuild, "--lib", "--target", "wasm32-unknown-unknown", ...release],
  }, "source build receipt WASM command drift");
  const nativeTarget = path.join(sourceRoot, "target/release");
  const rlib = harness?.argv?.[16];
  assert.ok(
    rlib === `cdr3po=${path.join(nativeTarget, "libcdr3po.rlib")}` ||
    (typeof rlib === "string" && path.dirname(rlib.slice("cdr3po=".length)) === path.join(nativeTarget, "deps") &&
      /^cdr3po=\/.*\/libcdr3po(?:-[0-9a-f]+)?\.rlib$/u.test(rlib)),
    "source build receipt harness library operand drift",
  );
  assert.deepEqual(harness, {
    cwd: sourceRoot,
    argv: [
      ...pixiRun, receipt.executables.rustc.path, "--edition=2021", path.join(sourceRoot, HARNESS_SOURCE),
      "-O", "-L", `dependency=${path.join(nativeTarget, "deps")}`, "--extern", rlib, "-o",
      path.join(buildRoot ?? path.join(path.dirname(sourceRoot), "build"), BUILD_ARTIFACTS.rust_harness.file),
    ],
  }, "source build receipt harness command drift");
  for (const [name, relative] of Object.entries(ARCHIVED_INPUTS)) {
    const file = path.join(archivedRoot, relative);
    approvePath?.(file);
    assert.deepEqual(receipt.inputs?.[name], measurement(readRegularFile(file)), `source build receipt archived ${name} drift`);
  }
  for (const [name, file] of [
    ["tooling_pixi_lock", path.join(toolingDir, "pixi.lock")],
    ["tooling_pixi_manifest", toolingManifest],
  ]) {
    assertMeasurement(receipt.inputs?.[name], `source build receipt ${name}`);
    assert.deepEqual(
      receipt.inputs[name],
      measurement(readRegularFile(file)),
      `source build receipt ${name} drift`,
    );
  }
  for (const name of ["native_release_build", "rust_library_harness_build", "wasm_release_build"]) {
    const diagnostic = receipt.diagnostics?.[name];
    assertMeasurement(diagnostic, `source build receipt ${name} diagnostics`);
    assert.ok(Number.isSafeInteger(diagnostic.lines) && diagnostic.lines >= 0 && diagnostic.lines <= diagnostic.bytes,
      `source build receipt ${name} diagnostic line count is malformed`);
  }
}

export function verifyPreparedSourceBuild(contract, preparation, preparationPath, packedWasm, { approvePath } = {}) {
  const preparedRoot = path.dirname(preparationPath);
  const buildRoot = path.join(preparedRoot, "build");
  const receiptPath = path.join(buildRoot, BUILD_RECEIPT_NAME);
  approvePath?.(receiptPath);
  assert.deepEqual(preparation.build_receipt, contract.build_receipt, "source build receipt contract binding drift");
  assert.equal(preparation.build_receipt?.path, receiptPath, "source build receipt path drift");
  const artifacts = preparation.build;
  assert.deepEqual(Object.keys(artifacts ?? {}).sort(), Object.keys(BUILD_ARTIFACTS).sort(), "preparation receipt build artifact set drift");
  for (const [name, { file, role, surface }] of Object.entries(BUILD_ARTIFACTS)) {
    const expected = path.join(buildRoot, file);
    approvePath?.(expected);
    assert.equal(artifacts[name]?.path, expected, `preparation receipt build ${name} path drift`);
    const inputs = contract.surfaces[surface]?.inputs?.filter((input) => input.role === role) ?? [];
    assert.deepEqual(inputs, [{ ...artifacts[name], role }], `preparation receipt build ${name} surface binding drift`);
    assert.deepEqual(measurement(readRegularFile(expected)), measuredFields(artifacts[name]), `preparation receipt build ${name} bytes drift`);
  }
  const receipt = attestBuildReceipt(receiptPath, contract.source, artifacts, contract.fixture === true ? undefined : {
    approvePath,
    archivedRoot: path.join(preparedRoot, "source"),
    preparedRoot,
    runtimeLibraries: contract.runtime_libraries,
    toolchain: contract.toolchain,
    toolchainExact: contract.toolchain_exact,
    toolingRoot: contract.source_reconciliation?.repository_root,
  });
  assert.deepEqual(receipt, preparation.build_receipt, "source build receipt identity drift");
  assert.deepEqual(measuredFields(artifacts.wasm), packedWasm, "packed WASM does not match the exact candidate-source WASM build");
  assert.deepEqual(measuredFields(preparation.package.wasm), packedWasm, "preparation package WASM does not match the candidate archive");
  for (const surface of ["direct-annotator", "worker-annotator"]) {
    const role = `installed:${PACKED_WASM_PATH}`;
    const inputs = contract.surfaces[surface]?.inputs?.filter((input) => input.role === role) ?? [];
    assert.deepEqual(inputs, [{ ...preparation.package.wasm, role }], `${surface} packed WASM binding drift`);
  }
  return receipt;
}
