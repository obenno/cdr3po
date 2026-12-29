import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createEvidenceStaging, openDirectoryPath, removeDirectoryContents } from "../qualification/controlled-files.mjs";
import { installAnnotationMutantWebAssembly } from "../qualification/candidate/annotation-mutant-injection.mjs";
import { parseActualPackOutput } from "../qualification/candidate/pack-provenance.mjs";
import { readCandidateTarArchive, readCandidateTarFiles } from "../qualification/candidate/pack-tar.mjs";
import { buildRelevantPixiManifest } from "../qualification/candidate/prepare.mjs";
import { identifyWorkspace } from "../qualification/distribution/storage-control.mjs";
import { verifyPreparedSourceBuild } from "../qualification/candidate/source-build.mjs";
import { annotationRecordMutants } from "./support/annotation_record_mutants.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const QUALIFY = path.join(ROOT, "qualification", "candidate", "qualify.mjs");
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

function writeCanonicalJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(canonical(value), null, 2)}\n`);
}

function runFixtureGit(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) {
    throw new Error(`fixture git ${args.join(" ")} could not start: ${result.error.message}`);
  }
  if (result.signal) {
    throw new Error(`fixture git ${args.join(" ")} was terminated by ${result.signal}`);
  }
  if (result.status !== 0) {
    const stderr = result.stderr.trim();
    throw new Error(
      `fixture git ${args.join(" ")} exited ${result.status}${stderr ? `: ${stderr}` : ""}`,
    );
  }
  return result.stdout.trim();
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function gitIdentity() {
  const gitPath = fs.realpathSync.native("/usr/bin/git");
  const version = spawnSync(gitPath, ["--version"], { encoding: "utf8" });
  assert.equal(version.status, 0, version.stderr);
  return { path: gitPath, ...measurement(gitPath), version: version.stdout.trim() };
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

function buildRegressionFixture(workspace) {
  const candidate = path.join(workspace, "candidate.tgz");
  const receipt = path.join(workspace, "candidate-receipt.json");
  const stageReceipt = path.join(workspace, "stage-receipt.json");
  const corpusRoot = path.join(workspace, "corpus");
  const oracleRoot = path.join(workspace, "oracle");
  const identityRoot = path.join(workspace, "identities");
  const surfaceRoot = path.join(workspace, "surface-runs");
  fs.mkdirSync(corpusRoot);
  fs.mkdirSync(oracleRoot);
  fs.mkdirSync(identityRoot);
  fs.mkdirSync(surfaceRoot);

  const sourceManifest = path.join(identityRoot, "corpus-sources.json");
  const selectionImplementation = path.join(identityRoot, "corpus-replay.mjs");
  fs.writeFileSync(selectionImplementation, "export const fixtureSelection = true;\n");
  writeCanonicalJson(sourceManifest, {
    corpus_id: "qualification-fixture-v1",
    schema: "cdr3po.qualification-corpus-sources/1",
  });
  const corpusIdentity = path.join(identityRoot, "corpus-identity.json");
  writeCanonicalJson(corpusIdentity, {
    corpus_id: "qualification-fixture-v1",
    records: 2,
    schema: "cdr3po.qualification-corpus-identity/1",
    selection_implementation_sha256: measurement(selectionImplementation).sha256,
    source_manifest_sha256: measurement(sourceManifest).sha256,
    strata: { "human-IGH": 1, "mouse-IGK": 1 },
  });

  const packageRoot = path.join(workspace, "package");
  fs.mkdirSync(path.join(packageRoot, "references"), { recursive: true });
  fs.mkdirSync(path.join(packageRoot, "npm", "dist"), { recursive: true });
  const referenceManifest = path.join(packageRoot, "references", "manifest.json");
  const packedWasm = path.join(packageRoot, "npm", "dist", "cdr3po.wasm");
  const sourceRepository = path.join(workspace, "source-repository");
  fs.mkdirSync(sourceRepository);
  runFixtureGit(sourceRepository, ["init", "-q"]);
  runFixtureGit(sourceRepository, ["config", "user.email", "qualification@example.invalid"]);
  runFixtureGit(sourceRepository, ["config", "user.name", "Qualification Fixture"]);
  fs.writeFileSync(path.join(sourceRepository, "package.json"), "pkg\n");
  runFixtureGit(sourceRepository, ["add", "."]);
  runFixtureGit(sourceRepository, ["commit", "-qm", "fixture candidate source"]);
  const candidateSourceCommit = runFixtureGit(sourceRepository, ["rev-parse", "HEAD"]);
  const candidateSourceTree = runFixtureGit(sourceRepository, ["rev-parse", "HEAD^{tree}"]);
  fs.mkdirSync(path.join(sourceRepository, "examples", "browser"), { recursive: true });
  fs.writeFileSync(path.join(sourceRepository, "examples", "browser", "README.md"), "fixture\n");
  runFixtureGit(sourceRepository, ["add", "."]);
  runFixtureGit(sourceRepository, ["commit", "-qm", "fixture browser integration"]);
  const integrationCommit = runFixtureGit(sourceRepository, ["rev-parse", "HEAD"]);
  const integrationTree = runFixtureGit(sourceRepository, ["rev-parse", "HEAD^{tree}"]);
  const packageSourceMeasurement = measurement(path.join(sourceRepository, "package.json"));
  const referencePacks = {
    human: {
      compressed: { bytes: 11, sha256: "3".repeat(64) },
      id: "human-bcr@1",
      raw: { bytes: 101, records: 3, sha256: "1".repeat(64) },
    },
    mouse: {
      compressed: { bytes: 12, sha256: "4".repeat(64) },
      id: "mouse-bcr@1",
      raw: { bytes: 202, records: 4, sha256: "2".repeat(64) },
    },
  };
  writeCanonicalJson(referenceManifest, {
    package: { name: "@axonflux/cdr3po-wasm", version: "0.1.0" },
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

  const packagePaths = ["npm/dist/cdr3po.wasm", "package.json", "references/manifest.json"];
  fs.writeFileSync(packedWasm, "fixture wasm bytes\n");
  writeCanonicalJson(path.join(packageRoot, "package.json"), {
    cdr3po: {
      publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
      researchOnly: true,
    },
    name: "@axonflux/cdr3po-wasm",
    version: "0.1.0",
  });
  const tar = spawnSync("/usr/bin/tar", ["-czf", candidate, "-C", workspace, "package"], { encoding: "utf8" });
  assert.equal(tar.status, 0, tar.stderr);
  const packageFiles = packagePaths.map((relative) => ({ path: relative, ...measurement(path.join(packageRoot, relative)) }));
  writeCanonicalJson(stageReceipt, {
    files: packageFiles,
    package: {
      name: "@axonflux/cdr3po-wasm",
      publicationStatus: "APPROVED_FOR_PUBLIC_NPM",
      researchOnly: true,
      version: "0.1.0",
    },
    paths: packagePaths,
    schema: "cdr3po.controlled-package-stage/1",
    source: {
      commit: candidateSourceCommit,
      repository: sourceRepository,
      tree: candidateSourceTree,
      untrackedFiles: 0,
      workingTreeClean: true,
    },
    stagingPaths: [],
  });
  const candidateBytes = fs.readFileSync(candidate);
  const integrity = `sha512-${crypto.createHash("sha512").update(candidateBytes).digest("base64")}`;
  const shasum = crypto.createHash("sha1").update(candidateBytes).digest("hex");
  const unpackedSize = packageFiles.reduce((total, { bytes }) => total + bytes, 0);
  const actualPackJson = path.join(workspace, "actual-pack.json");
  writeCanonicalJson(actualPackJson, [
    {
      bundled: [],
      entryCount: packageFiles.length,
      filename: path.basename(candidate),
      files: packageFiles.map(({ path, bytes }) => ({ mode: 0o644, path, size: bytes })),
      id: "@axonflux/cdr3po-wasm@0.1.0",
      integrity,
      name: "@axonflux/cdr3po-wasm",
      shasum,
      size: candidateBytes.length,
      unpackedSize,
      version: "0.1.0",
    },
  ]);
  writeCanonicalJson(receipt, {
    artifact: {
      entryCount: packageFiles.length,
      integrity,
      package: "@axonflux/cdr3po-wasm",
      path: candidate,
      sha1: shasum,
      sha256: measurement(candidate).sha256,
      sha512: crypto.createHash("sha512").update(candidateBytes).digest("hex"),
      size: measurement(candidate).bytes,
      successfulRealPackInvocations: 1,
      unpackedSize,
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
    source: {
      commit: candidateSourceCommit,
      repository: sourceRepository,
      tree: candidateSourceTree,
      untrackedFiles: 0,
      workingTreeClean: true,
    },
    schema: "cdr3po.candidate-receipt/1",
    staging: {
      receipt: stageReceipt,
      receiptSha256: measurement(stageReceipt).sha256,
    },
    toolchain: {
      bun: "1.4.0-fixture",
      cargo: "1.98.1-fixture",
      chrome: "156.0.8078.47-fixture",
      git: gitIdentity(),
      node: "24.22.3-fixture",
      npm: "11.19.1-fixture",
      pixi: "0.77.1-fixture",
      rustc: "1.98.1-fixture",
      wasmTools: "1.239.0-fixture",
    },
  });

  const rows = [
    {
      id: "fixture-human-igh-001",
      locus: "IGH",
      organism: "human",
      sequence: "ACGTACGT",
      sequence_digest: sha256("ACGTACGT"),
    },
    {
      id: "fixture-mouse-igk-001",
      locus: "IGK",
      organism: "mouse",
      sequence: "TGCATGCA",
      sequence_digest: sha256("TGCATGCA"),
    },
  ];
  const corpusFiles = {
    "human-igh.fa": path.join(corpusRoot, "human-igh.fa"),
    "mouse-igk.fa": path.join(corpusRoot, "mouse-igk.fa"),
  };
  fs.writeFileSync(corpusFiles["human-igh.fa"], `>${rows[0].id}\n${rows[0].sequence}\n`);
  fs.writeFileSync(corpusFiles["mouse-igk.fa"], `>${rows[1].id}\n${rows[1].sequence}\n`);
  writeCanonicalJson(path.join(corpusRoot, "manifest.json"), {
    corpus_id: "qualification-fixture-v1",
    files: Object.fromEntries(
      Object.entries(corpusFiles).map(([name, file]) => [name, measurement(file)]),
    ),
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

  const expectedRecords = rows.map((row) => annotationRecord(row));
  const oracleRows = rows.map((row, index) => ({
    fields: comparatorFields(expectedRecords[index]),
    id: row.id,
    schema: "cdr3po.trust4-oracle-comparator/1",
  }));
  fs.writeFileSync(
    path.join(oracleRoot, "aggregate.jsonl"),
    `${oracleRows.map((row) => JSON.stringify(canonical(row))).join("\n")}\n`,
  );
  const oracleContract = path.join(oracleRoot, "oracle-contract.json");
  writeCanonicalJson(oracleContract, {
    comparator: {
      fields: Object.keys(oracleRows[0].fields),
      numeric_fields: ["v_identity", "j_identity"],
      schema: "cdr3po.trust4-oracle-comparator/1",
      typed_absence: { source: "empty AIRR field", value: null },
    },
    schema: "cdr3po.trust4-oracle-contract/1",
  });
  writeCanonicalJson(path.join(oracleRoot, "oracle-manifest.json"), {
    comparator: {
      fields: Object.keys(oracleRows[0].fields),
      numeric_fields: ["v_identity", "j_identity"],
      schema: "cdr3po.trust4-oracle-comparator/1",
      typed_absence: { source: "empty AIRR field", value: null },
    },
    corpus: {
      alphabet: "ACGT",
      files: {
        "human-igh.fa": {
          ...measurement(corpusFiles["human-igh.fa"]),
          locus: "IGH",
          organism: "human",
          path: corpusFiles["human-igh.fa"],
        },
        "mouse-igk.fa": {
          ...measurement(corpusFiles["mouse-igk.fa"]),
          locus: "IGK",
          organism: "mouse",
          path: corpusFiles["mouse-igk.fa"],
        },
      },
      id: "qualification-fixture-v1",
      identity: {
        ...measurement(corpusIdentity),
        path: "qualification/corpus/identity.json",
      },
      manifest: measurement(path.join(corpusRoot, "manifest.json")),
      records: 2,
      strata: { "human-IGH": 1, "mouse-IGK": 1 },
    },
    determinism: {
      aggregate_sha256: measurement(path.join(oracleRoot, "aggregate.jsonl")).sha256,
      byte_identical: true,
      canonical_evidence_identity: { bytes: 1, sha256: "c".repeat(64) },
    },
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
    limitations: { publication_authorized: false, research_only: true },
    oracle: {
      commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
      environment: {
        dependencies: [
          {
            bytes: 111,
            name: "libfixture.so.1",
            origin: "fixture-environment",
            sha256: "d".repeat(64),
            soname: "libfixture.so.1",
          },
        ],
        host: {
          architecture: "x86_64",
          kernel_release: "fixture-kernel",
          libc: "fixture-libc",
          os_release_sha256: "e".repeat(64),
          platform: "linux",
        },
        lock: { bytes: 12, sha256: "f".repeat(64) },
        manifest: { bytes: 13, sha256: "0".repeat(64) },
        package: {
          build: "fixture-build",
          bytes: 14,
          sha256: "5".repeat(64),
          version: "1.1.10",
        },
        project_root: "/controlled/fixture/trust4",
      },
      executable: { bytes: 15, sha256: "6".repeat(64) },
      source: { tag: "v1.1.10" },
      version: "v1.1.10",
    },
    oracle_contract: measurement(oracleContract),
    references: {
      [referencePacks.human.id]: {
        bytes: referencePacks.human.raw.bytes,
        organism: "human",
        records: referencePacks.human.raw.records,
        sha256: referencePacks.human.raw.sha256,
      },
      [referencePacks.mouse.id]: {
        bytes: referencePacks.mouse.raw.bytes,
        organism: "mouse",
        records: referencePacks.mouse.raw.records,
        sha256: referencePacks.mouse.raw.sha256,
      },
    },
    schema: "cdr3po.trust4-oracle-evidence/1",
    status: "DETERMINISTIC_ORACLE_EVIDENCE",
    totals: { rows: 2, runs: 2, unknown_warnings: 0 },
  });

  const surfaceRunner = path.join(workspace, "surface-runner.mjs");
  fs.writeFileSync(
    surfaceRunner,
    `#!${process.execPath}
