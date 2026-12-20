import type {
  AirrFields,
  AnnotationEngine,
  AnnotationProvenance,
  AnnotationRequest,
  AnnotationRecord,
  AnnotationResult,
  GeneCall,
  Junction,
  ProfileId,
  QueryScopeEvidence,
  QualificationProvenance,
  ReferencePackId,
  ReferenceProvenance
} from "./contracts.js";
import { Cdr3poError, errorFromEnvelope, safeContractViolationDetails } from "./errors.js";

export interface ResultBinding {
  readonly schema: "cdr3po.result-binding/1";
  readonly engine: AnnotationEngine;
  readonly queryLength: number;
  readonly querySha256: string;
  readonly rawQuerySha256: string;
  readonly scope: QueryScopeEvidence;
  readonly rawReferenceSha256: string;
  readonly provenance: ResultBindingProvenance;
}

export interface PreparedQueryBinding {
  readonly schema: "cdr3po.prepared-query-binding/1";
  readonly queryLength: number;
  readonly querySha256: string;
  readonly rawQuerySha256: string;
}

type ResultBindingProvenance = AnnotationProvenance;

// Direct, the host validator and Worker startup all require result-aware Rust validation.
const RUNTIME_VALIDATION_SCHEMA = "cdr3po.runtime-validation/2";

export interface RuntimeValidationContract {
  readonly schema: typeof RUNTIME_VALIDATION_SCHEMA;
  readonly cdr3poVersion: string;
  readonly algorithm: AnnotationProvenance["algorithm"];
  readonly queryPreparationPolicy: string;
  readonly runtimeLimitPolicy: string;
  readonly compatibilityProfile: AnnotationProvenance["compatibilityProfile"];
  readonly reference: ReferenceProvenance;
  readonly trust4Baseline: AnnotationProvenance["trust4Baseline"];
  readonly qualification: RuntimeQualificationContract;
}

export interface RuntimeQualificationContract {
  readonly unspecifiedScope: QualificationProvenance;
  readonly knownScope: QualificationProvenance;
}

export interface AnnotationValidationContext {
  readonly binding: ResultBinding;
  readonly preparedQueryBinding: PreparedQueryBinding;
  readonly runtime: RuntimeValidationContract;
}

export type AnnotationReferenceBinding =
  | {
      readonly kind: "custom";
      readonly cdr3poVersion: string;
      readonly algorithm: AnnotationProvenance["algorithm"];
      readonly queryPreparationPolicy: string;
      readonly runtimeLimitPolicy: string;
      readonly rawSha256: string;
      readonly qualification: RuntimeQualificationContract;
    }
  | {
      readonly kind: "profile";
      readonly profile: ProfileId;
      readonly revision: number;
      readonly packId: ReferencePackId;
      readonly rawSha256: string;
      readonly cdr3poVersion: string;
      readonly algorithm: AnnotationProvenance["algorithm"];
      readonly queryPreparationPolicy: string;
      readonly runtimeLimitPolicy: string;
      readonly trust4Baseline: NonNullable<AnnotationProvenance["trust4Baseline"]>;
      readonly qualification: RuntimeQualificationContract;
    };

const SHA256 = /^[0-9a-f]{64}$/;
const ALLOWED_WARNINGS = new Set([
  "no D segment assigned between V and J calls",
  "no J segment passed the seed threshold",
  "no V segment passed the seed threshold"
]);
export function parseRecordValidationOutput(json: string): void {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw canonicalContractViolation({ path: "record", category: "json" });
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw canonicalContractViolation({ path: "record", category: "value" });
  }
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, "schema") && record.schema === "cdr3po.error/1") {
    const error = errorFromEnvelope(record, {
      code: "RESULT_CONTRACT_VIOLATION",
      operation: "annotation.annotate",
      message: "annotation runtime returned an invalid Annotation Record",
      details: Object.freeze({ path: "record", category: "value" })
    });
    if (error.code === "RESOURCE_LIMIT_EXCEEDED" || error.code === "RUNTIME_TERMINATED") {
      throw error;
    }
    if (error.code === "RESULT_CONTRACT_VIOLATION") {
      throw canonicalContractViolation(error.details);
    }
    throw canonicalContractViolation({ path: "record", category: "value" });
  }
  if (
    !Object.prototype.hasOwnProperty.call(record, "schema") ||
    record.schema !== "cdr3po.annotation/2"
  ) {
    throw canonicalContractViolation({ path: "record", category: "value" });
  }
}

export function decodeResultBinding(value: unknown): ResultBinding {
  const binding = exactKeys(
    objectAt(value, "binding"),
    [
      "engine",
      "queryLength",
      "querySha256",
      "rawQuerySha256",
      "rawReferenceSha256",
      "provenance",
      "schema",
      "scope"
    ],
    "binding"
  );
  literal(binding.schema, "cdr3po.result-binding/1", "binding.schema");
  literal(binding.engine, "trust4-port", "binding.engine");
  positiveSafeInteger(binding.queryLength, "binding.queryLength");
  digest(binding.querySha256, "binding.querySha256");
  digest(binding.rawQuerySha256, "binding.rawQuerySha256");
  digest(binding.rawReferenceSha256, "binding.rawReferenceSha256");
  const scope = validateScope(binding.scope, "binding.scope");
  const provenance = validateBindingProvenance(binding.provenance);
  return {
    schema: "cdr3po.result-binding/1",
    engine: "trust4-port",
    queryLength: binding.queryLength,
    querySha256: binding.querySha256,
    rawQuerySha256: binding.rawQuerySha256,
    scope,
    rawReferenceSha256: binding.rawReferenceSha256,
    provenance
  };
}

