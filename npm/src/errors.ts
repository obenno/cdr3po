export const CDR3PO_ERROR_CODES = Object.freeze([
  "QUERY_REQUIRED",
  "QUERY_INVALID",
  "RESOURCE_LIMIT_EXCEEDED",
  "REFERENCE_DECOMPRESSION_FAILED",
  "REFERENCE_INTEGRITY_MISMATCH",
  "REFERENCE_FORMAT_INVALID",
  "REFERENCE_MANIFEST_INVALID",
  "REFERENCE_PROFILE_MISMATCH",
  "PROFILE_SCOPE_MISMATCH",
  "PROFILE_UNSUPPORTED",
  "CONTEXT_BUILD_FAILED",
  "ANNOTATION_FAILED",
  "RESULT_CONTRACT_VIOLATION",
  "RUNTIME_TERMINATED",
  "ASSET_LOAD_FAILED",
  "INITIALIZATION_FAILED",
  "ANNOTATOR_DISPOSED",
  "WORKER_CAPACITY_EXCEEDED",
  "WORKER_START_FAILED",
  "WORKER_PROTOCOL_ERROR",
  "WORKER_TERMINATED"
] as const);

export type Cdr3poErrorCode = (typeof CDR3PO_ERROR_CODES)[number];

export type Cdr3poOperation =
  | "asset.load"
  | "runtime.initialize"
  | "reference.load"
  | "annotation.annotate"
  | "runtime.lifecycle"
  | "annotator.lifecycle"
  | "worker.start"
  | "worker.protocol"
  | "worker.lifecycle";

const CDR3PO_OPERATIONS: readonly Cdr3poOperation[] = Object.freeze([
  "asset.load",
  "runtime.initialize",
  "reference.load",
  "annotation.annotate",
  "runtime.lifecycle",
  "annotator.lifecycle",
  "worker.start",
  "worker.protocol",
  "worker.lifecycle"
]);

export interface Cdr3poErrorEnvelope {
  readonly schema: "cdr3po.error/1";
  readonly code: Cdr3poErrorCode;
  readonly operation: Cdr3poOperation;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export class Cdr3poError extends Error implements Cdr3poErrorEnvelope {
  readonly schema = "cdr3po.error/1" as const;
  readonly code: Cdr3poErrorCode;
  readonly operation: Cdr3poOperation;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(envelope: Omit<Cdr3poErrorEnvelope, "schema"> & { readonly schema?: "cdr3po.error/1" }) {
    super(envelope.message);
    this.name = "Cdr3poError";
    this.code = envelope.code;
    this.operation = envelope.operation;
    this.details = Object.freeze({ ...envelope.details });
  }

  toJSON(): Cdr3poErrorEnvelope {
    return {
      schema: this.schema,
      code: this.code,
      operation: this.operation,
      message: this.message,
      details: this.details
    };
  }
}

export function isCdr3poError(value: unknown): value is Cdr3poError {
  return value instanceof Cdr3poError;
}

export function errorFromEnvelope(
  value: unknown,
  fallback: Omit<Cdr3poErrorEnvelope, "schema">
): Cdr3poError {
  const snapshot = snapshotErrorEnvelope(value);
  if (snapshot !== null) {
    return new Cdr3poError({
      schema: snapshot.schema,
      code: snapshot.code,
      operation: snapshot.operation,
      message: snapshot.message,
      details: snapshot.details
    });
  }
  return new Cdr3poError(fallback);
}

export function workerErrorFromEnvelope(value: unknown): Cdr3poError | null {
  const snapshot = snapshotErrorEnvelope(value);
  if (snapshot === null) return null;
  const expected = Object.hasOwn(WORKER_ERROR_CONTRACTS, snapshot.code)
    ? WORKER_ERROR_CONTRACTS[snapshot.code]
    : undefined;
  if (expected === undefined || !expected.operations.has(snapshot.operation)) return null;
  if (!expected.details(snapshot.details)) return null;
  const message = expected.message(snapshot.details);
  if (message === null) return null;
  return new Cdr3poError({
    schema: snapshot.schema,
    code: snapshot.code,
    operation: snapshot.operation,
    message,
    details: snapshot.details
  });
}

export function isCdr3poErrorEnvelope(value: unknown): value is Cdr3poErrorEnvelope {
  return snapshotErrorEnvelope(value) !== null;
}

export function snapshotErrorEnvelope(value: unknown): Cdr3poErrorEnvelope | null {
  try {
    const raw = snapshotExactDataObject(value, ["code", "details", "message", "operation", "schema"]);
    if (raw === null) return null;
    const schema = raw.schema;
    const code = raw.code;
    const operation = raw.operation;
    const message = raw.message;
    const rawDetails = raw.details;
    if (
      schema !== "cdr3po.error/1" ||
      typeof code !== "string" ||
      !CDR3PO_ERROR_CODES.includes(code as Cdr3poErrorCode) ||
      typeof operation !== "string" ||
      !CDR3PO_OPERATIONS.includes(operation as Cdr3poOperation) ||
      typeof message !== "string"
    ) {
      return null;
    }
    const details = snapshotSafeDetails(rawDetails);
    if (details === null) return null;
    return Object.freeze({
      schema: "cdr3po.error/1",
      code: code as Cdr3poErrorCode,
      operation: operation as Cdr3poOperation,
      message,
      details
    });
  } catch {
    return null;
  }
}

const SAFE_DIAGNOSTIC_STRING = /^[A-Za-z0-9_.@-]{0,64}$/;

export function safeDetailValue(value: unknown): string | number | boolean | null {
  if (value === null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return SAFE_DIAGNOSTIC_STRING.test(value) ? value : "string";
  }
  return typeof value;
}

export function safeContractViolationDetails(
  details: Readonly<Record<string, unknown>>
): Readonly<{ readonly path: string; readonly category: string }> {
  return Object.freeze({
    path: safeContractPath(details.path),
    category: safeContractCategory(details.category)
  });
}

function snapshotSafeDetails(value: unknown): Readonly<Record<string, unknown>> | null {
  const raw = snapshotExactDataObject(value);
  if (raw === null) return null;
  const details: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!SAFE_DETAIL_KEYS.has(key) || !isSafeDetailValue(raw[key])) return null;
    details[key] = raw[key];
  }
  return Object.freeze(details);
}

