import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadGoldenBundle } from '../scripts/verify-golden-oracle.mjs';
import { checkResult, readRecipe } from '../qualification/oracle/reproduce.mjs';
import { parseArgs } from '../qualification/candidate/prepare.mjs';
import { verifySuiteInputs } from '../qualification/candidate/qualify.mjs';
import { stageGoldenSuites, goldenEvidence, GOLDEN_BASIS } from '../qualification/candidate/golden-suites.mjs';
import { verifyOracleHandoff } from '../qualification/distribution/binding.mjs';

const root = new URL('../qualification/oracle/', import.meta.url);
const read = name => fs.readFileSync(new URL(name, root));
const receipt = JSON.parse(read('evidence/generation-manifest.json'));
const { bundleManifest, digest } = loadGoldenBundle();

test('release preparation needs no oracle flags and refuses external baselines', () => {
  const common = ['actual-pack-json', 'candidate', 'candidate-receipt', 'integration-base', 'output-root',
    'source-repository', 'stage-receipt', 'tooling-root'].flatMap(name => [`--${name}`, name]);
  assert.equal(parseArgs(common).fixture, false);
  assert.throws(() => parseArgs([...common, '--golden-oracle']), /--golden-oracle/);
  assert.throws(() => parseArgs([...common, '--fixture', '--fixture-builder', 'test']), /missing required argument/);
  assert.throws(() => parseArgs([...common, '--ambiguity-corpus-identity', 'old']), /unknown argument/);
  assert.throws(() => parseArgs([...common, '--regression-oracle-evidence', 'old']), /unknown argument/);
});

function prepareInputs(t, source = fileURLToPath(new URL('../', import.meta.url))) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-qualification-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const { references, oracle } = readRecipe();
  return {
    suites: stageGoldenSuites(source, work),
    references: { packs: Object.fromEntries(Object.entries(references).map(([id, raw]) => [raw.organism, { id, raw }])) },
    runtime: { trust4_baseline: { commit: oracle.commit, version: oracle.version } },
  };
}

test('a release uses saved files without the upstream installation, generator or old workspace', t => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-archive-'));
  t.after(() => fs.rmSync(source, { recursive: true, force: true }));
  for (const name of ['golden', 'evidence', 'environment/pixi.toml', 'environment/pixi.lock',
    'contract.json', 'ambiguity-contract.json', '../corpus/identity.json', '../corpus/sources.json']) {
    const target = path.join(source, 'qualification/oracle', name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(new URL(name, root), target, { recursive: true });
  }
  verifySuiteInputs(prepareInputs(t, source));
  const expected = path.join(source, 'qualification/oracle/golden/natural-v1/aggregate.jsonl.gz');
  fs.appendFileSync(expected, 'changed');
  assert.throws(() => prepareInputs(t, source), /aggregate.jsonl.gz drift/);
});

test('production loaders validate all 564 golden rows in a fresh workspace and reject drift', t => {
  const contract = prepareInputs(t);
  verifySuiteInputs(contract);
  const { oracle } = contract.suites['acgt-regression'];
  assert.equal(oracle.basis, GOLDEN_BASIS);
  assert.throws(() => verifySuiteInputs({ ...contract, fixture: true }), /fixtures cannot/);
  const mixed = structuredClone(contract);
  delete mixed.suites['ambiguity-conformance'].oracle.basis;
  assert.throws(() => verifySuiteInputs(mixed), /mixed oracle/);
  delete mixed.suites['acgt-regression'].oracle.basis;
  assert.throws(() => verifySuiteInputs(mixed), /pinned golden oracle is required/);
  const altered = structuredClone(contract);
  altered.suites['ambiguity-conformance'].reverse_result_unavailability.searches[0].reverse_results++;
  assert.throws(() => verifySuiteInputs(altered), /reverse/);
  const swapped = structuredClone(contract);
  swapped.references.packs.mouse.raw.sha256 = '0'.repeat(64);
  assert.throws(() => verifySuiteInputs(swapped), /reference identity drift/);
  const bad = Buffer.from(JSON.stringify({ ...receipt, releaseQualified: true }));
  fs.writeFileSync(oracle.evidence_path, bad);
  assert.throws(() => verifySuiteInputs(contract), /drift/);
  oracle.evidence = { bytes: bad.length, sha256: createHash('sha256').update(bad).digest('hex') };
  assert.throws(() => verifySuiteInputs(contract), /golden oracle identity drift/);
});