export function decodePreparedQueryBinding(value: unknown): PreparedQueryBinding {
  const binding = exactKeys(
    objectAt(value, "preparedQueryBinding"),
    ["queryLength", "querySha256", "rawQuerySha256", "schema"],
    "preparedQueryBinding"
  );
  literal(
    binding.schema,
    "cdr3po.prepared-query-binding/1",
    "preparedQueryBinding.schema"
  );
  positiveSafeInteger(binding.queryLength, "preparedQueryBinding.queryLength");
  digest(binding.querySha256, "preparedQueryBinding.querySha256");
  digest(binding.rawQuerySha256, "preparedQueryBinding.rawQuerySha256");
  return {
    schema: "cdr3po.prepared-query-binding/1",
    queryLength: binding.queryLength,
    querySha256: binding.querySha256,
    rawQuerySha256: binding.rawQuerySha256
  };
}

export function preparedQueryBindingFromResultBinding(
  binding: ResultBinding
): PreparedQueryBinding {
  return Object.freeze({
    schema: "cdr3po.prepared-query-binding/1",
    queryLength: binding.queryLength,
    querySha256: binding.querySha256,
    rawQuerySha256: binding.rawQuerySha256
  });
}

export function sameResultBinding(left: ResultBinding, right: ResultBinding): boolean {
  return left.schema === right.schema &&
    left.engine === right.engine &&
    left.queryLength === right.queryLength &&
    left.querySha256 === right.querySha256 &&
    left.rawQuerySha256 === right.rawQuerySha256 &&
    sameScope(left.scope, right.scope) &&
    left.rawReferenceSha256 === right.rawReferenceSha256 &&
    sameProvenance(left.provenance, right.provenance);
}

export function sameRuntimeValidationContract(
  left: RuntimeValidationContract,
  right: RuntimeValidationContract
): boolean {
  return left.schema === right.schema &&
    left.cdr3poVersion === right.cdr3poVersion &&
    sameAlgorithm(left.algorithm, right.algorithm) &&
    left.queryPreparationPolicy === right.queryPreparationPolicy &&
    left.runtimeLimitPolicy === right.runtimeLimitPolicy &&
    sameOptionalProfile(left.compatibilityProfile, right.compatibilityProfile) &&
    sameReference(left.reference, right.reference) &&
    sameOptionalBaseline(left.trust4Baseline, right.trust4Baseline) &&
    sameQualification(left.qualification.unspecifiedScope, right.qualification.unspecifiedScope) &&
    sameQualification(left.qualification.knownScope, right.qualification.knownScope);
}

export function decodeRuntimeValidationContract(
  value: unknown,
  referenceBinding?: AnnotationReferenceBinding
): RuntimeValidationContract {
  const validation = exactKeys(
    objectAt(value, "runtime.validation"),
    [
      "algorithm",
      "cdr3poVersion",
      "compatibilityProfile",
      "qualification",
      "queryPreparationPolicy",
      "reference",
      "runtimeLimitPolicy",
      "schema",
      "trust4Baseline"
    ],
    "runtime.validation"
  );
  literal(validation.schema, RUNTIME_VALIDATION_SCHEMA, "runtime.validation.schema");
  nonemptyString(validation.cdr3poVersion, "runtime.validation.cdr3poVersion");
  const algorithm = validateAlgorithmShape(validation.algorithm, "runtime.validation.algorithm");
  nonemptyString(validation.queryPreparationPolicy, "runtime.validation.queryPreparationPolicy");
  nonemptyString(validation.runtimeLimitPolicy, "runtime.validation.runtimeLimitPolicy");
  const compatibilityProfile = validateOptionalProfile(
    validation.compatibilityProfile,
    "runtime.validation.compatibilityProfile"
  );
  const reference = validateReferenceShape(validation.reference, "runtime.validation.reference");
  const trust4Baseline = validateOptionalBaseline(
    validation.trust4Baseline,
    "runtime.validation.trust4Baseline"
  );
  const qualification = validateRuntimeQualification(validation.qualification);
  const decoded: RuntimeValidationContract = {
    schema: RUNTIME_VALIDATION_SCHEMA,
    cdr3poVersion: validation.cdr3poVersion,
    algorithm,
    queryPreparationPolicy: validation.queryPreparationPolicy,
    runtimeLimitPolicy: validation.runtimeLimitPolicy,
    compatibilityProfile,
    reference,
    trust4Baseline,
    qualification
  };
  validateRuntimeReferenceCombination(decoded);
  if (referenceBinding !== undefined) {
    validateRuntimeReferenceBinding(decoded, referenceBinding);
  }
  return decoded;
}

export function decodeAnnotationRecord(
  value: unknown,
  context: AnnotationValidationContext,
  request?: Required<AnnotationRequest>
): AnnotationRecord {
  const binding = decodeResultBinding(context.binding);
  const preparedQueryBinding = decodePreparedQueryBinding(context.preparedQueryBinding);
  const runtime = decodeRuntimeValidationContract(context.runtime);
  equal(binding.rawReferenceSha256, runtime.reference.rawSha256, "binding.rawReferenceSha256");
  if (
    binding.queryLength !== preparedQueryBinding.queryLength ||
    binding.querySha256 !== preparedQueryBinding.querySha256
  ) {
    violation("binding", "mismatch");
  }
  equal(binding.rawQuerySha256, preparedQueryBinding.rawQuerySha256, "binding.rawQuerySha256");
  const record = exactKeys(objectAt(value, "record"), ["provenance", "result", "schema"], "record");
  literal(record.schema, "cdr3po.annotation/2", "record.schema");
  const result = validateResult(record.result, binding);
  if (request !== undefined) validateRequestBinding(binding, request);
  const provenance = validateProvenance(
    record.provenance,
    binding.provenance,
    runtime,
    binding.scope
  );
  return { schema: "cdr3po.annotation/2", result, provenance };
}

