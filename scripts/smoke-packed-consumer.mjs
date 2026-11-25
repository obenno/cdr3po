import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [runtime, tarballInput, workspaceInput, ...extraArguments] = process.argv.slice(2);
assert.ok(runtime === 'npm' || runtime === 'bun', 'runtime must be npm or bun');
assert.ok(tarballInput, 'tarball path is required');
assert.ok(workspaceInput, 'consumer workspace is required');

const tarball = resolve(tarballInput);
const workspace = resolve(workspaceInput);
const exactQueryRoot = optionalArgument(extraArguments, '--exact-query-root');
await requireControlledPath(tarball, 'tarball');
await requireControlledPath(workspace, 'consumer workspace');
if (exactQueryRoot !== undefined) await requireControlledPath(resolve(exactQueryRoot), 'exact query root');
assertPathOutside(workspace, tarball, 'consumer workspace must not overlap tarball');
if (exactQueryRoot !== undefined) {
  assertDisjointPaths(workspace, resolve(exactQueryRoot), 'consumer workspace must not overlap exact query root');
}
await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });
await writeFile(
  resolve(workspace, 'package.json'),
  `${JSON.stringify({ name: `cdr3po-${runtime}-smoke`, version: '1.0.0', private: true, type: 'module' }, null, 2)}\n`,
  'utf8',
);
await writeFile(resolve(workspace, 'fixture.fa'), await readFile(resolve(root, 'tests/fixtures/trust4_port_toy.fa')));
await writeFile(resolve(workspace, 'consumer.mjs'), consumerSource(), 'utf8');

if (runtime === 'npm') {
  await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', tarball]);
  await run('node', ['consumer.mjs'], consumerEnvironment());
} else {
  await run('bun', ['add', '--ignore-scripts', '--no-progress', '--no-save', tarball]);
  await run('bun', ['consumer.mjs'], consumerEnvironment());
}

async function run(command, args, env = process.env) {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: workspace,
    env,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
}

function consumerEnvironment() {
  if (exactQueryRoot === undefined) return process.env;
  return { ...process.env, CDR3PO_EXACT_QUERY_ROOT: resolve(exactQueryRoot) };
}

function optionalArgument(arguments_, option) {
  if (arguments_.length === 0) return undefined;
  assert.deepEqual(arguments_.slice(0, 1), [option], `expected ${option} PATH`);
  assert.equal(arguments_.length, 2, `expected ${option} PATH`);
  return arguments_[1];
}

