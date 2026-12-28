# cdr3po

> **Scope change in v1.4.0:** All six npm packages move from `@obenno/*` to `@axonflux/*` (`@axonflux/cdr3po` for the native CLI and `@axonflux/cdr3po-wasm` for the JavaScript/TypeScript SDK). Runtime contracts and reference packs are unchanged from `1.3.0`. See the [v1.4.0 migration guide](https://github.com/obenno/cdr3po/blob/dev/docs/release-notes/v1.4.0.md).

cdr3po annotates one immune receptor nucleotide sequence at a time. The Rust library, CLI, and JavaScript package use the same Rust implementation of the [TRUST4 v1.1.10 standalone annotation path](https://github.com/liulab-dfci/TRUST4/commit/4032f90b82b3cca6d56aaa7645cc7ee51dd3889c) to report gene calls, junctions, and reference provenance.

> **Research use only.** cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

**Analysts:** [Check for native CLI downloads](https://github.com/obenno/cdr3po/releases) · [Run the CLI with a toy reference](#run-the-cli-with-a-toy-reference) · [Read the output](https://obenno.github.io/cdr3po/reference/output-format/)

**Developers:** [Node.js and Bun](#annotate-with-nodejs-or-bun) · [Browser Worker](https://obenno.github.io/cdr3po/guides/browser-integration/) · [Rust library](https://obenno.github.io/cdr3po/guides/rust-library/) · [All documentation](https://obenno.github.io/cdr3po/)

## Choose a reference

Match the reference to your sample and check sequence quality and original orientation. You interpret the calls. A short fragment can have a V call without a junction.

| Reference | Use for |
|---|---|
| `human-bcr` → `human-bcr@1` | Human B-cell receptor (BCR) sequences: `IGH`, `IGK`, `IGL` |
| `mouse-bcr` → `mouse-bcr@1` | Mouse BCR sequences: `IGH`, `IGK`, `IGL` |
| Custom | Your own [reference FASTA or pack](https://obenno.github.io/cdr3po/guides/reference-packs/#custom-references) |

The sequence and reference are enough. Match the profile or custom reference to your sample; cdr3po does not take organism or locus metadata or infer sample origin from hits.

**Release qualification** compares 20 AIRR fields against saved TRUST4 results for 300 natural, forward-oriented human and mouse BCR queries and 264 human `IGH` ambiguity cases with forward results. These [release tests](https://obenno.github.io/cdr3po/reference/compatibility-profiles/) cover the specified inputs and packs only. cdr3po assigns no biological validity to a sequence or annotation.

## Choose an interface

Use `@axonflux/cdr3po` for native commands and `@axonflux/cdr3po-wasm` for the ESM-only SDK. The SDK root lets you inspect metadata without starting WebAssembly or a Worker.

| Task | Entry point | How it runs |
|---|---|---|
| Check types, profiles, limits or errors | `@axonflux/cdr3po-wasm` | No file access, network requests or engine startup on import |
| Annotate in Node.js ≥22 or a Bun ≥1.4 script | `@axonflux/cdr3po-wasm/direct` | Async setup, synchronous `annotate()` on the calling thread |
| Keep a browser UI responsive or queue work in Bun ≥1.4 | `@axonflux/cdr3po-wasm/worker` | Async setup and calls; one module Worker, FIFO, 64 pending by default |
| Inspect one query in a shell | `cdr3po` | Choose an installed profile, a FASTA or a custom pack directory |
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

For the npm CLI, use Node.js ≥22 and npm with a writable global directory. Run `npm install -g @axonflux/cdr3po@1.4.0` and check `cdr3po --version`. The launcher uses the matching native package and resolves the reference packs from its SDK dependency. Keep npm optional dependencies enabled. Supported targets are Linux x64 and ARM64 (glibc 2.27+), macOS ARM64 and Windows x64.

For Linux x86-64 or ARM64 (glibc 2.27+), macOS ARM64 or Windows x64, [download and verify the prebuilt CLI](https://obenno.github.io/cdr3po/getting-started/installation/#native-cli-downloads) and place `cdr3po` and `compare-trust4` on your `PATH`. Prebuilt `cdr3po` binaries embed both `human-bcr@1` and `mouse-bcr@1`, so `cdr3po --profile human-bcr CAGGTGCAGCTGGTGGAGTCTGGG` works immediately from any directory. No Pixi, Rust, Node.js or npm installation is required.

**Optional source build:** To compile the CLI yourself on Linux x86-64, install [Pixi](https://pixi.sh/) and run these commands from the repository root. The first build needs network access or cached toolchain and crate dependencies. The synthetic FASTA is in Git.

```bash
pixi run --locked build
export PATH="$PWD/target/release:$PATH"
cdr3po --reference tests/fixtures/trust4_port_toy.fa \
  ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG
```

Check `result.queryLength` (`81`), `result.vCall.id` (`IGHV-port*01`) and `result.junction.aminoAcids` (`WIWLQWWYHLWDVW`). For this FASTA, `provenance.reference.kind` is `"custom"` and `provenance.reference.rawSha256` identifies the file bytes.

For built-in profiles with a source build (compiled without `CDR3PO_EMBED_REFERENCES_DIR`), supply the [matching SDK reference packs](https://obenno.github.io/cdr3po/guides/rust-and-cli/#verified-reference-pack) separately by setting `CDR3PO_REFERENCES_DIR` to the SDK's `references/` directory or placing them beside `references/manifest.json`. The CLI stops at the first manifest it finds. Run `cdr3po --profile human-bcr CAGGTGCAGCTGGTGGAGTCTGGG` or select `mouse-bcr` for a mouse sample.

For your own gzip pack and manifest, use `--references-dir DIR`. Add `--pack-id ID` if the directory's manifest lists multiple packs. Run `cdr3po --help` for all options or see the [native CLI reference](https://obenno.github.io/cdr3po/guides/rust-and-cli/) for examples and exit codes.

## Annotate with Node.js or Bun

In a JavaScript project with npm registry access or a populated cache, choose one install command. Use Node.js ≥22 with npm or Bun ≥1.4:

```bash
npm install --save-exact @axonflux/cdr3po-wasm@1.4.0
```

```bash
bun add --exact @axonflux/cdr3po-wasm@1.4.0
```

Save the example as `annotate.mjs` and run `node annotate.mjs` or `bun annotate.mjs`. The package includes both reference packs. Load a pack once and reuse the annotator for subsequent queries.

```js
import { isCdr3poError } from "@axonflux/cdr3po-wasm";
import { createDirectAnnotator } from "@axonflux/cdr3po-wasm/direct";

let annotator;
try {
  annotator = await createDirectAnnotator({
    reference: { kind: "profile", profile: "human-bcr" },
  });
  const { result, provenance } = annotator.annotate("CAGGTGCAGCTGGTGGAGTCTGGG");
  console.log(result.vCall?.id, result.junction, provenance.reference.packId);
} catch (err) {
  if (isCdr3poError(err)) console.error(err.code, err.operation);
  throw err;
} finally {
  annotator?.dispose();
}
```

Expected V call, junction and reference pack for this short fragment:

```text
IGHV3-11*01 null human-bcr@1
```

For a browser, use the [runnable module Worker example](https://obenno.github.io/cdr3po/guides/browser-integration/). Keep the JavaScript modules and WASM from the same build. Serve `.fa.gz` files as `application/gzip` without `Content-Encoding: gzip` so the engine receives the bytes it verifies.

## Read or export a record

`cdr3po.annotation/3` contains a checked `result` and its `provenance`. Positional CLI calls with FASTA files still return the legacy `cdr3po.annotation/1` result unless you pass `--record`. Query coordinates are **1-based and inclusive** on `result.airr.sequence`. A missing call is `null`; an absent AIRR string is `""`.

Keep the JSON alongside any TSV export. `cdr3po.annotation-provenance/2` records `cdr3poVersion`, `algorithm`, `trust4Baseline`, policies, profile and reference identity (`reference.packId` and `reference.rawSha256`).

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
    R --> P["Reference and query provenance"]
```

## Use cdr3po with an AI agent

Use an agent with Node.js ≥22, npm and a writable temporary directory. The [SDK package](https://www.npmjs.com/package/@axonflux/cdr3po-wasm) includes WASM and both reference packs. This prompt authorizes a temporary install if needed. For application changes, use the [developer integration prompt](https://obenno.github.io/cdr3po/agents/developer-integration/).

```text
Use Node.js ≥22 and @axonflux/cdr3po-wasm@1.4.0 to annotate my sequence.
If missing locally, install it with npm in a fresh temporary directory.
Leave my project unchanged. If unavailable, stop and report the error.
Use the installed SDK README.md and docs/direct-annotator.md for guidance.
Report the installed version and path. Before asking for input, use
@axonflux/cdr3po-wasm/direct to annotate CAGGTGCAGCTGGTGGAGTCTGGG
with human-bcr.
Report the V call. Say “Ready” only for IGHV3-11*01; otherwise explain and stop.

Then annotate my sequence. Ask only for missing input or reference.
Show calls, junction, productivity, warnings and reference identity in a chat
table. Leave biological interpretation to me. Dispose of each annotator after use.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

See [example results](https://obenno.github.io/cdr3po/agents/), the [Markdown index](https://obenno.github.io/cdr3po/llms.txt) or the [full documentation](https://obenno.github.io/cdr3po/llms-full.txt).

## Development and licensing

From a source checkout, run `pixi run --locked validate` for the offline project checks. For the documentation site, use Node.js 24 and run `npm ci` then `npm run build` inside `website/`. See the [repository documentation map](https://github.com/obenno/cdr3po/blob/dev/docs/README.md) for design records and release evidence.

The [MIT license](LICENSE) covers cdr3po software. The adapted TRUST4 software and biological reference data have separate notices. The MIT software license does not relicense the reference packs. Retain [NOTICE](NOTICE) and [LICENSES.md](LICENSES.md) with the distribution.
