# Development Notes

## November 22, 2026: Repository Initialization

### Scope

- Initialized cdr3po as the standalone, product-neutral Rust home for the TRUST4 annotation-path reimplementation.
- Configured the Matt Pocock engineering workflow with GitHub Issues, canonical triage labels, and a single-context domain-document layout.

### Key Decisions

- Native Rust and browser WASM are equal product targets backed by one Rust annotation core.
- The WASM distribution will be one versioned ESM package published through the npm registry and verified with both npm and Bun consumers.
- Runnable web-app integration guidance is part of the release contract, including asynchronous initialization, reference loading, worker use, asset delivery, typed errors, and cleanup.
- Reference data remains a separately governed input with explicit provenance, licensing, identity, and integrity requirements.

### Current State

- No annotation implementation, package interface, release artifact, or compatibility claim was added by this setup.
- Future implementation must establish exact native, CLI, JavaScript, WASM, package, and parity contracts through specification and ADR work before release.
