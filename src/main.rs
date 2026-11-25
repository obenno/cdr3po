use std::process;

fn main() {
    if let Err(error) = cdr3po::run_cli_from_env() {
        eprintln!("{error}");
        process::exit(1);
    }
}
