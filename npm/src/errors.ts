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
  if (isCdr3poErrorEnvelope(value)) {
    return new Cdr3poError(value);
  }
  return new Cdr3poError(fallback);
}

export function workerErrorFromEnvelope(value: unknown): Cdr3poError | null {
  if (!isCdr3poErrorEnvelope(value)) return null;
  const expected = WORKER_ERROR_CONTRACTS[value.code];
  if (expected === undefined || !expected.operations.has(value.operation)) return null;
  if (!expected.messages.has(value.message) || !expected.details(value.details)) return null;
  return new Cdr3poError(value);
}

export function isCdr3poErrorEnvelope(value: unknown): value is Cdr3poErrorEnvelope {
  if (!isExactDataObject(value, ["code", "details", "message", "operation", "schema"])) {
    return false;
  }
  const schema = dataValue(value, "schema");
  const code = dataValue(value, "code");
  const operation = dataValue(value, "operation");
  const message = dataValue(value, "message");
  const details = dataValue(value, "details");
  return schema === "cdr3po.error/1" &&
    typeof code === "string" &&
    CDR3PO_ERROR_CODES.includes(code as Cdr3poErrorCode) &&
    typeof operation === "string" &&
    CDR3PO_OPERATIONS.includes(operation as Cdr3poOperation) &&
    typeof message === "string" &&
    isSafeDetails(details);
}

export function safeContractViolationDetails(
  details: Readonly<Record<string, unknown>>
): Readonly<{ readonly path: string; readonly category: string }> {
  return Object.freeze({
    path: safeContractPath(details.path),
    category: safeContractCategory(details.category)
  });
}

function isSafeDetails(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!isExactDataObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (!SAFE_DETAIL_KEYS.has(key) || !isSafeDetailValue(dataValue(value, key))) return false;
  }
  return true;
}

interface WorkerErrorContract {
  readonly operations: ReadonlySet<Cdr3poOperation>;
  readonly messages: ReadonlySet<string>;
  readonly details: (value: Readonly<Record<string, unknown>>) => boolean;
}

const EMPTY_DETAIL_KEYS = Object.freeze([] as const);

const WORKER_ERROR_CONTRACTS: Readonly<Partial<Record<Cdr3poErrorCode, WorkerErrorContract>>> =
  Object.freeze({
    QUERY_REQUIRED: workerErrorContract(
      "annotation.annotate",
      ["annotation sequence is required", "query sequence is required"],
      emptyDetails
    ),
    QUERY_INVALID: workerErrorContract(
      "annotation.annotate",
      [
        "annotation engine is unsupported",
        "input bytes are required",
        "input is not valid UTF-8",
        "annotation request must contain a string sequence",
        "annotation request scope could not be read",
        "annotation request scope is invalid",
        "annotation request sequence could not be read",
        "query scope kind is unsupported",
        "query scope locus is unsupported",
        "query scope organism is unsupported",
        "query wire scope is invalid"
      ],
      queryInvalidDetails
    ),
    RESOURCE_LIMIT_EXCEEDED: workerErrorContract(
      ["annotation.annotate", "reference.load"],
      ["runtime resource limit exceeded"],
      resourceLimitDetails
    ),
    REFERENCE_DECOMPRESSION_FAILED: workerErrorContract(
      "reference.load",
      [
        "reference gzip stream contains trailing data or multiple members",
        "reference gzip stream could not be decompressed",
        "reference gzip stream could not be inspected"
      ],
      emptyDetails
    ),
    REFERENCE_INTEGRITY_MISMATCH: workerErrorContract(
      "reference.load",
      [
        "reference integrity does not match its immutable definition",
        "reference transport is not the deterministic gzip encoding"
      ],
      integrityDetails
    ),
    REFERENCE_FORMAT_INVALID: workerErrorContract(
      "reference.load",
      [
        "reference encoding is unsupported",
        "reference bytes are required",
        "reference FASTA contains a blank line",
        "reference FASTA contains a control byte",
        "reference FASTA contains a nucleotide outside its declared alphabet",
        "reference FASTA comments are not supported",
        "reference FASTA did not contain records",
        "reference FASTA header is invalid",
        "reference FASTA identifier cannot be classified as V, D, J, or C",
        "reference FASTA identifier has an unsupported receptor chain",
        "reference FASTA identifier is duplicated",
        "reference FASTA identifier is invalid",
        "reference FASTA identifier is not UTF-8",
        "reference FASTA is empty",
        "reference FASTA is not valid UTF-8",
        "reference FASTA must end with LF",
        "reference FASTA must not contain a byte-order mark",
        "reference FASTA must use LF line endings",
        "reference FASTA record has no sequence",
        "reference FASTA sequence precedes its first header"
      ],
      referenceFormatDetails
    ),
    REFERENCE_MANIFEST_INVALID: workerErrorContract(
      "reference.load",
      [
        "reference manifest contains duplicate pack identifiers",
        "reference manifest entry does not match the immutable pack definition",
        "reference manifest entry is malformed",
        "reference manifest is malformed",
        "reference manifest is not valid UTF-8",
        "reference manifest package metadata is invalid",
        "reference manifest package version is required",
        "reference manifest schema is unsupported"
      ],
      manifestDetails
    ),
    REFERENCE_PROFILE_MISMATCH: workerErrorContract(
      "reference.load",
      [
        "a custom reference cannot be bound to a built-in compatibility profile",
        "a verified reference pack requires its built-in compatibility profile",
        "reference manifest does not contain the selected profile pack",
        "reference pack does not match the selected compatibility profile"
      ],
      optionalProfileDetails
    ),
    PROFILE_SCOPE_MISMATCH: workerErrorContract(
      "annotation.annotate",
      [
        "query organism is outside the selected compatibility profile",
        "query receptor locus is outside the selected compatibility profile"
      ],
      profileScopeDetails
    ),
    PROFILE_UNSUPPORTED: workerErrorContract(
      "reference.load",
      [
        "compatibility profile is not available in this build",
        "compatibility profile is unsupported",
        "compatibility profile wire value is unsupported"
      ],
      profileDetails
    ),
    CONTEXT_BUILD_FAILED: workerErrorContract(
      "reference.load",
      [
        "constant-region reference must contain both CDR1 and CDR2 anchors",
        "constant-region reference requires both CDR1 and CDR2 together",
        "germline database must contain at least one segment",
        "germline database must contain at least one usable segment",
        "reference FASTA source-aligned record disposition does not match its policy"
      ],
      contextDetails
    ),
    ANNOTATION_FAILED: workerErrorContract(
      "annotation.annotate",
      [
        "annotation failed",
        "annotation read is not valid UTF-8",
        "CDR sequence is not valid UTF-8",
        "junction is not valid UTF-8",
        "junction sequence is not valid UTF-8",
        "trust4-port AIRR string had fewer than 19 fields",
        "trust4-port AIRR string was missing a required field",
        "trust4-port AIRR string was missing identity fields"
      ],
      annotationDetails
    ),
    RUNTIME_TERMINATED: workerErrorContract(
      "runtime.lifecycle",
      ["annotation runtime is not available"],
      emptyDetails
    ),
    WORKER_START_FAILED: workerErrorContract(
      "worker.start",
      ["worker annotator could not be initialized"],
      emptyDetails
    ),
    WORKER_PROTOCOL_ERROR: workerErrorContract(
      "worker.protocol",
      ["worker returned an invalid Annotation Record"],
      contractDetails
    ),
    WORKER_TERMINATED: workerErrorContract(
      "worker.lifecycle",
      ["worker annotator terminated unexpectedly"],
      emptyDetails
    )
  });

