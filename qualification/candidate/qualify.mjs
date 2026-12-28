#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  createEvidenceStaging,
  freezeDirectory,
  openRegularFilePath,
  readBoundedFileDescriptor,
} from "../controlled-files.mjs";
import { measureRuntimeLibraries, runConfinedQualification } from "./confined-execution.mjs";
import { verifyPreparedSourceBuild } from "./source-build.mjs";
import { parseActualPackOutput, SDK_PACKAGE } from "./pack-provenance.mjs";
import { MAX_CANDIDATE_TAR_BYTES, readCandidateTarFiles } from "./pack-tar.mjs";
import { assertFrozenSuite, assertNaturalStrata } from "./frozen-suites.mjs";
import { GOLDEN_BASIS, goldenEvidence } from "./golden-suites.mjs";
import {
  assertWorkspacePaths, checkWorkspacePaths, isOutsidePath, recheckWorkspace,
} from "../distribution/storage-control.mjs";
import { readSealedPackInput, verifyApprovedPackedWasm, verifyPackProcessOutput, verifySealedPackClaim } from "./sealed-pack.mjs";
import {
  decodeUtf8,
  executableIdentity,
  QUALIFICATION_PROCESS_ENVIRONMENT,
  reexecWithQualificationEnvironment,
  runQualificationProcess,
  spawnQualificationProcess,
} from "./subprocess.mjs";

const SCRIPT_PATH = import.meta.filename;
const QUALIFICATION_CONTRACT_SCHEMA = "cdr3po.candidate-qualification-contract/2";
const PREPARATION_RECEIPT_SCHEMA = "cdr3po.candidate-qualification-preparation/2";
const FINAL_LINEAGE_SCHEMA = "cdr3po.final-candidate-lineage/1";
const RECORD_SCHEMA = "cdr3po.annotation/3";
const PROVENANCE_SCHEMA = "cdr3po.annotation-provenance/2";
const QUERY_FIELDS = [];
const FINAL_HANDOFF_POLICY = "issue-13-exact-candidate-to-issue-14-distribution/1";
const RUNTIME_LIMIT_POLICY = "runtime-limits/2";
const QUERY_PREPARATION_POLICY = "iupac-query-preparation/1";
const ACCEPTED_RUNTIME_LIMITS_COMMIT = "f1632b3f5bf1300eda542ac26c0df1179e6a7d73";
const ACCEPTED_IUPAC_COMMIT = "6963c87ea6d12ada526a9c52dc5b552b20c74da2";
const CHILD_OUTPUT_MAX_BYTES = 128 * 1024 * 1024;
const CHILD_TIMEOUT_MS = 30 * 60 * 1000;
const SURFACE_NAMES = [
  "rust-library",
  "native-cli",
  "direct-annotator",
  "worker-annotator",
];
const PRODUCTION_ADAPTER_MUTATION_CASES = 146;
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
const ALLOWED_RESULT_WARNINGS = [
  "no D segment assigned between V and J calls",
  "no J segment passed the seed threshold",
  "no V segment passed the seed threshold",
];
const ALLOWED_RESULT_WARNING_SET = new Set(ALLOWED_RESULT_WARNINGS);
const AMBIGUITY_CODES = [..."RYSWKMBDHVN"];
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
const PRODUCTION_CORPUS_ROW_FIELDS = [
  "id",
  "locus",
  "organism",
  "selection_evidence",
  "sequence",
  "sequence_digest",
  "source",
  "study",
];
const PINNED_GIT_EXECUTABLE = "/usr/bin/git";
let pinnedGit;

function fail(message) {
  throw new Error(message);
}

