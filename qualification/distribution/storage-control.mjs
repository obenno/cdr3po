import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  assertDisjointPaths, CONTROLLED_ROOT, decodeUtf8, requireControlledMutationPath, requireControlledReadPath,
} from '../../scripts/browser-validation-lib.mjs';
import { identityForBytes, openRegularFilePath, readBoundedFileDescriptor } from '../controlled-files.mjs';

export const STORAGE_CONTROL_SCHEMA = 'cdr3po.controlled-storage-authorization/1';

export async function verifyStorageControl(file, { now = new Date(), evidenceRoot } = {}) {
  const absolute = path.resolve(file);
  await requireControlledReadPath(absolute, 'storage control');
  if (evidenceRoot !== undefined) {
    await requireControlledMutationPath(evidenceRoot, 'distribution evidence root');
    await assertDisjointPaths(evidenceRoot, absolute, 'distribution evidence root must not overlap storage control');
  }
  const fd = openRegularFilePath(absolute);
  let bytes;
  let value;
  try {
    bytes = readBoundedFileDescriptor(fd, 1024 * 1024, 'storage control');
    try { value = JSON.parse(decodeUtf8(bytes, 'storage control')); } catch {
      throw new Error('storage control must be valid UTF-8 JSON');
    }
  } finally {
    fs.closeSync(fd);
  }
  assertExactKeys(
    value,
    [
      'access',
      'approvals',
      'backup',
      'cleanup',
      'encryption',
      'logging',
      'ownership',
      'retention',
      'root',
      'schema',
      'status',
      'storageId',
      ...(value?.controlledDigestIndex === undefined ? [] : ['controlledDigestIndex']),
    ],
    'storage control',
  );
  assert.equal(value.schema, STORAGE_CONTROL_SCHEMA, 'storage control schema drift');
  assert.equal(value.status, 'APPROVED', 'storage control is not approved');
  assertText(value.storageId, 'storage ID');
  assertText(value.root, 'storage root');
  assertNoPlaceholder(value, 'storage control');
  if (value.controlledDigestIndex !== undefined) {
    const index = value.controlledDigestIndex;
    assertExactKeys(index, ['bytes', 'sha256'], 'reviewed controlled digest index identity');
    assert.ok(Number.isSafeInteger(index.bytes) && index.bytes > 0, 'reviewed controlled digest index size is invalid');
    assert.match(index.sha256 ?? '', /^[0-9a-f]{64}$/u, 'reviewed controlled digest index digest is invalid');
  }

  assertExactKeys(value.ownership, ['dataCustodian', 'organization', 'systemOwner'], 'storage ownership');
  for (const [key, entry] of Object.entries(value.ownership)) assertText(entry, `storage ownership ${key}`);

  assertExactKeys(value.encryption, ['atRest', 'inTransit', 'keyCustodians'], 'storage encryption');
  assertText(value.encryption.atRest, 'at-rest encryption control');
  assertText(value.encryption.inTransit, 'in-transit encryption control');
  assertNamedList(value.encryption.keyCustodians, 'key custodians', { allowEmpty: false });

  assertExactKeys(
    value.access,
    [
      'authorizedGroups',
      'authorizedUsers',
      'providerAdministrators',
      'reviewExpiresAt',
      'reviewedAt',
      'subprocessors',
    ],
    'storage access',
  );
  assertNamedList(value.access.authorizedUsers, 'authorized users', { allowEmpty: false });
  assertNamedList(value.access.authorizedGroups, 'authorized groups', { allowEmpty: true });
  assertNamedList(value.access.providerAdministrators, 'provider administrators', {
    allowEmpty: false,
    allowExplicitNone: true,
  });
  assertNamedList(value.access.subprocessors, 'subprocessors', {
    allowEmpty: false,
    allowExplicitNone: true,
  });
  const reviewedAt = parseTimestamp(value.access.reviewedAt, 'storage review timestamp');
  const reviewExpiresAt = parseTimestamp(value.access.reviewExpiresAt, 'storage review expiration');
  assert.ok(reviewedAt <= now, 'storage review is dated in the future');
  assert.ok(reviewExpiresAt > now, 'storage approval is expired');
  assert.ok(reviewExpiresAt > reviewedAt, 'storage review expiration precedes review');

  assertExactKeys(
    value.retention,
    ['deletionProcedureId', 'legalHold', 'period', 'policyId'],
    'storage retention',
  );
  assertText(value.retention.policyId, 'retention policy ID');
  assertText(value.retention.period, 'retention period');
  assert.equal(typeof value.retention.legalHold, 'boolean', 'legal-hold status must be boolean');
  assertText(value.retention.deletionProcedureId, 'deletion procedure ID');

  assertExactKeys(
    value.backup,
    ['destinations', 'enabled', 'encryptionControl', 'lastRestoreTestAt', 'restoreTestId', 'retention'],
    'storage backup',
  );
  assert.equal(value.backup.enabled, true, 'approved backups must be enabled');
  assertNamedList(value.backup.destinations, 'backup destinations', { allowEmpty: false });
  assertText(value.backup.encryptionControl, 'backup encryption control');
  assertText(value.backup.retention, 'backup retention');
  assertText(value.backup.restoreTestId, 'backup restore-test ID');
  const lastRestoreTestAt = parseTimestamp(value.backup.lastRestoreTestAt, 'last restore test timestamp');
  assert.ok(lastRestoreTestAt <= now, 'last restore test is dated in the future');

  assertExactKeys(
    value.logging,
    ['accessLogging', 'logDestinationId', 'mutationLogging', 'retention', 'reviewOwner'],
    'storage logging',
  );
  assert.equal(value.logging.accessLogging, true, 'access logging must be enabled');
  assert.equal(value.logging.mutationLogging, true, 'mutation logging must be enabled');
  assertText(value.logging.logDestinationId, 'log destination ID');
  assertText(value.logging.retention, 'log retention');
  assertText(value.logging.reviewOwner, 'log review owner');

  assertExactKeys(
    value.cleanup,
    ['approvers', 'evidenceDeletionRequiresApproval', 'workspaceProcedureId'],
    'storage cleanup',
  );
  assertText(value.cleanup.workspaceProcedureId, 'workspace cleanup procedure ID');
  assert.equal(
    value.cleanup.evidenceDeletionRequiresApproval,
    true,
    'evidence deletion must require approval',
  );
  assertNamedList(value.cleanup.approvers, 'cleanup approvers', { allowEmpty: false });

  assert.ok(Array.isArray(value.approvals) && value.approvals.length >= 2, 'storage approvals are incomplete');
  const approvalRoles = new Set();
  const approvalEvidenceIds = new Set();
  for (const approval of value.approvals) {
    assertExactKeys(approval, ['at', 'decision', 'evidenceId', 'identity', 'role'], 'storage approval');
    assertText(approval.role, 'storage approval role');
    assertText(approval.identity, 'storage approval identity');
    assertText(approval.evidenceId, 'storage approval evidence ID');
    const approvedAt = parseTimestamp(approval.at, 'storage approval timestamp');
    assert.ok(approvedAt <= now, 'storage approval is dated in the future');
    assert.ok(
      approval.decision === 'APPROVED' ||
        approval.decision === 'APPROVED_FOR_CONTROLLED_INTERNAL_STAGING_ONLY',
      `storage approval decision is invalid: ${approval.role}`,
    );
    assert.ok(!approvalRoles.has(approval.role), `storage approval role is duplicated: ${approval.role}`);
    assert.ok(
      !approvalEvidenceIds.has(approval.evidenceId),
      `storage approval evidence ID is duplicated: ${approval.evidenceId}`,
    );
    approvalRoles.add(approval.role);
    approvalEvidenceIds.add(approval.evidenceId);
  }
  assert.ok(approvalRoles.has('storage-owner'), 'storage-owner approval is missing');
  assert.ok(approvalRoles.has('release-governance'), 'release-governance approval is missing');
  assert.ok(
    value.approvals.some(
      (approval) =>
        approval.role === 'release-governance' &&
        approval.decision === 'APPROVED_FOR_CONTROLLED_INTERNAL_STAGING_ONLY',
    ),
    'release governance did not limit approval to Controlled Internal Staging',
  );

  const storageRoot = path.resolve(value.root);
  if (storageRoot !== CONTROLLED_ROOT) await requireControlledReadPath(storageRoot, 'approved storage root');
  assert.equal(value.root, storageRoot, 'approved storage root must be canonical');
  assertNoSymlinkComponents(storageRoot, 'approved storage root');
  const storageMetadata = fs.statSync(storageRoot);
  assert.ok(storageMetadata.isDirectory(), 'approved storage root must be a directory');
  const canonicalStorageRoot = fs.realpathSync.native(storageRoot);
  assert.equal(canonicalStorageRoot, storageRoot, 'approved storage root must be canonical');
  const storageIdentity = Object.freeze({
    device: storageMetadata.dev.toString(),
    inode: storageMetadata.ino.toString(),
  });
  if (evidenceRoot !== undefined) {
    assertContained(storageRoot, path.resolve(evidenceRoot), 'distribution evidence root');
    assertNoSymlinkComponents(path.resolve(evidenceRoot), 'distribution evidence root');
  }
  const authorizedUsersDigest = sha256Text(
    [...value.access.authorizedUsers].sort().join('\n'),
  );
  return Object.freeze({
    schema: STORAGE_CONTROL_SCHEMA,
    status: value.status,
    path: absolute,
    ...identityForBytes(bytes),
    storageId: value.storageId,
    root: canonicalStorageRoot,
    rootIdentity: storageIdentity,
    authorizedUsers: Object.freeze([...value.access.authorizedUsers]),
    authorizedUsersDigest,
    approvalIds: Object.freeze(value.approvals.map((approval) => approval.evidenceId)),
    control: Object.freeze(value),
  });
}

