const ATGC_SHA256 = '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c';
const CUSTOM_REFERENCE_SHA256 = 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c';
const HUMAN_REFERENCE_SHA256 = 'f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2';
const MOUSE_REFERENCE_SHA256 = '76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2';
const SOURCE_BASELINE_COMMIT = '4032f90b82b3cca6d56aaa7645cc7ee51dd3889c';
export function annotationRecordMutant(name) {
  const mutant = annotationRecordMutants().find((candidate) => candidate.name === name);
  if (mutant === undefined) throw new Error(`unknown worker runtime annotation mutant: ${name}`);
  return mutant;
}

export function bindingProvenance(provenance) {
  return structuredClone(provenance);
}

export function annotationEnvelopeFor(mutant) {
  const envelope = annotationEnvelope('ATGC', {
    profile: mutant.profile ?? null,
    scope: mutant.scope ?? { kind: 'unspecified' },
  });
  envelope.binding.provenance = bindingProvenance(envelope.record.provenance);
  return envelope;
}

export function runtimeValidationFor(mutant = {}) {
  const envelope = annotationEnvelope('ATGC', {
    profile: mutant.profile ?? null,
    scope: mutant.scope ?? { kind: 'unspecified' },
  });
  const { qualification: _qualification, schema: _schema, ...validation } = envelope.record.provenance;
  const unspecifiedScope = annotationEnvelope('ATGC', {
    profile: mutant.profile ?? null,
    scope: { kind: 'unspecified' },
  }).record.provenance.qualification;
  const knownScope = annotationEnvelope('ATGC', {
    profile: mutant.profile ?? null,
    scope: mutant.profile === undefined
      ? { kind: 'unspecified' }
      : { kind: 'known', organism: 'human', locus: 'IGH' },
  }).record.provenance.qualification;
  return {
    schema: 'cdr3po.runtime-validation/1',
    ...structuredClone(validation),
    qualification: {
      unspecifiedScope: structuredClone(unspecifiedScope),
      knownScope: structuredClone(knownScope),
    },
  };
}

export function coordinatedProfileForgery({
  profile = 'human-bcr',
  packId = profile === 'human-bcr' ? 'human-bcr@1' : 'mouse-bcr@1',
  rawSha256 = profile === 'human-bcr' ? HUMAN_REFERENCE_SHA256 : MOUSE_REFERENCE_SHA256,
} = {}) {
  const scope = { kind: 'unspecified' };
  const validation = runtimeValidationFor({ profile, scope });
  validation.compatibilityProfile.id = profile;
  validation.reference = { kind: 'pack', packId, rawSha256 };

  const envelope = annotationEnvelopeFor({ profile, scope });
  envelope.record.provenance.compatibilityProfile.id = profile;
  envelope.record.provenance.reference = { kind: 'pack', packId, rawSha256 };
  envelope.binding.rawReferenceSha256 = rawSha256;
  envelope.binding.provenance = bindingProvenance(envelope.record.provenance);
  return { validation, envelope };
}

export function coordinatedRuntimeForgery({
  field,
  value,
} = {}) {
  const validation = runtimeValidationFor();
  const envelope = annotationEnvelopeFor({});
  switch (field) {
    case 'cdr3poVersion':
      validation.cdr3poVersion = value;
      envelope.record.provenance.cdr3poVersion = value;
      break;
    case 'algorithm':
      validation.algorithm.id = value;
      envelope.record.provenance.algorithm.id = value;
      break;
    case 'queryPreparationPolicy':
      validation.queryPreparationPolicy = value;
      envelope.record.provenance.queryPreparationPolicy = value;
      break;
    case 'runtimeLimitPolicy':
      validation.runtimeLimitPolicy = value;
      envelope.record.provenance.runtimeLimitPolicy = value;
      break;
    case 'trust4Baseline':
      validation.trust4Baseline.version = value;
      envelope.record.provenance.trust4Baseline.version = value;
      break;
    default:
      throw new Error(`unsupported coordinated runtime forgery field: ${field}`);
  }
  envelope.binding.provenance = bindingProvenance(envelope.record.provenance);
  return { validation, envelope };
}