import fs from "node:fs";
if (process.env.NODE_OPTIONS !== undefined || process.env.SHOULD_NOT_LEAK !== undefined) process.exit(91);
if (process.env.LC_ALL !== "C" || process.env.TZ !== "UTC") process.exit(92);
const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index], process.argv[index + 1]);
const rows = JSON.parse(fs.readFileSync(args.get("--corpus-manifest"), "utf8")).rows;
const records = ${JSON.stringify(expectedRecords)};
const output = {
  lifecycle: { completed: true, disposed: true, failures: [], initialized: true, unsettled: 0 },
  records: rows.map((row, index) => ({ id: row.id, record: records[index] })),
  schema: "cdr3po.qualification-surface-run/1",
  surface: args.get("--surface"),
  warnings: []
};
process.stdout.write(JSON.stringify(output) + "\\n");
`,
    { mode: 0o755 },
  );

  const contract = path.join(workspace, "contract.json");
  const subprocessHelper = path.join(
    ROOT,
    "qualification",
    "candidate",
    "subprocess.mjs",
  );
  const buildRoot = path.join(workspace, "build");
  const buildDescriptors = [
    ["native", "native_cli", "bin/cdr3po", "native-cli", "native-cli"],
    ["rust_harness", "rust_library_harness", "bin/rust-library-runner", "rust-library", "rust-library-runner"],
    ["rlib", "rust_library_rlib", "lib/libcdr3po.rlib", "rust-library", "rust-library-rlib"],
    ["wasm", "wasm", "wasm/cdr3po.wasm", "direct-annotator", "rebuilt-wasm"],
  ];
  const build = {};
  const artifacts = {};
  const inputs = {};
  for (const [name, key, relative, surface, role] of buildDescriptors) {
    const file = path.join(buildRoot, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (name === "wasm") fs.copyFileSync(packedWasm, file);
    else fs.writeFileSync(file, `fixture ${name}\n`);
    artifacts[key] = measurement(file);
    build[name] = { path: file, ...artifacts[key] };
    (inputs[surface] ??= []).push({ ...build[name], role });
  }
  const buildReceipt = path.join(buildRoot, "build-receipt.json");
  writeCanonicalJson(buildReceipt, {
    artifacts,
    schema: "cdr3po.candidate-native-build/1",
    source: { commit: candidateSourceCommit, tree: candidateSourceTree },
  });
  const installedWasm = { path: packedWasm, ...measurement(packedWasm), role: "installed:npm/dist/cdr3po.wasm" };
  inputs["direct-annotator"].push(installedWasm);
  inputs["worker-annotator"] = [installedWasm];
  writeCanonicalJson(contract, {
    adapter_mutation_matrix: {
      cases: annotationRecordMutants().length,
      schema: "cdr3po.adapter-mutation-matrix-contract/1",
      surfaces: ["direct-annotator", "worker-annotator"],
    },
    build_receipt: { path: buildReceipt, ...measurement(buildReceipt) },
    candidate: {
      actual_pack: measurement(actualPackJson),
      actual_pack_path: actualPackJson,
      receipt: measurement(receipt),
      receipt_path: receipt,
      sha256: measurement(candidate).sha256,
      size: measurement(candidate).bytes,
      stage_receipt: measurement(stageReceipt),
      stage_receipt_path: stageReceipt,
      tarball_path: candidate,
    },
    comparator: {
      fields: Object.keys(oracleRows[0].fields),
      numeric_fields: ["v_identity", "j_identity"],
      schema: "cdr3po.trust4-oracle-comparator/1",
      typed_absence: { source: "empty AIRR field", value: null },
    },
    corpus: {
      alphabet: "ACGT",
      id: "qualification-fixture-v1",
      identity: measurement(corpusIdentity),
      manifest: measurement(path.join(corpusRoot, "manifest.json")),
      manifest_path: path.join(corpusRoot, "manifest.json"),
      records: 2,
      selection_implementation: measurement(selectionImplementation),
      source_manifest: measurement(sourceManifest),
      strata: { "human-IGH": 1, "mouse-IGK": 1 },
    },
    fixture: true,
    oracle: {
      aggregate: measurement(path.join(oracleRoot, "aggregate.jsonl")),
      aggregate_path: path.join(oracleRoot, "aggregate.jsonl"),
      contract: measurement(oracleContract),
      evidence: measurement(path.join(oracleRoot, "oracle-manifest.json")),
      evidence_path: path.join(oracleRoot, "oracle-manifest.json"),
    },
    profiles: {
      human: {
        id: "human-bcr",
        pack_id: "human-bcr@1",
        raw_sha256: "1".repeat(64),
        revision: 5,
      },
      mouse: {
        id: "mouse-bcr",
        pack_id: "mouse-bcr@1",
        raw_sha256: "2".repeat(64),
        revision: 5,
      },
    },
    policy: {
      publication_status: "APPROVED_FOR_PUBLIC_NPM",
      research_only: true,
      use_limitation: "not-validated-for-clinical-diagnosis-or-treatment",
    },
    schema: "cdr3po.candidate-qualification-contract/1",
    runtime: {
      algorithm: {
        id: "trust4-standalone-port",
        source_baseline_commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
        source_baseline_version: "v1.1.10",
      },
      cdr3po_version: "0.1.0",
      query_preparation_policy: "iupac-query-preparation/1",
      runtime_limit_policy: "runtime-limits/2",
      trust4_baseline: {
        commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
        version: "v1.1.10",
      },
    },
    references: {
      manifest: measurement(referenceManifest),
      packs: referencePacks,
    },
    source: {
      commit: candidateSourceCommit,
      repository: sourceRepository,
      tree: candidateSourceTree,
      untracked_files: 0,
      working_tree_clean: true,
    },
    source_reconciliation: {
      candidate_source: { commit: candidateSourceCommit, tree: candidateSourceTree },
      candidate_source_ancestor: true,
      integration_base: { commit: integrationCommit, tree: integrationTree },
      integration_changes: ["A\texamples/browser/README.md", "M\tCargo.toml"],
      metadata_checks: [
        {
          candidate: "f".repeat(64),
          integration: "f".repeat(64),
          passed: true,
          path: "Cargo.toml",
          scope: "all non-browser-exclusion content",
        },
      ],
      package_source_checks: [
        {
          candidate: packageSourceMeasurement,
          integration: packageSourceMeasurement,
          passed: true,
          path: "package.json",
        },
      ],
      packaging_metadata_only: [],
      passed: true,
      qualification_relevant_drift: [],
      repository_root: sourceRepository,
      unexpected_integration_changes: [],
    },
    storage: { approved_evidence_roots: [workspace] },
    surfaces: Object.fromEntries(
      ["rust-library", "native-cli", "direct-annotator", "worker-annotator"].map((surface) => [
        surface,
        {
          command: [
            process.execPath,
            surfaceRunner,
            "--surface",
            surface,
            "--corpus-manifest",
            "{corpus_manifest}",
            "--run",
            "{run}",
          ],
          implementation: surface === "rust-library" || surface === "native-cli" ? "native" : "sealed-candidate",
          inputs: [
            {
              ...measurement(subprocessHelper),
              path: subprocessHelper,
              role: "subprocess-helper",
            },
            {
              ...measurement(surfaceRunner),
              path: surfaceRunner,
              role: "surface-runner",
            },
            ...(inputs[surface] ?? []),
          ],
          invocation: "synthetic fixture surface runner",
        },
      ]),
    ),
    toolchain: {
      bun: "1.4.0-fixture",
      cargo: "1.98.1-fixture",
      chrome: "156.0.8078.47-fixture",
      git: gitIdentity(),
      node: "24.22.3-fixture",
      npm: "11.19.1-fixture",
      pixi: "0.77.1-fixture",
      preparation_script: measurement(selectionImplementation),
      qualification_builder: measurement(surfaceRunner),
      subprocess_helper: measurement(subprocessHelper),
      rustc: "1.98.1-fixture",
      wasmTools: "1.239.0-fixture",
    },
  });

  return {
    build,
    buildReceipt,
    candidate,
    contract,
    corpusIdentity,
    corpusFiles,
    oracleRoot,
    packedWasm,
    packageFileCount: packageFiles.length,
    referenceManifest,
    receipt,
    rows,
    selectionImplementation,
    sourceManifest,
    stageReceipt,
    surfaceRoot,
    surfaceRunner,
  };
}

function annotationRecord(row) {
  const queryLength = row.sequence.length;
  return {
    provenance: {
      algorithm: {
        id: "trust4-standalone-port",
        sourceBaselineCommit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
        sourceBaselineVersion: "v1.1.10",
      },
      cdr3poVersion: "0.1.0",
      compatibilityProfile: { id: row.organism === "human" ? "human-bcr" : "mouse-bcr", revision: 5 },
      queryPreparationPolicy: "iupac-query-preparation/1",
      reference: {
        kind: "pack",
        packId: row.organism === "human" ? "human-bcr@1" : "mouse-bcr@1",
        rawSha256: row.organism === "human" ? "1".repeat(64) : "2".repeat(64),
      },
      runtimeLimitPolicy: "runtime-limits/2",
      schema: "cdr3po.annotation-provenance/2",
      trust4Baseline: { commit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c", version: "v1.1.10" },
    },
    result: {
      airr: {
        cCigar: "8M",
        cdr1: "ACG",
        cdr2: "CGT",
        completeVdj: "T",
        dCigar: "8M",
        germlineAlignment: row.sequence,
        jCigar: "8M",
        jIdentity: "100",
        sequence: row.sequence,
        sequenceAlignment: row.sequence,
        vCigar: "8M",
        vIdentity: "100",
      },
      cCall: geneCall(`${row.locus}C-fixture*01`, queryLength),
      dCall: geneCall(`${row.locus}D-fixture*01`, queryLength),
      engine: "trust4-port",
      jCall: geneCall(`${row.locus}J-fixture*01`, queryLength),
      junction: { aminoAcids: "TY", productive: true, queryEnd: queryLength, queryStart: 1, sequence: row.sequence },
      queryLength,
      revComp: "F",
      vCall: geneCall(`${row.locus}V-fixture*01`, queryLength),
      warnings: [],
    },
    schema: "cdr3po.annotation/3",
  };
}

function geneCall(id, queryLength) {
  return { id, queryEnd: queryLength, queryStart: 1, referenceEnd: queryLength, referenceStart: 1 };
}

function comparatorFields(record) {
  const { result } = record;
  return {
    sequence: result.airr.sequence,
    rev_comp: result.revComp,
    v_call: result.vCall?.id ?? null,
    d_call: result.dCall?.id ?? null,
    j_call: result.jCall?.id ?? null,
    c_call: result.cCall?.id ?? null,
    v_cigar: result.airr.vCigar || null,
    d_cigar: result.airr.dCigar || null,
    j_cigar: result.airr.jCigar || null,
    c_cigar: result.airr.cCigar || null,
    sequence_alignment: result.airr.sequenceAlignment || null,
    germline_alignment: result.airr.germlineAlignment || null,
    cdr1: result.airr.cdr1 || null,
    cdr2: result.airr.cdr2 || null,
    junction: result.junction?.sequence ?? null,
    junction_aa: result.junction?.aminoAcids ?? null,
    productive: result.junction?.productive === true ? "T" : result.junction?.productive === false ? "F" : null,
    v_identity: result.airr.vIdentity ? { kind: "decimal", value: result.airr.vIdentity } : null,
    j_identity: result.airr.jIdentity ? { kind: "decimal", value: result.airr.jIdentity } : null,
    complete_vdj: result.airr.completeVdj || null,
  };
}

function runQualification(
  contract,
  output,
  qualify = QUALIFY,
  preparationReceipt = path.join(path.dirname(contract), "preparation-receipt.json"),
) {
  return spawnSync(process.execPath, [
    qualify,
    "--contract",
    contract,
    "--preparation-receipt",
    preparationReceipt,
    "--evidence-root",
    output,
  ], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      NODE_OPTIONS: "--no-warnings",
      SHOULD_NOT_LEAK: "qualification-environment-sentinel",
    },
    maxBuffer: 8 * 1024 * 1024,
  });
}

test("qualification ignores an alternate Git injected through PATH", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qualification-git-path-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  const bin = path.join(workspace, "bin");
  const marker = path.join(workspace, "alternate-git-ran");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 97\n`,
    { mode: 0o755 },
  );

  const result = spawnSync(process.execPath, [
    QUALIFY,
    "--contract",
    fixture.contract,
    "--preparation-receipt",
    path.join(workspace, "preparation-receipt.json"),
    "--evidence-root",
    output,
  ], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    maxBuffer: 8 * 1024 * 1024,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(marker), false);
});

test("qualification rejects drift in the attested Git executable identity", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qualification-git-drift-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.toolchain.git.sha256 = "0".repeat(64);
  writeCanonicalJson(fixture.contract, contract);
  writeFixturePreparationReceipt(fixture, contract);

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /qualification Git executable identity drift/);
  assert.equal(fs.existsSync(output), false);
});

test("qualification caps candidate decompression before archive verification", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qualification-decompression-limit-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  fs.writeFileSync(
    fixture.candidate,
    zlib.gzipSync(Buffer.alloc(64 * 1024 * 1024 + 1), { level: 9, mtime: 0 }),
  );
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.candidate.size = measurement(fixture.candidate).bytes;
  contract.candidate.sha256 = measurement(fixture.candidate).sha256;
  const candidateBytes = fs.readFileSync(fixture.candidate);
  const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
  const actualPackPath = contract.candidate.actual_pack_path;
  const actualPack = JSON.parse(fs.readFileSync(actualPackPath, "utf8"));
  Object.assign(receipt.artifact, {
    integrity: `sha512-${crypto.createHash("sha512").update(candidateBytes).digest("base64")}`,
    sha1: crypto.createHash("sha1").update(candidateBytes).digest("hex"),
    sha256: measurement(fixture.candidate).sha256,
    sha512: crypto.createHash("sha512").update(candidateBytes).digest("hex"),
    size: candidateBytes.length,
  });
  Object.assign(actualPack[0], {
    integrity: receipt.artifact.integrity,
    shasum: receipt.artifact.sha1,
    size: candidateBytes.length,
  });
  writeCanonicalJson(actualPackPath, actualPack);
  receipt.pack.actualPackJsonSha256 = measurement(actualPackPath).sha256;
  writeCanonicalJson(fixture.receipt, receipt);
  contract.candidate.actual_pack = measurement(actualPackPath);
  contract.candidate.receipt = measurement(fixture.receipt);
  writeCanonicalJson(fixture.contract, contract);
  writeFixturePreparationReceipt(fixture, contract);

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /candidate gzip could not be decoded/);
  assert.equal(fs.existsSync(output), false);
});

function refreshFixturePreparationReceipt(fixture) {
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  writeFixturePreparationReceipt(fixture, contract);
}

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

