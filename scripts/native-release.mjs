// Stage only the native downloads that passed the per-platform installation checks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { platforms } from './native-archive.mjs';
import pkg from '../package.json' with { type: 'json' };

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const targets = Object.values(platforms).map(([platform, target]) => ({
  key: platform.replaceAll('-', '_'), target,
  filename: `cdr3po-v${pkg.version}-${platform}.${platform.startsWith('windows-') ? 'zip' : 'tar.gz'}`,
}));
const filenames = targets.map(t => t.filename).sort();

function file(dir, name) {
  const filename = path.join(dir, name);
  assert.ok(fs.lstatSync(filename).isFile(), `Expected regular file: ${name}`);
  return fs.readFileSync(filename);
}

function checkedReceipts(receipts) {
  assert.deepEqual(Object.keys(receipts).sort(), targets.map(t => t.key).sort());
  const ids = new Set();
  for (const value of Object.values(receipts)) {
    assert.match(value, /^[1-9][0-9]*:[0-9a-f]{64}$/);
    ids.add(value.split(':')[0]);
  }
  assert.equal(ids.size, targets.length, 'Expected a distinct verified artifact for every target');
  return [...ids].join(',');
}

function checksums(dir) {
  return filenames.map(name => `${sha256(file(dir, name))}  ${name}\n`).join('');
}

export function verifyAssets(dir, version, expected) {
  assert.equal(version, pkg.version);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['SHA256SUMS', ...filenames]);
  const sums = file(dir, 'SHA256SUMS');
  assert.equal(sha256(sums), expected, 'Unexpected native checksum file');
  assert.equal(sums.toString(), checksums(dir), 'Native archive checksum mismatch');
}

export function stageNative({ input, output, receipts, version, source, tag }) {
  assert.equal(version, pkg.version);
  assert.match(source, /^[a-f0-9]{40}$/);
  checkedReceipts(receipts);
  const dirs = fs.readdirSync(input);
  assert.equal(dirs.length, targets.length);
  const files = targets.map(({ key, target, filename }) => {
    const prefix = `native-${target}-${source}-`;
    const folder = dirs.find(d => d.startsWith(prefix) && /^[1-9]\d*$/.test(d.slice(prefix.length)));
    assert.ok(folder, `Missing verified build for ${target}`);
    const dir = path.join(input, folder);
    assert.ok(fs.lstatSync(dir).isDirectory());
    assert.deepEqual(fs.readdirSync(dir).sort(), ['SHA256SUMS', filename, 'evidence.json'].sort());
    const evidence = JSON.parse(file(dir, 'evidence.json'));
    assert.equal(evidence.schema, 'cdr3po.native-dry-run/1');
    assert.equal(evidence.dirty, false);
    assert.equal(evidence.source, source);
    assert.equal(evidence.tag, tag);
    assert.equal(evidence.version, version);
    assert.equal(evidence.target, target);
    assert.deepEqual(evidence.smoke, { cdr3po: 'passed', 'compare-trust4': 'passed' });
    const { rows, comparisons, mismatches } = evidence.oracle;
    assert.deepEqual([rows, comparisons, mismatches], [564, 11280, 0]);
    const bytes = file(dir, filename);
    const digest = receipts[key].split(':')[1];
    assert.equal(sha256(bytes), digest, `${target} differs from the tested archive`);
    assert.deepEqual(evidence.archive, { filename, bytes: bytes.length, sha256: digest });
    assert.equal(file(dir, 'SHA256SUMS').toString(), `${digest}  ${filename}\n`);
    return { filename, bytes };
  });
  fs.mkdirSync(output);
  for (const { filename, bytes } of files) fs.writeFileSync(path.join(output, filename), bytes, { flag: 'wx' });
  const sums = checksums(output);
  fs.writeFileSync(path.join(output, 'SHA256SUMS'), sums, { flag: 'wx' });
  return sha256(sums);
}

