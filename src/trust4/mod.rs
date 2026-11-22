//! Source-aligned Rust ports of functions used by TRUST4's annotation path.
//!
//! Keep these modules close to the upstream function boundaries. Integration
//! into the public annotator should happen only after the corresponding TRUST4
//! phase has been ported and compared against the oracle output.

pub mod align_algo;
pub mod port;
pub mod seq_set;