if (import.meta.main) reexecWithQualificationEnvironment();

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) fail(`unexpected argument: ${argument}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) fail(`missing value for ${argument}`);
    if (values.has(argument)) fail(`duplicate argument: ${argument}`);
    values.set(argument, value);
    index += 1;
  }
  for (const required of ["--contract", "--evidence-root", "--preparation-receipt"]) {
    if (!values.has(required)) fail(`missing required argument: ${required}`);
  }
  const unknown = [...values.keys()].find((value) =>
    !["--contract", "--evidence-root", "--preparation-receipt"].includes(value));
  if (unknown) fail(`unknown option: ${unknown}`);
  return {
    contract: path.resolve(values.get("--contract")),
    evidenceRoot: path.resolve(values.get("--evidence-root")),
    preparationReceipt: path.resolve(values.get("--preparation-receipt")),
  };
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function digest(bytes, algorithm) {
  return crypto.createHash(algorithm).update(bytes).digest("hex");
}

function integritySha512(bytes) {
  return `sha512-${crypto.createHash("sha512").update(bytes).digest("base64")}`;
}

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

function compactCanonicalJson(value) {
  return `${JSON.stringify(canonical(value))}\n`;
}

function canonicalBytes(value) {
  return Buffer.from(canonicalJson(value));
}

function sameValue(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function readRegularFileBounded(file, limit, label) {
  let fd;
  try {
    fd = openRegularFilePath(file);
  } catch (error) {
    if (error?.code === "ENOENT") fail(`${label} is missing: ${file}`);
    fail(`${label} could not be opened: ${error.message}`);
  }
  try {
    return readBoundedFileDescriptor(fd, limit, label);
  } finally {
    fs.closeSync(fd);
  }
}

function readJson(file, label, bytes) {
  if (bytes === undefined) {
    bytes = readRegularFileBounded(file, MAX_CANDIDATE_TAR_BYTES, label);
  }
  const text = decodeUtf8(bytes, label);
  try {
    return { bytes, value: JSON.parse(text) };
  } catch {
    fail(`${label} is malformed JSON`);
  }
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function verifyMeasurement(file, expected, label) {
  if (
    !expected ||
    !Number.isSafeInteger(expected.bytes) ||
    expected.bytes < 0 ||
    typeof expected.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(expected.sha256)
  ) {
    fail(`${label} contract measurement is malformed`);
  }
  let fd;
  try {
    fd = openRegularFilePath(file);
  } catch (error) {
    if (error?.code === "ENOENT") fail(`${label} is missing: ${file}`);
    fail(`${label} could not be opened: ${error.message}`);
  }
  let bytes;
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile()) fail(`${label} must be a regular file`);
    if (stat.size !== BigInt(expected.bytes)) {
      fail(`${label} identity drift: expected ${expected.bytes} bytes/${expected.sha256}, got ${stat.size} bytes`);
    }
    bytes = readBoundedFileDescriptor(fd, expected.bytes, label);
  } finally {
    fs.closeSync(fd);
  }
  const actual = { bytes: bytes.length, sha256: sha256(bytes) };
  if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    fail(
      `${label} identity drift: expected ${expected.bytes} bytes/${expected.sha256}, got ${actual.bytes} bytes/${actual.sha256}`,
    );
  }
  return actual;
}

function measuredCandidateInput(file, expected, label, options) {
  validateMeasurement(expected, label);
  const bytes = readSealedPackInput(file, label, options);
  const identity = { bytes: bytes.length, sha256: sha256(bytes) };
  if (!sameMeasurement(identity, expected)) fail(`${label} identity drift`);
  return { bytes, identity };
}

function validateMeasurement(expected, label) {
  if (
    !expected ||
    !Number.isSafeInteger(expected.bytes) ||
    expected.bytes < 0 ||
    typeof expected.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(expected.sha256)
  ) {
    fail(`${label} is missing or malformed`);
  }
}

function sameMeasurement(left, right) {
  return left?.bytes === right?.bytes && left?.sha256 === right?.sha256;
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

function assertString(value, label, { allowEmpty = false } = {}) {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    fail(`${label} must be ${allowEmpty ? "a string" : "a nonempty string"}`);
  }
}

function assertBoolean(value, label) {
  if (typeof value !== "boolean") fail(`${label} must be boolean`);
}

function isPathWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === "" || !isOutsidePath(relative);
}

function nearestExistingAncestor(candidate) {
  let current = candidate;
  while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
    const parent = path.dirname(current);
    if (parent === current) fail(`cannot resolve path ancestor: ${candidate}`);
    current = parent;
  }
  return current;
}

function rejectSymlinkComponents(root, candidate, label) {
  const relative = path.relative(root, candidate);
  let current = root;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      fail(`${label} contains a symbolic-link component: ${current}`);
    }
  }
}

function verifyControlledEvidenceRoot(evidenceRoot, storage) {
  if (
    !storage ||
    !Array.isArray(storage.approved_evidence_roots) ||
    storage.approved_evidence_roots.length === 0
  ) {
    fail("qualification contract must declare approved controlled evidence roots");
  }
  const roots = storage.approved_evidence_roots.map((value) => {
    const declared = path.resolve(value);
    if (!fs.existsSync(declared) || !fs.statSync(declared).isDirectory()) {
      fail(`approved controlled evidence root is missing or not a directory: ${declared}`);
    }
    return { declared, real: fs.realpathSync.native(declared) };
  });
  const approved = roots
    .filter(({ declared }) => evidenceRoot !== declared && isPathWithin(evidenceRoot, declared))
    .sort((left, right) => right.declared.length - left.declared.length)[0];
  if (!approved) fail(`evidence root is outside approved controlled roots: ${evidenceRoot}`);
  rejectSymlinkComponents(approved.declared, evidenceRoot, "evidence root");
  const existing = nearestExistingAncestor(evidenceRoot);
  if (!isPathWithin(fs.realpathSync.native(existing), approved.real)) {
    fail(`evidence root escapes its approved controlled root: ${evidenceRoot}`);
  }
  const metadata = fs.lstatSync(evidenceRoot, { throwIfNoEntry: false });
  if (metadata) {
    if (metadata.isSymbolicLink()) fail(`evidence root must not be a symbolic link: ${evidenceRoot}`);
    if (!metadata.isDirectory()) fail(`evidence root is not a directory: ${evidenceRoot}`);
    if (fs.readdirSync(evidenceRoot).length > 0) {
      fail(`evidence root must be empty: ${evidenceRoot}`);
    }
  }
  const parent = path.dirname(evidenceRoot);
  rejectSymlinkComponents(approved.declared, parent, "evidence parent");
  if (!isPathWithin(fs.realpathSync.native(nearestExistingAncestor(parent)), approved.real)) {
    fail(`evidence parent escapes its approved controlled root: ${parent}`);
  }
  return approved;
}

function validateContract(contract) {
  if (contract.schema !== QUALIFICATION_CONTRACT_SCHEMA) {
    fail(`unsupported qualification contract schema: ${contract.schema}`);
  }
  const suiteContracts = validateSuiteSet(contract.suites);
  for (const suite of suiteContracts) {
    validateSuiteContract(suite, contract.fixture === true);
    if (contract.fixture !== true) assertFrozenSuite(suite);
  }
  if (!contract.policy?.research_only) fail("qualification must remain research-only");
  if (
    contract.policy.publication_status !==
    "APPROVED_FOR_PUBLIC_NPM"
  ) {
    fail("qualification contract does not preserve the Publication Gate");
  }
  if (contract.policy.use_limitation !== "not-validated-for-clinical-diagnosis-or-treatment") {
    fail("qualification contract does not preserve the research-only use limitation");
  }
  assertString(contract.candidate?.tarball_path, "candidate tarball path");
  assertString(contract.candidate?.receipt_path, "candidate receipt path");
  assertString(contract.candidate?.stage_receipt_path, "candidate stage receipt path");
  assertString(contract.candidate?.actual_pack_path, "raw actual npm pack JSON path");
  validateMeasurement(contract.candidate?.receipt, "candidate receipt identity");
  validateMeasurement(contract.candidate?.stage_receipt, "candidate stage receipt identity");
  validateMeasurement(contract.candidate?.actual_pack, "raw actual npm pack JSON identity");
  if (contract.fixture !== true || contract.candidate?.pack_claim !== undefined) {
    validatePackClaimContract(contract.candidate?.pack_claim, contract.fixture === true);
  }
  for (const field of ["commit", "repository", "tree"]) {
    assertString(contract.source?.[field], `qualification source ${field}`);
  }
  if (contract.source?.working_tree_clean !== true || contract.source?.untracked_files !== 0) {
    fail("qualification source must bind a clean committed worktree");
  }
  validateSourceReconciliation(contract.source_reconciliation, contract.source);
  validateReferenceContract(contract.references, contract.profiles, contract.policy);
  validateToolchainContract(contract.toolchain, contract.fixture === true);
  validateRuntimeContract(contract.runtime);
  validateRuntimeLibrariesContract(contract.runtime_libraries, contract.fixture === true);
  validateAdapterMutationContract(contract.adapter_mutation_matrix);
  validateProfileContracts(contract.profiles);
  validateFinalLineage(contract.lineage, contract);
  if (!contract.surfaces || typeof contract.surfaces !== "object") {
    fail("qualification surface contract is missing");
  }
  if (!sameValue(Object.keys(contract.surfaces).sort(), [...SURFACE_NAMES].sort())) {
    fail("qualification surface set drift");
  }
  for (const surface of SURFACE_NAMES) {
    const descriptor = contract.surfaces[surface];
    if (!descriptor || !Array.isArray(descriptor.command) || descriptor.command.length === 0) {
      fail(`qualification command is missing for ${surface}`);
    }
    if (!descriptor.command.every((part) => typeof part === "string" && part.length > 0)) {
      fail(`qualification command is malformed for ${surface}`);
    }
    assertString(descriptor.invocation, `qualification invocation for ${surface}`);
    if (!Array.isArray(descriptor.inputs) || descriptor.inputs.length === 0) {
      fail(`qualification inputs are missing for ${surface}`);
    }
    const inputRoles = new Set();
    for (const input of descriptor.inputs) {
      assertExactKeys(
        input,
        ["bytes", "path", "role", "sha256"],
        `${surface} surface input`,
      );
      assertString(input.path, `${surface} surface input path`);
      assertString(input.role, `${surface} surface input role`);
      if (inputRoles.has(input.role)) {
        fail(`qualification input role is duplicated for ${surface}: ${input.role}`);
      }
      inputRoles.add(input.role);
      if (!path.isAbsolute(input.path)) {
        fail(`qualification input path must be absolute for ${surface}: ${input.path}`);
      }
      if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) {
        fail(`qualification input byte length is malformed for ${surface}: ${input.role}`);
      }
      if (!/^[0-9a-f]{64}$/.test(input.sha256)) {
        fail(`qualification input SHA-256 is malformed for ${surface}: ${input.role}`);
      }
    }
    if (!path.isAbsolute(descriptor.command[0])) {
      fail(`qualification executable must be absolute for ${surface}`);
    }
    if (!matchesImplementation(surface, descriptor.implementation)) {
      fail(`qualification implementation binding is invalid for ${surface}`);
    }
  }
}

function validatePackClaimContract(value, fixture) {
  assertExactKeys(
    value,
    ["marker", "path", "schema", "stage_identity", "verified"],
    "candidate pack claim contract",
  );
  if (
    value.schema !== "cdr3po.candidate-pack-claim/1" ||
    value.verified !== true ||
    typeof value.path !== "string" ||
    typeof value.stage_identity !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.stage_identity)
  ) {
    fail("candidate pack claim contract drift");
  }
  assertExactKeys(value.marker, ["bytes", "path", "sha256"], "candidate pack claim marker contract");
  validateMeasurement(value.marker, "candidate pack claim marker identity");
  if (!fixture && (!path.isAbsolute(value.path) || !path.isAbsolute(value.marker.path))) {
    fail("candidate pack claim contract paths must be absolute");
  }
}

function validateAdapterMutationContract(value) {
  assertExactKeys(
    value,
    ["cases", "schema", "surfaces"],
    "adapter mutation matrix contract",
  );
  if (
    value.schema !== "cdr3po.adapter-mutation-matrix-contract/1" ||
    !Number.isSafeInteger(value.cases) ||
    value.cases <= 0 ||
    !sameValue(value.surfaces, ["direct-annotator", "worker-annotator"])
  ) {
    fail("adapter mutation matrix contract drift");
  }
  if (value.cases !== PRODUCTION_ADAPTER_MUTATION_CASES) {
    fail(`production adapter mutation matrix must contain exactly ${PRODUCTION_ADAPTER_MUTATION_CASES} cases`);
  }
}

function validateFinalLineage(lineage, contract) {
  assertExactKeys(
    lineage,
    ["accepted_sources", "final_candidate", "handoff", "mode", "schema", "source_binding"],
    "final candidate lineage",
  );
  if (
    lineage.schema !== FINAL_LINEAGE_SCHEMA ||
    lineage.mode !== (contract.fixture === true ? "fixture" : "production")
  ) {
    fail("final candidate lineage mode or schema drift");
  }
  assertExactKeys(
    lineage.accepted_sources,
    ["iupac_query_preparation", "runtime_limits"],
    "accepted dependency lineage",
  );
  const runtimeLimits = lineage.accepted_sources.runtime_limits;
  const iupacQuery = lineage.accepted_sources.iupac_query_preparation;
  const finalCandidate = lineage.final_candidate;
  for (const [name, source, issue, policy] of [
    ["runtime-limits", runtimeLimits, 16, RUNTIME_LIMIT_POLICY],
    ["IUPAC", iupacQuery, 19, QUERY_PREPARATION_POLICY],
  ]) {
    assertString(source?.commit, `${name} lineage commit`);
    assertString(source?.tree, `${name} lineage tree`);
    if (source.issue !== issue || source.policy !== policy) {
      fail(`${name} lineage identity drift`);
    }
  }
  assertString(finalCandidate?.commit, "final candidate lineage commit");
  assertString(finalCandidate?.tree, "final candidate lineage tree");
  if (
    finalCandidate.issue !== 13 ||
    finalCandidate.commit !== contract.source.commit ||
    finalCandidate.tree !== contract.source.tree ||
    !sameValue(finalCandidate.qualification_integration_base, contract.source_reconciliation.integration_base)
  ) {
    fail("final issue #13 candidate lineage drift");
  }
  if (
    lineage.handoff?.from_issue !== 13 ||
    lineage.handoff?.to_issue !== 14 ||
    lineage.handoff?.policy !== FINAL_HANDOFF_POLICY ||
    lineage.handoff?.candidate_bytes !== "exact-sealed-candidate-no-rebuild" ||
    lineage.handoff?.preparation_receipt !== "exact-required-measured-input" ||
    lineage.handoff?.qualification_contract !== "exact-required-measured-input" ||
    lineage.handoff?.source_policy !==
      "reconciled-final-candidate-ancestor-with-zero-qualified-drift" ||
    lineage.handoff?.publication_status !== contract.policy.publication_status
  ) {
    fail("final issue #13/#14 handoff policy drift");
  }
  if (
    lineage.source_binding?.candidate_source?.commit !== contract.source.commit ||
    lineage.source_binding?.candidate_source?.tree !== contract.source.tree ||
    lineage.source_binding?.candidate_source_ancestor !== true ||
    !sameValue(lineage.source_binding?.integration_base, contract.source_reconciliation.integration_base) ||
    lineage.source_binding?.qualification_relevant_drift !== 0 ||
    lineage.source_binding?.unexpected_integration_changes !== 0 ||
    lineage.source_binding?.package_source_checks_passed !==
      contract.source_reconciliation.package_source_checks.length ||
    lineage.source_binding?.metadata_checks_passed !==
      contract.source_reconciliation.metadata_checks.length
  ) {
    fail("final candidate lineage reconciliation drift");
  }
  if (contract.fixture === true) {
    for (const [name, source] of [
      ["runtime-limits", runtimeLimits],
      ["IUPAC", iupacQuery],
    ]) {
      assertString(source.fixture_identity, `${name} fixture lineage identity`);
    }
  } else {
    if (runtimeLimits.commit !== ACCEPTED_RUNTIME_LIMITS_COMMIT) {
      fail("accepted runtime-limits lineage commit drift");
    }
    if (iupacQuery.commit !== ACCEPTED_IUPAC_COMMIT) {
      fail("accepted IUPAC lineage commit drift");
    }
  }
  if (
    contract.runtime.query_preparation_policy !== iupacQuery.policy ||
    contract.runtime.runtime_limit_policy !== runtimeLimits.policy
  ) {
    fail("runtime policy lineage drift");
  }
}

function verifyFinalLineageAncestry(lineage, contract) {
  if (contract.fixture === true) return;
  const repositoryRoot = contract.source_reconciliation.repository_root;
  for (const [source, label] of [
    [lineage.accepted_sources.runtime_limits, "accepted runtime-limits source"],
    [lineage.accepted_sources.iupac_query_preparation, "accepted IUPAC source"],
    [lineage.final_candidate, "final issue #13 candidate source"],
  ]) {
    const commit = runGit(repositoryRoot, ["rev-parse", `${source.commit}^{commit}`]);
    const tree = runGit(repositoryRoot, ["rev-parse", `${source.commit}^{tree}`]);
    if (commit !== source.commit || tree !== source.tree) {
      fail(`${label} commit/tree identity drift`);
    }
  }
  for (const [ancestor, descendant, label] of [
    [
      lineage.accepted_sources.runtime_limits.commit,
      lineage.accepted_sources.iupac_query_preparation.commit,
      "runtime-limits to IUPAC",
    ],
    [
      lineage.accepted_sources.iupac_query_preparation.commit,
      lineage.final_candidate.commit,
      "IUPAC to final candidate",
    ],
    [
      lineage.final_candidate.commit,
      contract.source_reconciliation.integration_base.commit,
      "final candidate to qualification integration base",
    ],
  ]) {
    const ancestry = spawnQualificationProcess(
      PINNED_GIT_EXECUTABLE,
      ["-C", repositoryRoot, "merge-base", "--is-ancestor", ancestor, descendant],
      { expected: pinnedGit, maxBuffer: 1024 * 1024 },
    );
    if (ancestry.error || ancestry.status !== 0 || ancestry.stderr?.length > 0) {
      fail(`${label} ancestry drift`);
    }
  }
}

function verifyPreparationReceipt(file, contractFile, contractBytes, contract, candidate, approvePath) {
  const receiptRead = readJson(file, "candidate preparation receipt", contract.fixture === true ? undefined
    : readSealedPackInput(file, "candidate preparation receipt"));
  const receipt = receiptRead.value;
  if (receipt.schema !== PREPARATION_RECEIPT_SCHEMA) {
    fail(`unsupported preparation receipt schema: ${receipt.schema}`);
  }
  if (
    receipt.fixture !== (contract.fixture === true) ||
    receipt.status !==
      (contract.fixture === true
        ? "SYNTHETIC_PREPARATION_READY"
        : "EXACT_CANDIDATE_PREPARATION_READY")
  ) {
    fail("preparation receipt mode or status drift");
  }
  const contractMeasurement = { bytes: contractBytes.length, sha256: sha256(contractBytes) };
  if (
    path.resolve(receipt.contract?.path ?? "") !== contractFile ||
    !sameMeasurement(receipt.contract, contractMeasurement)
  ) {
    fail("preparation receipt qualification-contract binding drift");
  }
  const expectedCandidate = {
    actual_pack: {
      path: path.resolve(contract.candidate.actual_pack_path),
      ...contract.candidate.actual_pack,
    },
    artifact: {
      path: path.resolve(contract.candidate.tarball_path),
      bytes: contract.candidate.size,
      sha256: contract.candidate.sha256,
    },
    receipt: {
      path: path.resolve(contract.candidate.receipt_path),
      ...contract.candidate.receipt,
    },
    stage_receipt: {
      path: path.resolve(contract.candidate.stage_receipt_path),
      ...contract.candidate.stage_receipt,
    },
    ...(contract.candidate.pack_claim === undefined ? {} : { pack_claim: contract.candidate.pack_claim }),
  };
  for (const [name, expected] of Object.entries(expectedCandidate)) {
    const actual = receipt.candidate?.[name];
    if (name === "pack_claim") {
      if (!sameValue(actual, expected)) {
        fail("preparation receipt candidate pack-claim binding drift");
      }
      continue;
    }
    if (
      path.resolve(actual?.path ?? "") !== expected.path ||
      !sameMeasurement(actual, expected)
    ) {
      fail(`preparation receipt candidate ${name.replaceAll("_", "-")} binding drift`);
    }
  }
  if (
    !sameValue(receipt.lineage, contract.lineage) ||
    !sameValue(receipt.source, contract.source) ||
    !sameValue(receipt.source_reconciliation, contract.source_reconciliation) ||
    (contract.fixture !== true && !sameValue(receipt.storage, contract.storage)) ||
    !sameValue(receipt.policy, contract.policy)
  ) {
    fail("preparation receipt source, lineage, or policy binding drift");
  }
  const candidateClaim = candidate.pack_claim;
  if (contract.candidate.pack_claim !== undefined && !sameValue(candidateClaim, contract.candidate.pack_claim)) {
    fail("preparation receipt candidate pack-claim binding drift");
  }
  if (receipt.package?.name !== candidate.artifact.package) {
    fail("preparation receipt package name drift");
  }
  if (receipt.package?.version !== contract.runtime.cdr3po_version) {
    fail("preparation receipt package version drift");
  }
  validateMeasurement(receipt.package?.manifest, "preparation receipt package manifest identity");
  validateMeasurement(receipt.package?.wasm, "preparation receipt package WASM identity");
  if (!sameMeasurement(receipt.package.manifest, candidate.inventory.manifest)) {
    fail("preparation receipt package manifest drift against packed candidate");
  }
  if (!sameMeasurement(receipt.package.wasm, candidate.inventory.wasm)) {
    fail("preparation receipt package WASM drift against packed candidate");
  }
  if (
    !Number.isSafeInteger(receipt.package?.files) ||
    receipt.package.files <= 0 ||
    receipt.package.files !== candidate.artifact.entry_count
  ) {
    fail("preparation receipt package file count drift");
  }
  for (const [name, artifact] of Object.entries(receipt.tooling ?? {})) {
    if (name === "git") {
      validateGitIdentity(artifact, "preparation receipt Git identity");
    } else {
      validateMeasurement(artifact, `preparation receipt tooling ${name} identity`);
    }
    const expected = {
      builder: contract.toolchain.qualification_builder,
      git: contract.toolchain.git,
      prepare: contract.toolchain.preparation_script,
    }[name];
    if (
      expected === undefined ||
      (name === "git" ? !sameValue(artifact, expected) : !sameMeasurement(artifact, expected))
    ) {
      fail(`preparation receipt tooling ${name} binding drift`);
    }
  }
  if (!sameValue(Object.keys(receipt.tooling ?? {}).sort(), ["builder", "git", "prepare"])) {
    fail("preparation receipt tooling set drift");
  }
  for (const [name, artifact] of [
    ["package manifest", receipt.package.manifest],
    ["package WASM", receipt.package.wasm],
  ]) {
    assertString(artifact?.path, `preparation receipt ${name} path`);
    approvePath?.(artifact.path, `preparation receipt ${name}`);
    verifyMeasurement(artifact.path, artifact, `preparation receipt ${name}`);
  }
  verifyFinalLineageAncestry(receipt.lineage, contract);
  return {
    measurement: { bytes: receiptRead.bytes.length, sha256: sha256(receiptRead.bytes) },
    value: receipt,
  };
}

function validateSuiteSet(suites) {
  if (!suites || typeof suites !== "object" || Array.isArray(suites)) {
    fail("qualification suite contract is missing");
  }
  const names = Object.keys(suites).sort();
  if (!sameValue(names, ["acgt-regression", "ambiguity-conformance"])) {
    fail("qualification suite set drift");
  }
  if (new Set(names.map(name => suites[name].oracle?.basis)).size !== 1) fail("mixed oracle evidence bases");
  return names.map((name) => ({ ...suites[name], name }));
}

function validateSuiteContract(suite, fixture) {
  if (fixture && suite.oracle?.basis !== undefined) fail("fixtures cannot use a production oracle basis");
  if (suite.kind !== suite.name) fail(`qualification suite kind drift: ${suite.name}`);
  if (
    !suite.comparator ||
    suite.comparator.schema !== "cdr3po.trust4-oracle-comparator/1" ||
    !sameValue(suite.comparator.fields, COMPARATOR_FIELDS) ||
    !sameValue(suite.comparator.numeric_fields, ["v_identity", "j_identity"])
  ) {
    fail(`qualification comparator contract drift: ${suite.name}`);
  }
  const corpus = suite.corpus;
  if (!Number.isSafeInteger(corpus?.records) || corpus.records <= 0) {
    fail(`qualification corpus record count is malformed: ${suite.name}`);
  }
  if (!fixture && suite.name === "acgt-regression" && corpus.records !== 300) {
    fail("qualification ACGT corpus must contain exactly 300 rows");
  }
  if (!fixture && suite.name === "acgt-regression") assertNaturalStrata(corpus.strata);
  if (!fixture && suite.name === "ambiguity-conformance" && corpus.records !== 264) {
    fail("qualification ambiguity corpus must contain exactly 264 rows");
  }
  const expectedAlphabet = suite.kind === "ambiguity-conformance" ? "ACGTRYSWKMBDHVN" : "ACGT";
  if (corpus.alphabet !== expectedAlphabet) {
    fail(`qualification corpus alphabet drift: ${suite.name}`);
  }
  assertString(corpus.id, `${suite.name} corpus ID`);
  assertString(corpus.manifest_path, `${suite.name} corpus manifest path`);
  validateMeasurement(corpus.identity, `${suite.name} corpus identity`);
  if (suite.kind === "acgt-regression") {
    validateMeasurement(corpus.source_manifest, "qualification corpus source-manifest identity");
    if (fixture) {
      validateMeasurement(corpus.selection_implementation, "qualification corpus selection implementation identity");
    }
  } else {
    validateAmbiguityCoverage(corpus.coverage);
    validateReverseResultUnavailability(suite.reverse_result_unavailability, suite);
  }
  assertString(suite.oracle?.aggregate_path, `${suite.name} oracle aggregate path`);
  assertString(suite.oracle?.evidence_path, `${suite.name} oracle evidence path`);
  validateMeasurement(suite.oracle?.contract, `${suite.name} TRUST4 oracle contract identity`);
}

function validateReverseResultUnavailability(value, suite) {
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
    value.searched_result_orientation_class !== "reverse-result"
  ) {
    fail("reverse-result unavailability status drift");
  }
  validateMeasurement(value.cases, "reverse-result unavailability cases identity");
  if (!sameValue(value.environment, { LC_ALL: "C", TZ: "UTC" })) {
    fail("reverse-result unavailability environment drift");
  }
  assertExactKeys(value.oracle, ["commit", "executable", "version"], "reverse-result unavailability oracle");
  validateMeasurement(value.oracle.executable, "reverse-result unavailability executable identity");
  assertExactKeys(value.reference, ["bytes", "id", "sha256"], "reverse-result unavailability reference");
  validateMeasurement(value.reference, "reverse-result unavailability reference identity");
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
    if (search.id !== expectedId || !sameValue(search.arguments, expectedArguments)) {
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
  if (suite.corpus.coverage.result_orientation_classes.includes("reverse-result")) {
    fail("reverse-result unavailability evidence conflicts with qualified coverage");
  }
  return value;
}

function validateAmbiguityCoverage(coverage) {
  if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) {
    fail("ambiguity conformance coverage is missing");
  }
  for (const field of [
    "codes",
    "organism_locus_strata",
    "placement_classes",
    "result_orientation_classes",
    "run_classes",
  ]) {
    if (!Array.isArray(coverage[field]) || coverage[field].length === 0) {
      fail(`ambiguity conformance coverage ${field} is malformed`);
    }
    if (!coverage[field].every((value) => typeof value === "string" && value.length > 0)) {
      fail(`ambiguity conformance coverage ${field} has malformed values`);
    }
    if (new Set(coverage[field]).size !== coverage[field].length) {
      fail(`ambiguity conformance coverage ${field} has duplicates`);
    }
  }
  if (!Number.isSafeInteger(coverage.groups) || coverage.groups <= 0) {
    fail("ambiguity conformance coverage group count is malformed");
  }
  if (!sameValue(coverage.codes, AMBIGUITY_CODES)) {
    fail("ambiguity conformance code coverage drift");
  }
  if (
    !sameValue(
      [...coverage.result_orientation_classes].sort(),
      [...AMBIGUITY_RESULT_ORIENTATION_CLASSES].sort(),
    )
  ) {
    fail("ambiguity conformance result-orientation coverage drift");
  }
  if (
    !sameValue(
      [...coverage.organism_locus_strata].sort(),
      [...AMBIGUITY_ORGANISM_LOCUS_STRATA].sort(),
    )
  ) {
    fail("ambiguity conformance organism/locus coverage drift");
  }
  if (!sameValue([...coverage.run_classes].sort(), [...AMBIGUITY_RUN_CLASSES].sort())) {
    fail("ambiguity conformance control coverage drift");
  }
  if (!sameValue(coverage.placement_classes, AMBIGUITY_REQUIRED_PLACEMENT_CLASSES)) {
    fail("ambiguity conformance required placement coverage drift");
  }
}

function validateSourceReconciliation(reconciliation, source) {
  if (!reconciliation || typeof reconciliation !== "object" || Array.isArray(reconciliation)) {
    fail("qualification source reconciliation is missing");
  }
  if (
    reconciliation.passed !== true ||
    reconciliation.candidate_source_ancestor !== true ||
    reconciliation.candidate_source?.commit !== source.commit ||
    reconciliation.candidate_source?.tree !== source.tree ||
    !Array.isArray(reconciliation.qualification_relevant_drift) ||
    reconciliation.qualification_relevant_drift.length !== 0 ||
    !Array.isArray(reconciliation.package_source_checks) ||
    !reconciliation.package_source_checks.every((entry) => entry?.passed === true) ||
    !Array.isArray(reconciliation.metadata_checks) ||
    !reconciliation.metadata_checks.every((entry) => entry?.passed === true) ||
    !Array.isArray(reconciliation.unexpected_integration_changes) ||
    reconciliation.unexpected_integration_changes.length !== 0
  ) {
    fail("qualification source reconciliation drift");
  }
  for (const field of ["commit", "tree"]) {
    assertString(reconciliation.integration_base?.[field], `qualification integration base ${field}`);
  }
  if (
    !Array.isArray(reconciliation.integration_changes) ||
    !Array.isArray(reconciliation.packaging_metadata_only)
  ) {
    fail("qualification integration change inventory is malformed");
  }
  assertString(reconciliation.repository_root, "qualification reconciliation repository root");
}

function verifyCurrentSourceReconciliation(reconciliation, source) {
  const repositoryRoot = reconciliation.repository_root;
  assertString(repositoryRoot, "qualification reconciliation repository root");
  if (!path.isAbsolute(repositoryRoot) || !fs.existsSync(repositoryRoot)) {
    fail("qualification reconciliation repository root is unavailable");
  }
  const integrationCommit = runGit(repositoryRoot, [
    "rev-parse",
    `${reconciliation.integration_base.commit}^{commit}`,
  ]);
  const integrationTree = runGit(repositoryRoot, [
    "rev-parse",
    `${reconciliation.integration_base.commit}^{tree}`,
  ]);
  if (
    integrationCommit !== reconciliation.integration_base.commit ||
    integrationTree !== reconciliation.integration_base.tree
  ) {
    fail("qualification integration base identity drift");
  }
  const ancestry = spawnQualificationProcess(
    PINNED_GIT_EXECUTABLE,
    [
      "-C",
      repositoryRoot,
      "merge-base",
      "--is-ancestor",
      source.commit,
      reconciliation.integration_base.commit,
    ],
    { expected: pinnedGit, maxBuffer: 1024 * 1024 },
  );
  if (ancestry.error || ancestry.status !== 0) {
    fail("candidate source ancestry changed after preparation");
  }
  for (const entry of reconciliation.package_source_checks) {
    const candidate = gitBlobMeasurement(repositoryRoot, source.commit, entry.path);
    const integration = gitBlobMeasurement(
      repositoryRoot,
      reconciliation.integration_base.commit,
      entry.path,
    );
    if (!sameValue(candidate, entry.candidate) || !sameValue(integration, entry.integration)) {
      fail(`qualification package-source reconciliation drift: ${entry.path}`);
    }
  }
}

function currentGitIdentity(expected) {
  if (!path.isAbsolute(PINNED_GIT_EXECUTABLE) || !fs.existsSync(PINNED_GIT_EXECUTABLE)) {
    fail(`pinned Git executable is missing: ${PINNED_GIT_EXECUTABLE}`);
  }
  const identity = executableIdentity(PINNED_GIT_EXECUTABLE);
  if (expected.path !== identity.path || !sameMeasurement(expected, identity)) fail("qualification Git executable identity drift");
  const version = runGitVersion(identity);
  return Object.freeze({ ...identity, version });
}

function validateGitIdentity(identity, label) {
  assertExactKeys(identity, ["bytes", "path", "sha256", "version"], label);
  validateMeasurement(identity, label);
  if (!path.isAbsolute(identity.path)) fail(`${label} path must be absolute`);
  if (!/^git version \d+(?:\.\d+)+(?:[.-][0-9A-Za-z]+)*$/.test(identity.version)) {
    fail(`${label} version is malformed`);
  }
}

function verifyCurrentGitIdentity(expected) {
  validateGitIdentity(expected, "qualification Git identity");
  const actual = currentGitIdentity(expected);
  if (!sameValue(actual, expected)) fail("qualification Git executable identity drift");
  return actual;
}

function runGitVersion(executable) {
  const result = runQualificationProcess(executable.path, ["--version"], { expected: executable, label: "Git version" });
  return decodeUtf8(result.stdout, "Git version output").trim();
}

function runGit(repositoryRoot, args) {
  const result = spawnQualificationProcess(PINNED_GIT_EXECUTABLE, ["-C", repositoryRoot, ...args], {
    expected: pinnedGit,
    maxBuffer: CHILD_OUTPUT_MAX_BYTES,
  });
  if (result.error) fail(`git source reconciliation failed: ${result.error.code ?? "could not be started"}`);
  if (result.signal) fail(`git source reconciliation was terminated by ${result.signal}`);
  if (result.status !== 0) fail(`git source reconciliation exited ${result.status}`);
  if (result.stderr?.length > 0) fail("git source reconciliation emitted stderr");
  return decodeUtf8(Buffer.from(result.stdout ?? []), "git source reconciliation output").trim();
}

function gitBlobMeasurement(repositoryRoot, commit, relative) {
  const { stdout: bytes } = runQualificationProcess(PINNED_GIT_EXECUTABLE, ["-C", repositoryRoot, "show", `${commit}:${relative}`], {
    expected: pinnedGit, maxBuffer: CHILD_OUTPUT_MAX_BYTES, label: "git package-source reconciliation",
  });
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function validateReferenceContract(references, profiles, policy) {
  assertExactKeys(references, ["manifest", "packs"], "qualification reference contract");
  validateMeasurement(references.manifest, "qualification reference manifest identity");
  assertExactKeys(references.packs, ["human", "mouse"], "qualification reference packs");
  for (const organism of ["human", "mouse"]) {
    const pack = references.packs[organism];
    assertExactKeys(pack, ["compressed", "id", "raw"], `${organism} reference identity`);
    assertString(pack.id, `${organism} reference pack ID`);
    validateMeasurement(pack.compressed, `${organism} compressed reference identity`);
    validateMeasurement(pack.raw, `${organism} raw reference identity`);
    if (!Number.isSafeInteger(pack.raw.records) || pack.raw.records <= 0) {
      fail(`${organism} raw reference record count is malformed`);
    }
    if (pack.id !== profiles?.[organism]?.pack_id) {
      fail(`${organism} reference pack identity drift`);
    }
    if (pack.raw.sha256 !== profiles?.[organism]?.raw_sha256) {
      fail(`${organism} reference identity drift`);
    }
  }
  if (policy.publication_status !== "APPROVED_FOR_PUBLIC_NPM") {
    fail("qualification reference contract does not preserve the Publication Gate");
  }
}

function validateToolchainContract(toolchain, fixture) {
  if (!toolchain || typeof toolchain !== "object" || Array.isArray(toolchain)) {
    fail("qualification toolchain contract is missing");
  }
  for (const name of ["bun", "cargo", "chrome", "node", "npm", "pixi", "rustc", "wasmTools"]) {
    assertString(toolchain[name], `qualification toolchain ${name}`);
  }
  validateGitIdentity(toolchain.git, "qualification Git identity");
  if (!fixture || toolchain.tar !== undefined) {
    assertExactKeys(toolchain.tar, ["bytes", "path", "sha256"], "qualification tar identity");
    validateMeasurement(toolchain.tar, "qualification tar identity");
    if (!path.isAbsolute(toolchain.tar.path)) fail("qualification tar identity path must be absolute");
  }
}

function validateRuntimeLibrariesContract(libraries, fixture) {
  if (libraries === undefined) {
    if (!fixture) fail("qualification runtime_libraries contract is missing");
    return;
  }
  if (!Array.isArray(libraries)) {
    fail("qualification runtime_libraries contract must be an array");
  }
  const seen = new Set();
  for (const entry of libraries) {
    assertExactKeys(entry, ["bytes", "name", "path", "sha256"], "qualification runtime library");
    if (
      typeof entry.name !== "string" ||
      entry.name !== path.basename(entry.name) ||
      !/^lib.*\.so(?:\.|$)/u.test(entry.name)
    ) {
      fail(`qualification runtime library name is malformed: ${entry.name}`);
    }
    if (seen.has(entry.name)) {
      fail(`qualification runtime_libraries contains duplicate library: ${entry.name}`);
    }
    seen.add(entry.name);
    if (typeof entry.path !== "string" || !path.isAbsolute(entry.path) || path.normalize(entry.path) !== entry.path) {
      fail(`qualification runtime library path is malformed: ${entry.name}`);
    }
    validateMeasurement(entry, `qualification runtime library ${entry.name}`);
  }
}

function verifyRuntimeLibraries(contract) {
  if (contract.runtime_libraries === undefined) return [];
  for (const entry of contract.runtime_libraries) {
    verifyMeasurement(entry.path, entry, `qualification runtime library ${entry.name}`);
  }
  if (contract.fixture !== true) {
    const nodePath = contract.toolchain_exact?.node?.path;
    assertString(nodePath, "qualification exact Node path");
    const libDir = path.join(path.dirname(path.dirname(nodePath)), "lib");
    const discovered = measureRuntimeLibraries([nodePath], libDir, "qualification Node runtime");
    if (!sameValue(discovered, contract.runtime_libraries)) {
      fail("qualification runtime_libraries do not match live Node runtime libraries");
    }
  }
  return contract.runtime_libraries;
}

function validateRuntimeContract(runtime) {
  assertExactKeys(
    runtime,
    [
      "algorithm",
      "cdr3po_version",
      "query_preparation_policy",
      "runtime_limit_policy",
      "trust4_baseline",
    ],
    "qualification runtime contract",
  );
  assertExactKeys(
    runtime.algorithm,
    ["id", "source_baseline_commit", "source_baseline_version"],
    "qualification algorithm contract",
  );
  assertExactKeys(
    runtime.trust4_baseline,
    ["commit", "version"],
    "qualification TRUST4 baseline contract",
  );
  for (const [field, value] of Object.entries({
    cdr3po_version: runtime.cdr3po_version,
    query_preparation_policy: runtime.query_preparation_policy,
    runtime_limit_policy: runtime.runtime_limit_policy,
    algorithm_id: runtime.algorithm.id,
    source_baseline_commit: runtime.algorithm.source_baseline_commit,
    source_baseline_version: runtime.algorithm.source_baseline_version,
    trust4_commit: runtime.trust4_baseline.commit,
    trust4_version: runtime.trust4_baseline.version,
  })) {
    assertString(value, `qualification runtime ${field}`);
  }
  if (
    runtime.query_preparation_policy !== QUERY_PREPARATION_POLICY ||
    runtime.runtime_limit_policy !== RUNTIME_LIMIT_POLICY
  ) {
    fail("qualification runtime policy identity drift");
  }
}

function validateProfileContracts(profiles) {
  assertExactKeys(profiles, ["human", "mouse"], "qualification profile contracts");
  for (const organism of ["human", "mouse"]) {
    const profile = profiles[organism];
    assertExactKeys(
      profile,
      ["id", "pack_id", "raw_sha256", "revision"],
      `${organism} qualification profile contract`,
    );
    assertString(profile.id, `${organism} qualification profile ID`);
    assertString(profile.pack_id, `${organism} qualification pack ID`);
    if (!/^[0-9a-f]{64}$/.test(profile.raw_sha256)) {
      fail(`${organism} qualification raw reference SHA-256 is malformed`);
    }
    if (!Number.isSafeInteger(profile.revision) || profile.revision < 1) {
      fail(`${organism} qualification profile revision is malformed`);
    }
  }
}

function matchesImplementation(surface, implementation) {
  if (surface === "rust-library" || surface === "native-cli") return implementation === "native";
  return implementation === "sealed-candidate";
}

function verifySurfaceInputs(contract) {
  return Object.fromEntries(
    SURFACE_NAMES.map((surface) => [
      surface,
      contract.surfaces[surface].inputs.map((input) => ({
        ...verifyMeasurement(
          input.path,
          input,
          `${surface} surface input ${input.role}`,
        ),
        path: input.path,
        role: input.role,
      })),
    ]),
  );
}

function verifyEvidenceModes(contract) {
  const suites = validateSuiteSet(contract.suites);
  for (const suite of suites) {
    if (suite.kind !== "ambiguity-conformance") continue;
    const evidence = readJson(
      path.resolve(suite.oracle.evidence_path),
      "ambiguity TRUST4 oracle evidence",
    ).value;
    const fixtureEvidence =
      evidence.schema === "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1" ||
      evidence.status === "SYNTHETIC_FIXTURE_EVIDENCE";
    if (fixtureEvidence && contract.fixture !== true) {
      fail("synthetic ambiguity oracle evidence requires fixture qualification mode");
    }
    if (
      (evidence.schema === "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1") !==
      (evidence.status === "SYNTHETIC_FIXTURE_EVIDENCE")
    ) {
      fail("ambiguity TRUST4 oracle evidence mode drift");
    }
  }
}

function verifyCandidate(contract, storage) {
  const sealed = contract.fixture !== true;
  const candidate = path.resolve(contract.candidate.tarball_path);
  const receiptPath = path.resolve(contract.candidate.receipt_path);
  const actualPackPath = path.resolve(contract.candidate.actual_pack_path);
  const stageReceiptPath = contract.candidate.stage_receipt_path
    ? path.resolve(contract.candidate.stage_receipt_path)
    : null;
  const { identity: candidateMeasurement, bytes: candidateBytes } = measuredCandidateInput(
    candidate,
    { bytes: contract.candidate.size, sha256: contract.candidate.sha256 },
    "sealed candidate",
    { sealed, limit: MAX_CANDIDATE_TAR_BYTES },
  );
  const { identity: receiptMeasurement, bytes: receiptBytes } = measuredCandidateInput(
    receiptPath,
    contract.candidate.receipt,
    "candidate qualification receipt",
    { sealed },
  );
  const receipt = readJson(receiptPath, "candidate qualification receipt", receiptBytes).value;
  if (receipt.schema !== "cdr3po.candidate-receipt/1") {
    fail("candidate receipt schema drift");
  }
  if (
    receipt.artifact?.sha256 !== candidateMeasurement.sha256 ||
    receipt.artifact?.size !== candidateMeasurement.bytes
  ) {
    fail("candidate receipt artifact identity drift");
  }
  if (
    receipt.source?.commit !== contract.source.commit ||
    receipt.source?.tree !== contract.source.tree ||
    path.resolve(receipt.source?.repository ?? "") !== path.resolve(contract.source.repository) ||
    receipt.source?.workingTreeClean !== true ||
    receipt.source?.untrackedFiles !== 0
  ) {
    fail("candidate/source identity mismatch");
  }
  if (
    receipt.policy?.researchOnly !== true ||
    receipt.policy?.publicationStatus !== contract.policy.publication_status ||
    receipt.policy?.useLimitation !== contract.policy.use_limitation
  ) {
    fail("candidate receipt policy drift");
  }
  for (const name of ["bun", "cargo", "chrome", "node", "npm", "pixi", "rustc", "wasmTools"]) {
    if (receipt.toolchain?.[name] !== contract.toolchain[name]) {
      fail(`candidate toolchain identity drift: ${name}`);
    }
  }
  const declaredStagePath = stageReceiptPath ??
    (typeof receipt.staging?.receipt === "string" && receipt.staging.receipt.length > 0
      ? path.resolve(receipt.staging.receipt)
      : null);
  if (declaredStagePath === null) fail("candidate stage receipt path is missing");
  if (
    typeof receipt.staging?.receipt !== "string" ||
    receipt.staging.receipt.length === 0 ||
    path.resolve(receipt.staging.receipt) !== declaredStagePath
  ) {
    fail("candidate receipt stage path drift");
  }
  const { identity: stageMeasurement, bytes: stageBytes } = measuredCandidateInput(
    declaredStagePath,
    contract.candidate.stage_receipt,
    "candidate stage receipt",
    { sealed },
  );
  if (receipt.staging?.receiptSha256 !== stageMeasurement.sha256) {
    fail("candidate receipt stage identity drift");
  }
  const stageReceipt = readJson(declaredStagePath, "candidate stage receipt", stageBytes).value;
  if (storage) {
    assert.deepEqual(receipt.workspace, storage, "candidate workspace binding drift");
    assert.deepEqual(stageReceipt.workspace, storage, "stage workspace binding drift");
  }
  if (
    stageReceipt.source?.commit !== contract.source.commit ||
    stageReceipt.source?.tree !== contract.source.tree ||
    path.resolve(stageReceipt.source?.repository ?? "") !== path.resolve(contract.source.repository) ||
    stageReceipt.source?.workingTreeClean !== true ||
    stageReceipt.source?.untrackedFiles !== 0
  ) {
    fail("candidate stage/source provenance drift");
  }
  if (
    receipt.artifact?.package !== SDK_PACKAGE ||
    receipt.artifact?.package !== stageReceipt.package?.name ||
    receipt.artifact?.version !== stageReceipt.package?.version ||
    receipt.artifact?.version !== contract.runtime.cdr3po_version
  ) {
    fail("candidate package identity drift");
  }

  const artifactIdentity = {
    bytes: candidateBytes.length,
    integrity: integritySha512(candidateBytes),
    sha1: digest(candidateBytes, "sha1"),
    sha256: candidateMeasurement.sha256,
    sha512: digest(candidateBytes, "sha512"),
  };
  for (const field of ["integrity", "sha1", "sha256", "sha512"]) {
    if (receipt.artifact?.[field] !== artifactIdentity[field]) {
      fail(`candidate ${field} identity drift`);
    }
  }
  if (
    receipt.artifact?.successfulRealPackInvocations !== 1 ||
    receipt.pack?.successfulRealPackInvocations !== 1
  ) {
    fail("candidate receipt must attest exactly one successful real npm pack invocation");
  }
  const packClaim = sealed ? verifySealedPackClaim(receipt, stageReceipt, {
    approvePath(file) { assertWorkspacePaths(storage, { "candidate pack claim marker": file }); },
  }) : contractFixturePackClaim(receipt);
  if (sealed && !sameValue(receipt.toolchainExact, contract.toolchain_exact)) {
    fail("qualification contract exact toolchain differs from the sealed receipt");
  }
  if (contract.candidate.pack_claim !== undefined && !sameValue(packClaim, contract.candidate.pack_claim)) {
    fail("candidate pack claim contract binding drift");
  }
  const { identity: actualPackMeasurement, bytes: actualPackBytes } = measuredCandidateInput(
    actualPackPath,
    contract.candidate.actual_pack,
    "raw actual npm pack JSON",
    { sealed },
  );
  if (
    path.resolve(receipt.pack?.actualPackJson ?? "") !== actualPackPath ||
    receipt.pack?.actualPackJsonSha256 !== actualPackMeasurement.sha256
  ) {
    fail("candidate receipt raw actual npm pack binding drift");
  }
  if (sealed) verifyPackProcessOutput(receipt, actualPackBytes);
  const actualPack = parseActualPackOutput(actualPackBytes);
  if (!Array.isArray(actualPack) || actualPack.length !== 1) {
    fail("raw actual npm pack JSON must contain exactly one package record");
  }
  const packRecord = actualPack[0];
  if (
    !packRecord ||
    typeof packRecord !== "object" ||
    Array.isArray(packRecord) ||
    !Array.isArray(packRecord.files) ||
    packRecord.files.length !== packRecord.entryCount ||
    packRecord.name !== receipt.artifact.package ||
    packRecord.version !== receipt.artifact.version ||
    packRecord.filename !== path.basename(candidate) ||
    packRecord.size !== candidateMeasurement.bytes ||
    packRecord.unpackedSize !== receipt.artifact.unpackedSize ||
    packRecord.entryCount !== receipt.artifact.entryCount ||
    packRecord.shasum !== artifactIdentity.sha1 ||
    packRecord.integrity !== artifactIdentity.integrity
  ) {
    fail("raw actual npm pack identity drift");
  }

  const inventory = verifyPackedInventory(candidateBytes, stageReceipt, receipt);
  if (sealed) verifyApprovedPackedWasm(receipt, inventory.wasm);
  if (!sameValue(inventory.manifest, contract.references.manifest)) {
    fail("candidate reference manifest identity drift");
  }
  return {
    artifact: {
      ...artifactIdentity,
      entry_count: receipt.artifact?.entryCount,
      unpacked_size: receipt.artifact?.unpackedSize,
      package: receipt.artifact?.package,
      version: receipt.artifact?.version,
    },
    inventory,
    pack_claim: packClaim,
    receipt: receiptMeasurement,
    actual_pack: actualPackMeasurement,
    policy: {
      publication_status: receipt.policy.publicationStatus,
      research_only: receipt.policy.researchOnly,
      use_limitation: receipt.policy.useLimitation,
    },
    source: {
      commit: receipt.source.commit,
      repository: receipt.source.repository,
      tree: receipt.source.tree,
      untracked_files: receipt.source.untrackedFiles,
      working_tree_clean: receipt.source.workingTreeClean,
    },
    stage_receipt: stageMeasurement,
  };
}

function contractFixturePackClaim(receipt) {
  return {
    marker: {
      bytes: Number.isSafeInteger(receipt.pack?.claim?.markerBytes) ? receipt.pack.claim.markerBytes : 0,
      path: receipt.pack?.claim?.markerPath ?? "fixture-candidate-pack-claim",
      sha256: receipt.pack?.claim?.markerSha256 ?? "0".repeat(64),
    },
    path: receipt.pack?.claim?.path ?? "fixture-candidate-pack-claim",
    schema: "cdr3po.candidate-pack-claim/1",
    stage_identity: receipt.pack?.claim?.stageIdentity ?? "0".repeat(64),
    verified: true,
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
  const expectedFiles = new Map();
  for (const entry of stageReceipt.files) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !isSafeRelativeStagePath(entry.path) ||
      expectedFiles.has(entry.path)
    ) {
      fail("candidate stage receipt files are malformed or duplicated");
    }
    expectedFiles.set(entry.path, entry);
  }
  if (
    expectedFiles.size !== stagePaths.length ||
    !stagePaths.every((relative) => expectedFiles.has(relative))
  ) {
    fail("candidate stage receipt file inventory does not match its paths");
  }
  return expectedFiles;
}

function verifyPackedInventory(candidateBytes, stageReceipt, receipt) {
  const expectedFiles = indexStageReceiptFiles(stageReceipt);
  const expectedPaths = stageReceipt.paths;
  const entries = readCandidateTarFiles(candidateBytes, { allowedPaths: expectedPaths });
  const actualPaths = [...entries.keys()].sort();
  if (!sameValue(actualPaths, [...expectedPaths].sort())) {
    fail("candidate packed path inventory drift");
  }
  for (const packedPath of expectedPaths) {
    const expected = expectedFiles.get(packedPath);
    if (!expected) fail(`candidate stage receipt lacks digest for packed path: ${packedPath}`);
    const { bytes } = entries.get(packedPath);
    const actual = { bytes: bytes.length, sha256: sha256(bytes) };
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
      fail(`candidate packed-file identity drift: ${packedPath}`);
    }
  }
  if (entries.size !== receipt.artifact.entryCount) fail("candidate tar entry-count drift");
  const packageJsonEntry = entries.get("package.json");
  if (!packageJsonEntry) fail("candidate is missing package.json");
  const packageJson = JSON.parse(
    decodeUtf8(packageJsonEntry.bytes, "candidate package.json"),
  );
  if (
    packageJson.name !== stageReceipt.package.name ||
    packageJson.version !== stageReceipt.package.version ||
    packageJson.cdr3po?.researchOnly !== true ||
    packageJson.cdr3po?.publicationStatus !== stageReceipt.package.publicationStatus
  ) {
    fail("candidate package metadata drift");
  }
  const manifest = entries.get("references/manifest.json")?.bytes;
  const wasm = entries.get("npm/dist/cdr3po.wasm")?.bytes;
  if (!manifest || !wasm) fail("candidate is missing manifest or WASM bytes");
  return {
    files: entries.size,
    manifest: { bytes: manifest.length, sha256: sha256(manifest) },
    paths: actualPaths,
    wasm: { bytes: wasm.length, sha256: sha256(wasm) },
  };
}

function loadCorpus(contract, suite) {
  const manifestPath = path.resolve(suite.corpus.manifest_path);
  const { identity: manifestMeasurement, bytes: manifestBytes } = verifiedSuiteInput(
    manifestPath,
    suite.corpus.manifest,
    `${suite.name} corpus manifest`,
  );
  const manifest = readJson(manifestPath, `${suite.name} corpus manifest`, manifestBytes).value;
  const ambiguitySuite = suite.kind === "ambiguity-conformance";
  if (manifest.schema !== (ambiguitySuite
    ? "cdr3po.ambiguity-conformance-corpus/1"
    : "cdr3po.qualification-corpus/1")) {
    fail(`${suite.name} corpus schema drift`);
  }
  if (
    manifest.corpus_id !== suite.corpus.id ||
    manifest.summary?.records !== suite.corpus.records ||
    !Array.isArray(manifest.rows) ||
    manifest.rows.length !== suite.corpus.records
  ) {
    fail(`${suite.name} corpus contract drift`);
  }
  if (ambiguitySuite) {
    if (!sameValue(manifest.coverage, suite.corpus.coverage)) {
      fail("ambiguity conformance coverage identity drift");
    }
  } else {
    if (!sameValue(manifest.summary?.strata, suite.corpus.strata)) {
      fail("qualification corpus row strata drift");
    }
    if (
      manifest.selection?.source_manifest_sha256 !== suite.corpus.source_manifest.sha256 ||
      manifest.selection?.implementation?.sha256 !== suite.corpus.selection_implementation.sha256
    ) {
      fail("qualification corpus selection identity drift");
    }
  }
  if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
    fail("qualification corpus FASTA inventory is malformed");
  }
  if (contract.fixture !== true && !sameValue(manifest.files, suite.corpus.files)) {
    fail(`${suite.name} frozen corpus FASTA inventory drift`);
  }
  const corpusRoot = path.dirname(manifestPath);
  const files = Object.fromEntries(
    Object.entries(manifest.files).map(([name, expected]) => {
      if (name !== path.basename(name) || !name.endsWith(".fa")) {
        fail(`${suite.name} corpus FASTA path is malformed: ${name}`);
      }
      const file = path.join(corpusRoot, name);
      return [
        name,
        {
          ...expected,
          path: file,
        },
      ];
    }),
  );
  const seen = new Set();
  const strata = {};
  const expectedFastas = new Map();
  const ambiguityGroups = new Map();
  const ambiguityCodes = new Set();
  const ambiguityOrganismLocusStrata = new Set();
  const ambiguityPlacements = new Set();
  const ambiguityResultOrientations = new Set();
  const ambiguityRunClasses = new Set();
  const ambiguityCodePlacements = new Set();
  for (const row of manifest.rows) {
    assertExactKeys(row, ambiguitySuite
      ? ["case", "id", "locus", "organism", "sequence", "sequence_digest"]
      : contract.fixture
        ? ["id", "locus", "organism", "sequence", "sequence_digest"]
        : PRODUCTION_CORPUS_ROW_FIELDS,
    `corpus row ${row?.id ?? "<unknown>"}`);
    for (const field of ["id", "locus", "organism", "sequence", "sequence_digest"]) {
      assertString(row[field], `corpus row ${field}`);
    }
    if (seen.has(row.id)) fail(`qualification corpus contains duplicate row ID: ${row.id}`);
    seen.add(row.id);
    if (sha256(row.sequence) !== row.sequence_digest) {
      fail(`qualification corpus sequence digest drift: ${row.id}`);
    }
    if (!(ambiguitySuite ? /^[ACGTRYSWKMBDHVN]+$/ : /^[ACGT]+$/).test(row.sequence)) {
      fail(`${suite.name} corpus sequence alphabet drift: ${row.id}`);
    }
    if (ambiguitySuite) {
      validateAmbiguityCase(row.case, row.id);
      validateAmbiguityRowBindings(row);
      const group = ambiguityGroups.get(row.case.group_id) ?? {
        code: row.case.code,
        explicit_n_sha256: row.case.explicit_n_sha256,
        mutation_index_zero_based: row.case.mutation_index_zero_based,
        placement_class: row.case.placement_class,
        raw_input_sha256: row.case.raw_input_sha256,
        result_orientation_class: row.case.result_orientation_class,
        run_classes: new Set(),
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
        group.run_classes.has(row.case.run_class)
      ) {
        fail(`ambiguity conformance group identity drift: ${row.case.group_id}`);
      }
      group.run_classes.add(row.case.run_class);
      ambiguityGroups.set(row.case.group_id, group);
      ambiguityCodes.add(row.case.code);
      ambiguityOrganismLocusStrata.add(`${row.organism}-${row.locus}`);
      ambiguityPlacements.add(row.case.placement_class);
      ambiguityResultOrientations.add(row.case.result_orientation_class);
      ambiguityRunClasses.add(row.case.run_class);
      ambiguityCodePlacements.add(`${row.case.code}\t${row.case.placement_class}`);
    }
    const stratum = `${row.organism}-${row.locus}`;
    strata[stratum] = (strata[stratum] ?? 0) + 1;
    const filename = `${row.organism}-${row.locus.toLowerCase()}.fa`;
    if (!Object.hasOwn(manifest.files, filename)) {
      fail(`qualification corpus FASTA inventory lacks ${filename}`);
    }
    expectedFastas.set(
      filename,
      `${expectedFastas.get(filename) ?? ""}>${row.id}\n${row.sequence}\n`,
    );
  }
  if (!ambiguitySuite && !sameValue(strata, suite.corpus.strata)) {
    fail("qualification corpus row strata drift");
  }
  if (!ambiguitySuite && contract.fixture !== true) assertNaturalStrata(strata);
  if (ambiguitySuite) {
    for (const [groupId, group] of ambiguityGroups) {
      if (!sameValue([...group.run_classes].sort(), [...AMBIGUITY_RUN_CLASSES].sort())) {
        fail(`ambiguity conformance group control coverage drift: ${groupId}`);
      }
    }
    for (const code of AMBIGUITY_CODES) {
      for (const placement of AMBIGUITY_REQUIRED_PLACEMENT_CLASSES) {
        if (!ambiguityCodePlacements.has(`${code}\t${placement}`)) {
          fail(`ambiguity conformance lacks required code/placement group: ${code}/${placement}`);
        }
      }
    }
    for (const code of AMBIGUITY_CODES) {
      const probe = ambiguityGroups.get(`ambiguity-v1-existing-probe-${code.toLowerCase()}`);
      if (
        !probe ||
        probe.source_row_id !== "natural-v1-human-igh-001" ||
        probe.mutation_index_zero_based !== 250 ||
        probe.placement_class !== "cdr2"
      ) {
        fail(`ambiguity conformance historical index-250 probe binding drift: ${code}`);
      }
    }
    const observedCoverage = {
      codes: [...ambiguityCodes].sort(
        (left, right) => AMBIGUITY_CODES.indexOf(left) - AMBIGUITY_CODES.indexOf(right),
      ),
      groups: ambiguityGroups.size,
      organism_locus_strata: [...ambiguityOrganismLocusStrata].sort(),
      placement_classes: [...ambiguityPlacements].sort(),
      result_orientation_classes: [...ambiguityResultOrientations].sort(),
      run_classes: [...ambiguityRunClasses].sort(),
    };
    const declaredCoverage = {
      codes: suite.corpus.coverage.codes,
      groups: suite.corpus.coverage.groups,
      organism_locus_strata: [...suite.corpus.coverage.organism_locus_strata].sort(),
      placement_classes: [...suite.corpus.coverage.placement_classes].sort(),
      result_orientation_classes: [...suite.corpus.coverage.result_orientation_classes].sort(),
      run_classes: [...suite.corpus.coverage.run_classes].sort(),
    };
    if (!sameValue(observedCoverage, declaredCoverage)) {
      fail("ambiguity conformance coverage metadata does not match corpus rows");
    }
  }
  if (!sameValue([...expectedFastas.keys()].sort(), Object.keys(manifest.files).sort())) {
    fail("qualification corpus FASTA inventory does not match manifest row strata");
  }
  for (const [filename, expected] of expectedFastas) {
    const { bytes: actual } = verifiedSuiteInput(files[filename].path, files[filename], `${suite.name} corpus FASTA ${filename}`);
    if (!actual.equals(Buffer.from(expected))) {
      fail(`qualification corpus FASTA ${filename} does not exactly reproduce manifest rows`);
    }
  }
  return { files, manifest, manifestMeasurement, rows: manifest.rows };
}

function validateAmbiguityCase(value, id) {
  assertExactKeys(
    value,
    [
      "code",
      "explicit_n_sha256",
      "group_id",
      "mutation_index_zero_based",
      "placement_class",
      "raw_input_sha256",
      "result_orientation_class",
      "run_class",
      "source_base",
      "source_row_id",
      "source_sequence_sha256",
      "unchanged_source_sha256",
    ],
    `ambiguity case ${id}`,
  );
  for (const field of [
    "code",
    "group_id",
    "placement_class",
    "result_orientation_class",
    "run_class",
    "source_base",
    "source_row_id",
  ]) {
    assertString(value[field], `ambiguity case ${id} ${field}`);
  }
  if (!AMBIGUITY_CODES.includes(value.code)) {
    fail(`ambiguity case ${id} code is unsupported`);
  }
  if (!AMBIGUITY_RESULT_ORIENTATION_CLASSES.includes(value.result_orientation_class)) {
    fail(`ambiguity case ${id} result orientation class is unsupported`);
  }
  if (!AMBIGUITY_RUN_CLASSES.includes(value.run_class)) {
    fail(`ambiguity case ${id} run class is unsupported`);
  }
  if (!/^[ACGT]$/.test(value.source_base)) {
    fail(`ambiguity case ${id} source base is malformed`);
  }
  for (const field of [
    "explicit_n_sha256",
    "raw_input_sha256",
    "source_sequence_sha256",
    "unchanged_source_sha256",
  ]) {
    if (!/^[0-9a-f]{64}$/.test(value[field])) {
      fail(`ambiguity case ${id} ${field} is malformed`);
    }
  }
  if (!Number.isSafeInteger(value.mutation_index_zero_based) || value.mutation_index_zero_based < 0) {
    fail(`ambiguity case ${id} mutation index is malformed`);
  }
}

function validateAmbiguityRowBindings(row) {
  const mutationIndex = row.case.mutation_index_zero_based;
  const sequenceBytes = Buffer.from(row.sequence);
  if (mutationIndex >= sequenceBytes.length) {
    fail(`ambiguity case ${row.id} mutation index is outside the query`);
  }
  const expectedDigest = {
    "raw-code": row.case.raw_input_sha256,
    "explicit-n": row.case.explicit_n_sha256,
    "unchanged-source": row.case.unchanged_source_sha256,
  }[row.case.run_class];
  if (row.sequence_digest !== expectedDigest) {
    fail(`ambiguity case ${row.id} run-class digest binding drift`);
  }
  const symbol = row.sequence[mutationIndex];
  if (row.case.run_class === "raw-code" && symbol !== row.case.code) {
    fail(`ambiguity case ${row.id} raw-code placement drift`);
  }
  if (row.case.run_class === "explicit-n" && symbol !== "N") {
    fail(`ambiguity case ${row.id} explicit-N placement drift`);
  }
  if (row.case.run_class === "unchanged-source" && symbol !== row.case.source_base) {
    fail(`ambiguity case ${row.id} unchanged-source placement drift`);
  }
  const orientedSource = `${row.sequence.slice(0, mutationIndex)}${row.case.source_base}${row.sequence.slice(mutationIndex + 1)}`;
  if (sha256(orientedSource) !== row.case.unchanged_source_sha256) {
    fail(`ambiguity case ${row.id} unchanged-source reconstruction drift`);
  }
  if (sha256(orientedSource) !== row.case.source_sequence_sha256) {
    fail(`ambiguity case ${row.id} source-sequence binding drift`);
  }
}

function loadOracle(contract, suite, corpus) {
  const evidencePath = path.resolve(suite.oracle.evidence_path);
  const aggregatePath = path.resolve(suite.oracle.aggregate_path);
  const { identity: evidenceMeasurement, bytes: evidenceBytes } = verifiedSuiteInput(
    evidencePath,
    suite.oracle.evidence,
    `${suite.name} TRUST4 oracle evidence`,
  );
  const { identity: aggregateMeasurement, bytes: aggregateBytes } = verifiedSuiteInput(
    aggregatePath,
    suite.oracle.aggregate,
    `${suite.name} TRUST4 oracle aggregate`,
  );
  const evidence = contract.fixture ? readJson(evidencePath, "TRUST4 oracle evidence", evidenceBytes).value
    : goldenEvidence(suite, evidenceBytes);
  const acceptedSchemas = suite.kind === "ambiguity-conformance"
    ? ["cdr3po.trust4-ambiguity-oracle-evidence/1", "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1"]
    : ["cdr3po.trust4-oracle-evidence/1"];
  const acceptedStatuses = suite.kind === "ambiguity-conformance"
    ? ["DETERMINISTIC_AMBIGUITY_ORACLE_EVIDENCE", "SYNTHETIC_FIXTURE_EVIDENCE"]
    : ["DETERMINISTIC_ORACLE_EVIDENCE"];
  const fixtureEvidence =
    evidence.schema === "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1" ||
    evidence.status === "SYNTHETIC_FIXTURE_EVIDENCE";
  if (fixtureEvidence && contract.fixture !== true) {
    fail("synthetic ambiguity oracle evidence requires fixture qualification mode");
  }
  if (
    suite.kind === "ambiguity-conformance" &&
    (evidence.schema === "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1") !==
      (evidence.status === "SYNTHETIC_FIXTURE_EVIDENCE")
  ) {
    fail("ambiguity TRUST4 oracle evidence mode drift");
  }
  if (
    (contract.fixture && (!acceptedSchemas.includes(evidence.schema) || !acceptedStatuses.includes(evidence.status))) ||
    evidence.totals?.rows !== suite.corpus.records ||
    evidence.totals?.runs < 2 ||
    evidence.totals?.unknown_warnings !== 0 ||
    evidence.determinism?.byte_identical !== true ||
    evidence.determinism?.aggregate_sha256 !== aggregateMeasurement.sha256 ||
    evidence.corpus?.id !== suite.corpus.id ||
    !sameValue(evidence.comparator, suite.comparator)
  ) {
    fail("TRUST4 oracle evidence contract drift");
  }
  if (
    suite.kind === "ambiguity-conformance" &&
    !sameValue(evidence.corpus?.coverage, suite.corpus.coverage)
  ) {
    fail("ambiguity TRUST4 oracle evidence coverage drift");
  }
  if (
    !sameMeasurement(evidence.corpus?.identity, suite.corpus.identity) ||
    !sameMeasurement(evidence.oracle_contract, suite.oracle.contract)
  ) {
    fail("TRUST4 oracle evidence identity drift");
  }
  if (
    !contract.fixture &&
    (!sameValue(evidence.corpus?.manifest, corpus.manifestMeasurement) ||
      !sameValue(evidence.corpus?.files, suite.corpus.files))
  ) {
    fail("TRUST4 oracle corpus identity drift");
  }
  if (
    suite.kind === "ambiguity-conformance" &&
    !sameValue(evidence.reverse_result_unavailability, suite.reverse_result_unavailability)
  ) {
    fail("reverse-result unavailability evidence identity drift");
  }
  if (
    suite.kind === "ambiguity-conformance" &&
    (suite.reverse_result_unavailability.oracle.commit !== evidence.oracle?.commit ||
      suite.reverse_result_unavailability.oracle.version !== evidence.oracle?.version ||
      !sameMeasurement(
        suite.reverse_result_unavailability.oracle.executable,
        evidence.oracle?.executable,
      ))
  ) {
    fail("reverse-result unavailability oracle identity drift");
  }
  if (evidence.limitations?.publication_authorized !== false) {
    fail("TRUST4 oracle evidence does not preserve publication prohibition");
  }
  if (
    evidence.oracle?.commit !== contract.runtime.trust4_baseline.commit ||
    evidence.oracle?.version !== contract.runtime.trust4_baseline.version
  ) {
    fail("TRUST4 oracle baseline identity drift");
  }
  const referenceOrganisms = suite.kind === "ambiguity-conformance"
    ? ["human"]
    : ["human", "mouse"];
  for (const organism of referenceOrganisms) {
    const pack = contract.references.packs[organism];
    const oracleReference = evidence.references?.[pack.id];
    if (
      oracleReference?.bytes !== pack.raw.bytes ||
      oracleReference?.records !== pack.raw.records ||
      oracleReference?.sha256 !== pack.raw.sha256
    ) {
      fail(`${organism} TRUST4 oracle reference identity drift`);
    }
  }
  if (suite.kind === "ambiguity-conformance") {
    const humanPack = contract.references.packs.human;
    if (
      suite.reverse_result_unavailability.reference.id !== humanPack.id ||
      suite.reverse_result_unavailability.reference.bytes !== humanPack.raw.bytes ||
      suite.reverse_result_unavailability.reference.sha256 !== humanPack.raw.sha256
    ) {
      fail("reverse-result unavailability reference identity drift");
    }
  }
  const text = decodeUtf8(aggregateBytes, "TRUST4 oracle aggregate");
  if (!text.endsWith("\n")) fail("TRUST4 oracle aggregate is not LF-terminated");
  const lines = text.slice(0, -1).split("\n");
  if (lines.length !== suite.corpus.records) fail("TRUST4 oracle aggregate row-count drift");
  const rows = lines.map((line, index) => {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      fail(`TRUST4 oracle aggregate row ${index + 1} is malformed`);
    }
    assertExactKeys(row, ["fields", "id", "schema"], `oracle row ${index + 1}`);
    if (
      row.schema !== suite.comparator.schema ||
      row.id !== corpus.rows[index].id ||
      !sameValue(Object.keys(row.fields).sort(), [...COMPARATOR_FIELDS].sort())
    ) {
      fail(`TRUST4 oracle aggregate row contract drift: ${corpus.rows[index].id}`);
    }
    return row;
  });
  return { aggregateMeasurement, evidence, evidenceMeasurement, rows };
}

function verifiedSuiteInput(file, expected, label) {
  return measuredCandidateInput(file, expected, label, { sealed: false, limit: MAX_CANDIDATE_TAR_BYTES });
}

function supplementalSuiteInputs(suite) {
  return [
    ['corpus identity', suite.corpus.identity_path, suite.corpus.identity],
    ['corpus selection implementation', suite.corpus.selection_implementation_path, suite.corpus.selection_implementation],
    ['corpus sources', suite.corpus.source_manifest_path, suite.corpus.source_manifest],
    ['TRUST4 oracle contract', suite.oracle.contract_path, suite.oracle.contract],
  ].filter(([, file]) => file !== undefined);
}

function reattestSuiteInputs(suite, corpus, oracle) {
  const inputs = [
    ...supplementalSuiteInputs(suite),
    ['corpus manifest', suite.corpus.manifest_path, corpus.manifestMeasurement],
    ...Object.entries(corpus.files).map(([name, identity]) => [`corpus FASTA ${name}`, identity.path, identity]),
    ['TRUST4 oracle aggregate', suite.oracle.aggregate_path, oracle.aggregateMeasurement],
    ['TRUST4 oracle evidence', suite.oracle.evidence_path, oracle.evidenceMeasurement],
  ];
  for (const [label, file, identity] of inputs) verifiedSuiteInput(file, identity, `${suite.name} ${label}`);
}

function expandCommand(command, values) {
  return command.map((part) =>
    part.replaceAll("{corpus_manifest}", () => values.corpusManifest)
      .replaceAll("{surface}", () => values.surface)
      .replaceAll("{run}", () => String(values.run)),
  );
}

function runSurfaces(contract, suite, corpus, oracle, stagingRoot) {
  const surfacesRoot = path.join(stagingRoot, "suites", suite.name, "surfaces");
  fs.mkdirSync(surfacesRoot, { recursive: true, mode: 0o700 });
  const surfaceResults = [];
  for (const surface of SURFACE_NAMES) {
    const surfaceRoot = path.join(surfacesRoot, surface);
    fs.mkdirSync(surfaceRoot, { mode: 0o700 });
    const runs = [];
    for (let run = 1; run <= 2; run += 1) {
      runs.push(runSurface(contract, suite, corpus, oracle, surface, run, surfaceRoot));
    }
    compareSurfaceRuns(surface, runs[0], runs[1]);
    surfaceResults.push({ descriptor: contract.surfaces[surface], name: surface, runs });
  }
  compareSurfaces(surfaceResults, corpus.rows);
  return surfaceResults;
}

function confinedRun(contract, suite, surface, argv, traceDirectory, label, nodeExecutions = 1) {
  const { inputs } = contract.surfaces[surface];
  const input = (role) => {
    const found = inputs.find((candidate) => candidate.role === role);
    if (found === undefined) fail(`${surface} is missing measured input ${role}`);
    return found;
  };
  const node = input("node-runtime");
  if (!sameMeasurement(node, contract.toolchain_exact?.node) || node.path !== contract.toolchain_exact.node.path || argv[0] !== node.path) {
    fail("qualification Node identity does not match the approved pack tool");
  }
  const nativeInput = surface === "native-cli" ? input("native-cli")
    : surface === "rust-library" ? input("rust-library-runner") : undefined;
  const native = nativeInput === undefined ? undefined : {
    ...nativeInput,
    executions: surface === "native-cli" ? suite.corpus.records : 1,
  };
  if (native !== undefined && argv[argv.indexOf("--binary") + 1] !== native.path) {
    fail(`${surface} executable is not the archived build artifact`);
  }
  const runner = nodeExecutions === 1 ? input("surface-runner") : input("adapter-mutation-runner");
  if (argv[1] !== runner.path) fail(`${surface} runner does not match the archived source`);
  const readInputs = inputs.filter(({ role }) =>
    role.startsWith("installed:") || [
      "adapter-mutation-definitions", "adapter-mutation-injection", "adapter-mutation-reference",
      "adapter-mutation-runner", "candidate-stage-receipt", "controlled-files-helper",
      "node-worker-host", "subprocess-helper", "surface-runner",
    ].includes(role));
  readInputs.push({ path: suite.corpus.manifest_path, ...suite.corpus.manifest });
  fs.mkdirSync(traceDirectory, { mode: 0o700 });
  const result = runConfinedQualification({
    node, native, nodeExecutions, args: argv.slice(1), inputs: readInputs,
    runtimeLibraries: contract.runtime_libraries,
    tracePrefix: path.join(traceDirectory, "trace"), label,
    maxBuffer: CHILD_OUTPUT_MAX_BYTES, timeout: CHILD_TIMEOUT_MS,
  });
  if (!sameValue(result.runtimeLibraries, contract.runtime_libraries)) {
    fail(`${label} runtime shared libraries drifted from qualification contract`);
  }
  return result;
}

function runAdapterMutationMatrix(contract, suite, stagingRoot) {
  if (contract.fixture === true) {
    const cases = contract.adapter_mutation_matrix.cases;
    const totalExecutions = cases * 2;
    const fixtureEvidence = {
      cases,
      executions: [],
      passed: true,
      schema: "cdr3po.adapter-mutation-matrix-fixture/1",
      surfaces: {
        "direct-annotator": {
          executions: cases,
          independent_processes: true,
          rejections: cases,
          survivors: 0,
        },
        "worker-annotator": {
          executions: cases,
          independent_processes: true,
          rejections: cases,
          survivors: 0,
        },
      },
      survivors: 0,
      total_executions: totalExecutions,
    };
    const outputFile = path.join(stagingRoot, "adapter-mutation-matrix.json");
    writeCanonicalJson(outputFile, fixtureEvidence);
    return {
      cases,
      evidence: measurement(outputFile),
      passed: true,
      surfaces: fixtureEvidence.surfaces,
      survivors: 0,
      total_executions: totalExecutions,
    };
  }
  const direct = contract.surfaces["direct-annotator"];
  const input = (role) => {
    const value = direct.inputs.find((candidate) => candidate.role === role);
    if (value === undefined) fail(`adapter mutation input is missing: ${role}`);
    return value.path;
  };
  const runner = input("adapter-mutation-runner");
  const surfaceRunner = input("surface-runner");
  const mutationReference = input("adapter-mutation-reference");
  const packageRoot = path.dirname(input("installed:package.json"));
  const stageReceipt = input("candidate-stage-receipt");
  const argv = [
    input("node-runtime"),
    runner,
    "--corpus-manifest",
    path.resolve(suite.corpus.manifest_path),
    "--mutation-reference",
    mutationReference,
    "--package-root",
    packageRoot,
    "--stage-receipt",
    stageReceipt,
    "--surface-runner",
    surfaceRunner,
  ];
  const result = confinedRun(contract, suite, "direct-annotator", argv,
    path.join(stagingRoot, "mutation-traces"), "sealed adapter mutation matrix", 1 + 2 * contract.adapter_mutation_matrix.cases);
  let output;
  try {
    output = JSON.parse(decodeUtf8(result.stdout, "sealed adapter mutation matrix output"));
  } catch {
    fail("sealed adapter mutation matrix output is malformed JSON");
  }
  assertExactKeys(
    output,
    ["cases", "executions", "passed", "schema", "surfaces", "survivors", "total_executions"],
    "sealed adapter mutation matrix",
  );
  if (
    output.schema !== "cdr3po.adapter-mutation-matrix/1" ||
    output.passed !== true ||
    !Number.isSafeInteger(output.cases) ||
    output.cases !== contract.adapter_mutation_matrix.cases ||
    output.total_executions !== output.cases * 2 ||
    output.survivors !== 0 ||
    !Array.isArray(output.executions) ||
    output.executions.length !== output.total_executions
  ) {
    fail("sealed adapter mutation matrix did not reject every mutant");
  }
  assertExactKeys(
    output.surfaces,
    ["direct-annotator", "worker-annotator"],
    "sealed adapter mutation matrix surfaces",
  );
  for (const surface of ["direct-annotator", "worker-annotator"]) {
    const summary = output.surfaces[surface];
    assertExactKeys(
      summary,
      ["executions", "independent_processes", "rejections", "survivors"],
      `sealed adapter mutation matrix ${surface}`,
    );
    if (
      summary.executions !== output.cases ||
      summary.independent_processes !== true ||
      summary.rejections !== output.cases ||
      summary.survivors !== 0
    ) {
      fail(`sealed adapter mutation matrix ${surface} execution drift`);
    }
  }
  const outputFile = path.join(stagingRoot, "adapter-mutation-matrix.json");
  writeCanonicalJson(outputFile, output);
  return {
    confinement: result.audit,
    invocation: result.invocation,
    cases: output.cases,
    evidence: measurement(outputFile),
    passed: true,
    runtime_libraries: result.runtimeLibraries,
    surfaces: output.surfaces,
    survivors: 0,
    total_executions: output.total_executions,
  };
}

function runSurface(contract, suite, corpus, oracle, surface, runNumber, surfaceRoot) {
  const command = expandCommand(contract.surfaces[surface].command, {
    corpusManifest: path.resolve(suite.corpus.manifest_path),
    run: runNumber,
    surface,
  });
  const label = `${surface} run ${runNumber}`;
  const fixtureInvocation = { argv: command, cwd: path.dirname(command[0]), environment: QUALIFICATION_PROCESS_ENVIRONMENT };
  const result = contract.fixture === true
    ? runQualificationProcess(command[0], command.slice(1), {
      cwd: fixtureInvocation.cwd, label, maxBuffer: CHILD_OUTPUT_MAX_BYTES, timeout: CHILD_TIMEOUT_MS,
    })
    : confinedRun(contract, suite, surface, command, path.join(surfaceRoot, `run-${runNumber}-traces`), label);
  const stdout = result.stdout;
  const text = decodeUtf8(stdout, `${surface} run ${runNumber} output`);
  let output;
  try {
    output = JSON.parse(text);
  } catch {
    fail(`${surface} run ${runNumber} output is malformed JSON`);
  }
  validateSurfaceOutput(output, surface, corpus, oracle, contract, suite);
  const runFile = path.join(surfaceRoot, `run-${runNumber}.json`);
  const canonicalOutput = Buffer.from(canonicalJson(output));
  writeControlledFile(runFile, canonicalOutput);
  const records = output.records.map((entry) => entry.record);
  const recordsBytes = Buffer.from(
    `${output.records.map((entry) => JSON.stringify(canonical(entry))).join("\n")}\n`,
  );
  writeControlledFile(path.join(surfaceRoot, `run-${runNumber}.records.jsonl`), recordsBytes);
  return {
    canonicalOutput,
    confinement: result.audit,
    invocation: result.invocation ?? fixtureInvocation,
    lifecycle: output.lifecycle,
    output,
    records,
    recordsMeasurement: { bytes: recordsBytes.length, sha256: sha256(recordsBytes) },
    runMeasurement: { bytes: canonicalOutput.length, sha256: sha256(canonicalOutput) },
    runtimeLibraries: result.runtimeLibraries,
  };
}

function validateSurfaceOutput(output, surface, corpus, oracle, contract, suite) {
  assertExactKeys(
    output,
    ["lifecycle", "records", "schema", "surface", "warnings"],
    `${surface} output`,
  );
  if (output.schema !== "cdr3po.qualification-surface-run/1" || output.surface !== surface) {
    fail(`${surface} output envelope drift`);
  }
  if (!Array.isArray(output.warnings) || output.warnings.length !== 0) {
    fail(`${surface} emitted unknown warnings`);
  }
  validateLifecycle(output.lifecycle, surface);
  if (!Array.isArray(output.records) || output.records.length !== corpus.rows.length) {
    fail(`${surface} output row-count drift`);
  }
  const seen = new Set();
  for (let index = 0; index < corpus.rows.length; index += 1) {
    const entry = output.records[index];
    assertExactKeys(entry, ["id", "record"], `${surface} record ${index + 1}`);
    const corpusRow = corpus.rows[index];
    if (entry.id !== corpusRow.id) fail(`${surface} row identity/order drift: ${corpusRow.id}`);
    if (seen.has(entry.id)) fail(`${surface} contains duplicate row ID: ${entry.id}`);
    seen.add(entry.id);
    validateAnnotationRecord(entry.record, corpusRow, surface, contract);
    const actual = comparatorFields(entry.record, entry.id);
    const expected = oracle.rows[index].fields;
    for (const field of COMPARATOR_FIELDS) {
      if (!sameValue(actual[field], expected[field])) {
        fail(`${suite.name} ${surface} TRUST4 oracle mismatch for ${entry.id} field ${field}`);
      }
    }
  }
}

function validateLifecycle(lifecycle, surface) {
  assertExactKeys(
    lifecycle,
    ["completed", "disposed", "failures", "initialized", "unsettled"],
    `${surface} lifecycle`,
  );
  for (const field of ["completed", "disposed", "initialized"]) {
    assertBoolean(lifecycle[field], `${surface} lifecycle ${field}`);
    if (!lifecycle[field]) fail(`${surface} lifecycle did not ${field}`);
  }
  if (lifecycle.unsettled !== 0) fail(`${surface} lifecycle left unsettled work`);
  if (!Array.isArray(lifecycle.failures) || lifecycle.failures.length !== 0) {
    fail(`${surface} lifecycle reported cleanup failures`);
  }
}

function validateAnnotationRecord(record, row, surface, contract) {
  assertExactKeys(record, ["provenance", "result", "schema"], `${surface} ${row.id} record`);
  if (record.schema !== RECORD_SCHEMA) fail(`${surface} ${row.id} record schema drift`);
  validateResult(record.result, row, surface);
  validateProvenance(record.provenance, row, surface, contract);
}

function validateResult(result, row, surface) {
  assertExactKeys(
    result,
    [
      "airr",
      "cCall",
      "dCall",
      "engine",
      "jCall",
      "junction",
      "queryLength",
      "revComp",
      "vCall",
      "warnings",
    ],
    `${surface} ${row.id} result`,
  );
  if (result.engine !== "trust4-port") fail(`${surface} ${row.id} engine drift`);
  if (result.queryLength !== Buffer.byteLength(row.sequence)) {
    fail(`${surface} ${row.id} query length drift`);
  }
  if (!matchesFlag(result.revComp)) fail(`${surface} ${row.id} revComp is malformed`);
  if (!Array.isArray(result.warnings) || !result.warnings.every((value) => typeof value === "string")) {
    fail(`${surface} ${row.id} warnings are malformed`);
  }
  for (const warning of result.warnings) {
    if (!ALLOWED_RESULT_WARNING_SET.has(warning)) {
      fail(`${surface} ${row.id} emitted unknown result warning: ${warning}`);
    }
  }
  for (const field of ["vCall", "dCall", "jCall", "cCall"]) {
    validateGeneCall(result[field], result.queryLength, `${surface} ${row.id} ${field}`);
  }
  validateJunction(result.junction, result.queryLength, `${surface} ${row.id} junction`);
  validateAirr(result.airr, row, surface);
}

function matchesFlag(value) {
  return value === "T" || value === "F" || value === "";
}

function validateGeneCall(call, queryLength, label) {
  if (call === null) return;
  assertExactKeys(
    call,
    ["id", "queryEnd", "queryStart", "referenceEnd", "referenceStart"],
    label,
  );
  assertString(call.id, `${label} ID`);
  for (const field of ["queryStart", "queryEnd", "referenceStart", "referenceEnd"]) {
    if (!Number.isSafeInteger(call[field]) || call[field] < 1) fail(`${label} ${field} is out of range`);
  }
  if (call.queryStart > call.queryEnd || call.queryEnd > queryLength) {
    fail(`${label} query coordinates are inconsistent`);
  }
  if (call.referenceStart > call.referenceEnd) fail(`${label} reference coordinates are inconsistent`);
}

function validateJunction(junction, queryLength, label) {
  if (junction === null) return;
  assertExactKeys(
    junction,
    ["aminoAcids", "productive", "queryEnd", "queryStart", "sequence"],
    label,
  );
  assertString(junction.sequence, `${label} sequence`, { allowEmpty: true });
  assertString(junction.aminoAcids, `${label} amino acids`, { allowEmpty: true });
  if (![true, false, null].includes(junction.productive)) fail(`${label} productive is malformed`);
  const coordinatesNull = junction.queryStart === null && junction.queryEnd === null;
  const coordinatesPresent =
    Number.isSafeInteger(junction.queryStart) &&
    Number.isSafeInteger(junction.queryEnd) &&
    junction.queryStart >= 1 &&
    junction.queryStart <= junction.queryEnd &&
    junction.queryEnd <= queryLength;
  if (!coordinatesNull && !coordinatesPresent) fail(`${label} coordinates are inconsistent`);
}

function validateAirr(airr, row, surface) {
  const fields = [
    "cCigar",
    "cdr1",
    "cdr2",
    "completeVdj",
    "dCigar",
    "germlineAlignment",
    "jCigar",
    "jIdentity",
    "sequence",
    "sequenceAlignment",
    "vCigar",
    "vIdentity",
  ];
  assertExactKeys(airr, fields, `${surface} ${row.id} AIRR`);
  for (const field of fields) assertString(airr[field], `${surface} ${row.id} AIRR ${field}`, { allowEmpty: true });
  if (airr.sequence !== row.sequence) fail(`${surface} ${row.id} AIRR sequence drift`);
  if (!matchesFlag(airr.completeVdj)) fail(`${surface} ${row.id} completeVdj is malformed`);
  for (const field of ["vIdentity", "jIdentity"]) {
    if (airr[field] !== "") canonicalDecimal(airr[field], field, row.id);
  }
}

function validateProvenance(provenance, row, surface, contract) {
  assertExactKeys(
    provenance,
    [
      "algorithm",
      "cdr3poVersion",
      "compatibilityProfile",
      ...QUERY_FIELDS,
      "queryPreparationPolicy",
      "reference",
      "runtimeLimitPolicy",
      "schema",
      "trust4Baseline",
    ],
    `${surface} ${row.id} provenance`,
  );
  if (provenance.schema !== PROVENANCE_SCHEMA) {
    fail(`${surface} ${row.id} provenance schema drift`);
  }
  for (const field of ["cdr3poVersion", "queryPreparationPolicy", "runtimeLimitPolicy"]) {
    assertString(provenance[field], `${surface} ${row.id} provenance ${field}`);
  }
  if (provenance.cdr3poVersion !== contract.runtime.cdr3po_version) {
    fail(`${surface} ${row.id} cdr3po version provenance drift`);
  }
  if (provenance.queryPreparationPolicy !== contract.runtime.query_preparation_policy) {
    fail(`${surface} ${row.id} query-preparation provenance drift`);
  }
  if (provenance.runtimeLimitPolicy !== contract.runtime.runtime_limit_policy) {
    fail(`${surface} ${row.id} runtime-limit provenance drift`);
  }
  assertExactKeys(
    provenance.algorithm,
    ["id", "sourceBaselineCommit", "sourceBaselineVersion"],
    `${surface} ${row.id} algorithm provenance`,
  );
  for (const value of Object.values(provenance.algorithm)) {
    assertString(value, `${surface} ${row.id} algorithm provenance value`);
  }
  if (
    provenance.algorithm.id !== contract.runtime.algorithm.id ||
    provenance.algorithm.sourceBaselineCommit !==
      contract.runtime.algorithm.source_baseline_commit ||
    provenance.algorithm.sourceBaselineVersion !==
      contract.runtime.algorithm.source_baseline_version
  ) {
    fail(`${surface} ${row.id} algorithm provenance drift`);
  }
  assertExactKeys(
    provenance.compatibilityProfile,
    ["id", "revision"],
    `${surface} ${row.id} profile provenance`,
  );
  assertString(provenance.compatibilityProfile.id, `${surface} ${row.id} profile ID`);
  if (!Number.isSafeInteger(provenance.compatibilityProfile.revision) || provenance.compatibilityProfile.revision < 1) {
    fail(`${surface} ${row.id} profile revision is malformed`);
  }
  if (!Object.hasOwn(contract.profiles, row.organism)) {
    fail(`${surface} ${row.id} organism has no declared compatibility profile: ${row.organism}`);
  }
  const profile = contract.profiles[row.organism];
  if (
    provenance.compatibilityProfile.id !== profile.id ||
    provenance.compatibilityProfile.revision !== profile.revision
  ) {
    fail(`${surface} ${row.id} compatibility-profile provenance drift`);
  }
  assertExactKeys(
    provenance.reference,
    ["kind", "packId", "rawSha256"],
    `${surface} ${row.id} reference provenance`,
  );
  if (provenance.reference.kind !== "pack") fail(`${surface} ${row.id} reference is not an exact pack`);
  assertString(provenance.reference.packId, `${surface} ${row.id} pack ID`);
  if (!/^[0-9a-f]{64}$/.test(provenance.reference.rawSha256)) {
    fail(`${surface} ${row.id} raw reference digest is malformed`);
  }
  if (
    provenance.reference.packId !== profile.pack_id ||
    provenance.reference.rawSha256 !== profile.raw_sha256
  ) {
    fail(`${surface} ${row.id} reference provenance drift`);
  }
  assertExactKeys(
    provenance.trust4Baseline,
    ["commit", "version"],
    `${surface} ${row.id} TRUST4 baseline provenance`,
  );
  assertString(provenance.trust4Baseline.commit, `${surface} ${row.id} TRUST4 commit`);
  assertString(provenance.trust4Baseline.version, `${surface} ${row.id} TRUST4 version`);
  if (
    provenance.trust4Baseline.commit !== contract.runtime.trust4_baseline.commit ||
    provenance.trust4Baseline.version !== contract.runtime.trust4_baseline.version
  ) {
    fail(`${surface} ${row.id} TRUST4 baseline provenance drift`);
  }
}

function comparatorFields(record, id) {
  const result = record.result;
  return {
    sequence: emptyToNull(result.airr.sequence),
    rev_comp: emptyToNull(result.revComp),
    v_call: result.vCall?.id ?? null,
    d_call: result.dCall?.id ?? null,
    j_call: result.jCall?.id ?? null,
    c_call: result.cCall?.id ?? null,
    v_cigar: emptyToNull(result.airr.vCigar),
    d_cigar: emptyToNull(result.airr.dCigar),
    j_cigar: emptyToNull(result.airr.jCigar),
    c_cigar: emptyToNull(result.airr.cCigar),
    sequence_alignment: emptyToNull(result.airr.sequenceAlignment),
    germline_alignment: emptyToNull(result.airr.germlineAlignment),
    cdr1: emptyToNull(result.airr.cdr1),
    cdr2: emptyToNull(result.airr.cdr2),
    junction: result.junction ? emptyToNull(result.junction.sequence) : null,
    junction_aa: result.junction ? emptyToNull(result.junction.aminoAcids) : null,
    productive:
      result.junction?.productive === true
        ? "T"
        : result.junction?.productive === false
          ? "F"
          : null,
    v_identity:
      result.airr.vIdentity === ""
        ? null
        : { kind: "decimal", value: canonicalDecimal(result.airr.vIdentity, "v_identity", id) },
    j_identity:
      result.airr.jIdentity === ""
        ? null
        : { kind: "decimal", value: canonicalDecimal(result.airr.jIdentity, "j_identity", id) },
    complete_vdj: emptyToNull(result.airr.completeVdj),
  };
}

function emptyToNull(value) {
  return value === "" ? null : value;
}

function canonicalDecimal(value, field, id) {
  if (!/^(?:0|[1-9]\d*|0\d+)(?:\.\d+)?$/.test(value)) {
    fail(`invalid canonical decimal value for ${id} ${field}: ${value}`);
  }
  let [integer, fraction = ""] = value.split(".");
  integer = integer.replace(/^0+(?=\d)/, "");
  fraction = fraction.replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : integer;
}

function compareSurfaceRuns(surface, first, second) {
  if (!first.canonicalOutput.equals(second.canonicalOutput)) {
    fail(`${surface} repeated execution is nondeterministic`);
  }
  if (!sameValue(first.runtimeLibraries ?? null, second.runtimeLibraries ?? null)) {
    fail(`${surface} repeated execution runtime shared libraries drifted`);
  }
}

function compareSurfaces(surfaces, rows) {
  const baseline = surfaces[0].runs[0].output.records;
  const baselineRuntimeLibraries = surfaces[0].runs[0].runtimeLibraries ?? null;
  for (const surface of surfaces.slice(1)) {
    for (const run of surface.runs) {
      if (!sameValue(run.runtimeLibraries ?? null, baselineRuntimeLibraries)) {
        fail(`runtime shared libraries drifted between ${surfaces[0].name} and ${surface.name}`);
      }
    }
    const records = surface.runs[0].output.records;
    for (let index = 0; index < rows.length; index += 1) {
      if (!canonicalBytes(baseline[index].record).equals(canonicalBytes(records[index].record))) {
        fail(
          `complete Annotation Record conformance mismatch for ${rows[index].id}: ${surfaces[0].name} vs ${surface.name}`,
        );
      }
    }
  }
}

function buildSuiteReport(
  contract,
  suite,
  corpus,
  oracle,
  surfaces,
  surfaceInputs,
) {
  const rows = corpus.rows.length;
  const observedWarnings = {};
  for (const surface of surfaces) {
    for (const run of surface.runs) {
      for (const record of run.records) {
        for (const warning of record.result.warnings) {
          observedWarnings[warning] = (observedWarnings[warning] ?? 0) + 1;
        }
      }
    }
  }
  const knownWarningOccurrences = Object.values(observedWarnings).reduce(
    (total, count) => total + count,
    0,
  );
  const surfaceSummaries = Object.fromEntries(
    surfaces.map((surface) => [
      surface.name,
      {
        implementation: surface.descriptor.implementation,
        inputs: surfaceInputs[surface.name],
        invocation: surface.descriptor.invocation,
        command: surface.runs[0].invocation.argv,
        lifecycle: surface.runs[0].lifecycle,
        records: rows,
        runs: surface.runs.map((run, index) => ({
          ...(run.confinement === undefined ? {} : { confinement: run.confinement }),
          invocation: run.invocation,
          record_aggregate: run.recordsMeasurement,
          run: index + 1,
          run_output: run.runMeasurement,
          ...(run.runtimeLibraries === undefined ? {} : { runtime_libraries: run.runtimeLibraries }),
        })),
      },
    ]),
  );
  return {
    comparator: suite.comparator,
    corpus: {
      id: suite.corpus.id,
      files: Object.fromEntries(Object.entries(corpus.files).map(([name, { path: _path, ...identity }]) => [name, identity])),
      identity: suite.corpus.identity,
      manifest: corpus.manifestMeasurement,
      records: rows,
      ...(suite.kind === "ambiguity-conformance"
        ? { coverage: suite.corpus.coverage }
        : {
            selection_implementation: suite.corpus.selection_implementation,
            source_manifest: suite.corpus.source_manifest,
            strata: suite.corpus.strata,
          }),
    },
    coverage: suite.kind === "ambiguity-conformance" ? suite.corpus.coverage : null,
    ...(suite.kind === "ambiguity-conformance"
      ? { reverse_result_unavailability: suite.reverse_result_unavailability }
      : {}),
    cross_target_conformance: {
      complete_records_byte_identical: true,
      passed: true,
      provenance_byte_identical: true,
    },
    determinism: {
      all_surfaces_byte_identical: true,
      oracle_runs: oracle.evidence.totals.runs,
      oracle_runs_byte_identical: oracle.evidence.determinism.byte_identical,
      runs_per_surface: 2,
    },
    kind: suite.kind,
    name: suite.name,
    oracle: {
      ...(suite.oracle.basis ? { basis: suite.oracle.basis } : {}),
      aggregate: oracle.aggregateMeasurement,
      canonical_evidence_identity: oracle.evidence.determinism.canonical_evidence_identity,
      comparator: oracle.evidence.comparator,
      contract: suite.oracle.contract,
      evidence: oracle.evidenceMeasurement,
      invocation: oracle.evidence.invocation,
      trust4: oracle.evidence.oracle ?? null,
    },
    surfaces: surfaceSummaries,
    totals: {
      field_comparisons:
        rows * SURFACE_NAMES.length * surfaceSummaries[SURFACE_NAMES[0]].runs.length * COMPARATOR_FIELDS.length,
      known_warning_occurrences: knownWarningOccurrences,
      mismatches: 0,
      rows,
      runs_per_surface: 2,
      strata: suite.kind === "acgt-regression" ? Object.keys(suite.corpus.strata).length : 0,
      surfaces: SURFACE_NAMES.length,
      unknown_warnings: 0,
    },
    trust4_oracle_parity: {
      all_rows_all_fields_match: true,
      compared_fields: COMPARATOR_FIELDS,
      numeric_fields: suite.comparator.numeric_fields,
      passed: true,
      schema: suite.comparator.schema,
      ...(suite.comparator.typed_absence === undefined
        ? {}
        : { typed_absence: suite.comparator.typed_absence }),
    },
    warning_policy: {
      allowed_result_warnings: ALLOWED_RESULT_WARNINGS,
      observed_result_warnings: observedWarnings,
      unknown_warnings: [],
    },
  };
}

function buildReport(
  contract,
  contractMeasurement,
  preparationReceiptMeasurement,
  candidate,
  suiteReports,
  surfaceInputs,
  adapterMutationMatrix,
  runtimeLibraries,
) {
  const fixture = contract.fixture === true;
  const suiteEntries = Object.entries(suiteReports);
  const primary = suiteReports["acgt-regression"] ?? suiteEntries[0][1];
  const rows = primary.totals.rows;
  const knownWarningOccurrences = suiteEntries.reduce(
    (total, [, suite]) => total + suite.totals.known_warning_occurrences,
    0,
  );
  const observedResultWarnings = {};
  for (const [, suite] of suiteEntries) {
    for (const [warning, count] of Object.entries(suite.warning_policy.observed_result_warnings)) {
      observedResultWarnings[warning] = (observedResultWarnings[warning] ?? 0) + count;
    }
  }
  const mergedWarningOccurrences = Object.values(observedResultWarnings).reduce(
    (total, count) => total + count,
    0,
  );
  if (mergedWarningOccurrences !== knownWarningOccurrences) {
    fail("qualification observed result warnings do not reconcile with known warning occurrences");
  }
  const fieldComparisons = suiteEntries.reduce(
    (total, [, suite]) => total + suite.totals.field_comparisons,
    0,
  );
  const suiteRows = suiteEntries.reduce((total, [, suite]) => total + suite.totals.rows, 0);
  return {
    authorization: {
      publication_authorized: false,
      publication_status: contract.policy.publication_status,
      redistribution_authorized: false,
    },
    build_receipt: contract.build_receipt,
    candidate,
    contract: contractMeasurement,
    lineage: contract.lineage,
    preparation_receipt: preparationReceiptMeasurement,
    contract_validation: {
      all_records_checked: true,
      malformed_records: 0,
      passed: true,
      record_schema: RECORD_SCHEMA,
      provenance_schema: PROVENANCE_SCHEMA,
      query_fields_checked: QUERY_FIELDS,
    },
    corpus: primary.corpus,
    cross_target_conformance: {
      complete_records_byte_identical: true,
      passed: true,
      provenance_byte_identical: true,
    },
    determinism: {
      all_surfaces_byte_identical: true,
      runs_per_surface: 2,
    },
    distribution_qualification: {
      established: false,
      reason: "CLEAN_CONSUMER_ENVIRONMENT_VALIDATION_REQUIRED",
    },
    sealed_candidate_execution: {
      adapter_mutation_matrix: adapterMutationMatrix,
      passed: true,
      sealed_candidate_surfaces: ["direct-annotator", "worker-annotator"],
      sealed_candidate_surfaces_passed: true,
    },
    execution_limits: {
      child_output_max_bytes_per_stream: CHILD_OUTPUT_MAX_BYTES,
      child_timeout_ms: CHILD_TIMEOUT_MS,
    },
    fixture,
    invalidation: {
      rule:
        "Any source, dependency, toolchain, reference, compression, manifest, notice, metadata, declaration, WASM, corpus, comparator, qualification configuration, or package-byte change creates a new candidate requiring a complete rerun.",
    },
    limitations: {
      clinical_use_validated: false,
      publication_authorized: false,
      research_only: true,
      use_limitation: contract.policy.use_limitation,
      ...(fixture ? { production_qualification_established: false } : {}),
    },
    oracle: primary.oracle,
    profiles: contract.profiles,
    references: contract.references,
    reverse_result_unavailability:
      suiteReports["ambiguity-conformance"].reverse_result_unavailability,
    runtime: contract.runtime,
    runtime_libraries: runtimeLibraries,
    schema: fixture
      ? "cdr3po.candidate-qualification-fixture-evidence/1"
      : "cdr3po.candidate-qualification-evidence/1",
    source: contract.source,
    source_reconciliation: contract.source_reconciliation,
    status: fixture ? "SYNTHETIC_FIXTURE_EVIDENCE" : "QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED",
    ...(fixture ? {} : { storage: contract.storage }),
    suites: suiteReports,
    surfaces: primary.surfaces,
    tooling: {
      qualify_source: measurement(SCRIPT_PATH),
      ...contract.toolchain,
    },
    totals: {
      field_comparisons: fieldComparisons,
      known_warning_occurrences: knownWarningOccurrences,
      mismatches: 0,
      rows,
      runs_per_surface: 2,
      strata: primary.totals.strata,
      suite_rows: suiteRows,
      suites: suiteEntries.length,
      surfaces: SURFACE_NAMES.length,
      unknown_warnings: 0,
    },
    trust4_oracle_parity: {
      all_rows_all_fields_match: true,
      compared_fields: COMPARATOR_FIELDS,
      numeric_fields: primary.comparator.numeric_fields,
      passed: true,
      schema: primary.comparator.schema,
      ...(primary.comparator.typed_absence === undefined
        ? {}
        : { typed_absence: primary.comparator.typed_absence }),
    },
    warning_policy: {
      allowed_result_warnings: ALLOWED_RESULT_WARNINGS,
      observed_result_warnings: observedResultWarnings,
      unknown_warnings: [],
    },
  };
}

function humanSummary(report, reportSha256) {
  const fixtureNotice = report.fixture
    ? "\n> **Synthetic fixture evidence only.** This validates the qualification gate itself and does not establish production qualification, TRUST4 Oracle Parity, Cross-target Conformance, or Distribution Qualification for the sealed candidate.\n"
    : "";
  const toolchains = ["rustc", "cargo", "node", "npm", "bun", "chrome", "wasmTools", "pixi"]
    .map((name) => `- ${name}: \`${report.tooling[name]}\``)
    .join("\n");
  const commandTemplate = ["annotator", ...report.oracle.invocation.arguments]
    .map((value) => (value.includes(" ") ? JSON.stringify(value) : value))
    .join(" ");
  const invocationEnvironment = Object.entries(report.oracle.invocation.environment)
    .map(([name, value]) => `\`${name}=${value}\``)
    .join(", ");
  const comparatorFields = report.trust4_oracle_parity.compared_fields
    .map((field) => `\`${field}\``)
    .join(", ");
  const references = Object.entries(report.references.packs)
    .map(
      ([organism, pack]) =>
        `| ${organism} | \`${pack.id}\` | ${pack.raw.bytes} | ${pack.raw.records} | \`${pack.raw.sha256}\` | ${pack.compressed.bytes} | \`${pack.compressed.sha256}\` |`,
    )
    .join("\n");
  const strata = Object.entries(report.corpus.strata)
    .map(([name, count]) => `\`${name}\`=${count}`)
    .join(", ");
  const surfaces = Object.entries(report.surfaces)
    .map(
      ([name, value]) =>
        `| \`${name}\` | ${value.implementation} | ${value.invocation} | ${value.records} | ${value.runs.length} | \`${value.runs[0].record_aggregate.sha256}\` | \`${value.runs[1].record_aggregate.sha256}\` | pass |`,
    )
    .join("\n");
  const surfaceCommands = Object.entries(report.suites)
    .flatMap(([suite, evidence]) => Object.entries(evidence.surfaces).flatMap(([name, surface]) =>
      surface.runs.map((run) =>
        `- \`${suite}/${name}\` run ${run.run}: ${run.invocation.argv.map((arg) => `\`${arg}\``).join(" ")} (cwd \`${run.invocation.cwd}\`; \`LC_ALL=C TZ=UTC\`)`)))
    .join("\n");
  const surfaceInputs = Object.entries(report.surfaces)
    .flatMap(([name, value]) =>
      value.inputs.map(
        (input) =>
          `| \`${name}\` | \`${input.role}\` | ${input.bytes} | \`${input.sha256}\` |`,
      ),
    )
    .join("\n");
  const allowedWarnings = report.warning_policy.allowed_result_warnings
    .map((warning) => `\`${warning}\``)
    .join(", ");
  const observedWarnings = Object.entries(report.warning_policy.observed_result_warnings)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([warning, count]) => `\`${warning}\`=${count}`)
    .join(", ");
  const runtimeLibrariesSummary = report.runtime_libraries.length > 0
    ? report.runtime_libraries.map((lib) => `\`${lib.name}\` (\`${lib.sha256}\`)`).join(", ")
    : "none";
  const suiteSections = Object.values(report.suites)
    .map((suite) => {
      const suiteStrata = suite.corpus.strata
        ? Object.entries(suite.corpus.strata)
            .map(([name, count]) => `\`${name}\`=${count}`)
            .join(", ")
        : "not applicable";
      const coverage = suite.coverage
        ? `- Ambiguity codes: ${suite.coverage.codes.map((code) => `\`${code}\``).join(", ")}\n- Result orientation classes: ${suite.coverage.result_orientation_classes.map((value) => `\`${value}\``).join(", ")}\n- Organism/locus strata: ${suite.coverage.organism_locus_strata.map((value) => `\`${value}\``).join(", ")}\n- Placement classes: ${suite.coverage.placement_classes.map((value) => `\`${value}\``).join(", ")}\n- Run classes: ${suite.coverage.run_classes.map((value) => `\`${value}\``).join(", ")}\n- Control groups: ${suite.coverage.groups}\n- Reverse-result source evidence: schema \`${suite.reverse_result_unavailability.schema}\`; status \`${suite.reverse_result_unavailability.status}\`; ${suite.reverse_result_unavailability.searches.length} searches / ${suite.reverse_result_unavailability.searches.reduce((total, search) => total + search.checked, 0)} checked inputs / zero reverse results\n- Reverse-result search cases SHA-256: \`${suite.reverse_result_unavailability.cases.sha256}\`; executable SHA-256: \`${suite.reverse_result_unavailability.oracle.executable.sha256}\`; reference SHA-256: \`${suite.reverse_result_unavailability.reference.sha256}\`\n${suite.reverse_result_unavailability.searches.map((search) => `- Reverse-result search \`${search.id}\`: ${search.checked} checked, ${search.reverse_results} reverse results; results SHA-256 \`${search.results.sha256}\`; summary SHA-256 \`${search.summary.sha256}\`; arguments ${search.arguments.map((argument) => `\`${argument}\``).join(" ")}`).join("\n")}`
        : `- Strata: ${suite.totals.strata} (${suiteStrata})\n- Qualification alphabet: exact A/C/G/T regression corpus only.`;
      const surfaceRows = Object.entries(suite.surfaces)
        .map(
          ([name, value]) =>
            `| \`${name}\` | ${value.implementation} | ${value.records} | ${value.runs.length} | \`${value.runs[0].record_aggregate.sha256}\` | \`${value.runs[1].record_aggregate.sha256}\` | pass |`,
        )
        .join("\n");
      return `### ${suite.name}

- Kind: \`${suite.kind}\`
- Corpus: \`${suite.corpus.id}\`, ${suite.totals.rows} rows
- Manifest: ${suite.corpus.manifest.bytes} bytes, SHA-256 \`${suite.corpus.manifest.sha256}\`
- Frozen identity: ${suite.corpus.identity.bytes} bytes, SHA-256 \`${suite.corpus.identity.sha256}\`
${coverage}
- Oracle contract SHA-256: \`${suite.oracle.contract.sha256}\`
- Oracle evidence SHA-256: \`${suite.oracle.evidence.sha256}\`
- Oracle aggregate SHA-256: \`${suite.oracle.aggregate.sha256}\`
- Deterministic repetitions: ${suite.totals.runs_per_surface} per surface
- Field comparisons: ${suite.totals.field_comparisons}; mismatches: ${suite.totals.mismatches}

| Surface | Implementation | Rows | Runs | Run 1 record aggregate SHA-256 | Run 2 record aggregate SHA-256 | Result |
|---|---|---:|---:|---|---|---|
${surfaceRows}`;
    })
    .join("\n\n");
  return `# cdr3po exact-candidate qualification

Status: **${report.status}**
Qualification report SHA-256: \`${reportSha256}\`
${fixtureNotice}

## Candidate and source

- Package: \`${report.candidate.artifact.package}\` version \`${report.candidate.artifact.version}\`
- Candidate bytes: ${report.candidate.artifact.bytes}; packed entries: ${report.candidate.artifact.entry_count}
- SHA-256: \`${report.candidate.artifact.sha256}\`
- npm integrity: \`${report.candidate.artifact.integrity}\`
- SHA-512: \`${report.candidate.artifact.sha512}\`; npm shasum: \`${report.candidate.artifact.sha1}\`; unpacked bytes: ${report.candidate.artifact.unpacked_size}
- Raw actual \`npm pack --json\` SHA-256: \`${report.candidate.actual_pack.sha256}\`
- Candidate receipt SHA-256: \`${report.candidate.receipt.sha256}\`; stage receipt SHA-256: \`${report.candidate.stage_receipt.sha256}\`
- Qualification contract SHA-256: \`${report.contract.sha256}\`; preparation receipt SHA-256: \`${report.preparation_receipt.sha256}\`
- Packed manifest SHA-256: \`${report.candidate.inventory.manifest.sha256}\`; packed WASM SHA-256: \`${report.candidate.inventory.wasm.sha256}\`
- Independent native/WASM build receipt SHA-256: \`${report.build_receipt.sha256}\`
- Source repository: \`${report.source.repository}\`
- Source commit/tree: \`${report.source.commit}\` / \`${report.source.tree}\`
- Accepted issue #16 runtime-limits source: \`${report.lineage.accepted_sources.runtime_limits.commit}\` / \`${report.lineage.accepted_sources.runtime_limits.tree}\`
- Accepted issue #19 IUPAC source: \`${report.lineage.accepted_sources.iupac_query_preparation.commit}\` / \`${report.lineage.accepted_sources.iupac_query_preparation.tree}\`
- Final issue #13 handoff policy: \`${report.lineage.handoff.policy}\` to issue #${report.lineage.handoff.to_issue}
- Fixed integration base commit/tree: \`${report.source_reconciliation.integration_base.commit}\` / \`${report.source_reconciliation.integration_base.tree}\`
- Candidate source is an ancestor of the fixed integration base: **${report.source_reconciliation.candidate_source_ancestor ? "yes" : "no"}**
- Qualification-relevant source drift: ${report.source_reconciliation.qualification_relevant_drift.length}; package-source identity checks: ${report.source_reconciliation.package_source_checks.length}/${report.source_reconciliation.package_source_checks.length} passed
- Build-metadata reconciliation checks: ${report.source_reconciliation.metadata_checks.length}/${report.source_reconciliation.metadata_checks.length} passed; unexpected integration paths: ${report.source_reconciliation.unexpected_integration_changes.length}
- Integration change inventory: ${report.source_reconciliation.integration_changes.map((entry) => `\`${entry}\``).join(", ") || "none"}
- Packaging/tooling metadata changed without candidate-qualified byte drift: ${report.source_reconciliation.packaging_metadata_only.map((entry) => `\`${entry}\``).join(", ") || "none"}

