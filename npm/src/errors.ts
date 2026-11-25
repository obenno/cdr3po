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

export function isCdr3poErrorEnvelope(value: unknown): value is Cdr3poErrorEnvelope {
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "schema" in value &&
    value.schema === "cdr3po.error/1" &&
    "code" in value &&
    typeof value.code === "string" &&
    CDR3PO_ERROR_CODES.includes(value.code as Cdr3poErrorCode) &&
    "operation" in value &&
    typeof value.operation === "string" &&
    CDR3PO_OPERATIONS.includes(value.operation as Cdr3poOperation) &&
    "message" in value &&
    typeof value.message === "string" &&
    "details" in value &&
    typeof value.details === "object" &&
    value.details !== null &&
    !Array.isArray(value.details)
  ) {
    return true;
  }
  return false;
}
