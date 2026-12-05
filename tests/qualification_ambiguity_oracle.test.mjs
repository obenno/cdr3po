import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const GENERATOR = path.join(ROOT, "qualification", "oracle", "build-ambiguity-corpus.mjs");
const REPLAY = path.join(ROOT, "qualification", "oracle", "ambiguity-replay.mjs");
const SAFE_CONTRACT = path.join(ROOT, "qualification", "oracle", "ambiguity-contract.json");
const AMBIGUITY_CODES = [..."RYSWKMBDHVN"];
const RUN_CLASSES = ["raw-code", "explicit-n", "unchanged-source"];
const PLACEMENT_CLASSES = [
  "unaligned-flank",
  "v-overlap",
  "kmer-interior",
  "kmer-boundary",
  "cdr1",
  "cdr2",
  "junction",
  "j-overlap",
];
const RESULT_ORIENTATION_CLASSES = ["forward-result"];
const ORGANISM_LOCUS_STRATA = ["human-IGH"];
const REVERSE_RESULT_UNAVAILABILITY_SCHEMA = "cdr3po.reverse-result-unavailability/1";
const REVERSE_RESULT_UNAVAILABILITY_STATUS = "NO_APPROVED_REVERSE_RESULT_SOURCE_FOUND";
const DEFAULT_ORIENTATION_SEARCH_ARGUMENTS = [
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
];
const NEED_REVERSE_COMPLEMENT_SEARCH_ARGUMENTS = [
  "-f",
  "{reference}",
  "-a",
  "{query}",
  "--fasta",
  "--noImpute",
  "--needReverseComplement",
  "--outputFormat",
  "1",
  "-t",
  "1",
  "-o",
  "{output_prefix}",
];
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

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function writeJson(file, value) {
  fs.writeFileSync(file, canonicalJson(value));
}

function reverseResultUnavailability({ executable, reference, fixture = true }) {
  const production = {
    approved_reverse_result_source_available: false,
    cases: {
      bytes: 81001,
      sha256: "be0f74f1e9a5bb7af08e1816f2339c71fa881d4b3c14bf25053f77098140caee",
    },
    environment: { LC_ALL: "C", TZ: "UTC" },
    oracle: {
      commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
      executable: {
        bytes: 210528,
        sha256: "cb4618bb6287b98731a3e20e0a8f2c277bf06a8735dea9908893dfb6fb76df10",
      },
      version: "v1.1.10",
    },
    reference: {
      bytes: 346201,
      id: "human-bcr@1",
      sha256: "f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2",
    },
    schema: REVERSE_RESULT_UNAVAILABILITY_SCHEMA,
    searched_result_orientation_class: "reverse-result",
    searches: [
      {
        arguments: DEFAULT_ORIENTATION_SEARCH_ARGUMENTS,
        checked: 600,
        empty_rev_comp_results: 157,
        forward_results: 443,
        id: "qualification-natural-v1-default",
        original_inputs: 300,
        results: {
          bytes: 111698,
          sha256: "c9b8423233018b3d22907eadee1972674ee2135a6253545f485dc03ff8736a90",
        },
        reverse_complement_inputs: 300,
        reverse_results: 0,
        summary: {
          bytes: 970,
          sha256: "02189b772ad0fe25dedd61f4c7e5b61d26f53056f97d2c777792e1316921271a",
        },
      },
      {
        arguments: NEED_REVERSE_COMPLEMENT_SEARCH_ARGUMENTS,
        checked: 600,
        empty_rev_comp_results: 0,
        forward_results: 600,
        id: "qualification-natural-v1-need-reverse-complement",
        original_inputs: 300,
        results: {
          bytes: 189115,
          sha256: "af96c5f9ffe42b3f5e3c60bf14924d023effa480348aac955753261f85ca4575",
        },
        reverse_complement_inputs: 300,
        reverse_results: 0,
        summary: {
          bytes: 957,
          sha256: "b407ea80fc9871ca352919014ac74be32c3ac5c83c4fa3e45f8a0e0a5769cb5e",
        },
      },
    ],
    status: REVERSE_RESULT_UNAVAILABILITY_STATUS,
  };
  if (!fixture) return production;
  return {
    ...production,
    oracle: {
      commit: "fixture-commit",
      executable,
      version: "v1.1.10",
    },
    reference: {
      bytes: reference.bytes,
      id: "human-bcr@1",
      sha256: reference.sha256,
    },
  };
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
  if (index < 0 || args[index + 1] === undefined) process.exit(90);
  return args[index + 1];
}

