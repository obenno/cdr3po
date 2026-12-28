import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import zlib from "node:zlib";

import { annotationEnvelopeFor, annotationRecordMutants, runtimeValidationFor } from "./support/annotation_record_mutants.mjs";
import { runConfinedQualification } from "../qualification/candidate/confined-execution.mjs";
import { readCandidateTarFiles } from "../qualification/candidate/pack-tar.mjs";
import { spawnQualificationProcess } from "../qualification/candidate/subprocess.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const NATIVE_CLI_RUNNER = path.join(
  ROOT,
  "qualification",
  "candidate",
  "run-native-cli.mjs",
);
const PACKAGE_RUNNER = path.join(ROOT, "qualification", "candidate", "run-package.mjs");
const RUST_LIBRARY_RUNNER = path.join(
  ROOT,
  "qualification",
  "candidate",
  "run-rust-library.mjs",
);
const INJECTED_ENVIRONMENT = {
  NODE_OPTIONS: "--no-warnings",
  RUSTFLAGS: "--cfg qualification_injection",
  SHOULD_NOT_LEAK: "qualification-environment-sentinel",
};

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return {
    bytes: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

function writeCanonicalJson(file, value) {
  fs.writeFileSync(
    file,
    `${JSON.stringify(sortKeys(value), null, 2)}\n`,
  );
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(value[key])]),
    );
  }
  return value;
}

function fixtureStageSource(workspace) {
  return {
    commit: "1".repeat(40),
    repository: workspace,
    tree: "2".repeat(40),
    untrackedFiles: 0,
    workingTreeClean: true,
  };
}

