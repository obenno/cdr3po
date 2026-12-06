#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import {
  lstat,
  readlink,
  realpath,
  stat,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  createEvidenceStaging, descriptorPath, freezeDirectory, openDirectoryPath, openRegularFilePath,
  readBoundedFileDescriptor, removeDirectoryContents, renameExclusive, sameFile, verifyFrozenDirectory,
} from '../qualification/controlled-files.mjs';
import { auditNetworkTrace, openNetworkConfinement, PINNED_RUNTIME_ROOT } from '../qualification/distribution/network-confinement.mjs';
import {
  assertWorkspacePaths, checkWorkspacePaths, recheckWorkspace,
} from '../qualification/distribution/storage-control.mjs';
import { attestBuildReceipt, BUILD_ARTIFACTS, PACKED_WASM_PATH } from '../qualification/candidate/source-build.mjs';
import { MAX_CANDIDATE_TAR_BYTES as MAX_TAR_OUTPUT_BYTES, readCandidateTarFiles } from '../qualification/candidate/pack-tar.mjs';
import {
  browserChromeIdentity,
  candidatePackStageIdentity,
  COMMITTED_PACK_INVENTORY,
  parseActualPackOutput,
} from '../qualification/candidate/pack-provenance.mjs';

const execFileAsync = promisify(execFile);
const GIT_EXECUTABLE = '/usr/bin/git';
const GIT_ENVIRONMENT = Object.freeze({ LC_ALL: 'C', TZ: 'UTC' });
const MAX_PACK_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 256 * 1024 * 1024;
const PACK_TIMEOUT = 180_000;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const PACK_CLAIM_ROOT = '/data/tmp/opencode/.cdr3po-candidate-pack-claims';
const PACK_CLAIM_MARKER = 'claim.json';
const PACK_CLAIM_BLOCKED = 'candidate pack invocation is already in progress or the stage receipt is already spent';
const PACK_RUNTIME = resolve(PINNED_RUNTIME_ROOT, 'pack');
const PACK_STAGE = resolve(PACK_RUNTIME, 'stage');
const PACK_ENVIRONMENT = Object.freeze({ LC_ALL: 'C', TZ: 'UTC' });
const NODE_TEST_CONTEXT = inNodeTest();
const DIRECTORY_FLAGS = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
const FILE_READ_FLAGS = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const TOOLCHAIN_NAMES = Object.freeze([
  'bun',
  'cargo',
  'chrome',
  'node',
  'npm',
  'pixi',
  'rustc',
  'wasmTools',
]);

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  try {
    const args = NODE_TEST_CONTEXT && process.env.CDR3PO_TEST_PACK_ARGS !== undefined
      ? JSON.parse(process.env.CDR3PO_TEST_PACK_ARGS)
      : process.argv.slice(2);
    const options = parseArguments(args);
    if (options.command === 'pack-candidate') {
      const report = await packCandidate(options);
      if (report !== undefined) process.stdout.write(`${canonicalJson(report)}\n`);
    } else await stageControlledPackage(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

async function stageControlledPackage({ sourceRoot, assetsRoot, contractPath, outputPath, receiptPath }) {
  await requireDirectory(sourceRoot, 'source root');
  await requireControlledReadPath(assetsRoot, 'controlled assets root');
  await requireControlledMutationPath(outputPath, 'staged package output');
  await requireControlledMutationPath(receiptPath, 'staging receipt');
  const staging = resolve(dirname(outputPath), `.${basename(outputPath)}.staging-${process.pid}`);
  await requireControlledMutationPath(staging, 'temporary staging');
  await assertDisjointPaths(outputPath, sourceRoot, 'staged package output must not overlap source root');
  await assertDisjointPaths(outputPath, assetsRoot, 'staged package output must not overlap controlled assets root');
  await assertDisjointPaths(outputPath, contractPath, 'staged package output must not overlap inventory contract');
  await assertDisjointPaths(
    outputPath,
    receiptPath,
    'staging receipt must remain disjoint from staged package output',
  );
  await assertDisjointPaths(receiptPath, sourceRoot, 'staging receipt must not overlap source root');
  await assertDisjointPaths(receiptPath, assetsRoot, 'staging receipt must not overlap controlled assets root');
  await assertDisjointPaths(receiptPath, contractPath, 'staging receipt must not overlap inventory contract');
  await assertDisjointPaths(staging, outputPath, 'temporary staging must not overlap staged package output');
  await assertDisjointPaths(staging, sourceRoot, 'temporary staging must not overlap source root');
  await assertDisjointPaths(staging, assetsRoot, 'temporary staging must not overlap controlled assets root');
  await assertDisjointPaths(staging, contractPath, 'temporary staging must not overlap inventory contract');
  await assertDisjointPaths(staging, receiptPath, 'temporary staging must not overlap staging receipt');
  for (const path of [outputPath, receiptPath, staging]) {
    await assertDisjointPaths(path, PACK_CLAIM_ROOT, 'stage outputs must not overlap the candidate pack claim ledger');
  }
  const contractBytes = readRegularBytes(contractPath, 'inventory contract');
  const contract = parseUtf8Json(contractBytes, 'inventory contract');
  validateContract(contract);
  // The one data-bearing stage fixture uses a fixed, repository-safe text payload.
  const fixtureName = contract.package.name;
  const synthetic = (fixtureName === '@obenno/candidate-fixture' && contract.controlledPaths.length === 0) ||
    (fixtureName === '@obenno/stage-fixture' && (contract.controlledPaths.length === 0 ||
      (contract.controlledPaths.length === 1 && contract.controlledPaths[0] === 'references/test.fa.gz' &&
        contract.sha256['references/test.fa.gz'] === sha256('approved controlled sidecar\n'))));
  const storageInputs = { 'controlled assets root': assetsRoot, 'candidate pack claim ledger': PACK_CLAIM_ROOT };
  const storageOutputs = { 'staged package output': outputPath, 'staging receipt': receiptPath, 'temporary staging': staging };
  const storage = await checkWorkspacePaths(storageInputs, storageOutputs);
  const attestStorage = () => recheckWorkspace(storage, { ...storageInputs, ...storageOutputs });
  await requireDirectory(assetsRoot, 'controlled assets root');
  const controlledPaths = new Set(contract.controlledPaths ?? []);
  const stagingPaths = contract.stagingPaths ?? [];
  const copiedPaths = [...contract.paths, ...stagingPaths];
  for (const inventoryPath of copiedPaths) {
    const sourceBase = controlledPaths.has(inventoryPath) ? assetsRoot : sourceRoot;
    await requireContainedFile(sourceBase, resolve(sourceBase, inventoryPath), inventoryPath);
  }
  const source = await verifyCleanCommittedSource(sourceRoot);
  await requireAbsent(outputPath, 'staged package output');
  await requireAbsent(receiptPath, 'staging receipt');
  const parents = new Map();
  let receipt;
  let work;
  try {
    const outputParent = reserveOutputParent(dirname(outputPath), parents);
    receipt = reserveEvidenceFile(receiptPath, 'staging receipt', parents);
    work = createEvidenceStaging(outputPath, { stagingPath: staging, expectedParentFd: outputParent.ensure() });
    const files = [];
    for (const path of copiedPaths) {
      const sourceBase = controlledPaths.has(path) ? assetsRoot : sourceRoot;
      const fd = openRegularFilePath(resolve(sourceBase, path));
      try {
        const bytes = readBoundedFileDescriptor(fd, MAX_TAR_OUTPUT_BYTES, path);
        const digest = sha256(bytes);
        const expected = contract.sha256?.[path];
        if (expected !== undefined) assert.equal(digest, expected, `${path} SHA-256 mismatch`);
        writeStageFile(work.fd, path, bytes, (fs.fstatSync(fd).mode & 0o111) !== 0);
        files.push({ path, bytes: bytes.length, sha256: digest });
      } finally {
        fs.closeSync(fd);
      }
    }
    work.assertStaged();
    verifyPackageMetadata(work.fd, contract.package);
    assert.deepEqual(await verifyCleanCommittedSource(sourceRoot), source, 'source changed during staging');
    assert.ok(readRegularBytes(contractPath, 'inventory contract').equals(contractBytes), 'inventory contract changed during staging');
    const receiptBytes = Buffer.from(`${canonicalJson({
      schema: 'cdr3po.controlled-package-stage/1',
      package: contract.package,
      paths: contract.paths,
      source,
      stagingPaths,
      files,
      ...(synthetic ? {} : { workspace: storage }),
    })}\n`);
    receipt.seal(receiptBytes);
    freezeDirectory(work.fd, { executables: true });
    verifyStageTree(work.fd, files, 'staged package changed before publication');
    await attestStorage();
    work.promote({ executables: true });
    verifyStageTree(work.fd, files, 'staged package changed during publication');
    receipt.promote();
    receipt.verify(receiptBytes);
    work.assertPublished();
    await attestStorage();
  } catch (error) {
    throw rollback(error, [() => receipt?.rollback(), () => work?.rollback(), ...parentRollbacks(parents)]);
  } finally {
    closeQuietly(() => receipt?.close());
    closeQuietly(() => work?.close());
    for (const parent of parents.values()) closeQuietly(() => parent.close());
  }
}

function writeStageFile(rootFd, path, bytes, executable) {
  const parents = [];
  let parentFd = rootFd;
  const parts = path.split('/');
  const name = parts.pop();
  try {
    for (const part of parts) {
      const entry = `${descriptorPath(parentFd)}/${part}`;
      try {
        fs.mkdirSync(entry, { mode: 0o700 });
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
      }
      parentFd = fs.openSync(entry, DIRECTORY_FLAGS);
      parents.push(parentFd);
    }
    fs.writeFileSync(`${descriptorPath(parentFd)}/${name}`, bytes, { flag: 'wx', mode: executable ? 0o700 : 0o600 });
  } finally {
    for (const fd of parents) closeFdQuietly(fd);
  }
}

async function packCandidate({
  stageRoot,
  stageReceiptPath,
  contractPath,
  candidateDirectory,
  actualPackPath,
  candidateReceiptPath,
  nodeExecutable,
  npmCliPath,
  toolchainPath,
  reviewedCommit,
  reviewedTree,
  buildReceiptPath,
  buildReceiptSha256,
  fixture,
  preflight,
}) {
  const syntheticPreflight = NODE_TEST_CONTEXT && preflight;
  const claimRoot = fixture || syntheticPreflight ? resolve(dirname(toolchainPath), '.fixture-pack-claims') : PACK_CLAIM_ROOT;
  const buildRoot = dirname(buildReceiptPath);
  const buildWasmPath = resolve(buildRoot, BUILD_ARTIFACTS.wasm.file);
  const workRoot = resolve(dirname(candidateDirectory), `.${basename(candidateDirectory)}.pack-${process.pid}`);
  const storageInputs = {
    'controlled package stage': stageRoot, 'stage receipt': stageReceiptPath, 'inventory contract': contractPath,
    'toolchain identity input': toolchainPath, 'archived build': buildRoot,
  };
  const storageOutputs = {
    'candidate directory': candidateDirectory, 'actual pack JSON': actualPackPath,
    'candidate receipt': candidateReceiptPath, 'candidate pack workspace': workRoot, 'candidate pack claim ledger': claimRoot,
  };
  const storage = fixture || syntheticPreflight ? undefined : await checkWorkspacePaths(storageInputs, storageOutputs);
  const approvePath = storage && ((file, label) => assertWorkspacePaths(storage, { [label]: file }));
  await requireControlledReadPath(stageRoot, 'controlled package stage');
  await requireDirectory(stageRoot, 'controlled package stage');
  await requireControlledReadPath(stageReceiptPath, 'stage receipt');
  await requireAbsoluteRegularFile(stageReceiptPath, 'stage receipt');
  await requireControlledReadPath(contractPath, 'inventory contract');
  await requireAbsoluteRegularFile(contractPath, 'inventory contract');
  await requireAbsoluteRegularFile(nodeExecutable, 'pinned Node executable');
  await requireAbsoluteRegularFile(npmCliPath, 'pinned npm CLI');
  assert.equal(await realpath(nodeExecutable), nodeExecutable, 'pinned Node executable must be canonical');
  assert.equal(await realpath(npmCliPath), npmCliPath, 'pinned npm CLI must be canonical');
  await requireControlledReadPath(toolchainPath, 'toolchain identity input');
  await requireAbsoluteRegularFile(toolchainPath, 'toolchain identity input');

  const contractBytes = readRegularBytes(contractPath, 'inventory contract');
  const contract = parseUtf8Json(contractBytes, 'inventory contract');
  validateContract(contract);
  if (fixture || syntheticPreflight) {
    assert.ok(contract.package?.name === '@obenno/candidate-fixture' && contract.controlledPaths.length === 0,
      'fixture pack requires a synthetic package');
    if (fixture) assert.equal(dirname(npmCliPath), dirname(toolchainPath), 'fixture pack requires a local fixture CLI');
  }
  const stageReceiptBytes = readRegularBytes(stageReceiptPath, 'stage receipt', MAX_PACK_OUTPUT_BYTES, { sealed: true });
  const stageReceipt = parseUtf8Json(stageReceiptBytes, 'stage receipt');
  if (storage) assert.deepEqual(stageReceipt.workspace, storage, 'stage workspace binding drift');
  assert.match(reviewedCommit, /^[0-9a-f]{40}$/u, 'reviewed commit must be a full Git object ID');
  assert.match(reviewedTree, /^[0-9a-f]{40}$/u, 'reviewed tree must be a full Git object ID');
  assert.ok(
    stageReceipt.source?.commit === reviewedCommit && stageReceipt.source?.tree === reviewedTree,
    'stage source does not match the independently reviewed commit/tree',
  );
  await verifyCommittedInventory(stageReceipt.source.repository, reviewedCommit, contractBytes);
  verifyStageReceipt(stageReceipt, contract);
  const stageIdentity = candidatePackStageIdentity(stageReceipt, sha256(contractBytes));
  const claimPath = resolve(claimRoot, stageIdentity.sha256);
  await requireControlledMutationPath(claimRoot, 'candidate pack claim root');
  await requirePackClaimAbsent(claimPath);
  await requireControlledMutationPath(candidateDirectory, 'candidate directory');
  await requireControlledMutationPath(actualPackPath, 'actual pack JSON');
  await requireControlledMutationPath(candidateReceiptPath, 'candidate receipt');
  const stageCheckFd = openDirectoryPath(stageRoot);
  try {
    verifyStageTree(stageCheckFd, stageReceipt.files, 'controlled package stage inventory drift');
    verifyPackageMetadata(stageCheckFd, contract.package);
  } finally {
    fs.closeSync(stageCheckFd);
  }
  assert.deepEqual(await verifyCleanCommittedSource(stageReceipt.source.repository), stageReceipt.source, 'stage source identity drift');
  const toolchainBytes = readRegularBytes(toolchainPath, 'toolchain identity input');
  const toolchainInput = parseUtf8Json(toolchainBytes, 'toolchain identity input');
  const approval = await verifyPackApproval({
    buildReceiptPath, buildReceiptSha256, buildRoot, buildWasmPath, contractPath, contractBytes,
    stageReceipt, toolchainInput, fixture, approvePath,
  });

  await requireControlledMutationPath(workRoot, 'candidate pack workspace');
  const protectedPaths = [
    ['controlled package stage', stageRoot],
    ['stage receipt', stageReceiptPath],
    ['inventory contract', contractPath],
    ['toolchain identity input', toolchainPath],
    ['archived build receipt and WASM', buildRoot],
    ['archived source', approval.archivedRoot],
    ['reviewed source checkout', stageReceipt.source.repository],
    ['pinned Node executable', nodeExecutable],
    ['pinned npm CLI', npmCliPath],
  ];
  const outputPaths = [
    ['candidate directory', candidateDirectory],
    ['actual pack JSON', actualPackPath],
    ['candidate receipt', candidateReceiptPath],
    ['candidate pack workspace', workRoot],
  ];
  for (const [outputLabel, output] of outputPaths) {
    await assertDisjointPaths(output, claimRoot, `${outputLabel} must not overlap the candidate pack claim ledger`);
    for (const [protectedLabel, protectedPath] of protectedPaths) {
      await assertDisjointPaths(output, protectedPath, `${outputLabel} must not overlap ${protectedLabel}`);
    }
  }
  for (let index = 0; index < outputPaths.length; index += 1) {
    for (let other = index + 1; other < outputPaths.length; other += 1) {
      await assertDisjointPaths(
        outputPaths[index][1],
        outputPaths[other][1],
        `${outputPaths[index][0]} must not overlap ${outputPaths[other][0]}`,
      );
    }
  }
  for (const [protectedLabel, protectedPath] of protectedPaths) {
    await assertDisjointPaths(claimRoot, protectedPath, `candidate pack claim ledger must not overlap ${protectedLabel}`);
  }
  await requireAbsent(candidateDirectory, 'candidate directory');
  await requireAbsent(actualPackPath, 'actual pack JSON');
  await requireAbsent(candidateReceiptPath, 'candidate receipt');
  await requireAbsent(workRoot, 'candidate pack workspace');

  const claimMarkerPath = resolve(claimPath, PACK_CLAIM_MARKER);
  const claimRecord = {
    inputs: {
      approval: approval.binding,
      contract: { path: contractPath, ...measurement(contractBytes) },
      node: toolchainInput.exact.node,
      npmCli: toolchainInput.exact.npmCli,
      stageReceipt: { path: stageReceiptPath, ...measurement(stageReceiptBytes) },
      toolchain: { path: toolchainPath, ...measurement(toolchainBytes) },
      ...(storage ? { workspace: storage } : {}),
    },
    policy: {
      maximumSuccessfulRealPackInvocations: 1,
      presenceBlocksFutureInvocations: true,
      removableOnlyBeforePackProcessInvocation: true,
    },
    schema: 'cdr3po.candidate-pack-claim/1',
    stage: stageIdentity,
    ...(fixture ? { fixture: true } : {}),
  };
  const claimBytes = Buffer.from(`${canonicalJson(claimRecord)}\n`);
  const packDestination = resolve(workRoot, 'pack-output');
  const npmCache = resolve(workRoot, 'npm-cache');
  const home = resolve(workRoot, 'home');
  const traces = resolve(workRoot, 'traces');
  const parents = new Map();
  const workspaceDirectories = new Map();
  let runtime;
  let workspace;
  let claim;
  let candidate;
  let actualPack;
  let candidateReceipt;
  let packLaunch;
  let stageFd;
  let published = false;

  try {
    const candidateParent = reserveOutputParent(dirname(candidateDirectory), parents);
    const actualPackParent = reserveOutputParent(dirname(actualPackPath), parents);
    const receiptParent = reserveOutputParent(dirname(candidateReceiptPath), parents);
    const claimParent = reserveOutputParent(claimRoot, parents);
    candidateParent.ensure();
    workspace = createPackWorkspace(workRoot, candidateParent);
    for (const path of [packDestination, npmCache, home, traces]) {
      const entry = `${descriptorPath(workspace.fd)}/${basename(path)}`;
      fs.mkdirSync(entry, { mode: 0o700 });
      workspaceDirectories.set(path, fs.openSync(entry, DIRECTORY_FLAGS));
    }
    fs.writeFileSync(`${descriptorPath(workspaceDirectories.get(home))}/global.npmrc`, '', { flag: 'wx', mode: 0o600 });
    stageFd = openDirectoryPath(stageRoot);
    runtime = openPackRuntime(toolchainInput, nodeExecutable, npmCliPath, fixture);
    const packEnvironment = {
      ...PACK_ENVIRONMENT,
      ...runtime.environment,
      HOME: home,
      TMPDIR: home,
      npm_config_cache: npmCache,
      npm_config_offline: 'true',
      npm_config_update_notifier: 'false',
      npm_config_userconfig: '/dev/null',
      npm_config_globalconfig: resolve(home, 'global.npmrc'),
    };
    const launchOptions = {
      stageRoot, stageFd, environment: packEnvironment,
      writableDirectories: [packDestination, npmCache, home].map((path) => ({ path, fd: workspaceDirectories.get(path) })),
      traces, traceFd: workspaceDirectories.get(traces),
    };
    verifyToolVersions(runtime, launchOptions, toolchainInput);
    packLaunch = runtime.prepare(
      ['pack', '--json', '--ignore-scripts', '--pack-destination', packDestination, runtime.stagePath(stageRoot)], 'pack', launchOptions,
    );
    await reattest('before npm pack');
    candidateParent.assertAbsent(basename(candidateDirectory), 'candidate directory');
    actualPackParent.assertAbsent(basename(actualPackPath), 'actual pack JSON');
    receiptParent.assertAbsent(basename(candidateReceiptPath), 'candidate receipt');
    claimParent.assertAbsent(basename(claimPath), 'candidate pack claim', PACK_CLAIM_BLOCKED);
    if (preflight) {
      workspace.rollback();
      workspace.close();
      workspace = undefined;
      for (const cleanup of parentRollbacks(parents)) cleanup();
      return {
        schema: 'cdr3po.candidate-pack-preflight/1',
        status: 'CANDIDATE_PACK_PREFLIGHT_PASSED_NO_PACK',
        approval: approval.binding,
        ...(storage ? { workspace: storage } : {}),
        claim: { path: claimPath, stageIdentity: stageIdentity.sha256 },
        pack: { ...packLaunch.plan, environment: packEnvironment },
        toolchain: toolchainInput.toolchain,
        toolchainExact: { ...toolchainInput.exact, input: claimRecord.inputs.toolchain },
        ...(fixture ? { fixture: true } : {}),
      };
    }
    claim = createPackClaim(claimPath, claimParent, claimBytes);
    // After recording the durable claim, never remove it in response to the
    // launch result: even a startup failure can leave execution ambiguous.
    let rawStdout;
    let rawStderr;
    try {
      ({ stdout: rawStdout, stderr: rawStderr } = packLaunch.run());
    } catch {
      throw new Error('npm pack failed before a candidate could be sealed');
    }

    claim.verify();
    const [packRecord] = parseActualPackOutput(rawStdout);
    assert.equal(rawStderr.length, 0, 'successful npm pack emitted stderr');
    const confinement = packLaunch.audit();
    await reattest('during npm pack');
    const packDestinationFd = workspaceDirectories.get(packDestination);
    const generatedPaths = fs.readdirSync(descriptorPath(packDestinationFd), { withFileTypes: true });
    assert.equal(generatedPaths.length, 1, 'npm pack must generate exactly one tarball');
    assert.equal(generatedPaths[0].name, packRecord?.filename, 'npm pack filename mismatch');
    assert.ok(generatedPaths[0].isFile(), 'npm pack output must be a regular file');
    const tarballBytes = readChildBytes(packDestinationFd, generatedPaths[0].name, 'npm pack output', MAX_TAR_OUTPUT_BYTES);
    verifyPackRecord(packRecord, contract, stageReceipt, tarballBytes);

    candidateParent.assertLocation();
    actualPackParent.assertLocation();
    receiptParent.assertLocation();
    candidate = createEvidenceStaging(candidateDirectory, { expectedParentFd: candidateParent.ensure() });
    const tarball = fs.openSync(`${descriptorPath(candidate.fd)}/${packRecord.filename}`, 'wx', 0o600);
    try {
      fs.writeFileSync(tarball, tarballBytes);
      fs.fsyncSync(tarball);
    } finally {
      fs.closeSync(tarball);
    }
    freezeDirectory(candidate.fd);
    actualPack = reserveEvidenceFile(actualPackPath, 'actual pack JSON', parents);
    candidateReceipt = reserveEvidenceFile(candidateReceiptPath, 'candidate receipt', parents);
    actualPack.seal(rawStdout);

    const receipt = {
      approval: approval.binding,
      ...(storage ? { workspace: storage } : {}),
      artifact: {
        candidateDirectoryEntryCount: 1,
        candidateDirectoryMode: '0555',
        dryRunPackInvocationsExcluded: true,
        entryCount: packRecord.entryCount,
        fileMode: '0444',
        filename: packRecord.filename,
        integrity: packRecord.integrity,
        package: packRecord.name,
        path: resolve(candidateDirectory, packRecord.filename),
        sha1: sha1(tarballBytes),
        sha256: sha256(tarballBytes),
        sha512: sha512(tarballBytes),
        size: tarballBytes.length,
        successfulRealPackInvocations: 1,
        unpackedSize: packRecord.unpackedSize,
        version: packRecord.version,
      },
      pack: {
        actualPackJson: actualPackPath,
        actualPackJsonSha256: sha256(rawStdout),
        claim: {
          directoryMode: '0555',
          markerBytes: claimBytes.length,
          markerMode: '0444',
          markerPath: claimMarkerPath,
          markerSha256: sha256(claimBytes),
          path: claimPath,
          schema: claimRecord.schema,
          stageIdentity: stageIdentity.sha256,
      },
      argv: packLaunch.plan.argv,
      cwd: packLaunch.plan.cwd,
        environment: packEnvironment,
        ...(confinement ? { confinement } : {}),
        rawStderr: measurement(rawStderr),
        rawStdout: measurement(rawStdout),
        successfulRealPackInvocations: 1,
      },
      policy: {
        publicationStatus: contract.package.publicationStatus,
        researchOnly: contract.package.researchOnly,
        useLimitation: contract.package.useLimitation,
      },
      schema: 'cdr3po.candidate-receipt/1',
      ...(fixture ? { fixture: true } : {}),
      source: stageReceipt.source,
      staging: {
        contract: contractPath,
        contractSha256: sha256(contractBytes),
        inventory: {
          files: stageReceipt.files,
          paths: stageReceipt.paths,
          stagingPaths: stageReceipt.stagingPaths,
        },
        receipt: stageReceiptPath,
        receiptSha256: sha256(stageReceiptBytes),
        root: stageRoot,
      },
      status: 'CANDIDATE_SEALED_LOCAL_BYTES_PUBLICATION_BLOCKED',
      toolchain: toolchainInput.toolchain,
      toolchainExact: {
        ...toolchainInput.exact,
        input: {
          bytes: toolchainBytes.length,
          path: toolchainPath,
          sha256: sha256(toolchainBytes),
        },
      },
    };
    const candidateReceiptBytes = Buffer.from(`${canonicalJson(receipt)}\n`);
    candidateReceipt.seal(candidateReceiptBytes);
    await reattest('before publication');
    for (const parent of [candidateParent, actualPackParent, receiptParent]) parent.assertLocation();
    candidate.promote();
    actualPack.promote();
    candidateReceipt.promote();
    await reattest('during publication');
    candidate.assertPublished();
    verifyFrozenDirectory(candidate.fd);
    assert.deepEqual(fs.readdirSync(descriptorPath(candidate.fd)), [packRecord.filename], 'published candidate inventory drift');
    assert.ok(readChildBytes(candidate.fd, packRecord.filename, 'published candidate', tarballBytes.length).equals(tarballBytes),
      'published candidate bytes drift');
    actualPack.verify(rawStdout);
    candidateReceipt.verify(candidateReceiptBytes);
    claim.verify();
    published = true;
    workspace.rollback();
    workspace.close();
    workspace = undefined;
  } catch (error) {
    if (published) throw error;
    throw rollback(error, [
      () => candidateReceipt?.rollback(), () => actualPack?.rollback(), () => candidate?.rollback(),
      () => workspace?.rollback(),
      ...parentRollbacks(parents),
    ]);
  } finally {
    closeQuietly(() => packLaunch?.close());
    closeQuietly(() => runtime?.close());
    closeQuietly(() => workspace?.close());
    closeQuietly(() => claim?.close());
    closeQuietly(() => candidate?.close());
    closeQuietly(() => actualPack?.close());
    closeQuietly(() => candidateReceipt?.close());
    closeFdQuietly(stageFd);
    for (const fd of workspaceDirectories.values()) closeFdQuietly(fd);
    for (const parent of parents.values()) closeQuietly(() => parent.close());
  }

  async function reattest(when) {
    if (storage) await recheckWorkspace(storage, { ...storageInputs, ...storageOutputs, 'archived source': approval.archivedRoot });
    workspace.assertLocation();
    assertDirectoryLocation(stageFd, stageRoot, `controlled package stage path changed ${when}`);
    runtime.assertUnchanged();
    assert.ok(readRegularBytes(contractPath, 'inventory contract').equals(contractBytes), `inventory contract changed ${when}`);
    assert.ok(readRegularBytes(stageReceiptPath, 'stage receipt', MAX_PACK_OUTPUT_BYTES, { sealed: true }).equals(stageReceiptBytes),
      `stage receipt changed ${when}`);
    assert.ok(readRegularBytes(toolchainPath, 'toolchain identity input').equals(toolchainBytes), `toolchain identity input changed ${when}`);
    verifyStageTree(stageFd, stageReceipt.files, `controlled package stage changed ${when}`);
    assert.deepEqual(await verifyCleanCommittedSource(stageReceipt.source.repository), stageReceipt.source, `stage source changed ${when}`);
    const current = await verifyPackApproval({
      buildReceiptPath, buildReceiptSha256, buildRoot, buildWasmPath, contractPath, contractBytes,
      stageReceipt, toolchainInput, fixture, approvePath,
    });
    assert.deepEqual(current.binding, approval.binding, `reviewed build provenance changed ${when}`);
    workspace.assertLocation();
    assertDirectoryLocation(stageFd, stageRoot, `controlled package stage path changed ${when}`);
    for (const [path, fd] of workspaceDirectories) assertDirectoryLocation(fd, path, 'controlled workspace child identity changed');
    runtime.assertUnchanged();
  }
}

function verifyStageReceipt(stageReceipt, contract) {
  assert.equal(stageReceipt.schema, 'cdr3po.controlled-package-stage/1', 'stage receipt schema mismatch');
  assert.deepEqual(stageReceipt.package, contract.package, 'stage package identity mismatch');
  assert.deepEqual(stageReceipt.paths, contract.paths, 'stage packed inventory mismatch');
  assert.deepEqual(stageReceipt.stagingPaths, contract.stagingPaths ?? [], 'stage-only inventory mismatch');
  assert.ok(Array.isArray(stageReceipt.files), 'stage receipt files must be an array');
  const expectedPaths = [...contract.paths, ...(contract.stagingPaths ?? [])];
  assert.equal(stageReceipt.files.length, expectedPaths.length, 'stage receipt file count mismatch');
  for (const entry of stageReceipt.files) {
    assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), 'stage receipt file measurement is malformed');
    assert.deepEqual(Object.keys(entry).sort(), ['bytes', 'path', 'sha256'], 'stage receipt file measurement fields mismatch');
    const { path, bytes, sha256: digest } = entry;
    assert.ok(Number.isSafeInteger(bytes) && bytes >= 0 && /^[0-9a-f]{64}$/u.test(digest), 'stage receipt file measurement is malformed');
    assert.equal(digest, contract.sha256?.[path], `${path} contract SHA-256 mismatch`);
  }
  assert.deepEqual(
    stageReceipt.files.map(({ path }) => path),
    expectedPaths,
    'stage receipt file order mismatch',
  );
  assert.ok(stageReceipt.source?.workingTreeClean === true, 'stage source must be clean');
  assert.equal(stageReceipt.source?.untrackedFiles, 0, 'stage source must contain no untracked files');
  assert.match(stageReceipt.source?.commit ?? '', /^[0-9a-f]{40}$/u, 'stage source commit is malformed');
  assert.match(stageReceipt.source?.tree ?? '', /^[0-9a-f]{40}$/u, 'stage source tree is malformed');
  assert.ok(isAbsolute(stageReceipt.source?.repository ?? ''), 'stage source repository must be absolute');
}

