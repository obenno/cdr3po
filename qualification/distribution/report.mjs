import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  ACCEPTED_IUPAC_COMMIT,
  ACCEPTED_RUNTIME_LIMITS_COMMIT,
  decodeUtf8,
  FINAL_HANDOFF_POLICY,
  FINAL_PACKAGE,
  FINAL_TARBALL,
  FINAL_VERSION,
  PUBLICATION_STATUS,
  canonicalJson,
} from './binding.mjs';
import { verifyInstalledProfileEvidence } from './consumer.mjs';
import {
  NETWORK_CONFINEMENT_EXECUTABLES,
  NETWORK_CONFINEMENT_EXECUTABLE_IDENTITIES,
} from './network-confinement.mjs';
import {
  descriptorPath,
  freezeDirectory,
  identityForBytes,
  openDirectoryPath,
  openRegularFilePath,
  readBoundedFileDescriptor,
} from '../controlled-files.mjs';
import { assertWorkspacePaths, identifyWorkspace, isOutsidePath } from './storage-control.mjs';

export const DISTRIBUTION_REPORT_SCHEMA = 'cdr3po.distribution-qualification/1';
export const DISTRIBUTION_REPORT_STATUS =
  'DISTRIBUTION_CHECKS_PASSED_FREEZE_PENDING';
export const DISTRIBUTION_COMPLETED_EVIDENCE_STATUS =
  'DISTRIBUTION_COMPLETION_CORE_READY_TERMINAL_ENVELOPE_PENDING';
export const DISTRIBUTION_TERMINAL_EVIDENCE_STATUS =
  'DISTRIBUTION_QUALIFIED_CONTROLLED_PUBLICATION_BLOCKED';
const SUMMARY_FREEZE_PENDING = 'controlled evidence freeze: **pending terminal verification**';
const SUMMARY_COMPLETION_AUTHORITY =
  'Only the verified `terminal-evidence-envelope.json` attests completed Distribution Qualification.';
export const FREEZE_RECORD_SCHEMA = 'cdr3po.controlled-candidate-freeze/1';
export const POST_FREEZE_ATTESTATION_SCHEMA =
  'cdr3po.controlled-candidate-post-freeze-attestation/1';
export const STORAGE_FREEZE_PLAN_SCHEMA = 'cdr3po.distribution-storage-freeze-plan/1';
export const FINAL_ARTIFACT_MANIFEST_SCHEMA = 'cdr3po.distribution-final-artifact-manifest/1';
export const COMPLETED_EVIDENCE_IDENTITY_SCHEMA = 'cdr3po.distribution-completed-evidence/1';
export const TERMINAL_EVIDENCE_ENVELOPE_SCHEMA = 'cdr3po.distribution-terminal-evidence-envelope/1';

const TERMINAL_CHECKSUM_SIDECAR_TARGETS = Object.freeze([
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
]);
const MAX_EVIDENCE_FILE_BYTES = 64 * 1024 * 1024;

const COMPONENT_CLOSURE = 'APPROVED_FOR_PUBLIC_NPM';
const LOCAL_FREEZE_STATUS = 'FROZEN_LOCAL_WORKSPACE_PUBLICATION_BLOCKED';
const PUBLICATION_LIMITS = Object.freeze({
  externalDistributionAuthorized: false,
  publicationAuthorized: false,
  publicationStatus: PUBLICATION_STATUS,
  redistributionAuthorized: false,
});
const REPORT_AUTHORIZATION = Object.freeze({
  ...PUBLICATION_LIMITS,
  componentRightsClosure: true,
  writtenRedistributionClarification: false,
});
const INVALIDATION_RULE =
  'Any candidate byte, final #13 qualification input, #14 toolchain/lock/browser/audit rule, generated #14 evidence, or workspace path, device or inode change invalidates the dependent record and requires the applicable complete successor rerun; accepted historical evidence is never overwritten.';

function measuredWorkspace(identity) {
  assert.equal(typeof identity?.root, 'string', 'qualification workspace root is missing');
  const measured = identifyWorkspace(identity.root);
  assert.deepEqual(identity, measured, 'qualification workspace shape or root identity changed');
  return measured;
}

export function buildDistributionReport({
  binding,
  bindingRecord,
  storageControl: workspace,
  storageFreeze,
  commands,
  commandReadAudit,
  consumers,
  browser,
  inventory,
  leakAudit,
  metadataAndRightsAudit,
  noUploadAudit,
  generatedEvidenceLeakAudit,
  toolchains,
  checks,
  startedAt,
  checksCompletedAt,
}) {
  assert.equal(leakAudit.status, 'passed', 'leak audit did not pass');
  assert.equal(metadataAndRightsAudit.status, 'passed', 'metadata/rights audit did not pass');
  assert.equal(noUploadAudit.status, 'passed', 'no-upload audit did not pass');
  assert.equal(generatedEvidenceLeakAudit.status, 'passed', 'generated-evidence leak audit did not pass');
  assert.equal(consumers.npm?.status, 'passed', 'npm consumer did not pass');
  assert.equal(consumers.bun?.status, 'passed', 'Bun consumer did not pass');
  assert.equal(browser?.status, 'passed', 'browser qualification did not pass');
  const measured = measuredWorkspace(workspace);
  assert.deepEqual(measured, binding.workspace, 'distribution candidate workspace binding drift');
  assert.equal(
    storageFreeze?.status,
    LOCAL_FREEZE_STATUS,
    'distribution storage-freeze result is missing',
  );
  validateNetworkConfinementToolchains(toolchains);
  validateDistributionExecutableToolchains(toolchains);
  const phaseChecks = Object.freeze([...(Array.isArray(checks) ? checks : [])]);
  assert.ok(phaseChecks.length > 0, 'distribution phase checks are missing');
  assert.ok(phaseChecks.every((check) => check.status === 'passed'), 'distribution phase check failed');
  const requiredPhases = [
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
  ];
  assert.deepEqual(
    phaseChecks.map((check) => check.phase),
    requiredPhases,
    'distribution candidate re-attestation phases drift',
  );
  const report = {
    authorization: REPORT_AUTHORIZATION,
    browser,
    candidate: binding.candidate,
    candidateBinding: bindingRecord,
    candidateToolchain: binding.toolchain,
    commands,
    commandReadAudit,
    consumers,
    checksCompletedAt,
    inventory,
    invalidation: invalidationContract({
      binding,
      workspace: measured,
      toolchains,
      commands,
      commandReadAudit,
      consumers,
      browser,
      inventory,
      leakAudit,
      metadataAndRightsAudit,
      noUploadAudit,
      generatedEvidenceLeakAudit,
    }),
    leakAudit,
    generatedEvidenceLeakAudit,
    limitations: {
      clinicalUseValidated: false,
      ecosystemCompatibilityClaimed: false,
      exactRecordedEnvironmentsOnly: true,
      researchOnly: true,
      rightsClearanceEstablished: false,
      technicalQualificationSatisfiesRightsGates: false,
    },
    metadataAndRightsAudit,
    noUploadAudit,
    lineage: binding.lineage,
    packEvidence: {
      actualPackJson: binding.evidence.actualPackJson,
      exactlyOneSuccessfulRealPackInvocation: binding.evidence.packClaim?.verified === true,
      packClaim: binding.evidence.packClaim,
      rebuiltOrRepackedByDistributionQualification: false,
      stageReceipt: binding.evidence.stageReceipt,
    },
    policy: {
      componentRights: metadataAndRightsAudit.componentRights,
      publicationStatus: PUBLICATION_STATUS,
      acceptedPackRightsEvidence: true,
    },
    priorQualification: {
      report: binding.evidence.qualificationReport,
      status: 'QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED',
      summary: binding.evidence.qualificationSummary,
      candidateReceipt: binding.evidence.candidateReceipt,
      qualificationContract: binding.evidence.qualificationContract,
      preparationReceipt: binding.evidence.preparationReceipt,
      sourceBuildReceipt: binding.evidence.sourceBuildReceipt,
      stageReceipt: binding.evidence.stageReceipt,
    },
    schema: DISTRIBUTION_REPORT_SCHEMA,
    source: binding.source,
    startedAt,
    status: DISTRIBUTION_REPORT_STATUS,
    workspace: measured,
    storageFreeze,
    reattestations: phaseChecks,
    toolchains,
    totals: {
      checksFailed: 0,
      checksPassed: phaseChecks.length,
      cleanupComplete: true,
      phasesFailed: 0,
      phasesPassed: 7,
    },
  };
  validateDistributionReport(report);
  return Object.freeze(report);
}

