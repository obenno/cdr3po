use std::env;
use std::fs;
use std::process;

use cdr3po::json_contract::{annotation_json_for_segments, AnnotationJsonEngine};
use cdr3po::{
    parse_combined_fasta_segments_with_annotations, parse_fasta_segments, GeneSegmentKind,
};

#[derive(Debug)]
enum ReferenceArgs {
    Combined(String),
    Split {
        v_path: String,
        d_path: String,
        j_path: String,
    },
}

#[derive(Debug)]
struct CliArgs {
    engine: AnnotationJsonEngine,
    query: String,
    references: ReferenceArgs,
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let args = parse_args()?;
    let (segments, reference_annotations) = match &args.references {
        ReferenceArgs::Combined(path) => parse_combined_fasta_segments_with_annotations(
            &fs::read_to_string(path)
                .map_err(|error| format!("failed to read combined V/D/J/C FASTA: {error}"))?,
        )?,
        ReferenceArgs::Split {
            v_path,
            d_path,
            j_path,
        } => {
            let mut segments = Vec::new();

            segments.extend(parse_fasta_segments(
                &fs::read_to_string(v_path)
                    .map_err(|error| format!("failed to read V FASTA: {error}"))?,
                GeneSegmentKind::V,
            )?);
            segments.extend(parse_fasta_segments(
                &fs::read_to_string(d_path)
                    .map_err(|error| format!("failed to read D FASTA: {error}"))?,
                GeneSegmentKind::D,
            )?);
            segments.extend(parse_fasta_segments(
                &fs::read_to_string(j_path)
                    .map_err(|error| format!("failed to read J FASTA: {error}"))?,
                GeneSegmentKind::J,
            )?);
            (segments, Default::default())
        }
    };

    print!(
        "{}",
        annotation_json_for_segments(&args.query, segments, reference_annotations, args.engine)?
    );

    Ok(())
}

fn parse_args() -> Result<CliArgs, String> {
    let raw_args: Vec<String> = env::args().collect();
    let program = raw_args.first().map(String::as_str).unwrap_or("cdr3po");
    let mut engine = AnnotationJsonEngine::Trust4Port;
    let mut positional = Vec::new();
    let mut index = 1usize;

    while index < raw_args.len() {
        match raw_args[index].as_str() {
            "--engine" => {
                index += 1;
                let Some(value) = raw_args.get(index) else {
                    return Err(usage(program));
                };
                engine = parse_engine(value)?;
            }
            value if value.starts_with("--engine=") => {
                let value = value
                    .split_once('=')
                    .map(|(_, value)| value)
                    .unwrap_or_default();
                engine = parse_engine(value)?;
            }
            value if value.starts_with('-') => return Err(format!("unknown option {value}")),
            value => positional.push(value.to_string()),
        }
        index += 1;
    }

    let references = match positional.as_slice() {
        [_query, combined_path] => ReferenceArgs::Combined(combined_path.clone()),
        [_query, v_path, d_path, j_path] => ReferenceArgs::Split {
            v_path: v_path.clone(),
            d_path: d_path.clone(),
            j_path: j_path.clone(),
        },
        _ => return Err(usage(program)),
    };

    Ok(CliArgs {
        engine,
        query: positional[0].clone(),
        references,
    })
}

fn usage(program: &str) -> String {
    format!(
        "usage: {program} [--engine trust4-port] <query-sequence> <combined-vdj.fasta>\n       {program} [--engine trust4-port] <query-sequence> <v.fasta> <d.fasta> <j.fasta>"
    )
}

fn parse_engine(value: &str) -> Result<AnnotationJsonEngine, String> {
    AnnotationJsonEngine::parse(value).map_err(|error| error.to_string())
}
