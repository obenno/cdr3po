import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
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

function createFixture(workspace, { candidateExtraPath = null, differentWasm = false } = {}) {
  const source = path.join(workspace, "source-repository");
  fs.mkdirSync(source);
  run("git", ["init", "-q"], source);
  run("git", ["config", "user.email", "qualification@example.invalid"], source);
  run("git", ["config", "user.name", "Qualification Fixture"], source);
  fs.writeFileSync(path.join(source, "pixi.toml"), "[workspace]\nname='fixture'\nchannels=[]\nplatforms=['linux-64']\n");
  fs.writeFileSync(path.join(source, "pixi.lock"), "fixture-lock\n");
  fs.writeFileSync(path.join(source, "Cargo.toml"), "[package]\nname='fixture'\nversion='0.1.0'\n");
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({ name: "@axonflux/cdr3po-wasm", version: "0.1.0" }));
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
  fs.writeFileSync(path.join(packageArchive, "package.json"), JSON.stringify({ name: "@axonflux/cdr3po-wasm", version: "0.1.0" }));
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
    package: { name: "@axonflux/cdr3po-wasm", version: "0.1.0" },
    packageVersion: "0.1.0",
    packs: [
      {
        compressed: referencePacks.human.compressed,
        id: referencePacks.human.id,
        profile: "human-bcr",
        raw: referencePacks.human.raw,
        researchOnly: true,
        rightsDecision: "APPROVED_FOR_PUBLIC_NPM",
        rightsEvidenceIds: ["trust4-npm-rights-review-2026-12-03"],
      },
      {
        compressed: referencePacks.mouse.compressed,
        id: referencePacks.mouse.id,
        profile: "mouse-bcr",
        raw: referencePacks.mouse.raw,
        researchOnly: true,
        rightsDecision: "APPROVED_FOR_PUBLIC_NPM",
        rightsEvidenceIds: ["trust4-npm-rights-review-2026-12-03"],
      },
    ],
    publication: {
      researchOnly: true,
      status: "APPROVED_FOR_PUBLIC_NPM",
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
      name: "@axonflux/cdr3po-wasm",
      publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
      researchOnly: true,
      version: "0.1.0",
    },
    paths,
    schema: "cdr3po.controlled-package-stage/1",
    source: {
      commit,
      repository: source,
      tree,
      untrackedFiles: 0,
      workingTreeClean: true,
    },
    stagingPaths: [],
  });
  const candidate = path.join(workspace, "candidate.tgz");
  run("tar", ["-czf", candidate, "-C", path.join(workspace, "archive"), "package"], workspace);
  const candidateBytes = fs.readFileSync(candidate);
  const actualPackJson = path.join(workspace, "actual-pack.json");
  writeJson(actualPackJson, [
    {
      bundled: [],
      entryCount: paths.length,
      filename: path.basename(candidate),
      files: paths.map((relative) => ({
        mode: 0o644,
        path: relative,
        size: fs.statSync(path.join(packageArchive, relative)).size,
      })),
      id: "@axonflux/cdr3po-wasm@0.1.0",
      integrity: `sha512-${crypto.createHash("sha512").update(candidateBytes).digest("base64")}`,
      name: "@axonflux/cdr3po-wasm",
      shasum: crypto.createHash("sha1").update(candidateBytes).digest("hex"),
      size: candidateBytes.length,
      unpackedSize: paths.reduce(
        (total, relative) => total + fs.statSync(path.join(packageArchive, relative)).size,
        0,
      ),
      version: "0.1.0",
    },
  ]);
  const receipt = path.join(workspace, "candidate-receipt.json");
  writeJson(receipt, {
    artifact: {
      entryCount: paths.length,
      integrity: `sha512-${crypto.createHash("sha512").update(candidateBytes).digest("base64")}`,
      package: "@axonflux/cdr3po-wasm",
      path: candidate,
      sha1: crypto.createHash("sha1").update(candidateBytes).digest("hex"),
      sha256: sha256(candidateBytes),
      sha512: crypto.createHash("sha512").update(candidateBytes).digest("hex"),
      size: candidateBytes.length,
      successfulRealPackInvocations: 1,
      unpackedSize: paths.reduce(
        (total, relative) => total + fs.statSync(path.join(packageArchive, relative)).size,
        0,
      ),
      version: "0.1.0",
    },
    pack: {
      actualPackJson,
      actualPackJsonSha256: measurement(actualPackJson).sha256,
      successfulRealPackInvocations: 1,
    },
    policy: {
      publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
      researchOnly: true,
      useLimitation: "not-validated-for-clinical-diagnosis-or-treatment",
    },
    schema: "cdr3po.candidate-receipt/1",
    source: {
      commit,
      repository: source,
      tree,
      untrackedFiles: 0,
      workingTreeClean: true,
    },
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
import crypto from "node:crypto";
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
fs.mkdirSync(path.join(output, "wasm"), { recursive: true });
fs.writeFileSync(path.join(output, "bin", "cdr3po"), "fixture native binary\\n", { mode: 0o755 });
fs.writeFileSync(path.join(output, "bin", "rust-library-runner"), "fixture Rust harness\\n", { mode: 0o755 });
fs.writeFileSync(path.join(output, "lib", "libcdr3po.rlib"), "fixture rlib\\n");
fs.writeFileSync(path.join(output, "wasm", "cdr3po.wasm"), ${JSON.stringify(differentWasm ? "different-wasm\n" : "fixture-wasm\n")});
const artifacts = Object.fromEntries(Object.entries({
  native_cli: "bin/cdr3po",
  rust_library_harness: "bin/rust-library-runner",
  rust_library_rlib: "lib/libcdr3po.rlib",
  wasm: "wasm/cdr3po.wasm",
}).map(([role, relative]) => {
  const bytes = fs.readFileSync(path.join(output, relative));
  return [role, { bytes: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") }];
}));
fs.writeFileSync(path.join(output, "build-receipt.json"), JSON.stringify({
  artifacts,
  schema: "cdr3po.candidate-native-build/1",
  source: { commit: values.get("--source-commit"), tree: values.get("--source-tree") },
}));
`,
    { mode: 0o755 },
  );
  return {
    actualPackJson,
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

function candidatePrepareArgs(fixture, output) {
  return [
    PREPARE,
    "--source-repository",
    fixture.source,
    "--integration-base",
    fixture.integrationBase,
    "--candidate",
    fixture.candidate,
    "--candidate-receipt",
    fixture.receipt,
    "--actual-pack-json",
    fixture.actualPackJson,
    "--stage-receipt",
    fixture.stageReceipt,
    "--output-root",
    output,
    "--tooling-root",
    ROOT,
  ];
}

function dualSuitePrepareArgs(fixture, output) {
  return [
    ...candidatePrepareArgs(fixture, output),
    "--fixture",
    "--fixture-builder",
    fixture.builder,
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
  ];
}

test("prepares independently identified ambiguity-conformance and ACGT-regression suites", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-dual-suite-"));
  const fixture = createFixture(workspace);
  const output = path.join(workspace, "prepared");
  const packStdout = fs.readFileSync(fixture.actualPackJson);
  fs.writeFileSync(fixture.actualPackJson, Buffer.concat([
    Buffer.from('prepack chatter\n> @axonflux/cdr3po-wasm@1.4.0 prepack\n'),
    packStdout,
  ]));
  const sealedReceipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
  sealedReceipt.pack.actualPackJsonSha256 = measurement(fixture.actualPackJson).sha256;
  writeJson(fixture.receipt, sealedReceipt);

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
  assert.equal(fs.statSync(output).mode & 0o777, 0o555);
  assert.equal(fs.statSync(path.join(output, "source")).mode & 0o777, 0o555);
  assert.equal(fs.statSync(path.join(output, "qualification-contract.json")).mode & 0o777, 0o444);
  assert.equal(fs.statSync(path.join(output, "build", "bin", "cdr3po")).mode & 0o777, 0o555);
  const contract = JSON.parse(fs.readFileSync(path.join(output, "qualification-contract.json"), "utf8"));
  const preparationReceipt = JSON.parse(
    fs.readFileSync(path.join(output, "preparation-receipt.json"), "utf8"),
  );
  assert.equal(contract.schema, "cdr3po.candidate-qualification-contract/2");
  assert.equal(preparationReceipt.schema, "cdr3po.candidate-qualification-preparation/2");
  assert.ok(Array.isArray(contract.runtime_libraries));
  const nodeReal = fs.realpathSync.native(process.execPath);
  const nodeLibDir = path.join(path.dirname(path.dirname(nodeReal)), "lib");
  if (nodeReal.includes("/.pixi/envs/") || (fs.existsSync(nodeLibDir) && fs.readdirSync(nodeLibDir).some((name) => name.startsWith("libnode.so.")))) {
    assert.ok(contract.runtime_libraries.length > 0, "pinned Pixi Node must persist runtime_libraries");
    assert.ok(contract.runtime_libraries.some((lib) => lib.name.startsWith("libnode.so.")));
  }
  assert.deepEqual(contract.toolchain.tar, {
    path: "/usr/bin/tar",
    ...measurement("/usr/bin/tar"),
  });
  assert.deepEqual(contract.candidate.actual_pack, measurement(fixture.actualPackJson));
  const buildReceiptPath = path.join(output, "build", "build-receipt.json");
  const buildReceipt = JSON.parse(fs.readFileSync(buildReceiptPath, "utf8"));
  assert.deepEqual(preparationReceipt.build_receipt, { path: buildReceiptPath, ...measurement(buildReceiptPath) });
  assert.deepEqual(contract.build_receipt, preparationReceipt.build_receipt);
  assert.deepEqual(buildReceipt.source, { commit: fixture.commit, tree: fixture.tree });
  assert.deepEqual(buildReceipt.artifacts.wasm, measurement(path.join(output, "package", "npm", "dist", "cdr3po.wasm")));
  assert.deepEqual(contract.surfaces["direct-annotator"].inputs.find(({ role }) => role === "rebuilt-wasm"), {
    ...preparationReceipt.build.wasm,
    role: "rebuilt-wasm",
  });
  assert.deepEqual(preparationReceipt.lineage, contract.lineage);
  assert.deepEqual(
    preparationReceipt.contract,
    { path: path.join(output, "qualification-contract.json"), ...measurement(path.join(output, "qualification-contract.json")) },
  );
  assert.equal(contract.lineage.mode, "fixture");
  assert.equal(contract.lineage.accepted_sources.runtime_limits.issue, 16);
  assert.equal(contract.lineage.accepted_sources.runtime_limits.policy, "runtime-limits/2");
  assert.equal(
    contract.lineage.accepted_sources.runtime_limits.fixture_identity,
    "fixture-accepted-runtime-limits-source",
  );
  assert.equal(contract.lineage.accepted_sources.iupac_query_preparation.issue, 19);
  assert.equal(
    contract.lineage.accepted_sources.iupac_query_preparation.policy,
    "iupac-query-preparation/1",
  );
  assert.equal(
    contract.lineage.accepted_sources.iupac_query_preparation.fixture_identity,
    "fixture-accepted-iupac-source",
  );
  assert.deepEqual(contract.lineage.final_candidate, {
    commit: fixture.commit,
    issue: 13,
    qualification_integration_base: {
      commit: fixture.integrationBase,
      tree: fixture.integrationTree,
    },
    tree: fixture.tree,
  });
  assert.equal(
    contract.lineage.handoff.policy,
    "issue-13-exact-candidate-to-issue-14-distribution/1",
  );
  assert.equal(contract.lineage.handoff.preparation_receipt, "exact-required-measured-input");
  assert.equal(contract.lineage.handoff.qualification_contract, "exact-required-measured-input");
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
  assert.equal(path.isAbsolute(contract.toolchain.git.path), true);
  assert.deepEqual(
    { bytes: contract.toolchain.git.bytes, sha256: contract.toolchain.git.sha256 },
    measurement(contract.toolchain.git.path),
  );
  assert.match(contract.toolchain.git.version, /^git version /u);
  assert.deepEqual(preparationReceipt.tooling.git, contract.toolchain.git);
});

test("preparation omits Cargo target hard links and attests the four retained artifacts", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-cargo-target-"));
  const fixture = createFixture(workspace);
  fs.appendFileSync(fixture.builder, `
const release = path.join(values.get("--source-root"), "target", "release");
fs.mkdirSync(path.join(release, "deps"), { recursive: true });
fs.copyFileSync(path.join(output, "lib/libcdr3po.rlib"), path.join(release, "libcdr3po.rlib"));
fs.linkSync(path.join(release, "libcdr3po.rlib"), path.join(release, "deps/libcdr3po.rlib"));
`);
  const output = path.join(workspace, "prepared");
  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.lstatSync(path.join(output, "source/target"), { throwIfNoEntry: false }), undefined);
  const preparation = JSON.parse(fs.readFileSync(path.join(output, "preparation-receipt.json")));
  const build = JSON.parse(fs.readFileSync(preparation.build_receipt.path));
  for (const [role, key, file] of [
    ["native", "native_cli", "bin/cdr3po"], ["rlib", "rust_library_rlib", "lib/libcdr3po.rlib"],
    ["rust_harness", "rust_library_harness", "bin/rust-library-runner"], ["wasm", "wasm", "wasm/cdr3po.wasm"],
  ]) {
    const retained = path.join(output, "build", file);
    assert.deepEqual(preparation.build[role], { path: retained, ...measurement(retained) });
    assert.deepEqual(build.artifacts[key], measurement(retained));
    assert.equal(fs.statSync(retained).nlink, 1);
  }
});

test("preparation rejects a symlinked Cargo target without touching its destination", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-linked-target-"));
  const fixture = createFixture(workspace);
  const outside = path.join(workspace, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep"), "unchanged");
  fs.appendFileSync(fixture.builder, `fs.symlinkSync(${JSON.stringify(outside)}, path.join(values.get("--source-root"), "target"));\n`);
  const output = path.join(workspace, "prepared");
  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /staged Cargo target must be a directory/);
  assert.equal(fs.readFileSync(path.join(outside, "keep"), "utf8"), "unchanged");
  assert.equal(fs.existsSync(output), false);
});

test("preparation still rejects hard links in retained build artifacts", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-linked-artifact-"));
  const fixture = createFixture(workspace);
  fs.appendFileSync(fixture.builder, `fs.linkSync(path.join(output, "lib/libcdr3po.rlib"), path.join(output, "lib/alias.rlib"));\n`);
  const output = path.join(workspace, "prepared");
  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /immutable evidence file must have exactly one link/);
  assert.equal(fs.existsSync(output), false);
});

test("preparation caps candidate decompression before archive parsing", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-decompression-limit-"));
  const fixture = createFixture(workspace);
  const output = path.join(workspace, "prepared");
  fs.writeFileSync(
    fixture.candidate,
    zlib.gzipSync(Buffer.alloc(64 * 1024 * 1024 + 1), { level: 9, mtime: 0 }),
  );
  const candidateBytes = fs.readFileSync(fixture.candidate);
  const actualPack = JSON.parse(fs.readFileSync(fixture.actualPackJson, "utf8"));
  actualPack[0].integrity = `sha512-${crypto.createHash("sha512").update(candidateBytes).digest("base64")}`;
  actualPack[0].shasum = crypto.createHash("sha1").update(candidateBytes).digest("hex");
  actualPack[0].size = candidateBytes.length;
  writeJson(fixture.actualPackJson, actualPack);
  const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
  Object.assign(receipt.artifact, {
    integrity: actualPack[0].integrity,
    sha1: actualPack[0].shasum,
    sha256: sha256(candidateBytes),
    sha512: crypto.createHash("sha512").update(candidateBytes).digest("hex"),
    size: candidateBytes.length,
  });
  receipt.pack.actualPackJsonSha256 = measurement(fixture.actualPackJson).sha256;
  writeJson(fixture.receipt, receipt);

  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env,
  });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /sealed candidate could not be decoded/);
  assert.equal(fs.existsSync(output), false);
});

test("preparation rejects a packed WASM not rebuilt from the candidate source", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-wasm-source-binding-"));
  try {
    const fixture = createFixture(workspace, { differentWasm: true });
    const output = path.join(workspace, "prepared");

    const result = spawnSync(
      process.execPath,
      dualSuitePrepareArgs(fixture, output),
      {
        cwd: ROOT,
        encoding: "utf8",
        env: process.env,
      },
    );

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /packed WASM does not match the exact candidate-source WASM build/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});

test("preparation ignores an alternate Git injected through PATH", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-git-path-"));
  const fixture = createFixture(workspace);
  const output = path.join(workspace, "prepared");
  const bin = path.join(workspace, "bin");
  const marker = path.join(workspace, "alternate-git-ran");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 97\n`,
    { mode: 0o755 },
  );

  const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(marker), false);
});

