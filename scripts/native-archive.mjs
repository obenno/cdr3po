import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertAnnotation } from './smoke-provenance.mjs';

const root = path.resolve(import.meta.dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const { version } = readJson('package.json');
assert.match(version, /^\d+\.\d+\.\d+$/);
export const platforms = {
  'linux-x64': ['linux-x86_64', 'x86_64-unknown-linux-gnu'],
  'linux-arm64': ['linux-arm64', 'aarch64-unknown-linux-gnu'],
  'darwin-arm64': ['macos-arm64', 'aarch64-apple-darwin'],
  'win32-x64': ['windows-x86_64', 'x86_64-pc-windows-msvc'],
};
const host = `${process.platform}-${process.arch}`;
assert.ok(platforms[host], `Unsupported host: ${host}`);
const [platform, target] = platforms[host];
const name = `cdr3po-v${version}-${platform}`;
const windows = process.platform === 'win32';
const linux = process.platform === 'linux';
const python = windows ? 'python' : 'python3';
const container = path.join(import.meta.dirname, 'native-container.py');
const exe = (command) => windows ? `${command}.exe` : command;
const cleanEnv = windows ? { SystemRoot: process.env.SystemRoot } : {};
const linker = '/usr/bin/cc';
const fields = readJson('qualification/oracle/contract.json').comparator.fields;
const commands = ['cdr3po', 'compare-trust4'].map(exe);
const documents = ['README.md', 'LICENSE', 'LICENSES.md', 'NOTICE'];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function documentSource(file) {
  return path.join(root, file === 'README.md' ? 'docs/native/README.md' : file);
}

export function createArchive(bin, scratch) {
  const stage = path.join(scratch, name);
  fs.mkdirSync(stage);
  fs.chmodSync(stage, 0o755);
  for (const file of [...commands, ...documents]) {
    const executable = commands.includes(file);
    const source = executable ? path.join(bin, file) : documentSource(file);
    assert.ok(fs.lstatSync(source).isFile(), `Expected regular file: ${file}`);
    const destination = path.join(stage, file);
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(destination, executable ? 0o755 : 0o644);
  }
  const archive = path.join(scratch, `${name}.${windows ? 'zip' : 'tar.gz'}`);
  execFileSync(python, [container, 'pack', archive, stage]);
  return archive;
}

export function checkBinary(bytes, triple, command) {
  // Check file headers too: emulation can mask an incorrect target.
  let valid = false;
  if (triple === 'aarch64-apple-darwin') {
    valid = bytes.length >= 32 && bytes.readUInt32LE() === 0xfeedfacf &&
      bytes.readUInt32LE(4) === 0x0100000c && bytes.readUInt32LE(12) === 2;
  } else if (triple === 'x86_64-pc-windows-msvc') {
    const pe = bytes.length >= 64 ? bytes.readUInt32LE(60) : 0;
    valid = pe >= 64 && pe + 26 <= bytes.length && bytes.readUInt16LE() === 0x5a4d &&
      bytes.readUInt32LE(pe) === 0x4550 && bytes.readUInt16LE(pe + 4) === 0x8664 &&
      bytes.readUInt16LE(pe + 24) === 0x20b;
  } else {
    const machine = { 'x86_64-unknown-linux-gnu': 62, 'aarch64-unknown-linux-gnu': 183 }[triple];
    valid = bytes.length >= 64 && bytes.subarray(0, 6).equals(Buffer.from([0x7f, 69, 76, 70, 2, 1])) &&
      bytes.readUInt16LE(18) === machine;
  }
  assert.ok(valid, `${command}: wrong executable architecture for ${triple}`);
}

const glibcFloor = '2.27';
const linuxCpu = process.arch === 'arm64' ? 'generic' : 'x86-64';

// --sysroot alone can leave the host GCC's startup objects ahead of Bionic's.
// Select the CRT (-B) and libraries (-L) explicitly for the target binaries.
function linuxBuildEnv() {
  assert.ok(process.env.NATIVE_SYSROOT, 'Set NATIVE_SYSROOT to the output of scripts/native-sysroot.sh');
  const sysroot = fs.realpathSync(process.env.NATIVE_SYSROOT);
  const lib = path.join(sysroot, 'usr/lib', target.replace('-unknown', ''));
  for (const file of ['Scrt1.o', 'libc.so', 'libgcc_s.so']) {
    assert.ok(fs.statSync(path.join(lib, file)).isFile(), `Missing sysroot file: ${file}`);
  }
  return {
    ...process.env,
    [`CARGO_TARGET_${target.replaceAll('-', '_').toUpperCase()}_LINKER`]: linker,
    CARGO_ENCODED_RUSTFLAGS: [
      `-Ctarget-cpu=${linuxCpu}`, `-Clink-arg=--sysroot=${sysroot}`, `-Clink-arg=-B${lib}/`, `-Lnative=${lib}`,
    ].join('\x1f'),
  };
}

function checkGlibc(elf, command) {
  const needs = elf.split(/\n\n+/).filter((section) => section.startsWith('Version needs section ')).join('\n');
  const requirements = [...needs.matchAll(/\bName:\s+GLIBC_(.*?)\s+Flags:/g)];
  assert.ok(requirements.length, `${command}: missing glibc version requirements`);
  const floor = glibcFloor.split('.').map(Number);
  for (const [, version] of requirements) {
    assert.match(version, /^\d+\.\d+(?:\.\d+)?$/, `${command}: unrecognized glibc requirement GLIBC_${version}`);
    for (const [index, part] of version.split('.').map(Number).entries()) {
      const limit = floor[index] ?? 0;
      assert.ok(part <= limit, `${command}: requires GLIBC_${version}, exceeds glibc ${glibcFloor}`);
      if (part < limit) break;
    }
  }
}

export function extractArchive(archive, digest, destination) {
  const input = fs.readFileSync(archive);
  assert.equal(sha256(input), digest, 'Archive SHA-256 mismatch');
  const result = spawnSync(python, [container, 'extract', destination, name, ...commands, ...documents], { input });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `Archive inventory or extraction failed: ${result.stderr}`);
  const folder = path.join(destination, name);
  for (const file of documents) {
    assert.equal(sha256(fs.readFileSync(path.join(folder, file))), sha256(fs.readFileSync(documentSource(file))), file);
  }
  for (const command of commands) {
    checkBinary(fs.readFileSync(path.join(folder, command)), target, command);
    if (!linux) continue;
    const elf = execFileSync('/usr/bin/readelf', ['--version-info', '--wide', '--dynamic', path.join(folder, command)], {
      env: { LC_ALL: 'C' }, encoding: 'utf8',
    });
    assert.doesNotMatch(elf, /\((?:RPATH|RUNPATH)\)/, `${command}: embedded library search path`);
    checkGlibc(elf, command);
  }
  return folder;
}

