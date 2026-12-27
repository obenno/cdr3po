import type { AnnotationRequest } from "./contracts.js";
import { Cdr3poError, safeDetailValue } from "./errors.js";

export function normalizeAnnotationRequest(
  request: AnnotationRequest | string,
  sequence: string
): Required<AnnotationRequest> {
  if (typeof request === "string") {
    return { sequence };
  }
  if (typeof request !== "object" || request === null) throw invalidSequence();
  return { sequence };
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
