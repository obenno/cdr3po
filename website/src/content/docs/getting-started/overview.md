---
title: cdr3po interfaces and scope
description: Learn how cdr3po builds on TRUST4, cite the original paper, check the scope of the v1.1.10 comparison and choose an interface.
---

cdr3po compares one immune receptor nucleotide sequence with the reference you select. It reports V, D, J and C gene calls and a junction when it can locate one. You assess the sequence quality, choose the reference and interpret the result using what you know about the sample.

You can [run the CLI](/cdr3po/guides/rust-and-cli/) or embed the same Rust engine [natively](/cdr3po/guides/rust-library/) or through [JavaScript and WebAssembly](/cdr3po/getting-started/installation/).

## TRUST4 acknowledgment and citation

cdr3po is an independent Rust reimplementation of the standalone V(D)J annotator in [TRUST4](https://github.com/liulab-dfci/TRUST4). If you use cdr3po in your research, please cite the original work by Li Song and colleagues:

> Li Song, David Cohen, Zhangyi Ouyang, Yang Cao, Xihao Hu and X. Shirley Liu. TRUST4: immune repertoire reconstruction from bulk and single-cell RNA-seq data. *Nature Methods* **18**, 627–630 (2021). DOI: [10.1038/s41592-021-01142-2](https://doi.org/10.1038/s41592-021-01142-2).

When reporting your results, include the cdr3po version and build, reference pack or digest, organism and locus. See [comparison data credits](/cdr3po/reference/compatibility-profiles/#attribution-and-citation) and [software licenses](/cdr3po/reference/licensing-and-notices/#software-licenses) for attribution details.

## Choosing a reference

:::caution[Research use only]
cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
:::

Use `human-bcr` for human B-cell receptor sequences or `mouse-bcr` for mouse sequences. Both profiles include `IGH`, `IGK` and `IGL`. You can also [supply your own reference FASTA](/cdr3po/guides/reference-packs/).

Selecting `human-bcr` tells cdr3po which genes to search. A match cannot establish that the sample came from a human. Choose the profile or custom reference that matches your sample.

See [how to read the output](/cdr3po/reference/output-format/) and [how the release tests compare cdr3po with TRUST4](/cdr3po/reference/compatibility-profiles/#how-release-testing-works).

## The three JavaScript entry points

Starting in 1.4.0, `@axonflux/cdr3po-wasm` provides the SDK and `@axonflux/cdr3po` launches the CLI (previously `@obenno/cdr3po-wasm` and `@obenno/cdr3po` in 1.3.0). [Check the migration instructions](/cdr3po/getting-started/installation/#migrate-from-120) before upgrading. The SDK lets you read limits or classify an error without loading a reference or starting WebAssembly. Only the two factories initialize an annotator.

| Import | When to use it | After initialization |
|---|---|---|
| `@axonflux/cdr3po-wasm` | Types, profiles, limits, error helpers | No initialization or annotation |
| `@axonflux/cdr3po-wasm/direct` | Node.js or Bun scripts, or an existing background thread | `annotate()` returns a record synchronously, blocking the caller during alignment |
| `@axonflux/cdr3po-wasm/worker` | Interactive browser applications or a bounded Bun queue | `annotate()` returns a promise. One Worker handles requests in submission order |

```mermaid
flowchart TD
    A{"Run annotation?"} -->|No| ROOT["Package root<br/>Types and metadata"]
    A -->|Yes| B{"Where should alignment run?"}
    B -->|On this thread| D["/direct<br/>Synchronous call"]
    B -->|In a Worker| W["/worker<br/>Asynchronous queue"]
```

Both factories return promises. Reuse the annotator while the reference stays the same and call `dispose()` on teardown. Since 1.2.0, you can import the error helpers and shared record types from the same entry point as the factory. The root exports remain available.

## Supported targets

The [standalone download](/cdr3po/getting-started/installation/#native-cli-downloads) embeds both BCR packs in a single `cdr3po` binary and runs without a compiler or package manager. The [npm launcher](/cdr3po/getting-started/installation/#native-cli-with-npm) also provides both packs automatically.

| Target | Distribution | Guide |
|---|---|---|
| Node.js ≥22, Bun ≥1.4 | ESM package with WASM and two packs | [Direct Annotator](/cdr3po/guides/direct-annotator/) |
| Browser with module Workers, Bun ≥1.4 | Same package, with HTTP hosting for browsers | [Worker Annotator](/cdr3po/guides/worker-annotator/) |
| Native shell | Prebuilt `cdr3po` and `compare-trust4` for Linux, macOS or Windows | [Native CLI](/cdr3po/guides/rust-and-cli/) |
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
