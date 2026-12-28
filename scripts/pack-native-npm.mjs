// Pack the exact executables extracted from verified GitHub release assets.
// The separately sealed SDK is never assembled or copied by this script.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readCandidateTarFiles } from '../qualification/candidate/pack-tar.mjs';
import { checkBinary, platforms } from './native-archive.mjs';
import { verifyAssets } from './native-release.mjs';
import sdk from '../package.json' with { type: 'json' };
import cli from '../npm/cli/package.json' with { type: 'json' };

const root = path.resolve(import.meta.dirname, '..');
const notices = ['LICENSE', 'LICENSES.md', 'NOTICE'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const tarName = name => `${name.slice(1).replace('/', '-')}-${sdk.version}.tgz`;
export const hosts = Object.keys(platforms);

export function platformPackage(host) {
  assert.ok(Object.hasOwn(platforms, host), `Unsupported platform: ${host}`);
  const [osName, cpu] = host.split('-');
  return {
    name: `@axonflux/cdr3po-${host}`, version: sdk.version,
    description: `Native ${host} commands for @axonflux/cdr3po. For research use only.`,
    os: [osName], cpu: [cpu], ...(osName === 'linux' && { libc: ['glibc'] }),
    license: sdk.license, repository: sdk.repository, homepage: sdk.homepage,
    publishConfig: { access: 'public' }, files: ['bin', ...notices],
  };
}

function validateNames() {
  assert.equal(cli.name, '@axonflux/cdr3po');
  assert.equal(sdk.name, '@axonflux/cdr3po-wasm');
  assert.equal(cli.version, sdk.version);
  assert.deepEqual(cli.dependencies, { [sdk.name]: sdk.version });
  assert.deepEqual(cli.optionalDependencies,
    Object.fromEntries(hosts.map(host => [platformPackage(host).name, sdk.version])));
  assert.deepEqual(Object.keys(cli.bin).sort(), ['cdr3po', 'compare-trust4']);
  assert.equal(cli.scripts, undefined, 'launcher must not download binaries or run install hooks');
}

function pack(dir, dest, manifest, payload) {
  fs.mkdirSync(dir);
  const paths = ['package.json', ...notices, ...payload.keys()];
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const name of notices) fs.copyFileSync(path.join(root, name), path.join(dir, name));
  for (const [name, bytes] of payload) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const executable = name.startsWith('bin/') || Object.values(manifest.bin ?? {}).includes(name);
    fs.writeFileSync(target, bytes, { mode: executable ? 0o755 : 0o644, flag: 'wx' });
  }
  execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--silent', '--pack-destination', dest], { cwd: dir });
  const filename = tarName(manifest.name);
  const bytes = fs.readFileSync(path.join(dest, filename));
  const files = readCandidateTarFiles(bytes, { allowedPaths: paths });
  assert.deepEqual([...files.keys()].sort(), paths.sort(), `Unexpected files in ${filename}`);
  for (const name of paths) {
    const { bytes: payloadBytes, mode } = files.get(name);
    assert.ok(payloadBytes.equals(fs.readFileSync(path.join(dir, name))), `${filename}: ${name} changed`);
    if (name.startsWith('bin/') && name !== 'bin/launch.mjs') assert.ok(mode & 0o100, `${name} is not executable`);
  }
  return `${digest(bytes)}  ${filename}\n`;
}

function packPlatform(host, archive, scratch, dest) {
  const [platform, triple] = platforms[host];
  const name = `cdr3po-v${sdk.version}-${platform}`;
  const commands = ['cdr3po', 'compare-trust4'].map(cmd => host.startsWith('win32-') ? `${cmd}.exe` : cmd);
  const folder = path.join(scratch, host);
  execFileSync('python3', [path.join(root, 'scripts/native-container.py'), 'extract', folder, name,
    ...commands, 'README.md', ...notices], { input: archive });
  const payload = new Map();
  for (const command of commands) {
    const bytes = fs.readFileSync(path.join(folder, name, command));
    checkBinary(bytes, triple, command);
    payload.set(`bin/${command}`, bytes);
  }
  payload.set('README.md', Buffer.from(`# ${platformPackage(host).name}\n\nInstall \`@axonflux/cdr3po\` to select this native package automatically.\n\ncdr3po is for research use only and is not validated for clinical diagnosis or treatment.\n`));
  return pack(path.join(scratch, `package-${host}`), dest, platformPackage(host), payload);
}

export function packNativeNpm(assets, dest, expected, hostOnly = false) {
  validateNames();
  const selected = hostOnly ? [`${process.platform}-${process.arch}`] : hosts;
  if (!hostOnly) verifyAssets(assets, sdk.version, expected);
  const sums = fs.readFileSync(path.join(assets, 'SHA256SUMS'), 'utf8').split('\n');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cdr3po-npm-'));
  try {
    fs.mkdirSync(dest);
    const lines = selected.map(host => {
      const [platform] = platforms[host];
      const filename = `cdr3po-v${sdk.version}-${platform}.${host.startsWith('win32-') ? 'zip' : 'tar.gz'}`;
      const archive = fs.readFileSync(path.join(assets, filename));
      assert.ok(sums.includes(`${digest(archive)}  ${filename}`), `Missing or changed ${filename}`);
      return packPlatform(host, archive, scratch, dest);
    });
    const launcher = path.join(root, 'npm/cli');
    const payload = new Map();
    for (const name of ['README.md', 'bin/launch.mjs', ...Object.values(cli.bin)]) {
      const file = path.join(launcher, name);
      assert.ok(fs.lstatSync(file).isFile() && /^(?:README\.md|bin\/[\w-]+\.mjs)$/.test(name),
        `Unexpected launcher source: ${name}`);
      payload.set(name, fs.readFileSync(file));
    }
    lines.push(pack(path.join(scratch, 'cli'), dest, cli, payload));
    const manifest = lines.join('');
    fs.writeFileSync(path.join(dest, 'SHA256SUMS'), manifest, { flag: 'wx' });
    return digest(manifest);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function verifyNativeNpm(dir, expected) {
  validateNames();
  const packages = [...hosts.map(platformPackage), cli];
  const names = packages.map(pkg => tarName(pkg.name));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['SHA256SUMS', ...names].sort());
  const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8');
  assert.equal(digest(sums), expected, 'Native npm handoff checksum mismatch');
  assert.equal(sums, names.map(name => {
    const file = path.join(dir, name);
    assert.ok(fs.lstatSync(file).isFile());
    return `${digest(fs.readFileSync(file))}  ${name}\n`;
  }).join(''), 'Native npm package checksum mismatch');
  return packages;
}

if (import.meta.main) {
  const [input, output, flag] = process.argv.slice(2);
  assert.ok(input && output && (!flag || flag === '--host-only'),
    'Usage: npm run pack:cli -- ASSETS NEW_OUTPUT_DIR [--host-only]');
  const sums = packNativeNpm(path.resolve(input), path.resolve(output), process.env.EXPECTED_SUMS, flag === '--host-only');
  if (!flag) verifyNativeNpm(output, sums);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `sums=${sums}\n`);
  console.log(`Native npm SHA256SUMS: ${sums}`);
}
