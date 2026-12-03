import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { decodeUtf8 } from './subprocess.mjs';

const BLOCK_BYTES = 512;
export const MAX_CANDIDATE_TAR_BYTES = 64 * 1024 * 1024;

// Seal and distribution use the same framing and path rules; they compare
// the returned files to their own receipts and preserve their own evidence.
export function readCandidateTarFiles(candidateBytes) {
  let tar;
  try {
    tar = gunzipSync(candidateBytes, { maxOutputLength: MAX_CANDIDATE_TAR_BYTES });
  } catch {
    throw new Error('candidate gzip could not be decoded');
  }
  const files = new Map();
  let offset = 0;
  while (offset + BLOCK_BYTES <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK_BYTES);
    if (header.every((byte) => byte === 0)) {
      assert.ok(tar.subarray(offset).every((byte) => byte === 0), 'candidate tarball has trailing data');
      return files;
    }
    const name = tarString(header, 0, 100);
    const prefix = tarString(header, 345, 155);
    const archivePath = prefix ? `${prefix}/${name}` : name;
    const size = tarNumber(header, 124, 12, 'size');
    const mode = tarNumber(header, 100, 8, 'mode');
    const type = header[156] || 48;
    const dataStart = offset + BLOCK_BYTES;
    const next = dataStart + Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
    assert.ok(next <= tar.length, `candidate archive entry is truncated: ${archivePath}`);
    assert.ok(archivePath.startsWith('package/'), `candidate archive path is outside package/: ${archivePath}`);
    const relative = archivePath.slice('package/'.length).replace(/\/$/u, '');
    assert.ok(relative.length && !relative.includes('\\') &&
      relative.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    `candidate archive path is unsafe: ${archivePath}`);
    if (type === 48) {
      assert.ok(!files.has(relative), `candidate archive path is duplicated: ${relative}`);
      files.set(relative, { bytes: tar.subarray(dataStart, dataStart + size), mode });
    } else {
      assert.equal(type, 53, `candidate archive entry type is unsupported: ${archivePath}`);
    }
    offset = next;
  }
  throw new Error('candidate tarball end marker is missing');
}

function tarString(header, start, length) {
  const bytes = header.subarray(start, start + length);
  const zero = bytes.indexOf(0);
  return decodeUtf8(bytes.subarray(0, zero === -1 ? bytes.length : zero), 'candidate archive header');
}

function tarNumber(header, start, length, label) {
  const raw = tarString(header, start, length).trim();
  assert.match(raw, /^[0-7]*$/u, `candidate tarball has an invalid ${label} field`);
  return raw === '' ? 0 : Number.parseInt(raw, 8);
}
