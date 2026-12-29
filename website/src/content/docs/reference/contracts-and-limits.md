---
title: Contracts, Limits & Errors
description: Look up the cdr3po request shape, query preparation rules, runtime-limits/2 ceilings, JavaScript exports and all 20 error codes.
---

Use this reference to check inputs and handle failures in the v1.4.0 SDK, native CLI and Rust library. Rust owns query preparation, reference checks and the Annotation Record. JavaScript adds asset, lifecycle and Worker errors.

## Request and response contracts

Direct and Worker accept `AnnotationRequest | string`. A string supplies only `sequence`. Direct returns `AnnotationRecord`, Worker returns `Promise<AnnotationRecord>` and both have a synchronous `dispose(): void`.

| Request field | Type or values | Required or default |
|---|---|---|
| `sequence` | Nucleotide string, without FASTA header | Required, nonempty after preparation |

`cdr3po.annotation/3` wraps a checked `result` and `cdr3po.annotation-provenance/2` metadata. The [output reference](/cdr3po/reference/output-format/) defines every field and the TSV projection. The [native CLI](/cdr3po/guides/rust-and-cli/) omits provenance only for positional FASTA paths without `--record`.

## Query preparation (`iupac-query-preparation/1`)

The raw UTF-8 transport limit applies **before** removing whitespace. Rust then prepares the sequence:

1. Remove ECMAScript whitespace, including `U+FEFF`.
2. Uppercase and preserve `A C G T R Y S W K M B D H V N`.
3. Replace every other non-whitespace Unicode scalar with one `N`.
4. Reject an empty sequence with `QUERY_REQUIRED` and a prepared sequence over 8,192 bytes with `RESOURCE_LIMIT_EXCEEDED`.

For example, `ac gt?` becomes `ACGTN`, and `A...` becomes `ANNN`. Unsupported symbols do not cause `QUERY_INVALID`. Only literal `N` acts as a global alignment wildcard in the pinned TRUST4 implementation. Other preserved ambiguity codes do not match arbitrary sets of bases.

## Numeric ceilings (`runtime-limits/2`)

The root export `RUNTIME_LIMITS` exposes these ceilings. Exceeding a ceiling produces `RESOURCE_LIMIT_EXCEEDED`. Passing one check does not guarantee the input passes others.

| `details.resource` | `RUNTIME_LIMITS` key | Limit |
|---|---|---:|
| `query_transport_bytes` | `queryTransportBytes` | 32,768 raw UTF-8 bytes |
| `query_bytes` | `queryBytes` | 8,192 prepared bytes |
| `public_batch_size` | `publicBatchSize` | 1 query |
| `compressed_reference_bytes` | `compressedReferenceBytes` | 65,536 bytes |
| `decompressed_reference_bytes` | `decompressedReferenceBytes` | 524,288 bytes |
| `reference_manifest_bytes` | `referenceManifestBytes` | 65,536 bytes |
| `reference_records` | `referenceRecords` | 2,048 records |
| `header_bytes` | `headerBytes` | 256 bytes per header |
| `reference_record_bases` | `referenceRecordBases` | 4,096 bases per record |
| `total_reference_bases` | `totalReferenceBases` | 380,000 bases |
| `retained_context_estimated_bytes` | `retainedContextEstimatedBytes` | 67,108,864 estimated bytes |

The retained context estimate is not a cap on process memory. The Worker option `maxPending` counts queued and active singleton calls separately. See [Worker queue limits](/cdr3po/guides/worker-annotator/).

## Typed errors (`cdr3po.error/1`)

Check `code` for the failure and `operation` for where it occurred. The message is for display. `details` is a code-specific object and can be empty. For example, exceeding the 8,192-byte prepared sequence ceiling stops on the first byte past the limit (whereas `query_transport_bytes` reports the full raw UTF-8 length) and returns:

```json
{
  "schema": "cdr3po.error/1",
  "code": "RESOURCE_LIMIT_EXCEEDED",
  "operation": "annotation.annotate",
  "message": "runtime resource limit exceeded",
  "details": { "policy": "runtime-limits/2", "resource": "query_bytes", "actual": 8193, "limit": 8192 }
}
```

