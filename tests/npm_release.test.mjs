import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readCandidateTarFiles } from '../qualification/candidate/pack-tar.mjs';
import { packNativeNpm, verifyNativeNpm } from '../scripts/pack-native-npm.mjs';
import { NPM_VISIBILITY_DELAYS_MS, publishPackages, releasePlan } from '../scripts/npm-release.mjs';
import pkg from '../package.json' with { type: 'json' };

const root = path.resolve(import.meta.dirname, '..');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const cli = '@axonflux/cdr3po';
const sdk = `${cli}-wasm`;
const targets = [
  ['linux-x64', 'linux-x86_64', '7f454c460201', 62],
  ['linux-arm64', 'linux-arm64', '7f454c460201', 183],
  ['darwin-arm64', 'macos-arm64', 'cffaedfe0c0000010000000002000000'],
  ['win32-x64', 'windows-x86_64', '4d5a'],
];

// Only test archive transport and platform metadata. These header fixtures
// cannot execute. Native runners separately test the real installed commands.
function fixtureArchives(tmp) {
  const dir = path.join(tmp, 'archives');
  fs.mkdirSync(dir);
  let sums = '';
  for (const [host, label, magic, machine] of targets) {
    const name = `cdr3po-v${pkg.version}-${label}`;
    const stage = path.join(tmp, name);
    fs.mkdirSync(stage, { recursive: true });
    fs.chmodSync(stage, 0o755);
    for (const file of ['NOTICE', 'LICENSE', 'LICENSES.md', 'README.md']) {
      fs.writeFileSync(path.join(stage, file), 'example');
      fs.chmodSync(path.join(stage, file), 0o644);
    }
    const windows = host.startsWith('win32');
    const header = Buffer.alloc(128);
    Buffer.from(magic, 'hex').copy(header);
    if (machine) header.writeUInt16LE(machine, 18);
    if (windows) {
      header.writeUInt32LE(64, 60);
      header.writeUInt32LE(0x4550, 64);
      header.writeUInt16LE(0x8664, 68);
      header.writeUInt16LE(0x20b, 88);
    }
    for (const command of ['cdr3po', 'compare-trust4']) {
      const exe = path.join(stage, command + (windows ? '.exe' : ''));
      fs.writeFileSync(exe, header);
      fs.chmodSync(exe, 0o755);
    }
    const filename = `${name}.${windows ? 'zip' : 'tar.gz'}`;
    const archive = path.join(dir, filename);
    execFileSync('python3', [path.join(root, 'scripts/native-container.py'), 'pack', archive, stage]);
    sums += `${sha(fs.readFileSync(archive))}  ${filename}\n`;
  }
  sums = sums.trimEnd().split('\n').sort((a, b) => a.slice(66).localeCompare(b.slice(66), 'en')).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums);
  return [dir, sha(sums)];
}

test('pack exactly four native targets and a launcher; publish only the pinned tarballs', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-split-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dest = path.join(tmp, 'native-npm');
  const [assets, digest] = fixtureArchives(tmp);
  assert.throws(() => packNativeNpm(assets, dest, '0'.repeat(64)), /checksum/);
  const expected = packNativeNpm(assets, dest, digest);
  const deps = {};
  for (const [host] of targets) {
    const [osName, cpu] = host.split('-');
    const files = readCandidateTarFiles(fs.readFileSync(path.join(dest, `axonflux-cdr3po-${host}-${pkg.version}.tgz`)));
    const manifest = JSON.parse(files.get('package.json').bytes);
    assert.equal(manifest.name, `${cli}-${host}`);
    assert.equal(manifest.version, pkg.version);
    assert.deepEqual(manifest.cpu, [cpu]);
    assert.deepEqual(manifest.os, [osName]);
    assert.deepEqual(manifest.libc, osName === 'linux' ? ['glibc'] : undefined);
    assert.equal(files.size, 7);
    for (const tool of ['cdr3po', 'compare-trust4']) {
      const entry = files.get(`bin/${tool}${osName === 'win32' ? '.exe' : ''}`);
      assert.ok(entry.mode & 0o100);
      assert.equal(entry.bytes.length, 128);
    }
    deps[manifest.name] = pkg.version;
  }
  const launcher = path.join(dest, `axonflux-cdr3po-${pkg.version}.tgz`);
  const files = readCandidateTarFiles(fs.readFileSync(launcher));
  const manifest = JSON.parse(files.get('package.json').bytes);
  assert.deepEqual(manifest.optionalDependencies, deps);
  assert.deepEqual(manifest.dependencies, { [sdk]: pkg.version });
  assert.deepEqual([...files.keys()].sort(), ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md',
    'bin/cdr3po.mjs', 'bin/compare-trust4.mjs', 'bin/launch.mjs', 'package.json']);
  fs.mkdirSync(path.join(tmp, 'release-artifact'));
  const env = { ACCEPTED_VERSION: pkg.version, EXPECTED_NPM_SUMS: expected,
    ACCEPTED_TARBALL_SHA256: sha('sdk'), TARBALL: `./release-artifact/axonflux-cdr3po-wasm-${pkg.version}.tgz` };
  fs.writeFileSync(path.join(tmp, env.TARBALL), 'sdk');
  const plan = releasePlan(env, tmp);
  assert.deepEqual(plan.map(p => p.name), [...Object.keys(deps), sdk, cli]);
  assert.ok(plan.every(p => p.file.startsWith('./') && p.version === pkg.version));
  assert.throws(() => releasePlan({ ...env, ACCEPTED_TARBALL_SHA256: sha('wrong') }, tmp));
  assert.throws(() => releasePlan({ ...env, TARBALL: env.TARBALL.slice(2) }, tmp));
  fs.appendFileSync(launcher, 'changed');
  assert.throws(() => verifyNativeNpm(dest, expected), /checksum mismatch/);
});

