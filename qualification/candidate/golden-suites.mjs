// Every release uses the same reviewed snapshot until the pinned TRUST4 version changes.
// Never use a submitted contract to select or regenerate expected results.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { identityForBytes } from '../controlled-files.mjs';
import { readSealedPackInput } from './sealed-pack.mjs';

export const GOLDEN_BASIS = 'cdr3po.golden-oracle-reproduction/1';
const receiptSha = 'f9987868b0f8b3ce80510c8d1a51ffd1c5754ccbc30b26a0d21d5d5c9ec361b6';
const kinds = { 'acgt-regression': 'natural-v1', 'ambiguity-conformance': 'ambiguity-v1' };
const checkout = path.resolve(import.meta.dirname, '../..');
const read = file => readSealedPackInput(file, 'golden oracle input', { sealed: false });

function pinned(file, sha256) {
  const bytes = read(file);
  assert.equal(identityForBytes(bytes).sha256, sha256, `golden ${path.basename(file)} drift`);
  return bytes;
}

// Use the archived source during preparation and the verifier's own checkout
// when rechecking the resulting handoff. Both must satisfy the same pins.
function baseline(root) {
  const oracle = path.join(root, 'qualification/oracle');
  const receipt = pinned(path.join(oracle, 'evidence/generation-manifest.json'), receiptSha);
  const proof = JSON.parse(receipt);
  assert.equal(proof.schema, GOLDEN_BASIS);
  assert.equal(proof.scope, 'committed-queries-only');
  assert.equal(proof.releaseQualified, false);
  const recipe = JSON.parse(pinned(path.join(oracle, 'evidence/checksums.json'), proof.recipeSha256));
  // The generation receipt records the original tooling. Release checks need only
  // the pinned contract and environment descriptions, not an installed generator.
  const files = Object.fromEntries(['contract.json', 'environment/pixi.toml', 'environment/pixi.lock']
    .map(name => [name, pinned(path.join(oracle, name), recipe[name])]));
  const contract = JSON.parse(files['contract.json']);
  assert.equal(contract.replay.source.sha256, proof.replaySha256);
  assert.equal(contract.oracle.commit, proof.commit);
  assert.equal(contract.oracle.version, proof.trust4);
  assert.equal(contract.oracle.executable.sha256, proof.executableSha256);
  for (const [id, ref] of Object.entries(contract.references)) assert.equal(proof.references[id], ref.sha256);
  const golden = path.join(oracle, 'golden');
  const bundle = JSON.parse(pinned(path.join(golden, 'bundle-manifest.json'), proof.bundleSha256));
  const ambiguity = pinned(path.join(oracle, 'ambiguity-contract.json'),
    '433c881ce56d7fb96f79cd419de7a36635a9a5de11b83c006f23a46c832b4273');
  const natural = pinned(path.join(oracle, '../corpus/identity.json'),
    '08408222f5badd95081c61a152b5d815fc1a1cecc6c761a37a6471b0710d53dc');
  const sources = pinned(path.join(oracle, '../corpus/sources.json'), JSON.parse(natural).source_manifest_sha256);
  return { receipt, proof, files, contract, golden, bundle, ambiguity, natural, sources };
}

function expand(golden, entry) {
  const compressed = pinned(path.join(golden, entry.path), entry.compressedSha256);
  assert.equal(compressed.length, entry.compressedBytes);
  const raw = gunzipSync(compressed, { maxOutputLength: entry.rawBytes });
  assert.deepEqual(identityForBytes(raw), { bytes: entry.rawBytes, sha256: entry.rawSha256 }, 'golden payload drift');
  return raw;
}

function suiteData(base, kind) {
  const { receipt, proof, files, contract, golden, bundle, ambiguity, natural, sources } = base;
  const name = kinds[kind];
  const meta = bundle.suites[name];
  const result = proof.suites[name];
  const regression = kind === 'acgt-regression';
  assert.equal(result.rows, regression ? 300 : 264);
  assert.equal(result.runs, 2);
  const manifest = expand(golden, meta.manifest);
  const corpus = JSON.parse(manifest);
  const aggregate = expand(golden, meta.aggregate);
  const identity = pinned(path.join(golden, meta.deterministicIdentity.path), result.deterministicIdentitySha256);
  assert.equal(meta.deterministicIdentity.sha256, result.deterministicIdentitySha256);
  assert.equal(result.aggregateSha256, meta.aggregate.rawSha256);
  assert.deepEqual(JSON.parse(identity).aggregate, identityForBytes(aggregate));
  assert.equal(corpus.corpus_id, meta.corpusId);
  assert.equal(corpus.rows.length, result.rows);
  const fastas = Object.fromEntries(meta.fastas.map(entry => [path.basename(entry.path, '.gz'), expand(golden, entry)]));
  const fastaHashes = Object.fromEntries(Object.entries(fastas).map(([file, bytes]) => [file, identityForBytes(bytes)]));
  assert.deepEqual(corpus.files, fastaHashes, 'golden FASTA inventory drift');
  const historical = JSON.parse(regression ? natural : ambiguity);
  const suite = {
    kind, comparator: contract.comparator,
    corpus: {
      alphabet: regression ? 'ACGT' : 'ACGTRYSWKMBDHVN', id: meta.corpusId, records: result.rows,
      files: fastaHashes, manifest: identityForBytes(manifest), identity: identityForBytes(regression ? natural : ambiguity),
      ...(regression ? {
        strata: historical.strata, source_manifest: identityForBytes(sources),
        selection_implementation: { sha256: historical.selection_implementation_sha256 },
      } : { coverage: historical.coverage }),
    },
    oracle: {
      basis: GOLDEN_BASIS, contract: identityForBytes(files['contract.json']), evidence: identityForBytes(receipt),
      aggregate: identityForBytes(aggregate), canonical_evidence_identity: identityForBytes(identity),
    },
    ...(!regression ? { reverse_result_unavailability: historical.reverse_result_unavailability } : {}),
  };
  if (regression) {
    assert.equal(corpus.selection.implementation.sha256, historical.selection_implementation_sha256);
    assert.equal(corpus.selection.source_manifest_sha256, historical.source_manifest_sha256);
    assert.deepEqual(corpus.summary.strata, historical.strata);
    assert.deepEqual(historical.files, { ...fastaHashes, 'manifest.json': suite.corpus.manifest });
  } else {
    assert.deepEqual(corpus.coverage, historical.coverage);
    assert.deepEqual(suite.corpus.manifest, historical.corpus.manifest);
  }
  return { suite, payloads: { ...fastas, 'manifest.json': manifest, 'aggregate.jsonl': aggregate,
    'identity.json': regression ? natural : ambiguity, 'contract.json': files['contract.json'],
    'generation-manifest.json': receipt, ...(regression ? { 'sources.json': sources } : {}) } };
}

