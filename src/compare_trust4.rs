//! Internal implementation of the `compare-trust4` diagnostic binary.

use std::borrow::Cow;
use std::collections::HashSet;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use crate::runtime::{checked, DIAGNOSTIC_BATCH_SIZE_LIMIT};

use crate::trust4::port::{
    trust4_port_annotation_to_airr_result, trust4_port_annotation_to_calls, Trust4PortAirrResult,
    Trust4PortAnnotationResult, Trust4PortContext,
};
use crate::trust4::seq_set::{GeneType, Overlap, SeqWrapper};
use crate::{
    runtime_limits_v2, AnnotationRequest, AnnotationRuntime, Cdr3poError, Cdr3poOperation,
    JunctionAnnotation, ProfileSelection, QueryScopeEvidence, ReferenceEncoding, ReferenceInput,
    RuntimeConfig, RuntimeLimitPolicyId, SegmentAssignment,
};

#[derive(Debug)]
struct OracleRow {
    sequence_id: String,
    sequence: String,
    rev_comp: String,
    v_call: String,
    d_call: String,
    j_call: String,
    c_call: String,
    v_cigar: String,
    d_cigar: String,
    j_cigar: String,
    c_cigar: String,
    sequence_alignment: String,
    germline_alignment: String,
    cdr1: String,
    cdr2: String,
    junction: String,
    junction_aa: String,
    productive: String,
    v_identity: String,
    j_identity: String,
    complete_vdj: String,
}

