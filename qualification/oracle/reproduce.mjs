#!/usr/bin/env node
// Replay the committed queries independently of cdr3po. Never update the baseline here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { loadGoldenBundle, prepareVerifiedReferences } from '../../scripts/verify-golden-oracle.mjs';
import { identifyWorkspace, assertNoSymlinkComponents } from '../distribution/storage-control.mjs';
import { runControlledReplay } from './replay.mjs';

const root = import.meta.dirname;
const prefix = path.join(root, 'environment/.pixi/envs/default');
const executable = path.join(prefix, 'bin/annotator');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const read = name => fs.readFileSync(path.join(root, name));
const recipe = read('evidence/checksums.json');
const pins = JSON.parse(recipe);

export function readRecipe() {
  const files = {};
  for (const name of ['contract.json', 'environment/pixi.toml', 'environment/pixi.lock', 'reproduce.mjs', '../../scripts/verify-golden-oracle.mjs']) {
    files[name] = read(name);
    assert.equal(sha256(files[name]), pins[name], `${name} drift`);
  }
  const contract = JSON.parse(files['contract.json']);
  assert.equal(sha256(read('replay.mjs')), contract.replay.source.sha256, 'Replay source drift');
  assert.ok(files['environment/pixi.lock'].includes(contract.oracle.environment.package.sha256));
  return contract;
}

function verifyTools(contract) {
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
  assert.equal(process.version, contract.replay.runtime.version);
  assert.equal(sha256(fs.readFileSync(process.execPath)), contract.replay.runtime.executable.sha256);
  assertNoSymlinkComponents(executable, 'TRUST4 executable');
  assert.equal(sha256(fs.readFileSync(executable)), contract.oracle.executable.sha256);
  const linked = execFileSync('/usr/bin/ldd', [executable], {
    env: contract.invocation.environment, encoding: 'utf8', timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Check the libraries actually resolved by the loader, including the symlink targets.
  const libraries = new Map([...linked.matchAll(/^\s*(\S+) => (\/[^\n]+) \(0x[\da-f]+\)$/gm)]
    .map(([, name, file]) => [name, file]));
  for (const dep of contract.oracle.environment.dependencies) {
    if (dep.origin !== 'pixi-environment') continue;
    const file = fs.realpathSync(libraries.get(dep.soname));
    assert.equal(file, fs.realpathSync(path.join(prefix, 'lib', dep.soname)));
    assert.equal(sha256(fs.readFileSync(file)), dep.sha256, `${dep.soname} drift`);
  }
}

export function checkResult(suite, replay) {
  assert.equal(replay.runs.length, 2, 'Two runs required');
  assert.equal(replay.identity.sha256, suite.deterministicIdentity.sha256, 'Deterministic identity drift');
  for (const { summary } of replay.runs) {
    assert.equal(summary.rows, suite.rows, 'Row count drift');
    assert.equal(summary.aggregate.sha256, suite.aggregate.rawSha256, 'Aggregate drift');
  }
  return {
    rows: suite.rows, runs: replay.runs.length,
    aggregateSha256: replay.runs[0].summary.aggregate.sha256,
    deterministicIdentitySha256: replay.identity.sha256,
  };
}

let phase = 'arguments';

function reproduce(referencesDir, retain) {
  phase = 'recipe checksums';
  const contract = readRecipe();
  phase = 'locked TRUST4 installation';
  verifyTools(contract);
  phase = 'golden bundle';
  const { bundleManifest, allRows, digest } = loadGoldenBundle();
  assert.equal(bundleManifest.trust4Baseline.executableSha256, contract.oracle.executable.sha256);
  phase = 'controlled storage';
  const workspace = identifyWorkspace();
  const stage = fs.mkdtempSync(path.join(workspace.root, 'cdr3po-oracle-'));
  let keep = false;
  try {
    phase = 'reference checksums';
    const staged = prepareVerifiedReferences(referencesDir, bundleManifest.references, stage);
    const args = { executable };
    const references = {};
    for (const [id, ref] of Object.entries(contract.references)) {
      const raw = gunzipSync(fs.readFileSync(staged[id]), { maxOutputLength: ref.bytes });
      references[id] = sha256(raw);
      assert.equal(references[id], ref.sha256);
      const file = path.join(stage, path.basename(ref.path));
      fs.writeFileSync(file, raw, { flag: 'wx', mode: 0o400 });
      args[`${ref.organism}Reference`] = file;
    }

    const suites = {};
    for (const [name, suite] of Object.entries(bundleManifest.suites)) {
      phase = `${name} replay`;
      // Only raw FASTA inputs reach the upstream process, never the expected fields.
      const jobs = allRows.filter(row => row.suite === name)
        .map(({ id, sequence, packId }) => ({ id, sequence, referenceId: packId }));
      const replay = runControlledReplay(args, contract, { jobs }, path.join(stage, name));
      phase = `${name} comparison`;
      suites[name] = checkResult(suite, replay);
    }
    phase = 'final integrity checks';
    readRecipe();
    verifyTools(contract);
    assert.deepEqual(identifyWorkspace(), workspace);
    const report = {
      schema: 'cdr3po.golden-oracle-reproduction/1',
      scope: 'committed-queries-only', releaseQualified: false,
      trust4: contract.oracle.version, commit: contract.oracle.commit,
      executableSha256: contract.oracle.executable.sha256,
      node: process.version, recipeSha256: sha256(recipe),
      replaySha256: contract.replay.source.sha256, bundleSha256: digest,
      references, suites,
    };
    const json = `${JSON.stringify(report, null, 2)}\n`;
    phase = 'evidence retention';
    if (retain) {
      fs.writeFileSync(path.join(stage, 'generation-manifest.json'), json, { flag: 'wx', mode: 0o400 });
      keep = true;
      console.error(`Private replay retained in ${path.basename(stage)} under the controlled root.`);
    }
    return json;
  } finally {
    if (!keep) fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const usage = 'Usage: pixi run oracle-reproduce [--references-dir DIR] [--retain] (or set CDR3PO_REFERENCES_DIR)';
  try {
    const { values } = parseArgs({ options: {
      'references-dir': { type: 'string' }, retain: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    const dir = values['references-dir'] ?? process.env.CDR3PO_REFERENCES_DIR;
    if (values.help) console.log(usage);
    else if (!dir) throw new Error(usage);
    else process.stdout.write(reproduce(path.resolve(dir), values.retain));
  } catch {
    // Child diagnostics, raw assertions and file paths can contain controlled data.
    console.error(`Oracle reproduction failed during ${phase}.`);
    if (phase === 'arguments') console.error(usage);
    if (phase === 'locked TRUST4 installation') console.error('Run pixi install --locked --manifest-path qualification/oracle/environment/pixi.toml');
    process.exitCode = 1;
  }
}
