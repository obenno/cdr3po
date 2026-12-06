# Component Licenses and Rights Status

cdr3po is a research-only project and is not validated for clinical diagnosis
or treatment. This file separates software licenses from biological-data rights;
the MIT license does **not** relicense biological reference records.

| Component | License or rights basis | Package treatment |
|---|---|---|
| cdr3po Rust, JavaScript, TypeScript, and WebAssembly software | cdr3po MIT License in `LICENSE` | Included. Retain the MIT notice. |
| Adapted TRUST4 software behavior and source-aligned implementation | TRUST4 MIT License reproduced in `NOTICE`; pinned baseline `v1.1.10` commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` | Included as modified software. Retain upstream attribution and the modification/source-alignment record. |
| IMGT-derived V/D/J reference records in `human-bcr@1` and `mouse-bcr@1` | IMGT publishes its data and metadata under CC BY 4.0 for public and private users. Accepted under `trust4-npm-rights-review-2026-12-03` after addressing applicability to the historical records and the narrower V-QUEST and GENE-DB notices. | Included (`APPROVED_FOR_PUBLIC_NPM`). For CC BY 4.0 material retain creator/project attribution, license text or URI, source URI/release identity, requested IMGT and IMGT/GENE-DB citations, modification notice, disclaimer reference and no-endorsement wording. |
| Human coordinate-derived constant-region records in `human-bcr@1` | GENCODE states its data are open access; EMBL-EBI/INSDC/NCBI policies support reuse while preserving original-owner/third-party-rights boundaries. Thirty-one of 33 records exactly match same-commit coordinate-derived records, two are strong trim/prefix inferences, and exact GENCODE v31/v32 historical source is unresolved. Accepted under `trust4-npm-rights-review-2026-12-03`. | Included (`APPROVED_FOR_PUBLIC_NPM`). Record GRCh38/GENCODE/INSDC/NCBI provenance, assembly/source ambiguity, the two inferred trims as modifications, requested source/submission citations, attribution, and third-party-rights caveats. |
| Mouse constant-region records in `mouse-bcr@1` | All 51 allele IDs and nucleotide sequences match a preserved December 2021 IMGT/GENE-DB snapshot after deleting alignment dots for comparison. The original gapped build remains unidentified. Accepted under `trust4-npm-rights-review-2026-12-03` under the published IMGT data terms with attribution. | Included (`APPROVED_FOR_PUBLIC_NPM`). Preserve the exact gapped bytes, source credits and modification notice. These are not V-QUEST records. |
| `qualification-natural-v1` corpus and source downloads | OAS CC BY 4.0 plus source-study attribution and modification/selection notices | Not included. Selected rows, donor values, source downloads, and row-level outputs remain in controlled storage. |
| TRUST4 oracle inputs and outputs | Controlled technical evidence, not a redistributable package component | Not included. |

The `@obenno/cdr3po` package contains software, generated declarations,
WebAssembly bytes, documentation, notices, the canonical reference manifest,
and the two checksum-pinned compressed sidecars. Exact raw inputs,
qualification rows, oracle outputs, source downloads, and rights-research
captures remain outside npm. cdr3po and TRUST4 MIT terms do not relicense
biological data.

See `docs/reference-publication-gate.md` and
`docs/research/trust4-reference-redistribution.md` in the source repository
for the accepted component-specific rights record (`trust4-npm-rights-review-2026-12-03`).