test("preparation rejects source, stage, and sole-pack provenance drift", () => {
  const cases = [
    {
      message: /candidate package identity drift/,
      mutate({ actualPack, receipt, stageReceipt }) {
        receipt.artifact.package = "@axonflux/cdr3po";
        stageReceipt.package.name = receipt.artifact.package;
        actualPack[0].name = receipt.artifact.package;
        actualPack[0].id = `${receipt.artifact.package}@${receipt.artifact.version}`;
      },
    },
    {
      message: /candidate receipt must attest exactly one successful real npm pack invocation/,
      mutate({ receipt }) {
        receipt.artifact.successfulRealPackInvocations = 2;
        receipt.pack.successfulRealPackInvocations = 2;
      },
    },
    {
      message: /raw actual npm pack identity drift/,
      mutate({ actualPack }) {
        actualPack[0].shasum = "0".repeat(40);
      },
    },
    {
      message: /candidate source cleanliness or stage provenance drift/,
      mutate({ stageReceipt }) {
        stageReceipt.source.tree = "0".repeat(40);
      },
    },
    {
      message: /candidate source cleanliness or stage provenance drift/,
      mutate({ receipt }) {
        receipt.source.workingTreeClean = false;
      },
    },
  ];

  for (const [index, scenario] of cases.entries()) {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-candidate-provenance-${index}-`));
    const fixture = createFixture(workspace);
    const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
    const stageReceipt = JSON.parse(fs.readFileSync(fixture.stageReceipt, "utf8"));
    const actualPack = JSON.parse(fs.readFileSync(fixture.actualPackJson, "utf8"));
    scenario.mutate({ actualPack, receipt, stageReceipt });
    writeJson(fixture.actualPackJson, actualPack);
    writeJson(fixture.stageReceipt, stageReceipt);
    receipt.pack.actualPackJsonSha256 = measurement(fixture.actualPackJson).sha256;
    receipt.staging.receiptSha256 = measurement(fixture.stageReceipt).sha256;
    writeJson(fixture.receipt, receipt);
    const output = path.join(workspace, "prepared");

    const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), {
      cwd: ROOT,
      encoding: "utf8",
    });

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, scenario.message);
    assert.equal(fs.existsSync(output), false);
  }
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

test("production preparation rejects candidate inputs outside the workspace before reading them", () => {
  const workspace = fs.mkdtempSync("/data/tmp/opencode/cdr3po-candidate-production-input-");
  const output = path.join(workspace, "prepared");
  try {
    const fixture = createFixture(workspace);
    const args = candidatePrepareArgs(fixture, output);
    args[args.indexOf("--candidate") + 1] = path.join(ROOT, "outside-workspace.tgz");

    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /candidate must be below the qualification workspace/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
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
      "--actual-pack-json",
      fixture.actualPackJson,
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
    name: "@axonflux/cdr3po-wasm",
    version: "0.1.1",
  }));
  run("git", ["add", "package.json"], fixture.source);
  run("git", ["commit", "-qm", "stale package source"], fixture.source);
  const staleIntegration = run("git", ["rev-parse", "HEAD"], fixture.source);
  const output = path.join(workspace, "prepared");

  const result = spawnSync(
    process.execPath,
    dualSuitePrepareArgs({ ...fixture, integrationBase: staleIntegration }, output),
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

test("preparation rejects pixi.lock package hash drift, pixi.toml default environment drift, and arbitrary Cargo.toml excludes", () => {
  for (const scenario of ["pixi-lock-sha256", "pixi-toml-env", "cargo-exclude"]) {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-prepare-${scenario}-`));
    const fixture = createFixture(workspace);
    if (scenario === "pixi-lock-sha256") {
      const baseLock = [
        "version: 7",
        "platforms:",
        "- name: linux-64",
        "environments:",
        "  default:",
        "    channels:",
        "    - url: https://conda.anaconda.org/conda-forge/",
        "    packages:",
        "      linux-64:",
        "      - conda: https://conda.anaconda.org/conda-forge/linux-64/pkg-1.0.conda",
        "packages:",
        "- conda: https://conda.anaconda.org/conda-forge/linux-64/pkg-1.0.conda",
        "  sha256: " + "a".repeat(64),
        "",
      ].join("\n");
      fs.writeFileSync(path.join(fixture.source, "pixi.lock"), baseLock);
      run("git", ["add", "pixi.lock"], fixture.source);
      run("git", ["commit", "-qm", "base lock"], fixture.source);
      const baseCommit = run("git", ["rev-parse", "HEAD"], fixture.source);
      const baseTree = run("git", ["rev-parse", "HEAD^{tree}"], fixture.source);
      const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
      const stageReceipt = JSON.parse(fs.readFileSync(fixture.stageReceipt, "utf8"));
      receipt.source.commit = baseCommit;
      receipt.source.tree = baseTree;
      stageReceipt.source.commit = baseCommit;
      stageReceipt.source.tree = baseTree;
      writeJson(fixture.stageReceipt, stageReceipt);
      receipt.staging.receiptSha256 = measurement(fixture.stageReceipt).sha256;
      writeJson(fixture.receipt, receipt);

      fs.writeFileSync(path.join(fixture.source, "pixi.lock"), baseLock.replace("a".repeat(64), "b".repeat(64)));
      run("git", ["add", "pixi.lock"], fixture.source);
      run("git", ["commit", "-qm", "drifted lock hash"], fixture.source);
    } else if (scenario === "pixi-toml-env") {
      fs.appendFileSync(path.join(fixture.source, "pixi.toml"), "\n[environments]\ndefault = { features = [\"extra\"] }\n");
      run("git", ["add", "pixi.toml"], fixture.source);
      run("git", ["commit", "-qm", "drifted pixi env"], fixture.source);
    } else {
      fs.appendFileSync(path.join(fixture.source, "Cargo.toml"), 'exclude = ["src/lib.rs"]\n');
      run("git", ["add", "Cargo.toml"], fixture.source);
      run("git", ["commit", "-qm", "drifted cargo exclude"], fixture.source);
    }
    const integrationBase = run("git", ["rev-parse", "HEAD"], fixture.source);
    const output = path.join(workspace, "prepared");
    const args = dualSuitePrepareArgs(fixture, output);
    args[args.indexOf("--integration-base") + 1] = integrationBase;

    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });

    assert.equal(result.status, 1, `${scenario}: ${result.stdout}`);
    assert.match(result.stderr, /sealed candidate is stale against qualification-relevant integration source/, scenario);
    assert.equal(fs.existsSync(output), false, scenario);
  }
});

