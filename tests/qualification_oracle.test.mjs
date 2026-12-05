import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const ORACLE = path.join(ROOT, "qualification", "oracle", "replay.mjs");
const CONTRACT = path.join(ROOT, "qualification", "oracle", "contract.json");
const REGRESSION_IDENTITY = path.join(ROOT, "qualification", "oracle", "regression-evidence-identity.json");

const AIRR_COLUMNS = [
  "sequence_id",
  "sequence",
  "rev_comp",
  "v_call",
  "d_call",
  "j_call",
  "c_call",
  "v_cigar",
  "d_cigar",
  "j_cigar",
  "c_cigar",
  "sequence_alignment",
  "germline_alignment",
  "cdr1",
  "cdr2",
  "junction",
  "junction_aa",
  "productive",
  "v_identity",
  "j_identity",
  "complete_vdj",
];

const COMPARATOR_FIELDS = AIRR_COLUMNS.slice(1);
const TIMESTAMP = "[Tue Nov 24 05:24:39 2026] ";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function canonicalJson(value) {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function writeCanonicalJson(file, value) {
  fs.writeFileSync(file, canonicalJson(value));
}

function writeFasta(file, id, sequence) {
  fs.writeFileSync(file, `>${id}\n${sequence}\n`);
}

function defaultAirrRow(id, sequence) {
  return {
    sequence_id: id,
    sequence,
    rev_comp: "F",
    v_call: "IGHV-fixture*01",
    d_call: "",
    j_call: "IGHJ-fixture*01",
    c_call: "IGHC-fixture*01",
    v_cigar: `${sequence.length}M`,
    d_cigar: "",
    j_cigar: `${sequence.length}M`,
    c_cigar: `${sequence.length}M`,
    sequence_alignment: sequence,
    germline_alignment: sequence,
    cdr1: "ACG",
    cdr2: "CGT",
    junction: "ACGTAC",
    junction_aa: "TY",
    productive: "T",
    v_identity: "100.00",
    j_identity: "99.50",
    complete_vdj: "T",
  };
}

function serializeAirr(row, { crlf = false, extraRows = [] } = {}) {
  const separator = crlf ? "\r\n" : "\n";
  const rows = [row, ...extraRows].map((entry) =>
    AIRR_COLUMNS.map((column) => entry[column]).join("\t"),
  );
  return `${AIRR_COLUMNS.join("\t")}${separator}${rows.join(separator)}${separator}`;
}

function writeFakeAnnotator(file) {
  fs.writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
function value(flag) {
  const index = args.indexOf(flag);
  if (index === -1 || args[index + 1] === undefined) {
    process.stderr.write("missing-flag:" + flag + "\\n");
    process.exit(91);
  }
  return args[index + 1];
}
for (const flag of ["--fasta", "--noImpute"]) {
  if (!args.includes(flag)) {
    process.stderr.write("missing-flag:" + flag + "\\n");
    process.exit(92);
  }
}
if (value("--outputFormat") !== "1" || value("-t") !== "1") {
  process.stderr.write("wrong-invocation\\n");
  process.exit(93);
}
if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") {
  process.stderr.write("wrong-environment\\n");
  process.exit(94);
}
const reference = path.basename(value("-f"));
const fasta = fs.readFileSync(value("-a"), "utf8").trimEnd().split(/\\r?\\n/);
const id = fasta[0].slice(1);
const sequence = fasta.slice(1).join("");
const row = ${JSON.stringify(defaultAirrRow("__ID__", "__SEQUENCE__"))};
row.sequence_id = id;
row.sequence = sequence;
row.v_cigar = sequence.length + "M";
row.j_cigar = sequence.length + "M";
row.c_cigar = sequence.length + "M";
row.sequence_alignment = sequence;
row.germline_alignment = sequence;
if (reference.startsWith("mouse")) {
  row.d_call = "IGHD-fixture*01";
  row.d_cigar = "3M";
  row.j_call = "";
  row.j_cigar = "";
  row.j_identity = "";
  row.v_identity = "001.2300";
  row.complete_vdj = "F";
}
const columns = ${JSON.stringify(AIRR_COLUMNS)};
process.stdout.write(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n");
if (reference.startsWith("mouse")) {
  process.stderr.write("${TIMESTAMP}WARNING: fixture mouse reference warning.\\n");
}
process.stderr.write("${TIMESTAMP}Start to annotate assemblies.\\n");
process.stderr.write("${TIMESTAMP}Finish annotation.\\n");
`,
    { mode: 0o755 },
  );
}

function fixtureContract(workspace, { executable, references, corpus, warningLines } = {}) {
  const contract = JSON.parse(fs.readFileSync(CONTRACT, "utf8"));
  contract.fixture = true;
  contract.oracle.commit = "fixture-commit";
  contract.oracle.executable = measurement(executable);
  contract.oracle.environment = {
    dependencies: [],
    host: {
      architecture: process.arch,
      kernel_release: os.release(),
      libc: "fixture-libc",
      os_release_sha256: "0".repeat(64),
      platform: process.platform,
    },
    lock: { bytes: 0, sha256: "0".repeat(64) },
    manifest: { bytes: 0, sha256: "0".repeat(64) },
    package: {
      build: "fixture-build",
      bytes: fs.statSync(executable).size,
      receipt: { bytes: 0, sha256: "0".repeat(64) },
      sha256: sha256(fs.readFileSync(executable)),
      version: "fixture-version",
    },
  };
  contract.oracle.source = {
    archive: { bytes: 0, sha256: "0".repeat(64) },
    build: {
      compiler: "fixture",
      flags: ["fixture"],
      hash_input: { bytes: 0, sha256: "0".repeat(64) },
      inputs: [],
      metadata: { bytes: 0, sha256: "0".repeat(64) },
      recipe: { bytes: 0, sha256: "0".repeat(64) },
    },
    package_recipe_archive_sha256: "0".repeat(64),
    tag: "fixture-tag",
  };
  contract.corpus = {
    files: Object.fromEntries(
      ["human-igh.fa", "mouse-igh.fa"].map((name) => [
        name,
        measurement(path.join(corpus, name)),
      ]),
    ),
    id: "qualification-natural-v1-fixture",
    identity: {
      ...measurement(path.join(corpus, "identity.json")),
      path: path.join(corpus, "identity.json"),
    },
    manifest: measurement(path.join(corpus, "manifest.json")),
    records: 2,
    strata: { "human-IGH": 1, "mouse-IGH": 1 },
  };
  contract.references = {
    "human-bcr@1": {
      ...measurement(references.human),
      organism: "human",
      path: "human.fa",
      records: 1,
    },
    "mouse-bcr@1": {
      ...measurement(references.mouse),
      organism: "mouse",
      path: "mouse.fa",
      records: 1,
    },
  };
  contract.stderr_policy.allowlists = {
    "human-bcr@1": warningLines.human,
    "mouse-bcr@1": warningLines.mouse,
  };
  contract.replay = {
    runtime: {
      executable: measurement(fs.realpathSync(process.execPath)),
      version: process.version,
    },
    source: {
      ...measurement(ORACLE),
      path: "qualification/oracle/replay.mjs",
    },
  };
  contract.storage = {
    approved_evidence_roots: [workspace],
    policy: "fixture-controlled-root",
  };
  return contract;
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function buildFixture(workspace) {
  const corpus = path.join(workspace, "corpus");
  const references = path.join(workspace, "references");
  fs.mkdirSync(corpus, { recursive: true });
  fs.mkdirSync(references, { recursive: true });

  const rows = [
    {
      id: "natural-v1-human-igh-001",
      locus: "IGH",
      organism: "human",
      sequence: "ACGTACGTACGT",
    },
    {
      id: "natural-v1-mouse-igh-001",
      locus: "IGH",
      organism: "mouse",
      sequence: "TGCATGCATGCA",
    },
  ];
  for (const row of rows) {
    writeFasta(
      path.join(corpus, `${row.organism}-igh.fa`),
      row.id,
      row.sequence,
    );
  }
  writeCanonicalJson(path.join(corpus, "manifest.json"), {
    corpus_id: "qualification-natural-v1-fixture",
    rows: rows.map((row) => ({
      ...row,
      sequence_digest: sha256(row.sequence),
    })),
    schema: "cdr3po.qualification-corpus/1",
    summary: {
      records: 2,
      strata: { "human-IGH": 1, "mouse-IGH": 1 },
    },
  });
  writeCanonicalJson(path.join(corpus, "identity.json"), {
    corpus_id: "qualification-natural-v1-fixture",
    files: Object.fromEntries(
      ["human-igh.fa", "manifest.json", "mouse-igh.fa"].map((name) => [
        name,
        measurement(path.join(corpus, name)),
      ]),
    ),
    records: 2,
    schema: "cdr3po.qualification-corpus-identity/1",
    strata: { "human-IGH": 1, "mouse-IGH": 1 },
  });

  const human = path.join(references, "human.fa");
  const mouse = path.join(references, "mouse.fa");
  writeFasta(human, "IGHV-fixture*01", "ACGTACGT");
  writeFasta(mouse, "IGHV-fixture*01", "TGCATGCA");

  const executable = path.join(workspace, "annotator-fixture.cjs");
  writeFakeAnnotator(executable);
  const contractPath = path.join(workspace, "contract.json");
  writeCanonicalJson(
    contractPath,
    fixtureContract(workspace, {
      corpus,
      executable,
      references: { human, mouse },
      warningLines: {
        human: [],
        mouse: ["WARNING: fixture mouse reference warning."],
      },
    }),
  );
  return { contractPath, corpus, executable, references: { human, mouse }, rows };
}

function runOracle({ contract, corpusRoot, evidenceRoot, executable, references }) {
  return spawnSync(
    process.execPath,
    [
      ORACLE,
      "--contract",
      contract,
      "--corpus-root",
      corpusRoot,
      "--executable",
      executable,
      "--human-reference",
      references.human,
      "--mouse-reference",
      references.mouse,
      "--evidence-root",
      evidenceRoot,
    ],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
}

function rewriteExecutableContract(fixture) {
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.oracle.executable = measurement(fixture.executable);
  contract.oracle.environment.package.bytes = contract.oracle.executable.bytes;
  contract.oracle.environment.package.sha256 = contract.oracle.executable.sha256;
  writeCanonicalJson(fixture.contractPath, contract);
}

test("pins the production oracle contract and frozen 20-field mapping", () => {
  const contract = JSON.parse(fs.readFileSync(CONTRACT, "utf8"));

  assert.equal(contract.schema, "cdr3po.trust4-oracle-contract/1");
  assert.equal(contract.oracle.version, "v1.1.10");
  assert.equal(
    contract.oracle.commit,
    "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
  );
  assert.deepEqual(contract.comparator.fields, COMPARATOR_FIELDS);
  assert.deepEqual(contract.comparator.numeric_fields, ["v_identity", "j_identity"]);
  assert.deepEqual(contract.invocation.environment, { LC_ALL: "C", TZ: "UTC" });
  assert.equal(
    contract.oracle.environment.project_root,
    "/data/tmp/opencode/cdr3po-trust4-pixi-inspect",
  );
  assert.deepEqual(contract.invocation.arguments, [
    "-f",
    "{reference}",
    "-a",
    "{query}",
    "--fasta",
    "--noImpute",
    "--outputFormat",
    "1",
    "-t",
    "1",
    "-o",
    "{output_prefix}",
  ]);
  assert.equal(contract.corpus.id, "qualification-natural-v1");
  assert.equal(contract.corpus.records, 300);
  assert.equal(contract.references["human-bcr@1"].sha256.length, 64);
  assert.equal(contract.references["mouse-bcr@1"].sha256.length, 64);
  assert.match(contract.replay.runtime.version, /^v24\./);
  assert.equal(contract.replay.runtime.executable.sha256.length, 64);
  assert.deepEqual(contract.replay.source, {
    ...measurement(ORACLE),
    path: "qualification/oracle/replay.mjs",
  });
  const regressionIdentity = JSON.parse(fs.readFileSync(REGRESSION_IDENTITY, "utf8"));
  const historicalContractBytes = Buffer.from(
    `${JSON.stringify(canonical({
      ...contract,
      replay: { ...contract.replay, source: regressionIdentity.frozen_replay_source },
    }), null, 2)}\n`,
  );
  assert.deepEqual(
    { bytes: historicalContractBytes.length, sha256: sha256(historicalContractBytes) },
    regressionIdentity.contract,
  );
  assert.equal(contract.limitations.trust4_oracle_parity_established, false);
  assert.equal(contract.limitations.publication_authorized, false);
});

test("rejects non-controlled evidence roots and accepts an explicitly approved root", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-root-"));
  const fixture = buildFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  const approvedRoot = path.join(workspace, "approved-controlled");
  fs.mkdirSync(approvedRoot);
  contract.storage.approved_evidence_roots = [approvedRoot];
  writeCanonicalJson(fixture.contractPath, contract);

  const rejected = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "outside", "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /evidence root is outside approved controlled roots/);

  const accepted = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(approvedRoot, "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });
  assert.equal(accepted.status, 0, accepted.stderr);
});

test("rejects symbolic-link escapes from an approved evidence root", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-link-"));
  const fixture = buildFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  const approvedRoot = path.join(workspace, "approved-controlled");
  const outsideRoot = path.join(workspace, "outside");
  fs.mkdirSync(approvedRoot);
  fs.mkdirSync(outsideRoot);
  fs.symlinkSync(outsideRoot, path.join(approvedRoot, "escape"), "dir");
  contract.storage.approved_evidence_roots = [approvedRoot];
  writeCanonicalJson(fixture.contractPath, contract);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(approvedRoot, "escape", "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symbolic-link component|escapes its approved/);
  assert.equal(fs.existsSync(path.join(outsideRoot, "evidence")), false);
});

test("rejects invocation argument pairing drift", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-args-"));
  const fixture = buildFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.invocation.arguments = [
    "-f",
    "{reference}",
    "-a",
    "{query}",
    "--fasta",
    "--noImpute",
    "--outputFormat",
    "8",
    "-t",
    "1",
    "-o",
    "{output_prefix}",
  ];
  writeCanonicalJson(fixture.contractPath, contract);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /oracle contract invocation argument drift/);
});

test("runs the oracle with only the pinned environment", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-env-"));
  const fixture = buildFixture(workspace);
  const script = fs.readFileSync(fixture.executable, "utf8");
  fs.writeFileSync(
    fixture.executable,
    script.replace(
      'if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") {',
      'if (process.env.SHOULD_NOT_REACH_ORACLE !== undefined) { process.stderr.write("inherited-environment\\n"); process.exit(95); }\nif (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") {',
    ),
    { mode: 0o755 },
  );
  rewriteExecutableContract(fixture);

  const result = spawnSync(
    process.execPath,
    [
      ORACLE,
      "--contract",
      fixture.contractPath,
      "--corpus-root",
      fixture.corpus,
      "--executable",
      fixture.executable,
      "--human-reference",
      fixture.references.human,
      "--mouse-reference",
      fixture.references.mouse,
      "--evidence-root",
      path.join(workspace, "evidence"),
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, SHOULD_NOT_REACH_ORACLE: "secret" },
      maxBuffer: 8 * 1024 * 1024,
    },
  );

  assert.equal(result.status, 0, result.stderr);
});

test("rejects replay runtime and source identity drift", () => {
  for (const mutation of ["version", "executable", "source"]) {
    const workspace = fs.mkdtempSync(
      path.join(os.tmpdir(), `cdr3po-oracle-replay-${mutation}-`),
    );
    const fixture = buildFixture(workspace);
    const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
    delete contract.fixture;
    contract.oracle.environment.dependencies = [];
    if (mutation === "version") contract.replay.runtime.version = "v0.0.0";
    if (mutation === "executable") contract.replay.runtime.executable.sha256 = "0".repeat(64);
    if (mutation === "source") contract.replay.source.sha256 = "0".repeat(64);
    writeCanonicalJson(fixture.contractPath, contract);

    const result = runOracle({
      contract: fixture.contractPath,
      corpusRoot: fixture.corpus,
      evidenceRoot: path.join(workspace, "evidence"),
      executable: fixture.executable,
      references: fixture.references,
    });

    assert.notEqual(result.status, 0, mutation);
    assert.match(
      result.stderr,
      /replay Node version drift|replay Node executable identity drift|replay source identity drift/,
      mutation,
    );
  }
});

test("rejects malformed UTF-8 in AIRR and stderr", () => {
  for (const stream of ["stdout", "stderr"]) {
    const workspace = fs.mkdtempSync(
      path.join(os.tmpdir(), `cdr3po-oracle-utf8-${stream}-`),
    );
    const fixture = buildFixture(workspace);
    const script = fs.readFileSync(fixture.executable, "utf8");
    const marker =
      stream === "stdout"
        ? 'process.stdout.write(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n");'
        : `process.stderr.write("${TIMESTAMP}Start to annotate assemblies.\\n");`;
    const replacement =
      stream === "stdout"
        ? `process.stdout.write(Buffer.concat([Buffer.from(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n", "utf8"), Buffer.from([0xff])]));`
        : `process.stderr.write(Buffer.from([0xff]));\n${marker}`;
    fs.writeFileSync(fixture.executable, script.replace(marker, replacement), {
      mode: 0o755,
    });
    rewriteExecutableContract(fixture);

    const result = runOracle({
      contract: fixture.contractPath,
      corpusRoot: fixture.corpus,
      evidenceRoot: path.join(workspace, "evidence"),
      executable: fixture.executable,
      references: fixture.references,
    });

    assert.notEqual(result.status, 0, stream);
    assert.match(result.stderr, /contains invalid UTF-8/, stream);
  }
});

test("rejects malformed UTF-8 in controlled corpus FASTA", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-oracle-fasta-utf8-"),
  );
  const fixture = buildFixture(workspace);
  const fasta = path.join(fixture.corpus, "human-igh.fa");
  const bytes = fs.readFileSync(fasta);
  fs.writeFileSync(
    fasta,
    Buffer.concat([bytes.subarray(0, bytes.length - 1), Buffer.from([0xff, 0x0a])]),
  );
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.corpus.files["human-igh.fa"] = measurement(fasta);
  const identityPath = path.join(fixture.corpus, "identity.json");
  const identity = JSON.parse(fs.readFileSync(identityPath, "utf8"));
  identity.files["human-igh.fa"] = measurement(fasta);
  writeCanonicalJson(identityPath, identity);
  contract.corpus.identity = {
    ...measurement(identityPath),
    path: identityPath,
  };
  writeCanonicalJson(fixture.contractPath, contract);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /corpus FASTA .*contains invalid UTF-8/);
});