export function validateDistributionReport(report) {
  assert.equal(report?.schema, DISTRIBUTION_REPORT_SCHEMA, 'distribution report schema drift');
  assert.deepEqual(Object.keys(report).sort(), [
    'authorization', 'browser', 'candidate', 'candidateBinding', 'candidateToolchain', 'checksCompletedAt',
    'commandReadAudit', 'commands', 'consumers', 'generatedEvidenceLeakAudit', 'invalidation', 'inventory',
    'leakAudit', 'limitations', 'lineage', 'metadataAndRightsAudit', 'noUploadAudit', 'packEvidence', 'policy',
    'priorQualification', 'reattestations', 'schema', 'source', 'startedAt', 'status', 'storageFreeze',
    'toolchains', 'totals', 'workspace',
  ], 'distribution report keys drift');
  assert.equal(report.status, DISTRIBUTION_REPORT_STATUS, 'distribution report status drift');
  measuredWorkspace(report.workspace);
  assert.deepEqual(report.storageFreeze?.workspace, report.workspace, 'distribution freeze workspace drift');
  assert.equal(report.candidate?.package, FINAL_PACKAGE, 'distribution candidate package drift');
  assert.equal(report.candidate?.version, FINAL_VERSION, 'distribution candidate version drift');
  assert.equal(report.candidate?.filename, FINAL_TARBALL, 'distribution candidate filename drift');
  assert.match(report.candidate?.sha256 ?? '', /^[0-9a-f]{64}$/u, 'distribution candidate digest drift');
  assert.equal(report.source?.workingTreeClean, true, 'distribution source is not clean');
  assert.equal(report.source?.untrackedFiles, 0, 'distribution source has untracked files');
  assert.equal(report.lineage?.accepted_sources?.runtime_limits?.commit, ACCEPTED_RUNTIME_LIMITS_COMMIT);
  assert.equal(report.lineage?.accepted_sources?.iupac_query_preparation?.commit, ACCEPTED_IUPAC_COMMIT);
  assert.equal(report.lineage?.final_candidate?.commit, report.source.commit);
  assert.equal(report.lineage?.final_candidate?.tree, report.source.tree);
  assert.equal(report.lineage?.handoff?.policy, FINAL_HANDOFF_POLICY);
  assert.equal(report.lineage?.handoff?.from_issue, 13);
  assert.equal(report.lineage?.handoff?.to_issue, 14);
  assert.equal(report.priorQualification?.status, 'QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED');
  assert.equal(report.packEvidence?.exactlyOneSuccessfulRealPackInvocation, true);
  assert.equal(report.packEvidence?.packClaim?.verified, true, 'distribution pack claim is not verified');
  assert.equal(report.packEvidence?.packClaim?.schema, 'cdr3po.candidate-pack-claim/1');
  assert.match(report.packEvidence?.packClaim?.stage_identity ?? '', /^[0-9a-f]{64}$/u);
  assert.equal(report.packEvidence?.packClaim?.marker?.sha256.length, 64);
  assert.equal(report.packEvidence?.rebuiltOrRepackedByDistributionQualification, false);
  assert.equal(report.packEvidence?.actualPackJson?.sha256.length, 64);
  assert.equal(report.packEvidence?.stageReceipt?.sha256.length, 64);
  assert.equal(report.priorQualification?.candidateReceipt?.sha256.length, 64);
  assert.equal(report.priorQualification?.qualificationContract?.sha256.length, 64);
  assert.equal(report.priorQualification?.preparationReceipt?.sha256.length, 64);
  assert.equal(report.priorQualification?.sourceBuildReceipt?.sha256.length, 64);
  assert.equal(report.priorQualification?.stageReceipt?.sha256.length, 64);
  assert.equal(report.consumers?.npm?.status, 'passed', 'npm distribution consumer failed');
  assert.equal(report.consumers?.bun?.status, 'passed', 'Bun distribution consumer failed');
  for (const runtime of ['npm', 'bun']) {
    verifyInstalledProfileEvidence(report.consumers[runtime].behavior?.exactProfiles, runtime);
  }
  assert.equal(report.browser?.status, 'passed', 'browser distribution consumer failed');
  assert.match(report.browser?.liveInputs?.fixture?.sha256 ?? '', /^[0-9a-f]{64}$/u, 'browser fixture identity drift');
  assert.deepEqual(Object.keys(report.browser.liveInputs.fixture).sort(), ['bytes', 'sha256']);
  assert.equal(report.browser?.npmCacheSeed?.schema, 'cdr3po.browser-npm-cache-seed/1', 'browser npm cache seed schema drift');
  assert.ok(report.browser.npmCacheSeed.entryCount > 0, 'browser npm cache seed is empty');
  assert.equal(
    report.browser.npmCacheSeed.entryCount,
    report.browser.npmCacheSeed.entries?.length,
    'browser npm cache seed entry count drift',
  );
  assert.equal(
    report.browser.npmCacheSeed.fileCount,
    report.browser.npmCacheSeed.entryCount * 2,
    'browser npm cache seed file count drift',
  );
  assert.ok(
    Number.isSafeInteger(report.browser.npmCacheSeed.bytes) && report.browser.npmCacheSeed.bytes > 0,
    'browser npm cache seed size drift',
  );
  assert.match(report.browser.npmCacheSeed.sha256 ?? '', /^[0-9a-f]{64}$/u, 'browser npm cache seed digest drift');
  let npmCacheSeedBytes = 0;
  const npmCacheSeedPaths = new Set();
  for (const [index, entry] of report.browser.npmCacheSeed.entries.entries()) {
    assert.ok(typeof entry.packagePath === 'string' && entry.packagePath.startsWith('node_modules/'), `browser npm cache seed ${index} package path drift`);
    assert.match(entry.resolved ?? '', /^https:\/\/registry\.npmjs\.org\//u, `browser npm cache seed ${index} resolution drift`);
    assert.match(entry.integrity ?? '', /^sha512-[A-Za-z0-9+/]+={0,2}$/u, `browser npm cache seed ${index} integrity drift`);
    for (const kind of ['index', 'content']) {
      const identity = entry[kind];
      assert.ok(
        typeof identity?.path === 'string' && identity.path.startsWith('_cacache/'),
        `browser npm cache seed ${index} ${kind} path drift`,
      );
      assert.equal(
        npmCacheSeedPaths.has(identity.path),
        false,
        `browser npm cache seed duplicates ${identity.path}`,
      );
      npmCacheSeedPaths.add(identity.path);
      assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes > 0, `browser npm cache seed ${index} ${kind} size drift`);
      assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `browser npm cache seed ${index} ${kind} digest drift`);
      npmCacheSeedBytes += identity.bytes;
    }
  }
  assert.equal(npmCacheSeedPaths.size, report.browser.npmCacheSeed.fileCount, 'browser npm cache seed path count drift');
  assert.equal(npmCacheSeedBytes, report.browser.npmCacheSeed.bytes, 'browser npm cache seed aggregate size drift');
  const requiredNodes = [
    'browser',
    'browserInputs',
    'browserLock',
    'candidate',
    'candidateToolchain',
    'commandReadAudit',
    'commands',
    'completedEvidence',
    'completedEvidenceSchema',
    'consumerLocks',
    'consumers',
    'distributionEvidence',
    'distributionReportSchema',
    'finalArtifactManifest',
    'finalArtifactManifestSchema',
    'final13',
    'final13Inputs',
    'freeze',
    'freezeRecordSchema',
    'gates',
    'generatedEvidenceLeakAudit',
    'inventory',
    'leakAudit',
    'metadataAndRightsAudit',
    'noUploadAudit',
    'postFreezeAttestationSchema',
    'sourceAndLineage',
    'workspace',
    'toolchains',
    'terminalEvidence',
    'terminalEvidenceSchema',
  ];
  for (const name of requiredNodes) {
    assert.ok(report.invalidation.nodes?.[name], `distribution invalidation node is missing: ${name}`);
  }
  assert.equal(Object.keys(report.invalidation.nodes).length, requiredNodes.length, 'unexpected distribution invalidation node');
  for (const name of [
    'browser',
    'browserInputs',
    'browserLock',
    'candidateToolchain',
    'commandReadAudit',
    'commands',
    'consumers',
    'consumerLocks',
    'final13Inputs',
    'generatedEvidenceLeakAudit',
    'inventory',
    'leakAudit',
    'metadataAndRightsAudit',
    'noUploadAudit',
    'sourceAndLineage',
    'toolchains',
  ]) {
    assert.match(
      report.invalidation.nodes[name].sha256 ?? '',
      /^[0-9a-f]{64}$/u,
      `distribution invalidation ${name} digest drift`,
    );
  }
  validateInvalidationGraph(report);
  assert.deepEqual(
    Object.keys(report.browser?.liveInputs?.queries ?? {}).sort(),
    ['human-igh.fa', 'mouse-igh.fa'],
    'browser query identity set drift',
  );
  for (const [name, identity] of Object.entries(report.browser.liveInputs.queries)) {
    assert.deepEqual(Object.keys(identity).sort(), ['bytes', 'sha256'], `browser ${name} input identity keys drift`);
    assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes > 0, `browser ${name} input size drift`);
    assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `browser ${name} input digest drift`);
  }
  assert.deepEqual(
    Object.keys(report.browser?.liveInputs?.tooling ?? {}).sort(),
    ['browser_example_playwright.py', 'browser_example_smoke.mjs', 'serve-browser-example.mjs'],
    'browser tooling identity set drift',
  );
  for (const [name, identity] of Object.entries(report.browser.liveInputs.tooling)) {
    assert.deepEqual(Object.keys(identity).sort(), ['bytes', 'sha256'], `browser ${name} tooling identity keys drift`);
    assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes > 0, `browser ${name} tooling size drift`);
    assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `browser ${name} tooling digest drift`);
  }
  assert.equal(report.leakAudit?.status, 'passed', 'distribution leak audit failed');
  assert.equal(report.metadataAndRightsAudit?.status, 'passed', 'metadata/rights audit failed');
  assert.equal(report.noUploadAudit?.status, 'passed', 'no-upload audit failed');
  assert.equal(report.generatedEvidenceLeakAudit?.status, 'passed', 'generated-evidence leak audit failed');
  validateNetworkConfinementToolchains(report.toolchains);
  validateDistributionExecutableToolchains(report.toolchains);
  assert.ok(Array.isArray(report.commands) && report.commands.length > 0, 'distribution command evidence is missing');
  assert.equal(
      report.commandReadAudit?.schema,
    'cdr3po.distribution-command-read-audit/1',
    'distribution command-read audit schema drift',
  );
  assert.equal(report.commandReadAudit?.status, 'passed', 'distribution command-read audit failed');
  assert.equal(report.commandReadAudit?.candidateReadable, true, 'candidate tarball was not readable in confinement');
  assert.equal(report.commandReadAudit?.candidateWritable, false, 'candidate tarball was writable in confinement');
  assert.deepEqual(report.commandReadAudit?.sensitiveSourceExposures, []);
  assert.deepEqual(report.commandReadAudit?.unexpectedRepositoryPaths, []);
  assert.deepEqual(report.commandReadAudit?.unexpectedWritablePaths, []);
  for (const [index, command] of report.commands.entries()) {
    assert.equal(command?.schema, 'cdr3po.distribution-command-result/1', `command ${index} schema drift`);
    assert.ok(Array.isArray(command.argv) && command.argv.length > 0, `command ${index} argv is missing`);
    assert.ok(typeof command.cwd === 'string' && path.isAbsolute(command.cwd), `command ${index} cwd drift`);
    assertContainedOrEqual(
      report.workspace.root,
      command.cwd,
      `command ${index} working directory`,
    );
    assert.ok(
      command.environment && typeof command.environment === 'object' && !Array.isArray(command.environment),
      `command ${index} environment drift`,
    );
    assert.equal(command.exitStatus, 0, `command ${index} exit status drift`);
    for (const stream of ['stdout', 'stderr']) {
      assert.ok(Number.isSafeInteger(command[stream]?.bytes) && command[stream].bytes >= 0, `command ${index} ${stream} size drift`);
      assert.match(command[stream]?.sha256 ?? '', /^[0-9a-f]{64}$/u, `command ${index} ${stream} digest drift`);
    }
    assert.equal(command.networkConfinement?.status, 'passed', `command ${index} network confinement failed`);
    assert.equal(
      command.networkConfinement?.filesystem?.schema,
      'cdr3po.filesystem-confinement/1',
      `command ${index} filesystem confinement schema drift`,
    );
    assert.equal(command.networkConfinement?.namespace?.externalInterfaces, false, `command ${index} external network was enabled`);
    assert.equal(command.networkConfinement?.namespace?.loopbackOnly, true, `command ${index} loopback policy drift`);
    if (command.networkConfinement?.mode !== 'injected-test-process-runner') {
      assert.ok(command.networkConfinement?.traceFiles?.length > 0, `command ${index} trace evidence is missing`);
      assert.ok(
        command.networkConfinement.traceFiles.some((trace) => trace.bytes > 0),
        `command ${index} trace evidence is empty`,
      );
      assert.ok(
        command.networkConfinement?.descendantProcessTraceCount > 0,
        `command ${index} descendant process trace is missing`,
      );
      assert.ok(
        command.networkConfinement?.nonemptyDescendantTraceCount > 0,
        `command ${index} nonempty descendant process trace is missing`,
      );
      assert.ok(
        command.networkConfinement?.processSyscallCount > 0,
        `command ${index} process syscall trace is missing`,
      );
      assert.ok(
        command.networkConfinement?.runtimeExecCount > 0,
        `command ${index} runtime exec trace is missing`,
      );
      assert.ok(
        command.networkConfinement?.runtimeTraceCount > 0,
        `command ${index} runtime descendant trace is missing`,
      );
      assert.ok(
        command.networkConfinement?.runtimeProcessSyscallCount > 0,
        `command ${index} runtime process syscall trace is missing`,
      );
      assert.ok(
        Array.isArray(command.networkConfinement?.executedArgv) &&
          command.networkConfinement.executedArgv.length > 0,
        `command ${index} executed argv evidence is missing`,
      );
      assert.ok(
        command.networkConfinement.executedArgv.every(
          (argv) => Array.isArray(argv) && argv.length > 0 && argv.every((entry) => typeof entry === 'string'),
        ),
        `command ${index} executed argv evidence is malformed`,
      );
      assert.equal(
        command.networkConfinement?.retainedTraces?.schema,
        'cdr3po.retained-network-traces/1',
        `command ${index} retained trace schema drift`,
      );
      assertContained(
        report.workspace.root,
        command.networkConfinement.retainedTraces.root,
        `command ${index} retained trace root`,
      );
      assert.ok(
        command.networkConfinement.retainedTraces.files?.length > 0,
        `command ${index} retained trace files are missing`,
      );
      for (const trace of command.networkConfinement.retainedTraces.files) {
        assertContained(
          report.workspace.root,
          trace.path,
          `command ${index} retained trace path`,
        );
      }
    } else {
      assert.equal(
        process.env.NODE_TEST_CONTEXT,
        'child-v8',
        `command ${index} synthetic confinement is test-only`,
      );
    }
    assert.deepEqual(
      command.networkConfinement?.violations,
      [],
      `command ${index} network confinement violations are present`,
    );
    assertTimestamp(command.startedAt, `command ${index} start timestamp`);
    assertTimestamp(command.completedAt, `command ${index} completion timestamp`);
    assert.ok(new Date(command.completedAt) >= new Date(command.startedAt), `command ${index} timestamps are reversed`);
  }
  for (const [index, command] of (report.browser.commandResults ?? []).entries()) {
    assertContainedOrEqual(
      report.workspace.root,
      command.cwd,
      `browser command ${index} working directory`,
    );
    if (command.networkConfinement?.mode === 'injected-test-process-runner') continue;
    assertContained(
      report.workspace.root,
      command.networkConfinement.retainedTraces.root,
      `browser command ${index} retained trace root`,
    );
    for (const trace of command.networkConfinement?.retainedTraces?.files ?? []) {
      assertContained(
        report.workspace.root,
        trace.path,
        `browser command ${index} retained trace path`,
      );
    }
  }
  assert.equal(
    report.storageFreeze?.status,
    LOCAL_FREEZE_STATUS,
    'distribution storage-freeze status drift',
  );
  assert.equal(
    report.storageFreeze?.schema,
    STORAGE_FREEZE_PLAN_SCHEMA,
    'distribution storage-freeze schema drift',
  );
  assert.deepEqual(Object.keys(report.storageFreeze).sort(), [
    'candidate', 'evidenceInventory', 'freezeRecord', 'postFreezeAttestation', 'postFreezeAttestationPath',
    'recordPath', 'schema', 'status', 'workspace',
  ], 'distribution freeze plan keys drift');
  assert.equal(
    report.storageFreeze?.candidate?.sourcePath,
    report.candidate?.path,
    'distribution freeze candidate source path drift',
  );
  assert.equal(
    report.storageFreeze?.candidate?.sha256,
    report.candidate?.sha256,
    'distribution freeze candidate digest drift',
  );
  assert.equal(
    report.storageFreeze?.candidate?.storedPath,
    path.join(
      report.workspace.root,
      'candidate',
      report.candidate.sha256,
      report.candidate.filename,
    ),
    'distribution freeze candidate destination drift',
  );
  assertWorkspacePaths(report.workspace, {
    'distribution candidate source path': report.candidate.path,
    'distribution candidate binding path': report.candidateBinding.path,
    'distribution freeze evidence root': report.storageFreeze.evidenceInventory.root,
    'distribution freeze record path': report.storageFreeze.recordPath,
    'distribution post-freeze attestation path': report.storageFreeze.postFreezeAttestationPath,
    'distribution freeze candidate path': report.storageFreeze.candidate.storedPath,
  });
  for (const [name, identity, expectedPath] of [
    [
      'freeze record',
      report.storageFreeze?.freezeRecord,
      report.storageFreeze?.recordPath,
    ],
    [
      'post-freeze attestation',
      report.storageFreeze?.postFreezeAttestation,
      report.storageFreeze?.postFreezeAttestationPath,
    ],
  ]) {
    assert.ok(identity && typeof identity === 'object', `distribution ${name} identity is missing`);
    assert.equal(identity.path, expectedPath, `distribution ${name} path drift`);
    assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes > 0, `distribution ${name} size drift`);
    assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `distribution ${name} digest drift`);
  }
  assert.deepEqual(report.authorization, REPORT_AUTHORIZATION, 'distribution publication or component-rights limits drift');
  assert.equal(report.policy?.publicationStatus, PUBLICATION_STATUS);
  assert.equal(report.policy?.acceptedPackRightsEvidence, true);
  assert.equal(
    report.policy?.componentRights?.['human-bcr@1:imgt-derived-vdj'],
    COMPONENT_CLOSURE,
  );
  assert.equal(
    report.policy?.componentRights?.['mouse-bcr@1:imgt-derived-vdj'],
    COMPONENT_CLOSURE,
  );
  assert.equal(
    report.policy?.componentRights?.['human-bcr@1:human-coordinate-derived-c'],
    COMPONENT_CLOSURE,
  );
  assert.equal(report.policy?.componentRights?.['mouse-bcr@1:mouse-c'], COMPONENT_CLOSURE);
  assert.equal(report.limitations?.technicalQualificationSatisfiesRightsGates, false);
  assert.equal(report.limitations?.rightsClearanceEstablished, false);
  assert.equal(report.limitations?.clinicalUseValidated, false);
  assert.equal(report.invalidation?.schema, 'cdr3po.distribution-invalidation-graph/1');
  assert.ok(Array.isArray(report.invalidation?.edges) && report.invalidation.edges.length > 0);
  assert.equal(report.invalidation?.nodes?.candidate?.sha256, report.candidate.sha256);
  assert.equal(
    report.invalidation?.nodes?.final13?.sha256,
    report.priorQualification.report.sha256,
  );
  assert.ok(
    report.invalidation?.nodes?.gates?.files &&
      Object.keys(report.invalidation.nodes.gates.files).length > 0,
    'distribution invalidation gate-source identities are missing',
  );
  assert.equal(report.totals?.checksFailed, 0);
  assert.equal(report.totals?.phasesFailed, 0);
  assert.equal(report.totals?.cleanupComplete, true);
  assert.ok(Array.isArray(report.reattestations) && report.reattestations.length === 17);
  assert.ok(report.reattestations.every((check) => check.candidateSha256 === report.candidate.sha256));
  const expectedComponentRights = report.policy.componentRights;
  for (const [index, check] of report.reattestations.entries()) {
    assert.equal(check.candidateSha512, report.candidate.sha512, `re-attestation ${index} SHA-512 drift`);
    assert.equal(check.npmIntegrity, report.candidate.integrity, `re-attestation ${index} npm integrity drift`);
    assert.equal(
      check.candidateManifestSha256,
      report.metadataAndRightsAudit.manifestSha256,
      `re-attestation ${index} manifest digest drift`,
    );
    assert.deepEqual(
      check.componentRights,
      expectedComponentRights,
      `re-attestation ${index} component-rights drift`,
    );
    assert.deepEqual(
      check.policy,
      {
        publicationStatus: report.policy.publicationStatus,
        queryPreparationPolicy: report.metadataAndRightsAudit.policies.queryPreparation,
        acceptedPackRightsEvidence: true,
        runtimeLimitPolicy: report.metadataAndRightsAudit.policies.runtimeLimits,
      },
      `re-attestation ${index} policy snapshot drift`,
    );
  }
  assertTimestamp(report.startedAt, 'distribution start timestamp');
  assertTimestamp(report.checksCompletedAt, 'distribution checks completion timestamp');
  assert.ok(
    new Date(report.checksCompletedAt) >= new Date(report.startedAt),
    'distribution timestamps are reversed',
  );
  return report;
}

