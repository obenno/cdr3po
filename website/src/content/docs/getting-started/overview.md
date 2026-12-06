---
title: Overview
description: Architecture, supported targets, and exact compatibility boundaries of cdr3po v1.1.0.
---

**cdr3po** is a product-neutral Rust reimplementation of the standalone [TRUST4](https://github.com/liulab-dfci/TRUST4) `v1.1.10` V(D)J annotation path (`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`).

Instead of reimplementing biological logic per runtime, cdr3po concentrates all reference handling, query preparation, limit enforcement, alignment, CDR3 inference, provenance assembly, and contract checking inside one deep Rust module: **`AnnotationRuntime`**.

:::caution[Research Use Only]
cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
:::

## Architecture at a Glance

```text
             ┌──────────────────────────────────────┐
             │      Rust Core: AnnotationRuntime    │
             │  • iupac-query-preparation/1         │
             │  • runtime-limits/2 (8,192 B query)  │
             │  • gzip + SHA-256 + strict FASTA     │
             │  • TRUST4 v1.1.10 standalone port    │
             │  • cdr3po.annotation/2 + provenance  │
             └───────┬──────────┬──────────┬────────┘
                     │          │          │
        ┌────────────▼──┐  ┌────▼────┐  ┌──▼──────────────────────┐
        │  Native Rust  │  │  CLI    │  │  WASM Retained Runtime  │
        │  cdr3po lib   │  │ cdr3po  │  │  (internal ABI only)    │
        └───────────────┘  └─────────┘  └──────────┬──────────────┘
                                                   │
                              ┌────────────────────┴────────────────────┐
                              │                                         │
                   ┌──────────▼───────────┐                ┌────────────▼───────────┐
                   │ @obenno/cdr3po/direct│                │ @obenno/cdr3po/worker  │
                   │ async init, sync run │                │ FIFO queue, browser/Bun│
                   └──────────────────────┘                └────────────────────────┘
```

### Design Invariants

1. **One biological core:** Native Rust, CLI, Direct WASM, and Worker WASM invoke the same `AnnotationRuntime` implementation and are verified against identical fixtures and oracle outputs.
2. **No host-product policy in the engine:** Downstream review state, UI lifecycle, privacy policy, and application envelopes stay outside `cdr3po`.
3. **Explicit provenance and uncertainty:** Every `cdr3po.annotation/2` record states the algorithm baseline, reference pack or custom SHA-256, policy versions, and whether the run is `qualified` or `unqualified` (with a machine-readable `reason`).
4. **No raw WASM memory management:** Package consumers interact with typed `createDirectAnnotator` / `createWorkerAnnotator` handles and synchronous `dispose()`, never allocator pointers.

## Supported Targets (`v1.1.0`)

| Target | Entry Point | Runtime / Environment | Annotation Mode |
|---|---|---|---|
| **JS/TS Metadata Root** | `@obenno/cdr3po` | Node `>= 22`, Bun `>= 1.4`, Browser | Side-effect-free constants, types, `Cdr3poError` |
| **Direct WASM** | `@obenno/cdr3po/direct` | Node `>= 22`, Bun `>= 1.4`, Browser | Async init, **synchronous** `annotate()`, sync `dispose()` |
| **Worker WASM** | `@obenno/cdr3po/worker` | Browser (module workers), Bun `>= 1.4` | Async init, **async FIFO** `annotate()` (`maxPending=64`), sync `dispose()` |
| **Native Rust Library** | `cdr3po` crate | Rust `1.98.*` (pinned Pixi workspace) | `AnnotationRuntime::load` + `annotate` |
| **Native CLI** | `cdr3po`, `compare-trust4` | Linux/native binary from source | Custom combined/split FASTA or verified pack mode |

## Qualification Scope Summary

| Scope | Status in `v1.1.0` |
|---|---|
| `human-bcr` (`human-bcr@1`) + known `human` `IGH`/`IGK`/`IGL` | **`qualified`** (`cdr3po-1.1.0-bcr-qualification-2026-12-06`) |
| `mouse-bcr` (`mouse-bcr@1`) + known `mouse` `IGH`/`IGK`/`IGL` | **`qualified`** (`cdr3po-1.1.0-bcr-qualification-2026-12-06`) |
| Built-in profile + `{ kind: "unspecified" }` scope | **`unqualified`** (`SCOPE_UNVERIFIED`) |
| Custom FASTA or custom gzip reference (any scope) | **`unqualified`** (`CUSTOM_REFERENCE`) |
| Built-in BCR profile + TCR (`TRA`/`TRB`/`TRD`/`TRG`) or wrong organism | **Rejected** (`PROFILE_SCOPE_MISMATCH`) |
| Reverse-oriented queries (`rev_comp=T`), mouse ambiguity, IGK/IGL ambiguity | **Unqualified** |
| TRUST4 `ImputeCDR3`, `--imgtAdditionalGap`, read extraction/assembly, Perl scripts | **Not ported** |

## Where to Go Next

- **Install `@obenno/cdr3po` or build Rust/CLI:** [Installation](/cdr3po/getting-started/installation/)
- **Run your first annotation:** [Quick Start](/cdr3po/getting-started/quickstart/)
- **Need exact schemas, limits, or error codes?** [Contracts, Limits & Errors](/cdr3po/reference/contracts-and-limits/)
- **Integrating with an AI coding agent?** [Agent Integration Guide](/cdr3po/agents/)