test("runs twice through the public CLI and labels synthetic fixture evidence", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-"));
  const fixture = buildFixture(workspace);
  const evidenceRoot = path.join(workspace, "evidence");
  fs.mkdirSync(evidenceRoot);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot,
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(evidenceRoot, "oracle-manifest.json"), "utf8"),
  );
  assert.equal(manifest.schema, "cdr3po.trust4-oracle-fixture-evidence/1");
  assert.equal(manifest.status, "SYNTHETIC_FIXTURE_EVIDENCE");
  assert.equal(manifest.fixture, true);
  assert.equal(manifest.totals.rows, 2);
  assert.equal(manifest.totals.runs, 2);
  assert.equal(manifest.determinism.byte_identical, true);
  assert.equal(manifest.execution_limits.output_max_bytes_per_stream, 16 * 1024 * 1024);
  assert.equal(manifest.rows.length, 2);
  assert.deepEqual(manifest.corpus.files, {
    "human-igh.fa": measurement(path.join(fixture.corpus, "human-igh.fa")),
    "mouse-igh.fa": measurement(path.join(fixture.corpus, "mouse-igh.fa")),
  });
  assert.deepEqual(
    manifest.rows.map((row) => row.id),
    fixture.rows.map((row) => row.id),
  );
  assert.equal(manifest.rows.every((row) => row.comparator_sha256.length === 64), true);
  assert.equal(manifest.rows.every((row) => row.command_sha256.length === 64), true);
  assert.equal(manifest.determinism.command_index_sha256.length, 64);
  assert.equal(manifest.limitations.trust4_oracle_parity_established, false);
  assert.equal(manifest.limitations.publication_authorized, false);

  const command1 = fs.readFileSync(
    path.join(
      evidenceRoot,
      "runs",
      "run-1",
      "jobs",
      "natural-v1-human-igh-001",
      "command.json",
    ),
  );
  const command2 = fs.readFileSync(
    path.join(
      evidenceRoot,
      "runs",
      "run-2",
      "jobs",
      "natural-v1-human-igh-001",
      "command.json",
    ),
  );
  assert.deepEqual(command1, command2);
  assert.equal(manifest.rows[0].command_sha256, sha256(command1));

  const commandIndex1 = fs.readFileSync(
    path.join(evidenceRoot, "runs", "run-1", "commands.sha256.tsv"),
  );
  const commandIndex2 = fs.readFileSync(
    path.join(evidenceRoot, "runs", "run-2", "commands.sha256.tsv"),
  );
  assert.deepEqual(commandIndex1, commandIndex2);
  assert.equal(manifest.determinism.command_index_sha256, sha256(commandIndex1));

  const humanComparator = JSON.parse(
    fs.readFileSync(
      path.join(
        evidenceRoot,
        "runs",
        "run-1",
        "jobs",
        "natural-v1-human-igh-001",
        "comparator.json",
      ),
      "utf8",
    ),
  );
  assert.equal(Object.keys(humanComparator.fields).length, 20);
  assert.equal(humanComparator.fields.d_call, null);
  assert.deepEqual(humanComparator.fields.v_identity, {
    kind: "decimal",
    value: "100",
  });

  const mouseComparator = JSON.parse(
    fs.readFileSync(
      path.join(
        evidenceRoot,
        "runs",
        "run-1",
        "jobs",
        "natural-v1-mouse-igh-001",
        "comparator.json",
      ),
      "utf8",
    ),
  );
  assert.equal(mouseComparator.fields.j_call, null);
  assert.equal(mouseComparator.fields.j_identity, null);
  assert.deepEqual(mouseComparator.fields.v_identity, {
    kind: "decimal",
    value: "1.23",
  });

  assert.equal(
    fs.readFileSync(
      path.join(
        evidenceRoot,
        "runs",
        "run-1",
        "jobs",
        "natural-v1-mouse-igh-001",
        "stderr.normalized.txt",
      ),
      "utf8",
    ),
    [
      "WARNING: fixture mouse reference warning.",
      "Start to annotate assemblies.",
      "Finish annotation.",
      "",
    ].join("\n"),
  );

  const aggregate1 = fs.readFileSync(
    path.join(evidenceRoot, "runs", "run-1", "aggregate.jsonl"),
  );
  const aggregate2 = fs.readFileSync(
    path.join(evidenceRoot, "runs", "run-2", "aggregate.jsonl"),
  );
  assert.deepEqual(aggregate1, aggregate2);
  assert.match(
    fs.readFileSync(path.join(evidenceRoot, "SUMMARY.md"), "utf8"),
    /synthetic fixture evidence.*does \*\*not\*\* establish cdr3po TRUST4 Oracle Parity/is,
  );
});