function buildDualSuiteFixture(
  workspace,
  {
    codes = AMBIGUITY_CODES,
    coverageCodes = codes,
    coverageResultOrientations = ["forward-result"],
    omittedRunClass = null,
  } = {},
) {
  const fixture = buildRegressionFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  const regressionRecords = fixture.rows.map((row) => annotationRecord(row));
  const ambiguityCorpusRoot = path.join(workspace, "ambiguity-corpus");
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
  const ambiguityRows = AMBIGUITY_PLACEMENT_CLASSES.flatMap((placementClass) =>
    codes.flatMap((code) => {
      const mutationIndex = placementIndexes.get(placementClass);
      const rawSequence = `${sourceSequence.slice(0, mutationIndex)}${code}${sourceSequence.slice(mutationIndex + 1)}`;
      const explicitNSequence = `${sourceSequence.slice(0, mutationIndex)}N${sourceSequence.slice(mutationIndex + 1)}`;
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
        source_base: sourceSequence[mutationIndex],
        source_row_id: placementClass === "cdr2"
          ? "natural-v1-human-igh-001"
          : `fixture-source-${placementClass}`,
        source_sequence_sha256: sha256(sourceSequence),
        unchanged_source_sha256: sha256(sourceSequence),
      };
      return AMBIGUITY_RUN_CLASSES.filter((runClass) => runClass !== omittedRunClass).map(
        (runClass) => {
          const sequence = {
            "raw-code": rawSequence,
            "explicit-n": explicitNSequence,
            "unchanged-source": sourceSequence,
          }[runClass];
          return {
            case: { ...commonCase, run_class: runClass },
            id: `${groupId}-${runClass}`,
            locus: "IGH",
            organism: "human",
            sequence,
            sequence_digest: sha256(sequence),
          };
        },
      );
    }),
  );
  fs.mkdirSync(ambiguityCorpusRoot);
  const ambiguityFiles = {};
  for (const row of ambiguityRows) {
    const filename = `${row.organism}-${row.locus.toLowerCase()}.fa`;
    ambiguityFiles[filename] = `${ambiguityFiles[filename] ?? ""}>${row.id}\n${row.sequence}\n`;
  }
  for (const [filename, contents] of Object.entries(ambiguityFiles)) {
    fs.writeFileSync(path.join(ambiguityCorpusRoot, filename), contents);
  }
  const ambiguityManifestPath = path.join(ambiguityCorpusRoot, "manifest.json");
  const ambiguityCoverage = {
    codes: coverageCodes,
    groups: codes.length * AMBIGUITY_PLACEMENT_CLASSES.length,
    organism_locus_strata: ["human-IGH"],
    placement_classes: AMBIGUITY_PLACEMENT_CLASSES,
    result_orientation_classes: coverageResultOrientations,
    run_classes: AMBIGUITY_RUN_CLASSES,
  };
  writeCanonicalJson(ambiguityManifestPath, {
    corpus_id: "ambiguity-fixture-v1",
    coverage: ambiguityCoverage,
    files: Object.fromEntries(
      Object.keys(ambiguityFiles).map((filename) => [
        filename,
        measurement(path.join(ambiguityCorpusRoot, filename)),
      ]),
    ),
    rows: ambiguityRows,
    schema: "cdr3po.ambiguity-conformance-corpus/1",
    summary: { records: ambiguityRows.length },
  });
  const ambiguityIdentityPath = path.join(workspace, "ambiguity-identity.json");
  writeCanonicalJson(ambiguityIdentityPath, {
    corpus_id: "ambiguity-fixture-v1",
    coverage: ambiguityCoverage,
    files: {
      ...Object.fromEntries(
        Object.keys(ambiguityFiles).map((filename) => [
          filename,
          measurement(path.join(ambiguityCorpusRoot, filename)),
        ]),
      ),
      "manifest.json": measurement(ambiguityManifestPath),
    },
    records: ambiguityRows.length,
    schema: "cdr3po.ambiguity-conformance-identity/1",
  });
  const ambiguityRecords = ambiguityRows.map((row) => annotationRecord(row));
  const ambiguityAggregatePath = path.join(workspace, "ambiguity-aggregate.jsonl");
  fs.writeFileSync(
    ambiguityAggregatePath,
    `${ambiguityRows
      .map((row, index) =>
        JSON.stringify(
          canonical({
            fields: comparatorFields(ambiguityRecords[index]),
            id: row.id,
            schema: "cdr3po.trust4-oracle-comparator/1",
          }),
        ),
      )
      .join("\n")}\n`,
  );
  const ambiguityOraclePath = path.join(workspace, "ambiguity-oracle.json");
  const ambiguityOracle = JSON.parse(
    fs.readFileSync(path.join(fixture.oracleRoot, "oracle-manifest.json"), "utf8"),
  );
  ambiguityOracle.corpus = {
    coverage: ambiguityCoverage,
    files: Object.fromEntries(
      Object.keys(ambiguityFiles).map((filename) => [
        filename,
        measurement(path.join(ambiguityCorpusRoot, filename)),
      ]),
    ),
    id: "ambiguity-fixture-v1",
    identity: measurement(ambiguityIdentityPath),
    manifest: measurement(ambiguityManifestPath),
    records: ambiguityRows.length,
  };
  ambiguityOracle.determinism.aggregate_sha256 = measurement(ambiguityAggregatePath).sha256;
  ambiguityOracle.references = {
    [contract.references.packs.human.id]: {
      bytes: contract.references.packs.human.raw.bytes,
      organism: "human",
      records: contract.references.packs.human.raw.records,
      sha256: contract.references.packs.human.raw.sha256,
    },
  };
  ambiguityOracle.reverse_result_unavailability = reverseResultUnavailability({
    executable: ambiguityOracle.oracle.executable,
    reference: contract.references.packs.human.raw,
  });
  ambiguityOracle.schema = "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1";
  ambiguityOracle.status = "SYNTHETIC_FIXTURE_EVIDENCE";
  ambiguityOracle.totals.rows = ambiguityRows.length;
  writeCanonicalJson(ambiguityOraclePath, ambiguityOracle);

  const runner = fs.readFileSync(fixture.surfaceRunner, "utf8");
  const rewrittenRunner = runner.replace(
    /^const records = .*;$/m,
    `const recordSets = {
  "qualification-fixture-v1": ${JSON.stringify(regressionRecords)},
  "ambiguity-fixture-v1": ${JSON.stringify(ambiguityRecords)}
};
const records = recordSets[JSON.parse(fs.readFileSync(args.get("--corpus-manifest"), "utf8")).corpus_id];`,
  );
  assert.notEqual(rewrittenRunner, runner, "dual-suite fixture runner record marker is missing");
  fs.writeFileSync(fixture.surfaceRunner, rewrittenRunner, { mode: 0o755 });

  contract.schema = "cdr3po.candidate-qualification-contract/2";
  contract.lineage = fixtureLineage(contract);
  const regression = {
    comparator: contract.comparator,
    corpus: contract.corpus,
    kind: "acgt-regression",
    oracle: contract.oracle,
  };
  contract.suites = {
    "acgt-regression": regression,
    "ambiguity-conformance": {
      comparator: contract.comparator,
      corpus: {
        alphabet: "ACGTRYSWKMBDHVN",
        coverage: ambiguityCoverage,
        files: ambiguityOracle.corpus.files,
        id: "ambiguity-fixture-v1",
        identity: measurement(ambiguityIdentityPath),
        manifest: measurement(ambiguityManifestPath),
        manifest_path: ambiguityManifestPath,
        records: ambiguityRows.length,
      },
      kind: "ambiguity-conformance",
      oracle: {
        ...contract.oracle,
        aggregate: measurement(ambiguityAggregatePath),
        aggregate_path: ambiguityAggregatePath,
        evidence: measurement(ambiguityOraclePath),
        evidence_path: ambiguityOraclePath,
      },
      reverse_result_unavailability: ambiguityOracle.reverse_result_unavailability,
    },
  };
  delete contract.comparator;
  delete contract.corpus;
  delete contract.oracle;
  for (const surface of Object.values(contract.surfaces)) {
    const runnerInput = surface.inputs.find((input) => input.role === "surface-runner");
    Object.assign(runnerInput, measurement(fixture.surfaceRunner));
  }
  writeCanonicalJson(fixture.contract, contract);
  writeFixturePreparationReceipt(fixture, contract);
  return {
    ...fixture,
    ambiguityAggregatePath,
    ambiguityIdentityPath,
    ambiguityManifestPath,
    ambiguityOraclePath,
    ambiguityRows,
  };
}

function fixtureLineage(contract) {
  const fixtureSource = {
    commit: contract.source.commit,
    tree: contract.source.tree,
  };
  return {
    accepted_sources: {
      iupac_query_preparation: {
        ...fixtureSource,
        fixture_identity: "fixture-accepted-iupac-source",
        issue: 19,
        policy: "iupac-query-preparation/1",
      },
      runtime_limits: {
        ...fixtureSource,
        fixture_identity: "fixture-accepted-runtime-limits-source",
        issue: 16,
        policy: "runtime-limits/2",
      },
    },
    final_candidate: {
      ...fixtureSource,
      issue: 13,
      qualification_integration_base: contract.source_reconciliation.integration_base,
    },
    handoff: {
      candidate_bytes: "exact-sealed-candidate-no-rebuild",
      from_issue: 13,
      policy: "issue-13-exact-candidate-to-issue-14-distribution/1",
      preparation_receipt: "exact-required-measured-input",
      publication_status: contract.policy.publication_status,
      qualification_contract: "exact-required-measured-input",
      source_policy: "reconciled-final-candidate-ancestor-with-zero-qualified-drift",
      to_issue: 14,
    },
    mode: "fixture",
    schema: "cdr3po.final-candidate-lineage/1",
    source_binding: {
      candidate_source: contract.source_reconciliation.candidate_source,
      candidate_source_ancestor: true,
      integration_base: contract.source_reconciliation.integration_base,
      metadata_checks_passed: contract.source_reconciliation.metadata_checks.length,
      package_source_checks_passed: contract.source_reconciliation.package_source_checks.length,
      qualification_relevant_drift: 0,
      unexpected_integration_changes: 0,
    },
  };
}

function writeFixturePreparationReceipt(fixture, contract) {
  writeCanonicalJson(path.join(path.dirname(fixture.contract), "preparation-receipt.json"), {
    build: fixture.build,
    build_receipt: contract.build_receipt,
    candidate: {
      actual_pack: { path: contract.candidate.actual_pack_path, ...contract.candidate.actual_pack },
      artifact: {
        bytes: contract.candidate.size,
        path: contract.candidate.tarball_path,
        sha256: contract.candidate.sha256,
      },
      receipt: { path: contract.candidate.receipt_path, ...contract.candidate.receipt },
      stage_receipt: {
        path: contract.candidate.stage_receipt_path,
        ...contract.candidate.stage_receipt,
      },
    },
    contract: { path: fixture.contract, ...measurement(fixture.contract) },
    fixture: true,
    lineage: contract.lineage,
    package: {
      files: fixture.packageFileCount,
      manifest: { path: fixture.referenceManifest, ...measurement(fixture.referenceManifest) },
      name: "@axonflux/cdr3po-wasm",
      version: contract.runtime.cdr3po_version,
      wasm: { path: fixture.packedWasm, ...measurement(fixture.packedWasm) },
    },
    policy: contract.policy,
    schema: "cdr3po.candidate-qualification-preparation/2",
    source: contract.source,
    source_reconciliation: contract.source_reconciliation,
    status: "SYNTHETIC_PREPARATION_READY",
    tooling: {
      builder: contract.toolchain.qualification_builder,
      git: contract.toolchain.git,
      prepare: contract.toolchain.preparation_script,
    },
  });
}

function buildFixture(workspace) {
  return buildDualSuiteFixture(workspace);
}

test("qualification rejects malformed contract JSON without printing its contents", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qualification-redaction-"));
  try {
    const fixture = buildFixture(workspace);
    const output = path.join(workspace, "evidence");
    const sentinel = "UNSAFE_PAYLOAD";
    fs.writeFileSync(fixture.contract, sentinel);

    const result = runQualification(fixture.contract, output);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /qualification contract is malformed JSON/);
    assert.ok(!result.stderr.includes(sentinel), "qualification leaked malformed contract content");
    assert.equal(result.stdout, "");
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});

test("qualification requires the exact preparation receipt and rejects swapped or mutated receipts", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-preparation-receipt-binding-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  const missing = path.join(workspace, "missing-preparation-receipt.json");
  const missingResult = runQualification(fixture.contract, output, QUALIFY, missing);
  assert.equal(missingResult.status, 1, missingResult.stdout);
  assert.match(missingResult.stderr, /candidate preparation receipt is missing/);
  assert.equal(fs.existsSync(output), false);

  const otherWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-swapped-preparation-receipt-"));
  const other = buildFixture(otherWorkspace);
  const swappedResult = runQualification(
    fixture.contract,
    output,
    QUALIFY,
    path.join(otherWorkspace, "preparation-receipt.json"),
  );
  assert.equal(swappedResult.status, 1, swappedResult.stdout);
  assert.match(swappedResult.stderr, /qualification-contract binding drift/);
  assert.equal(fs.existsSync(output), false);

  const receiptPath = path.join(workspace, "preparation-receipt.json");
  const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  receipt.candidate.artifact.sha256 = "0".repeat(64);
  writeCanonicalJson(receiptPath, receipt);
  const mutatedResult = runQualification(fixture.contract, output);
  assert.equal(mutatedResult.status, 1, mutatedResult.stdout);
  assert.match(mutatedResult.stderr, /candidate artifact binding drift/);
  assert.equal(fs.existsSync(output), false);

  writeFixturePreparationReceipt(
    fixture,
    JSON.parse(fs.readFileSync(fixture.contract, "utf8")),
  );
  const staleSourceReceipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  staleSourceReceipt.source.tree = "0".repeat(40);
  writeCanonicalJson(receiptPath, staleSourceReceipt);
  const staleSourceResult = runQualification(fixture.contract, output);
  assert.equal(staleSourceResult.status, 1, staleSourceResult.stdout);
  assert.match(staleSourceResult.stderr, /source, lineage, or policy binding drift/);
  assert.equal(fs.existsSync(output), false);
});

test("qualification rejects rebuilt WASM that disagrees with the exact candidate archive", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qualification-build-binding-"));
  try {
    const fixture = buildFixture(workspace);
    const output = path.join(workspace, "evidence");
    const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
    const rebuild = JSON.parse(fs.readFileSync(fixture.buildReceipt, "utf8"));
    fs.writeFileSync(fixture.build.wasm.path, "different fixture build\n");
    const changed = measurement(fixture.build.wasm.path);
    rebuild.artifacts.wasm = changed;
    writeCanonicalJson(fixture.buildReceipt, rebuild);
    Object.assign(fixture.build.wasm, changed);
    const rebuiltInput = contract.surfaces["direct-annotator"].inputs.find(({ role }) => role === "rebuilt-wasm");
    Object.assign(rebuiltInput, changed);
    Object.assign(contract.build_receipt, measurement(fixture.buildReceipt));
    writeCanonicalJson(fixture.contract, contract);
    writeFixturePreparationReceipt(fixture, contract);

    const result = runQualification(fixture.contract, output);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /packed WASM does not match the exact candidate-source WASM build/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});

test("qualification rejects a self-consistent but wrong contract and preparation lineage", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-wrong-lineage-binding-"));
  const fixture = buildFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.lineage.accepted_sources.iupac_query_preparation.policy = "wrong-query-policy/1";
  contract.runtime.query_preparation_policy = "wrong-query-policy/1";
  writeCanonicalJson(fixture.contract, contract);
  writeFixturePreparationReceipt(fixture, contract);
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /qualification runtime policy identity drift|IUPAC lineage identity drift/);
  assert.equal(fs.existsSync(output), false);
});

