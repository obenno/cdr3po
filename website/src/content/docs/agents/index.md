---
title: Use cdr3po with an AI agent
description: Have an AI agent set up cdr3po locally, verify it with a sample and return an annotation table for your own sequence.
---

Your agent can set up cdr3po and verify it before you supply a sequence. To add cdr3po to an application, use the [developer integration prompt](/cdr3po/agents/developer-integration/).

## Before you start

Use an agent that can run local commands with Node.js ≥22 and npm. The JavaScript SDK, `@axonflux/cdr3po-wasm`, includes WebAssembly and both reference packs. No GitHub checkout is needed.

The prompt uses SDK version 1.4.0. A fresh [installation](/cdr3po/getting-started/installation/) needs a writable temporary directory and registry access or a populated npm cache. If your project pins the older SDK, use the [1.2.0 annotation prompt](https://github.com/obenno/cdr3po/blob/v1.2.0/website/src/content/docs/agents/index.md).

## Copy the annotation prompt

Paste the block into your agent. The setup report should include the package location and the observed V call.

```text
Return a cdr3po annotation table in chat. Check Node.js >=22, npm and the
installed @axonflux/cdr3po-wasm SDK version. If 1.4.0 is missing, run this
command in a fresh temporary directory:
npm install --save-exact @axonflux/cdr3po-wasm@1.4.0
Leave my project unchanged. If setup fails twice, report the error and stop.
Never substitute a different version or the CLI.

Use the supplied quick start or the installed SDK's docs/direct-annotator.md.
For https://obenno.github.io/cdr3po/getting-started/quickstart.md, check that
version is 1.4.0 and package is @axonflux/cdr3po-wasm before using it.
Report VERSION and the SDK path. Use @axonflux/cdr3po-wasm/direct with human-bcr
to annotate CAGGTGCAGCTGGTGGAGTCTGGG. Report the V call. Say “Ready” only for
IGHV3-11*01; otherwise explain and stop. Dispose of the annotator after use.

Then annotate my sequence. Ask only for missing input or reference. Show
calls, junction, productivity, warnings and reference identity in the table.
Remove temporary files when finished.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
```

## Verify setup

The check exercises WebAssembly and the `human-bcr@1` pack. For the 24-base [quick start fragment](/cdr3po/getting-started/quickstart/), expect these values:

| Field | Example result |
|---|---|
| V call | `IGHV3-11*01` |
| D and J calls | Unassigned |
| C call | `IGHM` |
| Junction and productivity | No junction called. Productivity unavailable |
| Reference | `provenance.reference.packId` is `human-bcr@1` |

The short fragment has a V call but no junction. A missing junction leaves productivity unknown. If setup fails, check the [asset and runtime troubleshooting guide](/cdr3po/troubleshooting/).

## Annotate your own sequence

After **Ready**, supply a sequence or local file path and the reference to use. Only share data your research policy allows the agent to access. See the [complete record and field definitions](/cdr3po/reference/output-format/).

You are responsible for checking sample origin and orientation. The [release comparison](/cdr3po/reference/compatibility-profiles/) describes the test sequences and the limits of the comparison.

## Share a guide with your agent

Use **View .md** on the relevant page and paste its contents into the session. Include the package version and installation path, or the commit if you built from source.

Choose the [CLI guide](/cdr3po/guides/rust-and-cli.md), [Direct guide](/cdr3po/guides/direct-annotator.md), [output reference](/cdr3po/reference/output-format.md), [compatibility evidence](/cdr3po/reference/compatibility-profiles.md) or [troubleshooting guide](/cdr3po/troubleshooting.md). The [Markdown index](/cdr3po/llms.txt) lists the available collections.