test("preparation rejects candidate tarballs with trailing hidden entries and stage path drift", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-tar-stage-"));
  const fixture = createFixture(workspace);
  const originalTar = zlib.gunzipSync(fs.readFileSync(fixture.candidate));
  const firstZeroBlock = (() => {
    for (let offset = 0; offset + 512 <= originalTar.length; offset += 512) {
      if (originalTar.subarray(offset, offset + 512).every((byte) => byte === 0)) return offset;
    }
    return -1;
  })();
  assert.ok(firstZeroBlock > 0);
  const trailingTar = Buffer.concat([
    originalTar.subarray(0, firstZeroBlock + 512),
    Buffer.from("hidden-trailing-payload"),
    Buffer.alloc(512 - ("hidden-trailing-payload".length % 512)),
  ]);
  const mutatedBytes = zlib.gzipSync(trailingTar, { level: 9, mtime: 0 });
  fs.writeFileSync(fixture.candidate, mutatedBytes);
  const actualPack = JSON.parse(fs.readFileSync(fixture.actualPackJson, "utf8"));
  actualPack[0].integrity = `sha512-${crypto.createHash("sha512").update(mutatedBytes).digest("base64")}`;
  actualPack[0].shasum = crypto.createHash("sha1").update(mutatedBytes).digest("hex");
  actualPack[0].size = mutatedBytes.length;
  writeJson(fixture.actualPackJson, actualPack);
  const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
  Object.assign(receipt.artifact, {
    integrity: actualPack[0].integrity,
    sha1: actualPack[0].shasum,
    sha256: sha256(mutatedBytes),
    sha512: crypto.createHash("sha512").update(mutatedBytes).digest("hex"),
    size: mutatedBytes.length,
  });
  receipt.pack.actualPackJsonSha256 = measurement(fixture.actualPackJson).sha256;
  writeJson(fixture.receipt, receipt);

  const output = path.join(workspace, "prepared");
  const tarResult = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, output), { cwd: ROOT, encoding: "utf8" });
  assert.equal(tarResult.status, 1);
  assert.match(tarResult.stderr, /trailing data/);

  const stageWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-stage-path-"));
  const stageFixture = createFixture(stageWorkspace);
  const driftedReceipt = JSON.parse(fs.readFileSync(stageFixture.receipt, "utf8"));
  driftedReceipt.staging.receipt = path.join(stageWorkspace, "other-stage.json");
  writeJson(stageFixture.receipt, driftedReceipt);
  const stageResult = spawnSync(process.execPath, dualSuitePrepareArgs(stageFixture, path.join(stageWorkspace, "prepared")), {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(stageResult.status, 1);
  assert.match(stageResult.stderr, /candidate stage receipt identity drift/);
});

