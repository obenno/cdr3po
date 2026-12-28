#!/usr/bin/env node

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertDisjointPaths } from '../../scripts/browser-validation-lib.mjs';

import {
  artifactIdentity,
  browserCandidateContract,
  browserInstalledInventory,
  canonicalJson,
  FINAL_PACKAGE,
  measurement,
  preflightControlledInputs,
  preflightControlledDirectories,
  portableIdentity,
  readJson,
  verifyFinalCandidateBinding,
} from './binding.mjs';
import {
  auditCandidateLeaks,
  auditGeneratedEvidence,
  auditMetadataAndRights,
  auditNoUpload,
  readControlledDigestIndex,
} from './audits.mjs';
import {
  assertInstalledTypeConsumerCoverage,
  installedTypeConsumerSource,
  verifyBunConsumerLock,
  verifyInstalledInventory,
  verifyInstalledProfileEvidence,
  verifyInstalledRuntimeExports,
  verifyNpmConsumerLock,
} from './consumer.mjs';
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
  validateDistributionReport,
  validateCompletedEvidenceIdentity,
  validateDistributionSummary,
  validateEvidenceInventory,
  validateFinalArtifactManifest,
  validateFreezeRecord,
  validatePostFreezeAttestation,
  validateTerminalEvidenceEnvelope,
  writeCanonicalFile,
} from './report.mjs';
import { assertNoSymlinkComponents, assertWorkspacePaths, identifyWorkspace, isOutsidePath, recheckWorkspace } from './storage-control.mjs';
import {
  auditNetworkTrace,
  createNetworkTracePrefix,
  NETWORK_CONFINEMENT_EXECUTABLES,
  NETWORK_CONFINEMENT_EXECUTABLE_IDENTITIES,
  NETWORK_CONFINEMENT_EXECUTABLE_VERSIONS,
  PINNED_RUNTIME_ROOT,
  runNetworkConfinement,
  removeNetworkTraceFiles,
} from './network-confinement.mjs';
import { decodeUtf8 } from '../candidate/subprocess.mjs';
import { readSealedPackInput } from '../candidate/sealed-pack.mjs';
import { MAX_CANDIDATE_TAR_BYTES } from '../candidate/pack-tar.mjs';
import {
  createEvidenceStaging, descriptorPath, freezeDirectory, openDirectoryPath, openRegularFilePath,
  readBoundedFileDescriptor, identityForBytes, removeDirectoryContents, sameFile, verifyFrozenDirectory,
} from '../controlled-files.mjs';
import { freezeStoredCandidate, storedCandidatePath } from './stored-candidate.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../..');
const DEFAULT_ENVIRONMENT_BIN = path.join(REPOSITORY_ROOT, '.pixi/envs/default/bin');
const DEFAULT_ENVIRONMENT_ROOT = path.join(REPOSITORY_ROOT, '.pixi/envs/default');
const BROWSER_ENVIRONMENT_ROOT = path.join(REPOSITORY_ROOT, '.pixi/envs/browser-example-validate');
const DISTRIBUTION_EXECUTABLES = Object.freeze({
  node: path.join(DEFAULT_ENVIRONMENT_BIN, 'node'),
  npmCli: path.join(DEFAULT_ENVIRONMENT_ROOT, 'lib/node_modules/npm/bin/npm-cli.js'),
  bun: path.join(DEFAULT_ENVIRONMENT_BIN, 'bun'),
  tscCli: path.join(DEFAULT_ENVIRONMENT_ROOT, 'lib/node_modules/typescript/bin/tsc'),
});
const BROWSER_EXECUTABLES = Object.freeze({
  node: path.join(BROWSER_ENVIRONMENT_ROOT, 'bin/node'),
  npmCli: path.join(BROWSER_ENVIRONMENT_ROOT, 'lib/node_modules/npm/bin/npm-cli.js'),
  python: path.join(BROWSER_ENVIRONMENT_ROOT, 'bin/python'),
});
const PROCESS_ENVIRONMENT = Object.freeze({ LC_ALL: 'C', TZ: 'UTC' });
const BROWSER_NPM_ENVIRONMENT = Object.freeze({
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_ignore_scripts: 'true',
  npm_config_update_notifier: 'false',
});
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_DISTRIBUTION_EXECUTABLE_BYTES = 256 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 5 * 60 * 1000;
const NO_UPLOAD_CONFIGURATION_FILES = Object.freeze([
  path.join(REPOSITORY_ROOT, 'package.json'),
  path.join(REPOSITORY_ROOT, 'pixi.toml'),
  path.join(REPOSITORY_ROOT, 'examples/browser/package.json'),
  path.join(REPOSITORY_ROOT, 'examples/browser/vite.config.js'),
  path.join(REPOSITORY_ROOT, 'scripts/run-browser-example-validation.mjs'),
  path.join(REPOSITORY_ROOT, 'scripts/smoke-installed-consumer.mjs'),
  path.join(REPOSITORY_ROOT, 'tests/browser_example_smoke.mjs'),
]);
const CARGO_MANIFEST_PATH = path.join(REPOSITORY_ROOT, 'Cargo.toml');
const INJECTED_TEST_RUNNER_MARKER = Symbol('cdr3po.injected-test-runner');
const ALLOWED_TEST_DEPENDENCY_KEYS = Object.freeze(new Set([
  'auditGeneratedEvidence',
  'commandNow',
  'fixtureClaimRoot',
  'makeImmutableTree',
  'now',
  'promoteEvidence',
  'runBrowser',
  'runProcess',
  'verifyPublishedEvidence',
]));

export function markInjectedTestRunner(runner) {
  assert.equal(process.env.NODE_TEST_CONTEXT, 'child-v8', 'injected process runners are test-only');
  assert.equal(typeof runner, 'function', 'injected process runner must be callable');
  Object.defineProperty(runner, INJECTED_TEST_RUNNER_MARKER, { value: true });
  return runner;
}

const DISTRIBUTION_OPTIONS = Object.freeze([
  'candidate', 'candidate_receipt', 'stage_receipt', 'actual_pack_json',
  'qualification_contract', 'preparation_receipt', 'qualification_report', 'qualification_summary',
  'evidence_root', 'query_root', 'controlled_digest_index', 'controlled_digest_index_sha256',
]);

export function distributionQualificationOptions(argv) {
  const options = Object.create(null);
  for (let index = 0; index < argv.length; index += 2) {
    const option = argv[index];
    const key = DISTRIBUTION_OPTIONS.find((name) => option === `--${name.replaceAll('_', '-')}`);
    assert.ok(key, `unsupported distribution option: ${option}`);
    const value = argv[index + 1];
    assert.ok(value !== undefined && !value.startsWith('--'), `malformed argument near ${option}`);
    assert.ok(!Object.hasOwn(options, key), `duplicate option ${option}`);
    options[key] = value;
  }
  return validateDistributionOptions(options);
}

function validateDistributionOptions(options) {
  for (const name of Object.keys(options)) {
    assert.ok(DISTRIBUTION_OPTIONS.includes(name), `unsupported distribution option: --${name.replaceAll('_', '-')}`);
  }
  return Object.freeze(Object.fromEntries(DISTRIBUTION_OPTIONS.map((name) => {
    const flag = `--${name.replaceAll('_', '-')}`;
    const value = options[name];
    assert.ok(Object.hasOwn(options, name) && typeof value === 'string' && value.length > 0, `${flag} is required`);
    if (name === 'controlled_digest_index_sha256') {
      assert.match(value, /^[0-9a-f]{64}$/u, `${flag} must be a canonical lowercase SHA-256 digest`);
      return [name, value];
    }
    return [name, path.resolve(value)];
  })));
}

export function distributionExecutionContract(evidenceRootInput) {
  return Object.freeze({
    browser: BROWSER_EXECUTABLES,
    commands: Object.freeze({
      npmInstall: Object.freeze([
        DISTRIBUTION_EXECUTABLES.node,
        DISTRIBUTION_EXECUTABLES.npmCli,
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--offline',
      ]),
      typeCheck: Object.freeze([
        DISTRIBUTION_EXECUTABLES.node,
        DISTRIBUTION_EXECUTABLES.tscCli,
      ]),
      browserInstall: Object.freeze([
        BROWSER_EXECUTABLES.node,
        BROWSER_EXECUTABLES.npmCli,
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--offline',
      ]),
      browserBuild: Object.freeze([
        BROWSER_EXECUTABLES.node,
        path.join(
          path.dirname(path.resolve(evidenceRootInput)),
          `.${path.basename(path.resolve(evidenceRootInput))}.staging-${process.pid}`,
          'work/browser/project/node_modules/vite/bin/vite.js',
        ),
        'build',
      ]),
    }),
    environment: PROCESS_ENVIRONMENT,
    executables: DISTRIBUTION_EXECUTABLES,
  });
}