// Each Ubuntu index pins both amd64 and arm64. The native runner selects its own image.
const ubuntuImages = [
  ['18.04', glibcFloor, '152dc042452c496007f07ca9127571cb9c29697f42acbfad72324b2bb2e43c98'],
  ['20.04', '2.31', '8feb4d8ca5354def3d8fce243717141ce31e2c428701f6682bd2fafe15388214'],
  ['22.04', '2.35', 'f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f'],
  ['24.04', '2.39', 'b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18'],
];

export function smokeCommands(folder, { image, glibc, osId, release, embeddedProfiles = false } = {}) {
  const mount = path.dirname(folder);
  const cwd = fs.mkdtempSync(path.join(mount, 'consumer files '));
  const docker = ['run', '--rm', '--network=none', '--read-only', '-v', `${mount}:${mount}:ro`, '-w', cwd];
  if (image) {
    assert.ok(linux);
    const inspect = (...args) => execFileSync('docker', [...docker, image, ...args], {
      encoding: 'utf8', timeout: 120_000,
    }).trim();
    assert.equal(inspect('getconf', 'GNU_LIBC_VERSION'), `glibc ${glibc}`);
    const info = inspect('cat', '/etc/os-release');
    assert.equal(info.match(/^ID="?([\w-]+)"?$/m)?.[1], osId);
    const version = info.match(/^VERSION_ID="?([\d.]+)"?$/m)?.[1];
    assert.equal(osId === 'rocky' ? version?.split('.')[0] : version, release);
    console.log(`Testing ${osId} ${version}, glibc ${glibc}`);
  }
  const reference = path.join(cwd, 'toy reference.fa');
  fs.copyFileSync(path.join(root, 'tests/fixtures/trust4_port_toy.fa'), reference);

  function run(command, args, failureCode) {
    const binary = path.join(folder, exe(command));
    const child = image
      ? spawnSync('docker', [...docker, '-e', 'PATH=', image, binary, ...args], { encoding: 'utf8', timeout: 60_000 })
      : spawnSync(binary, args, { cwd, encoding: 'utf8', env: { ...cleanEnv, PATH: '', LC_ALL: 'C' }, timeout: 15_000 });
    if (child.error) throw child.error;
    assert.equal(child.status, failureCode ? 1 : 0, `${command} exit status`);
    if (failureCode) {
      assert.equal(child.stdout, '');
      const error = JSON.parse(child.stderr);
      assert.equal(error.schema, 'cdr3po.error/1');
      assert.equal(error.code, failureCode);
      return;
    }
    assert.equal(child.stderr, '');
    assert.ok(child.stdout.trim(), `empty ${command} output`);
    return child.stdout;
  }

  const query = fs.readFileSync(reference, 'utf8').split('\n')[1];
  assert.equal(run('cdr3po', ['--version']).trim(), `cdr3po ${version}`);
  const record = JSON.parse(run('cdr3po', ['--record', query, reference]));
  assert.deepEqual(JSON.parse(run('cdr3po', ['--reference', reference, query])), record);
  assertAnnotation(record);
  assert.equal(record.provenance.cdr3poVersion, version);
  assert.equal(record.provenance.reference.rawSha256, sha256(fs.readFileSync(reference)));
  assert.equal(record.result.airr.sequence, query);
  assert.equal(record.result.vCall.id, 'IGHV-port*01');
  run('cdr3po', ['--record', '', reference], 'QUERY_REQUIRED');

  if (embeddedProfiles) {
    const humanRecord = JSON.parse(run('cdr3po', ['--profile', 'human-bcr', 'CAGGTGCAGCTGGTGGAGTCTGGG']));
    assertAnnotation(humanRecord, 'human-bcr');
    assert.equal(humanRecord.provenance.cdr3poVersion, version);
    assert.equal(humanRecord.result.vCall.id, 'IGHV3-11*01');
    const mouseRecord = JSON.parse(run('cdr3po', ['--profile', 'mouse-bcr', 'ACGT']));
    assertAnnotation(mouseRecord, 'mouse-bcr');
    assert.equal(mouseRecord.provenance.cdr3poVersion, version);
  }

  // Synthetic singleton and no-call AIRR row from tests/compare_trust4_cli.rs.
  const tsv = path.join(cwd, 'expected rows.tsv');
  const fasta = path.join(cwd, 'query input.fa');
  const header = ['sequence_id', ...fields];
  fs.writeFileSync(tsv, `${header.join('\t')}\nquery\tACNGT${'\t'.repeat(19)}F\n`);
  fs.writeFileSync(fasta, '>query\nACNGT\n');
  const args = ['--mode', 'singleton', tsv, fasta, reference];
  assert.equal(run('compare-trust4', args), 'Mode\tsingleton\nCompared 1 TRUST4 rows\n');
  fs.writeFileSync(fasta, '>query\nACGT\n');
  run('compare-trust4', args, 'ANNOTATION_FAILED');
}