function workerErrorContract(
  operation: Cdr3poOperation | readonly Cdr3poOperation[],
  messages: readonly string[],
  details: WorkerErrorContract["details"]
): WorkerErrorContract {
  const operations = typeof operation === "string" ? [operation] : operation;
  return Object.freeze({ operations: new Set(operations), messages: new Set(messages), details });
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

function queryInvalidDetails(value: Readonly<Record<string, unknown>>): boolean {
  if (exactDetails(value, ["field"])) return isSafeField(value.field);
  return exactDetails(value, ["field", "value"]) &&
    isSafeField(value.field) &&
    isSafeDiagnosticValue(value.value);
}

function resourceLimitDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, ["actual", "limit", "policy", "resource"]) &&
    value.policy === "runtime-limits/1" &&
    isSafeResource(value.resource) &&
    isNonnegativeSafeInteger(value.actual) &&
    isNonnegativeSafeInteger(value.limit);
}

function integrityDetails(value: Readonly<Record<string, unknown>>): boolean {
  return exactDetails(value, ["actual", "expected", "resource"]) &&
    isSafeResource(value.resource) &&
    isSafeIntegrityValue(value.actual) &&
    isSafeIntegrityValue(value.expected);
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

function optionalProfileDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) || profileDetails(value);
}

function profileDetails(value: Readonly<Record<string, unknown>>): boolean {
  if (exactDetails(value, ["profile"])) return isProfile(value.profile);
  return exactDetails(value, ["field", "value"]) &&
    value.field === "profile" &&
    isSafeDiagnosticValue(value.value);
}

function profileScopeDetails(value: Readonly<Record<string, unknown>>): boolean {
  if (exactDetails(value, ["locus", "organism", "profile"])) {
    return isProfile(value.profile) && isOrganism(value.organism) && isLocus(value.locus);
  }
  return exactDetails(value, ["actualOrganism", "expectedOrganism", "locus", "profile"]) &&
    isProfile(value.profile) &&
    isOrganism(value.actualOrganism) &&
    isOrganism(value.expectedOrganism) &&
    isLocus(value.locus);
}

function contextDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) || integrityDetails(value);
}

function annotationDetails(value: Readonly<Record<string, unknown>>): boolean {
  return emptyDetails(value) ||
    (exactDetails(value, ["field"]) && isSafeField(value.field));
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
    (typeof value === "string" && /^[A-Za-z0-9_.@-]{0,64}$/.test(value));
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

function isSafeDetailValue(value: unknown): boolean {
  return value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value));
}

function isExactDataObject(
  value: unknown,
  expected?: readonly string[]
): value is Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return false;
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) return false;
  if (expected !== undefined) {
    const actual = [...(keys as string[])].sort();
    const wanted = [...expected].sort();
    if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
      return false;
    }
  }
  return (keys as string[]).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor && descriptor.enumerable === true;
  });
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
