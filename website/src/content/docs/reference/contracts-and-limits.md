---
title: Contracts, Limits & Errors
description: Canonical v1.1.0 reference for cdr3po.annotation/2, cdr3po.error/1, iupac-query-preparation/1, runtime-limits/2, all 21 error codes, and the 20 AIRR comparator fields.
---

This page is the single source of truth for `cdr3po` `v1.1.0` runtime contracts across Native Rust, CLI, Direct WASM, and Worker WASM.

## 1. Annotation Record (`cdr3po.annotation/2`)

Every `AnnotationRuntime::annotate()`, Direct `annotate()`, Worker `annotate()`, CLI verified-profile run, and CLI `--record` run emits a deterministic `AnnotationRecord`:

```json
{
  "schema": "cdr3po.annotation/2",
  "result": {
    "engine": "trust4-port",
    "queryLength": 360,
    "revComp": "F",
    "vCall": { "id": "IGHV3-23*01", "queryStart": 1, "queryEnd": 296, "referenceStart": 1, "referenceEnd": 296 },
    "dCall": { "id": "IGHD3-10*01", "queryStart": 302, "queryEnd": 318, "referenceStart": 7, "referenceEnd": 23 },
    "jCall": { "id": "IGHJ4*02", "queryStart": 321, "queryEnd": 360, "referenceStart": 9, "referenceEnd": 48 },
    "cCall": null,
    "junction": {
      "sequence": "TGTGCGAAAG...",
      "aminoAcids": "CAK...",
      "productive": true,
      "queryStart": 286,
      "queryEnd": 333
    },
    "airr": {
      "sequence": "CAGGTGCAG...",
      "vCigar": "296M64S",
      "dCigar": "301S17M42S",
      "jCigar": "320S40M",
      "cCigar": "",
      "sequenceAlignment": "...",
      "germlineAlignment": "...",
      "cdr1": "...",
      "cdr2": "...",
      "vIdentity": "98.31",
      "jIdentity": "97.50",
      "completeVdj": "T"
    },
    "warnings": []
  },
  "provenance": {
    "schema": "cdr3po.annotation-provenance/1",
    "cdr3poVersion": "1.1.0",
    "algorithm": {
      "id": "trust4-standalone-port",
      "sourceBaselineVersion": "v1.1.10",
      "sourceBaselineCommit": "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
    },
    "queryPreparationPolicy": "iupac-query-preparation/1",
    "runtimeLimitPolicy": "runtime-limits/2",
    "compatibilityProfile": { "id": "human-bcr", "revision": 3 },
    "reference": {
      "kind": "pack",
      "packId": "human-bcr@1",
      "rawSha256": "f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2"
    },
    "trust4Baseline": {
      "version": "v1.1.10",
      "commit": "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
    },
    "qualification": {
      "status": "qualified",
      "evidenceId": "cdr3po-1.1.0-bcr-qualification-2026-12-06",
      "reason": null
    }
  }
}
```

### Checked Result Invariants (`cdr3po.annotation/1`)

- **Coordinates:** All `queryStart`, `queryEnd`, `referenceStart`, `referenceEnd` values are **1-based inclusive** (`1 <= queryStart <= queryEnd <= queryLength`, `1 <= referenceStart <= referenceEnd`).
- **`queryLength`:** Positive integer `1..=8,192`, strictly equal to `airr.sequence.length`.
- **`revComp` & `airr.completeVdj`:** Closed set `"T" | "F" | ""`.
- **`junction`:** When `queryStart` and `queryEnd` are non-null, `airr.sequence.slice(queryStart - 1, queryEnd) === junction.sequence`. When both are `null`, `junction.sequence === ""`.
- **`airr.vIdentity` & `airr.jIdentity`:** `""` or canonical two-decimal percentage `"0.00"`..`"100.00"` (no leading zeros except `"0.xx"`).
- **`warnings`:** Closed 3-string allowlist:
  - `"no D segment assigned between V and J calls"`
  - `"no J segment passed the seed threshold"`
  - `"no V segment passed the seed threshold"`

### Provenance & Qualification Rules (`cdr3po.annotation-provenance/1`)

Provenance is 100% deterministic (contains no timestamps, hostnames, paths, request IDs, or rights state).

| Profile Selection | Caller `scope` | `qualification.status` | `qualification.evidenceId` | `qualification.reason` |
|---|---|---|---|---|
| Built-in `human-bcr` | `{ kind: "known", organism: "human", locus: "IGH" \| "IGK" \| "IGL" }` | `"qualified"` | `"cdr3po-1.1.0-bcr-qualification-2026-12-06"` | `null` |
| Built-in `mouse-bcr` | `{ kind: "known", organism: "mouse", locus: "IGH" \| "IGK" \| "IGL" }` | `"qualified"` | `"cdr3po-1.1.0-bcr-qualification-2026-12-06"` | `null` |
| Built-in BCR profile | `{ kind: "unspecified" }` | `"unqualified"` | `null` | `"SCOPE_UNVERIFIED"` |
| Built-in BCR profile | Wrong organism or TCR locus (`TRA`/`TRB`/`TRD`/`TRG`) | *Error thrown* | — | Throws `PROFILE_SCOPE_MISMATCH` |
| Custom reference | Any scope | `"unqualified"` | `null` | `"CUSTOM_REFERENCE"` |