test("qualification re-attests raw pack and source provenance before execution", () => {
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
        actualPack[0].integrity = `sha512-${Buffer.from("drift").toString("base64")}`;
      },
    },
    {
      message: /candidate stage\/source provenance drift/,
      mutate({ stageReceipt }) {
        stageReceipt.source.commit = "0".repeat(40);
      },
    },
  ];

  for (const [index, scenario] of cases.entries()) {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `cdr3po-qualification-provenance-${index}-`));
    const fixture = buildFixture(workspace);
    const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
    const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
    const stageReceipt = JSON.parse(fs.readFileSync(fixture.stageReceipt, "utf8"));
    const actualPackPath = contract.candidate.actual_pack_path;
    const actualPack = JSON.parse(fs.readFileSync(actualPackPath, "utf8"));
    scenario.mutate({ actualPack, receipt, stageReceipt });
    writeCanonicalJson(actualPackPath, actualPack);
    writeCanonicalJson(fixture.stageReceipt, stageReceipt);
    receipt.pack.actualPackJsonSha256 = measurement(actualPackPath).sha256;
    receipt.staging.receiptSha256 = measurement(fixture.stageReceipt).sha256;
    writeCanonicalJson(fixture.receipt, receipt);
    contract.candidate.actual_pack = measurement(actualPackPath);
    contract.candidate.receipt = measurement(fixture.receipt);
    contract.candidate.stage_receipt = measurement(fixture.stageReceipt);
    writeCanonicalJson(fixture.contract, contract);
    refreshFixturePreparationReceipt(fixture);
    const output = path.join(workspace, "evidence");

    const result = runQualification(fixture.contract, output);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, scenario.message);
    assert.equal(fs.existsSync(output), false);
  }
});

test("qualifies ambiguity-conformance and ACGT-regression suites independently", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-dual-suite-"));
  const fixture = buildDualSuiteFixture(workspace);
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(output).mode & 0o777, 0o555);
  assert.equal(fs.statSync(path.join(output, "SUMMARY.md")).mode & 0o777, 0o444);
  assert.equal(
    fs.readFileSync(path.join(output, "SUMMARY.md.sha256"), "utf8"),
    `${measurement(path.join(output, "SUMMARY.md")).sha256}  SUMMARY.md\n`,
  );
  const report = JSON.parse(fs.readFileSync(path.join(output, "qualification-report.json"), "utf8"));
  assert.deepEqual(Object.keys(report.suites).sort(), ["acgt-regression", "ambiguity-conformance"]);
  assert.equal(report.suites["acgt-regression"].totals.rows, 2);
  assert.equal(report.suites["acgt-regression"].totals.field_comparisons, 2 * 4 * 2 * 20);
  assert.equal(
    report.suites["ambiguity-conformance"].totals.rows,
    AMBIGUITY_CODES.length * AMBIGUITY_PLACEMENT_CLASSES.length * AMBIGUITY_RUN_CLASSES.length,
  );
  assert.equal(
    report.suites["ambiguity-conformance"].totals.field_comparisons,
    AMBIGUITY_CODES.length * AMBIGUITY_PLACEMENT_CLASSES.length * AMBIGUITY_RUN_CLASSES.length * 4 * 2 * 20,
  );
  assert.deepEqual(report.suites["ambiguity-conformance"].coverage.codes, AMBIGUITY_CODES);
  assert.deepEqual(report.suites["ambiguity-conformance"].coverage.result_orientation_classes, [
    "forward-result",
  ]);
  assert.deepEqual(report.suites["ambiguity-conformance"].coverage.organism_locus_strata, [
    "human-IGH",
  ]);
  assert.deepEqual(
    report.suites["ambiguity-conformance"].reverse_result_unavailability,
    JSON.parse(fs.readFileSync(fixture.ambiguityOraclePath, "utf8")).reverse_result_unavailability,
  );
  assert.deepEqual(
    report.reverse_result_unavailability,
    report.suites["ambiguity-conformance"].reverse_result_unavailability,
  );
  assert.equal(
    report.totals.field_comparisons,
    (2 + AMBIGUITY_CODES.length * AMBIGUITY_PLACEMENT_CLASSES.length * AMBIGUITY_RUN_CLASSES.length) * 4 * 2 * 20,
  );
  assert.equal(
    report.totals.suite_rows,
    2 + AMBIGUITY_CODES.length * AMBIGUITY_PLACEMENT_CLASSES.length * AMBIGUITY_RUN_CLASSES.length,
  );
  const reportText = JSON.stringify(report);
  const summary = fs.readFileSync(path.join(output, "SUMMARY.md"), "utf8");
  for (const row of fixture.ambiguityRows) {
    assert.equal(reportText.includes(row.sequence), false, "report disclosed an ambiguity query");
    assert.equal(summary.includes(row.sequence), false, "summary disclosed an ambiguity query");
  }
});

test("production qualification requires a sealed contract bound to the current workspace", (t) => {
  const workspace = fs.mkdtempSync("/data/tmp/opencode/cdr3po-candidate-evidence-mode-");
  t.after(() => fs.rmSync(workspace, { force: true, recursive: true }));
  const contract = path.join(workspace, "contract.json");
  const output = path.join(workspace, "evidence");
  const identity = identifyWorkspace();
  writeCanonicalJson(contract, { storage: { workspace: { ...identity, rootIdentity: { device: "0", inode: "0" } } } });
  fs.chmodSync(contract, 0o644);
  const writable = runQualification(contract, output);
  assert.equal(writable.status, 1, writable.stdout);
  assert.match(writable.stderr, /qualification contract mode drift/);
  fs.chmodSync(contract, 0o444);
  const mismatched = runQualification(contract, output);
  assert.equal(mismatched.status, 1, mismatched.stdout);
  assert.match(mismatched.stderr, /qualification workspace binding drift/);
  assert.equal(fs.existsSync(output), false);
});

test("qualification rejects noncanonical production suite cardinalities", (t) => {
  const workspace = fs.mkdtempSync("/data/tmp/opencode/cdr3po-candidate-production-cardinality-");
  t.after(() => fs.rmSync(workspace, { force: true, recursive: true }));
  const fixture = buildDualSuiteFixture(workspace);
  const output = path.join(workspace, "evidence");
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  delete contract.fixture;
  contract.lineage.mode = "production";
  contract.storage = { workspace: identifyWorkspace() };
  writeCanonicalJson(fixture.contract, contract);
  fs.chmodSync(fixture.contract, 0o444);

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /qualification ACGT corpus must contain exactly 300 rows/);
  assert.equal(fs.existsSync(output), false);
});

test("production qualification rejects self-declared 300-row strata and replacement oracle measurements", () => {
  const workspace = fs.mkdtempSync("/data/tmp/opencode/cdr3po-candidate-unfrozen-");
  try {
    const fixture = buildDualSuiteFixture(workspace);
    const output = path.join(workspace, "evidence");
    const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
    delete contract.fixture;
    contract.lineage.mode = "production";
    contract.storage = { workspace: identifyWorkspace() };
    const regression = contract.suites["acgt-regression"];
    regression.corpus.records = 300;
    regression.corpus.strata = { "human-IGH": 300 };
    const check = (message) => {
      fs.chmodSync(fixture.contract, 0o600);
      writeCanonicalJson(fixture.contract, contract);
      fs.chmodSync(fixture.contract, 0o444);
      const result = runQualification(fixture.contract, output);
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.equal(fs.existsSync(output), false);
    };
    check(/qualification ACGT strata must contain exactly 50 rows each/);
    regression.corpus.strata = Object.fromEntries(
      ["human-IGH", "human-IGK", "human-IGL", "mouse-IGH", "mouse-IGK", "mouse-IGL"].map((name) => [name, 50]),
    );
    check(/acgt-regression frozen oracle evidence identity drift/);
  } finally {
    fs.rmSync(workspace, { force: true, recursive: true });
  }
});

test("qualification accepts Human-only ambiguity evidence while retaining Human/Mouse regression evidence", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-reference-scope-"));
  const fixture = buildDualSuiteFixture(workspace);
  const ambiguityOracle = JSON.parse(fs.readFileSync(fixture.ambiguityOraclePath, "utf8"));
  const regressionOracle = JSON.parse(
    fs.readFileSync(path.join(fixture.oracleRoot, "oracle-manifest.json"), "utf8"),
  );

  assert.deepEqual(Object.keys(ambiguityOracle.references), ["human-bcr@1"]);
  assert.deepEqual(Object.keys(regressionOracle.references).sort(), ["human-bcr@1", "mouse-bcr@1"]);
  const result = runQualification(fixture.contract, path.join(workspace, "evidence"));
  assert.equal(result.status, 0, result.stderr);
});

test("rejects incomplete ambiguity-code coverage even when identities agree", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-code-coverage-"));
  const fixture = buildDualSuiteFixture(workspace, { codes: ["R"] });
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /ambiguity conformance code coverage drift/);
  assert.equal(fs.existsSync(output), false);
});

test("rejects ambiguity result-orientation coverage metadata that does not match corpus rows", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-orientation-coverage-"));
  const fixture = buildDualSuiteFixture(workspace, { coverageResultOrientations: ["reverse-result"] });
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /ambiguity conformance result-orientation coverage drift/);
  assert.equal(fs.existsSync(output), false);
});

test("qualification rejects reverse-result unavailability evidence with a discovered reverse result", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-reverse-result-"));
  const fixture = buildDualSuiteFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.suites["ambiguity-conformance"].reverse_result_unavailability.searches[0].reverse_results = 1;
  contract.suites["ambiguity-conformance"].reverse_result_unavailability.searches[0].empty_rev_comp_results -= 1;
  writeCanonicalJson(fixture.contract, contract);
  refreshFixturePreparationReceipt(fixture);
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /reverse-result unavailability search must report zero reverse results/);
  assert.equal(fs.existsSync(output), false);
});

test("qualification rejects reverse-result unavailability evidence that drifts from oracle evidence", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-reverse-evidence-drift-"));
  const fixture = buildDualSuiteFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.suites["ambiguity-conformance"].reverse_result_unavailability.searches[0].summary.sha256 =
    "0".repeat(64);
  writeCanonicalJson(fixture.contract, contract);
  refreshFixturePreparationReceipt(fixture);
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /reverse-result unavailability evidence identity drift/);
  assert.equal(fs.existsSync(output), false);
});

test("rejects ambiguity coverage that omits a required placement class", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-placement-coverage-"));
  const fixture = buildDualSuiteFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.suites["ambiguity-conformance"].corpus.coverage.placement_classes = contract.suites[
    "ambiguity-conformance"
  ].corpus.coverage.placement_classes.filter((value) => value !== "j-overlap");
  writeCanonicalJson(fixture.contract, contract);
  refreshFixturePreparationReceipt(fixture);
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /required placement coverage drift/);
  assert.equal(fs.existsSync(output), false);
});

test("rejects an ambiguity group missing one required control run", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-control-coverage-"));
  const fixture = buildDualSuiteFixture(workspace, { omittedRunClass: "unchanged-source" });
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /ambiguity conformance group control coverage drift/);
  assert.equal(fs.existsSync(output), false);
});

test("rejects ambiguity control rows whose shared group metadata drifts", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-group-metadata-"));
  const fixture = buildDualSuiteFixture(workspace);
  const manifest = JSON.parse(fs.readFileSync(fixture.ambiguityManifestPath, "utf8"));
  const mutation = manifest.rows.find(
    (row) => row.case.code === "R" && row.case.run_class === "explicit-n",
  );
  mutation.case.source_row_id = "different-source-row";
  writeCanonicalJson(fixture.ambiguityManifestPath, manifest);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.suites["ambiguity-conformance"].corpus.manifest = measurement(
    fixture.ambiguityManifestPath,
  );
  writeCanonicalJson(fixture.contract, contract);
  refreshFixturePreparationReceipt(fixture);
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /ambiguity conformance group identity drift/);
  assert.equal(fs.existsSync(output), false);
});

function assertSummaryMatchesReport(report, summary) {
  for (const heading of [
    "## Candidate and source",
    "## Toolchains and runtimes",
    "## TRUST4 oracle",
    "## Reference Packs",
    "## Qualification Corpus",
    "## Qualification suites",
    "## Expected oracle and frozen comparator",
    "## Surface results",
    "## Rights and continuing limits",
  ]) {
    assert.match(summary, new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
  }

  const requiredValues = [
    report.candidate.artifact.package,
    report.candidate.artifact.version,
    report.candidate.artifact.sha256,
    report.candidate.artifact.integrity,
    report.contract.sha256,
    report.preparation_receipt.sha256,
    report.source.commit,
    report.source.tree,
    report.lineage.accepted_sources.runtime_limits.commit,
    report.lineage.accepted_sources.runtime_limits.tree,
    report.lineage.accepted_sources.iupac_query_preparation.commit,
    report.lineage.accepted_sources.iupac_query_preparation.tree,
    report.lineage.final_candidate.commit,
    report.lineage.final_candidate.tree,
    report.lineage.handoff.policy,
    report.source_reconciliation.integration_base.commit,
    report.source_reconciliation.integration_base.tree,
    ...report.source_reconciliation.packaging_metadata_only,
    ...report.source_reconciliation.integration_changes,
    report.tooling.rustc,
    report.tooling.cargo,
    report.tooling.node,
    report.tooling.npm,
    report.tooling.bun,
    report.tooling.chrome,
    report.tooling.wasmTools,
    report.tooling.preparation_script.sha256,
    report.tooling.qualification_builder.sha256,
    report.tooling.subprocess_helper.sha256,
    report.tooling.qualify_source.sha256,
    report.oracle.trust4.version,
    report.oracle.trust4.commit,
    report.oracle.trust4.executable.sha256,
    report.oracle.trust4.environment.manifest.sha256,
    report.oracle.trust4.environment.lock.sha256,
    ...report.oracle.invocation.arguments,
    ...Object.entries(report.oracle.invocation.environment).flat(),
    report.references.manifest.sha256,
    report.references.packs.human.id,
    report.references.packs.human.raw.sha256,
    report.references.packs.human.compressed.sha256,
    report.references.packs.mouse.id,
    report.references.packs.mouse.raw.sha256,
    report.references.packs.mouse.compressed.sha256,
    report.corpus.id,
    report.corpus.manifest.sha256,
    report.corpus.identity.sha256,
    report.corpus.source_manifest.sha256,
    report.corpus.selection_implementation.sha256,
    ...Object.values(report.suites).flatMap((suite) => [
      suite.name,
      suite.kind,
      suite.corpus.id,
      suite.corpus.manifest.sha256,
      suite.corpus.identity.sha256,
      suite.oracle.contract.sha256,
      suite.oracle.evidence.sha256,
      suite.oracle.aggregate.sha256,
      String(suite.totals.rows),
      String(suite.totals.runs_per_surface),
      String(suite.totals.field_comparisons),
      ...(suite.coverage
        ? [
            ...suite.coverage.codes,
            ...suite.coverage.result_orientation_classes,
            ...suite.coverage.organism_locus_strata,
            ...suite.coverage.placement_classes,
            ...suite.coverage.run_classes,
            String(suite.coverage.groups),
          ]
        : []),
      ...(suite.reverse_result_unavailability
        ? [
            suite.reverse_result_unavailability.schema,
            suite.reverse_result_unavailability.status,
            suite.reverse_result_unavailability.cases.sha256,
            suite.reverse_result_unavailability.oracle.executable.sha256,
            suite.reverse_result_unavailability.reference.sha256,
            ...suite.reverse_result_unavailability.searches.flatMap((search) => [
              search.id,
              String(search.checked),
              String(search.reverse_results),
              search.results.sha256,
              search.summary.sha256,
              ...search.arguments,
            ]),
          ]
        : []),
      ...Object.values(suite.surfaces).flatMap((surface) =>
        surface.runs.map((run) => run.record_aggregate.sha256),
      ),
    ]),
    report.oracle.contract.sha256,
    report.oracle.evidence.sha256,
    report.oracle.aggregate.sha256,
    report.oracle.canonical_evidence_identity.sha256,
    ...report.trust4_oracle_parity.compared_fields,
    ...Object.keys(report.surfaces),
    ...Object.values(report.surfaces).flatMap((surface) => surface.command),
    ...Object.values(report.surfaces).flatMap((surface) =>
      surface.inputs.flatMap((input) => [input.role, input.sha256]),
    ),
    ...report.warning_policy.allowed_result_warnings,
    ...Object.entries(report.warning_policy.observed_result_warnings).flat(),
    String(report.totals.rows),
    String(report.totals.surfaces),
    String(report.totals.runs_per_surface),
    String(report.totals.field_comparisons),
    report.authorization.publication_status,
    report.reverse_result_unavailability.status,
  ];
  for (const value of requiredValues) {
    assert.equal(
      summary.includes(String(value)),
      true,
      `human summary omits report identity value: ${String(value)}`,
    );
  }
  assert.match(summary, /Research use only; not validated for clinical diagnosis or treatment\./);
  assert.match(summary, /Publication authorized: \*\*no\*\*/);
  assert.match(summary, /Redistribution authorized: \*\*no\*\*/);
}

function assertSummaryGeneratorRejectsMutation({ find, name, replace }) {
  test(`qualification gate rejects human-summary ${name} mutant`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-summary-mutant-"));
    const fixture = buildFixture(workspace);
    const output = path.join(workspace, "evidence");
    const mutant = path.join(workspace, "qualify-mutant.mjs");
    const source = fs.readFileSync(QUALIFY, "utf8");
    assert.equal(source.includes(find), true, `summary mutation marker is missing: ${find}`);
    const mutated = source.replace(find, replace).replace(/from "(\.{1,2}\/[^"\n]+)"/gu,
      (_match, specifier) => `from "${new URL(specifier, pathToFileURL(QUALIFY)).href}"`);
    fs.writeFileSync(mutant, mutated, { mode: 0o755 });

    const result = runQualification(fixture.contract, output, mutant);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /human summary contract violation/);
    assert.equal(fs.existsSync(output), false);
  });
}