export function distributionSummary(report) {
  validateDistributionReport(report);
  const toolchains = Object.entries(report.toolchains)
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .flatMap(([name, identity]) => {
      if (name !== 'networkConfinement') return [`- ${name}: \`${identity.version ?? identity}\``];
      return Object.entries(identity).sort(([left], [right]) => compareCodeUnits(left, right)).map(
        ([tool, value]) =>
          `- network confinement ${tool}: \`${value.version}\`, \`${value.path}\`, SHA-256 \`${value.sha256}\``,
      );
    })
    .join('\n');
  return `# cdr3po Distribution Qualification

Status: **${report.status}**

## Exact candidate and predecessor

- Package: \`${report.candidate.package}\` version \`${report.candidate.version}\`
- Candidate SHA-256: \`${report.candidate.sha256}\`
- Candidate SHA-512: \`${report.candidate.sha512}\`
- npm integrity: \`${report.candidate.integrity}\`
- Final #13 report SHA-256: \`${report.priorQualification.report.sha256}\`
- Raw actual \`npm pack --json\` SHA-256: \`${report.packEvidence.actualPackJson.sha256}\`
- Source commit/tree: \`${report.source.commit}\` / \`${report.source.tree}\`
- Accepted issue #16 runtime-limits source: \`${report.lineage.accepted_sources.runtime_limits.commit}\` / \`${report.lineage.accepted_sources.runtime_limits.tree}\`
- Accepted issue #19 query-preparation source: \`${report.lineage.accepted_sources.iupac_query_preparation.commit}\` / \`${report.lineage.accepted_sources.iupac_query_preparation.tree}\`
- Final #13 to #14 handoff policy: \`${report.lineage.handoff.policy}\`

## Phase results

- npm locked consumer: **passed**
- Bun locked consumer: **passed**
- localhost browser: **passed**
- exact inventory: **passed**
- package leak audit: **passed**
- generated evidence leak audit: **passed**
- metadata and rights-status audit: **passed**
- no-upload audit: **passed**
- local workspace root, device and inode: **verified**
- ${SUMMARY_FREEZE_PENDING}

This summary records checks before the evidence tree is frozen. ${SUMMARY_COMPLETION_AUTHORITY}

## Toolchains

${toolchains}

## Local qualification workspace

- Workspace root: \`${report.workspace.root}\`
- Root device: \`${report.workspace.rootIdentity.device}\`
- Root inode: \`${report.workspace.rootIdentity.inode}\`
- Candidate storage path: \`${report.storageFreeze.candidate.storedPath}\`
- Freeze record: \`${report.storageFreeze.recordPath}\`
- Freeze record SHA-256: \`${report.storageFreeze.freezeRecord.sha256}\`
- Post-freeze attestation: \`${report.storageFreeze.postFreezeAttestationPath}\`
- Post-freeze attestation SHA-256: \`${report.storageFreeze.postFreezeAttestation.sha256}\`

## Publication and component-rights state

- Publication status: \`${PUBLICATION_STATUS}\`
- IMGT-derived V/D/J: \`${COMPONENT_CLOSURE}\`
- Human coordinate-derived C: \`${COMPONENT_CLOSURE}\`
- Mouse C: \`${COMPONENT_CLOSURE}\`
- Publication authorized: **no**.
- Reference packs approved for public npm with the reviewed notices; tarball release pending qualification.
- External distribution of the unqualified tarball remains prohibited.
- Technical Distribution Qualification does not authorize redistribution.

## Invalidation

${report.invalidation.rule}

A candidate-byte change requires a new final #13 candidate, complete final #13 qualification, complete Distribution Qualification rerun, and successor freeze record. A #14-only tooling or environment change requires one coherent complete #14 rerun. A changed workspace root requires a new measurement and successor evidence for the affected checks and freeze.

## Limitations

This record covers only the exact npm, Bun, and localhost-browser environments recorded in the machine report. It establishes no general ecosystem compatibility, clinical validation, publication authority, redistribution authority, or biological-data rights clearance.
`;
}

