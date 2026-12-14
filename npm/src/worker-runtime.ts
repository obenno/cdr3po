import type { AssetId, LocateAsset } from "./contracts.js";
import { createDirectAnnotator, type DirectAnnotator } from "./direct.js";
import {
  enableInternalResultBindings,
  internalRuntimeValidation,
  takeInternalResultBinding
} from "./direct-internal.js";
import {
  Cdr3poError,
  isCdr3poError,
  safeContractViolationDetails
} from "./errors.js";
import {
  WORKER_PROTOCOL_SCHEMA,
  type ResolvedAssetLocation,
  type WorkerAnnotateRequest,
  type WorkerClientRequest,
  type WorkerErrorResponse,
  type WorkerHostResponse,
  type WorkerInitializeRequest
} from "./worker-protocol.js";

interface WorkerScope {
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  addEventListener(type: "messageerror", listener: (event: MessageEvent<unknown>) => void): void;
  postMessage(message: WorkerHostResponse): void;
  close(): void;
}

const scope = globalThis as unknown as WorkerScope;
let annotator: DirectAnnotator | null = null;
let initializing = false;
let initialized = false;
let terminal = false;
let queue: Promise<void> = Promise.resolve();

scope.addEventListener("message", (event: MessageEvent<unknown>) => {
  try {
    const message = snapshotClientRequest(event.data);
    if (message === null) {
      failTerminal(protocolError("worker received a malformed request"), null);
      return;
    }
    if (message.type === "initialize") {
      void initialize(message);
      return;
    }
    enqueueAnnotation(message);
  } catch {
    failTerminal(protocolError("worker received a malformed request"), null);
  }
});

scope.addEventListener("messageerror", () => {
  if (!initialized) {
    failTerminal(protocolError("worker request could not be deserialized"), null);
    return;
  }
  failTerminal(terminatedError(), null, true, "terminated");
});

async function initialize(message: WorkerInitializeRequest): Promise<void> {
  if (terminal) return;
  if (initializing || initialized || annotator !== null) {
    failTerminal(protocolError("worker received duplicate initialization"), null);
    return;
  }
  initializing = true;
  try {
    const locations = resolvedLocations(message.assets);
    const created = await createDirectAnnotator({
      reference: message.reference,
      locateAsset: fixedLocateAsset(locations)
    });
    if (terminal) {
      created.dispose();
      return;
    }
    enableInternalResultBindings(created);
    annotator = created;
    initialized = true;
    post({
      schema: WORKER_PROTOCOL_SCHEMA,
      type: "initialized",
      validation: internalRuntimeValidation(created)
    });
  } catch (error) {
    if (terminal) return;
    failTerminal(toCdr3poError(error, startError()), null);
  } finally {
    initializing = false;
  }
}

function enqueueAnnotation(message: WorkerAnnotateRequest): void {
  if (terminal) return;
  if (!initialized || annotator === null) {
    failTerminal(protocolError("worker received annotation before initialization"), message.id);
    return;
  }
  queue = queue.then(() => executeAnnotation(message)).catch(() => {
    failTerminal(terminatedError(), null, true, "terminated");
  });
}

async function executeAnnotation(message: WorkerAnnotateRequest): Promise<void> {
  if (terminal || annotator === null) return;
  try {
    const record = annotator.annotate(message.request);
    const binding = takeInternalResultBinding(annotator);
    post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });
  } catch (error) {
    const converted = toCdr3poError(error, terminatedError());
    if (converted.code === "RESULT_CONTRACT_VIOLATION") {
      failTerminal(contractProtocolError(converted), message.id);
      return;
    }
    if (!isCdr3poError(error)) {
      failTerminal(terminatedError(), null, true, "terminated");
      return;
    }
    post({
      schema: WORKER_PROTOCOL_SCHEMA,
      type: "error",
      id: message.id,
      error: converted.toJSON()
    });
    if (isTerminalDirectError(converted)) {
      failTerminal(terminatedError(), null, true, "terminated");
    }
  }
}

function failTerminal(
  error: Cdr3poError,
  id: number | null,
  send = true,
  responseType: "error" | "terminated" = "error"
): void {
  if (terminal) return;
  terminal = true;
  initializing = false;
  try {
    annotator?.dispose();
  } catch {
    // Best-effort annotator disposal before closing worker scope.
  }
  annotator = null;
  try {
    if (send) {
      if (responseType === "terminated") {
        post({ schema: WORKER_PROTOCOL_SCHEMA, type: "terminated", error: error.toJSON() });
      } else {
        const response: WorkerErrorResponse = {
          schema: WORKER_PROTOCOL_SCHEMA,
          type: "error",
          id,
          error: error.toJSON()
        };
        post(response);
      }
    }
  } catch {
    // A silent close strands the host queue. Surface a worker error outside the
    // promise chain so the host rejects pending work and terminates this worker.
    queueMicrotask(() => { throw new Error("worker failed to deliver its final response"); });
    return;
  }
  scope.close();
}

