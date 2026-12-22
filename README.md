# cdr3po

cdr3po annotates one immune receptor nucleotide sequence at a time. The Rust library, CLI, and JavaScript package use the same Rust implementation of the [TRUST4 v1.1.10 standalone annotation path](https://github.com/liulab-dfci/TRUST4/commit/4032f90b82b3cca6d56aaa7645cc7ee51dd3889c) to report gene calls, junctions, and reference provenance.

> **Research use only.** cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

**Analysts:** [Run the CLI with a toy reference](#run-the-cli-with-a-toy-reference) · [Read the output](https://obenno.github.io/cdr3po/reference/output-format/)

**Developers:** [Node.js and Bun](#annotate-with-nodejs-or-bun) · [Browser Worker](https://obenno.github.io/cdr3po/guides/browser-integration/) · [Rust library](https://obenno.github.io/cdr3po/guides/rust-library/) · [All documentation](https://obenno.github.io/cdr3po/)

## What the evidence covers

`qualified` describes compatibility with a particular TRUST4 comparison. A short sequence can return `qualified` and still have no junction. Matching a sample to the selected profile is the caller's responsibility; optional `organism` and `locus` scope fields may be supplied independently or omitted without changing annotation output.

| Input | Evidence or behavior |
|---|---|
| Natural, forward-oriented A/C/G/T queries with the matching `human-bcr` or `mouse-bcr` profile and reference | Human and mouse B-cell receptors (BCR), loci `IGH`, `IGK`, `IGL`; `organism` and `locus` scope flags are optional |
| Ambiguous bases | Evidence only for human `IGH` (`human-bcr` with locus `IGH`) and a forward result (`revComp: "F"`) |
| Reverse-oriented input or a sample from another organism | Outside the evidence. You must verify the original orientation and organism; cdr3po cannot infer them. |
| Reverse result (`revComp: "T"`) or ambiguity outside forward human `IGH` | `unqualified`: `OUTSIDE_QUALIFIED_SCOPE` on qualified profiles |
| Custom reference | `unqualified`: `CUSTOM_REFERENCE` |
| Supplied organism or locus conflicts with the selected BCR profile | `PROFILE_SCOPE_MISMATCH` instead of a record |

**Upgrading to v1.3.0 (profile revision 5, pending qualification):** v1.3.0 drops required `organism`+`locus` pairing across Rust, WASM, JavaScript, and CLI to match standalone TRUST4 ergonomics and retires `SCOPE_UNVERIFIED`. Optional `organism` and `locus` values are still validated against the selected profile (`PROFILE_SCOPE_MISMATCH` on conflict). Reverse results and ambiguity without a forward human `IGH` result continue to report `OUTSIDE_QUALIFIED_SCOPE` on qualified builds. Check the original orientation of your input separately. See [profiles, exact packs, invocation and comparison evidence](https://obenno.github.io/cdr3po/reference/compatibility-profiles/).

## Choose an interface

Choose by where you want alignment to run. The npm package is ESM-only. Separate imports let you inspect metadata without starting WebAssembly or a Worker.

| Task | Entry point | How it runs |
|---|---|---|
| Check types, profiles, limits or errors | `@obenno/cdr3po` | No file access, network requests or engine startup on import |
| Annotate in Node.js ≥22 or a Bun ≥1.4 script | `@obenno/cdr3po/direct` | Async setup, synchronous `annotate()` on the calling thread |
| Keep a browser UI responsive or queue work in Bun ≥1.4 | `@obenno/cdr3po/worker` | Async setup and calls; one module Worker, FIFO, 64 pending by default |
| Inspect one query in a shell | `cdr3po` | Build from source; add `--record` for provenance with custom FASTA |
| Reuse a reference in native code | Rust `AnnotationRuntime` | Build from source; call `annotate()` once per query |

```mermaid
flowchart TD
    Q{"Where do you need results?"} -->|Shell| CLI["Native CLI"]
    Q -->|Rust| LIB["AnnotationRuntime"]
    Q -->|JavaScript| JS{"Run alignment?"}
    JS -->|No| ROOT["Package root"]
    JS -->|On this thread| D["/direct"]
    JS -->|In a Worker| W["/worker"]
```

## Run the CLI with a toy reference

On `linux-64`, install [Pixi](https://pixi.sh/) and run these commands from the repository root. The first build needs network access or cached toolchain and crate dependencies. The synthetic FASTA is in Git. You do not need the npm package or a reference download for this example.

```bash
pixi run --locked build
./target/release/cdr3po --record \
  ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG \
  tests/fixtures/trust4_port_toy.fa
```

Check `result.queryLength` (`81`), `result.vCall.id` (`IGHV-port*01`) and `result.junction.aminoAcids` (`WIWLQWWYHLWDVW`). The reference is custom, so `provenance.qualification.reason` is `CUSTOM_REFERENCE`. For verified pack paths, split FASTA, exit codes and `jq` examples, see the [native CLI reference](https://obenno.github.io/cdr3po/guides/rust-and-cli/).

## Annotate with Node.js or Bun

In a JavaScript project with npm registry access or a populated cache, use Node.js ≥22 with npm or Bun ≥1.4. Choose one install command:

```bash
npm install --save-exact @obenno/cdr3po@1.3.0
```

```bash
bun add --exact @obenno/cdr3po@1.3.0
```

Save the example as `annotate.mjs` and run `node annotate.mjs` or `bun annotate.mjs`. The package includes both reference packs. Load a pack once and reuse the annotator for subsequent queries.

```js
import { isCdr3poError } from "@obenno/cdr3po";
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

let annotator;
try {
  annotator = await createDirectAnnotator({
    reference: { kind: "profile", profile: "human-bcr" },
  });
  const { result, provenance } = annotator.annotate("CAGGTGCAGCTGGTGGAGTCTGGG");
  console.log(result.vCall?.id, result.junction, provenance.qualification.status);
} catch (err) {
  if (isCdr3poError(err)) console.error(err.code, err.operation);
  throw err;
} finally {
  annotator?.dispose();
}
```

Expected output for this short fragment on the current pending v1.3.0 build (qualified v1.3.0 releases report `qualified`):

```text
IGHV3-11*01 null unqualified
```

For a browser, use the [runnable module Worker example](https://obenno.github.io/cdr3po/guides/browser-integration/). Keep the JavaScript modules and WASM from the same build. Serve `.fa.gz` files as `application/gzip` without `Content-Encoding: gzip` so the engine receives the bytes it verifies.

## Read or export a record

`cdr3po.annotation/2` contains a checked `result` and its `provenance`. Query coordinates are **1-based and inclusive** on `result.airr.sequence`. A missing call is `null`; an absent AIRR string is `""`. Keep the JSON alongside any TSV export to retain the reference digest and qualification.

- [Complete records, TRUST4 AIRR column mapping, export helper and citations](https://obenno.github.io/cdr3po/reference/output-format/)
- [Input limits and typed errors](https://obenno.github.io/cdr3po/reference/contracts-and-limits/) · [Troubleshooting](https://obenno.github.io/cdr3po/troubleshooting/)
- Offline package guides: [Direct](docs/direct-annotator.md) · [Worker](docs/worker-annotator.md) · [Reference packs](docs/reference-packs.md)

## How the adapters share one engine

Rust verifies the reference, prepares the query, runs alignment and checks the result. JavaScript loads assets and manages the lifetime of the WebAssembly instance. Worker adds queueing and host-side validation.

```mermaid
flowchart TB
    N["Rust library and CLI"] --> R["Rust annotation runtime"]
    D["Direct"] --> W["WebAssembly"]
    B["Worker"] --> W
    W --> R
    R --> A["Gene calls and junction"]
    R --> P["Reference and qualification"]
```

## Use cdr3po with an AI agent

Use an agent with Node.js ≥22 and npm. The [npm package](https://www.npmjs.com/package/@obenno/cdr3po) includes WASM and both reference packs. This prompt authorizes a temporary install if needed. For application changes, use the [developer integration prompt](https://obenno.github.io/cdr3po/agents/developer-integration/).

```text
Use @obenno/cdr3po@1.3.0 from the npm registry. If missing or unverified,
install it now in a fresh temporary directory. Leave my project unchanged.
Report the installed version and path. Before asking for input, use
@obenno/cdr3po/direct to annotate CAGGTGCAGCTGGTGGAGTCTGGG
with human-bcr.
Report the V call. Say “Ready” only for IGHV3-11*01; otherwise explain and stop.

Then annotate my sequence. Ask only for missing input or reference (do not ask
for locus or chain type if unknown; pass unspecified scope).
Never reuse demo metadata or guess scope. Show calls, junction,
productivity, warnings and qualification limits in a chat table.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

See [example results](https://obenno.github.io/cdr3po/agents/), the [Markdown index](https://obenno.github.io/cdr3po/llms.txt) or the [full documentation](https://obenno.github.io/cdr3po/llms-full.txt).

## Development and licensing

From a source checkout, run `pixi run --locked validate` for the offline project checks. For the documentation site, use Node.js 24 and run `npm ci` then `npm run build` inside `website/`. See the [repository documentation map](https://github.com/obenno/cdr3po/blob/dev/docs/README.md) for design records and release evidence.

The [MIT license](LICENSE) covers cdr3po software. The adapted TRUST4 software and biological reference data have separate notices. The MIT software license does not relicense the reference packs. Retain [NOTICE](NOTICE) and [LICENSES.md](LICENSES.md) with the distribution.