export function coordinatedQualificationForgery({
  profile,
  scope = { kind: 'unspecified' },
  qualification = { status: 'qualified', evidenceId: 'forged-evidence', reason: null },
} = {}) {
  const mutant = profile === undefined ? {} : { profile, scope };
  const validation = runtimeValidationFor(mutant);
  const branch = scope.kind === 'known' ? 'knownScope' : 'unspecifiedScope';
  validation.qualification[branch] = structuredClone(qualification);
  const envelope = annotationEnvelopeFor(mutant);
  envelope.record.provenance.qualification = structuredClone(qualification);
  envelope.binding.provenance = bindingProvenance(envelope.record.provenance);
  return { validation, envelope };
}

export function coordinatedCustomReferenceForgery(rawSha256 = '0'.repeat(64)) {
  const validation = runtimeValidationFor();
  const envelope = annotationEnvelopeFor({});
  validation.reference.rawSha256 = rawSha256;
  envelope.record.provenance.reference.rawSha256 = rawSha256;
  envelope.binding.rawReferenceSha256 = rawSha256;
  envelope.binding.provenance = bindingProvenance(envelope.record.provenance);
  return { validation, envelope };
}

export function requestForAnnotationMutant(mutant) {
  const scope = mutant.scope ?? { kind: 'unspecified' };
  return scope.kind === 'unspecified' ? 'ATGC' : { sequence: 'ATGC', scope };
}

