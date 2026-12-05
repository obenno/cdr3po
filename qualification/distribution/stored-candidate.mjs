import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { artifactIdentity } from './binding.mjs';
import { assertWorkspacePaths } from './storage-control.mjs';
import { readSealedPackInput } from '../candidate/sealed-pack.mjs';
import { createEvidenceStaging, descriptorPath, freezeDirectory, sameFile } from '../controlled-files.mjs';

export function storedCandidatePath(storage, candidate) {
  assert.match(candidate.sha256, /^[0-9a-f]{64}$/u, 'candidate digest is malformed');
  assert.ok(
    typeof candidate.filename === 'string' &&
      candidate.filename !== '' &&
      candidate.filename !== '.' &&
      candidate.filename !== '..' &&
      path.basename(candidate.filename) === candidate.filename,
    'candidate filename must be a single path component',
  );
  const destination = path.join(storage.root, 'candidate', candidate.sha256, candidate.filename);
  assertWorkspacePaths(storage, { 'controlled candidate destination': destination });
  return destination;
}

export function freezeStoredCandidate(storage, storageRootFd, candidate, destination) {
  const destinationRoot = path.dirname(destination);
  const candidateParent = path.dirname(destinationRoot);
  const anchoredParent = path.join(descriptorPath(storageRootFd), 'candidate');
  let createdParent = false;
  let candidateParentFd;
  let staging;

  function removeOwnedEmptyParent() {
    if (!createdParent) return;
    if (candidateParentFd === undefined) {
      try { fs.rmdirSync(anchoredParent); } catch {}
      return;
    }
    const metadata = fs.lstatSync(anchoredParent, { bigint: true, throwIfNoEntry: false });
    if (metadata && sameFile(metadata, fs.fstatSync(candidateParentFd, { bigint: true })) &&
        fs.readdirSync(descriptorPath(candidateParentFd)).length === 0) {
      fs.rmdirSync(anchoredParent);
    }
  }

  function rollback() {
    staging?.rollback();
    removeOwnedEmptyParent();
  }

  function close() {
    staging?.close();
    if (candidateParentFd !== undefined) fs.closeSync(candidateParentFd);
  }

  try {
    const expected = candidateIdentity(candidate);
    const bytes = readSealedPackInput(candidate.path, 'candidate source', { limit: expected.bytes });
    assert.deepEqual(artifactIdentity(bytes), expected, 'candidate source descriptor identity drift');
    try {
      fs.mkdirSync(anchoredParent, { mode: 0o700 });
      createdParent = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    candidateParentFd = fs.openSync(anchoredParent, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    assert.equal(fs.readlinkSync(descriptorPath(candidateParentFd)), candidateParent,
      'controlled candidate parent changed during freeze');
    staging = createEvidenceStaging(destinationRoot, { expectedParentFd: candidateParentFd });
    const fd = fs.openSync(path.join(descriptorPath(staging.fd), candidate.filename),
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    freezeDirectory(staging.fd);
    staging.promote();
    fs.fsyncSync(candidateParentFd);
    const identity = Object.freeze({ path: destination, filename: candidate.filename, ...expected });
    const verify = () => {
      staging.assertPublished();
      assert.deepEqual(fs.readdirSync(descriptorPath(staging.fd)), [candidate.filename], 'stored candidate inventory drift');
      assert.equal(fs.fstatSync(staging.fd).mode & 0o7777, 0o555, 'stored candidate directory immutable mode drift');
      const stored = readSealedPackInput(destination, 'stored candidate immutable', { limit: expected.bytes });
      assert.deepEqual(artifactIdentity(stored), expected, 'stored candidate identity drift');
      staging.assertPublished();
    };
    verify();
    return { identity, verify, rollback, close };
  } catch (error) {
    try { rollback(); } finally { close(); }
    throw error;
  }
}

function candidateIdentity({ bytes, integrity, sha1, sha256, sha512 }) {
  return { bytes, integrity, sha1, sha256, sha512 };
}