test("native CLI qualification runner executes every row through the public process seam", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-native-cli-runner-"));
  const corpus = path.join(workspace, "manifest.json");
  const manifest = path.join(workspace, "reference-manifest.json");
  const humanPack = path.join(workspace, "human.fa.gz");
  const mousePack = path.join(workspace, "mouse.fa.gz");
  const invocations = path.join(workspace, "invocations.jsonl");
  const fakeCli = path.join(workspace, "fake-cli.mjs");
  const rows = [
    { id: "human-row", locus: "IGH", organism: "human", sequence: "ACGT" },
    { id: "mouse-row", locus: "IGK", organism: "mouse", sequence: "TGCA" },
  ];
  fs.writeFileSync(corpus, JSON.stringify({ rows }));
  fs.writeFileSync(manifest, "{}\n");
  fs.writeFileSync(humanPack, "human\n");
  fs.writeFileSync(mousePack, "mouse\n");
  fs.writeFileSync(
    fakeCli,
    `#!${process.execPath}
import fs from "node:fs";
const args = process.argv.slice(2);
for (const name of ["NODE_OPTIONS", "RUSTFLAGS", "SHOULD_NOT_LEAK"]) {
  if (process.env[name] !== undefined) process.exit(91);
}
if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") process.exit(92);
fs.appendFileSync(${JSON.stringify(invocations)}, JSON.stringify(args) + "\\n");
const sequence = args.at(-1);
const record = {
  provenance: { schema: "cdr3po.annotation-provenance/2" },
  result: { airr: { sequence }, warnings: [] },
  schema: "cdr3po.annotation/3"
};
process.stdout.write(JSON.stringify(record) + "\\n");
`,
    { mode: 0o755 },
  );

  const result = spawnSync(
    process.execPath,
    [
      NATIVE_CLI_RUNNER,
      "--binary",
      fakeCli,
      "--corpus-manifest",
      corpus,
      "--human-pack",
      humanPack,
      "--manifest",
      manifest,
      "--mouse-pack",
      mousePack,
    ],
    { encoding: "utf8", env: { ...process.env, ...INJECTED_ENVIRONMENT } },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(output.schema, "cdr3po.qualification-surface-run/1");
  assert.equal(output.surface, "native-cli");
  assert.deepEqual(output.records.map(({ id }) => id), ["human-row", "mouse-row"]);
  assert.deepEqual(output.warnings, []);
  assert.deepEqual(output.lifecycle, {
    completed: true,
    disposed: true,
    failures: [],
    initialized: true,
    unsettled: 0,
  });

  const calls = fs
    .readFileSync(invocations, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(calls, [
    [
      "--record",
      "--profile",
      "human-bcr",
      "--reference-pack",
      humanPack,
      "--manifest",
      manifest,
      "ACGT",
    ],
    [
      "--record",
      "--profile",
      "mouse-bcr",
      "--reference-pack",
      mousePack,
      "--manifest",
      manifest,
      "TGCA",
    ],
  ]);
});

test("native CLI qualification does not follow a symbolic-link executable", (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-native-executable-"));
  t.after(() => fs.rmSync(workspace, { force: true, recursive: true }));
  const corpus = path.join(workspace, "corpus.json");
  const alias = path.join(workspace, "cli-alias");
  const executable = path.join(workspace, "cli");
  const marker = path.join(workspace, "invoked");
  fs.writeFileSync(corpus, JSON.stringify({ rows: [{ id: "row", locus: "IGH", organism: "human", sequence: "ACGT" }] }));
  fs.writeFileSync(executable, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'invoked');\n`, { mode: 0o700 });
  fs.symlinkSync(executable, alias);

  const result = spawnSync(process.execPath, [
    NATIVE_CLI_RUNNER, "--binary", alias, "--corpus-manifest", corpus,
    "--human-pack", corpus, "--manifest", corpus, "--mouse-pack", corpus,
  ], { encoding: "utf8" });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /ELOOP/u);
  assert.equal(fs.existsSync(marker), false);
});

test("production surface launch traces private executables without recording query arguments", (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-confined-surface-"));
  t.after(() => fs.rmSync(workspace, { force: true, recursive: true }));
  const node = fs.realpathSync(process.execPath);
  const script = path.join(workspace, "synthetic-runner.mjs");
  const subprocess = path.join(ROOT, "qualification/candidate/subprocess.mjs");
  const controlledFiles = path.join(ROOT, "qualification/controlled-files.mjs");
  const program = fs.realpathSync("/usr/bin/true");
  const sentinel = "synthetic-controlled-query-sentinel";
  const tracePrefix = path.join(workspace, "trace");
  fs.writeFileSync(script, `import { spawnSync } from 'node:child_process';
import { reexecWithQualificationEnvironment } from ${JSON.stringify(subprocess)};
reexecWithQualificationEnvironment();
const result = spawnSync(process.argv[2], [process.argv[3]]);
if (result.status !== 0) process.exit(1);
process.stdout.write(JSON.stringify({ runner: process.execPath, invoked: process.argv[2], env: process.env }));`);

  const result = runConfinedQualification({
    node: { path: node, ...measurement(node) },
    native: { path: program, ...measurement(program), executions: 1 },
    args: [script, program, sentinel],
    inputs: [script, subprocess, controlledFiles].map((file) => ({ path: file, ...measurement(file) })),
    tracePrefix,
    label: "synthetic surface",
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });

  assert.deepEqual(JSON.parse(result.stdout), {
    runner: "/run/cdr3po-pinned/qualification/bin/node",
    invoked: "/run/cdr3po-pinned/qualification/bin/native",
    env: { LC_ALL: "C", TZ: "UTC" },
  });
  assert.equal(result.audit.runtimeExecCount, 3);
  assert.deepEqual(result.audit.violations, []);
  const traces = fs.readdirSync(workspace).filter((name) => name.startsWith("trace."));
  assert.ok(traces.length >= 2);
  for (const file of traces) assert.ok(!fs.readFileSync(path.join(workspace, file)).includes(sentinel));
});

test("Rust library qualification runner sends the complete corpus through one retained process", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-rust-library-runner-"));
  const corpus = path.join(workspace, "manifest.json");
  const manifest = path.join(workspace, "reference-manifest.json");
  const humanPack = path.join(workspace, "human.fa.gz");
  const mousePack = path.join(workspace, "mouse.fa.gz");
  const captured = path.join(workspace, "captured.json");
  const fakeRunner = path.join(workspace, "fake-rust-library.mjs");
  const rows = [
    { id: "human-row", locus: "IGH", organism: "human", sequence: "ACGT" },
    { id: "mouse-row", locus: "IGK", organism: "mouse", sequence: "TGCA" },
  ];
  fs.writeFileSync(corpus, JSON.stringify({ rows }));
  fs.writeFileSync(manifest, "{}\n");
  fs.writeFileSync(humanPack, "human\n");
  fs.writeFileSync(mousePack, "mouse\n");
  fs.writeFileSync(
    fakeRunner,
    `#!${process.execPath}
import fs from "node:fs";
for (const name of ["NODE_OPTIONS", "RUSTFLAGS", "SHOULD_NOT_LEAK"]) {
  if (process.env[name] !== undefined) process.exit(91);
}
if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") process.exit(92);
let input = "";
for await (const chunk of process.stdin) input += chunk;
fs.writeFileSync(${JSON.stringify(captured)}, JSON.stringify({ args: process.argv.slice(2), input }));
for (const line of input.trimEnd().split("\\n")) {
  const [id, organism, locus, sequence] = line.split("\\t");
  process.stdout.write("\\x1e" + JSON.stringify({
    id,
    record: {
      provenance: { schema: "cdr3po.annotation-provenance/2", organism, locus },
      result: { airr: { sequence }, warnings: [] },
      schema: "cdr3po.annotation/3"
    }
  }, null, 2) + "\\n");
}
`,
    { mode: 0o755 },
  );

  const result = spawnSync(
    process.execPath,
    [
      RUST_LIBRARY_RUNNER,
      "--binary",
      fakeRunner,
      "--corpus-manifest",
      corpus,
      "--human-pack",
      humanPack,
      "--manifest",
      manifest,
      "--mouse-pack",
      mousePack,
    ],
    { encoding: "utf8", env: { ...process.env, ...INJECTED_ENVIRONMENT } },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(output.surface, "rust-library");
  assert.deepEqual(output.records.map(({ id }) => id), ["human-row", "mouse-row"]);
  const capture = JSON.parse(fs.readFileSync(captured, "utf8"));
  assert.deepEqual(capture.args, [
    "--human-pack",
    humanPack,
    "--manifest",
    manifest,
    "--mouse-pack",
    mousePack,
  ]);
  assert.equal(capture.input, "human-row\thuman\tIGH\tACGT\nmouse-row\tmouse\tIGK\tTGCA\n");
});

test("native CLI qualification runner redacts child stderr that could contain a controlled query", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-native-cli-redaction-"));
  const corpus = path.join(workspace, "manifest.json");
  const manifest = path.join(workspace, "reference-manifest.json");
  const humanPack = path.join(workspace, "human.fa.gz");
  const mousePack = path.join(workspace, "mouse.fa.gz");
  const fakeCli = path.join(workspace, "fake-cli.mjs");
  const sentinel = "ACGTRYSWKMBDHVNCONTROLLEDSENTINEL";
  fs.writeFileSync(corpus, JSON.stringify({ rows: [{ id: "controlled-row", locus: "IGH", organism: "human", sequence: sentinel }] }));
  fs.writeFileSync(manifest, "{}\n");
  fs.writeFileSync(humanPack, "human\n");
  fs.writeFileSync(mousePack, "mouse\n");
  fs.writeFileSync(
    fakeCli,
    `#!${process.execPath}
process.stderr.write(process.argv.at(-1) + "\\n");
process.exit(7);
`,
    { mode: 0o755 },
  );

  const result = spawnSync(
    process.execPath,
    [
      NATIVE_CLI_RUNNER,
      "--binary",
      fakeCli,
      "--corpus-manifest",
      corpus,
      "--human-pack",
      humanPack,
      "--manifest",
      manifest,
      "--mouse-pack",
      mousePack,
    ],
    { encoding: "utf8", env: { ...process.env, ...INJECTED_ENVIRONMENT } },
  );

  assert.equal(result.status, 1);
  assert.equal(result.stderr.includes(sentinel), false);
  assert.match(result.stderr, /native CLI for controlled-row exited 7/);
});

test("Rust library qualification runner redacts child stderr and stdin payloads", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-rust-library-redaction-"));
  const corpus = path.join(workspace, "manifest.json");
  const manifest = path.join(workspace, "reference-manifest.json");
  const humanPack = path.join(workspace, "human.fa.gz");
  const mousePack = path.join(workspace, "mouse.fa.gz");
  const fakeRunner = path.join(workspace, "fake-rust-library.mjs");
  const sentinel = "ACGTRYSWKMBDHVNCONTROLLEDSENTINEL";
  fs.writeFileSync(corpus, JSON.stringify({ rows: [{ id: "controlled-row", locus: "IGH", organism: "human", sequence: sentinel }] }));
  fs.writeFileSync(manifest, "{}\n");
  fs.writeFileSync(humanPack, "human\n");
  fs.writeFileSync(mousePack, "mouse\n");
  fs.writeFileSync(
    fakeRunner,
    `#!${process.execPath}
let input = "";
for await (const chunk of process.stdin) input += chunk;
process.stderr.write(input);
process.exit(8);
`,
    { mode: 0o755 },
  );

  const result = spawnSync(
    process.execPath,
    [
      RUST_LIBRARY_RUNNER,
      "--binary",
      fakeRunner,
      "--corpus-manifest",
      corpus,
      "--human-pack",
      humanPack,
      "--manifest",
      manifest,
      "--mouse-pack",
      mousePack,
    ],
    { encoding: "utf8", env: { ...process.env, ...INJECTED_ENVIRONMENT } },
  );

  assert.equal(result.status, 1);
  assert.equal(result.stderr.includes(sentinel), false);
  assert.match(result.stderr, /Rust library runner exited 8/);
});

for (const surface of ["direct-annotator", "worker-annotator"]) {
  test(`${surface} qualification runner verifies installed bytes and disposes profile runtimes`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-${surface}-runner-`));
    const corpus = path.join(workspace, "manifest.json");
    const packageRoot = path.join(workspace, "package");
    const dist = path.join(packageRoot, "npm", "dist");
    const references = path.join(packageRoot, "references");
    const stageReceipt = path.join(workspace, "stage-receipt.json");
    fs.mkdirSync(dist, { recursive: true });
    fs.mkdirSync(references, { recursive: true });
    const rows = [
      { id: "human-row", locus: "IGH", organism: "human", sequence: "ACGT" },
      { id: "mouse-row", locus: "IGK", organism: "mouse", sequence: "TGCA" },
    ];
    fs.writeFileSync(corpus, JSON.stringify({ rows }));
    fs.writeFileSync(path.join(references, "human-bcr@1.fa.gz"), "human\n");
    fs.writeFileSync(path.join(references, "mouse-bcr@1.fa.gz"), "mouse\n");
    fs.writeFileSync(path.join(references, "manifest.json"), "{}\n");
    const moduleSource = `
export async function ${surface === "direct-annotator" ? "createDirectAnnotator" : "createWorkerAnnotator"}(options) {
  let disposed = false;
  return {
    ${surface === "direct-annotator" ? "" : "async "}annotate(request) {
      if (disposed) throw Object.assign(new Error("disposed"), { code: "ANNOTATOR_DISPOSED" });
      return {
        provenance: {
          schema: "cdr3po.annotation-provenance/2",
          compatibilityProfile: { id: options.reference.profile, revision: 5 },
        },
        result: { airr: { sequence: request.sequence }, warnings: [] },
        schema: "cdr3po.annotation/3"
      };
    },
    dispose() { disposed = true; }
  };
}
`;
    const modulePath = path.join(
      dist,
      surface === "direct-annotator" ? "direct.js" : "worker.js",
    );
    fs.writeFileSync(modulePath, moduleSource);
    const files = [
      "npm/dist/" + path.basename(modulePath),
      "references/human-bcr@1.fa.gz",
      "references/manifest.json",
      "references/mouse-bcr@1.fa.gz",
    ].map((relativePath) => ({ path: relativePath, ...measurement(path.join(packageRoot, relativePath)) }));
    writeCanonicalJson(stageReceipt, {
      files,
      package: {
        name: "@axonflux/cdr3po-wasm",
        publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
        researchOnly: true,
        version: "0.1.0",
      },
      paths: files.map(({ path: relativePath }) => relativePath),
      schema: "cdr3po.controlled-package-stage/1",
      source: fixtureStageSource(workspace),
      stagingPaths: [],
    });

    const result = spawnSync(
      process.execPath,
      [
        PACKAGE_RUNNER,
        "--corpus-manifest",
        corpus,
        "--package-root",
        packageRoot,
        "--stage-receipt",
        stageReceipt,
        "--surface",
        surface,
      ],
      { encoding: "utf8" },
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = JSON.parse(result.stdout);
    assert.equal(output.surface, surface);
    assert.deepEqual(output.records.map(({ id }) => id), ["human-row", "mouse-row"]);
    assert.deepEqual(
      output.records.map(({ record: { provenance } }) => provenance.compatibilityProfile.id),
      ["human-bcr", "mouse-bcr"],
    );
    assert.equal(
      output.records.every(({ record: { provenance } }) => !("organism" in provenance) && !("locus" in provenance)),
      true,
    );
    assert.deepEqual(output.lifecycle, {
      completed: true,
      disposed: true,
      failures: [],
      initialized: true,
      unsettled: 0,
    });
  });

  test(`${surface} qualification runner rejects an annotator that remains usable after disposal`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-${surface}-leak-`));
    const corpus = path.join(workspace, "manifest.json");
    const packageRoot = path.join(workspace, "package");
    const dist = path.join(packageRoot, "npm", "dist");
    const references = path.join(packageRoot, "references");
    const stageReceipt = path.join(workspace, "stage-receipt.json");
    fs.mkdirSync(dist, { recursive: true });
    fs.mkdirSync(references, { recursive: true });
    fs.writeFileSync(
      corpus,
      JSON.stringify({ rows: [{ id: "human-row", locus: "IGH", organism: "human", sequence: "ACGT" }] }),
    );
    fs.writeFileSync(path.join(references, "human-bcr@1.fa.gz"), "human\n");
    fs.writeFileSync(path.join(references, "manifest.json"), "{}\n");
    const modulePath = path.join(
      dist,
      surface === "direct-annotator" ? "direct.js" : "worker.js",
    );
    fs.writeFileSync(
      modulePath,
      `export async function ${surface === "direct-annotator" ? "createDirectAnnotator" : "createWorkerAnnotator"}() {
  return {
    ${surface === "direct-annotator" ? "" : "async "}annotate(request) {
      return { provenance: {}, result: { airr: { sequence: request.sequence }, warnings: [] }, schema: "cdr3po.annotation/3" };
    },
    dispose() {}
  };
}\n`,
    );
    const files = [
      `npm/dist/${path.basename(modulePath)}`,
      "references/human-bcr@1.fa.gz",
      "references/manifest.json",
    ].map((relativePath) => ({ path: relativePath, ...measurement(path.join(packageRoot, relativePath)) }));
    writeCanonicalJson(stageReceipt, {
      files,
      package: {
        name: "@axonflux/cdr3po-wasm",
        publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
        researchOnly: true,
        version: "0.1.0",
      },
      paths: files.map(({ path: relativePath }) => relativePath),
      schema: "cdr3po.controlled-package-stage/1",
      source: fixtureStageSource(workspace),
      stagingPaths: [],
    });

    const result = spawnSync(
      process.execPath,
      [
        PACKAGE_RUNNER,
        "--corpus-manifest",
        corpus,
        "--package-root",
        packageRoot,
        "--stage-receipt",
        stageReceipt,
        "--surface",
        surface,
      ],
      { encoding: "utf8" },
    );

    assert.equal(result.status, 1);
    assert.equal(result.stderr, "package qualification runner failed\n");
  });

  test(`${surface} qualification runner redacts sequence-bearing package exceptions`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-${surface}-redaction-`));
    const corpus = path.join(workspace, "manifest.json");
    const packageRoot = path.join(workspace, "package");
    const dist = path.join(packageRoot, "npm", "dist");
    const references = path.join(packageRoot, "references");
    const stageReceipt = path.join(workspace, "stage-receipt.json");
    const sentinel = "ACGTRYSWKMBDHVNACGTRYSWKMBDHVN-controlled-sentinel";
    fs.mkdirSync(dist, { recursive: true });
    fs.mkdirSync(references, { recursive: true });
    fs.writeFileSync(
      corpus,
      JSON.stringify({ rows: [{ id: "human-row", locus: "IGH", organism: "human", sequence: sentinel }] }),
    );
    fs.writeFileSync(path.join(references, "human-bcr@1.fa.gz"), "human\n");
    fs.writeFileSync(path.join(references, "manifest.json"), "{}\n");
    const modulePath = path.join(
      dist,
      surface === "direct-annotator" ? "direct.js" : "worker.js",
    );
    fs.writeFileSync(
      modulePath,
      `export async function ${surface === "direct-annotator" ? "createDirectAnnotator" : "createWorkerAnnotator"}() {
  return {
    ${surface === "direct-annotator" ? "" : "async "}annotate(request) {
      throw new Error("controlled request: " + request.sequence);
    },
    dispose() {}
  };
}\n`,
    );
    const files = [
      `npm/dist/${path.basename(modulePath)}`,
      "references/human-bcr@1.fa.gz",
      "references/manifest.json",
    ].map((relativePath) => ({ path: relativePath, ...measurement(path.join(packageRoot, relativePath)) }));
    writeCanonicalJson(stageReceipt, {
      files,
      package: {
        name: "@axonflux/cdr3po-wasm",
        publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
        researchOnly: true,
        version: "1.0.0",
      },
      paths: files.map(({ path: relativePath }) => relativePath),
      schema: "cdr3po.controlled-package-stage/1",
      source: fixtureStageSource(workspace),
      stagingPaths: [],
    });

    const result = spawnSync(
      process.execPath,
      [
        PACKAGE_RUNNER,
        "--corpus-manifest", corpus,
        "--package-root", packageRoot,
        "--stage-receipt", stageReceipt,
        "--surface", surface,
      ],
      { encoding: "utf8" },
    );

    assert.equal(result.status, 1);
    assert.equal(result.stderr, "package qualification runner failed\n");
    assert.equal(result.stderr.includes(sentinel), false);
  });
}

