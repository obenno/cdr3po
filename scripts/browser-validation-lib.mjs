import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants as fsConstants, createReadStream } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

export const CONTROLLED_ROOT = '/data/tmp/opencode';
export const BROWSER_SDK_PACKAGE = '@axonflux/cdr3po-wasm';
const MAX_CANDIDATE_BYTES = 64 * 1024 * 1024;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function decodeUtf8(bytes, label) {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    throw new Error(`${label} contains invalid UTF-8`);
  }
}

export async function readBrowserJson(path, label) {
  return parseBrowserJson(
    decodeUtf8(await readBoundedRegularFile(path, MAX_JSON_BYTES, label), label),
    label,
  );
}

function parseBrowserJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} must be valid JSON`);
  }
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function verifyCandidateBinding({ candidatePath, receiptPath, contract }) {
  assert.equal(contract?.schema, 'cdr3po.browser-candidate-contract/1', 'invalid browser contract');
  if (contract.toolchain !== undefined) {
    assert.deepEqual(
      Object.keys(contract.toolchain).sort(),
      ['chromePath', 'chromeVersion', 'playwright'].sort(),
      'browser toolchain contract keys drift',
    );
    assert.ok(isAbsolute(contract.toolchain.chromePath), 'browser Chrome path must be absolute');
    assert.match(contract.toolchain.chromeVersion, /^Google Chrome \d/u, 'browser Chrome version is invalid');
    assert.match(contract.toolchain.playwright, /^\d+\.\d+\.\d+$/u, 'browser Playwright version is invalid');
  }
  assert.notEqual(
    contract.status,
    'SUPERSEDED_HISTORICAL_CANDIDATE_DO_NOT_USE_FOR_TICKET_19',
    'browser candidate contract is superseded historical evidence',
  );
  const candidate = resolve(candidatePath);
  const receiptFile = resolve(receiptPath);
  await requireControlledReadPath(candidate, 'candidate');
  await requireControlledReadPath(receiptFile, 'qualification receipt');

  const [candidateIdentity, receiptBytes] = await Promise.all([
    candidateHashes(candidate),
    readBoundedRegularFile(receiptFile, MAX_JSON_BYTES, 'qualification receipt'),
  ]);
  const { sha256: candidateSha256, integrity: candidateIntegrity } = candidateIdentity;
  const receiptSha256 = createHash('sha256').update(receiptBytes).digest('hex');
  assert.equal(candidateSha256, contract.candidate.sha256, 'candidate SHA-256 mismatch');
  assert.equal(candidateIdentity.bytes, contract.candidate.bytes, 'candidate byte length mismatch');
  assert.equal(candidateIntegrity, contract.candidate.integrity, 'candidate npm integrity mismatch');
  assert.equal(basename(candidate), contract.candidate.filename, 'candidate filename mismatch');
  assert.equal(receiptSha256, contract.receipt.sha256, 'qualification receipt SHA-256 mismatch');

  const receipt = parseBrowserJson(decodeUtf8(receiptBytes, 'candidate receipt'), 'candidate receipt');
  assert.equal(receipt.schema, contract.receipt.schema, 'qualification receipt schema mismatch');
  assert.equal(receipt.status, contract.receipt.status, 'qualification receipt status mismatch');
  assert.equal(receipt.artifact?.filename, contract.candidate.filename, 'receipt candidate filename mismatch');
  assert.equal(receipt.artifact?.package, contract.candidate.package, 'receipt package name mismatch');
  assert.equal(contract.candidate.package, BROWSER_SDK_PACKAGE, 'browser candidate package name mismatch');
  assert.equal(receipt.artifact?.version, contract.candidate.version, 'receipt package version mismatch');
  assert.equal(receipt.artifact?.size, contract.candidate.bytes, 'receipt candidate byte length mismatch');
  assert.equal(receipt.artifact?.sha256, contract.candidate.sha256, 'receipt candidate SHA-256 mismatch');
  assert.equal(receipt.artifact?.integrity, contract.candidate.integrity, 'receipt candidate integrity mismatch');
  assert.deepEqual(receipt.source, contract.source, 'receipt source binding mismatch');
  assert.deepEqual(receipt.policy, contract.policy, 'receipt policy binding mismatch');

  assert.ok(
    typeof receipt.artifact?.path === 'string' && isAbsolute(receipt.artifact.path),
    'receipt artifact path must be absolute',
  );
  const boundArtifact = await canonicalCandidate(receipt.artifact.path);
  const actualCandidate = await canonicalCandidate(candidate);
  assert.equal(boundArtifact, actualCandidate, 'receipt artifact path does not bind the candidate');

  return Object.freeze({
    candidatePath: candidate,
    candidateSha256,
    receiptPath: receiptFile,
    receiptSha256,
    receipt: Object.freeze(receipt),
  });
}

async function candidateHashes(path) {
  let handle;
  try {
    handle = await open(
      path,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
    const metadata = await handle.stat();
    assert.ok(metadata.isFile(), 'candidate must be a regular file');
    assert.ok(metadata.size <= MAX_CANDIDATE_BYTES, 'candidate exceeds maximum byte limit');
    const sha256 = createHash('sha256');
    const sha512 = createHash('sha512');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytes = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      bytes += bytesRead;
      assert.ok(bytes <= MAX_CANDIDATE_BYTES, 'candidate exceeds maximum byte limit');
      const chunk = buffer.subarray(0, bytesRead);
      sha256.update(chunk);
      sha512.update(chunk);
    }
    return { bytes, sha256: sha256.digest('hex'), integrity: `sha512-${sha512.digest('base64')}` };
  } finally {
    await handle?.close();
  }
}

async function readBoundedRegularFile(path, maxBytes, label) {
  let handle;
  try {
    handle = await open(
      path,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
    const metadata = await handle.stat();
    assert.ok(metadata.isFile(), `${label} must be a regular file`);
    assert.ok(metadata.size <= maxBytes, `${label} exceeds maximum byte limit`);
    const chunks = [];
    let total = 0;
    const buffer = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      assert.ok(total <= maxBytes, `${label} exceeds maximum byte limit`);
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle?.close();
  }
}

export async function requireControlledReadPath(path, label) {
  const root = await realpath(CONTROLLED_ROOT);
  const lexical = resolve(path);
  const canonical = await canonicalCandidate(path);
  for (const candidate of [lexical, canonical]) assertContained(root, candidate, label);
}

export async function requireControlledMutationPath(path, label) {
  await requireControlledReadPath(path, label);
  await assertNoSymlinkComponents(await realpath(CONTROLLED_ROOT), resolve(path), label);
}

export async function assertDisjointPaths(first, second, message) {
  const [resolvedFirst, resolvedSecond] = await Promise.all([
    canonicalCandidate(first),
    canonicalCandidate(second),
  ]);
  for (const firstIdentity of new Set([resolve(first), resolvedFirst])) {
    for (const secondIdentity of new Set([resolve(second), resolvedSecond])) {
      const relation = relative(firstIdentity, secondIdentity);
      const reverse = relative(secondIdentity, firstIdentity);
      assert.ok(isOutsidePath(relation) && isOutsidePath(reverse), message);
    }
  }
}

export async function assertNoSymlinkComponents(base, path, label) {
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

export async function canonicalCandidate(path) {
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

function assertContained(root, path, label) {
  const relation = relative(root, path);
  assert.ok(relation !== '' && !isOutsidePath(relation), `${label} must be below ${root}`);
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}