---

## 2. Query Preparation (`iupac-query-preparation/1`)

Query preparation runs **once inside Rust** (adapters never perform independent normalization):

1. Strip exact ECMAScript whitespace (including UTF-8 BOM `\uFEFF`).
2. Uppercase and preserve the 15 IUPAC symbols: `A C G T R Y S W K M B D H V N`.
3. Map every other non-whitespace Unicode scalar one-for-one to `N`.
4. Reject empty prepared queries with `QUERY_REQUIRED`.
5. Reject prepared queries exceeding `8,192` bytes with `RESOURCE_LIMIT_EXCEEDED`.

> **Important:** Preserved ambiguity symbols (`R Y S W K M B D H V`) reproduce pinned TRUST4 `v1.1.10` mechanics; only literal `N` acts as a global alignment wildcard. They are not general IUPAC set wildcards.

---

## 3. Numeric Ceilings (`runtime-limits/2`)

Values **at** the ceiling are accepted; values **above** fail with `RESOURCE_LIMIT_EXCEEDED` and `details: { policy: "runtime-limits/2", resource, actual, limit }`.

| `details.resource` | JS `RUNTIME_LIMITS` Key | Ceiling |
|---|---|---:|
| `compressed_reference_bytes` | `compressedReferenceBytes` | `65,536` B (64 KiB) |
| `decompressed_reference_bytes` | `decompressedReferenceBytes` | `524,288` B (512 KiB) |
| `reference_manifest_bytes` | `referenceManifestBytes` | `65,536` B (64 KiB) |
| `reference_records` | `referenceRecords` | `2,048` records |
| `header_bytes` | `headerBytes` | `256` B / record |
| `reference_record_bases` | `referenceRecordBases` | `4,096` B / record |
| `total_reference_bases` | `totalReferenceBases` | `380,000` bases |
| `query_bytes` | `queryBytes` | `8,192` B (prepared) |
| `query_transport_bytes` | `queryTransportBytes` | `32,768` B (raw UTF-8 before transport/alloc) |
| `public_batch_size` | `publicBatchSize` | `1` |
| `retained_context_estimated_bytes` | `retainedContextEstimatedBytes` | `67,108,864` B (64 MiB; `1024 * records + 168 * bases`) |
| *(Worker adapter only)* | `maxPending` | default `64`, max `65,536` |

---

## 4. Typed Error Model (`cdr3po.error/1`)

All structured failures share one envelope shape. **Always branch on `code` (and `operation` / `details`), never `message` text.** `details` never exposes sequence bytes, private filesystem paths, causes, or stack traces.

```json
{
  "schema": "cdr3po.error/1",
  "code": "PROFILE_SCOPE_MISMATCH",
  "operation": "annotation.annotate",
  "message": "...",
  "details": {
    "profile": "human-bcr",
    "organism": "human",
    "locus": "TRB"
  }
}
```

### All 21 `Cdr3poErrorCode` Values