#[derive(Debug)]
struct Mismatch {
    sequence_id: String,
    field: &'static str,
    trust4_length: usize,
    rust_length: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Engine {
    Prototype,
    Trust4Port,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CompareMode {
    Diagnostic,
    Singleton,
}

#[derive(Debug)]
struct CompareArgs {
    mode: CompareMode,
    engine: Engine,
    airr_path: PathBuf,
    reference_path: PathBuf,
    query_path: Option<PathBuf>,
    sequence_id: Option<String>,
}

#[derive(Debug, Eq, PartialEq)]
struct ExpectedQuery {
    sequence_id: String,
    sequence: String,
}

const AIRR_COLUMNS: [&str; 21] = [
    "sequence_id",
    "sequence",
    "rev_comp",
    "v_call",
    "d_call",
    "j_call",
    "c_call",
    "v_cigar",
    "d_cigar",
    "j_cigar",
    "c_cigar",
    "sequence_alignment",
    "germline_alignment",
    "cdr1",
    "cdr2",
    "junction",
    "junction_aa",
    "productive",
    "v_identity",
    "j_identity",
    "complete_vdj",
];
const COMPARATOR_EVIDENCE_BYTES: usize = 16 * 1024 * 1024;
#[derive(Debug)]
struct ComparableResult {
    rev_comp: String,
    v_call: String,
    d_call: String,
    j_call: String,
    c_call: String,
    junction: String,
    junction_aa: String,
    productive: String,
}

#[derive(Default)]
struct AirrCounters {
    sequence: Counter,
    v_cigar: Counter,
    d_cigar: Counter,
    j_cigar: Counter,
    c_cigar: Counter,
    sequence_alignment: Counter,
    germline_alignment: Counter,
    cdr1: Counter,
    cdr2: Counter,
    v_identity: Counter,
    j_identity: Counter,
    complete_vdj: Counter,
}

#[derive(Default)]
struct Counter {
    total: usize,
    exact: usize,
}

pub(crate) fn run_from_env() -> Result<(), String> {
    run().map_err(render_typed_error)
}

fn run() -> Result<(), Cdr3poError> {
    let args = parse_args()?;

    let rows = parse_airr_rows_checked(
        &read_text_bounded(
            &args.airr_path,
            COMPARATOR_EVIDENCE_BYTES,
            "comparator_airr_bytes",
            "airr.utf8",
            "TRUST4 AIRR TSV",
        )?,
        args.mode,
    )?;
    if args.mode == CompareMode::Singleton {
        let query_path = args
            .query_path
            .as_deref()
            .ok_or_else(|| comparator_invalid("arguments", "singleton query FASTA is required"))?;
        let queries = parse_expected_queries(&read_text_bounded(
            query_path,
            COMPARATOR_EVIDENCE_BYTES,
            "comparator_query_fasta_bytes",
            "query_fasta.utf8",
            "expected query FASTA",
        )?)?;
        return run_singleton_comparison(&rows, &queries, &args.reference_path);
    }
    let reference_bytes = read_reference_bytes_bounded(&args.reference_path)?;
    let runtime = load_runtime(&reference_bytes)?;

    if let Some(sequence_id) = args.sequence_id.as_ref() {
        let row_index = rows
            .iter()
            .position(|row| row.sequence_id == *sequence_id)
            .ok_or_else(|| {
                comparator_invalid(
                    "airr.sequence_id",
                    format!("TRUST4 AIRR TSV does not contain sequence_id {sequence_id}"),
                )
            })?;
        let row = &rows[row_index];
        match args.engine {
            Engine::Prototype => print_prototype_diagnostics(row, &runtime)?,
            Engine::Trust4Port => {
                let annotations = trust4_port_annotations(&rows, &runtime)?;
                print_trust4_port_diagnostics(
                    row,
                    runtime.diagnostic_context(),
                    &annotations[row_index],
                )?;
            }
        }
        return Ok(());
    }

    let trust4_port_annotations = (args.engine == Engine::Trust4Port)
        .then(|| trust4_port_annotations(&rows, &runtime))
        .transpose()?;
    let mut rev_comp = Counter::default();
    let mut v_call = Counter::default();
    let mut d_call = Counter::default();
    let mut d_alternative = Counter::default();
    let mut j_call = Counter::default();
    let mut c_call = Counter::default();
    let mut junction = Counter::default();
    let mut junction_aa = Counter::default();
    let mut productive = Counter::default();
    let mut airr_counters = if args.engine == Engine::Trust4Port {
        Some(AirrCounters::default())
    } else {
        None
    };
    let mut mismatches = Vec::new();

    for (row_index, row) in rows.iter().enumerate() {
        let result = match args.engine {
            Engine::Prototype => prototype_comparable_result(&row.sequence, &runtime)?,
            Engine::Trust4Port => {
                let context = runtime.diagnostic_context();
                let annotation = &trust4_port_annotations
                    .as_ref()
                    .expect("trust4-port annotations are built above")[row_index];
                trust4_port_comparable_result(annotation, context)?
            }
        };

        if let (Engine::Trust4Port, Some(counters)) = (args.engine, airr_counters.as_mut()) {
            let context = runtime.diagnostic_context();
            let annotation = &trust4_port_annotations
                .as_ref()
                .expect("trust4-port annotations are built above")[row_index];
            let airr_result = trust4_port_annotation_to_airr_result(annotation, context)?;
            compare_trust4_port_airr_fields(row, &airr_result, counters, &mut mismatches)?;
        }

        compare_field(
            row,
            "rev_comp",
            &row.rev_comp,
            &result.rev_comp,
            &mut rev_comp,
            &mut mismatches,
        )?;
        compare_field(
            row,
            "v_call",
            &row.v_call,
            &result.v_call,
            &mut v_call,
            &mut mismatches,
        )?;
        compare_field(
            row,
            "d_call",
            &row.d_call,
            &result.d_call,
            &mut d_call,
            &mut mismatches,
        )?;
        compare_alternative_field(&row.d_call, &result.d_call, &mut d_alternative)?;
        compare_field(
            row,
            "j_call",
            &row.j_call,
            &result.j_call,
            &mut j_call,
            &mut mismatches,
        )?;
        compare_field(
            row,
            "c_call",
            &row.c_call,
            &result.c_call,
            &mut c_call,
            &mut mismatches,
        )?;
        compare_field(
            row,
            "junction",
            &row.junction,
            &result.junction,
            &mut junction,
            &mut mismatches,
        )?;
        compare_field(
            row,
            "junction_aa",
            &row.junction_aa,
            &result.junction_aa,
            &mut junction_aa,
            &mut mismatches,
        )?;
        compare_field(
            row,
            "productive",
            &row.productive,
            &result.productive,
            &mut productive,
            &mut mismatches,
        )?;
    }

    println!("Engine\t{}", engine_name(args.engine));
    println!("Compared {} TRUST4 rows", rows.len());
    print_counter("rev_comp", &rev_comp);
    print_counter("v_call", &v_call);
    print_counter("d_call_exact", &d_call);
    print_counter("d_call_alternative", &d_alternative);
    print_counter("j_call", &j_call);
    print_counter("c_call", &c_call);
    print_counter("junction", &junction);
    print_counter("junction_aa", &junction_aa);
    print_counter("productive", &productive);

    if let Some(counters) = airr_counters.as_ref() {
        println!("\nAIRR");
        print_counter("sequence", &counters.sequence);
        print_counter("v_cigar", &counters.v_cigar);
        print_counter("d_cigar", &counters.d_cigar);
        print_counter("j_cigar", &counters.j_cigar);
        print_counter("c_cigar", &counters.c_cigar);
        print_counter("sequence_alignment", &counters.sequence_alignment);
        print_counter("germline_alignment", &counters.germline_alignment);
        print_counter("cdr1", &counters.cdr1);
        print_counter("cdr2", &counters.cdr2);
        print_counter("v_identity", &counters.v_identity);
        print_counter("j_identity", &counters.j_identity);
        print_counter("complete_vdj", &counters.complete_vdj);
    }

    if !mismatches.is_empty() {
        print_mismatches(&mismatches);
        return comparison_failure("TRUST4", &mismatches)
            .map_err(|message| comparator_invalid("comparison", message));
    }

    Ok(())
}

fn parse_args() -> Result<CompareArgs, Cdr3poError> {
    parse_args_from(collect_arguments(env::args_os())?)
}

fn collect_arguments<I>(arguments: I) -> Result<Vec<OsString>, Cdr3poError>
where
    I: IntoIterator<Item = OsString>,
{
    let arguments = arguments.into_iter();
    let mut collected = checked::try_vec_with_capacity(
        arguments.size_hint().0,
        "comparator_argument_vector",
        crate::Cdr3poOperation::Annotation,
    )?;
    for argument in arguments {
        checked::try_push(
            &mut collected,
            argument,
            "comparator_argument_vector",
            crate::Cdr3poOperation::Annotation,
        )?;
    }
    Ok(collected)
}

fn parse_args_from(mut raw_args: Vec<OsString>) -> Result<CompareArgs, Cdr3poError> {
    let program = raw_args
        .first()
        .map(|arg| arg.to_string_lossy())
        .unwrap_or(Cow::Borrowed("compare-trust4"));
    let mut mode = CompareMode::Diagnostic;
    let mut engine = Engine::Trust4Port;
    let mut positional = checked::try_vec_with_capacity(
        raw_args.len().min(3),
        "comparator_positional_arguments",
        crate::Cdr3poOperation::Annotation,
    )?;
    let mut end_of_options = false;
    let mut index = 1usize;

    while index < raw_args.len() {
        if end_of_options {
            checked::try_push(
                &mut positional,
                index,
                "comparator_positional_arguments",
                crate::Cdr3poOperation::Annotation,
            )?;
            index += 1;
            continue;
        }

        let current = raw_args[index].as_os_str();
        if current == OsStr::new("--") {
            end_of_options = true;
            index += 1;
            continue;
        }

        if current.as_encoded_bytes().starts_with(b"-") {
            let value = require_utf8_option(current)?;
            match value {
                "--mode" => {
                    index += 1;
                    let Some(value) = raw_args.get(index) else {
                        return Err(comparator_invalid("arguments", compare_usage(&program)));
                    };
                    mode = parse_mode(require_utf8_option(value)?)?;
                }
                value if value.starts_with("--mode=") => {
                    let value = value
                        .split_once('=')
                        .map(|(_, value)| value)
                        .unwrap_or_default();
                    mode = parse_mode(value)?;
                }
                "--strict" => mode = CompareMode::Singleton,
                "--engine" => {
                    index += 1;
                    let Some(value) = raw_args.get(index) else {
                        return Err(comparator_invalid("arguments", compare_usage(&program)));
                    };
                    engine = parse_engine(require_utf8_option(value)?)?;
                }
                value if value.starts_with("--engine=") => {
                    let value = value
                        .split_once('=')
                        .map(|(_, value)| value)
                        .unwrap_or_default();
                    engine = parse_engine(value)?;
                }
                _ => {
                    return Err(comparator_invalid(
                        "arguments",
                        format!("unknown option {value}"),
                    ))
                }
            }
        } else {
            checked::try_push(
                &mut positional,
                index,
                "comparator_positional_arguments",
                crate::Cdr3poOperation::Annotation,
            )?;
        }
        index += 1;
    }

    let (airr_path, query_path, reference_path, sequence_id) = match mode {
        CompareMode::Diagnostic => {
            if positional.len() != 2 && positional.len() != 3 {
                return Err(comparator_invalid("arguments", compare_usage(&program)));
            }
            let sequence_id = positional
                .get(2)
                .map(|index| {
                    std::mem::take(&mut raw_args[*index])
                        .into_string()
                        .map_err(|_| {
                            comparator_invalid(
                                "arguments.sequence_id",
                                "sequence_id argument is not valid UTF-8",
                            )
                        })
                })
                .transpose()?;
            (
                PathBuf::from(std::mem::take(&mut raw_args[positional[0]])),
                None,
                PathBuf::from(std::mem::take(&mut raw_args[positional[1]])),
                sequence_id,
            )
        }
        CompareMode::Singleton => {
            if engine != Engine::Trust4Port || positional.len() != 3 {
                return Err(comparator_invalid("arguments", compare_usage(&program)));
            }
            (
                PathBuf::from(std::mem::take(&mut raw_args[positional[0]])),
                Some(PathBuf::from(std::mem::take(&mut raw_args[positional[1]]))),
                PathBuf::from(std::mem::take(&mut raw_args[positional[2]])),
                None,
            )
        }
    };

    Ok(CompareArgs {
        mode,
        engine,
        airr_path,
        reference_path,
        query_path,
        sequence_id,
    })
}

fn require_utf8_option(argument: &OsStr) -> Result<&str, Cdr3poError> {
    argument
        .to_str()
        .ok_or_else(|| comparator_invalid("arguments", "CLI option argument is not valid UTF-8"))
}

fn compare_usage(program: &str) -> String {
    format!(
        "usage: {program} [--engine trust4-port|prototype] <trust4-airr.tsv> <combined-vdj-c.fasta> [sequence_id]\n       {program} --mode singleton <trust4-airr.tsv> <queries.fasta> <combined-vdj-c.fasta>"
    )
}

fn parse_mode(value: &str) -> Result<CompareMode, Cdr3poError> {
    match value {
        "diagnostic" => Ok(CompareMode::Diagnostic),
        "singleton" | "strict" => Ok(CompareMode::Singleton),
        _ => Err(comparator_invalid(
            "arguments.mode",
            format!("unknown mode {value}; expected diagnostic or singleton"),
        )),
    }
}

fn parse_engine(value: &str) -> Result<Engine, Cdr3poError> {
    match value {
        "prototype" => Ok(Engine::Prototype),
        "trust4-port" => Ok(Engine::Trust4Port),
        _ => Err(comparator_invalid(
            "arguments.engine",
            format!("unknown engine {value}; expected trust4-port or prototype"),
        )),
    }
}

fn engine_name(engine: Engine) -> &'static str {
    match engine {
        Engine::Prototype => "prototype",
        Engine::Trust4Port => "trust4-port",
    }
}

fn load_runtime(reference_bytes: &[u8]) -> Result<AnnotationRuntime, Cdr3poError> {
    AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(reference_bytes, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
}

fn enforce_diagnostic_batch_limit(actual: usize) -> Result<(), Cdr3poError> {
    if actual <= DIAGNOSTIC_BATCH_SIZE_LIMIT {
        return Ok(());
    }
    Err(Cdr3poError::resource_limit_for_operation(
        "diagnostic_batch_size",
        checked::usize_as_u64(actual),
        checked::usize_as_u64(DIAGNOSTIC_BATCH_SIZE_LIMIT),
        Cdr3poOperation::Annotation,
    ))
}

fn render_typed_error(error: Cdr3poError) -> String {
    let mut json = error
        .to_json_checked()
        .unwrap_or_else(|_| error.to_string());
    if json.ends_with('\n') {
        json.pop();
    }
    json
}

fn run_singleton_comparison(
    rows: &[OracleRow],
    queries: &[ExpectedQuery],
    reference_path: &Path,
) -> Result<(), Cdr3poError> {
    validate_expected_row_order(rows, queries)
        .map_err(|message| comparator_invalid("singleton.order", message))?;

    let reference_bytes = read_reference_bytes_bounded(reference_path)?;
    let mut mismatches = Vec::new();
    let runtime = load_runtime(&reference_bytes)?;

    for (index, (row, query)) in rows.iter().zip(queries).enumerate() {
        let record = runtime.annotate(AnnotationRequest {
            sequence: &query.sequence,
            scope: QueryScopeEvidence::Unspecified,
        })?;
        validate_expected_sequence(row, &record.result().airr.sequence, index)
            .map_err(|message| comparator_invalid("singleton.order", message))?;
        compare_singleton_result(row, record.result(), &mut mismatches)?;
    }

    println!("Mode\tsingleton");
    println!("Compared {} TRUST4 rows", rows.len());

    if mismatches.is_empty() {
        return Ok(());
    }

    print_mismatches(&mismatches);
    comparison_failure("singleton TRUST4", &mismatches)
        .map_err(|message| comparator_invalid("comparison", message))
}

fn read_reference_bytes_bounded(path: &Path) -> Result<Vec<u8>, Cdr3poError> {
    read_bytes_bounded(
        path,
        runtime_limits_v2().decompressed_reference_bytes,
        "decompressed_reference_bytes",
        "combined V/D/J/C FASTA",
        crate::Cdr3poOperation::ReferenceLoad,
        comparator_reference_io_error,
    )
}

fn read_text_bounded(
    path: &Path,
    limit: usize,
    resource: &str,
    field: &str,
    label: &str,
) -> Result<String, Cdr3poError> {
    let bytes = read_bytes_bounded(
        path,
        limit,
        resource,
        label,
        crate::Cdr3poOperation::Annotation,
        comparator_invalid,
    )?;
    String::from_utf8(bytes)
        .map_err(|_| comparator_invalid(field, format!("{label} is not valid UTF-8")))
}

fn read_bytes_bounded<F>(
    path: &Path,
    limit: usize,
    resource: &str,
    label: &str,
    operation: crate::Cdr3poOperation,
    io_error: F,
) -> Result<Vec<u8>, Cdr3poError>
where
    F: Fn(&str, String) -> Cdr3poError,
{
    let sentinel = limit
        .checked_add(1)
        .ok_or_else(|| comparator_resource_error(resource, u64::MAX, limit, operation))?;
    let mut file =
        File::open(path).map_err(|_| io_error("io", format!("failed to read {label}")))?;
    let mut bytes =
        crate::runtime::checked::try_vec_with_capacity(limit.min(8 * 1024), resource, operation)?;
    let mut limited = file
        .by_ref()
        .take(crate::runtime::checked::usize_as_u64(sentinel));
    let mut chunk = [0u8; 8 * 1024];
    loop {
        let count = match limited.read(&mut chunk) {
            Ok(count) => count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => {
                return Err(io_error("io", format!("failed to read {label}")));
            }
        };
        if count == 0 {
            break;
        }
        checked::try_extend_from_slice(&mut bytes, &chunk[..count], resource, operation)?;
    }
    if bytes.len() > limit {
        return Err(comparator_resource_error(
            resource,
            crate::runtime::checked::usize_as_u64(bytes.len()),
            limit,
            operation,
        ));
    }
    Ok(bytes)
}

fn comparator_invalid(field: &str, message: impl Into<String>) -> Cdr3poError {
    Cdr3poError::annotation_invalid(field, message)
}

fn comparator_reference_io_error(field: &str, message: String) -> Cdr3poError {
    Cdr3poError::reference_format_invalid(field, &message)
}

fn comparator_resource_error(
    resource: &str,
    actual: u64,
    limit: usize,
    operation: crate::Cdr3poOperation,
) -> Cdr3poError {
    Cdr3poError::resource_limit_for_operation(
        resource,
        actual,
        crate::runtime::checked::usize_as_u64(limit),
        operation,
    )
}

#[cfg(test)]
fn map_singleton_queries<T, F>(queries: &[ExpectedQuery], mut annotate: F) -> Vec<T>
where
    F: FnMut(&str) -> T,
{
    queries
        .iter()
        .map(|query| annotate(&query.sequence))
        .collect()
}

fn compare_singleton_result(
    row: &OracleRow,
    result: &crate::AnnotationResult,
    mismatches: &mut Vec<Mismatch>,
) -> Result<(), Cdr3poError> {
    compare_value(
        row,
        "sequence",
        &row.sequence,
        &result.airr.sequence,
        mismatches,
    )?;
    compare_value(row, "rev_comp", &row.rev_comp, &result.rev_comp, mismatches)?;
    compare_value(
        row,
        "v_call",
        &row.v_call,
        result
            .v_call
            .as_ref()
            .map(|call| call.id.as_str())
            .unwrap_or(""),
        mismatches,
    )?;
    compare_value(
        row,
        "d_call",
        &row.d_call,
        result
            .d_call
            .as_ref()
            .map(|call| call.id.as_str())
            .unwrap_or(""),
        mismatches,
    )?;
    compare_value(
        row,
        "j_call",
        &row.j_call,
        result
            .j_call
            .as_ref()
            .map(|call| call.id.as_str())
            .unwrap_or(""),
        mismatches,
    )?;
    compare_value(
        row,
        "c_call",
        &row.c_call,
        result
            .c_call
            .as_ref()
            .map(|call| call.id.as_str())
            .unwrap_or(""),
        mismatches,
    )?;
    compare_value(
        row,
        "v_cigar",
        &row.v_cigar,
        &result.airr.v_cigar,
        mismatches,
    )?;
    compare_value(
        row,
        "d_cigar",
        &row.d_cigar,
        &result.airr.d_cigar,
        mismatches,
    )?;
    compare_value(
        row,
        "j_cigar",
        &row.j_cigar,
        &result.airr.j_cigar,
        mismatches,
    )?;
    compare_value(
        row,
        "c_cigar",
        &row.c_cigar,
        &result.airr.c_cigar,
        mismatches,
    )?;
    compare_value(
        row,
        "sequence_alignment",
        &row.sequence_alignment,
        &result.airr.sequence_alignment,
        mismatches,
    )?;
    compare_value(
        row,
        "germline_alignment",
        &row.germline_alignment,
        &result.airr.germline_alignment,
        mismatches,
    )?;
    compare_value(row, "cdr1", &row.cdr1, &result.airr.cdr1, mismatches)?;
    compare_value(row, "cdr2", &row.cdr2, &result.airr.cdr2, mismatches)?;
    compare_value(
        row,
        "junction",
        &row.junction,
        result
            .junction
            .as_ref()
            .map(|junction| junction.sequence.as_str())
            .unwrap_or(""),
        mismatches,
    )?;
    compare_value(
        row,
        "junction_aa",
        &row.junction_aa,
        result
            .junction
            .as_ref()
            .map(|junction| junction.amino_acids.as_str())
            .unwrap_or(""),
        mismatches,
    )?;
    let productive = result
        .junction
        .as_ref()
        .and_then(|junction| junction.productive)
        .map(|productive| if productive { "T" } else { "F" })
        .unwrap_or("");
    compare_value(row, "productive", &row.productive, productive, mismatches)?;
    compare_value(
        row,
        "v_identity",
        &row.v_identity,
        &result.airr.v_identity,
        mismatches,
    )?;
    compare_value(
        row,
        "j_identity",
        &row.j_identity,
        &result.airr.j_identity,
        mismatches,
    )?;
    compare_value(
        row,
        "complete_vdj",
        &row.complete_vdj,
        &result.airr.complete_vdj,
        mismatches,
    )?;
    Ok(())
}

#[cfg(test)]
fn compare_singleton_fields(
    row: &OracleRow,
    calls: &crate::trust4::port::Trust4PortCallResult,
    airr: &Trust4PortAirrResult,
    mismatches: &mut Vec<Mismatch>,
) -> Result<(), Cdr3poError> {
    compare_value(row, "sequence", &row.sequence, &airr.sequence, mismatches)?;
    compare_value(row, "rev_comp", &row.rev_comp, &calls.rev_comp, mismatches)?;
    compare_value(row, "v_call", &row.v_call, &calls.v_call, mismatches)?;
    compare_value(row, "d_call", &row.d_call, &calls.d_call, mismatches)?;
    compare_value(row, "j_call", &row.j_call, &calls.j_call, mismatches)?;
    compare_value(row, "c_call", &row.c_call, &calls.c_call, mismatches)?;
    compare_value(row, "v_cigar", &row.v_cigar, &airr.v_cigar, mismatches)?;
    compare_value(row, "d_cigar", &row.d_cigar, &airr.d_cigar, mismatches)?;
    compare_value(row, "j_cigar", &row.j_cigar, &airr.j_cigar, mismatches)?;
    compare_value(row, "c_cigar", &row.c_cigar, &airr.c_cigar, mismatches)?;
    compare_value(
        row,
        "sequence_alignment",
        &row.sequence_alignment,
        &airr.sequence_alignment,
        mismatches,
    )?;
    compare_value(
        row,
        "germline_alignment",
        &row.germline_alignment,
        &airr.germline_alignment,
        mismatches,
    )?;
    compare_value(row, "cdr1", &row.cdr1, &airr.cdr1, mismatches)?;
    compare_value(row, "cdr2", &row.cdr2, &airr.cdr2, mismatches)?;
    compare_value(row, "junction", &row.junction, &calls.junction, mismatches)?;
    compare_value(
        row,
        "junction_aa",
        &row.junction_aa,
        &calls.junction_aa,
        mismatches,
    )?;
    compare_value(
        row,
        "productive",
        &row.productive,
        &calls.productive,
        mismatches,
    )?;
    compare_value(
        row,
        "v_identity",
        &row.v_identity,
        &airr.v_identity,
        mismatches,
    )?;
    compare_value(
        row,
        "j_identity",
        &row.j_identity,
        &airr.j_identity,
        mismatches,
    )?;
    compare_value(
        row,
        "complete_vdj",
        &row.complete_vdj,
        &airr.complete_vdj,
        mismatches,
    )?;
    Ok(())
}

fn compare_value(
    row: &OracleRow,
    field: &'static str,
    trust4: &str,
    rust: &str,
    mismatches: &mut Vec<Mismatch>,
) -> Result<(), Cdr3poError> {
    if trust4 != rust {
        checked::try_push(
            mismatches,
            Mismatch {
                sequence_id: checked::try_string_from_str(
                    &row.sequence_id,
                    "comparator_mismatch_bytes",
                    crate::Cdr3poOperation::Annotation,
                )?,
                field,
                trust4_length: trust4.len(),
                rust_length: rust.len(),
            },
            "comparator_mismatch_bytes",
            crate::Cdr3poOperation::Annotation,
        )?;
    }
    Ok(())
}

fn validate_expected_row_order(
    rows: &[OracleRow],
    queries: &[ExpectedQuery],
) -> Result<(), String> {
    if rows.len() != queries.len() {
        return Err(format!(
            "singleton TRUST4 row count mismatch: AIRR={} expected={}",
            rows.len(),
            queries.len()
        ));
    }

    for (index, (row, query)) in rows.iter().zip(queries).enumerate() {
        if row.sequence_id != query.sequence_id {
            return Err(format!(
                "singleton TRUST4 sequence_id order mismatch at row {}: expected {} got {}",
                index + 1,
                query.sequence_id,
                row.sequence_id
            ));
        }
    }

    Ok(())
}

fn validate_expected_sequence(row: &OracleRow, prepared: &str, index: usize) -> Result<(), String> {
    if row.sequence != prepared {
        return Err(format!(
            "singleton TRUST4 sequence mismatch at row {} for sequence_id {}",
            index + 1,
            row.sequence_id
        ));
    }
    Ok(())
}

fn parse_expected_queries(input: &str) -> Result<Vec<ExpectedQuery>, Cdr3poError> {
    let mut queries = checked::try_vec_with_capacity(
        input
            .lines()
            .filter(|line| line.starts_with('>'))
            .take(DIAGNOSTIC_BATCH_SIZE_LIMIT)
            .count(),
        "comparator_query_rows",
        crate::Cdr3poOperation::Annotation,
    )?;
    let mut seen_ids = HashSet::new();
    checked::try_hash_set_reserve(
        &mut seen_ids,
        queries.capacity(),
        "comparator_query_ids",
        crate::Cdr3poOperation::Annotation,
    )?;
    let mut current_id: Option<String> = None;
    let mut current_sequence = String::new();

    for (line_index, line) in input.lines().enumerate() {
        let line_number = line_index + 1;
        if line.chars().all(crate::runtime::is_ecmascript_whitespace) {
            return Err(comparator_invalid(
                "query_fasta.blank_line",
                format!("expected query FASTA contains a blank line {line_number}"),
            ));
        }

        if let Some(header) = line.strip_prefix('>') {
            if let Some(sequence_id) = current_id.take() {
                if current_sequence.is_empty() {
                    return Err(comparator_invalid(
                        "query_fasta.sequence",
                        format!("expected query FASTA record {sequence_id} has no sequence"),
                    ));
                }
                checked::try_push(
                    &mut queries,
                    ExpectedQuery {
                        sequence_id,
                        sequence: std::mem::take(&mut current_sequence),
                    },
                    "comparator_query_rows",
                    crate::Cdr3poOperation::Annotation,
                )?;
            }

            let sequence_id = header
                .split_whitespace()
                .next()
                .filter(|value| !value.is_empty())
                .ok_or_else(|| {
                    comparator_invalid(
                        "query_fasta.header",
                        format!("expected query FASTA has an empty header at line {line_number}"),
                    )
                })?;
            let sequence_id = checked::try_string_from_str(
                sequence_id,
                "comparator_query_fields",
                crate::Cdr3poOperation::Annotation,
            )?;
            if seen_ids.contains(&sequence_id) {
                return Err(comparator_invalid(
                    "query_fasta.sequence_id",
                    format!("expected query FASTA contains duplicate sequence_id {sequence_id}"),
                ));
            }
            let identifier_key = checked::try_string_from_str(
                &sequence_id,
                "comparator_query_ids",
                crate::Cdr3poOperation::Annotation,
            )?;
            checked::try_hash_set_reserve(
                &mut seen_ids,
                1,
                "comparator_query_ids",
                crate::Cdr3poOperation::Annotation,
            )?;
            seen_ids.insert(identifier_key);
            current_id = Some(sequence_id);
        } else if current_id.is_some() {
            checked::try_string_push_str(
                &mut current_sequence,
                line,
                "comparator_query_fields",
                crate::Cdr3poOperation::Annotation,
            )?;
        } else {
            return Err(comparator_invalid(
                "query_fasta.sequence",
                format!(
                    "expected query FASTA has sequence data before a header at line {line_number}"
                ),
            ));
        }
    }

    if let Some(sequence_id) = current_id {
        if current_sequence.is_empty() {
            return Err(comparator_invalid(
                "query_fasta.sequence",
                format!("expected query FASTA record {sequence_id} has no sequence"),
            ));
        }
        checked::try_push(
            &mut queries,
            ExpectedQuery {
                sequence_id,
                sequence: current_sequence,
            },
            "comparator_query_rows",
            crate::Cdr3poOperation::Annotation,
        )?;
    }

    if queries.is_empty() {
        return Err(comparator_invalid(
            "query_fasta.records",
            "expected query FASTA did not contain any records",
        ));
    }

    Ok(queries)
}

fn trust4_port_annotations(
    rows: &[OracleRow],
    runtime: &AnnotationRuntime,
) -> Result<Vec<Trust4PortAnnotationResult>, Cdr3poError> {
    let mut sequences = crate::runtime::checked::try_vec_with_capacity(
        rows.len(),
        "diagnostic_batch_query_bytes",
        crate::Cdr3poOperation::Annotation,
    )?;
    for row in rows {
        crate::runtime::checked::try_push(
            &mut sequences,
            crate::runtime::checked::try_string_from_str(
                &row.sequence,
                "diagnostic_batch_query_bytes",
                crate::Cdr3poOperation::Annotation,
            )?,
            "diagnostic_batch_query_bytes",
            crate::Cdr3poOperation::Annotation,
        )?;
    }
    runtime.diagnostic_batch(&sequences)
}

fn prototype_comparable_result(
    sequence: &str,
    runtime: &AnnotationRuntime,
) -> Result<ComparableResult, Cdr3poError> {
    let result = runtime.prototype_annotation(sequence)?;
    let copy = |value: &str| {
        checked::try_string_from_str(
            value,
            "comparator_prototype_result_bytes",
            crate::Cdr3poOperation::Annotation,
        )
    };
    Ok(ComparableResult {
        rev_comp: copy(if result.rev_comp { "T" } else { "F" })?,
        v_call: copy(assignment_id(&result.v_call))?,
        d_call: copy(assignment_id(&result.d_call))?,
        j_call: copy(assignment_id(&result.j_call))?,
        c_call: copy(assignment_id(&result.c_call))?,
        junction: result
            .junction
            .as_ref()
            .map(|junction| copy(&junction.sequence))
            .transpose()?
            .unwrap_or_default(),
        junction_aa: result
            .junction
            .as_ref()
            .map(|junction| copy(&junction.amino_acids))
            .transpose()?
            .unwrap_or_default(),
        productive: result
            .junction
            .as_ref()
            .map(|junction| copy(if junction.productive { "T" } else { "F" }))
            .transpose()?
            .unwrap_or_default(),
    })
}

fn trust4_port_comparable_result(
    annotation: &Trust4PortAnnotationResult,
    context: &Trust4PortContext,
) -> Result<ComparableResult, Cdr3poError> {
    let calls = trust4_port_annotation_to_calls(annotation, context)?;
    Ok(ComparableResult {
        rev_comp: calls.rev_comp,
        v_call: calls.v_call,
        d_call: calls.d_call,
        j_call: calls.j_call,
        c_call: calls.c_call,
        junction: calls.junction,
        junction_aa: calls.junction_aa,
        productive: calls.productive,
    })
}

fn print_prototype_diagnostics(
    row: &OracleRow,
    runtime: &AnnotationRuntime,
) -> Result<(), Cdr3poError> {
    let diagnostics = runtime.prototype_diagnostics(&row.sequence)?;

    print_oracle_diagnostics(row, engine_name(Engine::Prototype));
    println!("Rust Selected");
    println!(
        "rev_comp\t{}",
        if diagnostics.result.rev_comp {
            "T"
        } else {
            "F"
        }
    );
    print_selected_assignment("v_call", diagnostics.result.v_call.as_ref());
    print_selected_assignment("d_call", diagnostics.result.d_call.as_ref());
    print_selected_assignment("j_call", diagnostics.result.j_call.as_ref());
    print_selected_assignment("c_call", diagnostics.result.c_call.as_ref());
    print_selected_junction(diagnostics.result.junction.as_ref());
    println!();
    print_candidates("Top V Candidates", &diagnostics.v_candidates);
    print_candidates("Top J Candidates", &diagnostics.j_candidates);
    print_candidates("Top D Candidates", &diagnostics.d_candidates);
    Ok(())
}

fn print_trust4_port_diagnostics(
    row: &OracleRow,
    context: &Trust4PortContext,
    annotation: &Trust4PortAnnotationResult,
) -> Result<(), Cdr3poError> {
    let result = trust4_port_comparable_result(annotation, context)?;
    let airr = trust4_port_annotation_to_airr_result(annotation, context)?;

    print_oracle_diagnostics(row, engine_name(Engine::Trust4Port));
    println!("Trust4 Port Selected");
    println!("rev_comp\t{}", result.rev_comp);
    print_port_overlap(
        "v_call",
        &annotation.result.gene_overlaps[GeneType::V as usize],
        &context.seqs,
    );
    print_port_overlap(
        "d_call",
        &annotation.result.gene_overlaps[GeneType::D as usize],
        &context.seqs,
    );
    print_port_overlap(
        "j_call",
        &annotation.result.gene_overlaps[GeneType::J as usize],
        &context.seqs,
    );
    print_port_overlap(
        "c_call",
        &annotation.result.gene_overlaps[GeneType::C as usize],
        &context.seqs,
    );
    println!("junction\t{}", empty_as_null(&result.junction));
    println!("junction_aa\t{}", empty_as_null(&result.junction_aa));
    println!("productive\t{}", empty_as_null(&result.productive));
    println!();
    println!("Trust4 Port AIRR Fields");
    println!("v_cigar\t{}", empty_as_null(&airr.v_cigar));
    println!("d_cigar\t{}", empty_as_null(&airr.d_cigar));
    println!("j_cigar\t{}", empty_as_null(&airr.j_cigar));
    println!("c_cigar\t{}", empty_as_null(&airr.c_cigar));
    println!("v_identity\t{}", empty_as_null(&airr.v_identity));
    println!("j_identity\t{}", empty_as_null(&airr.j_identity));
    println!("complete_vdj\t{}", airr.complete_vdj);
    print_port_gene_candidates(
        "Top Trust4 Port V Overlaps",
        GeneType::V,
        &annotation.result.all_overlaps,
        &context.seqs,
        12,
    );
    print_port_gene_candidates(
        "Trust4 Port Secondary V Overlaps",
        GeneType::V,
        &annotation.result.secondary_gene_overlaps,
        &context.seqs,
        12,
    );

    Ok(())
}

fn print_oracle_diagnostics(row: &OracleRow, engine: &str) {
    println!("Diagnostics for {}", row.sequence_id);
    println!("engine\t{engine}");
    println!("sequence_length\t{}", row.sequence.len());
    println!();
    println!("Oracle");
    println!("rev_comp\t{}", empty_as_null(&row.rev_comp));
    println!(
        "v_call\t{}\tv_cigar\t{}\tv_identity\t{}",
        empty_as_null(&row.v_call),
        empty_as_null(&row.v_cigar),
        empty_as_null(&row.v_identity),
    );
    println!(
        "d_call\t{}\td_cigar\t{}",
        empty_as_null(&row.d_call),
        empty_as_null(&row.d_cigar),
    );
    println!(
        "j_call\t{}\tj_cigar\t{}\tj_identity\t{}",
        empty_as_null(&row.j_call),
        empty_as_null(&row.j_cigar),
        empty_as_null(&row.j_identity),
    );
    println!(
        "c_call\t{}\tc_cigar\t{}",
        empty_as_null(&row.c_call),
        empty_as_null(&row.c_cigar),
    );
    println!("junction\t{}", empty_as_null(&row.junction));
    println!("junction_aa\t{}", empty_as_null(&row.junction_aa));
    println!("productive\t{}", empty_as_null(&row.productive));
    println!();
}

fn print_port_overlap(label: &str, overlap: &Overlap, seqs: &[SeqWrapper]) {
    let Some(seq_idx) = overlap.seq_idx else {
        println!("{label}\tnull");
        return;
    };
    let Some(seq) = seqs.get(seq_idx) else {
        println!("{label}\tnull");
        return;
    };

    println!(
        "{label}\t{}\tmatches\t{}\tsimilarity\t{:.4}\tq\t{}-{}\tr\t{}-{}",
        seq.name,
        overlap.match_count,
        overlap.similarity,
        overlap.read_start + 1,
        overlap.read_end + 1,
        overlap.seq_start + 1,
        overlap.seq_end + 1,
    );
}

fn print_port_gene_candidates(
    title: &str,
    gene_type: GeneType,
    overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    limit: usize,
) {
    println!();
    println!("{title}");

    let mut printed = 0usize;
    for overlap in overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };
        if seq.gene_type() != Some(gene_type) {
            continue;
        }

        println!(
            "{}\tseq_idx\t{}\t{}\tmatches\t{}\tsimilarity\t{:.4}\tindels\t{}\tq\t{}-{}\tr\t{}-{}",
            printed + 1,
            seq_idx,
            seq.name,
            overlap.match_count,
            overlap.similarity,
            overlap.indel_count,
            overlap.read_start + 1,
            overlap.read_end + 1,
            overlap.seq_start + 1,
            overlap.seq_end + 1,
        );
        printed += 1;
        if printed >= limit {
            break;
        }
    }