test("rejects malformed AIRR row counts and cleans staged evidence", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-rows-"));
  const fixture = buildFixture(workspace);
  const script = fs.readFileSync(fixture.executable, "utf8");
  fs.writeFileSync(
    fixture.executable,
    script.replace(
      'process.stdout.write(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n");',
      'process.stdout.write(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n");',
    ),
    { mode: 0o755 },
  );
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.oracle.executable = measurement(fixture.executable);
  contract.oracle.environment.package.bytes = contract.oracle.executable.bytes;
  contract.oracle.environment.package.sha256 = contract.oracle.executable.sha256;
  writeCanonicalJson(fixture.contractPath, contract);
  const evidenceRoot = path.join(workspace, "evidence");

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot,
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /AIRR output must contain exactly one header and one row/);
  assert.equal(fs.existsSync(evidenceRoot), false);
});

test("rejects unknown warning text and preserves warning order", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-warning-"));
  const fixture = buildFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.stderr_policy.allowlists["mouse-bcr@1"] = [
    "WARNING: a different fixture warning.",
  ];
  writeCanonicalJson(fixture.contractPath, contract);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stderr line is not allowlisted for mouse-bcr@1/);
  assert.doesNotMatch(result.stderr, /fixture mouse reference warning/);
});

test("rejects noncanonical or malformed decimal identities", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-decimal-"));
  const fixture = buildFixture(workspace);
  const script = fs.readFileSync(fixture.executable, "utf8");
  fs.writeFileSync(
    fixture.executable,
    script.replace('row.v_identity = "001.2300";', 'row.v_identity = "1e2";'),
    { mode: 0o755 },
  );
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.oracle.executable = measurement(fixture.executable);
  contract.oracle.environment.package.bytes = contract.oracle.executable.bytes;
  contract.oracle.environment.package.sha256 = contract.oracle.executable.sha256;
  writeCanonicalJson(fixture.contractPath, contract);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid canonical decimal source value.*v_identity.*1e2/);
});