export async function runDistributionQualification(optionsInput, dependencies = {}) {
  assert.ok(
    dependencies !== null && typeof dependencies === 'object' && !Array.isArray(dependencies),
    'distribution qualification dependencies must be an object',
  );
  const dependencyKeys = Object.keys(dependencies);
  if (dependencyKeys.length > 0) {
    assert.equal(
      process.env.NODE_TEST_CONTEXT,
      'child-v8',
      'distribution qualification dependency overrides are test-only',
    );
    for (const key of dependencyKeys) {
      assert.ok(
        ALLOWED_TEST_DEPENDENCY_KEYS.has(key),
        `unsupported distribution qualification dependency override: ${key}`,
      );
    }
  }
  const options = typeof optionsInput === 'object' && !Array.isArray(optionsInput)
    ? validateDistributionOptions(optionsInput)
    : distributionQualificationOptions(optionsInput);
  const runProcess = dependencies.runProcess ?? defaultRunProcess;
  const runBrowser = dependencies.runBrowser ?? loadBrowserRunner;
  const injectedTestProcessRunner = runProcess !== defaultRunProcess;
  const injectedTestBrowserRunner = runBrowser !== loadBrowserRunner;
  if (injectedTestProcessRunner) assertInjectedTestRunner(runProcess, 'process');
  if (injectedTestBrowserRunner) assertInjectedTestRunner(runBrowser, 'browser');
  const fixtureClaimRoot = dependencies.fixtureClaimRoot;
  if (fixtureClaimRoot !== undefined) assertInjectedTestRunner(runProcess, 'process');
  const now = dependencies.now ?? (() => new Date());
  const commandNow = dependencies.commandNow ?? now;
  const promoteEvidence = dependencies.promoteEvidence;
  const verifyPublished = dependencies.verifyPublishedEvidence ?? verifyPublishedEvidence;
  const auditGenerated = dependencies.auditGeneratedEvidence ?? auditGeneratedEvidence;
  const evidenceRoot = path.resolve(options.evidence_root);
  const fullTreeAuditRoot = `${evidenceRoot}.full-tree-audit`;
  const stagingRoot = path.resolve(path.dirname(evidenceRoot), `.${path.basename(evidenceRoot)}.staging-${process.pid}`);
  const workRoot = path.resolve(stagingRoot, 'work');
  const inputs = {
    ...bindingInputPaths(options),
    'controlled digest index': options.controlled_digest_index,
    'human query': path.join(options.query_root, 'human-igh.fa'),
    'mouse query': path.join(options.query_root, 'mouse-igh.fa'),
  };
  const workspacePaths = {
    ...inputs,
    'controlled query root': options.query_root,
    'distribution evidence root': evidenceRoot,
    'distribution staging root': stagingRoot,
    'distribution work root': workRoot,
    'distribution full-tree audit root': fullTreeAuditRoot,
  };
  const workspace = identifyWorkspace(fixtureClaimRoot === undefined ? undefined : path.dirname(fixtureClaimRoot));
  assertWorkspacePaths(workspace, workspacePaths);
  await preflightControlledInputs(
    inputs,
    [
      ['distribution evidence root', evidenceRoot],
      ['distribution staging root', stagingRoot],
      ['distribution work root', workRoot],
      ['distribution full-tree audit root', fullTreeAuditRoot],
    ],
  );
  await preflightControlledDirectories(
    { 'controlled query root': options.query_root },
    [
      ['distribution evidence root', evidenceRoot],
      ['distribution staging root', stagingRoot],
      ['distribution work root', workRoot],
      ['distribution full-tree audit root', fullTreeAuditRoot],
    ],
  );
  assert.ok(!fs.existsSync(evidenceRoot), 'distribution evidence root must not already exist');
  assert.ok(!fs.existsSync(stagingRoot), 'distribution staging root must not already exist');
  assert.ok(!fs.existsSync(fullTreeAuditRoot), 'distribution full-tree audit root must not already exist');
  const startedAt = now().toISOString();
  const commands = [];
  const checks = [];
  let storageRootFd;
  let pinnedDistributionExecutables;
  let candidateFreeze;
  let staging;
  let auditStaging;
  try {
    storageRootFd = openDirectoryPath(workspace.root);
    assertStorageRootIdentity(workspace, storageRootFd);
    assertWorkspacePaths(workspace, workspacePaths);
    pinnedDistributionExecutables = openDistributionExecutables();
    // Only the SHA-256 is a release input; the reader compares it with the bytes it parses.
    const controlledDigestIndex = readControlledDigestIndex(options.controlled_digest_index, {
      bytes: fs.lstatSync(options.controlled_digest_index).size,
      sha256: options.controlled_digest_index_sha256,
    });
    const verifyDigestIndex = (phase) => {
      const fd = openRegularFilePath(options.controlled_digest_index);
      try {
        const { path: _path, ...expected } = controlledDigestIndex.identity;
        assert.deepEqual(identityForBytes(readBoundedFileDescriptor(fd, expected.bytes, 'controlled digest index')),
          expected, `controlled digest index drift ${phase}`);
      } finally {
        fs.closeSync(fd);
      }
    };
    const attest = (phase) => {
      assertStorageRootIdentity(workspace, storageRootFd);
      assertWorkspacePaths(workspace, workspacePaths);
      staging?.assertStaged();
      return reattest(options, checks, phase, workspace, fixtureClaimRoot);
    };
    const binding = attest('preflight');
    const storedPath = storedCandidatePath(workspace, binding.candidate);
    for (const [label, input] of Object.entries(workspacePaths)) {
      await assertDisjointPaths(path.dirname(storedPath), input, `stored candidate workspace overlaps ${label}`);
    }
    workspacePaths['stored candidate destination'] = storedPath;
    assert.ok(!fs.existsSync(path.dirname(storedPath)), 'stored candidate destination must not already exist');
    assertStorageRootIdentity(workspace, storageRootFd);
    staging = createEvidenceStaging(evidenceRoot, { stagingPath: stagingRoot });
    fs.mkdirSync(workRoot, { recursive: true, mode: 0o700 });
    const publishedBinding = serializableCandidateBinding(binding);
    const bindingPath = path.join(stagingRoot, 'candidate-binding.json');
    writeCanonicalFile(bindingPath, publishedBinding);
    writeChecksumSidecar(bindingPath);
    const bindingRecord = portableIdentity(
      { path: bindingPath, ...measurement(bindingPath) },
      evidenceRoot,
      stagingRoot,
    );

    const inventoryRoot = path.join(stagingRoot, 'inventory');
    const auditsRoot = path.join(stagingRoot, 'audits');
    const consumersRoot = path.join(stagingRoot, 'consumers');
    const browserRoot = path.join(stagingRoot, 'browser');
    for (const directory of [inventoryRoot, auditsRoot, consumersRoot, browserRoot]) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    }

    const plannedCommands = plannedCommandManifest({ binding, options });
    const preflightNoUploadAudit = auditNoUpload(plannedCommands, {
      configurationFiles: NO_UPLOAD_CONFIGURATION_FILES,
      networkBootstrapAuthorization: null,
    });
    writeCanonicalFile(
      path.join(auditsRoot, 'preflight-command-manifest.json'),
      portableEvidenceValue(plannedCommands, evidenceRoot, stagingRoot),
    );
    writeCanonicalFile(
      path.join(auditsRoot, 'preflight-no-upload-audit.json'),
      portableEvidenceValue(preflightNoUploadAudit, evidenceRoot, stagingRoot, { externalPaths: true }),
    );

    attest('inventory-before');
    const leakAudit = auditCandidateLeaks({
      candidatePath: options.candidate,
      controlledDigestIndex,
    });
    writeCanonicalFile(path.join(inventoryRoot, 'leak-audit.json'), leakAudit);
    const inventory = candidateInventory(binding);
    writeCanonicalFile(path.join(inventoryRoot, 'candidate-inventory.json'), inventory);
    attest('inventory-after');

    const npm = await qualifyConsumer({
      runtime: 'npm',
      root: path.join(workRoot, 'npm'),
      evidencePath: path.join(consumersRoot, 'npm.json'),
      binding,
      queryRoot: options.query_root,
      runProcess,
      commandNow,
      commands,
      attest,
      executables: DISTRIBUTION_EXECUTABLES,
      pinnedDistributionExecutables,
      evidenceRoot,
      stagingRoot,
      consumerEvidenceRoot: consumersRoot,
    });
    attest('npm-after');

    const bun = await qualifyConsumer({
      runtime: 'bun',
      root: path.join(workRoot, 'bun'),
      evidencePath: path.join(consumersRoot, 'bun.json'),
      binding,
      queryRoot: options.query_root,
      runProcess,
      commandNow,
      commands,
      attest,
      executables: DISTRIBUTION_EXECUTABLES,
      pinnedDistributionExecutables,
      evidenceRoot,
      stagingRoot,
      consumerEvidenceRoot: consumersRoot,
    });
    attest('bun-after');

    attest('browser-before');
    const browserContractPath = path.join(browserRoot, 'candidate-contract.json');
    const browserInventoryPath = path.join(browserRoot, 'installed-inventory.json');
    writeCanonicalFile(browserContractPath, browserCandidateContract(binding));
    writeCanonicalFile(browserInventoryPath, browserInstalledInventory(binding));
    const browserWorkspace = path.join(workRoot, 'browser');
    const browserInputRoot = path.join(workRoot, 'browser-inputs');
    const browserQueryRoot = path.join(browserInputRoot, 'queries');
    const browserFixturePath = path.join(browserInputRoot, 'fixture.fa');
    fs.mkdirSync(browserQueryRoot, { recursive: true, mode: 0o700 });
    for (const filename of ['human-igh.fa', 'mouse-igh.fa']) {
      fs.copyFileSync(
        path.join(options.query_root, filename),
        path.join(browserQueryRoot, filename),
        fs.constants.COPYFILE_EXCL,
      );
    }
    fs.copyFileSync(
      path.join(REPOSITORY_ROOT, 'tests/fixtures/trust4_port_toy.fa'),
      browserFixturePath,
      fs.constants.COPYFILE_EXCL,
    );
    const browserToolingRoot = path.join(browserInputRoot, 'tooling');
    fs.mkdirSync(browserToolingRoot, { recursive: true, mode: 0o700 });
    const browserToolingPaths = Object.freeze(Object.fromEntries([
      ['smoke', path.join(REPOSITORY_ROOT, 'tests/browser_example_smoke.mjs')],
      ['server', path.join(REPOSITORY_ROOT, 'scripts/serve-browser-example.mjs')],
      ['playwright', path.join(REPOSITORY_ROOT, 'tests/browser_example_playwright.py')],
    ].map(([name, source]) => {
      const destination = path.join(browserToolingRoot, path.basename(source));
      fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
      return [name, destination];
    })));
    const browserEvidence = await runBrowser({
      candidatePath: options.candidate,
      receiptPath: options.candidate_receipt,
      contractPath: browserContractPath,
      inventoryPath: browserInventoryPath,
      workspace: browserWorkspace,
      queryRoot: browserQueryRoot,
      fixturePath: browserFixturePath,
      toolingPaths: browserToolingPaths,
    });
    assert.equal(
      browserEvidence.injectedTestRunner === true,
      injectedTestBrowserRunner,
      'browser runner test-injection marker drift',
    );
    assert.equal(browserEvidence.status, 'passed', 'browser qualification did not pass');
    for (const command of Object.values(browserEvidence.commands ?? {})) {
      assert.equal(
        command.result?.networkConfinement?.filesystem?.schema,
        'cdr3po.filesystem-confinement/1',
        'browser filesystem confinement evidence is missing',
      );
      for (const writable of command.result.networkConfinement.filesystem.writablePaths) {
        assert.ok(
          isWithinOrEqual(stagingRoot, writable),
          `browser confinement exposed a writable path outside controlled staging: ${writable}`,
        );
      }
    }
    attest('browser-install-build-run-after');
    const collectedBrowserReport = collectBrowserEvidence(
      browserWorkspace,
      browserEvidence,
      injectedTestBrowserRunner,
      path.join(browserRoot, 'artifacts'),
      evidenceRoot,
      stagingRoot,
    );
    const browserReport = withBrowserInputAttestations(collectedBrowserReport);
    assertBrowserTraceRetention(browserReport, stagingRoot, evidenceRoot);
    commands.push(...browserCommands(browserReport));
    assert.deepEqual(
      browserReport.liveInputs?.fixture,
      {
        ...measurement(browserFixturePath),
      },
      'browser fixture binding drift',
    );
    assert.deepEqual(
      browserReport.liveInputs?.queries,
      Object.fromEntries(['human-igh.fa', 'mouse-igh.fa'].map((filename) => [
        filename,
        {
          ...measurement(path.join(browserQueryRoot, filename)),
        },
      ])),
      'browser query binding drift',
    );
    writeCanonicalFile(path.join(browserRoot, 'browser.json'), browserReport);
    attest('browser-after');

    attest('audits-before');
    const metadataAndRightsAudit = portableEvidenceValue(
      auditMetadataAndRights(binding, CARGO_MANIFEST_PATH),
      evidenceRoot,
      stagingRoot,
      { externalPaths: true },
    );
    writeCanonicalFile(path.join(auditsRoot, 'metadata-rights-audit.json'), metadataAndRightsAudit);
    const phaseCommandManifest = commandManifestFor(commands);
    assertExecutedCommandsPlanned(
      plannedCommands,
      portableCommandManifest(phaseCommandManifest, stagingRoot),
    );
    const phaseNoUploadAudit = auditNoUpload(phaseCommandManifest, {
      browserRequests: browserReport.requests,
      configurationFiles: NO_UPLOAD_CONFIGURATION_FILES,
      networkBootstrapAuthorization: null,
    });
    assert.equal(phaseNoUploadAudit.status, 'passed');
    attest('audits-after');

    attest('report-before');
    const toolchains = collectToolchains(
      binding,
      browserReport,
      runProcess,
      commandNow,
      commands,
      injectedTestProcessRunner,
      stagingRoot,
      auditsRoot,
      evidenceRoot,
      pinnedDistributionExecutables,
    );
    const commandManifest = commandManifestFor(commands);
    assertExecutedCommandsPlanned(
      plannedCommands,
      portableCommandManifest(commandManifest, stagingRoot),
    );
    writeCanonicalFile(
      path.join(auditsRoot, 'command-manifest.json'),
      portableEvidenceValue(commandManifest, evidenceRoot, stagingRoot),
    );
    const noUploadAudit = portableEvidenceValue(auditNoUpload(commandManifest, {
      browserRequests: browserReport.requests,
      configurationFiles: NO_UPLOAD_CONFIGURATION_FILES,
      networkBootstrapAuthorization: null,
    }), evidenceRoot, stagingRoot, { externalPaths: true });
    writeCanonicalFile(path.join(auditsRoot, 'no-upload-audit.json'), noUploadAudit);
    const intermediateLeakScanCache = new Map();
    const generatedEvidenceLeakAudit = portableEvidenceValue(auditGenerated({
      root: stagingRoot,
      controlledDigestIndex,
      excludedPaths: [workRoot],
      scannedFileCache: intermediateLeakScanCache,
    }), evidenceRoot, stagingRoot);
    verifyDigestIndex('after generated-evidence audit');
    writeCanonicalFile(
      path.join(auditsRoot, 'generated-evidence-leak-audit.json'),
      generatedEvidenceLeakAudit,
    );
    const physicalCommandRecords = Object.freeze(commands.map((command) =>
      physicalEvidenceValue(command.record, stagingRoot)
    ));
    const recordedCommands = Object.freeze(physicalCommandRecords.map((record) =>
      portableCommandRecord(record, evidenceRoot, stagingRoot)
    ));
    const commandReadAudit = portableEvidenceValue(
      buildCommandReadAudit(physicalCommandRecords, {
        stagingRoot,
        candidatePath: binding.candidate.path,
      }),
      evidenceRoot,
      stagingRoot,
    );
    const reportPath = path.join(stagingRoot, 'distribution-qualification-report.json');
    const summaryPath = path.join(stagingRoot, 'SUMMARY.md');
    const finalManifestPath = path.join(stagingRoot, 'final-artifact-manifest.json');
    const finalGeneratedEvidenceLeakAuditPath = path.join(
      auditsRoot,
      'generated-evidence-leak-audit-final.json',
    );
    const finalManifestLeakAuditPath = path.join(
      auditsRoot,
      'generated-evidence-leak-audit-manifest.json',
    );
    const preFreezeChecksPath = path.join(stagingRoot, 'pre-freeze-checks.json');
    const completedEvidencePath = path.join(stagingRoot, 'completed-evidence.json');
    const completedEvidenceLeakAuditPath = path.join(
      auditsRoot,
      'generated-evidence-leak-audit-completed-evidence.json',
    );
    const terminalEvidenceEnvelopePath = path.join(stagingRoot, 'terminal-evidence-envelope.json');
    attest('freeze-before');
    await recheckWorkspace(workspace, workspacePaths);
    removeDistributionWorkspace(staging);
    assertBrowserInputAttestationsArePathless(browserReport);
    const evidenceInventoryPath = path.join(stagingRoot, 'evidence-inventory.json');
    const freezePath = path.join(stagingRoot, 'freeze-record.json');
    const postFreezePath = path.join(stagingRoot, 'post-freeze-attestation.json');
    const freezeBinding = attest('freeze-record-before');
    const reattestationsPath = path.join(stagingRoot, 'candidate-reattestations.json');
    candidateFreeze = freezeStoredCandidate(workspace, storageRootFd, binding.candidate, storedPath);
    const storedCandidate = candidateFreeze.identity;
    const postFreezeBinding = attest('post-freeze-before-report');
    attest('report-finalization-before');
    const finalReattestations = Object.freeze({
      schema: 'cdr3po.distribution-candidate-reattestations/1',
      status: 'passed',
      candidateSha256: binding.candidate.sha256,
      checks: Object.freeze([...checks]),
    });
    writeCanonicalFile(reattestationsPath, finalReattestations);
    const checksCompletedAt = now().toISOString();
    const preFreezeChecks = Object.freeze({
      schema: 'cdr3po.distribution-pre-freeze-checks/1',
      status: 'passed',
      candidateSha256: binding.candidate.sha256,
      candidateBinding: bindingRecord,
      workspace,
      evidence: Object.freeze({
        browser: evidenceContractIdentity(browserReport),
        commandReadAudit: evidenceContractIdentity(commandReadAudit),
        commands: evidenceContractIdentity(recordedCommands),
        consumers: evidenceContractIdentity({ npm, bun }),
        generatedEvidenceLeakAudit: evidenceContractIdentity(generatedEvidenceLeakAudit),
        inventory: evidenceContractIdentity(inventory),
        leakAudit: evidenceContractIdentity(leakAudit),
        metadataAndRightsAudit: evidenceContractIdentity(metadataAndRightsAudit),
        noUploadAudit: evidenceContractIdentity(noUploadAudit),
        toolchains: evidenceContractIdentity(toolchains),
      }),
      checks: Object.freeze([...checks]),
      startedAt,
      checksCompletedAt,
    });
    writeCanonicalFile(preFreezeChecksPath, preFreezeChecks);
    const preFreezeChecksIdentity = portableIdentity(
      { path: preFreezeChecksPath, ...measurement(preFreezeChecksPath) },
      evidenceRoot,
      stagingRoot,
    );
    const evidenceInventory = buildEvidenceInventory(stagingRoot, {
      exclude: finalArtifactManifestExcludedFiles(stagingRoot),
      recordedRoot: evidenceRoot,
    });
    writeCanonicalFile(evidenceInventoryPath, evidenceInventory);
    const freezeRecord = buildFreezeRecord({
      binding: freezeBinding,
      evidenceInventory,
      storageControl: workspace,
      storedCandidate,
      postFreeze: {
        candidateSha256: storedCandidate.sha256,
        evidenceInventoryAggregateSha256: evidenceInventory.aggregateSha256,
      },
      finalBindingAttestation: checks.at(-3),
      finalReportAttestation: checks.at(-1),
      reattestations: portableIdentity(
        { path: reattestationsPath, ...measurement(reattestationsPath) },
        evidenceRoot,
        stagingRoot,
      ),
      preFreezeChecks: preFreezeChecksIdentity,
      toolchains,
      frozenAt: now().toISOString(),
    });
    validateFreezeRecord(freezeRecord, binding);
    writeCanonicalFile(freezePath, freezeRecord);
    const freezeRecordIdentity = portableIdentity(
      { path: freezePath, ...measurement(freezePath) },
      evidenceRoot,
      stagingRoot,
    );
    const postFreezeAttestation = buildPostFreezeAttestation({
      binding: postFreezeBinding,
      freezeRecordIdentity,
      evidenceInventory,
      storedCandidate,
      attestedAt: now().toISOString(),
      bindingAttestation: checks.at(-2),
      preFreezeChecks: preFreezeChecksIdentity,
    });
    writeCanonicalFile(postFreezePath, postFreezeAttestation);
    validatePostFreezeAttestation(postFreezeAttestation, binding);
    const storageFreeze = storageFreezePlan({
      binding,
      evidenceInventory,
      storedCandidate,
      freezeRecord: freezeRecordIdentity,
      postFreezeAttestation: portableIdentity(
        { path: postFreezePath, ...measurement(postFreezePath) },
        evidenceRoot,
        stagingRoot,
      ),
    });
    const report = buildDistributionReport({
      binding,
      bindingRecord,
      storageControl: workspace,
      storageFreeze,
      commands: recordedCommands,
      commandReadAudit,
      consumers: { npm, bun },
      browser: browserReport,
      inventory,
      leakAudit,
      metadataAndRightsAudit,
      noUploadAudit,
      generatedEvidenceLeakAudit,
      toolchains,
      checks,
      startedAt,
      checksCompletedAt,
    });
    assertPublishedTracePaths(report, evidenceRoot, stagingRoot);
    writeCanonicalFile(reportPath, report);
    const summary = distributionSummary(report);
    validateDistributionSummary(report, summary);
    fs.writeFileSync(summaryPath, summary, { mode: 0o600 });
    const reportIdentity = portableIdentity(
      { path: reportPath, ...measurement(reportPath) },
      evidenceRoot,
      stagingRoot,
    );
    const summaryIdentity = portableIdentity(
      { path: summaryPath, ...measurement(summaryPath) },
      evidenceRoot,
      stagingRoot,
    );
    writeChecksumSidecar(reportPath);
    writeChecksumSidecar(summaryPath);
    writeChecksumSidecar(evidenceInventoryPath);
    writeChecksumSidecar(freezePath);
    writeChecksumSidecar(postFreezePath);
    writeChecksumSidecar(reattestationsPath);
    writeChecksumSidecar(preFreezeChecksPath);
    const finalGeneratedEvidenceLeakAudit = portableEvidenceValue(auditGenerated({
      root: stagingRoot,
      controlledDigestIndex,
      excludedFiles: [
        path.join(auditsRoot, 'generated-evidence-leak-audit.json'),
        finalGeneratedEvidenceLeakAuditPath,
      ],
      scannedFileCache: intermediateLeakScanCache,
    }), evidenceRoot, stagingRoot);
    assert.equal(
      finalGeneratedEvidenceLeakAudit.status,
      'passed',
      'final generated-evidence leak audit did not pass',
    );
    assert.deepEqual(
      finalGeneratedEvidenceLeakAudit.matches,
      [],
      'final generated-evidence leak audit found prohibited matches',
    );
    writeCanonicalFile(finalGeneratedEvidenceLeakAuditPath, finalGeneratedEvidenceLeakAudit);
    writeChecksumSidecar(finalGeneratedEvidenceLeakAuditPath);
    await recheckWorkspace(workspace, workspacePaths);
    const finalArtifactPaths = Object.freeze({
      binding: bindingPath,
      evidenceInventory: evidenceInventoryPath,
      finalGeneratedEvidenceLeakAudit: finalGeneratedEvidenceLeakAuditPath,
      freezeRecord: freezePath,
      postFreezeAttestation: postFreezePath,
      reattestations: reattestationsPath,
      report: reportPath,
      summary: summaryPath,
    });
    const finalArtifactManifest = buildFinalArtifactManifest({
      root: evidenceRoot,
      sourceRoot: stagingRoot,
      candidateSha256: binding.candidate.sha256,
      createdAt: now().toISOString(),
      artifacts: Object.fromEntries(
        Object.entries(finalArtifactPaths).map(([name, file]) => [
          name,
          portableIdentity({ path: file, ...measurement(file) }, evidenceRoot, stagingRoot),
        ]),
      ),
    });
    writeCanonicalFile(finalManifestPath, finalArtifactManifest);
    writeChecksumSidecar(finalManifestPath);
    const finalManifestLeakAudit = portableEvidenceValue(auditGenerated({
      root: stagingRoot,
      controlledDigestIndex,
      excludedFiles: [
        path.join(auditsRoot, 'generated-evidence-leak-audit.json'),
        finalGeneratedEvidenceLeakAuditPath,
        finalManifestLeakAuditPath,
        completedEvidenceLeakAuditPath,
      ],
      scannedFileCache: intermediateLeakScanCache,
    }), evidenceRoot, stagingRoot);
    assert.equal(finalManifestLeakAudit.status, 'passed', 'final manifest leak audit did not pass');
    assert.deepEqual(
      finalManifestLeakAudit.matches,
      [],
      'final manifest leak audit found prohibited matches',
    );
    writeCanonicalFile(finalManifestLeakAuditPath, finalManifestLeakAudit);
    writeChecksumSidecar(finalManifestLeakAuditPath);
    const completedEvidence = buildCompletedEvidenceIdentity({
      root: evidenceRoot,
      candidateSha256: binding.candidate.sha256,
      createdAt: now().toISOString(),
      artifacts: {
        binding: portableIdentity({ path: bindingPath, ...measurement(bindingPath) }, evidenceRoot, stagingRoot),
        evidenceInventory: portableIdentity({ path: evidenceInventoryPath, ...measurement(evidenceInventoryPath) }, evidenceRoot, stagingRoot),
        finalArtifactManifest: portableIdentity({ path: finalManifestPath, ...measurement(finalManifestPath) }, evidenceRoot, stagingRoot),
        finalGeneratedEvidenceLeakAudit: portableIdentity({ path: finalGeneratedEvidenceLeakAuditPath, ...measurement(finalGeneratedEvidenceLeakAuditPath) }, evidenceRoot, stagingRoot),
        finalManifestLeakAudit: portableIdentity({ path: finalManifestLeakAuditPath, ...measurement(finalManifestLeakAuditPath) }, evidenceRoot, stagingRoot),
        freezeRecord: portableIdentity({ path: freezePath, ...measurement(freezePath) }, evidenceRoot, stagingRoot),
        postFreezeAttestation: portableIdentity({ path: postFreezePath, ...measurement(postFreezePath) }, evidenceRoot, stagingRoot),
        reattestations: portableIdentity({ path: reattestationsPath, ...measurement(reattestationsPath) }, evidenceRoot, stagingRoot),
        report: reportIdentity,
        summary: summaryIdentity,
      },
      verifyArtifacts: false,
    });
    writeCanonicalFile(completedEvidencePath, completedEvidence);
    writeChecksumSidecar(completedEvidencePath);
    const completedEvidenceLeakAudit = portableEvidenceValue(auditGenerated({
      root: stagingRoot,
      controlledDigestIndex,
      excludedFiles: [
        path.join(auditsRoot, 'generated-evidence-leak-audit.json'),
        finalGeneratedEvidenceLeakAuditPath,
        finalManifestLeakAuditPath,
        completedEvidenceLeakAuditPath,
      ],
      scannedFileCache: intermediateLeakScanCache,
    }), evidenceRoot, stagingRoot);
    assert.equal(
      completedEvidenceLeakAudit.status,
      'passed',
      'completed evidence leak audit did not pass',
    );
    assert.deepEqual(
      completedEvidenceLeakAudit.matches,
      [],
      'completed evidence leak audit found prohibited matches',
    );
    writeCanonicalFile(completedEvidenceLeakAuditPath, completedEvidenceLeakAudit);
    writeChecksumSidecar(completedEvidenceLeakAuditPath);
    const terminalEvidenceEnvelope = buildTerminalEvidenceEnvelope({
      root: evidenceRoot,
      candidateSha256: binding.candidate.sha256,
      createdAt: now().toISOString(),
      completionCore: portableIdentity(
        { path: completedEvidencePath, ...measurement(completedEvidencePath) },
        evidenceRoot,
        stagingRoot,
      ),
      freeze: {
        evidenceInventory: portableIdentity(
          { path: evidenceInventoryPath, ...measurement(evidenceInventoryPath) },
          evidenceRoot,
          stagingRoot,
        ),
        finalArtifactManifest: portableIdentity(
          { path: finalManifestPath, ...measurement(finalManifestPath) },
          evidenceRoot,
          stagingRoot,
        ),
        freezeRecord: portableIdentity(
          { path: freezePath, ...measurement(freezePath) },
          evidenceRoot,
          stagingRoot,
        ),
        postFreezeAttestation: portableIdentity(
          { path: postFreezePath, ...measurement(postFreezePath) },
          evidenceRoot,
          stagingRoot,
        ),
      },
      terminalLeakAudits: {
        completedEvidence: portableIdentity(
          { path: completedEvidenceLeakAuditPath, ...measurement(completedEvidenceLeakAuditPath) },
          evidenceRoot,
          stagingRoot,
        ),
        finalArtifacts: portableIdentity(
          { path: finalGeneratedEvidenceLeakAuditPath, ...measurement(finalGeneratedEvidenceLeakAuditPath) },
          evidenceRoot,
          stagingRoot,
        ),
        finalManifest: portableIdentity(
          { path: finalManifestLeakAuditPath, ...measurement(finalManifestLeakAuditPath) },
          evidenceRoot,
          stagingRoot,
        ),
      },
      checksumSidecars: terminalChecksumSidecarIdentities({
        stagingRoot,
        evidenceRoot,
        targets: [
          bindingPath,
          reattestationsPath,
          completedEvidencePath,
          reportPath,
          evidenceInventoryPath,
          finalManifestPath,
          freezePath,
          postFreezePath,
          preFreezeChecksPath,
          summaryPath,
          completedEvidenceLeakAuditPath,
          finalGeneratedEvidenceLeakAuditPath,
          finalManifestLeakAuditPath,
        ],
      }),
      verifyArtifacts: false,
    });
    writeCanonicalFile(terminalEvidenceEnvelopePath, terminalEvidenceEnvelope);
    writeChecksumSidecar(terminalEvidenceEnvelopePath);
    const finalManifestIdentity = portableIdentity(
      { path: finalManifestPath, ...measurement(finalManifestPath) },
      evidenceRoot,
      stagingRoot,
    );
    const reportRelation = path.relative(stagingRoot, reportPath);
    const summaryRelation = path.relative(stagingRoot, summaryPath);
    assertStorageRootIdentity(workspace, storageRootFd);
    staging.assertStaged();
    if (dependencies.makeImmutableTree) dependencies.makeImmutableTree(stagingRoot);
    freezeDirectory(staging.fd);
    const completeScan = portableEvidenceValue(auditGenerated({
      root: stagingRoot,
      controlledDigestIndex,
    }), evidenceRoot, stagingRoot);
    const completeInventory = buildEvidenceInventory(stagingRoot, { recordedRoot: evidenceRoot });
    assert.equal(completeScan.status, 'passed', 'full-tree leak audit did not pass');
    assert.deepEqual(completeScan.matches, [], 'full-tree leak audit reported matches');
    assert.deepEqual(completeScan.excludedPaths, [], 'full-tree leak audit excluded directories');
    assert.deepEqual(completeScan.excludedFiles, [], 'full-tree leak audit excluded files');
    assert.deepEqual(completeScan.controlledDigestIndex, controlledDigestIndex.identity, 'full-tree leak audit index drift');
    assert.equal(completeScan.aggregateSha256, completeInventory.aggregateSha256, 'full-tree leak audit inventory digest drift');
    assert.equal(completeScan.filesScanned, completeInventory.files.length, 'full-tree leak audit count drift');
    assert.equal(completeScan.bytesScanned, completeInventory.files.reduce((total, file) => total + file.bytes, 0),
      'full-tree leak audit byte count drift');
    const completeScanPath = path.join(fullTreeAuditRoot, 'full-tree-leak-audit.json');
    auditStaging = createEvidenceStaging(fullTreeAuditRoot);
    const stagedScanPath = path.join(auditStaging.path, path.basename(completeScanPath));
    writeCanonicalFile(stagedScanPath, {
      schema: 'cdr3po.distribution-full-tree-leak-audit/1',
      status: 'passed',
      candidateSha256: binding.candidate.sha256,
      audit: completeScan,
      evidenceInventory: { files: completeInventory.files.length, sha256: completeInventory.aggregateSha256 },
      terminalEnvelope: portableIdentity({ path: terminalEvidenceEnvelopePath, ...measurement(terminalEvidenceEnvelopePath) }, evidenceRoot, stagingRoot),
      terminalEnvelopeChecksum: portableIdentity({ path: `${terminalEvidenceEnvelopePath}.sha256`, ...measurement(`${terminalEvidenceEnvelopePath}.sha256`) }, evidenceRoot, stagingRoot),
    });
    writeChecksumSidecar(stagedScanPath);
    freezeDirectory(auditStaging.fd);
    const retainedScanIdentity = measurement(stagedScanPath);
    verifyDigestIndex('before publication');
    verifyPinnedDistributionExecutables(
      pinnedDistributionExecutables,
      DISTRIBUTION_EXECUTABLES,
      'before publication',
    );
    await recheckWorkspace(workspace, workspacePaths);
    assertStorageRootIdentity(workspace, storageRootFd);
    candidateFreeze.verify();
    if (promoteEvidence) promoteEvidence(stagingRoot, evidenceRoot, workspace, storageRootFd);
    else staging.promote();
    staging.assertPublished();
    const publishedReportIdentity = Object.freeze({
      ...reportIdentity,
      path: path.resolve(evidenceRoot, reportRelation),
    });
    const publishedSummaryIdentity = Object.freeze({
      ...summaryIdentity,
      path: path.resolve(evidenceRoot, summaryRelation),
    });
    verifyPublished({
      binding: verifyDistributionBinding(options, workspace, fixtureClaimRoot),
      publishedBinding,
      evidenceRoot,
      reportIdentity: publishedReportIdentity,
      summaryIdentity: publishedSummaryIdentity,
      evidenceInventory,
      freezeRecord,
      storedCandidate,
      finalManifestIdentity: Object.freeze({
        ...finalManifestIdentity,
        path: path.resolve(evidenceRoot, path.relative(stagingRoot, finalManifestPath)),
      }),
      completedEvidence,
      terminalEvidenceEnvelope,
    });
    verifyImmutableEvidenceTree(evidenceRoot);
    staging.assertPublished();
    candidateFreeze.verify();
    const terminalEvidenceAuthority = verifyPublishedTerminalEvidence(evidenceRoot);
    assert.deepEqual(buildEvidenceInventory(evidenceRoot), completeInventory, 'published evidence differs from full-tree leak scan');
    auditStaging.promote();
    verifyChecksumSidecar(completeScanPath);
    assert.deepEqual(measurement(completeScanPath), retainedScanIdentity, 'published full-tree leak audit identity drift');
    return Object.freeze({
      schema: 'cdr3po.distribution-qualification-run/1',
      status: 'passed',
      evidenceRoot,
      report: { path: path.join(evidenceRoot, path.basename(reportPath)), ...measurement(path.join(evidenceRoot, path.basename(reportPath))) },
      summary: { path: path.join(evidenceRoot, path.basename(summaryPath)), ...measurement(path.join(evidenceRoot, path.basename(summaryPath))) },
      freezeRecord: { path: path.join(evidenceRoot, path.basename(freezePath)), ...measurement(path.join(evidenceRoot, path.basename(freezePath))) },
      finalArtifactManifest: {
        path: path.join(evidenceRoot, path.basename(finalManifestPath)),
        ...measurement(path.join(evidenceRoot, path.basename(finalManifestPath))),
      },
      fullTreeLeakAudit: { path: completeScanPath, ...measurement(completeScanPath) },
      terminalEvidenceAuthority,
    });
  } catch (error) {
    const cleanupErrors = [];
    for (const workspace of [auditStaging, staging, candidateFreeze]) {
      try { workspace?.rollback(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        'distribution qualification failed and controlled rollback was incomplete',
      );
    }
    throw error;
  } finally {
    if (pinnedDistributionExecutables !== undefined) closePinnedFiles(pinnedDistributionExecutables);
    candidateFreeze?.close();
    auditStaging?.close();
    staging?.close();
    if (storageRootFd !== undefined) fs.closeSync(storageRootFd);
  }
}