export const RELEASE_VISIBILITY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const defaultSleepSync = ms => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// Resume a partial draft without replacing any existing byte. A published
// release can only be verified, never overwritten by a retry.
export function publishNative(
  { dir, version, source, ref, sums },
  gh,
  { pollDelaysMs = [], sleep = defaultSleepSync } = {},
) {
  verifyAssets(dir, version, sums);
  const tag = `v${version}`;
  assert.equal(ref, `refs/tags/${tag}`);
  assert.match(source, /^[0-9a-f]{40}$/);
  const checkTag = () => assert.equal(gh('api', `repos/{owner}/{repo}/commits/${ref}`, '--jq', '.sha'), source);
  const expected = ['SHA256SUMS', ...filenames];
  function inspect() {
    const json = gh('api', 'repos/{owner}/{repo}/releases', '--paginate', '--jq',
      `.[] | select(.tag_name == "${tag}") | {draft, prerelease, files: [.assets[].name]}`);
    if (!json) return null;
    const release = JSON.parse(json);
    assert.equal(release.prerelease, false);
    assert.equal(typeof release.draft, 'boolean');
    assert.ok(release.files.every(name => expected.includes(name)), 'Unexpected release asset');
    assert.equal(new Set(release.files).size, release.files.length);
    return release;
  }
  function waitForRelease(ready) {
    let current = inspect();
    if (ready(current)) return current;
    for (const delay of pollDelaysMs) {
      sleep(delay);
      current = inspect();
      if (ready(current)) return current;
    }
    return current;
  }
  checkTag();
  let release = inspect();
  if (!release) {
    gh('release', 'create', tag, '--verify-tag', '--draft', '--title', tag, '--notes-file', 'release-notes.md');
    release = waitForRelease(current => Boolean(current?.draft));
    assert.ok(release?.draft, 'Expected a draft release');
  }
  const missing = expected.filter(name => !release.files.includes(name));
  if (missing.length) {
    assert.ok(release.draft, 'Published release is missing assets; refusing to mutate it');
    gh('release', 'upload', tag, ...missing.map(name => path.join(dir, name)));
  }
  const download = fs.mkdtempSync(`${dir}-verify-`);
  try {
    gh('release', 'download', tag, '--dir', download);
    verifyAssets(download, version, sums);
  } finally {
    fs.rmSync(download, { recursive: true, force: true });
  }
  if (release.draft) {
    checkTag();
    gh('release', 'edit', tag, '--verify-tag', '--draft=false', '--latest', '--notes-file', 'release-notes.md');
  }
  const published = waitForRelease(current => current?.draft === false);
  assert.equal(published?.draft, false);
  assert.deepEqual(published.files.sort(), expected);
}

if (import.meta.main) {
  const env = process.env;
  const version = env.RELEASE_VERSION || pkg.version;
  const source = env.GITHUB_SHA;
  const output = (key, value) => fs.appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  const mode = process.argv[2];
  if (mode === 'ids') {
    output('ids', checkedReceipts(JSON.parse(env.NATIVE_RECEIPTS)));
  } else if (mode === 'stage') {
    const tag = env.GITHUB_REF_TYPE === 'tag' ? env.GITHUB_REF_NAME : null;
    const receipts = JSON.parse(env.NATIVE_RECEIPTS);
    output('sums', stageNative({ input: 'native-input', output: 'native-assets', receipts, version, source, tag }));
  } else if (mode === 'verify') {
    verifyAssets('native-assets', version, env.EXPECTED_SUMS);
  } else if (mode === 'publish') {
    assert.equal(env.ACCEPTED_VERSION, pkg.version);
    assert.ok(env.GITHUB_ACTIONS === 'true' && env.GH_TOKEN && env.GH_REPO === env.GITHUB_REPOSITORY);
    publishNative(
      { dir: 'native-assets', version, source, ref: env.GITHUB_REF, sums: env.EXPECTED_SUMS },
      (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim(),
      { pollDelaysMs: RELEASE_VISIBILITY_DELAYS_MS },
    );
  } else {
    throw new Error('Expected ids, stage, verify or publish');
  }
}
