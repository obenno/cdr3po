#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';

const execFileAsync = promisify(execFile);
const args = parseArguments(process.argv.slice(2));

try {
  await prepare(args);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function prepare({ contractPath, inputs, outputPath }) {
  if (inputs.size > 0) {
    const declaredIds = new Set();
    const contractPreview = JSON.parse(await readFile(contractPath, 'utf8'));
    for (const pack of contractPreview.packs ?? []) declaredIds.add(pack.id);
    for (const id of inputs.keys()) assert.ok(declaredIds.has(id), `unknown controlled input for ${id}`);
  }
  const contract = JSON.parse(await readFile(contractPath, 'utf8'));
  assert.equal(contract.schema, 'cdr3po.reference-ingestion-contract/1', 'unsupported ingestion contract');
  assert.ok(Array.isArray(contract.packs) && contract.packs.length > 0, 'ingestion contract has no packs');
  await requireControlledPath(outputPath, 'output');
  for (const [id, inputPath] of inputs) {
    assertDisjointPaths(outputPath, inputPath, `output must not overlap ${id} input`);
  }

  const staging = resolve(dirname(outputPath), `.${basename(outputPath)}.staging-${process.pid}`);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true, mode: 0o700 });

  try {
    const receipts = [];
    for (const pack of contract.packs) {
      assertSafeRelativePath(pack.output, 'pack output');
      const inputPath = inputs.get(pack.id);
      assert.ok(inputPath, `missing controlled input for ${pack.id}`);
      if (contract.controlledOnly) await requireControlledPath(inputPath, `${pack.id} input`);
      const raw = await readFile(inputPath);
      verifyRaw(pack, raw);
      const compressedPath = resolve(staging, pack.output);
      await mkdir(dirname(compressedPath), { recursive: true, mode: 0o700 });
      await execFileAsync('gzip', ['-n', '-9', '-c', inputPath], {
        encoding: 'buffer',
        maxBuffer: pack.raw.bytes + pack.compressed.bytes + 1024 * 1024,
      }).then(({ stdout }) => writeFile(compressedPath, stdout, { mode: 0o600 }));
      const compressed = await readFile(compressedPath);
      verifyCompressed(pack, compressed, raw);
      receipts.push({
        id: pack.id,
        output: pack.output,
        raw: {
          bytes: raw.length,
          records: countFastaRecords(raw),
          sha256: sha256(raw),
        },
        compressed: {
          bytes: compressed.length,
          sha256: sha256(compressed),
        },
        decompressionExact: true,
      });
    }

    await writeFile(
      resolve(staging, 'ingestion-receipt.json'),
      `${JSON.stringify({
        schema: 'cdr3po.reference-ingestion-receipt/1',
        command: 'gzip -n -9',
        packs: receipts,
      }, null, 2)}\n`,
      { mode: 0o600 },
    );

    await rm(outputPath, { recursive: true, force: true });
    await rename(staging, outputPath);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

function verifyRaw(pack, raw) {
  assert.equal(raw.length, pack.raw.bytes, `${pack.id} raw byte length mismatch`);
  assert.equal(countFastaRecords(raw), pack.raw.records, `${pack.id} raw FASTA record count mismatch`);
  assert.equal(sha256(raw), pack.raw.sha256, `${pack.id} raw SHA-256 mismatch`);
}

function verifyCompressed(pack, compressed, raw) {
  assert.equal(compressed.length, pack.compressed.bytes, `${pack.id} gzip byte length mismatch`);
  assert.deepEqual(
    [...compressed.subarray(0, 10)],
    [0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x03],
    `${pack.id} gzip header mismatch`,
  );
  assert.equal(sha256(compressed), pack.compressed.sha256, `${pack.id} gzip SHA-256 mismatch`);
  const decoded = gunzipSync(compressed);
  assert.deepEqual(decoded, raw, `${pack.id} gzip decompression changed raw bytes`);
  verifyRaw(pack, decoded);
}

function countFastaRecords(bytes) {
  let count = bytes[0] === 0x3e ? 1 : 0;
  for (let index = 1; index < bytes.length; index += 1) {
    if (bytes[index] === 0x3e && bytes[index - 1] === 0x0a) count += 1;
  }
  return count;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function requireControlledPath(path, label) {
  const approvedRoot = await realpath('/data/tmp/opencode');
  const candidate = resolve(path);
  const existingAncestor = await nearestExistingAncestor(candidate);
  const canonical = resolve(await realpath(existingAncestor), relative(existingAncestor, candidate));
  const relation = relative(approvedRoot, canonical);
  assert.ok(relation !== '' && !relation.startsWith('..') && !isAbsolute(relation), `${label} must be under ${approvedRoot}`);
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

function parseArguments(argv) {
  let contractPath;
  let outputPath;
  const inputs = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--contract') contractPath = resolve(requiredValue(argv, ++index, argument));
    else if (argument === '--output') outputPath = resolve(requiredValue(argv, ++index, argument));
    else if (argument === '--input') {
      const value = requiredValue(argv, ++index, argument);
      const separator = value.indexOf('=');
      assert.ok(separator > 0 && separator < value.length - 1, '--input must be PACK_ID=PATH');
      const id = value.slice(0, separator);
      assert.ok(!inputs.has(id), `duplicate input for ${id}`);
      inputs.set(id, resolve(value.slice(separator + 1)));
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  assert.ok(contractPath, '--contract is required');
  assert.ok(outputPath, '--output is required');
  return { contractPath, inputs, outputPath };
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

function assertSafeRelativePath(path, label) {
  assert.equal(typeof path, 'string', `${label} must be a safe relative path`);
  const normalized = path.replaceAll('\\', '/');
  assert.ok(!isAbsolute(path), `${label} must be a safe relative path`);
  assert.ok(
    normalized !== '' &&
      normalized !== '.' &&
      normalized !== '..' &&
      !normalized.startsWith('/') &&
      !normalized.startsWith('../') &&
      !normalized.includes('/../') &&
      !normalized.endsWith('/..'),
    `${label} must be a safe relative path`,
  );
}
