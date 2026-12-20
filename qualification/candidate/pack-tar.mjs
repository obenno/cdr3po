import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { decodeUtf8 } from './subprocess.mjs';

const BLOCK_BYTES = 512;
const POSIX_USTAR_MAGIC_VERSION = Buffer.from('ustar\u000000', 'ascii');
const GNU_USTAR_MAGIC_VERSION = Buffer.from('ustar  \u0000', 'ascii');
export const MAX_CANDIDATE_TAR_BYTES = 64 * 1024 * 1024;

// Seal and distribution use the same framing and path rules; they compare
// the returned files to their own receipts and preserve their own evidence.
export function readCandidateTarArchive(candidateBytes, { allowedPaths } = {}) {
  let tar;
  try {
    tar = gunzipSync(candidateBytes, { maxOutputLength: MAX_CANDIDATE_TAR_BYTES });
  } catch {
    throw new Error('candidate gzip could not be decoded');
  }
  assert.equal(tar.length % BLOCK_BYTES, 0, 'candidate tarball has trailing data or invalid block alignment');
  const files = new Map();
  const directories = new Set();
  const explicitDirectories = new Set();
  let offset = 0;
  while (offset + BLOCK_BYTES <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK_BYTES);
    if (header.every((byte) => byte === 0)) {
      assert.ok(tar.subarray(offset).every((byte) => byte === 0), 'candidate tarball has trailing data');
      assert.ok(tar.length - offset >= 2 * BLOCK_BYTES, 'candidate tarball end marker is incomplete');
      if (allowedPaths !== undefined) {
        assertAllowedExplicitDirectories(explicitDirectories, allowedPaths);
      }
      // Each file's bytes are a view of just its validated payload in tar.
      return Object.freeze({ files, explicitDirectories, tar });
    }
    verifyHeaderChecksum(header);
    const magicVersion = header.subarray(257, 265);
    const isPosixUstar = magicVersion.equals(POSIX_USTAR_MAGIC_VERSION);
    const isGnuUstar = magicVersion.equals(GNU_USTAR_MAGIC_VERSION);
    assert.ok(isPosixUstar || isGnuUstar, 'candidate tarball header has unsupported tar magic');
    const name = tarString(header, 0, 100);
    const prefix = isPosixUstar ? tarString(header, 345, 155) : '';
    const archivePath = prefix ? `${prefix}/${name}` : name;
    const size = tarNumber(header, 124, 12, 'size', { required: true });
    const mode = tarNumber(header, 100, 8, 'mode', { required: true });
    assertValidEntryMode(mode, archivePath);
    const type = header[156] || 48;
    const dataStart = offset + BLOCK_BYTES;
    const next = dataStart + Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
    assert.ok(next <= tar.length, `candidate archive entry is truncated: ${archivePath}`);
    assert.ok(
      isZeroBlock(tar.subarray(dataStart + size, next)),
      `candidate archive entry has non-zero block padding: ${archivePath}`,
    );
    const isBarePackageDir = type === 53 && archivePath === 'package';
    assert.ok(
      isBarePackageDir || archivePath.startsWith('package/'),
      `candidate archive path is outside package/: ${archivePath}`,
    );
    const rawRelative = isBarePackageDir ? '' : archivePath.slice('package/'.length);
    if (type === 48) {
      assert.ok(!rawRelative.endsWith('/'), `candidate archive regular file path ends with slash: ${archivePath}`);
      assertSafeRelative(rawRelative, archivePath);
      assert.ok(!files.has(rawRelative), `candidate archive path is duplicated: ${rawRelative}`);
      assert.ok(!directories.has(rawRelative), `candidate archive file collides with directory: ${rawRelative}`);
      for (const ancestor of ancestorDirectories(rawRelative)) {
        assert.ok(!files.has(ancestor), `candidate archive path collides with file: ${rawRelative}`);
        directories.add(ancestor);
      }
      files.set(rawRelative, { bytes: tar.subarray(dataStart, dataStart + size), mode });
    } else if (type === 53) {
      assert.equal(size, 0, `candidate archive directory entry must be empty: ${archivePath}`);
      const relative = rawRelative === ''
        ? ''
        : (rawRelative.endsWith('/') ? rawRelative.slice(0, -1) : rawRelative);
      assert.ok(
        !explicitDirectories.has(relative),
        `candidate archive directory is duplicated: ${relative || 'package'}`,
      );
      if (relative !== '') {
        assertSafeRelative(relative, archivePath);
        assert.ok(!files.has(relative), `candidate archive directory collides with file: ${relative}`);
        for (const ancestor of ancestorDirectories(relative)) {
          assert.ok(!files.has(ancestor), `candidate archive path collides with file: ${relative}`);
          directories.add(ancestor);
        }
        directories.add(relative);
      }
      explicitDirectories.add(relative);
    } else {
      assert.fail(`candidate archive entry type is unsupported: ${archivePath}`);
    }
    offset = next;
  }
  throw new Error('candidate tarball end marker is missing');
}

export function readCandidateTarFiles(candidateBytes, options) {
  return readCandidateTarArchive(candidateBytes, options).files;
}

function assertValidEntryMode(mode, archivePath) {
  assert.ok(
    Number.isSafeInteger(mode) &&
      (mode & ~0o777) === 0 &&
      (mode & 0o002) === 0 &&
      (mode & 0o400) !== 0,
    `candidate archive entry has unsafe or invalid mode: ${archivePath}`,
  );
}

function assertAllowedExplicitDirectories(explicitDirectories, allowedPaths) {
  const allowedAncestors = new Set(['']);
  for (const relative of allowedPaths) {
    for (const ancestor of ancestorDirectories(relative)) {
      allowedAncestors.add(ancestor);
    }
  }
  for (const directory of explicitDirectories) {
    assert.ok(
      allowedAncestors.has(directory),
      `candidate archive contains unexpected directory: ${directory || 'package'}`,
    );
  }
}

function isZeroBlock(bytes) {
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0) return false;
  }
  return true;
}

function assertSafeRelative(relative, archivePath) {
  assert.ok(
    relative.length > 0 &&
      !relative.includes('\\') &&
      relative.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    `candidate archive path is unsafe: ${archivePath}`,
  );
}

function ancestorDirectories(relative) {
  const parts = relative.split('/');
  const ancestors = [];
  for (let index = 1; index < parts.length; index += 1) {
    ancestors.push(parts.slice(0, index).join('/'));
  }
  return ancestors;
}

function verifyHeaderChecksum(header) {
  const expected = tarNumber(header, 148, 8, 'checksum', { required: true });
  let actual = 8 * 0x20;
  for (let index = 0; index < 148; index += 1) actual += header[index];
  for (let index = 156; index < BLOCK_BYTES; index += 1) actual += header[index];
  assert.equal(actual, expected, 'candidate tarball header checksum mismatch');
}

function tarString(header, start, length) {
  const bytes = header.subarray(start, start + length);
  const zero = bytes.indexOf(0);
  return decodeUtf8(bytes.subarray(0, zero === -1 ? bytes.length : zero), 'candidate archive header');
}

function tarNumber(header, start, length, label, { required = false } = {}) {
  const raw = tarString(header, start, length).replace(/^ +| +$/gu, '');
  if (required) assert.ok(raw.length > 0, `candidate tarball has an empty ${label} field`);
  assert.match(raw, /^[0-7]*$/u, `candidate tarball has an invalid ${label} field`);
  return raw === '' ? 0 : Number.parseInt(raw, 8);
}