test("rejects timestamp mutations instead of deleting semantic stderr prefixes", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-time-"));
  const fixture = buildFixture(workspace);
  const script = fs.readFileSync(fixture.executable, "utf8");
  fs.writeFileSync(
    fixture.executable,
    script.replaceAll(TIMESTAMP, "[not-a-TRUST4-timestamp] "),
    { mode: 0o755 },
  );
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.oracle.executable = measurement(fixture.executable);
  contract.oracle.environment.package.bytes = contract.oracle.executable.bytes;
  contract.oracle.environment.package.sha256 = contract.oracle.executable.sha256;
  writeCanonicalJson(fixture.contractPath, contract);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stderr line lacks the pinned TRUST4 timestamp prefix/);
  assert.doesNotMatch(result.stderr, /not-a-TRUST4-timestamp/);
});

test("detects deliberate between-run AIRR and stderr mutations", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-mutation-"));
  const fixture = buildFixture(workspace);
  const state = path.join(workspace, "state");
  const script = fs.readFileSync(fixture.executable, "utf8");
  fs.writeFileSync(
    fixture.executable,
    script.replace(
      "const reference = path.basename(value(\"-f\"));",
      `const reference = path.basename(value("-f"));
const state = ${JSON.stringify(state)};
const count = fs.existsSync(state) ? Number(fs.readFileSync(state, "utf8")) : 0;
fs.writeFileSync(state, String(count + 1));`,
    ).replace(
      'process.stdout.write(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n");',
      `if (count >= 2) row.c_call = "MUTATED";
process.stdout.write(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n");`,
    ).replace(
      `process.stderr.write("${TIMESTAMP}Start to annotate assemblies.\\n");`,
      `if (count >= 2) process.stderr.write("${TIMESTAMP}WARNING: fixture mouse reference warning.\\n");
process.stderr.write("${TIMESTAMP}Start to annotate assemblies.\\n");`,
    ),
    { mode: 0o755 },
  );
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.oracle.executable = measurement(fixture.executable);
  contract.oracle.environment.package.bytes = contract.oracle.executable.bytes;
  contract.oracle.environment.package.sha256 = contract.oracle.executable.sha256;
  contract.stderr_policy.allowlists["human-bcr@1"] = [
    "WARNING: fixture mouse reference warning.",
  ];
  writeCanonicalJson(fixture.contractPath, contract);

  const result = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "evidence"),
    executable: fixture.executable,
    references: fixture.references,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /controlled oracle replay is nondeterministic/);
});