export function validateDistributionSummary(report, summary) {
  for (const heading of [
    '## Exact candidate and predecessor',
    '## Phase results',
    '## Toolchains',
    '## Local qualification workspace',
    '## Publication and component-rights state',
    '## Invalidation',
    '## Limitations',
  ]) {
    assert.ok(summary.includes(`${heading}\n`), `distribution summary is missing ${heading}`);
  }
  for (const required of [
    report.status,
    report.candidate.package,
    report.candidate.version,
    report.candidate.sha256,
    report.candidate.sha512,
    report.candidate.integrity,
    report.priorQualification.report.sha256,
    report.packEvidence.actualPackJson.sha256,
    report.source.commit,
    report.source.tree,
    report.lineage.accepted_sources.runtime_limits.commit,
    report.lineage.accepted_sources.runtime_limits.tree,
    report.lineage.accepted_sources.iupac_query_preparation.commit,
    report.lineage.accepted_sources.iupac_query_preparation.tree,
    report.lineage.handoff.policy,
    `Workspace root: \`${report.workspace.root}\``,
    `Root device: \`${report.workspace.rootIdentity.device}\``,
    `Root inode: \`${report.workspace.rootIdentity.inode}\``,
    report.storageFreeze.candidate.storedPath,
    report.storageFreeze.recordPath,
    report.storageFreeze.freezeRecord.sha256,
    report.storageFreeze.postFreezeAttestationPath,
    report.storageFreeze.postFreezeAttestation.sha256,
    PUBLICATION_STATUS,
    COMPONENT_CLOSURE,
    SUMMARY_FREEZE_PENDING,
    SUMMARY_COMPLETION_AUTHORITY,
    'External distribution of the unqualified tarball remains prohibited.',
    'Technical Distribution Qualification does not authorize redistribution.',
    report.invalidation.rule,
  ]) {
    assert.ok(summary.includes(String(required)), `distribution summary is missing ${required}`);
  }
  assert.equal(summary, distributionSummary(report), 'distribution summary differs from the measured report');
  return summary;
}

export function buildEvidenceInventory(
  rootInput,
  { exclude = [], recordedRoot = rootInput } = {},
) {
  const root = path.resolve(rootInput);
  const publishedRoot = path.resolve(recordedRoot);
  const excluded = new Set(exclude.map((file) => path.resolve(file)));
  const files = [];
  const rootFd = openDirectoryPath(root);
  try {
    visitEvidenceInventory(rootFd, root, root, excluded, files);
    assert.equal(
      fs.readlinkSync(descriptorPath(rootFd)),
      root,
      'distribution evidence root changed during inventory',
    );
  } finally {
    fs.closeSync(rootFd);
  }
  files.sort((left, right) => compareCodeUnits(left.path, right.path));
  const aggregate = Buffer.from(files.map((entry) => `${entry.path}\0${entry.bytes}\0${entry.sha256}\n`).join(''));
  const inventory = {
    schema: 'cdr3po.distribution-evidence-inventory/1',
    status: 'complete',
    root: publishedRoot,
    files: Object.freeze(files),
    aggregateSha256: sha256(aggregate),
  };
  validateEvidenceInventory(inventory, publishedRoot);
  return Object.freeze(inventory);
}