function validateRequestBinding(binding: ResultBinding, request: Required<AnnotationRequest>): void {
  equal(binding.rawQuerySha256, sha256Hex(request.sequence), "binding.rawQuerySha256");
  const requestScope = validateScope(request.scope, "request.scope");
  if (!sameScope(binding.scope, requestScope)) violation("binding.scope", "mismatch");
}

function validateScope(value: unknown, path: string): QueryScopeEvidence {
  const data = exactDataProperties(objectAt(value, path), path);
  if (data.kind === "unspecified") {
    exactKeys(data, ["kind"], path);
    return { kind: "unspecified" };
  }
  const scope = exactKeys(data, ["kind", "locus", "organism"], path);
  literal(scope.kind, "known", `${path}.kind`);
  if (scope.organism !== "human" && scope.organism !== "mouse") {
    violation(`${path}.organism`, "value");
  }
  if (
    scope.locus !== "IGH" &&
    scope.locus !== "IGK" &&
    scope.locus !== "IGL" &&
    scope.locus !== "TRA" &&
    scope.locus !== "TRB" &&
    scope.locus !== "TRD" &&
    scope.locus !== "TRG"
  ) {
    violation(`${path}.locus`, "value");
  }
  return {
    kind: "known",
    organism: scope.organism,
    locus: scope.locus
  };
}

function sameScope(left: QueryScopeEvidence, right: QueryScopeEvidence): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "unspecified" || right.kind === "unspecified") return true;
  return left.organism === right.organism && left.locus === right.locus;
}

function sameProvenance(left: AnnotationProvenance, right: AnnotationProvenance): boolean {
  return left.schema === right.schema &&
    left.cdr3poVersion === right.cdr3poVersion &&
    sameAlgorithm(left.algorithm, right.algorithm) &&
    left.queryPreparationPolicy === right.queryPreparationPolicy &&
    left.runtimeLimitPolicy === right.runtimeLimitPolicy &&
    sameOptionalProfile(left.compatibilityProfile, right.compatibilityProfile) &&
    sameReference(left.reference, right.reference) &&
    sameOptionalBaseline(left.trust4Baseline, right.trust4Baseline) &&
    sameQualification(left.qualification, right.qualification);
}

function sameAlgorithm(
  left: AnnotationProvenance["algorithm"],
  right: AnnotationProvenance["algorithm"]
): boolean {
  return left.id === right.id &&
    left.sourceBaselineVersion === right.sourceBaselineVersion &&
    left.sourceBaselineCommit === right.sourceBaselineCommit;
}

function sameOptionalProfile(
  left: AnnotationProvenance["compatibilityProfile"],
  right: AnnotationProvenance["compatibilityProfile"]
): boolean {
  if (left === null || right === null) return left === right;
  return left.id === right.id && left.revision === right.revision;
}

function sameReference(left: ReferenceProvenance, right: ReferenceProvenance): boolean {
  return left.kind === right.kind &&
    left.packId === right.packId &&
    left.rawSha256 === right.rawSha256;
}

function sameOptionalBaseline(
  left: AnnotationProvenance["trust4Baseline"],
  right: AnnotationProvenance["trust4Baseline"]
): boolean {
  if (left === null || right === null) return left === right;
  return left.version === right.version && left.commit === right.commit;
}

function sameQualification(
  left: QualificationProvenance,
  right: QualificationProvenance
): boolean {
  return left.status === right.status &&
    left.evidenceId === right.evidenceId &&
    left.reason === right.reason;
}

function validateResult(
  value: unknown,
  binding: ResultBinding
): AnnotationResult {
  const result = exactKeys(
    objectAt(value, "result"),
    ["airr", "cCall", "dCall", "engine", "jCall", "junction", "queryLength", "revComp", "vCall", "warnings"],
    "result"
  );
  literal(result.engine, binding.engine, "result.engine");
  positiveSafeInteger(result.queryLength, "result.queryLength");
  equal(result.queryLength, binding.queryLength, "result.queryLength");
  stringAt(result.revComp, "result.revComp", true);
  enumString(result.revComp, ["", "F", "T"], "result.revComp");
  const queryLength = result.queryLength;
  const vCall = nullableGeneCall(result.vCall, "result.vCall", queryLength);
  const dCall = nullableGeneCall(result.dCall, "result.dCall", queryLength);
  const jCall = nullableGeneCall(result.jCall, "result.jCall", queryLength);
  const cCall = nullableGeneCall(result.cCall, "result.cCall", queryLength);
  const junction = nullableJunction(result.junction, queryLength);
  const airr = validateAirr(result.airr);
  if (new TextEncoder().encode(airr.sequence).length !== binding.queryLength) {
    violation("result.airr.sequence", "length");
  }
  equal(sha256Hex(airr.sequence), binding.querySha256, "result.airr.sequence");
  const warnings = stringArray(result.warnings, "result.warnings");
  for (let index = 0; index < warnings.length; index += 1) {
    if (!ALLOWED_WARNINGS.has(warnings[index])) {
      violation(`result.warnings[${index}]`, "value");
    }
  }
  return {
    engine: "trust4-port",
    queryLength,
    revComp: result.revComp,
    vCall,
    dCall,
    jCall,
    cCall,
    junction,
    airr,
    warnings
  };
}

