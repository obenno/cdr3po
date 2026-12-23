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

The controlled package candidate also supports built-in `human-bcr` and
`mouse-bcr` profiles. The Worker host resolves both `wasm` and the selected
Reference Pack location exactly once through the caller's `locateAsset`. The
worker-owned runtime constructs the sole retained annotation context. A
validation-only host WASM instance independently verifies the same fixed bytes
and emits identity/semantic attestations without retaining another annotation
runtime. The worker returns the same profile provenance as Direct
(v1.3.0 revision 5 currently reports `PROFILE_NOT_QUALIFIED` until fresh
qualification completes; once qualified, forward pure-ACGT queries qualify with
unspecified, partial, or paired scope, `SCOPE_UNVERIFIED` is retired, and
reverse results or ambiguous inputs without a forward human `IGH` result report
`OUTSIDE_QUALIFIED_SCOPE` with no evidence ID). Any supplied `organism` and/or
`locus` outside the selected profile still rejects with `PROFILE_SCOPE_MISMATCH`.
For custom references, the host validator obtains the Rust-decoded raw-reference
digest through a separate validation-only binding export before accepting the
runtime identity contract.

## Capacity and lifecycle

- `maxPending` defaults to 64 and may be a positive safe integer no greater than
  65,536.
- Pending means accepted work that has not settled, including the request
  currently executing in the worker.
- Once pending reaches the bound, another call rejects immediately with
  `WORKER_CAPACITY_EXCEEDED`; it is not sent to or queued inside the worker.
- Before capacity admission or `postMessage`, the host computes the complete raw
  UTF-8 query length and rejects values above 32,768 bytes. It then asks the same
  Rust/WASM core in a host-side validator instance to attest the prepared-query
  length and raw/prepared digests. A request rejected by that Rust attestation
  is never posted. Prepared-query whitespace removal and the 8,192-byte
  biological ceiling remain exclusively Rust-owned.
- That runtime applies `iupac-query-preparation/1`: exact ECMAScript whitespace
  is removed, `ACGTRYSWKMBDHVN` is uppercased/preserved, and each unsupported
  non-whitespace scalar maps to one `N`. The worker does not implement or infer
  ambiguity semantics.
- The host posts only the normalized `{ sequence, scope }` request projection,
  including only validated primitive scope discriminant fields; undeclared or
  invalid caller properties cannot cross the Worker boundary.
- The host retains the prepared-query attestation and normalized request by
  Worker ID, then applies the same deep Annotation Record validator and Rust
  semantic revalidation as Direct before resolving it. Rust revalidation
  receives the worker runtime's exact initialization contract and result scope,
  so custom-reference digests, profile/reference/baseline identity, and the
  runtime qualification contract (`cdr3po.runtime-validation/3`) cannot be
  inferred from or substituted by the returned record. Startup also compares
  independently initialized
  package, algorithm, policy, profile, reference, and TRUST4-baseline identity;
  qualification remains the Worker runtime's Rust-authored value. A malformed,
  inconsistent, or incorrectly correlated result rejects its triggering call
  with `WORKER_PROTOCOL_ERROR`, rejects remaining accepted work, terminates the
  worker and host validator, and makes future calls fail with the same terminal
  error object. Safe diagnostics retain only `{ path, category }` when the
  validator supplied them.
- `dispose()` is synchronous and idempotent. It immediately terminates the
  worker and rejects every accepted-unsettled request with the same
  `ANNOTATOR_DISPOSED` envelope.
- Future annotation calls reject deterministically with `ANNOTATOR_DISPOSED`.
- Worker initialization has one 30-second startup deadline beginning before
  asset resolution. If asset resolution, host-validator initialization, module
  startup, or Direct initialization inside the worker does not complete in that
  interval, creation rejects with `WORKER_START_FAILED`; any created worker and
  host validator are terminated.
- Startup, malformed protocol, duplicate/unknown/out-of-order response, worker
  error, and terminal runtime failures settle all affected promises. A failed
  worker is never recovered or reused; create a new annotator explicitly.
- Browsers report uncaught worker failures through the standard `error` event;
  those failures reject accepted work with `WORKER_TERMINATED`. Explicit
  disposal is the deterministic cancellation path. The adapter deliberately
  imposes no wall-clock annotation deadline because host speed varies.

Always dispose during host teardown. Worker termination is immediate, so
accepted work is not allowed to finish after disposal.

## Asset resolution and browser requirements

`locateAsset(asset: "wasm" | ReferencePackId)` is the sole public relocation
seam. The client resolves each required location exactly once before worker
startup. Both the worker-owned runtime and its validation-only host WASM
instance consume those fixed absolute locations; neither calls host policy or
creates a second resolution path.

Default assets are package-relative: `cdr3po.wasm` is emitted beside the module
graph and exact Reference Packs are under package-root `references/`. A browser
build or static host must:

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

Exact `human-bcr@1` and `mouse-bcr@1` sidecars are distributed with `@obenno/cdr3po`
under the reviewed notices (`NOTICE` and `LICENSES.md`) and remain for research
use only; cdr3po is not validated for clinical diagnosis or treatment.
