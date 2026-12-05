import assert from 'node:assert/strict';
import fs from 'node:fs';
import { identityForBytes } from '../controlled-files.mjs';
import { decodeUtf8 } from './subprocess.mjs';

function readBytesIdentity(relative) {
  return identityForBytes(fs.readFileSync(new URL(relative, import.meta.url)));
}

function readIdentity(relative) {
  const bytes = fs.readFileSync(new URL(relative, import.meta.url));
  return { identity: identityForBytes(bytes), value: JSON.parse(decodeUtf8(bytes, relative)) };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

const natural = readIdentity('../corpus/identity.json');
const oracle = readIdentity('../oracle/contract.json');
const regressionReplayScript = readBytesIdentity('../oracle/replay.mjs');
const ambiguityGeneratorScript = readBytesIdentity('../oracle/build-ambiguity-corpus.mjs');
const ambiguityReplayScript = readBytesIdentity('../oracle/ambiguity-replay.mjs');
// #12 formal replay v11, recorded in docs/dev-log/archive-2026-12-pre-aoci.md.
const regression = readIdentity('../oracle/regression-evidence-identity.json').value;
const ambiguity = readIdentity('../oracle/ambiguity-contract.json').value;

export function assertNaturalStrata(strata) {
  assert.deepEqual(strata, natural.value.strata, 'qualification ACGT strata must contain exactly 50 rows each for the six Human/Mouse IGH, IGK and IGL strata');
}

export function assertFrozenSuite(suite) {
  const { kind, corpus, oracle: expectedOracle } = suite;
  const isRegression = kind === 'acgt-regression';
  assert.ok(isRegression || kind === 'ambiguity-conformance', 'unknown frozen suite');
  const frozenOracle = isRegression ? regression : ambiguity.oracle;
  assert.deepEqual(expectedOracle.evidence, frozenOracle.evidence, `${kind} frozen oracle evidence identity drift`);
  assert.equal(expectedOracle.aggregate?.sha256, frozenOracle.deterministic_aggregate.sha256, `${kind} frozen oracle aggregate identity drift`);
  assert.deepEqual(expectedOracle.contract, isRegression ? regression.contract : ambiguity.controlled_contract,
    `${kind} frozen oracle contract identity drift`);
  if (isRegression) {
    assert.deepEqual(
      oracle.value.replay?.source,
      { ...regressionReplayScript, path: 'qualification/oracle/replay.mjs' },
      'tracked regression oracle contract replay source identity drift',
    );
    const historicalContractBytes = Buffer.from(
      `${JSON.stringify(canonical({
        ...oracle.value,
        replay: { ...oracle.value.replay, source: regression.frozen_replay_source },
      }), null, 2)}\n`,
    );
    assert.deepEqual(
      identityForBytes(historicalContractBytes),
      regression.contract,
      'tracked regression oracle contract diverged from frozen #12 evidence outside replay.source',
    );
    assert.equal(corpus.id, natural.value.corpus_id, 'frozen regression corpus ID drift');
    assert.equal(corpus.records, natural.value.records, 'frozen regression corpus size drift');
    assertNaturalStrata(corpus.strata);
    assert.deepEqual(corpus.identity, natural.identity, 'frozen regression corpus identity drift');
    assert.deepEqual(corpus.manifest, natural.value.files['manifest.json'], 'frozen regression manifest identity drift');
    const { 'manifest.json': _manifest, ...fastas } = natural.value.files;
    assert.deepEqual(corpus.files, fastas, 'frozen regression FASTA inventory drift');
    assert.equal(corpus.source_manifest?.sha256, natural.value.source_manifest_sha256, 'frozen regression sources identity drift');
    assert.equal(corpus.selection_implementation?.sha256, natural.value.selection_implementation_sha256, 'frozen regression selection identity drift');
    assert.deepEqual(suite.comparator, oracle.value.comparator, 'frozen regression comparator drift');
  } else {
    assert.deepEqual(
      ambiguity.generator?.source,
      ambiguityGeneratorScript,
      'tracked ambiguity contract generator source identity drift',
    );
    assert.deepEqual(
      ambiguity.replay?.source,
      ambiguityReplayScript,
      'tracked ambiguity contract replay source identity drift',
    );
    for (const [label, historical] of [
      ['generator', ambiguity.generator?.frozen_evidence_source],
      ['replay', ambiguity.replay?.frozen_evidence_source],
    ]) {
      assert.ok(
        Number.isSafeInteger(historical?.bytes) && historical.bytes > 0 && /^[0-9a-f]{64}$/u.test(historical?.sha256 ?? ''),
        `tracked ambiguity contract frozen ${label} source identity is malformed`,
      );
    }
    for (const field of ['id', 'records', 'identity', 'manifest']) {
      assert.deepEqual(corpus[field], ambiguity.corpus[field], `frozen ambiguity corpus ${field} drift`);
    }
    assert.deepEqual(corpus.coverage, ambiguity.coverage, 'frozen ambiguity coverage drift');
    assert.deepEqual(suite.reverse_result_unavailability, ambiguity.reverse_result_unavailability,
      'frozen ambiguity reverse-result evidence drift');
  }
}
