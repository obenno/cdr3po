---
title: Agent Integration Guide
description: Ready-to-paste prompts for humans using AI coding agents, machine-readable endpoints, context pointers, and non-negotiable invariants for cdr3po v1.1.0.
---

This page serves two audiences: **humans using AI coding agents** to integrate `@obenno/cdr3po`, and **AI agents themselves** consuming `cdr3po` documentation directly.

## Copy-Paste Prompts for Humans Using AI Agents

Paste one of these prompts directly into **Claude Code, Cursor, Codex, Antigravity, OpenCode, or Copilot** to integrate `@obenno/cdr3po` cleanly on the first try.

### Node.js / Bun Integration Prompt

```text
Integrate `@obenno/cdr3po` into this project for BCR V(D)J annotation.
Before writing code, fetch and read:
- https://obenno.github.io/cdr3po/agents.md
- https://obenno.github.io/cdr3po/guides/direct-annotator.md
- https://obenno.github.io/cdr3po/reference/contracts-and-limits.md
(Offline fallback: read `node_modules/@obenno/cdr3po/README.md` and `node_modules/@obenno/cdr3po/docs/direct-annotator.md`.)

Enforce these invariants:
1. Use `@obenno/cdr3po/direct` in Node.js (>= 22) or Bun (>= 1.4). `createDirectAnnotator()` is async; `annotator.annotate()` is synchronous.
2. Load built-in profiles via `{ reference: { kind: "profile", profile: "human-bcr" | "mouse-bcr" } }`.
3. Pass explicit caller scope `{ sequence, scope: { kind: "known", organism: "human" | "mouse", locus: "IGH" | "IGK" | "IGL" } }` so `record.provenance.qualification.status === "qualified"`.
4. Always call `annotator.dispose()` in `finally` / teardown (synchronous, idempotent).
5. Catch errors via `isCdr3poError(err)` and branch on `err.code` (never `err.message`). Treat `RUNTIME_TERMINATED` and `ANNOTATOR_DISPOSED` as terminal.
6. Respect `runtime-limits/2` (<= 32,768 raw UTF-8 query bytes, <= 8,192 prepared bytes) and state that cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

### Browser / Vite Integration Prompt

```text
Integrate `@obenno/cdr3po/worker` into this browser app so V(D)J annotation runs off the main thread.
Before writing code, fetch and read:
- https://obenno.github.io/cdr3po/agents.md
- https://obenno.github.io/cdr3po/guides/worker-annotator.md
- https://obenno.github.io/cdr3po/guides/browser-integration.md
- https://obenno.github.io/cdr3po/reference/contracts-and-limits.md
(Offline fallback: read `node_modules/@obenno/cdr3po/docs/worker-annotator.md`.)

Enforce these invariants:
1. Use `createWorkerAnnotator({ reference: { kind: "profile", profile: "human-bcr" | "mouse-bcr" }, maxPending: 64, locateAsset })`. Both init and `annotate()` return Promises.
2. Serve `cdr3po.wasm` as `application/wasm` and `*.fa.gz` packs as `application/gzip` WITHOUT `Content-Encoding: gzip` (Rust verifies the exact gzip SHA-256 and decompresses inside WASM).
3. Keep `npm/dist/*.js` sibling files together so `worker-runtime.js` resolves via `new URL("./worker-runtime.js", import.meta.url)`, and allow `'wasm-unsafe-eval'` + `worker-src 'self'` in CSP.
4. Pass explicit `scope: { kind: "known", organism, locus }` for qualified BCR output; handle `WORKER_CAPACITY_EXCEEDED`, `PROFILE_SCOPE_MISMATCH`, and terminal `WORKER_TERMINATED` / `WORKER_PROTOCOL_ERROR` via `isCdr3poError(err)` + `err.code`.
5. Call `annotator.dispose()` on component unmount / `pagehide` to terminate the worker cleanly.
6. Preserve the notice that cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

---

## Machine-Readable Endpoints

Every page on this site is mirrored as clean plain Markdown alongside the HTML UI:

| Endpoint | Purpose | When to Fetch |
|---|---|---|
| [`/cdr3po/llms.txt`](/cdr3po/llms.txt) | Curated index with section links and context pointers | First step when discovering docs |
| [`/cdr3po/llms-small.txt`](/cdr3po/llms-small.txt) | Compact minified full-docs bundle | When context budget is tight |
| [`/cdr3po/llms-full.txt`](/cdr3po/llms-full.txt) | Complete single-file Markdown documentation bundle | When you need complete offline context in one fetch |
| `<page-route>.md` (e.g. [`/cdr3po/reference/contracts-and-limits.md`](/cdr3po/reference/contracts-and-limits.md)) | Clean raw Markdown for any single page | Targeted lookup without HTML chrome |