function removeDistributionWorkspace(staging) {
  staging.assertStaged();
  const work = path.join(descriptorPath(staging.fd), 'work');
  const fd = fs.openSync(work, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    removeDirectoryContents(fd);
    assert.ok(sameFile(fs.fstatSync(fd, { bigint: true }), fs.lstatSync(work, { bigint: true })), 'distribution workspace identity changed during cleanup');
    fs.rmdirSync(work);
  } finally {
    fs.closeSync(fd);
  }
  staging.assertStaged();
}

async function qualifyConsumer({
  runtime,
  root,
  evidencePath,
  binding,
  queryRoot,
  runProcess,
  commandNow,
  commands,
  attest,
  executables,
  pinnedDistributionExecutables: providedPinnedExecutables,
  evidenceRoot,
  stagingRoot,
  consumerEvidenceRoot,
}) {
  const candidateChecks = [];
  const checkCandidate = (check) => {
    const bytes = readSealedPackInput(binding.candidate.path, `${check}: candidate`, { limit: MAX_CANDIDATE_TAR_BYTES });
    const actual = artifactIdentity(bytes);
    assert.equal(actual.sha256, binding.candidate.sha256, `${check}: candidate SHA-256 drift`);
    assert.equal(actual.integrity, binding.candidate.integrity, `${check}: candidate npm integrity drift`);
    assert.equal(actual.bytes, binding.candidate.bytes, `${check}: candidate size drift`);
    candidateChecks.push({ check, bytes: actual.bytes, sha256: actual.sha256, npmIntegrity: actual.integrity });
  };
  const ownsPinnedExecutables = providedPinnedExecutables === undefined;
  const pinnedDistributionExecutables = providedPinnedExecutables ?? openDistributionExecutables();
  try {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const packagePath = path.join(root, 'package.json');
  const packageJson = {
    dependencies: {
      [binding.candidate.package]: `file:${binding.candidate.path}`,
    },
    name: runtime === 'npm'
      ? 'cdr3po-npm-distribution-consumer'
      : 'cdr3po-bun-distribution-consumer',
    private: true,
    type: 'module',
    version: '1.0.0',
  };
  fs.writeFileSync(packagePath, canonicalJson(packageJson), { mode: 0o600 });
  const packageBeforeBootstrap = measurement(packagePath);
  const lockPath = path.join(root, runtime === 'npm' ? 'package-lock.json' : 'bun.lock');
  const bootstrapCommand = runtime === 'npm'
    ? [
        executables.node,
        executables.npmCli,
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--offline',
      ]
    : [
        executables.bun,
        'install',
        '--lockfile-only',
        '--ignore-scripts',
        '--offline',
        '--save-text-lockfile',
      ];
  checkCandidate(`${runtime} lock bootstrap`);
  const bootstrap = runAndRecord(
    runProcess,
    commandNow,
    bootstrapCommand[0],
    bootstrapCommand.slice(1),
    {
      cwd: root,
      label: `${runtime} lock bootstrap`,
      traceRoot: stagingRoot,
      retainTraceRoot: consumerEvidenceRoot,
      recordedRetainTraceRoot: path.join(evidenceRoot, 'consumers'),
      readablePaths: [binding.candidate.path],
      pinnedFiles: runtime === 'npm'
        ? [pinnedDistributionExecutables.node, pinnedDistributionExecutables.npmCli]
        : [pinnedDistributionExecutables.bun],
    },
  );
  commands.push(bootstrap.command);
  assert.deepEqual(
    measurement(packagePath),
    packageBeforeBootstrap,
    `${runtime} lock bootstrap mutated package.json`,
  );
  assert.ok(fs.statSync(lockPath).isFile(), `${runtime} lock bootstrap did not create its lockfile`);
  fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
  assert.ok(!fs.existsSync(path.join(root, 'node_modules')), `${runtime} lock bootstrap cleanup failed`);
  checkCandidate(`${runtime} lock binding`);
  const before = { package: measurement(packagePath), lock: measurement(lockPath) };
  const expectedLockBinding = runtime === 'npm'
    ? verifyNpmConsumerLock(fs.readFileSync(lockPath), binding, root)
    : verifyBunConsumerLock(fs.readFileSync(lockPath), binding, root);
  const installCommand = runtime === 'npm'
    ? [executables.node, executables.npmCli, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--offline']
    : [executables.bun, 'install', '--frozen-lockfile', '--ignore-scripts', '--offline'];
  checkCandidate(`${runtime} locked install`);
  const install = runAndRecord(runProcess, commandNow, installCommand[0], installCommand.slice(1), {
    cwd: root,
    label: `${runtime} locked install`,
    traceRoot: stagingRoot,
    retainTraceRoot: consumerEvidenceRoot,
    recordedRetainTraceRoot: path.join(evidenceRoot, 'consumers'),
    readablePaths: [binding.candidate.path],
    pinnedFiles: runtime === 'npm'
      ? [pinnedDistributionExecutables.node, pinnedDistributionExecutables.npmCli]
      : [pinnedDistributionExecutables.bun],
  });
  commands.push(install.command);
  attest(`${runtime}-install-after`);
  assert.deepEqual(measurement(packagePath), before.package, `${runtime} install mutated package.json`);
  assert.deepEqual(measurement(lockPath), before.lock, `${runtime} install mutated its lockfile`);
  const verifiedLock = runtime === 'npm'
    ? verifyNpmConsumerLock(fs.readFileSync(lockPath), binding, root)
    : verifyBunConsumerLock(fs.readFileSync(lockPath), binding, root);
  assert.deepEqual(verifiedLock, expectedLockBinding, `${runtime} lock binding drift after install`);
  const installedRoot = path.join(root, 'node_modules', FINAL_PACKAGE);
  checkCandidate(`${runtime} installed inventory`);
  const installedInventory = verifyInstalledInventory(installedRoot, binding, {
    recordedRoot: path.join(evidenceRoot, 'consumers', `${runtime}-installed-package`),
  });
  checkCandidate(`${runtime} root import side-effect audit`);
  const rootSideEffects = await verifyRootImportSideEffects(
    installedRoot,
    binding,
    runProcess,
    commandNow,
    commands,
    stagingRoot,
    consumerEvidenceRoot,
    runtime,
    evidenceRoot,
    pinnedDistributionExecutables,
  );
  const exports = await verifyInstalledRuntimeExports(installedRoot, binding, {
    runImportAudit: ({ runtimeFile, subpath }) => {
      checkCandidate(`${runtime} ${subpath} installed export import audit`);
      return verifyInstalledExportImportSideEffects({
        runtime,
        installedRoot,
        binding,
        runtimeFile,
        subpath,
        runProcess,
        commandNow,
        commands,
        stagingRoot,
        consumerEvidenceRoot,
        evidenceRoot,
        pinnedDistributionExecutables,
      });
    },
  });
  const smokeHarnessPath = path.join(root, 'smoke-installed-consumer.mjs');
  fs.copyFileSync(
    path.join(REPOSITORY_ROOT, 'scripts/smoke-installed-consumer.mjs'),
    smokeHarnessPath,
    fs.constants.COPYFILE_EXCL,
  );
  fs.chmodSync(smokeHarnessPath, 0o600);
  const inputRoot = path.join(root, 'inputs');
  const installedQueryRoot = path.join(inputRoot, 'queries');
  const installedFixturePath = path.join(inputRoot, 'fixture.fa');
  const installedWorkerHostPath = path.join(inputRoot, 'worker-node-host.mjs');
  fs.mkdirSync(installedQueryRoot, { recursive: true, mode: 0o700 });
  for (const filename of ['human-igh.fa', 'mouse-igh.fa']) {
    fs.copyFileSync(
      path.join(queryRoot, filename),
      path.join(installedQueryRoot, filename),
      fs.constants.COPYFILE_EXCL,
    );
  }
  fs.copyFileSync(
    path.join(REPOSITORY_ROOT, 'tests/fixtures/trust4_port_toy.fa'),
    installedFixturePath,
    fs.constants.COPYFILE_EXCL,
  );
  fs.copyFileSync(
    path.join(REPOSITORY_ROOT, 'qualification/distribution/worker-node-host.mjs'),
    installedWorkerHostPath,
    fs.constants.COPYFILE_EXCL,
  );
  const typeSourcePath = path.join(root, 'consumer.ts');
  const typeSource = installedTypeConsumerSource();
  const typeCoverage = assertInstalledTypeConsumerCoverage(
    typeSource,
    Object.fromEntries(Object.entries(binding.packageJson.exports).map(([subpath, descriptor]) => [
      subpath,
      decodeUtf8(
        fs.readFileSync(
          path.join(installedRoot, candidateExportPath(descriptor.types, subpath, 'declarations')),
        ),
        `${subpath} installed declaration`,
      ),
    ])),
  );
  fs.writeFileSync(typeSourcePath, typeSource, { mode: 0o600 });
  const typeCommand = [
    executables.node,
    executables.tscCli,
    '--noEmit',
    '--strict',
    '--target',
    'ES2022',
    '--module',
    'ES2022',
    '--moduleResolution',
    'Bundler',
    '--lib',
    'ES2022,DOM',
    typeSourcePath,
  ];
  checkCandidate(`${runtime} installed type check`);
  const typeCheck = runAndRecord(runProcess, commandNow, typeCommand[0], typeCommand.slice(1), {
    cwd: root,
    label: `${runtime} installed type check`,
    traceRoot: stagingRoot,
    retainTraceRoot: consumerEvidenceRoot,
    recordedRetainTraceRoot: path.join(evidenceRoot, 'consumers'),
    pinnedFiles: [pinnedDistributionExecutables.node, pinnedDistributionExecutables.typescript],
  });
  commands.push(typeCheck.command);
  const smokeCommand = runtime === 'npm'
    ? [
        executables.node,
        smokeHarnessPath,
        runtime,
        root,
        inputRoot,
      ]
    : [
        executables.bun,
        '--no-install',
        smokeHarnessPath,
        runtime,
        root,
        inputRoot,
      ];
  checkCandidate(`${runtime} installed consumer checks`);
  const smoke = runAndRecord(runProcess, commandNow, smokeCommand[0], smokeCommand.slice(1), {
    cwd: root,
    label: `${runtime} installed consumer checks`,
    traceRoot: stagingRoot,
    retainTraceRoot: consumerEvidenceRoot,
    recordedRetainTraceRoot: path.join(evidenceRoot, 'consumers'),
    pinnedFiles: runtime === 'npm'
      ? [pinnedDistributionExecutables.node]
      : [pinnedDistributionExecutables.bun],
  });
  commands.push(smoke.command);
  checkCandidate(`${runtime} post-smoke`);
  const behavior = parseSingleJson(smoke.stdout, `${runtime} consumer output`);
  assert.equal(behavior.status, 'passed', `${runtime} consumer behavior failed`);
  assert.equal(behavior.runtime, runtime, `${runtime} consumer runtime drift`);
  verifyInstalledProfileEvidence(behavior.exactProfiles, runtime);
  assert.equal(behavior.cleanup?.complete, true, `${runtime} consumer cleanup did not complete`);
  assert.equal(behavior.cleanup?.unsettled, 0, `${runtime} consumer left unsettled resources`);
  assert.equal(
    behavior.cleanup?.resources?.activeDirect,
    0,
    `${runtime} consumer left an active Direct runtime`,
  );
  assert.equal(
    behavior.cleanup?.resources?.activeWorkers,
    0,
    `${runtime} consumer left an active Worker annotator`,
  );
  assert.equal(
    behavior.cleanup?.resources?.workerThreads?.active,
    0,
    `${runtime} consumer left an active Worker thread`,
  );
  assert.equal(
    behavior.direct?.failures?.integrity?.code,
    'REFERENCE_INTEGRITY_MISMATCH',
    `${runtime} Direct integrity failure evidence drift`,
  );
  assert.equal(
    behavior.direct?.failures?.queryRequired?.code,
    'QUERY_REQUIRED',
    `${runtime} Direct empty-query failure evidence drift`,
  );
  assert.equal(
    behavior.worker?.referenceFailure?.code,
    'REFERENCE_INTEGRITY_MISMATCH',
    `${runtime} Worker reference failure evidence drift`,
  );
  assert.equal(
    behavior.worker?.queryFailure?.code,
    'QUERY_REQUIRED',
    `${runtime} Worker empty-query failure evidence drift`,
  );
  assert.equal(
    behavior.worker?.protocolFailure?.triggering?.code,
    'WORKER_PROTOCOL_ERROR',
    `${runtime} Worker protocol failure evidence drift`,
  );
  assert.equal(
    behavior.worker?.protocolFailure?.pendingShared,
    true,
    `${runtime} Worker protocol pending rejection drift`,
  );
  assert.equal(
    behavior.worker?.protocolFailure?.futureShared,
    true,
    `${runtime} Worker protocol future rejection drift`,
  );
  assert.notEqual(
    behavior.worker?.capacityError?.code,
    behavior.worker?.resourceLimitError?.code,
    `${runtime} capacity/resource limit distinction drift`,
  );
  assert.equal(
    behavior.installedPackageRestoration?.restored,
    true,
    `${runtime} installed package was not restored after mutation checks`,
  );
  assert.deepEqual(
    behavior.runtimeImmutability,
    {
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
    `${runtime} runtime metadata immutability drift`,
  );
  assert.deepEqual(
    behavior.inputBindings?.fixture,
    measurement(installedFixturePath),
    `${runtime} installed consumer fixture binding drift`,
  );
  assert.deepEqual(
    behavior.inputBindings?.queries,
    Object.fromEntries(
      ['human-igh.fa', 'mouse-igh.fa'].map((filename) => [
        filename,
        measurement(path.join(installedQueryRoot, filename)),
      ]),
    ),
    `${runtime} installed consumer query binding drift`,
  );
  assert.deepEqual(
    behavior.inputBindings?.workerHost,
    runtime === 'npm'
      ? measurement(installedWorkerHostPath)
      : null,
    `${runtime} installed consumer worker-host binding drift`,
  );
  verifyInstalledInventory(installedRoot, binding, {
    recordedRoot: path.join(evidenceRoot, 'consumers', `${runtime}-installed-package-post-smoke`),
  });
  const inputAttestations = Object.freeze({
    fixture: pathlessIdentity(behavior.inputBindings.fixture),
    queries: Object.freeze(Object.fromEntries(
      Object.entries(behavior.inputBindings.queries).map(([name, identity]) => [
        name,
        pathlessIdentity(identity),
      ]),
    )),
    workerHost: behavior.inputBindings.workerHost === null
      ? null
      : pathlessIdentity(behavior.inputBindings.workerHost),
  });
  const publishedBehavior = Object.freeze({
    ...behavior,
    inputBindings: inputAttestations,
  });
  const evidence = Object.freeze({
    schema: 'cdr3po.distribution-consumer-evidence/1',
    status: 'passed',
    runtime,
    candidateSha256: binding.candidate.sha256,
    candidateChecks,
    lock: copiedConsumerFile(
      lockPath,
      path.join(consumerEvidenceRoot, `${runtime}-lock.json`),
      evidenceRoot,
      stagingRoot,
      verifiedLock,
    ),
    packageJson: copiedConsumerFile(
      packagePath,
      path.join(consumerEvidenceRoot, `${runtime}-package.json`),
      evidenceRoot,
      stagingRoot,
    ),
    lockBootstrap: portableCommandRecord(bootstrap.record, evidenceRoot, stagingRoot),
    install: portableCommandRecord(install.record, evidenceRoot, stagingRoot),
    inventory: installedInventory,
    rootImport: rootSideEffects,
    exports,
    typeCheck: portableCommandRecord(typeCheck.record, evidenceRoot, stagingRoot),
    typeCoverage,
    behavior: publishedBehavior,
    inputAttestations,
    smokeHarness: copiedConsumerFile(
      smokeHarnessPath,
      path.join(consumerEvidenceRoot, `${runtime}-smoke-installed-consumer.mjs`),
      evidenceRoot,
      stagingRoot,
    ),
    typeConsumer: copiedConsumerFile(
      typeSourcePath,
      path.join(consumerEvidenceRoot, `${runtime}-consumer.ts`),
      evidenceRoot,
      stagingRoot,
    ),
    cleanup: { complete: true, unsettled: 0 },
  });
  writeCanonicalFile(evidencePath, evidence);
  fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
  assert.ok(!fs.existsSync(path.join(root, 'node_modules')), `${runtime} node_modules cleanup failed`);
  return evidence;
  } finally {
    if (ownsPinnedExecutables) closePinnedFiles(pinnedDistributionExecutables);
  }
}

export async function verifyRootImportSideEffects(
  installedRoot,
  binding,
  runProcess,
  commandNow,
  commands,
  traceRoot = path.dirname(path.dirname(path.dirname(installedRoot))),
  retainTraceRoot = traceRoot,
  runtime = 'npm',
  evidenceRoot = retainTraceRoot,
  pinnedDistributionExecutables,
) {
  const ownsPinnedExecutables = pinnedDistributionExecutables === undefined;
  const activePinnedExecutables = pinnedDistributionExecutables ?? openDistributionExecutables();
  try {
    const harnessPath = path.join(path.dirname(installedRoot), '.root-import-audit.mjs');
    const rootModulePath = path.join(installedRoot, 'npm/dist/index.js');
    const allowedReads = [harnessPath, ...rootImportRuntimeFiles(installedRoot, binding)];
    const harness = [
      'const [rootUrl, packageName, version, publicationStatus, queryPolicy, limitPolicy] = process.argv.slice(2);',
      'let instantiations = 0;',
      'let fetches = 0;',
      'let workers = 0;',
      'WebAssembly.instantiate = async () => { instantiations += 1; throw new Error("root import instantiated WASM"); };',
      'WebAssembly.instantiateStreaming = async () => { instantiations += 1; throw new Error("root import instantiated WASM"); };',
      'WebAssembly.compile = async () => { instantiations += 1; throw new Error("root import compiled WASM"); };',
      'WebAssembly.compileStreaming = async () => { instantiations += 1; throw new Error("root import compiled WASM"); };',
      'WebAssembly.Module = function GuardedWebAssemblyModule() { instantiations += 1; throw new Error("root import constructed WebAssembly.Module"); };',
      'WebAssembly.Instance = function GuardedWebAssemblyInstance() { instantiations += 1; throw new Error("root import constructed WebAssembly.Instance"); };',
      'globalThis.fetch = async () => { fetches += 1; throw new Error("root import fetched an asset"); };',
      'globalThis.Worker = class { constructor() { workers += 1; throw new Error("root import created a Worker"); } };',
      'const root = await import(rootUrl);',
      'if (root.PACKAGE_NAME !== packageName) throw new Error("root package drift");',
      'if (root.VERSION !== version) throw new Error("root version drift");',
      'if (root.PACKAGE_METADATA.publicationStatus !== publicationStatus) throw new Error("root publication drift");',
      'if (root.COMPATIBILITY_PROFILES[0].queryPreparationPolicy !== queryPolicy) throw new Error("root query policy drift");',
      'if (root.COMPATIBILITY_PROFILES[0].runtimeLimitPolicy !== limitPolicy) throw new Error("root limit policy drift");',
      'process.stdout.write(`${JSON.stringify({ status: "passed", instantiations, fetches, workers })}\\n`);',
      '',
    ].join('\n');
    fs.writeFileSync(harnessPath, harness, { flag: 'wx', mode: 0o600 });
    try {
      assert.ok(runtime === 'npm' || runtime === 'bun', 'root import runtime must be npm or bun');
      const executable = runtime === 'npm'
        ? DISTRIBUTION_EXECUTABLES.node
        : DISTRIBUTION_EXECUTABLES.bun;
      const args = [
        ...(runtime === 'npm'
          ? ['--permission', ...allowedReads.map((allowed) => `--allow-fs-read=${allowed}`)]
          : ['--no-install']),
        harnessPath,
        `${pathToFileURL(rootModulePath).href}?root=${crypto.randomUUID()}`,
        binding.candidate.package,
        binding.candidate.version,
        binding.policy.publicationStatus,
        binding.policy.queryPreparationPolicy,
        binding.policy.runtimeLimitPolicy,
      ];
      const result = runAndRecord(
        runProcess,
        commandNow,
        executable,
        args,
        {
          cwd: path.dirname(harnessPath),
          writablePaths: [],
          readablePaths: [installedRoot],
          label: 'root import side-effect audit',
          traceRoot,
          retainTraceRoot,
          recordedRetainTraceRoot: path.join(evidenceRoot, 'consumers'),
          monitoredFileReads: rootImportReferenceFiles(installedRoot, binding),
          pinnedFiles: runtime === 'npm'
            ? [activePinnedExecutables.node]
            : [activePinnedExecutables.bun],
        },
      );
      commands.push(result.command);
      const output = parseSingleJson(result.stdout, 'root import side-effect audit output');
      assert.deepEqual(
        output,
        { status: 'passed', instantiations: 0, fetches: 0, workers: 0 },
        'root import side-effect evidence drift',
      );
      const referenceFileReads = result.record.networkConfinement?.monitoredFileReads?.total;
      assert.equal(
        referenceFileReads,
        0,
        `root import read packaged reference files: ${referenceFileReads ?? 'missing trace evidence'}`,
      );
      return Object.freeze({
        ...output,
        referenceFileReads,
        referenceFileReadEvidence: result.record.networkConfinement.monitoredFileReads,
        mode: runtime === 'npm'
          ? 'node-permission-subprocess'
          : 'bun-no-install-confinement-subprocess',
      });
    } finally {
      fs.rmSync(harnessPath, { force: true });
    }
  } finally {
    if (ownsPinnedExecutables) closePinnedFiles(activePinnedExecutables);
  }
}

function rootImportReferenceFiles(installedRoot, binding) {
  return Object.freeze((binding.inventory?.paths ?? [])
    .filter((relative) => relative.startsWith('references/') || relative === 'npm/dist/cdr3po.wasm')
    .map((relative) => Object.freeze({
      id: relative,
      path: path.resolve(installedRoot, relative),
    })));
}

async function verifyInstalledExportImportSideEffects({
  runtime,
  installedRoot,
  binding,
  runtimeFile,
  subpath,
  runProcess,
  commandNow,
  commands,
  stagingRoot,
  consumerEvidenceRoot,
  evidenceRoot,
  pinnedDistributionExecutables,
}) {
  const harnessPath = path.join(
    path.dirname(runtimeFile),
    `.export-import-audit-${commandSafeLabel(subpath)}-${crypto.randomUUID()}.mjs`,
  );
  const harness = [
    'const [runtimeUrl] = process.argv.slice(2);',
    'let instantiations = 0;',
    'let fetches = 0;',
    'let workers = 0;',
    'WebAssembly.instantiate = async () => { instantiations += 1; throw new Error("export import instantiated WASM"); };',
    'WebAssembly.instantiateStreaming = async () => { instantiations += 1; throw new Error("export import instantiated WASM"); };',
    'WebAssembly.compile = async () => { instantiations += 1; throw new Error("export import compiled WASM"); };',
    'WebAssembly.compileStreaming = async () => { instantiations += 1; throw new Error("export import compiled WASM"); };',
    'WebAssembly.Module = function GuardedWebAssemblyModule() { instantiations += 1; throw new Error("export import constructed WebAssembly.Module"); };',
    'WebAssembly.Instance = function GuardedWebAssemblyInstance() { instantiations += 1; throw new Error("export import constructed WebAssembly.Instance"); };',
    'globalThis.fetch = async () => { fetches += 1; throw new Error("export import fetched an asset"); };',
    'globalThis.Worker = class { constructor() { workers += 1; throw new Error("export import created a Worker"); } };',
    'const module = await import(runtimeUrl);',
    'process.stdout.write(`${JSON.stringify({ runtimeExports: Object.keys(module).sort(), sideEffects: { instantiations, fetches, workers } })}\\n`);',
    '',
  ].join('\n');
  fs.writeFileSync(harnessPath, harness, { flag: 'wx', mode: 0o600 });
  try {
    const executable = runtime === 'npm'
      ? DISTRIBUTION_EXECUTABLES.node
      : DISTRIBUTION_EXECUTABLES.bun;
    const args = [
      ...(runtime === 'npm' ? [] : ['--no-install']),
      harnessPath,
      `${pathToFileURL(runtimeFile).href}?distribution=${crypto.randomUUID()}`,
    ];
    const monitoredFileReads = installedRoot !== undefined && binding !== undefined
      ? rootImportReferenceFiles(installedRoot, binding)
      : [];
    const result = runAndRecord(runProcess, commandNow, executable, args, {
      cwd: path.dirname(runtimeFile),
      writablePaths: [],
      readablePaths: installedRoot === undefined ? [] : [installedRoot],
      label: `${runtime} ${subpath} installed export import audit`,
      traceRoot: stagingRoot,
      retainTraceRoot: consumerEvidenceRoot,
      recordedRetainTraceRoot: path.join(evidenceRoot, 'consumers'),
      monitoredFileReads,
      pinnedFiles: runtime === 'npm'
        ? [pinnedDistributionExecutables.node]
        : [pinnedDistributionExecutables.bun],
    });
    commands.push(result.command);
    if (monitoredFileReads.length > 0) {
      const monitoredReads = result.record.networkConfinement?.monitoredFileReads?.total;
      assert.equal(
        monitoredReads,
        0,
        `${runtime} ${subpath} import read packaged reference or WASM files: ${monitoredReads ?? 'missing trace evidence'}`,
      );
    }
    const evidence = parseSingleJson(result.stdout, `${runtime} ${subpath} export import audit output`);
    assert.ok(
      Array.isArray(evidence.runtimeExports) &&
        evidence.runtimeExports.length > 0 &&
        evidence.runtimeExports.every((name) => typeof name === 'string'),
      `${runtime} ${subpath} export import list drift`,
    );
    assert.deepEqual(
      evidence.sideEffects,
      { instantiations: 0, fetches: 0, workers: 0 },
      `${runtime} ${subpath} export import side effects drift`,
    );
    return Object.freeze({
      runtimeExports: Object.freeze([...evidence.runtimeExports].sort()),
      sideEffects: Object.freeze({ ...evidence.sideEffects }),
    });
  } finally {
    fs.rmSync(harnessPath, { force: true });
  }
}

function candidateInventory(binding) {
  return Object.freeze({
    schema: 'cdr3po.distribution-candidate-inventory/1',
    status: 'passed',
    candidateSha256: binding.candidate.sha256,
    paths: binding.inventory.paths,
    sha256: binding.inventory.sha256,
    bytes: binding.inventory.bytes,
    entryCount: binding.candidate.entryCount,
    unpackedSize: binding.candidate.unpackedSize,
  });
}

function serializableCandidateBinding(binding) {
  return Object.freeze({
    schema: binding.schema,
    status: binding.status,
    workspace: binding.workspace,
    candidate: binding.candidate,
    source: binding.source,
    lineage: binding.lineage,
    policy: binding.policy,
    evidence: binding.evidence,
    inventory: Object.freeze({
      paths: binding.inventory.paths,
      files: binding.inventory.files,
      sha256: binding.inventory.sha256,
      bytes: binding.inventory.bytes,
    }),
    manifest: binding.manifest,
    packageJson: binding.packageJson,
    toolchain: binding.toolchain,
  });
}

function collectBrowserEvidence(
  workspace,
  evidence,
  injectedTestBrowserRunner,
  destinationRoot,
  evidenceRoot,
  stagingRoot,
) {
  const reportPath = path.join(workspace, 'browser-evidence/playwright/report.json');
  const report = JSON.parse(decodeUtf8(fs.readFileSync(reportPath), 'browser qualification report'));
  const { networkConfinement, ...browserToolchain } = evidence.toolchain ?? {};
  assert.deepEqual(report.toolchain, browserToolchain, 'browser validation and Playwright toolchain drift');
  if (!injectedTestBrowserRunner) {
    assert.ok(networkConfinement !== undefined, 'browser confinement toolchain identity is missing');
  }
  const artifacts = {
    report: reportPath,
    screenshot: evidence.browserEvidence.screenshot,
    buildReport: evidence.buildReportPath,
    installedInventory: evidence.installedInventoryPath,
    installLog: path.join(workspace, 'npm-install.log'),
    buildLog: path.join(workspace, 'vite-build.log'),
    smokeLog: path.join(workspace, 'browser-smoke.log'),
  };
  fs.mkdirSync(destinationRoot, { recursive: true, mode: 0o700 });
  const copied = {};
  for (const [name, source] of Object.entries(artifacts)) {
    assert.ok(fs.statSync(source).isFile(), `browser ${name} evidence is missing`);
    const destination = path.join(destinationRoot, path.basename(source));
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    copied[name] = portableIdentity(
      { path: destination, ...measurement(destination) },
      evidenceRoot,
      stagingRoot,
    );
  }
  const commandResults = copyBrowserTraceEvidence(
    browserCommandResults(evidence, injectedTestBrowserRunner),
    path.join(path.dirname(destinationRoot), 'network-traces'),
    evidenceRoot,
    stagingRoot,
  );
  const portableCommands = portableBrowserCommands(
    evidence.commands,
    commandResults,
    evidenceRoot,
    stagingRoot,
  );
  const portableValidationPath = path.join(destinationRoot, 'browser-validation-evidence.json');
  const portableCandidate = portableBrowserCandidateEvidence(evidence.candidate);
  writeCanonicalFile(
    portableValidationPath,
    portableBrowserValidationEvidence(evidence, copied, portableCommands, portableCandidate),
  );
  copied.validation = portableIdentity(
    { path: portableValidationPath, ...measurement(portableValidationPath) },
    evidenceRoot,
    stagingRoot,
  );
  return Object.freeze({
    schema: 'cdr3po.distribution-browser-evidence/1',
    status: 'passed',
    candidate: portableCandidate,
    buildReport: evidence.buildReport,
    buildReportIdentity: copied.buildReport,
    artifacts: Object.freeze(copied),
    report: copied.report,
    screenshot: copied.screenshot,
    requests: report.requests,
    responses: report.responses,
    failedRequests: report.failedRequests,
    pageErrors: report.pageErrors,
    console: report.console,
    toolchain: evidence.toolchain,
    cleanup: report.report.cleanup,
    commands: portableCommands,
    commandResults,
    installedInventory: copied.installedInventory,
    installInputs: pathlessBrowserInstallInputs(evidence.installInputs),
    npmCacheSeed: pathlessBrowserNpmCacheSeed(evidence.npmCacheSeed),
    liveInputs: evidence.liveInputs,
  });
}

function portableBrowserCommands(commands, commandResults, evidenceRoot, stagingRoot) {
  return Object.freeze(Object.fromEntries(
    ['install', 'build', 'smoke'].map((name, index) => [
      name,
      portableBrowserCommand(
        commands[name],
        commandResults[index],
        evidenceRoot,
        stagingRoot,
      ),
    ]),
  ));
}

function portableBrowserCommand(command, commandResult, evidenceRoot, stagingRoot) {
  const portable = portableEvidenceValue(command, evidenceRoot, stagingRoot);
  return Object.freeze({
    ...portable,
    cwd: commandResult.cwd,
    result: Object.freeze({
      ...portable.result,
      networkConfinement: commandResult.networkConfinement,
    }),
  });
}

function portableBrowserValidationEvidence(evidence, copied, commands, candidate) {
  return Object.freeze({
    schema: evidence.schema,
    status: evidence.status,
    candidate,
    buildReport: evidence.buildReport,
    browserEvidence: Object.freeze({
      report: copied.report.path,
      reportSha256: copied.report.sha256,
      screenshot: copied.screenshot.path,
      screenshotSha256: copied.screenshot.sha256,
    }),
    buildReportPath: copied.buildReport.path,
    installedInventoryPath: copied.installedInventory.path,
    installInputs: pathlessBrowserInstallInputs(evidence.installInputs),
    npmCacheSeed: pathlessBrowserNpmCacheSeed(evidence.npmCacheSeed),
    liveInputs: Object.freeze({
      fixture: pathlessIdentity(evidence.liveInputs.fixture),
      queries: Object.freeze(Object.fromEntries(
        Object.entries(evidence.liveInputs.queries).map(([name, identity]) => [
          name,
          pathlessIdentity(identity),
        ]),
      )),
      tooling: Object.freeze(Object.fromEntries(
        Object.entries(evidence.liveInputs.tooling).map(([name, identity]) => [
          name,
          pathlessIdentity(identity),
        ]),
      )),
    }),
    commands,
    toolchain: evidence.toolchain,
  });
}

function portableBrowserCandidateEvidence(candidate) {
  return Object.freeze({
    receiptSha256: candidate?.receiptSha256,
    sha256After: candidate?.sha256After,
    sha256Before: candidate?.sha256Before,
  });
}

function pathlessBrowserNpmCacheSeed(seed) {
  assert.equal(seed?.schema, 'cdr3po.browser-npm-cache-seed/1', 'browser npm cache seed schema drift');
  return Object.freeze({
    schema: seed.schema,
    source: seed.source,
    entryCount: seed.entryCount,
    fileCount: seed.fileCount,
    bytes: seed.bytes,
    sha256: seed.sha256,
    entries: Object.freeze(seed.entries.map((entry) => Object.freeze({
      packagePath: entry.packagePath,
      resolved: entry.resolved,
      integrity: entry.integrity,
      index: Object.freeze({ ...entry.index }),
      content: Object.freeze({ ...entry.content }),
    }))),
  });
}

function withBrowserInputAttestations(browserReport) {
  return Object.freeze({
    ...browserReport,
    liveInputs: Object.freeze({
      fixture: pathlessIdentity(browserReport.liveInputs.fixture),
      queries: Object.freeze(Object.fromEntries(
        Object.entries(browserReport.liveInputs.queries).map(([name, identity]) => [
          name,
          pathlessIdentity(identity),
        ]),
      )),
      tooling: Object.freeze(Object.fromEntries(
        Object.entries(browserReport.liveInputs.tooling ?? {}).map(([name, identity]) => [
          name,
          pathlessIdentity(identity),
        ]),
      )),
    }),
  });
}

function pathlessIdentity(identity) {
  return Object.freeze({ bytes: identity.bytes, sha256: identity.sha256 });
}

function evidenceContractIdentity(value) {
  const bytes = Buffer.from(canonicalJson(value));
  return Object.freeze({ bytes: bytes.length, sha256: sha256(bytes) });
}

function assertBrowserInputAttestationsArePathless(browserReport) {
  for (const [label, identity] of [
    ['fixture', browserReport.liveInputs?.fixture],
    ...Object.entries(browserReport.liveInputs?.queries ?? {}).map(([name, identity]) => [
      `query ${name}`,
      identity,
    ]),
    ...Object.entries(browserReport.liveInputs?.tooling ?? {}).map(([name, identity]) => [
      `tooling ${name}`,
      identity,
    ]),
  ]) {
    assert.ok(identity && typeof identity === 'object', `browser ${label} identity is missing`);
    assert.deepEqual(Object.keys(identity).sort(), ['bytes', 'sha256']);
    assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes > 0, `browser ${label} size drift`);
    assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `browser ${label} digest drift`);
  }
}

