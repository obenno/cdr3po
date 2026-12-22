---
title: Troubleshooting
description: Diagnose missing cdr3po references, WASM startup failures, query errors, unqualified records and Worker queue problems.
---

Start with the error `code` and `operation` in JavaScript or the CLI's `--record` stderr. If you received a record, check `result` and `provenance.qualification` before retrying.

## `ASSET_LOAD_FAILED` or a missing reference file

The Git checkout includes the manifest but not the bundled packs. A root import can succeed before the first attempt to read WASM or a reference.

1. For JavaScript, check `details.asset`. Verify that `npm/dist/cdr3po.wasm` and `references/<packId>.fa.gz` exist under the same [installed package](/cdr3po/getting-started/installation/).
2. For the CLI, point `--reference-pack` and `--manifest` at files from that installation. To test a checkout without a pack, use the [toy FASTA](/cdr3po/getting-started/quickstart/).
3. In a browser, inspect the final response URL. A `200` response carrying the application HTML instead of binary data is still wrong. Check relative paths in `locateAsset`.

Repeat the [verified CLI example](/cdr3po/guides/rust-and-cli/) or the [browser check](/cdr3po/guides/browser-integration/). Expect `human-bcr@1` as the pack ID.

## `REFERENCE_INTEGRITY_MISMATCH` or `REFERENCE_DECOMPRESSION_FAILED`

Compare the downloaded byte size and SHA-256 with the [pack table](/cdr3po/guides/reference-packs/). If the browser receives raw FASTA instead of a gzip member, check `Content-Encoding`. Automatic decompression can also exceed the compressed byte limit.

Serve the original `.fa.gz` as `application/gzip` with no `Content-Encoding: gzip`. Replace any recompressed or truncated copy. Reload and check that `provenance.reference.rawSha256` matches the **raw** digest.

## `INITIALIZATION_FAILED` or `WORKER_START_FAILED`

Check the target first. Standard Node.js needs [Direct](/cdr3po/guides/direct-annotator/). In a browser, verify that the same-origin `worker-runtime.js` loads as JavaScript and the [CSP permits compilation and fetches](/cdr3po/guides/browser-integration/).

If an update triggered the failure, replace the JavaScript and WASM together. A cached v1.1.0 or v1.2.0 WASM file cannot initialize the v1.3.0 adapters (`cdr3po.runtime-validation/3`). If startup stalls, check whether asset resolution and loading finish within the 30-second deadline. Retry with default locations and confirm the [Worker sample](/cdr3po/guides/worker-annotator/) prints three outcomes.

## `QUERY_REQUIRED` or `RESOURCE_LIMIT_EXCEEDED`

Whitespace alone leaves no query. For a limit error, inspect `details.resource`, `actual` and `limit`. `query_transport_bytes` counts the raw UTF-8 input including whitespace. `query_bytes` counts the prepared sequence. See [all runtime limits](/cdr3po/reference/contracts-and-limits/).

Pass only the sequence, without a FASTA header. Do not truncate or split a query to make it fit. Retry the [short fragment](/cdr3po/getting-started/quickstart/) and check for `queryLength: 24`.

## `PROFILE_SCOPE_MISMATCH` or an unqualified record

For a mismatch, check the selected pack against any organism or locus supplied by your data source (an omitted partner field appears as `null` in `details`). Use a matching profile only if the metadata supports it. A T-cell receptor locus does not match either BCR profile.

For an unqualified record, inspect `qualification.reason`. `CUSTOM_REFERENCE` is expected with a custom FASTA. `PROFILE_NOT_QUALIFIED` appears on pre-qualification builds. `OUTSIDE_QUALIFIED_SCOPE` means the result fell outside [documented coverage](/cdr3po/reference/compatibility-profiles/) (reverse result or ambiguity without forward human `IGH`). (`SCOPE_UNVERIFIED` was retired in v1.3.0.) An unqualified result has a null evidence ID. Do not infer metadata from a hit to change that status.

## `junction: null` with a successful call

A short fragment can have a V call without a junction. Check `queryLength` and `airr.sequence`, then compare the [two complete records](/cdr3po/reference/output-format/). Preserve `null` rather than recording a missing productivity value as `false`.

## `WORKER_CAPACITY_EXCEEDED` or a disposed Worker

The queue includes in-flight work. Inspect `details.pending` and `details.capacity`, wait for pending promises to settle, then resubmit only rejected work. The [bounded Worker loop](/cdr3po/guides/worker-annotator/) demonstrates this limit with two slots.

After `ANNOTATOR_DISPOSED`, `WORKER_PROTOCOL_ERROR`, `WORKER_TERMINATED` or `RUNTIME_TERMINATED`, create a new instance before submitting more requests. If a protocol error repeats, check for mixed builds before retrying. Verify recovery with a single known query first.
