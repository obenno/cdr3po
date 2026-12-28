---
title: Native CLI
description: Run cdr3po with a local BCR profile, plain FASTA or custom gzip pack. Check reference discovery, JSON output, exit codes and compare-trust4 syntax.
---

Use `cdr3po` to annotate one nucleotide sequence in a shell and `compare-trust4` to check existing TRUST4 output. To reuse an index across requests, see the [Rust library guide](/cdr3po/guides/rust-library/).

## Prerequisites

Install `cdr3po` and `compare-trust4` on your `PATH` using the [npm CLI](/cdr3po/getting-started/installation/#native-cli-with-npm), the [prebuilt native archive](/cdr3po/getting-started/installation/#native-cli-downloads), or an optional [source build](/cdr3po/getting-started/installation/#build-from-source-on-linux-optional). For examples that use `toy.fa`, [create the toy reference](/cdr3po/getting-started/quickstart/#cli-with-a-toy-reference) first. Only the TSV example needs `jq`.

## Native CLI (`cdr3po`)

Pass the UTF-8 sequence as one argument. Quote whitespace and omit any FASTA header. The CLI does not read queries from files or stdin. Choose one reference source:

```text
cdr3po --profile PROFILE [--reference-pack PACK.fa.gz --manifest MANIFEST.json] [--] QUERY
cdr3po --reference COMBINED.fa [--] QUERY
cdr3po --references-dir DIR [--pack-id ID] [--] QUERY
cdr3po [--record] [--] QUERY COMBINED.fa
cdr3po [--record] [--] QUERY V.fa D.fa J.fa
```

Run `cdr3po --help` (`-h`) or `cdr3po --version` (`-V`) on its own. Each prints to stdout and exits `0`.

For annotation, use `--name value` or `--name=value`. Use the `=` form for a path starting with `--`. Put `--` before positional arguments that start with `-`. The CLI rejects duplicate options and mixed reference sources.

| Option | Accepted values | Requirement and default |
|---|---|---|
| `--profile` | `human-bcr`, `mouse-bcr` | Find and verify the matching local pack |
| `--reference-pack`, `--manifest` | Paths to the gzip pack and manifest | Optional pair with `--profile`. Overrides discovery |
| `--reference` | One plain combined FASTA file | Custom reference, no manifest |
| `--references-dir` | Directory with `manifest.json` and gzip data | Always uses strict custom FASTA rules. See the [toy manifest example](/cdr3po/guides/reference-packs/#custom-reference-directory) |
| `--pack-id` | Exact manifest entry ID | Only with `--references-dir`. Required for multiple entries, optional for one |
| `--record` | Switch, no value | Adds provenance to positional FASTA output. Named modes already include it |

### Combined custom FASTA

Use `--reference` for a plain combined FASTA. To extract a tab-separated row from the record, pipe it to `jq`. The explicit null check preserves a `false` productivity value.

```bash
set -o pipefail
cdr3po --reference toy.fa \
  ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG |
  jq -r '[.result.vCall.id, .result.junction.aminoAcids,
          (.result.junction.productive | if . == null then "" else . end),
          .provenance.reference.kind] | @tsv'
```

Expected row, with each tab shown as `\t`:

```text
IGHV-port*01\tWIWLQWWYHLWDVW\ttrue\tcustom
```

### Split custom FASTA

If you already have three plain FASTA files named `v.fa`, `d.fa` and `j.fa`, supply them in that order. The positions set the segment types. The files share the 524,288-byte raw limit.

```bash
cdr3po --record CAGGTGCAGCTGGTGGAGTCTGGG v.fa d.fa j.fa
```

The split reference digest distinguishes file boundaries. SHA-256 covers the ASCII prefix `cdr3po.split-fasta/1` followed by a zero byte, then each file's unsigned 64-bit little-endian byte length and raw bytes in V, D, J order. Concatenating the three files produces a different digest.

### Verified reference pack

Prebuilt `cdr3po` release binaries embed `human-bcr@1` and `mouse-bcr@1`, so `--profile` works out of the box from any working directory:

```bash
cdr3po --profile human-bcr CAGGTGCAGCTGGTGGAGTCTGGG
```

When overriding the reference location (or running a source build compiled without `CDR3PO_EMBED_REFERENCES_DIR`), `cdr3po` resolves verified packs in this order:

1. Explicit `--reference-pack` and `--manifest` pair (overrides all other settings).
2. `CDR3PO_REFERENCES_DIR` environment variable (the npm launcher defaults this to its exact `@axonflux/cdr3po-wasm` dependency).
3. `references/` beside the canonicalized executable path, if `references/manifest.json` exists there.
4. Embedded `human-bcr@1` and `mouse-bcr@1` packs (in prebuilt release binaries), or `$PWD/node_modules/@axonflux/cdr3po-wasm/references/` (in source builds without embedded packs).

The first selected directory must contain a valid manifest and the matching `human-bcr@1.fa.gz` or `mouse-bcr@1.fa.gz`. A missing pack or failed check stops the command without falling back. The compressed pack and manifest each have a 65,536-byte limit.

To bypass environment and built-in lookup for a pinned job, pass both file paths explicitly:

```bash
refs=/path/to/references
cdr3po --profile human-bcr \
  --reference-pack "$refs/human-bcr@1.fa.gz" --manifest "$refs/manifest.json" \
  CAGGTGCAGCTGGTGGAGTCTGGG
```

Check `provenance.reference.packId` for `human-bcr@1`.

## Output, errors and exit codes

Successful annotation exits `0` with a single JSON value on stdout. Failure exits `1` with empty stdout and a diagnostic on stderr. Check the exit status before parsing the output.

| Mode | Success | Failure |
|---|---|---|
| `--profile`, `--reference`, `--references-dir` or positional FASTA with `--record` | `cdr3po.annotation/3` with `result` and `provenance` | `cdr3po.error/1` for argument, file and runtime errors |
| Positional FASTA without `--record` | Inner `result` only, no envelope | Plain text for ordinary input failures |

The parser checks for `--record` and reference options before `--` to choose JSON even for earlier option errors. Versions before 1.2.0 can print plain text for malformed arguments.

Try an empty prepared query:

```bash
cdr3po --record '   ' toy.fa
```

The error code is `QUERY_REQUIRED`. See [error codes and recovery](/cdr3po/reference/contracts-and-limits/) for other failures.

## Comparator CLI (`compare-trust4`)

The comparator expects a header with `sequence_id` followed by the [20 ordered AIRR fields](/cdr3po/reference/output-format/) and a combined reference FASTA. For singleton mode, also supply the matching query FASTA in TSV order. Each evidence file is limited to 16 MiB.

```text
compare-trust4 [--mode diagnostic] AIRR.tsv COMBINED.fa [sequence_id]
compare-trust4 --mode singleton AIRR.tsv QUERIES.fa COMBINED.fa
```

- **Diagnostic** is the default and accepts at most 2,048 data rows. Use optional per-ID diagnostics for investigation. Batch results do not establish singleton qualification.
- **Singleton** (`--mode singleton`, `--mode strict` or `--strict`) checks row count, IDs, order and prepared sequences, then compares each query independently. The 2,048-row diagnostic limit does not apply. The 16 MiB limit per evidence file still applies.

With a `sequence_id`, exit `0` means the diagnostic report completed. It does not establish agreement for that row. To check agreement in a script, use `--mode singleton` without an ID. A match exits `0`; a mismatch or invalid input exits `1` with an error on stderr. A local comparison does not extend the [release qualification](/cdr3po/reference/compatibility-profiles/).