export function stageGoldenSuites(source, staging) {
  const base = baseline(source);
  const suites = {};
  const dir = path.join(staging, 'golden-oracle');
  fs.mkdirSync(dir, { mode: 0o700 });
  for (const [kind, name] of Object.entries(kinds)) {
    const { suite, payloads } = suiteData(base, kind);
    const work = path.join(dir, name);
    fs.mkdirSync(work, { mode: 0o700 });
    for (const [file, bytes] of Object.entries(payloads)) {
      fs.writeFileSync(path.join(work, file), bytes, { mode: 0o600, flag: 'wx' });
    }
    const file = leaf => path.join(work, leaf);
    suite.corpus.manifest_path = file('manifest.json');
    suite.corpus.identity_path = file('identity.json');
    if (kind === 'acgt-regression') suite.corpus.source_manifest_path = file('sources.json');
    suite.oracle.contract_path = file('contract.json');
    suite.oracle.evidence_path = file('generation-manifest.json');
    suite.oracle.aggregate_path = file('aggregate.jsonl');
    suites[kind] = suite;
  }
  return suites;
}

export function assertGoldenSuite(suite) {
  const { suite: expected } = suiteData(baseline(checkout), suite.kind);
  const { manifest_path, identity_path, source_manifest_path, ...corpus } = suite.corpus;
  const { contract_path, evidence_path, aggregate_path, ...oracle } = suite.oracle;
  for (const file of [manifest_path, identity_path, contract_path, evidence_path, aggregate_path]) {
    assert.ok(typeof file === 'string' && path.isAbsolute(file), 'missing absolute golden input path');
  }
  if (suite.kind === 'acgt-regression') assert.ok(path.isAbsolute(source_manifest_path), 'missing source manifest');
  else assert.equal(source_manifest_path, undefined, 'unexpected ambiguity source manifest');
  assert.deepEqual(corpus, expected.corpus, 'golden corpus identity drift');
  assert.deepEqual(oracle, expected.oracle, 'golden oracle identity drift');
  assert.deepEqual(suite.comparator, expected.comparator, 'golden comparator drift');
  assert.deepEqual(suite.reverse_result_unavailability, expected.reverse_result_unavailability, 'golden reverse search drift');
}

// Project the verified receipt onto the comparison fields used by qualification.
// Selection and reverse searches are historical. No host identity is inferred.
export function goldenEvidence(suite, bytes) {
  assertGoldenSuite(suite);
  assert.equal(identityForBytes(bytes).sha256, receiptSha, 'golden reproduction receipt drift');
  const { proof, files, contract } = baseline(checkout);
  const { oracle, references, comparator, invocation, limitations } = contract;
  const result = proof.suites[kinds[suite.kind]];
  return {
    schema: GOLDEN_BASIS, comparator, invocation, limitations, references,
    oracle: {
      commit: proof.commit, version: proof.trust4, executable: oracle.executable, source: { tag: oracle.source.tag },
      environment: {
        manifest: identityForBytes(files['environment/pixi.toml']), lock: identityForBytes(files['environment/pixi.lock']),
        package: { version: oracle.environment.package.version, build: oracle.environment.package.build,
          sha256: oracle.environment.package.sha256 },
      },
    },
    corpus: suite.corpus,
    oracle_contract: suite.oracle.contract, reverse_result_unavailability: suite.reverse_result_unavailability,
    totals: { rows: result.rows, runs: result.runs, unknown_warnings: 0 },
    determinism: { byte_identical: true, aggregate_sha256: result.aggregateSha256,
      canonical_evidence_identity: suite.oracle.canonical_evidence_identity },
  };
}
