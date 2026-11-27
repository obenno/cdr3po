import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const PREPARE = path.join(ROOT, "qualification", "candidate", "prepare.mjs");
const AMBIGUITY_CODES = [..."RYSWKMBDHVN"];
const AMBIGUITY_RUN_CLASSES = ["raw-code", "explicit-n", "unchanged-source"];
const AMBIGUITY_PLACEMENT_CLASSES = [
  "unaligned-flank",
  "v-overlap",
  "kmer-interior",
  "kmer-boundary",
  "cdr1",
  "cdr2",
  "junction",
  "j-overlap",
];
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

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function reverseResultUnavailability({ executable, reference }) {
  return {
    approved_reverse_result_source_available: false,
    cases: { bytes: 81001, sha256: "b".repeat(64) },
    environment: { LC_ALL: "C", TZ: "UTC" },
    oracle: {
      commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
      executable,
      version: "v1.1.10",
    },
    reference: {
      bytes: reference.bytes,
      id: "human-bcr@1",
      sha256: reference.sha256,
    },
    schema: "cdr3po.reverse-result-unavailability/1",
    searched_result_orientation_class: "reverse-result",
    searches: [
      {
        arguments: DEFAULT_ORIENTATION_SEARCH_ARGUMENTS,
        checked: 600,
        empty_rev_comp_results: 157,
        forward_results: 443,
        id: "qualification-natural-v1-default",
        original_inputs: 300,
        results: { bytes: 111698, sha256: "c".repeat(64) },
        reverse_complement_inputs: 300,
        reverse_results: 0,
        summary: { bytes: 970, sha256: "d".repeat(64) },
      },
      {
        arguments: NEED_REVERSE_COMPLEMENT_SEARCH_ARGUMENTS,
        checked: 600,
        empty_rev_comp_results: 0,
        forward_results: 600,
        id: "qualification-natural-v1-need-reverse-complement",
        original_inputs: 300,
        results: { bytes: 189115, sha256: "e".repeat(64) },
        reverse_complement_inputs: 300,
        reverse_results: 0,
        summary: { bytes: 957, sha256: "f".repeat(64) },
      },
    ],
    status: "NO_APPROVED_REVERSE_RESULT_SOURCE_FOUND",
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(canonical(value), null, 2)}\n`);
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function createFixture(workspace, { candidateExtraPath = null } = {}) {
  const source = path.join(workspace, "source-repository");
  fs.mkdirSync(source);
  run("git", ["init", "-q"], source);
  run("git", ["config", "user.email", "qualification@example.invalid"], source);
  run("git", ["config", "user.name", "Qualification Fixture"], source);
  fs.writeFileSync(path.join(source, "pixi.toml"), "[workspace]\nname='fixture'\nchannels=[]\nplatforms=['linux-64']\n");
  fs.writeFileSync(path.join(source, "pixi.lock"), "fixture-lock\n");
  fs.writeFileSync(path.join(source, "Cargo.toml"), "[package]\nname='fixture'\nversion='0.1.0'\n");
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({ name: "@obenno/cdr3po", version: "0.1.0" }));
  fs.mkdirSync(path.join(source, "docs"));
  fs.writeFileSync(path.join(source, "docs", "reference-packs.md"), "fixture résumé π\n");
  fs.mkdirSync(path.join(source, "src"));
  fs.writeFileSync(path.join(source, "src", "lib.rs"), "pub fn fixture() {}\n");
  if (candidateExtraPath !== null) {
    const extraPath = path.join(source, candidateExtraPath);
    fs.mkdirSync(path.dirname(extraPath), { recursive: true });
    fs.writeFileSync(extraPath, "candidate integration source\n");
  }
  run("git", ["add", "."], source);
  run("git", ["commit", "-qm", "fixture source"], source);
  const commit = run("git", ["rev-parse", "HEAD"], source);
  const tree = run("git", ["rev-parse", "HEAD^{tree}"], source);
  fs.mkdirSync(path.join(source, "examples", "browser"), { recursive: true });
  fs.writeFileSync(path.join(source, "examples", "browser", "README.md"), "fixture browser example\n");
  run("git", ["add", "."], source);
  run("git", ["commit", "-qm", "fixture excluded browser integration"], source);
  const integrationBase = run("git", ["rev-parse", "HEAD"], source);
  const integrationTree = run("git", ["rev-parse", "HEAD^{tree}"], source);

  const packageArchive = path.join(workspace, "archive", "package");
  for (const directory of ["docs", "npm/dist", "references"]) {
    fs.mkdirSync(path.join(packageArchive, directory), { recursive: true });
  }
  fs.writeFileSync(path.join(packageArchive, "docs/reference-packs.md"), "fixture résumé π\n");
  fs.writeFileSync(path.join(packageArchive, "package.json"), JSON.stringify({ name: "@obenno/cdr3po", version: "0.1.0" }));
  fs.writeFileSync(path.join(packageArchive, "npm/dist/direct.js"), "export const fixture = true;\n");
  fs.writeFileSync(path.join(packageArchive, "npm/dist/worker.js"), "export const fixture = true;\n");
  fs.writeFileSync(path.join(packageArchive, "npm/dist/cdr3po.wasm"), "fixture-wasm\n");
  fs.writeFileSync(path.join(packageArchive, "references/human-bcr@1.fa.gz"), "human\n");
  fs.writeFileSync(path.join(packageArchive, "references/mouse-bcr@1.fa.gz"), "mouse\n");
  const referencePacks = {
    human: {
      compressed: measurement(path.join(packageArchive, "references/human-bcr@1.fa.gz")),
      id: "human-bcr@1",
      raw: { bytes: 101, records: 3, sha256: "1".repeat(64) },
    },
    mouse: {
      compressed: measurement(path.join(packageArchive, "references/mouse-bcr@1.fa.gz")),
      id: "mouse-bcr@1",
      raw: { bytes: 202, records: 4, sha256: "2".repeat(64) },
    },
  };
  writeJson(path.join(packageArchive, "references/manifest.json"), {
    package: { name: "@obenno/cdr3po", version: "0.1.0" },
    packageVersion: "0.1.0",
    packs: [
      {
        compressed: referencePacks.human.compressed,
        id: referencePacks.human.id,
        profile: "human-bcr",
        raw: referencePacks.human.raw,
        researchOnly: true,
        rightsDecision: "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
      },
      {
        compressed: referencePacks.mouse.compressed,
        id: referencePacks.mouse.id,
        profile: "mouse-bcr",
        raw: referencePacks.mouse.raw,
        researchOnly: true,
        rightsDecision: "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
      },
    ],
    publication: {
      researchOnly: true,
      status: "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
    },
    schema: "cdr3po.reference-manifest/1",
  });
  const stageReceipt = path.join(workspace, "stage-receipt.json");
  const paths = [
    "docs/reference-packs.md",
    "npm/dist/cdr3po.wasm",
    "npm/dist/direct.js",
    "npm/dist/worker.js",
    "package.json",
    "references/human-bcr@1.fa.gz",
    "references/manifest.json",
    "references/mouse-bcr@1.fa.gz",
  ];
  writeJson(stageReceipt, {
    files: paths.map((relative) => ({ path: relative, ...measurement(path.join(packageArchive, relative)) })),
    package: {
      name: "@obenno/cdr3po",
      publicationStatus: "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
      researchOnly: true,
      version: "0.1.0",
    },
    paths,
    schema: "cdr3po.controlled-package-stage/1",
  });
  const candidate = path.join(workspace, "candidate.tgz");
  run("tar", ["-czf", candidate, "-C", path.join(workspace, "archive"), "package"], workspace);
  const candidateBytes = fs.readFileSync(candidate);
  const receipt = path.join(workspace, "candidate-receipt.json");
  writeJson(receipt, {
    artifact: {
      entryCount: paths.length,
      integrity: `sha512-${crypto.createHash("sha512").update(candidateBytes).digest("base64")}`,
      package: "@obenno/cdr3po",
      path: candidate,
      sha1: crypto.createHash("sha1").update(candidateBytes).digest("hex"),
      sha256: sha256(candidateBytes),
      sha512: crypto.createHash("sha512").update(candidateBytes).digest("hex"),
      size: candidateBytes.length,
      version: "0.1.0",
    },
    policy: {
      publicationStatus: "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
      researchOnly: true,
      useLimitation: "not-validated-for-clinical-diagnosis-or-treatment",
    },
    source: { commit, repository: "fixture/cdr3po", tree },
    staging: { receipt: stageReceipt, receiptSha256: measurement(stageReceipt).sha256 },
    toolchain: {
      bun: "fixture-bun",
      cargo: "fixture-cargo",
      chrome: "fixture-chrome",
      node: "fixture-node",
      npm: "fixture-npm",
      pixi: "fixture-pixi",
      rustc: "fixture-rustc",
      wasmTools: "fixture-wasm-tools",
    },
  });

  const corpus = path.join(workspace, "corpus");
  fs.mkdirSync(corpus);
  const rows = [
    { id: "fixture-human-igh-001", locus: "IGH", organism: "human", sequence: "ACGT", sequence_digest: sha256("ACGT") },
    { id: "fixture-mouse-igk-001", locus: "IGK", organism: "mouse", sequence: "TGCA", sequence_digest: sha256("TGCA") },
  ];
  fs.writeFileSync(path.join(corpus, "human-igh.fa"), ">fixture-human-igh-001\nACGT\n");
  fs.writeFileSync(path.join(corpus, "mouse-igk.fa"), ">fixture-mouse-igk-001\nTGCA\n");
  const corpusManifest = path.join(corpus, "manifest.json");
  const sourceManifest = path.join(workspace, "corpus-sources.json");
  const selectionImplementation = path.join(workspace, "corpus-replay.mjs");
  fs.writeFileSync(selectionImplementation, "export const fixtureSelection = true;\n");
  writeJson(sourceManifest, {
    corpus_id: "qualification-fixture-v1",
    schema: "cdr3po.qualification-corpus-sources/1",
  });
  writeJson(corpusManifest, {
    corpus_id: "qualification-fixture-v1",
    files: {
      "human-igh.fa": measurement(path.join(corpus, "human-igh.fa")),
      "mouse-igk.fa": measurement(path.join(corpus, "mouse-igk.fa")),
    },
    rows,
    schema: "cdr3po.qualification-corpus/1",
    selection: {
      implementation: {
        path: "qualification/corpus/replay.mjs",
        sha256: measurement(selectionImplementation).sha256,
      },
      source_manifest_sha256: measurement(sourceManifest).sha256,
    },
    summary: { records: 2, strata: { "human-IGH": 1, "mouse-IGK": 1 } },
  });
  const corpusIdentity = path.join(workspace, "corpus-identity.json");
  writeJson(corpusIdentity, {
    corpus_id: "qualification-fixture-v1",
    records: 2,
    schema: "cdr3po.qualification-corpus-identity/1",
    selection_implementation_sha256: measurement(selectionImplementation).sha256,
    source_manifest_sha256: measurement(sourceManifest).sha256,
    strata: { "human-IGH": 1, "mouse-IGK": 1 },
  });
  const aggregate = path.join(workspace, "aggregate.jsonl");
  fs.writeFileSync(aggregate, `${rows.map((row) => JSON.stringify({ fields: {}, id: row.id, schema: "fixture" })).join("\n")}\n`);
  const oracleContract = path.join(workspace, "oracle-contract.json");
  writeJson(oracleContract, {
    comparator: {
      fields: [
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
      ],
      numeric_fields: ["v_identity", "j_identity"],
      schema: "cdr3po.trust4-oracle-comparator/1",
      typed_absence: { source: "empty AIRR field", value: null },
    },
    schema: "cdr3po.trust4-oracle-contract/1",
  });
  const oracle = path.join(workspace, "oracle.json");
  writeJson(oracle, {
    comparator: JSON.parse(fs.readFileSync(oracleContract, "utf8")).comparator,
    corpus: {
      id: "qualification-fixture-v1",
      identity: measurement(corpusIdentity),
      manifest: measurement(corpusManifest),
      records: 2,
      strata: { "human-IGH": 1, "mouse-IGK": 1 },
    },
    determinism: {
      aggregate_sha256: measurement(aggregate).sha256,
      byte_identical: true,
      canonical_evidence_identity: { bytes: 1, sha256: "c".repeat(64) },
    },
    invocation: {
      arguments: ["-f", "{reference}", "-a", "{query}", "--fasta", "--noImpute", "--outputFormat", "1", "-t", "1", "-o", "{output_prefix}"],
      environment: { LC_ALL: "C", TZ: "UTC" },
      isolation: "one-query-per-new-job-directory",
      stdout: "one AIRR header plus one result row",
      threads: 1,
    },
    limitations: { publication_authorized: false, research_only: true },
    oracle: {
      commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
      environment: {
        dependencies: [],
        host: {
          architecture: "x86_64",
          kernel_release: "fixture-kernel",
          libc: "fixture-libc",
          os_release_sha256: "d".repeat(64),
          platform: "linux",
        },
        lock: { bytes: 1, sha256: "e".repeat(64) },
        manifest: { bytes: 1, sha256: "f".repeat(64) },
        package: { build: "fixture-build", bytes: 1, sha256: "0".repeat(64), version: "1.1.10" },
      },
      executable: { bytes: 1, sha256: "a".repeat(64) },
      source: { tag: "v1.1.10" },
      version: "v1.1.10",
    },
    oracle_contract: measurement(oracleContract),
    references: {
      [referencePacks.human.id]: { bytes: referencePacks.human.raw.bytes, organism: "human", records: referencePacks.human.raw.records, sha256: referencePacks.human.raw.sha256 },
    },
    schema: "cdr3po.trust4-oracle-evidence/1",
    status: "DETERMINISTIC_ORACLE_EVIDENCE",
    totals: { rows: 2, runs: 2, unknown_warnings: 0 },
  });

  const ambiguityCorpus = path.join(workspace, "ambiguity-corpus");
  fs.mkdirSync(ambiguityCorpus);
  const ambiguitySource = "A".repeat(320);
  const ambiguityPlacementIndexes = new Map([
    ["unaligned-flank", 1],
    ["v-overlap", 2],
    ["kmer-interior", 5],
    ["kmer-boundary", 9],
    ["cdr1", 103],
    ["cdr2", 250],
    ["junction", 273],
    ["j-overlap", 283],
  ]);
  const ambiguityRows = AMBIGUITY_PLACEMENT_CLASSES.flatMap((placementClass) =>
    AMBIGUITY_CODES.flatMap((code) => {
      const mutationIndex = ambiguityPlacementIndexes.get(placementClass);
      const rawSequence = `${ambiguitySource.slice(0, mutationIndex)}${code}${ambiguitySource.slice(mutationIndex + 1)}`;
      const explicitNSequence = `${ambiguitySource.slice(0, mutationIndex)}N${ambiguitySource.slice(mutationIndex + 1)}`;
      const groupId = placementClass === "cdr2"
        ? `ambiguity-v1-existing-probe-${code.toLowerCase()}`
        : `fixture-${code.toLowerCase()}-forward-result-${placementClass}`;
      const commonCase = {
        code,
        explicit_n_sha256: sha256(explicitNSequence),
        group_id: groupId,
        mutation_index_zero_based: mutationIndex,
        placement_class: placementClass,
        raw_input_sha256: sha256(rawSequence),
        result_orientation_class: "forward-result",
        source_base: ambiguitySource[mutationIndex],
        source_row_id: placementClass === "cdr2"
          ? "natural-v1-human-igh-001"
          : `fixture-source-${placementClass}`,
        source_sequence_sha256: sha256(ambiguitySource),
        unchanged_source_sha256: sha256(ambiguitySource),
      };
      return AMBIGUITY_RUN_CLASSES.map((runClass) => ({
        sequence: {
          "raw-code": rawSequence,
          "explicit-n": explicitNSequence,
          "unchanged-source": ambiguitySource,
        }[runClass],
        runClass,
      })).map(({ runClass, sequence }) => ({
        case: { ...commonCase, run_class: runClass },
        id: `${groupId}-${runClass}`,
        locus: "IGH",
        organism: "human",
        sequence,
        sequence_digest: sha256(sequence),
      }));
    }),
  );
  const ambiguityFastas = {
    "human-igh.fa": path.join(ambiguityCorpus, "human-igh.fa"),
  };
  for (const [filename, fasta] of Object.entries(ambiguityFastas)) {
    fs.writeFileSync(
      fasta,
      ambiguityRows
        .map((row) => `>${row.id}\n${row.sequence}\n`)
        .join(""),
    );
  }
  const ambiguityManifest = path.join(ambiguityCorpus, "manifest.json");
  const ambiguityCoverage = {
    codes: AMBIGUITY_CODES,
    groups: AMBIGUITY_CODES.length * AMBIGUITY_PLACEMENT_CLASSES.length,
    organism_locus_strata: ["human-IGH"],
    placement_classes: AMBIGUITY_PLACEMENT_CLASSES,
    result_orientation_classes: ["forward-result"],
    run_classes: AMBIGUITY_RUN_CLASSES,
  };
  writeJson(ambiguityManifest, {
    corpus_id: "ambiguity-fixture-v1",
    coverage: ambiguityCoverage,
    files: Object.fromEntries(
      Object.entries(ambiguityFastas).map(([filename, fasta]) => [filename, measurement(fasta)]),
    ),
    rows: ambiguityRows,
    schema: "cdr3po.ambiguity-conformance-corpus/1",
    summary: { records: ambiguityRows.length },
  });
  const ambiguityIdentity = path.join(workspace, "ambiguity-identity.json");
  writeJson(ambiguityIdentity, {
    corpus_id: "ambiguity-fixture-v1",
    coverage: ambiguityCoverage,
    files: {
      ...Object.fromEntries(
        Object.entries(ambiguityFastas).map(([filename, fasta]) => [filename, measurement(fasta)]),
      ),
      "manifest.json": measurement(ambiguityManifest),
    },
    records: ambiguityRows.length,
    schema: "cdr3po.ambiguity-conformance-identity/1",
  });
  const ambiguityAggregate = path.join(workspace, "ambiguity-aggregate.jsonl");
  fs.writeFileSync(
    ambiguityAggregate,
    `${ambiguityRows
      .map((row) => JSON.stringify({ fields: {}, id: row.id, schema: "fixture" }))
      .join("\n")}\n`,
  );
  const ambiguityOracle = path.join(workspace, "ambiguity-oracle.json");
  writeJson(ambiguityOracle, {
    comparator: JSON.parse(fs.readFileSync(oracleContract, "utf8")).comparator,
    corpus: {
      coverage: ambiguityCoverage,
      files: Object.fromEntries(
        Object.entries(ambiguityFastas).map(([filename, fasta]) => [filename, measurement(fasta)]),
      ),
      id: "ambiguity-fixture-v1",
      identity: measurement(ambiguityIdentity),
      manifest: measurement(ambiguityManifest),
      records: ambiguityRows.length,
    },
    determinism: {
      aggregate_sha256: measurement(ambiguityAggregate).sha256,
      byte_identical: true,
      canonical_evidence_identity: { bytes: 1, sha256: "b".repeat(64) },
    },
    invocation: {
      arguments: ["-f", "{reference}", "-a", "{query}", "--fasta", "--noImpute", "--outputFormat", "1", "-t", "1", "-o", "{output_prefix}"],
      environment: { LC_ALL: "C", TZ: "UTC" },
      isolation: "one-query-per-new-job-directory",
      stdout: "one AIRR header plus one result row",
      threads: 1,
    },
    limitations: { publication_authorized: false, research_only: true },
    oracle: {
      commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
      executable: { bytes: 1, sha256: "a".repeat(64) },
      source: { tag: "v1.1.10" },
      version: "v1.1.10",
    },
    oracle_contract: measurement(oracleContract),
    references: {
      [referencePacks.human.id]: { bytes: referencePacks.human.raw.bytes, organism: "human", records: referencePacks.human.raw.records, sha256: referencePacks.human.raw.sha256 },
      [referencePacks.mouse.id]: { bytes: referencePacks.mouse.raw.bytes, organism: "mouse", records: referencePacks.mouse.raw.records, sha256: referencePacks.mouse.raw.sha256 },
    },
    reverse_result_unavailability: reverseResultUnavailability({
      executable: { bytes: 1, sha256: "a".repeat(64) },
      reference: referencePacks.human.raw,
    }),
    schema: "cdr3po.trust4-ambiguity-oracle-evidence/1",
    status: "DETERMINISTIC_AMBIGUITY_ORACLE_EVIDENCE",
    totals: { rows: ambiguityRows.length, runs: 2, unknown_warnings: 0 },
  });

  const builder = path.join(workspace, "fixture-builder.mjs");
  const environmentCapture = path.join(workspace, "builder-environment.json");
  fs.writeFileSync(
    builder,
    `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
if (process.env.NODE_OPTIONS !== undefined || process.env.SHOULD_NOT_LEAK !== undefined) process.exit(91);
if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") process.exit(92);
fs.writeFileSync(${JSON.stringify(environmentCapture)}, JSON.stringify(process.env));
const values = new Map();
for (let index = 2; index < process.argv.length; index += 2) values.set(process.argv[index], process.argv[index + 1]);
const output = path.resolve(values.get("--output-root"));
fs.mkdirSync(path.join(output, "bin"), { recursive: true });
fs.mkdirSync(path.join(output, "lib"), { recursive: true });
fs.writeFileSync(path.join(output, "bin", "cdr3po"), "fixture native binary\\n", { mode: 0o755 });
fs.writeFileSync(path.join(output, "bin", "rust-library-runner"), "fixture Rust harness\\n", { mode: 0o755 });
fs.writeFileSync(path.join(output, "lib", "libcdr3po.rlib"), "fixture rlib\\n");
`,
    { mode: 0o755 },
  );
  return {
    aggregate,
    ambiguityAggregate,
    ambiguityIdentity,
    ambiguityManifest,
    ambiguityOracle,
    builder,
    environmentCapture,
    candidate,
    commit,
    corpusIdentity,
    corpusManifest,
    oracle,
    oracleContract,
    receipt,
    selectionImplementation,
    source,
    sourceManifest,
    stageReceipt,
    tree,
    integrationBase,
    integrationTree,
  };
}

function dualSuitePrepareArgs(fixture, output) {
  return [
    PREPARE,
    "--fixture",
    "--fixture-builder",
    fixture.builder,
    "--source-repository",
    fixture.source,
    "--integration-base",
    fixture.integrationBase,
    "--candidate",
    fixture.candidate,
    "--candidate-receipt",
    fixture.receipt,
    "--stage-receipt",
    fixture.stageReceipt,
    "--ambiguity-corpus-manifest",
    fixture.ambiguityManifest,
    "--ambiguity-corpus-identity",
    fixture.ambiguityIdentity,
    "--ambiguity-oracle-evidence",
    fixture.ambiguityOracle,
    "--ambiguity-oracle-contract",
    fixture.oracleContract,
    "--ambiguity-oracle-aggregate",
    fixture.ambiguityAggregate,
    "--regression-corpus-manifest",
    fixture.corpusManifest,
    "--regression-corpus-identity",
    fixture.corpusIdentity,
    "--regression-corpus-sources",
    fixture.sourceManifest,
    "--regression-corpus-selection",
    fixture.selectionImplementation,
    "--regression-oracle-evidence",
    fixture.oracle,
    "--regression-oracle-contract",
    fixture.oracleContract,
    "--regression-oracle-aggregate",
    fixture.aggregate,
    "--output-root",
    output,
    "--tooling-root",
    ROOT,
  ];
}

test("prepares independently identified ambiguity-conformance and ACGT-regression suites", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-dual-suite-"));
  const fixture = createFixture(workspace);
  const output = path.join(workspace, "prepared");

  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      NODE_OPTIONS: "--no-warnings",
      SHOULD_NOT_LEAK: "qualification-environment-sentinel",
    },
  });

  assert.equal(result.status, 0, result.stderr);
  const contract = JSON.parse(fs.readFileSync(path.join(output, "qualification-contract.json"), "utf8"));
  assert.equal(contract.schema, "cdr3po.candidate-qualification-contract/2");
  assert.deepEqual(Object.keys(contract.suites).sort(), ["acgt-regression", "ambiguity-conformance"]);
  assert.equal(contract.suites["ambiguity-conformance"].kind, "ambiguity-conformance");
  assert.equal(contract.suites["ambiguity-conformance"].corpus.id, "ambiguity-fixture-v1");
  assert.equal(
    contract.suites["ambiguity-conformance"].corpus.records,
    AMBIGUITY_CODES.length * AMBIGUITY_PLACEMENT_CLASSES.length * AMBIGUITY_RUN_CLASSES.length,
  );
  assert.deepEqual(
    contract.suites["ambiguity-conformance"].corpus.coverage.result_orientation_classes,
    ["forward-result"],
  );
  assert.deepEqual(
    contract.suites["ambiguity-conformance"].corpus.coverage.organism_locus_strata,
    ["human-IGH"],
  );
  assert.deepEqual(
    contract.suites["ambiguity-conformance"].corpus.identity,
    measurement(fixture.ambiguityIdentity),
  );
  assert.deepEqual(
    contract.suites["ambiguity-conformance"].reverse_result_unavailability,
    JSON.parse(fs.readFileSync(fixture.ambiguityOracle, "utf8")).reverse_result_unavailability,
  );
  assert.equal(contract.suites["acgt-regression"].kind, "acgt-regression");
  assert.equal(contract.suites["acgt-regression"].corpus.id, "qualification-fixture-v1");
  assert.deepEqual(
    contract.suites["acgt-regression"].corpus.identity,
    measurement(fixture.corpusIdentity),
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(fixture.environmentCapture, "utf8")), {
    LC_ALL: "C",
    TZ: "UTC",
  });
  for (const surface of Object.values(contract.surfaces)) {
    assert.equal(
      surface.inputs.some((input) => input.role === "subprocess-helper"),
      true,
    );
  }
  assert.deepEqual(
    contract.toolchain.subprocess_helper,
    measurement(path.join(ROOT, "qualification", "candidate", "subprocess.mjs")),
  );
});

test("preparation rejects ambiguity evidence whose reverse-result search reports a reverse result", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-reverse-result-"));
  const fixture = createFixture(workspace);
  const evidence = JSON.parse(fs.readFileSync(fixture.ambiguityOracle, "utf8"));
  evidence.reverse_result_unavailability.searches[0].reverse_results = 1;
  evidence.reverse_result_unavailability.searches[0].empty_rev_comp_results -= 1;
  writeJson(fixture.ambiguityOracle, evidence);
  const output = path.join(workspace, "prepared");

  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), {
    cwd: ROOT,
    encoding: "utf8",
  });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /reverse-result unavailability search must report zero reverse results/);
  assert.equal(fs.existsSync(output), false);
});

test("production preparation rejects synthetic ambiguity oracle evidence", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-production-evidence-"));
  const output = fs.mkdtempSync("/data/tmp/opencode/cdr3po-candidate-production-output-");
  fs.rmdirSync(output);
  try {
    const fixture = createFixture(workspace);
    const evidence = JSON.parse(fs.readFileSync(fixture.ambiguityOracle, "utf8"));
    evidence.schema = "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1";
    evidence.status = "SYNTHETIC_FIXTURE_EVIDENCE";
    writeJson(fixture.ambiguityOracle, evidence);
    const args = dualSuitePrepareArgs(fixture, output);
    args.splice(args.indexOf("--fixture"), 3);

    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /synthetic ambiguity oracle evidence requires explicit fixture preparation/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
    fs.rmSync(output, { force: true, recursive: true });
  }
});

test("preparation rejects ambiguity control rows whose shared group metadata drifts", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-ambiguity-group-"));
  const fixture = createFixture(workspace);
  const manifest = JSON.parse(fs.readFileSync(fixture.ambiguityManifest, "utf8"));
  const mutation = manifest.rows.find(
    (row) => row.case.code === "R" && row.case.run_class === "explicit-n",
  );
  mutation.case.source_row_id = "different-source-row";
  writeJson(fixture.ambiguityManifest, manifest);
  const identity = JSON.parse(fs.readFileSync(fixture.ambiguityIdentity, "utf8"));
  identity.files["manifest.json"] = measurement(fixture.ambiguityManifest);
  writeJson(fixture.ambiguityIdentity, identity);
  const oracle = JSON.parse(fs.readFileSync(fixture.ambiguityOracle, "utf8"));
  oracle.corpus.manifest = measurement(fixture.ambiguityManifest);
  oracle.corpus.identity = measurement(fixture.ambiguityIdentity);
  writeJson(fixture.ambiguityOracle, oracle);
  const output = path.join(workspace, "prepared");

  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), {
    cwd: ROOT,
    encoding: "utf8",
  });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /ambiguity conformance corpus group identity drift/);
  assert.equal(fs.existsSync(output), false);
});

test("preparation rejects legacy single-suite qualification arguments", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-preparation-"));
  const fixture = createFixture(workspace);
  const output = path.join(workspace, "prepared");
  const before = measurement(fixture.candidate);

  const result = spawnSync(
    process.execPath,
    [
      PREPARE,
      "--fixture",
      "--fixture-builder",
      fixture.builder,
      "--source-repository",
      fixture.source,
      "--integration-base",
      fixture.integrationBase,
      "--candidate",
      fixture.candidate,
      "--candidate-receipt",
      fixture.receipt,
      "--stage-receipt",
      fixture.stageReceipt,
      "--corpus-manifest",
      fixture.corpusManifest,
      "--corpus-identity",
      fixture.corpusIdentity,
      "--corpus-sources",
      fixture.sourceManifest,
      "--corpus-selection",
      fixture.selectionImplementation,
      "--oracle-evidence",
      fixture.oracle,
      "--oracle-contract",
      fixture.oracleContract,
      "--oracle-aggregate",
      fixture.aggregate,
      "--output-root",
      output,
      "--tooling-root",
      ROOT,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );

  assert.equal(result.status, 1, result.stdout);
  assert.deepEqual(measurement(fixture.candidate), before);
  assert.match(result.stderr, /missing required argument: --ambiguity-corpus-identity/);
  assert.equal(fs.existsSync(output), false);
});

test("preparation rejects qualification-relevant integration source drift", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-stale-source-"));
  const fixture = createFixture(workspace);
  fs.writeFileSync(path.join(fixture.source, "package.json"), JSON.stringify({
    name: "@obenno/cdr3po",
    version: "0.1.1",
  }));
  run("git", ["add", "package.json"], fixture.source);
  run("git", ["commit", "-qm", "stale package source"], fixture.source);
  const staleIntegration = run("git", ["rev-parse", "HEAD"], fixture.source);
  const output = path.join(workspace, "prepared");

  const result = spawnSync(
    process.execPath,
    [
      PREPARE,
      "--fixture",
      "--fixture-builder",
      fixture.builder,
      "--source-repository",
      fixture.source,
      "--integration-base",
      staleIntegration,
      "--candidate",
      fixture.candidate,
      "--candidate-receipt",
      fixture.receipt,
      "--stage-receipt",
      fixture.stageReceipt,
      ...dualSuitePrepareArgs(fixture, output).slice(dualSuitePrepareArgs(fixture, output).indexOf("--ambiguity-corpus-manifest")),
    ],
    { cwd: ROOT, encoding: "utf8" },
  );

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /sealed candidate is stale against qualification-relevant integration source/);
  assert.equal(fs.existsSync(output), false);
});

test("preparation treats unchanged metadata as unchanged", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-unchanged-metadata-"));
  const fixture = createFixture(workspace);
  const output = path.join(workspace, "prepared");

  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), {
    cwd: ROOT,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  const contract = JSON.parse(fs.readFileSync(path.join(output, "qualification-contract.json"), "utf8"));
  assert.deepEqual(contract.source_reconciliation.packaging_metadata_only, []);
});

test("preparation reports changed but qualification-equivalent metadata", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-metadata-only-"));
  const fixture = createFixture(workspace);
  fs.appendFileSync(path.join(fixture.source, "Cargo.toml"), 'exclude = ["examples/browser/**"]\n');
  run("git", ["add", "Cargo.toml"], fixture.source);
  run("git", ["commit", "-qm", "fixture packaging metadata"], fixture.source);
  const integrationBase = run("git", ["rev-parse", "HEAD"], fixture.source);
  const output = path.join(workspace, "prepared");
  const args = dualSuitePrepareArgs(fixture, output);
  args[args.indexOf("--integration-base") + 1] = integrationBase;

  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  const contract = JSON.parse(fs.readFileSync(path.join(output, "qualification-contract.json"), "utf8"));
  assert.deepEqual(contract.source_reconciliation.packaging_metadata_only, ["Cargo.toml"]);
});

test("preparation accepts native qualification builder-only integration changes", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-native-builder-only-"));
  const fixture = createFixture(workspace);
  for (const relative of [
    "qualification/candidate/build-native.mjs",
    "qualification/candidate/prepare.mjs",
    "tests/candidate_native_build.test.mjs",
    "tests/candidate_preparation.test.mjs",
  ]) {
    const absolute = path.join(fixture.source, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, `${relative} fixture integration change\n`);
  }
  run(
    "git",
    [
      "add",
      "qualification/candidate/build-native.mjs",
      "qualification/candidate/prepare.mjs",
      "tests/candidate_native_build.test.mjs",
      "tests/candidate_preparation.test.mjs",
    ],
    fixture.source,
  );
  run("git", ["commit", "-qm", "fixture native qualification builder repair"], fixture.source);
  const integrationBase = run("git", ["rev-parse", "HEAD"], fixture.source);
  const output = path.join(workspace, "prepared");
  const args = dualSuitePrepareArgs(fixture, output);
  args[args.indexOf("--integration-base") + 1] = integrationBase;

  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  const contract = JSON.parse(fs.readFileSync(path.join(output, "qualification-contract.json"), "utf8"));
  assert.equal(
    contract.source_reconciliation.integration_changes.includes(
      "A\tqualification/candidate/build-native.mjs",
    ),
    true,
  );
  assert.equal(
    contract.source_reconciliation.integration_changes.includes(
      "A\ttests/candidate_native_build.test.mjs",
    ),
    true,
  );
  assert.equal(
    contract.source_reconciliation.integration_changes.includes(
      "A\tqualification/candidate/prepare.mjs",
    ),
    true,
  );
  assert.equal(
    contract.source_reconciliation.integration_changes.includes(
      "A\ttests/candidate_preparation.test.mjs",
    ),
    true,
  );
  assert.deepEqual(contract.source_reconciliation.qualification_relevant_drift, []);
  assert.deepEqual(contract.source_reconciliation.unexpected_integration_changes, []);
});

test("preparation accepts oracle and qualification evidence-only integration changes", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-evidence-only-"));
  const fixture = createFixture(workspace);
  for (const relative of [
    "qualification/candidate/qualify.mjs",
    "qualification/oracle/README.md",
    "qualification/oracle/ambiguity-contract.json",
    "qualification/oracle/ambiguity-replay.mjs",
    "tests/candidate_qualification.test.mjs",
    "tests/qualification_ambiguity_oracle.test.mjs",
  ]) {
    const absolute = path.join(fixture.source, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, `${relative} fixture evidence change\n`);
  }
  run(
    "git",
    [
      "add",
      "qualification/candidate/qualify.mjs",
      "qualification/oracle/README.md",
      "qualification/oracle/ambiguity-contract.json",
      "qualification/oracle/ambiguity-replay.mjs",
      "tests/candidate_qualification.test.mjs",
      "tests/qualification_ambiguity_oracle.test.mjs",
    ],
    fixture.source,
  );
  run("git", ["commit", "-qm", "fixture qualification evidence repair"], fixture.source);
  const integrationBase = run("git", ["rev-parse", "HEAD"], fixture.source);
  const output = path.join(workspace, "prepared");
  const args = dualSuitePrepareArgs(fixture, output);
  args[args.indexOf("--integration-base") + 1] = integrationBase;

  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  const contract = JSON.parse(fs.readFileSync(path.join(output, "qualification-contract.json"), "utf8"));
  assert.deepEqual(contract.source_reconciliation.qualification_relevant_drift, []);
  assert.deepEqual(contract.source_reconciliation.unexpected_integration_changes, []);
});

for (const { name, sourcePath } of [
  {
    name: "file lookalike",
    sourcePath: "DEVELOPMENT.md.bak",
  },
  {
    name: "directory lookalike",
    sourcePath: "examples/browser-evil/payload.txt",
  },
]) {
  test(`preparation rejects unapproved integration ${name}`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-path-allowlist-"));
    const fixture = createFixture(workspace);
    const absoluteSource = path.join(fixture.source, sourcePath);
    fs.mkdirSync(path.dirname(absoluteSource), { recursive: true });
    fs.writeFileSync(absoluteSource, "unapproved integration change\n");
    run("git", ["add", sourcePath], fixture.source);
    run("git", ["commit", "-qm", "fixture unapproved integration source"], fixture.source);
    const integrationBase = run("git", ["rev-parse", "HEAD"], fixture.source);
    const output = path.join(workspace, "prepared");
    const args = dualSuitePrepareArgs(fixture, output);
    args[args.indexOf("--integration-base") + 1] = integrationBase;

    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /sealed candidate is stale against qualification-relevant integration source/);
    assert.equal(fs.existsSync(output), false);
  });
}

test("preparation validates both paths in integration rename records", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-rename-allowlist-"));
  const sourcePath = "unapproved-browser-source.md";
  const destinationPath = "examples/browser/renamed.md";
  const fixture = createFixture(workspace, { candidateExtraPath: sourcePath });
  run("git", ["mv", sourcePath, destinationPath], fixture.source);
  run("git", ["commit", "-qm", "fixture integration rename"], fixture.source);
  const integrationBase = run("git", ["rev-parse", "HEAD"], fixture.source);
  const output = path.join(workspace, "prepared");
  const args = dualSuitePrepareArgs(fixture, output);
  args[args.indexOf("--integration-base") + 1] = integrationBase;

  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /sealed candidate is stale against qualification-relevant integration source/);
  assert.equal(fs.existsSync(output), false);
});