export function annotationRecordMutants() {
  const cases = [
    mutation('record wrong type', 'record', 'type', (envelope) => { envelope.record = []; }),
    mutation('record missing field', 'record', 'fields', ({ record }) => delete record.provenance),
    mutation('record extra field', 'record', 'fields', ({ record }) => { record.extra = true; }),
    mutation('record wrong schema', 'record.schema', 'value', ({ record }) => { record.schema = 'cdr3po.annotation/1'; }),
    mutation('result wrong type', 'result', 'type', ({ record }) => { record.result = []; }),
    mutation('result missing field', 'result', 'fields', ({ record }) => delete record.result.junction),
    mutation('result extra field', 'result', 'fields', ({ record }) => { record.result.extra = true; }),
    mutation('result engine mismatch', 'result.engine', 'value', ({ record }) => { record.result.engine = 'other'; }),
    mutation('result query length wrong type', 'result.queryLength', 'type', ({ record }) => { record.result.queryLength = '4'; }),
    mutation('result query length mismatch', 'result.queryLength', 'mismatch', ({ record }) => { record.result.queryLength = 3; }),
    semanticMutation('orientation flag malformed', 'result.revComp', 'value', ({ record }) => { record.result.revComp = 'X'; }),
    mutation('binding wrong type', 'binding', 'type', (envelope) => { envelope.binding = []; }),
    mutation('binding missing field', 'binding', 'fields', ({ binding }) => delete binding.querySha256),
    mutation('binding extra field', 'binding', 'fields', ({ binding }) => { binding.extra = true; }),
    mutation('binding wrong schema', 'binding.schema', 'value', ({ binding }) => { binding.schema = 'cdr3po.result-binding/2'; }),
    mutation('binding engine malformed', 'binding.engine', 'value', ({ binding }) => { binding.engine = 'other'; }),
    mutation('binding query length out of range', 'binding.queryLength', 'range', ({ binding }) => { binding.queryLength = 0; }),
    mutation('binding prepared-query digest malformed', 'binding.querySha256', 'format', ({ binding }) => { binding.querySha256 = 'bad'; }),
    mutation('binding raw-query digest mismatch', 'binding.rawQuerySha256', 'mismatch', ({ binding }) => { binding.rawQuerySha256 = '0'.repeat(64); }),
    mutation('binding reference digest malformed', 'binding.rawReferenceSha256', 'format', ({ binding }) => { binding.rawReferenceSha256 = 'bad'; }),
    mutation('binding reference identity mismatch', 'binding.rawReferenceSha256', 'mismatch', ({ binding }) => { binding.rawReferenceSha256 = '0'.repeat(64); }),
    mutation('forged record and binding reference identity mismatch', 'binding.rawReferenceSha256', 'mismatch', ({ record, binding }) => {
      record.provenance.reference.rawSha256 = '0'.repeat(64);
      binding.rawReferenceSha256 = '0'.repeat(64);
    }),
    mutation('record reference identity mismatch', 'provenance.reference.rawSha256', 'mismatch', ({ record }) => {
      record.provenance.reference.rawSha256 = '0'.repeat(64);
    }),
    mutation('binding scope fields malformed', 'binding.scope', 'fields', ({ binding }) => { binding.scope.extra = true; }),
    mutation('binding scope mismatches request', 'binding.scope', 'mismatch', ({ binding }) => {
      binding.scope = { kind: 'known', organism: 'human', locus: 'IGH' };
    }),
    bindingMutation('binding provenance wrong type', 'binding.provenance', 'type', (envelope) => { envelope.binding.provenance = []; }),
    bindingMutation('binding provenance missing field', 'binding.provenance', 'fields', ({ binding }) => delete binding.provenance.qualification),
    bindingMutation('binding provenance extra field', 'binding.provenance', 'fields', ({ binding }) => { binding.provenance.extra = true; }),
    bindingMutation('binding provenance qualification wrong type', 'binding.provenance.qualification', 'type', ({ binding }) => { binding.provenance.qualification = []; }),
    mutation('AIRR wrong type', 'result.airr', 'type', ({ record }) => { record.result.airr = []; }),
    mutation('AIRR missing field', 'result.airr', 'fields', ({ record }) => delete record.result.airr.cdr1),
    mutation('AIRR extra field', 'result.airr', 'fields', ({ record }) => { record.result.airr.extra = true; }),
    mutation('AIRR non-string field', 'result.airr.cCigar', 'type', ({ record }) => { record.result.airr.cCigar = 4; }),
    mutation('AIRR prepared sequence mismatch', 'result.airr.sequence', 'mismatch', ({ record }) => { record.result.airr.sequence = 'TGCA'; }),
    mutation('AIRR prepared sequence length mismatch', 'result.airr.sequence', 'length', ({ record }) => { record.result.airr.sequence = 'A'; }),
    independentBindingMutation('forged prepared sequence and binding digest', 'binding', 'mismatch', ({ record, binding }) => {
      record.result.airr.sequence = 'TGCA';
      binding.querySha256 = 'e081f84772e0c1ab852bb6e3dad4ac634535243bb62892a96ed2604c25799c4d';
    }),
    independentBindingMutation('forged prepared sequence, length, and binding digest', 'binding', 'mismatch', ({ record, binding }) => {
      record.result.queryLength = 3;
      record.result.airr.sequence = 'TGC';
      for (const field of ['vCall', 'dCall', 'jCall', 'cCall']) {
        record.result[field].queryEnd = 3;
      }
      record.result.junction.queryEnd = 3;
      binding.queryLength = 3;
      binding.querySha256 = '404ef1e2b23855bbb8c00c56e854e05ace03469fe6433c06a567b0f6957d0f18';
    }),
    semanticMutation('AIRR complete-VDJ malformed', 'result.airr.completeVdj', 'value', ({ record }) => { record.result.airr.completeVdj = 'X'; }),
    mutation('AIRR identity wrong type', 'result.airr.vIdentity', 'type', ({ record }) => { record.result.airr.vIdentity = 100; }),
    semanticMutation('AIRR V identity malformed', 'result.airr.vIdentity', 'format', ({ record }) => { record.result.airr.vIdentity = '1e2'; }),
    semanticMutation('AIRR J identity malformed', 'result.airr.jIdentity', 'format', ({ record }) => { record.result.airr.jIdentity = '-1'; }),
    semanticMutation('AIRR V identity noncanonical', 'result.airr.vIdentity', 'format', ({ record }) => { record.result.airr.vIdentity = '0100.00'; }),
    semanticMutation('AIRR J identity noncanonical', 'result.airr.jIdentity', 'format', ({ record }) => { record.result.airr.jIdentity = '100.0'; }),
    semanticMutation('AIRR V identity out of range', 'result.airr.vIdentity', 'range', ({ record }) => { record.result.airr.vIdentity = '100.01'; }),
    semanticMutation('AIRR J identity out of range', 'result.airr.jIdentity', 'range', ({ record }) => { record.result.airr.jIdentity = '101.00'; }),
    mutation('provenance wrong type', 'provenance', 'type', ({ record }) => { record.provenance = []; }),
    mutation('provenance missing field', 'provenance', 'fields', ({ record }) => delete record.provenance.reference),
    mutation('provenance extra field', 'provenance', 'fields', ({ record }) => { record.provenance.extra = true; }),
    mutation('provenance wrong schema', 'provenance.schema', 'value', ({ record }) => { record.provenance.schema = 'wrong'; }),
    mutation('provenance package version mismatch', 'provenance.cdr3poVersion', 'value', ({ record }) => { record.provenance.cdr3poVersion = '9.9.9'; }),
    mutation('provenance query policy mismatch', 'provenance.queryPreparationPolicy', 'value', ({ record }) => { record.provenance.queryPreparationPolicy = 'other'; }),
    mutation('provenance runtime-limit policy mismatch', 'provenance.runtimeLimitPolicy', 'value', ({ record }) => { record.provenance.runtimeLimitPolicy = 'other'; }),
    mutation('record and binding package version mismatch runtime contract', 'binding.provenance.cdr3poVersion', 'value', ({ record, binding }) => {
      record.provenance.cdr3poVersion = '9.9.9';
      binding.provenance.cdr3poVersion = '9.9.9';
    }),
    mutation('record and binding algorithm mismatch runtime contract', 'binding.provenance.algorithm.id', 'value', ({ record, binding }) => {
      record.provenance.algorithm.id = 'other';
      binding.provenance.algorithm.id = 'other';
    }),
    mutation('record and binding query policy mismatch runtime contract', 'binding.provenance.queryPreparationPolicy', 'value', ({ record, binding }) => {
      record.provenance.queryPreparationPolicy = 'other';
      binding.provenance.queryPreparationPolicy = 'other';
    }),
    mutation('record and binding runtime-limit policy mismatch runtime contract', 'binding.provenance.runtimeLimitPolicy', 'value', ({ record, binding }) => {
      record.provenance.runtimeLimitPolicy = 'other';
      binding.provenance.runtimeLimitPolicy = 'other';
    }),
    mutation('record and binding qualification mismatch runtime contract', 'binding.provenance.qualification.status', 'value', ({ record, binding }) => {
      const qualification = { status: 'qualified', evidenceId: 'forged-evidence', reason: null };
      record.provenance.qualification = structuredClone(qualification);
      binding.provenance.qualification = structuredClone(qualification);
    }),
    mutation('algorithm provenance wrong type', 'provenance.algorithm', 'type', ({ record }) => { record.provenance.algorithm = []; }),
    mutation('algorithm provenance missing field', 'provenance.algorithm', 'fields', ({ record }) => delete record.provenance.algorithm.id),
    mutation('algorithm provenance extra field', 'provenance.algorithm', 'fields', ({ record }) => { record.provenance.algorithm.extra = true; }),
    mutation('algorithm ID mismatch', 'provenance.algorithm.id', 'value', ({ record }) => { record.provenance.algorithm.id = 'other'; }),
    mutation('algorithm source version mismatch', 'provenance.algorithm.sourceBaselineVersion', 'value', ({ record }) => { record.provenance.algorithm.sourceBaselineVersion = 'v0'; }),
    mutation('algorithm source commit mismatch', 'provenance.algorithm.sourceBaselineCommit', 'value', ({ record }) => { record.provenance.algorithm.sourceBaselineCommit = '0'.repeat(40); }),
    mutation('custom profile wrong type', 'provenance.compatibilityProfile', 'type', ({ record }) => { record.provenance.compatibilityProfile = 'human-bcr'; }),
    mutation('custom profile nullability mismatch', 'provenance.compatibilityProfile', 'value', ({ record }) => {
      record.provenance.compatibilityProfile = { id: 'human-bcr', revision: 2 };
    }),
    mutation('custom TRUST4 baseline wrong type', 'provenance.trust4Baseline', 'type', ({ record }) => { record.provenance.trust4Baseline = 'v1.1.10'; }),
    mutation('custom TRUST4 baseline nullability mismatch', 'provenance.trust4Baseline', 'value', ({ record }) => {
      record.provenance.trust4Baseline = { version: 'v1.1.10', commit: SOURCE_BASELINE_COMMIT };
    }),
    mutation('reference provenance wrong type', 'provenance.reference', 'type', ({ record }) => { record.provenance.reference = []; }),
    mutation('reference provenance missing field', 'provenance.reference', 'fields', ({ record }) => delete record.provenance.reference.packId),
    mutation('reference provenance extra field', 'provenance.reference', 'fields', ({ record }) => { record.provenance.reference.extra = true; }),
    mutation('custom reference kind mismatch', 'provenance.reference.kind', 'value', ({ record }) => { record.provenance.reference.kind = 'pack'; }),
    mutation('custom reference pack ID mismatch', 'provenance.reference.packId', 'mismatch', ({ record }) => { record.provenance.reference.packId = 'human-bcr@1'; }),
    mutation('reference digest malformed', 'provenance.reference.rawSha256', 'format', ({ record }) => { record.provenance.reference.rawSha256 = 'bad'; }),
    mutation('custom reference digest mismatch', 'provenance.reference.rawSha256', 'mismatch', ({ record }) => { record.provenance.reference.rawSha256 = '0'.repeat(64); }),
    mutation('qualification provenance wrong type', 'provenance.qualification', 'type', ({ record }) => { record.provenance.qualification = []; }),
    mutation('qualification provenance missing field', 'provenance.qualification', 'fields', ({ record }) => delete record.provenance.qualification.reason),
    mutation('qualification provenance extra field', 'provenance.qualification', 'fields', ({ record }) => { record.provenance.qualification.extra = true; }),
    mutation('qualification status malformed', 'provenance.qualification.status', 'value', ({ record }) => { record.provenance.qualification.status = 'pending'; }),
    mutation('qualification evidence ID wrong type', 'provenance.qualification.evidenceId', 'type', ({ record }) => { record.provenance.qualification.evidenceId = 1; }),
    mutation('qualification reason wrong type', 'provenance.qualification.reason', 'type', ({ record }) => { record.provenance.qualification.reason = 1; }),
    mutation('qualification qualified combination malformed', 'provenance.qualification', 'combination', ({ record }) => {
      record.provenance.qualification = { status: 'qualified', evidenceId: null, reason: null };
    }),
    mutation('qualification unqualified combination malformed', 'provenance.qualification', 'combination', ({ record }) => {
      record.provenance.qualification = { status: 'unqualified', evidenceId: 'evidence', reason: null };
    }),
    mutation('custom qualification reason mismatch', 'provenance.qualification.reason', 'mismatch', ({ record }) => {
      record.provenance.qualification.reason = 'SCOPE_UNVERIFIED';
    }),
    mutation('warnings wrong type', 'result.warnings', 'type', ({ record }) => { record.result.warnings = 'warning'; }),
    mutation('warning entry wrong type', 'result.warnings[0]', 'type', ({ record }) => { record.result.warnings = [1]; }),
    semanticMutation('warning policy violation', 'result.warnings[0]', 'value', ({ record }) => { record.result.warnings = ['unknown warning']; }),
  ];

  for (const field of ['vCall', 'dCall', 'jCall', 'cCall']) {
    cases.push(
      mutation(`${field} wrong type`, `result.${field}`, 'type', ({ record }) => { record.result[field] = []; }),
      mutation(`${field} missing field`, `result.${field}`, 'fields', ({ record }) => delete record.result[field].id),
      mutation(`${field} extra field`, `result.${field}`, 'fields', ({ record }) => { record.result[field].extra = true; }),
      mutation(`${field} empty ID`, `result.${field}.id`, 'value', ({ record }) => { record.result[field].id = ''; }),
      mutation(`${field} fractional coordinate`, `result.${field}.queryStart`, 'integer', ({ record }) => { record.result[field].queryStart = 1.5; }),
      mutation(`${field} zero coordinate`, `result.${field}.queryStart`, 'range', ({ record }) => { record.result[field].queryStart = 0; }),
      semanticMutation(`${field} reversed query coordinates`, `result.${field}`, 'coordinates', ({ record }) => { record.result[field].queryStart = 3; record.result[field].queryEnd = 2; }),
      semanticMutation(`${field} reversed reference coordinates`, `result.${field}`, 'coordinates', ({ record }) => { record.result[field].referenceStart = 3; record.result[field].referenceEnd = 2; }),
      semanticMutation(`${field} query end beyond prepared length`, `result.${field}`, 'coordinates', ({ record }) => { record.result[field].queryEnd = 5; }),
    );
  }
  cases.push(
    mutation('gene-call negative coordinate', 'result.vCall.queryStart', 'range', ({ record }) => { record.result.vCall.queryStart = -1; }),
    mutation('gene-call unsafe coordinate', 'result.vCall.queryStart', 'integer', ({ record }) => { record.result.vCall.queryStart = Number.MAX_SAFE_INTEGER + 1; }),
    mutation('junction wrong type', 'result.junction', 'type', ({ record }) => { record.result.junction = []; }),
    mutation('junction missing field', 'result.junction', 'fields', ({ record }) => delete record.result.junction.sequence),
    mutation('junction extra field', 'result.junction', 'fields', ({ record }) => { record.result.junction.extra = true; }),
    mutation('junction sequence wrong type', 'result.junction.sequence', 'type', ({ record }) => { record.result.junction.sequence = 1; }),
    mutation('junction amino acids wrong type', 'result.junction.aminoAcids', 'type', ({ record }) => { record.result.junction.aminoAcids = 1; }),
    mutation('junction productive wrong type', 'result.junction.productive', 'type', ({ record }) => { record.result.junction.productive = 'T'; }),
    semanticMutation('junction one-null endpoint', 'result.junction', 'coordinates', ({ record }) => { record.result.junction.queryStart = null; }),
    mutation('junction zero coordinate', 'result.junction.queryStart', 'range', ({ record }) => { record.result.junction.queryStart = 0; }),
    mutation('junction fractional coordinate', 'result.junction.queryStart', 'integer', ({ record }) => { record.result.junction.queryStart = 1.5; }),
    mutation('junction negative coordinate', 'result.junction.queryStart', 'range', ({ record }) => { record.result.junction.queryStart = -1; }),
    mutation('junction unsafe coordinate', 'result.junction.queryStart', 'integer', ({ record }) => { record.result.junction.queryStart = Number.MAX_SAFE_INTEGER + 1; }),
    semanticMutation('junction reversed coordinates', 'result.junction', 'coordinates', ({ record }) => { record.result.junction.queryStart = 3; record.result.junction.queryEnd = 2; }),
    semanticMutation('junction end beyond prepared length', 'result.junction', 'coordinates', ({ record }) => { record.result.junction.queryEnd = 5; }),
  );

  const knownScope = { kind: 'known', organism: 'human', locus: 'IGH' };
  cases.push(
    profileMutation('profile provenance missing', knownScope, 'provenance.compatibilityProfile', 'type', ({ record }) => { record.provenance.compatibilityProfile = null; }),
    profileMutation('profile provenance missing field', knownScope, 'provenance.compatibilityProfile', 'fields', ({ record }) => { delete record.provenance.compatibilityProfile.revision; }),
    profileMutation('profile provenance extra field', knownScope, 'provenance.compatibilityProfile', 'fields', ({ record }) => { record.provenance.compatibilityProfile.extra = true; }),
    profileMutation('profile ID mismatch', knownScope, 'provenance.compatibilityProfile.id', 'value', ({ record }) => { record.provenance.compatibilityProfile.id = 'mouse-bcr'; }),
    profileMutation('profile revision mismatch', knownScope, 'provenance.compatibilityProfile.revision', 'mismatch', ({ record }) => { record.provenance.compatibilityProfile.revision = 1; }),
    profileMutation('profile reference kind mismatch', knownScope, 'provenance.reference.kind', 'value', ({ record }) => { record.provenance.reference.kind = 'custom'; }),
    profileMutation('profile pack ID mismatch', knownScope, 'provenance.reference.packId', 'mismatch', ({ record }) => { record.provenance.reference.packId = 'mouse-bcr@1'; }),
    profileMutation('profile raw reference digest mismatch', knownScope, 'provenance.reference.rawSha256', 'mismatch', ({ record }) => { record.provenance.reference.rawSha256 = '0'.repeat(64); }),
    profileMutation('profile binding reference identity mismatch', knownScope, 'binding.rawReferenceSha256', 'mismatch', ({ binding }) => { binding.rawReferenceSha256 = '0'.repeat(64); }),
    profileMutation('profile TRUST4 baseline missing', knownScope, 'provenance.trust4Baseline', 'type', ({ record }) => { record.provenance.trust4Baseline = null; }),
    profileMutation('profile TRUST4 baseline missing field', knownScope, 'provenance.trust4Baseline', 'fields', ({ record }) => { delete record.provenance.trust4Baseline.commit; }),
    profileMutation('profile TRUST4 baseline extra field', knownScope, 'provenance.trust4Baseline', 'fields', ({ record }) => { record.provenance.trust4Baseline.extra = true; }),
    profileMutation('profile TRUST4 version mismatch', knownScope, 'provenance.trust4Baseline.version', 'value', ({ record }) => { record.provenance.trust4Baseline.version = 'v0'; }),
    profileMutation('profile TRUST4 commit mismatch', knownScope, 'provenance.trust4Baseline.commit', 'value', ({ record }) => { record.provenance.trust4Baseline.commit = '0'.repeat(40); }),
    profileMutation('profile qualification evidence ID mismatch', knownScope, 'provenance.qualification.evidenceId', 'mismatch', ({ record }) => { record.provenance.qualification.evidenceId = 'forged-evidence'; }),
    profileMutation('profile qualification status mismatch', knownScope, 'provenance.qualification.status', 'value', ({ record }) => {
      record.provenance.qualification = { status: 'unqualified', evidenceId: null, reason: 'PROFILE_NOT_QUALIFIED' };
    }),
    profileMutation('profile binding scope mismatch', knownScope, 'binding.scope', 'mismatch', ({ binding }) => {
      binding.scope = { kind: 'known', organism: 'human', locus: 'IGK' };
    }),
    profileMutation('unspecified profile qualification reason mismatch', { kind: 'unspecified' }, 'provenance.qualification.reason', 'mismatch', ({ record }) => {
      record.provenance.qualification.reason = 'PROFILE_NOT_QUALIFIED';
    }),
  );
  return cases;
}