function validateAirr(value: unknown): AirrFields {
  const fields = [
    "cCigar",
    "cdr1",
    "cdr2",
    "completeVdj",
    "dCigar",
    "germlineAlignment",
    "jCigar",
    "jIdentity",
    "sequence",
    "sequenceAlignment",
    "vCigar",
    "vIdentity"
  ] as const;
  const airr = exactKeys(objectAt(value, "result.airr"), fields, "result.airr");
  for (const field of fields) stringAt(airr[field], `result.airr.${field}`, true);
  const completeVdj = airr.completeVdj as string;
  const vIdentity = airr.vIdentity as string;
  const jIdentity = airr.jIdentity as string;
  enumString(completeVdj, ["", "F", "T"], "result.airr.completeVdj");
  airrIdentity(vIdentity, "result.airr.vIdentity");
  airrIdentity(jIdentity, "result.airr.jIdentity");
  return {
    sequence: airr.sequence as string,
    vCigar: airr.vCigar as string,
    dCigar: airr.dCigar as string,
    jCigar: airr.jCigar as string,
    cCigar: airr.cCigar as string,
    sequenceAlignment: airr.sequenceAlignment as string,
    germlineAlignment: airr.germlineAlignment as string,
    cdr1: airr.cdr1 as string,
    cdr2: airr.cdr2 as string,
    vIdentity,
    jIdentity,
    completeVdj
  };
}

function nullableGeneCall(value: unknown, path: string, queryLength: number): GeneCall | null {
  if (value === null) return null;
  const call = exactKeys(
    objectAt(value, path),
    ["id", "queryEnd", "queryStart", "referenceEnd", "referenceStart"],
    path
  );
  nonemptyString(call.id, `${path}.id`);
  positiveSafeInteger(call.queryStart, `${path}.queryStart`);
  positiveSafeInteger(call.queryEnd, `${path}.queryEnd`);
  positiveSafeInteger(call.referenceStart, `${path}.referenceStart`);
  positiveSafeInteger(call.referenceEnd, `${path}.referenceEnd`);
  if (
    call.queryStart > call.queryEnd ||
    call.queryEnd > queryLength ||
    call.referenceStart > call.referenceEnd
  ) {
    violation(path, "coordinates");
  }
  return {
    id: call.id,
    queryStart: call.queryStart,
    queryEnd: call.queryEnd,
    referenceStart: call.referenceStart,
    referenceEnd: call.referenceEnd
  };
}

function nullableJunction(value: unknown, queryLength: number): Junction | null {
  if (value === null) return null;
  const junction = exactKeys(
    objectAt(value, "result.junction"),
    ["aminoAcids", "productive", "queryEnd", "queryStart", "sequence"],
    "result.junction"
  );
  stringAt(junction.sequence, "result.junction.sequence", true);
  stringAt(junction.aminoAcids, "result.junction.aminoAcids", true);
  if (junction.productive !== true && junction.productive !== false && junction.productive !== null) {
    violation("result.junction.productive", "type");
  }
  if (junction.queryStart !== null) positiveSafeInteger(junction.queryStart, "result.junction.queryStart");
  if (junction.queryEnd !== null) positiveSafeInteger(junction.queryEnd, "result.junction.queryEnd");
  if (
    (junction.queryStart === null) !== (junction.queryEnd === null) ||
    (junction.queryStart !== null &&
      junction.queryEnd !== null &&
      (junction.queryStart > junction.queryEnd || junction.queryEnd > queryLength))
  ) {
    violation("result.junction", "coordinates");
  }
  return {
    sequence: junction.sequence,
    aminoAcids: junction.aminoAcids,
    productive: junction.productive,
    queryStart: junction.queryStart,
    queryEnd: junction.queryEnd
  };
}

