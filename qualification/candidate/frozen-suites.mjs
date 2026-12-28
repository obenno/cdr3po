import assert from 'node:assert/strict';
import fs from 'node:fs';
import { assertGoldenSuite, GOLDEN_BASIS } from './golden-suites.mjs';

const natural = JSON.parse(fs.readFileSync(new URL('../corpus/identity.json', import.meta.url)));

export function assertNaturalStrata(strata) {
  assert.deepEqual(strata, natural.strata, 'qualification ACGT strata must contain exactly 50 rows each for the six Human/Mouse IGH, IGK and IGL strata');
}

export function assertFrozenSuite(suite) {
  assert.ok(['acgt-regression', 'ambiguity-conformance'].includes(suite.kind), 'unknown frozen suite');
  assert.equal(suite.oracle.basis, GOLDEN_BASIS,
    `${suite.kind} frozen oracle evidence identity drift: the pinned golden oracle is required`);
  assertGoldenSuite(suite);
}
