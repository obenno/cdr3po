# Rust owns the cross-target annotation result contract

Status: accepted

cdr3po defines and validates `AnnotationResult` in Rust, and the library, native CLI, and WASM ABI all serialize that same type. Earlier standalone prototypes validated the Rust-generated JSON in a downstream TypeScript wrapper; owning the contract here prevents native and WASM consumers from silently diverging and lets the npm/Bun adapter remain a thin transport layer rather than a second biological contract authority.