function collectToolchains(
  binding,
  browserReport,
  runProcess,
  commandNow,
  commands,
  injectedTestProcessRunner,
  traceRoot,
  retainTraceRoot,
  evidenceRoot,
  pinnedDistributionExecutables,
) {
  const identities = { ...binding.toolchain };
  const identityCwd = path.join(traceRoot, 'work', 'toolchains');
  fs.mkdirSync(identityCwd, { recursive: true, mode: 0o700 });
  for (const [name, subjects, pinnedRoles, invocation] of [
    [
      'nodeDistribution',
      { executable: DISTRIBUTION_EXECUTABLES.node },
      { executable: 'node' },
      ({ executable }) => [executable, '--version'],
    ],
    [
      'npmDistribution',
      {
        executable: DISTRIBUTION_EXECUTABLES.node,
        subject: DISTRIBUTION_EXECUTABLES.npmCli,
      },
      { executable: 'node', subject: 'npmCli' },
      ({ executable, subject }) => [executable, subject, '--version'],
    ],
    [
      'bunDistribution',
      { executable: DISTRIBUTION_EXECUTABLES.bun },
      { executable: 'bun' },
      ({ executable }) => [executable, '--version'],
    ],
    [
      'typescriptDistribution',
      {
        executable: DISTRIBUTION_EXECUTABLES.node,
        subject: DISTRIBUTION_EXECUTABLES.tscCli,
      },
      { executable: 'node', subject: 'typescript' },
      ({ executable, subject }) => [executable, subject, '--version'],
    ],
  ]) {
    const pinnedSubjects = pinnedDistributionExecutables === undefined
      ? openPinnedToolchainSubjects(subjects, name)
      : pinnedToolchainSubjectsFromOpened(pinnedDistributionExecutables, pinnedRoles);
    try {
      const argv = invocation(pinnedSubjects.paths);
      const result = runAndRecord(runProcess, commandNow, argv[0], argv.slice(1), {
        cwd: identityCwd,
        label: `${name} identity`,
        traceRoot,
        retainTraceRoot,
        recordedRetainTraceRoot: path.join(evidenceRoot, 'audits'),
        pinnedFiles: pinnedSubjects.files,
        recordedArgv: invocation(subjects),
      });
      commands.push(result.command);
      const version = result.stdout.trim() || result.stderr.trim();
      assert.ok(version.length > 0, `${name} version is missing`);
      identities[name] = pinnedSubjects.identities.subject ?? pinnedSubjects.identities.executable;
      identities[name] = Object.freeze({ ...identities[name], version });
    } finally {
      pinnedSubjects.close();
    }
  }
  identities.host = {
    architecture: os.arch(),
    platform: os.platform(),
    release: os.release(),
  };
  identities.networkConfinement = Object.freeze({
    bubblewrap: confinementExecutableIdentity(
      NETWORK_CONFINEMENT_EXECUTABLES.bubblewrap,
      'bubblewrap',
    ),
    strace: confinementExecutableIdentity(
      NETWORK_CONFINEMENT_EXECUTABLES.strace,
      'strace',
    ),
  });
  const browserConfinement = browserReport.toolchain?.networkConfinement;
  if (browserConfinement !== undefined && !injectedTestProcessRunner) {
    for (const name of ['bubblewrap', 'strace']) {
      assert.deepEqual(
        {
          bytes: browserConfinement[name]?.bytes,
          path: browserConfinement[name]?.path,
          sha256: browserConfinement[name]?.sha256,
        },
        {
          bytes: identities.networkConfinement[name].bytes,
          path: identities.networkConfinement[name].path,
          sha256: identities.networkConfinement[name].sha256,
        },
        `browser ${name} confinement identity drift`,
      );
    }
  }
  for (const name of ['node', 'npmCli', 'python', 'playwright', 'chrome']) {
    validateExecutableIdentity(browserReport.toolchain?.[name], `browser ${name}`);
  }
  identities.browser = browserReport.toolchain;
  identities.distributionQualificationSource = measurement(SCRIPT_PATH);
  identities.gateSources = Object.freeze(Object.fromEntries(
    [
      'pixi.lock',
      'pixi.toml',
      'qualification/candidate/frozen-suites.mjs',
      'qualification/candidate/golden-suites.mjs',
      'qualification/candidate/pack-provenance.mjs',
      'qualification/candidate/pack-tar.mjs',
      'qualification/candidate/sealed-pack.mjs',
      'qualification/candidate/source-build.mjs',
      'qualification/candidate/subprocess.mjs',
      'qualification/controlled-files.mjs',
      'qualification/distribution/audits.mjs',
      'qualification/distribution/binding.mjs',
      'qualification/distribution/consumer.mjs',
      'qualification/distribution/network-confinement.mjs',
      'qualification/distribution/qualify.mjs',
      'qualification/distribution/report.mjs',
      'qualification/distribution/storage-control.mjs',
      'qualification/distribution/stored-candidate.mjs',
      'qualification/distribution/worker-node-host.mjs',
      'scripts/browser-build-contract.mjs',
      'scripts/browser-validation-lib.mjs',
      'scripts/run-browser-example-validation.mjs',
      'scripts/serve-browser-example.mjs',
      'scripts/setup-browser-example.mjs',
      'scripts/smoke-installed-consumer.mjs',
      'tests/browser_example_playwright.py',
      'tests/browser_example_smoke.mjs',
    ].map((relative) => [relative, measurement(path.join(REPOSITORY_ROOT, relative))]),
  ));
  return Object.freeze(identities);
}

