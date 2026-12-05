use std::collections::HashSet;

use crate::runtime::checked;
use crate::trust4::seq_set::has_imgt_chain_prefix;
use crate::GeneSegmentKind;

use super::{
    enforce_limit, format_error, limit_error, Cdr3poError, Cdr3poErrorCode, Cdr3poErrorDetails,
    Cdr3poOperation, RuntimeLimitPolicy, STRICT_CUSTOM_FASTA_POLICY_ID,
};

pub(super) struct ParsedReferenceFasta {
    pub(super) records: Vec<ParsedReferenceRecord>,
    pub(super) source_records: usize,
    pub(super) total_bases: usize,
    pub(super) ignored_records: usize,
}

pub(super) struct ParsedReferenceRecord {
    pub(super) identifier: String,
    pub(super) sequence: String,
    pub(super) kind: GeneSegmentKind,
}

pub(super) fn parse_combined(
    raw: &[u8],
    policy_id: &str,
    limits: &RuntimeLimitPolicy,
) -> Result<ParsedReferenceFasta, Cdr3poError> {
    let mut parser = StrictFastaParser::new(policy_id, limits)?;
    parser.parse_file(raw, RecordKind::Combined { policy_id })?;
    parser.finish()
}

pub(super) fn parse_split(
    v_fasta: &[u8],
    d_fasta: &[u8],
    j_fasta: &[u8],
    limits: &RuntimeLimitPolicy,
) -> Result<ParsedReferenceFasta, Cdr3poError> {
    let total_input_bytes = v_fasta
        .len()
        .checked_add(d_fasta.len())
        .and_then(|value| value.checked_add(j_fasta.len()))
        .ok_or_else(|| {
            limit_error(
                "decompressed_reference_bytes",
                u64::MAX,
                checked::usize_as_u64(limits.decompressed_reference_bytes),
                Cdr3poOperation::ReferenceLoad,
            )
        })?;
    enforce_limit(
        "decompressed_reference_bytes",
        total_input_bytes,
        limits.decompressed_reference_bytes,
        Cdr3poOperation::ReferenceLoad,
    )?;

    let mut parser = StrictFastaParser::new(STRICT_CUSTOM_FASTA_POLICY_ID, limits)?;
    parser.parse_file(v_fasta, RecordKind::Explicit(GeneSegmentKind::V))?;
    parser.parse_file(d_fasta, RecordKind::Explicit(GeneSegmentKind::D))?;
    parser.parse_file(j_fasta, RecordKind::Explicit(GeneSegmentKind::J))?;
    parser.finish()
}

struct StrictFastaParser<'a> {
    limits: &'a RuntimeLimitPolicy,
    duplicate_policy: DuplicatePolicy,
    alphabet: &'static [u8],
    identifiers: HashSet<Vec<u8>>,
    records: Vec<ParsedReferenceRecord>,
    source_records: usize,
    total_bases: usize,
    ignored_records: usize,
}

