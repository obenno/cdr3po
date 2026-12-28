// The approved SDK and the verified native downloads have separate custody.
// Publish the launcher last so npm can resolve all of its exact dependencies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tarName, verifyNativeNpm } from './pack-native-npm.mjs';
import sdk from '../package.json' with { type: 'json' };
import cli from '../npm/cli/package.json' with { type: 'json' };

const stable = /^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/;
const registry = 'https://registry.npmjs.org/';
export const NPM_VISIBILITY_DELAYS_MS = [5000, 10000, 15000, 20000, 30000, 30000, 30000, 30000, 30000, 30000];
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function releasePlan(env, cwd = process.cwd()) {
  const version = env.ACCEPTED_VERSION;
  assert.match(version, stable);
  assert.equal(version, sdk.version);
  assert.equal(env.TARBALL, `./release-artifact/${tarName(sdk.name)}`);
  const packages = verifyNativeNpm(path.join(cwd, 'native-npm'), env.EXPECTED_NPM_SUMS);
  assert.equal(packages.pop().name, cli.name);
  return [...packages, sdk, cli].map(({ name }) => {
    const file = name === sdk.name ? env.TARBALL : `./native-npm/${tarName(name)}`;
    const bytes = fs.readFileSync(path.join(cwd, file));
    if (name === sdk.name) assert.equal(createHash('sha256').update(bytes).digest('hex'), env.ACCEPTED_TARBALL_SHA256);
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    return { name, file, integrity, version };
  });
}

async function registryMetadata(name) {
  const response = await fetch(registry + name.replace('/', '%2F'), {
    headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(30000),
  });
  if (response.status === 404) return null;
  assert.ok(response.ok, `Registry check failed for ${name}: ${response.status}`);
  return response.json();
}

export function published(pkg, metadata) {
  assert.match(pkg.version, stable);
  if (metadata === null) {
    assert.notEqual(pkg.name, cli.name, 'Missing published stable npm baseline');
    return false;
  }
  assert.equal(metadata.name, pkg.name);
  assert.ok(metadata.versions && typeof metadata.versions === 'object' && !Array.isArray(metadata.versions));
  const versions = Object.keys(metadata.versions).filter(v => stable.test(v));
  if (pkg.name === cli.name) assert.ok(versions.length, 'Missing published stable npm baseline');
  for (const version of versions) {
    assert.ok(pkg.version.localeCompare(version, 'en', { numeric: true }) >= 0,
      `${pkg.name} already has a newer stable version`);
  }
  if (!Object.hasOwn(metadata.versions, pkg.version)) return false;
  assert.equal(metadata.versions[pkg.version].dist.integrity, pkg.integrity, `${pkg.name} published bytes differ`);
  assert.equal(metadata['dist-tags'].latest, pkg.version, `${pkg.name} latest differs`);
  return true;
}

export async function publishPackages(
  plan,
  lookup,
  upload,
  { pollDelaysMs = [], sleep = defaultSleep } = {},
) {
  // Detect conflicts anywhere in the set before creating a partial release.
  const present = await Promise.all(plan.map(async pkg => published(pkg, await lookup(pkg.name))));
  for (const [i, pkg] of plan.entries()) {
    if (!present[i]) await upload(pkg);
    let visible = published(pkg, await lookup(pkg.name));
    for (const delay of pollDelaysMs) {
      if (visible) break;
      await sleep(delay);
      visible = published(pkg, await lookup(pkg.name));
    }
    assert.ok(visible, `${pkg.name} is not visible yet; retry the failed job`);
  }
}

if (import.meta.main) {
  const env = process.env;
  const plan = releasePlan(env);
  const mode = process.argv[2];
  if (mode === 'rehearse') {
    for (const pkg of plan) execFileSync('npm', ['publish', pkg.file, '--dry-run', '--offline', '--ignore-scripts',
      '--access', 'public', '--tag', 'latest'], { stdio: 'inherit' });
  } else {
    assert.equal(mode, 'publish');
    assert.equal(env.GITHUB_ACTIONS, 'true');
    assert.equal(env.GITHUB_REF, `refs/tags/v${sdk.version}`);
    assert.equal(env.PUBLISH_SPLIT, 'true');
    await publishPackages(plan, registryMetadata, pkg => {
      const args = ['publish', pkg.file, '--access', 'public', '--tag', 'latest', '--ignore-scripts', `--registry=${registry}`];
      if (!env.NODE_AUTH_TOKEN && env.IS_PRIVATE === 'false') args.push('--provenance');
      execFileSync('npm', args, { stdio: 'inherit' });
    }, { pollDelaysMs: NPM_VISIBILITY_DELAYS_MS });
  }
}
