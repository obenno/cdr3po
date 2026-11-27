use std::env;
use std::fs;
use std::io::{self, BufRead, Write};

use cdr3po::{
    AnnotationRequest, AnnotationRuntime, Organism, ProfileId, ProfileSelection,
    QueryScopeEvidence, ReceptorLocus, ReferenceInput, ReferencePackManifest, RuntimeConfig,
    RuntimeLimitPolicyId,
};

struct Args {
    human_pack: String,
    manifest: String,
    mouse_pack: String,
}

fn main() {
    if let Err(message) = run() {
        eprintln!("Rust library qualification harness failed: {message}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let args = parse_args()?;
    let manifest_bytes = fs::read(&args.manifest)
        .map_err(|error| format!("reference manifest could not be read: {error}"))?;
    let manifest = ReferencePackManifest::from_bytes(&manifest_bytes)
        .map_err(|error| error.to_json().unwrap_or_else(|_| error.to_string()))?;
    let human_bytes = fs::read(&args.human_pack)
        .map_err(|error| format!("human reference pack could not be read: {error}"))?;
    let mouse_bytes = fs::read(&args.mouse_pack)
        .map_err(|error| format!("mouse reference pack could not be read: {error}"))?;
    let human = load_runtime(&manifest, ProfileId::HumanBcr, &human_bytes)?;
    let mouse = load_runtime(&manifest, ProfileId::MouseBcr, &mouse_bytes)?;

    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let mut rows = 0usize;
    for line in stdin.lock().lines() {
        let line = line.map_err(|error| format!("qualification input could not be read: {error}"))?;
        if line.is_empty() {
            return Err("qualification input contains an empty row".to_string());
        }
        let mut fields = line.split('\t');
        let id = required_field(fields.next(), "id")?;
        let organism_text = required_field(fields.next(), "organism")?;
        let locus_text = required_field(fields.next(), "locus")?;
        let sequence = required_field(fields.next(), "sequence")?;
        if fields.next().is_some() {
            return Err(format!("qualification input row {id} has extra fields"));
        }
        if !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        {
            return Err(format!("qualification input row has an unsafe identifier: {id}"));
        }
        let organism = parse_organism(organism_text)?;
        let locus = parse_locus(locus_text)?;
        let runtime = match organism {
            Organism::Human => &human,
            Organism::Mouse => &mouse,
        };
        let record = runtime
            .annotate(AnnotationRequest {
                sequence,
                scope: QueryScopeEvidence::Known { organism, locus },
            })
            .map_err(|error| error.to_json().unwrap_or_else(|_| error.to_string()))?;
        let record_json = record
            .to_json()
            .map_err(|error| format!("annotation record could not be serialized: {error}"))?;
        write!(
            stdout,
            "\u{1e}{{\"id\":{},\"record\":{}}}\n",
            json_string(id),
            record_json.trim_end_matches('\n')
        )
        .map_err(|error| format!("qualification output could not be written: {error}"))?;
        rows = rows
            .checked_add(1)
            .ok_or_else(|| "qualification row count overflow".to_string())?;
    }
    if rows == 0 {
        return Err("qualification input did not contain any rows".to_string());
    }
    stdout
        .flush()
        .map_err(|error| format!("qualification output could not be flushed: {error}"))?;
    Ok(())
}

fn load_runtime(
    manifest: &ReferencePackManifest,
    profile: ProfileId,
    compressed: &[u8],
) -> Result<AnnotationRuntime, String> {
    let entry = manifest
        .entry_for_profile(profile)
        .map_err(|error| error.to_json().unwrap_or_else(|_| error.to_string()))?;
    AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(compressed, entry),
        profile: ProfileSelection::BuiltIn(profile),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
    })
    .map_err(|error| error.to_json().unwrap_or_else(|_| error.to_string()))
}

fn parse_args() -> Result<Args, String> {
    let mut human_pack = None;
    let mut manifest = None;
    let mut mouse_pack = None;
    let arguments: Vec<String> = env::args().skip(1).collect();
    let mut index = 0usize;
    while index < arguments.len() {
        let option = arguments[index].as_str();
        index += 1;
        let value = arguments
            .get(index)
            .ok_or_else(|| format!("missing value for {option}"))?
            .clone();
        index += 1;
        match option {
            "--human-pack" if human_pack.is_none() => human_pack = Some(value),
            "--manifest" if manifest.is_none() => manifest = Some(value),
            "--mouse-pack" if mouse_pack.is_none() => mouse_pack = Some(value),
            "--human-pack" | "--manifest" | "--mouse-pack" => {
                return Err(format!("duplicate argument: {option}"));
            }
            _ => return Err(format!("unknown argument: {option}")),
        }
    }
    Ok(Args {
        human_pack: human_pack.ok_or_else(|| "missing --human-pack".to_string())?,
        manifest: manifest.ok_or_else(|| "missing --manifest".to_string())?,
        mouse_pack: mouse_pack.ok_or_else(|| "missing --mouse-pack".to_string())?,
    })
}

fn required_field<'a>(value: Option<&'a str>, field: &str) -> Result<&'a str, String> {
    value
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("qualification input row has an empty {field}"))
}

fn parse_organism(value: &str) -> Result<Organism, String> {
    match value {
        "human" => Ok(Organism::Human),
        "mouse" => Ok(Organism::Mouse),
        _ => Err(format!("unsupported organism: {value}")),
    }
}

fn parse_locus(value: &str) -> Result<ReceptorLocus, String> {
    match value {
        "IGH" => Ok(ReceptorLocus::Igh),
        "IGK" => Ok(ReceptorLocus::Igk),
        "IGL" => Ok(ReceptorLocus::Igl),
        "TRA" => Ok(ReceptorLocus::Tra),
        "TRB" => Ok(ReceptorLocus::Trb),
        "TRD" => Ok(ReceptorLocus::Trd),
        "TRG" => Ok(ReceptorLocus::Trg),
        _ => Err(format!("unsupported receptor locus: {value}")),
    }
}

fn json_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                use std::fmt::Write as _;
                let _ = write!(output, "\\u{:04x}", character as u32);
            }
            character => output.push(character),
        }
    }
    output.push('"');
    output
}
