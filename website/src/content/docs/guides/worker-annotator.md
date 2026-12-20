---
title: Worker Annotator (Browser/Bun)
description: Queue asynchronous annotations in a browser or Bun, bound pending work with maxPending and release the Worker on teardown.
---

Use `@obenno/cdr3po/worker` to run alignment off the UI thread. One module Worker executes requests in first-in, first-out order, so multiple pending promises do not run alignments in parallel.

## Prerequisites

[Install `@obenno/cdr3po@1.2.0`](/cdr3po/getting-started/installation/) with Bun ≥1.4 or set up [browser hosting with the package import map](/cdr3po/guides/browser-integration/). The example needs the bundled human pack. In standard Node.js use the [Direct Annotator](/cdr3po/guides/direct-annotator/) instead of assuming a browser `Worker` global.

## Process a bounded queue

Save as `queue.mjs` and run `bun queue.mjs`, or use this code as the browser example's module. The loop assumes a single producer. The same constant limits both the Worker queue and the number of requests the loop submits before awaiting completion.

```js
import { isCdr3poError } from "@obenno/cdr3po";
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";

const sequences = ["CAGGTGCAGCTGGTGGAGTCTGGG", "  ", "ACGT"];
const maxPending = 2;
let annotator;
try {
  annotator = await createWorkerAnnotator({
    reference: { kind: "profile", profile: "human-bcr" },
    maxPending,
  });
  for (let i = 0; i < sequences.length; i += maxPending) {
    const pending = sequences.slice(i, i + maxPending).map(sequence =>
      annotator.annotate({
        sequence,
        scope: { kind: "known", organism: "human", locus: "IGH" },
      })
    );
    const outcomes = await Promise.allSettled(pending);
    for (const [offset, outcome] of outcomes.entries()) {
      if (outcome.status === "fulfilled") {
        console.log(i + offset, outcome.value.result.queryLength);
      } else if (isCdr3poError(outcome.reason) && outcome.reason.code === "QUERY_REQUIRED") {
        console.log(i + offset, outcome.reason.code);
      } else {
        throw outcome.reason;
      }
    }
  }
} catch (err) {
  if (isCdr3poError(err)) console.error(err.operation, err.code);
  throw err;
} finally {
  annotator?.dispose();
}
```

The middle request fails without cancelling either valid call. Expect these three lines in the console:

```text
0 24
1 QUERY_REQUIRED
2 4
```

If several components share an annotator, coordinate submissions against the same pending limit. On `WORKER_CAPACITY_EXCEEDED`, wait for capacity before resubmitting the rejected request.

## Worker API and queue limits

`createWorkerAnnotator(options: CreateWorkerAnnotatorOptions): Promise<WorkerAnnotator>` accepts the same required `reference` and optional `locateAsset` as [Direct](/cdr3po/guides/direct-annotator/), plus optional `maxPending`. Import the factory and Worker types from `/worker` and shared record types and error helpers from the root.

| Setting or method | Contract |
|---|---|
| `maxPending` | Integer from 1 through 65,536. Default 64, including the active request. Invalid values reject startup with `INITIALIZATION_FAILED` |
| `annotate(request: AnnotationRequest \| string)` | Returns `Promise<AnnotationRecord>`. Takes one query per call |
| Queue overflow | Rejects before posting with `WORKER_CAPACITY_EXCEEDED` and `details.pending`, `details.capacity` |
| Startup | 30,000 ms including `locateAsset`. Timeout rejects with `WORKER_START_FAILED` |
| Annotation timeout | None. Disposal stops all outstanding work, not just one request |
| `dispose(): void` | Synchronous and idempotent. Disposes the host validator and terminates the Worker |

The host resolves locations once per required asset and loads a validation-only WASM instance. The host checks reference identity, prepares a binding for each query and validates each returned record. The Worker owns the Direct Annotator that performs alignment.

## Handle failures and teardown

Inspect `err.code` after `isCdr3poError(err)` succeeds. Recovery depends on whether the instance is still usable:

| Symptom | Action |
|---|---|
| `QUERY_REQUIRED`, `PROFILE_SCOPE_MISMATCH` or a query length limit | Correct that request. Other pending work continues |
| `WORKER_START_FAILED` | [Check module hosting and startup time](/cdr3po/troubleshooting/) before calling the factory again |
| `WORKER_PROTOCOL_ERROR`, `WORKER_TERMINATED` or `RUNTIME_TERMINATED` | Stop submitting work. Check the deployment and create a new instance |
| `ANNOTATOR_DISPOSED` | Pending and future calls on a disposed instance reject. Handle those rejections and create a new instance only if the application resumes |

For UI lifetimes, release the Worker on unmount or `pagehide`, including when initialization finishes after the component has gone away. See [browser teardown](/cdr3po/guides/browser-integration/).
