#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs, { constants } from 'node:fs';
import { link, lstat, open, readlink, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { descriptorPath, openDirectoryPath } from '../controlled-files.mjs';

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sourcePath = resolve(root, 'references/manifest.json');

try {
  const output = parseArguments(process.argv.slice(2));
  await requireControlledMutationPath(output, 'manifest output');
  let outputExists = false;
  try {
    await lstat(output);
    outputExists = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  assert.ok(!outputExists, `manifest output must not already exist: ${output}`);
  const sourceBytes = await readBoundedRegularFile(sourcePath, MAX_MANIFEST_BYTES, 'reference manifest');
  const source = JSON.parse(UTF8_DECODER.decode(sourceBytes));
  validate(source);
  const parent = dirname(output);
  const parentFd = openDirectoryPath(parent, { create: true });
  try {
    const anchoredParent = descriptorPath(parentFd);
    assert.equal(fs.readlinkSync(anchoredParent), parent, 'manifest output parent identity changed');
    const tempName = `.${basename(output)}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
    const tempPath = `${anchoredParent}/${tempName}`;
    const anchoredOutput = `${anchoredParent}/${basename(output)}`;
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
    const handle = await open(tempPath, flags, 0o600);
    try {
      try {
        await handle.writeFile(`${canonicalJson(source)}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      assert.equal(fs.readlinkSync(anchoredParent), parent, 'manifest output parent identity changed');
      await link(tempPath, anchoredOutput);
      fs.fsyncSync(parentFd);
    } finally {
      await unlink(tempPath).catch(() => {});
    }
  } finally {
    try {
      fs.closeSync(parentFd);
    } catch {}
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function readBoundedRegularFile(filePath, maxBytes, label) {
  let handle;
  try {
    handle = await open(
      filePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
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

function validate(manifest) {
  assert.equal(manifest.schema, 'cdr3po.reference-manifest/1');
  assert.equal(manifest.package?.name, '@obenno/cdr3po');
  assert.ok(
    typeof manifest.packageVersion === 'string' && manifest.packageVersion.length > 0,
    'manifest packageVersion must be a nonempty string',
  );
  assert.equal(manifest.package.version, manifest.packageVersion);
  assert.equal(
    manifest.publication.status,
    'PUBLICATION_BLOCKED_PENDING_QUALIFICATION',
  );
  assert.equal(manifest.publication.researchOnly, true);
  assert.deepEqual(manifest.notices, ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md']);
  assert.deepEqual(manifest.packs.map(({ id }) => id), ['human-bcr@1', 'mouse-bcr@1']);
  for (const pack of manifest.packs) {
    assert.equal(pack.rightsDecision, 'APPROVED_FOR_PUBLIC_NPM');
    assert.equal(pack.researchOnly, true);
    assert.deepEqual(pack.rightsEvidenceIds, ['trust4-npm-rights-review-2026-12-03']);
    assert.deepEqual(pack.notices, manifest.notices);
  }
}

function canonicalJson(value) {
  return JSON.stringify(sortKeys(value), null, 2);
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

function parseArguments(argv) {
  assert.deepEqual(argv.slice(0, 1), ['--output'], 'usage: write-manifest.mjs --output PATH');
  assert.equal(argv.length, 2, 'usage: write-manifest.mjs --output PATH');
  return resolve(argv[1]);
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function requireControlledMutationPath(path, label) {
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
  await assertNoSymlinkComponents(approvedRoot, lexical, label);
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
