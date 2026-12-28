use std::env;
use std::fs;
use std::path::{Path, PathBuf};

const EMBED_ENV: &str = "CDR3PO_EMBED_REFERENCES_DIR";

const PINNED_PACKS: [(&str, usize, &str); 2] = [
    (
        "human-bcr@1.fa.gz",
        35_931,
        "81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327",
    ),
    (
        "mouse-bcr@1.fa.gz",
        39_860,
        "f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75",
    ),
];

fn main() {
    println!("cargo:rustc-check-cfg=cfg(cdr3po_embedded_references)");
    println!("cargo:rerun-if-env-changed={EMBED_ENV}");

    let Some(raw_dir) = env::var_os(EMBED_ENV) else {
        return;
    };
    if raw_dir.is_empty() {
        return;
    }

    if env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("wasm32") {
        panic!("{EMBED_ENV} is only supported for native targets, not wasm32");
    }

    // Self-check pure-std SHA-256 implementation before verifying reference packs.
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );

    let manifest_dir =
        PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let refs_dir = PathBuf::from(raw_dir);

    let manifest_src = manifest_dir.join("references").join("manifest.json");
    println!("cargo:rerun-if-changed={}", manifest_src.display());
    let manifest_bytes = read_regular_file(&manifest_src, "references/manifest.json");
    let manifest_text =
        std::str::from_utf8(&manifest_bytes).expect("references/manifest.json must be UTF-8");

    for (filename, expected_bytes, expected_sha256) in PINNED_PACKS {
        assert!(
            manifest_text.contains(expected_sha256),
            "references/manifest.json does not pin expected digest for {filename}"
        );
        let src = refs_dir.join(filename);
        println!("cargo:rerun-if-changed={}", src.display());
        let bytes = read_regular_file(&src, filename);
        assert_eq!(
            bytes.len(),
            expected_bytes,
            "{filename} byte length mismatch (expected {expected_bytes}, got {})",
            bytes.len()
        );
        let actual_sha256 = sha256_hex(&bytes);
        assert_eq!(
            actual_sha256, expected_sha256,
            "{filename} SHA-256 mismatch (expected {expected_sha256}, got {actual_sha256})"
        );
        fs::write(out_dir.join(filename), &bytes)
            .unwrap_or_else(|error| panic!("failed to stage {filename} into OUT_DIR: {error}"));
    }

    fs::write(out_dir.join("manifest.json"), &manifest_bytes)
        .unwrap_or_else(|error| panic!("failed to stage manifest.json into OUT_DIR: {error}"));

    println!("cargo:rustc-cfg=cdr3po_embedded_references");
}

fn read_regular_file(path: &Path, label: &str) -> Vec<u8> {
    let metadata = fs::symlink_metadata(path)
        .unwrap_or_else(|error| panic!("failed to stat {label} at {}: {error}", path.display()));
    assert!(
        metadata.is_file(),
        "expected regular file (not symlink or directory) for {label} at {}",
        path.display()
    );
    fs::read(path)
        .unwrap_or_else(|error| panic!("failed to read {label} at {}: {error}", path.display()))
}

fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).checked_mul(8).expect("length overflow");
    let mut padded = Vec::with_capacity(((data.len() + 9 + 63) / 64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut hex = String::with_capacity(64);
    for word in h {
        use std::fmt::Write as _;
        let _ = write!(hex, "{word:08x}");
    }
    hex
}