if (!args.includes("--fasta") || !args.includes("--noImpute") || value("--outputFormat") !== "1" || value("-t") !== "1") process.exit(91);
if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") process.exit(92);
const fasta = fs.readFileSync(value("-a"), "utf8").trimEnd().split("\\n");
const id = fasta[0].slice(1);
const sequence = fasta.slice(1).join("");
const reference = path.basename(value("-f"));
const row = {
  sequence_id: id,
  sequence,
  rev_comp: "F",
  v_call: reference.startsWith("human") ? "IGHV-fixture*01" : "IGKV-fixture*01",
  d_call: "",
  j_call: "IGHJ-fixture*01",
  c_call: "IGHC-fixture*01",
  v_cigar: sequence.length + "M",
  d_cigar: "",
  j_cigar: sequence.length + "M",
  c_cigar: sequence.length + "M",
  sequence_alignment: sequence,
  germline_alignment: sequence,
  cdr1: sequence.slice(0, 3),
  cdr2: sequence.slice(1, 4),
  junction: sequence.slice(0, 6),
  junction_aa: "TY",
  productive: "T",
  v_identity: "100.00",
  j_identity: "99.50",
  complete_vdj: "T",
};
const columns = ${JSON.stringify(AIRR_COLUMNS)};
process.stdout.write(columns.join("\\t") + "\\n" + columns.map((column) => row[column]).join("\\t") + "\\n");
process.stderr.write("[Tue Nov 24 05:24:39 2026] Start to annotate assemblies.\\n");
process.stderr.write("[Tue Nov 24 05:24:39 2026] Finish annotation.\\n");
`,
    { mode: 0o755 },
  );
}

function writeFailingAnnotator(file, controlledSequence) {
  fs.writeFileSync(
    file,
    `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(controlledSequence)} + "\\n");\nprocess.exit(23);\n`,
    { mode: 0o755 },
  );
}

function buildGeneratorFixture(workspace) {
  const sourceManifest = path.join(workspace, "source-manifest.json");
  const oracleAggregate = path.join(workspace, "source-oracle.jsonl");
  const withMotifs = (fill, motifs) => {
    const bases = Array.from({ length: 320 }, () => fill);
    for (const [offset, motif] of motifs) bases.splice(offset, motif.length, ...motif);
    return bases.join("");
  };
  const sequenceOne = withMotifs("A", [
    [100, "CGTCGT"],
    [247, "GTCGCA"],
    [270, "TGCAGT"],
  ]);
  const sequenceTwo = withMotifs("C", [
    [105, "AGTAGT"],
    [240, "ATGACT"],
    [265, "GATGCA"],
  ]);
  const rows = [
    { id: "natural-v1-human-igh-001", locus: "IGH", organism: "human", sequence: sequenceOne, sequence_digest: sha256(sequenceOne) },
    { id: "natural-v1-human-igh-002", locus: "IGH", organism: "human", sequence: sequenceTwo, sequence_digest: sha256(sequenceTwo) },
  ];
  writeJson(sourceManifest, {
    corpus_id: "generator-fixture-v1",
    rows,
    schema: "cdr3po.qualification-corpus/1",
  });
  const oracleRows = rows.map((row, index) => ({
    fields: {
      cdr1: row.sequence.slice(index === 0 ? 100 : 105, index === 0 ? 106 : 111),
      cdr2: row.sequence.slice(index === 0 ? 247 : 240, index === 0 ? 253 : 246),
      j_cigar: `280S${row.sequence.length - 280}M`,
      junction: row.sequence.slice(index === 0 ? 270 : 265, index === 0 ? 276 : 271),
      rev_comp: "F",
      sequence: row.sequence,
      v_cigar: `2S${row.sequence.length - 2}M`,
    },
    id: row.id,
  }));
  fs.writeFileSync(oracleAggregate, `${oracleRows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  return { oracleAggregate, sourceManifest };
}

