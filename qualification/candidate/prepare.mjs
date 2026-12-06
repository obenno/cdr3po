#!/usr/bin/env node

import crypto from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { measureRuntimeLibraries } from "./confined-execution.mjs";
import {
  attestBuildReceipt,
  BUILD_ARTIFACTS,
  BUILD_RECEIPT_NAME,
  PACKED_WASM_PATH,
} from "./source-build.mjs";
import { MAX_CANDIDATE_TAR_BYTES, readCandidateTarFiles } from "./pack-tar.mjs";
import {
  decodeUtf8,
  executableIdentity,
  reexecWithQualificationEnvironment,
  runQualificationProcess,
  spawnQualificationProcess,
} from "./subprocess.mjs";
import { createEvidenceStaging, descriptorPath, freezeDirectory, removeDirectoryContents, sameFile } from "../controlled-files.mjs";
import { parseActualPackOutput } from "./pack-provenance.mjs";
import { assertFrozenSuite } from "./frozen-suites.mjs";
import {
  assertWorkspacePaths, checkWorkspacePaths, isOutsidePath, recheckWorkspace,
} from "../distribution/storage-control.mjs";
import { readSealedPackInput, verifyApprovedPackedWasm, verifyPackProcessOutput, verifySealedPackClaim } from "./sealed-pack.mjs";

