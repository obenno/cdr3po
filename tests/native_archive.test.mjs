import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkBinary, checkOracle, checkTempDirectory, createArchive, extractArchive, smokeCommands,
} from '../scripts/native-archive.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
const name = `cdr3po-v${version}-linux-x86_64`;

test('temporary directories must be outside the checkout on POSIX and Windows', () => {
  for (const [paths, checkout] of [[path.posix, '/work/repo'], [path.win32, 'C:\\work\\repo']]) {
    for (const child of ['', 'tmp', '..name']) {
      const tmp = paths.join(checkout, child);
      assert.throws(() => checkTempDirectory(checkout, tmp, paths), /outside the checkout/, tmp);
    }
    checkTempDirectory(checkout, paths.dirname(checkout), paths);
    checkTempDirectory(checkout, `${checkout}-other`, paths);
  }
  assert.throws(() => checkTempDirectory('C:\\work\\repo', 'c:\\WORK\\repo\\tmp', path.win32), /outside the checkout/);
  checkTempDirectory('C:\\work\\repo', 'D:\\work\\repo\\tmp', path.win32);
});

test('foreign executables and mislabeled architectures fail the native target gate', () => {
  const elf = fs.readFileSync('/usr/bin/true');
  for (const target of ['aarch64-unknown-linux-gnu', 'aarch64-apple-darwin', 'x86_64-pc-windows-msvc']) {
    assert.throws(() => checkBinary(elf, target, 'cdr3po'), /architecture/);
  }
  const pe = Buffer.alloc(256);
  pe.write('MZ');
  pe.writeUInt32LE(128, 60);
  pe.write('PE', 128);
  pe.writeUInt16LE(0x8664, 132);
  pe.writeUInt16LE(0x20b, 152);
  checkBinary(pe, 'x86_64-pc-windows-msvc', 'cdr3po.exe');
  pe.writeUInt16LE(0xaa64, 132);
  assert.throws(() => checkBinary(pe, 'x86_64-pc-windows-msvc', 'cdr3po.exe'), /architecture/);

  const macho = Buffer.alloc(32);
  macho.writeUInt32LE(0xfeedfacf, 0);
  macho.writeUInt32LE(0x0100000c, 4);
  macho.writeUInt32LE(2, 12);
  checkBinary(macho, 'aarch64-apple-darwin', 'cdr3po');
  macho.writeUInt32LE(0x01000007, 4);
  assert.throws(() => checkBinary(macho, 'aarch64-apple-darwin', 'cdr3po'), /architecture/);
});

function compileCommand(file, symbol, ...flags) {
  // Skip the host's __libc_start_main and link the chosen symbol without calling it.
  execFileSync('/usr/bin/cc', ['-x', 'c', '-', '-nostartfiles', '-Wl,-e,entry', ...flags, '-o', file], {
    input: `#define _GNU_SOURCE
      #include <unistd.h>
      #include <sys/stat.h>
      extern void __libc_fatal(const char *);
      void *required = ${symbol};
      void entry(void) { _exit(0); }`,
  });
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native archive test '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  // x86-64: copy_file_range needs GLIBC_2.27 and _exit needs GLIBC_2.2.5.
  compileCommand(path.join(bin, 'cdr3po'), 'copy_file_range');
  fs.copyFileSync(path.join(bin, 'cdr3po'), path.join(bin, 'compare-trust4'));
  return { dir, bin };
}