function pinnedToolchainSubjectsFromOpened(pinnedDistributionExecutables, pinnedRoles) {
  const files = [];
  const identities = {};
  const paths = {};
  for (const [role, key] of Object.entries(pinnedRoles)) {
    const entry = pinnedDistributionExecutables[key];
    assert.ok(entry !== undefined, `pinned distribution executable is missing: ${key}`);
    identities[role] = entry.identity;
    paths[role] = entry.path;
    files.push(entry);
  }
  return Object.freeze({
    files: Object.freeze(files),
    identities: Object.freeze(identities),
    paths: Object.freeze(paths),
    close() {},
  });
}

function openPinnedToolchainSubjects(subjects, label) {
  const descriptors = [];
  const files = [];
  const identities = {};
  const paths = {};
  try {
    for (const [role, file] of Object.entries(subjects)) {
      const canonicalPath = fs.realpathSync.native(file);
      const descriptor = openRegularFilePath(canonicalPath);
      descriptors.push(descriptor);
      const bytes = readBoundedFileDescriptor(
        descriptor,
        MAX_DISTRIBUTION_EXECUTABLE_BYTES,
        `${label} ${role}`,
      );
      identities[role] = Object.freeze({
        path: canonicalPath,
        ...identityForBytes(bytes),
      });
      paths[role] = canonicalPath;
      files.push(Object.freeze({
        descriptor,
        environmentRoot: fs.realpathSync.native(DEFAULT_ENVIRONMENT_ROOT),
        identity: identities[role],
        kind: distributionPinnedKind(canonicalPath),
        path: canonicalPath,
        sourcePaths: distributionToolchainAliases(canonicalPath, [file]),
      }));
    }
  } catch (error) {
    for (const descriptor of descriptors) fs.closeSync(descriptor);
    throw error;
  }
  return Object.freeze({
    descriptors: Object.freeze([...descriptors]),
    files: Object.freeze(files),
    identities: Object.freeze(identities),
    paths: Object.freeze(paths),
    close() {
      for (const descriptor of descriptors) fs.closeSync(descriptor);
    },
  });
}

function companionEntryBundleSpec(kind, canonicalPath) {
  if (kind === 'npm') {
    return {
      path: path.resolve(path.dirname(canonicalPath), '..', 'lib', 'cli.js'),
      relativePath: 'lib/cli.js',
    };
  }
  if (kind === 'typescript') {
    return {
      path: path.resolve(path.dirname(canonicalPath), '..', 'lib', 'tsc.js'),
      relativePath: 'lib/tsc.js',
    };
  }
  return undefined;
}

export function openDistributionExecutables(
  executables = DISTRIBUTION_EXECUTABLES,
  { environmentRoot = DEFAULT_ENVIRONMENT_ROOT } = {},
) {
  const opened = {};
  const descriptors = [];
  const canonicalEnvironmentRoot = fs.realpathSync.native(environmentRoot);
  const requireEntryBundles = executables === DISTRIBUTION_EXECUTABLES;
  try {
    for (const [name, kind] of [
      ['node', 'node'],
      ['npmCli', 'npm'],
      ['bun', 'bun'],
      ['typescript', 'typescript'],
    ]) {
      const requestedPath = path.resolve(
        name === 'typescript' ? executables.tscCli : executables[name],
      );
      const canonicalPath = fs.realpathSync.native(requestedPath);
      const descriptor = openRegularFilePath(canonicalPath);
      descriptors.push(descriptor);
      const bytes = readBoundedFileDescriptor(
        descriptor,
        MAX_DISTRIBUTION_EXECUTABLE_BYTES,
        `pinned distribution ${name} executable`,
      );
      const identity = Object.freeze({
        path: canonicalPath,
        ...identityForBytes(bytes),
      });
      let entryBundle;
      const bundleSpec = companionEntryBundleSpec(kind, canonicalPath);
      if (bundleSpec !== undefined && (requireEntryBundles || fs.existsSync(bundleSpec.path))) {
        const canonicalBundlePath = fs.realpathSync.native(bundleSpec.path);
        const bundleDescriptor = openRegularFilePath(canonicalBundlePath);
        descriptors.push(bundleDescriptor);
        const bundleBytes = readBoundedFileDescriptor(
          bundleDescriptor,
          MAX_DISTRIBUTION_EXECUTABLE_BYTES,
          `pinned distribution ${name} entry bundle`,
        );
        entryBundle = Object.freeze({
          descriptor: bundleDescriptor,
          identity: Object.freeze({
            path: canonicalBundlePath,
            ...identityForBytes(bundleBytes),
          }),
          path: canonicalBundlePath,
          relativePath: bundleSpec.relativePath,
        });
      }
      opened[name] = Object.freeze({
        descriptor,
        ...(entryBundle === undefined ? {} : { entryBundle }),
        environmentRoot: canonicalEnvironmentRoot,
        identity,
        kind,
        path: canonicalPath,
        sourcePaths: distributionToolchainAliases(canonicalPath, [requestedPath], executables),
      });
    }
  } catch (error) {
    for (const descriptor of descriptors) fs.closeSync(descriptor);
    throw error;
  }
  return Object.freeze(opened);
}

export function verifyPinnedDistributionExecutables(
  pinnedExecutables,
  executables = DISTRIBUTION_EXECUTABLES,
  phase = 'before publication',
) {
  const requireEntryBundles = executables === DISTRIBUTION_EXECUTABLES;
  for (const name of ['node', 'npmCli', 'bun', 'typescript']) {
    const pinned = pinnedExecutables?.[name];
    assert.ok(pinned?.identity, `pinned distribution ${name} executable identity is missing`);
    const pinnedBytes = readBoundedFileDescriptor(
      pinned.descriptor,
      MAX_DISTRIBUTION_EXECUTABLE_BYTES,
      `pinned distribution ${name} executable`,
    );
    assert.deepEqual(
      identityForBytes(pinnedBytes),
      { bytes: pinned.identity.bytes, sha256: pinned.identity.sha256 },
      `pinned distribution ${name} executable descriptor drift ${phase}`,
    );
    const requestedPath = path.resolve(
      name === 'typescript' ? executables.tscCli : executables[name],
    );
    const canonicalPath = fs.realpathSync.native(requestedPath);
    assert.equal(
      canonicalPath,
      pinned.identity.path,
      `pinned distribution ${name} executable path drift ${phase}`,
    );
    const descriptor = openRegularFilePath(canonicalPath);
    try {
      const onDiskBytes = readBoundedFileDescriptor(
        descriptor,
        MAX_DISTRIBUTION_EXECUTABLE_BYTES,
        `on-disk distribution ${name} executable`,
      );
      assert.deepEqual(
        { path: canonicalPath, ...identityForBytes(onDiskBytes) },
        pinned.identity,
        `pinned distribution ${name} executable drift ${phase}`,
      );
    } finally {
      fs.closeSync(descriptor);
    }
    const bundleSpec = companionEntryBundleSpec(pinned.kind, canonicalPath);
    if (bundleSpec !== undefined && (requireEntryBundles || pinned.entryBundle !== undefined)) {
      assert.ok(
        pinned.entryBundle?.identity,
        `pinned distribution ${name} entry bundle identity is missing`,
      );
      const pinnedBundleBytes = readBoundedFileDescriptor(
        pinned.entryBundle.descriptor,
        MAX_DISTRIBUTION_EXECUTABLE_BYTES,
        `pinned distribution ${name} entry bundle`,
      );
      assert.deepEqual(
        identityForBytes(pinnedBundleBytes),
        { bytes: pinned.entryBundle.identity.bytes, sha256: pinned.entryBundle.identity.sha256 },
        `pinned distribution ${name} entry bundle descriptor drift ${phase}`,
      );
      const canonicalBundlePath = fs.realpathSync.native(bundleSpec.path);
      assert.equal(
        canonicalBundlePath,
        pinned.entryBundle.identity.path,
        `pinned distribution ${name} entry bundle path drift ${phase}`,
      );
      const bundleDescriptor = openRegularFilePath(canonicalBundlePath);
      try {
        const onDiskBundleBytes = readBoundedFileDescriptor(
          bundleDescriptor,
          MAX_DISTRIBUTION_EXECUTABLE_BYTES,
          `on-disk distribution ${name} entry bundle`,
        );
        assert.deepEqual(
          { path: canonicalBundlePath, ...identityForBytes(onDiskBundleBytes) },
          pinned.entryBundle.identity,
          `pinned distribution ${name} entry bundle drift ${phase}`,
        );
      } finally {
        fs.closeSync(bundleDescriptor);
      }
    }
  }
}

export function closePinnedFiles(files) {
  for (const file of Object.values(files)) {
    fs.closeSync(file.descriptor);
    if (file.entryBundle !== undefined) fs.closeSync(file.entryBundle.descriptor);
  }
}

function distributionPinnedKind(file) {
  if (file === fs.realpathSync.native(DISTRIBUTION_EXECUTABLES.node)) return 'node';
  if (file === fs.realpathSync.native(DISTRIBUTION_EXECUTABLES.bun)) return 'bun';
  if (file === fs.realpathSync.native(DISTRIBUTION_EXECUTABLES.npmCli)) return 'npm';
  if (file === fs.realpathSync.native(DISTRIBUTION_EXECUTABLES.tscCli)) return 'typescript';
  assert.fail(`unsupported pinned distribution toolchain subject: ${file}`);
}

function distributionToolchainAliases(
  canonicalPath,
  requestedPaths = [],
  executables = DISTRIBUTION_EXECUTABLES,
) {
  const aliases = [
    ...requestedPaths,
    executables.node,
    executables.npmCli,
    executables.bun,
    executables.tscCli,
  ].map((candidate) => path.resolve(candidate));
  const seen = new Set();
  const supported = [];
  for (const candidate of aliases) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (fs.realpathSync.native(candidate) === canonicalPath) supported.push(candidate);
  }
  return supported;
}

function validateExecutableIdentity(identity, label) {
  assert.ok(identity && typeof identity === 'object' && !Array.isArray(identity), `${label} identity is missing`);
  assert.ok(typeof identity.path === 'string' && path.isAbsolute(identity.path), `${label} path drift`);
  assert.ok(Number.isSafeInteger(identity.bytes) && identity.bytes > 0, `${label} size drift`);
  assert.match(identity.sha256 ?? '', /^[0-9a-f]{64}$/u, `${label} digest drift`);
  assert.ok(typeof identity.version === 'string' && identity.version.length > 0, `${label} version drift`);
}

function confinementExecutableIdentity(executable, name) {
  const expected = NETWORK_CONFINEMENT_EXECUTABLE_IDENTITIES[name];
  assert.ok(expected, `${name} confinement identity contract is missing`);
  const actual = measurement(executable);
  assert.deepEqual(actual, expected, `${name} confinement executable identity drift`);
  return Object.freeze({
    ...actual,
    path: fs.realpathSync.native(executable),
    version: NETWORK_CONFINEMENT_EXECUTABLE_VERSIONS[name],
  });
}

function commandManifestFor(commands) {
  return Object.freeze({
    schema: 'cdr3po.distribution-command-manifest/1',
    commands: Object.freeze([...commands]),
  });
}

function portableCommandManifest(manifest, stagingRoot) {
  return Object.freeze({
    schema: manifest.schema,
    commands: Object.freeze(manifest.commands.map((command) => {
      const portable = { ...physicalEvidenceValue(command, stagingRoot) };
      if (command.argvPrefix === true) {
        Object.defineProperty(portable, 'argvPrefix', { enumerable: false, value: true });
      }
      if (typeof command.argvTailMatcher === 'function') {
        Object.defineProperty(portable, 'argvTailMatcher', { enumerable: false, value: command.argvTailMatcher });
      }
      return Object.freeze(portable);
    })),
  });
}

function commandPhysicalPath(value, stagingRoot) {
  if (!path.isAbsolute(value)) return value;
  const absolute = path.resolve(value);
  const evidenceRoot = path.resolve(
    path.dirname(stagingRoot),
    path.basename(stagingRoot).replace(/^\./u, '').replace(/\.staging-\d+$/u, ''),
  );
  return isWithinOrEqual(evidenceRoot, absolute)
    ? path.resolve(stagingRoot, path.relative(evidenceRoot, absolute))
    : absolute;
}

export function assertExecutedCommandsPlanned(planned, executed) {
  for (const command of executed.commands) {
    const matched = planned.commands.some((plannedCommand) => {
      if (plannedCommand.argvPrefix !== true) return commandKey(plannedCommand) === commandKey(command);
      if (
        plannedCommand.bindAddress !== command.bindAddress ||
        path.resolve(plannedCommand.cwd) !== path.resolve(command.cwd) ||
        canonicalJson(plannedCommand.environment) !== canonicalJson(command.environment) ||
        command.argv.length < plannedCommand.argv.length ||
        !plannedCommand.argv.every((value, index) => command.argv[index] === value)
      ) {
        return false;
      }
      if (typeof plannedCommand.argvTailMatcher === 'function') {
        return plannedCommand.argvTailMatcher(command.argv.slice(plannedCommand.argv.length));
      }
      return command.argv.length === plannedCommand.argv.length;
    });
    assert.ok(matched, `executed command was not in the reviewed plan: ${command.argv[0]}`);
  }
}

function commandKey(command) {
  return canonicalJson({
    argv: command.argv,
    bindAddress: command.bindAddress,
    cwd: path.resolve(command.cwd),
    environment: command.environment,
  });
}

function browserCommands(browserReport) {
  assert.ok(Array.isArray(browserReport.commandResults), 'browser command evidence is missing');
  return browserReport.commandResults.map((record) => {
    const planned = {
      argv: Object.freeze([...record.argv]),
      cwd: path.resolve(record.cwd),
      environment: Object.freeze({ ...record.environment }),
      ...(record.bindAddress === undefined ? {} : { bindAddress: record.bindAddress }),
    };
    Object.defineProperty(planned, 'record', {
      enumerable: false,
      value: record,
    });
    return Object.freeze(planned);
  });
}

