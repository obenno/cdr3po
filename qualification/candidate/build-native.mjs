#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { measureRuntimeLibraries } from "./confined-execution.mjs";
import {
  decodeUtf8,
  executableIdentity,
  QUALIFICATION_PROCESS_ENVIRONMENT,
  reexecWithQualificationEnvironment,
  runQualificationProcess,
} from "./subprocess.mjs";

const DEFAULT_VERSIONS = {
  cargo: "1.98.1",
  node: "24.22.3",
  npm: "11.19.1",
  pixi: "0.77.1",
  rustc: "1.98.1",
};

function fail(message) {
  throw new Error(message);
}

reexecWithQualificationEnvironment();

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const option = argv[index];
    const value = argv[index + 1];
    if (!option?.startsWith("--") || value === undefined || value.startsWith("--")) {
      fail(`malformed argument near ${option ?? "<end>"}`);
    }
    if (values.has(option)) fail(`duplicate argument: ${option}`);
    values.set(option, value);
  }
  const required = [
    "--harness-source",
    "--output-root",
    "--pixi-executable",
    "--source-commit",
    "--source-root",
    "--source-tree",
  ];
  for (const option of required) {
    if (!values.has(option)) fail(`missing required argument: ${option}`);
  }
  const allowed = new Set([
    ...required,
    "--expected-cargo",
    "--expected-node",
    "--expected-npm",
    "--expected-pixi",
    "--expected-rustc",
    "--tooling-root",
  ]);
  for (const option of values.keys()) {
    if (!allowed.has(option)) fail(`unknown argument: ${option}`);
  }
  return {
    expected: {
      cargo: values.get("--expected-cargo") ?? DEFAULT_VERSIONS.cargo,
      node: values.get("--expected-node") ?? DEFAULT_VERSIONS.node,
      npm: values.get("--expected-npm") ?? DEFAULT_VERSIONS.npm,
      pixi: values.get("--expected-pixi") ?? DEFAULT_VERSIONS.pixi,
      rustc: values.get("--expected-rustc") ?? DEFAULT_VERSIONS.rustc,
    },
    harnessSource: path.resolve(values.get("--harness-source")),
    outputRoot: path.resolve(values.get("--output-root")),
    pixiExecutable: path.resolve(values.get("--pixi-executable")),
    sourceCommit: values.get("--source-commit"),
    sourceRoot: path.resolve(values.get("--source-root")),
    sourceTree: values.get("--source-tree"),
    toolingRoot: path.resolve(values.get("--tooling-root") ?? values.get("--source-root")),
  };
}

function validateBuildDiagnostics(stderr, label) {
  if (stderr.length === 0) return { bytes: 0, lines: 0, sha256: sha256(stderr) };
  const lines = stderr.endsWith("\n") ? stderr.slice(0, -1).split("\n") : stderr.split("\n");
  const supported = lines.every((line) =>
    // rustc prints a literal ellipsis between separated source excerpts.
    /^(?:$|\.\.\.$|warning:|\s+= note:|\s+--> |\s+\||\s*\d+\s+\||\s+\^+|\s*Compiling |\s*Finished |\s*Fresh |\s*Checking |\s*Building |\s*Blocking waiting for file lock on )/.test(line),
  );
  if (!supported) fail(`${label} emitted unknown diagnostic`);
  return { bytes: Buffer.byteLength(stderr), lines: lines.length, sha256: sha256(stderr) };
}

function run(command, args, { cwd, expected, label, requireEmptyStderr = true, validateStderr }) {
  const result = runQualificationProcess(command, args, {
    cwd,
    expected,
    label,
    maxBuffer: 256 * 1024 * 1024,
    requireEmptyStderr,
  });
  const diagnostics =
    validateStderr === undefined
      ? undefined
      : validateStderr(decodeUtf8(result.stderr, `${label} stderr`), label);
  return { diagnostics, stdout: decodeUtf8(result.stdout, `${label} output`).trim() };
}

function pixiCommand(toolingRoot, executable, args) {
  return [
    "run",
    "--manifest-path",
    path.join(toolingRoot, "pixi.toml"),
    "--frozen",
    "--offline",
    "--no-install",
    "--no-progress",
    "--executable",
    executable,
    ...args,
  ];
}

function toolIdentities(args) {
  const environment = fs.realpathSync.native(path.join(args.toolingRoot, ".pixi", "envs", "default"));
  const executables = {
    cargo: executableIdentity(path.join(environment, "bin", "cargo")),
    node: executableIdentity(path.join(environment, "bin", "node")),
    npm_cli: executableIdentity(path.join(environment, "lib", "node_modules", "npm", "bin", "npm-cli.js")),
    rustc: executableIdentity(path.join(environment, "bin", "rustc")),
  };
  const runtimeLibraries = measureRuntimeLibraries(
    [executables.node.path],
    path.join(environment, "lib"),
    "build Node runtime",
  );
  return { executables, pixiIdentity: executableIdentity(args.pixiExecutable), runtimeLibraries };
}