function annotationEnvelope(sequence, { profile, scope }) {
  if (sequence !== 'ATGC') throw new Error('annotation mutant fixtures only support ATGC');
  const profileProvenance = profile === null ? null : { id: profile, revision: 2 };
  const reference = profile === null
    ? { kind: 'custom', packId: null, rawSha256: CUSTOM_REFERENCE_SHA256 }
    : { kind: 'pack', packId: 'human-bcr@1', rawSha256: HUMAN_REFERENCE_SHA256 };
  const trust4Baseline = profile === null
    ? null
    : { version: 'v1.1.10', commit: SOURCE_BASELINE_COMMIT };
  const qualification = profile === null
    ? { status: 'unqualified', evidenceId: null, reason: 'CUSTOM_REFERENCE' }
    : scope.kind === 'known'
      ? {
          status: 'qualified',
          evidenceId: 'cdr3po-1.0.0-bcr-qualification-2026-12-06',
          reason: null,
        }
      : { status: 'unqualified', evidenceId: null, reason: 'SCOPE_UNVERIFIED' };
  const call = (id) => ({ id, queryStart: 1, queryEnd: 4, referenceStart: 1, referenceEnd: 4 });
  return {
    record: {
      schema: 'cdr3po.annotation/2',
      result: {
        engine: 'trust4-port',
        queryLength: 4,
        revComp: 'F',
        vCall: call('V*01'),
        dCall: call('D*01'),
        jCall: call('J*01'),
        cCall: call('C*01'),
        junction: { sequence: 'ATGC', aminoAcids: 'M', productive: true, queryStart: 1, queryEnd: 4 },
        airr: {
          sequence,
          vCigar: '4M',
          dCigar: '4M',
          jCigar: '4M',
          cCigar: '4M',
          sequenceAlignment: sequence,
          germlineAlignment: sequence,
          cdr1: 'A',
          cdr2: 'T',
          vIdentity: '100.00',
          jIdentity: '100.00',
          completeVdj: 'T',
        },
        warnings: [],
      },
      provenance: {
        schema: 'cdr3po.annotation-provenance/1',
        cdr3poVersion: '1.0.0',
        algorithm: {
          id: 'trust4-standalone-port',
          sourceBaselineVersion: 'v1.1.10',
          sourceBaselineCommit: SOURCE_BASELINE_COMMIT,
        },
        queryPreparationPolicy: 'iupac-query-preparation/1',
        runtimeLimitPolicy: 'runtime-limits/1',
        compatibilityProfile: profileProvenance,
        reference,
        trust4Baseline,
        qualification,
      },
    },
    binding: {
      schema: 'cdr3po.result-binding/1',
      engine: 'trust4-port',
      queryLength: 4,
      querySha256: ATGC_SHA256,
      rawQuerySha256: ATGC_SHA256,
      rawReferenceSha256: profile === null ? CUSTOM_REFERENCE_SHA256 : HUMAN_REFERENCE_SHA256,
      scope: structuredClone(scope),
    },
  };
}