function post(message: WorkerHostResponse): void {
  scope.postMessage(message);
}

function fixedLocateAsset(locations: ReadonlyMap<AssetId, URL>): LocateAsset {
  return (asset) => {
    const location = locations.get(asset);
    if (location === undefined) throw protocolError("worker was not given a resolved asset location");
    return location;
  };
}

function resolvedLocations(values: readonly ResolvedAssetLocation[]): ReadonlyMap<AssetId, URL> {
  const locations = new Map<AssetId, URL>();
  for (let index = 0; index < values.length; index += 1) {
    const entry = snapshotResolvedAssetLocation(values[index]);
    if (entry === null || locations.has(entry.asset)) {
      throw protocolError("worker asset locations are invalid");
    }
    let parsed: URL;
    try {
      parsed = new URL(entry.href);
    } catch {
      throw protocolError("worker asset locations are invalid");
    }
    locations.set(entry.asset, parsed);
  }
  return locations;
}

function snapshotResolvedAssets(value: unknown): readonly ResolvedAssetLocation[] | null {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return null;
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0
  ) {
    return null;
  }
  const length = lengthDescriptor.value;
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== length + 1) return null;
  const assets: ResolvedAssetLocation[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      return null;
    }
    const entry = snapshotResolvedAssetLocation(descriptor.value);
    if (entry === null) return null;
    assets.push(entry);
  }
  return Object.freeze(assets);
}

function snapshotResolvedAssetLocation(value: unknown): ResolvedAssetLocation | null {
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
  const keys = [...(ownKeys as string[])].sort();
  if (!sameSortedKeys(keys, ["asset", "href"])) return null;
  const assetDescriptor = Object.getOwnPropertyDescriptor(value, "asset");
  const hrefDescriptor = Object.getOwnPropertyDescriptor(value, "href");
  if (
    assetDescriptor === undefined ||
    !("value" in assetDescriptor) ||
    assetDescriptor.enumerable !== true ||
    hrefDescriptor === undefined ||
    !("value" in hrefDescriptor) ||
    hrefDescriptor.enumerable !== true
  ) {
    return null;
  }
  if (!isAssetId(assetDescriptor.value) || typeof hrefDescriptor.value !== "string") {
    return null;
  }
  return Object.freeze({
    asset: assetDescriptor.value,
    href: hrefDescriptor.value
  });
}

function snapshotClientRequest(value: unknown): WorkerClientRequest | null {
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
    if (raw.type === "initialize") {
      if (!sameSortedKeys(keys, ["assets", "reference", "schema", "type"])) return null;
      const assets = snapshotResolvedAssets(raw.assets);
      if (assets === null) return null;
      return {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "initialize",
        reference: raw.reference as WorkerInitializeRequest["reference"],
        assets
      };
    }
    if (raw.type === "annotate") {
      if (!sameSortedKeys(keys, ["id", "request", "schema", "type"])) return null;
      const id = raw.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
      return {
        schema: WORKER_PROTOCOL_SCHEMA,
        type: "annotate",
        id,
        request: raw.request as WorkerAnnotateRequest["request"]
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

function isTerminalDirectError(error: Cdr3poError): boolean {
  return error.code === "RUNTIME_TERMINATED" ||
    error.code === "RESULT_CONTRACT_VIOLATION" ||
    error.code === "ASSET_LOAD_FAILED" ||
    error.code === "INITIALIZATION_FAILED" ||
    error.code === "ANNOTATOR_DISPOSED" ||
    error.code === "WORKER_CAPACITY_EXCEEDED" ||
    error.code === "WORKER_START_FAILED" ||
    error.code === "WORKER_PROTOCOL_ERROR" ||
    error.code === "WORKER_TERMINATED";
}

function isAssetId(value: unknown): value is AssetId {
  return value === "wasm" || value === "human-bcr@1" || value === "mouse-bcr@1";
}

function toCdr3poError(error: unknown, fallback: Cdr3poError): Cdr3poError {
  return isCdr3poError(error) ? error : fallback;
}

function startError(): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_START_FAILED",
    operation: "worker.start",
    message: "worker annotator could not be initialized",
    details: Object.freeze({})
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

function contractProtocolError(error: Cdr3poError): Cdr3poError {
  const details = safeContractDetails(error.details);
  return new Cdr3poError({
    code: "WORKER_PROTOCOL_ERROR",
    operation: "worker.protocol",
    message: "worker returned an invalid Annotation Record",
    details
  });
}

function safeContractDetails(details: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return safeContractViolationDetails(details);
}

function terminatedError(): Cdr3poError {
  return new Cdr3poError({
    code: "WORKER_TERMINATED",
    operation: "worker.lifecycle",
    message: "worker annotator terminated unexpectedly",
    details: Object.freeze({})
  });
}
