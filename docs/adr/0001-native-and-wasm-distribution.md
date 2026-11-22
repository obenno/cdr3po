# Native and WASM are equal distribution targets

Status: accepted

cdr3po will keep one product-neutral Rust annotation core and support it through native Rust/CLI and browser WebAssembly adapters with conformance tests across both targets. The WASM adapter will ship as one versioned ESM package through the npm registry, verified from clean npm and Bun consumers, rather than maintaining a separate Bun implementation or release; runnable browser integration documentation is part of the release gate because asset loading, asynchronous initialization, worker use, and static hosting are otherwise easy for downstream applications to get wrong.
