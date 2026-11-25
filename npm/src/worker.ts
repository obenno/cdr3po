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
import { profileDescriptor } from "./metadata.js";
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
  const onClose = (): void => {
    terminate(state === "initializing" ? startError() : terminatedError(), true, false);
  };
  worker.addEventListener("message", onMessage);
  worker.addEventListener("error", onError);
  worker.addEventListener("messageerror", onMessageError);
  worker.addEventListener("close", onClose);

  function detach(): void {
    worker.removeEventListener("message", onMessage);
    worker.removeEventListener("error", onError);
    worker.removeEventListener("messageerror", onMessageError);
    worker.removeEventListener("close", onClose);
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
    }
  });
}

function validateOptions(options: CreateWorkerAnnotatorOptions): void {
  if (typeof options !== "object" || options === null || !("reference" in options)) throw startError();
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
  const bytes = copyBufferSource(reference.bytes);
  return Object.freeze({
    kind: "custom",
    bytes: bytes.buffer,
    encoding: reference.encoding ?? "fasta"
  });
}

function copyBufferSource(source: BufferSource): Uint8Array<ArrayBuffer> {
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
  const copy = new Uint8Array(source.byteLength);
  copy.set(new Uint8Array(source.buffer, source.byteOffset, source.byteLength));
  return copy;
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
  if (value.type === "result") return value.id !== null && "record" in value && isAnnotationRecord(value.record);
  return value.type === "error" && "error" in value && isCdr3poErrorEnvelope(value.error);
}

function isAnnotationRecord(value: unknown): value is AnnotationRecord {
  return (
    isRecord(value) &&
    value.schema === "cdr3po.annotation/2" &&
    isAnnotationResult(value.result) &&
    isAnnotationProvenance(value.provenance)
  );
}

function isAnnotationResult(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.engine !== "trust4-port" || !isNonnegativeSafeInteger(value.queryLength)) return false;
  if (value.revComp !== "T" && value.revComp !== "F" && value.revComp !== "") return false;
  for (const field of ["vCall", "dCall", "jCall", "cCall"] as const) {
    if (value[field] !== null && !isGeneCall(value[field])) return false;
  }
  return (
    (value.junction === null || isJunction(value.junction)) &&
    isAirrFields(value.airr) &&
    Array.isArray(value.warnings) &&
    value.warnings.every((warning) => typeof warning === "string")
  );
}

function isGeneCall(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    isPositiveSafeInteger(value.queryStart) &&
    isPositiveSafeInteger(value.queryEnd) &&
    isPositiveSafeInteger(value.referenceStart) &&
    isPositiveSafeInteger(value.referenceEnd)
  );
}

function isJunction(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.sequence === "string" &&
    typeof value.aminoAcids === "string" &&
    (typeof value.productive === "boolean" || value.productive === null) &&
    (value.queryStart === null || isPositiveSafeInteger(value.queryStart)) &&
    (value.queryEnd === null || isPositiveSafeInteger(value.queryEnd))
  );
}

function isAirrFields(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return [
    "sequence",
    "vCigar",
    "dCigar",
    "jCigar",
    "cCigar",
    "sequenceAlignment",
    "germlineAlignment",
    "cdr1",
    "cdr2",
    "vIdentity",
    "jIdentity",
    "completeVdj"
  ].every((field) => typeof value[field] === "string");
}

function isAnnotationProvenance(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.schema === "cdr3po.annotation-provenance/1" &&
    typeof value.cdr3poVersion === "string" &&
    isAlgorithmProvenance(value.algorithm) &&
    typeof value.queryPreparationPolicy === "string" &&
    typeof value.runtimeLimitPolicy === "string" &&
    (value.compatibilityProfile === null || isCompatibilityProfileProvenance(value.compatibilityProfile)) &&
    isReferenceProvenance(value.reference) &&
    (value.trust4Baseline === null || isTrust4BaselineProvenance(value.trust4Baseline)) &&
    isQualificationProvenance(value.qualification)
  );
}

function isAlgorithmProvenance(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.sourceBaselineVersion === "string" &&
    typeof value.sourceBaselineCommit === "string"
  );
}

function isCompatibilityProfileProvenance(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.id === "human-bcr" || value.id === "mouse-bcr") &&
    isNonnegativeSafeInteger(value.revision)
  );
}

function isReferenceProvenance(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.kind === "pack" || value.kind === "custom") &&
    (value.packId === null || value.packId === "human-bcr@1" || value.packId === "mouse-bcr@1") &&
    typeof value.rawSha256 === "string"
  );
}

function isTrust4BaselineProvenance(value: unknown): boolean {
  return isRecord(value) && typeof value.version === "string" && typeof value.commit === "string";
}

function isQualificationProvenance(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.status === "qualified" || value.status === "unqualified") &&
    (value.evidenceId === null || typeof value.evidenceId === "string") &&
    (value.reason === null || typeof value.reason === "string")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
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

function terminatedError(): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_TERMINATED",
    operation: "worker.lifecycle",
    message: "worker annotator terminated unexpectedly",
    details: Object.freeze({})
  });
}
