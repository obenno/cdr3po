import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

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
const value = (name) => args[args.indexOf(name) + 1];
const sequence = args.at(-1);
const profile = value("--profile");
const locus = value("--locus");
const record = {
  provenance: { profile, locus },
  result: { airr: { sequence }, warnings: [] },
  schema: "cdr3po.annotation/2"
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
      "--organism",
      "human",
      "--locus",
      "IGH",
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
      "--organism",
      "mouse",
      "--locus",
      "IGK",
      "TGCA",
    ],
  ]);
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
      provenance: { organism, locus },
      result: { airr: { sequence }, warnings: [] },
      schema: "cdr3po.annotation/2"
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
        provenance: { profile: options.reference.profile, scope: request.scope },
        result: { airr: { sequence: request.sequence }, warnings: [] },
        schema: "cdr3po.annotation/2"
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
        name: "@obenno/cdr3po",
        publicationStatus: "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
        researchOnly: true,
        version: "0.1.0",
      },
      paths: files.map(({ path: relativePath }) => relativePath),
      schema: "cdr3po.controlled-package-stage/1",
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
      output.records.map(({ record }) => record.provenance.profile),
      ["human-bcr", "mouse-bcr"],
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
      return { provenance: {}, result: { airr: { sequence: request.sequence }, warnings: [] }, schema: "cdr3po.annotation/2" };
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
        name: "@obenno/cdr3po",
        publicationStatus: "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
        researchOnly: true,
        version: "0.1.0",
      },
      paths: files.map(({ path: relativePath }) => relativePath),
      schema: "cdr3po.controlled-package-stage/1",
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
    assert.match(result.stderr, /remained usable after disposal/);
  });
}
