import type { AnnotationRequest, Organism, QueryScopeEvidence, ReceptorLocus } from "./contracts.js";
import { Cdr3poError } from "./errors.js";

const ORGANISM_CODES: Readonly<Record<Organism, number>> = { human: 1, mouse: 2 };
const LOCUS_CODES: Readonly<Record<ReceptorLocus, number>> = {
  IGH: 1, IGK: 2, IGL: 3, TRA: 4, TRB: 5, TRD: 6, TRG: 7
};

export function encodeScope(scope: QueryScopeEvidence): { readonly organism: number; readonly locus: number } {
  return scope.kind === "unspecified"
    ? { organism: 0, locus: 0 }
    : { organism: ORGANISM_CODES[scope.organism], locus: LOCUS_CODES[scope.locus] };
}

export function normalizeAnnotationRequest(
  request: AnnotationRequest | string,
  sequence: string
): Required<AnnotationRequest> {
  if (typeof request === "string") {
    return { sequence, scope: { kind: "unspecified" } };
  }
  if (typeof request !== "object" || request === null) throw invalidSequence();

  let scope: unknown;
  try {
    scope = request.scope;
  } catch {
    throw invalidRequest("scope", "annotation request scope could not be read");
  }
  return { sequence, scope: normalizeScope(scope) };
}

export function annotationRequestSequence(request: AnnotationRequest | string): string {
  if (typeof request === "string") return request;
  if (typeof request !== "object" || request === null) throw invalidSequence();

  let sequence: unknown;
  try {
    sequence = request.sequence;
  } catch {
    throw invalidRequest("sequence", "annotation request sequence could not be read");
  }
  if (typeof sequence !== "string") throw invalidSequence();
  return sequence;
}

function normalizeScope(scope: unknown): Required<AnnotationRequest>["scope"] {
  if (scope === undefined) return { kind: "unspecified" };
  if (typeof scope !== "object" || scope === null) {
    throw invalidRequest("scope", "annotation request scope is invalid");
  }

  let kind: unknown;
  let organism: unknown;
  let locus: unknown;
  try {
    kind = "kind" in scope ? scope.kind : undefined;
    if (kind === "known") {
      organism = "organism" in scope ? scope.organism : undefined;
      locus = "locus" in scope ? scope.locus : undefined;
    }
  } catch {
    throw invalidRequest("scope", "annotation request scope could not be read");
  }

  if (kind === "unspecified") return { kind: "unspecified" };
  if (kind !== "known") {
    throw invalidRequest("scope.kind", "query scope kind is unsupported", kind);
  }
  if (organism !== "human" && organism !== "mouse") {
    throw invalidRequest("scope.organism", "query scope organism is unsupported", organism);
  }
  if (
    locus !== "IGH" &&
    locus !== "IGK" &&
    locus !== "IGL" &&
    locus !== "TRA" &&
    locus !== "TRB" &&
    locus !== "TRD" &&
    locus !== "TRG"
  ) {
    throw invalidRequest("scope.locus", "query scope locus is unsupported", locus);
  }
  return { kind: "known", organism, locus };
}

function invalidSequence(): Cdr3poError {
  return invalidRequest("sequence", "annotation request must contain a string sequence");
}

function invalidRequest(field: string, message: string, value?: unknown): Cdr3poError {
  const details = value === undefined
    ? { field }
    : { field, value: safeDetailValue(value) };
  return new Cdr3poError({
    code: "QUERY_INVALID",
    operation: "annotation.annotate",
    message,
    details: Object.freeze(details)
  });
}

function safeDetailValue(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  return typeof value;
}
