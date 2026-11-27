import { Cdr3poError } from "./errors.js";
import { RUNTIME_LIMITS } from "./metadata.js";

export function enforceRawQueryTransportLimit(sequence: string): void {
  const actual = utf8ByteLength(sequence);
  if (actual <= RUNTIME_LIMITS.queryTransportBytes) return;

  throw new Cdr3poError({
    code: "RESOURCE_LIMIT_EXCEEDED",
    operation: "annotation.annotate",
    message: "runtime resource limit exceeded",
    details: Object.freeze({
      policy: "runtime-limits/1",
      resource: "query_transport_bytes",
      actual,
      limit: RUNTIME_LIMITS.queryTransportBytes
    })
  });
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || codePoint <= 0x7f) bytes += 1;
    else if (codePoint <= 0x7ff) bytes += 2;
    else if (codePoint <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}
