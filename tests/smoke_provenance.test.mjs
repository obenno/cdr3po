import assert from 'node:assert/strict';
import test from 'node:test';
import { assertAnnotation, assertProfileDescriptors } from '../scripts/smoke-provenance.mjs';

test('consumer smoke rejects stale records and invented scope for custom references', () => {
  const provenance = {
    schema: 'cdr3po.annotation-provenance/2',
    compatibilityProfile: null,
    reference: { kind: 'custom', packId: null },
  };
  const record = { schema: 'cdr3po.annotation/3', provenance };
  assertAnnotation(record);
  assert.throws(() => assertAnnotation({ ...record, schema: 'cdr3po.annotation/2' }));
  assert.throws(() => assertAnnotation({ ...record, qualification: null }));
  for (const change of [
    { schema: 'cdr3po.annotation-provenance/1' },
    { qualification: null },
    { organism: 'human' },
    { locus: null },
    { compatibilityProfile: { id: 'human-bcr', revision: 5 } },
    { reference: { kind: 'pack', packId: 'human-bcr@1' } },
  ]) {
    assert.throws(() => assertAnnotation({ ...record, provenance: { ...provenance, ...change } }));
  }
});

test('consumer smoke rejects retired scope fields even for a known profile and reference', () => {
  const profile = 'human-bcr';
  const record = (extra = {}) => ({
    schema: 'cdr3po.annotation/3',
    provenance: {
      schema: 'cdr3po.annotation-provenance/2',
      compatibilityProfile: { id: profile, revision: 5 },
      reference: { kind: 'pack', packId: 'human-bcr@1' },
      ...extra,
    },
  });
  assertAnnotation(record(), profile);
  assert.throws(() => assertAnnotation(record({ qualification: null }), profile));
  for (const extra of [
    { organism: 'human' },
    { locus: 'IGH' },
    { organism: 'human', locus: 'IGH' },
    { organism: null },
    { organism: undefined },
    { locus: null },
    { locus: undefined },
  ]) {
    assert.throws(() => assertAnnotation(record(extra), profile));
  }
});

test('consumer smoke requires both revision 5 profile descriptors with no qualification fields', () => {
  const human = { schema: 'cdr3po.compatibility-profile/2', id: 'human-bcr', revision: 5 };
  const mouse = { ...human, id: 'mouse-bcr' };
  assertProfileDescriptors([human, mouse]);
  for (const change of [
    { id: human.id },
    { revision: 4 },
    { schema: 'cdr3po.compatibility-profile/1' },
    { qualification: null },
    { qualificationState: undefined },
    { qualificationEvidenceId: null },
  ]) {
    assert.throws(() => assertProfileDescriptors([human, { ...mouse, ...change }]));
  }
});