test("package qualification distinguishes the packed inventory from staging-only helpers", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-staging-helper-runner-"));
  const corpus = path.join(workspace, "manifest.json");
  const packageRoot = path.join(workspace, "package");
  const dist = path.join(packageRoot, "npm", "dist");
  const references = path.join(packageRoot, "references");
  const scripts = path.join(packageRoot, "scripts");
  const stageReceipt = path.join(workspace, "stage-receipt.json");
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(references, { recursive: true });
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(
    corpus,
    JSON.stringify({ rows: [{ id: "human-row", locus: "IGH", organism: "human", sequence: "ACGT" }] }),
  );
  fs.writeFileSync(path.join(references, "human-bcr@1.fa.gz"), "human\n");
  fs.writeFileSync(path.join(references, "manifest.json"), "{}\n");
  fs.writeFileSync(
    path.join(dist, "direct.js"),
    `export async function createDirectAnnotator(options) {
  let disposed = false;
  return {
    annotate(request) {
      if (disposed) throw Object.assign(new Error("disposed"), { code: "ANNOTATOR_DISPOSED" });
      return {
        provenance: { schema: "cdr3po.annotation-provenance/2" },
        result: { airr: { sequence: request.sequence }, warnings: [] },
        schema: "cdr3po.annotation/3"
      };
    },
    dispose() { disposed = true; }
  };
}\n`,
  );
  const stagingHelper = path.join(scripts, "check-package-inventory.mjs");
  fs.writeFileSync(stagingHelper, "export const staged = true;\n");
  const packedPaths = [
    "npm/dist/direct.js",
    "references/human-bcr@1.fa.gz",
    "references/manifest.json",
  ];
  const stagingPaths = ["scripts/check-package-inventory.mjs"];
  const files = [...packedPaths, ...stagingPaths].map((relativePath) => ({
    path: relativePath,
    ...measurement(path.join(packageRoot, relativePath)),
  }));
  writeCanonicalJson(stageReceipt, {
    files,
    package: {
      name: "@axonflux/cdr3po-wasm",
      publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
      researchOnly: true,
      version: "1.0.0",
    },
    paths: packedPaths,
    schema: "cdr3po.controlled-package-stage/1",
    source: fixtureStageSource(workspace),
    stagingPaths,
  });
  const command = () =>
    spawnSync(
      process.execPath,
      [
        PACKAGE_RUNNER,
        "--corpus-manifest",
        corpus,
        "--package-root",
        packageRoot,
        "--stage-receipt",
        stageReceipt,
        "--surface",
        "direct-annotator",
      ],
      { encoding: "utf8" },
    );

  try {
    const stagedInput = command();
    assert.equal(stagedInput.status, 1, "a stage is not a sealed tarball extraction");
    assert.equal(stagedInput.stderr, "package qualification runner failed\n");

    fs.unlinkSync(stagingHelper);
    fs.rmdirSync(scripts);
    const accepted = command();
    assert.equal(accepted.status, 0, accepted.stderr);

    fs.writeFileSync(path.join(packageRoot, "undeclared.txt"), "unexpected\n");
    const undeclaredFile = command();
    assert.equal(undeclaredFile.status, 1);
    assert.equal(undeclaredFile.stderr, "package qualification runner failed\n");
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});

