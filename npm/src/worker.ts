import type { AnnotationRecord, AnnotationRequest, AssetId, LocateAsset } from "./contracts.js";
import {
  assertAttachedBufferSource,
  copyBufferSource,
  defaultLocateAsset,
  isBufferSource,
  resolveAssetLocation
} from "./assets.js";
import type { CreateDirectAnnotatorOptions } from "./direct.js";
import { createRuntimeValidator, type RuntimeValidator } from "./runtime-validator.js";
import {
  Cdr3poError,
  safeContractViolationDetails,
  safeDetailValue,
  snapshotErrorEnvelope,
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
  type ResultBinding,
  type RuntimeValidationContract
} from "./record-validation.js";
import { annotationRequestSequence, normalizeAnnotationRequest } from "./request.js";
import {
  WORKER_PROTOCOL_SCHEMA,
  type ResolvedAssetLocation,
  type WorkerHostResponse,
  type WorkerInitializeRequest,
  type WorkerReferenceSource
} from "./worker-protocol.js";

export type {
  AnnotationRecord,
  AnnotationRequest,
  AssetId,
  AssetLocation,
  LocateAsset,
  ProfileId
} from "./contracts.js";
export type {
  CustomReferenceSource,
  DirectReferenceSource,
  ProfileReferenceSource,
  ReferenceEncoding
} from "./direct.js";
export {
  Cdr3poError,
  isCdr3poError,
  type Cdr3poErrorCode,
  type Cdr3poErrorEnvelope,
  type Cdr3poOperation
} from "./errors.js";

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

interface PreparedWorkerStartup {
  readonly reference: WorkerReferenceSource;
  readonly located: readonly ResolvedAssetLocation[];
  readonly maxPending: number;
  readonly validator: RuntimeValidator;
  readonly startupDeadline: number;
}

export async function createWorkerAnnotator(
  options: CreateWorkerAnnotatorOptions
): Promise<WorkerAnnotator> {
  const { reference, located, maxPending, validator, startupDeadline } =
    await prepareWorkerStartup(options);
  const session = createWorkerSession(maxPending, validator, startupDeadline);
  const transfer: Transferable[] = reference.kind === "custom" ? [reference.bytes] : [];
  session.postInitialize(
    {
      schema: WORKER_PROTOCOL_SCHEMA,
      type: "initialize",
      reference,
      assets: located
    },
    transfer
  );
  await session.startup;
  return session.annotator;
}

async function prepareWorkerStartup(
  options: CreateWorkerAnnotatorOptions
): Promise<PreparedWorkerStartup> {
  const { reference, maxPending, locateAsset } = snapshotWorkerOptions(options);
  const startupDeadline = Date.now() + STARTUP_TIMEOUT_MS;
  let located: readonly ResolvedAssetLocation[];
  try {
    located = await withinStartupDeadline(
      (signal) => resolveAssets(reference, locateAsset, signal, startupDeadline),
      startupDeadline
    );
  } catch (error) {
    if (error instanceof Cdr3poError) throw error;
    throw startError();
  }
  let validator: RuntimeValidator;
  try {
    validator = await withinStartupDeadline(
      (signal) => createRuntimeValidator(validationReference(reference), fixedLocateAsset(located), signal),
      startupDeadline,
      (lateValidator) => lateValidator.dispose()
    );
  } catch (error) {
    if (error instanceof Cdr3poError) throw error;
    throw startError();
  }
  return { reference, located, maxPending, validator, startupDeadline };
}