test("preparation uses canonical key-order comparison for strata/coverage and rejects unsafe ambiguity FASTA names in fixture mode", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-canon-fasta-"));
  const fixture = createFixture(workspace);
  // Reorder JSON keys in regression corpus identity strata and ambiguity corpus identity coverage.
  const regressionIdentity = JSON.parse(fs.readFileSync(fixture.corpusIdentity, "utf8"));
  regressionIdentity.strata = Object.fromEntries(Object.entries(regressionIdentity.strata).reverse());
  fs.writeFileSync(fixture.corpusIdentity, `${JSON.stringify(regressionIdentity, null, 2)}\n`);
  const regressionOracle = JSON.parse(fs.readFileSync(fixture.oracle, "utf8"));
  regressionOracle.corpus.identity = measurement(fixture.corpusIdentity);
  writeJson(fixture.oracle, regressionOracle);

  const ambiguityIdentity = JSON.parse(fs.readFileSync(fixture.ambiguityIdentity, "utf8"));
  ambiguityIdentity.coverage = Object.fromEntries(Object.entries(ambiguityIdentity.coverage).reverse());
  fs.writeFileSync(fixture.ambiguityIdentity, `${JSON.stringify(ambiguityIdentity, null, 2)}\n`);
  const ambiguityOracle = JSON.parse(fs.readFileSync(fixture.ambiguityOracle, "utf8"));
  ambiguityOracle.corpus.identity = measurement(fixture.ambiguityIdentity);
  writeJson(fixture.ambiguityOracle, ambiguityOracle);

  const okOutput = path.join(workspace, "prepared-ok");
  const okResult = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, okOutput), { cwd: ROOT, encoding: "utf8" });
  assert.equal(okResult.status, 0, okResult.stderr);

  // Inject an unsafe FASTA filename key in fixture mode (must be rejected unconditionally).
  const unsafeWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-unsafe-fasta-"));
  const unsafeFixture = createFixture(unsafeWorkspace);
  const unsafeManifest = JSON.parse(fs.readFileSync(unsafeFixture.ambiguityManifest, "utf8"));
  unsafeManifest.files["../escape.fa"] = { bytes: 1, sha256: "0".repeat(64) };
  writeJson(unsafeFixture.ambiguityManifest, unsafeManifest);
  const unsafeIdentity = JSON.parse(fs.readFileSync(unsafeFixture.ambiguityIdentity, "utf8"));
  unsafeIdentity.files["manifest.json"] = measurement(unsafeFixture.ambiguityManifest);
  unsafeIdentity.files["../escape.fa"] = { bytes: 1, sha256: "0".repeat(64) };
  writeJson(unsafeFixture.ambiguityIdentity, unsafeIdentity);
  const unsafeOracle = JSON.parse(fs.readFileSync(unsafeFixture.ambiguityOracle, "utf8"));
  unsafeOracle.corpus.manifest = measurement(unsafeFixture.ambiguityManifest);
  unsafeOracle.corpus.identity = measurement(unsafeFixture.ambiguityIdentity);
  writeJson(unsafeFixture.ambiguityOracle, unsafeOracle);

  const unsafeResult = spawnSync(process.execPath, dualSuitePrepareArgs(unsafeFixture, path.join(unsafeWorkspace, "prepared")), {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(unsafeResult.status, 1);
  assert.match(unsafeResult.stderr, /ambiguity conformance corpus FASTA path is malformed/);
});

