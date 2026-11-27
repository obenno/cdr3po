import type { AnnotationRecord, AnnotationRequest } from "./contracts.js";
import {
  defaultLocateAsset,
  resolveAssetLocation,
  type AssetId
} from "./assets.js";
import type { CreateDirectAnnotatorOptions } from "./direct.js";
import {
  Cdr3poError,
  errorFromEnvelope,
  isCdr3poErrorEnvelope
} from "./errors.js";
import { RUNTIME_LIMITS, profileDescriptor } from "./metadata.js";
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
}

const DEFAULT_MAX_PENDING = 64;
const MAX_PENDING_LIMIT = 65_536;
const STARTUP_TIMEOUT_MS = 30_000;

export async function createWorkerAnnotator(
  options: CreateWorkerAnnotatorOptions
): Promise<WorkerAnnotator> {
  validateOptions(options);
  const maxPending = validateMaxPending(options.maxPending ?? DEFAULT_MAX_PENDING);
  const located = await resolveAssets(options);
  const reference = workerReference(options.reference);
  const disposalFailure = disposedError();
  const postedIds: number[] = [];
  let worker: Worker;
  try {
    worker = new Worker(new URL("./worker-runtime.js", import.meta.url), {
      type: "module",
      name: "cdr3po-annotator"
    });
  } catch {
    throw startError();
  }

  let state: "initializing" | "ready" | "terminal" | "disposed" = "initializing";
  let terminalFailure: Cdr3poError | null = null;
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
  }, STARTUP_TIMEOUT_MS);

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
      state = "ready";
      clearTimeout(startupTimeout);
      settleStartup();
      return;
    }
    if (state === "initializing") {
      if (message.type === "error" && message.id === null) {
        terminate(errorFromEnvelope(message.error, startError().toJSON()), false);
      } else {
        terminate(protocolError("worker returned a response before initialization"));
      }
      return;
    }
    if (message.type === "terminated") {
      terminate(errorFromEnvelope(message.error, terminatedError().toJSON()));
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
    pending.delete(message.id);
    lastSettledId = message.id;
    if (message.type === "result") request.resolve(message.record);
    else request.reject(errorFromEnvelope(message.error, protocolError("worker returned an invalid error").toJSON()));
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
    if (wasInitializing) rejectStartup(error);
    if (rejectPending) rejectAll(pending, error);
    postedIds.length = 0;
  }

  try {
    const transfer: Transferable[] = reference.kind === "custom" ? [reference.bytes] : [];
    worker.postMessage(
      {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "initialize",
        reference,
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
      const transportLimitFailure = rawQueryTransportLimitFailure(request);
      if (transportLimitFailure !== null) return rejected(transportLimitFailure);
      const queryLimitFailure = preparedQueryLimitFailure(request);
      if (queryLimitFailure !== null) return rejected(queryLimitFailure);
      if (pending.size >= maxPending) {
        return rejected(capacityError(pending.size, maxPending));
      }
      const id = nextId;
      nextId += 1;
      return new Promise<AnnotationRecord>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          worker.postMessage({ schema: WORKER_PROTOCOL_SCHEMA, type: "annotate", id, request });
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

function preparedQueryLimitFailure(request: AnnotationRequest | string): Cdr3poError | null {
  const sequence = requestSequence(request);
  if (sequence === null) return null;

  let preparedBytes = 0;
  for (const character of sequence) {
    if (isEcmascriptWhitespace(character)) continue;
    preparedBytes += 1;
    if (preparedBytes > RUNTIME_LIMITS.queryBytes) {
      return new Cdr3poError({
        code: "RESOURCE_LIMIT_EXCEEDED",
        operation: "annotation.annotate",
        message: "runtime resource limit exceeded",
        details: Object.freeze({
          policy: "runtime-limits/1",
          resource: "query_bytes",
          actual: preparedBytes,
          limit: RUNTIME_LIMITS.queryBytes
        })
      });
    }
  }
  return null;
}

function rawQueryTransportLimitFailure(request: AnnotationRequest | string): Cdr3poError | null {
  const sequence = requestSequence(request);
  if (sequence === null) return null;

  let transportBytes = 0;
  for (const character of sequence) {
    transportBytes += utf8ByteLength(character);
    if (transportBytes > RUNTIME_LIMITS.queryTransportBytes) {
      return annotationResourceLimitError(
        "query_transport_bytes",
        transportBytes,
        RUNTIME_LIMITS.queryTransportBytes
      );
    }
  }
  return null;
}

function requestSequence(request: AnnotationRequest | string): string | null {
  return typeof request === "string"
    ? request
    : typeof request === "object" && request !== null && typeof request.sequence === "string"
      ? request.sequence
      : null;
}

function utf8ByteLength(character: string): number {
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined || codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function annotationResourceLimitError(resource: string, actual: number, limit: number): Cdr3poError {
  return new Cdr3poError({
    code: "RESOURCE_LIMIT_EXCEEDED",
    operation: "annotation.annotate",
    message: "runtime resource limit exceeded",
    details: Object.freeze({
      policy: "runtime-limits/1",
      resource,
      actual,
      limit
    })
  });
}

function isEcmascriptWhitespace(character: string): boolean {
  const codePoint = character.codePointAt(0);
  return (
    codePoint === 0x0009 ||
    codePoint === 0x000a ||
    codePoint === 0x000b ||
    codePoint === 0x000c ||
    codePoint === 0x000d ||
    codePoint === 0x0020 ||
    codePoint === 0x00a0 ||
    codePoint === 0x1680 ||
    (codePoint !== undefined && codePoint >= 0x2000 && codePoint <= 0x200a) ||
    codePoint === 0x2028 ||
    codePoint === 0x2029 ||
    codePoint === 0x202f ||
    codePoint === 0x205f ||
    codePoint === 0x3000 ||
    codePoint === 0xfeff
  );
}

function isHostResponse(value: unknown): value is WorkerHostResponse {
  if (typeof value !== "object" || value === null || !("schema" in value) || value.schema !== WORKER_PROTOCOL_SCHEMA) {
    return false;
  }
  if (!("type" in value)) return false;
  if (value.type === "initialized") return true;
  if (value.type === "terminated") return "error" in value && isCdr3poErrorEnvelope(value.error);
  if (!("id" in value)) return false;
  const id = value.id;
  if (id !== null && (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) return false;
  if (value.type === "result") {
    return (
      value.id !== null &&
      "record" in value &&
      typeof value.record === "object" &&
      value.record !== null &&
      "schema" in value.record &&
      value.record.schema === "cdr3po.annotation/2"
    );
  }
  return value.type === "error" && "error" in value && isCdr3poErrorEnvelope(value.error);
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

function terminatedError(message = "worker annotator terminated unexpectedly"): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_TERMINATED",
    operation: "worker.lifecycle",
    message,
    details: Object.freeze({})
  });
}