function updateFixtureContract(fixture, mutate = () => {}) {
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  for (const surface of Object.values(contract.surfaces)) {
    const runnerInput = surface.inputs.find((input) => input.role === "surface-runner");
    Object.assign(runnerInput, measurement(fixture.surfaceRunner));
  }
  mutate(contract);
  writeCanonicalJson(fixture.contract, contract);
  writeFixturePreparationReceipt(fixture, contract);
}

function installRunnerMutation(fixture, source, { afterOutput = false, mutateContract } = {}) {
  const mutationSource = typeof source === "function" ? source(fixture) : source;
  const marker = afterOutput
    ? 'process.stdout.write(JSON.stringify(output) + "\\n");'
    : "const output = {";
  const runner = fs.readFileSync(fixture.surfaceRunner, "utf8");
  assert.equal(runner.includes(marker), true, `surface runner mutation marker is missing: ${marker}`);
  fs.writeFileSync(
    fixture.surfaceRunner,
    runner.replace(marker, `${mutationSource}\n${marker}`),
    { mode: 0o755 },
  );
  updateFixtureContract(fixture, mutateContract);
}

function firstRustRecordMutation(source) {
  return `if (args.get("--surface") === "rust-library") {
  const record = records[0];
  ${source}
}`;
}

function assertGateRejectsMutant({ expected, name, source, afterOutput = false, mutateContract }) {
  test(`qualification gate rejects independent ${name} mutant`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-mutant-"));
    const fixture = buildFixture(workspace);
    const output = path.join(workspace, "evidence");
    installRunnerMutation(fixture, source, { afterOutput, mutateContract });

    const result = runQualification(fixture.contract, output);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, expected);
    assert.equal(fs.existsSync(output), false);
  });
}

test("qualifies all four public surfaces twice and emits deterministic fixture evidence", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-qualification-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(output, "qualification-report.json"), "utf8"));
  assert.equal(report.schema, "cdr3po.candidate-qualification-fixture-evidence/1");
  assert.equal(report.contract_validation.record_schema, "cdr3po.annotation/3");
  assert.equal(report.contract_validation.provenance_schema, "cdr3po.annotation-provenance/2");
  assert.deepEqual(report.contract_validation.query_fields_checked, []);
  assert.equal(report.status, "SYNTHETIC_FIXTURE_EVIDENCE");
  assert.equal(report.fixture, true);
  assert.deepEqual(report.lineage, JSON.parse(fs.readFileSync(fixture.contract, "utf8")).lineage);
  assert.deepEqual(
    report.preparation_receipt,
    measurement(path.join(workspace, "preparation-receipt.json")),
  );
  assert.equal(report.totals.rows, 2);
  assert.equal(report.totals.strata, 2);
  assert.equal(report.totals.surfaces, 4);
  assert.equal(report.totals.runs_per_surface, 2);
  assert.equal(
    report.totals.field_comparisons,
    (2 + AMBIGUITY_CODES.length * AMBIGUITY_PLACEMENT_CLASSES.length * AMBIGUITY_RUN_CLASSES.length) * 4 * 2 * 20,
  );
  assert.equal(report.totals.mismatches, 0);
  assert.equal(report.totals.known_warning_occurrences, 0);
  assert.equal(report.totals.unknown_warnings, 0);
  assert.equal(report.determinism.all_surfaces_byte_identical, true);
  assert.equal(report.cross_target_conformance.complete_records_byte_identical, true);
  assert.equal(report.trust4_oracle_parity.all_rows_all_fields_match, true);
  assert.equal(report.sealed_candidate_execution.sealed_candidate_surfaces_passed, true);
  assert.equal(report.sealed_candidate_execution.adapter_mutation_matrix.passed, true);
  assert.equal(annotationRecordMutants().length, 146);
  assert.equal(
    report.sealed_candidate_execution.adapter_mutation_matrix.cases,
    annotationRecordMutants().length,
  );
  assert.equal(
    report.sealed_candidate_execution.adapter_mutation_matrix.total_executions,
    annotationRecordMutants().length * 2,
  );
  assert.equal(report.sealed_candidate_execution.adapter_mutation_matrix.survivors, 0);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(report.sealed_candidate_execution.adapter_mutation_matrix.surfaces).map(
        ([surface, result]) => [
          surface,
          {
            executions: result.executions,
            independent_processes: result.independent_processes,
            rejections: result.rejections,
            survivors: result.survivors,
          },
        ],
      ),
    ),
    {
      "direct-annotator": {
        executions: annotationRecordMutants().length,
        independent_processes: true,
        rejections: annotationRecordMutants().length,
        survivors: 0,
      },
      "worker-annotator": {
        executions: annotationRecordMutants().length,
        independent_processes: true,
        rejections: annotationRecordMutants().length,
        survivors: 0,
      },
    },
  );
  assert.equal(report.distribution_qualification.established, false);
  assert.equal(report.authorization.publication_authorized, false);
  assert.equal(
    report.authorization.publication_status,
    "APPROVED_FOR_PUBLIC_NPM",
  );
  const summary = fs.readFileSync(path.join(output, "SUMMARY.md"), "utf8");
  assert.match(
    summary,
    /Synthetic fixture evidence only.*does not establish production qualification/is,
  );
  const reportDigest = measurement(path.join(output, "qualification-report.json")).sha256;
  assert.ok(summary.includes(`Qualification report SHA-256: \`${reportDigest}\``), "summary must bind the exact report bytes for distribution");
  assert.equal(fs.readFileSync(path.join(output, "qualification-report.json.sha256"), "utf8"),
    `${reportDigest}  qualification-report.json\n`);
  assert.match(summary, /Distribution Qualification:\*\* not established by this report/);
  assert.equal(report.runtime.cdr3po_version, report.candidate.artifact.version);
  assert.equal(report.source_reconciliation.passed, true);
  assert.equal(report.source_reconciliation.candidate_source_ancestor, true);
  assert.deepEqual(report.source_reconciliation.qualification_relevant_drift, []);
  for (const surface of Object.values(report.surfaces)) {
    assert.equal(Array.isArray(surface.command), true);
    assert.equal(surface.command.length > 0, true);
  }
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  for (const [suiteName, suite] of Object.entries(report.suites)) {
    for (const [surface, evidence] of Object.entries(suite.surfaces)) {
      for (const run of evidence.runs) {
        assert.deepEqual(run.invocation, {
          argv: [process.execPath, fixture.surfaceRunner, "--surface", surface,
            "--corpus-manifest", contract.suites[suiteName].corpus.manifest_path, "--run", String(run.run)],
          cwd: path.dirname(process.execPath),
          environment: { LC_ALL: "C", TZ: "UTC" },
        });
      }
    }
  }
  assert.equal(report.references.packs.human.raw.sha256, report.profiles.human.raw_sha256);
  assert.equal(report.references.packs.mouse.raw.sha256, report.profiles.mouse.raw_sha256);
  assert.deepEqual(report.oracle.comparator.fields, report.trust4_oracle_parity.compared_fields);
  assert.deepEqual(report.oracle.comparator.numeric_fields, report.trust4_oracle_parity.numeric_fields);
  assert.deepEqual(report.oracle.comparator.typed_absence, report.trust4_oracle_parity.typed_absence);
  assert.equal(report.oracle.comparator.schema, report.trust4_oracle_parity.schema);
  assertSummaryMatchesReport(report, summary);
});

assertSummaryGeneratorRejectsMutation({
  find: "## Toolchains and runtimes\n\n",
  name: "mandatory-section omission",
  replace: "## Runtime versions\n\n",
});

assertSummaryGeneratorRejectsMutation({
  find: "- SHA-256: \\`${report.candidate.artifact.sha256}\\`",
  name: "candidate-identity mismatch",
  replace: "- SHA-256: \\`" + "0".repeat(64) + "\\`",
});

test("qualification gate rejects a reference identity mismatch before surface execution", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-summary-reference-drift-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  updateFixtureContract(fixture, (contract) => {
    contract.references.packs.human.raw.sha256 = "9".repeat(64);
  });

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /human reference identity drift/);
  assert.equal(fs.existsSync(output), false);
});

test("qualification gate rejects omission of the corpus source-manifest identity", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-summary-corpus-identity-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  updateFixtureContract(fixture, (contract) => {
    delete contract.suites["acgt-regression"].corpus.source_manifest;
  });

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /qualification corpus source-manifest identity is missing or malformed/);
  assert.equal(fs.existsSync(output), false);
});

test("rejects surface runner identity drift before qualification", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-runner-drift-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  fs.appendFileSync(fixture.surfaceRunner, "// identity drift\n");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /rust-library surface input surface-runner identity drift/);
  assert.equal(fs.existsSync(output), false);
});

test("rejects an unknown Annotation Result warning even when every surface agrees", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-warning-mutant-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  const source = fs
    .readFileSync(fixture.surfaceRunner, "utf8")
    .replaceAll('"warnings":[]', '"warnings":["fixture warning drift"]');
  fs.writeFileSync(fixture.surfaceRunner, source);
  updateFixtureContract(fixture);

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /emitted unknown result warning: fixture warning drift/);
  assert.equal(fs.existsSync(output), false);
});

for (const [field, current, wrong, diagnostic] of [
  ["version", '"cdr3poVersion":"0.1.0"', '"cdr3poVersion":"0.1.1"', /cdr3po version provenance drift/],
  ["profile revision", '"revision":5', '"revision":4', /compatibility-profile provenance drift/],
  ["record schema", '"cdr3po.annotation/3"', '"cdr3po.annotation/2"', /record schema drift/],
  ["provenance schema", '"cdr3po.annotation-provenance/2"', '"cdr3po.annotation-provenance/1"', /provenance schema drift/],
  ["legacy qualification", '"cdr3poVersion":"0.1.0"', '"cdr3poVersion":"0.1.0","qualification":{"status":"unqualified","reason":"PROFILE_NOT_QUALIFIED","evidenceId":null}', /provenance fields are malformed/],
  ["retired organism", '"cdr3poVersion":"0.1.0"', '"cdr3poVersion":"0.1.0","organism":"human"', /provenance fields are malformed/],
  ["retired locus", '"cdr3poVersion":"0.1.0"', '"cdr3poVersion":"0.1.0","locus":"IGH"', /provenance fields are malformed/],
]) {
  test(`rejects globally consistent Annotation Provenance drift: ${field}`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-provenance-drift-"));
    const fixture = buildFixture(workspace);
    const output = path.join(workspace, "evidence");
    const source = fs.readFileSync(fixture.surfaceRunner, "utf8");
    assert.ok(source.includes(current), `missing ${field} fixture`);
    fs.writeFileSync(fixture.surfaceRunner, source.replaceAll(current, wrong));
    updateFixtureContract(fixture);

    const result = runQualification(fixture.contract, output);
    assert.equal(result.status, 1);
    assert.match(result.stderr, diagnostic);
    assert.equal(fs.existsSync(output), false);
  });
}

test("rejects qualification corpus FASTA identity drift before surface execution", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-corpus-drift-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  fs.appendFileSync(fixture.corpusFiles["human-igh.fa"], ">unexpected\nACGT\n");

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /(?:qualification|acgt-regression) corpus FASTA human-igh\.fa identity drift/);
  assert.equal(fs.existsSync(output), false);
});

for (const [label, relative] of [
  ["corpus FASTA", "corpus/human-igh.fa"],
  ["TRUST4 oracle aggregate", "oracle/aggregate.jsonl"],
  ["TRUST4 oracle evidence", "oracle/oracle-manifest.json"],
]) {
  test(`qualification re-attests ${label} after the final surface run`, () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-post-run-"));
    try {
      const fixture = buildDualSuiteFixture(workspace);
      const output = path.join(workspace, "evidence");
      const file = path.join(workspace, relative);
      assert.ok(fs.existsSync(file));
      const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
      installRunnerMutation(fixture, `
if (args.get("--corpus-manifest") === ${JSON.stringify(contract.suites["ambiguity-conformance"].corpus.manifest_path)} &&
    args.get("--surface") === "worker-annotator" && args.get("--run") === "2") {
  fs.appendFileSync(${JSON.stringify(file)}, "drift");
}`, { afterOutput: true });
      const result = runQualification(fixture.contract, output);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, new RegExp(`${label}.*identity drift`));
      assert.equal(fs.existsSync(output), false);
    } finally {
      const fd = openDirectoryPath(workspace);
      try { removeDirectoryContents(fd); } finally { fs.closeSync(fd); }
      fs.rmdirSync(workspace);
    }
  });
}

