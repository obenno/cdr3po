---
title: Direct Annotator (JS/WASM)
description: Load a reference once, annotate multiple sequences synchronously in Node.js or Bun, handle typed errors and release the WebAssembly runtime.
---

Use `@obenno/cdr3po/direct` when the calling thread can wait for alignment. Direct loads the reference asynchronously, then returns one checked record per synchronous call.

## Prerequisites

Use Node.js ≥22 or Bun ≥1.4 and [install `@obenno/cdr3po@1.3.0`](/cdr3po/getting-started/installation/) in a JavaScript project. The first example uses the bundled human pack and needs no other files. In a browser UI, prefer the [Worker Annotator](/cdr3po/guides/worker-annotator/).

## Reuse one annotator across queries

Save this example as `direct.mjs`. Run `node direct.mjs` or `bun direct.mjs`. The empty middle query exercises the error path without discarding the next request.

```js
import { isCdr3poError } from "@obenno/cdr3po";
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const sequences = ["CAGGTGCAGCTGGTGGAGTCTGGG", "  ", "ACGT"];
let annotator;
try {
  annotator = await createDirectAnnotator({
    reference: { kind: "profile", profile: "human-bcr" },
  });
  for (const [index, sequence] of sequences.entries()) {
    try {
      const record = annotator.annotate(sequence);
      console.log(index, record.result.vCall?.id ?? "no V call");
    } catch (err) {
      if (!isCdr3poError(err)) throw err;
      switch (err.code) {
        case "QUERY_REQUIRED":
        case "QUERY_INVALID":
          console.log(index, err.code);
          break;
        default:
          throw err;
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

Expected output:

```text
0 IGHV3-11*01
1 QUERY_REQUIRED
2 no V call
```

Scope is optional. Pass a bare sequence string (defaulting to `{ kind: "unspecified" }`), or supply `{ kind: "known", organism }`, `{ kind: "known", locus }`, or both when you want mismatch checks (`PROFILE_SCOPE_MISMATCH`) or forward human `IGH` ambiguity qualification. Read [qualification and evidence coverage](/cdr3po/reference/compatibility-profiles/) before interpreting a `qualified` status.

## Supply custom FASTA bytes

For an in-memory reference, encode a combined FASTA with a final newline. The following synthetic reference uses the same three records as the [CLI quick start](/cdr3po/getting-started/quickstart/).

```js
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const fasta = `>IGHV-port*01
ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT
>IGHD1-port*01
GGGACGTT
>IGHJ-port*01
TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG
`;
const annotator = await createDirectAnnotator({
  reference: { kind: "custom", bytes: new TextEncoder().encode(fasta) },
});
try {
  const record = annotator.annotate("ac gt?");
  console.log(record.result.airr.sequence, record.provenance.qualification.reason);
} finally {
  annotator.dispose();
}
```

Expect `ACGTN CUSTOM_REFERENCE`. For compressed FASTA, pass the gzip bytes and set `encoding: "gzip"`. [Custom FASTA rules](/cdr3po/guides/reference-packs/) differ from query preparation.

## Direct API and options

`createDirectAnnotator(options: CreateDirectAnnotatorOptions): Promise<DirectAnnotator>` initializes one runtime. The factory and its option types come from `/direct`. Import shared types, `Cdr3poError` and `isCdr3poError` from `@obenno/cdr3po` for compatibility with v1.1.0.

| Option | Type | Requirement or default |
|---|---|---|
| `reference` | `DirectReferenceSource` | Required. Choose a profile or custom bytes |
| `reference.kind` | `"profile"` or `"custom"` | Required discriminator |
| `reference.profile` | `"human-bcr"` or `"mouse-bcr"` | Required for `ProfileReferenceSource` |
| `reference.bytes` | `ArrayBuffer` or `ArrayBufferView` | Required for `CustomReferenceSource` |
| `reference.encoding` | `ReferenceEncoding` | Custom only, `"fasta"` by default or `"gzip"` |
| `locateAsset` | `LocateAsset` | Optional. Defaults to package-relative URLs |

`annotate(request: AnnotationRequest | string): AnnotationRecord` takes a sequence string or `{ sequence, scope? }`. The engine checks [raw and prepared limits](/cdr3po/reference/contracts-and-limits/) before alignment. Use `record.result` and `record.provenance` as described in the [output reference](/cdr3po/reference/output-format/).

### Asset locations

`LocateAsset` takes one `AssetId` and returns an `AssetLocation` (`string` or `URL`) or a promise for it. Relative strings resolve against `npm/dist/assets.js`, not the document. The default paths are:

| Asset ID | Relative path |
|---|---|
| `wasm` | `./cdr3po.wasm` |
| `human-bcr@1` | `../../references/human-bcr@1.fa.gz` |
| `mouse-bcr@1` | `../../references/mouse-bcr@1.fa.gz` |

Node.js and Bun can load local `file:` URLs. For HTTP hosting, see [asset relocation and response headers](/cdr3po/guides/browser-integration/).

### Disposal and terminal errors

`dispose(): void` is synchronous and safe to repeat. Calling `annotate()` after disposal throws `ANNOTATOR_DISPOSED`. A WASM trap or a `RESULT_CONTRACT_VIOLATION` retires the instance. Subsequent calls fail with `RUNTIME_TERMINATED`. [Check the deployed assets](/cdr3po/troubleshooting/) and create a new instance before resuming.