function visitEvidenceInventory(directoryFd, directory, root, excluded, files) {
  for (const entry of fs.readdirSync(descriptorPath(directoryFd), { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    assert.ok(!entry.isSymbolicLink(), `distribution evidence contains a symlink: ${absolute}`);
    assert.ok(
      entry.isDirectory() || entry.isFile(),
      `distribution evidence contains an unsupported entry: ${absolute}`,
    );
    if (entry.isFile() && excluded.has(absolute)) continue;
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |
      (entry.isDirectory() ? fs.constants.O_DIRECTORY : fs.constants.O_NONBLOCK);
    const childFd = fs.openSync(path.join(descriptorPath(directoryFd), entry.name), flags);
    try {
      assert.equal(
        fs.readlinkSync(descriptorPath(childFd)),
        absolute,
        `distribution evidence path changed during inventory: ${absolute}`,
      );
      if (entry.isDirectory()) {
        visitEvidenceInventory(childFd, absolute, root, excluded, files);
      } else {
        const bytes = readBoundedFileDescriptor(childFd, MAX_EVIDENCE_FILE_BYTES, 'distribution evidence');
        files.push({
          path: path.relative(root, absolute).split(path.sep).join('/'),
          ...identityForBytes(bytes),
        });
      }
    } finally {
      fs.closeSync(childFd);
    }
  }
}

export function validateEvidenceInventory(inventory, expectedRoot) {
  assert.equal(
    inventory?.schema,
    'cdr3po.distribution-evidence-inventory/1',
    'distribution evidence inventory schema drift',
  );
  assert.equal(inventory.status, 'complete', 'distribution evidence inventory status drift');
  assert.ok(path.isAbsolute(inventory.root), 'distribution evidence inventory root must be absolute');
  if (expectedRoot !== undefined) {
    assert.equal(
      path.resolve(inventory.root),
      path.resolve(expectedRoot),
      'distribution evidence inventory root drift',
    );
  }
  assert.ok(Array.isArray(inventory.files), 'distribution evidence inventory files are missing');
  const paths = inventory.files.map((entry) => entry.path);
  assert.deepEqual(
    paths,
    [...paths].sort(compareCodeUnits),
    'distribution evidence inventory paths are not sorted',
  );
  assert.equal(new Set(paths).size, paths.length, 'distribution evidence inventory paths are duplicated');
  for (const [index, entry] of inventory.files.entries()) {
    assert.ok(
      typeof entry.path === 'string' &&
        entry.path.length > 0 &&
        !path.isAbsolute(entry.path) &&
        !entry.path.includes('\\') &&
        entry.path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
      `distribution evidence inventory path ${index} is unsafe`,
    );
    assert.ok(
      Number.isSafeInteger(entry.bytes) && entry.bytes >= 0,
      `distribution evidence inventory size drift: ${entry.path}`,
    );
    assert.match(
      entry.sha256 ?? '',
      /^[0-9a-f]{64}$/u,
      `distribution evidence inventory digest drift: ${entry.path}`,
    );
  }
  const aggregate = Buffer.from(
    inventory.files.map((entry) => `${entry.path}\0${entry.bytes}\0${entry.sha256}\n`).join(''),
  );
  assert.equal(
    inventory.aggregateSha256,
    sha256(aggregate),
    'distribution evidence inventory aggregate drift',
  );
  return inventory;
}

export function buildFreezeRecord({
  binding,
  evidenceInventory,
  storageControl: workspace,
  storedCandidate,
  postFreeze,
  finalBindingAttestation,
  finalReportAttestation,
  reattestations,
  preFreezeChecks,
  toolchains,
  frozenAt,
}) {
  validateNetworkConfinementToolchains(toolchains);
  validateDistributionExecutableToolchains(toolchains);
  const record = {
    authorization: PUBLICATION_LIMITS,
    candidate: {
      source: binding.candidate,
      stored: storedCandidate,
    },
    distributionQualification: {
      preFreezeChecks,
    },
    evidenceInventory,
    final13: binding.evidence,
    policy: {
      componentRights: {
        'human-bcr@1:human-coordinate-derived-c': COMPONENT_CLOSURE,
        'human-bcr@1:imgt-derived-vdj': COMPONENT_CLOSURE,
        'mouse-bcr@1:imgt-derived-vdj': COMPONENT_CLOSURE,
        'mouse-bcr@1:mouse-c': COMPONENT_CLOSURE,
      },
      acceptedPackRightsEvidence: true,
    },
    frozenAt,
    invalidation: { status: 'valid', successor: null, rule: INVALIDATION_RULE },
    modes: { candidate: '0444', directories: '0555', evidenceFiles: '0444' },
    schema: FREEZE_RECORD_SCHEMA,
    status: LOCAL_FREEZE_STATUS,
    workspace: measuredWorkspace(workspace),
    toolchains,
    postFreeze,
    finalBindingAttestation,
    finalReportAttestation,
    reattestations,
  };
  validateFreezeRecord(record, binding);
  return Object.freeze(record);
}

export function validateFreezeRecord(record, binding) {
  assert.equal(record?.schema, FREEZE_RECORD_SCHEMA, 'freeze record schema drift');
  assert.deepEqual(Object.keys(record).sort(), [
    'authorization', 'candidate', 'distributionQualification', 'evidenceInventory', 'final13',
    'finalBindingAttestation', 'finalReportAttestation', 'frozenAt', 'invalidation', 'modes', 'policy',
    'postFreeze', 'reattestations', 'schema', 'status', 'toolchains', 'workspace',
  ], 'freeze record keys drift');
  assert.equal(record.status, LOCAL_FREEZE_STATUS);
  measuredWorkspace(record.workspace);
  assert.deepEqual(record.workspace, binding.workspace, 'freeze candidate workspace binding drift');
  assert.deepEqual(record.candidate?.source, binding.candidate, 'freeze source candidate binding drift');
  assert.equal(record.candidate?.stored?.filename, binding.candidate.filename, 'freeze stored candidate filename drift');
  assert.equal(record.candidate?.stored?.bytes, binding.candidate.bytes, 'freeze stored candidate size drift');
  assert.equal(record.candidate?.stored?.sha256, binding.candidate.sha256, 'freeze stored candidate SHA-256 drift');
  assert.equal(record.candidate?.stored?.sha512, binding.candidate.sha512, 'freeze stored candidate SHA-512 drift');
  assert.equal(record.candidate?.stored?.integrity, binding.candidate.integrity, 'freeze stored candidate integrity drift');
  const preFreezeChecks = record.distributionQualification?.preFreezeChecks;
  assert.ok(preFreezeChecks && typeof preFreezeChecks === 'object', 'freeze pre-freeze checks identity is missing');
  assertContained(record.evidenceInventory.root, preFreezeChecks.path, 'freeze pre-freeze checks path');
  assert.equal(
    preFreezeChecks.path,
    path.join(record.evidenceInventory.root, 'pre-freeze-checks.json'),
    'freeze pre-freeze checks path drift',
  );
  assert.ok(Number.isSafeInteger(preFreezeChecks.bytes) && preFreezeChecks.bytes > 0, 'freeze pre-freeze checks size drift');
  assert.match(preFreezeChecks.sha256 ?? '', /^[0-9a-f]{64}$/u, 'freeze pre-freeze checks digest drift');
  assert.equal(record.modes?.candidate, '0444', 'freeze candidate mode contract drift');
  assert.equal(record.modes?.directories, '0555', 'freeze directory mode contract drift');
  assert.equal(record.modes?.evidenceFiles, '0444', 'freeze evidence-file mode contract drift');
  assert.deepEqual(record.authorization, PUBLICATION_LIMITS, 'freeze publication limits drift');
  assert.equal(record.policy?.acceptedPackRightsEvidence, true);
  assert.equal(record.policy?.componentRights?.['human-bcr@1:imgt-derived-vdj'], COMPONENT_CLOSURE);
  assert.equal(record.policy?.componentRights?.['mouse-bcr@1:imgt-derived-vdj'], COMPONENT_CLOSURE);
  assert.equal(record.policy?.componentRights?.['human-bcr@1:human-coordinate-derived-c'], COMPONENT_CLOSURE);
  assert.equal(record.policy?.componentRights?.['mouse-bcr@1:mouse-c'], COMPONENT_CLOSURE);
  assert.equal(record.invalidation?.status, 'valid');
  assert.equal(record.invalidation?.successor, null);
  assert.equal(record.invalidation?.rule, INVALIDATION_RULE, 'freeze invalidation rule drift');
  validateNetworkConfinementToolchains(record.toolchains);
  validateDistributionExecutableToolchains(record.toolchains);
  validateEvidenceInventory(record.evidenceInventory);
  assertWorkspacePaths(record.workspace, {
    'freeze source candidate path': record.candidate.source.path,
    'freeze evidence root': record.evidenceInventory.root,
    'freeze pre-freeze checks path': preFreezeChecks.path,
    'freeze re-attestation path': record.reattestations?.path,
    'freeze stored candidate path': record.candidate.stored.path,
  });
  assertContained(
    record.evidenceInventory.root,
    record.reattestations?.path,
    'freeze re-attestation path',
  );
  assert.equal(record.candidate.stored.path, path.join(record.workspace.root, 'candidate',
    binding.candidate.sha256, binding.candidate.filename), 'freeze stored candidate destination drift');
  assert.equal(record.postFreeze?.candidateSha256, binding.candidate.sha256, 'freeze post-copy candidate drift');
  assert.equal(
    record.postFreeze?.evidenceInventoryAggregateSha256,
    record.evidenceInventory?.aggregateSha256,
    'freeze post-copy evidence inventory drift',
  );
  assert.equal(record.finalBindingAttestation?.phase, 'freeze-record-before');
  assert.equal(record.finalBindingAttestation?.status, 'passed');
  assert.equal(record.finalBindingAttestation?.candidateSha256, binding.candidate.sha256);
  assert.equal(record.finalReportAttestation?.phase, 'report-finalization-before');
  assert.equal(record.finalReportAttestation?.status, 'passed');
  assert.equal(record.finalReportAttestation?.candidateSha256, binding.candidate.sha256);
  assert.equal(record.reattestations?.sha256.length, 64, 'freeze re-attestation identity drift');
  assertTimestamp(record.frozenAt, 'freeze timestamp');
  return record;
}

function validateNetworkConfinementToolchains(toolchains) {
  assert.ok(
    toolchains && typeof toolchains === 'object' && !Array.isArray(toolchains),
    'distribution toolchains are missing',
  );
  for (const name of ['bubblewrap', 'strace']) {
    const identity = toolchains.networkConfinement?.[name];
    assert.equal(
      identity?.path,
      NETWORK_CONFINEMENT_EXECUTABLES[name],
      `${name} confinement executable path drift`,
    );
    assert.equal(
      identity?.bytes,
      NETWORK_CONFINEMENT_EXECUTABLE_IDENTITIES[name].bytes,
      `${name} confinement executable size drift`,
    );
    assert.equal(
      identity?.sha256,
      NETWORK_CONFINEMENT_EXECUTABLE_IDENTITIES[name].sha256,
      `${name} confinement executable digest drift`,
    );
    assert.ok(
      typeof identity?.version === 'string' && identity.version.length > 0,
      `${name} confinement executable version is missing`,
    );
  }
}

function validateDistributionExecutableToolchains(toolchains) {
  for (const name of [
    'nodeDistribution',
    'npmDistribution',
    'bunDistribution',
    'typescriptDistribution',
  ]) {
    validateExecutableIdentity(toolchains?.[name], `distribution ${name}`);
  }
  for (const name of ['node', 'npmCli', 'python', 'playwright', 'chrome']) {
    validateExecutableIdentity(toolchains?.browser?.[name], `browser ${name}`);
  }
}

function validateExecutableIdentity(identity, label) {
  assert.ok(identity && typeof identity === 'object' && !Array.isArray(identity), `${label} identity is missing`);
  assert.ok(typeof identity.path === 'string' && path.isAbsolute(identity.path), `${label} path drift`);
  assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes > 0, `${label} size drift`);
  assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `${label} digest drift`);
  assert.ok(typeof identity.version === 'string' && identity.version.length > 0, `${label} version drift`);
}

export function buildFinalArtifactManifest({
  root,
  artifacts,
  candidateSha256,
  createdAt,
  sourceRoot = root,
}) {
  const resolvedRoot = path.resolve(root);
  const resolvedSourceRoot = path.resolve(sourceRoot);
  const manifest = {
    schema: FINAL_ARTIFACT_MANIFEST_SCHEMA,
    status: 'complete',
    root: resolvedRoot,
    candidateSha256,
    createdAt,
    artifacts: Object.freeze(Object.fromEntries(
      Object.entries(artifacts)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([name, identity]) => [name, Object.freeze({ ...identity })]),
    )),
  };
  validateFinalArtifactManifest(manifest);
  for (const [name, identity] of Object.entries(manifest.artifacts)) {
    const relation = path.relative(resolvedRoot, identity.path);
    assert.deepEqual(
      measurementForManifest(path.resolve(resolvedSourceRoot, relation)),
      { bytes: identity.bytes, sha256: identity.sha256 },
      `final artifact manifest identity drift: ${name}`,
    );
  }
  return Object.freeze(manifest);
}

export function validateFinalArtifactManifest(manifest, root = manifest?.root) {
  assert.deepEqual(
    Object.keys(manifest ?? {}).sort(),
    ['artifacts', 'candidateSha256', 'createdAt', 'root', 'schema', 'status'].sort(),
    'final artifact manifest keys drift',
  );
  assert.equal(manifest?.schema, FINAL_ARTIFACT_MANIFEST_SCHEMA, 'final artifact manifest schema drift');
  assert.equal(manifest.status, 'complete', 'final artifact manifest status drift');
  assert.ok(path.isAbsolute(manifest.root), 'final artifact manifest root must be absolute');
  assert.equal(path.resolve(manifest.root), path.resolve(root), 'final artifact manifest root drift');
  assert.match(manifest.candidateSha256 ?? '', /^[0-9a-f]{64}$/u, 'final artifact candidate digest drift');
  assertTimestamp(manifest.createdAt, 'final artifact manifest timestamp');
  const entries = Object.entries(manifest.artifacts ?? {});
  const requiredArtifacts = [
    'binding',
    'evidenceInventory',
    'finalGeneratedEvidenceLeakAudit',
    'freezeRecord',
    'postFreezeAttestation',
    'reattestations',
    'report',
    'summary',
  ];
  assert.deepEqual(
    entries.map(([name]) => name),
    [...requiredArtifacts].sort(compareCodeUnits),
    'final artifact manifest set drift',
  );
  const seenPaths = new Set();
  for (const [name, identity] of entries) {
    assert.deepEqual(
      Object.keys(identity ?? {}).sort(),
      ['bytes', 'path', 'sha256'],
      `${name} manifest identity keys drift`,
    );
    assert.ok(typeof identity.path === 'string' && path.isAbsolute(identity.path), `${name} manifest path drift`);
    assertContainedOrEqual(manifest.root, identity.path, `${name} manifest path`);
    assert.ok(!seenPaths.has(identity.path), `${name} manifest path is duplicated`);
    seenPaths.add(identity.path);
    assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes >= 0, `${name} manifest size drift`);
    assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `${name} manifest digest drift`);
  }
  assert.equal(manifest.artifacts.report.path, path.join(manifest.root, 'distribution-qualification-report.json'));
  assert.equal(manifest.artifacts.summary.path, path.join(manifest.root, 'SUMMARY.md'));
  assert.equal(manifest.artifacts.binding.path, path.join(manifest.root, 'candidate-binding.json'));
  assert.equal(manifest.artifacts.evidenceInventory.path, path.join(manifest.root, 'evidence-inventory.json'));
  assert.equal(manifest.artifacts.freezeRecord.path, path.join(manifest.root, 'freeze-record.json'));
  assert.equal(manifest.artifacts.postFreezeAttestation.path, path.join(manifest.root, 'post-freeze-attestation.json'));
  assert.equal(manifest.artifacts.reattestations.path, path.join(manifest.root, 'candidate-reattestations.json'));
  assert.equal(
    manifest.artifacts.finalGeneratedEvidenceLeakAudit.path,
    path.join(manifest.root, 'audits/generated-evidence-leak-audit-final.json'),
  );
  return manifest;
}

