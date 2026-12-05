#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readFile, readlink, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sourcePath = resolve(root, 'references/manifest.json');
const output = parseArguments(process.argv.slice(2));

try {
  await requireControlledMutationPath(output, 'manifest output');
  let outputExists = false;
  try {
    await lstat(output);
    outputExists = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  assert.ok(!outputExists, `manifest output must not already exist: ${output}`);
  const sourceBytes = await readFile(sourcePath);
  const source = JSON.parse(UTF8_DECODER.decode(sourceBytes));
  validate(source);
  const parent = dirname(output);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const tempPath = resolve(parent, `.${basename(output)}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  const handle = await open(tempPath, flags, 0o600);
  try {
    try {
      await handle.writeFile(`${canonicalJson(source)}\n`);
    } finally {
      await handle.close();
    }
    await link(tempPath, output);
  } finally {
    await unlink(tempPath).catch(() => {});
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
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