impl<'a> StrictFastaParser<'a> {
    fn new(policy_id: &str, limits: &'a RuntimeLimitPolicy) -> Result<Self, Cdr3poError> {
        let mut identifiers = HashSet::new();
        checked::try_hash_set_reserve(
            &mut identifiers,
            limits.reference_records,
            "reference_identifier_bytes",
            Cdr3poOperation::ReferenceLoad,
        )?;
        Ok(Self {
            limits,
            duplicate_policy: duplicate_policy(policy_id),
            alphabet: alphabet_policy(policy_id),
            identifiers,
            records: checked::try_vec_with_capacity(
                limits.reference_records,
                "reference_record_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?,
            source_records: 0,
            total_bases: 0,
            ignored_records: 0,
        })
    }

    fn parse_file(&mut self, raw: &[u8], record_kind: RecordKind<'_>) -> Result<(), Cdr3poError> {
        validate_transport(raw)?;
        let mut current_identifier: Option<Vec<u8>> = None;
        let mut current_header_line = 0usize;
        let mut current_sequence = Vec::new();

        for (line_index, line) in raw[..raw.len() - 1]
            .split(|byte| *byte == b'\n')
            .enumerate()
        {
            let line_number = line_index + 1;
            if line.is_empty() {
                return Err(format_error(
                    line_number,
                    "blank_line",
                    "reference FASTA contains a blank line",
                ));
            }
            if line[0] == b'>' {
                self.finish_record(
                    &mut current_identifier,
                    current_header_line,
                    &mut current_sequence,
                    &record_kind,
                )?;
                let header = &line[1..];
                if header.is_empty() || header[0] == b'#' || header[0] == b';' {
                    return Err(format_error(
                        line_number,
                        "header",
                        "reference FASTA header is invalid",
                    ));
                }
                enforce_limit(
                    "header_bytes",
                    header.len(),
                    self.limits.header_bytes,
                    Cdr3poOperation::ReferenceLoad,
                )?;
                let identifier = header
                    .split(|byte| byte.is_ascii_whitespace())
                    .next()
                    .unwrap_or_default();
                if identifier.is_empty() || !identifier.iter().all(u8::is_ascii_graphic) {
                    return Err(format_error(
                        line_number,
                        "identifier",
                        "reference FASTA identifier is invalid",
                    ));
                }
                current_identifier = Some(checked::try_vec_from_slice(
                    identifier,
                    "header_bytes",
                    Cdr3poOperation::ReferenceLoad,
                )?);
                current_header_line = line_number;
                continue;
            }
            if current_identifier.is_none() {
                return Err(format_error(
                    line_number,
                    "sequence",
                    "reference FASTA sequence precedes its first header",
                ));
            }
            if line[0] == b'#' || line[0] == b';' {
                return Err(format_error(
                    line_number,
                    "comment",
                    "reference FASTA comments are not supported",
                ));
            }
            if let Some(invalid) = line.iter().find(|byte| !self.alphabet.contains(byte)) {
                return Err(Cdr3poError::new(
                    Cdr3poErrorCode::ReferenceFormatInvalid,
                    Cdr3poOperation::ReferenceLoad,
                    "reference FASTA contains a nucleotide outside its declared alphabet",
                    Cdr3poErrorDetails::Format {
                        line: line_number,
                        field: format!("alphabet:{:02x}", invalid),
                    },
                ));
            }
            let next = current_sequence
                .len()
                .checked_add(line.len())
                .ok_or_else(|| {
                    limit_error(
                        "reference_record_bases",
                        u64::MAX,
                        checked::usize_as_u64(self.limits.reference_record_bases),
                        Cdr3poOperation::ReferenceLoad,
                    )
                })?;
            enforce_limit(
                "reference_record_bases",
                next,
                self.limits.reference_record_bases,
                Cdr3poOperation::ReferenceLoad,
            )?;
            checked::try_extend_from_slice(
                &mut current_sequence,
                line,
                "reference_record_bases",
                Cdr3poOperation::ReferenceLoad,
            )?;
        }
        self.finish_record(
            &mut current_identifier,
            current_header_line,
            &mut current_sequence,
            &record_kind,
        )
    }

    fn finish_record(
        &mut self,
        current_identifier: &mut Option<Vec<u8>>,
        header_line: usize,
        current_sequence: &mut Vec<u8>,
        record_kind: &RecordKind<'_>,
    ) -> Result<(), Cdr3poError> {
        let Some(identifier) = current_identifier.take() else {
            return Ok(());
        };
        if current_sequence.is_empty() || !current_sequence.iter().any(|byte| *byte != b'.') {
            return Err(format_error(
                header_line.max(1),
                "sequence",
                "reference FASTA record has no sequence",
            ));
        }
        if matches!(self.duplicate_policy, DuplicatePolicy::Unique) {
            if self.identifiers.contains(&identifier) {
                return Err(format_error(
                    header_line.max(1),
                    "duplicate_identifier",
                    "reference FASTA identifier is duplicated",
                ));
            }
            let identifier_key = checked::try_vec_from_slice(
                &identifier,
                "reference_identifier_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?;
            checked::try_hash_set_reserve(
                &mut self.identifiers,
                1,
                "reference_identifier_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?;
            self.identifiers.insert(identifier_key);
        }

        let identifier = String::from_utf8(identifier).map_err(|_| {
            format_error(
                header_line.max(1),
                "identifier",
                "reference FASTA identifier is not UTF-8",
            )
        })?;
        let sequence = String::from_utf8(std::mem::take(current_sequence))
            .expect("the strict alphabet is ASCII");
        let kind = match record_kind {
            RecordKind::Explicit(kind) => Some(kind.clone()),
            RecordKind::Combined { policy_id } => {
                self.classify(&identifier, policy_id, header_line)?
            }
        };

        self.source_records = self.source_records.checked_add(1).ok_or_else(|| {
            limit_error(
                "reference_records",
                u64::MAX,
                checked::usize_as_u64(self.limits.reference_records),
                Cdr3poOperation::ReferenceLoad,
            )
        })?;
        enforce_limit(
            "reference_records",
            self.source_records,
            self.limits.reference_records,
            Cdr3poOperation::ReferenceLoad,
        )?;
        self.total_bases = self
            .total_bases
            .checked_add(sequence.len())
            .ok_or_else(|| {
                limit_error(
                    "total_reference_bases",
                    u64::MAX,
                    checked::usize_as_u64(self.limits.total_reference_bases),
                    Cdr3poOperation::ReferenceLoad,
                )
            })?;
        enforce_limit(
            "total_reference_bases",
            self.total_bases,
            self.limits.total_reference_bases,
            Cdr3poOperation::ReferenceLoad,
        )?;

        if let Some(kind) = kind {
            checked::try_push(
                &mut self.records,
                ParsedReferenceRecord {
                    identifier,
                    sequence,
                    kind,
                },
                "reference_record_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?;
        } else {
            self.ignored_records = self.ignored_records.checked_add(1).ok_or_else(|| {
                limit_error(
                    "reference_records",
                    u64::MAX,
                    checked::usize_as_u64(self.limits.reference_records),
                    Cdr3poOperation::ReferenceLoad,
                )
            })?;
        }
        Ok(())
    }

    fn classify(
        &self,
        identifier: &str,
        policy_id: &str,
        header_line: usize,
    ) -> Result<Option<GeneSegmentKind>, Cdr3poError> {
        if policy_id == "trust4-mouse-imgt-c-fasta/1" && identifier == "IGLL1*01" {
            return Ok(None);
        }
        let kind = crate::infer_gene_segment_kind(identifier).ok_or_else(|| {
            format_error(
                header_line.max(1),
                "classification",
                "reference FASTA identifier cannot be classified as V, D, J, or C",
            )
        })?;
        if !has_imgt_chain_prefix(identifier) {
            return Err(format_error(
                header_line.max(1),
                "classification",
                "reference FASTA identifier has an unsupported receptor chain",
            ));
        }
        Ok(Some(kind))
    }

    fn finish(self) -> Result<ParsedReferenceFasta, Cdr3poError> {
        if self.source_records == 0 {
            return Err(format_error(
                1,
                "records",
                "reference FASTA did not contain records",
            ));
        }
        Ok(ParsedReferenceFasta {
            records: self.records,
            source_records: self.source_records,
            total_bases: self.total_bases,
            ignored_records: self.ignored_records,
        })
    }
}

#[derive(Clone)]
enum RecordKind<'a> {
    Combined { policy_id: &'a str },
    Explicit(GeneSegmentKind),
}

#[derive(Clone, Copy)]
enum DuplicatePolicy {
    Unique,
    AllowAll,
}

fn duplicate_policy(policy_id: &str) -> DuplicatePolicy {
    match policy_id {
        "trust4-human-imgt-c-fasta/1" => DuplicatePolicy::AllowAll,
        _ => DuplicatePolicy::Unique,
    }
}

fn alphabet_policy(policy_id: &str) -> &'static [u8] {
    match policy_id {
        "trust4-mouse-imgt-c-fasta/1" => b"ACGTN.y",
        "trust4-human-imgt-c-fasta/1" => b"ACGTN.",
        _ => b"ACGTN.",
    }
}

fn validate_transport(raw: &[u8]) -> Result<(), Cdr3poError> {
    if raw.is_empty() {
        return Err(format_error(1, "fasta", "reference FASTA is empty"));
    }
    if std::str::from_utf8(raw).is_err() {
        return Err(format_error(
            1,
            "utf8",
            "reference FASTA is not valid UTF-8",
        ));
    }
    if raw.starts_with(&[0xef, 0xbb, 0xbf]) {
        return Err(format_error(
            1,
            "bom",
            "reference FASTA must not contain a byte-order mark",
        ));
    }
    if raw.contains(&b'\r') {
        return Err(format_error(
            1,
            "line_endings",
            "reference FASTA must use LF line endings",
        ));
    }
    if !raw.ends_with(b"\n") {
        return Err(format_error(
            1,
            "line_endings",
            "reference FASTA must end with LF",
        ));
    }
    if raw.iter().any(|byte| *byte < 0x20 && *byte != b'\n') || raw.contains(&0x7f) {
        return Err(format_error(
            1,
            "control_byte",
            "reference FASTA contains a control byte",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifier_set_reservation_failure_is_typed_before_parser_state_exists() {
        let _failure = checked::inject_allocation_failure("reference_identifier_bytes", 1);
        let error = match parse_combined(
            b">IGHV-test*01\nACGT\n",
            STRICT_CUSTOM_FASTA_POLICY_ID,
            super::super::runtime_limits_v1(),
        ) {
            Ok(_) => panic!("injected identifier-set reservation must fail"),
            Err(error) => error,
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "reference_identifier_bytes"
        );
    }

    #[test]
    fn identifier_storage_allocation_failure_is_typed_before_record_commit() {
        let error = {
            let _failure = checked::inject_allocation_failure("reference_identifier_bytes", 2);
            match parse_combined(
                b">IGHV-test*01\nACGT\n",
                STRICT_CUSTOM_FASTA_POLICY_ID,
                super::super::runtime_limits_v1(),
            ) {
                Ok(_) => panic!("injected identifier storage allocation must fail"),
                Err(error) => error,
            }
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "reference_identifier_bytes"
        );

        let parsed = parse_combined(
            b">IGHV-test*01\nACGT\n",
            STRICT_CUSTOM_FASTA_POLICY_ID,
            super::super::runtime_limits_v1(),
        )
        .expect("parser should remain reusable after injected allocation failure");
        assert_eq!(parsed.source_records, 1);
    }

    #[test]
    fn combined_fasta_rejects_non_imgt_three_byte_chain_prefixes() {
        for header in [
            ">IXHV1*01\nACGT\n",
            ">T9BD1*01\nACGT\n",
            ">I1KJ1*01\nACGT\n",
        ] {
            let error = match parse_combined(
                header.as_bytes(),
                STRICT_CUSTOM_FASTA_POLICY_ID,
                super::super::runtime_limits_v1(),
            ) {
                Ok(_) => panic!("invalid 3-byte prefix {header:?} must be rejected"),
                Err(error) => error,
            };
            assert_eq!(error.code(), Cdr3poErrorCode::ReferenceFormatInvalid);
            assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        }

        let valid = parse_combined(
            b">IGHV1*01\nACGT\n",
            STRICT_CUSTOM_FASTA_POLICY_ID,
            super::super::runtime_limits_v1(),
        )
        .expect("valid 3-byte IMGT chain prefix should be accepted");
        assert_eq!(valid.records.len(), 1);
    }

    #[test]
    fn split_fasta_accepts_non_imgt_names_resembling_first_and_third_chain_bytes() {
        let parsed = parse_split(
            b">I1H_v1\nACGTACGT\n",
            b">d1\nACGT\n",
            b">I1K_j1\nACGTACGT\n",
            super::super::runtime_limits_v1(),
        )
        .expect("split FASTA should accept explicit non-IMGT names");
        assert_eq!(parsed.records.len(), 3);
        assert_eq!(parsed.records[0].identifier, "I1H_v1");
        assert_eq!(parsed.records[2].identifier, "I1K_j1");
    }
}