    if printed == 0 {
        println!("none");
    }
}

fn print_selected_assignment(label: &str, assignment: Option<&SegmentAssignment>) {
    match assignment {
        Some(assignment) => println!("{label}\t{}", format_assignment(assignment)),
        None => println!("{label}\tnull"),
    }
}

fn print_selected_junction(junction: Option<&JunctionAnnotation>) {
    match junction {
        Some(junction) => println!(
            "junction\t{}\tjunction_aa\t{}\tproductive\t{}\tq\t{}-{}",
            junction.sequence,
            junction.amino_acids,
            if junction.productive { "T" } else { "F" },
            junction.query_start + 1,
            junction.query_end,
        ),
        None => println!("junction\tnull"),
    }
}

fn print_candidates(title: &str, candidates: &[SegmentAssignment]) {
    println!();
    println!("{title}");

    if candidates.is_empty() {
        println!("none");
        return;
    }

    for (index, candidate) in candidates.iter().enumerate() {
        println!("{}\t{}", index + 1, format_assignment(candidate));
    }
}

fn format_assignment(assignment: &SegmentAssignment) -> String {
    format!(
        "{}\tscore\t{}\tseeds\t{}\tmatches\t{}\tidentity\t{:.2}\tq\t{}-{}\tr\t{}-{}\tspan\t{}",
        assignment.id,
        assignment.score,
        assignment.seed_count,
        assignment.identity_matches,
        assignment_similarity(assignment) * 100.0,
        assignment.query_start + 1,
        assignment.query_end,
        assignment.reference_start + 1,
        assignment.reference_end,
        assignment.query_end.saturating_sub(assignment.query_start),
    )
}