function mutation(name, path, category, mutate) {
  return Object.freeze({
    name,
    rustRecord: path === 'record' || path.startsWith('record.') ||
      path === 'result' || path.startsWith('result.') ||
      path === 'provenance' || path.startsWith('provenance.'),
    details: Object.freeze({ path, category }),
    mutate,
  });
}

function semanticMutation(name, path, category, mutate) {
  return Object.freeze({
    name,
    rustSemantic: true,
    rustRecord: true,
    realWorker: true,
    details: Object.freeze({ path, category }),
    mutate,
  });
}

function bindingMutation(name, path, category, mutate) {
  return Object.freeze({
    name,
    details: Object.freeze({ path, category }),
    mutate(envelope) {
      mutate(envelope);
      if (typeof envelope.record === 'object' && envelope.record !== null) {
        envelope.record.provenance = {
          ...structuredClone(envelope.binding.provenance),
        };
      }
    },
  });
}

function independentBindingMutation(name, path, category, mutate) {
  return Object.freeze({
    name,
    independentBinding: true,
    realWorker: true,
    details: Object.freeze({ path, category }),
    mutate,
  });
}

function profileMutation(name, scope, path, category, mutate) {
  return Object.freeze({
    name,
    rustRecord: !path.startsWith('binding.'),
    profile: 'human-bcr',
    scope: Object.freeze({ ...scope }),
    details: Object.freeze({ path, category }),
    mutate,
  });
}
