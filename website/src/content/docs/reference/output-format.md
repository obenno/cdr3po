---
title: Output Format & Field Reference
description: Complete cdr3po.annotation/2 JSON output examples, field definitions, 20-column TRUST4 AIRR TSV mapping, and upstream format citations.
---

Every `cdr3po` interface—Native Rust library, Native CLI (`--record` or verified-profile mode), Direct WASM (`@obenno/cdr3po/direct`), and Worker WASM (`@obenno/cdr3po/worker`)—returns the same validated, deterministic **`cdr3po.annotation/2`** JSON object.

Unlike [TRUST4](https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/README.md#output)'s tab-separated AIRR output (`annotator --outputFormat 1`), `cdr3po` outputs structured JSON with typed coordinates, explicit `null` values for unassigned calls, a closed `warnings` allowlist, and deterministic `provenance`.

*(Legacy CLI note: running `cdr3po <query> <custom.fa>` without `--record` emits only the inner checked `result` object—`cdr3po.annotation/1`—for backward compatibility.)*

---

## Complete Example Output

### Qualified Human BCR Record (`cdr3po.annotation/2`)

```json
{
  "schema": "cdr3po.annotation/2",
  "result": {
    "engine": "trust4-port",
    "queryLength": 360,
    "revComp": "F",
    "vCall": {
      "id": "IGHV3-23*01",
      "queryStart": 1,
      "queryEnd": 296,
      "referenceStart": 1,
      "referenceEnd": 296
    },
    "dCall": {
      "id": "IGHD3-10*01",
      "queryStart": 302,
      "queryEnd": 318,
      "referenceStart": 7,
      "referenceEnd": 23
    },
    "jCall": {
      "id": "IGHJ4*02",
      "queryStart": 321,
      "queryEnd": 360,
      "referenceStart": 9,
      "referenceEnd": 48
    },
    "cCall": null,
    "junction": {
      "sequence": "TGTGCGAAAGATCGGGGCTATGGTTCGGGGAGTTATTACTTTGACTACTGG",
      "aminoAcids": "CAKDRGYGSGSYYFDYW",
      "productive": true,
      "queryStart": 286,
      "queryEnd": 336
    },
    "airr": {
      "sequence": "CAGGTGCAGCTGGTGGAGTCTGGGGGAGG...",
      "vCigar": "296M64S",
      "dCigar": "301S17M42S",
      "jCigar": "320S40M",
      "cCigar": "",
      "sequenceAlignment": "CAGGTGCAGCTGGTGGAGTCTGGGGGAGG...",
      "germlineAlignment": "CAGGTGCAGCTGGTGGAGTCTGGGGGAGG...",
      "cdr1": "GGATTCACCTTTAGCAGCTATGCC",
      "cdr2": "ATTAGTGGTAGTGGTGGTAGCACA",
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
    "compatibilityProfile": {
      "id": "human-bcr",
      "revision": 3
    },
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

### Unqualified / Custom-Reference Example (Excerpt)

When annotating against a custom FASTA or when no D segment is assigned:

```json
{
  "result": {
    "dCall": null,
    "warnings": ["no D segment assigned between V and J calls"]
  },
  "provenance": {
    "compatibilityProfile": null,
    "reference": { "kind": "custom", "packId": null, "rawSha256": "<64-char-hex>" },
    "trust4Baseline": null,
    "qualification": { "status": "unqualified", "evidenceId": null, "reason": "CUSTOM_REFERENCE" }
  }
}
```

---

## Field-by-Field Reference (`record.result`)

### Top-Level `AnnotationResult` (`cdr3po.annotation/1`)

| Field | Type | Description & Invariants |
|---|---|---|
| `engine` | `"trust4-port"` | Always `"trust4-port"` |
| `queryLength` | `number` | Positive integer (`1..=8,192`); equals `airr.sequence.length` |
| `revComp` | `"F" \| "T" \| ""` | Orientation flag matching TRUST4 `rev_comp` (`"F"` = forward, `"T"` = reverse complement, `""` = unaligned) |
| `vCall`, `dCall`, `jCall`, `cCall` | `GeneCall \| null` | Best assigned V, D, J, or C segment with **1-based inclusive** coordinates (`null` if unassigned) |
| `junction` | `Junction \| null` | Conserved-anchor CDR3 junction (`null` if no junction was called) |
| `airr` | `AirrFields` | 12 AIRR-aligned strings (`sequence`, CIGARs, alignments, CDR1/CDR2, identities, `completeVdj`) |
| `warnings` | `string[]` | Closed 3-string allowlist: `"no D segment assigned between V and J calls"`, `"no J segment passed the seed threshold"`, `"no V segment passed the seed threshold"` |

### `GeneCall` Coordinates

Every `GeneCall` object (`vCall`, `dCall`, `jCall`, `cCall`) uses **1-based inclusive** nucleotide coordinates:

```ts
interface GeneCall {
  readonly id: string;             // Germline allele name, e.g. "IGHV3-23*01"
  readonly queryStart: number;     // 1 <= queryStart <= queryEnd <= queryLength
  readonly queryEnd: number;       // 1-based inclusive end on prepared query
  readonly referenceStart: number; // 1 <= referenceStart <= referenceEnd
  readonly referenceEnd: number;   // 1-based inclusive end on germline allele
}
```

### `Junction` Fields

```ts
interface Junction {
  readonly sequence: string;            // Nucleotide junction sequence (conserved Cys to Trp/Phe)
  readonly aminoAcids: string;          // Translated junction amino acid sequence
  readonly productive: boolean | null;  // true (in-frame, no stop), false, or null (indeterminate)
  readonly queryStart: number | null;   // 1-based inclusive start on airr.sequence (or null)
  readonly queryEnd: number | null;     // 1-based inclusive end on airr.sequence (or null)
}
```

When `queryStart` and `queryEnd` are non-null, `airr.sequence.slice(queryStart - 1, queryEnd) === junction.sequence`.

---

## Mapping to TRUST4 `--outputFormat 1` AIRR TSV Columns

TRUST4's standalone annotator (`annotator --fasta --noImpute --outputFormat 1`) writes a tab-separated AIRR Rearrangement TSV file. `cdr3po` maps all **20 ordered comparator columns** directly to `record.result`:

| # | TRUST4 AIRR TSV Column | `cdr3po` JSON Path (`record.result.*`) | Type in `cdr3po` JSON | Empty / Unassigned Representation |
|---:|---|---|---|---|
| 1 | `sequence` | `airr.sequence` | `string` | Never empty (`QUERY_REQUIRED` if empty) |
| 2 | `rev_comp` | `revComp` | `"F" \| "T" \| ""` | `""` |
| 3 | `v_call` | `vCall?.id` | `string \| null` | `null` |
| 4 | `d_call` | `dCall?.id` | `string \| null` | `null` |
| 5 | `j_call` | `jCall?.id` | `string \| null` | `null` |
| 6 | `c_call` | `cCall?.id` | `string \| null` | `null` |
| 7 | `v_cigar` | `airr.vCigar` | `string` | `""` |
| 8 | `d_cigar` | `airr.dCigar` | `string` | `""` |
| 9 | `j_cigar` | `airr.jCigar` | `string` | `""` |
| 10 | `c_cigar` | `airr.cCigar` | `string` | `""` |
| 11 | `sequence_alignment` | `airr.sequenceAlignment` | `string` | `""` |
| 12 | `germline_alignment` | `airr.germlineAlignment` | `string` | `""` |
| 13 | `cdr1` | `airr.cdr1` | `string` | `""` |
| 14 | `cdr2` | `airr.cdr2` | `string` | `""` |
| 15 | `junction` | `junction?.sequence` | `string` (`junction` may be `null`) | `null` or `""` |
| 16 | `junction_aa` | `junction?.aminoAcids` | `string` (`junction` may be `null`) | `null` or `""` |
| 17 | `productive` | `junction?.productive` | `boolean \| null` | `null` (`"T"` → `true`, `"F"` → `false`, `""` → `null`) |
| 18 | `v_identity` | `airr.vIdentity` | `string` (`"0.00"`..`"100.00"` or `""`) | `""` |
| 19 | `j_identity` | `airr.jIdentity` | `string` (`"0.00"`..`"100.00"` or `""`) | `""` |
| 20 | `complete_vdj` | `airr.completeVdj` | `"T" \| "F" \| ""` | `""` |

> **Converting `cdr3po` JSON to an AIRR TSV row:** Project the 20 columns above in order, converting `null` to `""` and `junction?.productive` (`true`/`false`/`null`) to `"T"`/`"F"`/`""`.

### Example: Exporting `AnnotationRecord` to TRUST4 AIRR TSV

```ts
import type { AnnotationRecord } from "@obenno/cdr3po";

export const TRUST4_AIRR_COLUMNS = [
  "sequence", "rev_comp", "v_call", "d_call", "j_call", "c_call",
  "v_cigar", "d_cigar", "j_cigar", "c_cigar",
  "sequence_alignment", "germline_alignment", "cdr1", "cdr2",
  "junction", "junction_aa", "productive",
  "v_identity", "j_identity", "complete_vdj",
] as const;

export function toTrust4AirrTsvRow(record: AnnotationRecord): string {
  const { result } = record;
  const productive =
    result.junction?.productive === true
      ? "T"
      : result.junction?.productive === false
        ? "F"
        : "";

  return [
    result.airr.sequence,
    result.revComp,
    result.vCall?.id ?? "",
    result.dCall?.id ?? "",
    result.jCall?.id ?? "",
    result.cCall?.id ?? "",
    result.airr.vCigar,
    result.airr.dCigar,
    result.airr.jCigar,
    result.airr.cCigar,
    result.airr.sequenceAlignment,
    result.airr.germlineAlignment,
    result.airr.cdr1,
    result.airr.cdr2,
    result.junction?.sequence ?? "",
    result.junction?.aminoAcids ?? "",
    productive,
    result.airr.vIdentity,
    result.airr.jIdentity,
    result.airr.completeVdj,
  ].join("\t");
}

// Usage:
// const tsv = [TRUST4_AIRR_COLUMNS.join("\t"), ...records.map(toTrust4AirrTsvRow)].join("\n");
```

---

## Provenance Output (`record.provenance`)

`record.provenance` (`cdr3po.annotation-provenance/1`) is 100% deterministic—it never includes timestamps, hostnames, filesystem paths, or request IDs:

| Field | Value / Meaning |
|---|---|
| `cdr3poVersion` | Lockstep package/crate version (`"1.1.0"`) |
| `algorithm` | `{ id: "trust4-standalone-port", sourceBaselineVersion: "v1.1.10", sourceBaselineCommit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c" }` |
| `queryPreparationPolicy` | `"iupac-query-preparation/1"` |
| `runtimeLimitPolicy` | `"runtime-limits/2"` |
| `compatibilityProfile` | `{ id: "human-bcr" \| "mouse-bcr", revision: 3 }` or `null` (custom reference) |
| `reference` | `{ kind: "pack" \| "custom", packId: "human-bcr@1" \| "mouse-bcr@1" \| null, rawSha256 }` |
| `trust4Baseline` | `{ version: "v1.1.10", commit: "4032f90b..." }` or `null` (custom reference) |
| `qualification` | `{ status: "qualified", evidenceId: "cdr3po-1.1.0-bcr-qualification-2026-12-06", reason: null }` or `{ status: "unqualified", evidenceId: null, reason: "SCOPE_UNVERIFIED" \| "CUSTOM_REFERENCE" }` |

For numeric ceilings, query preparation rules, and all 21 `cdr3po.error/1` error codes, see [Contracts, Limits & Errors](/cdr3po/reference/contracts-and-limits/).

---

## Citations & Format Specifications

### TRUST4 (Upstream Algorithm & `--outputFormat 1` Output)
- **Paper:** Song, L., Cohen, D., Ouyang, Z., Cao, Y., Hu, X., & Liu, X. S. *TRUST4: immune repertoire reconstruction from bulk and single-cell RNA-seq data.* **Nature Methods** 18, 627–630 (2021). DOI: [10.1038/s41592-021-01142-2](https://doi.org/10.1038/s41592-021-01142-2)
- **Output format documentation (pinned `v1.1.10`):** [liulab-dfci/TRUST4 `v1.1.10` README — Output](https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/README.md#output) (baseline commit [`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`](https://github.com/liulab-dfci/TRUST4/commit/4032f90b82b3cca6d56aaa7645cc7ee51dd3889c))

### AIRR Rearrangement Standard
- **Paper:** Vander Heiden, J. A., Marquez, S., Marthandan, N., Bukhari, S. A. C., Busse, C. E., Corrie, B., *et al.* *AIRR Community Standardized Representations for Annotated Immune Repertoires.* **Frontiers in Immunology** 9, 2206 (2018). DOI: [10.3389/fimmu.2018.02206](https://doi.org/10.3389/fimmu.2018.02206)
- **Schema specification:** [AIRR Standards — Rearrangement Schema](https://docs.airr-community.org/en/stable/datarep/rearrangements.html)

### IMGT® Numbering & Germline Reference Nomenclature
- **IMGT® database:** Lefranc, M.-P., Giudicelli, V., Duroux, P., Jabado-Michaloud, J., Folch, G., Aouinti, S., *et al.* *IMGT®, the international ImMunoGeneTics information system® 25 years on.* **Nucleic Acids Research** 43(D1), D413–D422 (2015). DOI: [10.1093/nar/gku1056](https://doi.org/10.1093/nar/gku1056)
- **IMGT® immunoinformatics:** Lefranc, M.-P. *Immunoglobulin and T Cell Receptor Genes: IMGT® and the Birth and Rise of Immunoinformatics.* **Frontiers in Immunology** 5, 22 (2014). DOI: [10.3389/fimmu.2014.00022](https://doi.org/10.3389/fimmu.2014.00022)
- **CDR/FR numbering chart:** [IMGT® Unique Numbering for V-DOMAIN](https://www.imgt.org/IMGTScientificChart/Numbering/IMGTIGVLsuperfamily.html)

:::caution[Research Use Only]
cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
:::