test("rejects a self-consistent corpus FASTA that does not reproduce manifest rows", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-candidate-corpus-content-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  fs.writeFileSync(fixture.corpusFiles["human-igh.fa"], ">wrong-row-id\nACGTACGT\n");

  const manifestPath = path.join(path.dirname(fixture.corpusFiles["human-igh.fa"]), "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.files["human-igh.fa"] = measurement(fixture.corpusFiles["human-igh.fa"]);
  writeCanonicalJson(manifestPath, manifest);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  contract.suites["acgt-regression"].corpus.manifest = measurement(manifestPath);
  writeCanonicalJson(fixture.contract, contract);
  refreshFixturePreparationReceipt(fixture);

  const result = runQualification(fixture.contract, output);

  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /qualification corpus FASTA human-igh\.fa does not exactly reproduce manifest rows/,
  );
  assert.equal(fs.existsSync(output), false);
});

const MUTATION_CASES = [
  {
    expected: /engine drift/,
    name: "engine identity",
    source: firstRustRecordMutation('record.result.engine = "mutant-engine";'),
  },
  {
    expected: /query length drift/,
    name: "query length",
    source: firstRustRecordMutation("record.result.queryLength += 1;"),
  },
  {
    expected: /AIRR sequence drift/,
    name: "query sequence",
    source: firstRustRecordMutation('record.result.airr.sequence = "T" + record.result.airr.sequence.slice(1);'),
  },
  {
    expected: /TRUST4 oracle mismatch.*field rev_comp/,
    name: "orientation",
    source: firstRustRecordMutation('record.result.revComp = record.result.revComp === "F" ? "T" : "F";'),
  },
  ...["vCall", "dCall", "jCall", "cCall"].map((field) => ({
    expected: new RegExp(`TRUST4 oracle mismatch.*field ${field[0].toLowerCase()}_call`),
    name: `${field} gene call`,
    source: firstRustRecordMutation(`record.result.${field}.id += "-mutant";`),
  })),
  ...["vCall", "dCall", "jCall", "cCall"].flatMap((call) => [
    {
      expected: new RegExp(`${call} query coordinates are inconsistent`),
      name: `${call} query coordinates`,
      source: firstRustRecordMutation(`record.result.${call}.queryStart = record.result.${call}.queryEnd + 1;`),
    },
    {
      expected: new RegExp(`${call} reference coordinates are inconsistent`),
      name: `${call} reference coordinates`,
      source: firstRustRecordMutation(`record.result.${call}.referenceStart = record.result.${call}.referenceEnd + 1;`),
    },
  ]),
  {
    expected: /junction coordinates are inconsistent/,
    name: "junction coordinates",
    source: firstRustRecordMutation("record.result.junction.queryStart = 0;"),
  },
  {
    expected: /TRUST4 oracle mismatch.*field junction$/m,
    name: "junction nucleotide sequence",
    source: firstRustRecordMutation('record.result.junction.sequence += "A";'),
  },
  {
    expected: /TRUST4 oracle mismatch.*field junction_aa/,
    name: "junction amino-acid sequence",
    source: firstRustRecordMutation('record.result.junction.aminoAcids += "A";'),
  },
  {
    expected: /TRUST4 oracle mismatch.*field productive/,
    name: "junction productivity",
    source: firstRustRecordMutation("record.result.junction.productive = !record.result.junction.productive;"),
  },
  ...[
    ["vCigar", "v_cigar"],
    ["dCigar", "d_cigar"],
    ["jCigar", "j_cigar"],
    ["cCigar", "c_cigar"],
    ["sequenceAlignment", "sequence_alignment"],
    ["germlineAlignment", "germline_alignment"],
    ["cdr1", "cdr1"],
    ["cdr2", "cdr2"],
    ["vIdentity", "v_identity"],
    ["jIdentity", "j_identity"],
    ["completeVdj", "complete_vdj"],
  ].map(([field, comparator]) => ({
    expected: new RegExp(`TRUST4 oracle mismatch.*field ${comparator}`),
    name: `AIRR ${field}`,
    source: firstRustRecordMutation(
      field === "completeVdj"
        ? `record.result.airr.${field} = record.result.airr.${field} === "T" ? "F" : "T";`
        : field.endsWith("Identity")
          ? `record.result.airr.${field} = "99";`
          : `record.result.airr.${field} += "A";`,
    ),
  })),
  {
    expected: /emitted unknown result warning: mutant warning/,
    name: "unknown result warning",
    source: firstRustRecordMutation('record.result.warnings.push("mutant warning");'),
  },
  {
    expected: /row identity\/order drift/,
    name: "row order",
    source: 'if (args.get("--surface") === "rust-library") rows.reverse();',
  },
  {
    expected: /record .*fields are malformed/,
    name: "extra annotation-record field",
    source: firstRustRecordMutation("record.extra = true;"),
  },
  {
    expected: /record .*fields are malformed/,
    name: "missing annotation-record field",
    source: firstRustRecordMutation("delete record.provenance;"),
  },
  {
    expected: /result .*fields are malformed/,
    name: "missing Annotation Result field",
    source: firstRustRecordMutation("delete record.result.junction;"),
  },
  {
    expected: /revComp is malformed/,
    name: "malformed orientation flag",
    source: firstRustRecordMutation('record.result.revComp = "X";'),
  },
  {
    expected: /vCall queryStart is out of range/,
    name: "out-of-range gene coordinate",
    source: firstRustRecordMutation("record.result.vCall.queryStart = 0;"),
  },
  {
    expected: /completeVdj is malformed/,
    name: "malformed complete-VDJ flag",
    source: firstRustRecordMutation('record.result.airr.completeVdj = "X";'),
  },
  {
    expected: /repeated execution is nondeterministic/,
    name: "repeated-run nondeterminism",
    source(fixture) {
      const counter = path.join(path.dirname(fixture.candidate), "mutant-counter.txt");
      fs.writeFileSync(counter, "0");
      return `if (args.get("--surface") === "rust-library") {
  const counter = ${JSON.stringify(counter)};
  const value = Number(fs.readFileSync(counter, "utf8"));
  fs.writeFileSync(counter, String(value + 1));
  if (value === 1) records[0].result.warnings.push("no D segment assigned between V and J calls");
}`;
    },
  },
];

for (const mutant of MUTATION_CASES) assertGateRejectsMutant(mutant);

test("qualification rejects candidate tar trailing data and stage receipt path drift", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qual-tar-stage-"));
  const fixture = buildFixture(workspace);
  const originalTar = zlib.gunzipSync(fs.readFileSync(fixture.candidate));
  let firstZero = -1;
  for (let offset = 0; offset + 512 <= originalTar.length; offset += 512) {
    if (originalTar.subarray(offset, offset + 512).every((byte) => byte === 0)) {
      firstZero = offset;
      break;
    }
  }
  assert.ok(firstZero > 0);
  const mutatedTar = Buffer.concat([
    originalTar.subarray(0, firstZero + 512),
    Buffer.from("hidden-trailing-entry"),
    Buffer.alloc(512 - ("hidden-trailing-entry".length % 512)),
  ]);
  const mutatedBytes = zlib.gzipSync(mutatedTar, { level: 9, mtime: 0 });
  fs.writeFileSync(fixture.candidate, mutatedBytes);
  const contract = JSON.parse(fs.readFileSync(fixture.contract, "utf8"));
  const receipt = JSON.parse(fs.readFileSync(fixture.receipt, "utf8"));
  const actualPack = JSON.parse(fs.readFileSync(contract.candidate.actual_pack_path, "utf8"));
  Object.assign(receipt.artifact, {
    integrity: `sha512-${crypto.createHash("sha512").update(mutatedBytes).digest("base64")}`,
    sha1: crypto.createHash("sha1").update(mutatedBytes).digest("hex"),
    sha256: sha256(mutatedBytes),
    sha512: crypto.createHash("sha512").update(mutatedBytes).digest("hex"),
    size: mutatedBytes.length,
  });
  Object.assign(actualPack[0], {
    integrity: receipt.artifact.integrity,
    shasum: receipt.artifact.sha1,
    size: mutatedBytes.length,
  });
  writeCanonicalJson(contract.candidate.actual_pack_path, actualPack);
  receipt.pack.actualPackJsonSha256 = measurement(contract.candidate.actual_pack_path).sha256;
  writeCanonicalJson(fixture.receipt, receipt);
  contract.candidate.size = mutatedBytes.length;
  contract.candidate.sha256 = sha256(mutatedBytes);
  contract.candidate.actual_pack = measurement(contract.candidate.actual_pack_path);
  contract.candidate.receipt = measurement(fixture.receipt);
  writeCanonicalJson(fixture.contract, contract);
  writeFixturePreparationReceipt(fixture, contract);

  const tarResult = runQualification(fixture.contract, path.join(workspace, "evidence-tar"));
  assert.equal(tarResult.status, 1);
  assert.match(tarResult.stderr, /trailing data/);

  const stageWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qual-stage-path-"));
  const stageFixture = buildFixture(stageWorkspace);
  const stageContract = JSON.parse(fs.readFileSync(stageFixture.contract, "utf8"));
  const stageReceiptObj = JSON.parse(fs.readFileSync(stageFixture.receipt, "utf8"));
  stageReceiptObj.staging.receipt = path.join(stageWorkspace, "other-stage-receipt.json");
  writeCanonicalJson(stageFixture.receipt, stageReceiptObj);
  stageContract.candidate.receipt = measurement(stageFixture.receipt);
  writeCanonicalJson(stageFixture.contract, stageContract);
  writeFixturePreparationReceipt(stageFixture, stageContract);

  const stageResult = runQualification(stageFixture.contract, path.join(stageWorkspace, "evidence-stage"));
  assert.equal(stageResult.status, 1);
  assert.match(stageResult.stderr, /candidate receipt stage path drift/);
});

