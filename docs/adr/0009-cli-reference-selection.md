# Separate profile selection from custom reference loading

The native CLI selects an installed Compatibility Profile with `--profile`, a combined custom FASTA with `--reference`, or a Custom Reference Pack with `--references-dir`. The choice is explicit because the presence of a manifest alone cannot establish which source of reference identity the caller intends to use.

## Installed profiles

The CLI accepts the existing `--reference-pack` and `--manifest` pair as an override for pinned jobs. Otherwise `CDR3PO_REFERENCES_DIR` selects a directory. With no override the CLI checks for `references/manifest.json` beside the canonicalized executable path; if absent, a prebuilt release binary compiled with `CDR3PO_EMBED_REFERENCES_DIR` uses its embedded `human-bcr@1` / `mouse-bcr@1` packs and manifest (amended by [ADR-0010](0010-native-release-assets.md)), while a source build without embedded packs falls back to `node_modules/@obenno/cdr3po-wasm/references/` under the working directory ([ADR-0011](0011-npm-package-split.md)). The first manifest selects the installation. Missing packs and validation failures stop the call without falling back. Discovery never downloads or repackages references.

Rust checks the selected manifest entry and pack against the compiled profile as before. Only this mode accepts the optional `--organism` and `--locus` checks from ADR-0008. Repeated options fail so a wrapper cannot overwrite conflicting caller metadata.

## Custom references

The CLI loads a single gzip asset from the selected directory. `--pack-id` is required when more than one entry is present. `cdr3po.custom-reference-manifest/1` carries the ID, asset, compressed and raw byte counts and SHA-256 digests, and raw record count. The existing package manifest can also supply these fields. A separate minimal format avoids requiring users to fabricate package publication, rights or qualification metadata.

Rust applies strict custom parsing and records the raw digest with `CUSTOM_REFERENCE`, a null profile and a null pack ID, regardless of manifest labels or matching bytes. The CLI only resolves files and performs bounded reads. All named forms return an Annotation Record. Positional combined and split FASTA calls retain the legacy projection unless `--record` is supplied.