function validateProvenance(
  value: unknown,
  binding: ResultBindingProvenance,
  runtime: RuntimeValidationContract,
  scope: QueryScopeEvidence
): AnnotationProvenance {
  const provenance = exactKeys(
    objectAt(value, "provenance"),
    [
      "algorithm",
      "cdr3poVersion",
      "compatibilityProfile",
      "qualification",
      "queryPreparationPolicy",
      "reference",
      "runtimeLimitPolicy",
      "schema",
      "trust4Baseline"
    ],
    "provenance"
  );
  literal(provenance.schema, "cdr3po.annotation-provenance/1", "provenance.schema");
  literal(binding.cdr3poVersion, runtime.cdr3poVersion, "binding.provenance.cdr3poVersion");
  literal(provenance.cdr3poVersion, runtime.cdr3poVersion, "provenance.cdr3poVersion");
  literal(binding.queryPreparationPolicy, runtime.queryPreparationPolicy, "binding.provenance.queryPreparationPolicy");
  literal(provenance.queryPreparationPolicy, runtime.queryPreparationPolicy, "provenance.queryPreparationPolicy");
  literal(binding.runtimeLimitPolicy, runtime.runtimeLimitPolicy, "binding.provenance.runtimeLimitPolicy");
  literal(provenance.runtimeLimitPolicy, runtime.runtimeLimitPolicy, "provenance.runtimeLimitPolicy");
  const algorithmRaw = exactKeys(
    objectAt(provenance.algorithm, "provenance.algorithm"),
    ["id", "sourceBaselineCommit", "sourceBaselineVersion"],
    "provenance.algorithm"
  );
  equalAlgorithm(binding.algorithm, runtime.algorithm, "binding.provenance.algorithm");
  literal(algorithmRaw.id, runtime.algorithm.id, "provenance.algorithm.id");
  literal(algorithmRaw.sourceBaselineVersion, runtime.algorithm.sourceBaselineVersion, "provenance.algorithm.sourceBaselineVersion");
  literal(algorithmRaw.sourceBaselineCommit, runtime.algorithm.sourceBaselineCommit, "provenance.algorithm.sourceBaselineCommit");
  const algorithm: AnnotationProvenance["algorithm"] = {
    id: runtime.algorithm.id,
    sourceBaselineVersion: runtime.algorithm.sourceBaselineVersion,
    sourceBaselineCommit: runtime.algorithm.sourceBaselineCommit
  };
  const reference = validateReference(provenance.reference, runtime.reference);
  equalReference(reference, binding.reference);
  const qualification = validateQualification(provenance.qualification);
  const runtimeQualification = scope.kind === "known"
    ? runtime.qualification.knownScope
    : runtime.qualification.unspecifiedScope;
  // Only Rust can determine whether a specific checked result is covered.
  // The transport still requires the record and its private binding to agree.
  const outsideScope = scope.kind === "known" && runtimeQualification.status === "qualified" &&
    binding.qualification.reason === "OUTSIDE_QUALIFIED_SCOPE";
  if (!outsideScope) {
    equalQualification(binding.qualification, runtimeQualification, "binding.provenance.qualification");
  }
  equalQualification(qualification, binding.qualification, "provenance.qualification");
  const profile = validateMatchingOptionalProfile(
    provenance.compatibilityProfile,
    binding.compatibilityProfile,
    runtime.compatibilityProfile
  );
  const baseline = validateMatchingOptionalBaseline(
    provenance.trust4Baseline,
    binding.trust4Baseline,
    runtime.trust4Baseline
  );
  return {
    schema: "cdr3po.annotation-provenance/1",
    cdr3poVersion: binding.cdr3poVersion,
    algorithm,
    queryPreparationPolicy: binding.queryPreparationPolicy,
    runtimeLimitPolicy: binding.runtimeLimitPolicy,
    compatibilityProfile: profile,
    reference,
    trust4Baseline: baseline,
    qualification
  };
}

function validateReference(
  value: unknown,
  runtime: ReferenceProvenance
): ReferenceProvenance {
  const reference = exactKeys(
    objectAt(value, "provenance.reference"),
    ["kind", "packId", "rawSha256"],
    "provenance.reference"
  );
  digest(reference.rawSha256, "provenance.reference.rawSha256");
  literal(reference.kind, runtime.kind, "provenance.reference.kind");
  equal(reference.packId, runtime.packId, "provenance.reference.packId");
  equal(reference.rawSha256, runtime.rawSha256, "provenance.reference.rawSha256");
  return {
    kind: runtime.kind,
    packId: runtime.packId,
    rawSha256: runtime.rawSha256
  };
}

function validateQualification(
  value: unknown
): QualificationProvenance {
  return validateQualificationAt(value, "provenance.qualification");
}

function validateQualificationAt(value: unknown, path: string): QualificationProvenance {
  const qualification = exactKeys(objectAt(value, path), ["evidenceId", "reason", "status"], path);
  if (qualification.status !== "qualified" && qualification.status !== "unqualified") {
    violation(`${path}.status`, "value");
  }
  if (qualification.evidenceId !== null) nonemptyString(qualification.evidenceId, `${path}.evidenceId`);
  if (qualification.reason !== null) nonemptyString(qualification.reason, `${path}.reason`);
  if (qualification.status === "qualified") {
    if (qualification.evidenceId === null || qualification.reason !== null) {
      violation(path, "combination");
    }
  } else if (qualification.evidenceId !== null || qualification.reason === null) {
    violation(path, "combination");
  }
  return {
    status: qualification.status,
    evidenceId: qualification.evidenceId,
    reason: qualification.reason
  };
}

function validateBindingProvenance(value: unknown): ResultBindingProvenance {
  const provenance = exactKeys(
    objectAt(value, "binding.provenance"),
    [
      "algorithm",
      "cdr3poVersion",
      "compatibilityProfile",
      "qualification",
      "queryPreparationPolicy",
      "reference",
      "runtimeLimitPolicy",
      "schema",
      "trust4Baseline"
    ],
    "binding.provenance"
  );
  literal(provenance.schema, "cdr3po.annotation-provenance/1", "binding.provenance.schema");
  nonemptyString(provenance.cdr3poVersion, "binding.provenance.cdr3poVersion");
  const algorithm = validateAlgorithmShape(provenance.algorithm, "binding.provenance.algorithm");
  nonemptyString(provenance.queryPreparationPolicy, "binding.provenance.queryPreparationPolicy");
  nonemptyString(provenance.runtimeLimitPolicy, "binding.provenance.runtimeLimitPolicy");
  const compatibilityProfile = validateOptionalProfile(
    provenance.compatibilityProfile,
    "binding.provenance.compatibilityProfile"
  );
  const reference = validateReferenceShape(provenance.reference, "binding.provenance.reference");
  const trust4Baseline = validateOptionalBaseline(
    provenance.trust4Baseline,
    "binding.provenance.trust4Baseline"
  );
  const qualification = validateQualificationAt(
    provenance.qualification,
    "binding.provenance.qualification"
  );
  return {
    schema: "cdr3po.annotation-provenance/1",
    cdr3poVersion: provenance.cdr3poVersion,
    algorithm,
    queryPreparationPolicy: provenance.queryPreparationPolicy,
    runtimeLimitPolicy: provenance.runtimeLimitPolicy,
    compatibilityProfile,
    reference,
    trust4Baseline,
    qualification
  };
}

