use std::fs;
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
struct Matrix {
    schema: String,
    cases: Vec<CaseDefinition>,
}

#[derive(Debug, Deserialize)]
struct CaseDefinition {
    id: String,
    #[serde(rename = "splitApplicable", default = "default_true")]
    split_applicable: bool,
    input: InputDefinition,
    expected: Value,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum InputDefinition {
    LiteralHex { hex: String },
    LiteralUtf8 { text: String },
    RepeatedByte { byte: u8, length: usize },
    Generated { generator: String, value: usize },
}

#[derive(Debug)]
pub(crate) struct StrictFastaCase {
    pub(crate) id: String,
    #[allow(dead_code)]
    pub(crate) split_applicable: bool,
    pub(crate) bytes: Vec<u8>,
    pub(crate) expected: Value,
}

pub(crate) fn strict_fasta_cases() -> Vec<StrictFastaCase> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("strict_fasta_malformed.json");
    let bytes = fs::read(path).expect("strict FASTA matrix should be readable");
    let matrix: Matrix =
        serde_json::from_slice(&bytes).expect("strict FASTA matrix should be valid JSON");
    assert_eq!(matrix.schema, "cdr3po.strict-fasta-malformed/1");

    matrix
        .cases
        .into_iter()
        .map(|case| StrictFastaCase {
            id: case.id,
            split_applicable: case.split_applicable,
            bytes: materialize(case.input),
            expected: case.expected,
        })
        .collect()
}

fn default_true() -> bool {
    true
}

fn materialize(input: InputDefinition) -> Vec<u8> {
    match input {
        InputDefinition::LiteralHex { hex } => decode_hex(&hex),
        InputDefinition::LiteralUtf8 { text } => text.into_bytes(),
        InputDefinition::RepeatedByte { byte, length } => vec![byte; length],
        InputDefinition::Generated { generator, value } => match generator.as_str() {
            "header-bytes" => header_bytes(value),
            "record-bases" => format!(">IGHV-a*01\n{}\n", "A".repeat(value)).into_bytes(),
            "record-count" => (0..value)
                .map(|index| format!(">IGHV-matrix-{index}*01\nA\n"))
                .collect::<String>()
                .into_bytes(),
            "total-bases" => total_bases(value),
            _ => panic!("unknown strict FASTA generator {generator}"),
        },
    }
}

fn decode_hex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0, "hex input must have complete bytes");
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            let text = std::str::from_utf8(pair).expect("hex input should be ASCII");
            u8::from_str_radix(text, 16).expect("hex input should contain hexadecimal bytes")
        })
        .collect()
}

fn header_bytes(length: usize) -> Vec<u8> {
    const PREFIX: &str = "IGHV";
    const SUFFIX: &str = "*01";
    assert!(length >= PREFIX.len() + SUFFIX.len());
    format!(
        ">{}{}{}\nA\n",
        PREFIX,
        "A".repeat(length - PREFIX.len() - SUFFIX.len()),
        SUFFIX
    )
    .into_bytes()
}

fn total_bases(total: usize) -> Vec<u8> {
    const RECORD_BASES: usize = 4_096;
    let mut remaining = total;
    let mut index = 0usize;
    let mut fasta = String::new();
    while remaining > 0 {
        let count = remaining.min(RECORD_BASES);
        fasta.push_str(&format!(">IGHV-total-{index}*01\n{}\n", "A".repeat(count)));
        remaining -= count;
        index += 1;
    }
    fasta.into_bytes()
}