function createWorkerSession(
  maxPending: number,
  validator: RuntimeValidator,
  startupDeadline: number
): {
  readonly startup: Promise<void>;
  readonly postInitialize: (message: WorkerInitializeRequest, transfer: Transferable[]) => void;
  readonly annotator: WorkerAnnotator;
} {
  const disposalFailure = disposedError();
  const postedIds: number[] = [];
  if (remainingStartupTime(startupDeadline) === 0) {
    validator.dispose();
    throw startupTimeoutError();
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL("./worker-runtime.js", import.meta.url), {
      type: "module",
      name: "cdr3po-annotator"
    });
  } catch {
    validator.dispose();
    throw remainingStartupTime(startupDeadline) === 0 ? startupTimeoutError() : startError();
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
  void startup.catch(() => {});
  let startupTimeout: ReturnType<typeof setTimeout> | undefined;

  const onMessage = (event: MessageEvent<unknown>): void => {
    if (state === "disposed" || state === "terminal") return;
    if (state === "initializing" && remainingStartupTime(startupDeadline) === 0) {
      terminate(startupTimeoutError());
      return;
    }
    try {
      const message = snapshotHostResponse(event.data);
      if (message === null) {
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
        if (remainingStartupTime(startupDeadline) === 0) {
          terminate(startupTimeoutError());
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
      const id = message.id;
      if (
        id === null ||
        postedIds[0] !== id ||
        !pending.has(id) ||
        id !== lastSettledId + 1
      ) {
        terminate(protocolError("worker response correlation is invalid"));
        return;
      }
      postedIds.shift();
      const request = pending.get(id)!;
      if (message.type === "result") {
        try {
          const record = validator.validateRecord(
            message.record,
            message.binding,
            request.preparedQueryBinding,
            runtimeValidation!,
            request.request
          );
          pending.delete(id);
          lastSettledId = id;
          request.resolve(record);
        } catch (cause) {
          pending.delete(id);
          lastSettledId = id;
          if (cause instanceof Cdr3poError && cause.code === "RUNTIME_TERMINATED") {
            request.reject(cause);
            terminate(terminatedError());
            return;
          }
          if (
            cause instanceof Cdr3poError &&
            (
              cause.code === "ANNOTATION_FAILED" ||
              (
                cause.code === "RESOURCE_LIMIT_EXCEEDED" &&
                cause.details.resource !== "annotation_json_bytes"
              )
            )
          ) {
            request.reject(cause);
            return;
          }
          const error = validationProtocolError(cause);
          request.reject(error);
          terminate(error);
        }
      } else {
        const errorEnvelope = message.error;
        if (errorEnvelope.code === "RESULT_CONTRACT_VIOLATION") {
          const protocolFailure = validationProtocolError(new Cdr3poError({
            code: "RESULT_CONTRACT_VIOLATION",
            operation: "annotation.annotate",
            message: "annotation runtime returned an invalid Annotation Record",
            details: safeContractViolationDetails(errorEnvelope.details)
          }));
          pending.delete(id);
          lastSettledId = id;
          request.reject(protocolFailure);
          terminate(protocolFailure);
          return;
        }
        const error = workerErrorFromEnvelope(errorEnvelope);
        if (error === null || !isWorkerRequestError(error)) {
          const protocolFailure = protocolError("worker returned an invalid error");
          pending.delete(id);
          lastSettledId = id;
          request.reject(protocolFailure);
          terminate(protocolFailure);
          return;
        }
        pending.delete(id);
        lastSettledId = id;
        request.reject(error);
        if (error.code === "WORKER_PROTOCOL_ERROR") terminate(error);
        else if (error.code === "RUNTIME_TERMINATED") terminate(terminatedError());
      }
    } catch {
      terminate(protocolError("worker returned a malformed response"));
    }
  };
  const onError = (event: ErrorEvent): void => {
    event.preventDefault?.();
    terminate(state === "initializing" ? startError() : terminatedError());
  };
  const onMessageError = (): void => {
    terminate(protocolError("worker response could not be deserialized"));
  };

  function detach(): void {
    try {
      worker.removeEventListener("message", onMessage);
    } catch {
      // Best-effort listener cleanup during terminal/disposal transition.
    }
    try {
      worker.removeEventListener("error", onError);
    } catch {
      // Best-effort listener cleanup during terminal/disposal transition.
    }
    try {
      worker.removeEventListener("messageerror", onMessageError);
    } catch {
      // Best-effort listener cleanup during terminal/disposal transition.
    }
  }

  function terminateWorkerBestEffort(): void {
    try {
      worker.terminate();
    } catch {
      // Best-effort worker termination; host cleanup and promise settlement still run.
    }
  }

  function disposeValidatorBestEffort(): void {
    try {
      validator.dispose();
    } catch {
      // Best-effort validator disposal.
    }
  }

  function terminate(error: Cdr3poError, rejectPending = true, terminateWorker = true): void {
    if (state === "terminal" || state === "disposed") return;
    const wasInitializing = state === "initializing";
    if (wasInitializing && remainingStartupTime(startupDeadline) === 0) error = startupTimeoutError();
    state = "terminal";
    terminalFailure = error;
    clearTimeout(startupTimeout);
    try {
      detach();
      if (terminateWorker) terminateWorkerBestEffort();
    } finally {
      disposeValidatorBestEffort();
      if (wasInitializing) rejectStartup(error);
      if (rejectPending) rejectAll(pending, error);
      postedIds.length = 0;
    }
  }

  function checkReadyForAnnotation(): Cdr3poError | null {
    if (state === "disposed") return disposalFailure;
    if (state === "terminal") return terminalFailure ?? terminatedError();
    if (state !== "ready") return startError();
    return null;
  }

  const postInitialize = (message: WorkerInitializeRequest, transfer: Transferable[]): void => {
    try {
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.addEventListener("messageerror", onMessageError);
      const remaining = remainingStartupTime(startupDeadline);
      if (remaining === 0) {
        terminate(startupTimeoutError());
      } else {
        startupTimeout = setTimeout(() => {
          terminate(startupTimeoutError());
        }, remaining);
        worker.postMessage(message, transfer);
      }
    } catch {
      terminate(startError());
    }
  };

  const annotator: WorkerAnnotator = Object.freeze({
    annotate(request: AnnotationRequest | string): Promise<AnnotationRecord> {
      const preError = checkReadyForAnnotation();
      if (preError !== null) return rejected(preError);
      let normalized: Required<AnnotationRequest>;
      try {
        const sequence = annotationRequestSequence(request);
        enforceRawQueryTransportLimit(sequence);
        normalized = normalizeAnnotationRequest(request, sequence);
      } catch (error) {
        return rejected(error instanceof Cdr3poError ? error : protocolError("query validation failed"));
      }
      const postError = checkReadyForAnnotation();
      if (postError !== null) return rejected(postError);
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
        postedIds.push(id);
        try {
          // Keep the pending request private even if a same-realm Worker shim mutates its input.
          worker.postMessage({
            schema: WORKER_PROTOCOL_SCHEMA,
            type: "annotate",
            id,
            request: { sequence: normalized.sequence }
          });
        } catch {
          terminate(protocolError("worker request could not be serialized"));
        }
      });
    },
    dispose(): void {
      if (state === "disposed") return;
      state = "disposed";
      clearTimeout(startupTimeout);
      try {
        detach();
        terminateWorkerBestEffort();
      } finally {
        disposeValidatorBestEffort();
        rejectAll(pending, disposalFailure);
        postedIds.length = 0;
      }
    }
  });

  return { startup, postInitialize, annotator };
}