function workerMutationFixture(t, { rejectInWorker = false } = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-worker-mutation-runner-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const packageRoot = path.join(workspace, "package");
  const dist = path.join(packageRoot, "npm", "dist");
  const corpus = path.join(workspace, "corpus.json");
  const stageReceipt = path.join(workspace, "stage-receipt.json");
  const mutationReference = path.join(ROOT, "tests", "fixtures", "trust4_port_toy.fa");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(corpus, JSON.stringify({
    rows: [{ id: "synthetic", locus: "IGH", organism: "human", sequence: "ATGC" }],
  }));

  const original = annotationEnvelopeFor({});
  original.record.result.vCall.id = "synthetic-worker-origin";
  const protocolFailure = {
    code: "WORKER_PROTOCOL_ERROR",
    operation: "worker.protocol",
    details: { path: "record.schema", category: "value" },
  };
  const modules = {
    "worker-runtime.js": `
import assert from "node:assert/strict";
import { isMainThread } from "node:worker_threads";
assert.equal(isMainThread, false);
await WebAssembly.instantiate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
addEventListener("message", ({ data }) => {
  const schema = "cdr3po.worker/1";
  if (data.type === "initialize") {
    postMessage({ schema, type: "initialized", validation: "synthetic-worker-ready" });
  } else {
    assert.equal(data.type, "annotate");
    postMessage({ schema, id: data.id, ${rejectInWorker
      ? `type: "error", error: ${JSON.stringify(protocolFailure)}`
      : `type: "result", ...${JSON.stringify(original)}`} });
  }
});`,
    "worker.js": `
import assert from "node:assert/strict";
const schema = "cdr3po.worker/1";
export async function createWorkerAnnotator() {
  // A caller-side WASM instance must not be instrumented as a retained runtime.
  await WebAssembly.instantiate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
  const worker = new Worker(new URL("./worker-runtime.js", import.meta.url), { type: "module" });
  const exchange = (message) => new Promise((resolve) => {
    function receive({ data }) {
      worker.removeEventListener("message", receive);
      resolve(data);
    }
    worker.addEventListener("message", receive);
    worker.postMessage({ schema, ...message });
  });
  assert.deepEqual(await exchange({ type: "initialize" }), {
    schema, type: "initialized", validation: "synthetic-worker-ready",
  });
  let terminal;
  let disposed = false;
  function reject(details) {
    terminal = Object.assign(new Error("worker returned an invalid Annotation Record"), details);
    worker.terminate();
    throw terminal;
  }
  return {
    async annotate(request) {
      if (disposed) throw Object.assign(new Error("disposed"), { code: "ANNOTATOR_DISPOSED" });
      if (terminal) throw terminal;
      const result = await exchange({ type: "annotate", id: 1, request });
      assert.equal(result.schema, schema);
      assert.equal(result.id, 1);
      if (result.type === "error") reject(result.error);
      assert.equal(result.type, "result");
      const { record, binding } = ${JSON.stringify(original)};
      assert.deepEqual(result.binding, binding);
      assert.deepEqual({ ...result.record, schema: record.schema }, record);
      if (result.record.schema === "cdr3po.annotation/2") {
        reject(${JSON.stringify(protocolFailure)});
      }
      return result.record;
    },
    dispose() { disposed = true; worker.terminate(); },
  };
}`,
  };
  const files = Object.entries(modules).map(([name, source]) => {
    const relativePath = `npm/dist/${name}`;
    const file = path.join(packageRoot, relativePath);
    fs.writeFileSync(file, source);
    return { path: relativePath, ...measurement(file) };
  });
  writeCanonicalJson(stageReceipt, {
    files,
    paths: files.map((file) => file.path),
    schema: "cdr3po.controlled-package-stage/1",
    source: fixtureStageSource(workspace),
    stagingPaths: [],
  });
  return (mutationCase) => spawnSync(process.execPath, [
    PACKAGE_RUNNER,
    "--corpus-manifest", corpus,
    "--package-root", packageRoot,
    "--stage-receipt", stageReceipt,
    "--surface", "worker-annotator",
    ...(mutationCase === undefined ? [] : [
      "--mutation-case", mutationCase,
      "--mutation-reference", mutationReference,
    ]),
  ], { encoding: "utf8", timeout: 5000 });
}

