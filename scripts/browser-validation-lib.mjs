import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

export const CONTROLLED_ROOT = '/data/tmp/opencode';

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

  const [candidateMetadata, receiptMetadata] = await Promise.all([stat(candidate), stat(receiptFile)]);
  assert.ok(candidateMetadata.isFile(), 'candidate must be a regular file');
  assert.ok(receiptMetadata.isFile(), 'qualification receipt must be a regular file');

  const [candidateSha256, receiptSha256, receiptText] = await Promise.all([
    sha256File(candidate),
    sha256File(receiptFile),
    readFile(receiptFile, 'utf8'),
  ]);
  assert.equal(candidateSha256, contract.candidate.sha256, 'candidate SHA-256 mismatch');
  assert.equal(candidateMetadata.size, contract.candidate.bytes, 'candidate byte length mismatch');
  assert.equal(basename(candidate), contract.candidate.filename, 'candidate filename mismatch');
  assert.equal(receiptSha256, contract.receipt.sha256, 'qualification receipt SHA-256 mismatch');

  let receipt;
  try {
    receipt = JSON.parse(receiptText);
  } catch {
    assert.fail('qualification receipt must be valid JSON');
  }
  assert.equal(receipt.schema, contract.receipt.schema, 'qualification receipt schema mismatch');
  assert.equal(receipt.status, contract.receipt.status, 'qualification receipt status mismatch');
  assert.equal(receipt.artifact?.filename, contract.candidate.filename, 'receipt candidate filename mismatch');
  assert.equal(receipt.artifact?.package, contract.candidate.package, 'receipt package name mismatch');
  assert.equal(receipt.artifact?.version, contract.candidate.version, 'receipt package version mismatch');
  assert.equal(receipt.artifact?.size, contract.candidate.bytes, 'receipt candidate byte length mismatch');
  assert.equal(receipt.artifact?.sha256, contract.candidate.sha256, 'receipt candidate SHA-256 mismatch');
  assert.equal(receipt.artifact?.integrity, contract.candidate.integrity, 'receipt candidate integrity mismatch');
  assert.deepEqual(receipt.source, contract.source, 'receipt source binding mismatch');
  assert.deepEqual(receipt.policy, contract.policy, 'receipt policy binding mismatch');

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
      assert.ok(
        relation !== '' &&
          !(!relation.startsWith('..') && !isAbsolute(relation)) &&
          !(!reverse.startsWith('..') && !isAbsolute(reverse)),
        message,
      );
    }
  }
}

export async function assertNoSymlinkComponents(base, path, label) {
  const relation = relative(base, path);
  assert.ok(relation !== '' && !relation.startsWith('..') && !isAbsolute(relation), `${label} is unsafe`);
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
  assert.ok(
    relation !== '' && !relation.startsWith('..') && !isAbsolute(relation),
    `${label} must be below ${root}`,
  );
}
