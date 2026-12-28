---
title: Reference Packs & Custom FASTA
description: Check TRUST4 pack identities and strict FASTA rules, or create a custom CLI reference directory with gzip data and a JSON manifest.
---

cdr3po verifies built-in Reference Packs against fixed TRUST4 bytes. For your own reference, supply strict FASTA. The record identifies the file by its checksum even if the sequence content resembles a bundled pack.

## Bundled Reference Packs (`cdr3po.reference-manifest/1`)

The [JavaScript SDK](/cdr3po/getting-started/installation/) contains `references/manifest.json`, `references/human-bcr@1.fa.gz` and `references/mouse-bcr@1.fa.gz`. A local SDK install puts these files in `node_modules/@axonflux/cdr3po-wasm/references/`.

The 1.4.0 prebuilt native `cdr3po` binaries embed both packs directly, and the npm CLI uses the same files through its exact SDK dependency. A raw Git checkout includes only the manifest. See [CLI reference discovery](/cdr3po/guides/rust-and-cli/#verified-reference-pack) to select or override an installation. Compare both sizes and SHA-256 digests when checking a deployment:

| Pack ID | Raw Bytes | Records | Raw SHA-256 (Pack Identity) | Gzip Bytes | Gzip SHA-256 (Transport Identity) |
|---|---:|---:|---|---:|---|
| `human-bcr@1` | `346,201` | `1,069` | `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2` | `35,931` | `81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327` |
| `mouse-bcr@1` | `369,194` | `1,146` | `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2` | `39,860` | `f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75` |

### Upstream provenance

- `human-bcr@1`: exact bytes of TRUST4 `human_IMGT+C.fa` at commit `3ba7cac983ca110eb06d6759085e990440886a09`.
- `mouse-bcr@1`: exact bytes of TRUST4 `mouse/mouse_IMGT+C.fa` at commit `cfc3f59a1969a329a075f116e422140ba8436653`.
- Compression transport: deterministic single-member GNU `gzip -n -9` (`mtime=0`, no filename/comment, `XFL=2`, `OS=3`).

### Integrity Rules

1. **Pack identity is the raw uncompressed SHA-256.** Compression is a transport identity only.
2. **Zero byte rewriting:** Packaging and loading never rewrite headers, reorder records, deduplicate records, or normalize sequence bytes.
3. **Immutable packs:** Any single-byte change to a raw reference creates a new pack identity and requires fresh qualification.
4. **Verification:** Rust checks the transport and raw identities. Do not recompress packs or serve them with `Content-Encoding: gzip`. For failures, check the [asset troubleshooting steps](/cdr3po/troubleshooting/).

## Strict FASTA Policies

Every reference (verified pack or custom) is parsed under a strict policy with **no permissive fallback**:

- Valid UTF-8 / ASCII-compatible bytes, **LF-only (`\n`)** line endings, trailing `\n`, no UTF-8 BOM, no control bytes.
- No blank lines and no comment lines.
- Each header starts with `>` immediately followed by a nonempty, printable ASCII identifier. The first space separates the ID from an optional description. The 256-byte limit covers the full header after `>`.
- Nonempty sequence per record (≤ `4,096` bases per record; ≤ `2,048` records; ≤ `380,000` total bases; ≤ `524,288` decompressed bytes).
- Combined FASTA requires complete TRUST4 V/D/J/C identifier classification and supported chain prefix (`IGH`, `IGK`, `IGL`, `TRA`, `TRB`, `TRD`, `TRG`).

### Policy Differences

| Policy ID | Allowed Sequence Alphabet | Duplicate IDs | Notes |
|---|---|---|---|
| `trust4-human-imgt-c-fasta/1` | `A C G T N .` | Preserved | Exact historical `human-bcr@1` |
| `trust4-mouse-imgt-c-fasta/1` | `A C G T N . y` | Rejected (unique IDs) | Preserves 3 historical lowercase `y` bytes and counts `IGLL1*01` as the exact 1 source-aligned ignored pseudogene record |
| `strict-custom-reference-fasta/1` | `A C G T N .` | Rejected (unique IDs) | Applies to all custom references, including gzip packs |

## Custom References

The [Direct](/cdr3po/guides/direct-annotator/) and [Worker](/cdr3po/guides/worker-annotator/) factories accept combined FASTA or gzip bytes. In the [native CLI](/cdr3po/guides/rust-and-cli/), use `--reference` for a plain combined FASTA, positional paths for split files or `--references-dir` for a gzip pack with a manifest.

Custom records have `reference.packId`, `compatibilityProfile` and `trust4Baseline` set to `null` under `provenance`. `algorithm.sourceBaselineVersion` identifies the TRUST4 algorithm version. `reference.rawSha256` identifies the input, using a [separate framed hash for split files](/cdr3po/guides/rust-and-cli/#split-custom-fasta).

### Custom reference directory

Use `--references-dir DIR` to check a local gzip file against `DIR/manifest.json`. Both must be regular files in `DIR`. The CLI rejects symbolic links and expects a single gzip member containing a combined FASTA. With one entry, `--pack-id` is optional. With multiple entries, pass the exact `id` of the entry you want.

The `cdr3po.custom-reference-manifest/1` schema requires exactly the JSON fields in the example:

- Include at least one entry in `packs`. Give each a unique, nonblank string `id`.
- Set `asset` to a filename or `references/` followed by a filename. Both `toy.fa.gz` and `references/toy.fa.gz` refer to `DIR/toy.fa.gz`.
- Supply byte counts and 64-character lowercase hexadecimal SHA-256 digests for the gzip file (`compressed`) and original FASTA (`raw`). Count FASTA headers for `raw.records`. Use positive integers for all counts and check the [runtime limits](/cdr3po/reference/contracts-and-limits/).

With `cdr3po` on your `PATH` (see [Installation](/cdr3po/getting-started/installation/)), create [the quick start's `toy.fa`](/cdr3po/getting-started/quickstart/#cli-with-a-toy-reference). This Bash example uses `gzip`, `grep` and GNU coreutils. It removes the temporary pack directory on exit:

```bash
(
  set -e
  refs=$(mktemp -d)
  trap 'rm -r -- "$refs"' EXIT
  raw=toy.fa
  gz=$refs/toy.fa.gz
  gzip -n -9 -c "$raw" > "$gz"
  digest() { sha256sum < "$1" | cut -d ' ' -f 1; }
  cat > "$refs/manifest.json" <<EOF
{
  "schema": "cdr3po.custom-reference-manifest/1",
  "packs": [{
    "id": "toy", "asset": "toy.fa.gz",
    "compressed": {"bytes": $(wc -c < "$gz"), "sha256": "$(digest "$gz")"},
    "raw": {"bytes": $(wc -c < "$raw"), "records": $(grep -c '^>' "$raw"),
            "sha256": "$(digest "$raw")"}
  }]
}
EOF
  cdr3po --references-dir "$refs" --pack-id toy \
    ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT
)
```

Expect `provenance.reference.kind: "custom"` and `provenance.reference.packId: null`. The ID only selects a file within the directory.

`--references-dir` also accepts a full `cdr3po.reference-manifest/1` with gzip assets if the selected FASTA passes the strict custom policy. For bundled human or mouse data, use [verified mode with `--profile`](/cdr3po/guides/rust-and-cli/#verified-reference-pack) to apply the pack's own policy.

### Valid and invalid combined FASTA

The synthetic fixture from the CLI quick start is a valid combined reference. Include the final newline:

```text
>IGHV-port*01
ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT
>IGHD1-port*01
GGGACGTT
>IGHJ-port*01
TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG
```

Changing `>IGHV-port*01` to `> IGHV-port*01` leaves an empty ID and fails with `REFERENCE_FORMAT_INVALID`. Other common causes include:

- **Windows line endings (`\r\n`) or missing trailing `\n`** — normalize to Unix `\n` with a trailing newline before passing bytes.
- **Blank lines or tabs** — use spaces for descriptions and no whitespace within sequence lines.
- **Unrecognized chain prefix** — combined FASTA headers must start with a supported receptor chain prefix (`IGH`, `IGK`, `IGL`, `TRA`, `TRB`, `TRD`, or `TRG`).
- **Duplicate allele identifiers** — every header in a custom reference must be unique.

See [Licensing and notices](/cdr3po/reference/licensing-and-notices/) for the terms that accompany the bundled data and the [reference pack runbook](https://github.com/obenno/cdr3po/blob/v1.4.0/docs/reference-packs.md) for release assembly.