function validateRuntimeQualification(value: unknown): RuntimeQualificationContract {
  const qualification = exactKeys(
    objectAt(value, "runtime.validation.qualification"),
    ["knownScope", "unspecifiedScope"],
    "runtime.validation.qualification"
  );
  const unspecifiedScope = validateQualificationAt(
    qualification.unspecifiedScope,
    "runtime.validation.qualification.unspecifiedScope"
  );
  const knownScope = validateQualificationAt(
    qualification.knownScope,
    "runtime.validation.qualification.knownScope"
  );
  return { unspecifiedScope, knownScope };
}

function validateAlgorithmShape(value: unknown, path: string): AnnotationProvenance["algorithm"] {
  const algorithm = exactKeys(
    objectAt(value, path),
    ["id", "sourceBaselineCommit", "sourceBaselineVersion"],
    path
  );
  nonemptyString(algorithm.id, `${path}.id`);
  nonemptyString(algorithm.sourceBaselineVersion, `${path}.sourceBaselineVersion`);
  nonemptyString(algorithm.sourceBaselineCommit, `${path}.sourceBaselineCommit`);
  return {
    id: algorithm.id,
    sourceBaselineVersion: algorithm.sourceBaselineVersion,
    sourceBaselineCommit: algorithm.sourceBaselineCommit
  };
}

function equalAlgorithm(
  value: AnnotationProvenance["algorithm"],
  expected: AnnotationProvenance["algorithm"],
  path: string
): void {
  literal(value.id, expected.id, `${path}.id`);
  literal(value.sourceBaselineVersion, expected.sourceBaselineVersion, `${path}.sourceBaselineVersion`);
  literal(value.sourceBaselineCommit, expected.sourceBaselineCommit, `${path}.sourceBaselineCommit`);
}

function validateRuntimeReferenceCombination(runtime: RuntimeValidationContract): void {
  if (runtime.reference.kind === "custom") {
    if (runtime.reference.packId !== null) violation("runtime.validation.reference.packId", "value");
    if (runtime.compatibilityProfile !== null) violation("runtime.validation.compatibilityProfile", "value");
    if (runtime.trust4Baseline !== null) violation("runtime.validation.trust4Baseline", "value");
    return;
  }
  if (runtime.reference.packId === null) violation("runtime.validation.reference.packId", "value");
  if (runtime.compatibilityProfile === null) violation("runtime.validation.compatibilityProfile", "type");
  if (runtime.trust4Baseline === null) violation("runtime.validation.trust4Baseline", "type");
}

function validateRuntimeReferenceBinding(
  runtime: RuntimeValidationContract,
  expected: AnnotationReferenceBinding
): void {
  literal(runtime.cdr3poVersion, expected.cdr3poVersion, "runtime.validation.cdr3poVersion");
  equalAlgorithm(runtime.algorithm, expected.algorithm, "runtime.validation.algorithm");
  literal(
    runtime.queryPreparationPolicy,
    expected.queryPreparationPolicy,
    "runtime.validation.queryPreparationPolicy"
  );
  literal(
    runtime.runtimeLimitPolicy,
    expected.runtimeLimitPolicy,
    "runtime.validation.runtimeLimitPolicy"
  );
  equalQualification(
    runtime.qualification.unspecifiedScope,
    expected.qualification.unspecifiedScope,
    "runtime.validation.qualification.unspecifiedScope"
  );
  equalQualification(
    runtime.qualification.knownScope,
    expected.qualification.knownScope,
    "runtime.validation.qualification.knownScope"
  );
  if (expected.kind === "custom") {
    if (runtime.reference.kind !== "custom") {
      violation("runtime.validation.reference.kind", "mismatch");
    }
    equal(runtime.reference.rawSha256, expected.rawSha256, "runtime.validation.reference.rawSha256");
    return;
  }
  if (runtime.reference.kind !== "pack") {
    violation("runtime.validation.reference.kind", "mismatch");
  }
  equal(runtime.reference.packId, expected.packId, "runtime.validation.reference.packId");
  equal(runtime.reference.rawSha256, expected.rawSha256, "runtime.validation.reference.rawSha256");
  if (runtime.compatibilityProfile === null) {
    violation("runtime.validation.compatibilityProfile", "type");
  }
  literal(
    runtime.compatibilityProfile.id,
    expected.profile,
    "runtime.validation.compatibilityProfile.id"
  );
  equal(
    runtime.compatibilityProfile.revision,
    expected.revision,
    "runtime.validation.compatibilityProfile.revision"
  );
  if (runtime.trust4Baseline === null) {
    violation("runtime.validation.trust4Baseline", "type");
  }
  literal(
    runtime.trust4Baseline.version,
    expected.trust4Baseline.version,
    "runtime.validation.trust4Baseline.version"
  );
  literal(
    runtime.trust4Baseline.commit,
    expected.trust4Baseline.commit,
    "runtime.validation.trust4Baseline.commit"
  );
}