function browserCommandResults(browserEvidence, injectedTestBrowserRunner = false) {
  const commands = browserEvidence.commands;
  return Object.freeze(
    ['install', 'build', 'smoke'].map((name) =>
      browserCommandResult(name, commands[name], injectedTestBrowserRunner)
    ),
  );
}

function browserCommandResult(name, command, injectedTestBrowserRunner = false) {
  assertCommandResult(command.result, `browser ${name}`);
  const networkConfinement = command.result.networkConfinement;
  validateNetworkConfinementEvidence(networkConfinement, `browser ${name}`, injectedTestBrowserRunner);
  return Object.freeze({
    schema: 'cdr3po.distribution-command-result/1',
    label: `browser ${name}`,
    argv: Object.freeze([...command.argv]),
    cwd: path.resolve(command.cwd),
    environment: Object.freeze({ ...command.environment }),
    ...(command.bindAddress === undefined ? {} : { bindAddress: command.bindAddress }),
    ...command.result,
    networkConfinement,
  });
}

function assertCommandResult(result, label) {
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), `${label} result is missing`);
  assert.equal(result.exitStatus, 0, `${label} command did not pass`);
  for (const name of ['stdout', 'stderr']) {
    assert.ok(Number.isSafeInteger(result[name]?.bytes) && result[name].bytes >= 0, `${label} ${name} size drift`);
    assert.match(result[name]?.sha256 ?? '', /^[0-9a-f]{64}$/u, `${label} ${name} digest drift`);
  }
  assert.ok(Number.isFinite(new Date(result.startedAt).getTime()), `${label} start timestamp drift`);
  assert.ok(Number.isFinite(new Date(result.completedAt).getTime()), `${label} completion timestamp drift`);
}

export function validateNetworkConfinementEvidence(value, label, allowInjectedTest = false) {
  assert.equal(value?.schema, 'cdr3po.runtime-network-confinement/1', `${label} confinement schema drift`);
  assert.equal(value.status, 'passed', `${label} confinement status drift`);
  assert.equal(value.namespace?.externalInterfaces, false, `${label} external interfaces drift`);
  assert.equal(value.namespace?.loopbackOnly, true, `${label} loopback policy drift`);
  assert.deepEqual(value.violations, [], `${label} confinement violations drift`);
  assert.ok(
    Array.isArray(value.filesystem?.privateRuntimePaths),
    `${label} private runtime paths evidence is missing`,
  );
  if (value.mode === 'injected-test-process-runner') {
    assert.equal(allowInjectedTest, true, `${label} used synthetic confinement outside a test injection`);
    return;
  }
  assert.ok(Array.isArray(value.traceFiles) && value.traceFiles.length > 0, `${label} trace files are missing`);
  assert.ok(value.traceFiles.some((trace) => trace.bytes > 0), `${label} traces contain no process evidence`);
  assert.ok(value.processSyscallCount > 0, `${label} process syscall trace evidence is missing`);
  assert.ok(value.descendantProcessTraceCount > 0, `${label} descendant process trace evidence is missing`);
  assert.ok(
    value.nonemptyDescendantTraceCount > 0,
    `${label} nonempty descendant process trace evidence is missing`,
  );
  assert.ok(value.runtimeExecCount > 0, `${label} runtime exec trace evidence is missing`);
  assert.ok(value.runtimeTraceCount > 0, `${label} runtime descendant trace evidence is missing`);
  assert.ok(
    value.runtimeProcessSyscallCount > 0,
    `${label} runtime process syscall trace evidence is missing`,
  );
  assert.ok(Array.isArray(value.executedArgv) && value.executedArgv.length > 0, `${label} executed argv evidence is missing`);
  assert.ok(
    value.executedArgv.every(
      (argv) => Array.isArray(argv) && argv.length > 0 && argv.every((entry) => typeof entry === 'string'),
    ),
    `${label} executed argv evidence is malformed`,
  );
  assert.equal(value.retainedTraces?.schema, 'cdr3po.retained-network-traces/1', `${label} retained trace schema drift`);
  assert.ok(value.retainedTraces.files?.length > 0, `${label} retained trace files are missing`);
  for (const trace of value.retainedTraces.files) {
    const physicalPath = trace.physicalPath ?? trace.path;
    assert.deepEqual(
      measurement(physicalPath),
      { bytes: trace.bytes, sha256: trace.sha256 },
      `${label} retained trace identity drift`,
    );
  }
}

export function assertBrowserTraceRetention(browserReport, stagingRoot, evidenceRoot) {
  for (const command of browserReport.commandResults) {
    const retained = command.networkConfinement?.retainedTraces;
    if (command.networkConfinement?.mode === 'injected-test-process-runner') continue;
    assert.equal(retained?.schema, 'cdr3po.retained-network-traces/1', `${command.label} retained trace schema drift`);
    assert.ok(
      isWithinOrEqual(evidenceRoot, retained.root),
      `${command.label} retained trace record is outside final evidence storage`,
    );
    assert.equal(
      isWithinOrEqual(stagingRoot, retained.root),
      false,
      `${command.label} retained a staging-only trace root`,
    );
    for (const trace of retained.files) {
      assert.ok(isWithinOrEqual(retained.root, trace.path), `${command.label} trace outside retained root`);
      const physicalPath = portableIdentity(trace, stagingRoot, evidenceRoot).path;
      assert.ok(fs.existsSync(physicalPath), `${command.label} retained trace is missing`);
      assert.deepEqual(
        measurement(physicalPath),
        { bytes: trace.bytes, sha256: trace.sha256 },
        `${command.label} retained trace identity drift`,
      );
    }
  }
}

function copyBrowserTraceEvidence(commandResults, destinationRoot, evidenceRoot, stagingRoot) {
  return Object.freeze(commandResults.map((command) => {
    const retained = command.networkConfinement?.retainedTraces;
    if (command.networkConfinement?.mode === 'injected-test-process-runner') {
      return portableEvidenceValue(command, evidenceRoot, stagingRoot);
    }
    const portableCommand = portableEvidenceValue(command, evidenceRoot, stagingRoot);
    const commandRoot = path.join(destinationRoot, commandSafeLabel(command.label));
    fs.mkdirSync(commandRoot, { recursive: true, mode: 0o700 });
    const files = [];
    for (const trace of retained.files) {
      const source = trace.physicalPath ?? trace.path;
      const destination = path.join(commandRoot, path.basename(trace.path));
      fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
      assert.deepEqual(
        measurement(destination),
        { bytes: trace.bytes, sha256: trace.sha256 },
        `${command.label} retained trace copy drift`,
      );
      files.push(portableIdentity(
        { path: destination, ...measurement(destination) },
        evidenceRoot,
        stagingRoot,
      ));
    }
    return Object.freeze({
      ...portableCommand,
      networkConfinement: Object.freeze({
        ...portableCommand.networkConfinement,
        retainedTraces: Object.freeze({
          schema: retained.schema,
          root: path.dirname(files[0].path),
          files: Object.freeze(files),
        }),
      }),
    });
  }));
}

function portablePath(value, evidenceRoot, stagingRoot) {
  if (!path.isAbsolute(value)) return value;
  const absolute = path.resolve(value);
  return isWithinOrEqual(stagingRoot, absolute)
    ? path.resolve(evidenceRoot, path.relative(stagingRoot, absolute))
    : absolute;
}

function pathlessBrowserInstallInputs(installInputs) {
  return Object.freeze({
    before: Object.freeze({
      packageJson: pathlessIdentity(installInputs.before.packageJson),
      packageLock: pathlessIdentity(installInputs.before.packageLock),
    }),
    after: Object.freeze({
      packageJson: pathlessIdentity(installInputs.after.packageJson),
      packageLock: pathlessIdentity(installInputs.after.packageLock),
    }),
  });
}


function plannedCommandManifest({ binding, options }) {
  const stagingRoot = path.resolve(
    path.dirname(options.evidence_root),
    `.${path.basename(options.evidence_root)}.staging-${process.pid}`,
  );
  const npmRoot = path.join(stagingRoot, 'work', 'npm');
  const bunRoot = path.join(stagingRoot, 'work', 'bun');
  const npmInstalledRoot = path.join(npmRoot, 'node_modules', FINAL_PACKAGE);
  const bunInstalledRoot = path.join(bunRoot, 'node_modules', FINAL_PACKAGE);
  const browserWorkspace = path.join(stagingRoot, 'work', 'browser');
  const browserProject = path.join(browserWorkspace, 'project');
  const browserToolingRoot = path.join(browserWorkspace, 'tooling');
  const playwrightRoot = path.join(BROWSER_ENVIRONMENT_ROOT, 'lib/python3.14/site-packages/playwright');
  const browserIdentity = {
    chrome: browserCandidateContract(binding).toolchain.chromePath,
    node: fs.realpathSync.native(BROWSER_EXECUTABLES.node),
    npmCli: fs.realpathSync.native(BROWSER_EXECUTABLES.npmCli),
    playwright: fs.realpathSync.native(playwrightRoot),
    python: fs.realpathSync.native(BROWSER_EXECUTABLES.python),
  };
  const toolchainRoot = path.join(stagingRoot, 'work', 'toolchains');
  return Object.freeze({
    schema: 'cdr3po.distribution-command-manifest/1',
    commands: Object.freeze([
      commandPlan(
        [
          DISTRIBUTION_EXECUTABLES.node,
          DISTRIBUTION_EXECUTABLES.npmCli,
          'install',
          '--package-lock-only',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--offline',
        ],
        npmRoot,
      ),
      commandPlan(
        [DISTRIBUTION_EXECUTABLES.node, DISTRIBUTION_EXECUTABLES.npmCli, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'],
        npmRoot,
      ),
      commandPlan(
        [DISTRIBUTION_EXECUTABLES.node, DISTRIBUTION_EXECUTABLES.tscCli, '--noEmit', '--strict', '--target', 'ES2022', '--module', 'ES2022', '--moduleResolution', 'Bundler', '--lib', 'ES2022,DOM', path.join(npmRoot, 'consumer.ts')],
        npmRoot,
      ),
      commandPlan(
        rootImportCommandPrefix(npmInstalledRoot, binding, 'npm'),
        path.dirname(npmInstalledRoot),
        {
          prefix: true,
          tailMatcher: rootImportTailMatcher(npmInstalledRoot, binding),
        },
      ),
      ...installedExportImportCommandPlans(npmInstalledRoot, binding, 'npm'),
      commandPlan(
        [
          DISTRIBUTION_EXECUTABLES.node,
          path.join(npmRoot, 'smoke-installed-consumer.mjs'),
          'npm',
          npmRoot,
          path.join(npmRoot, 'inputs'),
        ],
        npmRoot,
      ),
      commandPlan(
        [
          DISTRIBUTION_EXECUTABLES.bun,
          'install',
          '--lockfile-only',
          '--ignore-scripts',
          '--offline',
          '--save-text-lockfile',
        ],
        bunRoot,
      ),
      commandPlan(
        [DISTRIBUTION_EXECUTABLES.bun, 'install', '--frozen-lockfile', '--ignore-scripts', '--offline'],
        bunRoot,
      ),
      commandPlan(
        [DISTRIBUTION_EXECUTABLES.node, DISTRIBUTION_EXECUTABLES.tscCli, '--noEmit', '--strict', '--target', 'ES2022', '--module', 'ES2022', '--moduleResolution', 'Bundler', '--lib', 'ES2022,DOM', path.join(bunRoot, 'consumer.ts')],
        bunRoot,
      ),
      commandPlan(
        rootImportCommandPrefix(bunInstalledRoot, binding, 'bun'),
        path.dirname(bunInstalledRoot),
        {
          prefix: true,
          tailMatcher: rootImportTailMatcher(bunInstalledRoot, binding),
        },
      ),
      ...installedExportImportCommandPlans(bunInstalledRoot, binding, 'bun'),
      commandPlan(
        [
          DISTRIBUTION_EXECUTABLES.bun,
          '--no-install',
          path.join(bunRoot, 'smoke-installed-consumer.mjs'),
          'bun',
          bunRoot,
          path.join(bunRoot, 'inputs'),
        ],
        bunRoot,
      ),
      commandPlan(
        [
          browserIdentity.node,
          browserIdentity.npmCli,
          'ci',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--offline',
        ],
        browserProject,
        {
          environment: Object.freeze({
            ...PROCESS_ENVIRONMENT,
            ...BROWSER_NPM_ENVIRONMENT,
            npm_config_cache: path.join(browserProject, '.npm-cache'),
            npm_config_logs_dir: path.join(browserProject, '.npm-logs'),
          }),
        },
      ),
      commandPlan(
        [browserIdentity.node, path.join(browserProject, 'node_modules/vite/bin/vite.js'), 'build'],
        browserProject,
        { environment: PROCESS_ENVIRONMENT },
      ),
      Object.freeze({
        ...commandPlan(
          [
            browserIdentity.node,
            path.join(browserToolingRoot, 'browser_example_smoke.mjs'),
            path.join(browserProject, 'dist'),
            path.join(browserWorkspace, 'browser-evidence'),
          ],
          browserToolingRoot,
        ),
        bindAddress: '127.0.0.1',
        environment: Object.freeze({
          ...PROCESS_ENVIRONMENT,
          BROWSER_NODE_PATH: browserIdentity.node,
          BROWSER_NPM_CLI_PATH: browserIdentity.npmCli,
          BROWSER_PYTHON_PATH: browserIdentity.python,
          BROWSER_TOOLCHAIN_IDENTITY_JSON: JSON.stringify(browserIdentity),
          CHROME_PATH: browserIdentity.chrome,
          PLAYWRIGHT_PACKAGE_ROOT: playwrightRoot,
          PYTHONDONTWRITEBYTECODE: '1',
          TMPDIR: '/data/tmp/opencode/cdr3po-browser',
        }),
      }),
      commandPlan([DISTRIBUTION_EXECUTABLES.node, '--version'], toolchainRoot),
      commandPlan(
        [DISTRIBUTION_EXECUTABLES.node, DISTRIBUTION_EXECUTABLES.npmCli, '--version'],
        toolchainRoot,
      ),
      commandPlan([DISTRIBUTION_EXECUTABLES.bun, '--version'], toolchainRoot),
      commandPlan(
        [DISTRIBUTION_EXECUTABLES.node, DISTRIBUTION_EXECUTABLES.tscCli, '--version'],
        toolchainRoot,
      ),
    ]),
  });
}

function commandPlan(argv, cwd, options = {}) {
  const command = {
    argv: Object.freeze(argv),
    cwd: path.resolve(cwd),
    environment: options.environment ?? PROCESS_ENVIRONMENT,
    ...(options.bindAddress === undefined ? {} : { bindAddress: options.bindAddress }),
  };
  if (options.prefix === true) {
    Object.defineProperty(command, 'argvPrefix', { enumerable: false, value: true });
  }
  if (typeof options.tailMatcher === 'function') {
    Object.defineProperty(command, 'argvTailMatcher', { enumerable: false, value: options.tailMatcher });
  }
  return Object.freeze(command);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function rootImportTailMatcher(installedRoot, binding) {
  const harnessPath = path.join(path.dirname(installedRoot), '.root-import-audit.mjs');
  const rootUrlPrefix = `${pathToFileURL(path.join(installedRoot, 'npm/dist/index.js')).href}?root=`;
  const expectedTrailing = [
    binding.candidate.package,
    binding.candidate.version,
    binding.policy.publicationStatus,
    binding.policy.queryPreparationPolicy,
    binding.policy.runtimeLimitPolicy,
  ];
  return (tail) => (
    tail.length === 7 &&
    tail[0] === harnessPath &&
    typeof tail[1] === 'string' &&
    tail[1].startsWith(rootUrlPrefix) &&
    UUID_PATTERN.test(tail[1].slice(rootUrlPrefix.length)) &&
    expectedTrailing.every((expected, index) => tail[index + 2] === expected)
  );
}

function installedExportImportTailMatcher(runtimeFile, subpath) {
  const expectedDirectory = path.resolve(path.dirname(runtimeFile));
  const harnessPrefix = `.export-import-audit-${commandSafeLabel(subpath)}-`;
  const runtimeUrlPrefix = `${pathToFileURL(runtimeFile).href}?distribution=`;
  return (tail) => {
    if (tail.length !== 2) return false;
    const [harnessArg, urlArg] = tail;
    if (typeof harnessArg !== 'string' || typeof urlArg !== 'string') return false;
    if (path.resolve(path.dirname(harnessArg)) !== expectedDirectory) return false;
    const base = path.basename(harnessArg);
    if (!base.startsWith(harnessPrefix) || !base.endsWith('.mjs')) return false;
    const harnessUuid = base.slice(harnessPrefix.length, -'.mjs'.length);
    if (!UUID_PATTERN.test(harnessUuid)) return false;
    if (!urlArg.startsWith(runtimeUrlPrefix)) return false;
    return UUID_PATTERN.test(urlArg.slice(runtimeUrlPrefix.length));
  };
}

function rootImportCommandPrefix(installedRoot, binding, runtime) {
  const harnessPath = path.join(path.dirname(installedRoot), '.root-import-audit.mjs');
  return runtime === 'npm'
    ? [
        DISTRIBUTION_EXECUTABLES.node,
        '--permission',
        ...[harnessPath, ...rootImportRuntimeFiles(installedRoot, binding)].map(
          (allowed) => `--allow-fs-read=${allowed}`,
        ),
      ]
    : [DISTRIBUTION_EXECUTABLES.bun, '--no-install'];
}

function rootImportRuntimeFiles(installedRoot, binding) {
  const relativeFiles = binding.inventory?.paths?.filter(
    (relative) =>
      relative === 'package.json' ||
      (relative.startsWith('npm/dist/') && /\.(?:cjs|js|json|mjs)$/u.test(relative)),
  );
  assert.ok(Array.isArray(relativeFiles) && relativeFiles.length > 0, 'root import runtime inventory is missing');
  assert.ok(relativeFiles.includes('npm/dist/index.js'), 'root import entry is missing from the runtime inventory');
  return relativeFiles.map((relative) => path.resolve(installedRoot, relative));
}

function installedExportImportCommandPlans(installedRoot, binding, runtime) {
  const executable = runtime === 'npm'
    ? DISTRIBUTION_EXECUTABLES.node
    : DISTRIBUTION_EXECUTABLES.bun;
  return Object.entries(binding.packageJson.exports).map(([subpath, descriptor]) => {
    const runtimeFile = path.join(
      installedRoot,
      candidateExportPath(descriptor.import, subpath, 'runtime'),
    );
    return commandPlan(
      [
        executable,
        ...(runtime === 'npm' ? [] : ['--no-install']),
      ],
      path.dirname(runtimeFile),
      {
        prefix: true,
        tailMatcher: installedExportImportTailMatcher(runtimeFile, subpath),
      },
    );
  });
}

function reattest(options, checks, phase, workspace, fixtureClaimRoot) {
  const binding = verifyDistributionBinding(options, workspace, fixtureClaimRoot);
  checks.push(Object.freeze({
    phase,
    status: 'passed',
    candidateSha256: binding.candidate.sha256,
    candidateIntegrity: binding.candidate.integrity,
    candidateReceiptSha256: binding.evidence.candidateReceipt.sha256,
    candidateSha512: binding.candidate.sha512,
    candidateManifestSha256: binding.inventory.files['references/manifest.json'].sha256,
    componentRights: componentRightsSnapshot(binding.manifest),
    npmIntegrity: binding.candidate.integrity,
    policy: Object.freeze({
      publicationStatus: binding.policy.publicationStatus,
      queryPreparationPolicy: binding.policy.queryPreparationPolicy,
      acceptedPackRightsEvidence: binding.manifest.packs.every((pack) =>
        Array.isArray(pack.rightsEvidenceIds) && pack.rightsEvidenceIds.length === 1 &&
        pack.rightsEvidenceIds[0] === 'trust4-npm-rights-review-2026-12-03'),
      runtimeLimitPolicy: binding.policy.runtimeLimitPolicy,
    }),
    qualificationReportSha256: binding.evidence.qualificationReport.sha256,
    qualificationSummarySha256: binding.evidence.qualificationSummary.sha256,
  }));
  return binding;
}

function verifyDistributionBinding(options, workspace, fixtureClaimRoot) {
  assertWorkspacePaths(workspace, bindingInputPaths(options));
  return verifyFinalCandidateBinding({
    ...bindingArguments(options),
    expectedWorkspace: workspace,
    fixtureClaimRoot,
  });
}

function componentRightsSnapshot(manifest) {
  return Object.freeze(Object.fromEntries(
    manifest.packs
      .flatMap((pack) =>
        (pack.componentRights ?? []).map((entry) => [
          `${pack.id}:${entry.component}`,
          entry.status,
        ]),
      )
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  ));
}

function bindingArguments(options) {
  return {
    candidatePath: options.candidate,
    candidateReceiptPath: options.candidate_receipt,
    stageReceiptPath: options.stage_receipt,
    actualPackJsonPath: options.actual_pack_json,
    qualificationContractPath: options.qualification_contract,
    preparationReceiptPath: options.preparation_receipt,
    qualificationReportPath: options.qualification_report,
    qualificationSummaryPath: options.qualification_summary,
  };
}

function bindingInputPaths(options) {
  return {
    candidate: options.candidate,
    'candidate receipt': options.candidate_receipt,
    'stage receipt': options.stage_receipt,
    'raw actual npm pack JSON': options.actual_pack_json,
    'qualification contract': options.qualification_contract,
    'preparation receipt': options.preparation_receipt,
    'qualification report': options.qualification_report,
    'qualification summary': options.qualification_summary,
  };
}

function copiedConsumerFile(source, destination, evidenceRoot, stagingRoot, binding) {
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  return Object.freeze({
    ...portableIdentity(
      { path: destination, ...measurement(destination) },
      evidenceRoot,
      stagingRoot,
    ),
    ...(binding === undefined ? {} : { binding }),
  });
}

function assertPublishedTracePaths(report, evidenceRoot, stagingRoot) {
  for (const [label, command] of [
    ...report.commands.map((command, index) => [`command ${index}`, command]),
    ...(report.browser?.commandResults ?? []).map((command, index) => [
      `browser command ${index}`,
      command,
    ]),
  ]) {
    assert.equal(
      isWithinOrEqual(stagingRoot, command.cwd),
      false,
      `${label} retained a staging-only working directory`,
    );
    if (command.networkConfinement?.mode === 'injected-test-process-runner') continue;
    assert.ok(
      isWithinOrEqual(evidenceRoot, command.networkConfinement.retainedTraces.root),
      `${label} retained trace root is outside final evidence storage`,
    );
    assert.equal(
      isWithinOrEqual(stagingRoot, command.networkConfinement.retainedTraces.root),
      false,
      `${label} retained a staging-only trace root`,
    );
    for (const trace of command.networkConfinement?.retainedTraces?.files ?? []) {
      assert.ok(
        isWithinOrEqual(evidenceRoot, trace.path),
        `${label} retained trace is outside final evidence storage`,
      );
      assert.equal(
        isWithinOrEqual(stagingRoot, trace.path),
        false,
        `${label} retained a staging-only trace path`,
      );
    }
  }
  const stagingOccurrences = findStringOccurrences(report, stagingRoot);
  assert.deepEqual(
    stagingOccurrences,
    [],
    `distribution report retained staging-only paths at ${stagingOccurrences.join(', ')}`,
  );
}

function findStringOccurrences(value, needle, location = '$', matches = []) {
  if (typeof value === 'string') {
    if (value.includes(needle)) matches.push(location);
    return matches;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => findStringOccurrences(entry, needle, `${location}[${index}]`, matches));
    return matches;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      findStringOccurrences(entry, needle, `${location}.${key}`, matches);
    }
  }
  return matches;
}

