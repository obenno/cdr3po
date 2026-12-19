import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const { version } = readJson('package.json');
assert.match(version, /^\d+\.\d+\.\d+$/);
const name = `cdr3po-v${version}-linux-x86_64`;
const target = 'x86_64-unknown-linux-gnu';
const linker = '/usr/bin/cc';
const fields = readJson('qualification/oracle/contract.json').comparator.fields;
const commands = ['cdr3po', 'compare-trust4'];
const documents = ['README.md', 'LICENSE', 'LICENSES.md', 'NOTICE', 'references/manifest.json'];
const tarEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function documentSource(file) {
  return path.join(root, file === 'README.md' ? 'docs/native/README.md' : file);
}

export function createArchive(bin, scratch) {
  const stage = path.join(scratch, name);
  fs.mkdirSync(stage);
  fs.mkdirSync(path.join(stage, 'references'));
  fs.chmodSync(stage, 0o755);
  fs.chmodSync(path.join(stage, 'references'), 0o755);
  for (const file of [...commands, ...documents]) {
    const executable = commands.includes(file);
    const source = executable ? path.join(bin, file) : documentSource(file);
    assert.ok(fs.lstatSync(source).isFile(), `Expected regular file: ${file}`);
    const destination = path.join(stage, file);
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(destination, executable ? 0o755 : 0o644);
  }
  const archive = path.join(scratch, `${name}.tar.gz`);
  execFileSync('tar', [
    '--format=ustar', '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner',
    '-czf', archive, '-C', scratch, name,
  ], { env: tarEnv });
  return archive;
}

export function extractArchive(archive, digest, destination) {
  // Inspect and extract the same byte snapshot. Only regular files and the two
  // known directories are permitted, including on a recheck after transfer.
  const input = fs.readFileSync(archive);
  assert.equal(sha256(input), digest, 'Archive SHA-256 mismatch');
  const listing = execFileSync('tar', ['--numeric-owner', '--quoting-style=escape', '-tvzf', '-'], {
    input, env: tarEnv, encoding: 'utf8',
  });
  const entries = listing.trimEnd().split('\n').map((line) => {
    const [mode, , , , , member, extra] = line.split(/\s+/);
    assert.equal(extra, undefined, 'Unexpected archive inventory entry');
    return `${mode} ${member}`;
  });
  assert.deepEqual(entries.sort(), [
    `drwxr-xr-x ${name}/`, `drwxr-xr-x ${name}/references/`,
    ...commands.map((file) => `-rwxr-xr-x ${name}/${file}`),
    ...documents.map((file) => `-rw-r--r-- ${name}/${file}`),
  ].sort(), 'Unexpected archive inventory or permissions');
  fs.mkdirSync(destination);
  execFileSync('tar', ['--no-same-owner', '-xpzf', '-'], { input, cwd: destination, env: tarEnv });
  const folder = path.join(destination, name);
  for (const file of documents) {
    assert.equal(sha256(fs.readFileSync(path.join(folder, file))), sha256(fs.readFileSync(documentSource(file))), file);
  }
  for (const command of commands) {
    const elf = fs.readFileSync(path.join(folder, command));
    // ELF64, little-endian, EM_X86_64. Execution alone can pass under emulation.
    assert.ok(elf.subarray(0, 6).equals(Buffer.from([0x7f, 69, 76, 70, 2, 1])) &&
      elf.length >= 64 && elf.readUInt16LE(18) === 62, `${command}: expected x86-64 ELF`);
    const dynamic = execFileSync('/usr/bin/readelf', ['-dW', path.join(folder, command)], {
      env: tarEnv, encoding: 'utf8',
    });
    assert.doesNotMatch(dynamic, /\((?:RPATH|RUNPATH)\)/, `${command}: embedded library search path`);
  }
  return folder;
}