export function assertApprovedStoragePaths(storage, paths) {
  for (const [label, file] of Object.entries(paths)) {
    const absolute = path.resolve(file);
    assertContained(storage.root, absolute, label);
    assertNoSymlinkComponents(absolute, label);
  }
}

export function storageAuthorizationIdentity(storage) {
  const { schema, path, bytes, sha256, storageId, root, rootIdentity } = storage;
  return { schema, path, bytes, sha256, storageId, root, rootIdentity };
}

export async function authorizeStoragePaths(file, inputs, outputs) {
  const storage = await verifyStorageControl(file);
  assert.ok(storage.control.controlledDigestIndex, 'storage authorization must bind the reviewed controlled digest index');
  const allInputs = { 'storage control': storage.path, ...inputs };
  assertApprovedStoragePaths(storage, { ...allInputs, ...outputs });
  for (const [label, output] of Object.entries(outputs)) {
    for (const [inputLabel, input] of Object.entries(allInputs)) {
      await assertDisjointPaths(output, input, `${label} must not overlap ${inputLabel}`);
    }
  }
  return storage;
}

export async function reattestStorageAuthorization(storage, approvedPaths) {
  const current = await verifyStorageControl(storage.path);
  assert.deepEqual(storageAuthorizationIdentity(current), storageAuthorizationIdentity(storage),
    'storage authorization changed during operation');
  assertApprovedStoragePaths(current, approvedPaths);
}