test("rejects executable, reference, corpus, and nonempty-output identity drift", () => {
  for (const mutation of ["executable", "reference", "corpus", "output"]) {
    const workspace = fs.mkdtempSync(
      path.join(os.tmpdir(), `cdr3po-oracle-${mutation}-`),
    );
    const fixture = buildFixture(workspace);
    const evidenceRoot = path.join(workspace, "evidence");
    if (mutation === "executable") fs.appendFileSync(fixture.executable, "\n// drift\n");
    if (mutation === "reference") fs.appendFileSync(fixture.references.human, "N\n");
    if (mutation === "corpus") fs.appendFileSync(path.join(fixture.corpus, "human-igh.fa"), "N\n");
    if (mutation === "output") {
      fs.mkdirSync(evidenceRoot);
      fs.writeFileSync(path.join(evidenceRoot, "keep.txt"), "keep\n");
    }

    const result = runOracle({
      contract: fixture.contractPath,
      corpusRoot: fixture.corpus,
      evidenceRoot,
      executable: fixture.executable,
      references: fixture.references,
    });

    assert.notEqual(result.status, 0, mutation);
    assert.match(
      result.stderr,
      mutation === "output"
        ? /evidence root must be empty/
        : new RegExp(`${mutation} identity drift|corpus file identity drift`),
      mutation,
    );
  }
});