JavaScript exposes `Cdr3poError` and `isCdr3poError(value)` from the root. The guard tests the error instance, not parsed JSON. `err.toJSON()` returns a `Cdr3poErrorEnvelope`. Branch on the following 20 codes. See [troubleshooting](/cdr3po/troubleshooting/) for recovery checks.

| Code | Typical operation | What to check |
|---|---|---|
| `QUERY_REQUIRED` | `annotation.annotate` | Input is missing or empty after preparation |
| `QUERY_INVALID` | `annotation.annotate` | Request field or type |
| `RESOURCE_LIMIT_EXCEEDED` | `annotation.annotate`, `reference.load`, `runtime.lifecycle` | `policy`, `resource`, `actual`, `limit` |
| `REFERENCE_DECOMPRESSION_FAILED` | `reference.load` | Gzip data and encoding |
| `REFERENCE_INTEGRITY_MISMATCH` | `reference.load` | Expected and actual pack identity |
| `REFERENCE_FORMAT_INVALID` | `reference.load` | FASTA line, field or encoding |
| `REFERENCE_MANIFEST_INVALID` | `reference.load` | Manifest file and fields |
| `REFERENCE_PROFILE_MISMATCH` | `reference.load` | Pack and profile selection |
| `PROFILE_UNSUPPORTED` | `reference.load` | Profile ID |
| `CONTEXT_BUILD_FAILED` | `reference.load` | Reference index construction |
| `ANNOTATION_FAILED` | `annotation.annotate` | Annotation failure or invalid CLI arguments |
| `RESULT_CONTRACT_VIOLATION` | `annotation.annotate` | Invalid record. Discard the result and retire the Direct instance |
| `RUNTIME_TERMINATED` | `runtime.lifecycle` | Runtime unusable. Create a new instance |
| `ASSET_LOAD_FAILED` | `asset.load` | WASM or pack URL, path and response |
| `INITIALIZATION_FAILED` | `runtime.initialize`, `worker.start` | Factory options and matching WASM |
| `ANNOTATOR_DISPOSED` | `annotator.lifecycle` | Caller used an instance after teardown |
| `WORKER_CAPACITY_EXCEEDED` | `worker.lifecycle` | `pending` and `capacity` before resubmission |
| `WORKER_START_FAILED` | `worker.start` | Worker availability, module URL and startup deadline |
| `WORKER_PROTOCOL_ERROR` | `worker.protocol` | Unexpected message or invalid response. Replace the Worker |
| `WORKER_TERMINATED` | `worker.lifecycle` | Worker stopped unexpectedly. Create a new instance |

## Package root exports

The v1.4.0 SDK root `@axonflux/cdr3po-wasm` reads no assets on import. The `/direct` and `/worker` entry points also export `Cdr3poError`, `isCdr3poError` and shared record types, as they did in v1.2.0 and v1.3.0. Version 1.1.0 requires the root exports.

For older releases under the `@obenno` scope, `@obenno/cdr3po-wasm@1.3.0` is the v1.3.0 SDK, `@obenno/cdr3po@1.3.0` launches the v1.3.0 native CLI, and `@obenno/cdr3po@1.2.0` is the pre-split SDK. See [SDK migration and installation](/cdr3po/getting-started/installation/).

| Value exports | Purpose |
|---|---|
| `PACKAGE_NAME`, `VERSION`, `PACKAGE_METADATA` | Identify the installed package |
| `RESEARCH_ONLY`, `USE_LIMITATION`, `PUBLICATION_STATUS` | Inspect use and distribution metadata |
| `COMPATIBILITY_PROFILES`, `REFERENCE_PACKS` | Read profile and pack descriptors |
| `COMPARED_FIELDS`, `RUNTIME_LIMITS` | Inspect the ordered comparison columns and resource ceilings |
| `CDR3PO_ERROR_CODES`, `Cdr3poError`, `isCdr3poError` | Inspect allowed codes and narrow a caught exception |

For the factory-specific option types, see [Direct options](/cdr3po/guides/direct-annotator/) and [Worker options](/cdr3po/guides/worker-annotator/). cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