function registry(seeded = true) {
  const plan = [...targets.map(([host]) => `${cli}-${host}`), sdk, cli].map(name => ({
    name, version: pkg.version, integrity: `sha512-${name}`,
  }));
  const metadata = new Map(seeded ? [[cli, { name: cli, versions: { '1.3.0': {} } }]] : []);
  const written = [];
  const lookup = name => metadata.get(name) ?? null;
  const write = ({ name, version, integrity }) => {
    written.push(name);
    metadata.set(name, { name, versions: { [version]: { dist: { integrity } } }, 'dist-tags': { latest: version } });
  };
  return { plan, lookup, write, written };
}

test('initial publish of brand-new scoped packages succeeds when all six return 404 or 0.0.0-stage placeholders', async () => {
  const { plan, lookup, write, written } = registry(false);
  await publishPackages(plan, lookup, write);
  assert.deepEqual(written, plan.map(p => p.name));

  const staged = registry(false);
  const stageMeta = new Map(staged.plan.map(p => [p.name, { name: p.name, versions: { '0.0.0-stage': {} }, 'dist-tags': { latest: '0.0.0-stage' } }]));
  const stagedWritten = [];
  await publishPackages(
    staged.plan,
    name => stageMeta.get(name) ?? null,
    ({ name, version, integrity }) => {
      stagedWritten.push(name);
      const prev = stageMeta.get(name);
      stageMeta.set(name, { name, versions: { ...prev.versions, [version]: { dist: { integrity } } }, 'dist-tags': { latest: version } });
    },
  );
  assert.deepEqual(stagedWritten, staged.plan.map(p => p.name));
});

test('a retry only publishes missing packages, and confirms each dependency before the CLI', async () => {
  const { plan, lookup, write, written } = registry();
  await assert.rejects(publishPackages(plan, lookup, pkg => {
    if (pkg.name !== sdk) write(pkg);
  }), /not visible/);
  assert.deepEqual(written, plan.slice(0, 4).map(p => p.name));
  await publishPackages(plan, lookup, write);
  await publishPackages(plan, lookup, write);
  assert.deepEqual(written, plan.map(p => p.name));
});

test('a conflicting existing SDK blocks all uploads before touching a platform package', async () => {
  const { plan, lookup, write, written } = registry();
  write({ ...plan[4], integrity: 'other' });
  await assert.rejects(publishPackages(plan, lookup, write), /published bytes differ/);
  assert.deepEqual(written, [sdk]);
});

test('polling waits for async npm registry visibility without hiding integrity conflicts', async () => {
  const { plan, lookup, write, written } = registry();
  const pending = new Map();
  const delays = [];
  const delayedLookup = name => {
    const entry = pending.get(name);
    if (entry && --entry.misses === 0) {
      pending.delete(name);
      write(entry.pkg);
    }
    return lookup(name);
  };
  await publishPackages(plan, delayedLookup, pkg => {
    pending.set(pkg.name, { pkg, misses: 3 });
  }, { pollDelaysMs: NPM_VISIBILITY_DELAYS_MS, sleep: ms => delays.push(ms) });
  assert.deepEqual(written, plan.map(p => p.name));
  assert.equal(delays.length, plan.length * 2);

  const conflict = registry();
  const conflictDelays = [];
  await assert.rejects(publishPackages(conflict.plan, conflict.lookup, pkg => {
    conflict.write({ ...pkg, integrity: 'sha512-wrong' });
  }, { pollDelaysMs: [100, 200], sleep: ms => conflictDelays.push(ms) }), /published bytes differ/);
  assert.deepEqual(conflictDelays, []);
});