function snapshotWorkerOptions(options: unknown): {
  readonly reference: WorkerReferenceSource;
  readonly maxPending: number;
  readonly locateAsset: LocateAsset;
} {
  if (typeof options !== "object" || options === null) {
    throw referenceRequiredError();
  }
  let hasReference: boolean;
  let rawReference: unknown;
  try {
    hasReference = "reference" in options;
    rawReference = hasReference ? (options as { readonly reference?: unknown }).reference : undefined;
  } catch {
    throw referenceConfigurationError();
  }
  if (!hasReference) {
    throw referenceRequiredError();
  }
  const reference = snapshotWorkerReference(rawReference);
  let rawMaxPending: unknown;
  try {
    rawMaxPending = (options as { readonly maxPending?: unknown }).maxPending;
  } catch {
    throw new Cdr3poError({
      code: "INITIALIZATION_FAILED",
      operation: "worker.start",
      message: "worker maxPending could not be read",
      details: Object.freeze({ field: "maxPending" })
    });
  }
  const maxPending = validateMaxPending(
    (rawMaxPending === undefined ? DEFAULT_MAX_PENDING : rawMaxPending) as number
  );
  let rawLocateAsset: unknown;
  try {
    rawLocateAsset = (options as { readonly locateAsset?: unknown }).locateAsset;
  } catch {
    throw new Cdr3poError({
      code: "INITIALIZATION_FAILED",
      operation: "runtime.initialize",
      message: "direct annotator asset locator could not be read",
      details: Object.freeze({})
    });
  }
  const locateAsset = (rawLocateAsset === undefined ? defaultLocateAsset : rawLocateAsset) as LocateAsset;
  return { reference, maxPending, locateAsset };
}