function portableCommandRecord(record, evidenceRoot, stagingRoot) {
  return portableEvidenceValue(record, evidenceRoot, stagingRoot);
}

function portableEvidenceValue(
  value,
  evidenceRoot,
  stagingRoot,
  { externalPaths = false } = {},
) {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) =>
      portableEvidenceValue(entry, evidenceRoot, stagingRoot, { externalPaths })
    ));
  }
  if (value && typeof value === 'object') {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key,
      portableEvidenceValue(entry, evidenceRoot, stagingRoot, { externalPaths }),
    ])));
  }
  if (typeof value === 'string') {
    if (value.includes(stagingRoot)) {
      return value.replaceAll(stagingRoot, evidenceRoot);
    }
    return externalPaths && path.isAbsolute(value) ? externalEvidencePath(value) : value;
  }
  return value;
}

function externalEvidencePath(value) {
  const absolute = path.resolve(value);
  const repositoryRelation = path.relative(REPOSITORY_ROOT, absolute);
  if (repositoryRelation === '' || !isOutsidePath(repositoryRelation)) {
    return `<repository>/${repositoryRelation.split(path.sep).join('/')}`;
  }
  return '<controlled-input>';
}

function physicalEvidenceValue(value, stagingRoot) {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) => physicalEvidenceValue(entry, stagingRoot)));
  }
  if (value && typeof value === 'object') {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key,
      physicalEvidenceValue(entry, stagingRoot),
    ])));
  }
  if (typeof value === 'string') return commandPhysicalPath(value, stagingRoot);
  return value;
}

function candidateExportPath(value, subpath, label) {
  assert.ok(typeof value === 'string' && value.startsWith('./'), `${subpath} ${label} export is invalid`);
  const relative = value.slice(2);
  assert.ok(
    relative.length > 0 &&
      !path.isAbsolute(relative) &&
      !relative.includes('\\') &&
      relative.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    `${subpath} ${label} export is unsafe`,
  );
  return relative;
}

function assertStorageRootIdentity(workspace, storageRootFd) {
  assert.equal(
    fs.readlinkSync(`/proc/self/fd/${storageRootFd}`),
    workspace.root,
    'qualification workspace root pathname changed',
  );
  const metadata = fs.fstatSync(storageRootFd, { bigint: true });
  assert.deepEqual(
    { device: metadata.dev.toString(), inode: metadata.ino.toString() },
    workspace.rootIdentity,
    'qualification workspace root identity changed',
  );
  const pathnameMetadata = fs.lstatSync(workspace.root, { bigint: true });
  assert.deepEqual(
    { device: pathnameMetadata.dev.toString(), inode: pathnameMetadata.ino.toString() },
    workspace.rootIdentity,
    'qualification workspace root pathname now resolves to a different directory',
  );
}

function verifyPublishedEvidence({
  binding,
  publishedBinding,
  evidenceRoot,
  reportIdentity,
  summaryIdentity,
  evidenceInventory,
  freezeRecord,
  finalManifestIdentity,
  completedEvidence,
  terminalEvidenceEnvelope,
}) {
  const reportPath = path.join(evidenceRoot, 'distribution-qualification-report.json');
  const summaryPath = path.join(evidenceRoot, 'SUMMARY.md');
  const inventoryPath = path.join(evidenceRoot, 'evidence-inventory.json');
  const freezePath = path.join(evidenceRoot, 'freeze-record.json');
  const postFreezePath = path.join(evidenceRoot, 'post-freeze-attestation.json');
  const preFreezeChecksPath = path.join(evidenceRoot, 'pre-freeze-checks.json');
  const bindingPath = path.join(evidenceRoot, 'candidate-binding.json');
  const reattestationsPath = path.join(evidenceRoot, 'candidate-reattestations.json');
  const finalManifestPath = path.join(evidenceRoot, 'final-artifact-manifest.json');
  const completedEvidencePath = path.join(evidenceRoot, 'completed-evidence.json');
  const terminalEvidenceEnvelopePath = path.join(evidenceRoot, 'terminal-evidence-envelope.json');
  assertNoSymlinkComponents(evidenceRoot, 'published evidence root');
  assert.deepEqual(
    measurement(reportIdentity.path),
    { bytes: reportIdentity.bytes, sha256: reportIdentity.sha256 },
    'published report identity drift',
  );
  assert.deepEqual(
    measurement(summaryIdentity.path),
    { bytes: summaryIdentity.bytes, sha256: summaryIdentity.sha256 },
    'published summary identity drift',
  );
  assert.equal(reportIdentity.path, reportPath, 'published report path drift');
  assert.equal(summaryIdentity.path, summaryPath, 'published summary path drift');
  const publishedBindingRecord = readCanonicalJson(bindingPath, 'published candidate binding');
  assert.deepEqual(
    publishedBindingRecord,
    publishedBinding,
    'published candidate binding contract drift',
  );
  verifyChecksumSidecar(bindingPath);
  verifyChecksumSidecar(reportPath);
  verifyChecksumSidecar(summaryPath);
  verifyChecksumSidecar(inventoryPath);
  verifyChecksumSidecar(freezePath);
  verifyChecksumSidecar(postFreezePath);
  verifyChecksumSidecar(preFreezeChecksPath);
  verifyChecksumSidecar(reattestationsPath);
  verifyChecksumSidecar(path.join(evidenceRoot, 'audits/generated-evidence-leak-audit-final.json'));
  verifyChecksumSidecar(finalManifestPath);
  verifyChecksumSidecar(completedEvidencePath);
  verifyChecksumSidecar(path.join(evidenceRoot, 'audits/generated-evidence-leak-audit-manifest.json'));
  verifyChecksumSidecar(path.join(evidenceRoot, 'audits/generated-evidence-leak-audit-completed-evidence.json'));
  verifyChecksumSidecar(terminalEvidenceEnvelopePath);
  const publishedReport = readCanonicalJson(reportPath, 'published distribution report');
  validateDistributionReport(publishedReport);
  assert.deepEqual(publishedReport.workspace, binding.workspace, 'published report workspace binding drift');
  const publishedSummary = decodeUtf8(fs.readFileSync(summaryPath), 'published distribution summary');
  validateDistributionSummary(publishedReport, publishedSummary);
  const publishedEvidenceInventory = readCanonicalJson(
    inventoryPath,
    'published evidence inventory',
  );
  validateEvidenceInventory(publishedEvidenceInventory, evidenceRoot);
  assert.deepEqual(
    publishedEvidenceInventory,
    evidenceInventory,
    'published evidence inventory contract drift',
  );
  const publishedReattestations = readCanonicalJson(
    reattestationsPath,
    'published candidate re-attestations',
  );
  validateReattestations(publishedReattestations, publishedReport);
  const publishedFreezeRecord = readCanonicalJson(freezePath, 'published freeze record');
  assert.deepEqual(publishedFreezeRecord, freezeRecord, 'published freeze record contract drift');
  assert.deepEqual(publishedFreezeRecord.workspace, binding.workspace, 'published freeze workspace binding drift');
  assert.equal(publishedFreezeRecord.evidenceInventory.root, evidenceRoot, 'freeze inventory root drift');
  assert.equal(
    publishedFreezeRecord.reattestations.path,
    reattestationsPath,
    'freeze re-attestation path drift',
  );
  const inventory = buildEvidenceInventory(evidenceRoot, {
    exclude: finalArtifactManifestExcludedFiles(evidenceRoot),
    recordedRoot: evidenceRoot,
  });
  assert.deepEqual(inventory, evidenceInventory, 'published evidence inventory drift');
  validateFreezeRecord(publishedFreezeRecord, binding);
  assert.deepEqual(publishedFreezeRecord.final13, binding.evidence, 'freeze final #13 binding drift');
  assert.equal(
    publishedFreezeRecord.postFreeze.evidenceInventoryAggregateSha256,
    evidenceInventory.aggregateSha256,
    'freeze inventory re-attestation drift',
  );
  const publishedPostFreezeAttestation = readCanonicalJson(
    postFreezePath,
    'published post-freeze attestation',
  );
  validatePostFreezeAttestation(publishedPostFreezeAttestation, binding);
  assert.equal(
    publishedPostFreezeAttestation.freezeRecord.sha256,
    measurement(freezePath).sha256,
    'post-freeze record binding drift',
  );
  assert.equal(
    publishedReport.storageFreeze.recordPath,
    freezePath,
    'report freeze-record path drift',
  );
  assert.equal(
    publishedReport.storageFreeze.postFreezeAttestationPath,
    postFreezePath,
    'report post-freeze path drift',
  );
  assert.deepEqual(
    publishedReport.storageFreeze.freezeRecord,
    { path: freezePath, ...measurement(freezePath) },
    'report freeze-record binding drift',
  );
  assert.deepEqual(
    publishedReport.storageFreeze.postFreezeAttestation,
    { path: postFreezePath, ...measurement(postFreezePath) },
    'report post-freeze binding drift',
  );
  assert.deepEqual(
    publishedPostFreezeAttestation.distributionQualification,
    publishedFreezeRecord.distributionQualification,
    'post-freeze qualification-core binding drift',
  );
  assert.deepEqual(
    measurement(finalManifestIdentity.path),
    { bytes: finalManifestIdentity.bytes, sha256: finalManifestIdentity.sha256 },
    'published final artifact manifest identity drift',
  );
  const finalManifest = readCanonicalJson(finalManifestPath, 'published final artifact manifest');
  validateFinalArtifactManifest(finalManifest, evidenceRoot);
  assert.equal(
    finalManifest.candidateSha256,
    binding.candidate.sha256,
    'published final artifact candidate binding drift',
  );
  assert.deepEqual(
    finalManifest.artifacts.binding,
    { path: bindingPath, ...measurement(bindingPath) },
    'published final artifact binding identity drift',
  );
  assert.deepEqual(
    finalManifest.artifacts.evidenceInventory,
    { path: inventoryPath, ...measurement(inventoryPath) },
    'published final artifact inventory identity drift',
  );
  assert.deepEqual(
    finalManifest.artifacts.freezeRecord,
    { path: freezePath, ...measurement(freezePath) },
    'published final artifact freeze identity drift',
  );
  assert.deepEqual(
    finalManifest.artifacts.postFreezeAttestation,
    { path: postFreezePath, ...measurement(postFreezePath) },
    'published final artifact post-freeze identity drift',
  );
  assert.deepEqual(
    finalManifest.artifacts.reattestations,
    { path: reattestationsPath, ...measurement(reattestationsPath) },
    'published final artifact re-attestation identity drift',
  );
  assert.deepEqual(
    finalManifest.artifacts.report,
    { path: reportPath, ...measurement(reportPath) },
    'published final artifact report identity drift',
  );
  assert.deepEqual(
    finalManifest.artifacts.summary,
    { path: summaryPath, ...measurement(summaryPath) },
    'published final artifact summary identity drift',
  );
  const finalLeakAuditPath = path.join(
    evidenceRoot,
    'audits/generated-evidence-leak-audit-final.json',
  );
  assert.deepEqual(
    finalManifest.artifacts.finalGeneratedEvidenceLeakAudit,
    { path: finalLeakAuditPath, ...measurement(finalLeakAuditPath) },
    'published final artifact leak-audit identity drift',
  );
  for (const [name, identity] of Object.entries(finalManifest.artifacts)) {
    assert.deepEqual(
      measurement(identity.path),
      { bytes: identity.bytes, sha256: identity.sha256 },
      `final artifact manifest stale identity: ${name}`,
    );
  }
  const publishedCompletedEvidence = readCanonicalJson(
    completedEvidencePath,
    'published completed evidence identity',
  );
  assert.deepEqual(
    publishedCompletedEvidence,
    completedEvidence,
    'published completed evidence identity contract drift',
  );
  assert.equal(
    publishedCompletedEvidence.candidateSha256,
    binding.candidate.sha256,
    'published completed evidence candidate binding drift',
  );
  validateCompletedEvidenceIdentity(publishedCompletedEvidence, evidenceRoot);
  for (const [label, relative] of [
    ['final generated-evidence leak audit', 'audits/generated-evidence-leak-audit-final.json'],
    ['final manifest leak audit', 'audits/generated-evidence-leak-audit-manifest.json'],
    ['completed evidence leak audit', 'audits/generated-evidence-leak-audit-completed-evidence.json'],
  ]) {
    const publishedAudit = readCanonicalJson(path.join(evidenceRoot, relative), `published ${label}`);
    assert.equal(
      publishedAudit.schema,
      'cdr3po.generated-evidence-leak-audit/1',
      `published ${label} schema drift`,
    );
    assert.equal(publishedAudit.status, 'passed', `published ${label} did not pass`);
    assert.deepEqual(publishedAudit.matches, [], `published ${label} reported prohibited matches`);
  }
  const publishedTerminalEvidenceEnvelope = readCanonicalJson(
    terminalEvidenceEnvelopePath,
    'published terminal evidence envelope',
  );
  assert.deepEqual(
    publishedTerminalEvidenceEnvelope,
    terminalEvidenceEnvelope,
    'published terminal evidence envelope contract drift',
  );
  assert.equal(
    publishedTerminalEvidenceEnvelope.candidateSha256,
    binding.candidate.sha256,
    'published terminal evidence envelope candidate binding drift',
  );
  validateTerminalEvidenceEnvelope(publishedTerminalEvidenceEnvelope, evidenceRoot);
}

function validateReattestations(value, report) {
  assert.equal(
    value?.schema,
    'cdr3po.distribution-candidate-reattestations/1',
    'candidate re-attestation schema drift',
  );
  assert.equal(value.status, 'passed', 'candidate re-attestation status drift');
  assert.equal(value.candidateSha256, report.candidate.sha256, 'candidate re-attestation digest drift');
  assert.deepEqual(
    value.checks,
    report.reattestations,
    'candidate re-attestation report phase drift',
  );
  assert.ok(value.checks.every((check) => check.status === 'passed'));
  assert.ok(value.checks.every((check) => check.candidateSha256 === report.candidate.sha256));
}

function finalArtifactManifestExcludedFiles(root) {
  return [
    path.join(root, 'evidence-inventory.json'),
    path.join(root, 'evidence-inventory.json.sha256'),
    path.join(root, 'pre-freeze-checks.json.sha256'),
    path.join(root, 'freeze-record.json'),
    path.join(root, 'freeze-record.json.sha256'),
    path.join(root, 'post-freeze-attestation.json'),
    path.join(root, 'post-freeze-attestation.json.sha256'),
    path.join(root, 'candidate-reattestations.json.sha256'),
    path.join(root, 'distribution-qualification-report.json'),
    path.join(root, 'distribution-qualification-report.json.sha256'),
    path.join(root, 'SUMMARY.md'),
    path.join(root, 'SUMMARY.md.sha256'),
    path.join(root, 'audits/generated-evidence-leak-audit-final.json'),
    path.join(root, 'audits/generated-evidence-leak-audit-final.json.sha256'),
    path.join(root, 'final-artifact-manifest.json'),
    path.join(root, 'final-artifact-manifest.json.sha256'),
    path.join(root, 'completed-evidence.json'),
    path.join(root, 'completed-evidence.json.sha256'),
    path.join(root, 'audits/generated-evidence-leak-audit-manifest.json'),
    path.join(root, 'audits/generated-evidence-leak-audit-manifest.json.sha256'),
    path.join(root, 'audits/generated-evidence-leak-audit-completed-evidence.json'),
    path.join(root, 'audits/generated-evidence-leak-audit-completed-evidence.json.sha256'),
    path.join(root, 'terminal-evidence-envelope.json'),
    path.join(root, 'terminal-evidence-envelope.json.sha256'),
  ];
}

function readCanonicalJson(file, label) {
  const { bytes, value } = readJson(file, label, (name) =>
    readSealedPackInput(name, label, { limit: 64 * 1024 * 1024 }));
  assert.equal(decodeUtf8(bytes, label), canonicalJson(value), `${label} is not canonical JSON`);
  return value;
}

function verifyPublishedTerminalEvidence(evidenceRoot) {
  const envelopePath = path.join(evidenceRoot, 'terminal-evidence-envelope.json');
  verifyChecksumSidecar(envelopePath);
  const envelope = readCanonicalJson(envelopePath, 'published terminal evidence envelope');
  validateTerminalEvidenceEnvelope(envelope, evidenceRoot);
  return envelope;
}