test("shared mutations omit retired scope fields and change their input", () => {
  const mutants = annotationRecordMutants();
  assert.equal(new Set(mutants.map(({ name }) => name)).size, 146);
  for (const mutant of mutants) {
    const envelope = annotationEnvelopeFor(mutant);
    const { record, binding } = envelope;
    const validation = runtimeValidationFor(mutant);
    assert.equal(validation.schema, "cdr3po.runtime-validation/4");
    for (const key of ["organism", "locus", "qualification", "scope"]) {
      assert.ok(!Object.hasOwn(validation, key));
      assert.ok(!Object.hasOwn(record.provenance, key));
    }
    assert.ok(!Object.hasOwn(binding, "scope"));
    assert.deepEqual(record.provenance, { ...validation, schema: "cdr3po.annotation-provenance/2" });
    assert.deepEqual(binding.provenance, record.provenance);
    const baseline = structuredClone(envelope);
    mutant.mutate(envelope);
    assert.notDeepEqual(envelope, baseline, mutant.name);
  }
});

test("sealed Worker mutation runs on a genuine result at the caller seam", (t) => {
  const run = workerMutationFixture(t);
  const baseline = run();
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.equal(baseline.stderr, "");
  assert.equal(JSON.parse(baseline.stdout).records[0].record.schema, "cdr3po.annotation/3");

  const mutated = run("record wrong schema");
  assert.equal(mutated.status, 0, mutated.stderr);
  assert.equal(mutated.stderr, "");
  assert.deepEqual(JSON.parse(mutated.stdout), {
    case: "record wrong schema",
    future_code: "WORKER_PROTOCOL_ERROR",
    injection_count: 1,
    injection_seam: "worker-caller-result",
    rejected: true,
    rejection_code: "WORKER_PROTOCOL_ERROR",
    schema: "cdr3po.adapter-mutation-execution/1",
    surface: "worker-annotator",
    survived: false,
  });
});

