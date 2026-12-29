import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PACKED_WASM_PATH, verifyPreparedSourceBuild } from "../candidate/source-build.mjs";
import { browserChromeIdentity, parseActualPackOutput, SDK_PACKAGE } from "../candidate/pack-provenance.mjs";
import { MAX_CANDIDATE_TAR_BYTES, readCandidateTarFiles } from "../candidate/pack-tar.mjs";
import { readSealedPackInput, verifyApprovedPackedWasm, verifyPackProcessOutput, verifySealedPackClaim } from "../candidate/sealed-pack.mjs";
import { QUALIFICATION_PROCESS_ENVIRONMENT } from "../candidate/subprocess.mjs";
import { assertFrozenSuite } from "../candidate/frozen-suites.mjs";
import { goldenEvidence } from "../candidate/golden-suites.mjs";
import { assertWorkspacePaths, identifyWorkspace, isOutsidePath } from "./storage-control.mjs";
import {
  assertDisjointPaths,
  requireControlledMutationPath,
  requireControlledReadPath,
} from "../../scripts/browser-validation-lib.mjs";

export const FINAL_PACKAGE = SDK_PACKAGE;
export const FINAL_VERSION = "1.4.0";
export const FINAL_TARBALL = `${FINAL_PACKAGE.slice(1).replace("/", "-")}-${FINAL_VERSION}.tgz`;
export const PUBLICATION_STATUS = "APPROVED_FOR_PUBLIC_NPM";
export const USE_LIMITATION = "not-validated-for-clinical-diagnosis-or-treatment";
export const QUERY_PREPARATION_POLICY = "iupac-query-preparation/1";
export const RUNTIME_LIMIT_POLICY = "runtime-limits/2";
export const FINAL_LINEAGE_SCHEMA = "cdr3po.final-candidate-lineage/1";
export const FINAL_HANDOFF_POLICY = "issue-13-exact-candidate-to-issue-14-distribution/1";
export const QUALIFICATION_CONTRACT_SCHEMA = "cdr3po.candidate-qualification-contract/2";
export const PREPARATION_RECEIPT_SCHEMA = "cdr3po.candidate-qualification-preparation/2";
export const ACCEPTED_RUNTIME_LIMITS_COMMIT = "f1632b3f5bf1300eda542ac26c0df1179e6a7d73";
export const ACCEPTED_IUPAC_COMMIT = "6963c87ea6d12ada526a9c52dc5b552b20c74da2";
export const HISTORICAL_CANDIDATE_SHA256 =
  "42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a";
export const HISTORICAL_RECEIPT_SHA256 =
  "342fb3064777a61e4d586dd3dd2c01002939d5fcc902e583805f05d7f259e2f5";
export const INVALID_HISTORICAL_CANDIDATE_SHA256 =
  "50c3183c9c23fb08133a9736ddfe55a462253fcede42378a3c3cee2b8339f941";
export const INVALID_HISTORICAL_RECEIPT_SHA256 =
  "9d3a9e4e04025069862179fbc289762353a9bf4891148091343037cb08b50f19";
const FROZEN_AIRR_FIELDS = Object.freeze([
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
]);
const EXPECTED_FIELD_COMPARISONS = 564 * 4 * 2 * FROZEN_AIRR_FIELDS.length;