function verifyImmutableEvidenceTree(root) {
  const rootFd = openDirectoryPath(root);
  try {
    verifyFrozenDirectory(rootFd);
  } finally {
    fs.closeSync(rootFd);
  }
}

function runAndRecord(
  runProcess,
  now,
  command,
  args,
  {
    cwd,
    label,
    traceRoot = cwd,
    retainTraceRoot = traceRoot,
    recordedRetainTraceRoot = retainTraceRoot,
    readablePaths = [],
    writablePaths = [cwd],
    monitoredFileReads = [],
    pinnedFiles = [],
    recordedArgv,
  },
) {
  const startedAt = now().toISOString();
  const injectedTestRunner = runProcess !== defaultRunProcess;
  const tracePrefix = injectedTestRunner ? undefined : createNetworkTracePrefix(traceRoot);
  const pinnedSourcePaths = distributionPinnedSourcePaths(pinnedFiles);
  const confinementReadablePaths = [
    cwd,
    ...args.filter((value) =>
      typeof value === 'string' &&
      path.isAbsolute(value) &&
      !pinnedSourcePaths.has(path.resolve(value))
    ),
    ...readablePaths,
  ];
  const pinnedRuntime = injectedTestRunner
    ? Object.freeze({
        command,
        args,
        descriptors: Object.freeze([]),
        binds: Object.freeze([]),
        mounts: Object.freeze([]),
        runtimeEnvironment: Object.freeze({}),
        environment: PROCESS_ENVIRONMENT,
      })
    : preparePinnedRuntime(pinnedFiles, command, args);
  let result;
  try {
    result = runProcess(pinnedRuntime.command, pinnedRuntime.args, {
      cwd,
      env: pinnedRuntime.environment,
      label,
      readablePaths: confinementReadablePaths,
      writablePaths,
      retainTraceRoot,
      recordedRetainTraceRoot,
      monitoredFileReads,
      inheritedFileDescriptors: pinnedRuntime.descriptors,
      inheritedFileBinds: pinnedRuntime.binds,
      pinnedRuntimeMounts: pinnedRuntime.mounts,
      pinnedRuntimeEnvironment: pinnedRuntime.runtimeEnvironment,
      ...(tracePrefix === undefined ? {} : { tracePrefix }),
    });
  } catch (error) {
    if (tracePrefix !== undefined) removeNetworkTraceFiles(tracePrefix);
    throw error;
  }
  const completedAt = now().toISOString();
  const stdout = Buffer.from(result.stdout ?? []);
  const stderr = Buffer.from(result.stderr ?? []);
  assert.equal(result.status, 0, `${label} exited ${result.status}`);
  const networkConfinement = result.networkConfinement ?? (
    injectedTestRunner
      ? injectedTestNetworkConfinement({
          readablePaths: confinementReadablePaths,
          writablePaths,
          pinnedRuntimeMounts: pinnedRuntime.mounts,
          monitoredFileReads,
        })
      : undefined
  );
  validateNetworkConfinementEvidence(networkConfinement, label, injectedTestRunner);
  const attestedArgv = recordedArgv ?? [command, ...args];
  const record = Object.freeze({
    schema: 'cdr3po.distribution-command-result/1',
    label,
    argv: [...attestedArgv],
    cwd: path.resolve(cwd),
    environment: PROCESS_ENVIRONMENT,
    startedAt,
    completedAt,
    exitStatus: result.status,
    stdout: { bytes: stdout.length, sha256: sha256(stdout) },
    stderr: { bytes: stderr.length, sha256: sha256(stderr) },
    networkConfinement,
  });
  const planned = { argv: [...attestedArgv], cwd: path.resolve(cwd), environment: PROCESS_ENVIRONMENT };
  Object.defineProperty(planned, 'record', { enumerable: false, value: record });
  return {
    command: Object.freeze(planned),
    record,
    stdout: decodeUtf8(stdout, `${label} stdout`),
    stderr: decodeUtf8(stderr, `${label} stderr`),
  };
}

export function preparePinnedRuntime(pinnedFiles, command, args) {
  if (pinnedFiles.length === 0) {
    return Object.freeze({
      command,
      args,
      descriptors: Object.freeze([]),
      binds: Object.freeze([]),
      mounts: Object.freeze([]),
      runtimeEnvironment: Object.freeze({}),
      environment: PROCESS_ENVIRONMENT,
    });
  }
  const seenPaths = new Set();
  const pinnedByPath = new Map();
  const descriptors = [];
  const binds = [];
  const mounts = new Map();
  const libraryRoots = new Set();
  for (const [index, file] of pinnedFiles.entries()) {
    const originalPath = path.resolve(file.path);
    assert.equal(seenPaths.has(originalPath), false, `pinned runtime file is duplicated: ${originalPath}`);
    seenPaths.add(originalPath);
    const layout = distributionPinnedRuntimeLayout(file, index);
    const binaryFd = 3 + descriptors.length;
    descriptors.push(file.descriptor);
    binds.push(Object.freeze({ fd: binaryFd, path: layout.path }));
    if (file.entryBundle !== undefined) {
      const bundleFd = 3 + descriptors.length;
      descriptors.push(file.entryBundle.descriptor);
      binds.push(Object.freeze({ fd: bundleFd, path: path.join(layout.root, file.entryBundle.relativePath) }));
    }
    for (const sourcePath of distributionPinnedFileSourcePaths(file)) {
      const existing = pinnedByPath.get(sourcePath);
      assert.ok(
        existing === undefined || existing === layout.path,
        `pinned runtime source path is duplicated: ${sourcePath}`,
      );
      pinnedByPath.set(sourcePath, layout.path);
    }
    for (const mount of layout.mounts) mounts.set(mount.destination, mount);
    for (const root of layout.libraryRoots) libraryRoots.add(root);
  }
  const originalCommand = path.resolve(command);
  assert.ok(
    pinnedByPath.has(originalCommand),
    `distribution command executable is not descriptor-pinned: ${command}`,
  );
  const rewrite = (value) =>
    typeof value === 'string' && path.isAbsolute(value) && pinnedByPath.has(path.resolve(value))
      ? pinnedByPath.get(path.resolve(value))
      : value;
  const runtimeEnvironment = Object.freeze({
    ...(libraryRoots.size === 0 ? {} : { LD_LIBRARY_PATH: [...libraryRoots].join(':') }),
  });
  return Object.freeze({
    command: pinnedByPath.get(originalCommand),
    args: Object.freeze(args.map(rewrite)),
    descriptors: Object.freeze(descriptors),
    binds: Object.freeze(binds),
    mounts: Object.freeze([...mounts.values()]),
    runtimeEnvironment,
    environment: Object.freeze({ ...PROCESS_ENVIRONMENT, ...runtimeEnvironment }),
  });
}

function distributionPinnedSourcePaths(pinnedFiles) {
  return new Set(pinnedFiles.flatMap((file) => distributionPinnedFileSourcePaths(file)));
}

function distributionPinnedFileSourcePaths(file) {
  return [...new Set(
    [file.path, ...(file.sourcePaths ?? [])]
      .filter((candidate) => typeof candidate === 'string' && path.isAbsolute(candidate))
      .map((candidate) => path.resolve(candidate)),
  )];
}

function distributionPinnedRuntimeLayout(file, index) {
  const id = `${index}-${sha256(Buffer.from(file.path)).slice(0, 12)}`;
  if (file.kind === 'node' || file.kind === 'bun') {
    const environmentRoot = file.environmentRoot;
    const root = path.join(PINNED_RUNTIME_ROOT, `${file.kind}-${id}`);
    return Object.freeze({
      root,
      path: path.join(root, 'bin', path.basename(file.path)),
      mounts: Object.freeze([
        Object.freeze({ source: path.join(environmentRoot, 'lib'), destination: path.join(root, 'lib') }),
      ]),
      libraryRoots: Object.freeze([path.join(root, 'lib')]),
    });
  }
  if (file.kind === 'npm') {
    const sourceRoot = path.dirname(path.dirname(file.path));
    const root = path.join(PINNED_RUNTIME_ROOT, `npm-${id}`);
    return Object.freeze({
      root,
      path: path.join(root, 'bin', path.basename(file.path)),
      mounts: Object.freeze([
        Object.freeze({ source: path.join(sourceRoot, 'lib'), destination: path.join(root, 'lib') }),
        Object.freeze({ source: path.join(sourceRoot, 'node_modules'), destination: path.join(root, 'node_modules') }),
        Object.freeze({ source: path.join(sourceRoot, 'package.json'), destination: path.join(root, 'package.json') }),
      ]),
      libraryRoots: Object.freeze([]),
    });
  }
  if (file.kind === 'typescript') {
    const sourceRoot = path.dirname(path.dirname(file.path));
    const root = path.join(PINNED_RUNTIME_ROOT, `typescript-${id}`);
    return Object.freeze({
      root,
      path: path.join(root, 'bin', path.basename(file.path)),
      mounts: Object.freeze([
        Object.freeze({ source: path.join(sourceRoot, 'lib'), destination: path.join(root, 'lib') }),
        Object.freeze({ source: path.join(sourceRoot, 'package.json'), destination: path.join(root, 'package.json') }),
      ]),
      libraryRoots: Object.freeze([]),
    });
  }
  assert.fail(`unsupported distribution pinned runtime kind: ${file.kind}`);
}

function buildCommandReadAudit(commands, { stagingRoot, candidatePath }) {
  const allowedRuntimeRoot = fs.existsSync(DEFAULT_ENVIRONMENT_ROOT)
    ? fs.realpathSync.native(DEFAULT_ENVIRONMENT_ROOT)
    : path.resolve(DEFAULT_ENVIRONMENT_ROOT);
  const commandScopes = commands.map((command, index) => {
    const filesystem = command.networkConfinement?.filesystem;
    assert.equal(
      filesystem?.schema,
      'cdr3po.filesystem-confinement/1',
      `command ${index} filesystem confinement is missing`,
    );
    const pinnedRuntimeMounts = Array.isArray(filesystem.pinnedRuntimeMounts)
      ? filesystem.pinnedRuntimeMounts.map((mount) => Object.freeze({
          destination: path.resolve(mount.destination),
          source: path.resolve(mount.source),
        }))
      : [];
    return Object.freeze({
      index,
      mode: command.networkConfinement.mode,
      readablePaths: Object.freeze([...filesystem.readablePaths]),
      writablePaths: Object.freeze([...filesystem.writablePaths]),
      pinnedRuntimeMounts: Object.freeze(pinnedRuntimeMounts),
    });
  });
  const exposedPaths = commandScopes.flatMap(({ readablePaths, writablePaths }) => [
    ...readablePaths,
    ...writablePaths,
  ]);
  const pinnedMountSources = commandScopes.flatMap(({ pinnedRuntimeMounts }) =>
    pinnedRuntimeMounts.map(({ source }) => source),
  );
  const allowedRepositoryPaths = [];
  const unexpectedRepositoryPaths = [...new Set([
    ...exposedPaths.filter((candidate) => {
      if (!pathsOverlap(candidate, REPOSITORY_ROOT)) return false;
      return !allowedRepositoryPaths.some((allowed) => isWithinOrEqual(allowed, candidate));
    }),
    ...pinnedMountSources.filter((candidate) => {
      if (isWithinOrEqual(allowedRuntimeRoot, candidate)) return false;
      return pathsOverlap(candidate, REPOSITORY_ROOT);
    }),
  ])].sort();
  const unexpectedWritablePaths = [...new Set(commandScopes.flatMap(({ writablePaths }) =>
    writablePaths.filter((candidate) => !isWithinOrEqual(stagingRoot, candidate)),
  ))].sort();
  const candidateReadable = commandScopes.some(({ readablePaths }) =>
    readablePaths.some((candidate) => path.resolve(candidate) === path.resolve(candidatePath)),
  );
  const candidateWritable = commandScopes.some(({ writablePaths }) =>
    writablePaths.some((candidate) => pathsOverlap(candidate, candidatePath)),
  );
  const sensitiveSourcePaths = [
    path.join(REPOSITORY_ROOT, 'references'),
    path.join(REPOSITORY_ROOT, 'qualification'),
    path.join(REPOSITORY_ROOT, 'tests/fixtures'),
  ];
  const sensitiveSourceExposures = [...new Set([...exposedPaths, ...pinnedMountSources].filter((candidate) =>
    sensitiveSourcePaths.some((sensitive) => pathsOverlap(candidate, sensitive)),
  ))].sort();
  assert.equal(candidateReadable, true, 'candidate tarball was not mounted read-only for consumer installation');
  assert.equal(candidateWritable, false, 'candidate tarball was exposed through a writable confinement path');
  assert.deepEqual(
    unexpectedRepositoryPaths,
    [],
    'command confinement exposed unexpected repository descendants',
  );
  assert.deepEqual(
    unexpectedWritablePaths,
    [],
    'command confinement exposed a writable path outside controlled staging',
  );
  assert.deepEqual(
    sensitiveSourceExposures,
    [],
    'command confinement exposed controlled repository source paths',
  );
  return Object.freeze({
    schema: 'cdr3po.distribution-command-read-audit/1',
    status: 'passed',
    candidateReadable: true,
    candidateWritable: false,
    commands: Object.freeze(commandScopes),
    repositoryRoots: Object.freeze([...allowedRepositoryPaths].sort()),
    unexpectedRepositoryPaths: Object.freeze([]),
    sensitiveSourceExposures: Object.freeze([]),
    unexpectedWritablePaths: Object.freeze([]),
  });
}

function isWithinOrEqual(rootInput, candidateInput) {
  const relation = path.relative(path.resolve(rootInput), path.resolve(candidateInput));
  return relation === '' || !isOutsidePath(relation);
}

function pathsOverlap(left, right) {
  return isWithinOrEqual(left, right) || isWithinOrEqual(right, left);
}

function injectedTestNetworkConfinement({
  readablePaths = [],
  writablePaths = [],
  pinnedRuntimeMounts = [],
  monitoredFileReads = [],
} = {}) {
  return Object.freeze({
    schema: 'cdr3po.runtime-network-confinement/1',
    status: 'passed',
    mode: 'injected-test-process-runner',
    filesystem: Object.freeze({
      schema: 'cdr3po.filesystem-confinement/1',
      readablePaths: Object.freeze(readablePaths.map((candidate) => path.resolve(candidate))),
      writablePaths: Object.freeze(writablePaths.map((candidate) => path.resolve(candidate))),
      privateRuntimePaths: Object.freeze([]),
      pinnedRuntimeMounts: Object.freeze(
        pinnedRuntimeMounts.map((mount) => Object.freeze({
          destination: path.resolve(mount.destination),
          source: path.resolve(mount.source),
        })),
      ),
    }),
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
    monitoredFileReads: Object.freeze({
      schema: 'cdr3po.monitored-file-reads/1',
      total: 0,
      files: Object.freeze(monitoredFileReads.map((entry) => Object.freeze({
        id: entry.id,
        reads: 0,
      }))),
    }),
    violations: Object.freeze([]),
  });
}

function defaultRunProcess(command, args, options) {
  const { confined, result } = runNetworkConfinement(command, args, {
    cwd: options.cwd,
    env: options.env,
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: PROCESS_TIMEOUT_MS,
    inheritedFileDescriptors: options.inheritedFileDescriptors,
    tracePrefix: options.tracePrefix,
    readablePaths: options.readablePaths,
    writablePaths: options.writablePaths ?? [options.cwd],
    inheritedFileBinds: options.inheritedFileBinds,
    pinnedRuntimeMounts: options.pinnedRuntimeMounts,
    environment: options.pinnedRuntimeEnvironment,
  });
  try {
    if (result.error) {
      const reason = result.error.code === 'ETIMEDOUT' ? 'timed out'
        : result.error.code === 'ENOBUFS' ? 'exceeded the output limit'
          : 'could not be started';
      throw new Error(`${options.label} ${reason}`);
    }
    if (result.signal) throw new Error(`${options.label} was terminated`);
    if (result.status !== 0) throw new Error(`${options.label} exited ${result.status}`);
    return {
      status: result.status,
      stdout: Buffer.from(result.stdout ?? []),
      stderr: Buffer.from(result.stderr ?? []),
      networkConfinement: (() => {
        const traceId = `${commandSafeLabel(options.label)}-${crypto.randomUUID()}`;
        return auditNetworkTrace(confined.tracePrefix, {
          retainRoot: path.join(
            options.retainTraceRoot ?? path.dirname(path.dirname(confined.tracePrefix)),
            'network-traces',
            traceId,
          ),
          recordedRetainRoot: path.join(
            options.recordedRetainTraceRoot ??
              options.retainTraceRoot ??
              path.dirname(path.dirname(confined.tracePrefix)),
            'network-traces',
            traceId,
          ),
          readablePaths: confined.readablePaths,
          writablePaths: confined.writablePaths,
          pinnedRuntimeMounts: confined.pinnedRuntimeMounts,
          bubblewrapExec: confined.bubblewrapExec,
          monitoredFileReads: options.monitoredFileReads,
        });
      })(),
    };
  } finally {
    removeNetworkTraceFiles(confined.tracePrefix);
  }
}

function commandSafeLabel(label) {
  return String(label).toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '') || 'command';
}

function assertInjectedTestRunner(runner, label) {
  assert.equal(process.env.NODE_TEST_CONTEXT, 'child-v8', `injected ${label} runner is test-only`);
  assert.equal(
    runner[INJECTED_TEST_RUNNER_MARKER],
    true,
    `injected ${label} runner must be explicitly marked for tests`,
  );
}

async function loadBrowserRunner(options) {
  const module = await import('../../scripts/run-browser-example-validation.mjs');
  return module.runBrowserValidation(options);
}

export function parseSingleJson(text, label) {
  const lines = text.trim().split('\n').filter(Boolean);
  if (lines.length !== 1) {
    throw new Error(`${label} must emit exactly one JSON object`);
  }
  let parsed;
  try {
    parsed = JSON.parse(lines[0]);
  } catch {
    throw new Error(`${label} must emit exactly one JSON object`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} must emit exactly one JSON object`);
  }
  return parsed;
}

function writeChecksumSidecar(file) {
  fs.writeFileSync(`${file}.sha256`, `${measurement(file).sha256}  ${path.basename(file)}\n`, { mode: 0o600 });
}

function terminalChecksumSidecarIdentities({ stagingRoot, evidenceRoot, targets }) {
  const entries = targets.map((target) => {
    const sidecar = `${target}.sha256`;
    const relativeTarget = path.relative(stagingRoot, target).split(path.sep).join('/');
    const name = relativeTarget.replaceAll('/', '__').replace(/[^A-Za-z0-9_.-]/gu, '_');
    return [
      name,
      portableIdentity({ path: sidecar, ...measurement(sidecar) }, evidenceRoot, stagingRoot),
    ];
  });
  assert.equal(new Set(entries.map(([name]) => name)).size, entries.length, 'terminal sidecar names are duplicated');
  return Object.freeze(Object.fromEntries(entries));
}

function verifyChecksumSidecar(file) {
  const sidecar = `${file}.sha256`;
  const label = `checksum sidecar ${path.basename(sidecar)}`;
  const bytes = readSealedPackInput(sidecar, label, { limit: 4096 });
  const target = readSealedPackInput(file, 'checksum target', { limit: 64 * 1024 * 1024 });
  assert.equal(
    decodeUtf8(bytes, label),
    `${sha256(target)}  ${path.basename(file)}\n`,
    `checksum sidecar drift: ${path.basename(sidecar)}`,
  );
}

function safeError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll('/data/tmp/opencode/', '<controlled>/').slice(0, 1024);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function main() {
  const options = distributionQualificationOptions(process.argv.slice(2));
  const result = await runDistributionQualification(options);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const invoked = process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH;
if (invoked) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`distribution qualification failed: ${safeError(error)}\n`);
    process.exitCode = 1;
  }
}
