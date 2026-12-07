---
title: Overview
description: What cdr3po does, its validated BCR scope, the three JavaScript entry points, supported targets, and system architecture.
---

**cdr3po** is a standalone V(D)J sequence annotation engine written in Rust and compiled to both native binaries and WebAssembly. It reproduces the standalone annotation behavior of [TRUST4](https://github.com/liulab-dfci/TRUST4) `v1.1.10` (`4032f90b`) and returns structured, provenance-tracked JSON across every supported runtime.

:::caution[Research Use Only]
cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
:::

---

## Qualification Scope Summary

Before using cdr3po on biological sequences, review what is formally validated in `v1.1.0` and what remains unqualified:

| Input Scope | Status in `v1.1.0` | Behavior |
|---|---|---|
| **Human BCR** (`human-bcr` profile + known `human` `IGH`, `IGK`, or `IGL`) | **Qualified** | Verified against TRUST4 `v1.1.10` across 20 AIRR fields; output carries `qualification.status = "qualified"` |
| **Mouse BCR** (`mouse-bcr` profile + known `mouse` `IGH`, `IGK`, or `IGL`) | **Qualified** | Verified against TRUST4 `v1.1.10` across 20 AIRR fields; output carries `qualification.status = "qualified"` |
| **Unspecified organism/locus** (bare sequence string or omitted scope) | **Unqualified** | Annotates normally; output explicitly marks `reason = "SCOPE_UNVERIFIED"` |
| **Custom FASTA or gzip reference** | **Unqualified** | Strictly validated and hash-identified; output explicitly marks `reason = "CUSTOM_REFERENCE"` |
| **TCR loci** (`TRA`, `TRB`, `TRD`, `TRG`) or mismatched organism under a BCR profile | **Rejected** | Fails fast with typed `PROFILE_SCOPE_MISMATCH` error instead of returning an invalid claim |
| **Reverse-oriented queries, mouse/IGK/IGL ambiguity, other organisms** | **Unqualified** | Outside `v1.1.0` formal oracle qualification |
| **TRUST4 read extraction, assembly, CDR3 imputation, and Perl scripts** | **Not ported** | cdr3po covers the standalone single-sequence annotation path only |

---

## The Three JavaScript Entry Points: What, Why, and How to Choose

The `@obenno/cdr3po` npm package deliberately exposes **three separate entry points** instead of one monolithic import:

1. **`@obenno/cdr3po` (Metadata, Types & Error Helpers — Zero Runtime Overhead)**
   - **What it is:** A side-effect-free entry point exporting TypeScript types, frozen profile and reference descriptors, numeric limits, and error-checking utilities.
   - **Why it exists:** Shared libraries, UI components, and validation helpers frequently need types, limit constants, or error classification without triggering WebAssembly downloads, network requests, or worker bundling.
2. **`@obenno/cdr3po/direct` (In-Thread WebAssembly — Synchronous Annotation)**
   - **What it is:** Loads WebAssembly and your chosen germline reference asynchronously once, then executes each annotation **synchronously** on the current thread.
   - **Why it exists:** Server-side scripts, CLI utilities, and backend pipelines in Node.js (`>= 22`) and Bun (`>= 1.4`) benefit from simple synchronous calls without message-passing overhead—and standard Node.js does not implement the browser `Worker` global.
3. **`@obenno/cdr3po/worker` (Off-Main-Thread WebAssembly — Asynchronous FIFO Queue)**
   - **What it is:** Spawns a dedicated ES module Web Worker that owns the annotation engine and processes requests asynchronously in strict first-in, first-out (FIFO) order with bounded queue capacity.
   - **Why it exists:** Sequence alignment is CPU-bound. Running it on a browser's main thread freezes scrolling, clicks, and rendering; isolating it in a worker keeps interactive web applications responsive and makes cancellation/teardown immediate.

### How to Choose

```mermaid
flowchart TD
    Q1{"What do you need?"}
    Q1 -->|"Types, constants, or error helpers"| ROOT["@obenno/cdr3po<br/>Zero side effects<br/>No WASM loaded"]
    Q1 -->|"Run V(D)J annotation"| Q2{"Where does your code run?"}
    Q2 -->|"Browser UI / interactive web app"| WORKER["@obenno/cdr3po/worker<br/>Async FIFO worker<br/>Keeps UI responsive"]
    Q2 -->|"Node.js >= 22 or Bun script"| DIRECT["@obenno/cdr3po/direct<br/>Async init<br/>Sync annotate()"]
    Q2 -->|"Shell pipeline or Rust app"| NATIVE["cdr3po CLI / Rust crate<br/>Native compiled binary"]
```

| Entry Point | Supported Runtimes | Initialization | Annotation Call | Best For |
|---|---|---|---|---|
| `@obenno/cdr3po` | Node `>= 22`, Bun `>= 1.4`, Browsers | None (instant) | N/A | Shared types, error guards, profile/limit inspection |
| `@obenno/cdr3po/direct` | Node `>= 22`, Bun `>= 1.4`, Browsers | Asynchronous | **Synchronous** | Node.js services, Bun scripts, batch jobs, non-UI workers |
| `@obenno/cdr3po/worker` | Browsers, Bun `>= 1.4` *(not standard Node.js)* | Asynchronous | **Asynchronous (FIFO)** | Interactive browser apps and bounded background queues |

---

## Supported Targets

| Target | Distribution | Typical Use Case |
|---|---|---|
| **JavaScript / TypeScript (WebAssembly)** | `@obenno/cdr3po` on npm (ESM-only, zero runtime dependencies) | Web applications, Node.js services, Bun scripts |
| **Native Rust Library** | `cdr3po` crate (built from source via pinned Pixi workspace) | High-throughput native Rust pipelines |
| **Native Command-Line Interface** | `cdr3po` and `compare-trust4` binaries | Shell pipelines, batch scripting, TRUST4 parity audits |

---

## How It Works (Architecture)

Every target shares **one Rust annotation engine**. Native Rust, CLI, Direct WebAssembly, and Worker WebAssembly adapters are thin transport layers around that single engine, guaranteeing identical results, limits, and error codes everywhere.

```mermaid
flowchart TB
    subgraph CORE["Shared Rust Core"]
        direction LR
        IN["1. Input & Checks<br/>Query · SHA-256<br/>Resource limits"]
        ENG["2. TRUST4 Engine<br/>v1.1.10 alignment<br/>V/D/J/C & CDR3"]
        OUT["3. Output<br/>Deterministic JSON<br/>Qualification"]
        IN --> ENG --> OUT
    end

    CORE --> RUST["Native Rust<br/>Library"]
    CORE --> CLI["Native CLI<br/>JSON & stderr"]
    CORE --> WASM["WebAssembly<br/>Single runtime"]

    WASM --> DIRECT["@obenno/cdr3po/direct<br/>Sync · Node / Bun"]
    WASM --> WORKER["@obenno/cdr3po/worker<br/>Async FIFO · Browser"]
```

### Core Design Principles

1. **One biological implementation across every runtime:** Native binaries, Node.js, Bun, and browsers never diverge because none of the adapters reimplement sequence preparation, FASTA parsing, or alignment logic.
2. **Explicit provenance and transparent boundaries:** Every result records the exact reference digest, algorithm baseline, and whether the annotation falls inside the formally qualified scope—never silently overstating biological validity.
3. **Predictable safety and resource bounds:** Strict input ceilings, deterministic checksum verification, and structured error codes protect host applications from malformed files, truncated transfers, or runaway memory usage.
4. **Clean resource lifecycle with no manual memory management:** JavaScript callers never allocate or free WebAssembly pointers; a single synchronous, idempotent `dispose()` call cleanly releases runtime memory and terminates background workers.

---

## Next Steps

- **Install `@obenno/cdr3po` or build from source:** [Installation](/cdr3po/getting-started/installation/)
- **Run end-to-end examples:** [Quick Start](/cdr3po/getting-started/quickstart/)
- **Inspect output JSON & TRUST4 AIRR columns:** [Output Format & Field Reference](/cdr3po/reference/output-format/)
- **Integrating with an AI coding agent?** [Agent Integration Guide](/cdr3po/agents/)