export function smokeCommands(folder) {
  const cwd = path.join(path.dirname(folder), 'consumer files');
  fs.mkdirSync(cwd);
  const reference = path.join(cwd, 'toy reference.fa');
  fs.copyFileSync(path.join(root, 'tests/fixtures/trust4_port_toy.fa'), reference);

  function run(command, args, failureCode) {
    const child = spawnSync(path.join(folder, command), args, {
      cwd, encoding: 'utf8', env: { PATH: '', LC_ALL: 'C' }, timeout: 15_000,
    });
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
  const record = JSON.parse(run('cdr3po', ['--record', query, reference]));
  assert.equal(record.schema, 'cdr3po.annotation/2');
  assert.equal(record.result.airr.sequence, query);
  assert.equal(record.result.vCall.id, 'IGHV-port*01');
  assert.equal(record.provenance.qualification.status, 'unqualified');
  assert.equal(record.provenance.qualification.reason, 'CUSTOM_REFERENCE');
  run('cdr3po', ['--record', '', reference], 'QUERY_REQUIRED');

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
    '--cli-bin', path.join(folder, 'cdr3po'), '--references-dir', references,
  ], { cwd: folder, encoding: 'utf8', env: { ...tarEnv, TMPDIR: scratch }, timeout: 600_000 });
  if (result.error) throw result.error;
  // The verifier can include query data in failure diagnostics. Keep logs aggregate only.
  assert.equal(result.status, 0, `Golden CLI verification failed for ${target}; check reference digests and comparisons`);
  const summary = JSON.parse(result.stdout);
  checkOracle(summary);
  return {
    trust4Baseline, natural, ambiguity, fields, ...summary.surfaces.cli,
    bundleSha256: sha256(fs.readFileSync(path.join(root, bundlePath))),
    references: Object.entries(bundle.references).map(([id, { rawSha256, compressedSha256 }]) =>
      ({ id, rawSha256, compressedSha256 })),
  };
}

function provenance() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
  for (const file of ['Cargo.toml', 'pixi.toml']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.equal(text.match(/^version = "([^"]+)"$/m)?.[1], version, `${file} version mismatch`);
  }
  const manifest = readJson('references/manifest.json');
  assert.equal(manifest.package.version, version);
  assert.equal(manifest.packageVersion, version);
  const command = (exe, ...args) => execFileSync(exe, args, { cwd: root, encoding: 'utf8' }).trim();
  const rustc = command('rustc', '-vV');
  assert.ok(rustc.includes(`host: ${target}\n`));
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
    glibc: command('getconf', 'GNU_LIBC_VERSION'), rustc, cargo: command('cargo', '--version'),
    linker: command(linker, '--version').split('\n')[0],
    cargoLockSha256: sha256(fs.readFileSync(path.join(root, 'Cargo.lock'))),
    pixiLockSha256: sha256(fs.readFileSync(path.join(root, 'pixi.lock'))),
  };
}

function main(args) {
  assert.equal(args.length, 2, 'Usage: pixi run --locked node scripts/native-archive.mjs <references-dir> <new-output-dir>');
  const [references, output] = args.map((arg) => path.resolve(arg));
  assert.ok(fs.statSync(references).isDirectory());
  assert.ok(!fs.existsSync(output), 'Refusing to replace previous output');
  const build = provenance();
  const tmp = fs.realpathSync(os.tmpdir());
  assert.ok(tmp !== root && !tmp.startsWith(`${root}/`), 'Use a temporary directory outside the checkout');
  const scratch = fs.mkdtempSync(path.join(tmp, 'cdr3po-native-'));
  try {
    const targetDir = path.join(scratch, 'target');
    // Pixi's default Conda linker embeds the absolute build environment in RUNPATH.
    execFileSync('cargo', ['build', '--locked', '--release', '--bins', '--target', target, '--target-dir', targetDir], {
      cwd: root, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER: linker },
    });
    const archive = createArchive(path.join(targetDir, target, 'release'), scratch);
    const digest = sha256(fs.readFileSync(archive));
    const folder = extractArchive(archive, digest, path.join(scratch, 'clean install'));
    smokeCommands(folder);
    const oracle = runOracle(folder, references, scratch);
    const filename = path.basename(archive);
    const evidence = {
      ...build, archive: { filename, bytes: fs.statSync(archive).size, sha256: digest },
      smoke: { cdr3po: 'passed', 'compare-trust4': 'passed' }, oracle,
    };
    fs.mkdirSync(output);
    const dest = path.join(output, filename);
    fs.copyFileSync(archive, dest, fs.constants.COPYFILE_EXCL);
    assert.equal(sha256(fs.readFileSync(dest)), digest, 'Output archive SHA-256 mismatch');
    fs.writeFileSync(path.join(output, 'SHA256SUMS'), `${digest}  ${filename}\n`, { flag: 'wx' });
    fs.writeFileSync(path.join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' });
    console.log(`${filename}: both commands passed, ${oracle.comparisons} CLI comparisons, ${oracle.mismatches} mismatches`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) main(process.argv.slice(2));
