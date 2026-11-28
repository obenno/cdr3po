import type { AnnotationRecord, AnnotationRequest } from "./contracts.js";
import type { AssetId } from "./assets.js";
import type { DirectReferenceSource, ReferenceEncoding } from "./direct.js";
import type { Cdr3poErrorEnvelope } from "./errors.js";
import type { ResultBinding, RuntimeValidationContract } from "./record-validation.js";

export const WORKER_PROTOCOL_SCHEMA = "cdr3po.worker/1" as const;

export interface ResolvedAssetLocation {
  readonly asset: AssetId;
  readonly href: string;
}

export type WorkerReferenceSource =
  | {
      readonly kind: "custom";
      readonly bytes: ArrayBuffer;
      readonly encoding: ReferenceEncoding;
    }
  | Extract<DirectReferenceSource, { readonly kind: "profile" }>;

export interface WorkerInitializeRequest {
  readonly schema: typeof WORKER_PROTOCOL_SCHEMA;
  readonly type: "initialize";
  readonly reference: WorkerReferenceSource;
  readonly assets: readonly ResolvedAssetLocation[];
}

export interface WorkerAnnotateRequest {
  readonly schema: typeof WORKER_PROTOCOL_SCHEMA;
  readonly type: "annotate";
  readonly id: number;
  readonly request: Required<AnnotationRequest>;
}

export interface WorkerInitializedResponse {
  readonly schema: typeof WORKER_PROTOCOL_SCHEMA;
  readonly type: "initialized";
  readonly validation: RuntimeValidationContract;
}

export interface WorkerResultResponse {
  readonly schema: typeof WORKER_PROTOCOL_SCHEMA;
  readonly type: "result";
  readonly id: number;
  readonly record: AnnotationRecord;
  readonly binding: ResultBinding;
}

export interface WorkerErrorResponse {
  readonly schema: typeof WORKER_PROTOCOL_SCHEMA;
  readonly type: "error";
  readonly id: number | null;
  readonly error: Cdr3poErrorEnvelope;
}

export interface WorkerTerminatedResponse {
  readonly schema: typeof WORKER_PROTOCOL_SCHEMA;
  readonly type: "terminated";
  readonly error: Cdr3poErrorEnvelope;
}

export type WorkerClientRequest = WorkerInitializeRequest | WorkerAnnotateRequest;
export type WorkerHostResponse =
  | WorkerInitializedResponse
  | WorkerResultResponse
  | WorkerErrorResponse
  | WorkerTerminatedResponse;
