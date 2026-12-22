---
title: Developer integration prompt
description: Ask a coding agent to add cdr3po to an existing application, choose one runtime and verify the requested feature.
---

Use this prompt when you want a coding agent to change an application. For an annotation table in chat, use [the end-user prompt](/cdr3po/agents/).

## Copy the integration prompt

Open the existing project and describe the feature you want. The agent should use the project's package manager and [installation path for its runtime](/cdr3po/getting-started/installation/). If you are testing a preview, share the relevant guide using **View .md**.

```text
Inspect my existing app. Clarify any missing requirements before editing.
Implement only the requested cdr3po feature. Ask before installs or hosting changes.

Choose one interface using the matching docs:
- JS/TS: npm @obenno/cdr3po@1.3.0. Use /direct for Node.js or Bun scripts,
  /worker for browser UIs.
- Rust or CLI: build GitHub obenno/cdr3po tag v1.3.0. Verified profiles
  need the matching npm reference pack and manifest.

Never infer scope. Check evidence limits, handle errors by code and
release resources. Test success and failure with synthetic data.
Report the source, version, files changed and test results.

State that cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

## Choose the matching Markdown guide

For JavaScript or TypeScript, the [npm package](https://www.npmjs.com/package/@obenno/cdr3po) includes WASM, declarations and both reference packs. For native Rust or CLI work, the [GitHub source at v1.3.0](https://github.com/obenno/cdr3po/tree/v1.3.0) includes the manifest. Verified native runs also need the matching pack from the npm installation.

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

- A new query starts with unspecified scope unless the caller supplies `organism`, `locus`, or both. Do not prompt for locus or chain type when unknown; any supplied field is still checked against the selected profile (`PROFILE_SCOPE_MISMATCH`).
- A blank query fails with `QUERY_REQUIRED`. A valid short query can succeed with `junction: null`. Preserve `false` when productivity is explicitly negative.
- Check `provenance.qualification`. Pending profiles (v1.3.0 revision 5) return `unqualified` with `PROFILE_NOT_QUALIFIED`. On qualified profiles, reverse results and ambiguity outside forward human `IGH` return `OUTSIDE_QUALIFIED_SCOPE`. Both reasons have a null evidence ID. Verify the original orientation and organism separately.
- JavaScript callers handle errors with `isCdr3poError` and `err.code`. They call `dispose()` on teardown and handle pending Worker rejections.
