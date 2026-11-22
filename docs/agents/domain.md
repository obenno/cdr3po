# Domain Docs

## Before Exploring

- Read root `GLOSSARY.md` when present.
- Read ADRs in `docs/adr/` that affect the area being changed.
- If these files do not exist, proceed silently. Create them lazily through `domain-modeling` when terminology or durable decisions are resolved.

## Layout

This is a single-context repository:

- `GLOSSARY.md` defines shared domain vocabulary.
- `docs/adr/` records durable product, architecture, packaging, compatibility, and workflow decisions.

Use glossary terms in issues, code, tests, and documentation. If work contradicts an ADR, identify the conflict explicitly rather than silently overriding it.
