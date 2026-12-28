---
title: Troubleshooting
description: Diagnose missing cdr3po references, WASM startup failures, query errors and Worker queue problems.
---

For annotation errors, start with `code` and `operation`. The native CLI writes these to stderr with `--profile`, `--reference`, `--references-dir` or `--record`. If you received a record, check `result` and `provenance.reference` before retrying.

## Imports fail after upgrading or the npm CLI cannot start

Starting in 1.4.0, all npm packages publish under `@axonflux` (`@axonflux/cdr3po` for the native CLI and `@axonflux/cdr3po-wasm` for the JavaScript/TypeScript SDK; previously `@obenno/cdr3po` and `@obenno/cdr3po-wasm` in 1.3.0). If a JavaScript import fails after an upgrade, check your lockfile and [follow the migration guide](/cdr3po/getting-started/installation/#migrate-from-120) to update imports, `/direct`, `/worker`, browser import maps and asset copy paths.

For the npm CLI, check `node --version` (≥22) and the [supported systems and architectures](/cdr3po/getting-started/installation/#native-cli-downloads). Linux requires glibc ≥2.27. If npm skipped optional dependencies, add `--include=optional` to the [CLI install command](/cdr3po/getting-started/installation/#native-cli-with-npm) so npm can select the native binary. Run `cdr3po --version` before retrying the query.

## `ASSET_LOAD_FAILED` or a missing reference file

The SDK and prebuilt native `cdr3po` release binaries include both BCR packs. A raw Git checkout (or source build without `CDR3PO_EMBED_REFERENCES_DIR`) includes the manifest only. A root import can succeed before the first attempt to read WASM or a reference.

1. For JavaScript, check `details.asset`. Verify that `npm/dist/cdr3po.wasm` and `references/<packId>.fa.gz` exist under the same `node_modules/@axonflux/cdr3po-wasm/` installation.
2. For `--profile` overrides or source builds, point `CDR3PO_REFERENCES_DIR` at the SDK's `references/` directory or unset it to restore the [default lookup](/cdr3po/guides/rust-and-cli/#verified-reference-pack) (embedded packs on prebuilt binaries, or the SDK dependency in the npm launcher). A stale `references/manifest.json` beside the executable takes precedence over embedded packs. To bypass discovery, pass both `--reference-pack` and `--manifest` with the profile.
3. In a browser, inspect the final response URL. A `200` response carrying the application HTML instead of binary data is still wrong. Check relative paths in `locateAsset`.

Repeat the [verified CLI example](/cdr3po/guides/rust-and-cli/) or the [browser check](/cdr3po/guides/browser-integration/). Expect `human-bcr@1` as the pack ID. To test the CLI without a pack, use the [toy FASTA](/cdr3po/getting-started/quickstart/).

## `REFERENCE_MANIFEST_INVALID` or `REFERENCE_FORMAT_INVALID` in the CLI

If `details.field` is `io`, check that the CLI can read the manifest or reference file. With `--references-dir`, put both files directly in the directory and replace any symbolic links with regular files. For a manifest with multiple entries, pass `--pack-id` with an exact, unique `id`. Compare the fields and digests with the [custom directory example](/cdr3po/guides/reference-packs/#custom-reference-directory).

For FASTA errors, check the [header, line endings and duplicate IDs](/cdr3po/guides/reference-packs/#valid-and-invalid-combined-fasta). If you need the built-in FASTA policy for a bundled pack, switch from `--references-dir` to `--profile`. Combining these options or repeating one gives `ANNOTATION_FAILED`.

## `REFERENCE_INTEGRITY_MISMATCH` or `REFERENCE_DECOMPRESSION_FAILED`

Compare the downloaded byte size and SHA-256 with the [pack table](/cdr3po/guides/reference-packs/). If the browser receives raw FASTA instead of a gzip member, check `Content-Encoding`. Automatic decompression can also exceed the compressed byte limit.

Serve the original `.fa.gz` as `application/gzip` with no `Content-Encoding: gzip`. Replace any recompressed or truncated copy. Reload and check that `provenance.reference.rawSha256` matches the **raw** digest.

## `INITIALIZATION_FAILED` or `WORKER_START_FAILED`

Check the target first. Standard Node.js needs [Direct](/cdr3po/guides/direct-annotator/). In a browser, verify that the same-origin `worker-runtime.js` loads as JavaScript and the [CSP permits compilation and fetches](/cdr3po/guides/browser-integration/).

If an update triggered the failure, replace JavaScript and WASM together. A cached v1.1.0 or v1.2.0 WASM file cannot initialize the v1.3.0 adapters (`cdr3po.runtime-validation/4`).

Only Worker startup has a 30-second deadline. It includes asset resolution and loading. Retry with default locations and confirm the [Worker sample](/cdr3po/guides/worker-annotator/) prints three outcomes. For Direct, check the [asset locations](/cdr3po/guides/direct-annotator/#asset-locations) and any pending requests.

## `QUERY_REQUIRED` or `RESOURCE_LIMIT_EXCEEDED`

Whitespace alone leaves no query. For a limit error, inspect `details.resource`, `actual` and `limit`. `query_transport_bytes` counts the raw UTF-8 input including whitespace. `query_bytes` counts the prepared sequence. See [all runtime limits](/cdr3po/reference/contracts-and-limits/).

Pass only the sequence, without a FASTA header. Do not truncate or split a query to make it fit. Retry the [short fragment](/cdr3po/getting-started/quickstart/) and check for `queryLength: 24`.

## `junction: null` with a successful call

A short fragment can have a V call without a junction. Check `queryLength` and `airr.sequence`, then compare the [two complete records](/cdr3po/reference/output-format/). Preserve `null` rather than recording a missing productivity value as `false`.

## `WORKER_CAPACITY_EXCEEDED` or a disposed Worker

The queue includes in-flight work. Inspect `details.pending` and `details.capacity`, wait for pending promises to settle, then resubmit only rejected work. The [bounded Worker loop](/cdr3po/guides/worker-annotator/) demonstrates this limit with two slots.

After `ANNOTATOR_DISPOSED`, `WORKER_PROTOCOL_ERROR`, `WORKER_TERMINATED` or `RUNTIME_TERMINATED`, create a new instance before submitting more requests. If a protocol error repeats, check for mixed builds before retrying. Verify recovery with a single known query first.