test("oracle replay rejects unknown CLI flags, invalid UTF-8 contracts, approved root as output, duplicate FASTA IDs, reordered FASTAs, and unsafe filenames", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-hardening-"));
  const fixture = buildFixture(workspace);

  const unknownFlag = spawnSync(
    process.execPath,
    [
      ORACLE,
      "--contract", fixture.contractPath,
      "--corpus-root", fixture.corpus,
      "--evidence-root", path.join(workspace, "ev-unknown"),
      "--executable", fixture.executable,
      "--human-reference", fixture.references.human,
      "--mouse-reference", fixture.references.mouse,
      "--unexpected-flag", "true",
    ],
    { encoding: "utf8" },
  );
  assert.equal(unknownFlag.status, 1);
  assert.match(unknownFlag.stderr, /unknown argument: --unexpected-flag/);

  const badUtf8Contract = path.join(workspace, "bad-utf8-contract.json");
  fs.writeFileSync(badUtf8Contract, Buffer.from([0x7b, 0xff, 0x7d]));
  const utf8Result = runOracle({
    contract: badUtf8Contract,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "ev-utf8"),
    executable: fixture.executable,
    references: fixture.references,
  });
  assert.equal(utf8Result.status, 1);
  assert.match(utf8Result.stderr, /invalid UTF-8/);

  const approvedRootResult = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: workspace,
    executable: fixture.executable,
    references: fixture.references,
  });
  assert.equal(approvedRootResult.status, 1);
  assert.match(approvedRootResult.stderr, /evidence root is outside approved controlled roots/);

  // Unsafe filename key in contract.corpus.files
  const traversalContract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  traversalContract.corpus.files["../escape.fa"] = { bytes: 1, sha256: "0".repeat(64) };
  const traversalPath = path.join(workspace, "traversal-contract.json");
  writeCanonicalJson(traversalPath, traversalContract);
  const traversalResult = runOracle({
    contract: traversalPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "ev-traversal"),
    executable: fixture.executable,
    references: fixture.references,
  });
  assert.equal(traversalResult.status, 1);
  assert.match(traversalResult.stderr, /unsafe corpus filename/);

  // Reordered contract.corpus.files keys relative to manifest.rows
  const reorderedContract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  const fileEntries = Object.entries(reorderedContract.corpus.files).reverse();
  reorderedContract.corpus.files = Object.fromEntries(fileEntries);
  const reorderedPath = path.join(workspace, "reordered-contract.json");
  fs.writeFileSync(reorderedPath, `${JSON.stringify(reorderedContract, null, 2)}\n`);
  const reorderedResult = runOracle({
    contract: reorderedPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "ev-reordered"),
    executable: fixture.executable,
    references: fixture.references,
  });
  assert.equal(reorderedResult.status, 1);
  assert.match(reorderedResult.stderr, /coverage or ordering mismatch/);

  // Duplicate FASTA ID in corpus FASTA
  const dupWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-dup-fasta-"));
  const dupFixture = buildFixture(dupWorkspace);
  const manifest = JSON.parse(fs.readFileSync(path.join(dupFixture.corpus, "manifest.json"), "utf8"));
  const humanIgh = path.join(dupFixture.corpus, "human-igh.fa");
  const firstRow = manifest.rows.find((row) => row.organism === "human" && row.locus === "IGH");
  fs.writeFileSync(humanIgh, `>${firstRow.id}\n${firstRow.sequence}\n>${firstRow.id}\n${firstRow.sequence}\n`);
  const dupIdentityPath = path.join(dupWorkspace, "identity.json");
  const dupContract = JSON.parse(fs.readFileSync(dupFixture.contractPath, "utf8"));
  const dupIdentity = JSON.parse(fs.readFileSync(dupContract.corpus.identity.path, "utf8"));
  dupContract.corpus.files["human-igh.fa"] = measurement(humanIgh);
  dupIdentity.files["human-igh.fa"] = measurement(humanIgh);
  writeCanonicalJson(dupIdentityPath, dupIdentity);
  dupContract.corpus.identity = { path: dupIdentityPath, ...measurement(dupIdentityPath) };
  writeCanonicalJson(dupFixture.contractPath, dupContract);
  const dupResult = runOracle({
    contract: dupFixture.contractPath,
    corpusRoot: dupFixture.corpus,
    evidenceRoot: path.join(dupWorkspace, "ev-dup"),
    executable: dupFixture.executable,
    references: dupFixture.references,
  });
  assert.equal(dupResult.status, 1);
  assert.match(dupResult.stderr, /duplicates row ID/);
});

