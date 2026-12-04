import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { descriptorPath, identityForBytes, openDirectoryPath, openRegularFilePath, readBoundedFileDescriptor } from '../controlled-files.mjs';
import { candidatePackStageIdentity } from './pack-provenance.mjs';
import { decodeUtf8 } from './subprocess.mjs';

const PACK_CLAIM_ROOT = '/data/tmp/opencode/.cdr3po-candidate-pack-claims';
const MAX_METADATA_BYTES = 16 * 1024 * 1024;

export function verifyPackProcessOutput(receipt, bytes) {
  assert.deepEqual(receipt.pack?.rawStdout, identityForBytes(bytes), 'candidate receipt raw stdout identity drift');
  assert.deepEqual(receipt.pack?.rawStderr, identityForBytes(Buffer.alloc(0)), 'candidate receipt records nonempty stderr');
}

export function readSealedPackInput(file, label, { sealed = true, limit = MAX_METADATA_BYTES } = {}) {
  const fd = openRegularFilePath(file);
  try {
    const metadata = fs.fstatSync(fd);
    if (sealed) {
      assert.equal(metadata.mode & 0o7777, 0o444, `${label} mode drift`);
      assert.equal(metadata.nlink, 1, `${label} link count drift`);
    }
    return readBoundedFileDescriptor(fd, limit, label);
  } finally {
    fs.closeSync(fd);
  }
}