test("verifyPreparedSourceBuild verifies toolchain_exact digests and tooling manifest files", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-source-build-verify-"));
  const preparedRoot = path.join(workspace, "prepared");
  const buildRoot = path.join(preparedRoot, "build");
  const archivedRoot = path.join(preparedRoot, "source");
  const toolingRoot = path.join(workspace, "tooling");
  const envDir = path.join(toolingRoot, ".pixi/envs/default");
  for (const dir of [
    path.join(buildRoot, "bin"),
    path.join(buildRoot, "lib"),
    path.join(buildRoot, "wasm"),
    path.join(archivedRoot, "qualification/candidate"),
    path.join(envDir, "bin"),
    path.join(envDir, "lib/node_modules/npm/bin"),
    path.join(workspace, "tools"),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const archivedInputs = {
    cargo_lock: "Cargo.lock",
    cargo_manifest: "Cargo.toml",
    harness_source: "qualification/candidate/rust-library-runner.rs",
    pixi_lock: "pixi.lock",
    pixi_manifest: "pixi.toml",
  };
  for (const rel of Object.values(archivedInputs)) {
    fs.writeFileSync(path.join(archivedRoot, rel), `archived ${rel}\n`);
  }
  fs.writeFileSync(path.join(toolingRoot, "pixi.lock"), "tooling lock\n");
  fs.writeFileSync(path.join(toolingRoot, "pixi.toml"), "tooling manifest\n");
  const makeTool = (file) => {
    fs.writeFileSync(file, `tool ${path.basename(file)}\n`, { mode: 0o700 });
    return { path: fs.realpathSync.native(file), ...measurement(file) };
  };
  const executables = {
    cargo: makeTool(path.join(envDir, "bin/cargo")),
    node: makeTool(path.join(envDir, "bin/node")),
    npm_cli: makeTool(path.join(envDir, "lib/node_modules/npm/bin/npm-cli.js")),
    rustc: makeTool(path.join(envDir, "bin/rustc")),
  };
  const pixi = makeTool(path.join(workspace, "tools/pixi"));
  const artifactFiles = {
    native: path.join(buildRoot, "bin/cdr3po"),
    rlib: path.join(buildRoot, "lib/libcdr3po.rlib"),
    rust_harness: path.join(buildRoot, "bin/rust-library-runner"),
    wasm: path.join(buildRoot, "wasm/cdr3po.wasm"),
  };
  for (const [k, file] of Object.entries(artifactFiles)) fs.writeFileSync(file, `artifact ${k}\n`);
  const stagingRoot = path.join(workspace, ".prepared.staging-123456");
  const sourceRoot = path.join(stagingRoot, "source");
  const pixiRun = [
    pixi.path, "run", "--manifest-path", path.join(toolingRoot, "pixi.toml"),
    "--frozen", "--offline", "--no-install", "--no-progress", "--executable",
  ];
  const cargoBuild = [
    ...pixiRun, executables.cargo.path, "build", "--manifest-path", path.join(sourceRoot, "Cargo.toml"),
    "--target-dir", path.join(sourceRoot, "target"),
  ];
  const emptyDiag = { bytes: 0, lines: 0, sha256: sha256(Buffer.alloc(0)) };
  const buildReceiptPath = path.join(buildRoot, "build-receipt.json");
  const source = { commit: "1".repeat(40), tree: "2".repeat(40) };
  const writeReceipt = (mutate) => {
    const receipt = {
      artifacts: {
        native_cli: measurement(artifactFiles.native),
        rust_library_harness: measurement(artifactFiles.rust_harness),
        rust_library_rlib: measurement(artifactFiles.rlib),
        wasm: measurement(artifactFiles.wasm),
      },
      commands: [
        { cwd: sourceRoot, argv: [...cargoBuild, "--release", "--locked", "--offline"] },
        { cwd: sourceRoot, argv: [...cargoBuild, "--lib", "--target", "wasm32-unknown-unknown", "--release", "--locked", "--offline"] },
        {
          cwd: sourceRoot,
          argv: [
            ...pixiRun, executables.rustc.path, "--edition=2021",
            path.join(sourceRoot, "qualification/candidate/rust-library-runner.rs"),
            "-O", "-L", `dependency=${path.join(sourceRoot, "target/release/deps")}`,
            "--extern", `cdr3po=${path.join(sourceRoot, "target/release/libcdr3po.rlib")}`,
            "-o", path.join(stagingRoot, "build/bin/rust-library-runner"),
          ],
        },
      ],
      diagnostics: {
        native_release_build: emptyDiag,
        rust_library_harness_build: emptyDiag,
        wasm_release_build: emptyDiag,
      },
      executables,
      inputs: {
        ...Object.fromEntries(Object.entries(archivedInputs).map(([k, rel]) => [k, measurement(path.join(archivedRoot, rel))])),
        tooling_pixi_lock: measurement(path.join(toolingRoot, "pixi.lock")),
        tooling_pixi_manifest: measurement(path.join(toolingRoot, "pixi.toml")),
      },
      pixi_executable: pixi,
      process_environment: { LC_ALL: "C", TZ: "UTC" },
      runtime_libraries: [],
      schema: "cdr3po.candidate-native-build/1",
      source,
      toolchain: { cargo: "1.98.1", node: "24.22.3", npm: "11.19.1", pixi: "0.77.1", rustc: "1.98.1" },
    };
    mutate?.(receipt);
    writeCanonicalJson(buildReceiptPath, receipt);
  };
  const makeContext = (toolchainExact, { runtimeLibraries = [], repositoryRoot = toolingRoot } = {}) => {
    const buildReceiptIdentity = { path: buildReceiptPath, ...measurement(buildReceiptPath) };
    const buildEntries = Object.fromEntries(Object.entries(artifactFiles).map(([k, file]) => [k, { path: file, ...measurement(file) }]));
    const packedWasm = measurement(artifactFiles.wasm);
    const packageWasm = { path: artifactFiles.wasm, ...packedWasm };
    const contract = {
      build_receipt: buildReceiptIdentity,
      runtime_libraries: runtimeLibraries,
      source,
      source_reconciliation: { repository_root: repositoryRoot },
      surfaces: {
        "direct-annotator": {
          inputs: [
            { ...buildEntries.wasm, role: "rebuilt-wasm" },
            { ...packageWasm, role: "installed:npm/dist/cdr3po.wasm" },
          ],
        },
        "native-cli": { inputs: [{ ...buildEntries.native, role: "native-cli" }] },
        "rust-library": {
          inputs: [
            { ...buildEntries.rlib, role: "rust-library-rlib" },
            { ...buildEntries.rust_harness, role: "rust-library-runner" },
          ],
        },
        "worker-annotator": { inputs: [{ ...packageWasm, role: "installed:npm/dist/cdr3po.wasm" }] },
      },
      toolchain: { cargo: "cargo 1.98.1", node: "v24.22.3", npm: "11.19.1", pixi: "pixi 0.77.1", rustc: "rustc 1.98.1" },
      toolchain_exact: toolchainExact,
    };
    const preparation = {
      build: buildEntries,
      build_receipt: buildReceiptIdentity,
      package: { wasm: packageWasm },
    };
    return { contract, packedWasm, preparation };
  };

  writeReceipt();
  const validExact = { node: executables.node, npmCli: executables.npm_cli };
  const ok = makeContext(validExact);
  verifyPreparedSourceBuild(ok.contract, ok.preparation, path.join(preparedRoot, "preparation-receipt.json"), ok.packedWasm);

  const driftedNode = makeContext({ node: { ...executables.node, sha256: "f".repeat(64) }, npmCli: executables.npm_cli });
  assert.throws(
    () => verifyPreparedSourceBuild(driftedNode.contract, driftedNode.preparation, path.join(preparedRoot, "preparation-receipt.json"), driftedNode.packedWasm),
    /source build receipt node digest drift against toolchain_exact/,
  );

  // M8: Re-verify cargo, rustc, and pixi executable digests against disk.
  const cargoBackup = fs.readFileSync(executables.cargo.path);
  fs.writeFileSync(executables.cargo.path, "tampered cargo\n");
  assert.throws(
    () => verifyPreparedSourceBuild(ok.contract, ok.preparation, path.join(preparedRoot, "preparation-receipt.json"), ok.packedWasm),
    /source build receipt cargo digest drift against disk/,
  );
  fs.writeFileSync(executables.cargo.path, cargoBackup);

  const rustcBackup = fs.readFileSync(executables.rustc.path);
  fs.writeFileSync(executables.rustc.path, "tampered rustc\n");
  assert.throws(
    () => verifyPreparedSourceBuild(ok.contract, ok.preparation, path.join(preparedRoot, "preparation-receipt.json"), ok.packedWasm),
    /source build receipt rustc digest drift against disk/,
  );
  fs.writeFileSync(executables.rustc.path, rustcBackup);

  const pixiBackup = fs.readFileSync(pixi.path);
  fs.writeFileSync(pixi.path, "tampered pixi\n");
  assert.throws(
    () => verifyPreparedSourceBuild(ok.contract, ok.preparation, path.join(preparedRoot, "preparation-receipt.json"), ok.packedWasm),
    /source build receipt Pixi digest drift against disk/,
  );
  fs.writeFileSync(pixi.path, pixiBackup);

  // H1: runtime_libraries binding between build-receipt.json and qualification-contract.json.
  const fakeLibPath = path.join(envDir, "lib/libnode.so.137");
  fs.mkdirSync(path.dirname(fakeLibPath), { recursive: true });
  fs.writeFileSync(fakeLibPath, "fake libnode bytes\n");
  const runtimeLibraries = [{ name: "libnode.so.137", path: fs.realpathSync.native(fakeLibPath), ...measurement(fakeLibPath) }];
  writeReceipt((receipt) => { receipt.runtime_libraries = runtimeLibraries; });
  const withLibs = makeContext(validExact);
  withLibs.contract.runtime_libraries = runtimeLibraries;
  verifyPreparedSourceBuild(withLibs.contract, withLibs.preparation, path.join(preparedRoot, "preparation-receipt.json"), withLibs.packedWasm);

  const driftedLibs = makeContext(validExact);
  driftedLibs.contract.runtime_libraries = [{ ...runtimeLibraries[0], sha256: "a".repeat(64) }];
  assert.throws(
    () => verifyPreparedSourceBuild(driftedLibs.contract, driftedLibs.preparation, path.join(preparedRoot, "preparation-receipt.json"), driftedLibs.packedWasm),
    /source build receipt runtime_libraries drift/,
  );

  fs.writeFileSync(path.join(toolingRoot, "pixi.lock"), "tampered tooling lock\n");
  assert.throws(
    () => verifyPreparedSourceBuild(withLibs.contract, withLibs.preparation, path.join(preparedRoot, "preparation-receipt.json"), withLibs.packedWasm),
    /source build receipt tooling_pixi_lock drift/,
  );
});

test("qualification merges allowlisted result warnings across both suites in report and SUMMARY.md", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-dual-suite-warnings-"));
  const fixture = buildFixture(workspace);
  const output = path.join(workspace, "evidence");
  const warningA = "no D segment assigned between V and J calls";
  const warningB = "no J segment passed the seed threshold";
  const runnerText = fs.readFileSync(fixture.surfaceRunner, "utf8");
  const mutatedRunner = runnerText.replace(
    'const records = recordSets[JSON.parse(fs.readFileSync(args.get("--corpus-manifest"), "utf8")).corpus_id];',
    `const corpusId = JSON.parse(fs.readFileSync(args.get("--corpus-manifest"), "utf8")).corpus_id;
const records = recordSets[corpusId].map((entry, idx) =>
  corpusId === "qualification-fixture-v1" && idx === 0
    ? { ...entry, result: { ...entry.result, warnings: [${JSON.stringify(warningA)}] } }
    : corpusId === "ambiguity-fixture-v1" && idx === 0
      ? { ...entry, result: { ...entry.result, warnings: [${JSON.stringify(warningA)}, ${JSON.stringify(warningB)}] } }
      : entry
);`,
  );
  assert.notEqual(mutatedRunner, runnerText);
  fs.writeFileSync(fixture.surfaceRunner, mutatedRunner, { mode: 0o755 });
  updateFixtureContract(fixture, (contract) => {
    for (const surface of Object.values(contract.surfaces)) {
      const runnerInput = surface.inputs.find((input) => input.role === "surface-runner");
      Object.assign(runnerInput, measurement(fixture.surfaceRunner));
    }
  });

  const result = runQualification(fixture.contract, output);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(output, "qualification-report.json"), "utf8"));
  const summary = fs.readFileSync(path.join(output, "SUMMARY.md"), "utf8");

  // 4 surfaces x 2 runs: regression has 1x warningA (8), ambiguity has 1x warningA + 1x warningB (16).
  assert.equal(report.suites["acgt-regression"].totals.known_warning_occurrences, 8);
  assert.deepEqual(report.suites["acgt-regression"].warning_policy.observed_result_warnings, { [warningA]: 8 });
  assert.equal(report.suites["ambiguity-conformance"].totals.known_warning_occurrences, 16);
  assert.deepEqual(report.suites["ambiguity-conformance"].warning_policy.observed_result_warnings, {
    [warningA]: 8,
    [warningB]: 8,
  });
  assert.equal(report.totals.known_warning_occurrences, 24);
  assert.deepEqual(report.warning_policy.observed_result_warnings, {
    [warningA]: 16,
    [warningB]: 8,
  });
  assert.match(summary, new RegExp(`Observed cdr3po result warnings: \`${warningA}\`=16, \`${warningB}\`=8`));
  assert.match(summary, /Known warning occurrences: 24; unknown warnings: 0/);
});

test("qualification verifies runtime_libraries contract entries, records them in report, and rejects stageReceipt.files duplicates", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qual-runtime-libs-stage-"));
  const fixture = buildFixture(workspace);
  const fakeLib = path.join(workspace, "libnode.so.137");
  fs.writeFileSync(fakeLib, "fixture shared library bytes\n");
  const libEntry = { name: "libnode.so.137", path: fs.realpathSync.native(fakeLib), ...measurement(fakeLib) };
  updateFixtureContract(fixture, (contract) => {
    contract.runtime_libraries = [libEntry];
  });
  const okOutput = path.join(workspace, "evidence-ok");
  const okResult = runQualification(fixture.contract, okOutput);
  assert.equal(okResult.status, 0, okResult.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(okOutput, "qualification-report.json"), "utf8"));
  const summary = fs.readFileSync(path.join(okOutput, "SUMMARY.md"), "utf8");
  assert.deepEqual(report.runtime_libraries, [libEntry]);
  assert.ok(summary.includes(libEntry.name) && summary.includes(libEntry.sha256));

  // Mutating the shared library on disk must fail qualification.
  fs.writeFileSync(fakeLib, "tampered shared library bytes\n");
  const tamperedResult = runQualification(fixture.contract, path.join(workspace, "evidence-tampered"));
  assert.equal(tamperedResult.status, 1);
  assert.match(tamperedResult.stderr, /qualification runtime library libnode\.so\.137 identity drift/);

  // Duplicate stageReceipt.files path must be rejected in qualify.mjs (M6).
  const dupWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qual-stage-dup-"));
  const dupFixture = buildFixture(dupWorkspace);
  const stage = JSON.parse(fs.readFileSync(dupFixture.stageReceipt, "utf8"));
  stage.files.push({ ...stage.files[0] });
  writeCanonicalJson(dupFixture.stageReceipt, stage);
  const receipt = JSON.parse(fs.readFileSync(dupFixture.receipt, "utf8"));
  receipt.staging.receiptSha256 = measurement(dupFixture.stageReceipt).sha256;
  writeCanonicalJson(dupFixture.receipt, receipt);
  updateFixtureContract(dupFixture, (contract) => {
    contract.candidate.receipt = measurement(dupFixture.receipt);
    contract.candidate.stage_receipt = measurement(dupFixture.stageReceipt);
  });
  const dupResult = runQualification(dupFixture.contract, path.join(dupWorkspace, "evidence"));
  assert.equal(dupResult.status, 1);
  assert.match(dupResult.stderr, /candidate stage receipt files are malformed or duplicated/);
});