function snapshotWorkerReference(reference: unknown): WorkerReferenceSource {
  if (typeof reference !== "object" || reference === null) {
    throw referenceConfigurationError();
  }
  let hasKind: boolean;
  let kind: unknown;
  try {
    hasKind = "kind" in reference;
    kind = hasKind ? (reference as { readonly kind?: unknown }).kind : undefined;
  } catch {
    throw referenceConfigurationError();
  }
  if (!hasKind) {
    throw referenceConfigurationError();
  }
  if (kind === "profile") {
    let profile: unknown;
    try {
      profile = "profile" in reference ? (reference as { readonly profile?: unknown }).profile : undefined;
    } catch {
      throw referenceConfigurationError();
    }
    const descriptor = profileDescriptor(profile as never);
    if (descriptor === undefined) {
      throw profileError("profile", profile);
    }
    return Object.freeze({ kind: "profile", profile: descriptor.id });
  }
  if (kind !== "custom") throw referenceConfigurationError();
  let hasBytes: boolean;
  let rawBytes: unknown;
  try {
    hasBytes = "bytes" in reference;
    rawBytes = hasBytes ? (reference as { readonly bytes?: unknown }).bytes : undefined;
  } catch {
    throw initializationFieldError("reference.bytes", "custom reference bytes could not be read");
  }
  if (!hasBytes || !isBufferSource(rawBytes)) {
    throw initializationFieldError("reference.bytes", "custom reference bytes must be a BufferSource");
  }
  try {
    assertAttachedBufferSource(rawBytes);
  } catch {
    throw initializationFieldError("reference.bytes", "custom reference bytes must be attached");
  }
  let rawEncoding: unknown;
  try {
    rawEncoding =
      "encoding" in reference ? (reference as { readonly encoding?: unknown }).encoding : undefined;
  } catch {
    throw referenceConfigurationError();
  }
  const encoding = rawEncoding !== undefined ? rawEncoding : "fasta";
  if (encoding !== "fasta" && encoding !== "gzip") {
    throw new Cdr3poError({
      code: "REFERENCE_FORMAT_INVALID",
      operation: "reference.load",
      message: "reference encoding is unsupported",
      details: Object.freeze({ field: "encoding", value: safeDetailValue(encoding) })
    });
  }
  const resource =
    encoding === "gzip" ? "compressed_reference_bytes" : "decompressed_reference_bytes";
  const limit =
    encoding === "gzip"
      ? RUNTIME_LIMITS.compressedReferenceBytes
      : RUNTIME_LIMITS.decompressedReferenceBytes;
  const bytes = copyBufferSource(rawBytes, resource, limit, () =>
    initializationFieldError("reference.bytes", "custom reference bytes must be attached")
  );
  return Object.freeze({
    kind: "custom",
    bytes: bytes.buffer,
    encoding
  });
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
    details: Object.freeze({ field, value: safeDetailValue(value) })
  });
}

function validateMaxPending(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_PENDING_LIMIT) {
    throw new Cdr3poError({
      code: "INITIALIZATION_FAILED",
      operation: "worker.start",
      message: "worker maxPending must be a positive safe integer",
      details: Object.freeze({ field: "maxPending", value: safeDetailValue(value) })
    });
  }
  return value;
}

