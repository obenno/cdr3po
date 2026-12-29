import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RELEASE_VISIBILITY_DELAYS_MS, stageNative, verifyAssets, publishNative } from '../scripts/native-release.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
const source = 'a'.repeat(40);
const tag = `v${version}`;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const matrix = [
  ['linux_x86_64', 'x86_64-unknown-linux-gnu', 'linux-x86_64.tar.gz'],
  ['linux_arm64', 'aarch64-unknown-linux-gnu', 'linux-arm64.tar.gz'],
  ['macos_arm64', 'aarch64-apple-darwin', 'macos-arm64.tar.gz'],
  ['windows_x86_64', 'x86_64-pc-windows-msvc', 'windows-x86_64.zip'],
];

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'native-release-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const input = path.join(tmp, 'downloads');
  const output = path.join(tmp, 'assets');
  const receipts = {};
  const expected = [];
  const entries = matrix.map(([key, target, suffix], i) => {
    // A failed-job retry can pick up earlier successful legs of this same run.
    const dir = path.join(input, `native-${target}-${source}-${i === 2 ? 2 : 1}`);
    fs.mkdirSync(dir, { recursive: true });
    const filename = `cdr3po-${tag}-${suffix}`;
    const bytes = Buffer.from(`fixture ${target}`);
    const sha256 = digest(bytes);
    receipts[key] = `${100 + i}:${sha256}`;
    const entry = {
      schema: 'cdr3po.native-dry-run/1', source, target, tag, version, dirty: false,
      archive: { filename, bytes: bytes.length, sha256 },
      smoke: { cdr3po: 'passed', 'compare-trust4': 'passed' },
      oracle: { rows: 564, comparisons: 11280, mismatches: 0 },
    };
    fs.writeFileSync(path.join(dir, filename), bytes);
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sha256}  ${filename}\n`);
    fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(entry));
    expected.push(`${sha256}  ${filename}\n`);
    return { dir, filename, entry };
  });
  const stage = () => stageNative({ input, output, receipts, version, source, tag });
  expected.sort((a, b) => a.slice(66).localeCompare(b.slice(66), 'en'));
  return { output, receipts, entries, expected: expected.join(''), stage };
}

test('combine the four exact archives without exposing evidence or test references', t => {
  const { stage, output, expected, entries } = fixture(t);
  const sums = stage();
  assert.equal(sums, digest(expected));
  assert.equal(fs.readFileSync(path.join(output, 'SHA256SUMS'), 'utf8'), expected);
  assert.deepEqual(fs.readdirSync(output).sort(), ['SHA256SUMS', ...entries.map(x => x.filename)].sort());
  verifyAssets(output, version, sums);
});

test('fail closed on missing legs, inconsistent evidence or a modified upload', t => {
  for (const mutate of [
    f => { delete f.receipts.macos_arm64; },
    f => { f.receipts.macos_arm64 = f.receipts.linux_arm64; },
    f => { f.receipts.macos_arm64 = `102:${'0'.repeat(64)}`; },
    f => fs.rmSync(f.entries[2].dir, { recursive: true }),
    f => fs.writeFileSync(path.join(f.entries[2].dir, 'unexpected.fa.gz'), 'extra'),
    f => fs.writeFileSync(path.join(f.entries[2].dir, 'SHA256SUMS'), 'changed'),
    f => fs.writeFileSync(path.join(f.entries[2].dir, f.entries[2].filename), 'corrupt'),
  ]) {
    const f = fixture(t);
    mutate(f);
    assert.throws(f.stage);
  }
});

test('only matching clean builds with complete checks can enter a native release', t => {
  for (const changes of [{ source: 'f'.repeat(40) }, { dirty: true }, { tag: tag.toUpperCase() },
    { version: '0.0.1' }, { target: matrix[1][1] }, { smoke: {} }, { oracle: { rows: 564, comparisons: 11280, mismatches: 1 } }]) {
    const f = fixture(t);
    const { dir, entry } = f.entries[0];
    fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify({ ...entry, ...changes }));
    assert.throws(f.stage);
  }
});

test('a rewritten checksum file cannot authorize new bytes between staging and publication', t => {
  const { stage, output, entries } = fixture(t);
  const sums = stage();
  const file = path.join(output, entries[0].filename);
  fs.writeFileSync(file, 'replacement');
  assert.throws(() => verifyAssets(output, version, sums));
  const manifest = path.join(output, 'SHA256SUMS');
  fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replace(entries[0].entry.archive.sha256, digest('replacement')));
  assert.throws(() => verifyAssets(output, version, sums));
});

// The publisher never contacts GitHub in these tests. Keep the simulated
// release separate from the staging directory so downloads can diverge.
function releaseFixture(t) {
  const { stage, output } = fixture(t);
  const inputs = { dir: output, version, source, ref: `refs/tags/${tag}`, sums: stage() };
  const remote = { files: new Map(), draft: null, actions: [], commit: source };
  function gh(command, op, releaseTag, ...args) {
    if (command === 'api') {
      if (op.endsWith(`/commits/${inputs.ref}`)) return remote.commit;
      assert.equal(op, 'repos/{owner}/{repo}/releases');
      return remote.draft === null ? '' : JSON.stringify({ draft: remote.draft, prerelease: false, files: [...remote.files.keys()] });
    }
    assert.equal(command, 'release');
    assert.equal(releaseTag, tag);
    remote.actions.push(op);
    if (op === 'create') {
      assert.ok(args.includes('--draft') && args.includes('--verify-tag'));
      remote.draft = true;
    } else if (op === 'upload') {
      assert.equal(remote.draft, true);
      for (const asset of args) {
        assert.ok(!remote.files.has(path.basename(asset)));
        remote.files.set(path.basename(asset), fs.readFileSync(asset));
      }
    } else if (op === 'download') {
      assert.equal(args[0], '--dir');
      for (const [name, bytes] of remote.files) fs.writeFileSync(path.join(args[1], name), bytes);
    } else {
      assert.equal(op, 'edit');
      assert.ok(args.includes('--draft=false') && args.includes('--latest'));
      remote.draft = false;
    }
  }
  return { remote, inputs, publish: () => publishNative(inputs, gh) };
}

test('publish only after rechecking the draft downloads; published retries are read-only', t => {
  const { publish, remote } = releaseFixture(t);
  publish();
  assert.deepEqual(remote.actions, ['create', 'upload', 'download', 'edit']);
  assert.equal(remote.files.size, 5);
  remote.actions.length = 0;
  publish();
  assert.deepEqual(remote.actions, ['download']);
});

test('resume a partial draft by adding missing files without overwriting the rest', t => {
  const { publish, inputs, remote } = releaseFixture(t);
  remote.draft = true;
  remote.files.set('SHA256SUMS', fs.readFileSync(path.join(inputs.dir, 'SHA256SUMS')));
  publish();
  assert.deepEqual(remote.actions, ['upload', 'download', 'edit']);
});

test('polling handles delayed GitHub Releases draft and publish visibility', t => {
  const { stage, output } = fixture(t);
  const inputs = { dir: output, version, source, ref: `refs/tags/${tag}`, sums: stage() };
  const remote = { files: new Map(), draft: null, actions: [], commit: source, createLag: 2, publishLag: 2 };
  const delays = [];
  function gh(command, op, releaseTag, ...args) {
    if (command === 'api') {
      if (op.endsWith(`/commits/${inputs.ref}`)) return remote.commit;
      assert.equal(op, 'repos/{owner}/{repo}/releases');
      if (remote.draft === null) return '';
      if (remote.draft === true && remote.createLag > 0) {
        remote.createLag -= 1;
        return '';
      }
      const visibleDraft = remote.draft === false && remote.publishLag > 0 ? (remote.publishLag -= 1, true) : remote.draft;
      return JSON.stringify({ draft: visibleDraft, prerelease: false, files: [...remote.files.keys()] });
    }
    assert.equal(command, 'release');
    assert.equal(releaseTag, tag);
    remote.actions.push(op);
    if (op === 'create') remote.draft = true;
    else if (op === 'upload') {
      for (const asset of args) remote.files.set(path.basename(asset), fs.readFileSync(asset));
    } else if (op === 'download') {
      for (const [name, bytes] of remote.files) fs.writeFileSync(path.join(args[1], name), bytes);
    } else if (op === 'edit') remote.draft = false;
  }
  publishNative(inputs, gh, { pollDelaysMs: RELEASE_VISIBILITY_DELAYS_MS, sleep: ms => delays.push(ms) });
  assert.deepEqual(remote.actions, ['create', 'upload', 'download', 'edit']);
  assert.deepEqual(delays, [1000, 2000, 1000, 2000]);
});

test('stop before publishing on conflicting downloads, stale commits or incomplete public releases', t => {
  const { publish, remote, inputs } = releaseFixture(t);
  remote.commit = 'b'.repeat(40);
  assert.throws(publish);
  remote.commit = source;
  inputs.ref = `refs/tags/V${version}`;
  assert.throws(publish);
  inputs.ref = `refs/tags/${tag}`;
  remote.draft = false;
  assert.throws(publish, /missing assets/);
  remote.draft = true;
  remote.files.set('evidence.json', 'unexpected');
  assert.throws(publish, /Unexpected release asset/);
  assert.deepEqual(remote.actions, []);
  remote.files.clear();
  remote.files.set('SHA256SUMS', 'incorrect content');
  assert.throws(publish, /checksum file/);
  assert.equal(remote.draft, true);
  assert.ok(!remote.actions.includes('edit'));
});

test('only the release workflow can publish the read-only native workflow handoff', () => {
  const workflow = name => fs.readFileSync(path.join(root, '.github/workflows', `${name}.yml`), 'utf8');
  const native = workflow('native-dry-run');
  const release = workflow('release');
  assert.doesNotMatch(native, /: write|native-release\.mjs publish|gh release/);
  for (const [key, target] of matrix) {
    assert.ok(native.includes(`target: ${target}\n            key: ${key}\n`));
    assert.ok(native.includes(`${key}: \${{ steps.verified.outputs.${key} }}`));
  }
  assert.match(native, /--verify-download\s+echo "\$KEY=\$ARTIFACT_ID:\$EXPECTED"/);
  assert.match(native, /artifact-ids: \$\{\{ steps\.receipts\.outputs\.ids \}\}/);
  assert.match(native, /native-release\.mjs stage[\s\S]+path: native-assets\/[\s\S]+native-release\.mjs verify/);
  assert.ok(release.includes('uses: ./.github/workflows/native-dry-run.yml'));
  const publish = release.split('\n  github-release:\n')[1].split('\n  deploy-docs:\n')[0];
  assert.ok(publish.includes('artifact-ids: ${{ needs.build-native.outputs.artifact_id }}'));
  assert.ok(publish.includes('EXPECTED_SUMS: ${{ needs.build-native.outputs.sums_sha256 }}'));
  assert.match(publish, /NPM_LATEST[\s\S]*node scripts\/native-release\.mjs publish/);
  assert.doesNotMatch(publish, /--clobber|cargo build/);
});