## Toolchains and runtimes

${toolchains}
- Preparation script SHA-256: \`${report.tooling.preparation_script.sha256}\`
- Qualification builder SHA-256: \`${report.tooling.qualification_builder.sha256}\`
- Qualification subprocess helper SHA-256: \`${report.tooling.subprocess_helper.sha256}\`
- Qualification gate source SHA-256: \`${report.tooling.qualify_source.sha256}\`
- cdr3po runtime version: \`${report.runtime.cdr3po_version}\`
- Algorithm: \`${report.runtime.algorithm.id}\`, source baseline \`${report.runtime.algorithm.source_baseline_version}\` / \`${report.runtime.algorithm.source_baseline_commit}\`
- Query preparation: \`${report.runtime.query_preparation_policy}\`; runtime limits: \`${report.runtime.runtime_limit_policy}\`
- Runtime shared libraries: ${runtimeLibrariesSummary}

## TRUST4 oracle

- TRUST4: \`${report.oracle.trust4.version}\`, commit \`${report.oracle.trust4.commit}\`, tag \`${report.oracle.trust4.source.tag}\`
- Executable: ${report.oracle.trust4.executable.bytes} bytes, SHA-256 \`${report.oracle.trust4.executable.sha256}\`
- TRUST4 environment manifest SHA-256: \`${report.oracle.trust4.environment.manifest.sha256}\`; lock SHA-256: \`${report.oracle.trust4.environment.lock.sha256}\`
- TRUST4 package: \`${report.oracle.trust4.environment.package.version}\` build \`${report.oracle.trust4.environment.package.build}\`, SHA-256 \`${report.oracle.trust4.environment.package.sha256}\`
${report.oracle.basis === GOLDEN_BASIS
  ? `- Basis: ${GOLDEN_BASIS}. TRUST4 replayed the committed queries. Dataset selection and reverse-result searches are historical. The receipt does not attest a host kernel or libc.`
  : `- Host: \`${report.oracle.trust4.environment.host.platform}\` / \`${report.oracle.trust4.environment.host.architecture}\`, kernel \`${report.oracle.trust4.environment.host.kernel_release}\`, libc \`${report.oracle.trust4.environment.host.libc}\``}
