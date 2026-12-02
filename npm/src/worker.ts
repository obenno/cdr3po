import type { AnnotationRecord, AnnotationRequest } from "./contracts.js";
import {
  defaultLocateAsset,
  resolveAssetLocation,
  type AssetId
} from "./assets.js";
import type { CreateDirectAnnotatorOptions } from "./direct.js";
import { createRuntimeValidator, type RuntimeValidator } from "./runtime-validator.js";
import {
  Cdr3poError,
  isCdr3poErrorEnvelope,
  safeContractViolationDetails,
  workerErrorFromEnvelope
} from "./errors.js";
import {
  RUNTIME_LIMITS,
  profileDescriptor
} from "./metadata.js";
import { enforceRawQueryTransportLimit } from "./query-transport.js";
import {
  decodeRuntimeValidationContract,
  sameRuntimeValidationContract,
  type PreparedQueryBinding,
  type RuntimeValidationContract
} from "./record-validation.js";
import { annotationRequestSequence, normalizeAnnotationRequest } from "./request.js";
import {
  WORKER_PROTOCOL_SCHEMA,
  type ResolvedAssetLocation,
  type WorkerHostResponse,
  type WorkerReferenceSource
} from "./worker-protocol.js";

export interface CreateWorkerAnnotatorOptions extends CreateDirectAnnotatorOptions {
  readonly maxPending?: number;
}

export interface WorkerAnnotator {
  annotate(request: AnnotationRequest | string): Promise<AnnotationRecord>;
  dispose(): void;
}

interface PendingRequest {
  readonly resolve: (record: AnnotationRecord) => void;
  readonly reject: (error: Cdr3poError) => void;
  readonly request: Required<AnnotationRequest>;
  readonly preparedQueryBinding: PreparedQueryBinding;
}

const DEFAULT_MAX_PENDING = 64;
const MAX_PENDING_LIMIT = 65_536;
const STARTUP_TIMEOUT_MS = 30_000;

