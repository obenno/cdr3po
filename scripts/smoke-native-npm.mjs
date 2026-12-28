// Serve only the verified tarballs on loopback so npm must select the native
// dependency itself, including for global installs outside the project tree.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { readCandidateTarFiles } from '../qualification/candidate/pack-tar.mjs';
import { platformPackage, tarName, verifyNativeNpm } from './pack-native-npm.mjs';
import { assertAnnotation } from './smoke-provenance.mjs';
import sdk from '../package.json' with { type: 'json' };
import cli from '../npm/cli/package.json' with { type: 'json' };

const [sdkPath, nativeDir] = process.argv.slice(2);
assert.ok(sdkPath && nativeDir, 'Usage: node scripts/smoke-native-npm.mjs SDK.tgz NATIVE_NPM_DIR');
const host = `${process.platform}-${process.arch}`;
const platform = platformPackage(host);
assert.equal(process.env.EXPECTED_HOST, host);
const packages = verifyNativeNpm(nativeDir, process.env.EXPECTED_NPM_SUMS);
const sdkBytes = fs.readFileSync(sdkPath);
assert.equal(createHash('sha256').update(sdkBytes).digest('hex'), process.env.ACCEPTED_TARBALL_SHA256);
const artifacts = new Map();
for (const pkg of [...packages, sdk]) {
  const filename = tarName(pkg.name);
  const bytes = pkg === sdk ? sdkBytes : fs.readFileSync(path.join(nativeDir, filename));
  const manifest = JSON.parse(readCandidateTarFiles(bytes).get('package.json').bytes);
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, sdk.version);
  artifacts.set(pkg.name, { manifest, bytes, filename });
}
const server = createServer((req, res) => {
  const key = req.url.slice(1).replace(/%2f/ig, '/');
  const entry = artifacts.get(key);
  if (entry) {
    const { manifest, filename, bytes } = entry;
    const dist = { tarball: `http://127.0.0.1:${server.address().port}/${filename}`,
      integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: key, 'dist-tags': { latest: manifest.version },
      versions: { [manifest.version]: { ...manifest, dist } } }));
    return;
  }
  for (const { filename, bytes } of artifacts.values()) {
    if (key === filename) return res.end(bytes);
  }
  res.writeHead(404).end();
});
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cdr3po-installed-'));
try {
  const windows = process.platform === 'win32';
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await promisify(execFile)(windows ? 'npm.cmd' : 'npm', ['install', '--global', '--prefix=./prefix',
    `--registry=http://127.0.0.1:${server.address().port}/`, '--cache=./cache', '--userconfig=./empty.npmrc',
    '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=0', '--include=optional', `${cli.name}@${cli.version}`],
  { cwd, shell: windows, timeout: 90_000 });
  server.close();
  const env = { ...process.env };
  delete env.CDR3PO_REFERENCES_DIR;
  const bin = path.join(cwd, 'prefix', windows ? '' : 'bin');
  const scope = path.join(cwd, 'prefix', windows ? '' : 'lib', 'node_modules', cli.name, 'node_modules', '@axonflux');
  assert.deepEqual(fs.readdirSync(scope).sort(), [platform.name.split('/')[1], 'cdr3po-wasm'].sort());
  const run = (cmd, args) => spawnSync(windows ? `${cmd}.cmd` : `./${cmd}`, args,
    { cwd: bin, env, encoding: 'utf8', timeout: 30_000, shell: windows });
  const version = run('cdr3po', ['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), `cdr3po ${sdk.version}`);
  for (const organism of ['human', 'mouse']) {
    const profile = `${organism}-bcr`;
    const result = run('cdr3po', ['--profile', profile, 'ACGT']);
    assert.equal(result.status, 0, result.stderr);
    const record = JSON.parse(result.stdout);
    assertAnnotation(record, profile);
    assert.equal(record.provenance.cdr3poVersion, sdk.version);
  }
  const compare = run('compare-trust4', []);
  assert.equal(compare.status, 1);
  assert.match(compare.stderr, /usage:/i);
  console.log(`Installed and verified ${cli.name}@${sdk.version} on ${host}`);
} finally {
  if (server.listening) server.close();
  fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
}