- Invocation: \`${commandTemplate}\`
- Environment: ${invocationEnvironment}; isolation: ${report.oracle.invocation.isolation}; threads: ${report.oracle.invocation.threads}; stdout: ${report.oracle.invocation.stdout}

## Reference Packs

- Reference manifest: ${report.references.manifest.bytes} bytes, SHA-256 \`${report.references.manifest.sha256}\`

| Organism | Pack | Raw bytes | Raw records | Raw SHA-256 | Gzip bytes | Gzip SHA-256 |
|---|---|---:|---:|---|---:|---|
${references}

## Qualification Corpus

- Regression corpus: \`${report.corpus.id}\`, ${report.totals.rows} rows across ${report.totals.strata} strata (${strata})
- Manifest: ${report.corpus.manifest.bytes} bytes, SHA-256 \`${report.corpus.manifest.sha256}\`
- Frozen identity: ${report.corpus.identity.bytes} bytes, SHA-256 \`${report.corpus.identity.sha256}\`
- Source manifest SHA-256: \`${report.corpus.source_manifest.sha256}\`
- Selection implementation SHA-256: \`${report.corpus.selection_implementation.sha256}\`
- Regression alphabet: exact A/C/G/T only. Ambiguity compatibility is established only by the separate exact ambiguity-conformance suite below.

## Qualification suites

- Suites: ${report.totals.suites}; total suite rows: ${report.totals.suite_rows}

${suiteSections}

## Expected oracle and frozen comparator

- Oracle contract: ${report.oracle.contract.bytes} bytes, SHA-256 \`${report.oracle.contract.sha256}\`
- Oracle evidence: ${report.oracle.evidence.bytes} bytes, SHA-256 \`${report.oracle.evidence.sha256}\`
- Oracle aggregate: ${report.oracle.aggregate.bytes} bytes, SHA-256 \`${report.oracle.aggregate.sha256}\`
- Canonical oracle evidence identity: ${report.oracle.canonical_evidence_identity.bytes} bytes, SHA-256 \`${report.oracle.canonical_evidence_identity.sha256}\`
- Comparator: ${report.trust4_oracle_parity.compared_fields.length} frozen AIRR fields, no tolerance or waiver: ${comparatorFields}
- Numeric fields: ${report.trust4_oracle_parity.numeric_fields.map((field) => `\`${field}\``).join(", ")}; typed absence: ${JSON.stringify(report.trust4_oracle_parity.typed_absence)}