export async function createWorkerAnnotator(
  options: CreateWorkerAnnotatorOptions
): Promise<WorkerAnnotator> {
  validateOptions(options);
  const startupDeadline = Date.now() + STARTUP_TIMEOUT_MS;
  const maxPending = validateMaxPending(options.maxPending ?? DEFAULT_MAX_PENDING);
  const reference = workerReference(options.reference);
  let located: readonly ResolvedAssetLocation[];
  try {
    located = await withinStartupDeadline(() => resolveAssets(options), startupDeadline);
  } catch (error) {
    if (error instanceof Cdr3poError) throw error;
    throw startError();
  }
  let validator: RuntimeValidator;
  try {
    validator = await withinStartupDeadline(
      () => createRuntimeValidator(validationReference(reference), fixedLocateAsset(located)),
      startupDeadline,
      (lateValidator) => lateValidator.dispose()
    );
  } catch (error) {
    if (error instanceof Cdr3poError) throw error;
    throw startError();
  }
  const disposalFailure = disposedError();
  const postedIds: number[] = [];
  let worker: Worker;
  try {
    worker = new Worker(new URL("./worker-runtime.js", import.meta.url), {
      type: "module",
      name: "cdr3po-annotator"
    });
  } catch {
    validator.dispose();
    throw startError();
  }

  let state: "initializing" | "ready" | "terminal" | "disposed" = "initializing";
  let terminalFailure: Cdr3poError | null = null;
  let runtimeValidation: RuntimeValidationContract | null = null;
  let nextId = 1;
  let lastSettledId = 0;
  const pending = new Map<number, PendingRequest>();
  let settleStartup!: () => void;
  let rejectStartup!: (error: Cdr3poError) => void;
  const startup = new Promise<void>((resolve, reject) => {
    settleStartup = resolve;
    rejectStartup = reject;
  });
  const startupTimeout = setTimeout(() => {
    terminate(startError("worker annotator initialization timed out"));
  }, remainingStartupTime(startupDeadline));

  const onMessage = (event: MessageEvent<unknown>): void => {
    if (state === "disposed" || state === "terminal") return;
    const message = event.data;
    if (!isHostResponse(message)) {
      terminate(protocolError("worker returned a malformed response"));
      return;
    }
    if (message.type === "initialized") {
      if (state !== "initializing") {
        terminate(protocolError("worker returned duplicate initialization"));
        return;
      }
      try {
        const validatorValidation = validator.runtimeValidation;
        runtimeValidation = decodeRuntimeValidationContract(message.validation);
        requireSameRuntimeIdentity(runtimeValidation, validatorValidation);
      } catch {
        terminate(protocolError("worker returned an invalid runtime validation contract"));
        return;
      }
      state = "ready";
      clearTimeout(startupTimeout);
      settleStartup();
      return;
    }
    if (state === "initializing") {
      if (message.type === "error" && message.id === null) {
        const error = workerErrorFromEnvelope(message.error);
        terminate(
          error === null || !isWorkerStartupError(error)
            ? protocolError("worker returned an invalid startup error")
            : error,
          false
        );
      } else {
        terminate(protocolError("worker returned a response before initialization"));
      }
      return;
    }
    if (message.type === "terminated") {
      const error = workerErrorFromEnvelope(message.error);
      if (error === null || error.code !== "WORKER_TERMINATED") {
        terminate(protocolError("worker returned an invalid terminal error"));
      } else {
        terminate(error);
      }
      return;
    }
    if (
      message.id === null ||
      postedIds[0] !== message.id ||
      !pending.has(message.id) ||
      message.id !== lastSettledId + 1
    ) {
      terminate(protocolError("worker response correlation is invalid"));
      return;
    }
    postedIds.shift();
    const request = pending.get(message.id)!;
    if (message.type === "result") {
      try {
        const record = validator.validateRecord(
          message.record,
          message.binding,
          request.preparedQueryBinding,
          runtimeValidation!,
          request.request
        );
        pending.delete(message.id);
        lastSettledId = message.id;
        request.resolve(record);
      } catch (cause) {
        pending.delete(message.id);
        lastSettledId = message.id;
        if (cause instanceof Cdr3poError && cause.code === "RUNTIME_TERMINATED") {
          request.reject(cause);
          terminate(terminatedError());
          return;
        }
        const error = validationProtocolError(cause);
        request.reject(error);
        terminate(error);
      }
    } else {
      pending.delete(message.id);
      lastSettledId = message.id;
      if (message.error.code === "RESULT_CONTRACT_VIOLATION") {
        const protocolFailure = validationProtocolError(new Cdr3poError({
          code: "RESULT_CONTRACT_VIOLATION",
          operation: "annotation.annotate",
          message: "annotation runtime returned an invalid Annotation Record",
          details: safeContractViolationDetails(message.error.details)
        }));
        request.reject(protocolFailure);
        terminate(protocolFailure);
        return;
      }
      const error = workerErrorFromEnvelope(message.error);
      if (error === null || !isWorkerRequestError(error)) {
        const protocolFailure = protocolError("worker returned an invalid error");
        request.reject(protocolFailure);
        terminate(protocolFailure);
        return;
      }
      request.reject(error);
      if (error.code === "WORKER_PROTOCOL_ERROR") terminate(error);
      else if (error.code === "RUNTIME_TERMINATED") terminate(terminatedError());
    }
  };
  const onError = (event: ErrorEvent): void => {
    event.preventDefault?.();
    terminate(state === "initializing" ? startError() : terminatedError());
  };
  const onMessageError = (): void => {
    terminate(protocolError("worker response could not be deserialized"));
  };
  worker.addEventListener("message", onMessage);
  worker.addEventListener("error", onError);
  worker.addEventListener("messageerror", onMessageError);

  function detach(): void {
    worker.removeEventListener("message", onMessage);
    worker.removeEventListener("error", onError);
    worker.removeEventListener("messageerror", onMessageError);
  }

  function terminate(error: Cdr3poError, rejectPending = true, terminateWorker = true): void {
    if (state === "terminal" || state === "disposed") return;
    const wasInitializing = state === "initializing";
    state = "terminal";
    terminalFailure = error;
    clearTimeout(startupTimeout);
    detach();
    if (terminateWorker) worker.terminate();
    validator.dispose();
    if (wasInitializing) rejectStartup(error);
    if (rejectPending) rejectAll(pending, error);
    postedIds.length = 0;
  }

  try {
    const workerInitReference = reference.kind === "custom"
      ? Object.freeze({ ...reference, bytes: reference.bytes.slice(0) })
      : reference;
    const transfer: Transferable[] = workerInitReference.kind === "custom"
      ? [workerInitReference.bytes]
      : [];
    worker.postMessage(
      {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "initialize",
        reference: workerInitReference,
        assets: located
      },
      transfer
    );
  } catch {
    terminate(startError());
  }

  await startup;

  return Object.freeze({
    annotate(request: AnnotationRequest | string): Promise<AnnotationRecord> {
      if (state === "disposed") return rejected(disposalFailure);
      if (state === "terminal") return rejected(terminalFailure ?? terminatedError());
      if (state !== "ready") return rejected(startError());
      let normalized: Required<AnnotationRequest>;
      try {
        const sequence = annotationRequestSequence(request);
        enforceRawQueryTransportLimit(sequence);
        normalized = normalizeAnnotationRequest(request, sequence);
      } catch (error) {
        return rejected(error instanceof Cdr3poError ? error : protocolError("query validation failed"));
      }
      if (pending.size >= maxPending) {
        return rejected(capacityError(pending.size, maxPending));
      }
      let preparedQueryBinding: PreparedQueryBinding;
      try {
        preparedQueryBinding = validator.prepareQueryBinding(normalized);
      } catch (error) {
        if (error instanceof Cdr3poError) {
          if (error.code === "RESULT_CONTRACT_VIOLATION") {
            const failure = validationProtocolError(error);
            terminate(failure);
            return rejected(failure);
          }
          if (error.code === "RUNTIME_TERMINATED") {
            terminate(terminatedError());
            return rejected(error);
          }
          return rejected(error);
        }
        const failure = validationProtocolError(error);
        terminate(failure);
        return rejected(failure);
      }
      const id = nextId;
      nextId += 1;
      return new Promise<AnnotationRecord>((resolve, reject) => {
        pending.set(id, { resolve, reject, request: normalized, preparedQueryBinding });
        try {
          worker.postMessage({ schema: WORKER_PROTOCOL_SCHEMA, type: "annotate", id, request: normalized });
          postedIds.push(id);
        } catch {
          terminate(protocolError("worker request could not be serialized"));
        }
      });
    },
    dispose(): void {
      if (state === "disposed") return;
      state = "disposed";
      clearTimeout(startupTimeout);
      detach();
      worker.terminate();
      validator.dispose();
      rejectAll(pending, disposalFailure);
      postedIds.length = 0;
    }
  });
}