test("sealed Worker mutation cannot count a matching rejection from inside the Worker", (t) => {
  const run = workerMutationFixture(t, { rejectInWorker: true });
  const result = run("record wrong schema");
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "package qualification runner failed\n");
});

function buildTarHeader(name, size, { type = "0", magic = "ustar\0", version = "00", checksumOverride, sizeRaw } = {}) {
  const header = Buffer.alloc(512);
  header.write(name, 0, Math.min(name.length, 100), "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  if (sizeRaw !== undefined) {
    header.write(sizeRaw, 124, Math.min(sizeRaw.length, 12), "ascii");
  } else {
    header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  }
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write(magic, 257, 6, "ascii");
  header.write(version, 263, 2, "ascii");
  const checksum = checksumOverride ?? header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(7, "0")}\0`, 148, 8, "ascii");
  return header;
}

function tarBlockEntry(name, content = Buffer.alloc(0), options = {}) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const header = buildTarHeader(name, options.declaredSize ?? bytes.length, options);
  const pad = (512 - (bytes.length % 512)) % 512;
  return Buffer.concat([header, bytes, Buffer.alloc(pad)]);
}

test("pack-tar enforces checksums, ustar magic, framing, directory safety, and collision rules", () => {
  const valid = Buffer.concat([
    tarBlockEntry("package/", Buffer.alloc(0), { type: "5" }),
    tarBlockEntry("package/dir/", Buffer.alloc(0), { type: "5" }),
    tarBlockEntry("package/dir/file.txt", "ok\n"),
    Buffer.alloc(1024),
  ]);
  const parsed = readCandidateTarFiles(zlib.gzipSync(valid));
  assert.deepEqual([...parsed.keys()], ["dir/file.txt"]);

  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/a.txt", "x", { checksumOverride: 1 }), Buffer.alloc(1024)]))),
    /header checksum mismatch/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/a.txt", "x", { magic: "badmg\0" }), Buffer.alloc(1024)]))),
    /unsupported tar magic/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/a.txt/", "x", { type: "0" }), Buffer.alloc(1024)]))),
    /regular file path ends with slash/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/dir/", "hidden", { type: "5", declaredSize: 6 }), Buffer.alloc(1024)]))),
    /directory entry must be empty/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/../escape/", Buffer.alloc(0), { type: "5" }), Buffer.alloc(1024)]))),
    /path is unsafe/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([
      tarBlockEntry("package/dup/", Buffer.alloc(0), { type: "5" }),
      tarBlockEntry("package/dup", "x"),
      Buffer.alloc(1024),
    ]))),
    /collides with directory/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([
      tarBlockEntry("package/dup", "x"),
      tarBlockEntry("package/dup/", Buffer.alloc(0), { type: "5" }),
      Buffer.alloc(1024),
    ]))),
    /collides with file/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/a.txt", "x", { sizeRaw: "\t0000000001\0" }), Buffer.alloc(1024)]))),
    /invalid size field/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/a.txt", "x"), Buffer.alloc(512)]))),
    /end marker is incomplete/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/a.txt", "x"), Buffer.alloc(512), tarBlockEntry("package/hidden.txt", "evil"), Buffer.alloc(1024)]))),
    /trailing data/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([tarBlockEntry("package/a.txt", "x"), Buffer.alloc(1024), Buffer.from("x")]))),
    /trailing data/,
  );
});

test("confined qualification fd-pins shared libraries and rejects runtime library digest drift", (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-confined-libs-"));
  t.after(() => fs.rmSync(workspace, { force: true, recursive: true }));
  const node = fs.realpathSync(process.execPath);
  const script = path.join(workspace, "probe.mjs");
  const subprocess = path.join(ROOT, "qualification/candidate/subprocess.mjs");
  const controlledFiles = path.join(ROOT, "qualification/controlled-files.mjs");
  fs.writeFileSync(script, `import { reexecWithQualificationEnvironment } from ${JSON.stringify(subprocess)};
