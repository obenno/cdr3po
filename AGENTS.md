# cdr3po Agent Guide

## Project Boundary

- cdr3po is a standalone, product-neutral Rust reimplementation of the TRUST4 standalone V(D)J annotation path.
- Native Rust and WebAssembly are equal supported targets. Keep annotation behavior in one Rust core; expose it through thin native, CLI, JavaScript, and WASM adapters.
- Ship the WASM target as one versioned ESM package through the npm registry. It must install, import, initialize, and run correctly with both npm-based tooling and Bun; do not fork engine behavior by package manager.
- Keep browser integration explicit. The package must document asset loading, asynchronous initialization, reference loading, worker use, bundler/static-hosting requirements, error handling, and cleanup with a runnable web example.
- Keep host-product policy outside the engine. Application-specific JSON contracts, manifests, privacy rules, lifecycle state, and release policy belong in downstream adapters.
- State compatibility claims narrowly. Record the upstream TRUST4 version and commit, reference identity, invocation, fixture corpus, and compared fields.
- Treat reference data separately from software. Add biological reference or query data only with explicit provenance, redistribution rights, checksums, and attribution.
- Preserve uncertainty and unsupported behavior explicitly; never present incomplete parity as a broader biological claim.

## Sources of Truth

- Read `PRODUCT.md` for supported targets, distribution commitments, and non-goals when it exists.
- Read `GLOSSARY.md` and applicable records in `docs/adr/` before changing domain vocabulary or durable architecture. See `docs/agents/domain.md`.
- Use GitHub Issues for active work, dependencies, acceptance criteria, and status. See `docs/agents/issue-tracker.md`.
- Read `DEVELOPMENT.md` for implementation intent and validation history. Update it with substantive behavior, architecture, packaging, testing, release, or workflow changes.

## Workflow

Use the installed Matt Pocock skill flow unless the user explicitly requests a bypass:

- Start unclear incoming requests with `triage`; use `ask-matt` when the correct flow is unclear.
- Use `grill-me` or `grill-with-docs` to resolve important product or architecture decisions.
- Use `wayfinder` when the work is too uncertain to specify directly.
- Use `to-spec` for an approved direction, then `to-tickets` for dependency-ordered implementation tickets.
- Use `domain-modeling` plus an ADR for durable terminology, interfaces, packaging, or architecture decisions.
- Use `research` for evidence gathering and `prototype` for disposable design experiments.
- Use `implement` for approved tickets, `tdd` when requested or when a focused regression seam is practical, and `diagnosing-bugs` for unexpected behavior.
- Use `code-review` before landing substantial work. Use `pr-create` only when asked to open a pull request.

## Engineering Conventions

- Prefer a deep, typed Rust interface around reference loading and annotation. Keep CLI, serialization, C ABI, JavaScript, and WASM concerns in thin adapters.
- Keep native and WASM results conformant through shared fixtures and exact contract tests. A behavioral change must be evaluated on both targets.
- Design the JavaScript interface for asynchronous WASM initialization and browser workers. Do not expose raw allocator or pointer management as the normal consumer interface.
- Publish JavaScript, TypeScript declarations, and WASM bytes as one npm-compatible artifact. Inspect the packed tarball before publication and run clean-install smoke tests with both npm and Bun.
- Treat runnable web integration documentation as part of the public interface. Release validation must build and exercise the documented browser example against the packed artifact.
- Keep source-aligned parity logic deterministic and testable without network access.
- Pin release dependencies and compatibility evidence. Never use a floating branch as a release input.
- Keep generated build artifacts and private or licensing-uncertain biological data out of Git.
- Make the smallest correct change and preserve unrelated work.
- Keep `main` release-ready and `dev` as the integration branch. Create feature branches from `dev` and target pull requests at `dev`.

## Agent skills

### Issue tracker

Issues, specs, and implementation tickets live in `obenno/cdr3po` GitHub Issues. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the canonical Matt Pocock triage-label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repository with a root glossary and repository-wide ADRs. See `docs/agents/domain.md`.