export function checkOracle(summary) {
  assert.equal(summary.schema, 'cdr3po.golden-oracle-verification/1');
  assert.equal(summary.trust4Baseline, 'v1.1.10');
  assert.equal(summary.rows, 564);
  assert.equal(summary.fieldsPerRow, 20);
  assert.deepEqual(summary.comparedFields, fields, 'Compared fields differ from the oracle contract');
  assert.equal(summary.comparedFields.length, summary.fieldsPerRow);
  assert.deepEqual(Object.keys(summary.surfaces), ['cli']);
  const { rows, comparisons, mismatches } = summary.surfaces.cli;
  assert.deepEqual({ rows, comparisons, mismatches }, { rows: 564, comparisons: 11280, mismatches: 0 });
}

function runOracle(folder, references, scratch) {
  const bundlePath = 'qualification/oracle/golden/bundle-manifest.json';
  const bundle = readJson(bundlePath);
  const { trust4Baseline, suites } = bundle;
  assert.equal(trust4Baseline.commit, '4032f90b82b3cca6d56aaa7645cc7ee51dd3889c');
  const natural = suites['natural-v1'].rows;
  const ambiguity = suites['ambiguity-v1'].rows;
  assert.equal(natural, 300);
  assert.equal(ambiguity, 264);
  const result = spawnSync(process.execPath, [
    path.join(root, 'scripts/verify-golden-oracle.mjs'), '--surfaces', 'cli',
    '--cli-bin', path.join(folder, exe('cdr3po')), '--references-dir', references,
  ], { cwd: folder, encoding: 'utf8', timeout: 600_000,
    env: { ...cleanEnv, PATH: windows ? '' : '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: scratch, TEMP: scratch, TMP: scratch },
  });
  if (result.error) throw result.error;
  // The verifier can include query data in failure diagnostics. Keep logs aggregate only.
  const mismatch = result.stderr.match(/Oracle mismatch on surface cli \((\d+) field mismatches\)/);
  const reason = mismatch ? `${mismatch[1]} field mismatches` : 'check references, bundle integrity and CLI execution';
  assert.equal(result.status, 0, `Golden CLI verification failed for ${target}: ${reason}`);
  const summary = JSON.parse(result.stdout);
  checkOracle(summary);
  return {
    trust4Baseline, natural, ambiguity, ...summary.surfaces.cli, fields: summary.comparedFields,
    bundleSha256: sha256(fs.readFileSync(path.join(root, bundlePath))),
    references: Object.entries(bundle.references).map(([id, { rawSha256, compressedSha256 }]) =>
      ({ id, rawSha256, compressedSha256 })),
  };
}

function provenance() {
  if (process.env.NATIVE_TARGET) assert.equal(process.env.NATIVE_TARGET, target);
  for (const file of ['Cargo.toml', 'pixi.toml']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.equal(text.match(/^version = "([^"]+)"$/m)?.[1], version, `${file} version mismatch`);
  }
  const manifest = readJson('references/manifest.json');
  assert.equal(manifest.package.version, version);
  assert.equal(manifest.packageVersion, version);
  const command = (exe, ...args) => execFileSync(exe, args, { cwd: root, encoding: 'utf8' }).trim();
  const rustc = command('rustc', '-vV');
  assert.ok(rustc.split(/\r?\n/).includes(`host: ${target}`));
  const source = command('git', 'rev-parse', 'HEAD');
  const dirty = command('git', 'status', '--porcelain') !== '';
  if (process.env.GITHUB_ACTIONS) {
    assert.equal(source, process.env.GITHUB_SHA);
    assert.equal(dirty, false, 'Expected clean workflow checkout');
  }
  return {
    schema: 'cdr3po.native-dry-run/1', version, source, dirty, target,
    tag: process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : null,
    image: process.env.ImageOS ?? 'local', imageVersion: process.env.ImageVersion ?? null,
    glibc: linux ? command('getconf', 'GNU_LIBC_VERSION') : null, rustc, cargo: command('cargo', '--version'),
    linker: linux ? command(linker, '--version').split('\n')[0] : null,
    ...(linux && { minimumGlibc: glibcFloor, targetCpu: linuxCpu }),
    cargoLockSha256: sha256(fs.readFileSync(path.join(root, 'Cargo.lock'))),
    pixiLockSha256: sha256(fs.readFileSync(path.join(root, 'pixi.lock'))),
  };
}

export function checkTempDirectory(checkout, tmp, paths = path) {
  const relative = paths.relative(checkout, tmp);
  assert.ok(relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative),
    'Use a temporary directory outside the checkout');
}