### Context Pointers (Fetch Only What Your Task Needs)

- **Adding `@obenno/cdr3po` to Node.js or Bun scripts:** fetch [`/cdr3po/guides/direct-annotator.md`](/cdr3po/guides/direct-annotator.md)
- **Building a browser UI or Bun worker pool:** fetch [`/cdr3po/guides/worker-annotator.md`](/cdr3po/guides/worker-annotator.md) and [`/cdr3po/guides/browser-integration.md`](/cdr3po/guides/browser-integration.md)
- **Writing Rust code or calling the `cdr3po` CLI:** fetch [`/cdr3po/guides/rust-and-cli.md`](/cdr3po/guides/rust-and-cli.md)
- **Understanding output fields & TRUST4 AIRR TSV mapping:** fetch [`/cdr3po/reference/output-format.md`](/cdr3po/reference/output-format.md)
- **Checking JSON schemas, limits, or error handling:** fetch [`/cdr3po/reference/contracts-and-limits.md`](/cdr3po/reference/contracts-and-limits.md)
- **Verifying reference pack SHA-256 or custom FASTA rules:** fetch [`/cdr3po/guides/reference-packs.md`](/cdr3po/guides/reference-packs.md)
- **Checking TRUST4 parity claims or legal/attribution clauses:** fetch [`/cdr3po/reference/compatibility-profiles.md`](/cdr3po/reference/compatibility-profiles.md) and [`/cdr3po/reference/licensing-and-notices.md`](/cdr3po/reference/licensing-and-notices.md)

---

## Non-Negotiable Integration Invariants

Follow these six rules whenever generating code that uses `cdr3po`:

1. **Choose the right entry point:**
   - Metadata/types/errors only → `@obenno/cdr3po` (zero side effects).
   - Node.js `>= 22`, Bun `>= 1.4`, or synchronous calls → `@obenno/cdr3po/direct` (`annotate()` is **synchronous**).
   - Browser UI or async FIFO queue → `@obenno/cdr3po/worker` (`annotate()` returns a `Promise`; do **not** use in standard Node.js).
2. **Pass explicit `scope` for qualified BCR output:**
   - Pass `{ sequence, scope: { kind: "known", organism: "human" | "mouse", locus: "IGH" | "IGK" | "IGL" } }`.
   - Omitting `scope` (or passing a bare string) returns `qualification.status = "unqualified"` with `reason = "SCOPE_UNVERIFIED"`.
   - Passing a TCR locus (`TRA`/`TRB`/`TRD`/`TRG`) or wrong organism under a BCR profile throws `PROFILE_SCOPE_MISMATCH`.
3. **Always call `dispose()` on teardown:**
   - `annotator.dispose()` is synchronous and idempotent on both Direct and Worker annotators.
   - Always call it in `finally`, `pagehide`, or component unmount hooks so WASM runtimes and module workers do not leak.
4. **Branch on `isCdr3poError(err)` and `err.code`:**
   - Never match on `err.message`. Use exact `Cdr3poErrorCode` constants (21 codes documented in [`/cdr3po/reference/contracts-and-limits.md`](/cdr3po/reference/contracts-and-limits.md)).
   - Treat `RUNTIME_TERMINATED`, `WORKER_TERMINATED`, `WORKER_PROTOCOL_ERROR`, and `ANNOTATOR_DISPOSED` as terminal (recreate the annotator).
5. **Serve `.fa.gz` reference packs without `Content-Encoding: gzip`:**
   - Browser static hosting must send `Content-Type: application/gzip` and **omit** `Content-Encoding: gzip` so the browser does not auto-decompress bytes before Rust verifies the gzip SHA-256.
   - Serve `cdr3po.wasm` as `application/wasm` and include `'wasm-unsafe-eval'` + `worker-src 'self'` in CSP.
6. **Preserve exact scientific and legal claim boundaries:**
   - Always describe `cdr3po` as **research use only** and **not validated for clinical diagnosis or treatment**.
   - Never claim TCR qualification, reverse-oriented (`rev_comp=T`) qualification, custom-reference qualification, or full TRUST4 suite parity.