test('distribution rechecks the pinned oracle, the report and staged files', t => {
  const contract = prepareInputs(t);
  const suites = {};
  for (const [name, suite] of Object.entries(contract.suites)) {
    const evidence = goldenEvidence(suite, fs.readFileSync(suite.oracle.evidence_path));
    suites[name] = {
      oracle: { ...suite.oracle, comparator: suite.comparator, invocation: evidence.invocation, trust4: evidence.oracle },
      corpus: suite.corpus, reverse_result_unavailability: suite.reverse_result_unavailability,
      determinism: { oracle_runs: 2, oracle_runs_byte_identical: true },
    };
  }
  const report = { suites, oracle: suites['acgt-regression'].oracle };
  verifyOracleHandoff(contract, report, fs.readFileSync);
  const relabelled = structuredClone(report);
  delete relabelled.suites['ambiguity-conformance'].oracle.basis;
  assert.throws(() => verifyOracleHandoff(contract, relabelled, fs.readFileSync), /basis drift/);
  const file = contract.suites['ambiguity-conformance'].oracle.aggregate_path;
  fs.appendFileSync(file, '\n');
  assert.throws(() => verifyOracleHandoff(contract, report, fs.readFileSync), /oracle handoff file drift/);
});

test('the reproduction receipt binds the locked tools and the verified golden snapshot', () => {
  const contract = readRecipe();
  assert.equal(receipt.recipeSha256, createHash('sha256').update(read('evidence/checksums.json')).digest('hex'));
  assert.equal(receipt.bundleSha256, digest);
  assert.equal(receipt.commit, contract.oracle.commit);
  assert.equal(receipt.trust4, contract.oracle.version);
  assert.equal(receipt.executableSha256, contract.oracle.executable.sha256);
  assert.equal(receipt.node, contract.replay.runtime.version);
  assert.equal(receipt.replaySha256, contract.replay.source.sha256);
  assert.equal(receipt.releaseQualified, false);
  assert.equal(receipt.scope, 'committed-queries-only');
  for (const [id, ref] of Object.entries(contract.references)) {
    assert.equal(receipt.references[id], ref.sha256);
    assert.equal(receipt.references[id], bundleManifest.references[id].rawSha256);
  }
});

for (const [name, suite] of Object.entries(bundleManifest.suites)) {
  test(`${name}: require both runs, the expected results and the replay identity`, () => {
    const identity = JSON.parse(read(`golden/${suite.deterministicIdentity.path}`));
    const replay = {
      identity: suite.deterministicIdentity,
      runs: [{ summary: identity }, { summary: structuredClone(identity) }],
    };
    assert.deepEqual(checkResult(suite, replay), receipt.suites[name]);
    assert.throws(() => checkResult(suite, { ...replay, runs: replay.runs.slice(1) }), /Two runs/);
    assert.throws(() => checkResult(suite, { ...replay, identity: { sha256: 'drift' } }), /identity drift/);
    replay.runs[1].summary.aggregate.sha256 = 'drift';
    assert.throws(() => checkResult(suite, replay), /Aggregate drift/);
    replay.runs[0].summary.rows--;
    assert.throws(() => checkResult(suite, replay), /Row count drift/);
  });
}

test('reproduction refuses missing inputs and arbitrary output or executable overrides', () => {
  for (const args of [[], ['--output', 'secret'], ['--executable', 'secret']]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('reproduce.mjs', root)), ...args], {
      env: { ...process.env, CDR3PO_REFERENCES_DIR: '' }, encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Usage: pixi run oracle-reproduce/);
    assert.doesNotMatch(result.stderr, /secret/);
  }
});
