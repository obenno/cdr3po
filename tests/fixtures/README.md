# Test Fixture Provenance

## `trust4_port_toy.fa`

- Purpose: synthetic V/D/J reference used for deterministic contract, CLI, native/WASM ABI, and exact parity tests.
- Origin: migrated unchanged from AbStitcher's `packages/annotator-rs/tests/fixtures/trust4_port_toy.fa` at commit `71105c308ebff1a711f6b348ee6fe9dee29a4ec0`.
- Biological status: synthetic toy sequences and identifiers created for software testing; not a clinical or authoritative germline reference.
- Redistribution: released with cdr3po under the repository MIT license; no third-party biological database content is claimed.
- SHA-256: `ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c`.

## `trust4_port_toy.fa.gz`

- Purpose: deterministic single-member gzip transport of the repository-owned
  synthetic FASTA, used to exercise the verified Reference Pack loader without
  committing either historical TRUST4 sidecar.
- Generation: GNU gzip with `gzip -n -9`, yielding mtime `0`, no embedded
  filename/comment, XFL `2`, OS `3`, and exact decompression to
  `trust4_port_toy.fa`.
- Compressed bytes: `100`.
- Compressed SHA-256:
  `9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69`.
- Qualification status: test-only and explicitly unqualified. It is not a Human
  BCR or Mouse BCR Reference Pack and provides no TRUST4 Oracle Parity evidence.

The parity query embedded in the tests is also synthetic and migrated from the same source commit. Its uppercase ASCII sequence SHA-256 is `777278632d40b5892398a71296e9f991e4d90c2bc90d7f1a9017f0c8ce0a4ad0`.

## `trust4_v110_j_anchor.fa`

- Purpose: synthetic V/D/J reference for the TRUST4 `v1.1.10` J-side CDR3 endpoint-alignment regression.
- Origin: created in cdr3po from repeated synthetic codons and the existing toy V/D sequences; it contains no biological-database record.
- Behavioral authority: expected junction coordinates and translation were independently produced by the pinned TRUST4 `v1.1.10` annotator at commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`; the pinned `v1.1.9` annotator at commit `40373e451152750c8bd4371bc6458685223f1800` omits the junction for the same input.
- Redistribution: released with cdr3po under the repository MIT license.
- SHA-256: `83140289c944303152dc6cd9df2907e192be1f4cd4f27406bef4a16c9255fcb9`.

The synthetic regression query is embedded in `tests/annotation_contract.rs`. Its uppercase ASCII sequence SHA-256 is `c226c2ee23152d2ffc37f83419fd5fa0b51c68e3fdf70cba71d7b0913e5db7fc`.