## Surface results

- Surface executions: ${report.totals.surfaces} surfaces × ${report.totals.runs_per_surface} runs
- Field comparisons: ${report.totals.field_comparisons}; mismatches: ${report.totals.mismatches}
- Known warning occurrences: ${report.totals.known_warning_occurrences}; unknown warnings: ${report.totals.unknown_warnings}; lifecycle residue: 0

| Surface | Implementation | Invocation | Rows | Runs | Run 1 record aggregate SHA-256 | Run 2 record aggregate SHA-256 | Result |
|---|---|---|---:|---:|---|---|---|
${surfaces}

### Exact surface commands

${surfaceCommands}

### Surface input identities

| Surface | Input role | Bytes | SHA-256 |
|---|---|---:|---|
${surfaceInputs}

### Warning policy

- Allowed cdr3po result warnings: ${allowedWarnings || "none"}
- Observed cdr3po result warnings: ${observedWarnings || "none"}
- Known warning occurrences: ${report.totals.known_warning_occurrences}; unknown warnings: ${report.totals.unknown_warnings}

## Evidence classes

- **Contract Validation:** passed for every complete Annotation Record.
- **Cross-target Conformance:** complete result and Annotation Provenance bytes agree across Rust library, native CLI, Direct Annotator, and Worker Annotator.
- **TRUST4 Oracle Parity:** every row agrees on all 20 frozen AIRR fields.
- **Sealed-candidate execution:** the Direct and Worker surfaces passed without rebuilding or mutating candidate bytes.
- **Sealed-adapter mutation matrix:** ${report.sealed_candidate_execution.adapter_mutation_matrix.total_executions} independent executions rejected ${report.sealed_candidate_execution.adapter_mutation_matrix.cases} shared mutants through both adapters with zero survivors; evidence SHA-256 \
  \`${report.sealed_candidate_execution.adapter_mutation_matrix.evidence.sha256}\`.
- **Distribution Qualification:** not established by this report; clean npm, Bun, and localhost-browser consumer validation remains separate.
- **Redistribution authorization:** not granted. Technical qualification does not clear the Publication Gate.

## Rights and continuing limits

- Research use only; not validated for clinical diagnosis or treatment.
- Publication authorized: **no**.
- Redistribution authorized: **no**.
- Publication and redistribution remain blocked under \`${report.authorization.publication_status}\`.
- ${report.invalidation.rule}
`;
}

