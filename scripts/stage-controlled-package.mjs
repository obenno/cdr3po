#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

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
  await requireControlledMutationPath(outputPath, 'staged package output');
  await requireControlledMutationPath(receiptPath, 'staging receipt');
  const staging = resolve(dirname(outputPath), `.${basename(outputPath)}.staging-${process.pid}`);
  await requireControlledMutationPath(staging, 'temporary staging');
  await assertDisjointPaths(outputPath, sourceRoot, 'staged package output must not overlap source root');
  await assertDisjointPaths(outputPath, assetsRoot, 'staged package output must not overlap controlled assets root');
  await assertDisjointPaths(outputPath, contractPath, 'staged package output must not overlap inventory contract');
  await assertDisjointPaths(
    outputPath,
    receiptPath,
    'staging receipt must remain disjoint from staged package output',
  );
  await assertDisjointPaths(receiptPath, sourceRoot, 'staging receipt must not overlap source root');
  await assertDisjointPaths(receiptPath, assetsRoot, 'staging receipt must not overlap controlled assets root');
  await assertDisjointPaths(receiptPath, contractPath, 'staging receipt must not overlap inventory contract');
  await assertDisjointPaths(staging, outputPath, 'temporary staging must not overlap staged package output');
  await assertDisjointPaths(staging, sourceRoot, 'temporary staging must not overlap source root');
  await assertDisjointPaths(staging, assetsRoot, 'temporary staging must not overlap controlled assets root');
  await assertDisjointPaths(staging, contractPath, 'temporary staging must not overlap inventory contract');
  await assertDisjointPaths(staging, receiptPath, 'temporary staging must not overlap staging receipt');
  const contract = JSON.parse(await readFile(contractPath, 'utf8'));
  validateContract(contract);
  const controlledPaths = new Set(contract.controlledPaths ?? []);
  const stagingPaths = contract.stagingPaths ?? [];
  const copiedPaths = [...contract.paths, ...stagingPaths];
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
  const lexical = resolve(path);
  const canonical = await canonicalCandidate(path);
  for (const candidate of [lexical, canonical]) {
    const relation = relative(approvedRoot, candidate);
    assert.ok(
      relation !== '' && !relation.startsWith('..') && !isAbsolute(relation),
      `${label} must be under ${approvedRoot}`,
    );
  }
}

async function requireControlledMutationPath(path, label) {
  await requireControlledPath(path, label);
  await assertNoSymlinkComponents(await realpath('/data/tmp/opencode'), resolve(path), label);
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

async function assertDisjointPaths(first, second, message) {
  const [resolvedFirst, resolvedSecond] = await Promise.all([
    canonicalCandidate(first),
    canonicalCandidate(second),
  ]);
  for (const firstIdentity of new Set([resolve(first), resolvedFirst])) {
    for (const secondIdentity of new Set([resolve(second), resolvedSecond])) {
      assertDisjointIdentityPair(firstIdentity, secondIdentity, message);
    }
  }
}

function assertDisjointIdentityPair(first, second, message) {
  const relation = relative(first, second);
  const reverse = relative(second, first);
  assert.ok(
    relation !== '' &&
      !(!relation.startsWith('..') && !isAbsolute(relation)) &&
      !(!reverse.startsWith('..') && !isAbsolute(reverse)),
    message,
  );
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
