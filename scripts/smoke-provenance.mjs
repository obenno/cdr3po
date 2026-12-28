import assert from 'node:assert/strict';

// Keep this module self-contained: the packed consumers run in clean projects.
export function assertProfileDescriptors(profiles) {
  assert.deepEqual(profiles.map(profile => profile.id).sort(), ['human-bcr', 'mouse-bcr']);
  for (const profile of profiles) {
    assert.equal(profile.schema, 'cdr3po.compatibility-profile/2');
    assert.equal(profile.revision, 5);
    assert.ok(!('qualification' in profile));
    assert.ok(!('qualificationState' in profile));
    assert.ok(!('qualificationEvidenceId' in profile));
  }
}

export function assertAnnotation(record, profile = null) {
  assert.equal(record.schema, 'cdr3po.annotation/3');
  assert.ok(!('qualification' in record));
  const { provenance } = record;
  assert.equal(provenance.schema, 'cdr3po.annotation-provenance/2');
  assert.ok(!('qualification' in provenance));
  assert.deepEqual(provenance.compatibilityProfile, profile === null ? null : { id: profile, revision: 5 });
  assert.equal(provenance.reference.kind, profile === null ? 'custom' : 'pack');
  assert.equal(provenance.reference.packId, profile === null ? null : `${profile}@1`);
  for (const key of ['organism', 'locus']) {
    assert.ok(!(key in provenance), `unexpected provenance.${key}`);
  }
}