function main(args) {
  assert.equal(args.length, 2, 'Usage: node scripts/native-archive.mjs <references-dir> <new-output-dir>');
  const [references, output] = args.map((arg) => path.resolve(arg));
  assert.ok(fs.statSync(references).isDirectory());
  assert.ok(!fs.existsSync(output), 'Refusing to replace previous output');
  const build = provenance();
  const tmp = fs.realpathSync(os.tmpdir());
  checkTempDirectory(fs.realpathSync(root), tmp);
  const scratch = fs.mkdtempSync(path.join(tmp, 'cdr3po-native-'));
  try {
    const targetDir = path.join(scratch, 'target');
    const buildEnv = { ...(linux ? linuxBuildEnv() : process.env), CDR3PO_EMBED_REFERENCES_DIR: references };
    execFileSync('cargo', ['build', '--locked', '--release', '--bins', '--target', target, '--target-dir', targetDir], {
      cwd: root, stdio: 'inherit', env: buildEnv,
    });
    const archive = createArchive(path.join(targetDir, target, 'release'), scratch);
    const digest = sha256(fs.readFileSync(archive));
    const folder = extractArchive(archive, digest, path.join(scratch, 'clean install'));
    smokeCommands(folder, { embeddedProfiles: true });
    const oracle = runOracle(folder, references, scratch);
    const filename = path.basename(archive);
    const evidence = {
      ...build, embeddedReferences: true, archive: { filename, bytes: fs.statSync(archive).size, sha256: digest },
      smoke: { cdr3po: 'passed', 'compare-trust4': 'passed' }, oracle,
    };
    fs.mkdirSync(output);
    const dest = path.join(output, filename);
    fs.copyFileSync(archive, dest, fs.constants.COPYFILE_EXCL);
    assert.equal(sha256(fs.readFileSync(dest)), digest, 'Output archive SHA-256 mismatch');
    fs.writeFileSync(path.join(output, 'SHA256SUMS'), `${digest}  ${filename}\n`, { flag: 'wx' });
    fs.writeFileSync(path.join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' });
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `digest=${digest}\n`);
    console.log(`${digest}  ${filename}`);
    console.log(`${filename}: both commands passed, ${oracle.comparisons} CLI comparisons, ${oracle.mismatches} mismatches`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function verifyDownload() {
  const { RUNNER_TEMP, EXPECTED, BASELINE_IMAGE } = process.env;
  const download = path.join(RUNNER_TEMP, 'downloaded');
  const filename = `${name}.${windows ? 'zip' : 'tar.gz'}`;
  assert.deepEqual(fs.readdirSync(download).sort(), ['SHA256SUMS', filename, 'evidence.json'].sort());
  const evidence = fs.readFileSync(path.join(download, 'evidence.json'));
  assert.ok(evidence.equals(fs.readFileSync(path.join(RUNNER_TEMP, 'native', 'evidence.json'))));
  assert.equal(JSON.parse(evidence).archive.sha256, EXPECTED);
  assert.equal(fs.readFileSync(path.join(download, 'SHA256SUMS'), 'utf8'), `${EXPECTED}  ${filename}\n`);
  const folder = extractArchive(path.join(download, filename), EXPECTED, path.join(RUNNER_TEMP, 'verified install'));
  if (!linux) return smokeCommands(folder, { embeddedProfiles: true });
  smokeLinuxDownload(folder, BASELINE_IMAGE);
}

export function smokeLinuxDownload(folder, rockyImage) {
  assert.ok(rockyImage, 'Missing Rocky Linux image');
  for (const [release, glibc, digest] of ubuntuImages) {
    smokeCommands(folder, {
      image: `docker.io/library/ubuntu@sha256:${digest}`, osId: 'ubuntu', release, glibc, embeddedProfiles: true,
    });
  }
  smokeCommands(folder, { image: rockyImage, osId: 'rocky', release: '9', glibc: '2.34', embeddedProfiles: true });
}

if (import.meta.main) {
  if (process.argv[2] === '--verify-download') verifyDownload();
  else main(process.argv.slice(2));
}