fn assignment_similarity(assignment: &SegmentAssignment) -> f64 {
    let denominator = (assignment.reference_end - assignment.reference_start)
        + (assignment.query_end - assignment.query_start);

    if denominator == 0 {
        0.0
    } else {
        (2 * assignment.identity_matches) as f64 / denominator as f64
    }
}

fn compare_trust4_port_airr_fields(
    row: &OracleRow,
    airr_result: &Trust4PortAirrResult,
    counters: &mut AirrCounters,
    mismatches: &mut Vec<Mismatch>,
) -> Result<(), Cdr3poError> {
    compare_field(
        row,
        "sequence",
        &row.sequence,
        &airr_result.sequence,
        &mut counters.sequence,
        mismatches,
    )?;
    compare_field(
        row,
        "v_cigar",
        &row.v_cigar,
        &airr_result.v_cigar,
        &mut counters.v_cigar,
        mismatches,
    )?;
    compare_field(
        row,
        "d_cigar",
        &row.d_cigar,
        &airr_result.d_cigar,
        &mut counters.d_cigar,
        mismatches,
    )?;
    compare_field(
        row,
        "j_cigar",
        &row.j_cigar,
        &airr_result.j_cigar,
        &mut counters.j_cigar,
        mismatches,
    )?;
    compare_field(
        row,
        "c_cigar",
        &row.c_cigar,
        &airr_result.c_cigar,
        &mut counters.c_cigar,
        mismatches,
    )?;
    compare_field(
        row,
        "sequence_alignment",
        &row.sequence_alignment,
        &airr_result.sequence_alignment,
        &mut counters.sequence_alignment,
        mismatches,
    )?;
    compare_field(
        row,
        "germline_alignment",
        &row.germline_alignment,
        &airr_result.germline_alignment,
        &mut counters.germline_alignment,
        mismatches,
    )?;
    compare_field(
        row,
        "cdr1",
        &row.cdr1,
        &airr_result.cdr1,
        &mut counters.cdr1,
        mismatches,
    )?;
    compare_field(
        row,
        "cdr2",
        &row.cdr2,
        &airr_result.cdr2,
        &mut counters.cdr2,
        mismatches,
    )?;
    compare_field(
        row,
        "v_identity",
        &row.v_identity,
        &airr_result.v_identity,
        &mut counters.v_identity,
        mismatches,
    )?;
    compare_field(
        row,
        "j_identity",
        &row.j_identity,
        &airr_result.j_identity,
        &mut counters.j_identity,
        mismatches,
    )?;
    compare_field(
        row,
        "complete_vdj",
        &row.complete_vdj,
        &airr_result.complete_vdj,
        &mut counters.complete_vdj,
        mismatches,
    )?;
    Ok(())
}

