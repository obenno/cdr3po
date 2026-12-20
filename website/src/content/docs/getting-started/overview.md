---
title: cdr3po interfaces and scope
description: Learn how cdr3po builds on TRUST4, cite the original paper, check the scope of the v1.1.10 comparison and choose an interface.
---

cdr3po assigns V, D, J and C gene segments to a single immune receptor nucleotide sequence and reports a junction when it can locate one. Analysts can [run the CLI](/cdr3po/guides/rust-and-cli/), and developers can embed the same Rust engine [natively](/cdr3po/guides/rust-library/) or through [JavaScript and WebAssembly](/cdr3po/getting-started/installation/).

## TRUST4 acknowledgment and citation

cdr3po is an independent Rust reimplementation of the standalone V(D)J annotator in [TRUST4](https://github.com/liulab-dfci/TRUST4). If you use cdr3po in your research, please cite the original work by Li Song and colleagues:

> Li Song, David Cohen, Zhangyi Ouyang, Yang Cao, Xihao Hu and X. Shirley Liu. TRUST4: immune repertoire reconstruction from bulk and single-cell RNA-seq data. *Nature Methods* **18**, 627–630 (2021). DOI: [10.1038/s41592-021-01142-2](https://doi.org/10.1038/s41592-021-01142-2).

When reporting your results, include the cdr3po version and build, reference pack or digest, organism and locus. See [comparison data credits](/cdr3po/reference/compatibility-profiles/#attribution-and-citation) and [software licenses](/cdr3po/reference/licensing-and-notices/#software-licenses) for attribution details.

## Qualification scope summary

:::caution[Research use only]
cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
:::

cdr3po v1.1.0 matched the standalone TRUST4 `v1.1.10` annotator on all 20 compared fields in the [release comparison](/cdr3po/reference/compatibility-profiles/). A Compatibility Profile binds an organism and loci to an exact Reference Pack and comparison method. The caller supplies the organism and locus. A gene call cannot establish either one.

| Input or task | What to expect |
|---|---|
| Natural forward A/C/G/T input, human or mouse `IGH`, `IGK`, `IGL` | Covered with the matching `human-bcr` or `mouse-bcr` profile, pack and known scope |
| Ambiguous input | Evidence only for forward human `IGH` with `revComp: "F"` |
| Reverse input or result, other organisms, other ambiguity | Outside the comparison evidence |
| Built-in profile without known scope | An unqualified record with `SCOPE_UNVERIFIED` |
| Custom FASTA | An unqualified record with `CUSTOM_REFERENCE` |
| Mismatched human/mouse scope or T-cell receptor locus under a BCR profile | `PROFILE_SCOPE_MISMATCH` |
| Read extraction, assembly or partial CDR3 imputation | Outside the standalone annotation path |

**The v1.1.0 package reports profile status.** A record can say `qualified` even when a particular input falls outside the evidence. The development checkout adds [result-level checks](/cdr3po/reference/compatibility-profiles/#released-package-and-development-checkout). Neither build verifies the original orientation of the sample.

## The three JavaScript entry points

The package separates metadata from execution so you can read limits or classify an error without loading a reference or starting WebAssembly. Only the two factories initialize an annotator.

| Import | When to use it | After initialization |
|---|---|---|
| `@obenno/cdr3po` | Types, profiles, limits, error helpers | No initialization or annotation |
| `@obenno/cdr3po/direct` | Node.js or Bun scripts, or an existing background thread | `annotate()` returns a record synchronously, blocking the caller during alignment |
| `@obenno/cdr3po/worker` | Interactive browser applications or a bounded Bun queue | `annotate()` returns a promise. One Worker handles requests in submission order |

```mermaid
flowchart TD
    A{"Run annotation?"} -->|No| ROOT["Package root<br/>Types and metadata"]
    A -->|Yes| B{"Where should alignment run?"}
    B -->|On this thread| D["/direct<br/>Synchronous call"]
    B -->|In a Worker| W["/worker<br/>Asynchronous queue"]
```

Both factories return promises. Reuse the annotator while the reference stays the same and call `dispose()` on teardown. For v1.1.0, import `isCdr3poError` and shared record types from the root.

## Supported targets

Use the npm package for JavaScript, or build the native targets from source. The [installation guide](/cdr3po/getting-started/installation/) lists the files and tools for each path.

| Target | Distribution | Guide |
|---|---|---|
| Node.js ≥22, Bun ≥1.4 | ESM package with WASM and two packs | [Direct Annotator](/cdr3po/guides/direct-annotator/) |
| Browser with module Workers, Bun ≥1.4 | Same package, with HTTP hosting for browsers | [Worker Annotator](/cdr3po/guides/worker-annotator/) |
| Native shell | `cdr3po` and `compare-trust4` binaries built with Pixi on `linux-64` | [Native CLI](/cdr3po/guides/rust-and-cli/) |
| Rust application | Local crate dependency | [Rust library](/cdr3po/guides/rust-library/) |

## How the shared engine works

Rust loads and verifies one reference, prepares one query at a time and checks the resulting annotation. Reusing a reference saves initialization work. Earlier calls do not influence later gene assignments.

```mermaid
flowchart TB
    N["CLI or Rust library"] --> R["Rust annotation runtime"]
    D["Direct"] --> W["WebAssembly"]
    Q["Worker queue"] --> W
    W --> R
    R --> C["Check reference and query"]
    C --> A["Align and assign genes"]
    A --> O["Checked result<br/>and provenance"]
```

The JavaScript adapters manage assets and lifetimes. The Worker host also validates returned records, so moving alignment off the main thread still requires some work on the caller. Transport errors such as a full queue apply only to that adapter.

Run the [quick start](/cdr3po/getting-started/quickstart/) to compare a missing junction with a called one, or use the [output reference](/cdr3po/reference/output-format/) to interpret your own record.