function validateOptions(options: CreateWorkerAnnotatorOptions): void {
  if (typeof options !== "object" || options === null || !("reference" in options)) {
    throw referenceRequiredError();
  }
  const reference = options.reference as unknown;
  if (typeof reference !== "object" || reference === null || !("kind" in reference)) {
    throw referenceConfigurationError();
  }
  if (reference.kind === "profile") {
    if (!("profile" in reference) || profileDescriptor(reference.profile as never) === undefined) {
      throw profileError("profile", "profile" in reference ? reference.profile : undefined);
    }
    return;
  }
  if (reference.kind !== "custom") throw referenceConfigurationError();
  if (!("bytes" in reference) || !isBufferSource(reference.bytes)) {
    throw initializationFieldError("reference.bytes", "custom reference bytes must be a BufferSource");
  }
  try {
    if (reference.bytes instanceof ArrayBuffer) reference.bytes.slice(0, 0);
    else reference.bytes.buffer.slice(0, 0);
  } catch {
    throw initializationFieldError("reference.bytes", "custom reference bytes must be attached");
  }
  const encoding =
    "encoding" in reference && reference.encoding !== undefined ? reference.encoding : "fasta";
  if (
    encoding !== "fasta" &&
    encoding !== "gzip"
  ) {
    throw new Cdr3poError({
      code: "REFERENCE_FORMAT_INVALID",
      operation: "reference.load",
      message: "reference encoding is unsupported",
      details: Object.freeze({ field: "encoding", value: encoding })
    });
  }
  const resource =
    encoding === "gzip" ? "compressed_reference_bytes" : "decompressed_reference_bytes";
  const limit =
    encoding === "gzip"
      ? RUNTIME_LIMITS.compressedReferenceBytes
      : RUNTIME_LIMITS.decompressedReferenceBytes;
  if (reference.bytes.byteLength > limit) {
    throw resourceLimitError(resource, reference.bytes.byteLength, limit);
  }
}

