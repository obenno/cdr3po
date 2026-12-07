# cdr3po

**V(D)J sequence annotation in Rust and WebAssembly**, source-aligned to the standalone [TRUST4](https://github.com/liulab-dfci/TRUST4) `v1.1.10` annotation path.

One Rust core (`AnnotationRuntime`) powers the native Rust crate, native CLI, Node.js/Bun Direct WASM adapter, and browser Module Worker adapter—producing identical `cdr3po.annotation/2` JSON records with explicit provenance and typed `cdr3po.error/1` errors everywhere.

- **Docs:** [obenno.github.io/cdr3po](https://obenno.github.io/cdr3po/) · **Agent Docs:** [`llms.txt`](https://obenno.github.io/cdr3po/llms.txt) · [`llms-full.txt`](https://obenno.github.io/cdr3po/llms-full.txt) · [`agents.md`](https://obenno.github.io/cdr3po/agents.md)
- **Package:** `@obenno/cdr3po` (ESM-only, zero runtime dependencies, Node `>= 22`, Bun `>= 1.4`, modern browsers)

> **Research Use Only:** cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

---

## Install

```bash
npm install @obenno/cdr3po   # Node.js >= 22 or browser bundlers
bun add @obenno/cdr3po       # Bun >= 1.4
```

Building the native Rust library or `cdr3po` CLI from source uses the pinned [Pixi](https://pixi.sh/) workspace:

```bash
pixi run build
pixi run annotate "ATGC..." reference.fa
```

### Choose the Right Entry Point

All targets execute the exact same Rust `AnnotationRuntime` and return the same `cdr3po.annotation/2` JSON contract. They differ only in **runtime compatibility, threading model, and what gets loaded**:

| Entry point | Runtime | Execution & threading | What it loads | When to use |
|---|---|---|---|---|
| `@obenno/cdr3po` | Node `>= 22`, Bun `>= 1.4`, Browser | Pure constants, types, `Cdr3poError`, `isCdr3poError` | **Nothing** (side-effect-free, tree-shakeable) | Shared helpers, type imports, error handling, reading `RUNTIME_LIMITS` or `COMPATIBILITY_PROFILES` without bundling WASM or workers |
| `@obenno/cdr3po/direct` | Node `>= 22`, Bun `>= 1.4`, Browser | Async `createDirectAnnotator()`, **synchronous** `annotate()`, sync `dispose()` | Loads `cdr3po.wasm` + reference pack in the **current thread** | **Default for Node.js**, Bun scripts, server workers, or small batch jobs where blocking the calling thread is fine |
| `@obenno/cdr3po/worker` | Browser (module workers), Bun `>= 1.4` *(not standard Node.js)* | Async `createWorkerAnnotator()`, **async FIFO** `annotate()` (`maxPending=64`), sync `dispose()` | Spawns one ES module `Worker` (`worker-runtime.js`) + host validator | **Default for browser UIs** (keeps rendering responsive off the main thread) and bounded async queues in Bun |
| `cdr3po` CLI / `cdr3po` crate | Native binary / Rust (`1.98.*`) | Native compiled Rust (`AnnotationRuntime::load` + `annotate`) | No WASM overhead; direct native execution | Shell pipelines, HPC/batch workflows, or Rust applications |

> **Why not `/worker` in Node.js?** `@obenno/cdr3po/worker` uses the Web Standard `new Worker(..., { type: "module" })` API supported by browsers and Bun `>= 1.4`. Standard Node.js does not expose that global constructor—use `@obenno/cdr3po/direct` in Node.js (or wrap `/direct` inside Node `worker_threads` if you need a custom thread pool).

---

## Using cdr3po with an AI Coding Agent

If you use **Claude Code, Cursor, Codex, Antigravity, OpenCode, or Copilot** to integrate `@obenno/cdr3po`, paste one of the prompts below directly into your agent. It gives the agent the exact docs URLs and every non-negotiable integration constraint up front.

### Copy-Paste Prompt (Node.js / Bun)

```text
Integrate `@obenno/cdr3po` into this project for BCR V(D)J annotation.
Before writing code, read the official agent docs:
- https://obenno.github.io/cdr3po/agents.md
- https://obenno.github.io/cdr3po/guides/direct-annotator.md
- https://obenno.github.io/cdr3po/reference/contracts-and-limits.md
(Or read `node_modules/@obenno/cdr3po/README.md` and `node_modules/@obenno/cdr3po/docs/direct-annotator.md` offline.)

Follow these exact rules:
1. Use `@obenno/cdr3po/direct` in Node.js (>= 22) or Bun (>= 1.4). `createDirectAnnotator()` is async; `annotator.annotate()` is synchronous.
2. Load built-in profiles via `{ reference: { kind: "profile", profile: "human-bcr" | "mouse-bcr" } }`.
3. Pass explicit caller scope `{ sequence, scope: { kind: "known", organism: "human" | "mouse", locus: "IGH" | "IGK" | "IGL" } }` so `record.provenance.qualification.status === "qualified"`.
4. Always call `annotator.dispose()` in `finally` / teardown (synchronous, idempotent).
5. Handle failures with `isCdr3poError(err)` and branch on `err.code` (never `err.message`). Treat `RUNTIME_TERMINATED` and `ANNOTATOR_DISPOSED` as terminal.
6. Keep query inputs <= 32,768 raw UTF-8 bytes (<= 8,192 bytes prepared) and preserve the research-only / non-clinical limitation in UI and docs.
```

### Copy-Paste Prompt (Browser App / Vite)

```text
Integrate `@obenno/cdr3po/worker` into this browser app so V(D)J annotation runs off the main thread.
Before writing code, read the official agent docs:
- https://obenno.github.io/cdr3po/agents.md
- https://obenno.github.io/cdr3po/guides/worker-annotator.md
- https://obenno.github.io/cdr3po/guides/browser-integration.md
- https://obenno.github.io/cdr3po/reference/contracts-and-limits.md
(Or read `node_modules/@obenno/cdr3po/docs/worker-annotator.md` offline.)

Follow these exact rules:
1. Use `createWorkerAnnotator({ reference: { kind: "profile", profile: "human-bcr" | "mouse-bcr" }, maxPending: 64, locateAsset })`. Both init and `annotate()` return Promises.
2. Serve `cdr3po.wasm` as `application/wasm` and `*.fa.gz` packs as `application/gzip` WITHOUT `Content-Encoding: gzip` (Rust verifies the exact gzip SHA-256 and decompresses inside WASM).
3. Keep `npm/dist/*.js` sibling files together so `worker-runtime.js` resolves via `new URL("./worker-runtime.js", import.meta.url)`, and allow `'wasm-unsafe-eval'` + `worker-src 'self'` in CSP.
4. Pass explicit `scope: { kind: "known", organism, locus }` for qualified BCR output; handle `WORKER_CAPACITY_EXCEEDED`, `PROFILE_SCOPE_MISMATCH`, and terminal `WORKER_TERMINATED` / `WORKER_PROTOCOL_ERROR` via `isCdr3poError(err)` + `err.code`.
5. Call `annotator.dispose()` on component unmount / `pagehide` to terminate the worker cleanly.
6. Display or preserve the notice that cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

---

## Human Usage Recipes

### 1. Annotate a BCR Sequence in Node.js or Bun (`@obenno/cdr3po/direct`)

```ts
import { isCdr3poError } from "@obenno/cdr3po";
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
});

try {
  const record = annotator.annotate({
    sequence: "CAGGTGCAGCTGGTGGAGTCTGGG...",
    scope: { kind: "known", organism: "human", locus: "IGH" },
  });

  console.log({
    vCall: record.result.vCall?.id,
    dCall: record.result.dCall?.id,
    jCall: record.result.jCall?.id,
    junctionAa: record.result.junction?.aminoAcids,
    productive: record.result.junction?.productive,
    vIdentity: record.result.airr.vIdentity,
    qualification: record.provenance.qualification,
  });
} catch (err) {
  if (isCdr3poError(err)) {
    // Always branch on err.code (cdr3po.error/1), never err.message
    console.error(err.code, err.operation, err.details);
  }
  throw err;
} finally {
  annotator.dispose(); // synchronous and idempotent
}
```

#### Example Output (`cdr3po.annotation/2` JSON) & TRUST4 AIRR Field Mapping

Unlike TRUST4's tabular TSV files (`annotator --outputFormat 1`), `cdr3po` returns a typed, validated **`cdr3po.annotation/2` JSON** object with **1-based inclusive** coordinates (`queryStart`, `queryEnd`, `referenceStart`, `referenceEnd`) and deterministic provenance:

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

**How `cdr3po` JSON maps to TRUST4's 20 AIRR TSV columns (`--outputFormat 1`):**

| TRUST4 AIRR TSV Column | `cdr3po` JSON Path (`record.result.*`) | Notes / Semantics |
|---|---|---|
| `sequence` | `airr.sequence` | Prepared uppercase query sequence (length = `queryLength`) |
| `rev_comp` | `revComp` | `"F"`, `"T"`, or `""` |
| `v_call`, `d_call`, `j_call`, `c_call` | `vCall?.id`, `dCall?.id`, `jCall?.id`, `cCall?.id` | Germline allele ID (or `null` when unassigned); `vCall`..`cCall` also include 1-based inclusive query/reference coordinates |
| `v_cigar`, `d_cigar`, `j_cigar`, `c_cigar` | `airr.vCigar`, `airr.dCigar`, `airr.jCigar`, `airr.cCigar` | Alignment CIGAR strings (`""` when unassigned) |
| `sequence_alignment`, `germline_alignment` | `airr.sequenceAlignment`, `airr.germlineAlignment` | IMGT-gapped query and germline alignments |
| `cdr1`, `cdr2` | `airr.cdr1`, `airr.cdr2` | Nucleotide CDR1 / CDR2 substrings (`""` if absent) |
| `junction`, `junction_aa`, `productive` | `junction?.sequence`, `junction?.aminoAcids`, `junction?.productive` | Conserved-anchor CDR3 junction (`productive` is `boolean \| null` in JSON vs `"T"`/`"F"`/`""` in AIRR TSV) |
| `v_identity`, `j_identity` | `airr.vIdentity`, `airr.jIdentity` | Two-decimal percent string `"0.00"`..`"100.00"` or `""` |
| `complete_vdj` | `airr.completeVdj` | `"T"`, `"F"`, or `""` |

- **Output format references:** [cdr3po Output Format & Field Reference](https://obenno.github.io/cdr3po/reference/output-format/) · [TRUST4 `v1.1.10` Output Format Docs](https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/README.md#output) · [AIRR Rearrangement TSV Specification](https://docs.airr-community.org/en/stable/datarep/rearrangements.html) · [cdr3po Contracts, Limits & Errors](https://obenno.github.io/cdr3po/reference/contracts-and-limits/)

### 2. Run Off the Main Thread in a Browser or Bun (`@obenno/cdr3po/worker`)

```ts
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";

const annotator = await createWorkerAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
  maxPending: 64, // default 64, allowed 1..=65,536; strict FIFO queue
  locateAsset: (asset) => {
    if (asset === "wasm") return new URL("./assets/cdr3po/cdr3po.wasm", document.baseURI);
    return new URL(`./assets/cdr3po/references/${asset}.fa.gz`, document.baseURI);
  },
});

const record = await annotator.annotate({
  sequence: "CAGGTGCAGCTGGTGGAGTCTGGG...",
  scope: { kind: "known", organism: "human", locus: "IGH" },
});

// Dispose synchronously on unmount / pagehide to terminate the worker
window.addEventListener("pagehide", () => annotator.dispose());
```

**Browser static-hosting checklist:**
- Serve `cdr3po.wasm` as `application/wasm` and `*.js` as `text/javascript; charset=utf-8`.
- Serve `human-bcr@1.fa.gz` and `mouse-bcr@1.fa.gz` as `application/gzip` **without `Content-Encoding: gzip`** (auto-decompression breaks Rust's SHA-256 verification).
- CSP needs `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, and `connect-src 'self'`.
- Full Vite example: [Browser Integration Guide](https://obenno.github.io/cdr3po/guides/browser-integration/) (`examples/browser/` in source checkout).

### 3. Annotate with a Custom Reference FASTA / Gzip

```ts
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const fastaBytes = new TextEncoder().encode(combinedVdjFasta);
const annotator = await createDirectAnnotator({
  reference: { kind: "custom", bytes: fastaBytes, encoding: "fasta" }, // or "gzip"
});

const record = annotator.annotate("CAGGTGCAGCTGGTGGAGTCTGGG...");
// record.provenance.qualification => { status: "unqualified", evidenceId: null, reason: "CUSTOM_REFERENCE" }
annotator.dispose();
```

### 4. Native CLI & Rust Library

```bash
# Verified profile mode (emits cdr3po.annotation/2 JSON; errors emit cdr3po.error/1 JSON on stderr)
cdr3po \
  --profile human-bcr \
  --reference-pack human-bcr@1.fa.gz \
  --manifest references/manifest.json \
  --organism human \
  --locus IGH \
  "CAGGTGCAGCTGGTGGAGTCTGGG..."

# Custom combined V/D/J/C FASTA (add --record for cdr3po.annotation/2)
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

## Agent Quick Reference (Contracts, Scope & Limits)

*Context pointers for AI agents — fetch only the raw `.md` page needed:*
- **Task decision tree & invariants:** [`https://obenno.github.io/cdr3po/agents.md`](https://obenno.github.io/cdr3po/agents.md)
- **All schemas, 21 error codes & ceilings:** [`https://obenno.github.io/cdr3po/reference/contracts-and-limits.md`](https://obenno.github.io/cdr3po/reference/contracts-and-limits.md)
- **Index / single-file bundle:** [`llms.txt`](https://obenno.github.io/cdr3po/llms.txt) · [`llms-small.txt`](https://obenno.github.io/cdr3po/llms-small.txt) · [`llms-full.txt`](https://obenno.github.io/cdr3po/llms-full.txt)
- **Offline in npm package:** [docs/direct-annotator.md](docs/direct-annotator.md) · [docs/worker-annotator.md](docs/worker-annotator.md) · [docs/reference-packs.md](docs/reference-packs.md)

### Scope → Qualification Matrix

| Reference | Caller `scope` | Behavior |
|---|---|---|
| `human-bcr` (`human-bcr@1`) | `{ kind: "known", organism: "human", locus: "IGH" \| "IGK" \| "IGL" }` | `qualification.status = "qualified"` (`cdr3po-1.1.0-bcr-qualification-2026-12-06`) |
| `mouse-bcr` (`mouse-bcr@1`) | `{ kind: "known", organism: "mouse", locus: "IGH" \| "IGK" \| "IGL" }` | `qualification.status = "qualified"` (`cdr3po-1.1.0-bcr-qualification-2026-12-06`) |
| Built-in BCR profile | Omitted / string shorthand / `{ kind: "unspecified" }` | `qualification.status = "unqualified"`, `reason = "SCOPE_UNVERIFIED"` |
| Built-in BCR profile | Wrong organism or TCR (`TRA`/`TRB`/`TRD`/`TRG`) | Throws `Cdr3poError` with `code: "PROFILE_SCOPE_MISMATCH"` |
| Custom FASTA / gzip | Any | `qualification.status = "unqualified"`, `reason = "CUSTOM_REFERENCE"` |

### Hard Limits (`runtime-limits/2`) & Query Policy (`iupac-query-preparation/1`)

- **Query preparation (Rust-owned):** strips ECMAScript whitespace, uppercases `ACGTRYSWKMBDHVN`, maps any other non-whitespace scalar to `N`, rejects empty queries (`QUERY_REQUIRED`). Ambiguity letters follow pinned TRUST4 `v1.1.10` rules (only `N` is a global alignment wildcard).
- **Ceilings:** `32,768` B raw UTF-8 query transport · `8,192` B prepared query · `65,536` B gzip reference pack · `524,288` B raw FASTA · `2,048` records · `380,000` total reference bases · `publicBatchSize = 1` · Worker `maxPending` default `64` (max `65,536`, 30s startup deadline).
- **Common error codes (`err.code`):** `QUERY_REQUIRED`, `QUERY_INVALID`, `RESOURCE_LIMIT_EXCEEDED`, `PROFILE_SCOPE_MISMATCH`, `ASSET_LOAD_FAILED`, `REFERENCE_INTEGRITY_MISMATCH`, `WORKER_CAPACITY_EXCEEDED`, `ANNOTATOR_DISPOSED` (recreate annotator on `RUNTIME_TERMINATED`, `WORKER_TERMINATED`, `WORKER_PROTOCOL_ERROR`).

---

## Qualified Scope & Non-Claims

Compatibility claims are narrowly bound to **TRUST4 `v1.1.10`** (`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`, invoked with `--fasta --noImpute --outputFormat 1 -t 1`):
- **Qualified (`cdr3po-1.1.0-bcr-qualification-2026-12-06`):** `human-bcr` & `mouse-bcr` (rev 3) across `IGH`, `IGK`, `IGL` natural forward-oriented queries — **564 rows** (300 natural BCR + 264 Human IGH ambiguity) × 20 ordered AIRR fields × 4 interfaces × 2 runs = **90,240 comparisons, 0 mismatches**; 310 adapter mutants, **0 survivors**.
- **Explicitly unqualified / not ported:** TCR loci, other organisms, reverse-oriented queries (`rev_comp=T`), mouse/IGK/IGL ambiguity, custom references, unspecified scope, TRUST4 `ImputeCDR3`, `--imgtAdditionalGap`, read extraction/assembly, `run-trust4`, Perl scripts, and clinical use.

---

## Development & Verification

```bash
pixi run validate   # Full offline suite: Rust, WASM parity, 664 package tests, inventory, browser smoke
```

- Continuous TRUST4 `v1.1.10` golden oracle verification (564 rows × 20 AIRR fields across Direct, CLI, and Worker) runs in GitHub Actions (`.github/workflows/ci.yml`); see `qualification/oracle/golden/RUN_LOG.md` and `DEVELOPMENT.md` in a source checkout.

## Licensing & Notices

- **Software (`cdr3po` Rust/JS/TS/WASM & adapted TRUST4 standalone path):** MIT License ([LICENSE](LICENSE), [NOTICE](NOTICE)).
- **Bundled Reference Packs (`human-bcr@1`, `mouse-bcr@1`):** Mixed third-party biological data notices (IMGT® CC BY 4.0, GRCh38/GENCODE/INSDC reuse notices, attribution, modification, and no-endorsement clauses). See [LICENSES.md](LICENSES.md) and [NOTICE](NOTICE). MIT does not relicense biological reference data.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
