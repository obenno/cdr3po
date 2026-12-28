import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const source = path.resolve(import.meta.dirname, '../npm/cli');
const version = '1.4.0';
const sdk = '@axonflux/cdr3po-wasm';
const platforms = ['linux-x64', 'linux-arm64', 'darwin-arm64', 'win32-x64'];
const commands = ['cdr3po', 'compare-trust4'];
const host = `${process.platform}-${process.arch}`;
const native = `@axonflux/cdr3po-${host}`;
const windows = process.platform === 'win32';
const hostTest = platforms.includes(host) ? test : test.skip;

function manifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
}

test('public CLI pins the SDK and each native package without install scripts', () => {
  const pkg = manifest(source);
  assert.equal(pkg.name, '@axonflux/cdr3po');
  assert.equal(pkg.version, version);
  assert.equal(pkg.engines.node, '>=22');
  assert.equal(pkg.publishConfig.access, 'public');
  assert.deepEqual(pkg.dependencies, { [sdk]: version });
  assert.deepEqual(pkg.optionalDependencies, Object.fromEntries(
    platforms.map((platform) => [`@axonflux/cdr3po-${platform}`, version]),
  ));
  assert.deepEqual(Object.keys(pkg.bin).sort(), commands);
  for (const command of commands) {
    const shim = path.join(source, pkg.bin[command]);
    assert.match(fs.readFileSync(shim, 'utf8'), /^#!\/usr\/bin\/env node\r?\n/);
    if (!windows) fs.accessSync(shim, fs.constants.X_OK);
  }
  for (const hook of ['preinstall', 'install', 'postinstall']) assert.equal(pkg.scripts?.[hook], undefined);
  for (const file of ['LICENSE', 'LICENSES.md', 'NOTICE']) assert.ok(pkg.files.includes(file), file);
});

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'npm launcher #')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const modules = path.join(dir, 'install', 'node_modules');
  const cli = path.join(modules, '@axonflux/cdr3po');
  const platform = path.join(modules, native);
  const wasm = path.join(cli, 'node_modules', sdk);
  const references = path.join(wasm, 'references');
  fs.cpSync(source, cli, { recursive: true });
  fs.mkdirSync(references, { recursive: true });
  fs.mkdirSync(path.join(wasm, 'npm/dist'), { recursive: true });
  fs.writeFileSync(path.join(wasm, 'package.json'), JSON.stringify({
    name: sdk, version, type: 'module', exports: { '.': { import: './npm/dist/index.js' } },
  }));
  fs.writeFileSync(path.join(wasm, 'npm/dist/index.js'), 'throw Error("SDK was evaluated");');
  fs.mkdirSync(path.join(platform, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(platform, 'package.json'), JSON.stringify({ name: native, version }));

  // Use the running Node executable as a portable stand-in for each native command.
  const bin = manifest(cli).bin;
  for (const command of commands) {
    const exe = path.join(platform, 'bin', command + (windows ? '.exe' : ''));
    if (windows) fs.copyFileSync(process.execPath, exe);
    else fs.symlinkSync(process.execPath, exe);
  }
  const script = path.join(dir, 'inspect args.mjs');
  fs.writeFileSync(script, `
    import { readFileSync } from 'node:fs';
    console.log(JSON.stringify({ exe: process.argv0, args: process.argv.slice(2),
      references: process.env.CDR3PO_REFERENCES_DIR, input: readFileSync(0, 'utf8') }));
    console.error('native diagnostic');
    process.exitCode = 23;
  `);
  const env = { ...process.env };
  delete env.NODE_PATH;
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'CDR3PO_REFERENCES_DIR') delete env[key];
  }
  function run(command, args = []) {
    const result = spawnSync(process.execPath, [path.join(cli, bin[command]), script, ...args], {
      cwd: dir, env, input: 'native input', encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  }
  return { dir, env, platform, references, run, script, shim: path.join(cli, bin.cdr3po), wasm };
}

test('unsupported hosts get a diagnostic with supported targets', (t) => {
  const { dir, env, shim } = fixture(t);
  const arch = `data:text/javascript,Object.defineProperty(process,'arch',{value:'unsupported'})`;
  const result = spawnSync(process.execPath, ['--import', arch, shim], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unsupported platform .*unsupported.*Linux.*macOS.*Windows/);
});

hostTest('both commands resolve installed packs and preserve paths, streams and status outside the install', (t) => {
  const { platform, references, run } = fixture(t);
  const args = ['--reference', 'a path/with $HOME & spaces.fa', '--', '"quoted"', 'α', ''];
  for (const command of commands) {
    const result = run(command, args);
    assert.equal(result.status, 23, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      exe: path.join(platform, 'bin', command + (windows ? '.exe' : '')),
      args, references, input: 'native input',
    });
    assert.equal(result.stderr.trim(), 'native diagnostic');
  }
});

hostTest('the caller controls CDR3PO_REFERENCES_DIR, even if explicitly empty', (t) => {
  const { env, run } = fixture(t);
  for (const value of ['../pinned packs', '']) {
    env[windows ? 'Cdr3po_References_Dir' : 'CDR3PO_REFERENCES_DIR'] = value;
    const result = run('cdr3po');
    assert.equal(result.status, 23, result.stderr);
    assert.equal(JSON.parse(result.stdout).references, value);
  }
});

hostTest('an omitted native package reports how to reinstall and never searches PATH', (t) => {
  const { env, platform, run } = fixture(t);
  fs.unlinkSync(path.join(platform, 'package.json'));
  env.PATH = path.join(platform, 'bin');
  const result = run('cdr3po');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.includes(`${native}@${version}`), result.stderr);
  assert.match(result.stderr, /--include=optional/);
});

for (const name of [native, sdk]) {
  hostTest(`a mismatched ${name} version fails before executing either tool`, (t) => {
    const { platform, run, wasm } = fixture(t);
    const dir = name === native ? platform : wasm;
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...manifest(dir), version: '1.2.0' }));
    const result = run('compare-trust4');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(`${name}@${version}`), result.stderr);
    assert.match(result.stderr, /1\.2\.0/);
  });
}

hostTest('launcher forwards termination and exits with the child signal', { skip: windows }, async (t) => {
  const { dir, env, script, shim } = fixture(t);
  fs.writeFileSync(script, `
    process.on('SIGTERM', () => process.kill(process.pid, 'SIGINT'));
    setTimeout(() => process.exit(2), 5000);
    console.log('ready');
  `);
  const child = spawn(process.execPath, [shim, script], { cwd: dir, env });
  child.stdout.once('data', () => child.kill('SIGTERM'));
  assert.deepEqual(await once(child, 'close'), [null, 'SIGINT']);
});
