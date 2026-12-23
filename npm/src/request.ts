import type { AnnotationRequest, Organism, QueryScopeEvidence, ReceptorLocus } from "./contracts.js";
import { Cdr3poError, safeDetailValue } from "./errors.js";

const ORGANISM_CODES: Readonly<Record<Organism, number>> = { human: 1, mouse: 2 };
const LOCUS_CODES: Readonly<Record<ReceptorLocus, number>> = {
  IGH: 1, IGK: 2, IGL: 3, TRA: 4, TRB: 5, TRD: 6, TRG: 7
};

export function encodeScope(scope: QueryScopeEvidence): { readonly organism: number; readonly locus: number } {
  if (scope.kind === "unspecified") {
    return { organism: 0, locus: 0 };
  }
  const organism = Object.hasOwn(scope, "organism") ? scope.organism : undefined;
  const locus = Object.hasOwn(scope, "locus") ? scope.locus : undefined;
  return {
    organism: organism === undefined ? 0 : ORGANISM_CODES[organism],
    locus: locus === undefined ? 0 : LOCUS_CODES[locus]
  };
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

export function isOrganismValue(value: unknown): value is Organism {
  return value === "human" || value === "mouse";
}

export function isReceptorLocusValue(value: unknown): value is ReceptorLocus {
  return value === "IGH" ||
    value === "IGK" ||
    value === "IGL" ||
    value === "TRA" ||
    value === "TRB" ||
    value === "TRD" ||
    value === "TRG";
}

export function knownScopeFromParts(
  organism: Organism | undefined,
  locus: ReceptorLocus | undefined
): Exclude<QueryScopeEvidence, { readonly kind: "unspecified" }> | null {
  if (organism !== undefined && locus !== undefined) {
    return { kind: "known", organism, locus };
  }
  if (organism !== undefined) {
    return { kind: "known", organism };
  }
  if (locus !== undefined) {
    return { kind: "known", locus };
  }
  return null;
}

function readScopeField(scope: object, key: "kind" | "organism" | "locus"): unknown {
  if (!(key in scope)) return undefined;
  // A class may supply evidence through its prototype, but Object.prototype never does.
  if (Object.hasOwn(Object.prototype, key)) {
    const seen = new Set<object>();
    let owner: object | null = scope;
    while (owner !== null && owner !== Object.prototype && !Object.hasOwn(owner, key)) {
      if (seen.has(owner)) throw new TypeError();
      seen.add(owner);
      owner = Object.getPrototypeOf(owner);
    }
    if (owner === null || owner === Object.prototype) return undefined;
  }
  return Reflect.get(scope, key);
}

function isScopeObject(value: unknown): value is object {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false; // Array.isArray throws on a revoked proxy.
  }
}

function normalizeScope(scope: unknown): Required<AnnotationRequest>["scope"] {
  if (scope === undefined) return { kind: "unspecified" };
  if (!isScopeObject(scope)) {
    throw invalidRequest("scope", "annotation request scope is invalid");
  }

  let kind: unknown;
  let organism: unknown;
  let locus: unknown;
  try {
    kind = readScopeField(scope, "kind");
    if (kind === "known" || kind === "unspecified") {
      organism = readScopeField(scope, "organism");
      locus = readScopeField(scope, "locus");
    }
  } catch {
    throw invalidRequest("scope", "annotation request scope could not be read");
  }

  if (kind === "unspecified") {
    if (organism !== undefined || locus !== undefined) {
      throw invalidRequest("scope", "unspecified query scope must not include organism or locus");
    }
    return { kind: "unspecified" };
  }
  if (kind !== "known") {
    throw invalidRequest("scope.kind", "query scope kind is unsupported", kind);
  }
  if (organism !== undefined && !isOrganismValue(organism)) {
    throw invalidRequest("scope.organism", "query scope organism is unsupported", organism);
  }
  if (locus !== undefined && !isReceptorLocusValue(locus)) {
    throw invalidRequest("scope.locus", "query scope locus is unsupported", locus);
  }
  const normalized = knownScopeFromParts(organism, locus);
  if (normalized !== null) return normalized;
  throw invalidRequest("scope", "query scope requires an organism or receptor locus");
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