async function verifyCommittedInventory(repository, commit, contractBytes) {
  assert.ok(isAbsolute(repository ?? ''), 'stage source repository must be absolute');
  const inventory = `${commit}:${COMMITTED_PACK_INVENTORY}`;
  let committed;
  try {
    const { stdout } = await sourceGit(repository, ['ls-tree', commit, '--', COMMITTED_PACK_INVENTORY], 'utf8');
    assert.match(stdout, /^100(?:644|755) blob [0-9a-f]{40}\t/u);
    ({ stdout: committed } = await sourceGit(repository, ['cat-file', 'blob', inventory], 'buffer'));
  } catch {
    throw new Error('reviewed commit must contain a regular package inventory contract');
  }
  assert.ok(committed.equals(contractBytes), 'inventory contract does not match the reviewed commit');
}

async function verifyPackApproval({ buildReceiptPath, buildReceiptSha256, buildRoot, buildWasmPath,
  contractPath, contractBytes, stageReceipt, toolchainInput, fixture, approvePath }) {
  await requireControlledReadPath(buildReceiptPath, 'archived build receipt');
  await requireControlledReadPath(buildWasmPath, 'archived WASM');
  assert.match(buildReceiptSha256, /^[0-9a-f]{64}$/u, 'reviewed build receipt digest must be SHA-256');
  const buildReceiptBytes = readRegularBytes(buildReceiptPath, 'archived build receipt');
  assert.equal(sha256(buildReceiptBytes), buildReceiptSha256, 'reviewed build receipt SHA-256 mismatch');
  const build = parseUtf8Json(buildReceiptBytes, 'archived build receipt');
  const { commit, tree, repository } = stageReceipt.source;
  const source = { commit, tree };
  assert.equal(build.schema, 'cdr3po.candidate-native-build/1', 'archived build receipt schema drift');
  assert.deepEqual(build.source, source, 'archived build receipt commit/tree drift');
  const archivedRoot = build.commands?.[0]?.cwd;
  assert.ok(isAbsolute(archivedRoot ?? '') && resolve(archivedRoot) === archivedRoot, 'archived source root must be an absolute canonical directory');
  approvePath?.(archivedRoot, 'archived source');
  await requireControlledReadPath(archivedRoot, 'archived source');
  await assertDisjointPaths(archivedRoot, repository, 'archived source must not be the reviewed checkout');
  await assertDisjointPaths(archivedRoot, buildRoot, 'archived source must be disjoint from build output');
  const archive = await verifyExactSourceArchive(repository, commit, archivedRoot);

  const wasm = measurement(readRegularBytes(buildWasmPath, 'archived WASM', MAX_TAR_OUTPUT_BYTES));
  assert.deepEqual(build.artifacts?.wasm, wasm, 'archived build receipt WASM identity drift');
  const stagedWasm = stageReceipt.files.find(({ path }) => path === PACKED_WASM_PATH);
  assert.ok(stageReceipt.paths.includes(PACKED_WASM_PATH) && stagedWasm?.bytes === wasm.bytes &&
    stagedWasm?.sha256 === wasm.sha256, 'stage WASM does not match the reviewed archived-source build');

  if (!fixture) {
    const artifacts = Object.fromEntries(Object.entries(BUILD_ARTIFACTS).map(([name, { file }]) => {
      const path = resolve(buildRoot, file);
      return [name, name === 'wasm' ? wasm : measurement(readRegularBytes(path, `archived build ${name}`, MAX_TAR_OUTPUT_BYTES))];
    }));
    assert.deepEqual(build.executables?.node, toolchainInput.exact?.node, 'archived build Node identity drift');
    assert.deepEqual(build.executables?.npm_cli, toolchainInput.exact?.npmCli, 'archived build npm CLI identity drift');
    const attested = attestBuildReceipt(buildReceiptPath, source, artifacts, {
      archivedRoot, buildRoot, toolchain: toolchainInput.toolchain, toolchainExact: toolchainInput.exact,
    });
    assert.equal(attested.sha256, buildReceiptSha256, 'reviewed build receipt changed during attestation');
  }
  return {
    archivedRoot,
    binding: {
      source,
      archive,
      contract: { path: contractPath, ...measurement(contractBytes) },
      buildReceipt: { path: buildReceiptPath, ...measurement(buildReceiptBytes) },
      wasm: { path: buildWasmPath, ...wasm },
    },
  };
}