interface WorkerErrorContract {
  readonly operations: ReadonlySet<Cdr3poOperation>;
  readonly message: (details: Readonly<Record<string, unknown>>) => string | null;
  readonly details: (value: Readonly<Record<string, unknown>>) => boolean;
}

const EMPTY_DETAIL_KEYS = Object.freeze([] as const);
export const ASSET_BYTES_LOAD_MESSAGE = "asset bytes could not be loaded";

const WORKER_ERROR_CONTRACTS: Readonly<Partial<Record<Cdr3poErrorCode, WorkerErrorContract>>> =
  Object.freeze({
    QUERY_REQUIRED: workerErrorContract(
      "annotation.annotate",
      "annotation sequence is required",
      emptyDetails
    ),
    QUERY_INVALID: workerErrorContract(
      "annotation.annotate",
      queryInvalidMessage,
      queryInvalidDetails
    ),
    RESOURCE_LIMIT_EXCEEDED: workerErrorContract(
      ["annotation.annotate", "reference.load", "runtime.lifecycle"],
      "runtime resource limit exceeded",
      resourceLimitDetails
    ),
    REFERENCE_DECOMPRESSION_FAILED: workerErrorContract(
      "reference.load",
      "reference gzip stream could not be processed",
      emptyDetails
    ),
    REFERENCE_INTEGRITY_MISMATCH: workerErrorContract(
      "reference.load",
      integrityMessage,
      integrityDetails
    ),
    REFERENCE_FORMAT_INVALID: workerErrorContract(
      "reference.load",
      referenceFormatMessage,
      referenceFormatDetails
    ),
    REFERENCE_MANIFEST_INVALID: workerErrorContract(
      "reference.load",
      referenceManifestMessage,
      manifestDetails
    ),
    REFERENCE_PROFILE_MISMATCH: workerErrorContract(
      "reference.load",
      referenceProfileMismatchMessage,
      optionalProfileDetails
    ),
    PROFILE_SCOPE_MISMATCH: workerErrorContract(
      "annotation.annotate",
      profileScopeMessage,
      profileScopeDetails
    ),
    PROFILE_UNSUPPORTED: workerErrorContract(
      "reference.load",
      profileUnsupportedMessage,
      profileDetails
    ),
    CONTEXT_BUILD_FAILED: workerErrorContract(
      "reference.load",
      contextBuildMessage,
      contextDetails
    ),
    ANNOTATION_FAILED: workerErrorContract(
      "annotation.annotate",
      annotationFailedMessage,
      annotationDetails
    ),
    RUNTIME_TERMINATED: workerErrorContract(
      "runtime.lifecycle",
      "annotation runtime is not available",
      emptyDetails
    ),
    ASSET_LOAD_FAILED: workerErrorContract(
      "asset.load",
      ASSET_BYTES_LOAD_MESSAGE,
      assetDetails
    ),
    INITIALIZATION_FAILED: workerErrorContract(
      ["runtime.initialize", "worker.start"],
      initializationMessage,
      initializationDetails
    ),
    WORKER_START_FAILED: workerErrorContract(
      "worker.start",
      "worker annotator could not be initialized",
      emptyDetails
    ),
    WORKER_PROTOCOL_ERROR: workerErrorContract(
      "worker.protocol",
      workerProtocolMessage,
      protocolDetails
    ),
    WORKER_TERMINATED: workerErrorContract(
      "worker.lifecycle",
      "worker annotator terminated unexpectedly",
      emptyDetails
    )
  });

