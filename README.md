# cdr3po

**Product-neutral V(D)J annotation in Rust and WebAssembly**, source-aligned to the standalone [TRUST4](https://github.com/liulab-dfci/TRUST4) `v1.1.10` annotation path.

One Rust core (`AnnotationRuntime`) drives the native Rust library, native CLI, Node.js/Bun Direct WASM adapter, and browser Module Worker adapter—producing deterministic `cdr3po.annotation/2` records with explicit provenance and typed `cdr3po.error/1` failures across every target.

- **Documentation:** [obenno.github.io/cdr3po](https://obenno.github.io/cdr3po/)
- **For AI Agents:** [`llms.txt`](https://obenno.github.io/cdr3po/llms.txt) · [`llms-full.txt`](https://obenno.github.io/cdr3po/llms-full.txt) · raw `.md` mirror on every docs page
- **Package:** `@obenno/cdr3po` `v1.1.0` (ESM-only, zero runtime dependencies, Node `>= 22`, Bun `>= 1.4`)

> **Research Use Only:** cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

---

## Install

### JavaScript / TypeScript (Node.js, Bun, Browser)

```bash
# npm
npm install @obenno/cdr3po

# Bun
bun add @obenno/cdr3po
```

`@obenno/cdr3po` ships three ESM entry points:

| Entry point | Purpose | Side effects |
|---|---|---|
| `@obenno/cdr3po` | Frozen metadata, profile/pack descriptors, `RUNTIME_LIMITS`, `Cdr3poError`, types | None (no WASM, fetch, or worker) |
| `@obenno/cdr3po/direct` | Async initialization, synchronous `annotate()`, synchronous idempotent `dispose()` | Loads WASM + reference on call |
| `@obenno/cdr3po/worker` | Module-worker FIFO async `annotate()` (`maxPending=64` default), browser & Bun | Spawns module worker on call |

### Native Rust & CLI (from source)

Use the pinned [Pixi](https://pixi.sh/) workspace (Rust `1.98.*`, `wasm32-unknown-unknown`, Node `24.*`, Bun `1.4.*`):

```bash
pixi run build
pixi run annotate "ATGC..." reference.fa
```

---

## Quick Start

### Direct Annotator (Node.js, Bun, or single-threaded JS)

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

  console.log(record.result.vCall?.id, record.result.junction?.aminoAcids);
  console.log(record.provenance.qualification);
  // { status: "qualified", evidenceId: "cdr3po-1.1.0-bcr-qualification-2026-12-06", reason: null }
} catch (err) {
  if (isCdr3poError(err)) {
    console.error(err.code, err.operation, err.details);
  }
  throw err;
} finally {
  annotator.dispose();
}
```

### Worker Annotator (Browser UI & Bun)

Keep annotation off the main thread with bounded FIFO queueing (`maxPending` defaults to `64`, max `65,536`):

```ts
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";

const annotator = await createWorkerAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
  maxPending: 64,
  locateAsset: (asset) => {
    if (asset === "wasm") return new URL("./assets/cdr3po.wasm", import.meta.url);
    return new URL(`./assets/references/${asset}.fa.gz`, import.meta.url);
  },
});

const record = await annotator.annotate({
  sequence: "CAGGTGCAGCTGGTGGAGTCTGGG...",
  scope: { kind: "known", organism: "human", locus: "IGH" },
});

// Dispose synchronously during pagehide / unmount to terminate the worker.
annotator.dispose();
```

> **Static hosting note:** Serve `.wasm` as `application/wasm` and `.fa.gz` reference packs as `application/gzip` **without** `Content-Encoding: gzip`—Rust verifies and decompresses the exact gzip bytes itself. See the [Browser Integration guide](https://obenno.github.io/cdr3po/guides/browser-integration/).

### Native CLI

```bash
# Verified profile mode (emits cdr3po.annotation/2 JSON; errors emit cdr3po.error/1 JSON on stderr)
cdr3po \
  --profile human-bcr \
  --reference-pack human-bcr@1.fa.gz \
  --manifest references/manifest.json \
  --organism human \
  --locus IGH \
  "CAGGTGCAGCTGGTGGAGTCTGGG..."

# Custom combined V/D/J/C FASTA (legacy AnnotationResult JSON; add --record for annotation/2)
cdr3po --record "CAGGTGCAGCTGGTGGAGTCTGGG..." combined-vdj.fa
```

### Native Rust Library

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
    scope: QueryScopeEvidence::Known {
        organism: Organism::Human,
        locus: ReceptorLocus::Igh,
    },
})?;
```

---

## Qualified Scope & Hard Limits

Compatibility claims are strictly scoped to the pinned upstream TRUST4 baseline **`v1.1.10`** (`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`, invoked with `--fasta --noImpute --outputFormat 1 -t 1`).

| Dimension | `v1.1.0` Qualified Scope (`cdr3po-1.1.0-bcr-qualification-2026-12-06`) |
|---|---|
| **Built-in profiles** | `human-bcr` (`human-bcr@1`, rev 3) and `mouse-bcr` (`mouse-bcr@1`, rev 3) |
| **Qualified loci** | `IGH`, `IGK`, `IGL` (natural forward-oriented nucleotide queries) |
| **Compared fields** | All 20 ordered AIRR fields (`sequence`, `rev_comp`, `v_call`..`c_call`, CIGARs, alignments, `cdr1`/`cdr2`, `junction`, `junction_aa`, `productive`, `v_identity`, `j_identity`, `complete_vdj`) |
| **Oracle evidence** | 564 rows (300 natural forward BCR + 264 Human IGH forward ambiguity) × 20 fields × 4 interfaces × 2 clean runs = **90,240 comparisons, 0 mismatches**; 310 adapter mutants, **0 survivors** |
| **Query preparation** | `iupac-query-preparation/1` (Rust-owned): strips ECMAScript whitespace, uppercases `ACGTRYSWKMBDHVN`, maps other non-whitespace Unicode scalars to `N`, rejects empty queries |
| **Runtime limits (`runtime-limits/2`)** | `8,192` B prepared query · `32,768` B raw UTF-8 transport · `65,536` B gzip pack · `524,288` B raw FASTA · `2,048` records · `380,000` total reference bases · `publicBatchSize = 1` |

### Explicitly Unqualified or Unsupported

- **Out-of-profile scope:** TCR loci (`TRA`, `TRB`, `TRD`, `TRG`) or mismatched organisms under a BCR profile fail with `PROFILE_SCOPE_MISMATCH`.
- **Unverified / custom runs:** `{ kind: "unspecified" }` scope yields `SCOPE_UNVERIFIED`; custom FASTA/gzip references yield `CUSTOM_REFERENCE`—neither inherits built-in profile qualification.
- **Unqualified biological regimes:** Reverse-oriented queries (`rev_comp=T`), mouse ambiguity, IGK/IGL ambiguity, and other organisms are not qualified in `1.1.0`.
- **Not ported from TRUST4:** `ImputeCDR3` (`--noImpute`), `--imgtAdditionalGap`, read extraction/assembly, `run-trust4`, and Perl post-processing scripts.
- **Non-clinical use:** Not validated for clinical diagnosis or treatment.

---

## Documentation Map

| Topic | Web Docs | Raw / Repo Source |
|---|---|---|
| **Full Documentation Site** | [obenno.github.io/cdr3po](https://obenno.github.io/cdr3po/) | `website/` |
| **AI Agent Index & Bundle** | [`llms.txt`](https://obenno.github.io/cdr3po/llms.txt) · [`llms-full.txt`](https://obenno.github.io/cdr3po/llms-full.txt) | Append `.md` to any docs route |
| **Direct Annotator (JS/WASM)** | [Direct Annotator Guide](https://obenno.github.io/cdr3po/guides/direct-annotator/) | [docs/direct-annotator.md](docs/direct-annotator.md) *(in npm package)* |
| **Worker Annotator (Browser/Bun)** | [Worker Annotator Guide](https://obenno.github.io/cdr3po/guides/worker-annotator/) | [docs/worker-annotator.md](docs/worker-annotator.md) *(in npm package)* |
| **Reference Packs & Assembly** | [Reference Packs Guide](https://obenno.github.io/cdr3po/guides/reference-packs/) | [docs/reference-packs.md](docs/reference-packs.md) *(in npm package)* |
| **Contracts, Schemas & Error Codes** | [Contracts & Limits Reference](https://obenno.github.io/cdr3po/reference/contracts-and-limits/) | [docs/compatibility-profiles.md](docs/compatibility-profiles.md) *(source checkout)* |
| **Browser Hosting & Example** | [Browser Integration Guide](https://obenno.github.io/cdr3po/guides/browser-integration/) | `docs/browser-example.md` · `examples/browser/` *(source checkout)* |
| **TRUST4 Port & Parity Evidence** | [Compatibility Profiles](https://obenno.github.io/cdr3po/reference/compatibility-profiles/) | `TRUST4_PORT.md` · `qualification/corpus/README.md` *(source checkout)* |

---

## Development & Verification

All offline build, parity, contract, package, and browser-smoke gates run in the pinned Pixi workspace:

```bash
# Run the complete offline validation suite
pixi run validate

# Common focused gates
pixi run test                    # Rust library, CLI, and contract tests
pixi run wasm-build              # Compile cdr3po.wasm
pixi run wasm-parity             # Native vs WASM parity check
pixi run package-build           # Build npm/dist ESM + declarations
pixi run package-test            # Direct & Worker package tests
pixi run worker-browser-smoke    # Localhost module-worker browser smoke
```

- Controlled biological inputs (exact reference sidecars, `qualification-natural-v1` natural queries, oracle outputs, and candidate tarballs) remain outside Git; see `qualification/corpus/README.md` and `docs/reference-packs.md` in a source checkout for deterministic local replay and controlled assembly.
- Build and preview the documentation website locally from `website/` (`npm install && npm run dev` / `npm run build`).
- See `DEVELOPMENT.md` for current engineering state and release history.

---

## Licensing & Notices

- **Software (`cdr3po` Rust/JS/TS/WASM & adapted TRUST4 standalone path):** MIT License ([LICENSE](LICENSE), [NOTICE](NOTICE)).
- **Bundled Reference Packs (`human-bcr@1`, `mouse-bcr@1`):** Mixed third-party biological data notices (IMGT® CC BY 4.0, GRCh38/GENCODE/INSDC reuse notices, attribution, modification, and no-endorsement clauses). See [LICENSES.md](LICENSES.md) and [NOTICE](NOTICE). The MIT software license does not relicense biological reference data.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
