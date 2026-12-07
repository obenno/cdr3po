---
title: Reference Packs & Custom FASTA
description: Exact TRUST4 reference pack identities, SHA-256 verification, strict FASTA rules, and custom reference handling.
---

cdr3po separates biological reference data from software. Built-in profiles bind **exact, immutable TRUST4 reference bytes**; custom references are strictly validated and hash-identified, and always remain unqualified.

## Bundled Reference Packs (`cdr3po.reference-manifest/1`)

The published `@obenno/cdr3po` `v1.1.0` npm package ships two deterministic gzip-compressed reference packs alongside `references/manifest.json`:

| Pack ID | Raw Bytes | Records | Raw SHA-256 (Pack Identity) | Gzip Bytes | Gzip SHA-256 (Transport Identity) |
|---|---:|---:|---|---:|---|
| `human-bcr@1` | `346,201` | `1,069` | `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2` | `35,931` | `81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327` |
| `mouse-bcr@1` | `369,194` | `1,146` | `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2` | `39,860` | `f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75` |

### Upstream Provenance

- `human-bcr@1`: exact bytes of TRUST4 `human_IMGT+C.fa` at commit `3ba7cac983ca110eb06d6759085e990440886a09`.
- `mouse-bcr@1`: exact bytes of TRUST4 `mouse/mouse_IMGT+C.fa` at commit `cfc3f59a1969a329a075f116e422140ba8436653`.
- Compression transport: deterministic single-member GNU `gzip -n -9` (`mtime=0`, no filename/comment, `XFL=2`, `OS=3`).

### Integrity Rules

1. **Pack identity is the raw uncompressed SHA-256.** Compression is a transport identity only.
2. **Zero byte rewriting:** Packaging and loading never rewrite headers, reorder records, deduplicate records, or normalize sequence bytes.
3. **Immutable packs:** Any single-byte change to a raw reference creates a new pack identity and requires fresh qualification.
4. **Engine-owned verification:** Both the compressed `.fa.gz` SHA-256 and the decompressed raw FASTA SHA-256 are verified during initialization; any mismatch fails immediately with `REFERENCE_INTEGRITY_MISMATCH`.

## Strict FASTA Policies

Every reference (verified pack or custom) is parsed under a strict policy with **no permissive fallback**:

- Valid UTF-8 / ASCII-compatible bytes, **LF-only (`\n`)** line endings, trailing `\n`, no UTF-8 BOM, no control bytes.
- No blank lines and no comment lines.
- Exactly one nonempty identifier per `>` header line (≤ `256` bytes).
- Nonempty sequence per record (≤ `4,096` bases per record; ≤ `2,048` records; ≤ `380,000` total bases; ≤ `524,288` decompressed bytes).
- Combined FASTA requires complete TRUST4 V/D/J/C identifier classification and supported chain prefix (`IGH`, `IGK`, `IGL`, `TRA`, `TRB`, `TRD`, `TRG`).

### Policy Differences

| Policy ID | Allowed Sequence Alphabet | Duplicate IDs | Notes |
|---|---|---|---|
| `trust4-human-imgt-c-fasta/1` | `A C G T N .` | Preserved | Exact historical `human-bcr@1` |
| `trust4-mouse-imgt-c-fasta/1` | `A C G T N . y` | Rejected (unique IDs) | Preserves 3 historical lowercase `y` bytes and counts `IGLL1*01` as the exact 1 source-aligned ignored pseudogene record |
| `strict-custom-reference-fasta/1` | `A C G T N .` | Rejected (unique IDs) | Applies to custom combined and split CLI references |

## Custom References

Passing a custom FASTA or gzip buffer (`{ kind: "custom", bytes, encoding }`) or CLI FASTA path:

- Runs through the exact same resource limits and strict FASTA parser as bundled profiles,
- Records `provenance.reference = { kind: "custom", packId: null, rawSha256 }`,
- Sets `provenance.compatibilityProfile = null` and `provenance.trust4Baseline = null`,
- Always emits `provenance.qualification = { status: "unqualified", evidenceId: null, reason: "CUSTOM_REFERENCE" }`.

### Example: Valid vs. Invalid Custom Combined FASTA

```text
>IGHV3-23*01
GAGGTGCAGCTGTTGGAGTCTGGGGGAGGCTTGGTACAGCCTGGGGGGTCCCTGAGACTC
>IGHD3-10*01
GTATTACTATGGTTCGGGGAGTTATTATAAC
>IGHJ4*02
ACTACTTTGACTACTGGGGCCAGGGAACCCTGGTCACCGTCTCCTCAG
```

Common reasons custom FASTA input is rejected (`REFERENCE_FASTA_INVALID`):

- **Windows line endings (`\r\n`) or missing trailing `\n`** — normalize to Unix `\n` with a trailing newline before passing bytes.
- **Blank lines or extra whitespace on header lines** — headers must contain a single non-empty allele identifier with no trailing description text.
- **Unrecognized chain prefix** — combined FASTA headers must start with a supported receptor chain prefix (`IGH`, `IGK`, `IGL`, `TRA`, `TRB`, `TRD`, or `TRG`).
- **Duplicate allele identifiers** — every header in a custom reference must be unique.

## Controlled Assembly (Source Checkout)

Raw `.fa.gz` reference packs remain outside Git (`.gitignore` excludes `/references/*.fa.gz`). During release preparation from a source checkout, `scripts/stage-controlled-package.mjs` verifies controlled inputs against `references/manifest.json` and `qualification/reference-packs/package-inventory.json`, seals one `.tgz` via `npm pack`, and runs all qualification checks against those unchanged bytes. See `docs/reference-packs.md` in the repository for the exact local runbook.