async function verifyExactSourceArchive(repository, commit, archivedRoot) {
  const { stdout } = await sourceGit(repository, ['ls-tree', '-rz', '--full-tree', commit], 'buffer');
  const records = decodeUtf8(stdout, 'reviewed source tree').split('\0');
  assert.equal(records.pop(), '', 'reviewed source tree is malformed');
  const files = new Map();
  const directories = new Set();
  for (const record of records) {
    const entry = /^(100644|100755) blob ([0-9a-f]{40})\t([^\0]+)$/u.exec(record);
    assert.ok(entry, 'reviewed archive must contain only regular Git blobs');
    const [, mode, oid, path] = entry;
    assertSafeRelativePath(path);
    assert.ok(!['target', '.git'].includes(path.split('/')[0]), 'reviewed archive contains an unsupported source path');
    files.set(path, { executable: mode === '100755', oid });
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) directories.add(parent);
  }
  let observedFiles = 0;
  function verifyDirectory(prefix = '') {
    for (const entry of fs.readdirSync(resolve(archivedRoot, prefix), { withFileTypes: true })) {
      if (prefix === '' && entry.name === 'target' && entry.isDirectory()) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (directories.has(path) && entry.isDirectory()) {
        verifyDirectory(path);
        continue;
      }
      const expected = files.get(path);
      assert.ok(expected && entry.isFile(), 'archived source inventory differs from the reviewed tree');
      const fd = openRegularFilePath(resolve(archivedRoot, path));
      try {
        const bytes = readBoundedFileDescriptor(fd, MAX_TAR_OUTPUT_BYTES, 'archived source file');
        const oid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
        assert.equal(oid, expected.oid, 'archived source bytes differ from the reviewed tree');
        assert.equal((fs.fstatSync(fd).mode & 0o111) !== 0, expected.executable, 'archived source mode differs from the reviewed tree');
      } finally {
        fs.closeSync(fd);
      }
      observedFiles += 1;
    }
  }
  verifyDirectory();
  assert.equal(observedFiles, files.size, 'archived source inventory differs from the reviewed tree');
  return { path: archivedRoot, treeListing: measurement(stdout), fileCount: observedFiles };
}

