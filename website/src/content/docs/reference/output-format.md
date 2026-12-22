---
title: Output Format & Field Reference
description: Complete cdr3po.annotation/2 JSON output examples, field definitions, 20-column TRUST4 AIRR TSV mapping, and upstream format citations.
---

`cdr3po.annotation/2` pairs gene calls and junctions in `result` with the reference identity and qualification in `provenance`. Rust, Direct, Worker and verified CLI calls return this record.

For a custom CLI reference, add `--record` or you get only the inner `result`.

## Complete example output

Both examples come from the [quick start](/cdr3po/getting-started/quickstart/). The first has no junction despite a `qualified` status. The second has a junction but uses a custom reference.

### Human profile with a short query

The 24-base human IGH example uses `human-bcr@1`. The `qualified` status describes [compatibility within the tested scope](/cdr3po/reference/compatibility-profiles/). It cannot establish the accuracy of a specific call.

```json
{
  "schema": "cdr3po.annotation/2",
  "result": {
    "engine": "trust4-port",
    "queryLength": 24,
    "revComp": "F",
    "vCall": {
      "id": "IGHV3-11*01",
      "queryStart": 1,
      "queryEnd": 24,
      "referenceStart": 1,
      "referenceEnd": 24
    },
    "dCall": null,
    "jCall": null,
    "cCall": {
      "id": "IGHM",
      "queryStart": 1,
      "queryEnd": 24,
      "referenceStart": 487,
      "referenceEnd": 516
    },
    "junction": null,
    "airr": {
      "sequence": "CAGGTGCAGCTGGTGGAGTCTGGG",
      "vCigar": "24M272N",
      "dCigar": "",
      "jCigar": "",
      "cCigar": "486N8M1I7M5I9M1167N",
      "sequenceAlignment": "CAGGTGCAGCTGGTGGAGTCTGGG",
      "germlineAlignment": "CAGGTGCAGCTGGTGGAGTCTGGG",
      "cdr1": "",
      "cdr2": "",
      "vIdentity": "100.00",
      "jIdentity": "",
      "completeVdj": "F"
    },
    "warnings": []
  },
  "provenance": {
    "schema": "cdr3po.annotation-provenance/1",
    "cdr3poVersion": "1.2.0",
    "algorithm": {
      "id": "trust4-standalone-port",
      "sourceBaselineVersion": "v1.1.10",
      "sourceBaselineCommit": "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
    },
    "queryPreparationPolicy": "iupac-query-preparation/1",
    "runtimeLimitPolicy": "runtime-limits/2",
    "compatibilityProfile": {
      "id": "human-bcr",
      "revision": 4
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
      "evidenceId": "cdr3po-1.2.0-bcr-qualification-2026-12-20",
      "reason": null
    }
  }
}
```

### Custom reference with a called junction

The synthetic CLI example uses the three records in `tests/fixtures/trust4_port_toy.fa`. Coordinates 9–50 span 42 bases, including both endpoints.

```json
{
  "schema": "cdr3po.annotation/2",
  "result": {
    "engine": "trust4-port",
    "queryLength": 81,
    "revComp": "F",
    "vCall": { "id": "IGHV-port*01", "queryStart": 1, "queryEnd": 39, "referenceStart": 1, "referenceEnd": 39 },
    "dCall": { "id": "IGHD1-port*01", "queryStart": 40, "queryEnd": 47, "referenceStart": 1, "referenceEnd": 8 },
    "jCall": { "id": "IGHJ-port*01", "queryStart": 48, "queryEnd": 81, "referenceStart": 1, "referenceEnd": 34 },
    "cCall": null,
    "junction": {
      "sequence": "TGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGG",
      "aminoAcids": "WIWLQWWYHLWDVW",
      "productive": true,
      "queryStart": 9,
      "queryEnd": 50
    },
    "airr": {
      "sequence": "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
      "vCigar": "39M42S",
      "dCigar": "39S8M34S",
      "jCigar": "47S34M",
      "cCigar": "",
      "sequenceAlignment": "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
      "germlineAlignment": "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
      "cdr1": "",
      "cdr2": "",
      "vIdentity": "100.00",
      "jIdentity": "100.00",
      "completeVdj": "T"
    },
    "warnings": []
  },
  "provenance": {
    "schema": "cdr3po.annotation-provenance/1",
    "cdr3poVersion": "1.2.0",
    "algorithm": {
      "id": "trust4-standalone-port",
      "sourceBaselineVersion": "v1.1.10",
      "sourceBaselineCommit": "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
    },
    "queryPreparationPolicy": "iupac-query-preparation/1",
    "runtimeLimitPolicy": "runtime-limits/2",
    "compatibilityProfile": null,
    "reference": { "kind": "custom", "packId": null, "rawSha256": "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c" },
    "trust4Baseline": null,
    "qualification": { "status": "unqualified", "evidenceId": null, "reason": "CUSTOM_REFERENCE" }
  }
}
```