fn parse_airr_rows_checked(input: &str, mode: CompareMode) -> Result<Vec<OracleRow>, Cdr3poError> {
    let mut lines = input.lines();
    let header = lines
        .next()
        .ok_or_else(|| comparator_invalid("airr.header", "TRUST4 AIRR TSV is empty"))?;
    if header.split('\t').ne(AIRR_COLUMNS) {
        return Err(comparator_invalid(
            "airr.header",
            "TRUST4 AIRR TSV header does not match the required column order",
        ));
    }

    let row_count = lines.clone().count();
    if mode == CompareMode::Diagnostic {
        enforce_diagnostic_batch_limit(row_count)?;
    }
    // Singleton evidence can exceed the diagnostic batch size. Grow fallibly
    // as rows validate instead of reserving for every unvalidated line.
    let initial_rows = row_count.min(DIAGNOSTIC_BATCH_SIZE_LIMIT);
    let mut rows = checked::try_vec_with_capacity(
        initial_rows,
        "comparator_airr_rows",
        crate::Cdr3poOperation::Annotation,
    )?;
    let mut seen_ids = HashSet::new();
    checked::try_hash_set_reserve(
        &mut seen_ids,
        initial_rows,
        "comparator_airr_ids",
        crate::Cdr3poOperation::Annotation,
    )?;

    for (line_number, line) in lines.enumerate() {
        if line.trim().is_empty() {
            return Err(comparator_invalid(
                "airr.row",
                format!(
                    "TRUST4 AIRR TSV contains a blank data row at line {}",
                    line_number + 2
                ),
            ));
        }

        let field_count = line.split('\t').count();
        if field_count != AIRR_COLUMNS.len() {
            return Err(comparator_invalid(
                "airr.row",
                format!(
                    "TRUST4 AIRR TSV line {} has {} fields; expected {}",
                    line_number + 2,
                    field_count,
                    AIRR_COLUMNS.len()
                ),
            ));
        }
        let field = |index: usize| {
            line.split('\t').nth(index).ok_or_else(|| {
                comparator_invalid("airr.row", "TRUST4 AIRR TSV row is missing a field")
            })
        };
        let sequence_id = field(0)?;
        if sequence_id.is_empty() {
            return Err(comparator_invalid(
                "airr.sequence_id",
                format!(
                    "TRUST4 AIRR TSV line {} has an empty sequence_id",
                    line_number + 2
                ),
            ));
        }
        if seen_ids.contains(sequence_id) {
            return Err(comparator_invalid(
                "airr.sequence_id",
                format!("TRUST4 AIRR TSV contains duplicate sequence_id {sequence_id}"),
            ));
        }
        checked::try_hash_set_reserve(
            &mut seen_ids,
            1,
            "comparator_airr_ids",
            crate::Cdr3poOperation::Annotation,
        )?;
        seen_ids.insert(sequence_id);

        let copy = |index: usize| {
            checked::try_string_from_str(
                field(index)?,
                "comparator_airr_fields",
                crate::Cdr3poOperation::Annotation,
            )
        };

        checked::try_push(
            &mut rows,
            OracleRow {
                sequence_id: copy(0)?,
                sequence: copy(1)?,
                rev_comp: copy(2)?,
                v_call: copy(3)?,
                d_call: copy(4)?,
                j_call: copy(5)?,
                c_call: copy(6)?,
                v_cigar: copy(7)?,
                d_cigar: copy(8)?,
                j_cigar: copy(9)?,
                c_cigar: copy(10)?,
                sequence_alignment: copy(11)?,
                germline_alignment: copy(12)?,
                cdr1: copy(13)?,
                cdr2: copy(14)?,
                junction: copy(15)?,
                junction_aa: copy(16)?,
                productive: copy(17)?,
                v_identity: copy(18)?,
                j_identity: copy(19)?,
                complete_vdj: copy(20)?,
            },
            "comparator_airr_rows",
            crate::Cdr3poOperation::Annotation,
        )?;
    }

    if rows.is_empty() {
        return Err(comparator_invalid(
            "airr.rows",
            "TRUST4 AIRR TSV did not contain any rows",
        ));
    }
    Ok(rows)
}