function runGenerator(fixture, outputRoot) {
  return spawnSync(
    process.execPath,
    [
      GENERATOR,
      "--source-manifest",
      fixture.sourceManifest,
      "--oracle-aggregate",
      fixture.oracleAggregate,
      "--output-root",
      outputRoot,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
}

function buildFixture(workspace) {
  const corpusRoot = path.join(workspace, "corpus");
  const referencesRoot = path.join(workspace, "references");
  fs.mkdirSync(corpusRoot);
  fs.mkdirSync(referencesRoot);
  const sourceSequence = "A".repeat(320);
  const placementIndexes = new Map([
    ["unaligned-flank", 1],
    ["v-overlap", 2],
    ["kmer-interior", 5],
    ["kmer-boundary", 9],
    ["cdr1", 103],
    ["cdr2", 250],
    ["junction", 273],
    ["j-overlap", 283],
  ]);
  const rows = PLACEMENT_CLASSES.flatMap((placementClass) =>
    AMBIGUITY_CODES.flatMap((code) => {
      const mutationIndex = placementIndexes.get(placementClass);
      const rawSequence = `${sourceSequence.slice(0, mutationIndex)}${code}${sourceSequence.slice(mutationIndex + 1)}`;
      const explicitNSequence = `${sourceSequence.slice(0, mutationIndex)}N${sourceSequence.slice(mutationIndex + 1)}`;
      const groupId = placementClass === "cdr2"
        ? `ambiguity-v1-existing-probe-${code.toLowerCase()}`
        : `fixture-${code.toLowerCase()}-forward-result-${placementClass}`;
      const shared = {
        code,
        explicit_n_sha256: sha256(explicitNSequence),
        group_id: groupId,
        mutation_index_zero_based: mutationIndex,
        placement_class: placementClass,
        raw_input_sha256: sha256(rawSequence),
        result_orientation_class: "forward-result",
        source_base: sourceSequence[mutationIndex],
        source_row_id: placementClass === "cdr2"
          ? "natural-v1-human-igh-001"
          : `source-${placementClass}`,
        source_sequence_sha256: sha256(sourceSequence),
        unchanged_source_sha256: sha256(sourceSequence),
      };
      return RUN_CLASSES.map((runClass) => {
        const sequence = {
          "raw-code": rawSequence,
          "explicit-n": explicitNSequence,
          "unchanged-source": sourceSequence,
        }[runClass];
        return {
          case: { ...shared, run_class: runClass },
          id: `${groupId}-${runClass}`,
          locus: "IGH",
          organism: "human",
          sequence,
          sequence_digest: sha256(sequence),
        };
      });
    }),
  );
  const fastaContents = {};
  for (const row of rows) {
    const filename = `${row.organism}-${row.locus.toLowerCase()}.fa`;
    fastaContents[filename] = `${fastaContents[filename] ?? ""}>${row.id}\n${row.sequence}\n`;
  }
  for (const [filename, contents] of Object.entries(fastaContents)) {
    fs.writeFileSync(path.join(corpusRoot, filename), contents);
  }
  const coverage = {
    codes: AMBIGUITY_CODES,
    groups: AMBIGUITY_CODES.length * PLACEMENT_CLASSES.length,
    organism_locus_strata: ORGANISM_LOCUS_STRATA,
    placement_classes: PLACEMENT_CLASSES,
    result_orientation_classes: RESULT_ORIENTATION_CLASSES,
    run_classes: RUN_CLASSES,
  };
  const manifestPath = path.join(corpusRoot, "manifest.json");
  writeJson(manifestPath, {
    corpus_id: "ambiguity-fixture-v1",
    coverage,
    files: Object.fromEntries(
      Object.keys(fastaContents).map((filename) => [
        filename,
        measurement(path.join(corpusRoot, filename)),
      ]),
    ),
    rows,
    schema: "cdr3po.ambiguity-conformance-corpus/1",
    summary: { records: rows.length },
  });
  const identityPath = path.join(corpusRoot, "identity.json");
  writeJson(identityPath, {
    corpus_id: "ambiguity-fixture-v1",
    coverage,
    files: {
      ...Object.fromEntries(
        Object.keys(fastaContents).map((filename) => [
          filename,
          measurement(path.join(corpusRoot, filename)),
        ]),
      ),
      "manifest.json": measurement(manifestPath),
    },
    records: rows.length,
    schema: "cdr3po.ambiguity-conformance-identity/1",
  });
  const human = path.join(referencesRoot, "human.fa");
  fs.writeFileSync(human, ">IGHV-fixture*01\nACGTACGT\n");
  const executable = path.join(workspace, "annotator-fixture.cjs");
  writeFakeAnnotator(executable);
  const reverseResultUnavailabilityEvidence = reverseResultUnavailability({
    executable: measurement(executable),
    reference: measurement(human),
  });
  const contractPath = path.join(workspace, "contract.json");
  writeJson(contractPath, {
    comparator: {
      fields: AIRR_COLUMNS.slice(1),
      numeric_fields: ["v_identity", "j_identity"],
      schema: "cdr3po.trust4-oracle-comparator/1",
      typed_absence: { source: "empty AIRR field", value: null },
    },
    corpus: {
      coverage,
      files: Object.fromEntries(
        Object.keys(fastaContents).map((filename) => [
          filename,
          measurement(path.join(corpusRoot, filename)),
        ]),
      ),
      id: "ambiguity-fixture-v1",
      identity: { ...measurement(identityPath), path: identityPath },
      manifest: measurement(manifestPath),
      records: rows.length,
    },
    fixture: true,
    invocation: {
      arguments: [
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
      ],
      environment: { LC_ALL: "C", TZ: "UTC" },
      isolation: "one-query-per-new-job-directory",
      stdout: "one AIRR header plus one result row",
      threads: 1,
    },
    limitations: {
      clinical_use_validated: false,
      publication_authorized: false,
      research_only: true,
      trust4_oracle_parity_established: false,
    },
    oracle: {
      commit: "fixture-commit",
      environment: {
        dependencies: [],
        host: {
          architecture: process.arch,
          kernel_release: os.release(),
          kernel_version: os.version(),
          libc: "fixture-libc",
          os_release_bytes: 0,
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
      },
      executable: measurement(executable),
      source: { tag: "fixture-tag" },
      version: "v1.1.10",
    },
    references: {
      "human-bcr@1": { ...measurement(human), organism: "human", records: 1 },
    },
    replay: {
      runtime: {
        executable: measurement(fs.realpathSync(process.execPath)),
        version: process.version,
      },
      source: { ...measurement(REPLAY), path: "qualification/oracle/ambiguity-replay.mjs" },
    },
    reverse_result_unavailability: reverseResultUnavailabilityEvidence,
    schema: "cdr3po.trust4-ambiguity-oracle-contract/1",
    stderr_policy: {
      allowlists: { "human-bcr@1": [] },
      normalization: [
        "CRLF and CR to LF",
        "remove exactly one leading TRUST4 timestamp from every nonempty line",
      ],
      required_order: [
        "allowlisted warning lines, if any, in observed order",
        "Start to annotate assemblies.",
        "Finish annotation.",
      ],
      timestamp_pattern:
        "^\\[[A-Z][a-z]{2} [A-Z][a-z]{2} [ 0-9][0-9] [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}\\] ",
    },
    storage: { approved_evidence_roots: [workspace], policy: "fixture-controlled-root" },
  });
  return {
    contractPath,
    corpusRoot,
    executable,
    identityPath,
    manifestPath,
    references: { human },
    rows,
  };
}

function runReplay(fixture, evidenceRoot) {
  return spawnSync(
    process.execPath,
    [
      REPLAY,
      "--contract",
      fixture.contractPath,
      "--corpus-root",
      fixture.corpusRoot,
      "--executable",
      fixture.executable,
      "--human-reference",
      fixture.references.human,
      "--evidence-root",
      evidenceRoot,
    ],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
}

function refreshCorpusMeasurements(fixture, manifest) {
  writeJson(fixture.manifestPath, manifest);
  const identity = JSON.parse(fs.readFileSync(fixture.identityPath, "utf8"));
  identity.files["manifest.json"] = measurement(fixture.manifestPath);
  writeJson(fixture.identityPath, identity);
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.corpus.manifest = measurement(fixture.manifestPath);
  contract.corpus.identity = { ...measurement(fixture.identityPath), path: fixture.identityPath };
  writeJson(fixture.contractPath, contract);
}

function refreshAmbiguityOracleContract(fixture, mutate) {
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  mutate(contract);
  writeJson(fixture.contractPath, contract);
}

function refreshFixtureExecutableIdentity(fixture, contract) {
  contract.oracle.executable = measurement(fixture.executable);
  contract.oracle.environment.package.bytes = contract.oracle.executable.bytes;
  contract.oracle.environment.package.sha256 = contract.oracle.executable.sha256;
  contract.reverse_result_unavailability.oracle.executable = contract.oracle.executable;
}

test("repository-safe ambiguity contract binds the controlled contract without controlled paths", () => {
  const contract = JSON.parse(fs.readFileSync(SAFE_CONTRACT, "utf8"));
  const text = fs.readFileSync(SAFE_CONTRACT, "utf8");

  assert.equal(contract.schema, "cdr3po.ambiguity-contract-identity/1");
  assert.equal(Number.isSafeInteger(contract.controlled_contract.bytes), true);
  assert.equal(contract.controlled_contract.bytes >= 0, true);
  assert.match(contract.controlled_contract.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(contract.generator.source, measurement(GENERATOR));
  assert.deepEqual(contract.generator.frozen_evidence_source, {
    bytes: 14862,
    sha256: "2de2db75b132b533bb0b4652db8f51862adf1f9a57dc3cee4f1f5e8a0ee4f440",
  });
  assert.deepEqual(contract.replay.source, measurement(REPLAY));
  assert.deepEqual(contract.replay.frozen_evidence_source, {
    bytes: 46434,
    sha256: "771ad112c70f1db03f9ac5ae06c3c1a9ac2035b27e0869a944d9618c446bbd1c",
  });
  assert.deepEqual(contract.coverage.codes, AMBIGUITY_CODES);
  assert.deepEqual(contract.coverage.organism_locus_strata, ORGANISM_LOCUS_STRATA);
  assert.deepEqual(contract.coverage.placement_classes, PLACEMENT_CLASSES);
  assert.deepEqual(contract.coverage.result_orientation_classes, RESULT_ORIENTATION_CLASSES);
  assert.deepEqual(contract.coverage.run_classes, RUN_CLASSES);
  assert.deepEqual(
    contract.reverse_result_unavailability,
    reverseResultUnavailability({ fixture: false }),
  );
  assert.equal(text.includes("/data/tmp/opencode"), false);
  assert.equal(text.includes("ACGTACGT"), false);
});

test("ambiguity corpus generator is deterministic and binds every code-placement triplet", () => {
  const workspace = fs.mkdtempSync("/data/tmp/opencode/cdr3po-ambiguity-generator-test-");
  try {
    const fixture = buildGeneratorFixture(workspace);
    const first = path.join(workspace, "first");
    const second = path.join(workspace, "second");

    const firstResult = runGenerator(fixture, first);
    const secondResult = runGenerator(fixture, second);

    assert.equal(firstResult.status, 0, firstResult.stderr);
    assert.equal(secondResult.status, 0, secondResult.stderr);
    assert.deepEqual(fs.readFileSync(path.join(first, "manifest.json")), fs.readFileSync(path.join(second, "manifest.json")));
    assert.deepEqual(fs.readFileSync(path.join(first, "identity.json")), fs.readFileSync(path.join(second, "identity.json")));
    const manifest = JSON.parse(fs.readFileSync(path.join(first, "manifest.json"), "utf8"));
    assert.equal(manifest.summary.records, AMBIGUITY_CODES.length * PLACEMENT_CLASSES.length * RUN_CLASSES.length);
    assert.equal(manifest.coverage.groups, AMBIGUITY_CODES.length * PLACEMENT_CLASSES.length);
    assert.deepEqual(manifest.coverage.codes, AMBIGUITY_CODES);
    assert.deepEqual(manifest.coverage.organism_locus_strata, ORGANISM_LOCUS_STRATA);
    assert.deepEqual(manifest.coverage.placement_classes, PLACEMENT_CLASSES);
    assert.deepEqual(manifest.coverage.result_orientation_classes, RESULT_ORIENTATION_CLASSES);
    assert.deepEqual(manifest.coverage.run_classes, RUN_CLASSES);
    const groups = Map.groupBy(manifest.rows, (row) => row.case.group_id);
    for (const rows of groups.values()) {
      assert.deepEqual(rows.map((row) => row.case.run_class), RUN_CLASSES);
      const unchanged = rows.find((row) => row.case.run_class === "unchanged-source");
      assert.equal(sha256(unchanged.sequence), unchanged.case.source_sequence_sha256);
    }
    for (const code of AMBIGUITY_CODES) {
      for (const placementClass of PLACEMENT_CLASSES) {
        assert.equal(
          manifest.rows.some(
            (row) => row.case.code === code && row.case.placement_class === placementClass,
          ),
          true,
          `missing ${code}/${placementClass}`,
        );
      }
      const probe = manifest.rows.find(
        (row) =>
          row.case.group_id === `ambiguity-v1-existing-probe-${code.toLowerCase()}` &&
          row.case.run_class === "unchanged-source",
      );
      assert.equal(probe.case.source_row_id, "natural-v1-human-igh-001");
      assert.equal(probe.case.mutation_index_zero_based, 250);
    }
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});

test("ambiguity replay emits deterministic fixture evidence with complete coverage metadata", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-oracle-"));
  const fixture = buildFixture(workspace);
  const evidenceRoot = path.join(workspace, "evidence");

  const result = runReplay(fixture, evidenceRoot);

  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(
    fs.readFileSync(path.join(evidenceRoot, "oracle-manifest.json"), "utf8"),
  );
  assert.equal(evidence.schema, "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1");
  assert.equal(evidence.status, "SYNTHETIC_FIXTURE_EVIDENCE");
  assert.equal(evidence.fixture, true);
  assert.deepEqual(evidence.corpus.coverage.codes, AMBIGUITY_CODES);
  assert.deepEqual(evidence.corpus.coverage.organism_locus_strata, ORGANISM_LOCUS_STRATA);
  assert.deepEqual(evidence.corpus.coverage.placement_classes, PLACEMENT_CLASSES);
  assert.deepEqual(evidence.corpus.coverage.result_orientation_classes, RESULT_ORIENTATION_CLASSES);
  assert.deepEqual(evidence.corpus.coverage.run_classes, RUN_CLASSES);
  assert.deepEqual(
    evidence.reverse_result_unavailability,
    JSON.parse(fs.readFileSync(fixture.contractPath, "utf8")).reverse_result_unavailability,
  );
  assert.equal(evidence.corpus.coverage.groups, AMBIGUITY_CODES.length * PLACEMENT_CLASSES.length);
  assert.equal(evidence.totals.rows, fixture.rows.length);
  assert.equal(evidence.totals.runs, 2);
  assert.equal(evidence.totals.unknown_warnings, 0);
  assert.equal(evidence.determinism.byte_identical, true);
  const aggregateOne = fs.readFileSync(
    path.join(evidenceRoot, "runs", "run-1", "aggregate.jsonl"),
  );
  const aggregateTwo = fs.readFileSync(
    path.join(evidenceRoot, "runs", "run-2", "aggregate.jsonl"),
  );
  assert.deepEqual(aggregateOne, aggregateTwo);
  assert.equal(evidence.determinism.aggregate_sha256, sha256(aggregateOne));
});

test("ambiguity replay rejects references outside the Human IGH qualification scope", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-reference-scope-"));
  const fixture = buildFixture(workspace);
  refreshAmbiguityOracleContract(fixture, (contract) => {
    contract.references["mouse-bcr@1"] = contract.references["human-bcr@1"];
    contract.stderr_policy.allowlists["mouse-bcr@1"] = [];
  });

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reference scope drift/);
});

test("ambiguity replay accepts the ambiguity FASTA alphabet and rejects unsupported symbols", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-alphabet-"));
  const fixture = buildFixture(workspace);
  const manifest = JSON.parse(fs.readFileSync(fixture.manifestPath, "utf8"));
  const row = manifest.rows.find((entry) => entry.case.run_class === "raw-code");
  row.sequence = `X${row.sequence.slice(1)}`;
  row.sequence_digest = sha256(row.sequence);
  row.case.raw_input_sha256 = row.sequence_digest;
  const fasta = path.join(fixture.corpusRoot, `${row.organism}-${row.locus.toLowerCase()}.fa`);
  const original = fs.readFileSync(fasta, "utf8");
  fs.writeFileSync(fasta, original.replace(new RegExp(`>${row.id}\\n[^\\n]+`), `>${row.id}\n${row.sequence}`));
  manifest.files[path.basename(fasta)] = measurement(fasta);
  refreshCorpusMeasurements(fixture, manifest);
  const identity = JSON.parse(fs.readFileSync(fixture.identityPath, "utf8"));
  identity.files[path.basename(fasta)] = measurement(fasta);
  writeJson(fixture.identityPath, identity);
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.corpus.files[path.basename(fasta)] = measurement(fasta);
  contract.corpus.identity = { ...measurement(fixture.identityPath), path: fixture.identityPath };
  writeJson(fixture.contractPath, contract);

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /malformed row|invalid ambiguity sequence content/);
});

test("ambiguity replay rejects declared coverage that is not observed in corpus rows", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-coverage-"));
  const fixture = buildFixture(workspace);
  const manifest = JSON.parse(fs.readFileSync(fixture.manifestPath, "utf8"));
  manifest.coverage.placement_classes.push("junction");
  const contract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  contract.corpus.coverage = manifest.coverage;
  writeJson(fixture.contractPath, contract);
  refreshCorpusMeasurements(fixture, manifest);
  const identity = JSON.parse(fs.readFileSync(fixture.identityPath, "utf8"));
  identity.coverage = manifest.coverage;
  writeJson(fixture.identityPath, identity);
  const refreshedContract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
  refreshedContract.corpus.identity = {
    ...measurement(fixture.identityPath),
    path: fixture.identityPath,
  };
  writeJson(fixture.contractPath, refreshedContract);

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /placement coverage drift|coverage metadata does not match corpus rows/);
});