function normalizeVersion(name, output) {
  const match =
    name === "pixi"
      ? output.match(/^pixi\s+(\S+)/)
      : name === "node"
        ? output.match(/^v(\S+)/)
        : name === "npm"
          ? output.match(/^(\S+)/)
          : output.match(new RegExp(`^${name}\\s+(\\S+)`));
  if (!match) fail(`could not parse ${name} version: ${output}`);
  return match[1];
}

function verifyVersion(name, output, expected) {
  const actual = normalizeVersion(name, output);
  if (actual !== expected) fail(`${name} version drift: expected ${expected}, got ${actual}`);
  return actual;
}

function ensureInputs(args) {
  for (const file of ["Cargo.lock", "Cargo.toml", "pixi.lock", "pixi.toml"]) {
    const target = path.join(args.sourceRoot, file);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) fail(`source build input is missing: ${target}`);
  }
  for (const file of ["pixi.lock", "pixi.toml"]) {
    const target = path.join(args.toolingRoot, file);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      fail(`pinned tooling input is missing: ${target}`);
    }
  }
  if (!fs.existsSync(args.harnessSource) || !fs.statSync(args.harnessSource).isFile()) {
    fail(`Rust library harness source is missing: ${args.harnessSource}`);
  }
  if (!fs.existsSync(args.pixiExecutable) || !fs.statSync(args.pixiExecutable).isFile()) {
    fail(`pinned Pixi executable is missing: ${args.pixiExecutable}`);
  }
  if (!/^[0-9a-f]{40}$/.test(args.sourceCommit) || !/^[0-9a-f]{40}$/.test(args.sourceTree)) {
    fail("source commit/tree identity is malformed");
  }
  if (fs.lstatSync(path.join(args.sourceRoot, "target"), { throwIfNoEntry: false })) {
    fail("source build requires a fresh Cargo target directory");
  }
  const outputStat = fs.lstatSync(args.outputRoot, { throwIfNoEntry: false });
  if (outputStat !== undefined) {
    if (outputStat.isSymbolicLink() || !outputStat.isDirectory() || fs.readdirSync(args.outputRoot).length > 0) {
      fail(`native build output must be an empty directory: ${args.outputRoot}`);
    }
  }
}

