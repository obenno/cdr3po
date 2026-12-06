---
title: Worker Annotator (Browser/Bun)
description: Off-main-thread FIFO V(D)J annotation, bounded pending capacity, host-side validation, and deterministic teardown via @obenno/cdr3po/worker.
---

`@obenno/cdr3po/worker` wraps a single Direct Annotator inside an ES module `Worker` (`cdr3po-annotator`), exposing an asynchronous FIFO queue with bounded capacity and synchronous deterministic teardown.

- **Supported runtimes:** Modern browsers with module workers and **Bun `>= 1.4`**.
- **Node.js note:** Standard Node.js does not expose the browser-global `Worker` constructor; use [`@obenno/cdr3po/direct`](/cdr3po/guides/direct-annotator/) in Node.js.

## API Surface

```ts
import {
  createWorkerAnnotator,
  type CreateWorkerAnnotatorOptions,
  type WorkerAnnotator,
} from "@obenno/cdr3po/worker";

interface CreateWorkerAnnotatorOptions extends CreateDirectAnnotatorOptions {
  /** Maximum queued + in-flight requests. Default: 64. Range: 1..=65,536. */
  readonly maxPending?: number;
}

interface WorkerAnnotator {
  annotate(request: AnnotationRequest | string): Promise<AnnotationRecord>;
  dispose(): void;
}
```

## Creating and Using a Worker Annotator

```ts
import { isCdr3poError } from "@obenno/cdr3po";
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";

const annotator = await createWorkerAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
  maxPending: 64,
  locateAsset: (asset) => {
    if (asset === "wasm") return new URL("./assets/cdr3po/cdr3po.wasm", import.meta.url);
    return new URL(`./assets/cdr3po/references/${asset}.fa.gz`, import.meta.url);
  },
});

try {
  const [r1, r2] = await Promise.all([
    annotator.annotate({
      sequence: seq1,
      scope: { kind: "known", organism: "human", locus: "IGH" },
    }),
    annotator.annotate({
      sequence: seq2,
      scope: { kind: "known", organism: "human", locus: "IGK" },
    }),
  ]);
  console.log(r1.result.vCall?.id, r2.result.vCall?.id);
} catch (err) {
  if (isCdr3poError(err)) {
    console.error(err.code, err.operation, err.details);
  }
} finally {
  annotator.dispose();
}
```

## Queueing, Capacity, and Deadlines

| Behavior | Contract (`cdr3po.worker/1`) |
|---|---|
| **Execution order** | Strict FIFO; one annotation runs at a time inside the worker |
| **Default `maxPending`** | `64` (includes the currently executing request) |
| **Allowed `maxPending`** | Positive safe integer `1..=65,536`; invalid values fail with `INITIALIZATION_FAILED` (`operation: "worker.start"`) |
| **Overflow behavior** | Rejects immediately **before `postMessage`** with `WORKER_CAPACITY_EXCEEDED` (`details: { pending, capacity }`) |
| **Startup deadline** | **30,000 ms** starting before `locateAsset`; timeout rejects with `WORKER_START_FAILED` and terminates both worker and host validator |
| **Per-annotation timeout** | None — calling `dispose()` is the explicit cancellation seam |

## Host-Side Verification & Asset Resolution

The host thread does not blindly trust worker responses:

1. `locateAsset` runs **once per required asset** on the host before worker startup, resolving exact asset URLs/bytes.
2. The host initializes a lightweight validation-only Rust/WASM validator (`createRuntimeValidator`) that:
   - verifies startup runtime identity against the requested profile/reference,
   - attests prepared-query bindings before posting work to the worker, and
   - deeply validates and Rust-revalidates every returned `AnnotationRecord`.

## Disposal & Terminal Failure Semantics

### Synchronous Idempotent Disposal

```ts
annotator.dispose();
```

- Immediately terminates the module worker and disposes the host validator.
- Every queued or in-flight `annotate()` promise rejects with the **same** `ANNOTATOR_DISPOSED` error instance.
- All subsequent `annotate()` calls reject with `ANNOTATOR_DISPOSED`.
- Calling `dispose()` multiple times is a safe no-op.

### Terminal Worker Failures

| Condition | Error Code | Effect on Pending & Future Calls |
|---|---|---|
| Malformed, uncorrelated, or contract-violating worker message | `WORKER_PROTOCOL_ERROR` | Terminates worker; rejects all pending and future calls with the same terminal error |
| Uncaught worker `error` event after startup | `WORKER_TERMINATED` | Terminates worker; rejects all pending and future calls |
| Uncaught worker `error` or timeout during startup | `WORKER_START_FAILED` | Terminates worker; `createWorkerAnnotator()` rejects |
| Recoverable domain error (e.g. `QUERY_REQUIRED`, `PROFILE_SCOPE_MISMATCH`, `RESOURCE_LIMIT_EXCEEDED`) | Domain `Cdr3poErrorCode` | Rejects **only that request**; worker stays healthy for remaining FIFO work |

Next: configure Vite, MIME types, and CSP in [Browser & Static Hosting](/cdr3po/guides/browser-integration/).
