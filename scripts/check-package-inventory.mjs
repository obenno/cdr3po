import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  constants as fsConstants,
  lstat,
  mkdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';

const execFileAsync = promisify(execFile);
const mkdirAsync = promisify(mkdir);
const lstatAsync = promisify(lstat);
const readlinkAsync = promisify(readlink);
const realpathAsync = promisify(realpath);
const renameAsync = promisify(rename);
const rmAsync = promisify(rm);
const statAsync = promisify(stat);
const writeFileAsync = promisify(writeFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TAR_BLOCK_BYTES = 512;
const MAX_CONTRACT_BYTES = 16 * 1024 * 1024;
const MAX_TARBALL_BYTES = 64 * 1024 * 1024;
const REQUIRED_CONTENT_PATHS = Object.freeze([
  'package.json',
  'README.md',
  'NOTICE',
  'LICENSES.md',
  'references/manifest.json',
]);
const POSIX_USTAR_MAGIC = Buffer.from('ustar\0', 'ascii');
const GNU_USTAR_MAGIC = Buffer.from('ustar ', 'ascii');
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

try {
  const options = parseArguments(process.argv.slice(2));
  const packageRoot = options.packageRoot ?? root;
  await requirePackageRoot(packageRoot);
  await preflightPaths(options, packageRoot);
  const contract = options.contractPath
    ? JSON.parse(
        decodeUtf8(
          await readBoundedRegularFile(options.contractPath, MAX_CONTRACT_BYTES, 'inventory contract'),
          'inventory contract',
        ),
      )
    : await defaultContract();
  validateContract(contract);
  await verifyPackageMetadata(packageRoot, contract);
  const report = await packReport(packageRoot);
  verifyReport(report, contract);
  const verifiedFiles = new Map();
  for (const [path, expected] of Object.entries(contract.sha256 ?? {})) {
    const bytes = await readContainedRegularFile(packageRoot, path);
    verifiedFiles.set(path, bytes);
    const actual = sha256(bytes);
    assert.equal(actual, expected, `${path} SHA-256 mismatch`);
  }
  for (const path of REQUIRED_CONTENT_PATHS) {
    if (!contract.paths.includes(path) || verifiedFiles.has(path)) continue;
    verifiedFiles.set(path, await readContainedRegularFile(packageRoot, path));
  }
  verifyRequiredContent(verifiedFiles, contract, 'package');
  if (options.tarballPath) {
    await verifyUnpackedTarball(options.tarballPath, contract);
  }
  if (options.reportPath) {
    const reportParent = dirname(options.reportPath);
    await mkdirAsync(reportParent, { recursive: true, mode: 0o700 });
    const tempReport = resolve(reportParent, `.cdr3po-report-${process.pid}-${randomUUID()}.tmp`);
    try {
      await writeFileAsync(
        tempReport,
        `${JSON.stringify({ schema: 'cdr3po.npm-pack-report/1', npm: report }, null, 2)}\n`,
        { flag: 'wx', mode: 0o600 },
      );
      await renameAsync(tempReport, options.reportPath);
    } catch (error) {
      await rmAsync(tempReport, { force: true }).catch(() => {});
      throw error;
    }
  }
  console.log(`package inventory passed: ${report.entryCount} files, ${report.unpackedSize} bytes`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function packReport(packageRoot) {
  const { stdout } = await execFileAsync(
    'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: packageRoot, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
  );
  const reports = JSON.parse(stdout);
  assert.equal(reports.length, 1, 'npm pack must report exactly one package');
  return reports[0];
}

function verifyReport(report, contract) {
  const files = report.files.map(({ path }) => path).sort();
  assert.deepEqual(files, [...contract.paths].sort(), 'packed inventory must remain exact');
  assert.equal(report.name, contract.package.name);
  assert.equal(report.version, contract.package.version);
  assert.equal(report.entryCount, contract.paths.length);
  for (const path of files) assertSafePath(path);
}

async function verifyUnpackedTarball(tarballPath, contract) {
  await assertNoSymlinkComponents(
    await realpathAsync('/data/tmp/opencode'),
    resolve(tarballPath),
    'tarball',
  );
  const tarballBytes = await readBoundedRegularFile(tarballPath, MAX_TARBALL_BYTES, 'tarball');
  const { files, explicitDirectories } = readTarArchive(tarballBytes);
  const allowedDirectories = new Set();
  for (const path of contract.paths) {
    for (const ancestor of ancestorDirectories(path)) allowedDirectories.add(ancestor);
  }
  for (const dir of explicitDirectories) {
    assert.ok(allowedDirectories.has(dir), `unexpected tarball directory: package/${dir}`);
  }
  const listed = [...files.keys()].sort();
  assert.deepEqual(listed, [...contract.paths].sort(), 'unpacked tarball inventory must remain exact');
  const packageJsonBytes = files.get('package.json');
  assert.ok(packageJsonBytes !== undefined, 'tarball is missing package.json');
  const packageJson = JSON.parse(decodeUtf8(packageJsonBytes, 'tarball package.json'));
  verifyPackageMetadataObject(packageJson, contract);
  for (const path of listed) assertSafePath(path);
  for (const path of contract.paths) {
    const expected = contract.sha256?.[path];
    if (expected === undefined) continue;
    assert.equal(sha256(files.get(path)), expected, `${path} SHA-256 mismatch`);
  }
  verifyRequiredContent(files, contract, 'tarball');
}

async function readBoundedRegularFile(filePath, maxBytes, label) {
  let handle;
  try {
    handle = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    return await readBoundedHandle(handle, maxBytes, label);
  } finally {
    await handle?.close();
  }
}

async function readBoundedHandle(handle, maxBytes, label) {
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
}

function readTarArchive(tarballBytes) {
  let tar;
  try {
    tar = gunzipSync(tarballBytes, { maxOutputLength: MAX_TARBALL_BYTES });
  } catch {
    throw new Error('tarball gzip could not be decoded');
  }
  assert.equal(tar.length % TAR_BLOCK_BYTES, 0, 'tarball has trailing data or invalid block alignment');
  const files = new Map();
  const directories = new Set();
  const explicitDirectories = new Set();
  let seenPackageRoot = false;
  let offset = 0;
  while (offset + TAR_BLOCK_BYTES <= tar.length) {
    const header = tar.subarray(offset, offset + TAR_BLOCK_BYTES);
    if (header.every((byte) => byte === 0)) {
      assert.ok(tar.subarray(offset).every((byte) => byte === 0), 'tarball has trailing data');
      assert.ok(tar.length - offset >= 2 * TAR_BLOCK_BYTES, 'tarball end marker is incomplete');
      return { files, explicitDirectories };
    }
    verifyTarHeaderChecksum(header);
    const magic = header.subarray(257, 263);
    const isPosixUstar = magic.equals(POSIX_USTAR_MAGIC);
    const isGnuUstar = magic.equals(GNU_USTAR_MAGIC);
    assert.ok(isPosixUstar || isGnuUstar, 'tarball header has unsupported tar magic');
    const name = tarString(header, 0, 100);
    const prefix = isPosixUstar ? tarString(header, 345, 155) : '';
    const archivePath = prefix ? `${prefix}/${name}` : name;
    const mode = tarNumber(header, 100, 8, 'mode', { required: true });
    const size = tarNumber(header, 124, 12, 'size');
    const type = header[156] || 48;
    const dataStart = offset + TAR_BLOCK_BYTES;
    const next = dataStart + Math.ceil(size / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES;
    assert.ok(next <= tar.length, `tarball entry is truncated: ${archivePath}`);
    assert.ok(
      tar.subarray(dataStart + size, next).every((byte) => byte === 0),
      `tarball entry has non-zero block padding: ${archivePath}`,
    );
    if (type === 48) {
      assert.equal(mode & 0o7002, 0, `unsafe tarball entry mode: ${archivePath}`);
      const typeBits = mode & ~0o7777;
      assert.ok(typeBits === 0 || typeBits === 0o100000, `unsafe tarball entry mode: ${archivePath}`);
      assert.ok(archivePath.startsWith('package/'), `unsafe tarball entry: ${archivePath}`);
      const rawRelative = archivePath.slice('package/'.length);
      assert.ok(
        !rawRelative.endsWith('/') && isSafeRelativeTarPath(rawRelative),
        `unsafe tarball entry: ${archivePath}`,
      );
      assert.ok(!files.has(rawRelative), `duplicate tarball entry: ${archivePath}`);
      assert.ok(!directories.has(rawRelative), `tarball entry collides with directory: ${archivePath}`);
      for (const ancestor of ancestorDirectories(rawRelative)) {
        assert.ok(!files.has(ancestor), `tarball entry collides with file: ${archivePath}`);
        directories.add(ancestor);
      }
      files.set(rawRelative, tar.subarray(dataStart, dataStart + size));
    } else if (type === 53) {
      assert.equal(mode & 0o7002, 0, `unsafe tarball entry mode: ${archivePath}`);
      const typeBits = mode & ~0o7777;
      assert.ok(typeBits === 0 || typeBits === 0o040000, `unsafe tarball entry mode: ${archivePath}`);
      assert.equal(size, 0, `unsafe tarball entry: ${archivePath}`);
      if (archivePath === 'package' || archivePath === 'package/') {
        assert.ok(!seenPackageRoot, `duplicate tarball entry: ${archivePath}`);
        seenPackageRoot = true;
      } else {
        assert.ok(archivePath.startsWith('package/'), `unsafe tarball entry: ${archivePath}`);
        const rawRelative = archivePath.slice('package/'.length);
        const rel = rawRelative.endsWith('/') ? rawRelative.slice(0, -1) : rawRelative;
        assert.ok(isSafeRelativeTarPath(rel), `unsafe tarball entry: ${archivePath}`);
        assert.ok(!explicitDirectories.has(rel), `duplicate tarball entry: ${archivePath}`);
        assert.ok(!files.has(rel), `tarball directory collides with file: ${archivePath}`);
        for (const ancestor of ancestorDirectories(rel)) {
          assert.ok(!files.has(ancestor), `tarball directory collides with file: ${archivePath}`);
          directories.add(ancestor);
        }
        explicitDirectories.add(rel);
        directories.add(rel);
      }
    } else {
      assert.fail(`unsafe tarball entry: ${archivePath}`);
    }
    offset = next;
  }
  throw new Error('tarball end marker is missing');
}

function isSafeRelativeTarPath(relativePath) {
  return (
    relativePath.length > 0 &&
    !isAbsolute(relativePath) &&
    !relativePath.startsWith('/') &&
    !relativePath.includes('\\') &&
    relativePath.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

function ancestorDirectories(relativePath) {
  const parts = relativePath.split('/');
  const ancestors = [];
  for (let index = 1; index < parts.length; index += 1) {
    ancestors.push(parts.slice(0, index).join('/'));
  }
  return ancestors;
}

function verifyTarHeaderChecksum(header) {
  const expected = tarNumber(header, 148, 8, 'checksum', { required: true });
  let actual = 8 * 0x20;
  for (let index = 0; index < 148; index += 1) actual += header[index];
  for (let index = 156; index < TAR_BLOCK_BYTES; index += 1) actual += header[index];
  assert.equal(actual, expected, 'tarball header checksum mismatch');
}

function tarString(header, start, length) {
  const bytes = header.subarray(start, start + length);
  const zero = bytes.indexOf(0);
  return decodeUtf8(bytes.subarray(0, zero === -1 ? bytes.length : zero), 'tarball header');
}

function tarNumber(header, start, length, label, { required = false } = {}) {
  const raw = tarString(header, start, length).replace(/^ +| +$/gu, '');
  if (required) assert.ok(raw.length > 0, `tarball has an empty ${label} field`);
  assert.match(raw, /^[0-7]*$/u, `tarball has an invalid ${label} field`);
  return raw === '' ? 0 : Number.parseInt(raw, 8);
}

function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new Error(`${label} contains invalid UTF-8`);
  }
}

async function verifyPackageMetadata(packageRoot, contract) {
  const packageJson = JSON.parse(
    decodeUtf8(await readContainedRegularFile(packageRoot, 'package.json'), 'package.json'),
  );
  verifyPackageMetadataObject(packageJson, contract);
}

function verifyPackageMetadataObject(packageJson, contract) {
  assert.equal(packageJson.name, contract.package.name);
  assert.equal(packageJson.version, contract.package.version);
  assert.equal(packageJson.license, contract.package.license);
  if ('researchOnly' in contract.package) {
    assert.equal(packageJson.cdr3po?.researchOnly, contract.package.researchOnly);
  }
  if ('useLimitation' in contract.package) {
    assert.equal(packageJson.cdr3po?.useLimitation, contract.package.useLimitation);
  }
  if ('publicationStatus' in contract.package) {
    assert.equal(packageJson.cdr3po?.publicationStatus, contract.package.publicationStatus);
  }
  assert.equal(packageJson.private, undefined, 'the staged package must remain installable');
}

function verifyRequiredContent(files, contract, sourceLabel = 'tarball') {
  const packageJson = JSON.parse(decodeUtf8(files.get('package.json'), `${sourceLabel} package.json`));
  assert.equal(packageJson.license, 'SEE LICENSE IN LICENSES.md');
  const requiredText = ['README.md', 'NOTICE', 'LICENSES.md'];
  for (const path of requiredText) {
    if (!contract.paths.includes(path)) continue;
    const text = decodeUtf8(files.get(path), `${sourceLabel} ${path}`);
    const normalized = normalizeNoticeText(text);
    assert.match(normalized, /research(?: use)?[ -]only/, `${path} must state research-only use`);
    assert.match(
      normalized,
      /not validated for clinical diagnosis or treatment/,
      `${path} must state the non-clinical limitation`,
    );
  }
  if (contract.paths.includes('references/manifest.json')) {
    const manifest = JSON.parse(
      decodeUtf8(files.get('references/manifest.json'), `${sourceLabel} references/manifest.json`),
    );
    assert.equal(manifest.schema, 'cdr3po.reference-manifest/1');
    assert.equal(manifest.package.name, contract.package.name);
    assert.equal(manifest.package.version, contract.package.version);
    assert.equal(
      manifest.publication.status,
      contract.package.publicationStatus ?? 'APPROVED_FOR_PUBLIC_NPM',
    );
    assert.equal(manifest.publication.researchOnly, true);
    assert.deepEqual(manifest.notices, ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md']);
  }
}

function normalizeNoticeText(text) {
  return text.toLowerCase().replace(/-\s+/g, ' ').replace(/\s+/g, ' ').trim();
}

function assertSafePath(path) {
  assert.doesNotMatch(
    path,
    /(^|\/)(qualification|controlled-|oracle|rights-research|legal-research|source-download|research-capture|corpus)(\/|$)/i,
    `prohibited controlled or research artifact in package: ${path}`,
  );
  assert.doesNotMatch(path, /\.(?:csv|tsv|fastq|fq)(?:\.gz)?$/i, `unapproved data file in package: ${path}`);
  assert.doesNotMatch(path, /(?:airr|stderr|comparator|one-query|query\.fa)/i, `oracle or query leak in package: ${path}`);
}

async function defaultContract() {
  const packageJson = JSON.parse(
    decodeUtf8(
      await readBoundedRegularFile(resolve(root, 'package.json'), MAX_CONTRACT_BYTES, 'package.json'),
      'package.json',
    ),
  );
  return {
    schema: 'cdr3po.package-inventory/1',
    package: {
      name: packageJson.name,
      version: packageJson.version,
      license: packageJson.license,
      researchOnly: packageJson.cdr3po?.researchOnly,
      useLimitation: packageJson.cdr3po?.useLimitation,
      publicationStatus: packageJson.cdr3po?.publicationStatus,
    },
    paths: [
      'LICENSE',
      'LICENSES.md',
      'NOTICE',
      'README.md',
      'docs/direct-annotator.md',
      'docs/reference-packs.md',
      'docs/worker-annotator.md',
      'npm/dist/build-info.json',
      'npm/dist/assets.d.ts',
      'npm/dist/assets.js',
      'npm/dist/cdr3po.wasm',
      'npm/dist/contracts.d.ts',
      'npm/dist/contracts.js',
      'npm/dist/direct-internal.d.ts',
      'npm/dist/direct-internal.js',
      'npm/dist/direct.d.ts',
      'npm/dist/direct.js',
      'npm/dist/errors.d.ts',
      'npm/dist/errors.js',
      'npm/dist/index.d.ts',
      'npm/dist/index.js',
      'npm/dist/metadata.d.ts',
      'npm/dist/metadata.js',
      'npm/dist/query-transport.d.ts',
      'npm/dist/query-transport.js',
      'npm/dist/record-validation.d.ts',
      'npm/dist/record-validation.js',
      'npm/dist/request.d.ts',
      'npm/dist/request.js',
      'npm/dist/runtime-validator.d.ts',
      'npm/dist/runtime-validator.js',
      'npm/dist/worker-protocol.d.ts',
      'npm/dist/worker-protocol.js',
      'npm/dist/worker-runtime.d.ts',
      'npm/dist/worker-runtime.js',
      'npm/dist/worker.d.ts',
      'npm/dist/worker.js',
      'package.json',
      'references/manifest.json',
    ],
    controlledPaths: [],
    sha256: {},
  };
}

function validateContract(contract) {
  assert.equal(contract.schema, 'cdr3po.package-inventory/1');
  assert.ok(contract.package?.name && contract.package?.version && contract.package?.license);
  assert.ok(Array.isArray(contract.paths) && contract.paths.length > 0);
  for (const path of contract.paths) assertSafeRelativePath(path);
  assert.equal(new Set(contract.paths).size, contract.paths.length, 'inventory contract paths must be unique');
  assert.ok(Array.isArray(contract.stagingPaths ?? []), 'stagingPaths must be an array');
  for (const path of contract.stagingPaths ?? []) assertSafeRelativePath(path);
  assert.equal(
    new Set(contract.stagingPaths ?? []).size,
    (contract.stagingPaths ?? []).length,
    'stagingPaths must be unique',
  );
  assert.ok(
    contract.sha256 === undefined ||
      (typeof contract.sha256 === 'object' && contract.sha256 !== null && !Array.isArray(contract.sha256)),
    'sha256 must be an object',
  );
  const allowedPaths = new Set([...contract.paths, ...(contract.stagingPaths ?? [])]);
  for (const path of Object.keys(contract.sha256 ?? {})) {
    assertSafeRelativePath(path);
    assert.ok(allowedPaths.has(path), `sha256 path absent from inventory: ${path}`);
  }
  for (const path of contract.stagingPaths ?? []) {
    assert.ok(!contract.paths.includes(path), `staging path must not be packed: ${path}`);
    assert.ok(!(contract.controlledPaths ?? []).includes(path), `controlled path cannot be staging-only: ${path}`);
    assert.ok(contract.sha256?.[path], `staging path has no pinned SHA-256: ${path}`);
  }
  assert.ok(Array.isArray(contract.controlledPaths), 'controlledPaths must be an array');
  assert.equal(
    new Set(contract.controlledPaths).size,
    contract.controlledPaths.length,
    'controlledPaths must be unique',
  );
  for (const path of contract.controlledPaths) {
    assert.ok(contract.paths.includes(path), `controlled path absent from inventory: ${path}`);
    assert.ok(contract.sha256?.[path], `controlled path has no pinned SHA-256: ${path}`);
  }
  if (contract.requireAllDigests === true) {
    for (const path of [...contract.paths, ...(contract.stagingPaths ?? [])]) {
      assert.ok(contract.sha256?.[path], `inventory path has no pinned SHA-256: ${path}`);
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

async function readContainedRegularFile(rootDir, relativePath) {
  assertSafeRelativePath(relativePath);
  const canonicalRoot = await realpathAsync(rootDir);
  const target = resolve(canonicalRoot, relativePath);
  await assertNoSymlinkComponents(canonicalRoot, target, relativePath);
  const canonicalTarget = await realpathAsync(target);
  const relation = relative(canonicalRoot, canonicalTarget);
  assert.ok(relation !== '' && !isOutsidePath(relation), `${relativePath} escapes package root`);
  let handle;
  try {
    handle = await open(canonicalTarget, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    return await readBoundedHandle(handle, MAX_TARBALL_BYTES, relativePath);
  } finally {
    await handle?.close();
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = argv[index + 1];
    if (argument === '--package-root') options.packageRoot = resolve(required(value, argument));
    else if (argument === '--contract') options.contractPath = resolve(required(value, argument));
    else if (argument === '--report') options.reportPath = resolve(required(value, argument));
    else if (argument === '--tarball') options.tarballPath = resolve(required(value, argument));
    else if (argument === '--workspace') options.workspace = resolve(required(value, argument));
    else throw new Error(`unknown argument: ${argument}`);
    index += 1;
  }
  return options;
}

function required(value, option) {
  assert.ok(value && !value.startsWith('--'), `${option} requires a value`);
  return value;
}

async function requireControlledPath(path, label) {
  const approvedRoot = await realpathAsync('/data/tmp/opencode');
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
  await assertNoSymlinkComponents(await realpathAsync('/data/tmp/opencode'), resolve(path), label);
}

async function assertNoSymlinkComponents(base, path, label) {
  const relation = relative(base, path);
  assert.ok(relation !== '' && !isOutsidePath(relation), `${label} is unsafe`);
  let current = base;
  for (const part of relation.split(sep).filter(Boolean)) {
    current = resolve(current, part);
    try {
      const metadata = await lstatAsync(current);
      assert.ok(!metadata.isSymbolicLink(), `${label} must not contain symbolic links`);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
  }
}

async function requirePackageRoot(path) {
  const metadata = await statAsync(path);
  assert.ok(metadata.isDirectory(), 'package root must be a directory');
}

async function preflightPaths(options, packageRoot) {
  const { contractPath, reportPath, tarballPath, workspace } = options;
  if (reportPath) {
    await requireControlledMutationPath(reportPath, 'inventory report');
    await assertDisjointPaths(reportPath, packageRoot, 'inventory report must not overlap package root');
    if (contractPath) {
      await assertDisjointPaths(reportPath, contractPath, 'inventory report must not overlap inventory contract');
    }
    if (tarballPath) {
      await assertDisjointPaths(reportPath, tarballPath, 'inventory report must not overlap tarball');
    }
  }
  if (workspace) {
    await requireControlledMutationPath(workspace, 'inventory workspace');
    await assertDisjointPaths(workspace, packageRoot, 'inventory workspace must not overlap package root');
    if (contractPath) {
      await assertDisjointPaths(workspace, contractPath, 'inventory workspace must not overlap inventory contract');
    }
    if (reportPath) {
      await assertDisjointPaths(workspace, reportPath, 'inventory workspace must not overlap inventory report');
    }
    if (tarballPath) {
      await assertDisjointPaths(workspace, tarballPath, 'inventory workspace must not overlap tarball');
    }
  }
  if (!tarballPath) return undefined;

  await requireControlledPath(tarballPath, 'tarball');
  return workspace;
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
  assert.ok(isOutsidePath(relation) && isOutsidePath(reverse), message);
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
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
        metadata = await lstatAsync(candidate);
      } catch (error) {
        if (error?.code === 'ENOENT') return resolve(current, ...parts.slice(index));
        throw error;
      }
      if (metadata.isSymbolicLink()) {
        pending = resolve(dirname(candidate), await readlinkAsync(candidate), ...parts.slice(index + 1));
        redirected = true;
        break;
      }
      current = candidate;
    }
    if (!redirected) return current;
  }
  throw new Error(`too many symbolic links while resolving ${path}`);
}
