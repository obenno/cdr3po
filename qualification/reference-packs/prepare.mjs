#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs, { constants as fsConstants } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { descriptorPath, openDirectoryPath, renameExclusive, sameFile } from '../controlled-files.mjs';

const GZIP_EXECUTABLE = '/usr/bin/gzip';
const MAX_CONTRACT_BYTES = 16 * 1024 * 1024;
const MAX_PACK_BYTES = 128 * 1024 * 1024;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new Error(`${label} contains invalid UTF-8`);
  }
}

try {
  const args = parseArguments(process.argv.slice(2));
  await prepare(args);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function prepare({ contractPath, inputs, outputPath }) {
  const contractBytes = await readBoundedRegularFile(contractPath, MAX_CONTRACT_BYTES, 'ingestion contract');
  const contract = JSON.parse(decodeUtf8(contractBytes, 'ingestion contract'));
  if (inputs.size > 0) {
    const declaredIds = new Set();
    for (const pack of contract.packs ?? []) declaredIds.add(pack.id);
    for (const id of inputs.keys()) assert.ok(declaredIds.has(id), `unknown controlled input for ${id}`);
  }
  assert.equal(contract.schema, 'cdr3po.reference-ingestion-contract/1', 'unsupported ingestion contract');
  assert.ok(Array.isArray(contract.packs) && contract.packs.length > 0, 'ingestion contract has no packs');
  for (const pack of contract.packs) assertSafeRelativePath(pack.output, 'pack output');
  validateOutputLayout(contract.packs, outputPath);
  await requireControlledMutationPath(outputPath, 'output');
  await assertDisjointPaths(outputPath, contractPath, 'output must not overlap ingestion contract');
  for (const [id, inputPath] of inputs) {
    await assertDisjointPaths(outputPath, inputPath, `output must not overlap ${id} input`);
  }
  let outputExisted = false;
  let outputIdentity;
  try {
    const metadata = await lstat(outputPath, { bigint: true });
    assert.ok(!metadata.isSymbolicLink(), 'output must not contain symbolic links');
    assert.ok(metadata.isDirectory(), `output is not a directory: ${outputPath}`);
    assert.equal((await readdir(outputPath)).length, 0, `output directory must be empty: ${outputPath}`);
    outputExisted = true;
    outputIdentity = metadata;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const outputParentPath = dirname(outputPath);
  const parentFd = openDirectoryPath(outputParentPath, { create: true });
  let staging;
  try {
    const anchoredParent = descriptorPath(parentFd);
    assert.equal(fs.readlinkSync(anchoredParent), outputParentPath, 'output parent identity changed');
    staging = await mkdtemp(resolve(outputParentPath, `.${basename(outputPath)}.staging-`));
    try {
      await chmod(staging, 0o700);
      validateOutputLayout(contract.packs, staging);
      await requireControlledMutationPath(staging, 'temporary staging');
      await assertDisjointPaths(staging, outputPath, 'temporary staging must not overlap output');
      await assertDisjointPaths(staging, contractPath, 'temporary staging must not overlap ingestion contract');
      for (const [id, inputPath] of inputs) {
        await assertDisjointPaths(staging, inputPath, `temporary staging must not overlap ${id} input`);
      }
      const receipts = [];
      for (const pack of contract.packs) {
        const inputPath = inputs.get(pack.id);
        assert.ok(inputPath, `missing controlled input for ${pack.id}`);
        if (contract.controlledOnly) {
          await requireControlledPath(inputPath, `${pack.id} input`);
          await assertNoSymlinkComponents(await realpath('/data/tmp/opencode'), resolve(inputPath), `${pack.id} input`);
        }
        const raw = await readBoundedRegularFile(inputPath, MAX_PACK_BYTES, `${pack.id} input`);
        verifyRaw(pack, raw);
        const compressedPath = resolve(staging, pack.output);
        await mkdir(dirname(compressedPath), { recursive: true, mode: 0o700 });
        const gzip = spawnSync(GZIP_EXECUTABLE, ['-n', '-9', '-c'], {
          encoding: null,
          env: { LC_ALL: 'C', TZ: 'UTC' },
          input: raw,
          maxBuffer: pack.raw.bytes + pack.compressed.bytes + 1024 * 1024,
        });
        assert.ok(!gzip.error, `${pack.id} gzip failed: ${gzip.error?.message}`);
        assert.ok(!gzip.signal, `${pack.id} gzip terminated by signal ${gzip.signal}`);
        assert.equal(gzip.status, 0, `${pack.id} gzip exited ${gzip.status}`);
        assert.equal(Buffer.from(gzip.stderr ?? []).length, 0, `${pack.id} gzip emitted stderr`);
        await writeFile(compressedPath, Buffer.from(gzip.stdout ?? []), { flag: 'wx', mode: 0o600 });
        await fsyncRegularFile(compressedPath, `${pack.id} compressed output`);
        const compressed = await readBoundedRegularFile(compressedPath, MAX_PACK_BYTES, `${pack.id} compressed output`);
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

      const receiptPath = resolve(staging, 'ingestion-receipt.json');
      await writeFile(
        receiptPath,
        `${JSON.stringify({
          schema: 'cdr3po.reference-ingestion-receipt/1',
          command: 'gzip -n -9',
          packs: receipts,
        }, null, 2)}\n`,
        { flag: 'wx', mode: 0o600 },
      );
      await fsyncRegularFile(receiptPath, 'ingestion receipt');
      await fsyncDirectory(staging);

      assert.equal(fs.readlinkSync(anchoredParent), outputParentPath, 'output parent identity changed');
      const stagingName = basename(staging);
      const outputName = basename(outputPath);
      if (outputExisted) {
        const anchoredOutput = `${anchoredParent}/${outputName}`;
        const current = fs.lstatSync(anchoredOutput, { bigint: true });
        assert.ok(
          !current.isSymbolicLink() && current.isDirectory() && sameFile(outputIdentity, current),
          `output is not the verified empty directory: ${outputPath}`,
        );
        await rename(`${anchoredParent}/${stagingName}`, anchoredOutput);
      } else {
        renameExclusive(parentFd, stagingName, outputName);
      }
      fs.fsyncSync(parentFd);
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  } finally {
    try {
      fs.closeSync(parentFd);
    } catch {}
  }
}

async function readBoundedRegularFile(filePath, maxBytes, label) {
  let handle;
  try {
    handle = await open(
      filePath,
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

async function fsyncRegularFile(filePath, label) {
  let handle;
  try {
    handle = await open(
      filePath,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
    const metadata = await handle.stat();
    assert.ok(metadata.isFile(), `${label} must be a regular file`);
    await handle.sync();
  } finally {
    await handle?.close();
  }
}

async function fsyncDirectory(dirPath) {
  let handle;
  try {
    handle = await open(
      dirPath,
      fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
    );
    await handle.sync();
  } finally {
    await handle?.close();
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

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function requireControlledPath(path, label) {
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
}

async function requireControlledMutationPath(path, label) {
  await requireControlledPath(path, label);
  await assertNoSymlinkComponents(await realpath('/data/tmp/opencode'), resolve(path), label);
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
    relation !== '' && isOutsidePath(relation) && isOutsidePath(reverse),
    message,
  );
}

function validateOutputLayout(packs, staging) {
  const outputs = packs.map((pack) => ({ id: pack.id, path: resolve(staging, pack.output) }));
  const receipt = resolve(staging, 'ingestion-receipt.json');
  for (const output of outputs) {
    assertDisjointIdentityPair(
      output.path,
      receipt,
      `${output.id} output must not overlap ingestion receipt`,
    );
  }
  for (let first = 0; first < outputs.length; first += 1) {
    for (let second = first + 1; second < outputs.length; second += 1) {
      assertDisjointIdentityPair(
        outputs[first].path,
        outputs[second].path,
        `${outputs[first].id} output must not overlap ${outputs[second].id} output`,
      );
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

function assertSafeRelativePath(path, label) {
  assert.equal(typeof path, 'string', `${label} must be a safe relative path`);
  const normalized = path.replaceAll('\\', '/');
  assert.ok(!isAbsolute(path), `${label} must be a safe relative path`);
  assert.ok(
    normalized.length > 0 &&
      !normalized.startsWith('/') &&
      normalized.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
    `${label} must be a safe relative path`,
  );
}