function workerErrorContract(
  operation: Cdr3poOperation | readonly Cdr3poOperation[],
  message: string | WorkerErrorContract["message"],
  details: WorkerErrorContract["details"]
): WorkerErrorContract {
  const operations = typeof operation === "string" ? [operation] : operation;
  const canonicalMessage = typeof message === "string" ? () => message : message;
  return Object.freeze({ operations: new Set(operations), message: canonicalMessage, details });
}

function exactDetails(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[]
): boolean {
  if (!isExactDataObject(value, keys)) return false;
  return keys.every((key) => isSafeDetailValue(dataValue(value, key)));
}

function emptyDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, EMPTY_DETAIL_KEYS);
}

function queryInvalidMessage(details: Readonly<Record<string, unknown>>): string | null {
  const field = dataValue(details as Record<string, unknown>, "field");
  if (typeof field !== "string") return null;
  if (field === "engine") return "annotation engine is unsupported";
  if (field === "input") return "input bytes are invalid";
  if (field === "request") return "annotation request is invalid";
  if (field === "sequence") return "annotation request sequence is invalid";
  if (field === "scope") return "annotation request scope is invalid";
  if (field === "scope.kind" || field === "scope.organism" || field === "scope.locus") {
    return "query scope value is unsupported";
  }
  return field.startsWith("scope.") ? "query scope is invalid" : "annotation request is invalid";
}

function queryInvalidDetails(value: Readonly<Record<string, unknown>>): boolean {
  if (exactDetails(value, ["field"])) return isSafeField(value.field);
  return exactDetails(value, ["field", "value"]) &&
    isSafeField(value.field) &&
    isSafeDiagnosticValue(value.value);
}

function resourceLimitDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, ["actual", "limit", "policy", "resource"]) &&
    value.policy === "runtime-limits/2" &&
    isSafeResource(value.resource) &&
    isNonnegativeU64Number(value.actual) &&
    isNonnegativeU64Number(value.limit);
}

function integrityDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, ["actual", "expected", "resource"]) &&
    isSafeResource(value.resource) &&
    isSafeIntegrityValue(value.actual) &&
    isSafeIntegrityValue(value.expected);
}

function integrityMessage(details: Readonly<Record<string, unknown>>): string {
  return dataValue(details as Record<string, unknown>, "resource") === "gzip_header"
    ? "reference transport is not the deterministic gzip encoding"
    : "reference integrity does not match its immutable definition";
}

const REFERENCE_FORMAT_MESSAGES: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
    fasta: "reference FASTA is empty",
    utf8: "reference FASTA is not valid UTF-8",
    bom: "reference FASTA must not contain a byte-order mark",
    line_endings: "reference FASTA line endings are invalid",
    control_byte: "reference FASTA contains a control byte",
    sequence: "reference FASTA sequence is invalid",
    blank_line: "reference FASTA contains a blank line",
    comment: "reference FASTA comments are not supported",
    header: "reference FASTA header is invalid",
    identifier: "reference FASTA identifier is invalid",
    duplicate_identifier: "reference FASTA identifier is duplicated",
    classification: "reference FASTA identifier classification is invalid",
    records: "reference FASTA did not contain records"
  })
);