| Code | Layer | Typical `operation` | Safe `details` Shape |
|---|---|---|---|
| `QUERY_REQUIRED` | Rust + JS | `annotation.annotate` | `{}` |
| `QUERY_INVALID` | Rust + JS | `annotation.annotate` | `{ field }` or `{ field, value }` |
| `RESOURCE_LIMIT_EXCEEDED` | Rust + JS | `annotation.annotate` \| `reference.load` \| `runtime.lifecycle` | `{ policy: "runtime-limits/2", resource, actual, limit }` |
| `REFERENCE_DECOMPRESSION_FAILED` | Rust + JS | `reference.load` | `{}` |
| `REFERENCE_INTEGRITY_MISMATCH` | Rust + JS | `reference.load` | `{ resource, expected, actual }` |
| `REFERENCE_FORMAT_INVALID` | Rust + JS | `reference.load` | `{ field, line }` or `{ field: "encoding", value }` |
| `REFERENCE_MANIFEST_INVALID` | Rust + JS | `reference.load` | `{ field }` |
| `REFERENCE_PROFILE_MISMATCH` | Rust + JS | `reference.load` | `{}` or `{ profile }` |
| `PROFILE_SCOPE_MISMATCH` | Rust + JS | `annotation.annotate` | `{ profile, expectedOrganism, actualOrganism, locus }` or `{ profile, organism, locus }` |
| `PROFILE_UNSUPPORTED` | Rust + JS | `reference.load` | `{ profile }` or `{ field: "profile", value }` |
| `CONTEXT_BUILD_FAILED` | Rust + JS | `reference.load` | `{}` or `{ resource, expected, actual }` |
| `ANNOTATION_FAILED` | Rust + JS | `annotation.annotate` | `{}`, `{ field }`, or `{ bytes }` |
| `RESULT_CONTRACT_VIOLATION` | Rust + JS | `annotation.annotate` | `{ path, category }` (or `{}` in Rust) |
| `RUNTIME_TERMINATED` | Rust + JS | `runtime.lifecycle` | `{}` |
| `ASSET_LOAD_FAILED` | JS | `asset.load` | `{ asset }` (`"wasm" \| "human-bcr@1" \| "mouse-bcr@1"`) |
| `INITIALIZATION_FAILED` | JS | `runtime.initialize` \| `worker.start` | `{}`, `{ asset }`, `{ field }`, `{ field, value }`, `{ bytes }` |
| `ANNOTATOR_DISPOSED` | JS | `annotator.lifecycle` | `{}` |
| `WORKER_CAPACITY_EXCEEDED` | JS Worker | `worker.lifecycle` | `{ pending, capacity }` |
| `WORKER_START_FAILED` | JS Worker | `worker.start` | `{}` |
| `WORKER_PROTOCOL_ERROR` | JS Worker | `worker.protocol` | `{}` or `{ path, category }` |
| `WORKER_TERMINATED` | JS Worker | `worker.lifecycle` | `{}` |

### All 9 `Cdr3poOperation` Values

- **Rust + JS:** `reference.load`, `annotation.annotate`, `runtime.lifecycle`
- **JS Adapters:** `asset.load`, `runtime.initialize`, `annotator.lifecycle`, `worker.start`, `worker.protocol`, `worker.lifecycle`

---

## 5. Ordered 20 `COMPARED_FIELDS` & TRUST4 AIRR TSV Mapping

Unlike TRUST4's tabular TSV output (`annotator --outputFormat 1`), `cdr3po` emits structured `cdr3po.annotation/2` JSON. Qualification compares all 20 AIRR columns in this exact order:

| # | TRUST4 AIRR TSV Column | `cdr3po` JSON Path (`record.result.*`) | Notes |
|---:|---|---|---|
| 1 | `sequence` | `airr.sequence` | Prepared uppercase query (`length === queryLength`) |
| 2 | `rev_comp` | `revComp` | `"T"`, `"F"`, or `""` |
| 3 | `v_call` | `vCall?.id` | Germline V allele ID or `null` |
| 4 | `d_call` | `dCall?.id` | Germline D allele ID or `null` |
| 5 | `j_call` | `jCall?.id` | Germline J allele ID or `null` |
| 6 | `c_call` | `cCall?.id` | Germline C allele ID or `null` |
| 7 | `v_cigar` | `airr.vCigar` | V alignment CIGAR (`""` if unassigned) |
| 8 | `d_cigar` | `airr.dCigar` | D alignment CIGAR (`""` if unassigned) |
| 9 | `j_cigar` | `airr.jCigar` | J alignment CIGAR (`""` if unassigned) |
| 10 | `c_cigar` | `airr.cCigar` | C alignment CIGAR (`""` if unassigned) |
| 11 | `sequence_alignment` | `airr.sequenceAlignment` | IMGT-gapped query alignment |
| 12 | `germline_alignment` | `airr.germlineAlignment` | IMGT-gapped germline alignment |
| 13 | `cdr1` | `airr.cdr1` | Nucleotide CDR1 substring (`""` if absent) |
| 14 | `cdr2` | `airr.cdr2` | Nucleotide CDR2 substring (`""` if absent) |
| 15 | `junction` | `junction?.sequence` | Conserved-anchor junction nucleotide sequence |
| 16 | `junction_aa` | `junction?.aminoAcids` | Translated junction amino acids |
| 17 | `productive` | `junction?.productive` | `boolean \| null` in JSON (`"T"` / `"F"` / `""` in AIRR TSV) |
| 18 | `v_identity` | `airr.vIdentity` | Two-decimal percent `"0.00"`..`"100.00"` or `""` |
| 19 | `j_identity` | `airr.jIdentity` | Two-decimal percent `"0.00"`..`"100.00"` or `""` |
| 20 | `complete_vdj` | `airr.completeVdj` | `"T"`, `"F"`, or `""` |

- **Upstream format specifications:** [TRUST4 `v1.1.10` Output Format Docs](https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/README.md#output) · [AIRR Rearrangement TSV Specification](https://docs.airr-community.org/en/stable/datarep/rearrangements.html)
