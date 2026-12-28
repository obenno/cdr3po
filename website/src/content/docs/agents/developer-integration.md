---
title: Developer integration prompt
description: Ask a coding agent to add cdr3po to an existing application, choose one runtime and verify the requested feature.
---

Use this prompt when you want a coding agent to change an application. For an annotation table in chat, use [the end-user prompt](/cdr3po/agents/).

## Copy the integration prompt

Use an agent that can edit your project and run local commands. Describe the feature and supply the build and test commands if the project doesn't document them. Check the [tools and installation options](/cdr3po/getting-started/installation/) for your runtime. Use **View .md** to share a guide with the agent.

```text
Implement the requested cdr3po 1.4.0 feature in my app. Inspect the manifest,
lockfile and build configuration. Use local 1.4.0 docs or README unless
https://obenno.github.io/cdr3po/llms.txt identifies both version 1.4.0
and the @axonflux/cdr3po-wasm SDK.
Clarify ambiguous requirements. Ask before installs or hosting changes.

Choose the interface that fits the project:
- JS/TS: @axonflux/cdr3po-wasm@1.4.0. Migrate imports, import maps and asset
  paths. Use /direct for Node.js or Bun scripts, /worker for browser UIs.
- CLI: prebuilt native release archive (embeds both BCR packs; no Node.js
  needed) or Node.js >=22 with @axonflux/cdr3po@1.4.0 on a supported platform.
- Rust: use the supplied 1.4.0 checkout or GitHub obenno/cdr3po tag v1.4.0.
  Verified profiles need matching SDK packs and manifest.

Verify version 1.4.0. If setup fails twice, report the error and stop.
Preserve provenance, handle errors by code and release resources. Test success
and failure with synthetic data. Run the project's build and tests. Report the
source, version, files changed and test results.

State that cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

## Choose the matching Markdown guide

The [SDK](/cdr3po/getting-started/installation.md) and prebuilt native `cdr3po` downloads include both reference packs. The npm CLI installs the SDK at the same version. A [source checkout](https://github.com/obenno/cdr3po) includes only the manifest, so supply matching packs separately for verified profiles when building from source.

| Task | Markdown guides |
|---|---|
| Run a Node.js or Bun script | [Direct Annotator](/cdr3po/guides/direct-annotator.md) |
| Build a browser UI or queue Bun work | [Worker Annotator](/cdr3po/guides/worker-annotator.md) and [browser hosting](/cdr3po/guides/browser-integration.md) |
| Use native tools | [CLI](/cdr3po/guides/rust-and-cli.md) and [Rust library](/cdr3po/guides/rust-library.md) |
| Interpret records and export TSV | [Output fields](/cdr3po/reference/output-format.md) and [compatibility evidence](/cdr3po/reference/compatibility-profiles.md) |
| Diagnose a failure | [Contracts and limits](/cdr3po/reference/contracts-and-limits.md) and [troubleshooting](/cdr3po/troubleshooting.md) |
| Supply or distribute data | [Reference Packs](/cdr3po/guides/reference-packs.md) and [notices](/cdr3po/reference/licensing-and-notices.md) |

## Check the generated changes

Review these cases against the target installation:

- A blank query fails with `QUERY_REQUIRED`. A valid short query can succeed with `junction: null`. Preserve `false` when productivity is explicitly negative.
- Preserve the cdr3po and TRUST4 versions, reference identity and checksum from `provenance`.
- JavaScript callers handle errors with `isCdr3poError` and `err.code`. They call `dispose()` on teardown and handle pending Worker rejections.