export function buildPostFreezeAttestation({
  binding,
  freezeRecordIdentity,
  evidenceInventory,
  storedCandidate,
  attestedAt,
  bindingAttestation,
  preFreezeChecks,
}) {
  const attestation = {
    schema: POST_FREEZE_ATTESTATION_SCHEMA,
    workspace: measuredWorkspace(binding.workspace),
    status: 'passed',
    attestedAt,
    candidate: {
      sourceSha256: binding.candidate.sha256,
      storedPath: storedCandidate.path,
      storedSha256: storedCandidate.sha256,
      mode: '0444',
    },
    freezeRecord: freezeRecordIdentity,
    evidenceInventory: {
      root: evidenceInventory.root,
      aggregateSha256: evidenceInventory.aggregateSha256,
    },
    distributionQualification: {
      preFreezeChecks,
    },
    bindingAttestation,
  };
  validatePostFreezeAttestation(attestation, binding);
  return Object.freeze(attestation);
}

export function validatePostFreezeAttestation(attestation, binding) {
  assert.equal(attestation?.schema, POST_FREEZE_ATTESTATION_SCHEMA, 'post-freeze attestation schema drift');
  assert.deepEqual(Object.keys(attestation).sort(), [
    'attestedAt', 'bindingAttestation', 'candidate', 'distributionQualification', 'evidenceInventory',
    'freezeRecord', 'schema', 'status', 'workspace',
  ], 'post-freeze attestation keys drift');
  measuredWorkspace(attestation.workspace);
  assert.deepEqual(attestation.workspace, binding.workspace, 'post-freeze candidate workspace binding drift');
  assertWorkspacePaths(attestation.workspace, {
    'post-freeze stored candidate path': attestation.candidate.storedPath,
    'post-freeze record path': attestation.freezeRecord.path,
    'post-freeze evidence root': attestation.evidenceInventory.root,
  });
  assert.equal(attestation.status, 'passed', 'post-freeze attestation status drift');
  assert.equal(attestation.candidate?.sourceSha256, binding.candidate.sha256, 'post-freeze source candidate drift');
  assert.equal(attestation.candidate?.storedSha256, binding.candidate.sha256, 'post-freeze stored candidate drift');
  assert.equal(attestation.candidate?.mode, '0444', 'post-freeze candidate mode drift');
  assert.equal(attestation.freezeRecord?.sha256.length, 64, 'post-freeze record digest drift');
  assert.equal(attestation.evidenceInventory?.aggregateSha256.length, 64, 'post-freeze inventory digest drift');
  const preFreezeChecks = attestation.distributionQualification?.preFreezeChecks;
  assert.ok(preFreezeChecks && typeof preFreezeChecks === 'object', 'post-freeze pre-freeze checks identity is missing');
  assertContained(attestation.evidenceInventory.root, preFreezeChecks.path, 'post-freeze pre-freeze checks path');
  assert.equal(
    preFreezeChecks.path,
    path.join(attestation.evidenceInventory.root, 'pre-freeze-checks.json'),
    'post-freeze pre-freeze checks path drift',
  );
  assert.ok(Number.isSafeInteger(preFreezeChecks.bytes) && preFreezeChecks.bytes > 0, 'post-freeze pre-freeze checks size drift');
  assert.match(preFreezeChecks.sha256 ?? '', /^[0-9a-f]{64}$/u, 'post-freeze pre-freeze checks digest drift');
  assert.equal(attestation.bindingAttestation?.phase, 'post-freeze-before-report');
  assert.equal(attestation.bindingAttestation?.status, 'passed');
  assertTimestamp(attestation.attestedAt, 'post-freeze attestation timestamp');
  return attestation;
}

export function storageFreezePlan({
  binding,
  storageControl = binding.workspace,
  evidenceInventory,
  storedCandidate,
  freezeRecord,
  postFreezeAttestation,
}) {
  const workspace = measuredWorkspace(storageControl);
  assert.deepEqual(workspace, binding.workspace, 'freeze plan candidate workspace binding drift');
  assertWorkspacePaths(workspace, {
    'freeze evidence root': evidenceInventory.root,
    'freeze stored candidate path': storedCandidate.path,
    'freeze record path': freezeRecord.path,
    'post-freeze attestation path': postFreezeAttestation.path,
  });
  return Object.freeze({
    schema: STORAGE_FREEZE_PLAN_SCHEMA,
    status: LOCAL_FREEZE_STATUS,
    workspace,
    candidate: Object.freeze({
      sourcePath: binding.candidate.path,
      storedPath: storedCandidate.path,
      sha256: storedCandidate.sha256,
      sha512: storedCandidate.sha512,
      integrity: storedCandidate.integrity,
      mode: '0444',
    }),
    evidenceInventory: Object.freeze({
      root: evidenceInventory.root,
      aggregateSha256: evidenceInventory.aggregateSha256,
    }),
    recordPath: path.join(evidenceInventory.root, 'freeze-record.json'),
    postFreezeAttestationPath: path.join(evidenceInventory.root, 'post-freeze-attestation.json'),
    freezeRecord: Object.freeze({ ...freezeRecord }),
    postFreezeAttestation: Object.freeze({ ...postFreezeAttestation }),
  });
}

export function buildCompletedEvidenceIdentity({
  root,
  candidateSha256,
  createdAt,
  artifacts,
  verifyArtifacts = true,
  requireImmutable = true,
}) {
  const identity = {
    schema: COMPLETED_EVIDENCE_IDENTITY_SCHEMA,
    status: DISTRIBUTION_COMPLETED_EVIDENCE_STATUS,
    root: path.resolve(root),
    candidateSha256,
    createdAt,
    artifacts: Object.freeze(Object.fromEntries(
      Object.entries(artifacts)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([name, value]) => [name, Object.freeze({ ...value })]),
    )),
  };
  validateCompletedEvidenceIdentity(identity, root, { verifyArtifacts, requireImmutable });
  return Object.freeze(identity);
}

export function validateCompletedEvidenceIdentity(
  identity,
  root = identity?.root,
  { verifyArtifacts = true, requireImmutable = true } = {},
) {
  assert.deepEqual(
    Object.keys(identity ?? {}).sort(),
    ['artifacts', 'candidateSha256', 'createdAt', 'root', 'schema', 'status'].sort(),
    'completed evidence identity keys drift',
  );
  assert.equal(identity.schema, COMPLETED_EVIDENCE_IDENTITY_SCHEMA, 'completed evidence identity schema drift');
  assert.equal(
    identity.status,
    DISTRIBUTION_COMPLETED_EVIDENCE_STATUS,
    'completed evidence identity status drift',
  );
  assert.ok(path.isAbsolute(identity.root), 'completed evidence identity root must be absolute');
  assert.equal(path.resolve(identity.root), path.resolve(root), 'completed evidence identity root drift');
  assert.match(identity.candidateSha256 ?? '', /^[0-9a-f]{64}$/u, 'completed evidence candidate digest drift');
  assertTimestamp(identity.createdAt, 'completed evidence identity timestamp');
  const required = [
    'binding',
    'evidenceInventory',
    'finalArtifactManifest',
    'finalGeneratedEvidenceLeakAudit',
    'finalManifestLeakAudit',
    'freezeRecord',
    'postFreezeAttestation',
    'reattestations',
    'report',
    'summary',
  ];
  const entries = Object.entries(identity.artifacts ?? {});
  assert.deepEqual(
    entries.map(([name]) => name),
    [...required].sort(compareCodeUnits),
    'completed evidence artifact set drift',
  );
  for (const [name, artifact] of entries) {
    assert.deepEqual(
      Object.keys(artifact ?? {}).sort(),
      ['bytes', 'path', 'sha256'],
      `${name} completed evidence artifact keys drift`,
    );
    assertContainedOrEqual(identity.root, artifact.path, `${name} completed evidence artifact path`);
    assert.ok(
      Number.isSafeInteger(artifact.bytes) && artifact.bytes >= 0,
      `${name} completed evidence artifact bytes drift`,
    );
    assert.ok(
      typeof artifact.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(artifact.sha256),
      `${name} completed evidence artifact digest drift`,
    );
    if (verifyArtifacts) {
      assert.deepEqual(
        terminalMeasurement(artifact.path, { requireImmutable }),
        { bytes: artifact.bytes, sha256: artifact.sha256 },
        `completed evidence artifact identity drift: ${name}`,
      );
    }
  }
  assert.equal(identity.artifacts.report.path, path.join(identity.root, 'distribution-qualification-report.json'));
  assert.equal(identity.artifacts.summary.path, path.join(identity.root, 'SUMMARY.md'));
  assert.equal(identity.artifacts.binding.path, path.join(identity.root, 'candidate-binding.json'));
  assert.equal(identity.artifacts.evidenceInventory.path, path.join(identity.root, 'evidence-inventory.json'));
  assert.equal(identity.artifacts.freezeRecord.path, path.join(identity.root, 'freeze-record.json'));
  assert.equal(identity.artifacts.postFreezeAttestation.path, path.join(identity.root, 'post-freeze-attestation.json'));
  assert.equal(identity.artifacts.reattestations.path, path.join(identity.root, 'candidate-reattestations.json'));
  assert.equal(identity.artifacts.finalArtifactManifest.path, path.join(identity.root, 'final-artifact-manifest.json'));
  assert.equal(
    identity.artifacts.finalGeneratedEvidenceLeakAudit.path,
    path.join(identity.root, 'audits/generated-evidence-leak-audit-final.json'),
  );
  assert.equal(
    identity.artifacts.finalManifestLeakAudit.path,
    path.join(identity.root, 'audits/generated-evidence-leak-audit-manifest.json'),
  );
  return identity;
}

export function buildTerminalEvidenceEnvelope({
  root,
  candidateSha256,
  createdAt,
  completionCore,
  freeze,
  terminalLeakAudits,
  checksumSidecars,
  verifyArtifacts = true,
  requireImmutable = true,
}) {
  const envelope = {
    schema: TERMINAL_EVIDENCE_ENVELOPE_SCHEMA,
    status: DISTRIBUTION_TERMINAL_EVIDENCE_STATUS,
    root: path.resolve(root),
    candidateSha256,
    createdAt,
    completionCore: Object.freeze({ ...completionCore }),
    freeze: Object.freeze(Object.fromEntries(
      Object.entries(freeze)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([name, value]) => [name, Object.freeze({ ...value })]),
    )),
    terminalLeakAudits: Object.freeze(Object.fromEntries(
      Object.entries(terminalLeakAudits)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([name, value]) => [name, Object.freeze({ ...value })]),
    )),
    checksumSidecars: Object.freeze(Object.fromEntries(
      Object.entries(checksumSidecars)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([name, value]) => [name, Object.freeze({ ...value })]),
    )),
  };
  validateTerminalEvidenceEnvelope(envelope, root, { verifyArtifacts, requireImmutable });
  return Object.freeze(envelope);
}

