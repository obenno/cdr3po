import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const BUILD = path.join(ROOT, "qualification", "candidate", "build-native.mjs");

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return {
    bytes: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function runFixture({ cargoStderr = "expected", rustcStderr = "expected" } = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-native-build-"));
  const source = path.join(workspace, "source");
  const output = path.join(workspace, "build");
  const harness = path.join(workspace, "rust-library-runner.rs");
  const fakePixi = path.join(workspace, "pixi");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "pixi.toml"), "[workspace]\nname='fixture'\nchannels=[]\nplatforms=['linux-64']\n");
  fs.writeFileSync(path.join(source, "pixi.lock"), "fixture lock\n");
  fs.writeFileSync(path.join(source, "Cargo.toml"), "[package]\nname='cdr3po'\nversion='0.1.0'\n");
  fs.writeFileSync(path.join(source, "Cargo.lock"), "# fixture lock\n");
  fs.writeFileSync(harness, "fn main() {}\n");
  fs.writeFileSync(
    fakePixi,
    `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
for (const name of ["CARGO_TARGET_DIR", "NODE_OPTIONS", "RUSTC_WRAPPER", "RUSTFLAGS"]) {
  if (process.env[name] !== undefined) {
    process.stderr.write("inherited qualification environment: " + name + "\\n");
    process.exit(91);
  }
}
if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") process.exit(92);
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write("pixi 0.77.1\\n");
  process.exit(0);
}
const executable = args[args.indexOf("--executable") + 1];
const executableArgs = args.slice(args.indexOf("--executable") + 2);
if (executable === "node" && executableArgs[0] === "--version") process.stdout.write("v24.22.3\\n");
else if (executable === "npm" && executableArgs[0] === "--version") process.stdout.write("11.19.1\\n");
else if (executable === "rustc" && executableArgs[0] === "--version") process.stdout.write("rustc 1.98.1 (fixture)\\n");
else if (executable === "cargo" && executableArgs[0] === "--version") process.stdout.write("cargo 1.98.1 (fixture)\\n");
else if (executable === "cargo" && executableArgs[0] === "build") {
  const mode = ${JSON.stringify(cargoStderr)};
  if (mode === "expected") {
    process.stderr.write("warning: fixture source contains an expected dead-code warning\\n");
    process.stderr.write("   --> src/lib.rs:1:1\\n");
    process.stderr.write("    |\\n");
    process.stderr.write("1 | fixture\\n");
    process.stderr.write("    | ^^^^^^^\\n");
    process.stderr.write("    |\\n");
    process.stderr.write("    = note: fixture note\\n");
    process.stderr.write("\\n");
    process.stderr.write("Finished release profile [optimized] target(s) in 0.01s\\n");
  } else if (mode === "unknown") {
    process.stderr.write("credential helper unexpectedly contacted a service\\n");
  } else if (mode === "invalid-utf8") {
    process.stderr.write(Buffer.from([0xff]));
  }
  const release = path.join(process.cwd(), "target", "release");
  fs.mkdirSync(path.join(release, "deps"), { recursive: true });
  fs.writeFileSync(path.join(release, "cdr3po"), "native fixture\\n", { mode: 0o755 });
  fs.writeFileSync(path.join(release, "libcdr3po.rlib"), "rlib fixture\\n");
} else if (executable === "rustc") {
  const mode = ${JSON.stringify(rustcStderr)};
  if (mode === "expected") process.stderr.write("warning: fixture harness contains an expected warning\\n");
  else if (mode === "unknown") process.stderr.write("linker unexpectedly contacted a service\\n");
  else if (mode === "invalid-utf8") process.stderr.write(Buffer.from([0xff]));
  const destination = executableArgs[executableArgs.indexOf("-o") + 1];
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, "harness fixture\\n", { mode: 0o755 });
} else {
  process.stderr.write("unexpected fake Pixi invocation: " + JSON.stringify(args) + "\\n");
  process.exit(2);
}
`,
    { mode: 0o755 },
  );

  const result = spawnSync(
    process.execPath,
    [
      BUILD,
      "--source-root",
      source,
      "--output-root",
      output,
      "--harness-source",
      harness,
      "--pixi-executable",
      fakePixi,
      "--expected-pixi",
      "0.77.1",
      "--expected-node",
      "24.22.3",
      "--expected-npm",
      "11.19.1",
      "--expected-rustc",
      "1.98.1",
      "--expected-cargo",
      "1.98.1",
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        CARGO_TARGET_DIR: path.join(workspace, "attacker-target"),
        NODE_OPTIONS: "--no-warnings",
        RUSTC_WRAPPER: "/definitely/missing/rustc-wrapper",
        RUSTFLAGS: "--cfg qualification_injection",
      },
    },
  );

  return { fakePixi, output, result };
}

test("builds and records exact native qualification artifacts through pinned Pixi tools", () => {
  const { fakePixi, output, result } = runFixture();

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(output, "bin", "cdr3po"), "utf8"), "native fixture\n");
  assert.equal(fs.readFileSync(path.join(output, "bin", "rust-library-runner"), "utf8"), "harness fixture\n");
  assert.equal(fs.readFileSync(path.join(output, "lib", "libcdr3po.rlib"), "utf8"), "rlib fixture\n");
  const receipt = JSON.parse(fs.readFileSync(path.join(output, "build-receipt.json"), "utf8"));
  assert.equal(receipt.schema, "cdr3po.candidate-native-build/1");
  assert.deepEqual(receipt.toolchain, {
    cargo: "1.98.1",
    node: "24.22.3",
    npm: "11.19.1",
    pixi: "0.77.1",
    rustc: "1.98.1",
  });
  assert.equal(receipt.commands.length, 2);
  const cargoDiagnostics =
    "warning: fixture source contains an expected dead-code warning\n" +
    "   --> src/lib.rs:1:1\n" +
    "    |\n" +
    "1 | fixture\n" +
    "    | ^^^^^^^\n" +
    "    |\n" +
    "    = note: fixture note\n" +
    "\n" +
    "Finished release profile [optimized] target(s) in 0.01s\n";
  assert.deepEqual(receipt.diagnostics, {
    native_release_build: {
      bytes: Buffer.byteLength(cargoDiagnostics),
      lines: 9,
      sha256: sha256(cargoDiagnostics),
    },
    rust_library_harness_build: {
      bytes: 54,
      lines: 1,
      sha256: sha256("warning: fixture harness contains an expected warning\n"),
    },
  });
  assert.deepEqual(receipt.process_environment, { LC_ALL: "C", TZ: "UTC" });
  assert.deepEqual(receipt.pixi_executable, {
    path: fs.realpathSync.native(fakePixi),
    ...measurement(fakePixi),
  });
});

for (const [label, options, message] of [
  ["native release", { cargoStderr: "unknown" }, /native release build emitted unknown diagnostic/],
  ["Rust harness", { rustcStderr: "unknown" }, /Rust library qualification harness build emitted unknown diagnostic/],
]) {
  test(`rejects unknown stderr from a successful ${label} build`, () => {
    const { output, result } = runFixture(options);

    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /unexpectedly contacted a service/);
    assert.equal(fs.existsSync(path.join(output, "build-receipt.json")), false);
  });
}

for (const [label, options] of [
  ["native release", { cargoStderr: "invalid-utf8" }],
  ["Rust harness", { rustcStderr: "invalid-utf8" }],
]) {
  test(`rejects non-UTF-8 stderr from a successful ${label} build`, () => {
    const { output, result } = runFixture(options);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /stderr contains invalid UTF-8/);
    assert.equal(fs.existsSync(path.join(output, "build-receipt.json")), false);
  });
}
