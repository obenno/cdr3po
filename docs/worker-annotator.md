# Worker Annotator

`@obenno/cdr3po/worker` is the browser module-worker adapter for asynchronous
Singleton Annotation. It owns exactly one Direct Annotator inside one worker,
so reference loading, query preparation, Annotation Records, provenance, and
typed failures still come from the shared Rust/WASM Annotation Runtime.

This package is for research use only and is not validated for clinical
diagnosis or treatment.

## Create, annotate, and dispose

```js
import { Cdr3poError } from "@obenno/cdr3po";
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";

const referenceBytes = await fetch("/authorized-reference.fa").then((response) => {
  if (!response.ok) throw new Error("reference fetch failed");
  return response.arrayBuffer();
});

const annotator = await createWorkerAnnotator({
  reference: { kind: "custom", bytes: referenceBytes, encoding: "fasta" },
  maxPending: 64,
  locateAsset(asset) {
    if (asset === "wasm") return new URL("/assets/cdr3po.wasm", location.href);
    return new URL(`/assets/${asset}.fa.gz`, location.href);
  },
});

try {
  const record = await annotator.annotate({
    sequence: "ATGC...",
    scope: { kind: "unspecified" },
  });
  console.log(record.result, record.provenance);
} catch (error) {
  if (error instanceof Cdr3poError) console.error(error.code, error.details);
  else throw error;
} finally {
  annotator.dispose();
}
```

Creation and every `annotate()` call are asynchronous. Accepted requests execute
strictly FIFO and return complete `cdr3po.annotation/2` records equivalent to
the Direct Annotator. Custom-reference provenance remains unqualified with
reason `CUSTOM_REFERENCE`.

## Capacity and lifecycle

- `maxPending` defaults to 64 and may be a positive safe integer no greater than
  65,536.
- Pending means accepted work that has not settled, including the request
  currently executing in the worker.
- Once pending reaches the bound, another call rejects immediately with
  `WORKER_CAPACITY_EXCEEDED`; it is not sent to or queued inside the worker.
- `dispose()` is synchronous and idempotent. It immediately terminates the
  worker and rejects every accepted-unsettled request with the same
  `ANNOTATOR_DISPOSED` envelope.
- Future annotation calls reject deterministically with `ANNOTATOR_DISPOSED`.
- Startup, malformed protocol, duplicate/unknown/out-of-order response, worker
  error, and terminal runtime failures settle all affected promises. A failed
  worker is never recovered or reused; create a new annotator explicitly.

Always dispose during host teardown. Worker termination is immediate, so
accepted work is not allowed to finish after disposal.

## Asset resolution and browser requirements

`locateAsset(asset: "wasm" | ReferencePackId)` is the sole public relocation
seam. The client resolves each required location exactly once before worker
startup. The worker receives those fixed absolute locations and passes them to
the Direct Annotator; it does not call host policy or create a second resolution
path.

Default assets are package-relative. A browser build or static host must:

1. preserve or bundle the emitted ESM worker module graph;
2. serve `cdr3po.wasm` and any authorized Reference Pack assets from reachable
   same-origin or CORS-enabled URLs;
3. allow module workers, ESM imports, and asset fetches under its CSP; and
4. retain the generated worker and Direct support modules in the package output.

`file:` locations are useful for local Bun execution. Browser consumers should
serve assets over HTTP(S). Bun 1.4 can execute this worker surface when its
`Worker` implementation is available. Node.js does not expose a browser-global
`Worker`; ordinary Node consumers should use Direct or provide a compatible
browser-worker host.

## Errors and limitations

Worker transport reconstructs the same serializable `Cdr3poError` envelope and
preserves Direct `code`, `operation`, `message`, and safe structured `details`.
Additional transport codes are `WORKER_START_FAILED`, `WORKER_PROTOCOL_ERROR`,
`WORKER_TERMINATED`, and `WORKER_CAPACITY_EXCEEDED`.

The current tracer includes no exact historical `human-bcr@1` or `mouse-bcr@1`
sidecars. Use only authorized references. Local package construction and tests
do not clear the Publication Gate or establish TRUST4 Oracle Parity,
Distribution Qualification, clinical validation, or authorization to upload or
redistribute exact reference bytes.