function validateMatchingOptionalProfile(
  recordValue: unknown,
  bindingValue: unknown,
  runtimeValue: AnnotationProvenance["compatibilityProfile"]
): AnnotationProvenance["compatibilityProfile"] {
  if (runtimeValue === null) {
    if (recordValue !== null) violation("provenance.compatibilityProfile", typeof recordValue === "object" ? "value" : "type");
    if (bindingValue !== null) violation("binding.provenance.compatibilityProfile", typeof bindingValue === "object" ? "value" : "type");
    return null;
  }
  const record = exactKeys(
    objectAt(recordValue, "provenance.compatibilityProfile"),
    ["id", "revision"],
    "provenance.compatibilityProfile"
  );
  const binding = exactKeys(
    objectAt(bindingValue, "binding.provenance.compatibilityProfile"),
    ["id", "revision"],
    "binding.provenance.compatibilityProfile"
  );
  literal(record.id, runtimeValue.id, "provenance.compatibilityProfile.id");
  equal(record.revision, runtimeValue.revision, "provenance.compatibilityProfile.revision");
  literal(binding.id, runtimeValue.id, "binding.provenance.compatibilityProfile.id");
  equal(binding.revision, runtimeValue.revision, "binding.provenance.compatibilityProfile.revision");
  return {
    id: runtimeValue.id,
    revision: runtimeValue.revision
  };
}

function validateMatchingOptionalBaseline(
  recordValue: unknown,
  bindingValue: unknown,
  runtimeValue: AnnotationProvenance["trust4Baseline"]
): AnnotationProvenance["trust4Baseline"] {
  if (runtimeValue === null) {
    if (recordValue !== null) violation("provenance.trust4Baseline", typeof recordValue === "object" ? "value" : "type");
    if (bindingValue !== null) violation("binding.provenance.trust4Baseline", typeof bindingValue === "object" ? "value" : "type");
    return null;
  }
  const record = exactKeys(
    objectAt(recordValue, "provenance.trust4Baseline"),
    ["commit", "version"],
    "provenance.trust4Baseline"
  );
  const binding = exactKeys(
    objectAt(bindingValue, "binding.provenance.trust4Baseline"),
    ["commit", "version"],
    "binding.provenance.trust4Baseline"
  );
  literal(record.version, runtimeValue.version, "provenance.trust4Baseline.version");
  literal(record.commit, runtimeValue.commit, "provenance.trust4Baseline.commit");
  literal(binding.version, runtimeValue.version, "binding.provenance.trust4Baseline.version");
  literal(binding.commit, runtimeValue.commit, "binding.provenance.trust4Baseline.commit");
  return {
    version: runtimeValue.version,
    commit: runtimeValue.commit
  };
}

function validateOptionalProfile(
  value: unknown,
  path: string
): AnnotationProvenance["compatibilityProfile"] {
  if (value === null) return null;
  const profile = exactKeys(objectAt(value, path), ["id", "revision"], path);
  nonemptyString(profile.id, `${path}.id`);
  positiveSafeInteger(profile.revision, `${path}.revision`);
  return {
    id: profile.id as ProfileId,
    revision: profile.revision
  };
}

function validateReferenceShape(value: unknown, path: string): ReferenceProvenance {
  const reference = exactKeys(objectAt(value, path), ["kind", "packId", "rawSha256"], path);
  if (reference.kind !== "custom" && reference.kind !== "pack") violation(`${path}.kind`, "value");
  if (reference.packId !== null) nonemptyString(reference.packId, `${path}.packId`);
  digest(reference.rawSha256, `${path}.rawSha256`);
  return {
    kind: reference.kind,
    packId: reference.packId as ReferencePackId | null,
    rawSha256: reference.rawSha256
  };
}

function validateOptionalBaseline(
  value: unknown,
  path: string
): AnnotationProvenance["trust4Baseline"] {
  if (value === null) return null;
  const baseline = exactKeys(objectAt(value, path), ["commit", "version"], path);
  nonemptyString(baseline.version, `${path}.version`);
  nonemptyString(baseline.commit, `${path}.commit`);
  return {
    version: baseline.version,
    commit: baseline.commit
  };
}

function equalReference(value: ReferenceProvenance, expected: ReferenceProvenance): void {
  literal(value.kind, expected.kind, "provenance.reference.kind");
  equal(value.packId, expected.packId, "provenance.reference.packId");
  equal(value.rawSha256, expected.rawSha256, "provenance.reference.rawSha256");
}

function equalQualification(
  value: QualificationProvenance,
  expected: QualificationProvenance,
  path: string
): void {
  literal(value.status, expected.status, `${path}.status`);
  equal(value.evidenceId, expected.evidenceId, `${path}.evidenceId`);
  equal(value.reason, expected.reason, `${path}.reason`);
}