export function assertNoSymlinkComponents(candidateInput, label) {
  const candidate = path.resolve(candidateInput);
  const parsed = path.parse(candidate);
  let current = parsed.root;
  for (const part of candidate.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const metadata = fs.lstatSync(current);
      assert.ok(!metadata.isSymbolicLink(), `${label} must not contain symbolic links`);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
  }
}

function assertExactKeys(value, keys, label) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), `${label} keys drift`);
}

function assertText(value, label) {
  assert.ok(typeof value === 'string' && value.trim() === value && value.length > 0, `${label} is required`);
}

function assertNamedList(value, label, { allowEmpty, allowExplicitNone = false }) {
  assert.ok(Array.isArray(value), `${label} must be an array`);
  if (!allowEmpty) assert.ok(value.length > 0, `${label} must name at least one identity`);
  assert.equal(new Set(value).size, value.length, `${label} contains duplicates`);
  for (const entry of value) {
    assertText(entry, label);
    if (!allowExplicitNone) {
      assert.doesNotMatch(entry, /^(?:none|n\/a|not applicable)$/iu, `${label} is unnamed`);
    }
  }
  if (allowExplicitNone && value.some((entry) => /^(?:none|n\/a|not applicable)$/iu.test(entry))) {
    assert.equal(value.length, 1, `${label} cannot mix explicit none with named identities`);
  }
}

function assertNoPlaceholder(value, label) {
  if (typeof value === 'string') {
    assert.doesNotMatch(value, /\b(?:unknown|placeholder|tbd|todo|changeme)\b/iu, `${label} contains a placeholder`);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) assertNoPlaceholder(entry, label);
    return;
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) assertNoPlaceholder(entry, label);
  }
}

function parseTimestamp(value, label) {
  assertText(value, label);
  const timestamp = new Date(value);
  assert.ok(Number.isFinite(timestamp.getTime()), `${label} must be RFC3339`);
  return timestamp;
}

function assertContained(root, candidate, label) {
  const relation = path.relative(root, candidate);
  assert.ok(
    relation !== '' && !relation.startsWith('..') && !path.isAbsolute(relation),
    `${label} must be below approved storage root`,
  );
}

function sha256Text(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