#[cfg(test)]
fn parse_airr_rows(input: &str) -> Result<Vec<OracleRow>, String> {
    parse_airr_rows_checked(input, CompareMode::Diagnostic).map_err(|error| error.to_string())
}

fn compare_field(
    row: &OracleRow,
    field: &'static str,
    trust4: &str,
    rust: &str,
    counter: &mut Counter,
    mismatches: &mut Vec<Mismatch>,
) -> Result<(), Cdr3poError> {
    if trust4 != rust {
        let mismatch = Mismatch {
            sequence_id: checked::try_string_from_str(
                &row.sequence_id,
                "comparator_mismatch_bytes",
                crate::Cdr3poOperation::Annotation,
            )?,
            field,
            trust4_length: trust4.len(),
            rust_length: rust.len(),
        };
        checked::try_reserve(
            mismatches,
            1,
            "comparator_mismatch_bytes",
            crate::Cdr3poOperation::Annotation,
        )?;
        let total = checked::checked_add(
            counter.total,
            1,
            "comparator_counter",
            crate::Cdr3poOperation::Annotation,
        )?;
        counter.total = total;
        mismatches.push(mismatch);
        return Ok(());
    }

    let total = checked::checked_add(
        counter.total,
        1,
        "comparator_counter",
        crate::Cdr3poOperation::Annotation,
    )?;
    let exact = checked::checked_add(
        counter.exact,
        1,
        "comparator_counter",
        crate::Cdr3poOperation::Annotation,
    )?;
    counter.total = total;
    counter.exact = exact;
    Ok(())
}

fn compare_alternative_field(
    trust4: &str,
    rust: &str,
    counter: &mut Counter,
) -> Result<(), Cdr3poError> {
    let total = checked::checked_add(
        counter.total,
        1,
        "comparator_counter",
        crate::Cdr3poOperation::Annotation,
    )?;

    if trust4 == rust || trust4.split('|').any(|alternative| alternative == rust) {
        let exact = checked::checked_add(
            counter.exact,
            1,
            "comparator_counter",
            crate::Cdr3poOperation::Annotation,
        )?;
        counter.total = total;
        counter.exact = exact;
        return Ok(());
    }
    counter.total = total;
    Ok(())
}

fn assignment_id(assignment: &Option<SegmentAssignment>) -> &str {
    assignment
        .as_ref()
        .map(|assignment| assignment.id.as_str())
        .unwrap_or("")
}

fn print_counter(label: &str, counter: &Counter) {
    println!(
        "{label}\t{}/{}\t{:.2}%",
        counter.exact,
        counter.total,
        percent(counter.exact, counter.total),
    );
}

fn percent(count: usize, total: usize) -> f64 {
    if total == 0 {
        0.0
    } else {
        count as f64 * 100.0 / total as f64
    }
}

fn print_mismatches(mismatches: &[Mismatch]) {
    println!("\nMismatches");
    for mismatch in mismatches {
        println!(
            "{}\t{}\tTRUST4_LEN={}\tRust_LEN={}",
            mismatch.sequence_id, mismatch.field, mismatch.trust4_length, mismatch.rust_length,
        );
    }
}

fn comparison_failure(label: &str, mismatches: &[Mismatch]) -> Result<(), String> {
    if mismatches.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{label} comparison failed: {} mismatches",
            mismatches.len()
        ))
    }
}

