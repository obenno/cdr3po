# Component Licenses and Biological Data Rights

> **Research-only notice:** cdr3po is a research-only project and is not validated for clinical diagnosis or treatment.

This document separates software licenses from biological reference data rights
for the mixed `@axonflux/cdr3po-wasm` distribution (`@obenno/cdr3po-wasm` in
v1.3.0; `@obenno/cdr3po` through v1.2.0). **The MIT software license applies
strictly to code and does not relicense biological reference records.**

## Component Summary

| Component | License or Rights Basis | Package Treatment and Obligations |
|---|---|---|
| **cdr3po software** (Rust, JavaScript, TypeScript, WebAssembly) | MIT License (`LICENSE`) | **Included.** Retain the MIT copyright and permission notice. |
| **Adapted TRUST4 standalone annotation logic** | TRUST4 MIT License (reproduced in `NOTICE`); aligned to TRUST4 `v1.1.10` (`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`) | **Included as modified software.** Retain the upstream attribution, license and source revision in the bundled `NOTICE`. The [source-alignment record](https://github.com/obenno/cdr3po/blob/v1.2.0/TRUST4_PORT.md) is in the source repository. |
| **IMGT-derived V/D/J records** (`human-bcr@1`, `mouse-bcr@1`) | IMGT® CC BY 4.0 for public and private use; accepted under `trust4-npm-rights-review-2026-12-03` | **Included (`APPROVED_FOR_PUBLIC_NPM`).** Retain creator/project attribution, CC BY 4.0 URI, source URI/release identity, requested IMGT and IMGT/GENE-DB citations, modification notice, disclaimer reference, and no-endorsement wording. |
| **Human constant-region records** (`human-bcr@1`) | GRCh38 / GENCODE open access / INSDC / NCBI reuse policies (31/33 exact match, 2 inferred terminal trims; GENCODE v31/v32 unconfirmed); accepted under `trust4-npm-rights-review-2026-12-03` | **Included (`APPROVED_FOR_PUBLIC_NPM`).** Retain GRCh38/GENCODE/INSDC/NCBI provenance, source ambiguity note, the two inferred trims as modifications, requested citations, attribution, and third-party-rights caveats. |
| **Mouse constant-region records** (`mouse-bcr@1`) | IMGT® CC BY 4.0 (all 51 alleles match a Dec 2021 IMGT/GENE-DB snapshot after dot removal; original gapped build unidentified); accepted under `trust4-npm-rights-review-2026-12-03` | **Included (`APPROVED_FOR_PUBLIC_NPM`).** Preserve exact gapped bytes, source credits, and modification notice. These are not V-QUEST records. |
| **Qualification corpus** (`qualification-natural-v1`) | Observed Antibody Space (OAS) CC BY 4.0 plus source-study attributions (`Mor et al. 2021`, `Alsoussi et al. 2020`) and selection/modification notices | **Excluded from npm.** Never distributed inside `@axonflux/cdr3po` or `@axonflux/cdr3po-wasm`. |
| **TRUST4 oracle evidence** | Upstream technical verification output, not a package dependency | **Excluded from npm.** Never distributed inside `@axonflux/cdr3po` or `@axonflux/cdr3po-wasm`. |

## Package Contents Boundary

From v1.4.0, all six npm packages publish under the `@axonflux` scope (previously
`@obenno` in v1.0.0–v1.3.0). The `@axonflux/cdr3po` launcher contains software
and notices only and defaults `CDR3PO_REFERENCES_DIR` to its
`@axonflux/cdr3po-wasm` dependency. Prebuilt native `cdr3po` executables
distributed in GitHub Release archives and the
`@axonflux/cdr3po-{linux,darwin,win32}-*` platform packages embed the same
deterministic gzip-compressed `human-bcr@1` and `mouse-bcr@1` reference packs
and manifest, and travel with `LICENSE`, `LICENSES.md`, and `NOTICE`. The MIT
software license remains strictly limited to code; embedded biological reference
bytes retain the component terms above.

The `@axonflux/cdr3po-wasm` SDK contains only software, TypeScript
declarations, compiled WebAssembly (`cdr3po.wasm`), package documentation,
notices (`LICENSE`, `LICENSES.md`, `NOTICE`, `README.md`), the canonical
reference manifest (`references/manifest.json`), and the two checksum-pinned
compressed reference packs (`human-bcr@1.fa.gz`, `mouse-bcr@1.fa.gz`). Raw
FASTA inputs, qualification corpora, oracle outputs, upstream downloads, and
rights-research captures are excluded from npm.

For the complete component-level rights review
(`trust4-npm-rights-review-2026-12-03`), see `docs/reference-publication-gate.md`
and `docs/research/trust4-reference-redistribution.md` in the source repository.