---

## Field-by-Field Reference (`record.result`)

Read coordinates against `airr.sequence`, not the original formatted input. A missing object is `null`. Missing AIRR strings use `""` rather than `null` or `NA`.

### Top-Level `AnnotationResult` (`cdr3po.annotation/1`)

The result has the following fields even when no gene passes the seed threshold:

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

Check that `junction` exists before reading it. A missing productivity value is distinct from a negative call.

```ts
interface Junction {
  readonly sequence: string;            // Called nucleotide junction
  readonly aminoAcids: string;          // Translated junction amino acid sequence
  readonly productive: boolean | null;  // Positive, negative or unavailable
  readonly queryStart: number | null;   // 1-based inclusive start on airr.sequence (or null)
  readonly queryEnd: number | null;     // 1-based inclusive end on airr.sequence (or null)
}
```

When `queryStart` and `queryEnd` are non-null, `airr.sequence.slice(queryStart - 1, queryEnd) === junction.sequence`.

---

## Mapping to TRUST4 `--outputFormat 1` AIRR TSV Columns

The standalone TRUST4 TSV has a leading `sequence_id` followed by the **20 ordered columns** used in the [TRUST4 release comparison](/cdr3po/reference/compatibility-profiles/). cdr3po does not assign sample IDs. Retain your own ID when submitting each query.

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

Use this TypeScript helper with the installed package. `toTrust4AirrTsvRow` returns the comparison fields only. `toTrust4AirrTsv` adds the ID and header required by [the comparator CLI](/cdr3po/guides/rust-and-cli/). Supply unique, nonempty IDs in the same order as your query FASTA.

```ts
import { COMPARED_FIELDS, type AnnotationRecord } from "@obenno/cdr3po";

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

export function toTrust4AirrTsv(rows: { id: string; record: AnnotationRecord }[]): string {
  const lines = [["sequence_id", ...COMPARED_FIELDS].join("\t")];
  for (const { id, record } of rows) {
    if (!id || /[\t\r\n]/.test(id)) throw new Error("Invalid sequence ID");
    lines.push(`${id}\t${toTrust4AirrTsvRow(record)}`);
  }
  return lines.join("\n") + "\n";
}
```

---

## Provenance Output (`record.provenance`)

`record.provenance` identifies the algorithm, reference and qualification. Keep the original record alongside an export. The TSV projection omits these fields:

| Field | Value / Meaning |
|---|---|
| `schema` | `"cdr3po.annotation-provenance/1"` |
| `cdr3poVersion` | Lockstep package/crate version (`"1.3.0"`; historical examples above show `"1.2.0"`) |
| `algorithm` | `{ id: "trust4-standalone-port", sourceBaselineVersion: "v1.1.10", sourceBaselineCommit: "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c" }` |
| `queryPreparationPolicy` | `"iupac-query-preparation/1"` |
| `runtimeLimitPolicy` | `"runtime-limits/2"` |
| `compatibilityProfile` | `{ id: "human-bcr" \| "mouse-bcr", revision: 5 }` (rev 4 in `1.2.0`) or `null` (custom reference) |
| `reference` | `{ kind: "pack" \| "custom", packId: "human-bcr@1" \| "mouse-bcr@1" \| null, rawSha256 }` |
| `trust4Baseline` | Profile baseline version and full commit, or `null` for a custom reference |
| `qualification` | `qualified` with an evidence ID and `reason: null`, or `unqualified` with `evidenceId: null` and a reason. See [qualification rules and exclusions](/cdr3po/reference/compatibility-profiles/) |

For numeric ceilings, query preparation rules, and all 21 `cdr3po.error/1` error codes, see [Contracts, Limits & Errors](/cdr3po/reference/contracts-and-limits/).

---

## Citations & Format Specifications

When reporting results, identify cdr3po by version and build, retain the reference digest and scope, and cite the upstream method, format and reference resources that apply.

### TRUST4 (Upstream Algorithm & `--outputFormat 1` Output)
- **Method:** [Song et al., *Nature Methods* (2021)](https://doi.org/10.1038/s41592-021-01142-2). See the [full TRUST4 citation](/cdr3po/getting-started/overview/#trust4-acknowledgment-and-citation) and [comparison data credits](/cdr3po/reference/compatibility-profiles/#attribution-and-citation).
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