test("ambiguity replay evidence and failures do not disclose controlled sequences", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-redaction-"));
  const fixture = buildFixture(workspace);
  const controlledSequence = fixture.rows[0].sequence;
  const evidenceRoot = path.join(workspace, "evidence");

  const success = runReplay(fixture, evidenceRoot);
  assert.equal(success.status, 0, success.stderr);
  const evidence = fs.readFileSync(path.join(evidenceRoot, "oracle-manifest.json"), "utf8");
  const summary = fs.readFileSync(path.join(evidenceRoot, "SUMMARY.md"), "utf8");
  assert.equal(evidence.includes(controlledSequence), false);
  assert.equal(summary.includes(controlledSequence), false);
  assert.equal(success.stdout.includes(controlledSequence), false);
  assert.equal(success.stderr.includes(controlledSequence), false);

  const manifest = JSON.parse(fs.readFileSync(fixture.manifestPath, "utf8"));
  manifest.rows[0].sequence_digest = "0".repeat(64);
  refreshCorpusMeasurements(fixture, manifest);
  const failure = runReplay(fixture, path.join(workspace, "failed-evidence"));
  assert.notEqual(failure.status, 0);
  assert.equal(failure.stdout.includes(controlledSequence), false);
  assert.equal(failure.stderr.includes(controlledSequence), false);
});