test('archive includes only the two commands, native instructions and notices', (t) => {
  const { dir, bin } = fixture(t);
  fs.writeFileSync(path.join(bin, 'human-bcr@1.fa.gz'), 'excluded');
  const archive = createArchive(bin, dir);
  assert.equal(path.basename(archive), `${name}.tar.gz`);
  const unpack = path.join(dir, 'unpack');
  fs.mkdirSync(unpack);
  execFileSync('tar', ['-xpzf', archive, '-C', unpack]);
  assert.deepEqual(fs.readdirSync(unpack), [name]);
  const folder = path.join(unpack, name);
  assert.deepEqual(fs.readdirSync(folder, { recursive: true }).sort(), [
    'LICENSE', 'LICENSES.md', 'NOTICE', 'README.md', 'cdr3po', 'compare-trust4',
  ]);
  for (const file of ['LICENSE', 'LICENSES.md', 'NOTICE']) {
    assert.deepEqual(fs.readFileSync(path.join(folder, file)), fs.readFileSync(path.join(root, file)));
  }
  for (const exe of ['cdr3po', 'compare-trust4']) {
    assert.equal(fs.statSync(path.join(folder, exe)).mode & 0o777, 0o755);
  }
  assert.match(fs.readFileSync(path.join(folder, 'README.md'), 'utf8'), /\bcdr3po --record/);
});

const checksum = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('verification stops before extraction on missing or changed archive bytes', (t) => {
  const { dir, bin } = fixture(t);
  const archive = createArchive(bin, dir);
  const digest = checksum(archive);
  const destination = path.join(dir, 'clean install');
  fs.appendFileSync(archive, 'modified');
  assert.throws(() => extractArchive(archive, digest, destination), /SHA-256/);
  fs.unlinkSync(archive);
  assert.throws(() => extractArchive(archive, digest, destination), /ENOENT/);
  assert.ok(!fs.existsSync(destination));
});

test('an unexpected reference is rejected even with a fresh checksum', (t) => {
  const { dir, bin } = fixture(t);
  const archive = createArchive(bin, dir);
  fs.mkdirSync(path.join(dir, name, 'references'), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'references', 'mouse-bcr@1.fa.gz'), 'excluded');
  execFileSync('tar', ['-czf', archive, '-C', dir, name]);
  assert.throws(() => extractArchive(archive, checksum(archive), path.join(dir, 'clean install')), /inventory/);
});

test('both extracted commands must be Linux x86-64 executables', (t) => {
  const { dir, bin } = fixture(t);
  const file = path.join(bin, 'compare-trust4');
  const bytes = fs.readFileSync(file);
  bytes.writeUInt16LE(183, 18); // ELF e_machine = AArch64
  fs.writeFileSync(file, bytes);
  const archive = createArchive(bin, dir);
  assert.throws(() => extractArchive(archive, checksum(archive), path.join(dir, 'clean install')), /compare-trust4.*x86_64/);
});

test('extraction rejects a comparator requiring newer symbols than glibc 2.27', (t) => {
  const { dir, bin } = fixture(t);
  compileCommand(path.join(bin, 'compare-trust4'), 'statx');
  const archive = createArchive(bin, dir);
  assert.throws(() => extractArchive(archive, checksum(archive), path.join(dir, 'clean install')),
    /compare-trust4.*GLIBC_2\.28.*2\.27/);
});

test('extraction rejects private glibc symbols even alongside compatible ones', (t) => {
  const { dir, bin } = fixture(t);
  compileCommand(path.join(bin, 'cdr3po'), '__libc_fatal');
  const archive = createArchive(bin, dir);
  assert.throws(() => extractArchive(archive, checksum(archive), path.join(dir, 'clean install')),
    /cdr3po.*unrecognized.*GLIBC_PRIVATE/);
});

test('extraction requires explicit glibc version needs', (t) => {
  const { dir, bin } = fixture(t);
  execFileSync('/usr/bin/cc', ['-x', 'c', '-', '-nostdlib', '-Wl,-e,entry', '-o', path.join(bin, 'cdr3po')],
    { input: 'void entry(void) {}' });
  const archive = createArchive(bin, dir);
  assert.throws(() => extractArchive(archive, checksum(archive), path.join(dir, 'clean install')),
    /cdr3po.*missing glibc/);
});