function validateHumanSummary(report, summary, reportSha256) {
  const requiredHeadings = [
    "## Candidate and source",
    "## Toolchains and runtimes",
    "## TRUST4 oracle",
    "## Reference Packs",
    "## Qualification Corpus",
    "## Qualification suites",
    "## Expected oracle and frozen comparator",
    "## Surface results",
    "## Rights and continuing limits",
  ];
  for (const heading of requiredHeadings) {
    if (!summary.includes(`${heading}\n`)) {
      fail(`human summary contract violation: missing section ${heading}`);
    }
  }
  const requiredValues = [
    reportSha256,
    report.candidate.artifact.package,
    report.candidate.artifact.version,
    report.candidate.artifact.sha256,
    report.candidate.artifact.sha512,
    report.candidate.artifact.sha1,
    report.candidate.artifact.integrity,
    String(report.candidate.artifact.unpacked_size),
    report.candidate.actual_pack.sha256,
    report.contract.sha256,
    report.preparation_receipt.sha256,
    report.build_receipt.sha256,
    report.source.repository,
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
    ...report.source_reconciliation.integration_changes,
    ...report.source_reconciliation.packaging_metadata_only,
    ...["rustc", "cargo", "node", "npm", "bun", "chrome", "wasmTools", "pixi"].map(
      (name) => report.tooling[name],
    ),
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
    ...Object.values(report.references.packs).flatMap((pack) => [
      pack.id,
      pack.raw.sha256,
      pack.compressed.sha256,
    ]),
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
    ...report.runtime_libraries.flatMap((lib) => [lib.name, lib.sha256]),
    String(report.totals.rows),
    String(report.totals.surfaces),
    String(report.totals.runs_per_surface),
    String(report.totals.field_comparisons),
    report.authorization.publication_status,
    report.reverse_result_unavailability.status,
    String(report.sealed_candidate_execution.adapter_mutation_matrix.cases),
    String(report.sealed_candidate_execution.adapter_mutation_matrix.total_executions),
    report.sealed_candidate_execution.adapter_mutation_matrix.evidence.sha256,
  ];
  for (const value of requiredValues) {
    if (!summary.includes(String(value))) {
      fail(`human summary contract violation: missing report value ${String(value)}`);
    }
  }
  for (const text of [
    "Research use only; not validated for clinical diagnosis or treatment.",
    "Publication authorized: **no**.",
    "Redistribution authorized: **no**.",
  ]) {
    if (!summary.includes(text)) fail(`human summary contract violation: missing statement ${text}`);
  }
}