const PUBLICATION_STATUS = "PUBLICATION_BLOCKED_PENDING_QUALIFICATION";
const USE_LIMITATION = "not-validated-for-clinical-diagnosis-or-treatment";
const COMPARATOR_FIELDS = [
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
const SOURCE_BASELINE_COMMIT = "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c";
const SOURCE_BASELINE_VERSION = "v1.1.10";
const QUERY_PREPARATION_POLICY = "iupac-query-preparation/1";
const RUNTIME_LIMIT_POLICY = "runtime-limits/1";
const PROFILE_REVISION = 2;
const PRODUCTION_BUILDER = path.join(path.dirname(fileURLToPath(import.meta.url)), "build-native.mjs");
const PREPARATION_RECEIPT_SCHEMA = "cdr3po.candidate-qualification-preparation/2";
const FINAL_LINEAGE_SCHEMA = "cdr3po.final-candidate-lineage/1";
const FINAL_HANDOFF_POLICY = "issue-13-exact-candidate-to-issue-14-distribution/1";
const ACCEPTED_RUNTIME_LIMITS_SOURCE = Object.freeze({
  commit: "f1632b3f5bf1300eda542ac26c0df1179e6a7d73",
  issue: 16,
  policy: RUNTIME_LIMIT_POLICY,
});
const ACCEPTED_IUPAC_SOURCE = Object.freeze({
  commit: "6963c87ea6d12ada526a9c52dc5b552b20c74da2",
  issue: 19,
  policy: QUERY_PREPARATION_POLICY,
});
const AMBIGUITY_CODES = [..."RYSWKMBDHVN"];
const ADAPTER_MUTATION_CASES = 155;
const AMBIGUITY_RESULT_ORIENTATION_CLASSES = ["forward-result"];
const AMBIGUITY_ORGANISM_LOCUS_STRATA = ["human-IGH"];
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
const AMBIGUITY_RUN_CLASSES = ["raw-code", "explicit-n", "unchanged-source"];
const AMBIGUITY_REQUIRED_PLACEMENT_CLASSES = [
  "unaligned-flank",
  "v-overlap",
  "kmer-interior",
  "kmer-boundary",
  "cdr1",
  "cdr2",
  "junction",
  "j-overlap",
];
const ACGT_PRODUCTION_ROWS = 300;
const AMBIGUITY_PRODUCTION_ROWS = 264;
const PINNED_GIT_EXECUTABLE = "/usr/bin/git";
const PINNED_TAR_EXECUTABLE = "/usr/bin/tar";
let pinnedGit;
let pinnedTar;

function fail(message) {
  throw new Error(message);
}

const IS_DIRECT_ENTRY =
  typeof process.argv[1] === "string" &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (IS_DIRECT_ENTRY) reexecWithQualificationEnvironment();

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function canonicalJson(value) {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

function sameValue(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function validateMeasurement(value, label) {
  if (
    !value ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 0 ||
    typeof value.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.sha256)
  ) {
    fail(`${label} is missing or malformed`);
  }
}

function assertExactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (!sameValue(actual, wanted)) {
    fail(`${label} fields are malformed: expected ${wanted.join(", ")}, got ${actual.join(", ")}`);
  }
}

function readJson(file, label, bytes = fs.readFileSync(file)) {
  const text = decodeUtf8(bytes, label);
  try {
    return JSON.parse(text);
  } catch {
    fail(`${label} is malformed JSON`);
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, canonicalJson(value), { mode: 0o600 });
}

function parseArgs(argv) {
  let fixture = false;
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (option === "--fixture") {
      if (fixture) fail("duplicate argument: --fixture");
      fixture = true;
      continue;
    }
    if (!option.startsWith("--")) fail(`unexpected argument: ${option}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) fail(`missing value for ${option}`);
    if (values.has(option)) fail(`duplicate argument: ${option}`);
    values.set(option, value);
    index += 1;
  }
  const commonRequired = [
    "--actual-pack-json",
    "--candidate",
    "--candidate-receipt",
    "--integration-base",
    "--output-root",
    "--source-repository",
    "--stage-receipt",
    "--tooling-root",
  ];
  const dualSuites = [
    "--ambiguity-corpus-identity",
    "--ambiguity-corpus-manifest",
    "--ambiguity-oracle-aggregate",
    "--ambiguity-oracle-contract",
    "--ambiguity-oracle-evidence",
    "--regression-corpus-identity",
    "--regression-corpus-manifest",
    "--regression-corpus-selection",
    "--regression-corpus-sources",
    "--regression-oracle-aggregate",
    "--regression-oracle-contract",
    "--regression-oracle-evidence",
  ];
  for (const option of commonRequired) {
    if (!values.has(option)) fail(`missing required argument: ${option}`);
  }
  for (const option of dualSuites) {
    if (!values.has(option)) fail(`missing required argument: ${option}`);
  }
  const allowed = new Set([...commonRequired, ...dualSuites, "--fixture-builder", "--pixi-executable"]);
  for (const option of values.keys()) {
    if (!allowed.has(option)) fail(`unknown argument: ${option}`);
  }
  if (fixture !== values.has("--fixture-builder")) {
    fail("--fixture and --fixture-builder must be supplied together");
  }
  if (values.has("--pixi-executable") && (fixture || !path.isAbsolute(values.get("--pixi-executable")))) {
    fail("--pixi-executable requires an absolute production executable path");
  }
  const resolved = Object.fromEntries(
    [...values].map(([option, value]) => [
      option.slice(2).replaceAll("-", "_"),
      option === "--integration-base" ? value : path.resolve(value),
    ]),
  );
  return { ...resolved, fixture };
}

function run(command, args, options = {}) {
  if (options.env !== undefined) fail("qualification subprocess environment overrides are unsupported");
  const result = runQualificationProcess(command, args, {
    cwd: options.cwd,
    expected:
      options.expected ??
      (command === PINNED_GIT_EXECUTABLE
        ? pinnedGit
        : command === PINNED_TAR_EXECUTABLE
          ? pinnedTar
          : undefined),
    input: options.input,
    label: options.label ?? command,
    maxBuffer: options.maxBuffer ?? 256 * 1024 * 1024,
    stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
    timeout: options.timeout,
  });
  if (options.encoding === null) return result;
  return {
    ...result,
    stderr: decodeUtf8(result.stderr, `${options.label ?? command} stderr`),
    stdout: decodeUtf8(result.stdout, `${options.label ?? command} output`),
  };
}

function runStatus(command, args, label) {
  const result = spawnQualificationProcess(command, args, {
    expected: pinnedGit,
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) fail(`${label} failed: ${result.error.code ?? "could not be started"}`);
  if (result.signal) fail(`${label} was terminated by ${result.signal}`);
  if (result.stderr?.length > 0) fail(`${label} emitted stderr`);
  return result.status;
}

function pinnedPixiExecutable(toolingRoot) {
  const candidates = [
    path.join(toolingRoot, ".pixi", "bin", "pixi"),
    path.join(path.dirname(toolingRoot), ".pixi", "bin", "pixi"),
  ];
  const executable = candidates.find(
    (candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
  );
  if (!executable) {
    fail("pinned Pixi executable is missing; supply its absolute path with --pixi-executable");
  }
  return executable;
}

function pinnedGitIdentity() {
  if (!path.isAbsolute(PINNED_GIT_EXECUTABLE) || !fs.existsSync(PINNED_GIT_EXECUTABLE)) {
    fail(`pinned Git executable is missing: ${PINNED_GIT_EXECUTABLE}`);
  }
  const identity = executableIdentity(PINNED_GIT_EXECUTABLE);
  const version = run(identity.path, ["--version"], { expected: identity, label: "Git version" }).stdout.trim();
  if (!/^git version \d+(?:\.\d+)+(?:[.-][0-9A-Za-z]+)*$/.test(version)) {
    fail("pinned Git executable version is malformed");
  }
  return Object.freeze({ ...identity, version });
}

function assertGitIdentity(expected) {
  const actual = pinnedGitIdentity();
  if (!sameValue(actual, expected)) fail("pinned Git executable identity drift");
}

function pinnedTarIdentity() {
  if (!path.isAbsolute(PINNED_TAR_EXECUTABLE) || !fs.existsSync(PINNED_TAR_EXECUTABLE)) {
    fail(`pinned tar executable is missing: ${PINNED_TAR_EXECUTABLE}`);
  }
  return Object.freeze({ ...executableIdentity(PINNED_TAR_EXECUTABLE) });
}

function assertTarIdentity(expected) {
  const actual = pinnedTarIdentity();
  if (!sameValue(actual, expected)) fail("pinned tar executable identity drift");
}

function isWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === "" || !isOutsidePath(relative);
}

function overlaps(left, right) {
  return isWithin(left, right) || isWithin(right, left);
}

function rejectSymlinkComponents(candidate, label) {
  const absolute = path.resolve(candidate);
  const root = path.parse(absolute).root;
  let current = root;
  for (const component of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) fail(`${label} contains a symbolic-link component: ${current}`);
  }
}

function verifyPaths(args) {
  if (!args.fixture && !isWithin(args.output_root, "/data/tmp/opencode")) {
    fail(`production preparation output must remain under /data/tmp/opencode: ${args.output_root}`);
  }
  rejectSymlinkComponents(args.output_root, "preparation output");
  const inputs = {
    candidate: args.candidate,
    candidate_receipt: args.candidate_receipt,
    actual_pack_json: args.actual_pack_json,
    integration_base_repository: args.source_repository,
    source_repository: args.source_repository,
    stage_receipt: args.stage_receipt,
    tooling_root: args.tooling_root,
  };
  Object.assign(inputs, {
    ambiguity_corpus_identity: args.ambiguity_corpus_identity,
    ambiguity_corpus_manifest: args.ambiguity_corpus_manifest,
    ambiguity_oracle_aggregate: args.ambiguity_oracle_aggregate,
    ambiguity_oracle_contract: args.ambiguity_oracle_contract,
    ambiguity_oracle_evidence: args.ambiguity_oracle_evidence,
    regression_corpus_identity: args.regression_corpus_identity,
    regression_corpus_manifest: args.regression_corpus_manifest,
    regression_corpus_selection: args.regression_corpus_selection,
    regression_corpus_sources: args.regression_corpus_sources,
    regression_oracle_aggregate: args.regression_oracle_aggregate,
    regression_oracle_contract: args.regression_oracle_contract,
    regression_oracle_evidence: args.regression_oracle_evidence,
  });
  for (const [name, value] of Object.entries(inputs)) {
    rejectSymlinkComponents(value, name.replaceAll("_", " "));
    if (!fs.existsSync(value)) fail(`${name.replaceAll("_", " ")} is missing: ${value}`);
    if (overlaps(args.output_root, value)) {
      fail(`preparation output must be disjoint from ${name.replaceAll("_", " ")}: ${value}`);
    }
  }
  if (!args.fixture && !fs.existsSync(path.join(args.tooling_root, ".pixi", "envs", "default", "bin", "node"))) {
    fail(`pinned tooling environment is missing under tooling root: ${args.tooling_root}`);
  }
  const outputStat = fs.lstatSync(args.output_root, { throwIfNoEntry: false });
  if (outputStat) {
    if (outputStat.isSymbolicLink()) fail(`output root must not be a symbolic link: ${args.output_root}`);
    if (!outputStat.isDirectory()) fail(`output root is not a directory: ${args.output_root}`);
    if (fs.readdirSync(args.output_root).length > 0) fail(`output root must be empty: ${args.output_root}`);
  }
}

function verifyCandidate(args, storage) {
  const sealed = !args.fixture;
  const receiptBytes = readSealedPackInput(args.candidate_receipt, "candidate receipt", { sealed });
  const receiptMeasurement = { bytes: receiptBytes.length, sha256: sha256(receiptBytes) };
  const receipt = readJson(args.candidate_receipt, "candidate receipt", receiptBytes);
  const stageBytes = readSealedPackInput(args.stage_receipt, "candidate stage receipt", { sealed });
  const stageReceipt = readJson(args.stage_receipt, "candidate stage receipt", stageBytes);
  if (storage) {
    assert.deepEqual(receipt.workspace, storage, "candidate workspace binding drift");
    assert.deepEqual(stageReceipt.workspace, storage, "stage workspace binding drift");
  }
  const actualPackBytes = readSealedPackInput(args.actual_pack_json, "raw actual npm pack JSON", { sealed });
  const actualPack = parseActualPackOutput(actualPackBytes);
  const candidateBytes = readSealedPackInput(args.candidate, "sealed candidate", { sealed, limit: MAX_CANDIDATE_TAR_BYTES });
  const candidate = { bytes: candidateBytes.length, sha256: sha256(candidateBytes) };
  if (receipt.schema !== "cdr3po.candidate-receipt/1") {
    fail("candidate receipt schema drift");
  }
  if (candidate.bytes !== receipt.artifact?.size || candidate.sha256 !== receipt.artifact?.sha256) {
    fail("sealed candidate identity drift");
  }
  const integrity = `sha512-${crypto.createHash("sha512").update(candidateBytes).digest("base64")}`;
  const artifactIdentity = {
    integrity,
    sha1: crypto.createHash("sha1").update(candidateBytes).digest("hex"),
    sha256: candidate.sha256,
    sha512: crypto.createHash("sha512").update(candidateBytes).digest("hex"),
    size: candidate.bytes,
  };
  for (const [field, expected] of Object.entries(artifactIdentity)) {
    if (receipt.artifact?.[field] !== expected) fail(`sealed candidate ${field} identity drift`);
  }
  if (
    receipt.artifact?.successfulRealPackInvocations !== 1 ||
    receipt.pack?.successfulRealPackInvocations !== 1
  ) {
    fail("candidate receipt must attest exactly one successful real npm pack invocation");
  }
  const actualPackMeasurement = { bytes: actualPackBytes.length, sha256: sha256(actualPackBytes) };
  if (
    path.resolve(receipt.pack?.actualPackJson ?? "") !== args.actual_pack_json ||
    receipt.pack?.actualPackJsonSha256 !== actualPackMeasurement.sha256
  ) {
    fail("candidate receipt raw actual npm pack binding drift");
  }
  const packRecord = validateActualPackRecord(actualPack, "raw actual npm pack JSON");
  if (
    packRecord.name !== receipt.artifact.package ||
    packRecord.version !== receipt.artifact.version ||
    packRecord.filename !== path.basename(args.candidate) ||
    packRecord.size !== candidate.bytes ||
    packRecord.shasum !== artifactIdentity.sha1 ||
    packRecord.integrity !== integrity ||
    packRecord.entryCount !== receipt.artifact.entryCount ||
    packRecord.unpackedSize !== receipt.artifact.unpackedSize
  ) {
    fail("raw actual npm pack identity drift");
  }
  const stage = { bytes: stageBytes.length, sha256: sha256(stageBytes) };
  if (
    typeof receipt.staging?.receipt !== "string" ||
    receipt.staging.receipt.length === 0 ||
    path.resolve(receipt.staging.receipt) !== args.stage_receipt ||
    stage.sha256 !== receipt.staging?.receiptSha256
  ) {
    fail("candidate stage receipt identity drift");
  }
  if (
    stageReceipt.schema !== "cdr3po.controlled-package-stage/1" ||
    stageReceipt.package?.publicationStatus !== PUBLICATION_STATUS ||
    stageReceipt.package?.researchOnly !== true ||
    !Array.isArray(stageReceipt.paths) ||
    !Array.isArray(stageReceipt.stagingPaths) ||
    !Array.isArray(stageReceipt.files)
  ) {
    fail("candidate stage receipt contract drift");
  }
  if (
    stageReceipt.source?.workingTreeClean !== true ||
    stageReceipt.source?.untrackedFiles !== 0 ||
    stageReceipt.source?.commit !== receipt.source?.commit ||
    stageReceipt.source?.tree !== receipt.source?.tree ||
    path.resolve(stageReceipt.source?.repository ?? "") !== args.source_repository ||
    receipt.source?.workingTreeClean !== true ||
    receipt.source?.untrackedFiles !== 0 ||
    path.resolve(receipt.source?.repository ?? "") !== args.source_repository
  ) {
    fail("candidate source cleanliness or stage provenance drift");
  }
  if (
    receipt.policy?.publicationStatus !== PUBLICATION_STATUS ||
    receipt.policy?.researchOnly !== true ||
    receipt.policy?.useLimitation !== USE_LIMITATION
  ) {
    fail("candidate receipt policy drift");
  }
  if (sealed) verifyPackProcessOutput(receipt, actualPackBytes);
  const packClaim = args.fixture ? fixturePackClaim(receipt) : verifySealedPackClaim(receipt, stageReceipt, {
    approvePath(file) { assertWorkspacePaths(storage, { "candidate pack claim marker": file }); },
  });
  return {
    actualPack: actualPackMeasurement,
    actualPackRecord: packRecord,
    candidate,
    candidateBytes,
    packClaim,
    receipt,
    receiptMeasurement,
    stage,
    stageReceipt,
  };
}

function fixturePackClaim(receipt) {
  const marker = receipt.pack?.claim?.markerSha256;
  return {
    marker: {
      bytes: Number.isSafeInteger(receipt.pack?.claim?.markerBytes) ? receipt.pack.claim.markerBytes : 0,
      path: receipt.pack?.claim?.markerPath ?? "fixture-candidate-pack-claim",
      sha256: typeof marker === "string" ? marker : "0".repeat(64),
    },
    path: receipt.pack?.claim?.path ?? "fixture-candidate-pack-claim",
    schema: "cdr3po.candidate-pack-claim/1",
    stage_identity: receipt.pack?.claim?.stageIdentity ?? "0".repeat(64),
    verified: true,
  };
}

function validateActualPackRecord(value, label) {
  if (!Array.isArray(value) || value.length !== 1) {
    fail(`${label} must contain exactly one package record`);
  }
  const record = value[0];
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    fail(`${label} record is malformed`);
  }
  for (const field of ["entryCount", "size", "unpackedSize"]) {
    if (!Number.isSafeInteger(record[field]) || record[field] < 0) {
      fail(`${label} ${field} is malformed`);
    }
  }
  for (const field of ["filename", "integrity", "name", "shasum", "version"]) {
    if (typeof record[field] !== "string" || record[field].length === 0) {
      fail(`${label} ${field} is malformed`);
    }
  }
  if (!Array.isArray(record.files) || record.files.length !== record.entryCount) {
    fail(`${label} file count drift`);
  }
  return record;
}

function git(repository, args, label) {
  return run(PINNED_GIT_EXECUTABLE, ["-C", repository, ...args], { label }).stdout.trim();
}

function gitFile(repository, commit, relative) {
  return run(PINNED_GIT_EXECUTABLE, ["-C", repository, "show", `${commit}:${relative}`], {
    encoding: null,
    label: `source file ${relative}`,
  }).stdout;
}

function verifyGitSource(repository, source, label) {
  const commit = git(repository, ["rev-parse", `${source.commit}^{commit}`], `${label} commit verification`);
  const tree = git(repository, ["rev-parse", `${source.commit}^{tree}`], `${label} tree verification`);
  if (commit !== source.commit) fail(`${label} commit identity drift`);
  return { commit, tree };
}

function verifyGitAncestry(repository, ancestor, descendant, label) {
  const status = runStatus(
    PINNED_GIT_EXECUTABLE,
    ["-C", repository, "merge-base", "--is-ancestor", ancestor, descendant],
    `${label} ancestry verification`,
  );
  if (status !== 0) fail(`${label} ancestry drift`);
}

function finalCandidateLineage(args, candidateSource, sourceReconciliation) {
  const finalCandidate = {
    commit: candidateSource.commit,
    issue: 13,
    tree: candidateSource.tree,
  };
  const runtimeLimits = args.fixture
    ? {
        commit: candidateSource.commit,
        fixture_identity: "fixture-accepted-runtime-limits-source",
        issue: 16,
        policy: RUNTIME_LIMIT_POLICY,
        tree: candidateSource.tree,
      }
    : {
        ...ACCEPTED_RUNTIME_LIMITS_SOURCE,
        ...verifyGitSource(
          args.source_repository,
          ACCEPTED_RUNTIME_LIMITS_SOURCE,
          "accepted runtime-limits source",
        ),
      };
  const iupacQuery = args.fixture
    ? {
        commit: candidateSource.commit,
        fixture_identity: "fixture-accepted-iupac-source",
        issue: 19,
        policy: QUERY_PREPARATION_POLICY,
        tree: candidateSource.tree,
      }
    : {
        ...ACCEPTED_IUPAC_SOURCE,
        ...verifyGitSource(args.source_repository, ACCEPTED_IUPAC_SOURCE, "accepted IUPAC source"),
      };

  if (!args.fixture) {
    verifyGitSource(args.source_repository, finalCandidate, "final candidate source");
    verifyGitAncestry(
      args.source_repository,
      runtimeLimits.commit,
      iupacQuery.commit,
      "runtime-limits to IUPAC",
    );
    verifyGitAncestry(
      args.source_repository,
      iupacQuery.commit,
      finalCandidate.commit,
      "IUPAC to final candidate",
    );
    verifyGitAncestry(
      args.source_repository,
      finalCandidate.commit,
      sourceReconciliation.integration_base.commit,
      "final candidate to qualification integration base",
    );
  }
  if (
    candidateSource.commit !== finalCandidate.commit ||
    candidateSource.tree !== finalCandidate.tree ||
    sourceReconciliation.candidate_source?.commit !== finalCandidate.commit ||
    sourceReconciliation.candidate_source?.tree !== finalCandidate.tree
  ) {
    fail("candidate receipt does not bind the final issue #13 source");
  }
  if (
    sourceReconciliation.candidate_source_ancestor !== true ||
    sourceReconciliation.qualification_relevant_drift.length !== 0 ||
    sourceReconciliation.unexpected_integration_changes.length !== 0 ||
    !sourceReconciliation.package_source_checks.every((entry) => entry.passed === true) ||
    !sourceReconciliation.metadata_checks.every((entry) => entry.passed === true)
  ) {
    fail("final candidate handoff source reconciliation drift");
  }

  return {
    accepted_sources: {
      iupac_query_preparation: iupacQuery,
      runtime_limits: runtimeLimits,
    },
    final_candidate: {
      ...finalCandidate,
      qualification_integration_base: sourceReconciliation.integration_base,
    },
    handoff: {
      candidate_bytes: "exact-sealed-candidate-no-rebuild",
      from_issue: 13,
      policy: FINAL_HANDOFF_POLICY,
      preparation_receipt: "exact-required-measured-input",
      publication_status: PUBLICATION_STATUS,
      qualification_contract: "exact-required-measured-input",
      source_policy: "reconciled-final-candidate-ancestor-with-zero-qualified-drift",
      to_issue: 14,
    },
    mode: args.fixture ? "fixture" : "production",
    schema: FINAL_LINEAGE_SCHEMA,
    source_binding: {
      candidate_source: sourceReconciliation.candidate_source,
      candidate_source_ancestor: sourceReconciliation.candidate_source_ancestor,
      integration_base: sourceReconciliation.integration_base,
      metadata_checks_passed: sourceReconciliation.metadata_checks.length,
      package_source_checks_passed: sourceReconciliation.package_source_checks.length,
      qualification_relevant_drift: sourceReconciliation.qualification_relevant_drift.length,
      unexpected_integration_changes: sourceReconciliation.unexpected_integration_changes.length,
    },
  };
}

const BROWSER_CARGO_EXCLUDE_ENTRY = /^(?:docs\/browser-example\.md|examples\/browser\/\*\*|qualification\/browser\/\*\*|tests\/browser_example[^"]*)$/u;

function parseSimpleStringArray(raw) {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  const items = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    while (cursor < trimmed.length && /\s/.test(trimmed[cursor])) cursor += 1;
    if (cursor >= trimmed.length) break;
    if (trimmed[cursor] !== '"') return null;
    let end = cursor + 1;
    let value = "";
    while (end < trimmed.length && trimmed[end] !== '"') {
      if (trimmed[end] === "\\") return null;
      value += trimmed[end];
      end += 1;
    }
    if (end >= trimmed.length) return null;
    items.push(value);
    cursor = end + 1;
    while (cursor < trimmed.length && /\s/.test(trimmed[cursor])) cursor += 1;
    if (cursor < trimmed.length) {
      if (trimmed[cursor] !== ",") return null;
      cursor += 1;
    }
  }
  return items;
}

function buildRelevantCargoManifest(text) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const retained = [];
  let inExcludeArray = false;
  let excludeHeaderLine = "";
  let excludeEntries = [];
  for (const line of lines) {
    if (inExcludeArray) {
      if (/^\s*\]\s*$/.test(line)) {
        if (excludeEntries.length > 0) {
          retained.push(excludeHeaderLine, ...excludeEntries, line);
        }
        inExcludeArray = false;
        excludeHeaderLine = "";
        excludeEntries = [];
        continue;
      }
      const itemMatch = line.match(/^\s*"([^"\\]*)",?\s*$/);
      if (itemMatch && BROWSER_CARGO_EXCLUDE_ENTRY.test(itemMatch[1])) continue;
      excludeEntries.push(line);
      continue;
    }
    const singleLineExclude = line.match(/^(\s*exclude\s*=\s*)\[(.*)\]\s*$/);
    if (singleLineExclude) {
      const items = parseSimpleStringArray(singleLineExclude[2]);
      if (items !== null) {
        const remaining = items.filter((item) => !BROWSER_CARGO_EXCLUDE_ENTRY.test(item));
        if (remaining.length > 0) {
          retained.push(`${singleLineExclude[1]}[${remaining.map((item) => JSON.stringify(item)).join(", ")}]`);
        }
        continue;
      }
    }
    if (/^\s*exclude\s*=\s*\[\s*$/.test(line)) {
      inExcludeArray = true;
      excludeHeaderLine = line;
      excludeEntries = [];
      continue;
    }
    retained.push(line);
  }
  if (inExcludeArray) {
    retained.push(excludeHeaderLine, ...excludeEntries);
  }
  return `${retained.join("\n")}\n`;
}

function defaultPixiLock(text) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const environmentsStart = lines.findIndex((line) => /^environments:\s*$/.test(line));
  const defaultStart = lines.findIndex((line) => /^  default:\s*$/.test(line));
  const packagesStart = lines.findIndex((line) => /^packages:\s*$/.test(line));
  if (environmentsStart < 0 && defaultStart < 0 && packagesStart < 0) {
    return text.endsWith("\n") ? text : `${text}\n`;
  }
  if (environmentsStart < 0 || defaultStart <= environmentsStart || packagesStart <= defaultStart) {
    fail("could not isolate default Pixi lock environment");
  }
  let defaultEnd = packagesStart;
  for (let index = defaultStart + 1; index < packagesStart; index += 1) {
    if (/^  [A-Za-z0-9_.-]+:\s*$/.test(lines[index]) || /^\S/.test(lines[index])) {
      defaultEnd = index;
      break;
    }
  }
  const headerLines = lines.slice(0, environmentsStart);
  const defaultLines = lines.slice(defaultStart, defaultEnd);
  const referenced = new Set();
  for (const line of defaultLines) {
    const match = line.match(/^\s+-\s+(conda|pypi):\s+(\S+)\s*$/);
    if (match) referenced.add(`${match[1]}: ${match[2]}`);
  }
  const matched = new Set();
  const retainedPackages = [];
  let index = packagesStart + 1;
  while (index < lines.length) {
    const line = lines[index];
    if (line === "") {
      index += 1;
      continue;
    }
    if (/^\S/.test(line) && !line.startsWith("- ")) break;
    if (!line.startsWith("- ")) fail("unexpected line in Pixi lock packages section");
    const stanzaStart = index;
    const match = line.match(/^- (conda|pypi):\s+(\S+)\s*$/);
    index += 1;
    while (index < lines.length && !lines[index].startsWith("- ") && (!/^\S/.test(lines[index]) || lines[index] === "")) {
      index += 1;
    }
    if (match) {
      const key = `${match[1]}: ${match[2]}`;
      if (referenced.has(key)) {
        matched.add(key);
        retainedPackages.push(...lines.slice(stanzaStart, index));
      }
    }
  }
  for (const key of referenced) {
    if (!matched.has(key)) {
      fail(`Pixi lock packages section is missing default environment package: ${key}`);
    }
  }
  const trailingSections = lines.slice(index);
  return `${[...headerLines, "environments:", ...defaultLines, "packages:", ...retainedPackages, ...trailingSections].join("\n")}\n`;
}

function stripTomlComment(line) {
  let inString;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (inString !== undefined) {
      if (inString === '"' && escaped) escaped = false;
      else if (inString === '"' && character === "\\") escaped = true;
      else if (character === inString) inString = undefined;
      continue;
    }
    if (character === '"' || character === "'") inString = character;
    else if (character === "#") return line.slice(0, index);
  }
  return line;
}

export function buildRelevantPixiManifest(text) {
  const lines = text.split(/\r?\n/);
  const retained = [];
  let section = "";
  let environmentBuffer = null;
  const flushEnvironments = () => {
    if (environmentBuffer === null) return;
    const hasContent = environmentBuffer.slice(1).some((entry) => entry.trim() !== "" && !entry.trim().startsWith("#"));
    if (hasContent) retained.push(...environmentBuffer);
    environmentBuffer = null;
  };
  for (const line of lines) {
    const trimmed = stripTomlComment(line).trim();
    const sectionMatch = trimmed.match(/^\[\[([^\]]+)\]\]$/) ?? trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      flushEnvironments();
      section = sectionMatch[1].split(".").map((part) => part.trim()).join(".");
      if (section === "environments") {
        environmentBuffer = [line];
        continue;
      }
    }
    if (section === "feature.browser" || section.startsWith("feature.browser.")) continue;
    if (section === "environments") {
      if (/^browser-example-validate\s*=/.test(trimmed)) continue;
      environmentBuffer.push(line);
      continue;
    }
    if (section === "tasks") {
      if (/^(?:browser-example-(?:test|validate)|validate)\s*=/.test(trimmed)) continue;
    }
    retained.push(line);
  }
  flushEnvironments();
  return `${retained.join("\n").replace(/\n+$/, "")}\n`;
}

function integrationChangePaths(entry) {
  const fields = entry.split("\t");
  const status = fields.shift() ?? "";
  if (/^[RC]\d*$/.test(status)) {
    if (fields.length !== 2) fail(`malformed integration rename/copy record: ${entry}`);
    return fields;
  }
  if (fields.length !== 1) fail(`malformed integration change record: ${entry}`);
  return fields;
}

function verifySourceReconciliation(args, candidateSource, repository, stageReceipt) {
  const integrationCommit = git(
    args.source_repository,
    ["rev-parse", `${args.integration_base}^{commit}`],
    "integration base commit verification",
  );
  if (integrationCommit !== args.integration_base) fail("integration base commit identity drift");
  const integrationTree = git(
    args.source_repository,
    ["rev-parse", `${integrationCommit}^{tree}`],
    "integration base tree verification",
  );
  const ancestry = runStatus(
    PINNED_GIT_EXECUTABLE,
    ["-C", args.source_repository, "merge-base", "--is-ancestor", candidateSource.commit, integrationCommit],
    "candidate/integration ancestry check",
  );
  const candidateSourceAncestor = ancestry === 0;
  if (!candidateSourceAncestor) fail("candidate source is not an ancestor of the fixed integration base");

  const packageSourcePaths = stageReceipt.paths.filter(
    (relative) => !relative.startsWith("npm/dist/") && !relative.startsWith("references/"),
  );
  const packageSourceChecks = packageSourcePaths.map((relative) => {
    const candidateBytes = run(
      PINNED_GIT_EXECUTABLE,
      ["-C", repository, "show", `${candidateSource.commit}:${relative}`],
      { encoding: null, label: `candidate package source ${relative}` },
    ).stdout;
    const integrationBytes = run(
      PINNED_GIT_EXECUTABLE,
      ["-C", repository, "show", `${integrationCommit}:${relative}`],
      { encoding: null, label: `integration package source ${relative}` },
    ).stdout;
    const candidate = { bytes: candidateBytes.length, sha256: sha256(candidateBytes) };
    const integration = { bytes: integrationBytes.length, sha256: sha256(integrationBytes) };
    return {
      candidate,
      integration,
      path: relative,
      passed: JSON.stringify(candidate) === JSON.stringify(integration),
    };
  });

  const relevantPaths = [
    ...packageSourcePaths,
    "Cargo.lock",
    "src",
    "npm/src",
    "scripts/build-package.mjs",
    "tsconfig.package.json",
  ].filter((relative) => git(
    args.source_repository, ["ls-tree", "--name-only", candidateSource.commit, "--", relative],
    `source path verification for ${relative}`,
  ) !== "");
  const qualificationRelevantDrift = git(
    args.source_repository,
    ["diff", "--name-only", `${candidateSource.commit}..${integrationCommit}`, "--", ...relevantPaths],
    "qualification-relevant source comparison",
  )
    .split("\n")
    .filter(Boolean);
  const integrationChanges = git(
    args.source_repository,
    ["diff", "--name-status", `${candidateSource.commit}..${integrationCommit}`],
    "integration source change inventory",
  )
    .split("\n")
    .filter(Boolean);
  const allowedIntegrationFiles = new Set([
    ".aoci/baseline.json",
    "DEVELOPMENT.md",
    "PRODUCT.md",
    "aoci.code.txt",
    "Cargo.toml",
    "pixi.lock",
    "pixi.toml",
    "docs/browser-example.md",
    "docs/adr/0006-own-iupac-query-preparation.md",
    "examples/browser/README.md",
    "qualification/browser/candidate.json",
    "qualification/browser/installed-inventory.json",
    "qualification/candidate/build-native.mjs",
    "qualification/candidate/prepare.mjs",
    "qualification/candidate/qualify.mjs",
    "qualification/oracle/README.md",
    "qualification/oracle/ambiguity-contract.json",
    "qualification/oracle/ambiguity-replay.mjs",
    "scripts/browser-build-contract.mjs",
    "scripts/browser-validation-lib.mjs",
    "scripts/run-browser-example-validation.mjs",
    "scripts/serve-browser-example.mjs",
    "scripts/setup-browser-example.mjs",
    "tests/browser_example.test.mjs",
    "tests/browser_example_smoke.mjs",
    "tests/browser_example_playwright.py",
    "tests/candidate_native_build.test.mjs",
    "tests/candidate_preparation.test.mjs",
    "tests/candidate_qualification.test.mjs",
    "tests/annotation_contract.rs",
    "tests/direct_package.test.mjs",
    "tests/wasm_parity.mjs",
    "tests/wasm_runtime_lifecycle.mjs",
    "tests/worker_package.test.mjs",
    "tests/qualification_ambiguity_oracle.test.mjs",
  ]);
  const allowedIntegrationDirectories = ["examples/browser", "qualification/browser"];
  const allowedIntegrationPath = (relative) =>
    allowedIntegrationFiles.has(relative) ||
    allowedIntegrationDirectories.some((directory) => relative.startsWith(`${directory}/`));
  const unexpectedIntegrationChanges = integrationChanges
    .flatMap(integrationChangePaths)
    .filter((relative) => !allowedIntegrationPath(relative));
  const metadataChecks = [
    {
      candidate: sha256(buildRelevantCargoManifest(decodeUtf8(
        gitFile(repository, candidateSource.commit, "Cargo.toml"),
        "candidate Cargo manifest",
      ))),
      integration: sha256(buildRelevantCargoManifest(decodeUtf8(
        gitFile(repository, integrationCommit, "Cargo.toml"),
        "integration Cargo manifest",
      ))),
      path: "Cargo.toml",
      scope: "all non-browser-exclusion content",
    },
    {
      candidate: sha256(defaultPixiLock(decodeUtf8(
        gitFile(repository, candidateSource.commit, "pixi.lock"),
        "candidate Pixi lock",
      ))),
      integration: sha256(defaultPixiLock(decodeUtf8(
        gitFile(repository, integrationCommit, "pixi.lock"),
        "integration Pixi lock",
      ))),
      path: "pixi.lock",
      scope: "default environment binding",
    },
    {
      candidate: sha256(buildRelevantPixiManifest(decodeUtf8(
        gitFile(repository, candidateSource.commit, "pixi.toml"),
        "candidate Pixi manifest",
      ))),
      integration: sha256(buildRelevantPixiManifest(decodeUtf8(
        gitFile(repository, integrationCommit, "pixi.toml"),
        "integration Pixi manifest",
      ))),
      path: "pixi.toml",
      scope: "default dependencies and non-browser tasks",
    },
  ].map((entry) => ({ ...entry, passed: entry.candidate === entry.integration }));
  const changedIntegrationPaths = new Set(integrationChanges.flatMap(integrationChangePaths));
  const packagingMetadataOnly = metadataChecks
    .filter((entry) => entry.passed && changedIntegrationPaths.has(entry.path))
    .map((entry) => entry.path);
  const allPackageSourceChecksPassed = packageSourceChecks.every((entry) => entry.passed);
  if (
    !allPackageSourceChecksPassed ||
    !metadataChecks.every((entry) => entry.passed) ||
    qualificationRelevantDrift.length !== 0 ||
    unexpectedIntegrationChanges.length !== 0
  ) {
    fail("sealed candidate is stale against qualification-relevant integration source");
  }
  return {
    candidate_source: candidateSource,
    candidate_source_ancestor: candidateSourceAncestor,
    integration_base: { commit: integrationCommit, tree: integrationTree },
    integration_changes: integrationChanges,
    metadata_checks: metadataChecks,
    package_source_checks: packageSourceChecks,
    packaging_metadata_only: packagingMetadataOnly,
    passed: true,
    qualification_relevant_drift: qualificationRelevantDrift,
    repository_root: fs.realpathSync.native(repository),
    unexpected_integration_changes: unexpectedIntegrationChanges,
  };
}

function isSafeRelativeStagePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\\") || value.startsWith("/")) {
    return false;
  }
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function indexStageReceiptFiles(stageReceipt) {
  if (
    !Array.isArray(stageReceipt.paths) ||
    !Array.isArray(stageReceipt.stagingPaths) ||
    !Array.isArray(stageReceipt.files)
  ) {
    fail("candidate stage receipt inventory is malformed");
  }
  const stagePaths = [...stageReceipt.paths, ...stageReceipt.stagingPaths];
  if (new Set(stagePaths).size !== stagePaths.length || !stagePaths.every(isSafeRelativeStagePath)) {
    fail("candidate stage receipt paths are malformed or duplicated");
  }
  const expected = new Map();
  for (const entry of stageReceipt.files) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !isSafeRelativeStagePath(entry.path) ||
      expected.has(entry.path)
    ) {
      fail("candidate stage receipt files are malformed or duplicated");
    }
    expected.set(entry.path, entry);
  }
  if (expected.size !== stagePaths.length || !stagePaths.every((relative) => expected.has(relative))) {
    fail("candidate stage receipt file inventory does not match its paths");
  }
  return expected;
}

function extractCandidate(candidateBytes, stageReceipt, outputRoot) {
  const expected = indexStageReceiptFiles(stageReceipt);
  const expectedPaths = [...stageReceipt.paths].sort();
  let entries;
  try {
    entries = readCandidateTarFiles(candidateBytes, { allowedPaths: expectedPaths });
  } catch (error) {
    if (error.message === "candidate gzip could not be decoded") {
      fail(`sealed candidate could not be decoded: ${error.message}`);
    }
    throw error;
  }
  const actualPaths = [...entries.keys()].sort();
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
    fail("candidate packed path inventory drift");
  }
  for (const relative of expectedPaths) {
    const contract = expected.get(relative);
    const { bytes } = entries.get(relative);
    if (!contract || bytes.length !== contract.bytes || sha256(bytes) !== contract.sha256) {
      fail(`candidate packed-file identity drift: ${relative}`);
    }
    const destination = path.join(outputRoot, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    fs.writeFileSync(destination, bytes, { mode: 0o600 });
  }
}

function archiveSource(repository, commit, tree, destination, scratchRoot) {
  const actualCommit = run(PINNED_GIT_EXECUTABLE, ["-C", repository, "rev-parse", `${commit}^{commit}`], {
    label: "source commit verification",
  }).stdout.trim();
  const actualTree = run(PINNED_GIT_EXECUTABLE, ["-C", repository, "rev-parse", `${commit}^{tree}`], {
    label: "source tree verification",
  }).stdout.trim();
  if (actualCommit !== commit || actualTree !== tree) fail("candidate source commit/tree identity drift");
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  const archive = path.join(scratchRoot, "source.tar");
  run(PINNED_GIT_EXECUTABLE, ["-C", repository, "archive", "--format=tar", "--output", archive, commit], {
    label: "exact source archive",
  });
  run(
    PINNED_TAR_EXECUTABLE,
    ["--no-same-owner", "--no-same-permissions", "-xf", archive, "-C", destination],
    { expected: pinnedTar, label: "exact source extraction" },
  );
  fs.rmSync(archive);
  return { commit: actualCommit, tree: actualTree };
}

function invokeBuilder(args, sourceRoot, buildRoot, sourceIdentity, toolchain, runtimeLibraries) {
  const builder = args.fixture ? args.fixture_builder : PRODUCTION_BUILDER;
  if (!fs.existsSync(builder)) fail(`qualification builder is missing: ${builder}`);
  const harness = path.join(
    args.fixture ? args.tooling_root : sourceRoot, "qualification", "candidate", "rust-library-runner.rs",
  );
  const subprocessHelper = path.join(args.tooling_root, "qualification", "candidate", "subprocess.mjs");
  if (!fs.existsSync(subprocessHelper)) {
    fail(`qualification subprocess helper is missing: ${subprocessHelper}`);
  }
  run(
    process.execPath,
    [
      builder,
      "--source-root",
      sourceRoot,
      "--output-root",
      buildRoot,
      "--harness-source",
      harness,
      "--source-commit",
      sourceIdentity.commit,
      "--source-tree",
      sourceIdentity.tree,
      ...(args.fixture
        ? []
        : [
            "--pixi-executable",
            args.pixi_executable ?? pinnedPixiExecutable(args.tooling_root),
            "--tooling-root",
            args.tooling_root,
          ]),
    ],
    { expected: args.fixture ? undefined : toolchain.exact.node,
      label: args.fixture ? "synthetic qualification build" : "exact native qualification build" },
  );
  const artifacts = Object.fromEntries(Object.entries(BUILD_ARTIFACTS).map(([name, { file }]) => [name, path.join(buildRoot, file)]));
  for (const [role, file] of Object.entries(artifacts)) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail(`builder did not produce ${role}: ${file}`);
  }
  const receipt = attestBuildReceipt(
    path.join(buildRoot, BUILD_RECEIPT_NAME),
    sourceIdentity,
    Object.fromEntries(Object.entries(artifacts).map(([name, file]) => [name, measurement(file)])),
    args.fixture ? undefined : {
      archivedRoot: sourceRoot,
      buildRoot,
      runtimeLibraries,
      toolchain: toolchain.versions,
      toolchainExact: toolchain.exact,
      toolingRoot: args.tooling_root,
    },
  );
  return { artifacts, builder, receipt, subprocessHelper };
}

// The builder has copied and attested the four release artifacts in build/. Cargo's
// hard-linked intermediates belong only to this private staged source archive.
function discardCargoTarget(stagingFd) {
  const directoryFlags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
  const sourceFd = fs.openSync(path.join(descriptorPath(stagingFd), "source"), directoryFlags);
  try {
    const target = path.join(descriptorPath(sourceFd), "target");
    const stat = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory()) fail("staged Cargo target must be a directory");
    const targetFd = fs.openSync(target, directoryFlags);
    try {
      if (!sameFile(stat, fs.fstatSync(targetFd, { bigint: true }))) fail("staged Cargo target identity changed");
      removeDirectoryContents(targetFd);
      if (!sameFile(stat, fs.lstatSync(target, { bigint: true }))) fail("staged Cargo target identity changed");
      fs.rmdirSync(target);
    } finally {
      fs.closeSync(targetFd);
    }
  } finally {
    fs.closeSync(sourceFd);
  }
}

function finalPath(stagingRoot, outputRoot, file) {
  if (!isWithin(file, stagingRoot)) return file;
  return path.join(outputRoot, path.relative(stagingRoot, file));
}

function measuredInput(stagingRoot, outputRoot, file, role) {
  return { ...measurement(file), path: finalPath(stagingRoot, outputRoot, file), role };
}

function measuredPath(stagingRoot, outputRoot, file) {
  return { ...measurement(file), path: finalPath(stagingRoot, outputRoot, file) };
}

function loadRegressionCorpus(file, fixture) {
  const manifest = readJson(file, "qualification corpus manifest");
  if (
    manifest.schema !== "cdr3po.qualification-corpus/1" ||
    typeof manifest.corpus_id !== "string" ||
    !Number.isSafeInteger(manifest.summary?.records) ||
    !manifest.summary?.strata ||
    !Array.isArray(manifest.rows)
  ) {
    fail("qualification corpus manifest contract drift");
  }
  if (
    !fixture &&
    (manifest.summary.records !== ACGT_PRODUCTION_ROWS || manifest.rows.length !== ACGT_PRODUCTION_ROWS)
  ) {
    fail("qualification corpus must contain exactly 300 ACGT rows");
  }
  if (!manifest.rows.every((row) => typeof row.sequence === "string" && /^[ACGT]+$/.test(row.sequence))) {
    fail("qualification corpus is not restricted to the ACGT qualification alphabet");
  }
  return manifest;
}

function verifyRegressionCorpusIdentities(inputs, corpus) {
  const identity = readJson(inputs.identity, "qualification corpus identity");
  if (
    identity.schema !== "cdr3po.qualification-corpus-identity/1" ||
    identity.corpus_id !== corpus.corpus_id ||
    identity.records !== corpus.summary.records ||
    !sameValue(identity.strata, corpus.summary.strata) ||
    identity.source_manifest_sha256 !== measurement(inputs.sources).sha256 ||
    identity.selection_implementation_sha256 !== measurement(inputs.selection).sha256 ||
    corpus.selection?.source_manifest_sha256 !== identity.source_manifest_sha256 ||
    corpus.selection?.implementation?.sha256 !== identity.selection_implementation_sha256
  ) {
    fail("qualification corpus identity drift");
  }
}

function loadRegressionOracle(file, inputs, corpus) {
  const evidence = readJson(file, "TRUST4 oracle evidence");
  const aggregate = measurement(inputs.oracle_aggregate);
  if (
    evidence.schema !== "cdr3po.trust4-oracle-evidence/1" ||
    evidence.status !== "DETERMINISTIC_ORACLE_EVIDENCE" ||
    JSON.stringify(evidence.comparator?.fields) !== JSON.stringify(COMPARATOR_FIELDS) ||
    JSON.stringify(evidence.comparator?.numeric_fields) !==
    JSON.stringify(["v_identity", "j_identity"]) ||
    evidence.corpus?.id !== corpus.corpus_id ||
    !sameMeasurement(evidence.corpus?.identity, measurement(inputs.identity)) ||
    !sameMeasurement(evidence.oracle_contract, measurement(inputs.oracle_contract)) ||
    evidence.totals?.rows !== corpus.summary.records ||
    evidence.totals?.runs < 2 ||
    evidence.totals?.unknown_warnings !== 0 ||
    evidence.determinism?.byte_identical !== true ||
    evidence.determinism?.aggregate_sha256 !== aggregate.sha256
  ) {
    fail("TRUST4 oracle evidence contract drift");
  }
  return evidence;
}

function loadAmbiguityCorpus(file, fixture) {
  const manifest = readJson(file, "ambiguity conformance corpus manifest");
  if (
    manifest.schema !== "cdr3po.ambiguity-conformance-corpus/1" ||
    typeof manifest.corpus_id !== "string" ||
    !Number.isSafeInteger(manifest.summary?.records) ||
    !manifest.coverage ||
    !Array.isArray(manifest.rows) ||
    manifest.rows.length !== manifest.summary.records
  ) {
    fail("ambiguity conformance corpus manifest contract drift");
  }
  if (
    !fixture &&
    (manifest.summary.records !== AMBIGUITY_PRODUCTION_ROWS ||
      manifest.rows.length !== AMBIGUITY_PRODUCTION_ROWS)
  ) {
    fail("ambiguity conformance corpus must contain exactly 264 rows");
  }
  for (const field of [
    "codes",
    "organism_locus_strata",
    "placement_classes",
    "result_orientation_classes",
    "run_classes",
  ]) {
    if (
      !Array.isArray(manifest.coverage[field]) ||
      manifest.coverage[field].length === 0 ||
      !manifest.coverage[field].every((value) => typeof value === "string" && value.length > 0) ||
      new Set(manifest.coverage[field]).size !== manifest.coverage[field].length
    ) {
      fail(`ambiguity conformance corpus coverage ${field} is malformed`);
    }
  }
  const groups = new Map();
  const observedCodes = new Set();
  const observedOrganismLocusStrata = new Set();
  const observedPlacements = new Set();
  const observedResultOrientations = new Set();
  const observedRunClasses = new Set();
  const observedCodePlacements = new Set();
  for (const row of manifest.rows) {
    if (
      typeof row.id !== "string" ||
      typeof row.sequence !== "string" ||
      typeof row.sequence_digest !== "string" ||
      !/^[ACGTRYSWKMBDHVN]+$/.test(row.sequence) ||
      sha256(row.sequence) !== row.sequence_digest ||
      !row.case ||
      typeof row.case.group_id !== "string" ||
      !AMBIGUITY_CODES.includes(row.case.code) ||
      !AMBIGUITY_RESULT_ORIENTATION_CLASSES.includes(row.case.result_orientation_class) ||
      typeof row.case.placement_class !== "string" ||
      row.case.placement_class.length === 0 ||
      !AMBIGUITY_RUN_CLASSES.includes(row.case.run_class) ||
      row.organism !== "human" ||
      row.locus !== "IGH"
    ) {
      fail("ambiguity conformance corpus row contract drift");
    }
    const mutationIndex = row.case.mutation_index_zero_based;
    if (!Number.isSafeInteger(mutationIndex) || mutationIndex < 0 || mutationIndex >= row.sequence.length) {
      fail("ambiguity conformance corpus mutation-index drift");
    }
    const expectedDigest = {
      "raw-code": row.case.raw_input_sha256,
      "explicit-n": row.case.explicit_n_sha256,
      "unchanged-source": row.case.unchanged_source_sha256,
    }[row.case.run_class];
    const symbol = row.sequence[mutationIndex];
    if (
      expectedDigest !== row.sequence_digest ||
      (row.case.run_class === "raw-code" && symbol !== row.case.code) ||
      (row.case.run_class === "explicit-n" && symbol !== "N") ||
      (row.case.run_class === "unchanged-source" && symbol !== row.case.source_base)
    ) {
      fail("ambiguity conformance corpus run-class binding drift");
    }
    const orientedSource = `${row.sequence.slice(0, mutationIndex)}${row.case.source_base}${row.sequence.slice(mutationIndex + 1)}`;
    if (sha256(orientedSource) !== row.case.unchanged_source_sha256) {
      fail("ambiguity conformance corpus unchanged-source reconstruction drift");
    }
    if (sha256(orientedSource) !== row.case.source_sequence_sha256) {
      fail("ambiguity conformance corpus source-sequence binding drift");
    }
    const group = groups.get(row.case.group_id) ?? {
      code: row.case.code,
      explicit_n_sha256: row.case.explicit_n_sha256,
      mutation_index_zero_based: row.case.mutation_index_zero_based,
      placement_class: row.case.placement_class,
      raw_input_sha256: row.case.raw_input_sha256,
      result_orientation_class: row.case.result_orientation_class,
      runs: new Set(),
      source_base: row.case.source_base,
      source_row_id: row.case.source_row_id,
      source_sequence_sha256: row.case.source_sequence_sha256,
      unchanged_source_sha256: row.case.unchanged_source_sha256,
    };
    if (
      group.code !== row.case.code ||
      group.explicit_n_sha256 !== row.case.explicit_n_sha256 ||
      group.mutation_index_zero_based !== row.case.mutation_index_zero_based ||
      group.placement_class !== row.case.placement_class ||
      group.raw_input_sha256 !== row.case.raw_input_sha256 ||
      group.result_orientation_class !== row.case.result_orientation_class ||
      group.source_base !== row.case.source_base ||
      group.source_row_id !== row.case.source_row_id ||
      group.source_sequence_sha256 !== row.case.source_sequence_sha256 ||
      group.unchanged_source_sha256 !== row.case.unchanged_source_sha256 ||
      group.runs.has(row.case.run_class)
    ) {
      fail("ambiguity conformance corpus group identity drift");
    }
    group.runs.add(row.case.run_class);
    groups.set(row.case.group_id, group);
    observedCodes.add(row.case.code);
    observedOrganismLocusStrata.add(`${row.organism}-${row.locus}`);
    observedPlacements.add(row.case.placement_class);
    observedResultOrientations.add(row.case.result_orientation_class);
    observedRunClasses.add(row.case.run_class);
    observedCodePlacements.add(`${row.case.code}\t${row.case.placement_class}`);
  }
  for (const group of groups.values()) {
    if (JSON.stringify([...group.runs].sort()) !== JSON.stringify([...AMBIGUITY_RUN_CLASSES].sort())) {
      fail("ambiguity conformance corpus control coverage drift");
    }
  }
  for (const code of AMBIGUITY_CODES) {
    for (const placement of AMBIGUITY_REQUIRED_PLACEMENT_CLASSES) {
      if (!observedCodePlacements.has(`${code}\t${placement}`)) {
        fail(`ambiguity conformance corpus lacks required code/placement group: ${code}/${placement}`);
      }
    }
  }
  for (const code of AMBIGUITY_CODES) {
    const probe = groups.get(`ambiguity-v1-existing-probe-${code.toLowerCase()}`);
    if (
      !probe ||
      probe.source_row_id !== "natural-v1-human-igh-001" ||
      probe.mutation_index_zero_based !== 250 ||
      probe.placement_class !== "cdr2"
    ) {
      fail(`ambiguity conformance corpus historical index-250 probe binding drift: ${code}`);
    }
  }
  const observedCoverage = {
    codes: [...observedCodes].sort(
      (left, right) => AMBIGUITY_CODES.indexOf(left) - AMBIGUITY_CODES.indexOf(right),
    ),
    groups: groups.size,
    organism_locus_strata: [...observedOrganismLocusStrata].sort(),
    placement_classes: [...observedPlacements].sort(),
    result_orientation_classes: [...observedResultOrientations].sort(),
    run_classes: [...observedRunClasses].sort(),
  };
  const declaredCoverage = {
    codes: manifest.coverage.codes,
    groups: manifest.coverage.groups,
    organism_locus_strata: [...manifest.coverage.organism_locus_strata].sort(),
    placement_classes: [...manifest.coverage.placement_classes].sort(),
    result_orientation_classes: [...manifest.coverage.result_orientation_classes].sort(),
    run_classes: [...manifest.coverage.run_classes].sort(),
  };
  if (!sameValue(observedCoverage, declaredCoverage)) {
    fail("ambiguity conformance corpus coverage metadata drift");
  }
  if (JSON.stringify(manifest.coverage.codes) !== JSON.stringify(AMBIGUITY_CODES)) {
    fail("ambiguity conformance corpus code coverage drift");
  }
  if (
    JSON.stringify([...manifest.coverage.result_orientation_classes].sort()) !==
    JSON.stringify([...AMBIGUITY_RESULT_ORIENTATION_CLASSES].sort())
  ) {
    fail("ambiguity conformance corpus result-orientation coverage drift");
  }
  if (
    JSON.stringify([...manifest.coverage.organism_locus_strata].sort()) !==
    JSON.stringify([...AMBIGUITY_ORGANISM_LOCUS_STRATA].sort())
  ) {
    fail("ambiguity conformance corpus organism/locus coverage drift");
  }
  if (JSON.stringify(manifest.coverage.placement_classes) !== JSON.stringify(AMBIGUITY_REQUIRED_PLACEMENT_CLASSES)) {
    fail("ambiguity conformance corpus required placement coverage drift");
  }
  return manifest;
}

function verifyAmbiguityCorpusIdentity(file, corpus) {
  const identity = readJson(file, "ambiguity conformance corpus identity");
  if (
    identity.schema !== "cdr3po.ambiguity-conformance-identity/1" ||
    identity.corpus_id !== corpus.corpus_id ||
    identity.records !== corpus.summary.records ||
    !sameValue(identity.coverage, corpus.coverage) ||
    !sameMeasurement(identity.files?.["manifest.json"], measurement(corpus.manifest_path))
  ) {
    fail("ambiguity conformance corpus identity drift");
  }
  for (const [filename, expected] of Object.entries(corpus.files ?? {})) {
    if (filename !== path.basename(filename) || !filename.endsWith(".fa")) {
      fail(`ambiguity conformance corpus FASTA path is malformed: ${filename}`);
    }
    const fasta = path.join(path.dirname(corpus.manifest_path), filename);
    if (!sameMeasurement(expected, measurement(fasta))) {
      fail(`ambiguity conformance corpus FASTA identity drift: ${filename}`);
    }
    if (!sameMeasurement(identity.files?.[filename], expected)) {
      fail(`ambiguity conformance FASTA identity drift: ${filename}`);
    }
  }
}

function loadAmbiguityOracle(file, inputs, corpus, fixture) {
  const evidence = readJson(file, "ambiguity TRUST4 oracle evidence");
  const aggregate = measurement(inputs.oracle_aggregate);
  const fixtureEvidence =
    evidence.schema === "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1" ||
    evidence.status === "SYNTHETIC_FIXTURE_EVIDENCE";
  if (fixtureEvidence && !fixture) {
    fail("synthetic ambiguity oracle evidence requires explicit fixture preparation");
  }
  if (
    (evidence.schema === "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1") !==
    (evidence.status === "SYNTHETIC_FIXTURE_EVIDENCE")
  ) {
    fail("ambiguity TRUST4 oracle evidence mode drift");
  }
  if (
    !["cdr3po.trust4-ambiguity-oracle-evidence/1", "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1"].includes(evidence.schema) ||
    !["DETERMINISTIC_AMBIGUITY_ORACLE_EVIDENCE", "SYNTHETIC_FIXTURE_EVIDENCE"].includes(evidence.status) ||
    JSON.stringify(evidence.comparator?.fields) !== JSON.stringify(COMPARATOR_FIELDS) ||
    JSON.stringify(evidence.comparator?.numeric_fields) !== JSON.stringify(["v_identity", "j_identity"]) ||
    evidence.corpus?.id !== corpus.corpus_id ||
    !sameMeasurement(evidence.corpus?.identity, measurement(inputs.identity)) ||
    !sameMeasurement(evidence.oracle_contract, measurement(inputs.oracle_contract)) ||
    !sameValue(evidence.corpus?.coverage, corpus.coverage) ||
    evidence.totals?.rows !== corpus.summary.records ||
    evidence.totals?.runs < 2 ||
    evidence.totals?.unknown_warnings !== 0 ||
    evidence.determinism?.byte_identical !== true ||
    evidence.determinism?.aggregate_sha256 !== aggregate.sha256
  ) {
    fail("ambiguity TRUST4 oracle evidence contract drift");
  }
  if (!sameMeasurement(evidence.corpus?.manifest, measurement(inputs.manifest))) {
    fail("ambiguity TRUST4 oracle corpus manifest identity drift");
  }
  for (const [filename, expected] of Object.entries(corpus.files ?? {})) {
    if (!sameMeasurement(evidence.corpus?.files?.[filename], expected)) {
      fail(`ambiguity TRUST4 oracle corpus FASTA identity drift: ${filename}`);
    }
  }
  validateReverseResultUnavailability(evidence.reverse_result_unavailability, evidence);
  return evidence;
}

function validateReverseResultUnavailability(value, evidence) {
  assertExactKeys(
    value,
    [
      "approved_reverse_result_source_available",
      "cases",
      "environment",
      "oracle",
      "reference",
      "schema",
      "searched_result_orientation_class",
      "searches",
      "status",
    ],
    "reverse-result unavailability evidence",
  );
  if (
    value.schema !== REVERSE_RESULT_UNAVAILABILITY_SCHEMA ||
    value.status !== REVERSE_RESULT_UNAVAILABILITY_STATUS ||
    value.approved_reverse_result_source_available !== false ||
    value.searched_result_orientation_class !== "reverse-result" ||
    !sameValue(value.environment, { LC_ALL: "C", TZ: "UTC" })
  ) {
    fail("reverse-result unavailability evidence contract drift");
  }
  validateMeasurement(value.cases, "reverse-result unavailability cases identity");
  assertExactKeys(value.oracle, ["commit", "executable", "version"], "reverse-result unavailability oracle");
  validateMeasurement(value.oracle.executable, "reverse-result unavailability executable identity");
  if (
    value.oracle?.commit !== evidence.oracle?.commit ||
    value.oracle?.version !== evidence.oracle?.version ||
    !sameMeasurement(value.oracle?.executable, evidence.oracle?.executable)
  ) {
    fail("reverse-result unavailability oracle identity drift");
  }
  assertExactKeys(value.reference, ["bytes", "id", "sha256"], "reverse-result unavailability reference");
  validateMeasurement(value.reference, "reverse-result unavailability reference identity");
  const humanReference = evidence.references?.["human-bcr@1"];
  if (
    value.reference?.id !== "human-bcr@1" ||
    value.reference?.bytes !== humanReference?.bytes ||
    value.reference?.sha256 !== humanReference?.sha256
  ) {
    fail("reverse-result unavailability reference identity drift");
  }
  const expectedSearches = [
    ["qualification-natural-v1-default", DEFAULT_ORIENTATION_SEARCH_ARGUMENTS],
    ["qualification-natural-v1-need-reverse-complement", NEED_REVERSE_COMPLEMENT_SEARCH_ARGUMENTS],
  ];
  if (!Array.isArray(value.searches) || value.searches.length !== expectedSearches.length) {
    fail("reverse-result unavailability search set drift");
  }
  for (let index = 0; index < expectedSearches.length; index += 1) {
    const search = value.searches[index];
    const [expectedId, expectedArguments] = expectedSearches[index];
    assertExactKeys(
      search,
      [
        "arguments",
        "checked",
        "empty_rev_comp_results",
        "forward_results",
        "id",
        "original_inputs",
        "results",
        "reverse_complement_inputs",
        "reverse_results",
        "summary",
      ],
      `reverse-result unavailability search ${index + 1}`,
    );
    if (
      search?.id !== expectedId ||
      !sameValue(search.arguments, expectedArguments)
    ) {
      fail("reverse-result unavailability search identity drift");
    }
    for (const field of [
      "checked",
      "empty_rev_comp_results",
      "forward_results",
      "original_inputs",
      "reverse_complement_inputs",
      "reverse_results",
    ]) {
      if (!Number.isSafeInteger(search[field]) || search[field] < 0) {
        fail(`reverse-result unavailability search ${field} is malformed`);
      }
    }
    if (search.reverse_results !== 0) {
      fail("reverse-result unavailability search must report zero reverse results");
    }
    if (
      search.checked !== search.original_inputs + search.reverse_complement_inputs ||
      search.checked !== search.forward_results + search.empty_rev_comp_results + search.reverse_results
    ) {
      fail("reverse-result unavailability search counts drift");
    }
    validateMeasurement(search.results, "reverse-result unavailability results identity");
    validateMeasurement(search.summary, "reverse-result unavailability summary identity");
  }
  return value;
}

function loadSuites(args, storage) {
  const fixtureEvidence = args.fixture;
  const ambiguityInputs = {
    identity: args.ambiguity_corpus_identity,
    manifest: args.ambiguity_corpus_manifest,
    oracle_aggregate: args.ambiguity_oracle_aggregate,
    oracle_contract: args.ambiguity_oracle_contract,
    oracle_evidence: args.ambiguity_oracle_evidence,
  };
  const regressionInputs = {
    identity: args.regression_corpus_identity,
    manifest: args.regression_corpus_manifest,
    oracle_aggregate: args.regression_oracle_aggregate,
    oracle_contract: args.regression_oracle_contract,
    oracle_evidence: args.regression_oracle_evidence,
    selection: args.regression_corpus_selection,
    sources: args.regression_corpus_sources,
  };
  const ambiguityCorpus = loadAmbiguityCorpus(ambiguityInputs.manifest, fixtureEvidence);
  ambiguityCorpus.manifest_path = ambiguityInputs.manifest;
  const regressionCorpus = loadRegressionCorpus(regressionInputs.manifest, fixtureEvidence);
  if (storage) {
    for (const [corpus, inputs] of [[ambiguityCorpus, ambiguityInputs], [regressionCorpus, regressionInputs]]) {
      for (const [filename, expected] of Object.entries(corpus.files ?? {})) {
        assert.ok(filename === path.basename(filename) && filename.endsWith('.fa'), 'corpus FASTA path is malformed');
        const file = path.resolve(path.dirname(inputs.manifest), filename);
        assertWorkspacePaths(storage, { 'corpus FASTA': file });
        const bytes = readSealedPackInput(file, 'corpus FASTA', { sealed: false });
        assert.deepEqual({ bytes: bytes.length, sha256: sha256(bytes) }, expected, 'corpus FASTA identity drift');
      }
    }
  }
  verifyAmbiguityCorpusIdentity(ambiguityInputs.identity, ambiguityCorpus);
  verifyRegressionCorpusIdentities(regressionInputs, regressionCorpus);
  return {
    suites: {
      "ambiguity-conformance": {
        corpus: ambiguityCorpus,
        inputs: ambiguityInputs,
        kind: "ambiguity-conformance",
        oracle: loadAmbiguityOracle(
          ambiguityInputs.oracle_evidence,
          ambiguityInputs,
          ambiguityCorpus,
          fixtureEvidence,
        ),
      },
      "acgt-regression": {
        corpus: regressionCorpus,
        inputs: regressionInputs,
        kind: "acgt-regression",
        oracle: loadRegressionOracle(regressionInputs.oracle_evidence, regressionInputs, regressionCorpus),
      },
    },
  };
}

function sameMeasurement(left, right) {
  return left?.bytes === right.bytes && left?.sha256 === right.sha256;
}

function packageProfiles(packageRoot, fixture) {
  const manifest = readJson(path.join(packageRoot, "references", "manifest.json"), "candidate reference manifest");
  const byProfile = new Map((manifest.packs ?? []).map((entry) => [entry.profile, entry]));
  const profile = (organism, id, fallback) => {
    const entry = byProfile.get(id);
    if (!entry && !fixture) fail(`candidate reference manifest lacks ${id}`);
    return {
      id,
      pack_id: entry?.id ?? `${organism}-bcr@1`,
      raw_sha256: entry?.raw?.sha256 ?? fallback,
      revision: PROFILE_REVISION,
    };
  };
  return {
    human: profile("human", "human-bcr", "1".repeat(64)),
    mouse: profile("mouse", "mouse-bcr", "2".repeat(64)),
  };
}

function packageReferences(packageRoot, profiles) {
  const manifestPath = path.join(packageRoot, "references", "manifest.json");
  const manifest = readJson(manifestPath, "candidate reference manifest");
  if (
    manifest.schema !== "cdr3po.reference-manifest/1" ||
    manifest.publication?.researchOnly !== true ||
    manifest.publication?.status !== PUBLICATION_STATUS ||
    manifest.package?.name !== "@obenno/cdr3po" ||
    !Array.isArray(manifest.packs)
  ) {
    fail("candidate reference manifest contract drift");
  }
  const byProfile = new Map(manifest.packs.map((entry) => [entry.profile, entry]));
  const packs = Object.fromEntries(
    ["human", "mouse"].map((organism) => {
      const profile = profiles[organism];
      const entry = byProfile.get(profile.id);
      if (
        !entry ||
        entry.id !== profile.pack_id ||
        entry.raw?.sha256 !== profile.raw_sha256 ||
        entry.researchOnly !== true ||
        entry.rightsDecision !== "APPROVED_FOR_PUBLIC_NPM" ||
        !Array.isArray(entry.rightsEvidenceIds) ||
        entry.rightsEvidenceIds.length !== 1 ||
        entry.rightsEvidenceIds[0] !== "trust4-npm-rights-review-2026-12-03" ||
        !Number.isSafeInteger(entry.raw?.bytes) ||
        !Number.isSafeInteger(entry.raw?.records) ||
        !Number.isSafeInteger(entry.compressed?.bytes) ||
        typeof entry.compressed?.sha256 !== "string"
      ) {
        fail(`${organism} candidate reference identity drift`);
      }
      return [
        organism,
        {
          compressed: entry.compressed,
          id: entry.id,
          raw: entry.raw,
        },
      ];
    }),
  );
  return { manifest: measurement(manifestPath), packs };
}

function surfaceInputs({ args, build, packageRoot, stageReceipt, stagingRoot }) {
  const outputRoot = args.output_root;
  const runtimeSource = args.fixture ? args.tooling_root : path.join(stagingRoot, "source");
  const commonSource = ["Cargo.lock", "Cargo.toml", "pixi.lock", "pixi.toml"]
    .map((name) => path.join(stagingRoot, "source", name))
    .filter((file) => fs.existsSync(file));
  const nodeExecutable = args.fixture
    ? process.execPath
    : path.join(fs.realpathSync.native(path.join(args.tooling_root, ".pixi/envs/default")), "bin", "node");
  if (!fs.existsSync(nodeExecutable)) fail(`pinned Node executable is missing after build: ${nodeExecutable}`);
  const common = [
    measuredInput(stagingRoot, outputRoot, nodeExecutable, "node-runtime"),
    ...commonSource.map((file) => measuredInput(stagingRoot, outputRoot, file, `source:${path.basename(file)}`)),
  ];
  const packageFiles = stageReceipt.paths.map((relative) =>
    measuredInput(stagingRoot, outputRoot, path.join(packageRoot, relative), `installed:${relative}`),
  );
  const artifactInput = (name) => measuredInput(
    stagingRoot, outputRoot, build.artifacts[name], BUILD_ARTIFACTS[name].role,
  );
  const runner = (name) => path.join(runtimeSource, "qualification/candidate", name);
  const runtimeHelpers = [
    measuredInput(stagingRoot, outputRoot, runner("subprocess.mjs"), "subprocess-helper"),
    measuredInput(stagingRoot, outputRoot, path.join(runtimeSource, "qualification/controlled-files.mjs"), "controlled-files-helper"),
  ];
  const mutationTooling = [
    measuredInput(stagingRoot, outputRoot, runner("run-adapter-mutations.mjs"), "adapter-mutation-runner"),
    measuredInput(stagingRoot, outputRoot, runner("annotation-mutant-injection.mjs"), "adapter-mutation-injection"),
    measuredInput(
      stagingRoot,
      outputRoot,
      path.join(runtimeSource, "tests", "support", "annotation_record_mutants.mjs"),
      "adapter-mutation-definitions",
    ),
    measuredInput(
      stagingRoot,
      outputRoot,
      path.join(runtimeSource, "tests", "fixtures", "trust4_port_toy.fa"),
      "adapter-mutation-reference",
    ),
  ];
  return {
    nodeExecutable: finalPath(stagingRoot, outputRoot, nodeExecutable),
    inputs: {
      "rust-library": [
        ...common,
        ...runtimeHelpers,
        measuredInput(stagingRoot, outputRoot, runner("run-rust-library.mjs"), "surface-runner"),
        artifactInput("rust_harness"),
        artifactInput("rlib"),
        ...packageFiles.filter(({ role }) => role.startsWith("installed:references/")),
      ],
      "native-cli": [
        ...common,
        ...runtimeHelpers,
        measuredInput(stagingRoot, outputRoot, runner("run-native-cli.mjs"), "surface-runner"),
        artifactInput("native"),
        ...packageFiles.filter(({ role }) => role.startsWith("installed:references/")),
      ],
      "direct-annotator": [
        ...common,
        ...runtimeHelpers,
        measuredInput(stagingRoot, outputRoot, runner("run-package.mjs"), "surface-runner"),
        measuredInput(stagingRoot, outputRoot, runner("worker-node-host.mjs"), "node-worker-host"),
        artifactInput("wasm"),
        ...mutationTooling,
        measuredInput(stagingRoot, outputRoot, args.stage_receipt, "candidate-stage-receipt"),
        ...packageFiles,
      ],
      "worker-annotator": [
        ...common,
        ...runtimeHelpers,
        measuredInput(stagingRoot, outputRoot, runner("run-package.mjs"), "surface-runner"),
        measuredInput(stagingRoot, outputRoot, runner("worker-node-host.mjs"), "node-worker-host"),
        ...mutationTooling,
        measuredInput(stagingRoot, outputRoot, args.stage_receipt, "candidate-stage-receipt"),
        ...packageFiles,
      ],
    },
  };
}

function suiteContract(args, suite) {
  const { corpus, inputs, kind, oracle } = suite;
  const comparator = args.fixture
    ? { fields: COMPARATOR_FIELDS, numeric_fields: ["v_identity", "j_identity"], schema: "cdr3po.trust4-oracle-comparator/1" }
    : oracle.comparator;
  const corpusContract = {
    alphabet: kind === "ambiguity-conformance" ? "ACGTRYSWKMBDHVN" : "ACGT",
    files: corpus.files,
    id: corpus.corpus_id,
    identity: measurement(inputs.identity),
    manifest: measurement(inputs.manifest),
    manifest_path: inputs.manifest,
    records: corpus.summary.records,
    ...(!args.fixture ? { identity_path: inputs.identity } : {}),
    ...(kind === "ambiguity-conformance"
      ? { coverage: corpus.coverage }
      : {
          selection_implementation: measurement(inputs.selection),
          source_manifest: measurement(inputs.sources),
          strata: corpus.summary.strata,
          ...(!args.fixture ? { selection_implementation_path: inputs.selection, source_manifest_path: inputs.sources } : {}),
        }),
  };
  return {
    comparator,
    corpus: corpusContract,
    kind,
    oracle: {
      aggregate: measurement(inputs.oracle_aggregate),
      aggregate_path: inputs.oracle_aggregate,
      contract: measurement(inputs.oracle_contract),
      evidence: measurement(inputs.oracle_evidence),
      evidence_path: inputs.oracle_evidence,
      ...(!args.fixture ? { contract_path: inputs.oracle_contract } : {}),
    },
    ...(kind === "ambiguity-conformance"
      ? { reverse_result_unavailability: oracle.reverse_result_unavailability }
      : {}),
  };
}

function buildContract(context) {
  const {
    args,
    candidate,
    packageRoot,
    profiles,
    references,
    lineage,
    sourceReconciliation,
    stageReceipt,
    stagingRoot,
  } = context;
  const build = context.build;
  const suiteContracts = Object.fromEntries(
    Object.entries(context.suiteBundle.suites).map(([name, suite]) => [
      name,
      suiteContract(args, suite),
    ]),
  );
  const regressionSuite = suiteContracts["acgt-regression"];
  const comparator = regressionSuite.comparator;
  const { nodeExecutable, inputs } = surfaceInputs(context);
  const packageFinal = finalPath(stagingRoot, args.output_root, packageRoot);
  const buildFinal = finalPath(stagingRoot, args.output_root, path.join(stagingRoot, "build"));
  const runner = (surface) => inputs[surface].find(({ role }) => role === "surface-runner").path;
  const referenceManifest = path.join(packageFinal, "references", "manifest.json");
  const humanPack = path.join(packageFinal, "references", "human-bcr@1.fa.gz");
  const mousePack = path.join(packageFinal, "references", "mouse-bcr@1.fa.gz");
  return {
    build_receipt: {
      ...build.receipt,
      path: finalPath(stagingRoot, args.output_root, build.receipt.path),
    },
    candidate: {
      actual_pack: candidate.actualPack,
      actual_pack_path: args.actual_pack_json,
      pack_claim: candidate.packClaim,
      receipt: candidate.receiptMeasurement,
      receipt_path: args.candidate_receipt,
      sha256: candidate.candidate.sha256,
      size: candidate.candidate.bytes,
      stage_receipt: candidate.stage,
      stage_receipt_path: args.stage_receipt,
      tarball_path: args.candidate,
    },
    comparator,
    suites: suiteContracts,
    ...(args.fixture ? { fixture: true } : {}),
    policy: {
      publication_status: PUBLICATION_STATUS,
      research_only: true,
      use_limitation: USE_LIMITATION,
    },
    profiles,
    references,
    lineage,
    runtime: {
      algorithm: {
        id: "trust4-standalone-port",
        source_baseline_commit: SOURCE_BASELINE_COMMIT,
        source_baseline_version: SOURCE_BASELINE_VERSION,
      },
      cdr3po_version: candidate.receipt.artifact.version,
      query_preparation_policy: QUERY_PREPARATION_POLICY,
      runtime_limit_policy: RUNTIME_LIMIT_POLICY,
      trust4_baseline: { commit: SOURCE_BASELINE_COMMIT, version: SOURCE_BASELINE_VERSION },
    },
    runtime_libraries: context.runtimeLibraries,
    adapter_mutation_matrix: {
      cases: ADAPTER_MUTATION_CASES,
      schema: "cdr3po.adapter-mutation-matrix-contract/1",
      surfaces: ["direct-annotator", "worker-annotator"],
    },
    schema: "cdr3po.candidate-qualification-contract/2",
    source: {
      commit: candidate.receipt.source.commit,
      repository: candidate.receipt.source.repository,
      tree: candidate.receipt.source.tree,
      untracked_files: candidate.receipt.source.untrackedFiles,
      working_tree_clean: candidate.receipt.source.workingTreeClean,
    },
    source_reconciliation: sourceReconciliation,
    storage: args.fixture
      ? { approved_evidence_roots: [path.dirname(args.output_root)] }
      : { workspace: context.storage },
    surfaces: {
      "rust-library": {
        command: [
          nodeExecutable,
          runner("rust-library"),
          "--binary",
          path.join(buildFinal, "bin", "rust-library-runner"),
          "--corpus-manifest",
          "{corpus_manifest}",
          "--human-pack",
          humanPack,
          "--manifest",
          referenceManifest,
          "--mouse-pack",
          mousePack,
        ],
        implementation: "native",
        inputs: inputs["rust-library"],
        invocation: "one retained public AnnotationRuntime process over all manifest rows",
      },
      "native-cli": {
        command: [
          nodeExecutable,
          runner("native-cli"),
          "--binary",
          path.join(buildFinal, "bin", "cdr3po"),
          "--corpus-manifest",
          "{corpus_manifest}",
          "--human-pack",
          humanPack,
          "--manifest",
          referenceManifest,
          "--mouse-pack",
          mousePack,
        ],
        implementation: "native",
        inputs: inputs["native-cli"],
        invocation: "one public native CLI process per manifest row",
      },
      "direct-annotator": {
        command: [
          nodeExecutable,
          runner("direct-annotator"),
          "--corpus-manifest",
          "{corpus_manifest}",
          "--package-root",
          packageFinal,
          "--stage-receipt",
          args.stage_receipt,
          "--surface",
          "direct-annotator",
        ],
        implementation: "sealed-candidate",
        inputs: inputs["direct-annotator"],
        invocation: "sealed candidate Direct Annotator with retained Human and Mouse profile runtimes",
      },
      "worker-annotator": {
        command: [
          nodeExecutable,
          runner("worker-annotator"),
          "--corpus-manifest",
          "{corpus_manifest}",
          "--package-root",
          packageFinal,
          "--stage-receipt",
          args.stage_receipt,
          "--surface",
          "worker-annotator",
        ],
        implementation: "sealed-candidate",
        inputs: inputs["worker-annotator"],
        invocation: "sealed candidate Worker Annotator through a Node module-worker host",
      },
    },
    toolchain: {
      ...candidate.receipt.toolchain,
      git: context.gitIdentity,
      preparation_script: measurement(path.resolve(process.argv[1])),
      qualification_builder: measurement(build.builder),
      subprocess_helper: measurement(build.subprocessHelper),
      tar: context.tarIdentity,
    },
    ...(!args.fixture ? { toolchain_exact: candidate.receipt.toolchainExact } : {}),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const storageInputs = Object.fromEntries(Object.entries(args).filter(([key]) =>
    key === "candidate" || key === "candidate_receipt" || key === "stage_receipt" || key === "actual_pack_json" ||
    key.startsWith("regression_") || key.startsWith("ambiguity_")));
  const storageOutputs = { "preparation output": args.output_root };
  const storage = args.fixture ? undefined : await checkWorkspacePaths(storageInputs, storageOutputs);
  verifyPaths(args);
  const gitIdentity = pinnedGitIdentity();
  pinnedGit = gitIdentity;
  const tarIdentity = pinnedTarIdentity();
  pinnedTar = tarIdentity;
  const candidate = verifyCandidate(args, storage);
  const runtimeNodePath = args.fixture
    ? fs.realpathSync.native(process.execPath)
    : path.join(fs.realpathSync.native(path.join(args.tooling_root, ".pixi/envs/default")), "bin", "node");
  const runtimeLibDir = path.join(path.dirname(path.dirname(runtimeNodePath)), "lib");
  const runtimeLibraries = measureRuntimeLibraries([runtimeNodePath], runtimeLibDir, "qualification Node runtime");
  const suiteBundle = loadSuites(args, storage);
  if (storage) {
    for (const suite of Object.values(suiteBundle.suites)) assertFrozenSuite(suiteContract(args, suite));
  }
  const staging = createEvidenceStaging(args.output_root, { allowEmptyDestination: true });
  const stagingRoot = staging.path;
  try {
    const sourceRoot = path.join(stagingRoot, "source");
    const packageRoot = path.join(stagingRoot, "package");
    const buildRoot = path.join(stagingRoot, "build");
    const candidateSource = {
      commit: candidate.receipt.source.commit,
      tree: candidate.receipt.source.tree,
    };
    const sourceReconciliation = verifySourceReconciliation(
      args,
      candidateSource,
      args.source_repository,
      candidate.stageReceipt,
    );
    const lineage = finalCandidateLineage(args, candidateSource, sourceReconciliation);
    const source = archiveSource(
      args.source_repository,
      candidate.receipt.source.commit,
      candidate.receipt.source.tree,
      sourceRoot,
      stagingRoot,
    );
    staging.assertStaged();
    fs.mkdirSync(packageRoot, { mode: 0o700 });
    extractCandidate(candidate.candidateBytes, candidate.stageReceipt, packageRoot);
    const build = invokeBuilder(args, sourceRoot, buildRoot, source, {
      versions: candidate.receipt.toolchain,
      exact: candidate.receipt.toolchainExact,
    }, runtimeLibraries);
    if (!args.fixture) {
      for (const [role, artifactPath] of [
        ["native CLI", build.artifacts.native],
        ["Rust library runner", build.artifacts.rust_harness],
      ]) {
        const surfaceLibs = measureRuntimeLibraries([runtimeNodePath, artifactPath], runtimeLibDir, `qualification ${role}`);
        if (!sameValue(surfaceLibs, runtimeLibraries)) {
          fail(`qualification ${role} shared library set drifted from Node runtime libraries`);
        }
      }
    }
    staging.assertStaged();
    const packedWasm = path.join(packageRoot, PACKED_WASM_PATH);
    const packedWasmIdentity = measurement(packedWasm);
    if (!args.fixture) verifyApprovedPackedWasm(candidate.receipt, packedWasmIdentity);
    if (!sameValue(packedWasmIdentity, measurement(build.artifacts.wasm))) {
      fail("packed WASM does not match the exact candidate-source WASM build");
    }
    discardCargoTarget(staging.fd);
    const profiles = packageProfiles(packageRoot, args.fixture);
    const references = packageReferences(packageRoot, profiles);
    const context = {
      args,
      build,
      candidate,
      packageRoot,
      profiles,
      references,
      lineage,
      gitIdentity,
      runtimeLibraries,
      source,
      sourceReconciliation,
      stageReceipt: candidate.stageReceipt,
      stagingRoot,
      suiteBundle,
      storage,
      tarIdentity,
    };
    const contract = buildContract(context);
    if (storage) {
      for (const suite of Object.values(contract.suites)) assertFrozenSuite(suite);
      await recheckWorkspace(storage, { ...storageInputs, ...storageOutputs, "preparation staging": stagingRoot });
    }
    const contractFile = path.join(stagingRoot, "qualification-contract.json");
    writeJson(contractFile, contract);
    const preparationReceipt = {
      build: Object.fromEntries(
        Object.entries(build.artifacts).map(([name, file]) => [
          name,
          measuredPath(stagingRoot, args.output_root, file),
        ]),
      ),
      build_receipt: contract.build_receipt,
      candidate: {
        actual_pack: { path: args.actual_pack_json, ...candidate.actualPack },
        artifact: { path: args.candidate, ...candidate.candidate },
        pack_claim: candidate.packClaim,
        receipt: { path: args.candidate_receipt, ...candidate.receiptMeasurement },
        stage_receipt: { path: args.stage_receipt, ...candidate.stage },
      },
      contract: measuredPath(stagingRoot, args.output_root, contractFile),
      lineage,
      fixture: args.fixture,
      package: {
        files: candidate.stageReceipt.paths.length,
        name: candidate.receipt.artifact.package,
        version: candidate.receipt.artifact.version,
        manifest: measuredPath(
          stagingRoot,
          args.output_root,
          path.join(packageRoot, "references", "manifest.json"),
        ),
        wasm: measuredPath(
          stagingRoot,
          args.output_root,
          packedWasm,
        ),
      },
      policy: {
        publication_status: PUBLICATION_STATUS,
        research_only: true,
        use_limitation: USE_LIMITATION,
      },
      schema: PREPARATION_RECEIPT_SCHEMA,
      source: contract.source,
      source_reconciliation: sourceReconciliation,
      ...(storage ? { storage: contract.storage } : {}),
      status: args.fixture ? "SYNTHETIC_PREPARATION_READY" : "EXACT_CANDIDATE_PREPARATION_READY",
      tooling: {
        builder: measurement(build.builder),
        git: gitIdentity,
        prepare: measurement(path.resolve(process.argv[1])),
      },
    };
    assertGitIdentity(gitIdentity);
    assertTarIdentity(tarIdentity);
    if (!sameValue(measureRuntimeLibraries([runtimeNodePath], runtimeLibDir, "qualification Node runtime"), runtimeLibraries)) {
      fail("qualification Node runtime libraries changed during preparation");
    }
    writeJson(path.join(stagingRoot, "preparation-receipt.json"), preparationReceipt);
    freezeDirectory(staging.fd, { executables: true });
    staging.promote({ executables: true });
    if (storage) await recheckWorkspace(storage, { ...storageInputs, ...storageOutputs });
    process.stdout.write(`prepared exact candidate qualification workspace at ${args.output_root}\n`);
  } catch (error) {
    try {
      staging.rollback();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `${error.message} (and controlled rollback failed: ${cleanupError.message})`,
      );
    }
    throw error;
  } finally {
    staging.close();
  }
}

if (IS_DIRECT_ENTRY) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`candidate qualification preparation failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