test("ambiguity replay redacts a failed child's controlled stderr while retaining it only in controlled staging", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-child-redaction-"));
  const fixture = buildFixture(workspace);
  const controlledSequence = fixture.rows[0].sequence;
  writeFailingAnnotator(fixture.executable, controlledSequence);
  refreshAmbiguityOracleContract(fixture, (contract) => {
    refreshFixtureExecutableIdentity(fixture, contract);
  });
  const evidenceRoot = path.join(workspace, "failed-evidence");

  const failure = runReplay(fixture, evidenceRoot);

  assert.notEqual(failure.status, 0);
  assert.equal(failure.stdout.includes(controlledSequence), false);
  assert.equal(failure.stderr.includes(controlledSequence), false);
  assert.match(failure.stderr, /stderr SHA-256 [0-9a-f]{64}/);
  assert.equal(fs.existsSync(evidenceRoot), false);
  const retainedStaging = fs.readdirSync(workspace).filter((entry) =>
    entry.startsWith(".failed-evidence.staging-"),
  );
  assert.equal(retainedStaging.length, 1);
  const retainedStderr = fs.readFileSync(
    path.join(
      workspace,
      retainedStaging[0],
      "runs",
      "run-1",
      "jobs",
      fixture.rows[0].id,
      "stderr.raw.log",
    ),
    "utf8",
  );
  assert.equal(retainedStderr.includes(controlledSequence), true);
  fs.rmSync(workspace, { force: true, recursive: true });
});

