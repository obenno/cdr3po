---
title: Native CLI
description: Run cdr3po with a combined FASTA, split references or a verified pack. Check streams, exit codes and compare-trust4 syntax.
---

Use `cdr3po` to annotate one nucleotide sequence in a shell and `compare-trust4` to check existing TRUST4 output. To reuse an index across requests, see the [Rust library guide](/cdr3po/guides/rust-library/).

## Prerequisites

Run `pixi run --locked build` from a [Linux source checkout](/cdr3po/getting-started/installation/). The examples use Bash from the checkout root. Only the projection example needs `jq`. The toy FASTA is in Git. Verified mode requires a matching pack and manifest from the installed npm package.

## Native CLI (`cdr3po`)

Pass a UTF-8 query as one argument, not a filename or a FASTA record. Quote whitespace. The CLI reads reference files from the paths you provide. It does not read queries from stdin, discover configuration files or use environment variables for defaults.

```text
cdr3po [--record] [--] QUERY COMBINED.fa
cdr3po [--record] [--] QUERY V.fa D.fa J.fa
cdr3po --profile PROFILE --reference-pack PACK.fa.gz --manifest MANIFEST.json
       [--organism ORGANISM] [--locus LOCUS] [--] QUERY
```

Options that take values accept `--name value` or `--name=value`. Use `--` before positional arguments that start with `-`. There are no short aliases, built-in `--help` or shell completion commands. Run without arguments to print usage on stderr.

| Option | Accepted values | Requirement and default |
|---|---|---|
| `--record` | Switch, no value | Optional for custom FASTA. Verified mode always emits a record |
| `--engine` | `trust4-port` | Optional in all modes. The only annotation engine |
| `--profile` | `human-bcr`, `mouse-bcr` | Required with both verified file paths |
| `--reference-pack` | Path to the matching `.fa.gz` | Required in verified mode, no default |
| `--manifest` | Path to `manifest.json` | Required in verified mode, no default |
| `--organism` | `human`, `mouse` | Verified only, optional. Can be passed alone, with `--locus`, or omitted |
| `--locus` | `IGH`, `IGK`, `IGL`, `TRA`, `TRB`, `TRD`, `TRG` | Verified only, optional. Can be passed alone, with `--organism`, or omitted. BCR profiles reject T-cell loci with `PROFILE_SCOPE_MISMATCH` |

### Combined custom FASTA

Use `--record` to retain provenance. For a quick projection, run the following with `jq`. The explicit null check preserves a `false` productivity value.

```bash
set -o pipefail
./target/release/cdr3po --record \
  ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGACGTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG \
  tests/fixtures/trust4_port_toy.fa |
  jq -r '[.result.vCall.id, .result.junction.aminoAcids,
          (.result.junction.productive | if . == null then "" else . end),
          .provenance.qualification.reason] | @tsv'
```

Expected row, with each tab shown as `\t`:

```text
IGHV-port*01\tWIWLQWWYHLWDVW\ttrue\tCUSTOM_REFERENCE
```

### Split custom FASTA

If you already have three plain FASTA files named `v.fa`, `d.fa` and `j.fa`, supply them in that order. The positions set the segment types. The files share the 524,288-byte raw limit.

```bash
./target/release/cdr3po --record CAGGTGCAGCTGGTGGAGTCTGGG v.fa d.fa j.fa
```

The split reference digest distinguishes file boundaries. SHA-256 covers the ASCII prefix `cdr3po.split-fasta/1` followed by a zero byte, then each file's unsigned 64-bit little-endian byte length and raw bytes in V, D, J order. Concatenating the three files produces a different digest.

### Verified reference pack

Set `refs` to the installed package's `references/` directory. The compressed pack and manifest each have a 65,536-byte limit. The example assumes `node_modules` is in the current directory. A checkout alone contains the manifest but no packs.

```bash
refs=node_modules/@obenno/cdr3po/references
./target/release/cdr3po --profile human-bcr \
  --reference-pack "$refs/human-bcr@1.fa.gz" --manifest "$refs/manifest.json" \
  CAGGTGCAGCTGGTGGAGTCTGGG
```

Check `provenance.reference.packId` for `human-bcr@1`. `--organism` and `--locus` are optional and independent (omit both to match standalone TRUST4 invocation, or pass either/both for mismatch checks or forward human `IGH` ambiguity coverage). See [compatibility profiles](/cdr3po/reference/compatibility-profiles/).

## Output, errors and exit codes

Success exits `0` with a single JSON value on stdout. Failure exits `1` with a diagnostic on stderr. Check the exit status before parsing the output.

| Mode | Success | Failure |
|---|---|---|
| Verified or `--record` | `cdr3po.annotation/2` with `result` and `provenance` | `cdr3po.error/1` for runtime and file errors |
| Custom without `--record` | Inner `result` only, no envelope | Plain text for ordinary input failures |

In v1.2.0, the parser looks for `--record`, `--profile`, `--reference-pack` or `--manifest` before `--` to choose JSON even for earlier option errors. Older builds can print plain text for malformed arguments.

Try an empty prepared query:

```bash
./target/release/cdr3po --record '   ' tests/fixtures/trust4_port_toy.fa
```

The error code is `QUERY_REQUIRED`. See [error codes and recovery](/cdr3po/reference/contracts-and-limits/) for other failures.

## Comparator CLI (`compare-trust4`)

The comparator expects a header with `sequence_id` followed by the [20 ordered AIRR fields](/cdr3po/reference/output-format/) and a combined reference FASTA. For singleton mode, also supply the matching query FASTA in TSV order. Each evidence file is limited to 16 MiB.

```text
compare-trust4 [--mode diagnostic] [--engine trust4-port|prototype] AIRR.tsv COMBINED.fa [sequence_id]
compare-trust4 --mode singleton AIRR.tsv QUERIES.fa COMBINED.fa
```

- **Diagnostic** is the default. The engine defaults to `trust4-port`. `prototype` and optional per-ID diagnostics are for investigation. Batch results are not singleton qualification evidence.
- **Singleton** (`--mode strict` or `--strict`) requires `trust4-port`. The comparator checks row count, IDs, order and prepared sequences, then compares each query independently.

With a `sequence_id`, exit `0` means the diagnostic report completed. It does not establish agreement for that row. To check agreement in a script, use `--mode singleton` without an ID. A match exits `0`; a mismatch or invalid input exits `1` with an error on stderr. A local comparison does not extend the [release qualification](/cdr3po/reference/compatibility-profiles/).
