#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sourcePath = resolve(root, 'references/manifest.json');
const output = parseArguments(process.argv.slice(2));

try {
  const source = JSON.parse(await readFile(sourcePath, 'utf8'));
  validate(source);
  await writeFile(output, `${canonicalJson(source)}\n`, { mode: 0o600 });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function validate(manifest) {
  assert.equal(manifest.schema, 'cdr3po.reference-manifest/1');
  assert.equal(manifest.package.name, '@obenno/cdr3po');
  assert.equal(manifest.package.version, manifest.packageVersion);
  assert.equal(
    manifest.publication.status,
    'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
  );
  assert.equal(manifest.publication.researchOnly, true);
  assert.deepEqual(manifest.notices, ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md']);
  assert.deepEqual(manifest.packs.map(({ id }) => id), ['human-bcr@1', 'mouse-bcr@1']);
  for (const pack of manifest.packs) {
    assert.equal(pack.rightsDecision, manifest.publication.status);
    assert.equal(pack.researchOnly, true);
    assert.deepEqual(pack.rightsEvidenceIds, []);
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