reexecWithQualificationEnvironment();
process.stdout.write("ok\\n");`);
  const inputs = [script, subprocess, controlledFiles].map((file) => ({ path: file, ...measurement(file) }));

  const first = runConfinedQualification({
    node: { path: node, ...measurement(node) },
    args: [script],
    inputs,
    tracePrefix: path.join(workspace, "trace-a"),
    label: "library pin check",
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  assert.equal(first.stdout.toString("utf8"), "ok\n");
  assert.ok(Array.isArray(first.runtimeLibraries));
  const libDir = path.join(path.dirname(path.dirname(node)), "lib");
  const isPinnedPixiNode = node.includes("/.pixi/envs/") || fs.existsSync(libDir) && fs.readdirSync(libDir).some((name) => name.startsWith("libnode.so."));
  if (isPinnedPixiNode) {
    assert.ok(first.runtimeLibraries.length > 0, "pinned Pixi Node must report runtime shared libraries");
  }
  const names = first.runtimeLibraries.map((lib) => lib.name);
  assert.deepEqual(names, [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)));
  if (first.runtimeLibraries.length > 0) {
    assert.ok(first.runtimeLibraries.some((lib) => lib.name.startsWith("libnode.so.")));
    const exact = runConfinedQualification({
      node: { path: node, ...measurement(node) },
      args: [script],
      inputs,
      runtimeLibraries: first.runtimeLibraries,
      tracePrefix: path.join(workspace, "trace-exact"),
      label: "library exact check",
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
    assert.deepEqual(exact.runtimeLibraries, first.runtimeLibraries);
    const tampered = first.runtimeLibraries.map((lib, index) =>
      index === 0 ? { ...lib, sha256: "0".repeat(64) } : lib,
    );
    assert.throws(
      () => runConfinedQualification({
        node: { path: node, ...measurement(node) },
        args: [script],
        inputs,
        runtimeLibraries: tampered,
        tracePrefix: path.join(workspace, "trace-b"),
        label: "library drift check",
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      }),
      /shared library identity drift/,
    );
    assert.throws(
      () => runConfinedQualification({
        node: { path: node, ...measurement(node) },
        args: [script],
        inputs,
        runtimeLibraries: [...first.runtimeLibraries, first.runtimeLibraries[0]],
        tracePrefix: path.join(workspace, "trace-dup"),
        label: "library duplicate check",
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      }),
      /duplicate expected shared library/,
    );
    assert.throws(
      () => runConfinedQualification({
        node: { path: node, ...measurement(node) },
        args: [script],
        inputs,
        runtimeLibraries: first.runtimeLibraries.map((lib, index) =>
          index === 0 ? { ...lib, path: "/nonexistent/libfake.so.1" } : lib,
        ),
        tracePrefix: path.join(workspace, "trace-path"),
        label: "library path drift check",
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      }),
      /shared library path drift/,
    );
  }
  assert.throws(
    () => runConfinedQualification({
      node: { path: node, ...measurement(node) },
      args: [script],
      inputs,
      runtimeLibraries: [...first.runtimeLibraries, { name: "libextra.so.1", bytes: 1, sha256: "0".repeat(64) }],
      tracePrefix: path.join(workspace, "trace-extra"),
      label: "library extra check",
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    }),
    /shared library set drift/,
  );
});

test("subprocess hardening validates stdio, normalizes pinned path checks, and rejects execArgv flags", () => {
  const truePath = fs.realpathSync("/usr/bin/true");
  assert.throws(
    () => spawnQualificationProcess(truePath, [], { stdio: "pipe" }),
    /stdio must be an array/,
  );
  assert.throws(
    () => spawnQualificationProcess(truePath, [], { stdio: ["ignore", "pipe"] }),
    /stdio must be an array/,
  );
  const extraStdio = spawnQualificationProcess(truePath, [], {
    stdio: ["ignore", "pipe", "pipe", "ignore"],
  });
  assert.equal(extraStdio.status, 0);
  // With path.resolve normalization, this does NOT match the private mount prefix
  // and therefore executes via fd-pinned /proc/self/fd/3 instead of failing ENOENT.
  const traversal = spawnQualificationProcess(
    `/run/cdr3po-pinned/qualification/bin/../../../../${truePath.replace(/^\/+/, "")}`,
    [],
  );
  assert.equal(traversal.error, undefined);
  assert.equal(traversal.status, 0);

  const reexecWithFlag = spawnSync(
    process.execPath,
    ["--no-warnings", NATIVE_CLI_RUNNER],
    { encoding: "utf8", env: { LC_ALL: "C", TZ: "UTC" } },
  );
  assert.equal(reexecWithFlag.status, 1);
  assert.match(reexecWithFlag.stderr, /forbids Node runtime flags in execArgv/);
});