function objectAt(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    violation(path, "type");
  }
  let isArray: boolean;
  let prototype: unknown;
  try {
    isArray = Array.isArray(value);
    prototype = Object.getPrototypeOf(value);
  } catch {
    violation(path, "type");
  }
  if (isArray || prototype !== Object.prototype) {
    violation(path, "type");
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  path: string
): Record<string, unknown> {
  let ownKeys: (string | symbol)[];
  try {
    ownKeys = Reflect.ownKeys(value);
  } catch {
    violation(path, "fields");
  }
  if (ownKeys.some((key) => typeof key !== "string")) violation(path, "fields");
  const actual = (ownKeys as string[]).sort();
  const sortedExpected = [...expected].sort();
  if (actual.length !== sortedExpected.length || actual.some((key, index) => key !== sortedExpected[index])) {
    violation(path, "fields");
  }
  const snapshot = Object.create(null) as Record<string, unknown>;
  for (const key of actual) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      violation(path, "fields");
    }
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      violation(path, "fields");
    }
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function exactDataProperties(value: object, path: string): Record<string, unknown> {
  let ownKeys: (string | symbol)[];
  try {
    ownKeys = Reflect.ownKeys(value);
  } catch {
    violation(path, "fields");
  }
  const snapshot = Object.create(null) as Record<string, unknown>;
  for (const key of ownKeys) {
    if (typeof key !== "string") violation(path, "fields");
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      violation(path, "fields");
    }
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      violation(path, "fields");
    }
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function stringAt(value: unknown, path: string, allowEmpty = false): asserts value is string {
  if (typeof value !== "string") violation(path, "type");
  if (!allowEmpty && value.length === 0) violation(path, "value");
}

function nonemptyString(value: unknown, path: string): asserts value is string {
  stringAt(value, path);
}

function enumString(value: string, expected: readonly string[], path: string): void {
  if (!expected.includes(value)) violation(path, "value");
}

function airrIdentity(value: string, path: string): void {
  if (value.length === 0) return;
  const match = /^(0|[1-9][0-9]{0,2})\.([0-9]{2})$/.exec(value);
  if (match === null) violation(path, "format");
  const integer = Number(match[1]);
  if (integer > 100 || (integer === 100 && match[2] !== "00")) {
    violation(path, "range");
  }
}

const MAX_U32 = 0xffff_ffff;

function positiveSafeInteger(value: unknown, path: string): asserts value is number {
  if (typeof value !== "number") violation(path, "type");
  if (!Number.isSafeInteger(value)) violation(path, "integer");
  if (value < 1) violation(path, "range");
  if (value > MAX_U32) violation(path, "integer");
}

function literal(value: unknown, expected: string, path: string): void {
  if (value !== expected) violation(path, "value");
}

function equal(value: unknown, expected: unknown, path: string): void {
  if (value !== expected) violation(path, "mismatch");
}

function digest(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || !SHA256.test(value)) violation(path, "format");
}

function stringArray(value: unknown, path: string): readonly string[] {
  if (typeof value !== "object" || value === null) violation(path, "type");
  let isArray: boolean;
  let prototype: unknown;
  try {
    isArray = Array.isArray(value);
    prototype = Object.getPrototypeOf(value);
  } catch {
    violation(path, "type");
  }
  if (!isArray || prototype !== Array.prototype) violation(path, "type");
  let lengthDescriptor: PropertyDescriptor | undefined;
  let rawOwnKeys: (string | symbol)[];
  try {
    lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    rawOwnKeys = Reflect.ownKeys(value);
  } catch {
    violation(path, "fields");
  }
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0
  ) {
    violation(path, "fields");
  }
  const length = lengthDescriptor.value;
  const ownKeys = rawOwnKeys.filter((key) => key !== "length");
  if (
    ownKeys.length !== length ||
    ownKeys.some((key, index) => typeof key !== "string" || key !== String(index))
  ) {
    violation(path, "fields");
  }
  const items: string[] = [];
  for (let index = 0; index < length; index += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    } catch {
      violation(path, "fields");
    }
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      violation(path, "fields");
    }
    if (typeof descriptor.value !== "string") violation(`${path}[${index}]`, "type");
    items.push(descriptor.value);
  }
  return items;
}

function sha256Hex(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const words = new Uint32Array(64);
  const state = new Uint32Array([
    0x6a09e667,
    0xbb67ae85,
    0x3c6ef372,
    0xa54ff53a,
    0x510e527f,
    0x9b05688c,
    0x1f83d9ab,
    0x5be0cd19
  ]);
  const length = bytes.length;
  const paddedLength = Math.ceil((length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[length] = 0x80;
  const bitLength = BigInt(length) * 8n;
  for (let index = 0; index < 8; index += 1) {
    padded[paddedLength - 1 - index] = Number((bitLength >> BigInt(index * 8)) & 0xffn);
  }
  const constants = SHA256_CONSTANTS;
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const base = offset + index * 4;
      words[index] =
        (padded[base] << 24) |
        (padded[base + 1] << 16) |
        (padded[base + 2] << 8) |
        padded[base + 3];
    }
    for (let index = 16; index < 64; index += 1) {
      const left = words[index - 15];
      const right = words[index - 2];
      const s0 = rotateRight(left, 7) ^ rotateRight(left, 18) ^ (left >>> 3);
      const s1 = rotateRight(right, 17) ^ rotateRight(right, 19) ^ (right >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temporary1 = (h + s1 + choice + constants[index] + words[index]) >>> 0;
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temporary2 = (s0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temporary1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temporary1 + temporary2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }
  return [...state].map((word) => word.toString(16).padStart(8, "0")).join("");
}

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

const SHA256_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
  0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
  0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
  0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
  0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2
]);

function canonicalContractViolation(details: Readonly<Record<string, unknown>>): Cdr3poError {
  return new Cdr3poError({
    code: "RESULT_CONTRACT_VIOLATION",
    operation: "annotation.annotate",
    message: "annotation runtime returned an invalid Annotation Record",
    details: safeContractViolationDetails(details)
  });
}

function violation(path: string, category: string): never {
  throw new Cdr3poError({
    code: "RESULT_CONTRACT_VIOLATION",
    operation: "annotation.annotate",
    message: "annotation runtime returned an invalid Annotation Record",
    details: Object.freeze({ path, category })
  });
}