function readRegularBytes(path, label, limit = MAX_PACK_OUTPUT_BYTES, { sealed = false } = {}) {
  const fd = openRegularFilePath(path);
  try {
    if (sealed) {
      const metadata = fs.fstatSync(fd);
      assert.ok((metadata.mode & 0o7777) === 0o444 && metadata.nlink === 1, `${label} must be sealed (0444, one link)`);
    }
    return readBoundedFileDescriptor(fd, limit, label);
  } finally {
    fs.closeSync(fd);
  }
}

function readChildBytes(parentFd, name, label, limit = MAX_PACK_OUTPUT_BYTES) {
  const fd = fs.openSync(`${descriptorPath(parentFd)}/${name}`, FILE_READ_FLAGS);
  try {
    return readBoundedFileDescriptor(fd, limit, label);
  } finally {
    fs.closeSync(fd);
  }
}

function reserveEvidenceFile(path, label, parents) {
  const outputParent = reserveOutputParent(dirname(path), parents);
  const parentFd = outputParent.ensure();
  const anchoredParent = descriptorPath(parentFd);
  const name = basename(path);
  const destination = `${anchoredParent}/${name}`;
  const temporaryName = `.${name}.sealed-${randomUUID()}`;
  const temporary = `${anchoredParent}/${temporaryName}`;
  let file;
  let ownedName;

  function assertParent() {
    outputParent.assertLocation();
  }
  function assertEntry(entry) {
    assert.ok(file !== undefined && sameFile(fs.fstatSync(file), fs.lstatSync(entry)), `${label} target identity changed`);
  }
  return {
    assertParent,
    seal(bytes) {
      assertParent();
      file = fs.openSync(temporary, 'wx', 0o600);
      ownedName = temporaryName;
      fs.writeFileSync(file, bytes);
      fs.fchmodSync(file, 0o444);
      fs.fsyncSync(file);
    },
    promote() {
      assertParent();
      assertEntry(temporary);
      renameExclusive(parentFd, temporaryName, name);
      ownedName = name;
      assertParent();
      assertEntry(destination);
    },
    verify(bytes) {
      assertParent();
      assertEntry(destination);
      const check = openRegularFilePath(path);
      try {
        const metadata = fs.fstatSync(check);
        assert.ok(sameFile(fs.fstatSync(file), metadata), `${label} target identity changed`);
        assert.equal(metadata.mode & 0o7777, 0o444, `${label} mode drift`);
        assert.equal(metadata.nlink, 1, `${label} link count drift`);
        assert.ok(readBoundedFileDescriptor(check, bytes.length, label).equals(bytes), `${label} bytes drift`);
      } finally {
        fs.closeSync(check);
      }
    },
    rollback() {
      if (ownedName === undefined) return;
      const identity = fs.fstatSync(file);
      for (const entry of [ownedName, ...fs.readdirSync(anchoredParent).filter((entry) => entry !== ownedName)]) {
        const child = `${anchoredParent}/${entry}`;
        if (!sameFileIfPresent(identity, child)) continue;
        fs.unlinkSync(child);
        return;
      }
    },
    close() {
      if (file !== undefined) {
        const fd = file;
        file = undefined;
        fs.closeSync(fd);
      }
    },
  };
}