async function requireControlledPath(path, label) {
  const { realpath, stat } = await import('node:fs/promises');
  const approvedRoot = await realpath('/data/tmp/opencode');
  const candidate = resolve(path);
  const existingAncestor = await nearestExistingAncestor(candidate, stat);
  const canonical = resolve(await realpath(existingAncestor), relative(existingAncestor, candidate));
  const relation = relative(approvedRoot, canonical);
  assert.ok(
    relation !== '' && !relation.startsWith('..') && !isAbsolute(relation),
    `${label} must be under ${approvedRoot}`,
  );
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

function assertPathOutside(parent, path, message) {
  const relation = relative(resolve(parent), resolve(path));
  assert.ok(relation.startsWith('..') || isAbsolute(relation), message);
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

function consumerSource() {
  return `import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const exactQuerySha256 = Object.freeze({
  'human-igh.fa': '2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1',
  'mouse-igh.fa': '95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7',
});

const originalInstantiate = WebAssembly.instantiate;
const originalFetch = globalThis.fetch;
let rootInstantiations = 0;
let rootFetches = 0;
WebAssembly.instantiate = async (...args) => {
  rootInstantiations += 1;
  return originalInstantiate(...args);
};
globalThis.fetch = async (...args) => {
  rootFetches += 1;
  return originalFetch(...args);
};
const root = await import('@obenno/cdr3po');
WebAssembly.instantiate = originalInstantiate;
globalThis.fetch = originalFetch;
assert.equal(root.PACKAGE_NAME, '@obenno/cdr3po');
assert.equal(root.VERSION, '0.1.0');
assert.equal(root.COMPATIBILITY_PROFILES.length, 2);
assert.equal(root.REFERENCE_PACKS.length, 2);
assert.equal(rootInstantiations, 0);
assert.equal(rootFetches, 0);

const { createDirectAnnotator } = await import('@obenno/cdr3po/direct');
const fixture = await readFile(new URL('./fixture.fa', import.meta.url));
const query = 'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
const relocated = [];
const annotator = await createDirectAnnotator({
  reference: { kind: 'custom', bytes: fixture },
  locateAsset(asset) {
    relocated.push(asset);
    return './cdr3po.wasm';
  },
});
assert.deepEqual(relocated, ['wasm']);
const first = annotator.annotate(query);
assert.equal(first.schema, 'cdr3po.annotation/2');
assert.equal(first.result.airr.sequence, query);
assert.equal(first.provenance.qualification.reason, 'CUSTOM_REFERENCE');
assert.deepEqual(annotator.annotate(query), first);
assert.throws(() => annotator.annotate('\\uFEFF \\n\\t'), (error) => error?.code === 'QUERY_REQUIRED');
annotator.dispose();
annotator.dispose();
assert.throws(() => annotator.annotate(query), (error) => error?.code === 'ANNOTATOR_DISPOSED');

const defaults = await createDirectAnnotator({ reference: { kind: 'custom', bytes: fixture } });
assert.equal(defaults.annotate('ATGC').schema, 'cdr3po.annotation/2');
defaults.dispose();

await assert.rejects(
  createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => new URL('file:///definitely/missing/cdr3po.wasm'),
  }),
  (error) => error?.code === 'ASSET_LOAD_FAILED' && error?.details?.asset === 'wasm',
);

if (process.env.CDR3PO_EXACT_QUERY_ROOT !== undefined) {
  const exactProfiles = [
    {
      profile: 'human-bcr',
      pack: 'human-bcr@1',
      queryFile: 'human-igh.fa',
      organism: 'human',
      rawSha256: 'f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2',
    },
    {
      profile: 'mouse-bcr',
      pack: 'mouse-bcr@1',
      queryFile: 'mouse-igh.fa',
      organism: 'mouse',
      rawSha256: '76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2',
    },
  ];
  const installed = resolve('node_modules/@obenno/cdr3po');
  const relocated = resolve('relocated');
  await mkdir(relocated, { recursive: true });
  await copyFile(resolve(installed, 'npm/dist/cdr3po.wasm'), resolve(relocated, 'cdr3po.wasm'));
  for (const profile of exactProfiles) {
    await copyFile(
      resolve(installed, 'references', profile.pack + '.fa.gz'),
      resolve(relocated, profile.pack + '.fa.gz'),
    );
  }
  for (const profile of exactProfiles) {
    const query = await firstFastaSequence(
      resolve(process.env.CDR3PO_EXACT_QUERY_ROOT, profile.queryFile),
      exactQuerySha256[profile.queryFile],
    );
    await exerciseProfile(profile, query);
    const located = [];
    await exerciseProfile(profile, query, (asset) => {
      located.push(asset);
      const filename = asset === 'wasm' ? 'cdr3po.wasm' : asset + '.fa.gz';
      return pathToFileURL(resolve(relocated, filename));
    });
    assert.deepEqual(located, ['wasm', profile.pack]);
  }
}
console.log(${JSON.stringify(runtime)} + ' packed consumer passed');

async function exerciseProfile(profile, query, locateAsset) {
  const exact = await createDirectAnnotator({
    reference: { kind: 'profile', profile: profile.profile },
    ...(locateAsset === undefined ? {} : { locateAsset }),
  });
  try {
    const record = exact.annotate({
      sequence: query,
      scope: { kind: 'known', organism: profile.organism, locus: 'IGH' },
    });
    assert.equal(record.schema, 'cdr3po.annotation/2');
    assert.equal(record.result.airr.sequence, query);
    assert.equal(record.provenance.compatibilityProfile.id, profile.profile);
    assert.equal(record.provenance.reference.packId, profile.pack);
    assert.equal(record.provenance.reference.rawSha256, profile.rawSha256);
    assert.equal(record.provenance.qualification.status, 'unqualified');
    assert.equal(record.provenance.qualification.reason, 'PROFILE_NOT_QUALIFIED');
  } finally {
    exact.dispose();
  }
}

async function firstFastaSequence(path, expectedSha256) {
  const bytes = await readFile(path);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  assert.equal(Buffer.from(digest).toString('hex'), expectedSha256, path + ' SHA-256 mismatch');
  const text = bytes.toString('utf8');
  let seenHeader = false;
  const sequence = [];
  for (const line of text.split(/\\r?\\n/)) {
    if (line.startsWith('>')) {
      if (seenHeader) break;
      seenHeader = true;
    } else if (seenHeader && line.length > 0) {
      sequence.push(line.trim());
    }
  }
  const value = sequence.join('');
  assert.ok(value.length > 0, path + ' has no FASTA sequence');
  return value;
}
`;
}
