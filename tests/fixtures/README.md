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