function isBufferSource(value: unknown): value is BufferSource {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

function initializationFieldError(field: string, message: string): Cdr3poError {
  return new Cdr3poError({
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message,
    details: Object.freeze({ field })
  });
}

function referenceConfigurationError(): Cdr3poError {
  return new Cdr3poError({
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message: "direct annotator reference configuration is invalid",
    details: Object.freeze({})
  });
}

function referenceRequiredError(): Cdr3poError {
  return new Cdr3poError({
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message: "direct annotator reference configuration is required",
    details: Object.freeze({})
  });
}

function profileError(field: string, value: unknown): Cdr3poError {
  return new Cdr3poError({
    code: "PROFILE_UNSUPPORTED",
    operation: "reference.load",
    message: "compatibility profile is unsupported",
    details: Object.freeze({ field, value })
  });
}

function validateMaxPending(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_PENDING_LIMIT) {
    throw new Cdr3poError({
      code: "INITIALIZATION_FAILED",
      operation: "worker.start",
      message: "worker maxPending must be a positive safe integer",
      details: Object.freeze({ field: "maxPending", value })
    });
  }
  return value;
}

async function resolveAssets(options: CreateWorkerAnnotatorOptions): Promise<readonly ResolvedAssetLocation[]> {
  const locateAsset = options.locateAsset ?? defaultLocateAsset;
  const assets: AssetId[] = ["wasm"];
  if (options.reference.kind === "profile") {
    const descriptor = profileDescriptor(options.reference.profile);
    if (descriptor !== undefined) assets.push(descriptor.referencePack.id);
  }
  const resolved: ResolvedAssetLocation[] = [];
  for (const asset of assets) {
    const url = await resolveAssetLocation(locateAsset, asset);
    resolved.push(Object.freeze({ asset, href: url.href }));
  }
  return Object.freeze(resolved);
}

function workerReference(reference: CreateDirectAnnotatorOptions["reference"]): WorkerReferenceSource {
  if (reference.kind === "profile") return Object.freeze({ ...reference });
  const encoding = reference.encoding ?? "fasta";
  const resource =
    encoding === "gzip" ? "compressed_reference_bytes" : "decompressed_reference_bytes";
  const limit =
    encoding === "gzip"
      ? RUNTIME_LIMITS.compressedReferenceBytes
      : RUNTIME_LIMITS.decompressedReferenceBytes;
  const bytes = copyBufferSource(reference.bytes, resource, limit);
  return Object.freeze({
    kind: "custom",
    bytes: bytes.buffer,
    encoding
  });
}