test("H12/M18: qualification rejects dangling symlink evidence roots and accepts ..-prefixed evidence directories", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-qual-h12-m18-"));
  try {
    const fixture = buildFixture(workspace);

    // 1. Dangling symlink at evidenceRoot or its parent must be rejected before running surfaces.
    const danglingLink = path.join(workspace, "dangling-evidence");
    fs.symlinkSync(path.join(workspace, "missing-target"), danglingLink);
    const danglingLeaf = runQualification(fixture.contract, danglingLink);
    assert.equal(danglingLeaf.status, 1);
    assert.match(danglingLeaf.stderr, /evidence root contains a symbolic-link component/);

    const danglingChild = runQualification(fixture.contract, path.join(danglingLink, "child"));
    assert.equal(danglingChild.status, 1);
    assert.match(danglingChild.stderr, /evidence root contains a symbolic-link component/);

    // 2. Legitimate ..-prefixed evidence directory under approved root succeeds.
    const dotDotEvidence = path.join(workspace, "..evidence-ok");
    const okResult = runQualification(fixture.contract, dotDotEvidence);
    assert.equal(okResult.status, 0, okResult.stderr);
    assert.ok(fs.existsSync(path.join(dotDotEvidence, "qualification-report.json")));
  } finally {
    const thaw = (dir) => {
      if (!fs.existsSync(dir)) return;
      const stat = fs.lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      fs.chmodSync(dir, 0o700);
      for (const name of fs.readdirSync(dir)) thaw(path.join(dir, name));
    };
    thaw(workspace);
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("Review4 Medium #11: candidate qualification rejects preparation.package.manifest mismatch against packed manifest", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-r4-m11-manifest-"));
  try {
    const fixture = buildFixture(workspace);
    const output = path.join(workspace, "evidence");
    const alternateManifest = path.join(workspace, "alternate-manifest.json");
    fs.writeFileSync(alternateManifest, `${JSON.stringify({ different: true })}\n`);
    const receiptPath = path.join(workspace, "preparation-receipt.json");
    const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
    receipt.package.manifest = { path: alternateManifest, ...measurement(alternateManifest) };
    writeCanonicalJson(receiptPath, receipt);

    const result = runQualification(fixture.contract, output);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /preparation receipt package manifest drift against packed candidate/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("Review4 Medium #12: parseActualPackOutput rejects concatenated pack JSON arrays while allowing prepack chatter", () => {
  const single = parseActualPackOutput(
    Buffer.from('> @axonflux/cdr3po-wasm@1.4.0 prepublishOnly\nnpm notice filename: pkg.tgz\n[{"name":"@axonflux/cdr3po-wasm"}]\n'),
  );
  assert.deepEqual(single, [{ name: "@axonflux/cdr3po-wasm" }]);

  assert.throws(
    () => parseActualPackOutput(Buffer.from('[{"name":"first"}]\n[{"name":"second"}]\n')),
    /npm pack stdout must contain exactly one terminal JSON array/,
  );
  assert.throws(
    () => parseActualPackOutput(Buffer.from('[{"filename":"first.tgz"}]\n[{"name":"second"}]\n')),
    /npm pack stdout must contain exactly one terminal JSON array/,
  );
  assert.throws(
    () => parseActualPackOutput(Buffer.from('[[{"filename":"first.tgz","shasum":"aaa"}]]\n[{"filename":"second.tgz","shasum":"bbb"}]\n')),
    /npm pack stdout must contain exactly one terminal JSON array/,
  );
  assert.throws(
    () => parseActualPackOutput(Buffer.from('[{"a":1}]\n[{"name":"@axonflux/cdr3po-wasm"}]\n')),
    /npm pack stdout must contain exactly one terminal JSON array/,
  );
});

test("Review4 Low #23: readCandidateTarFiles rejects non-zero data-block padding bytes", () => {
  const payload = Buffer.from("hello\n", "utf8");
  const header = Buffer.alloc(512, 0);
  header.write("package/README.md", 0, "ascii");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(`${payload.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.fill(0x20, 148, 156);
  header[156] = 0x30; // '0' regular file
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i];
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");

  const cleanDataBlock = Buffer.alloc(512, 0);
  payload.copy(cleanDataBlock, 0);
  const trailer = Buffer.alloc(1024, 0);
  const cleanTar = zlib.gzipSync(Buffer.concat([header, cleanDataBlock, trailer]));
  const parsed = readCandidateTarFiles(cleanTar);
  assert.deepEqual(parsed.get("README.md")?.bytes, payload);

  const dirtyDataBlock = Buffer.from(cleanDataBlock);
  dirtyDataBlock[payload.length + 7] = 0x41; // non-zero padding byte
  const dirtyTar = zlib.gzipSync(Buffer.concat([header, dirtyDataBlock, trailer]));
  assert.throws(
    () => readCandidateTarFiles(dirtyTar),
    /candidate archive entry has non-zero block padding/,
  );
});

function buildReview6TarEntry(name, payload = Buffer.alloc(0), {
  type = "0",
  magicVersion = "ustar\u000000",
  modeRaw = "0000644\0",
  sizeRaw,
  prefix = "",
} = {}) {
  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(name.length, 100), "ascii");
  if (modeRaw !== null) header.write(modeRaw, 100, Math.min(modeRaw.length, 8), "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  if (sizeRaw !== null) {
    const raw = sizeRaw ?? `${bytes.length.toString(8).padStart(11, "0")}\0`;
    header.write(raw, 124, Math.min(raw.length, 12), "ascii");
  }
  header.write("00000000000\0", 136, "ascii");
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write(magicVersion, 257, 8, "latin1");
  if (prefix) header.write(prefix, 345, Math.min(prefix.length, 155), "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i];
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const pad = (512 - (bytes.length % 512)) % 512;
  return Buffer.concat([header, bytes, Buffer.alloc(pad, 0)]);
}

test("Review6 H1/L1/Scripts-H3: pack-tar enforces 8-byte magic+version, required safe mode/size, bare package dir, duplicate dir rejection, and allowedPaths", () => {
  // Reject non-00 POSIX ustar version bytes (prevents prefix differential with node-tar).
  const badPosixVersion = zlib.gzipSync(Buffer.concat([
    buildReview6TarEntry("evil.js", "x", { magicVersion: "ustar\u0000\u0000\u0000", prefix: "package" }),
    Buffer.alloc(1024),
  ]));
  assert.throws(() => readCandidateTarFiles(badPosixVersion), /unsupported tar magic/);

  // Accept valid GNU tar 8-byte magic+version ("ustar  \0"), reject 7-byte/corrupt GNU version.
  const validGnu = zlib.gzipSync(Buffer.concat([
    buildReview6TarEntry("package/README.md", "hi\n", { magicVersion: "ustar  \u0000" }),
    Buffer.alloc(1024),
  ]));
  assert.equal(readCandidateTarFiles(validGnu).get("README.md").bytes.toString("utf8"), "hi\n");

  const badGnuVersion = zlib.gzipSync(Buffer.concat([
    buildReview6TarEntry("package/README.md", "hi\n", { magicVersion: "ustar \u0000\u0000" }),
    Buffer.alloc(1024),
  ]));
  assert.throws(() => readCandidateTarFiles(badGnuVersion), /unsupported tar magic/);

  // Reject empty size or mode fields, and reject setuid/setgid/sticky/world-writable modes.
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([
      buildReview6TarEntry("package/a.txt", "", { sizeRaw: null }),
      Buffer.alloc(1024),
    ]))),
    /empty size field/,
  );
  assert.throws(
    () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([
      buildReview6TarEntry("package/a.txt", "x", { modeRaw: null }),
      Buffer.alloc(1024),
    ]))),
    /empty mode field/,
  );
  for (const unsafeMode of ["0004755\0", "0002755\0", "0001755\0", "0000666\0", "0000777\0", "0000000\0"]) {
    assert.throws(
      () => readCandidateTarFiles(zlib.gzipSync(Buffer.concat([
        buildReview6TarEntry("package/a.txt", "x", { modeRaw: unsafeMode }),
        Buffer.alloc(1024),
      ]))),
      /unsafe or invalid mode/,
      unsafeMode,
    );
  }

  // Accept bare "package" directory header, track explicitDirectories, reject duplicates and unexpected dirs.
  const barePackageArchive = zlib.gzipSync(Buffer.concat([
    buildReview6TarEntry("package", "", { type: "5", modeRaw: "0000755\0" }),
    buildReview6TarEntry("package/sub/", "", { type: "5", modeRaw: "0000755\0" }),
    buildReview6TarEntry("package/sub/file.txt", "ok\n"),
    Buffer.alloc(1024),
  ]));
  const parsedArchive = readCandidateTarArchive(barePackageArchive, { allowedPaths: ["sub/file.txt"] });
  assert.deepEqual([...parsedArchive.files.keys()], ["sub/file.txt"]);
  assert.deepEqual([...parsedArchive.explicitDirectories].sort(), ["", "sub"]);

  // Duplicate explicit directory ("package" + "package/" or repeated "package/sub/") is rejected.
  const dupRoot = zlib.gzipSync(Buffer.concat([
    buildReview6TarEntry("package", "", { type: "5", modeRaw: "0000755\0" }),
    buildReview6TarEntry("package/", "", { type: "5", modeRaw: "0000755\0" }),
    Buffer.alloc(1024),
  ]));
  assert.throws(() => readCandidateTarFiles(dupRoot), /directory is duplicated: package/);

  const extraDir = zlib.gzipSync(Buffer.concat([
    buildReview6TarEntry("package/unexpected/", "", { type: "5", modeRaw: "0000755\0" }),
    buildReview6TarEntry("package/file.txt", "ok\n"),
    Buffer.alloc(1024),
  ]));
  assert.throws(
    () => readCandidateTarFiles(extraDir, { allowedPaths: ["file.txt"] }),
    /unexpected directory: unexpected/,
  );
});

test("Review6 M4: parseActualPackOutput scans unbalanced '[' in linear time", () => {
  const prefix = "[".repeat(100_000);
  const start = performance.now();
  const parsed = parseActualPackOutput(Buffer.from(`${prefix}\n[{"name":"@axonflux/cdr3po-wasm"}]\n`));
  const elapsedMs = performance.now() - start;
  assert.deepEqual(parsed, [{ name: "@axonflux/cdr3po-wasm" }]);
  assert.ok(elapsedMs < 2000, `expected linear-time scan, took ${elapsedMs}ms`);
});

test("Review6 M7: buildRelevantPixiManifest handles trailing TOML comments and [[array.table]] headers", () => {
  const input = [
    "[feature.browser.dependencies]",
    'playwright = "1.58.0"',
    "[dependencies] # default runtime deps",
    'rust = "1.98.1"',
    "[[tasks.extra]] # array table",
    'cmd = "echo ok"',
    "",
  ].join("\n");
  const relevant = buildRelevantPixiManifest(input);
  assert.equal(relevant.includes("playwright"), false);
  assert.equal(relevant.includes('rust = "1.98.1"'), true);
  assert.equal(relevant.includes("[[tasks.extra]]"), true);
});

test("Review6 M8: controlled-files rejects stagingPath matching outputPath and opens existing dirs with create:true", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-r6-m8-"));
  try {
    const existing = path.join(root, "existing");
    fs.mkdirSync(existing);
    const fd = openDirectoryPath(existing, { create: true });
    fs.closeSync(fd);

    const output = path.join(root, "out");
    assert.throws(
      () => createEvidenceStaging(output, { stagingPath: output }),
      /evidence staging must not match evidence destination/,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test("Review6 H6: verifyPreparedSourceBuild requires toolchain_exact, runtime_libraries, and toolingRoot in production mode", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-r6-h6-"));
  try {
    const preparedRoot = path.join(root, "prepared");
    const archivedRoot = path.join(preparedRoot, "source");
    const buildRoot = path.join(preparedRoot, "build");
    const toolingRoot = path.join(root, "tooling");
    const envDir = path.join(toolingRoot, ".pixi/envs/default");
    for (const dir of [archivedRoot, buildRoot, envDir]) fs.mkdirSync(dir, { recursive: true });
    const makeExec = (file) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `#!/bin/sh\n# ${path.basename(file)}\n`, { mode: 0o700 });
      return { path: fs.realpathSync.native(file), ...measurement(file) };
    };
    const executables = {
      cargo: makeExec(path.join(envDir, "bin/cargo")),
      node: makeExec(path.join(envDir, "bin/node")),
      npm_cli: makeExec(path.join(envDir, "lib/node_modules/npm/bin/npm-cli.js")),
      rustc: makeExec(path.join(envDir, "bin/rustc")),
    };
    const pixi = makeExec(path.join(root, "bin/pixi"));
    for (const rel of ["Cargo.lock", "Cargo.toml", "qualification/candidate/rust-library-runner.rs", "pixi.lock", "pixi.toml"]) {
      const f = path.join(archivedRoot, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `content ${rel}\n`);
    }
    fs.copyFileSync(path.join(archivedRoot, "pixi.lock"), path.join(toolingRoot, "pixi.lock"));
    fs.copyFileSync(path.join(archivedRoot, "pixi.toml"), path.join(toolingRoot, "pixi.toml"));
    const artifacts = {};
    for (const [k, rel] of Object.entries({ native: "bin/cdr3po", rlib: "lib/libcdr3po.rlib", rust_harness: "bin/rust-library-runner", wasm: "wasm/cdr3po.wasm" })) {
      const f = path.join(buildRoot, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `artifact ${k}\n`);
      artifacts[k] = { path: f, ...measurement(f) };
    }
    const stagingSource = path.join(root, ".prepared.staging-1/source");
    const pixiRun = [pixi.path, "run", "--manifest-path", path.join(toolingRoot, "pixi.toml"), "--frozen", "--offline", "--no-install", "--no-progress", "--executable"];
    const cargoBuild = [...pixiRun, executables.cargo.path, "build", "--manifest-path", path.join(stagingSource, "Cargo.toml"), "--target-dir", path.join(stagingSource, "target")];
    const release = ["--release", "--locked", "--offline"];
    const emptyDiag = { bytes: 0, lines: 0, sha256: sha256(Buffer.alloc(0)) };
    const source = { commit: "1".repeat(40), tree: "2".repeat(40) };
    const buildReceiptPath = path.join(buildRoot, "build-receipt.json");
    writeCanonicalJson(buildReceiptPath, {
      artifacts: {
        native_cli: { bytes: artifacts.native.bytes, sha256: artifacts.native.sha256 },
        rust_library_harness: { bytes: artifacts.rust_harness.bytes, sha256: artifacts.rust_harness.sha256 },
        rust_library_rlib: { bytes: artifacts.rlib.bytes, sha256: artifacts.rlib.sha256 },
        wasm: { bytes: artifacts.wasm.bytes, sha256: artifacts.wasm.sha256 },
      },
      commands: [
        { argv: [...cargoBuild, ...release], cwd: stagingSource },
        { argv: [...cargoBuild, "--lib", "--target", "wasm32-unknown-unknown", ...release], cwd: stagingSource },
        {
          argv: [
            ...pixiRun, executables.rustc.path, "--edition=2021",
            path.join(stagingSource, "qualification/candidate/rust-library-runner.rs"),
            "-O", "-L", `dependency=${path.join(stagingSource, "target/release/deps")}`,
            "--extern", `cdr3po=${path.join(stagingSource, "target/release/libcdr3po.rlib")}`,
            "-o", path.join(root, ".prepared.staging-1/build/bin/rust-library-runner"),
          ],
          cwd: stagingSource,
        },
      ],
      diagnostics: { native_release_build: emptyDiag, rust_library_harness_build: emptyDiag, wasm_release_build: emptyDiag },
      executables,
      inputs: {
        cargo_lock: measurement(path.join(archivedRoot, "Cargo.lock")),
        cargo_manifest: measurement(path.join(archivedRoot, "Cargo.toml")),
        harness_source: measurement(path.join(archivedRoot, "qualification/candidate/rust-library-runner.rs")),
        pixi_lock: measurement(path.join(archivedRoot, "pixi.lock")),
        pixi_manifest: measurement(path.join(archivedRoot, "pixi.toml")),
        tooling_pixi_lock: measurement(path.join(toolingRoot, "pixi.lock")),
        tooling_pixi_manifest: measurement(path.join(toolingRoot, "pixi.toml")),
      },
      pixi_executable: pixi,
      process_environment: { LC_ALL: "C", TZ: "UTC" },
      runtime_libraries: [],
      schema: "cdr3po.candidate-native-build/1",
      source,
      toolchain: { cargo: "1.98.1", node: "24.22.3", npm: "11.19.1", pixi: "0.77.1", rustc: "1.98.1" },
    });
    const buildReceiptId = { path: buildReceiptPath, ...measurement(buildReceiptPath) };
    const packedWasm = { bytes: artifacts.wasm.bytes, sha256: artifacts.wasm.sha256 };
    const baseContract = {
      build_receipt: buildReceiptId,
      runtime_libraries: [],
      source,
      source_reconciliation: { repository_root: toolingRoot },
      surfaces: {
        "direct-annotator": { inputs: [{ ...artifacts.wasm, role: "rebuilt-wasm" }, { ...artifacts.wasm, role: "installed:npm/dist/cdr3po.wasm" }] },
        "native-cli": { inputs: [{ ...artifacts.native, role: "native-cli" }] },
        "rust-library": { inputs: [{ ...artifacts.rlib, role: "rust-library-rlib" }, { ...artifacts.rust_harness, role: "rust-library-runner" }] },
        "worker-annotator": { inputs: [{ ...artifacts.wasm, role: "installed:npm/dist/cdr3po.wasm" }] },
      },
      toolchain: { cargo: "cargo 1.98.1", node: "v24.22.3", npm: "11.19.1", pixi: "pixi 0.77.1", rustc: "rustc 1.98.1" },
      toolchain_exact: { node: executables.node, npmCli: executables.npm_cli },
    };
    const preparation = { build: artifacts, build_receipt: buildReceiptId, package: { wasm: artifacts.wasm } };
    const prepPath = path.join(preparedRoot, "preparation-receipt.json");

    assert.throws(
      () => verifyPreparedSourceBuild({ ...baseContract, toolchain_exact: undefined }, preparation, prepPath, packedWasm),
      /source build provenance requires toolchain_exact/,
    );
    assert.throws(
      () => verifyPreparedSourceBuild({ ...baseContract, runtime_libraries: undefined }, preparation, prepPath, packedWasm),
      /source build provenance requires runtime_libraries/,
    );
    assert.throws(
      () => verifyPreparedSourceBuild({ ...baseContract, source_reconciliation: { repository_root: root } }, preparation, prepPath, packedWasm),
      /source build receipt tooling manifest root drift/,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test("Review6 L3: installAnnotationMutantWebAssembly validates alloc/dealloc/memory exports", async () => {
  const mutantName = annotationRecordMutants()[0].name;
  const originalInstantiate = WebAssembly.instantiate;
  WebAssembly.instantiate = async () => ({
    instance: {
      exports: {
        cdr3po_runtime_annotate_bound_json: () => 0,
        cdr3po_runtime_take_result_binding_json: () => 0,
        cdr3po_free_string: () => {},
      },
    },
  });
  const handle = installAnnotationMutantWebAssembly(mutantName);
  try {
    await assert.rejects(
      () => WebAssembly.instantiate(new Uint8Array()),
      /annotation mutant injection requires the retained runtime exports/,
    );
  } finally {
    handle.restore();
    WebAssembly.instantiate = originalInstantiate;
  }
});