function writeControlledFile(file, bytes) {
  fs.writeFileSync(file, bytes, { mode: 0o600 });
}

function writeCanonicalJson(file, value) {
  writeControlledFile(file, canonicalJson(value));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const storageInputs = { "qualification contract": args.contract, "preparation receipt": args.preparationReceipt };
  const storageOutputs = { "qualification evidence root": args.evidenceRoot };
  // Fixture contracts may be writable. Use this first read only to select the mode;
  // production must bind these exact bytes to a sealed input in the local workspace.
  const contractRead = readJson(args.contract, "qualification contract",
    readSealedPackInput(args.contract, "qualification contract", { sealed: false }));
  const contract = contractRead.value;
  const production = contract.fixture !== true;
  const storage = production ? await checkWorkspacePaths(storageInputs, storageOutputs) : undefined;
  if (production) {
    const sealedBytes = readSealedPackInput(args.contract, "qualification contract");
    if (!sealedBytes.equals(contractRead.bytes)) fail("qualification contract changed during input checks");
    assert.deepEqual(contract.storage, { workspace: storage }, "qualification workspace binding drift");
  }
  const gitIdentity = verifyCurrentGitIdentity(contract.toolchain.git);
  pinnedGit = gitIdentity;
  validateContract(contract);
  const suites = validateSuiteSet(contract.suites);
  const approvePath = production ? (file, label = "prepared source build input") => {
    assertWorkspacePaths(storage, { [label]: file });
    if (isPathWithin(file, args.evidenceRoot) || isPathWithin(args.evidenceRoot, file)) {
      fail(`qualification evidence root must not overlap ${label}`);
    }
  } : undefined;
  if (production) {
    Object.assign(storageInputs, qualificationStorageInputs(contract, suites));
    for (const [label, file] of Object.entries(storageInputs)) approvePath(file, label);
  } else {
    verifyControlledEvidenceRoot(args.evidenceRoot, contract.storage);
  }
  const candidateBefore = verifyCandidate(contract, storage);
  const preparationReceipt = verifyPreparationReceipt(
    args.preparationReceipt,
    args.contract,
    contractRead.bytes,
    contract,
    candidateBefore,
    approvePath,
  );
  verifyEvidenceModes(contract);
  verifyCurrentSourceReconciliation(contract.source_reconciliation, contract.source);
  const surfaceInputsBefore = verifySurfaceInputs(contract);
  const runtimeLibrariesBefore = verifyRuntimeLibraries(contract);
  const sourceBuild = verifyPreparedSourceBuild(
    contract, preparationReceipt.value, args.preparationReceipt, candidateBefore.inventory.wasm, { approvePath },
  );
  if (production) await recheckWorkspace(storage, { ...storageInputs, ...storageOutputs });
  const staging = createEvidenceStaging(args.evidenceRoot, { allowEmptyDestination: true });
  const stagingRoot = staging.path;
  try {
    if (production) await recheckWorkspace(storage, { ...storageInputs, ...storageOutputs, "qualification staging": stagingRoot });
    const suiteReports = {};
    const suiteInputs = [];
    for (const suite of suites) {
      const corpus = loadCorpus(contract, suite);
      const oracle = loadOracle(contract, suite, corpus);
      reattestSuiteInputs(suite, corpus, oracle);
      const surfaces = runSurfaces(contract, suite, corpus, oracle, stagingRoot);
      staging.assertStaged();
      suiteInputs.push([suite, corpus, oracle]);
      suiteReports[suite.name] = buildSuiteReport(
        contract,
        suite,
        corpus,
        oracle,
        surfaces,
        surfaceInputsBefore,
      );
    }
    const adapterMutationMatrix = runAdapterMutationMatrix(
      contract,
      contract.suites["acgt-regression"],
      stagingRoot,
    );
    if (production) {
      for (const [suiteName, suiteReport] of Object.entries(suiteReports)) {
        for (const [surfaceName, surfaceReport] of Object.entries(suiteReport.surfaces)) {
          for (const runReport of surfaceReport.runs) {
            if (!sameValue(runReport.runtime_libraries, runtimeLibrariesBefore)) {
              fail(`${suiteName}/${surfaceName} run ${runReport.run} runtime shared libraries drifted`);
            }
          }
        }
      }
      if (!sameValue(adapterMutationMatrix.runtime_libraries, runtimeLibrariesBefore)) {
        fail("sealed adapter mutation matrix runtime shared libraries drifted");
      }
    }
    staging.assertStaged();
    for (const inputs of suiteInputs) reattestSuiteInputs(...inputs);
    const contractIdentity = { bytes: contractRead.bytes.length, sha256: sha256(contractRead.bytes) };
    measuredCandidateInput(args.contract, contractIdentity, "qualification contract", { sealed: production });
    const surfaceInputsAfter = verifySurfaceInputs(contract);
    if (!sameValue(surfaceInputsBefore, surfaceInputsAfter)) {
      fail("qualification surface input identity changed during execution");
    }
    const runtimeLibrariesAfter = verifyRuntimeLibraries(contract);
    if (!sameValue(runtimeLibrariesBefore, runtimeLibrariesAfter)) {
      fail("qualification runtime shared library identity changed during execution");
    }
    const candidateAfter = verifyCandidate(contract, storage);
    if (!sameValue(candidateBefore, candidateAfter)) fail("sealed candidate identity changed during qualification");
    const preparationReceiptAfter = verifyPreparationReceipt(
      args.preparationReceipt,
      args.contract,
      contractRead.bytes,
      contract,
      candidateAfter,
      approvePath,
    );
    if (!sameValue(preparationReceipt, preparationReceiptAfter)) {
      fail("preparation receipt identity changed during qualification");
    }
    const sourceBuildAfter = verifyPreparedSourceBuild(
      contract, preparationReceiptAfter.value, args.preparationReceipt, candidateAfter.inventory.wasm, { approvePath },
    );
    if (!sameValue(sourceBuild, sourceBuildAfter)) fail("source build receipt changed during qualification");
    verifyCurrentSourceReconciliation(contract.source_reconciliation, contract.source);
    verifyCurrentGitIdentity(gitIdentity);
    if (production) {
      await recheckWorkspace(storage, { ...storageInputs, ...storageOutputs, "qualification staging": stagingRoot });
    }
    const report = buildReport(
      contract,
      contractIdentity,
      preparationReceipt.measurement,
      candidateBefore,
      suiteReports,
      surfaceInputsBefore,
      adapterMutationMatrix,
      runtimeLibrariesBefore,
    );
    const reportBytes = canonicalBytes(report);
    const reportSha256 = sha256(reportBytes);
    const summary = humanSummary(report, reportSha256);
    validateHumanSummary(report, summary, reportSha256);
    writeControlledFile(path.join(stagingRoot, "qualification-report.json"), reportBytes);
    writeControlledFile(path.join(stagingRoot, "SUMMARY.md"), summary);
    writeControlledFile(
      path.join(stagingRoot, "qualification-report.json.sha256"),
      `${reportSha256}  qualification-report.json\n`,
    );
    writeControlledFile(path.join(stagingRoot, "SUMMARY.md.sha256"), `${sha256(summary)}  SUMMARY.md\n`);
    freezeDirectory(staging.fd);
    staging.promote();
    if (production) await recheckWorkspace(storage, { ...storageInputs, ...storageOutputs });
    process.stdout.write(
      `qualified ${report.totals.suite_rows} suite rows across ${report.totals.suites} suites and ${report.totals.surfaces} surfaces at ${args.evidenceRoot}\n`,
    );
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

function qualificationStorageInputs(contract, suites) {
  const inputs = {
    candidate: contract.candidate.tarball_path,
    'candidate receipt': contract.candidate.receipt_path,
    'stage receipt': contract.candidate.stage_receipt_path,
    'raw npm pack output': contract.candidate.actual_pack_path,
    'pack claim marker': contract.candidate.pack_claim.marker.path,
    'source build receipt': contract.build_receipt.path,
  };
  for (const [surface, descriptor] of Object.entries(contract.surfaces)) {
    for (const input of descriptor.inputs.filter(({ role }) => role !== "node-runtime")) {
      inputs[`${surface} ${input.role}`] = input.path;
    }
  }
  for (const suite of suites) {
    for (const [label, file] of [
      ['corpus manifest', suite.corpus.manifest_path],
      ['corpus identity', suite.corpus.identity_path],
      ['TRUST4 oracle contract', suite.oracle.contract_path],
      ['TRUST4 oracle aggregate', suite.oracle.aggregate_path],
      ['TRUST4 oracle evidence', suite.oracle.evidence_path],
      ...(suite.kind === 'acgt-regression' ? [
        ['corpus sources', suite.corpus.source_manifest_path],
      ] : []),
    ]) {
      const key = `${suite.name} ${label}`;
      assertString(file, key);
      inputs[key] = file;
    }
    for (const filename of Object.keys(suite.corpus.files ?? {})) {
      assert.ok(filename === path.basename(filename) && filename.endsWith('.fa'), 'corpus FASTA path is malformed');
      inputs[`${suite.name} ${filename}`] = path.resolve(path.dirname(suite.corpus.manifest_path), filename);
    }
  }
  return inputs;
}

export function verifySuiteInputs(contract) {
  for (const suite of validateSuiteSet(contract.suites)) {
    validateSuiteContract(suite, contract.fixture === true);
    assertFrozenSuite(suite);
    const corpus = loadCorpus(contract, suite);
    const oracle = loadOracle(contract, suite, corpus);
    reattestSuiteInputs(suite, corpus, oracle);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`candidate qualification failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
