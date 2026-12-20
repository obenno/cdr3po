---
title: Use cdr3po with an AI agent
description: Have an AI agent set up cdr3po locally, verify it with a sample and return an annotation table for your own sequence.
---

Your agent can set up cdr3po and verify it before you supply a sequence. To add cdr3po to an application, use the [developer integration prompt](/cdr3po/agents/developer-integration/).

## Before you start

Use an agent that can run local commands with Node.js ≥22 and npm. The [npm package](https://www.npmjs.com/package/@obenno/cdr3po) includes WebAssembly and both reference packs. No GitHub checkout is needed.

The prompt authorizes an [installation](/cdr3po/getting-started/installation/) in a temporary directory if the package is missing. The first install needs registry access or a populated npm cache. You can start in an empty directory without sharing research data.

## Copy the annotation prompt

Paste the block into your agent. The setup report should include the package location and the observed V call.

```text
Use @obenno/cdr3po@1.1.0 from the npm registry. If missing or unverified,
install it now in a fresh temporary directory. Leave my project unchanged.
Report the installed version and path. Before asking for input, use
@obenno/cdr3po/direct to annotate CAGGTGCAGCTGGTGGAGTCTGGG
with human-bcr and human IGH scope.
Report the V call. Say “Ready” only for IGHV3-11*01; otherwise explain and stop.

Then annotate my sequence. Ask only for missing input or reference.
Never reuse demo metadata or guess scope. Show calls, junction,
productivity, warnings and qualification limits in a chat table.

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
| Profile status | `qualified` |

The short fragment has a V call but no junction. A missing junction leaves productivity unknown. If setup fails, check the [asset and runtime troubleshooting guide](/cdr3po/troubleshooting/).

## Annotate your own sequence

After **Ready**, supply a sequence or local file path and the reference to use. Only share data your research policy allows the agent to access. Include the organism, locus and original orientation if known. Unknown metadata can stay unspecified. See the [complete record and field definitions](/cdr3po/reference/output-format/).

In v1.1.0, `qualified` describes the profile and declared scope. Check the [evidence limits](/cdr3po/reference/compatibility-profiles/) separately: reverse inputs and results fall outside the comparison, and ambiguity requires a forward human IGH result. With a built-in profile, unspecified scope gives `SCOPE_UNVERIFIED`. A custom reference gives `CUSTOM_REFERENCE`.

## Share a guide with your agent

For a preview, use **View .md** on the relevant page and paste its contents into the session. Include which installation you are using. The release and development checkout can both report `1.1.0`.

Choose the [CLI guide](/cdr3po/guides/rust-and-cli.md), [Direct guide](/cdr3po/guides/direct-annotator.md), [output reference](/cdr3po/reference/output-format.md), [compatibility evidence](/cdr3po/reference/compatibility-profiles.md) or [troubleshooting guide](/cdr3po/troubleshooting.md). The [Markdown index](/cdr3po/llms.txt) lists the available collections.