export function verifySealedPackClaim(receipt, stage, { approvePath, fixtureClaimRoot } = {}) {
  if (fixtureClaimRoot !== undefined) {
    assert.equal(process.env.NODE_TEST_CONTEXT, 'child-v8', 'synthetic claim root is test-only');
  }
  assert.notEqual(receipt.fixture, true, 'synthetic pack receipt is forbidden');
  const claim = receipt.pack?.claim;
  assert.equal(claim?.schema, 'cdr3po.candidate-pack-claim/1', 'candidate pack claim schema drift');
  const inventorySha256 = receipt.staging?.contractSha256;
  assert.match(inventorySha256 ?? '', /^[0-9a-f]{64}$/u, 'candidate pack inventory SHA-256 is malformed');
  const stageIdentity = candidatePackStageIdentity(stage, inventorySha256);
  const claimPath = path.join(fixtureClaimRoot ?? PACK_CLAIM_ROOT, stageIdentity.sha256);
  const markerPath = path.join(claimPath, 'claim.json');
  assert.equal(claim.path, claimPath, 'candidate pack claim canonical path drift');
  assert.equal(claim.markerPath, markerPath, 'candidate pack claim marker path drift');
  assert.equal(claim.directoryMode, '0555', 'candidate pack claim directory mode declaration drift');
  assert.equal(claim.markerMode, '0444', 'candidate pack claim marker mode declaration drift');
  approvePath?.(markerPath);
  const directoryFd = openDirectoryPath(claimPath);
  let bytes;
  try {
    assert.equal(fs.fstatSync(directoryFd).mode & 0o7777, 0o555, 'candidate pack claim directory mode drift');
    assert.deepEqual(fs.readdirSync(descriptorPath(directoryFd)), ['claim.json'], 'candidate pack claim inventory drift');
    const fd = fs.openSync(path.join(descriptorPath(directoryFd), 'claim.json'),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const metadata = fs.fstatSync(fd);
      assert.ok(metadata.isFile() && metadata.nlink === 1, 'candidate pack claim marker is not a sealed regular file');
      assert.equal(metadata.mode & 0o7777, 0o444, 'candidate pack claim marker mode drift');
      bytes = readBoundedFileDescriptor(fd, MAX_METADATA_BYTES, 'candidate pack claim marker');
    } finally {
      fs.closeSync(fd);
    }
    assert.equal(fs.readlinkSync(descriptorPath(directoryFd)), claimPath, 'candidate pack claim directory identity changed');
  } finally {
    fs.closeSync(directoryFd);
  }
  const markerIdentity = identityForBytes(bytes);
  assert.equal(markerIdentity.bytes, claim.markerBytes, 'candidate pack claim marker size drift');
  assert.equal(markerIdentity.sha256, claim.markerSha256, 'candidate pack claim marker SHA-256 drift');
  let marker;
  try { marker = JSON.parse(decodeUtf8(bytes, 'candidate pack claim marker')); } catch {
    throw new Error('candidate pack claim marker must be valid UTF-8 JSON');
  }
  assert.equal(marker.schema, claim.schema, 'candidate pack claim marker schema drift');
  assert.notEqual(marker.fixture, true, 'synthetic pack claim is forbidden');
  assert.deepEqual(marker.stage, stageIdentity, 'candidate pack claim stage identity drift');
  assert.equal(claim.stageIdentity, stageIdentity.sha256, 'candidate receipt pack-claim stage identity drift');
  assert.deepEqual(marker.policy, {
    maximumSuccessfulRealPackInvocations: 1,
    presenceBlocksFutureInvocations: true,
    removableOnlyBeforePackProcessInvocation: true,
  }, 'candidate pack claim policy drift');

  const approval = receipt.approval;
  assert.ok(receipt.workspace, 'candidate pack workspace identity is missing');
  assert.deepEqual(marker.inputs?.workspace, receipt.workspace, 'candidate pack workspace binding drift');
  assert.ok(approval && receipt.toolchainExact, 'candidate pack approval or measured toolchain is missing');
  assert.deepEqual(marker.inputs?.approval, approval, 'candidate pack approval binding drift');
  assert.deepEqual(approval.source, stageIdentity.source, 'candidate pack approval source drift');
  assert.ok(typeof approval.contract?.path === 'string' && approval.contract.path.length > 0,
    'candidate pack approval contract path is missing');
  assert.equal(approval.contract.path, receipt.staging.contract, 'candidate pack approval contract path drift');
  assert.equal(approval.contract.sha256, inventorySha256, 'candidate pack approval inventory digest drift');
  assert.ok(Number.isSafeInteger(approval.archive?.fileCount) && approval.archive.fileCount > 0,
    'candidate pack approval archived file count drift');
  for (const identity of [approval.contract, approval.archive.treeListing, approval.buildReceipt, approval.wasm]) {
    assert.ok(Number.isSafeInteger(identity?.bytes) && identity.bytes > 0 && /^[0-9a-f]{64}$/u.test(identity.sha256),
      'candidate pack approval provenance measurement is malformed');
  }
  assert.deepEqual(marker.inputs?.contract, approval.contract, 'candidate pack claim inventory binding drift');
  assert.ok(typeof receipt.staging?.receipt === 'string' && receipt.staging.receipt.length > 0,
    'candidate pack staging receipt path is missing');
  assert.match(receipt.staging?.receiptSha256 ?? '', /^[0-9a-f]{64}$/u,
    'candidate pack staging receipt SHA-256 is malformed');
  assert.equal(marker.inputs?.stageReceipt?.path, receipt.staging.receipt, 'candidate pack claim stage path drift');
  assert.equal(marker.inputs?.stageReceipt?.sha256, receipt.staging.receiptSha256, 'candidate pack claim stage digest drift');
  for (const key of ['node', 'npmCli', 'toolchain']) {
    const expected = receipt.toolchainExact[key === 'toolchain' ? 'input' : key];
    assert.ok(expected, `candidate pack approval ${key} identity is missing`);
    assert.deepEqual(marker.inputs?.[key], expected, `candidate pack claim ${key} binding drift`);
  }
  return {
    marker: { path: markerPath, ...markerIdentity },
    path: claimPath,
    schema: claim.schema,
    stage_identity: stageIdentity.sha256,
    verified: true,
  };
}

export function verifyApprovedPackedWasm(receipt, packedWasm) {
  const reviewed = receipt.approval?.wasm;
  assert.deepEqual({ bytes: reviewed?.bytes, sha256: reviewed?.sha256 }, packedWasm,
    'packed WASM differs from the reviewed archived-source build');
}
