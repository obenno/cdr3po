//! Internal implementation of the native `cdr3po` process adapter.

use std::env;
use std::fs;

use crate::{
    AnnotationEngine, AnnotationRequest, AnnotationRuntime, ProfileSelection, QueryScopeEvidence,
    ReferenceEncoding, ReferenceInput, RuntimeConfig, RuntimeLimitPolicyId,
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
    query: String,
    references: ReferenceArgs,
}

pub(crate) fn run_from_env() -> Result<(), String> {
    let args = parse_args()?;
    let runtime = match &args.references {
        ReferenceArgs::Combined(path) => {
            let reference = fs::read(path)
                .map_err(|error| format!("failed to read combined V/D/J/C FASTA: {error}"))?;
            AnnotationRuntime::load(RuntimeConfig {
                reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
                profile: ProfileSelection::Custom,
                limits: RuntimeLimitPolicyId::LegacyUnbounded,
            })
        }
        ReferenceArgs::Split {
            v_path,
            d_path,
            j_path,
        } => {
            let v = fs::read(v_path).map_err(|error| format!("failed to read V FASTA: {error}"))?;
            let d = fs::read(d_path).map_err(|error| format!("failed to read D FASTA: {error}"))?;
            let j = fs::read(j_path).map_err(|error| format!("failed to read J FASTA: {error}"))?;
            AnnotationRuntime::load_legacy_split_fastas(
                &v,
                &d,
                &j,
                RuntimeLimitPolicyId::LegacyUnbounded,
            )
        }
    }
    .map_err(|error| error.to_string())?;

    print!(
        "{}",
        runtime
            .annotate(AnnotationRequest {
                sequence: &args.query,
                scope: QueryScopeEvidence::Unspecified,
            })
            .map_err(|error| error.to_string())?
            .result()
            .to_json()
            .map_err(|error| error.to_string())?
    );

    Ok(())
}

fn parse_args() -> Result<CliArgs, String> {
    let raw_args: Vec<String> = env::args().collect();
    let program = raw_args.first().map(String::as_str).unwrap_or("cdr3po");
    let mut positional = Vec::new();
    let mut index = 1usize;

    while index < raw_args.len() {
        match raw_args[index].as_str() {
            "--engine" => {
                index += 1;
                let Some(value) = raw_args.get(index) else {
                    return Err(usage(program));
                };
                parse_engine(value)?;
            }
            value if value.starts_with("--engine=") => {
                let value = value
                    .split_once('=')
                    .map(|(_, value)| value)
                    .unwrap_or_default();
                parse_engine(value)?;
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
        query: positional[0].clone(),
        references,
    })
}

fn usage(program: &str) -> String {
    format!(
        "usage: {program} [--engine trust4-port] <query-sequence> <combined-vdj.fasta>\n       {program} [--engine trust4-port] <query-sequence> <v.fasta> <d.fasta> <j.fasta>"
    )
}

fn parse_engine(value: &str) -> Result<AnnotationEngine, String> {
    AnnotationEngine::parse(value).map_err(|error| error.to_string())
}