test("ambiguity replay redacts rejected stderr line content", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-stderr-redaction-"));
  const fixture = buildFixture(workspace);
  const controlledSequence = fixture.rows[0].sequence;
  const source = fs.readFileSync(fixture.executable, "utf8").replace(
    'process.stderr.write("[Tue Nov 24 05:24:39 2026] Start to annotate assemblies.\\n");',
    `process.stderr.write(${JSON.stringify(controlledSequence)} + "\\n");`,
  );
  fs.writeFileSync(fixture.executable, source, { mode: 0o755 });
  refreshAmbiguityOracleContract(fixture, (contract) => {
    refreshFixtureExecutableIdentity(fixture, contract);
  });

  const failure = runReplay(fixture, path.join(workspace, "failed-evidence"));

  assert.notEqual(failure.status, 0);
  assert.equal(failure.stderr.includes(controlledSequence), false);
  assert.match(failure.stderr, /stderr line lacks the pinned TRUST4 timestamp prefix/);
  const retainedStaging = fs.readdirSync(workspace).find((entry) =>
    entry.startsWith(".failed-evidence.staging-"),
  );
  assert.notEqual(retainedStaging, undefined);
  const retainedStderr = fs.readFileSync(
    path.join(
      workspace,
      retainedStaging,
      "runs",
      "run-1",
      "jobs",
      fixture.rows[0].id,
      "stderr.raw.log",
    ),
    "utf8",
  );
  assert.equal(retainedStderr.includes(controlledSequence), true);
  fs.rmSync(workspace, { force: true, recursive: true });
});

test("ambiguity replay rejects unsupported reverse-result oracle output", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-result-orientation-"));
  const fixture = buildFixture(workspace);
  const source = fs.readFileSync(fixture.executable, "utf8").replace('rev_comp: "F"', 'rev_comp: "T"');
  fs.writeFileSync(fixture.executable, source, { mode: 0o755 });
  refreshAmbiguityOracleContract(fixture, (contract) => {
    refreshFixtureExecutableIdentity(fixture, contract);
  });

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsupported reverse result/);
});

test("ambiguity replay rejects reverse-result unavailability evidence with a discovered reverse result", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-unavailability-result-"));
  const fixture = buildFixture(workspace);
  refreshAmbiguityOracleContract(fixture, (contract) => {
    const search = contract.reverse_result_unavailability.searches[0];
    search.reverse_results = 1;
    search.empty_rev_comp_results -= 1;
  });

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reverse-result unavailability search must report zero reverse results/);
});

test("ambiguity replay rejects reverse-result unavailability evidence that omits either search", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-unavailability-searches-"));
  const fixture = buildFixture(workspace);
  refreshAmbiguityOracleContract(fixture, (contract) => {
    contract.reverse_result_unavailability.searches.pop();
  });

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reverse-result unavailability search set drift/);
});

test("ambiguity replay rejects a broken raw-code explicit-N unchanged-source triplet", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-triplet-"));
  const fixture = buildFixture(workspace);
  const manifest = JSON.parse(fs.readFileSync(fixture.manifestPath, "utf8"));
  const groupId = manifest.rows[0].case.group_id;
  manifest.rows = manifest.rows.filter(
    (row) => !(row.case.group_id === groupId && row.case.run_class === "explicit-n"),
  );
  manifest.summary.records = manifest.rows.length;
  refreshCorpusMeasurements(fixture, manifest);
  const identity = JSON.parse(fs.readFileSync(fixture.identityPath, "utf8"));
  identity.records = manifest.rows.length;
  writeJson(fixture.identityPath, identity);
  refreshAmbiguityOracleContract(fixture, (contract) => {
    contract.corpus.records = manifest.rows.length;
    contract.corpus.identity = { ...measurement(fixture.identityPath), path: fixture.identityPath };
  });

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /group control coverage drift/);
});

test("ambiguity replay rejects a corpus FASTA that no longer reproduces manifest rows", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-ambiguity-fasta-binding-"));
  const fixture = buildFixture(workspace);
  const manifest = JSON.parse(fs.readFileSync(fixture.manifestPath, "utf8"));
  const row = manifest.rows[0];
  const fasta = path.join(fixture.corpusRoot, `${row.organism}-${row.locus.toLowerCase()}.fa`);
  const original = fs.readFileSync(fasta, "utf8");
  fs.writeFileSync(
    fasta,
    original.replace(
      new RegExp(`>${row.id}\\n[^\\n]+`),
      `>${row.id}\n${row.sequence.slice(0, -1)}${row.sequence.at(-1) === "A" ? "C" : "A"}`,
    ),
  );
  manifest.files[path.basename(fasta)] = measurement(fasta);
  refreshCorpusMeasurements(fixture, manifest);
  const identity = JSON.parse(fs.readFileSync(fixture.identityPath, "utf8"));
  identity.files[path.basename(fasta)] = measurement(fasta);
  writeJson(fixture.identityPath, identity);
  refreshAmbiguityOracleContract(fixture, (contract) => {
    contract.corpus.files[path.basename(fasta)] = measurement(fasta);
    contract.corpus.identity = { ...measurement(fixture.identityPath), path: fixture.identityPath };
  });

  const result = runReplay(fixture, path.join(workspace, "evidence"));

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /FASTA\/manifest sequence mismatch/);
});