function referenceFormatMessage(details: Readonly<Record<string, unknown>>): string | null {
  const field = dataValue(details as Record<string, unknown>, "field");
  if (field === "encoding") return "reference encoding is unsupported";
  if (typeof field !== "string") return null;
  if (field.startsWith("alphabet:")) {
    return "reference FASTA contains a nucleotide outside its declared alphabet";
  }
  return REFERENCE_FORMAT_MESSAGES[field] ?? "reference FASTA is invalid";
}

function referenceFormatDetails(value: Readonly<Record<string, unknown>>): boolean {
  if (exactDetails(value, ["field", "value"])) {
    return value.field === "encoding" && isSafeDiagnosticValue(value.value);
  }
  return exactDetails(value, ["field", "line"]) &&
    isSafeReferenceField(value.field) &&
    isPositiveSafeInteger(value.line);
}

function manifestDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, ["field"]) && isSafeManifestField(value.field);
}

const REFERENCE_MANIFEST_MESSAGES: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
    utf8: "reference manifest is not valid UTF-8",
    json: "reference manifest is malformed",
    schema: "reference manifest schema is unsupported",
    packageVersion: "reference manifest package version is required",
    package: "reference manifest package metadata is invalid",
    "packs.id": "reference manifest contains duplicate pack identifiers",
    technical_identity: "reference manifest entry does not match the immutable pack definition"
  })
);

function referenceManifestMessage(details: Readonly<Record<string, unknown>>): string | null {
  const field = dataValue(details as Record<string, unknown>, "field");
  if (typeof field !== "string") return null;
  return REFERENCE_MANIFEST_MESSAGES[field] ?? "reference manifest is invalid";
}

function optionalProfileDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) || profileDetails(value);
}

function referenceProfileMismatchMessage(details: Readonly<Record<string, unknown>>): string {
  return "reference does not match the selected compatibility profile";
}

function profileDetails(value: Readonly<Record<string, unknown>>): boolean {
  if (exactDetails(value, ["profile"])) return isProfile(value.profile);
  return exactDetails(value, ["field", "value"]) &&
    value.field === "profile" &&
    isSafeDiagnosticValue(value.value);
}

function profileScopeDetails(value: Readonly<Record<string, unknown>>): boolean {
  if (exactDetails(value, ["locus", "organism", "profile"])) {
    return isProfile(value.profile) &&
      (value.organism === null || isOrganism(value.organism)) &&
      isLocus(value.locus);
  }
  return exactDetails(value, ["actualOrganism", "expectedOrganism", "locus", "profile"]) &&
    isProfile(value.profile) &&
    isOrganism(value.actualOrganism) &&
    isOrganism(value.expectedOrganism) &&
    (value.locus === null || isLocus(value.locus));
}

function profileScopeMessage(details: Readonly<Record<string, unknown>>): string {
  return Object.hasOwn(details, "expectedOrganism")
    ? "query organism is outside the selected compatibility profile"
    : "query receptor locus is outside the selected compatibility profile";
}

function profileUnsupportedMessage(details: Readonly<Record<string, unknown>>): string {
  return Object.hasOwn(details, "field")
    ? "compatibility profile is unsupported"
    : "compatibility profile is not available in this build";
}

function contextDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) || integrityDetails(value);
}

function contextBuildMessage(details: Readonly<Record<string, unknown>>): string {
  return Object.hasOwn(details, "resource")
    ? "reference context does not match its policy"
    : "reference context could not be built";
}

function annotationDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) ||
    (exactDetails(value, ["field"]) && isSafeField(value.field)) ||
    (exactDetails(value, ["bytes"]) && isNonnegativeSafeInteger(value.bytes));
}

function annotationFailedMessage(details: Readonly<Record<string, unknown>>): string {
  if (Object.hasOwn(details, "bytes")) return "WebAssembly query allocation failed";
  return Object.hasOwn(details, "field") ? "annotation output is invalid" : "annotation failed";
}

function assetDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, ["asset"]) && isAsset(value.asset);
}

function initializationMessage(details: Readonly<Record<string, unknown>>): string {
  if (Object.hasOwn(details, "bytes")) return "WebAssembly input allocation failed";
  return Object.hasOwn(details, "field")
    ? "annotation runtime initialization was rejected"
    : "annotation runtime could not be initialized";
}

function initializationDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) ||
    assetDetails(value) ||
    (exactDetails(value, ["field"]) && isSafeField(value.field)) ||
    (exactDetails(value, ["bytes"]) && isNonnegativeSafeInteger(value.bytes));
}

function workerProtocolMessage(details: Readonly<Record<string, unknown>>): string {
  return Object.hasOwn(details, "path")
    ? "worker returned an invalid Annotation Record"
    : "worker protocol validation failed";
}

function protocolDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) || contractDetails(value);
}

function contractDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, ["category", "path"]) &&
    safeContractPath(value.path) === value.path &&
    safeContractCategory(value.category) === value.category;
}

function isSafeField(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(value);
}

function isSafeManifestField(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(value);
}

function isSafeReferenceField(value: unknown): boolean {
  return typeof value === "string" &&
    (/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) || /^alphabet:[0-9a-f]{2}$/.test(value));
}

function isSafeResource(value: unknown): boolean {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value);
}

function isSafeIntegrityValue(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z0-9=,._:+@-]{1,128}$/.test(value);
}

function isSafeDiagnosticValue(value: unknown): boolean {
  return value === null ||
    typeof value === "boolean" ||
    isNonnegativeSafeInteger(value) ||
    (typeof value === "string" && SAFE_DIAGNOSTIC_STRING.test(value));
}

const MAX_U64_JSON_NUMBER = 18446744073709552000;

function isNonnegativeU64Number(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_U64_JSON_NUMBER;
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return isNonnegativeSafeInteger(value) && value > 0;
}

function isProfile(value: unknown): boolean {
  return value === "human-bcr" || value === "mouse-bcr" || value === "repository-test-bcr";
}

function isOrganism(value: unknown): boolean {
  return value === "human" || value === "mouse";
}

function isLocus(value: unknown): boolean {
  return value === "IGH" || value === "IGK" || value === "IGL" ||
    value === "TRA" || value === "TRB" || value === "TRD" || value === "TRG";
}

function isAsset(value: unknown): boolean {
  return value === "wasm" || value === "human-bcr@1" || value === "mouse-bcr@1";
}

function isSafeDetailValue(value: unknown): boolean {
  return value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value));
}

function snapshotExactDataObject(
  value: unknown,
  expected?: readonly string[]
): Record<string, unknown> | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return null;
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) return null;
  const actual = [...(keys as string[])].sort();
  if (expected !== undefined) {
    const wanted = [...expected].sort();
    if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
      return null;
    }
  }
  const snapshot = Object.create(null) as Record<string, unknown>;
  for (const key of actual) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      return null;
    }
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function isExactDataObject(
  value: unknown,
  expected?: readonly string[]
): value is Record<string, unknown> {
  return snapshotExactDataObject(value, expected) !== null;
}

function dataValue(value: Record<string, unknown>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

const SAFE_DETAIL_KEYS = new Set([
  "actual",
  "actualOrganism",
  "asset",
  "bytes",
  "capacity",
  "category",
  "expected",
  "expectedOrganism",
  "field",
  "limit",
  "line",
  "locus",
  "organism",
  "path",
  "pending",
  "policy",
  "profile",
  "resource",
  "value"
]);

const CONTRACT_PATH = /^(?:record|result|provenance|binding|preparedQueryBinding|runtime\.validation)(?:\.[A-Za-z][A-Za-z0-9]*|\[\d+\])*$/;

const CONTRACT_CATEGORIES = new Set([
  "combination",
  "coordinates",
  "fields",
  "format",
  "integer",
  "json",
  "length",
  "mismatch",
  "missing",
  "range",
  "type",
  "value"
]);

function safeContractPath(value: unknown): string {
  return typeof value === "string" && CONTRACT_PATH.test(value) ? value : "record";
}

function safeContractCategory(value: unknown): string {
  return typeof value === "string" && CONTRACT_CATEGORIES.has(value) ? value : "value";
}
