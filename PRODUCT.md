# cdr3po Product Record

## Purpose

cdr3po is a product-neutral Rust reimplementation of the TRUST4 standalone V(D)J annotation path. It is designed for the same annotation core to run natively and as WebAssembly without host applications carrying or duplicating the biological algorithm.

## Supported Targets

- Native Rust library use.
- A native command-line interface for annotation and compatibility validation.
- Browser-compatible WebAssembly behind a typed asynchronous JavaScript interface.
- A versioned ESM package published to the npm registry and verified for installation and use with both npm and Bun.

The npm registry artifact is the distribution unit for JavaScript and Bun consumers; a separate Bun-specific engine or registry release is not required unless a future compatibility decision proves otherwise.

### Delivery Status — November 22, 2026

The typed Rust library, native CLI, checked result contract, TRUST4 comparator, and low-level WebAssembly C ABI are implemented. The typed asynchronous JavaScript interface, packed ESM/npm artifact, npm and Bun clean-install verification, and runnable browser example remain release work. The supported-target list above is the product contract, not a claim that every distribution adapter is already published.

## Distribution Contract

- Native and WASM adapters invoke one shared Rust annotation implementation.
- Native and WASM output must pass the same conformance corpus and contract checks.
- The JavaScript package includes its JavaScript loader, TypeScript declarations, and required WASM bytes.
- Package releases are inspected as packed artifacts before publication and smoke-tested from clean npm and Bun consumer projects.
- Package consumers should not manage WASM memory pointers directly during ordinary use.
- Reference data is not implicitly bundled with the engine package. Every supported reference-distribution choice must have an explicit identity, provenance, license, integrity, and loading contract.

## Web Integration Contract

The public documentation must contain a runnable web example showing:

1. Installation with npm and Bun.
2. Importing the ESM package.
3. Asynchronous engine initialization.
4. Loading or supplying a reference with integrity and provenance information.
5. Annotating a sequence and handling typed failures.
6. Running annotation off the UI thread when work can affect responsiveness.
7. Serving or bundling the WASM asset in development and production.
8. Disposing worker and engine resources when the host application no longer needs them.

A release is not complete when the packed package cannot build and run that example in a clean browser project.

## Compatibility Claims

- Compatibility claims must identify the exact upstream TRUST4 version and commit, reference identity, invocation, corpus, and compared fields.
- Partial implementation or partial fixture agreement must be described as partial.
- Native/WASM agreement is a cdr3po implementation claim; it does not by itself prove TRUST4 compatibility.

## Non-Goals

- Owning downstream application review state, privacy policy, manifests, provenance envelopes, or user-interface lifecycle.
- Bundling licensing-uncertain biological reference or query data by default.
- Claiming parity with the complete TRUST4 suite when only the standalone annotation path is implemented and validated.
- Maintaining separate biological implementations for native, npm, or Bun consumers.