function locateRlib(sourceRoot) {
  const release = path.join(sourceRoot, "target", "release");
  const direct = path.join(release, "libcdr3po.rlib");
  if (fs.existsSync(direct)) return direct;
  const deps = path.join(release, "deps");
  const candidates = fs.existsSync(deps)
    ? fs.readdirSync(deps).filter((name) => /^libcdr3po(?:-[0-9a-f]+)?\.rlib$/.test(name)).sort()
    : [];
  if (candidates.length !== 1) fail(`expected one cdr3po rlib, found ${candidates.length}`);
  return path.join(deps, candidates[0]);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  ensureInputs(args);
  const identities = toolIdentities(args);
  const { executables, pixiIdentity, runtimeLibraries } = identities;
  const pixi = pixiIdentity.path;
  const toolchain = {
    pixi: verifyVersion(
      "pixi",
      run(pixi, ["--version"], { cwd: args.sourceRoot, expected: pixiIdentity, label: "Pixi version" }).stdout,
      args.expected.pixi,
    ),
  };
  for (const name of ["node", "npm", "rustc", "cargo"]) {
    const versionCommand = name === "npm"
      ? pixiCommand(args.toolingRoot, executables.node.path, [executables.npm_cli.path, "--version"])
      : pixiCommand(args.toolingRoot, executables[name].path, ["--version"]);
    toolchain[name] = verifyVersion(
      name,
      run(pixi, versionCommand, {
        cwd: args.sourceRoot,
        expected: pixiIdentity,
        label: `${name} version`,
      }).stdout,
      args.expected[name],
    );
  }

  const commands = [];
  const source = { commit: args.sourceCommit, tree: args.sourceTree };
  const cargoBuild = pixiCommand(args.toolingRoot, executables.cargo.path, [
    "build",
    "--manifest-path",
    path.join(args.sourceRoot, "Cargo.toml"),
    "--target-dir",
    path.join(args.sourceRoot, "target"),
    "--release",
    "--locked",
    "--offline",
  ]);
  const cargoResult = run(pixi, cargoBuild, {
    cwd: args.sourceRoot,
    expected: pixiIdentity,
    label: "native release build",
    requireEmptyStderr: false,
    validateStderr: validateBuildDiagnostics,
  });
  commands.push({ argv: [pixi, ...cargoBuild], cwd: args.sourceRoot });

  const wasmBuild = pixiCommand(args.toolingRoot, executables.cargo.path, [
    "build",
    "--manifest-path",
    path.join(args.sourceRoot, "Cargo.toml"),
    "--target-dir",
    path.join(args.sourceRoot, "target"),
    "--lib",
    "--target",
    "wasm32-unknown-unknown",
    "--release",
    "--locked",
    "--offline",
  ]);
  const wasmResult = run(pixi, wasmBuild, {
    cwd: args.sourceRoot,
    expected: pixiIdentity,
    label: "WASM release build",
    requireEmptyStderr: false,
    validateStderr: validateBuildDiagnostics,
  });
  commands.push({ argv: [pixi, ...wasmBuild], cwd: args.sourceRoot });

  const nativeSource = path.join(args.sourceRoot, "target", "release", "cdr3po");
  const rlibSource = locateRlib(args.sourceRoot);
  const wasmSource = path.join(
    args.sourceRoot,
    "target",
    "wasm32-unknown-unknown",
    "release",
    "cdr3po.wasm",
  );
  if (!fs.existsSync(nativeSource)) fail(`native CLI build artifact is missing: ${nativeSource}`);
  if (!fs.existsSync(wasmSource)) fail(`WASM build artifact is missing: ${wasmSource}`);
  const outputExisted = fs.lstatSync(args.outputRoot, { throwIfNoEntry: false }) !== undefined;
  try {
    fs.mkdirSync(path.join(args.outputRoot, "bin"), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(args.outputRoot, "lib"), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(args.outputRoot, "wasm"), { recursive: true, mode: 0o700 });
    const native = path.join(args.outputRoot, "bin", "cdr3po");
    const rlib = path.join(args.outputRoot, "lib", "libcdr3po.rlib");
    fs.copyFileSync(nativeSource, native);
    fs.chmodSync(native, 0o700);
    fs.copyFileSync(rlibSource, rlib);
    fs.chmodSync(rlib, 0o600);
    const wasm = path.join(args.outputRoot, "wasm", "cdr3po.wasm");
    fs.copyFileSync(wasmSource, wasm);
    fs.chmodSync(wasm, 0o600);

    const harness = path.join(args.outputRoot, "bin", "rust-library-runner");
    const rustcArgs = [
      "--edition=2021",
      args.harnessSource,
      "-O",
      "-L",
      `dependency=${path.join(args.sourceRoot, "target", "release", "deps")}`,
      "--extern",
      `cdr3po=${rlibSource}`,
      "-o",
      harness,
    ];
    const harnessBuild = pixiCommand(args.toolingRoot, executables.rustc.path, rustcArgs);
    const harnessResult = run(pixi, harnessBuild, {
      cwd: args.sourceRoot,
      expected: pixiIdentity,
      label: "Rust library qualification harness build",
      requireEmptyStderr: false,
      validateStderr: validateBuildDiagnostics,
    });
    commands.push({ argv: [pixi, ...harnessBuild], cwd: args.sourceRoot });
    fs.chmodSync(harness, 0o700);

    if (!isDeepStrictEqual(toolIdentities(args), identities)) {
      fail("build executable identity changed during the build");
    }
    const receipt = {
      artifacts: {
        native_cli: measurement(native),
        rust_library_harness: measurement(harness),
        rust_library_rlib: measurement(rlib),
        wasm: measurement(wasm),
      },
      commands,
      diagnostics: {
        native_release_build: cargoResult.diagnostics,
        rust_library_harness_build: harnessResult.diagnostics,
        wasm_release_build: wasmResult.diagnostics,
      },
      executables,
      inputs: {
        cargo_lock: measurement(path.join(args.sourceRoot, "Cargo.lock")),
        cargo_manifest: measurement(path.join(args.sourceRoot, "Cargo.toml")),
        harness_source: measurement(args.harnessSource),
        pixi_lock: measurement(path.join(args.sourceRoot, "pixi.lock")),
        pixi_manifest: measurement(path.join(args.sourceRoot, "pixi.toml")),
        tooling_pixi_lock: measurement(path.join(args.toolingRoot, "pixi.lock")),
        tooling_pixi_manifest: measurement(path.join(args.toolingRoot, "pixi.toml")),
      },
      pixi_executable: pixiIdentity,
      process_environment: QUALIFICATION_PROCESS_ENVIRONMENT,
      runtime_libraries: runtimeLibraries,
      schema: "cdr3po.candidate-native-build/1",
      source,
      toolchain,
    };
    fs.writeFileSync(
      path.join(args.outputRoot, "build-receipt.json"),
      `${JSON.stringify(canonical(receipt), null, 2)}\n`,
      { mode: 0o600 },
    );
  } catch (error) {
    if (outputExisted) {
      for (const entry of fs.readdirSync(args.outputRoot)) {
        fs.rmSync(path.join(args.outputRoot, entry), { force: true, recursive: true });
      }
    } else {
      fs.rmSync(args.outputRoot, { force: true, recursive: true });
    }
    throw error;
  }
  process.stdout.write("built exact native and WASM qualification artifacts\n");
}

try {
  main();
} catch (error) {
  process.stderr.write(`candidate native build failed: ${error.message}\n`);
  process.exitCode = 1;
}