function validationReference(
  reference: WorkerReferenceSource
): CreateDirectAnnotatorOptions["reference"] {
  if (reference.kind === "profile") return reference;
  return {
    kind: "custom",
    bytes: reference.bytes.slice(0),
    encoding: reference.encoding
  };
}

function requireSameRuntimeIdentity(
  worker: RuntimeValidationContract,
  validator: RuntimeValidationContract
): void {
  if (!sameRuntimeValidationContract(worker, validator)) {
    throw new Error("worker runtime identity does not match the host validator");
  }
}

function remainingStartupTime(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

function withinStartupDeadline<T>(
  start: () => Promise<T>,
  deadline: number,
  disposeLateValue?: (value: T) => void
): Promise<T> {
  const remaining = remainingStartupTime(deadline);
  if (remaining === 0) return Promise.reject(startError("worker annotator initialization timed out"));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(
      () => {
        settled = true;
        reject(startError("worker annotator initialization timed out"));
      },
      remaining
    );
    let promise: Promise<T>;
    try {
      promise = start();
    } catch (error) {
      clearTimeout(timeout);
      reject(error);
      return;
    }
    promise.then(
      (value) => {
        if (settled) {
          disposeLateValue?.(value);
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      }
    );
  });
}

function fixedLocateAsset(
  assets: readonly ResolvedAssetLocation[]
): NonNullable<CreateDirectAnnotatorOptions["locateAsset"]> {
  const locations = new Map(assets.map(({ asset, href }) => [asset, new URL(href)] as const));
  return (asset) => {
    const location = locations.get(asset);
    if (location === undefined) throw startError("worker validator asset location is missing");
    return location;
  };
}

function copyBufferSource(
  source: BufferSource,
  resource: string,
  limit: number
): Uint8Array<ArrayBuffer> {
  try {
    const length = source.byteLength;
    if (length > limit) throw resourceLimitError(resource, length, limit);
    if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
    const copy = new Uint8Array(source.byteLength);
    copy.set(new Uint8Array(source.buffer, source.byteOffset, source.byteLength));
    return copy;
  } catch (error) {
    if (error instanceof Cdr3poError) throw error;
    throw initializationFieldError("reference.bytes", "custom reference bytes must be attached");
  }
}

function resourceLimitError(resource: string, actual: number, limit: number): Cdr3poError {
  return new Cdr3poError({
    code: "RESOURCE_LIMIT_EXCEEDED",
    operation: "reference.load",
    message: "runtime resource limit exceeded",
    details: Object.freeze({
      policy: "runtime-limits/1",
      resource,
      actual,
      limit
    })
  });
}

function isHostResponse(value: unknown): value is WorkerHostResponse {
  if (!isPlainDataObject(value) || !exactResponseKeysForKnownType(value)) {
    return false;
  }
  const type = Object.getOwnPropertyDescriptor(value, "type")!.value;
  const schema = Object.getOwnPropertyDescriptor(value, "schema")!.value;
  if (schema !== WORKER_PROTOCOL_SCHEMA) return false;
  if (type === "initialized") {
    return (
      exactResponseKeys(value, ["schema", "type", "validation"]) &&
      "validation" in value
    );
  }
  if (type === "terminated") {
    return exactResponseKeys(value, ["error", "schema", "type"]) &&
      "error" in value && isCdr3poErrorEnvelope(value.error);
  }
  const id = Object.getOwnPropertyDescriptor(value, "id")?.value;
  if (id !== null && (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) return false;
  if (type === "result") {
    return value.id !== null &&
      exactResponseKeys(value, ["binding", "id", "record", "schema", "type"]) &&
      "record" in value && "binding" in value;
  }
  return type === "error" &&
    exactResponseKeys(value, ["error", "id", "schema", "type"]) &&
    "error" in value && isCdr3poErrorEnvelope(value.error);
}

function exactResponseKeysForKnownType(value: object): boolean {
  const type = Object.getOwnPropertyDescriptor(value, "type");
  const schema = Object.getOwnPropertyDescriptor(value, "schema");
  return type !== undefined && "value" in type && type.enumerable === true &&
    schema !== undefined && "value" in schema && schema.enumerable === true;
}

function exactResponseKeys(value: object, expected: readonly string[]): boolean {
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key !== "string")) return false;
  const actual = (ownKeys as string[]).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length &&
    actual.every((key, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return key === sortedExpected[index] &&
        descriptor !== undefined &&
        "value" in descriptor &&
        descriptor.enumerable === true;
    });
}

function isPlainDataObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function rejectAll(pending: Map<number, PendingRequest>, error: Cdr3poError): void {
  for (const request of pending.values()) request.reject(error);
  pending.clear();
}

function rejected(error: Cdr3poError): Promise<never> {
  const promise = Promise.reject(error);
  void promise.catch(() => {});
  return promise;
}

function startError(message = "worker annotator could not be initialized"): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_START_FAILED",
    operation: "worker.start",
    message,
    details: Object.freeze({})
  });
}

function disposedError(): Cdr3poError {
  return new Cdr3poError({
    code: "ANNOTATOR_DISPOSED",
    operation: "annotator.lifecycle",
    message: "worker annotator has been disposed",
    details: Object.freeze({})
  });
}

function capacityError(pending: number, capacity: number): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_CAPACITY_EXCEEDED",
    operation: "worker.lifecycle",
    message: "worker annotator pending capacity is exhausted",
    details: Object.freeze({ pending, capacity })
  });
}

function protocolError(message: string): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_PROTOCOL_ERROR",
    operation: "worker.protocol",
    message,
    details: Object.freeze({})
  });
}

function validationProtocolError(cause: unknown): Cdr3poError {
  const details = cause instanceof Cdr3poError && cause.code === "RESULT_CONTRACT_VIOLATION"
    ? safeValidationDetails(cause.details)
    : Object.freeze({});
  return new Cdr3poError({
    code: "WORKER_PROTOCOL_ERROR",
    operation: "worker.protocol",
    message: "worker returned an invalid Annotation Record",
    details
  });
}

function isWorkerStartupError(error: Cdr3poError): boolean {
  return error.code === "WORKER_START_FAILED" ||
    error.code === "ASSET_LOAD_FAILED" ||
    error.code === "INITIALIZATION_FAILED" ||
    isRuntimeRequestError(error);
}

function isWorkerRequestError(error: Cdr3poError): boolean {
  return error.code === "WORKER_PROTOCOL_ERROR" || isRuntimeRequestError(error);
}

function isRuntimeRequestError(error: Cdr3poError): boolean {
  return error.code === "QUERY_REQUIRED" ||
    error.code === "QUERY_INVALID" ||
    error.code === "RESOURCE_LIMIT_EXCEEDED" ||
    error.code === "REFERENCE_DECOMPRESSION_FAILED" ||
    error.code === "REFERENCE_INTEGRITY_MISMATCH" ||
    error.code === "REFERENCE_FORMAT_INVALID" ||
    error.code === "REFERENCE_MANIFEST_INVALID" ||
    error.code === "REFERENCE_PROFILE_MISMATCH" ||
    error.code === "PROFILE_SCOPE_MISMATCH" ||
    error.code === "PROFILE_UNSUPPORTED" ||
    error.code === "CONTEXT_BUILD_FAILED" ||
    error.code === "ANNOTATION_FAILED" ||
    error.code === "RESULT_CONTRACT_VIOLATION" ||
    error.code === "RUNTIME_TERMINATED";
}

function safeValidationDetails(details: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return safeContractViolationDetails(details);
}

function terminatedError(message = "worker annotator terminated unexpectedly"): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_TERMINATED",
    operation: "worker.lifecycle",
    message,
    details: Object.freeze({})
  });
}