export function validateTerminalEvidenceEnvelope(
  envelope,
  root = envelope?.root,
  { verifyArtifacts = true, requireImmutable = true } = {},
) {
  assert.deepEqual(
    Object.keys(envelope ?? {}).sort(),
    [
      'candidateSha256',
      'checksumSidecars',
      'completionCore',
      'createdAt',
      'freeze',
      'root',
      'schema',
      'status',
      'terminalLeakAudits',
    ].sort(),
    'terminal evidence envelope keys drift',
  );
  assert.equal(envelope.schema, TERMINAL_EVIDENCE_ENVELOPE_SCHEMA, 'terminal evidence envelope schema drift');
  assert.equal(
    envelope.status,
    DISTRIBUTION_TERMINAL_EVIDENCE_STATUS,
    'terminal evidence envelope status drift',
  );
  assert.ok(path.isAbsolute(envelope.root), 'terminal evidence envelope root must be absolute');
  assert.equal(path.resolve(envelope.root), path.resolve(root), 'terminal evidence envelope root drift');
  assert.match(envelope.candidateSha256 ?? '', /^[0-9a-f]{64}$/u, 'terminal evidence candidate digest drift');
  assertTimestamp(envelope.createdAt, 'terminal evidence envelope timestamp');
  validateTerminalIdentity(
    envelope.completionCore,
    path.join(envelope.root, 'completed-evidence.json'),
    'terminal completion core',
    { verifyArtifact: verifyArtifacts, requireImmutable },
  );
  const requiredFreeze = {
    evidenceInventory: path.join(envelope.root, 'evidence-inventory.json'),
    finalArtifactManifest: path.join(envelope.root, 'final-artifact-manifest.json'),
    freezeRecord: path.join(envelope.root, 'freeze-record.json'),
    postFreezeAttestation: path.join(envelope.root, 'post-freeze-attestation.json'),
  };
  assert.deepEqual(
    Object.keys(envelope.freeze ?? {}).sort(compareCodeUnits),
    Object.keys(requiredFreeze).sort(compareCodeUnits),
    'terminal freeze identity set drift',
  );
  for (const [name, expectedPath] of Object.entries(requiredFreeze)) {
    validateTerminalIdentity(envelope.freeze[name], expectedPath, `terminal freeze ${name}`, {
      verifyArtifact: verifyArtifacts,
      requireImmutable,
    });
  }
  const requiredAudits = {
    completedEvidence: path.join(
      envelope.root,
      'audits/generated-evidence-leak-audit-completed-evidence.json',
    ),
    finalArtifacts: path.join(envelope.root, 'audits/generated-evidence-leak-audit-final.json'),
    finalManifest: path.join(envelope.root, 'audits/generated-evidence-leak-audit-manifest.json'),
  };
  assert.deepEqual(
    Object.keys(envelope.terminalLeakAudits ?? {}).sort(compareCodeUnits),
    Object.keys(requiredAudits).sort(compareCodeUnits),
    'terminal leak-audit identity set drift',
  );
  for (const [name, expectedPath] of Object.entries(requiredAudits)) {
    validateTerminalIdentity(
      envelope.terminalLeakAudits[name],
      expectedPath,
      `terminal leak audit ${name}`,
      { verifyArtifact: verifyArtifacts, requireImmutable },
    );
  }
  const requiredSidecars = Object.fromEntries(TERMINAL_CHECKSUM_SIDECAR_TARGETS.map((relative) => [
    terminalSidecarName(relative),
    path.join(envelope.root, `${relative}.sha256`),
  ]));
  assert.deepEqual(
    Object.keys(envelope.checksumSidecars ?? {}).sort(compareCodeUnits),
    Object.keys(requiredSidecars).sort(compareCodeUnits),
    'terminal checksum-sidecar identity set drift',
  );
  for (const [name, expectedPath] of Object.entries(requiredSidecars)) {
    validateTerminalIdentity(
      envelope.checksumSidecars[name],
      expectedPath,
      `terminal checksum sidecar ${name}`,
      { verifyArtifact: verifyArtifacts, requireImmutable },
    );
  }
  if (verifyArtifacts) {
    for (const relative of TERMINAL_CHECKSUM_SIDECAR_TARGETS) {
      validateChecksumSidecarBinding(
        path.join(envelope.root, relative),
        path.join(envelope.root, `${relative}.sha256`),
        { requireImmutable },
      );
    }
    const completedEvidence = readTerminalJson(
      envelope.completionCore.path,
      'terminal completion core',
      { requireImmutable },
    );
    validateCompletedEvidenceIdentity(completedEvidence, envelope.root, {
      verifyArtifacts: true,
      requireImmutable,
    });
    assert.equal(
      completedEvidence.candidateSha256,
      envelope.candidateSha256,
      'terminal completion core candidate digest drift',
    );
    assert.deepEqual(
      completedEvidence.artifacts.evidenceInventory,
      envelope.freeze.evidenceInventory,
      'terminal completion core evidence inventory drift',
    );
    assert.deepEqual(
      completedEvidence.artifacts.finalArtifactManifest,
      envelope.freeze.finalArtifactManifest,
      'terminal completion core final artifact manifest drift',
    );
    assert.deepEqual(
      completedEvidence.artifacts.freezeRecord,
      envelope.freeze.freezeRecord,
      'terminal completion core freeze record drift',
    );
    assert.deepEqual(
      completedEvidence.artifacts.postFreezeAttestation,
      envelope.freeze.postFreezeAttestation,
      'terminal completion core post-freeze attestation drift',
    );
    assert.deepEqual(
      completedEvidence.artifacts.finalGeneratedEvidenceLeakAudit,
      envelope.terminalLeakAudits.finalArtifacts,
      'terminal completion core final leak audit drift',
    );
    assert.deepEqual(
      completedEvidence.artifacts.finalManifestLeakAudit,
      envelope.terminalLeakAudits.finalManifest,
      'terminal completion core manifest leak audit drift',
    );
    for (const [name, expectedPath] of Object.entries(requiredAudits)) {
      const leakAudit = readTerminalJson(expectedPath, `terminal leak audit ${name}`, { requireImmutable });
      assert.equal(
        leakAudit?.schema,
        'cdr3po.generated-evidence-leak-audit/1',
        `terminal leak audit ${name} schema drift`,
      );
      assert.equal(leakAudit.status, 'passed', `terminal leak audit ${name} did not pass`);
      assert.deepEqual(leakAudit.matches, [], `terminal leak audit ${name} reported prohibited matches`);
      assert.equal(
        path.resolve(leakAudit.root ?? ''),
        envelope.root,
        `terminal leak audit ${name} root drift`,
      );
    }
  }
  return envelope;
}

function validateTerminalIdentity(
  identity,
  expectedPath,
  label,
  { verifyArtifact, requireImmutable = true },
) {
  assert.deepEqual(
    Object.keys(identity ?? {}).sort(),
    ['bytes', 'path', 'sha256'],
    `${label} identity keys drift`,
  );
  assert.equal(identity.path, expectedPath, `${label} path drift`);
  assert.ok(path.isAbsolute(identity.path), `${label} path must be absolute`);
  assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes >= 0, `${label} size drift`);
  assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `${label} digest drift`);
  if (verifyArtifact) {
    assert.deepEqual(
      terminalMeasurement(identity.path, { requireImmutable }),
      { bytes: identity.bytes, sha256: identity.sha256 },
      `${label} identity drift`,
    );
  }
}

function terminalSidecarName(relative) {
  return relative.replaceAll('/', '__').replace(/[^A-Za-z0-9_.-]/gu, '_');
}

function validateChecksumSidecarBinding(target, sidecar, { requireImmutable = true } = {}) {
  const text = decodeUtf8(
    readTerminalFile(sidecar, 4096, { requireImmutable }),
    `terminal checksum sidecar ${path.basename(sidecar)}`,
  );
  assert.equal(
    text,
    `${terminalMeasurement(target, { requireImmutable }).sha256}  ${path.basename(target)}\n`,
    `terminal checksum sidecar content drift: ${path.basename(sidecar)}`,
  );
}

function terminalMeasurement(file, { requireImmutable = true } = {}) {
  return identityForBytes(readTerminalFile(file, MAX_EVIDENCE_FILE_BYTES, { requireImmutable }));
}

function readTerminalJson(file, label, { requireImmutable = true } = {}) {
  const bytes = readTerminalFile(file, MAX_EVIDENCE_FILE_BYTES, { requireImmutable });
  try {
    return JSON.parse(decodeUtf8(bytes, label));
  } catch {
    throw new Error(`${label} must be valid UTF-8 JSON`);
  }
}

function readTerminalFile(file, limit, { requireImmutable = true } = {}) {
  const fd = openRegularFilePath(file);
  try {
    if (requireImmutable) {
      const stat = fs.fstatSync(fd, { bigint: true });
      assert.ok(stat.isFile() && stat.nlink === 1n, `distribution terminal evidence must have one link: ${file}`);
      assert.equal(
        Number(stat.mode & 0o7777n),
        0o444,
        `distribution terminal evidence must be immutable (0444): ${file}`,
      );
    }
    return readBoundedFileDescriptor(fd, limit, 'distribution terminal evidence');
  } finally {
    fs.closeSync(fd);
  }
}

export function distributionFreezePlan({ binding, evidenceRoot, storageControl = binding.workspace }) {
  const workspace = measuredWorkspace(storageControl);
  assert.deepEqual(workspace, binding.workspace, 'freeze plan candidate workspace binding drift');
  const candidateStoredPath = path.join(workspace.root, 'candidate', binding.candidate.sha256, binding.candidate.filename);
  assertWorkspacePaths(workspace, { evidenceRoot, candidateStoredPath });
  return Object.freeze({
    schema: FREEZE_RECORD_SCHEMA,
    status: 'planned',
    evidenceRoot: path.resolve(evidenceRoot),
    recordPath: path.resolve(evidenceRoot, 'freeze-record.json'),
    candidatePath: binding.candidate.path,
    candidateSha256: binding.candidate.sha256,
    candidateStoredPath,
    workspace,
  });
}

export function writeCanonicalFile(file, value, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, canonicalJson(value), { mode });
}