async function resolveAssets(
  reference: WorkerReferenceSource,
  locateAsset: LocateAsset,
  signal: AbortSignal,
  deadline: number
): Promise<readonly ResolvedAssetLocation[]> {
  const assets: AssetId[] = ["wasm"];
  if (reference.kind === "profile") {
    const descriptor = profileDescriptor(reference.profile);
    if (descriptor !== undefined) assets.push(descriptor.referencePack.id);
  }
  const resolved: ResolvedAssetLocation[] = [];
  for (const asset of assets) {
    if (signal.aborted) return Object.freeze([]);
    if (remainingStartupTime(deadline) === 0) throw startupTimeoutError();
    const url = await resolveAssetLocation(locateAsset, asset);
    if (signal.aborted) return Object.freeze([]);
    resolved.push(Object.freeze({ asset, href: url.href }));
  }
  return Object.freeze(resolved);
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

function startupTimeoutError(): Cdr3poError {
  return startError("worker annotator initialization timed out");
}

function withinStartupDeadline<T>(
  start: (signal: AbortSignal) => Promise<T>,
  deadline: number,
  disposeLateValue?: (value: T) => void
): Promise<T> {
  const remaining = remainingStartupTime(deadline);
  if (remaining === 0) return Promise.reject(startupTimeoutError());
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      // A rejection can reach the microtask queue before an already-due timer runs.
      const expired = remainingStartupTime(deadline) === 0;
      controller.abort();
      reject(expired ? startupTimeoutError() : error);
    };
    const timeout = setTimeout(() => fail(startupTimeoutError()), remaining);
    let promise: Promise<T>;
    try {
      promise = start(controller.signal);
    } catch (error) {
      fail(error);
      return;
    }
    promise.then(
      (value) => {
        if (settled) {
          try {
            disposeLateValue?.(value);
          } catch {
            // Best-effort late cleanup after startup timeout.
          }
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      },
      fail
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

function snapshotHostResponse(value: unknown): WorkerHostResponse | null {
  try {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      return null;
    }
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some((key) => typeof key !== "string")) return null;
    const raw = Object.create(null) as Record<string, unknown>;
    for (const key of ownKeys as string[]) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
        return null;
      }
      raw[key] = descriptor.value;
    }
    const keys = [...(ownKeys as string[])].sort();
    if (raw.schema !== WORKER_PROTOCOL_SCHEMA) return null;
    if (raw.type === "initialized") {
      if (!sameSortedKeys(keys, ["schema", "type", "validation"])) return null;
      return {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "initialized",
        validation: raw.validation as RuntimeValidationContract
      };
    }
    if (raw.type === "terminated") {
      if (!sameSortedKeys(keys, ["error", "schema", "type"])) return null;
      const error = snapshotErrorEnvelope(raw.error);
      if (error === null) return null;
      return {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "terminated",
        error
      };
    }
    if (raw.type === "result") {
      if (!sameSortedKeys(keys, ["binding", "id", "record", "schema", "type"])) return null;
      const id = raw.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
      return {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "result",
        id,
        record: raw.record as AnnotationRecord,
        binding: raw.binding as ResultBinding
      };
    }
    if (raw.type === "error") {
      if (!sameSortedKeys(keys, ["error", "id", "schema", "type"])) return null;
      const id = raw.id;
      if (id !== null && (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) {
        return null;
      }
      const error = snapshotErrorEnvelope(raw.error);
      if (error === null) return null;
      return {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "error",
        id,
        error
      };
    }
    return null;
  } catch {
    return null;
  }
}

function sameSortedKeys(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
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
    error.code === "REFERENCE_DECOMPRESSION_FAILED" ||
    error.code === "REFERENCE_INTEGRITY_MISMATCH" ||
    error.code === "REFERENCE_FORMAT_INVALID" ||
    error.code === "REFERENCE_MANIFEST_INVALID" ||
    error.code === "REFERENCE_PROFILE_MISMATCH" ||
    error.code === "PROFILE_UNSUPPORTED" ||
    error.code === "CONTEXT_BUILD_FAILED" ||
    (
      error.code === "RESOURCE_LIMIT_EXCEEDED" &&
      (error.operation === "reference.load" || error.operation === "runtime.lifecycle")
    );
}

function isWorkerRequestError(error: Cdr3poError): boolean {
  return error.code === "WORKER_PROTOCOL_ERROR" ||
    error.code === "RUNTIME_TERMINATED" ||
    error.code === "QUERY_REQUIRED" ||
    error.code === "QUERY_INVALID" ||
    error.code === "ANNOTATION_FAILED" ||
    (
      error.code === "RESOURCE_LIMIT_EXCEEDED" &&
      error.operation === "annotation.annotate"
    );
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
