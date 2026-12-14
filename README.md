# cdr3po

**Standalone V(D)J immune receptor annotation in Rust and WebAssembly**, aligned with the standalone annotation path of [TRUST4](https://github.com/liulab-dfci/TRUST4) `v1.1.10`.

cdr3po compiles one shared Rust annotation engine to native binaries and WebAssembly so browsers, Node.js, Bun, CLI pipelines, and native Rust applications produce identical, provenance-tracked JSON results and structured errors.

- **Documentation:** [obenno.github.io/cdr3po](https://obenno.github.io/cdr3po/) · **Output Format:** [Field Reference & Citations](https://obenno.github.io/cdr3po/reference/output-format/)
- **For AI Agents:** [`llms.txt`](https://obenno.github.io/cdr3po/llms.txt) · [`llms-full.txt`](https://obenno.github.io/cdr3po/llms-full.txt) · [`agents.md`](https://obenno.github.io/cdr3po/agents.md)
- **npm Package:** `@obenno/cdr3po` (ESM-only, zero runtime dependencies, Node `>= 22`, Bun `>= 1.4`, modern browsers)

> **Research Use Only:** cdr3po is for research use only and is not validated for clinical diagnosis or treatment. Built-in qualification in `v1.1.0` covers natural forward-oriented human and mouse BCR sequences (`IGH`, `IGK`, `IGL`).

---

## Qualified Scope at a Glance

| Input Scope | Status in `v1.1.0` | Result |
|---|---|---|
| Human BCR (`human-bcr` + known `human` `IGH` / `IGK` / `IGL`) | **Qualified** | Verified against TRUST4 `v1.1.10` across all 20 AIRR fields (`qualification.status = "qualified"`) |
| Mouse BCR (`mouse-bcr` + known `mouse` `IGH` / `IGK` / `IGL`) | **Qualified** | Verified against TRUST4 `v1.1.10` across all 20 AIRR fields (`qualification.status = "qualified"`) |
| Unspecified scope (bare string or `{ kind: "unspecified" }`) | **Unqualified** | Annotates normally with `qualification.reason = "SCOPE_UNVERIFIED"` |
| Custom FASTA or gzip reference | **Unqualified** | Strictly validated and hash-identified with `qualification.reason = "CUSTOM_REFERENCE"` |
| TCR (`TRA`, `TRB`, `TRD`, `TRG`) or wrong organism under a BCR profile | **Rejected** | Throws typed `PROFILE_SCOPE_MISMATCH` error |
| Reverse-oriented queries, mouse/IGK/IGL ambiguity, other organisms | **Unqualified** | Outside `v1.1.0` formal oracle qualification |

In v1.1.0, the status describes the profile and declared scope. The development build also returns `unqualified` with `reason: "OUTSIDE_QUALIFIED_SCOPE"` and no evidence ID for reverse results (`revComp: "T"`) and for ambiguous queries unless they have a human IGH forward result (`revComp: "F"`). Supply forward-oriented input; the runtime cannot establish the original orientation.

---

## Install

```bash
npm install @obenno/cdr3po   # Node.js >= 22 or browser bundlers
bun add @obenno/cdr3po       # Bun >= 1.4
```

Native Rust and CLI builds use the pinned [Pixi](https://pixi.sh/) workspace:

```bash
pixi run build
pixi run annotate "ATGC..." reference.fa
```

---

## The Three JavaScript Entry Points: What, Why, and How to Choose

`@obenno/cdr3po` deliberately provides **three separate entry points** so applications never pay for WebAssembly or Web Workers they do not use:

1. **`@obenno/cdr3po` — Metadata, Types, and Error Helpers (Zero Overhead)**
   Exports TypeScript types, frozen profile/reference descriptors, runtime limits, and `isCdr3poError()`. Importing it has **zero side effects**—it never loads WebAssembly, fetches files, or spawns workers. Use it in shared utilities, type definitions, and UI code.
2. **`@obenno/cdr3po/direct` — In-Thread WebAssembly (Synchronous Annotation)**
   Initializes WebAssembly and your reference once asynchronously, then runs each annotation **synchronously** on the calling thread. Use it as the **default for Node.js (`>= 22`)**, Bun scripts, server workers, and batch pipelines (standard Node.js does not provide the browser `Worker` global).
3. **`@obenno/cdr3po/worker` — Module Worker WebAssembly (Asynchronous FIFO Queue)**
   Runs the annotation engine inside a dedicated ES module `Worker` with a bounded first-in, first-out queue (`maxPending = 64` by default). Use it as the **default for browser UIs** so CPU-bound alignment never freezes rendering, and for bounded async queues in Bun (`>= 1.4`).

| Entry Point | Runtimes | Initialization | `annotate()` | Best For |
|---|---|---|---|---|
| `@obenno/cdr3po` | Node `>= 22`, Bun `>= 1.4`, Browser | None | N/A | Types, metadata, limits, error guards |
| `@obenno/cdr3po/direct` | Node `>= 22`, Bun `>= 1.4`, Browser | Async | **Synchronous** | Node.js services, Bun scripts, batch jobs |
| `@obenno/cdr3po/worker` | Browser, Bun `>= 1.4` *(not standard Node.js)* | Async | **Async (FIFO)** | Browser UIs and bounded async queues |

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

---

## Using cdr3po with an AI Coding Agent

If you use **Claude Code, Cursor, Codex, Antigravity, OpenCode, or Copilot** to integrate `@obenno/cdr3po`, paste this prompt directly into your agent. It points the agent to the raw Markdown docs and enforces every non-negotiable rule for both Node.js/Bun and browser apps:

```text
Integrate `@obenno/cdr3po` into this project for BCR V(D)J annotation.
Before writing code, fetch and read:
- https://obenno.github.io/cdr3po/agents.md
- https://obenno.github.io/cdr3po/reference/output-format.md
- https://obenno.github.io/cdr3po/reference/contracts-and-limits.md
- For Node.js / Bun scripts: https://obenno.github.io/cdr3po/guides/direct-annotator.md
- For Browser apps / Vite: https://obenno.github.io/cdr3po/guides/worker-annotator.md and https://obenno.github.io/cdr3po/guides/browser-integration.md
(Offline fallback: read `node_modules/@obenno/cdr3po/README.md` and `node_modules/@obenno/cdr3po/docs/*.md`.)

Follow these exact rules:
1. Pick the entry point by runtime: `@obenno/cdr3po/direct` for Node.js (>= 22) or Bun scripts (async init, synchronous `annotate()`), `@obenno/cdr3po/worker` for browser UIs or Bun async queues (async init and `annotate()`, `maxPending=64` default), and `@obenno/cdr3po` for side-effect-free types/metadata/error helpers.
2. Load built-in profiles via `{ reference: { kind: "profile", profile: "human-bcr" | "mouse-bcr" } }`, pass explicit caller scope `{ sequence, scope: { kind: "known", organism: "human" | "mouse", locus: "IGH" | "IGK" | "IGL" } }`, and check `record.provenance.qualification` against the documented coverage limits.
3. In browsers, serve `cdr3po.wasm` as `application/wasm` and `*.fa.gz` packs as `application/gzip` WITHOUT `Content-Encoding: gzip` (Rust verifies the exact gzip SHA-256), keep `npm/dist/*.js` sibling files together for `worker-runtime.js`, and allow `'wasm-unsafe-eval'` + `worker-src 'self'` in CSP.
4. Always call synchronous idempotent `annotator.dispose()` in `finally`, component unmount, or `pagehide`.
5. Catch failures with `isCdr3poError(err)` and branch on `err.code` (never `err.message`); recreate the annotator on terminal errors (`RUNTIME_TERMINATED`, `WORKER_TERMINATED`, `WORKER_PROTOCOL_ERROR`, `ANNOTATOR_DISPOSED`).
6. Respect `runtime-limits/2` (<= 32,768 raw UTF-8 query bytes, <= 8,192 prepared bytes) and state that cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

---

## Usage Examples

### 1. Annotate Sequences in Node.js or Bun (`@obenno/cdr3po/direct`)

Initialize the annotator once and reuse it across multiple sequences for best performance:

```ts
import { isCdr3poError } from "@obenno/cdr3po";
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
});

const queries = [
  { id: "seq-1", locus: "IGH" as const, sequence: "CAGGTGCAGCTGGTGGAGTCTGGG" },
  { id: "seq-2", locus: "IGK" as const, sequence: "GACATCCAGATGACCCAGTCTCCA" },
];

try {
  for (const item of queries) {
    const record = annotator.annotate({
      sequence: item.sequence,
      scope: { kind: "known", organism: "human", locus: item.locus },
    });

    console.log(item.id, {
      vCall: record.result.vCall?.id,
      jCall: record.result.jCall?.id,
      junctionAa: record.result.junction?.aminoAcids,
      productive: record.result.junction?.productive,
      qualification: record.provenance.qualification.status,
    });
  }
} catch (err) {
  if (isCdr3poError(err)) {
    // Always branch on err.code (never err.message)
    console.error(err.code, err.operation, err.details);
  }
  throw err;
} finally {
  annotator.dispose(); // synchronous and idempotent
}
```

### 2. Off-Main-Thread Annotation in a Browser (`@obenno/cdr3po/worker`)

```ts
import { isCdr3poError } from "@obenno/cdr3po";
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";

const annotator = await createWorkerAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
  maxPending: 64,
  locateAsset: (asset) => {
    if (asset === "wasm") return new URL("./assets/cdr3po/cdr3po.wasm", document.baseURI);
    return new URL(`./assets/cdr3po/references/${asset}.fa.gz`, document.baseURI);
  },
});

try {
  const record = await annotator.annotate({
    sequence: "CAGGTGCAGCTGGTGGAGTCTGGG",
    scope: { kind: "known", organism: "human", locus: "IGH" },
  });
  console.log(record.result.vCall?.id, record.result.junction?.aminoAcids);
} catch (err) {
  if (isCdr3poError(err) && err.code === "WORKER_CAPACITY_EXCEEDED") {
    console.warn("Queue full; retry after pending annotations complete.");
  }
  throw err;
} finally {
  annotator.dispose();
}
```

**Static hosting checklist for browsers:**
- Serve `cdr3po.wasm` as `application/wasm` and `*.js` as `text/javascript; charset=utf-8`.
- Serve `human-bcr@1.fa.gz` and `mouse-bcr@1.fa.gz` as `application/gzip` **without `Content-Encoding: gzip`** so the browser does not auto-decompress bytes before checksum verification.
- Include `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, and `connect-src 'self'` in your Content Security Policy.
- Full Vite & static hosting guide: [Browser & Static Hosting](https://obenno.github.io/cdr3po/guides/browser-integration/).

### 3. Custom Reference FASTA or Gzip

```ts
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const fastaBytes = new TextEncoder().encode(combinedVdjFasta);
const annotator = await createDirectAnnotator({
  reference: { kind: "custom", bytes: fastaBytes, encoding: "fasta" }, // or "gzip"
});

try {
  const record = annotator.annotate("CAGGTGCAGCTGGTGGAGTCTGGG...");
  console.log(record.provenance.qualification);
  // { status: "unqualified", evidenceId: null, reason: "CUSTOM_REFERENCE" }
} finally {
  annotator.dispose();
}
```

### 4. Native CLI & Rust Library

```bash
# Verified profile mode (always emits cdr3po.annotation/2 JSON; errors emit cdr3po.error/1 JSON on stderr)
cdr3po \
  --profile human-bcr \
  --reference-pack human-bcr@1.fa.gz \
  --manifest references/manifest.json \
  --organism human \
  --locus IGH \
  "CAGGTGCAGCTGGTGGAGTCTGGG..."

# Custom combined V/D/J/C FASTA (add --record for cdr3po.annotation/2 JSON)
cdr3po --record "CAGGTGCAGCTGGTGGAGTCTGGG..." combined-vdj.fa
```

```rust
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, Organism, ProfileId, ProfileSelection,
    QueryScopeEvidence, ReceptorLocus, ReferenceInput, ReferencePackManifest,
    RuntimeConfig, RuntimeLimitPolicyId,
};

let manifest = ReferencePackManifest::from_bytes(manifest_bytes)?;
let entry = manifest.entry_for_profile(ProfileId::HumanBcr)?;
let runtime = AnnotationRuntime::load(RuntimeConfig {
    reference: ReferenceInput::verified_pack(pack_gzip_bytes, entry),
    profile: ProfileSelection::BuiltIn(ProfileId::HumanBcr),
    limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
})?;
let record = runtime.annotate(AnnotationRequest {
    sequence: "CAGGTGCAGCTGGTGGAGTCTGGG...",
    scope: QueryScopeEvidence::Known { organism: Organism::Human, locus: ReceptorLocus::Igh },
})?;
```

---

## Output Format & TRUST4 AIRR Field Mapping

Unlike TRUST4's tabular TSV output (`annotator --outputFormat 1`), cdr3po returns a strongly typed **`cdr3po.annotation/2` JSON** record with **1-based inclusive** coordinates and deterministic provenance:

```json
{
  "schema": "cdr3po.annotation/2",
  "result": {
    "engine": "trust4-port",
    "queryLength": 360,
    "revComp": "F",
    "vCall": { "id": "IGHV3-23*01", "queryStart": 1, "queryEnd": 296, "referenceStart": 1, "referenceEnd": 296 },
    "dCall": { "id": "IGHD3-10*01", "queryStart": 302, "queryEnd": 318, "referenceStart": 7, "referenceEnd": 23 },
    "jCall": { "id": "IGHJ4*02", "queryStart": 321, "queryEnd": 360, "referenceStart": 9, "referenceEnd": 48 },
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
    "compatibilityProfile": { "id": "human-bcr", "revision": 3 },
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

| TRUST4 AIRR TSV Column | `cdr3po` JSON Path (`record.result.*`) | Notes |
|---|---|---|
| `sequence` | `airr.sequence` | Prepared uppercase query (`length === queryLength`) |
| `rev_comp` | `revComp` | `"F"`, `"T"`, or `""` |
| `v_call`, `d_call`, `j_call`, `c_call` | `vCall?.id`, `dCall?.id`, `jCall?.id`, `cCall?.id` | Germline allele ID (or `null`); call objects also include 1-based inclusive coordinates |
| `v_cigar`, `d_cigar`, `j_cigar`, `c_cigar` | `airr.vCigar`, `airr.dCigar`, `airr.jCigar`, `airr.cCigar` | Alignment CIGAR strings (`""` when unassigned) |
| `sequence_alignment`, `germline_alignment` | `airr.sequenceAlignment`, `airr.germlineAlignment` | IMGT-gapped alignments |
| `cdr1`, `cdr2` | `airr.cdr1`, `airr.cdr2` | Nucleotide CDR1 / CDR2 substrings (`""` if absent) |
| `junction`, `junction_aa`, `productive` | `junction?.sequence`, `junction?.aminoAcids`, `junction?.productive` | Conserved-anchor CDR3 (`productive` is `boolean \| null` vs `"T"`/`"F"`/`""` in TSV) |
| `v_identity`, `j_identity` | `airr.vIdentity`, `airr.jIdentity` | Two-decimal percentage `"0.00"`..`"100.00"` or `""` |
| `complete_vdj` | `airr.completeVdj` | `"T"`, `"F"`, or `""` |

- **Format specifications & citations:** [cdr3po Output Format & Field Reference](https://obenno.github.io/cdr3po/reference/output-format/) · [TRUST4 `v1.1.10` Output Format Docs](https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/README.md#output) · [AIRR Rearrangement Schema](https://docs.airr-community.org/en/stable/datarep/rearrangements.html) · [Contracts, Limits & Errors](https://obenno.github.io/cdr3po/reference/contracts-and-limits/)

---

## Hard Limits & Technical Reference

- **Query preparation:** Removes whitespace, uppercases `ACGTRYSWKMBDHVN`, maps any other non-whitespace character to `N`, and rejects empty queries (`QUERY_REQUIRED`). Ambiguity codes reproduce pinned TRUST4 `v1.1.10` behavior (only `N` is a global alignment wildcard).
- **Resource ceilings (`runtime-limits/2`):** `32,768` B raw UTF-8 query transport · `8,192` B prepared query · `65,536` B gzip reference pack · `524,288` B raw FASTA · `2,048` records · `380,000` total reference bases · `publicBatchSize = 1` · Worker `maxPending` default `64` (max `65,536`, 30 s startup timeout).
- **Verification evidence (`cdr3po-1.1.0-bcr-qualification-2026-12-06`):** 564 benchmark rows (300 natural forward BCR + 264 Human `IGH` ambiguity) × 20 AIRR fields × 4 interfaces × 2 deterministic runs = **90,240 comparisons, 0 mismatches** against TRUST4 `v1.1.10` (`4032f90b`); 310 adapter mutants, **0 survivors**.
- **In-package docs (offline):** [docs/direct-annotator.md](docs/direct-annotator.md) · [docs/worker-annotator.md](docs/worker-annotator.md) · [docs/reference-packs.md](docs/reference-packs.md).

---

## Development & Licensing

```bash
pixi run validate   # Full offline validation: Rust, WASM parity, 664 package tests, inventory, browser smoke
```

- **Software (`cdr3po` and adapted TRUST4 standalone annotation logic):** MIT License ([LICENSE](LICENSE), [NOTICE](NOTICE)).
- **Bundled Reference Packs (`human-bcr@1`, `mouse-bcr@1`):** Separately governed third-party biological reference data (IMGT® CC BY 4.0 and GRCh38/GENCODE/INSDC reuse notices). See [LICENSES.md](LICENSES.md) and [NOTICE](NOTICE). The MIT software license does not relicense biological reference data.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