export function canonicalJson(value) {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

export function portableIdentity(identity, outputRoot, sourceRoot) {
  const output = path.resolve(outputRoot);
  const source = path.resolve(sourceRoot);
  const absolute = path.resolve(identity.path);
  const relation = path.relative(source, absolute);
  assert.ok(
    relation === "" || !isOutsidePath(relation),
    `identity path is outside its source root: ${absolute}`,
  );
  return Object.freeze({
    path: path.resolve(output, relation),
    ...Object.fromEntries(Object.entries(identity).filter(([key]) => key !== "path")),
  });
}

export function canonicalBytes(value) {
  return Buffer.from(canonicalJson(value));
}

export function measurement(file) {
  const bytes = fs.readFileSync(file);
  return Object.freeze({ bytes: bytes.length, sha256: sha256(bytes) });
}

export function fileIdentity(file) {
  return artifactIdentity(fs.readFileSync(file));
}

export function artifactIdentity(bytes) {
  return Object.freeze({
    bytes: bytes.length,
    integrity: `sha512-${crypto.createHash("sha512").update(bytes).digest("base64")}`,
    sha1: crypto.createHash("sha1").update(bytes).digest("hex"),
    sha256: sha256(bytes),
    sha512: crypto.createHash("sha512").update(bytes).digest("hex"),
  });
}

export function readJson(file, label, read = fs.readFileSync) {
  const bytes = read(file);
  let value;
  try {
    value = JSON.parse(decodeUtf8(bytes, label));
  } catch {
    throw new Error(`${label} must be valid UTF-8 JSON`);
  }
  return Object.freeze({ bytes, value });
}

export function decodeUtf8(bytes, label = "text") {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} contains invalid UTF-8`);
  }
}

export async function preflightControlledInputs(inputs, mutationPaths = []) {
  const entries = Object.entries(inputs);
  for (const [label, file] of entries) {
    await requireControlledReadPath(file, label);
    const metadata = fs.statSync(file);
    assert.ok(metadata.isFile(), `${label} must be a regular file`);
  }
  for (const [label, output] of mutationPaths) {
    await requireControlledMutationPath(output, label);
    for (const [inputLabel, input] of entries) {
      await assertDisjointPaths(output, input, `${label} must not overlap ${inputLabel}`);
    }
  }
}

export async function preflightControlledDirectories(inputs, mutationPaths = []) {
  const entries = Object.entries(inputs);
  for (const [label, directory] of entries) {
    await requireControlledReadPath(directory, label);
    const metadata = fs.statSync(directory);
    assert.ok(metadata.isDirectory(), `${label} must be a directory`);
  }
  for (const [label, output] of mutationPaths) {
    await requireControlledMutationPath(output, label);
    for (const [inputLabel, input] of entries) {
      await assertDisjointPaths(output, input, `${label} must not overlap ${inputLabel}`);
    }
  }
}

// Recheck the contract against the verifier checkout at every handoff. The supplied
// reader enforces the same workspace and immutable-file policy as the SDK itself.
export function verifyOracleHandoff(contract, report, read) {
  const names = ['acgt-regression', 'ambiguity-conformance'];
  assert.deepEqual(Object.keys(contract.suites ?? {}).sort(), names, 'oracle suite set drift');
  assert.deepEqual(Object.keys(report.suites ?? {}).sort(), names, 'reported suite set drift');
  const verify = (file, expected) => {
    const bytes = read(file);
    assert.deepEqual({ bytes: bytes.length, sha256: sha256(bytes) }, expected, 'oracle handoff file drift');
    return bytes;
  };
  for (const name of names) {
    const suite = contract.suites[name];
    const summary = report.suites[name];
    assert.ok(suite.oracle && summary.oracle, 'missing oracle binding');
    assert.equal(suite.kind, name, 'oracle suite kind drift');
    assertFrozenSuite(suite);
    for (const field of ['basis', 'aggregate', 'contract', 'evidence']) {
      assert.deepEqual(summary.oracle[field], suite.oracle[field], `reported oracle ${field} drift`);
    }
    const { corpus, oracle } = suite;
    const receipt = verify(oracle.evidence_path, oracle.evidence);
    const evidence = goldenEvidence(suite, receipt);
    verify(oracle.aggregate_path, oracle.aggregate);
    verify(oracle.contract_path, oracle.contract);
    verify(corpus.manifest_path, corpus.manifest);
    verify(corpus.identity_path, corpus.identity);
    if (name === 'acgt-regression') verify(corpus.source_manifest_path, corpus.source_manifest);
    for (const [file, identity] of Object.entries(corpus.files)) {
      verify(path.join(path.dirname(corpus.manifest_path), file), identity);
    }
    assert.deepEqual(summary.oracle.canonical_evidence_identity, oracle.canonical_evidence_identity);
    assert.deepEqual(summary.oracle.trust4, evidence.oracle);
    assert.deepEqual(summary.oracle.invocation, evidence.invocation);
    assert.deepEqual(summary.oracle.comparator, suite.comparator);
    assert.deepEqual(summary.reverse_result_unavailability, suite.reverse_result_unavailability);
    assert.equal(summary.determinism.oracle_runs, 2);
    assert.equal(summary.determinism.oracle_runs_byte_identical, true);
    for (const [key, value] of Object.entries(corpus)) {
      if (!key.endsWith('_path') && key !== 'alphabet') assert.deepEqual(summary.corpus[key], value, `reported corpus ${key} drift`);
    }
  }
  assert.deepEqual(report.oracle, report.suites['acgt-regression'].oracle, 'primary oracle drift');
}

export function verifyFinalCandidateBinding({
  candidatePath,
  candidateReceiptPath,
  stageReceiptPath,
  actualPackJsonPath,
  qualificationContractPath,
  preparationReceiptPath,
  qualificationReportPath,
  qualificationSummaryPath,
  approvePath: checkPath,
  expectedWorkspace,
  fixtureClaimRoot,
}) {
  if (fixtureClaimRoot !== undefined) {
    assert.equal(process.env.NODE_TEST_CONTEXT, "child-v8", "synthetic claim root is test-only");
  }
  const workspace = identifyWorkspace(fixtureClaimRoot === undefined ? undefined : path.dirname(fixtureClaimRoot));
  if (expectedWorkspace !== undefined) {
    assert.deepEqual(workspace, expectedWorkspace, "candidate qualification workspace identity changed");
  }
  const approvePath = (file) => {
    assertWorkspacePaths(workspace, { "candidate handoff input": file });
    checkPath?.(file);
  };
  const candidate = path.resolve(candidatePath);
  const candidateReceipt = path.resolve(candidateReceiptPath);
  const stageReceipt = path.resolve(stageReceiptPath);
  const actualPackJson = path.resolve(actualPackJsonPath);
  assert.ok(preparationReceiptPath, "preparation receipt path is required");
  assert.ok(qualificationContractPath, "qualification contract path is required");
  const qualificationContract = path.resolve(qualificationContractPath);
  const preparationReceipt = path.resolve(preparationReceiptPath);
  const qualificationReport = path.resolve(qualificationReportPath);
  const qualificationSummary = path.resolve(qualificationSummaryPath);

  const snapshots = new Map();
  const requiredSeals = new Map([[candidateReceipt, "candidate receipt"], [actualPackJson, "raw actual npm pack JSON"]]);
  const requireHandoffSeals = fixtureClaimRoot === undefined || expectedWorkspace !== undefined || checkPath !== undefined;
  const read = (file) => {
    approvePath(file);
    if (!snapshots.has(file)) {
      snapshots.set(file, readSealedPackInput(file, requiredSeals.get(file) ?? "candidate handoff input", {
        sealed: requiredSeals.has(file) || requireHandoffSeals,
        limit: MAX_CANDIDATE_TAR_BYTES,
      }));
    }
    return snapshots.get(file);
  };
  const measure = (file) => {
    const bytes = read(file);
    return { bytes: bytes.length, sha256: sha256(bytes) };
  };
  const candidateBytes = read(candidate);
  const artifact = artifactIdentity(candidateBytes);
  const receiptRead = readJson(candidateReceipt, "candidate receipt", read);
  const stageRead = readJson(stageReceipt, "stage receipt", read);
  const actualPackBytes = read(actualPackJson);
  const actualPack = parseActualPackOutput(actualPackBytes);
  const contractRead = readJson(qualificationContract, "candidate qualification contract", read);
  const preparationRead = readJson(preparationReceipt, "candidate preparation receipt", read);
  const reportRead = readJson(qualificationReport, "candidate qualification report", read);
  const summaryBytes = read(qualificationSummary);
  const receipt = receiptRead.value;
  const stage = stageRead.value;
  const contract = contractRead.value;
  const preparation = preparationRead.value;
  const report = reportRead.value;

  assert.notEqual(artifact.sha256, HISTORICAL_CANDIDATE_SHA256, "historical 0.2.0 candidate is forbidden");
  assert.notEqual(
    artifact.sha256,
    INVALID_HISTORICAL_CANDIDATE_SHA256,
    "invalid historical final-13 candidate is forbidden",
  );
  assert.notEqual(sha256(receiptRead.bytes), HISTORICAL_RECEIPT_SHA256, "historical 0.2.0 receipt is forbidden");
  assert.notEqual(
    sha256(receiptRead.bytes),
    INVALID_HISTORICAL_RECEIPT_SHA256,
    "invalid historical final-13 receipt is forbidden",
  );
  assert.equal(receipt.schema, "cdr3po.candidate-receipt/1", "candidate receipt schema drift");
  assert.equal(
    receipt.status,
    "CANDIDATE_SEALED_LOCAL_BYTES_PUBLICATION_BLOCKED",
    "candidate receipt status drift",
  );
  assert.equal(receipt.artifact?.package, FINAL_PACKAGE, "candidate package name drift");
  assert.equal(receipt.artifact?.version, FINAL_VERSION, "candidate package version drift");
  assert.equal(path.basename(candidate), FINAL_TARBALL, "candidate filename drift");
  assert.equal(receipt.artifact?.filename, path.basename(candidate), "candidate filename drift");
  assert.equal(receipt.artifact?.size, artifact.bytes, "candidate byte length drift");
  assert.equal(receipt.artifact?.sha1, artifact.sha1, "candidate SHA-1 drift");
  assert.equal(receipt.artifact?.sha256, artifact.sha256, "candidate SHA-256 drift");
  assert.equal(receipt.artifact?.sha512, artifact.sha512, "candidate SHA-512 drift");
  assert.equal(receipt.artifact?.integrity, artifact.integrity, "candidate npm integrity drift");
  assert.equal(
    receipt.artifact?.successfulRealPackInvocations,
    1,
    "candidate must bind exactly one successful real npm pack invocation",
  );
  assert.equal(
    receipt.pack?.successfulRealPackInvocations,
    1,
    "candidate pack receipt must bind exactly one successful real npm pack invocation",
  );
  assert.equal(path.resolve(receipt.artifact?.path ?? ""), candidate, "candidate receipt path drift");
  assert.equal(path.resolve(receipt.pack?.actualPackJson ?? ""), actualPackJson, "actual-pack path drift");
  assert.equal(
    receipt.pack?.actualPackJsonSha256,
    sha256(actualPackBytes),
    "actual-pack receipt identity drift",
  );
  verifyPackProcessOutput(receipt, actualPackBytes);
  assert.equal(path.resolve(receipt.staging?.receipt ?? ""), stageReceipt, "stage receipt path drift");
  assert.equal(receipt.staging?.receiptSha256, sha256(stageRead.bytes), "stage receipt identity drift");

  assert.equal(stage.schema, "cdr3po.controlled-package-stage/1", "stage receipt schema drift");
  assert.equal(stage.package?.name, FINAL_PACKAGE, "stage package name drift");
  assert.equal(stage.package?.version, FINAL_VERSION, "stage package version drift");
  assert.equal(stage.package?.researchOnly, true, "stage research-only policy drift");
  assert.equal(stage.package?.publicationStatus, PUBLICATION_STATUS, "stage publication policy drift");
  assert.ok(Array.isArray(stage.paths), "stage packed paths are missing");
  assert.ok(Array.isArray(stage.stagingPaths), "stage-only paths are missing");
  assert.ok(Array.isArray(stage.files), "stage file inventory is missing");
  assert.equal(new Set(stage.paths).size, stage.paths.length, "stage packed paths are duplicated");
  assert.equal(
    new Set([...stage.paths, ...stage.stagingPaths]).size,
    stage.paths.length + stage.stagingPaths.length,
    "stage paths overlap",
  );
  assert.deepEqual(receipt.workspace, workspace, "candidate workspace binding drift");
  assert.deepEqual(stage.workspace, workspace, "stage workspace binding drift");
  const storage = { workspace };
  assert.deepEqual(receipt.source, stage.source, "candidate/stage source provenance drift");
  const packClaim = verifySealedPackClaim(receipt, stage, { approvePath, fixtureClaimRoot });
  assert.equal(receipt.source?.workingTreeClean, true, "candidate source is not clean");
  assert.equal(receipt.source?.untrackedFiles, 0, "candidate source contains untracked files");
  assert.match(receipt.source?.commit ?? "", /^[0-9a-f]{40}$/u, "candidate source commit is malformed");
  assert.match(receipt.source?.tree ?? "", /^[0-9a-f]{40}$/u, "candidate source tree is malformed");
  assert.ok(typeof receipt.source?.repository === "string" && receipt.source.repository.length > 0);
  assert.ok(receipt.toolchain && typeof receipt.toolchain === "object" && !Array.isArray(receipt.toolchain));
  for (const name of ["bun", "cargo", "chrome", "node", "npm", "pixi", "rustc", "wasmTools"]) {
    assert.ok(
      typeof receipt.toolchain[name] === "string" && receipt.toolchain[name].length > 0,
      `candidate toolchain identity is missing: ${name}`,
    );
  }
  browserChromeIdentity(receipt.toolchain.chrome);

  assert.equal(receipt.policy?.researchOnly, true, "candidate research-only policy drift");
  assert.equal(receipt.policy?.publicationStatus, PUBLICATION_STATUS, "candidate publication policy drift");
  assert.equal(receipt.policy?.useLimitation, USE_LIMITATION, "candidate use-limitation drift");

  assert.equal(contract.schema, QUALIFICATION_CONTRACT_SCHEMA, "qualification contract schema drift");
  assert.equal(contract.fixture, undefined, "synthetic qualification contract is forbidden");
  assert.equal(
    path.resolve(contract.candidate?.tarball_path ?? ""),
    candidate,
    "qualification contract candidate path drift",
  );
  assert.equal(
    path.resolve(contract.candidate?.receipt_path ?? ""),
    candidateReceipt,
    "qualification contract candidate-receipt path drift",
  );
  assert.equal(
    path.resolve(contract.candidate?.stage_receipt_path ?? ""),
    stageReceipt,
    "qualification contract stage-receipt path drift",
  );
  assert.equal(
    path.resolve(contract.candidate?.actual_pack_path ?? ""),
    actualPackJson,
    "qualification contract actual-pack path drift",
  );
  assert.deepEqual(
    contract.candidate?.receipt,
    measure(candidateReceipt),
    "qualification contract candidate-receipt identity drift",
  );
  assert.deepEqual(
    contract.candidate?.stage_receipt,
    measure(stageReceipt),
    "qualification contract stage-receipt identity drift",
  );
  assert.deepEqual(contract.candidate?.pack_claim, packClaim, "qualification contract pack-claim drift");
  assert.deepEqual(
    contract.candidate?.actual_pack,
    measure(actualPackJson),
    "qualification contract actual-pack identity drift",
  );
  assert.deepEqual(contract.storage, storage, "qualification contract workspace binding drift");
  assert.equal(contract.candidate?.size, artifact.bytes, "qualification contract candidate size drift");
  assert.equal(contract.candidate?.sha256, artifact.sha256, "qualification contract candidate SHA-256 drift");
  assert.deepEqual(contract.source, {
    commit: receipt.source.commit,
    repository: receipt.source.repository,
    tree: receipt.source.tree,
    untracked_files: 0,
    working_tree_clean: true,
  }, "qualification contract source drift");
  assert.equal(contract.runtime?.cdr3po_version, FINAL_VERSION, "qualification contract runtime version drift");
  assert.equal(
    contract.runtime?.query_preparation_policy,
    QUERY_PREPARATION_POLICY,
    "qualification contract query policy drift",
  );
  assert.equal(
    contract.runtime?.runtime_limit_policy,
    RUNTIME_LIMIT_POLICY,
    "qualification contract limit policy drift",
  );
  assert.equal(contract.suites?.["acgt-regression"]?.corpus?.records, 300, "qualification contract ACGT row count drift");
  assert.equal(
    contract.suites?.["ambiguity-conformance"]?.corpus?.records,
    264,
    "qualification contract ambiguity row count drift",
  );
  assert.equal(contract.adapter_mutation_matrix?.cases, 146, "qualification contract mutation count drift");
  assert.deepEqual(
    contract.adapter_mutation_matrix?.surfaces,
    ["direct-annotator", "worker-annotator"],
    "qualification contract mutation surface drift",
  );
  assert.ok(
    receipt.toolchainExact && typeof receipt.toolchainExact === "object" && !Array.isArray(receipt.toolchainExact),
    "candidate receipt toolchainExact is missing",
  );
  assert.deepEqual(
    contract.toolchain_exact,
    receipt.toolchainExact,
    "qualification contract toolchain_exact drift",
  );
  assert.ok(
    Array.isArray(contract.runtime_libraries),
    "qualification contract runtime_libraries must be an array",
  );
  verifyProductionLineage(contract.lineage, contract.source, contract.source_reconciliation);

  assert.equal(preparation.schema, PREPARATION_RECEIPT_SCHEMA, "preparation receipt schema drift");
  assert.equal(preparation.fixture, false, "synthetic preparation receipt is forbidden");
  assert.equal(
    preparation.status,
    "EXACT_CANDIDATE_PREPARATION_READY",
    "preparation receipt status drift",
  );
  assert.deepEqual(
    preparation.contract,
    { path: qualificationContract, ...measure(qualificationContract) },
    "preparation receipt qualification-contract binding drift",
  );
  assert.deepEqual(preparation.storage, storage, "preparation receipt workspace binding drift");
  for (const [name, expected] of Object.entries({
    actual_pack: { path: actualPackJson, ...measure(actualPackJson) },
    artifact: { path: candidate, bytes: artifact.bytes, sha256: artifact.sha256 },
    receipt: { path: candidateReceipt, ...measure(candidateReceipt) },
    stage_receipt: { path: stageReceipt, ...measure(stageReceipt) },
  })) {
    const label = name.replaceAll("_", " ");
    assert.deepEqual(preparation.candidate?.[name], expected, `preparation receipt ${label} drift`);
  }
  assert.deepEqual(preparation.source, contract.source, "preparation receipt source drift");
  assert.deepEqual(
    preparation.source_reconciliation,
    contract.source_reconciliation,
    "preparation receipt source reconciliation drift",
  );
  assert.deepEqual(preparation.lineage, contract.lineage, "preparation receipt lineage drift");
  assert.deepEqual(preparation.policy, contract.policy, "preparation receipt policy drift");
  assert.deepEqual(
    preparation.tooling,
    {
      builder: contract.toolchain?.qualification_builder,
      git: contract.toolchain?.git,
      prepare: contract.toolchain?.preparation_script,
    },
    "preparation receipt tooling binding drift",
  );
  validateGitIdentity(preparation.tooling.git, "preparation receipt Git identity");
  const source = {
    commit: contract.source.commit,
    git: { ...preparation.tooling.git, environment: QUALIFICATION_PROCESS_ENVIRONMENT },
    repository: contract.source.repository,
    tree: contract.source.tree,
    untrackedFiles: contract.source.untracked_files,
    workingTreeClean: contract.source.working_tree_clean,
  };
  assert.deepEqual(receipt.source, source, "candidate receipt source attestation drift");
  assert.equal(preparation.package?.name, FINAL_PACKAGE, "preparation receipt package name drift");
  assert.equal(preparation.package?.version, FINAL_VERSION, "preparation receipt package version drift");
  assert.equal(preparation.package?.files, stage.paths.length, "preparation receipt package file count drift");
  validateMeasurement(preparation.package?.manifest, "preparation receipt manifest identity");
  validateMeasurement(preparation.package?.wasm, "preparation receipt WASM identity");
  assert.deepEqual(
    measure(preparation.package.manifest.path),
    { bytes: preparation.package.manifest.bytes, sha256: preparation.package.manifest.sha256 },
    "preparation receipt manifest bytes drift",
  );
  assert.deepEqual(
    measure(preparation.package.wasm.path),
    { bytes: preparation.package.wasm.bytes, sha256: preparation.package.wasm.sha256 },
    "preparation receipt WASM bytes drift",
  );

  assert.ok(Array.isArray(actualPack) && actualPack.length === 1, "raw actual npm pack JSON must have one record");
  const packRecord = actualPack[0];
  assert.ok(packRecord && typeof packRecord === "object" && !Array.isArray(packRecord));
  assert.ok(Array.isArray(packRecord.files), "raw actual npm pack file inventory is missing");
  assert.equal(packRecord.files.length, packRecord.entryCount, "raw actual npm pack file count drift");
  assert.equal(packRecord.name, FINAL_PACKAGE, "raw actual npm pack package drift");
  assert.equal(packRecord.version, FINAL_VERSION, "raw actual npm pack version drift");
  assert.equal(packRecord.filename, path.basename(candidate), "raw actual npm pack filename drift");
  assert.equal(packRecord.size, artifact.bytes, "raw actual npm pack size drift");
  assert.equal(packRecord.shasum, artifact.sha1, "raw actual npm pack shasum drift");
  assert.equal(packRecord.integrity, artifact.integrity, "raw actual npm pack integrity drift");
  assert.equal(packRecord.entryCount, receipt.artifact?.entryCount, "candidate entry-count drift");
  assert.equal(packRecord.unpackedSize, receipt.artifact?.unpackedSize, "candidate unpacked-size drift");

  const archive = readCandidateTarFiles(candidateBytes, { allowedPaths: stage.paths });
  const inventory = tarInventory(archive);
  const expectedPackedPaths = [...stage.paths].sort();
  assert.deepEqual(inventory.paths, expectedPackedPaths, "candidate packed path inventory drift");
  assert.equal(inventory.paths.length, packRecord.entryCount, "candidate tar entry-count drift");
  const stageFiles = new Map(stage.files.map((entry) => [entry.path, entry]));
  const packFiles = new Map(packRecord.files.map((entry) => [entry.path, entry]));
  for (const relative of expectedPackedPaths) {
    const actual = inventory.files[relative];
    const expected = stageFiles.get(relative);
    const packed = packFiles.get(relative);
    assert.ok(expected, `stage digest missing for ${relative}`);
    assert.ok(packed, `raw actual npm pack entry missing for ${relative}`);
    assert.equal(actual.bytes, expected.bytes, `candidate bytes drift: ${relative}`);
    assert.equal(actual.sha256, expected.sha256, `candidate SHA-256 drift: ${relative}`);
    assert.equal(packed.size, expected.bytes, `raw actual npm pack size drift: ${relative}`);
    assert.equal(packed.mode, archive.get(relative).mode, `raw actual npm pack mode drift: ${relative}`);
  }
  const packedWasm = inventory.files[PACKED_WASM_PATH];
  validateMeasurement(packedWasm, "candidate packed WASM identity");
  const packedWasmIdentity = {
    bytes: packedWasm.bytes,
    sha256: packedWasm.sha256,
  };
  assert.deepEqual(
    { bytes: preparation.package.wasm.bytes, sha256: preparation.package.wasm.sha256 },
    packedWasmIdentity,
    "preparation receipt WASM drift against packed candidate",
  );
  const packedManifest = inventory.files["references/manifest.json"];
  validateMeasurement(packedManifest, "candidate packed manifest identity");
  assert.deepEqual(
    { bytes: preparation.package.manifest.bytes, sha256: preparation.package.manifest.sha256 },
    { bytes: packedManifest.bytes, sha256: packedManifest.sha256 },
    "preparation receipt manifest drift against packed candidate",
  );
  verifyApprovedPackedWasm(receipt, packedWasmIdentity);
  const buildReceipt = verifyPreparedSourceBuild(contract, preparation, preparationReceipt, packedWasmIdentity, { approvePath });

  const packageJson = JSON.parse(decodeUtf8(inventory.contents.get("package.json"), "packed package.json"));
  assert.equal(packageJson.name, FINAL_PACKAGE, "packed package name drift");
  assert.equal(packageJson.version, FINAL_VERSION, "packed package version drift");
  assert.equal(packageJson.cdr3po?.researchOnly, true, "packed research-only policy drift");
  assert.equal(packageJson.cdr3po?.publicationStatus, PUBLICATION_STATUS, "packed publication policy drift");
  assert.equal(packageJson.cdr3po?.useLimitation, USE_LIMITATION, "packed use limitation drift");
  const buildInfo = JSON.parse(
    decodeUtf8(inventory.contents.get("npm/dist/build-info.json"), "packed build-info.json"),
  );
  assert.equal(buildInfo.schema, "cdr3po.package-build/1", "packed build-info schema drift");
  assert.equal(buildInfo.packageVersion, FINAL_VERSION, "packed build-info version drift");
  const manifest = JSON.parse(
    decodeUtf8(inventory.contents.get("references/manifest.json"), "packed reference manifest"),
  );
  assert.equal(manifest.package?.name, FINAL_PACKAGE, "packed manifest package drift");
  assert.equal(manifest.package?.version, FINAL_VERSION, "packed manifest version drift");
  assert.equal(manifest.packageVersion, FINAL_VERSION, "packed manifest packageVersion drift");
  assert.equal(manifest.publication?.status, PUBLICATION_STATUS, "packed manifest publication drift");
  assert.equal(manifest.publication?.researchOnly, true, "packed manifest research-only drift");

  assert.equal(report.schema, "cdr3po.candidate-qualification-evidence/1", "qualification report schema drift");
  assert.equal(report.status, "QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED", "qualification report status drift");
  assert.equal(report.fixture, false, "synthetic qualification report is forbidden");
  assert.deepEqual(report.storage, storage, "qualification report workspace binding drift");
  assert.deepEqual(report.build_receipt, buildReceipt, "qualification report source build receipt drift");
  assert.equal(report.candidate?.artifact?.package, FINAL_PACKAGE, "qualification package drift");
  assert.equal(report.candidate?.artifact?.version, FINAL_VERSION, "qualification version drift");
  assert.equal(report.candidate?.artifact?.bytes, artifact.bytes, "qualification candidate size drift");
  assert.equal(report.candidate?.artifact?.sha1, artifact.sha1, "qualification candidate SHA-1 drift");
  assert.equal(report.candidate?.artifact?.sha256, artifact.sha256, "qualification candidate SHA-256 drift");
  assert.equal(report.candidate?.artifact?.sha512, artifact.sha512, "qualification candidate SHA-512 drift");
  assert.equal(report.candidate?.artifact?.integrity, artifact.integrity, "qualification integrity drift");
  assert.equal(report.candidate?.actual_pack?.sha256, sha256(actualPackBytes), "qualification actual-pack drift");
  assert.equal(report.candidate?.receipt?.sha256, sha256(receiptRead.bytes), "qualification receipt drift");
  assert.equal(report.candidate?.stage_receipt?.sha256, sha256(stageRead.bytes), "qualification stage drift");
  assert.deepEqual(
    report.contract,
    measure(qualificationContract),
    "qualification contract report identity drift",
  );
  assert.deepEqual(
    report.preparation_receipt,
    measure(preparationReceipt),
    "preparation receipt report identity drift",
  );
  assert.deepEqual(report.lineage, contract.lineage, "qualification report lineage drift");
  assert.deepEqual(report.source, {
    commit: receipt.source.commit,
    repository: receipt.source.repository,
    tree: receipt.source.tree,
    untracked_files: 0,
    working_tree_clean: true,
  }, "qualification source drift");
  assert.equal(report.runtime?.cdr3po_version, FINAL_VERSION, "qualification runtime version drift");
  assert.equal(
    report.runtime?.query_preparation_policy,
    QUERY_PREPARATION_POLICY,
    "qualification query policy drift",
  );
  assert.equal(report.runtime?.runtime_limit_policy, RUNTIME_LIMIT_POLICY, "qualification limit policy drift");
  for (const name of ["bun", "cargo", "chrome", "node", "npm", "pixi", "rustc", "wasmTools"]) {
    assert.equal(report.tooling?.[name], receipt.toolchain[name], `qualification toolchain drift: ${name}`);
  }
  assert.equal(report.authorization?.publication_authorized, false, "qualification publication authorization drift");
  assert.equal(report.authorization?.redistribution_authorized, false, "qualification redistribution authorization drift");
  assert.equal(report.authorization?.publication_status, PUBLICATION_STATUS, "qualification publication status drift");
  assert.equal(report.trust4_oracle_parity?.passed, true, "TRUST4 parity did not pass");
  assert.equal(report.cross_target_conformance?.passed, true, "cross-target conformance did not pass");
  assert.equal(report.sealed_candidate_execution?.passed, true, "sealed-candidate execution did not pass");
  assert.equal(report.sealed_candidate_execution?.adapter_mutation_matrix?.survivors, 0, "adapter mutants survived");
  assert.equal(
    report.sealed_candidate_execution?.adapter_mutation_matrix?.cases,
    146,
    "adapter mutation case count drift",
  );
  assert.equal(
    report.sealed_candidate_execution?.adapter_mutation_matrix?.total_executions,
    292,
    "adapter mutation execution count drift",
  );
  const adapterMutationEvidence = report.sealed_candidate_execution?.adapter_mutation_matrix?.evidence;
  validateMeasurement(adapterMutationEvidence, "adapter mutation evidence identity");
  const adapterMutationEvidencePath = path.join(
    path.dirname(qualificationReport),
    "adapter-mutation-matrix.json",
  );
  assert.deepEqual(
    measure(adapterMutationEvidencePath),
    { bytes: adapterMutationEvidence.bytes, sha256: adapterMutationEvidence.sha256 },
    "adapter mutation evidence bytes drift",
  );
  assert.equal(report.totals?.mismatches, 0, "qualification mismatches are nonzero");
  assert.equal(report.totals?.unknown_warnings, 0, "qualification unknown warnings are nonzero");
  assert.equal(report.totals?.rows, 300, "qualification ACGT row count drift");
  assert.equal(report.suites?.["ambiguity-conformance"]?.totals?.rows, 264, "ambiguity row count drift");
  assert.equal(report.totals?.surfaces, 4, "qualification surface count drift");
  assert.equal(report.totals?.runs_per_surface, 2, "qualification run-count drift");
  assert.equal(report.totals?.strata, 6, "qualification stratum count drift");
  assert.equal(report.totals?.suite_rows, 564, "qualification suite row count drift");
  assert.equal(
    report.totals?.field_comparisons,
    EXPECTED_FIELD_COMPARISONS,
    "qualification field-comparison count drift",
  );
  assert.deepEqual(
    report.trust4_oracle_parity?.compared_fields,
    FROZEN_AIRR_FIELDS,
    "qualification frozen comparator fields drift",
  );
  assert.equal(
    report.trust4_oracle_parity?.all_rows_all_fields_match,
    true,
    "qualification all-row/all-field parity drift",
  );
  assert.deepEqual(report.contract_validation, {
    passed: true,
    all_records_checked: true,
    malformed_records: 0,
    record_schema: "cdr3po.annotation/3",
    provenance_schema: "cdr3po.annotation-provenance/2",
    query_fields_checked: [],
  }, "qualification annotation contract drift");
  assert.equal(report.determinism?.all_surfaces_byte_identical, true, "qualification determinism drift");
  assert.equal(report.determinism?.runs_per_surface, 2, "qualification determinism run-count drift");
  assert.equal(report.distribution_qualification?.established, false, "candidate report improperly claims Distribution Qualification");
  assert.equal(
    report.distribution_qualification?.reason,
    "CLEAN_CONSUMER_ENVIRONMENT_VALIDATION_REQUIRED",
    "candidate distribution boundary drift",
  );
  assert.equal(report.limitations?.research_only, true, "qualification research-only limitation drift");
  assert.equal(report.limitations?.publication_authorized, false, "qualification publication limitation drift");
  assert.equal(report.limitations?.clinical_use_validated, false, "qualification clinical limitation drift");
  // Synthetic claim-root tests use a reduced contract without oracle files.
  if (fixtureClaimRoot === undefined || Object.values(contract.suites).some(suite => suite.oracle)) {
    verifyOracleHandoff(contract, report, read);
  }
  assert.equal(report.suites?.["acgt-regression"]?.totals?.rows, 300, "ACGT suite row count drift");
  assert.equal(report.suites?.["acgt-regression"]?.totals?.strata, 6, "ACGT suite stratum count drift");
  for (const suiteName of ["acgt-regression", "ambiguity-conformance"]) {
    const suite = report.suites?.[suiteName];
    assert.equal(suite?.cross_target_conformance?.passed, true, `${suiteName} cross-target conformance failed`);
    assert.equal(suite?.determinism?.all_surfaces_byte_identical, true, `${suiteName} determinism drift`);
    assert.equal(suite?.determinism?.runs_per_surface, 2, `${suiteName} run-count drift`);
    assert.equal(suite?.trust4_oracle_parity?.passed, true, `${suiteName} TRUST4 parity failed`);
    assert.equal(suite?.totals?.mismatches, 0, `${suiteName} mismatches are nonzero`);
    assert.equal(suite?.totals?.unknown_warnings, 0, `${suiteName} unknown warnings are nonzero`);
    assert.equal(suite?.totals?.surfaces, 4, `${suiteName} surface count drift`);
    assert.equal(
      suite?.totals?.field_comparisons,
      suite.totals.rows * 4 * 2 * FROZEN_AIRR_FIELDS.length,
      `${suiteName} field-comparison count drift`,
    );
    assert.deepEqual(
      suite?.trust4_oracle_parity?.compared_fields,
      FROZEN_AIRR_FIELDS,
      `${suiteName} frozen comparator fields drift`,
    );
    assert.equal(
      suite?.trust4_oracle_parity?.all_rows_all_fields_match,
      true,
      `${suiteName} all-row/all-field parity drift`,
    );
    for (const surfaceName of ["rust-library", "native-cli", "direct-annotator", "worker-annotator"]) {
      const surface = suite?.surfaces?.[surfaceName];
      assert.ok(surface, `${suiteName} surface is missing: ${surfaceName}`);
      assert.equal(surface.runs?.length, 2, `${suiteName} ${surfaceName} run-count drift`);
      assert.equal(surface.records, suite.totals.rows, `${suiteName} ${surfaceName} record count drift`);
      if (surfaceName === "direct-annotator" || surfaceName === "worker-annotator") {
        assert.equal(surface.lifecycle?.disposed, true, `${suiteName} ${surfaceName} was not disposed`);
        assert.equal(surface.lifecycle?.completed, true, `${suiteName} ${surfaceName} did not complete`);
        assert.equal(surface.lifecycle?.initialized, true, `${suiteName} ${surfaceName} did not initialize`);
        assert.equal(surface.lifecycle?.unsettled, 0, `${suiteName} ${surfaceName} left unsettled work`);
        assert.deepEqual(surface.lifecycle?.failures, [], `${suiteName} ${surfaceName} lifecycle failures are nonempty`);
      }
      for (const run of surface.runs) {
        validateMeasurement(run.record_aggregate, `${suiteName} ${surfaceName} record aggregate`);
        validateMeasurement(run.run_output, `${suiteName} ${surfaceName} run output`);
      }
    }
  }

  const summary = decodeUtf8(summaryBytes, "qualification summary");
  for (const required of [
    artifact.sha256,
    sha256(reportRead.bytes),
    sha256(contractRead.bytes),
    sha256(preparationRead.bytes),
    buildReceipt.sha256,
    receipt.source.commit,
    receipt.source.tree,
    contract.lineage.accepted_sources.runtime_limits.commit,
    contract.lineage.accepted_sources.runtime_limits.tree,
    contract.lineage.accepted_sources.iupac_query_preparation.commit,
    contract.lineage.accepted_sources.iupac_query_preparation.tree,
    contract.lineage.handoff.policy,
    PUBLICATION_STATUS,
    "Publication authorized: **no**.",
    "Redistribution authorized: **no**.",
  ]) {
    assert.ok(summary.includes(required), `qualification summary is missing ${required}`);
  }

  return Object.freeze({
    schema: "cdr3po.final-candidate-binding/1",
    status: "FINAL_13_QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED",
    workspace,
    candidate: {
      path: candidate,
      filename: path.basename(candidate),
      package: FINAL_PACKAGE,
      version: FINAL_VERSION,
      ...artifact,
      entryCount: packRecord.entryCount,
      unpackedSize: packRecord.unpackedSize,
    },
    source,
    policy: {
      researchOnly: true,
      useLimitation: USE_LIMITATION,
      publicationStatus: PUBLICATION_STATUS,
      externalDistributionAuthorized: false,
      publicationAuthorized: false,
      redistributionAuthorized: false,
      queryPreparationPolicy: QUERY_PREPARATION_POLICY,
      runtimeLimitPolicy: RUNTIME_LIMIT_POLICY,
    },
    lineage: contract.lineage,
    evidence: {
      candidateReceipt: { path: candidateReceipt, ...measure(candidateReceipt) },
      stageReceipt: { path: stageReceipt, ...measure(stageReceipt) },
      actualPackJson: { path: actualPackJson, ...measure(actualPackJson) },
      packClaim,
      qualificationContract: { path: qualificationContract, ...measure(qualificationContract) },
      preparationReceipt: { path: preparationReceipt, ...measure(preparationReceipt) },
      sourceBuildReceipt: buildReceipt,
      qualificationReport: { path: qualificationReport, ...measure(qualificationReport) },
      qualificationSummary: { path: qualificationSummary, ...measure(qualificationSummary) },
    },
    inventory: {
      paths: inventory.paths,
      contents: inventory.contents,
      files: inventory.files,
      sha256: Object.fromEntries(
        inventory.paths.map((relative) => [relative, inventory.files[relative].sha256]),
      ),
      bytes: Object.fromEntries(
        inventory.paths.map((relative) => [relative, inventory.files[relative].bytes]),
      ),
    },
    manifest,
    packageJson,
    toolchain: receipt.toolchain,
  });
}

export function browserCandidateContract(binding) {
  const chrome = browserChromeIdentity(binding.toolchain.chrome);
  return {
    candidate: {
      bytes: binding.candidate.bytes,
      filename: binding.candidate.filename,
      integrity: binding.candidate.integrity,
      package: binding.candidate.package,
      sha256: binding.candidate.sha256,
      version: binding.candidate.version,
    },
    policy: {
      publicationStatus: binding.policy.publicationStatus,
      researchOnly: true,
      useLimitation: binding.policy.useLimitation,
    },
    receipt: {
      schema: "cdr3po.candidate-receipt/1",
      sha256: binding.evidence.candidateReceipt.sha256,
      status: "CANDIDATE_SEALED_LOCAL_BYTES_PUBLICATION_BLOCKED",
    },
    schema: "cdr3po.browser-candidate-contract/1",
    source: binding.source,
    toolchain: {
      chromePath: chrome.path,
      chromeVersion: chrome.version,
      playwright: "1.58.0",
    },
  };
}

export function browserInstalledInventory(binding) {
  return {
    schema: "cdr3po.browser-installed-inventory/1",
    package: binding.candidate.package,
    version: binding.candidate.version,
    candidateSha256: binding.candidate.sha256,
    receiptSha256: binding.evidence.candidateReceipt.sha256,
    source: { commit: binding.source.commit, tree: binding.source.tree },
    paths: binding.inventory.paths,
    sha256: binding.inventory.sha256,
  };
}

export function inspectCandidateTarball(candidateBytes) {
  return tarInventory(readCandidateTarFiles(candidateBytes));
}

function tarInventory(archive) {
  const contents = new Map([...archive].map(([name, { bytes }]) => [name, Buffer.from(bytes)]));
  const files = Object.fromEntries([...contents].map(([name, bytes]) => [name, { bytes: bytes.length, sha256: sha256(bytes) }]));
  return Object.freeze({ contents, files: Object.freeze(files), paths: Object.freeze([...contents.keys()].sort()) });
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function verifyProductionLineage(lineage, source, reconciliation) {
  assert.equal(lineage?.schema, FINAL_LINEAGE_SCHEMA, "final lineage schema drift");
  assert.equal(lineage?.mode, "production", "final lineage mode drift");
  assert.equal(
    lineage.accepted_sources?.runtime_limits?.commit,
    ACCEPTED_RUNTIME_LIMITS_COMMIT,
    "accepted runtime-limits lineage commit drift",
  );
  assert.equal(
    lineage.accepted_sources?.runtime_limits?.policy,
    RUNTIME_LIMIT_POLICY,
    "accepted runtime-limits lineage policy drift",
  );
  assert.equal(
    lineage.accepted_sources?.iupac_query_preparation?.commit,
    ACCEPTED_IUPAC_COMMIT,
    "accepted IUPAC lineage commit drift",
  );
  assert.equal(
    lineage.accepted_sources?.iupac_query_preparation?.policy,
    QUERY_PREPARATION_POLICY,
    "accepted IUPAC lineage policy drift",
  );
  for (const [label, value] of [
    ["accepted runtime-limits tree", lineage.accepted_sources?.runtime_limits?.tree],
    ["accepted IUPAC tree", lineage.accepted_sources?.iupac_query_preparation?.tree],
    ["final candidate commit", lineage.final_candidate?.commit],
    ["final candidate tree", lineage.final_candidate?.tree],
  ]) {
    assert.match(value ?? "", /^[0-9a-f]{40}$/u, `${label} is malformed`);
  }
  assert.equal(lineage.final_candidate?.issue, 13, "final candidate issue lineage drift");
  assert.equal(lineage.final_candidate?.commit, source.commit, "final candidate lineage commit drift");
  assert.equal(lineage.final_candidate?.tree, source.tree, "final candidate lineage tree drift");
  assert.deepEqual(
    lineage.final_candidate?.qualification_integration_base,
    reconciliation?.integration_base,
    "final candidate lineage integration-base drift",
  );
  assert.equal(lineage.handoff?.from_issue, 13, "handoff source issue drift");
  assert.equal(lineage.handoff?.to_issue, 14, "handoff destination issue drift");
  assert.equal(lineage.handoff?.policy, FINAL_HANDOFF_POLICY, "handoff policy drift");
  assert.equal(
    lineage.handoff?.candidate_bytes,
    "exact-sealed-candidate-no-rebuild",
    "handoff candidate-byte policy drift",
  );
  assert.equal(
    lineage.handoff?.preparation_receipt,
    "exact-required-measured-input",
    "handoff preparation-receipt policy drift",
  );
  assert.equal(
    lineage.handoff?.qualification_contract,
    "exact-required-measured-input",
    "handoff qualification-contract policy drift",
  );
  assert.equal(lineage.handoff?.publication_status, PUBLICATION_STATUS, "handoff publication drift");
  assert.equal(reconciliation?.passed, true, "qualification source reconciliation did not pass");
  assert.equal(reconciliation?.candidate_source_ancestor, true, "candidate ancestry drift");
  assert.deepEqual(reconciliation?.candidate_source, {
    commit: source.commit,
    tree: source.tree,
  }, "candidate reconciliation source drift");
  assert.deepEqual(reconciliation?.qualification_relevant_drift, [], "qualified source drift is nonempty");
  assert.deepEqual(reconciliation?.unexpected_integration_changes, [], "unexpected integration drift is nonempty");
  assert.ok(
    Array.isArray(reconciliation?.package_source_checks) &&
      reconciliation.package_source_checks.every((entry) => entry?.passed === true),
    "package source reconciliation drift",
  );
  assert.ok(
    Array.isArray(reconciliation?.metadata_checks) &&
      reconciliation.metadata_checks.every((entry) => entry?.passed === true),
    "metadata source reconciliation drift",
  );
  assert.deepEqual(lineage.source_binding, {
    candidate_source: reconciliation.candidate_source,
    candidate_source_ancestor: true,
    integration_base: reconciliation.integration_base,
    metadata_checks_passed: reconciliation.metadata_checks.length,
    package_source_checks_passed: reconciliation.package_source_checks.length,
    qualification_relevant_drift: 0,
    unexpected_integration_changes: 0,
  }, "lineage source-binding evidence drift");
}

function validateMeasurement(value, label) {
  assert.ok(Number.isSafeInteger(value?.bytes) && value.bytes >= 0, `${label} byte length drift`);
  assert.match(value?.sha256 ?? "", /^[0-9a-f]{64}$/u, `${label} SHA-256 drift`);
}

function validateGitIdentity(value, label) {
  assert.deepEqual(
    Object.keys(value ?? {}).sort(),
    ["bytes", "path", "sha256", "version"],
    `${label} keys drift`,
  );
  validateMeasurement(value, label);
  assert.ok(path.isAbsolute(value.path), `${label} path must be absolute`);
  assert.match(
    value.version,
    /^git version \d+(?:\.\d+)+(?:[.-][0-9A-Za-z]+)*$/u,
    `${label} version drift`,
  );
}
