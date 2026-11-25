import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readFileSync, realpath, rm, stat, writeFile } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const mkdirAsync = promisify(mkdir);
const readFileAsync = promisify(readFile);
const rmAsync = promisify(rm);
const writeFileAsync = promisify(writeFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

try {
  const options = parseArguments(process.argv.slice(2));
  const packageRoot = options.packageRoot ?? root;
  await requirePackageRoot(packageRoot);
  const contract = options.contractPath
    ? JSON.parse(await readFileAsync(options.contractPath, 'utf8'))
    : defaultContract();
  validateContract(contract);
  const report = await packReport(packageRoot);
  verifyReport(report, contract);
  await verifyPackageMetadata(packageRoot, contract);
  for (const [path, expected] of Object.entries(contract.sha256 ?? {})) {
    const actual = sha256(await readFileAsync(resolve(packageRoot, path)));
    assert.equal(actual, expected, `${path} SHA-256 mismatch`);
  }
  if (options.reportPath) {
    await mkdirAsync(dirname(options.reportPath), { recursive: true });
    await writeFileAsync(
      options.reportPath,
      `${JSON.stringify({ schema: 'cdr3po.npm-pack-report/1', npm: report }, null, 2)}\n`,
      { mode: 0o600 },
    );
  }
  if (options.tarballPath) {
    await requireControlledPath(options.tarballPath, 'tarball');
    await verifyUnpackedTarball(options.tarballPath, contract);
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
  const workspace = resolve(dirname(tarballPath), `.inventory-${process.pid}`);
  await rmAsync(workspace, { recursive: true, force: true });
  await mkdirAsync(workspace, { recursive: true, mode: 0o700 });
  try {
    const { stdout } = await execFileAsync('tar', ['-tvzf', tarballPath], {
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    });
    const archiveEntries = stdout.split('\n').filter(Boolean).map(parseTarListingEntry);
    for (const entry of archiveEntries) assertSafeTarEntry(entry);
    await execFileAsync('tar', ['--no-same-owner', '--no-same-permissions', '-xzf', tarballPath, '-C', workspace], {
      maxBuffer: 4 * 1024 * 1024,
    });
    const packageRoot = resolve(workspace, 'package');
    const listed = await listFiles(packageRoot);
    assert.deepEqual(listed, [...contract.paths].sort(), 'unpacked tarball inventory must remain exact');
    const packageJson = JSON.parse(await readFileAsync(resolve(packageRoot, 'package.json'), 'utf8'));
    assert.equal(packageJson.name, contract.package.name);
    assert.equal(packageJson.version, contract.package.version);
    assert.equal(packageJson.license, contract.package.license);
    for (const path of listed) assertSafePath(path);
    for (const path of contract.paths) {
      const expected = contract.sha256?.[path];
      if (expected === undefined) continue;
      assert.equal(sha256(await readFileAsync(resolve(packageRoot, path))), expected, `${path} SHA-256 mismatch`);
    }
    await verifyRequiredContent(packageRoot, contract);
  } finally {
    await rmAsync(workspace, { recursive: true, force: true });
  }
}

async function verifyPackageMetadata(packageRoot, contract) {
  const packageJson = JSON.parse(await readFileAsync(resolve(packageRoot, 'package.json'), 'utf8'));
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

async function verifyRequiredContent(packageRoot, contract) {
  const packageJson = JSON.parse(await readFileAsync(resolve(packageRoot, 'package.json'), 'utf8'));
  assert.equal(packageJson.license, 'SEE LICENSE IN LICENSES.md');
  const requiredText = ['README.md', 'NOTICE', 'LICENSES.md'];
  for (const path of requiredText) {
    if (!contract.paths.includes(path)) continue;
    const text = await readFileAsync(resolve(packageRoot, path), 'utf8');
    const normalized = normalizeNoticeText(text);
    assert.match(normalized, /research(?: use)?[ -]only/, `${path} must state research-only use`);
    assert.match(
      normalized,
      /not validated for clinical diagnosis or treatment/,
      `${path} must state the non-clinical limitation`,
    );
  }
  if (contract.paths.includes('references/manifest.json')) {
    const manifest = JSON.parse(await readFileAsync(resolve(packageRoot, 'references/manifest.json'), 'utf8'));
    assert.equal(manifest.schema, 'cdr3po.reference-manifest/1');
    assert.equal(manifest.package.name, contract.package.name);
    assert.equal(manifest.package.version, contract.package.version);
    assert.equal(
      manifest.publication.status,
      'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
    );
    assert.equal(manifest.publication.researchOnly, true);
    assert.deepEqual(manifest.notices, ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md']);
  }
}

function normalizeNoticeText(text) {
  return text.toLowerCase().replace(/-\s+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function listFiles(directory, prefix = '') {
  const { readdir } = await import('node:fs/promises');
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(resolve(directory, entry.name), path)));
    else if (entry.isFile()) files.push(path);
    else throw new Error(`non-regular tarball entry: ${path}`);
  }
  return files.sort();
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

function parseTarListingEntry(line) {
  const match = line.match(/^(\S+)\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+)$/);
  assert.ok(match, `unrecognized tarball listing: ${line}`);
  return { type: match[1][0], path: match[2] };
}

function assertSafeTarEntry({ type, path }) {
  const normalized = path.endsWith('/') ? path.slice(0, -1) : path;
  const parts = normalized.split('/');
  assert.ok(
    (type === '-' || type === 'd') &&
    normalized.length > 0 &&
      !isAbsolute(normalized) &&
      !normalized.includes('\\') &&
      parts.every((part) => part.length > 0 && part !== '.' && part !== '..') &&
      parts[0] === 'package',
    `unsafe tarball entry: ${path}`,
  );
}

function defaultContract() {
  const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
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
      'npm/dist/direct.d.ts',
      'npm/dist/direct.js',
      'npm/dist/errors.d.ts',
      'npm/dist/errors.js',
      'npm/dist/index.d.ts',
      'npm/dist/index.js',
      'npm/dist/metadata.d.ts',
      'npm/dist/metadata.js',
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
  assert.equal(new Set(contract.paths).size, contract.paths.length, 'inventory contract paths must be unique');
  assert.ok(Array.isArray(contract.stagingPaths ?? []), 'stagingPaths must be an array');
  assert.equal(
    new Set(contract.stagingPaths ?? []).size,
    (contract.stagingPaths ?? []).length,
    'stagingPaths must be unique',
  );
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
  const realpathAsync = promisify(realpath);
  const statAsync = promisify(stat);
  const approvedRoot = await realpathAsync('/data/tmp/opencode');
  const candidate = resolve(path);
  const existingAncestor = await nearestExistingAncestor(candidate, statAsync);
  const canonical = resolve(await realpathAsync(existingAncestor), relative(existingAncestor, candidate));
  const relation = relative(approvedRoot, canonical);
  assert.ok(
    relation !== '' && !relation.startsWith('..') && !isAbsolute(relation),
    `${label} must be under ${approvedRoot}`,
  );
}

async function requirePackageRoot(path) {
  const statAsync = promisify(stat);
  const metadata = await statAsync(path);
  assert.ok(metadata.isDirectory(), 'package root must be a directory');
}

async function nearestExistingAncestor(path, stat) {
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
