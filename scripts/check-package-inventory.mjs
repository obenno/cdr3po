import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const { stdout } = await execFileAsync(
  'npm',
  ['pack', '--dry-run', '--json', '--ignore-scripts'],
  { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
);
const report = JSON.parse(stdout)[0];
const files = report.files.map(({ path }) => path).sort();
const expected = [
  'LICENSE',
  'LICENSES.md',
  'NOTICE',
  'README.md',
  'docs/direct-annotator.md',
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
].sort();

assert.deepEqual(files, expected, 'packed tracer inventory must remain exact');
assert.equal(report.name, packageJson.name);
assert.equal(report.version, packageJson.version);
assert.equal(report.entryCount, expected.length);
assert.equal(packageJson.private, undefined, 'the local tracer must remain installable as an ordinary package');

for (const path of files) {
  assert.doesNotMatch(
    path,
    /(^|\/)(references|qualification|controlled-|oracle|rights|legal|upstream|source-download)/i,
    `prohibited controlled or rights-research artifact in package: ${path}`,
  );
  assert.doesNotMatch(path, /(?:human|mouse)-bcr@1\.fa\.gz$/i);
}

console.log(`package dry-run inventory passed: ${files.length} files, ${report.unpackedSize} bytes`);