test("ambiguity corpus generator and replay reject unknown CLI flags, approved root output, invalid UTF-8, unsafe filenames, and reordered FASTAs", () => {
  const workspace = fs.mkdtempSync("/data/tmp/opencode/cdr3po-ambiguity-hardening-");
  try {
    const genFixture = buildGeneratorFixture(workspace);
    const unknownGen = spawnSync(
      process.execPath,
      [
        GENERATOR,
        "--source-manifest", genFixture.sourceManifest,
        "--oracle-aggregate", genFixture.oracleAggregate,
        "--output-root", path.join(workspace, "gen-out"),
        "--extra-flag", "1",
      ],
      { encoding: "utf8" },
    );
    assert.equal(unknownGen.status, 1);
    assert.match(unknownGen.stderr, /unknown argument: --extra-flag/);

    const rootOutputGen = spawnSync(
      process.execPath,
      [
        GENERATOR,
        "--source-manifest", genFixture.sourceManifest,
        "--oracle-aggregate", genFixture.oracleAggregate,
        "--output-root", "/data/tmp/opencode",
      ],
      { encoding: "utf8" },
    );
    assert.equal(rootOutputGen.status, 1);
    assert.match(rootOutputGen.stderr, /must remain under \/data\/tmp\/opencode/);

    const fixture = buildFixture(workspace);
    const unknownReplay = spawnSync(
      process.execPath,
      [
        REPLAY,
        "--contract", fixture.contractPath,
        "--corpus-root", fixture.corpusRoot,
        "--evidence-root", path.join(workspace, "ev-unknown"),
        "--executable", fixture.executable,
        "--human-reference", fixture.references.human,
        "--bogus", "value",
      ],
      { encoding: "utf8" },
    );
    assert.equal(unknownReplay.status, 1);
    assert.match(unknownReplay.stderr, /unknown argument: --bogus/);

    const badUtf8Contract = path.join(workspace, "bad-utf8.json");
    fs.writeFileSync(badUtf8Contract, Buffer.from([0x7b, 0xff, 0x7d]));
    const utf8Replay = spawnSync(
      process.execPath,
      [
        REPLAY,
        "--contract", badUtf8Contract,
        "--corpus-root", fixture.corpusRoot,
        "--evidence-root", path.join(workspace, "ev-utf8"),
        "--executable", fixture.executable,
        "--human-reference", fixture.references.human,
      ],
      { encoding: "utf8" },
    );
    assert.equal(utf8Replay.status, 1);
    assert.match(utf8Replay.stderr, /invalid UTF-8/);

    const approvedRootReplay = runReplay(fixture, workspace);
    assert.equal(approvedRootReplay.status, 1);
    assert.match(approvedRootReplay.stderr, /evidence root is outside approved controlled roots/);

    const traversalContract = JSON.parse(fs.readFileSync(fixture.contractPath, "utf8"));
    traversalContract.corpus.files["../escape.fa"] = { bytes: 1, sha256: "0".repeat(64) };
    const traversalPath = path.join(workspace, "traversal.json");
    writeJson(traversalPath, traversalContract);
    const traversalReplay = spawnSync(
      process.execPath,
      [
        REPLAY,
        "--contract", traversalPath,
        "--corpus-root", fixture.corpusRoot,
        "--evidence-root", path.join(workspace, "ev-traversal"),
        "--executable", fixture.executable,
        "--human-reference", fixture.references.human,
      ],
      { encoding: "utf8" },
    );
    assert.equal(traversalReplay.status, 1);
    assert.match(traversalReplay.stderr, /unsafe ambiguity corpus filename/);

    // Reordered FASTA entries relative to manifest.rows
    const manifest = JSON.parse(fs.readFileSync(fixture.manifestPath, "utf8"));
    const fastaPath = path.join(fixture.corpusRoot, "human-igh.fa");
    const reversedFasta = [...manifest.rows].reverse().map((row) => `>${row.id}\n${row.sequence}\n`).join("");
    fs.writeFileSync(fastaPath, reversedFasta);
    manifest.files["human-igh.fa"] = measurement(fastaPath);
    refreshCorpusMeasurements(fixture, manifest);
    const identity = JSON.parse(fs.readFileSync(fixture.identityPath, "utf8"));
    identity.files["human-igh.fa"] = measurement(fastaPath);
    writeJson(fixture.identityPath, identity);
    refreshAmbiguityOracleContract(fixture, (contract) => {
      contract.corpus.files["human-igh.fa"] = measurement(fastaPath);
      contract.corpus.identity = { ...measurement(fixture.identityPath), path: fixture.identityPath };
    });
    const reorderedReplay = runReplay(fixture, path.join(workspace, "ev-reordered"));
    assert.equal(reorderedReplay.status, 1);
    assert.match(reorderedReplay.stderr, /coverage or ordering mismatch/);

    // Path-traversal row ID rejected before creating any job directory (H3).
    const badIdDir = path.join(workspace, "bad-id-case");
    fs.mkdirSync(badIdDir, { recursive: true });
    const badIdFixture = buildFixture(badIdDir);
    const badManifest = JSON.parse(fs.readFileSync(badIdFixture.manifestPath, "utf8"));
    badManifest.rows[0].id = "../../escaped";
    const badFasta = path.join(badIdFixture.corpusRoot, "human-igh.fa");
    fs.writeFileSync(badFasta, badManifest.rows.map((row) => `>${row.id}\n${row.sequence}\n`).join(""));
    badManifest.files["human-igh.fa"] = measurement(badFasta);
    refreshCorpusMeasurements(badIdFixture, badManifest);
    const badIdentity = JSON.parse(fs.readFileSync(badIdFixture.identityPath, "utf8"));
    badIdentity.files["human-igh.fa"] = measurement(badFasta);
    writeJson(badIdFixture.identityPath, badIdentity);
    refreshAmbiguityOracleContract(badIdFixture, (contract) => {
      contract.corpus.files["human-igh.fa"] = measurement(badFasta);
      contract.corpus.identity = { ...measurement(badIdFixture.identityPath), path: badIdFixture.identityPath };
    });
    const badIdReplay = runReplay(badIdFixture, path.join(workspace, "bad-id-case", "ev-bad-id"));
    assert.equal(badIdReplay.status, 1);
    assert.match(badIdReplay.stderr, /invalid row ID/);
    assert.equal(fs.existsSync(path.join(workspace, "escaped")), false);

    // verifyDependencies rejects unexpected extra shared libraries and unresolved not-found libraries (M5).
    const trueReal = fs.realpathSync.native("/usr/bin/true");
    const lddTrue = spawnSync("/usr/bin/ldd", [trueReal], { encoding: "utf8" });
    assert.equal(lddTrue.status, 0);
    const libcMatch = lddTrue.stdout.match(/libc\.so\.6\s+=>\s+(\/\S+)\s+\(/);
    assert.ok(libcMatch, "expected libc.so.6 in ldd /usr/bin/true");
    const libcPath = libcMatch[1];
    const depsDir = path.join(workspace, "deps-case");
    fs.mkdirSync(depsDir, { recursive: true });
    const depFixture = buildFixture(depsDir);
    refreshAmbiguityOracleContract(depFixture, (contract) => {
      contract.oracle.executable = measurement(trueReal);
      contract.reverse_result_unavailability.oracle.executable = contract.oracle.executable;
      contract.oracle.environment.dependencies = [
        { name: "libc.so.6", soname: "libc.so.6", ...measurement(libcPath) },
      ];
    });
    const extraDepReplay = spawnSync(
      process.execPath,
      [
        REPLAY,
        "--contract", depFixture.contractPath,
        "--corpus-root", depFixture.corpusRoot,
        "--evidence-root", path.join(workspace, "deps-case", "ev-extra"),
        "--executable", trueReal,
        "--human-reference", depFixture.references.human,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(extraDepReplay.status, 1);
    assert.match(extraDepReplay.stderr, /unexpected runtime dependency/);

    const nodeReal = fs.realpathSync.native(process.execPath);
    const nodeLdd = spawnSync("/usr/bin/ldd", [nodeReal], { encoding: "utf8" });
    if (nodeLdd.status === 0 && /libnode\.so\./.test(nodeLdd.stdout)) {
      const isolatedBin = path.join(workspace, "deps-case", "isolated-node");
      fs.copyFileSync(nodeReal, isolatedBin);
      fs.chmodSync(isolatedBin, 0o755);
      refreshAmbiguityOracleContract(depFixture, (contract) => {
        contract.oracle.executable = measurement(isolatedBin);
        contract.reverse_result_unavailability.oracle.executable = contract.oracle.executable;
        contract.oracle.environment.dependencies = [
          { name: "libc.so.6", soname: "libc.so.6", ...measurement(libcPath) },
        ];
      });
      const missingDepReplay = spawnSync(
        process.execPath,
        [
          REPLAY,
          "--contract", depFixture.contractPath,
          "--corpus-root", depFixture.corpusRoot,
          "--evidence-root", path.join(workspace, "deps-case", "ev-missing"),
          "--executable", isolatedBin,
          "--human-reference", depFixture.references.human,
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
      assert.equal(missingDepReplay.status, 1);
      assert.match(missingDepReplay.stderr, /unresolved runtime dependency:.*not found/);
    }
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});

test("H12/M18: ambiguity replay and generator reject dangling symlinks and accept ..-prefixed output paths", () => {
  const workspace = fs.mkdtempSync(path.join("/data/tmp/opencode", "cdr3po-ambig-h12-m18-"));
  try {
    const replayDir = path.join(workspace, "replay-fixture");
    const genDir = path.join(workspace, "gen-fixture");
    fs.mkdirSync(replayDir, { recursive: true });
    fs.mkdirSync(genDir, { recursive: true });
    const fixture = buildFixture(replayDir);
    const genFixture = buildGeneratorFixture(genDir);

    const danglingReplayLink = path.join(replayDir, "dangling-out");
    fs.symlinkSync(path.join(replayDir, "missing-target"), danglingReplayLink);
    for (const target of [danglingReplayLink, path.join(danglingReplayLink, "child")]) {
      const replayRes = runReplay(fixture, target);
      assert.equal(replayRes.status, 1);
      assert.match(replayRes.stderr, /evidence root contains a symbolic-link component/);
    }

    const danglingGenLink = path.join(genDir, "dangling-out");
    fs.symlinkSync(path.join(genDir, "missing-target"), danglingGenLink);
    for (const target of [danglingGenLink, path.join(danglingGenLink, "child")]) {
      const genRes = runGenerator(genFixture, target);
      assert.equal(genRes.status, 1);
      assert.match(genRes.stderr, /ambiguity corpus output contains a symbolic-link component/);
    }

    const dotDotEvidence = path.join(replayDir, "..evidence-ok");
    const okReplay = runReplay(fixture, dotDotEvidence);
    assert.equal(okReplay.status, 0, okReplay.stderr);
    assert.ok(fs.existsSync(path.join(dotDotEvidence, "oracle-manifest.json")));

    const dotDotCorpus = path.join(genDir, "..corpus-ok");
    const okGen = runGenerator(genFixture, dotDotCorpus);
    assert.equal(okGen.status, 0, okGen.stderr);
    assert.ok(fs.existsSync(path.join(dotDotCorpus, "manifest.json")));
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});
