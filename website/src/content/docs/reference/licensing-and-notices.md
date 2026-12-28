---
title: Licensing & Notices
description: Software MIT license, third-party biological reference pack notices (IMGT CC BY 4.0, GRCh38/GENCODE/INSDC), and research-only use limitation.
---

The 1.4.0 SDK `@axonflux/cdr3po-wasm` and prebuilt native `cdr3po` release binaries (in GitHub Release archives and `@axonflux/cdr3po-*` npm platform packages) include both software and the deterministic gzip-compressed `human-bcr@1` and `mouse-bcr@1` reference packs (`"license": "SEE LICENSE IN LICENSES.md"`). The `@axonflux/cdr3po` launcher also depends on the SDK for its reference directory. The standalone Rust crate (`Cargo.toml`) covers software source code only under the MIT License and does not bundle the reference packs.

:::caution[Research Use Only]
cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
:::

## Software Licenses

- **`cdr3po` software (Rust, JavaScript, TypeScript, and WebAssembly):** Released under the MIT License — see [`LICENSE`](https://github.com/obenno/cdr3po/blob/v1.4.0/LICENSE).
- **Adapted TRUST4 standalone annotation path (`v1.1.10`, commit `4032f90b`):** Copyright (c) 2018 Li Song, X. Shirley Liu. The [v1.4.0 software notice](https://github.com/obenno/cdr3po/blob/v1.4.0/NOTICE) reproduces the MIT license in full.

cdr3po is an independent project. No affiliation or endorsement is implied. For research publications, see the [TRUST4 acknowledgment and citation](/cdr3po/getting-started/overview/#trust4-acknowledgment-and-citation).

> **Important:** The MIT software license applies exclusively to source code and compiled binaries. It does **not** relicense or override the reuse terms of bundled biological reference data.

## Bundled Reference Pack Notices

Both exact reference packs (`human-bcr@1` and `mouse-bcr@1`) were reviewed and approved for public npm distribution under review record `trust4-npm-rights-review-2026-12-03` (`PUBLICATION_STATUS = "APPROVED_FOR_PUBLIC_NPM"`). Redistribution requires retaining all attribution, modification, provenance-uncertainty, and no-endorsement notices recorded in [`LICENSES.md`](https://github.com/obenno/cdr3po/blob/v1.4.0/LICENSES.md) and [`NOTICE`](https://github.com/obenno/cdr3po/blob/v1.4.0/NOTICE):

| Component | Pack(s) | License / Reuse Basis | Required Notices |
|---|---|---|---|
| **IMGT-derived V/D/J records** (`imgt-derived-vdj`) | `human-bcr@1`, `mouse-bcr@1` | CC BY 4.0 (`Copyright 1995-2026 IMGT®, Marie-Paule Lefranc, IGH/Université de Montpellier/CNRS`) | Retain IMGT attribution, CC BY 4.0 URI, IMGT terms/warranty URI, requested IMGT citations (Lefranc et al. NAR 2015; Lefranc Front Immunol 2014; Lefranc et al. NAR 2009; Giudicelli et al. NAR 2005), modification notice, and no-endorsement/trademark notice |
| **Human coordinate-derived C records** (`human-coordinate-derived-c`) | `human-bcr@1` | GRCh38 (`GCA_000001405.15`) / GENCODE / INSDC / NCBI genomic reuse | 31/33 exact genomic match; 2 inferred terminal trims (`TRAC` -2 bp, `IGHM` -3 bp); GENCODE v31 vs v32 unconfirmed; third-party rights caveats; not covered by IMGT license |
| **Mouse C records** (`mouse-c`) | `mouse-bcr@1` | CC BY 4.0 (51 alleles matching Dec 2021 IMGT/GENE-DB snapshot after dot removal) | Original gapped build unidentified; exact historical gapped bytes preserved; retain IMGT attribution, modification, and no-endorsement notices |

## Excluded Artifacts

The SDK excludes qualification corpora, TRUST4 oracle outputs, full upstream downloads and rights-research captures. The repository separately includes a [compressed golden comparison bundle](https://github.com/obenno/cdr3po/tree/v1.4.0/qualification/oracle/golden) for regression checks. Package approval does not cover redistribution of the qualification material.

Downstream redistributors must preserve `LICENSE`, `LICENSES.md`, `NOTICE`, and `README.md` alongside the package.