test('the consumer must not search the build environment for shared libraries', (t) => {
  const { dir, bin } = fixture(t);
  compileCommand(path.join(bin, 'cdr3po'), 'copy_file_range', '-Wl,-rpath,/build/.pixi/lib');
  const archive = createArchive(bin, dir);
  assert.throws(() => extractArchive(archive, checksum(archive), path.join(dir, 'clean install')), /cdr3po.*search path/);
});

test('a zero exit without an annotation cannot pass the extracted CLI smoke', (t) => {
  const { dir, bin } = fixture(t);
  const archive = createArchive(bin, dir);
  const folder = extractArchive(archive, checksum(archive), path.join(dir, 'clean install'));
  assert.throws(() => smokeCommands(folder), /empty cdr3po output/);
});

function cliOracleFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli oracle '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = 'scripts/verify-golden-oracle.mjs';
  const metadata = 'npm/src/metadata.ts';
  for (const file of [script, metadata, 'package.json']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  }
  fs.symlinkSync(path.join(root, 'qualification'), path.join(dir, 'qualification'), 'dir');
  return {
    dir,
    run() {
      const result = spawnSync(process.execPath, [script, '--surfaces', 'cli', '--references-dir', dir], {
        cwd: dir, encoding: 'utf8',
      });
      assert.equal(result.status, 1);
      return result.stderr;
    },
  };
}

test('CLI golden oracle reaches reference checks with absent or stale npm/dist', (t) => {
  const { dir, run } = cliOracleFixture(t);
  assert.match(run(), /Missing reference for human-bcr@1/);
  fs.mkdirSync(path.join(dir, 'npm/dist'));
  fs.writeFileSync(path.join(dir, 'npm/dist/index.js'), 'throw new Error("stale dist loaded");');
  assert.match(run(), /Missing reference for human-bcr@1/);
});

test('CLI golden oracle requires one revision 5 descriptor per profile before checking references', (t) => {
  const { dir, run } = cliOracleFixture(t);
  const metadata = path.join(dir, 'npm/src/metadata.ts');
  const schema = 'cdr3po.compatibility-profile/2';
  const mouse = { schema, id: 'mouse-bcr', revision: 5 };
  const human = { schema, id: 'human-bcr', revision: 5 };
  const writeProfiles = profiles => fs.writeFileSync(metadata,
    `export const COMPATIBILITY_PROFILES = ${JSON.stringify(profiles)};`);
  writeProfiles([human, mouse]);
  assert.match(run(), /Missing reference for human-bcr@1/);
  for (const profiles of [
    [mouse],
    [human, human, mouse],
    [{ schema, id: human.id }, mouse],
    [{ ...human, revision: 4 }, mouse],
    [{ ...human, revision: '5' }, mouse],
  ]) {
    writeProfiles(profiles);
    assert.match(run(), /Invalid .*human-bcr/);
  }
});

test('native evidence requires the ordered CLI fields, full comparison count and zero mismatches', () => {
  const { comparator } = JSON.parse(fs.readFileSync(path.join(root, 'qualification/oracle/contract.json')));
  const summary = {
    schema: 'cdr3po.golden-oracle-verification/1', trust4Baseline: 'v1.1.10', rows: 564,
    fieldsPerRow: 20, comparedFields: comparator.fields,
    surfaces: { cli: { rows: 564, comparisons: 11280, mismatches: 0 } },
  };
  checkOracle(summary);
  for (const comparedFields of [[...comparator.fields].reverse(), ['other', ...comparator.fields.slice(1)]]) {
    assert.throws(() => checkOracle({ ...summary, comparedFields }), { code: 'ERR_ASSERTION' });
  }
  for (const change of [{ mismatches: 1 }, { comparisons: 11279 }, { rows: 563 }]) {
    const cli = { ...summary.surfaces.cli, ...change };
    assert.throws(() => checkOracle({ ...summary, surfaces: { cli } }), { code: 'ERR_ASSERTION' });
  }
  assert.throws(() => checkOracle({ ...summary, surfaces: { direct: summary.surfaces.cli } }), { code: 'ERR_ASSERTION' });
});