test("preparation rejects duplicate or mismatched stageReceipt.files entries", () => {
  for (const mode of ["duplicate-file", "extra-file"]) {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-prepare-stage-dup-${mode}-`));
    const fixture = createFixture(workspace);
    const stage = JSON.parse(fs.readFileSync(fixture.stageReceipt, "utf8"));
    if (mode === "duplicate-file") {
      stage.files.push({ ...stage.files[0] });
    } else {
      stage.files.push({ path: "unlisted-extra.txt", bytes: 1, sha256: "0".repeat(64) });
    }
    writeJson(fixture.stageReceipt, stage);
    const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
    receipt.staging.receiptSha256 = measurement(fixture.stageReceipt).sha256;
    writeJson(fixture.receipt, receipt);

    const result = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, path.join(workspace, "prepared")), {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(result.status, 1, mode);
    assert.match(
      result.stderr,
      mode === "duplicate-file"
        ? /candidate stage receipt files are malformed or duplicated/
        : /candidate stage receipt file inventory does not match its paths/,
      mode,
    );
  }
});

test("H12/M18: preparation rejects ..-prefixed overlap and dangling symlink output roots while accepting ..-prefixed output directories", () => {
  // 1. Overlap with ..-prefixed input directory inside output_root must be rejected.
  const overlapWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-prepare-h12-overlap-"));
  try {
    const nestedInputRoot = path.join(overlapWorkspace, "..nested");
    fs.mkdirSync(nestedInputRoot, { recursive: true });
    const fixture = createFixture(nestedInputRoot);
    const overlapResult = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, overlapWorkspace), {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(overlapResult.status, 1);
    assert.match(overlapResult.stderr, /preparation output must be disjoint from/);

    // 2. Dangling symlink at output_root or intermediate component must be rejected before running.
    const danglingLink = path.join(overlapWorkspace, "dangling-out");
    fs.symlinkSync(path.join(overlapWorkspace, "does-not-exist"), danglingLink);
    const danglingLeaf = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, danglingLink), {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(danglingLeaf.status, 1);
    assert.match(danglingLeaf.stderr, /preparation output contains a symbolic-link component/);

    const danglingChild = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, path.join(danglingLink, "sub")), {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(danglingChild.status, 1);
    assert.match(danglingChild.stderr, /preparation output contains a symbolic-link component/);

    // 3. Legitimate ..-prefixed output directory succeeds.
    const dotDotOutput = path.join(overlapWorkspace, "..prepared-ok");
    const okResult = spawnSync(process.execPath, dualSuitePrepareArgs(fixture, dotDotOutput), {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(okResult.status, 0, okResult.stderr);
  } finally {
    const thaw = (dir) => {
      if (!fs.existsSync(dir)) return;
      const stat = fs.lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      fs.chmodSync(dir, 0o700);
      for (const name of fs.readdirSync(dir)) thaw(path.join(dir, name));
    };
    thaw(overlapWorkspace);
    fs.rmSync(overlapWorkspace, { recursive: true, force: true });
  }
});
