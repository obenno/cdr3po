use std::fs;
use std::io::Write;
use std::path::PathBuf;

use flate2::write::GzEncoder;
use flate2::Compression;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeLimitValues {
    pub(crate) compressed_reference_bytes: usize,
    pub(crate) decompressed_reference_bytes: usize,
    pub(crate) reference_manifest_bytes: usize,
    pub(crate) reference_records: usize,
    pub(crate) header_bytes: usize,
    pub(crate) reference_record_bases: usize,
    pub(crate) total_reference_bases: usize,
    pub(crate) query_bytes: usize,
    pub(crate) query_transport_bytes: usize,
    pub(crate) public_batch_size: usize,
    pub(crate) retained_context_estimated_bytes: usize,
    pub(crate) diagnostic_batch_size: usize,
    pub(crate) comparator_evidence_bytes: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RetainedEstimate {
    pub(crate) bytes_per_record: usize,
    pub(crate) bytes_per_base: usize,
    pub(crate) maximum_legal_records: usize,
    pub(crate) maximum_legal_bases: usize,
    pub(crate) maximum_legal_estimated_bytes: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeLimitFixture {
    pub(crate) schema: String,
    pub(crate) policy: String,
    pub(crate) limits: RuntimeLimitValues,
    pub(crate) retained_estimate: RetainedEstimate,
    pub(crate) cases: Vec<RuntimeLimitCase>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct RuntimeLimitCase {
    pub(crate) id: String,
    pub(crate) resource: String,
    pub(crate) operation: String,
    pub(crate) limit: u64,
    pub(crate) actual: u64,
    pub(crate) input: InputDefinition,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum InputDefinition {
    RepeatedByte { byte: u8, length: usize },
    GzipRepeatedByte { byte: u8, length: usize },
    Generated { generator: String, value: usize },
    Count { value: usize },
    DeclaredLength { value: usize },
    OverflowModel,
}

pub(crate) fn runtime_limit_fixture() -> RuntimeLimitFixture {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("runtime_limits_v2.json");
    let bytes = fs::read(path).expect("runtime limit fixture should be readable");
    let fixture: RuntimeLimitFixture =
        serde_json::from_slice(&bytes).expect("runtime limit fixture should be valid JSON");
    assert_eq!(fixture.schema, "cdr3po.runtime-limit-fixture/1");
    assert_eq!(fixture.policy, "runtime-limits/2");
    fixture
}

pub(crate) fn case<'a>(fixture: &'a RuntimeLimitFixture, id: &str) -> &'a RuntimeLimitCase {
    fixture
        .cases
        .iter()
        .find(|case| case.id == id)
        .unwrap_or_else(|| panic!("runtime limit fixture is missing {id}"))
}

pub(crate) fn materialize(case: &RuntimeLimitCase) -> Vec<u8> {
    match &case.input {
        InputDefinition::RepeatedByte { byte, length } => vec![*byte; *length],
        InputDefinition::GzipRepeatedByte { byte, length } => {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
            encoder
                .write_all(&vec![*byte; *length])
                .expect("runtime limit gzip payload should be writable");
            encoder
                .finish()
                .expect("runtime limit gzip payload should finish")
        }
        InputDefinition::Generated { generator, value } => match generator.as_str() {
            "reference-records" => reference_records(*value),
            "header-bytes" => header_bytes(*value),
            "reference-record-bases" => reference_record_bases(*value),
            "total-reference-bases" => total_reference_bases(*value),
            _ => panic!("unknown runtime limit generator {generator}"),
        },
        InputDefinition::Count { .. }
        | InputDefinition::DeclaredLength { .. }
        | InputDefinition::OverflowModel => {
            panic!("runtime limit case {} has no byte payload", case.id)
        }
    }
}

pub(crate) fn count(case: &RuntimeLimitCase) -> usize {
    match case.input {
        InputDefinition::Count { value } => value,
        _ => panic!("runtime limit case {} is not a count", case.id),
    }
}

pub(crate) fn declared_length(case: &RuntimeLimitCase) -> usize {
    match case.input {
        InputDefinition::DeclaredLength { value } => value,
        _ => panic!("runtime limit case {} is not a declared length", case.id),
    }
}

pub(crate) fn expected_error(case: &RuntimeLimitCase) -> Value {
    json!({
        "schema": "cdr3po.error/1",
        "code": "RESOURCE_LIMIT_EXCEEDED",
        "operation": case.operation,
        "message": "runtime resource limit exceeded",
        "details": {
            "policy": "runtime-limits/2",
            "resource": case.resource,
            "actual": case.actual,
            "limit": case.limit,
        }
    })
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

fn reference_record_bases(length: usize) -> Vec<u8> {
    format!(">IGHV-a*01\n{}\n", "A".repeat(length)).into_bytes()
}

fn reference_records(count: usize) -> Vec<u8> {
    (0..count)
        .map(|index| format!(">IGHV-limit-{index}*01\nA\n"))
        .collect::<String>()
        .into_bytes()
}

fn total_reference_bases(total: usize) -> Vec<u8> {
    const RECORD_BASES: usize = 4_096;
    let mut remaining = total;
    let mut index = 0usize;
    let mut fasta = String::new();
    while remaining > 0 {
        let length = remaining.min(RECORD_BASES);
        fasta.push_str(&format!(
            ">IGHV-total-limit-{index}*01\n{}\n",
            "A".repeat(length)
        ));
        remaining -= length;
        index += 1;
    }
    fasta.into_bytes()
}
