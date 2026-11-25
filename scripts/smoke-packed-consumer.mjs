import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [runtime, tarballInput, workspaceInput] = process.argv.slice(2);
assert.ok(runtime === 'npm' || runtime === 'bun', 'runtime must be npm or bun');
assert.ok(tarballInput, 'tarball path is required');
assert.ok(workspaceInput, 'consumer workspace is required');

const tarball = resolve(tarballInput);
const workspace = resolve(workspaceInput);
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
  await run('node', ['consumer.mjs']);
} else {
  await run('bun', ['add', '--ignore-scripts', '--no-progress', '--no-save', tarball]);
  await run('bun', ['consumer.mjs']);
}

async function run(command, args) {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: workspace,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
}

function consumerSource() {
  return `import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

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
const { createWorkerAnnotator } = await import('@obenno/cdr3po/worker');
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

if (typeof Worker === 'function') {
  const workerAssets = [];
  const worker = await createWorkerAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    maxPending: 2,
    locateAsset(asset) {
      workerAssets.push(asset);
      return './cdr3po.wasm';
    },
  });
  assert.deepEqual(workerAssets, ['wasm']);
  assert.deepEqual(await worker.annotate(query), first);
  const accepted = [worker.annotate('ATGC'), worker.annotate('ATGCA')];
  await assert.rejects(
    worker.annotate('ATGCAA'),
    (error) => error?.code === 'WORKER_CAPACITY_EXCEEDED',
  );
  await Promise.all(accepted);
  const pending = worker.annotate(query);
  worker.dispose();
  worker.dispose();
  await assert.rejects(pending, (error) => error?.code === 'ANNOTATOR_DISPOSED');
  await assert.rejects(worker.annotate(query), (error) => error?.code === 'ANNOTATOR_DISPOSED');
} else {
  assert.equal(${JSON.stringify(runtime)}, 'npm');
}
console.log(${JSON.stringify(runtime)} + ' packed consumer passed');
`;
}