fn empty_as_null(value: &str) -> &str {
    if value.is_empty() {
        "null"
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn airr_row(sequence_id: &str, sequence: &str) -> String {
        let mut fields = vec![sequence_id, sequence];
        fields.resize(AIRR_COLUMNS.len(), "");
        fields.join("\t")
    }

    fn airr_tsv(rows: &[String]) -> String {
        let mut input = AIRR_COLUMNS.join("\t");
        input.push('\n');
        input.push_str(&rows.join("\n"));
        input
    }

    fn expected_query(sequence_id: &str, sequence: &str) -> ExpectedQuery {
        ExpectedQuery {
            sequence_id: sequence_id.to_string(),
            sequence: sequence.to_string(),
        }
    }

    fn oracle_row(sequence_id: &str, sequence: &str) -> OracleRow {
        parse_airr_rows(&airr_tsv(&[airr_row(sequence_id, sequence)]))
            .expect("test AIRR row should parse")
            .into_iter()
            .next()
            .expect("test row should exist")
    }

    #[test]
    fn requires_exact_header_order_without_extra_or_duplicate_columns() {
        let row = airr_row("fixture-1", "AAA");
        assert!(parse_airr_rows(&airr_tsv(&[row.clone()])).is_ok());

        let mut reordered = AIRR_COLUMNS;
        reordered.swap(0, 1);
        assert!(parse_airr_rows(&format!("{}\n{row}", reordered.join("\t"))).is_err());
        let extra = format!("{}\textra", AIRR_COLUMNS.join("\t"));
        assert!(parse_airr_rows(&format!("{extra}\n{row}")).is_err());
        let duplicate = AIRR_COLUMNS
            .iter()
            .map(|column| {
                if *column == "sequence" {
                    "sequence_id"
                } else {
                    column
                }
            })
            .collect::<Vec<_>>()
            .join("\t");
        assert!(parse_airr_rows(&format!("{duplicate}\n{row}")).is_err());
    }

    #[test]
    fn rejects_wrong_row_shape_blank_rows_and_duplicate_ids() {
        let row = airr_row("fixture-1", "AAA");
        let fields: Vec<_> = row.split('\t').collect();
        assert!(parse_airr_rows(&airr_tsv(&[fields[..20].join("\t")])).is_err());
        assert!(parse_airr_rows(&airr_tsv(&[format!("{row}\textra")])).is_err());
        assert!(parse_airr_rows(&format!("{}\n\n{row}", AIRR_COLUMNS.join("\t"))).is_err());
        assert!(parse_airr_rows(&airr_tsv(&[row, airr_row("fixture-1", "CCC")])).is_err());
    }

    #[test]
    fn preserves_blank_airr_values() {
        let row = parse_airr_rows(&airr_tsv(&[airr_row("fixture-1", "AAA")]))
            .expect("blank fields should parse")
            .remove(0);
        assert_eq!(row.v_call, "");
        assert_eq!(row.complete_vdj, "");
    }

    #[test]
    fn rejects_missing_extra_and_reordered_expected_ids() {
        let queries = vec![
            expected_query("fixture-1", "AAA"),
            expected_query("fixture-2", "CCC"),
        ];
        let missing =
            parse_airr_rows(&airr_tsv(&[airr_row("fixture-1", "AAA")])).expect("row should parse");
        assert!(validate_expected_row_order(&missing, &queries).is_err());
        let extra = parse_airr_rows(&airr_tsv(&[
            airr_row("fixture-1", "AAA"),
            airr_row("fixture-3", "GGG"),
        ]))
        .expect("rows should parse");
        assert!(validate_expected_row_order(&extra, &queries).is_err());
        let reordered = parse_airr_rows(&airr_tsv(&[
            airr_row("fixture-2", "CCC"),
            airr_row("fixture-1", "AAA"),
        ]))
        .expect("rows should parse");
        assert!(validate_expected_row_order(&reordered, &queries).is_err());
    }

    #[test]
    fn expected_row_binding_requires_exact_prepared_sequence_bytes() {
        let queries = vec![expected_query("fixture-1", "RYSWKMBDHVN")];
        let exact = parse_airr_rows(&airr_tsv(&[airr_row("fixture-1", "RYSWKMBDHVN")]))
            .expect("row should parse");
        validate_expected_sequence(&exact[0], &queries[0].sequence, 0)
            .expect("exact prepared ambiguity sequence should bind");

        let collapsed = parse_airr_rows(&airr_tsv(&[airr_row("fixture-1", "NNNNNNNNNNN")]))
            .expect("row should parse");
        assert!(validate_expected_sequence(&collapsed[0], &queries[0].sequence, 0).is_err());
    }

    #[test]
    fn singleton_mode_uses_one_annotation_call_per_expected_query() {
        let queries = vec![
            expected_query("fixture-1", "AAA"),
            expected_query("fixture-2", "CCC"),
        ];
        let mut observed = Vec::new();
        let results = map_singleton_queries(&queries, |sequence| {
            observed.push(sequence.to_string());
            sequence.to_string()
        });
        assert_eq!(observed, vec!["AAA", "CCC"]);
        assert_eq!(results, observed);
    }

    #[test]
    fn strict_field_comparison_reports_sanitized_failure() {
        let row = oracle_row("fixture-1", "AAA");
        let calls = crate::trust4::port::Trust4PortCallResult {
            rev_comp: String::new(),
            v_call: String::new(),
            d_call: String::new(),
            j_call: String::new(),
            c_call: String::new(),
            junction: String::new(),
            junction_aa: String::new(),
            productive: String::new(),
        };
        let airr = Trust4PortAirrResult {
            sequence: "different-query".to_string(),
            v_cigar: String::new(),
            d_cigar: String::new(),
            j_cigar: String::new(),
            c_cigar: String::new(),
            sequence_alignment: String::new(),
            germline_alignment: String::new(),
            cdr1: String::new(),
            cdr2: String::new(),
            v_identity: String::new(),
            j_identity: String::new(),
            complete_vdj: String::new(),
        };
        let mut mismatches = Vec::new();
        compare_singleton_fields(&row, &calls, &airr, &mut mismatches)
            .expect("mismatch recording should succeed");
        assert_eq!(mismatches.len(), 1);
        assert_eq!(mismatches[0].field, "sequence");
        assert_eq!(mismatches[0].trust4_length, 3);
        assert_eq!(mismatches[0].rust_length, 15);
        assert!(!format!("{:?}", mismatches).contains("different-query"));
        assert!(comparison_failure("singleton TRUST4", &mismatches).is_err());
    }

    #[test]
    fn parses_singleton_command_mode() {
        let args = vec![
            OsString::from("compare-trust4"),
            OsString::from("--mode"),
            OsString::from("singleton"),
            OsString::from("oracle.tsv"),
            OsString::from("queries.fasta"),
            OsString::from("reference.fasta"),
        ];
        let parsed = parse_args_from(args).expect("singleton arguments should parse");
        assert_eq!(parsed.mode, CompareMode::Singleton);
        assert_eq!(
            parsed.query_path.as_deref(),
            Some(Path::new("queries.fasta"))
        );
        assert_eq!(parsed.sequence_id, None);
    }

    #[test]
    fn comparator_supports_double_dash_end_of_options_separator() {
        let args = vec![
            OsString::from("compare-trust4"),
            OsString::from("--"),
            OsString::from("-oracle.tsv"),
            OsString::from("-reference.fasta"),
            OsString::from("-seq-1"),
        ];
        let parsed = parse_args_from(args).expect("arguments after `--` should parse");
        assert_eq!(parsed.airr_path, PathBuf::from("-oracle.tsv"));
        assert_eq!(parsed.reference_path, PathBuf::from("-reference.fasta"));
        assert_eq!(parsed.sequence_id.as_deref(), Some("-seq-1"));
    }

    #[cfg(unix)]
    #[test]
    fn comparator_handles_non_utf8_paths_and_rejects_non_utf8_flags_cleanly() {
        use std::os::unix::ffi::OsStringExt;

        let non_utf8_airr = OsString::from_vec(b"/tmp/airr-\xff.tsv".to_vec());
        let non_utf8_ref = OsString::from_vec(b"/tmp/ref-\xff.fa".to_vec());
        let parsed = parse_args_from(vec![
            OsString::from("compare-trust4"),
            non_utf8_airr.clone(),
            non_utf8_ref.clone(),
        ])
        .expect("non-UTF-8 file paths should be preserved");
        assert_eq!(parsed.airr_path.into_os_string(), non_utf8_airr);
        assert_eq!(parsed.reference_path.into_os_string(), non_utf8_ref);

        let non_utf8_flag = OsString::from_vec(b"--mode-\xff".to_vec());
        let error = parse_args_from(vec![OsString::from("compare-trust4"), non_utf8_flag])
            .expect_err("non-UTF-8 flag must return a typed error");
        assert_eq!(error.code(), crate::Cdr3poErrorCode::AnnotationFailed);

        let non_utf8_seq_id = OsString::from_vec(b"seq-\xff".to_vec());
        let error = parse_args_from(vec![
            OsString::from("compare-trust4"),
            OsString::from("oracle.tsv"),
            OsString::from("ref.fa"),
            non_utf8_seq_id,
        ])
        .expect_err("non-UTF-8 sequence_id must return a typed error");
        assert_eq!(error.code(), crate::Cdr3poErrorCode::AnnotationFailed);
    }

    #[test]
    fn comparator_argument_collection_failure_is_typed_without_partial_arguments() {
        let _failure = checked::inject_allocation_failure("comparator_argument_vector", 1);
        let error = collect_arguments([OsString::from("compare-trust4")])
            .expect_err("injected argument-vector allocation must fail");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::Annotation);
    }

    #[test]
    fn comparator_positional_storage_failure_is_typed_without_partial_arguments() {
        let args = vec![
            OsString::from("compare-trust4"),
            OsString::from("oracle.tsv"),
            OsString::from("reference.fasta"),
        ];
        let _failure = checked::inject_allocation_failure("comparator_positional_arguments", 1);
        let error =
            parse_args_from(args).expect_err("injected positional-argument allocation must fail");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::Annotation);
    }

    #[test]
    fn comparator_reference_loading_uses_the_strict_runtime_contract() {
        let error = load_runtime(b">not-a-gene\nACGT\n")
            .expect_err("unclassified comparator reference must fail");
        let envelope = serde_json::to_value(error).expect("comparator error should serialize");
        assert_eq!(envelope["schema"], "cdr3po.error/1");
        assert_eq!(envelope["code"], "REFERENCE_FORMAT_INVALID");
        assert_eq!(envelope["operation"], "reference.load");
        assert_eq!(envelope["details"]["line"], 1);
        assert_eq!(envelope["details"]["field"], "classification");
    }

    #[test]
    fn comparator_bounded_reader_stops_at_the_limit_sentinel() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("trust4_port_toy.fa");

        let error = read_bytes_bounded(
            &path,
            4,
            "decompressed_reference_bytes",
            "combined V/D/J/C FASTA",
            crate::Cdr3poOperation::ReferenceLoad,
            comparator_reference_io_error,
        )
        .expect_err("reader must reject the sentinel byte");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("error should serialize")["details"],
            serde_json::json!({
                "policy": "runtime-limits/2",
                "resource": "decompressed_reference_bytes",
                "actual": 5,
                "limit": 4,
            })
        );
    }

    #[test]
    fn comparator_reader_growth_failure_is_typed_without_returning_partial_bytes() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("trust4_port_toy.fa");
        let _failure =
            crate::runtime::checked::inject_allocation_failure("decompressed_reference_bytes", 2);

        let error = read_bytes_bounded(
            &path,
            512,
            "decompressed_reference_bytes",
            "combined V/D/J/C FASTA",
            crate::Cdr3poOperation::ReferenceLoad,
            comparator_reference_io_error,
        )
        .expect_err("injected reader growth allocation must fail");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::ReferenceLoad);
    }

    #[test]
    fn comparator_reference_and_annotation_reads_report_matching_operations_and_io_codes() {
        let missing = std::env::temp_dir().join("cdr3po-comparator-missing-file-review6.fa");
        let _ = std::fs::remove_file(&missing);

        let ref_io_error = read_reference_bytes_bounded(&missing)
            .expect_err("missing reference file must fail with REFERENCE_FORMAT_INVALID");
        assert_eq!(
            ref_io_error.code(),
            crate::Cdr3poErrorCode::ReferenceFormatInvalid
        );
        assert_eq!(
            ref_io_error.operation(),
            crate::Cdr3poOperation::ReferenceLoad
        );

        let airr_io_error = read_text_bounded(
            &missing,
            COMPARATOR_EVIDENCE_BYTES,
            "comparator_airr_bytes",
            "airr.utf8",
            "TRUST4 AIRR TSV",
        )
        .expect_err("missing AIRR TSV must fail with ANNOTATION_FAILED");
        assert_eq!(
            airr_io_error.code(),
            crate::Cdr3poErrorCode::AnnotationFailed
        );
        assert_eq!(
            airr_io_error.operation(),
            crate::Cdr3poOperation::Annotation
        );

        let fixture_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("trust4_port_toy.fa");
        let airr_limit_error = read_text_bounded(
            &fixture_path,
            4,
            "comparator_airr_bytes",
            "airr.utf8",
            "TRUST4 AIRR TSV",
        )
        .expect_err("oversized AIRR TSV must fail with Annotation operation");
        assert_eq!(
            airr_limit_error.code(),
            crate::Cdr3poErrorCode::ResourceLimitExceeded
        );
        assert_eq!(
            airr_limit_error.operation(),
            crate::Cdr3poOperation::Annotation
        );
    }

    #[test]
    fn expected_query_parser_allocation_failure_is_typed_without_partial_rows() {
        let _failure =
            crate::runtime::checked::inject_allocation_failure("comparator_query_rows", 1);
        let error = parse_expected_queries(">query-1\nATGC\n")
            .expect_err("injected query-row allocation must fail");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::Annotation);
    }

    #[test]
    fn expected_query_identifier_storage_failure_is_typed_without_partial_rows() {
        let input = ">fixture-1\nAAA\n";
        let error = {
            let _failure =
                crate::runtime::checked::inject_allocation_failure("comparator_query_ids", 2);
            parse_expected_queries(input)
                .expect_err("injected query-identifier storage allocation must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::Annotation);
    }

    #[test]
    fn airr_parser_allocation_failure_is_typed_without_partial_rows() {
        let input = airr_tsv(&[airr_row("fixture-1", "AAA")]);
        let _failure =
            crate::runtime::checked::inject_allocation_failure("comparator_airr_rows", 1);
        let error = parse_airr_rows_checked(&input, CompareMode::Diagnostic)
            .expect_err("injected AIRR-row allocation must fail");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::Annotation);
    }

    #[test]
    fn diagnostic_batch_limit_precedes_airr_row_allocation() {
        let rows = (0..=DIAGNOSTIC_BATCH_SIZE_LIMIT)
            .map(|index| airr_row(&format!("fixture-{index}"), "A"))
            .collect::<Vec<_>>();
        let input = airr_tsv(&rows);
        let _failure =
            crate::runtime::checked::inject_allocation_failure("comparator_airr_rows", 1);

        let error = parse_airr_rows_checked(&input, CompareMode::Diagnostic)
            .expect_err("diagnostic row admission must reject before allocating parsed rows");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(
            serde_json::to_value(error).expect("error should serialize")["details"]["resource"],
            "diagnostic_batch_size"
        );
    }

    #[test]
    fn airr_identifier_storage_failure_is_typed_without_partial_rows() {
        let input = airr_tsv(&[airr_row("fixture-1", "AAA")]);
        let error = {
            let _failure =
                crate::runtime::checked::inject_allocation_failure("comparator_airr_ids", 2);
            parse_airr_rows_checked(&input, CompareMode::Diagnostic)
                .expect_err("injected AIRR identifier storage allocation must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::Annotation);
    }

    #[test]
    fn mismatch_allocation_failure_is_typed_without_mutating_the_collection() {
        let row = oracle_row("fixture-1", "AAA");
        let mut counter = Counter::default();
        let mut mismatches = Vec::new();
        let _failure =
            crate::runtime::checked::inject_allocation_failure("comparator_mismatch_bytes", 1);
        let error = compare_field(
            &row,
            "sequence",
            "AAA",
            "CCC",
            &mut counter,
            &mut mismatches,
        )
        .expect_err("injected mismatch allocation must fail");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(counter.total, 0);
        assert_eq!(counter.exact, 0);
        assert!(mismatches.is_empty());
    }

    #[test]
    fn comparator_counter_overflow_is_typed_without_wrapping() {
        let row = oracle_row("fixture-1", "AAA");
        let mut counter = Counter {
            total: usize::MAX,
            exact: usize::MAX,
        };
        let mut mismatches = Vec::new();

        let error = compare_field(
            &row,
            "sequence",
            "AAA",
            "AAA",
            &mut counter,
            &mut mismatches,
        )
        .expect_err("counter overflow must be returned");

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(counter.total, usize::MAX);
        assert_eq!(counter.exact, usize::MAX);
        assert!(mismatches.is_empty());
    }

    #[test]
    fn prototype_result_copy_failure_is_typed() {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = load_runtime(reference).expect("fixture runtime should load");
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";

        let error = {
            let _failure = crate::runtime::checked::inject_allocation_failure(
                "comparator_prototype_result_bytes",
                1,
            );
            prototype_comparable_result(query, &runtime)
                .expect_err("injected prototype comparator copy must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), crate::Cdr3poOperation::Annotation);
    }
}
