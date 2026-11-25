# Component Licenses and Rights Status

cdr3po is a research-only project and is not validated for clinical diagnosis
or treatment. This file separates software licenses from biological-data rights;
the MIT license does **not** relicense biological reference records.

| Component | License or rights basis | Package treatment |
|---|---|---|
| cdr3po Rust, JavaScript, TypeScript, and WebAssembly software | cdr3po MIT License in `LICENSE` | Included. Retain the MIT notice. |
| Adapted TRUST4 software behavior and source-aligned implementation | TRUST4 MIT License reproduced in `NOTICE`; pinned baseline `v1.1.10` commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` | Included as modified software. Retain upstream attribution and the modification/source-alignment record. |
| IMGT-derived V/D/J reference records | Current IMGT terms and historical applicability are still under authorized written-clarification review | **Not included in this tracer.** External redistribution remains blocked. |
| Human coordinate-derived constant-region records | GRCh38/GENCODE/INSDC provenance is recorded, but exact release/component rights closure remains pending | **Not included in this tracer.** External redistribution remains blocked. |
| Mouse constant-region and divergent records | Exact source/transformation and component authority are not closed for every record | **Not included in this tracer.** External redistribution remains blocked. |
| `qualification-natural-v1` corpus and source downloads | OAS CC BY 4.0 plus source-study attribution and modification/selection notices | Not included. Selected rows, donor values, source downloads, and row-level outputs remain in controlled storage. |
| TRUST4 oracle inputs and outputs | Controlled technical evidence, not a redistributable package component | Not included. |

The installable issue-#7 tracer contains software, generated declarations,
WebAssembly bytes, documentation, and notices only. It contains no exact
historical Reference Pack sidecar. `human-bcr@1` and `mouse-bcr@1` descriptors
are metadata describing the intended profiles, not bundled data or publication
authorization.

See `docs/reference-publication-gate.md` in the source repository for the
component-specific evidence and approval conditions that must be satisfied
before any future package containing exact Reference Pack bytes may be uploaded
or distributed.