export function makeImmutableTree(rootInput) {
  const root = path.resolve(rootInput);
  const rootFd = openDirectoryPath(root);
  try {
    freezeDirectory(rootFd);
  } finally {
    fs.closeSync(rootFd);
  }
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalidationContract({
  binding,
  workspace,
  toolchains,
  commands,
  commandReadAudit,
  consumers,
  browser,
  inventory,
  leakAudit,
  metadataAndRightsAudit,
  noUploadAudit,
  generatedEvidenceLeakAudit,
}) {
  const nodes = Object.freeze({
    browser: contractNode(browser),
    browserInputs: contractNode(browser?.liveInputs),
    browserLock: contractNode(browser?.installInputs),
    candidate: Object.freeze({ sha256: binding?.candidate?.sha256 ?? null }),
    candidateToolchain: contractNode(binding?.toolchain),
    commands: contractNode(commands),
    commandReadAudit: contractNode(commandReadAudit),
    completedEvidence: Object.freeze({ schema: COMPLETED_EVIDENCE_IDENTITY_SCHEMA }),
    consumerLocks: contractNode({
      npm: consumers?.npm?.lock,
      bun: consumers?.bun?.lock,
    }),
    consumers: contractNode(consumers),
    distributionEvidence: Object.freeze({ schema: DISTRIBUTION_REPORT_SCHEMA }),
    distributionReportSchema: Object.freeze({ schema: DISTRIBUTION_REPORT_SCHEMA }),
    finalArtifactManifest: Object.freeze({ schema: FINAL_ARTIFACT_MANIFEST_SCHEMA }),
    finalArtifactManifestSchema: Object.freeze({ schema: FINAL_ARTIFACT_MANIFEST_SCHEMA }),
    completedEvidenceSchema: Object.freeze({ schema: COMPLETED_EVIDENCE_IDENTITY_SCHEMA }),
    terminalEvidence: Object.freeze({ schema: TERMINAL_EVIDENCE_ENVELOPE_SCHEMA }),
    terminalEvidenceSchema: Object.freeze({ schema: TERMINAL_EVIDENCE_ENVELOPE_SCHEMA }),
    freeze: Object.freeze({
      freezeRecordSchema: FREEZE_RECORD_SCHEMA,
      postFreezeAttestationSchema: POST_FREEZE_ATTESTATION_SCHEMA,
    }),
    freezeRecordSchema: Object.freeze({ schema: FREEZE_RECORD_SCHEMA }),
    postFreezeAttestationSchema: Object.freeze({ schema: POST_FREEZE_ATTESTATION_SCHEMA }),
    final13: Object.freeze({ sha256: binding?.evidence?.qualificationReport?.sha256 ?? null }),
    final13Inputs: contractNode(binding?.evidence),
    gates: Object.freeze({
      schema: 'cdr3po.distribution-gate-source-identities/1',
      files: toolchains?.gateSources ?? null,
    }),
    generatedEvidenceLeakAudit: contractNode(generatedEvidenceLeakAudit),
    inventory: contractNode(inventory),
    leakAudit: contractNode(leakAudit),
    metadataAndRightsAudit: contractNode(metadataAndRightsAudit),
    noUploadAudit: contractNode(noUploadAudit),
    sourceAndLineage: contractNode({
      source: binding?.source,
      lineage: binding?.lineage,
      queryPreparationPolicy: binding?.policy?.queryPreparationPolicy,
      runtimeLimitPolicy: binding?.policy?.runtimeLimitPolicy,
    }),
    workspace: contractNode(workspace),
    toolchains: contractNode(toolchains),
  });
  return Object.freeze({
    currentStatus: 'valid',
    edges: Object.freeze([
      Object.freeze(['sourceAndLineage', 'candidate']),
      Object.freeze(['candidateToolchain', 'candidate']),
      Object.freeze(['final13Inputs', 'final13']),
      Object.freeze(['candidate', 'final13']),
      Object.freeze(['candidate', 'inventory']),
      Object.freeze(['candidate', 'consumers']),
      Object.freeze(['candidate', 'browser']),
      Object.freeze(['browserInputs', 'browser']),
      Object.freeze(['browserLock', 'browser']),
      Object.freeze(['consumerLocks', 'consumers']),
      Object.freeze(['commandReadAudit', 'distributionEvidence']),
      Object.freeze(['commands', 'noUploadAudit']),
      Object.freeze(['gates', 'distributionEvidence']),
      Object.freeze(['inventory', 'leakAudit']),
      Object.freeze(['inventory', 'metadataAndRightsAudit']),
      Object.freeze(['consumers', 'distributionEvidence']),
      Object.freeze(['browser', 'distributionEvidence']),
      Object.freeze(['leakAudit', 'distributionEvidence']),
      Object.freeze(['metadataAndRightsAudit', 'distributionEvidence']),
      Object.freeze(['noUploadAudit', 'distributionEvidence']),
      Object.freeze(['generatedEvidenceLeakAudit', 'distributionEvidence']),
      Object.freeze(['final13', 'distributionEvidence']),
      Object.freeze(['toolchains', 'distributionEvidence']),
      Object.freeze(['distributionReportSchema', 'distributionEvidence']),
      Object.freeze(['distributionEvidence', 'finalArtifactManifest']),
      Object.freeze(['finalArtifactManifestSchema', 'finalArtifactManifest']),
      Object.freeze(['finalArtifactManifest', 'completedEvidence']),
      Object.freeze(['completedEvidenceSchema', 'completedEvidence']),
      Object.freeze(['completedEvidence', 'terminalEvidence']),
      Object.freeze(['terminalEvidenceSchema', 'terminalEvidence']),
      Object.freeze(['workspace', 'distributionEvidence']),
      Object.freeze(['workspace', 'freeze']),
      Object.freeze(['distributionEvidence', 'freeze']),
      Object.freeze(['freezeRecordSchema', 'freeze']),
      Object.freeze(['postFreezeAttestationSchema', 'freeze']),
    ]),
    nodes,
    schema: 'cdr3po.distribution-invalidation-graph/1',
    rule: INVALIDATION_RULE,
    successor: null,
  });
}

function validateInvalidationGraph(report) {
  const graph = report.invalidation;
  assert.equal(graph.currentStatus, 'valid', 'distribution invalidation status drift');
  assert.equal(graph.successor, null, 'distribution invalidation successor drift');
  assert.equal(graph.rule, INVALIDATION_RULE, 'distribution invalidation rule drift');
  const nodeNames = new Set(Object.keys(graph.nodes));
  const edgeKeys = new Set();
  const adjacency = new Map([...nodeNames].map((name) => [name, []]));
  for (const [index, edge] of graph.edges.entries()) {
    assert.ok(Array.isArray(edge) && edge.length === 2, `distribution invalidation edge ${index} is malformed`);
    const [from, to] = edge;
    assert.ok(nodeNames.has(from), `distribution invalidation edge ${index} has missing source node: ${from}`);
    assert.ok(nodeNames.has(to), `distribution invalidation edge ${index} has missing target node: ${to}`);
    assert.notEqual(from, to, `distribution invalidation edge ${index} is a self-cycle`);
    const key = `${from}\0${to}`;
    assert.ok(!edgeKeys.has(key), `distribution invalidation edge ${index} is duplicated`);
    edgeKeys.add(key);
    adjacency.get(from).push(to);
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(node) {
    assert.ok(!visiting.has(node), `distribution invalidation graph contains a cycle at ${node}`);
    if (visited.has(node)) return;
    visiting.add(node);
    for (const dependent of adjacency.get(node)) visit(dependent);
    visiting.delete(node);
    visited.add(node);
  }
  for (const node of nodeNames) visit(node);
  assert.equal(graph.nodes.candidate.sha256, report.candidate.sha256, 'distribution invalidation candidate binding drift');
  assert.equal(graph.nodes.final13.sha256, report.priorQualification.report.sha256, 'distribution invalidation final #13 binding drift');
  assert.ok(
    graph.nodes.gates?.files &&
      Object.keys(graph.nodes.gates.files).length > 0,
    'distribution invalidation gate-source identities are missing',
  );
  assert.deepEqual(
    graph.nodes.gates,
    {
      schema: 'cdr3po.distribution-gate-source-identities/1',
      files: report.toolchains.gateSources,
    },
    'distribution invalidation gates binding drift',
  );
  for (const dependent of ['distributionEvidence', 'freeze']) {
    assert.ok(adjacency.get('workspace').includes(dependent), `workspace invalidation edge to ${dependent} is missing`);
  }
  for (const [name, value] of Object.entries({
    browser: report.browser,
    browserInputs: report.browser.liveInputs,
    browserLock: report.browser.installInputs,
    candidateToolchain: report.candidateToolchain,
    commandReadAudit: report.commandReadAudit,
    commands: report.commands,
    consumerLocks: { npm: report.consumers.npm.lock, bun: report.consumers.bun.lock },
    consumers: report.consumers,
    final13Inputs: {
      actualPackJson: report.packEvidence.actualPackJson,
      candidateReceipt: report.priorQualification.candidateReceipt,
      packClaim: report.packEvidence.packClaim,
      preparationReceipt: report.priorQualification.preparationReceipt,
      qualificationContract: report.priorQualification.qualificationContract,
      qualificationReport: report.priorQualification.report,
      qualificationSummary: report.priorQualification.summary,
      sourceBuildReceipt: report.priorQualification.sourceBuildReceipt,
      stageReceipt: report.priorQualification.stageReceipt,
    },
    generatedEvidenceLeakAudit: report.generatedEvidenceLeakAudit,
    inventory: report.inventory,
    leakAudit: report.leakAudit,
    metadataAndRightsAudit: report.metadataAndRightsAudit,
    noUploadAudit: report.noUploadAudit,
    sourceAndLineage: {
      source: report.source,
      lineage: report.lineage,
      queryPreparationPolicy: report.metadataAndRightsAudit.policies.queryPreparation,
      runtimeLimitPolicy: report.metadataAndRightsAudit.policies.runtimeLimits,
    },
    toolchains: report.toolchains,
    workspace: report.workspace,
  })) {
    assert.equal(
      graph.nodes[name].sha256,
      contractNode(value).sha256,
      `distribution invalidation ${name} binding drift`,
    );
  }
}

function contractNode(value) {
  return Object.freeze({ sha256: value === undefined ? null : sha256(Buffer.from(canonicalStableJson(value))) });
}

function canonicalStableJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? 'null' : canonicalStableJson(entry))).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalStableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function assertTimestamp(value, label) {
  assert.ok(typeof value === 'string' && Number.isFinite(new Date(value).getTime()), `${label} is invalid`);
}

function assertContained(rootInput, candidateInput, label) {
  const root = path.resolve(rootInput);
  const candidate = path.resolve(candidateInput);
  const relation = path.relative(root, candidate);
  assert.ok(
    relation !== '' && !isOutsidePath(relation),
    `${label} must be below its recorded root`,
  );
}

function assertContainedOrEqual(rootInput, candidateInput, label) {
  const root = path.resolve(rootInput);
  const candidate = path.resolve(candidateInput);
  const relation = path.relative(root, candidate);
  assert.ok(
    relation === '' || !isOutsidePath(relation),
    `${label} must be within the final artifact root`,
  );
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function measurementForManifest(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}
