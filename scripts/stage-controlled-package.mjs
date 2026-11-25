#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';

try {
  const options = parseArguments(process.argv.slice(2));
  await stageControlledPackage(options);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function stageControlledPackage({ sourceRoot, assetsRoot, contractPath, outputPath, receiptPath }) {
  await requireDirectory(sourceRoot, 'source root');
  await requireDirectory(assetsRoot, 'controlled assets root');
  await requireControlledPath(assetsRoot, 'controlled assets root');
  await requireControlledPath(outputPath, 'staged package output');
  await requireControlledPath(receiptPath, 'staging receipt');
  assertDisjointPaths(outputPath, sourceRoot, 'staged package output must not overlap source root');
  assertDisjointPaths(outputPath, assetsRoot, 'staged package output must not overlap controlled assets root');
  assertNotWithin(receiptPath, outputPath, 'staging receipt must remain outside staged package output');
  const contract = JSON.parse(await readFile(contractPath, 'utf8'));
  validateContract(contract);
  const controlledPaths = new Set(contract.controlledPaths ?? []);
  const stagingPaths = contract.stagingPaths ?? [];
  const copiedPaths = [...contract.paths, ...stagingPaths];
  const staging = resolve(dirname(outputPath), `.${basename(outputPath)}.staging-${process.pid}`);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true, mode: 0o700 });

  try {
    const files = [];
    for (const path of copiedPaths) {
      assertSafeRelativePath(path);
      const sourceBase = controlledPaths.has(path) ? assetsRoot : sourceRoot;
      const source = resolve(sourceBase, path);
      await requireContainedFile(sourceBase, source, path);
      const destination = resolve(staging, path);
      const bytes = await readFile(source);
      const expected = contract.sha256?.[path];
      if (expected !== undefined) {
        assert.equal(sha256(bytes), expected, `${path} SHA-256 mismatch`);
      }
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await copyFile(source, destination);
      files.push({ path, bytes: bytes.length, sha256: sha256(bytes) });
    }
    await verifyPackageMetadata(staging, contract.package);
    await rm(outputPath, { recursive: true, force: true });
    await rename(staging, outputPath);
    await mkdir(dirname(receiptPath), { recursive: true, mode: 0o700 });
    await writeFile(
      receiptPath,
      `${canonicalJson({
        schema: 'cdr3po.controlled-package-stage/1',
        package: contract.package,
        paths: contract.paths,
        stagingPaths,
        files,
      })}\n`,
      { mode: 0o600 },
    );
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function verifyPackageMetadata(packageRoot, expected) {
  const actual = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8'));
  assert.equal(actual.name, expected.name, 'package name mismatch');
  assert.equal(actual.version, expected.version, 'package version mismatch');
  assert.equal(actual.license, expected.license, 'package license mismatch');
  if ('researchOnly' in expected) assert.equal(actual.cdr3po?.researchOnly, expected.researchOnly);
  if ('useLimitation' in expected) assert.equal(actual.cdr3po?.useLimitation, expected.useLimitation);
  if ('publicationStatus' in expected) {
    assert.equal(actual.cdr3po?.publicationStatus, expected.publicationStatus);
  }
}

function validateContract(contract) {
  assert.equal(contract.schema, 'cdr3po.package-inventory/1');
  assert.ok(Array.isArray(contract.paths) && contract.paths.length > 0);
  assert.equal(new Set(contract.paths).size, contract.paths.length, 'inventory paths must be unique');
  for (const path of contract.paths) assertSafeRelativePath(path);
  assert.ok(Array.isArray(contract.stagingPaths ?? []), 'stagingPaths must be an array');
  assert.equal(
    new Set(contract.stagingPaths ?? []).size,
    (contract.stagingPaths ?? []).length,
    'staging paths must be unique',
  );
  for (const path of contract.stagingPaths ?? []) {
    assertSafeRelativePath(path);
    assert.ok(!contract.paths.includes(path), `staging path must not be packed: ${path}`);
    assert.ok(!(contract.controlledPaths ?? []).includes(path), `controlled path cannot be staging-only: ${path}`);
    assert.ok(contract.sha256?.[path], `staging path has no approved SHA-256: ${path}`);
  }
  assert.ok(Array.isArray(contract.controlledPaths), 'controlledPaths must be an array');
  assert.equal(
    new Set(contract.controlledPaths).size,
    contract.controlledPaths.length,
    'controlled paths must be unique',
  );
  for (const path of contract.controlledPaths) {
    assert.ok(contract.paths.includes(path), `controlled path is absent from inventory: ${path}`);
    assert.ok(contract.sha256?.[path], `controlled path has no approved SHA-256: ${path}`);
  }
  if (contract.requireAllDigests === true) {
    for (const path of [...contract.paths, ...(contract.stagingPaths ?? [])]) {
      assert.ok(contract.sha256?.[path], `inventory path has no approved SHA-256: ${path}`);
    }
  }
}

function assertSafeRelativePath(path) {
  assert.ok(typeof path === 'string' && path.length > 0, 'inventory path is required');
  const parts = path.split('/');
  assert.ok(
    !isAbsolute(path) &&
      path !== '.' &&
      !path.startsWith('/') &&
      !path.includes('\\') &&
      parts.every((part) => part.length > 0 && part !== '.' && part !== '..'),
    `unsafe inventory path: ${path}`,
  );
}

async function requireDirectory(path, label) {
  const metadata = await stat(path);
  assert.ok(metadata.isDirectory(), `${label} must be a directory`);
}

async function requireContainedFile(root, path, inventoryPath) {
  const canonicalRoot = await realpath(root);
  const canonicalPath = await realpath(path);
  const relation = relative(canonicalRoot, canonicalPath);
  assert.ok(
    relation !== '' && !relation.startsWith('..') && !isAbsolute(relation),
    `${inventoryPath} escapes source root`,
  );
  const metadata = await stat(canonicalPath);
  assert.ok(metadata.isFile(), `${inventoryPath} must be a regular file`);
}

async function requireControlledPath(path, label) {
  const approvedRoot = await realpath('/data/tmp/opencode');
  const candidate = resolve(path);
  const existingAncestor = await nearestExistingAncestor(candidate);
  const canonical = resolve(await realpath(existingAncestor), relative(existingAncestor, candidate));
  const relation = relative(approvedRoot, canonical);
  assert.ok(
    relation !== '' && !relation.startsWith('..') && !isAbsolute(relation),
    `${label} must be under ${approvedRoot}`,
  );
}

async function nearestExistingAncestor(path) {
  let current = path;
  for (;;) {
    try {
      await stat(current);
      return current;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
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
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    const value = requiredValue(argv, ++index, option);
    if (option === '--source-root') options.sourceRoot = resolve(value);
    else if (option === '--assets-root') options.assetsRoot = resolve(value);
    else if (option === '--contract') options.contractPath = resolve(value);
    else if (option === '--output') options.outputPath = resolve(value);
    else if (option === '--receipt') options.receiptPath = resolve(value);
    else throw new Error(`unknown argument: ${option}`);
  }
  for (const key of ['sourceRoot', 'assetsRoot', 'contractPath', 'outputPath', 'receiptPath']) {
    assert.ok(options[key], `missing required option for ${key}`);
  }
  return options;
}

function requiredValue(argv, index, option) {
  const value = argv[index];
  assert.ok(value && !value.startsWith('--'), `${option} requires a value`);
  return value;
}

function assertDisjointPaths(first, second, message) {
  const relation = relative(resolve(first), resolve(second));
  const reverse = relative(resolve(second), resolve(first));
  assert.ok(
    relation !== '' &&
      !(!relation.startsWith('..') && !isAbsolute(relation)) &&
      !(!reverse.startsWith('..') && !isAbsolute(reverse)),
    message,
  );
}

function assertNotWithin(path, parent, message) {
  const relation = relative(resolve(parent), resolve(path));
  assert.ok(relation !== '' && (relation.startsWith('..') || isAbsolute(relation)), message);
}