function reserveOutputParent(path, parents) {
  if (parents.has(path)) return parents.get(path);
  let fd;
  let ancestor;
  let created = false;
  try {
    fd = openDirectoryPath(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    assert.notEqual(dirname(path), path, 'cannot reserve output filesystem root');
    ancestor = reserveOutputParent(dirname(path), parents);
  }

  const parent = {
    assertLocation() {
      if (fd === undefined) {
        ancestor.assertLocation();
        assert.ok(!fs.lstatSync(path, { throwIfNoEntry: false }), 'output parent identity changed: EEXIST or not a directory');
        return;
      }
      assertDirectoryLocation(fd, path, 'output parent identity changed');
    },
    assertAbsent(name, label, message = `${label} must not already exist`) {
      this.assertLocation();
      if (fd !== undefined && fs.lstatSync(`${descriptorPath(fd)}/${name}`, { throwIfNoEntry: false })) {
        throw new Error(message);
      }
    },
    ensure() {
      this.assertLocation();
      if (fd !== undefined) return fd;
      const anchored = `${descriptorPath(ancestor.ensure())}/${basename(path)}`;
      fs.mkdirSync(anchored, { mode: 0o700 });
      let openedFd;
      try {
        openedFd = fs.openSync(anchored, DIRECTORY_FLAGS);
        fd = openedFd;
        created = true;
        this.assertLocation();
        fs.fsyncSync(ancestor.descriptor());
        return fd;
      } catch (error) {
        if (openedFd !== undefined) {
          closeQuietly(() => {
            if (sameFileIfPresent(fs.fstatSync(openedFd), anchored)) fs.rmdirSync(anchored);
          });
          closeFdQuietly(openedFd);
          fd = undefined;
        } else {
          closeQuietly(() => fs.rmdirSync(anchored));
        }
        created = false;
        throw error;
      }
    },
    descriptor() { return fd; },
    rollback() {
      if (!created) return;
      const root = descriptorPath(ancestor.descriptor());
      const identity = fs.fstatSync(fd);
      for (const name of fs.readdirSync(root)) {
        const child = `${root}/${name}`;
        if (!sameFileIfPresent(identity, child)) continue;
        try { fs.rmdirSync(child); } catch (error) {
          if (error?.code !== 'ENOTEMPTY') throw error;
        }
        return;
      }
    },
    close() {
      if (fd !== undefined) {
        const handle = fd;
        fd = undefined;
        fs.closeSync(handle);
      }
    },
  };
  parents.set(path, parent);
  return parent;
}

function parentRollbacks(parents) {
  return [...parents.values()].reverse().map((parent) => () => parent.rollback());
}

function sameFileIfPresent(identity, path) {
  try {
    return sameFile(identity, fs.lstatSync(path));
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function assertDirectoryLocation(fd, path, label) {
  assert.ok(fs.readlinkSync(descriptorPath(fd)) === path && sameFileIfPresent(fs.fstatSync(fd), path), label);
}

function closeQuietly(action) {
  try {
    action();
  } catch {}
}

function closeFdQuietly(fd) {
  if (fd === undefined) return;
  try {
    fs.closeSync(fd);
  } catch {}
}

function rollback(error, actions) {
  const failures = [];
  for (const action of actions) {
    try { action(); } catch (failure) { failures.push(failure); }
  }
  if (failures.length === 0) return error;
  return new Error(`${error.message}; cleanup failed (${failures.length} operation(s))`, { cause: error });
}

function sourceGit(repository, args, encoding = 'utf8') {
  return execFileAsync(GIT_EXECUTABLE, [
    '--no-replace-objects', '-c', 'core.fsmonitor=false', '-C', repository, ...args,
  ], { encoding, env: GIT_ENVIRONMENT, maxBuffer: MAX_PACK_OUTPUT_BYTES });
}

function parseUtf8Json(bytes, label) {
  return JSON.parse(decodeUtf8(bytes, label));
}

function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new Error(`${label} contains invalid UTF-8`);
  }
}

function verifyPackRecord(record, contract, stageReceipt, tarballBytes) {
  assert.ok(record && typeof record === 'object' && !Array.isArray(record), 'npm pack record is malformed');
  assert.equal(record.id, `${contract.package.name}@${contract.package.version}`, 'npm pack package id mismatch');
  assert.equal(record.name, contract.package.name, 'npm pack package name mismatch');
  assert.equal(record.version, contract.package.version, 'npm pack package version mismatch');
  assert.ok(typeof record.filename === 'string' && record.filename.length > 0, 'npm pack filename is malformed');
  assert.ok(Number.isSafeInteger(record.size) && record.size >= 0, 'npm pack size is malformed');
  assert.ok(Number.isSafeInteger(record.unpackedSize) && record.unpackedSize >= 0, 'npm pack unpacked size is malformed');
  assert.ok(Number.isSafeInteger(record.entryCount) && record.entryCount >= 0, 'npm pack entry count is malformed');
  assert.ok(Array.isArray(record.files), 'npm pack file inventory is malformed');
  assert.equal(record.files.length, record.entryCount, 'npm pack file count mismatch');
  assert.equal(record.entryCount, contract.paths.length, 'npm pack entry count mismatch');
  assert.equal(new Set(record.files.map(({ path }) => path)).size, record.files.length, 'npm pack file paths must be unique');
  assert.equal(record.size, tarballBytes.length, 'npm pack tarball size mismatch');
  assert.equal(record.shasum, sha1(tarballBytes), 'npm pack tarball shasum mismatch');
  assert.equal(record.integrity, integrity(tarballBytes), 'npm pack tarball integrity mismatch');
  const archive = readCandidateTarFiles(tarballBytes, { allowedPaths: contract.paths });
  assert.deepEqual(
    record.files.map(({ path }) => path).sort(),
    [...contract.paths].sort(),
    'npm pack inventory mismatch',
  );
  assert.deepEqual(
    record.files.map(({ path }) => path),
    [...record.files.map(({ path }) => path)].sort(),
    'npm pack inventory must be path-sorted',
  );
  const stagedFiles = new Map(stageReceipt.files.map((entry) => [entry.path, entry]));
  assert.deepEqual([...archive.keys()].sort(), [...contract.paths].sort(), 'candidate tarball inventory mismatch');
  for (const file of record.files) {
    assert.ok(file && typeof file === 'object' && !Array.isArray(file), 'npm pack file record is malformed');
    assertSafeRelativePath(file.path);
    assert.ok(Number.isSafeInteger(file.size) && file.size >= 0, `npm pack file size is malformed: ${file.path}`);
    assert.ok(Number.isSafeInteger(file.mode) && file.mode >= 0, `npm pack file mode is malformed: ${file.path}`);
    const expected = stagedFiles.get(file.path);
    assert.ok(expected, `npm pack inventory contains unexpected path: ${file.path}`);
    assert.equal(file.size, expected.bytes, `npm pack file size mismatch: ${file.path}`);
    const archived = archive.get(file.path);
    assert.ok(archived, `candidate tarball is missing path: ${file.path}`);
    assert.equal(archived.bytes.length, expected.bytes, `candidate tarball file size mismatch: ${file.path}`);
    assert.equal(sha256(archived.bytes), expected.sha256, `candidate tarball file SHA-256 mismatch: ${file.path}`);
    assert.equal(archived.mode, file.mode, `candidate tarball file mode mismatch: ${file.path}`);
  }
  assert.equal(
    record.unpackedSize,
    contract.paths.reduce((total, path) => total + stagedFiles.get(path).bytes, 0),
    'npm pack unpacked size mismatch',
  );
}

function openPackRuntime(input, nodeExecutable, npmCliPath, fixture) {
  assert.equal(input?.schema, 'cdr3po.candidate-toolchain/1', 'toolchain identity schema mismatch');
  assert.ok(input.toolchain && typeof input.toolchain === 'object' && !Array.isArray(input.toolchain));
  for (const name of TOOLCHAIN_NAMES) {
    assert.ok(
      typeof input.toolchain[name] === 'string' && input.toolchain[name].length > 0,
      `toolchain identity is missing: ${name}`,
    );
  }
  browserChromeIdentity(input.toolchain.chrome);
  assert.ok(input.exact && typeof input.exact === 'object' && !Array.isArray(input.exact));
  assert.deepEqual(Object.keys(input.exact).sort(), ['node', 'npmCli'], 'toolchain exact identity fields mismatch');
  const pinnedFiles = [];
  const close = () => {
    for (const entry of pinnedFiles.splice(0)) closeFdQuietly(entry.fd);
  };
  const pin = (path, label, expected) => {
    const fd = openRegularFilePath(path);
    const metadata = fs.fstatSync(fd, { bigint: true });
    pinnedFiles.push({ fd, path, label, metadata });
    if (expected !== undefined) {
      const bytes = readBoundedFileDescriptor(fd, MAX_EXECUTABLE_BYTES, label);
      assert.deepEqual({ path, ...measurement(bytes) }, expected, `${label} identity mismatch`);
    }
    return fd;
  };
  try {
    assert.ok(input.exact.node && input.exact.npmCli, 'toolchain exact Node/npm identities are required');
    const nodeFd = pin(nodeExecutable, 'pinned Node', input.exact.node);
    const npmFd = pin(npmCliPath, 'pinned npm CLI', input.exact.npmCli);
    const environmentRoot = resolve(dirname(nodeExecutable), '..');
    const runtime = fixture
      ? fixturePackRuntime(nodeFd, npmFd, environmentRoot, nodeExecutable)
      : confinedPackRuntime(nodeFd, npmFd, environmentRoot, nodeExecutable, npmCliPath);
    return {
      ...runtime,
      close,
      assertUnchanged() {
        for (const { fd, path, label, metadata: before } of pinnedFiles) {
          const now = fs.fstatSync(fd, { bigint: true });
          const atPath = fs.lstatSync(path, { bigint: true });
          assert.ok(fs.readlinkSync(`/proc/self/fd/${fd}`) === path &&
            now.dev === atPath.dev && now.ino === atPath.ino && now.size === before.size &&
            now.ctimeNs === before.ctimeNs && now.mtimeNs === before.mtimeNs,
          `${label} changed during candidate pack`);
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

function fixturePackRuntime(nodeFd, npmFd, environmentRoot, nodeExecutable) {
  return {
    stagePath: (path) => path,
    environment: { CONDA_PREFIX: environmentRoot, PATH: `${dirname(nodeExecutable)}:/usr/bin:/bin` },
    prepare(args, label, { stageRoot, environment }) {
      const argv = label === 'node-version' ? args : ['--preserve-symlinks-main', '/proc/self/fd/4', ...args];
      return {
        plan: { argv: ['/proc/self/fd/3', ...argv], cwd: stageRoot },
        run: () => runPinnedProcess('/proc/self/fd/3', argv, [nodeFd, npmFd], stageRoot, environment),
        close() {},
        audit() {},
      };
    },
  };
}

function confinedPackRuntime(nodeFd, npmFd, environmentRoot, nodeExecutable, npmCliPath) {
  // Match distribution's private runtime layout without exposing the original bin directory.
  const npmRoot = resolve(environmentRoot, 'lib/node_modules/npm');
  assert.equal(nodeExecutable, resolve(environmentRoot, 'bin/node'), 'pinned Node must be the Pixi bin/node');
  assert.equal(npmCliPath, resolve(npmRoot, 'bin/npm-cli.js'), 'pinned npm CLI must be from the same Pixi environment');
  const node = resolve(PACK_RUNTIME, 'bin/node');
  const npmRuntimeRoot = resolve(PACK_RUNTIME, 'lib/node_modules/npm');
  const npmCli = resolve(npmRuntimeRoot, 'bin/npm-cli.js');
  const pinnedRuntimeMounts = [
    ...fs.readdirSync(resolve(environmentRoot, 'lib'))
      .filter((name) => name.includes('.so'))
      .map((name) => ({ source: resolve(environmentRoot, 'lib', name), destination: resolve(PACK_RUNTIME, 'lib', name) })),
    ...['lib', 'node_modules', 'package.json'].map((name) => ({ source: resolve(npmRoot, name), destination: resolve(npmRuntimeRoot, name) })),
  ];
  const inheritedFileBinds = [
    { fd: 3, path: node },
    { fd: 4, path: npmCli },
    { fd: 5, path: PACK_STAGE },
  ];
  return {
    stagePath: () => PACK_STAGE,
    environment: { CONDA_PREFIX: PACK_RUNTIME, PATH: `${dirname(node)}:/usr/bin:/bin` },
    prepare(args, label, { stageFd, writableDirectories, traces, traceFd, environment }) {
      const argv = label === 'node-version' ? args : [npmCli, ...args];
      const tracePrefix = resolve(traces, label);
      const descriptors = [nodeFd, npmFd, stageFd];
      const writablePaths = writableDirectories.map(({ path }) => path);
      const writableFileBinds = writableDirectories.map(({ path, fd }) => {
        const childFd = 3 + descriptors.length;
        descriptors.push(fd);
        return { fd: childFd, path, writable: true };
      });
      const launch = openNetworkConfinement(node, argv, {
        tracePrefix,
        pinnedRuntimeMounts,
        writablePaths,
        inheritedFileBinds: [...inheritedFileBinds, ...writableFileBinds],
        inheritedFileDescriptors: descriptors,
      });
      // strace runs outside bwrap and writes to the validated canonical tracePrefix;
      // never pass traceFd into child descriptors where bwrap would inherit it.
      const confinementArgv = [...launch.confined.args];
      confinementArgv.unshift('--kill-on-exit');
      const bubblewrapIndex = confinementArgv.indexOf(launch.confined.bubblewrapExec);
      assert.ok(bubblewrapIndex !== -1, 'confinement argv missing bubblewrap executable');
      const separatorIndex = confinementArgv.indexOf('--', bubblewrapIndex + 1);
      assert.ok(separatorIndex > bubblewrapIndex, 'confinement argv missing bubblewrap separator');
      confinementArgv.splice(separatorIndex, 0,
        '--unshare-pid', '--die-with-parent', '--new-session', '--chdir', PACK_STAGE);
      return {
        plan: {
          argv: [node, ...argv], cwd: PACK_STAGE,
          confinement: {
            argv: [launch.confined.command, ...confinementArgv],
            readablePaths: [PACK_STAGE], writablePaths, privateRuntimePaths: [PACK_RUNTIME],
          },
        },
        run: () => runPinnedProcess(launch.confined.command, confinementArgv, launch.descriptors, '/', environment),
        audit() {
          const audit = auditNetworkTrace(`${descriptorPath(traceFd)}/${label}`, {
            readablePaths: [PACK_STAGE], writablePaths, privateRuntimePaths: [PACK_RUNTIME], bubblewrapExec: launch.confined.bubblewrapExec,
            allowNpmPack: true,
          });
          assert.deepEqual(audit.executedArgv, [[node, ...argv]], 'candidate pack must execute only the descriptor-bound invocation');
          return audit;
        },
        close: launch.close,
      };
    },
  };
}

function runPinnedProcess(command, argv, descriptors, cwd, environment) {
  const result = spawnSync(command, argv, {
    cwd, env: environment, encoding: null, stdio: ['ignore', 'pipe', 'pipe', ...descriptors],
    timeout: PACK_TIMEOUT, killSignal: 'SIGKILL', maxBuffer: MAX_PACK_OUTPUT_BYTES,
  });
  assert.ok(!result.error && result.status === 0, 'pinned process did not exit successfully');
  return { stdout: result.stdout, stderr: result.stderr };
}

function verifyToolVersions(runtime, options, input) {
  for (const [name, label] of [['node', 'Node'], ['npm', 'npm']]) {
    const launch = runtime.prepare(['--version'], `${name}-version`, options);
    try {
      const { stdout, stderr } = launch.run();
      assert.equal(stderr.length, 0, `pinned ${label} version probe emitted stderr`);
      assert.equal(decodeUtf8(stdout, `pinned ${label} version`).trim(), input.toolchain[name], `pinned ${label} version mismatch`);
      launch.audit();
    } finally {
      launch.close();
    }
  }
}

async function requireAbsoluteRegularFile(path, label) {
  assert.ok(isAbsolute(path), `${label} must be absolute`);
  const metadata = await lstat(path);
  assert.ok(!metadata.isSymbolicLink(), `${label} must not be a symbolic link`);
  assert.ok(metadata.isFile(), `${label} must be a regular file`);
}

async function requireAbsent(path, label) {
  try {
    await lstat(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`${label} must not already exist`);
}

function createPackWorkspace(path, parent) {
  const parentFd = parent.ensure();
  const anchoredParent = descriptorPath(parentFd);
  const anchored = `${anchoredParent}/${basename(path)}`;
  fs.mkdirSync(anchored, { mode: 0o700 });
  let fd;
  let identity;
  try {
    fd = fs.openSync(anchored, DIRECTORY_FLAGS);
    identity = fs.fstatSync(fd);
  } catch (error) {
    closeFdQuietly(fd);
    closeQuietly(() => fs.rmdirSync(anchored));
    throw error;
  }
  let closed = false;
  return {
    fd,
    assertLocation() {
      parent.assertLocation();
      assert.ok(sameFileIfPresent(identity, anchored) && fs.readlinkSync(descriptorPath(fd)) === path, 'controlled workspace identity changed');
    },
    rollback() {
      removeDirectoryContents(fd);
      for (const name of fs.readdirSync(anchoredParent)) {
        const entry = `${anchoredParent}/${name}`;
        if (!sameFileIfPresent(identity, entry)) continue;
        fs.rmdirSync(entry);
        return;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      fs.closeSync(fd);
    },
  };
}

export function createPackClaim(claimPath, parent, markerBytes) {
  const parentFd = parent.ensure();
  let directory;
  let marker;
  try {
    parent.assertAbsent(basename(claimPath), 'candidate pack claim', PACK_CLAIM_BLOCKED);
    directory = createEvidenceStaging(claimPath, { expectedParentFd: parentFd });
    const markerPath = `${descriptorPath(directory.fd)}/${PACK_CLAIM_MARKER}`;
    marker = fs.openSync(markerPath, 'wx+', 0o600);
    fs.writeFileSync(marker, markerBytes);
    fs.fchmodSync(marker, 0o444);
    fs.fsyncSync(marker);
    fs.fchmodSync(directory.fd, 0o555);
    fs.fsyncSync(directory.fd);
    directory.promote();
    fs.fsyncSync(parentFd);
    const claim = {
      verify() {
        directory.assertPublished();
        assert.deepEqual(fs.readdirSync(descriptorPath(directory.fd)), [PACK_CLAIM_MARKER], 'candidate pack claim inventory drift');
        assert.ok(sameFileIfPresent(fs.fstatSync(marker), markerPath), 'candidate pack claim marker identity drift');
        verifyFrozenDirectory(directory.fd);
        assert.ok(readBoundedFileDescriptor(marker, markerBytes.length, 'candidate pack claim marker').equals(markerBytes),
          'candidate pack claim marker bytes drift');
      },
      close() {
        const markerFd = marker;
        marker = undefined;
        closeFdQuietly(markerFd);
        closeQuietly(() => directory.close());
      },
    };
    claim.verify();
    return claim;
  } catch (error) {
    let existingClaim = false;
    try {
      const exists = sameFileIfPresent(fs.fstatSync(parentFd), dirname(claimPath)) &&
        fs.lstatSync(`${descriptorPath(parentFd)}/${basename(claimPath)}`, { throwIfNoEntry: false });
      existingClaim = Boolean(exists && (directory === undefined || !sameFile(fs.fstatSync(directory.fd), exists)));
    } catch {
      existingClaim = false;
    }
    throw rollback(existingClaim ? new Error(PACK_CLAIM_BLOCKED) : error, [
      () => directory?.rollback(), () => { if (marker !== undefined) fs.closeSync(marker); }, () => directory?.close(),
    ]);
  }
}

async function requirePackClaimAbsent(claimPath) {
  try {
    await lstat(claimPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(PACK_CLAIM_BLOCKED);
}

function measurement(bytes) {
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function verifyStageTree(stageFd, files, label) {
  const expected = new Map(files.map((file) => [file.path, file]));
  const directories = new Set();
  for (const { path } of files) {
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) directories.add(parent);
  }
  let count = 0;
  function visit(fd, prefix = '') {
    assert.equal(fs.fstatSync(fd).mode & 0o7777, 0o555, `${label}: unsealed directory`);
    for (const entry of fs.readdirSync(descriptorPath(fd), { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;
      const child = `${descriptorPath(fd)}/${entry.name}`;
      if (entry.isDirectory()) {
        assert.ok(directories.has(path), `${label}: unexpected directory`);
        const directory = fs.openSync(child, DIRECTORY_FLAGS);
        try {
          visit(directory, `${path}/`);
        } finally {
          fs.closeSync(directory);
        }
      } else {
        assert.ok(entry.isFile() && expected.has(path), `${label}: unexpected entry`);
        const file = fs.openSync(child, FILE_READ_FLAGS);
        try {
          const { bytes, sha256: digest } = expected.get(path);
          const metadata = fs.fstatSync(file);
          assert.ok(metadata.nlink === 1 && [0o444, 0o555].includes(metadata.mode & 0o7777), `${label}: unsealed file`);
          assert.ok(bytes === metadata.size && sha256(readBoundedFileDescriptor(file, MAX_TAR_OUTPUT_BYTES, 'staged file')) === digest,
            `${label}: file identity drift`);
        } finally {
          fs.closeSync(file);
        }
        count += 1;
      }
    }
  }
  visit(stageFd);
  assert.equal(count, expected.size, `${label}: file count drift`);
}

function sha1(bytes) {
  return createHash('sha1').update(bytes).digest('hex');
}

function sha512(bytes) {
  return createHash('sha512').update(bytes).digest('hex');
}

function integrity(bytes) {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
}

async function verifyCleanCommittedSource(sourceRoot) {
  let commit;
  let tree;
  let status;
  try {
    ({ stdout: commit } = await execFileAsync(
      GIT_EXECUTABLE,
      ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-C', sourceRoot, 'rev-parse', 'HEAD^{commit}'],
      {
        encoding: 'utf8',
        env: GIT_ENVIRONMENT,
        maxBuffer: 1024 * 1024,
      },
    ));
    ({ stdout: tree } = await execFileAsync(
      GIT_EXECUTABLE,
      ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-C', sourceRoot, 'rev-parse', 'HEAD^{tree}'],
      {
        encoding: 'utf8',
        env: GIT_ENVIRONMENT,
        maxBuffer: 1024 * 1024,
      },
    ));
    ({ stdout: status } = await execFileAsync(
      GIT_EXECUTABLE,
      [
        '--no-replace-objects',
        '-c',
        'core.fsmonitor=false',
        '-C',
        sourceRoot,
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
      ],
      { encoding: 'utf8', env: GIT_ENVIRONMENT, maxBuffer: 4 * 1024 * 1024 },
    ));
  } catch {
    throw new Error('source root must be a clean committed Git worktree');
  }
  if (status.length !== 0) throw new Error('source root must be a clean committed Git worktree');
  const repository = await realpath(sourceRoot);
  const gitExecutable = await executableIdentity(GIT_EXECUTABLE);
  const { stdout: gitVersion } = await execFileAsync(GIT_EXECUTABLE, ['--version'], {
    encoding: 'utf8',
    env: GIT_ENVIRONMENT,
    maxBuffer: 1024 * 1024,
  });
  return {
    commit: commit.trim(),
    git: {
      ...gitExecutable,
      environment: GIT_ENVIRONMENT,
      version: gitVersion.trim(),
    },
    repository,
    tree: tree.trim(),
    untrackedFiles: 0,
    workingTreeClean: true,
  };
}

async function executableIdentity(executable) {
  const canonical = await realpath(executable);
  const bytes = readRegularBytes(canonical, 'Git executable', MAX_EXECUTABLE_BYTES);
  return {
    bytes: bytes.length,
    path: canonical,
    sha256: sha256(bytes),
  };
}

function verifyPackageMetadata(packageFd, expected) {
  const actual = parseUtf8Json(readChildBytes(packageFd, 'package.json', 'package metadata'), 'package metadata');
  assert.equal(actual.name, expected.name, 'package name mismatch');
  assert.equal(actual.version, expected.version, 'package version mismatch');
  assert.equal(actual.license, expected.license, 'package license mismatch');
  if ('researchOnly' in expected) assert.equal(actual.cdr3po?.researchOnly, expected.researchOnly);
  if ('useLimitation' in expected) assert.equal(actual.cdr3po?.useLimitation, expected.useLimitation);
  if ('publicationStatus' in expected) {
    assert.equal(actual.cdr3po?.publicationStatus, expected.publicationStatus);
  }
  assert.equal(actual.private, undefined, 'the staged package must remain installable');
}

function validateContract(contract) {
  assert.equal(contract.schema, 'cdr3po.package-inventory/1');
  assert.ok(
    contract.package?.name && contract.package?.version && contract.package?.license,
    'inventory contract package metadata is required',
  );
  assert.ok(Array.isArray(contract.paths) && contract.paths.length > 0);
  assert.equal(new Set(contract.paths).size, contract.paths.length, 'inventory paths must be unique');
  for (const path of contract.paths) assertSafeRelativePath(path);
  assert.ok(Array.isArray(contract.stagingPaths ?? []), 'stagingPaths must be an array');
  assert.equal(
    new Set(contract.stagingPaths ?? []).size,
    (contract.stagingPaths ?? []).length,
    'staging paths must be unique',
  );
  assert.ok(
    contract.sha256 === undefined ||
      (typeof contract.sha256 === 'object' && contract.sha256 !== null && !Array.isArray(contract.sha256)),
    'sha256 must be an object',
  );
  const allowedPaths = new Set([...contract.paths, ...(contract.stagingPaths ?? [])]);
  for (const path of Object.keys(contract.sha256 ?? {})) {
    assertSafeRelativePath(path);
    assert.ok(allowedPaths.has(path), `sha256 path absent from inventory: ${path}`);
  }
  for (const path of contract.stagingPaths ?? []) {
    assertSafeRelativePath(path);
    assert.ok(!contract.paths.includes(path), `staging path must not be packed: ${path}`);
    assert.ok(!(contract.controlledPaths ?? []).includes(path), `controlled path cannot be staging-only: ${path}`);
    assert.ok(contract.sha256?.[path], `staging path has no approved SHA-256: ${path}`);
  }
  assert.ok(Array.isArray(contract.controlledPaths), 'controlledPaths must be an array');
  assert.equal(
    new Set(contract.controlledPaths).size,
    contract.controlledPaths.length,
    'controlled paths must be unique',
  );
  for (const path of contract.controlledPaths) {
    assert.ok(contract.paths.includes(path), `controlled path is absent from inventory: ${path}`);
    assert.ok(contract.sha256?.[path], `controlled path has no approved SHA-256: ${path}`);
  }
  if (contract.requireAllDigests === true) {
    for (const path of [...contract.paths, ...(contract.stagingPaths ?? [])]) {
      assert.ok(contract.sha256?.[path], `inventory path has no approved SHA-256: ${path}`);
    }
  }
}

function assertSafeRelativePath(path) {
  assert.ok(typeof path === 'string' && path.length > 0, 'inventory path is required');
  const parts = path.split('/');
  assert.ok(
    !isAbsolute(path) &&
      path !== '.' &&
      !path.startsWith('/') &&
      !path.includes('\\') &&
      parts.every((part) => part.length > 0 && part !== '.' && part !== '..'),
    `unsafe inventory path: ${path}`,
  );
}

async function requireDirectory(path, label) {
  const metadata = await lstat(path);
  assert.ok(!metadata.isSymbolicLink(), `${label} must not be a symbolic link`);
  assert.ok(metadata.isDirectory(), `${label} must be a directory`);
}

async function requireContainedFile(root, path, inventoryPath) {
  const canonicalRoot = await realpath(root);
  await assertNoSymlinkComponents(canonicalRoot, resolve(path), inventoryPath);
  const canonicalPath = await realpath(path);
  const relation = relative(canonicalRoot, canonicalPath);
  assert.ok(
    relation !== '' && !isOutsidePath(relation),
    `${inventoryPath} escapes source root`,
  );
  const metadata = await stat(canonicalPath);
  assert.ok(metadata.isFile(), `${inventoryPath} must be a regular file`);
}

async function requireControlledPath(path, label) {
  const approvedRoot = await realpath('/data/tmp/opencode');
  const lexical = resolve(path);
  const canonical = await canonicalCandidate(path);
  for (const candidate of [lexical, canonical]) {
    const relation = relative(approvedRoot, candidate);
    assert.ok(
      relation !== '' && !isOutsidePath(relation),
      `${label} must be under ${approvedRoot}`,
    );
  }
}

async function requireControlledReadPath(path, label) {
  await requireControlledPath(path, label);
  await assertNoSymlinkComponents(await realpath('/data/tmp/opencode'), resolve(path), label);
}

async function requireControlledMutationPath(path, label) {
  await requireControlledReadPath(path, label);
}

async function assertNoSymlinkComponents(base, path, label) {
  const relation = relative(base, path);
  assert.ok(relation !== '' && !isOutsidePath(relation), `${label} is unsafe`);
  let current = base;
  for (const part of relation.split(sep).filter(Boolean)) {
    current = resolve(current, part);
    try {
      const metadata = await lstat(current);
      assert.ok(!metadata.isSymbolicLink(), `${label} must not contain symbolic links`);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value) {
  return JSON.stringify(sortKeys(value), null, 2);
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

function inNodeTest() {
  let args;
  try {
    args = fs.readFileSync('/proc/self/cmdline', 'utf8').split('\0');
  } catch {
    return false;
  }
  return args[1] === '--test' && args[2] === '--test-isolation=none' && args[3] === process.argv[1];
}

function parseArguments(argv) {
  const command = argv[0] === 'pack-candidate' ? argv.shift() : 'stage';
  const options = {};
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    assert.ok(!seen.has(option), `duplicate argument: ${option}`);
    seen.add(option);
    if (option === '--fixture') {
      assert.ok(command === 'pack-candidate' && NODE_TEST_CONTEXT, 'candidate pack fixtures require a Node test runner');
      options.fixture = true;
      continue;
    }
    if (option === '--preflight') {
      assert.equal(command, 'pack-candidate', '--preflight is only available for pack-candidate');
      options.preflight = true;
      continue;
    }
    const value = requiredValue(argv, ++index, option);
    if (option === '--source-root') options.sourceRoot = resolve(value);
    else if (option === '--assets-root') options.assetsRoot = resolve(value);
    else if (option === '--contract') options.contractPath = resolve(value);
    else if (option === '--output') options.outputPath = resolve(value);
    else if (option === '--receipt') options.receiptPath = resolve(value);
    else if (option === '--stage-root') options.stageRoot = resolve(value);
    else if (option === '--stage-receipt') options.stageReceiptPath = resolve(value);
    else if (option === '--candidate-directory') options.candidateDirectory = resolve(value);
    else if (option === '--actual-pack-json') options.actualPackPath = resolve(value);
    else if (option === '--candidate-receipt') options.candidateReceiptPath = resolve(value);
    else if (option === '--node') options.nodeExecutable = resolve(value);
    else if (option === '--npm-cli') options.npmCliPath = resolve(value);
    else if (option === '--toolchain') options.toolchainPath = resolve(value);
    else if (option === '--reviewed-commit') options.reviewedCommit = value;
    else if (option === '--reviewed-tree') options.reviewedTree = value;
    else if (option === '--build-receipt') options.buildReceiptPath = resolve(value);
    else if (option === '--build-receipt-sha256') options.buildReceiptSha256 = value;
    else throw new Error(`unknown argument: ${option}`);
  }
  const required = command === 'stage'
    ? ['sourceRoot', 'assetsRoot', 'contractPath', 'outputPath', 'receiptPath']
    : [
        'stageRoot',
        'stageReceiptPath',
        'contractPath',
        'candidateDirectory',
        'actualPackPath',
        'candidateReceiptPath',
        'nodeExecutable',
        'npmCliPath',
        'toolchainPath',
        'reviewedCommit',
        'reviewedTree',
        'buildReceiptPath',
        'buildReceiptSha256',
      ];
  for (const key of required) {
    assert.ok(options[key], `missing required option for ${key}`);
  }
  return { ...options, command };
}

function requiredValue(argv, index, option) {
  const value = argv[index];
  assert.ok(value && !value.startsWith('--'), `${option} requires a value`);
  return value;
}

async function assertDisjointPaths(first, second, message) {
  const [resolvedFirst, resolvedSecond] = await Promise.all([
    canonicalCandidate(first),
    canonicalCandidate(second),
  ]);
  for (const firstIdentity of new Set([resolve(first), resolvedFirst])) {
    for (const secondIdentity of new Set([resolve(second), resolvedSecond])) {
      assertDisjointIdentityPair(firstIdentity, secondIdentity, message);
    }
  }
}

function assertDisjointIdentityPair(first, second, message) {
  const relation = relative(first, second);
  const reverse = relative(second, first);
  assert.ok(isOutsidePath(relation) && isOutsidePath(reverse), message);
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function canonicalCandidate(path) {
  let pending = resolve(path);
  for (let symlinks = 0; symlinks < 40; symlinks += 1) {
    const root = parse(pending).root;
    const parts = pending.slice(root.length).split(sep).filter(Boolean);
    let current = root;
    let redirected = false;
    for (let index = 0; index < parts.length; index += 1) {
      const candidate = resolve(current, parts[index]);
      let metadata;
      try {
        metadata = await lstat(candidate);
      } catch (error) {
        if (error?.code === 'ENOENT') return resolve(current, ...parts.slice(index));
        throw error;
      }
      if (metadata.isSymbolicLink()) {
        pending = resolve(dirname(candidate), await readlink(candidate), ...parts.slice(index + 1));
        redirected = true;
        break;
      }
      current = candidate;
    }
    if (!redirected) return current;
  }
  throw new Error(`too many symbolic links while resolving ${path}`);
}