test("oracle replay rejects path-traversal row IDs in manifest and FASTA", () => {
  for (const badId of ["../../escaped", "../escape", "sub/id", "."]) {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-bad-id-"));
    const fixture = buildFixture(workspace);
    const manifestPath = path.join(fixture.corpus, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.rows[0].id = badId;
    writeCanonicalJson(manifestPath, manifest);
    const humanIgh = path.join(fixture.corpus, "human-igh.fa");
    fs.writeFileSync(humanIgh, `>${badId}\n${manifest.rows[0].sequence}\n`);
    const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
    const identityPath = contract.corpus.identity.path;
    const identity = JSON.parse(fs.readFileSync(identityPath, "utf8"));
    contract.corpus.manifest = measurement(manifestPath);
    contract.corpus.files["human-igh.fa"] = measurement(humanIgh);
    identity.files["manifest.json"] = contract.corpus.manifest;
    identity.files["human-igh.fa"] = contract.corpus.files["human-igh.fa"];
    writeCanonicalJson(identityPath, identity);
    contract.corpus.identity = { path: identityPath, ...measurement(identityPath) };
    writeCanonicalJson(fixture.contractPath, contract);

    const result = runOracle({
      contract: fixture.contractPath,
      corpusRoot: fixture.corpus,
      evidenceRoot: path.join(workspace, "ev-bad-id"),
      executable: fixture.executable,
      references: fixture.references,
    });
    assert.equal(result.status, 1, badId);
    assert.match(result.stderr, /invalid row ID/, badId);
    assert.equal(fs.existsSync(path.join(workspace, "escaped")), false, badId);
  }
});

test("oracle replay redacts failed child stderr and handles signal termination without TypeError", () => {
  for (const mode of ["exit", "signal"]) {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-oracle-child-${mode}-`));
    const fixture = buildFixture(workspace);
    const sentinel = "CONTROLLED_QUERY_STDERR_SECRET_ACGT";
    fs.writeFileSync(
      fixture.executable,
      mode === "exit"
        ? `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(sentinel + "\n")});\nprocess.exit(7);\n`
        : `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(sentinel + "\n")});\nprocess.kill(process.pid, "SIGTERM");\n`,
      { mode: 0o755 },
    );
    rewriteExecutableContract(fixture);

    const result = runOracle({
      contract: fixture.contractPath,
      corpusRoot: fixture.corpus,
      evidenceRoot: path.join(workspace, "evidence"),
      executable: fixture.executable,
      references: fixture.references,
    });
    assert.equal(result.status, 1, mode);
    assert.match(
      result.stderr,
      mode === "exit"
        ? /oracle process exited 7 for .*stdout SHA-256 [0-9a-f]{64}; stderr SHA-256 [0-9a-f]{64}/
        : /oracle process terminated by signal SIGTERM for .*stdout SHA-256 [0-9a-f]{64}; stderr SHA-256 [0-9a-f]{64}/,
      mode,
    );
    assert.doesNotMatch(result.stderr, new RegExp(sentinel), mode);
    assert.doesNotMatch(result.stderr, /TypeError/, mode);
  }
});

test("oracle replay verifyDependencies rejects unexpected extra shared libraries and unresolved not-found libraries", () => {
  // 1) Real ELF binary (/usr/bin/true) with only libc.so.6 declared (missing ld-linux-x86-64.so.2).
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-deps-"));
  const fixture = buildFixture(workspace);
  const trueReal = fs.realpathSync.native("/usr/bin/true");
  const lddTrue = spawnSync("/usr/bin/ldd", [trueReal], { encoding: "utf8" });
  assert.equal(lddTrue.status, 0);
  const libcMatch = lddTrue.stdout.match(/libc\.so\.6\s+=>\s+(\/\S+)\s+\(/);
  assert.ok(libcMatch, "expected libc.so.6 in ldd /usr/bin/true");
  const libcPath = libcMatch[1];
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.oracle.executable = measurement(trueReal);
  contract.oracle.environment.dependencies = [
    { name: "libc.so.6", soname: "libc.so.6", ...measurement(libcPath) },
  ];
  writeCanonicalJson(fixture.contractPath, contract);

  const extraResult = runOracle({
    contract: fixture.contractPath,
    corpusRoot: fixture.corpus,
    evidenceRoot: path.join(workspace, "ev-extra"),
    executable: trueReal,
    references: fixture.references,
  });
  assert.equal(extraResult.status, 1);
  assert.match(extraResult.stderr, /unexpected runtime dependency/);

  // 2) Unresolved "=> not found" dependency when a dynamically linked Pixi node stub is copied without ../lib.
  const nodeReal = fs.realpathSync.native(process.execPath);
  const nodeLdd = spawnSync("/usr/bin/ldd", [nodeReal], { encoding: "utf8" });
  if (nodeLdd.status === 0 && /libnode\.so\./.test(nodeLdd.stdout)) {
    const isolatedBin = path.join(workspace, "isolated-node");
    fs.copyFileSync(nodeReal, isolatedBin);
    fs.chmodSync(isolatedBin, 0o755);
    const missingContract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
    missingContract.oracle.executable = measurement(isolatedBin);
    missingContract.oracle.environment.dependencies = [
      { name: "libc.so.6", soname: "libc.so.6", ...measurement(libcPath) },
    ];
    writeCanonicalJson(fixture.contractPath, missingContract);
    const missingResult = runOracle({
      contract: fixture.contractPath,
      corpusRoot: fixture.corpus,
      evidenceRoot: path.join(workspace, "ev-missing"),
      executable: isolatedBin,
      references: fixture.references,
    });
    assert.equal(missingResult.status, 1);
    assert.match(missingResult.stderr, /unresolved runtime dependency:.*not found/);
  }
});

test("H12/M18: oracle replay rejects dangling symlink evidence roots and accepts ..-prefixed evidence directories", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-oracle-h12-m18-"));
  try {
    const fixture = buildFixture(workspace);

    const danglingLink = path.join(workspace, "dangling-evidence");
    fs.symlinkSync(path.join(workspace, "missing-target"), danglingLink);
    for (const target of [danglingLink, path.join(danglingLink, "child")]) {
      const result = runOracle({
        contract: fixture.contractPath,
        corpusRoot: fixture.corpus,
        evidenceRoot: target,
        executable: fixture.executable,
        references: fixture.references,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /evidence root contains a symbolic-link component/);
    }

    const dotDotEvidence = path.join(workspace, "..evidence-ok");
    const okResult = runOracle({
      contract: fixture.contractPath,
      corpusRoot: fixture.corpus,
      evidenceRoot: dotDotEvidence,
      executable: fixture.executable,
      references: fixture.references,
    });
    assert.equal(okResult.status, 0, okResult.stderr);
    assert.ok(fs.existsSync(path.join(dotDotEvidence, "oracle-manifest.json")));
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
