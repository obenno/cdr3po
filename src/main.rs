use std::process;

fn main() {
    if let Err(error) = cdr3po::run_cli_from_env() {
        eprint!("{error}");
        if !error.ends_with('\n') {
            eprintln!();
        }
        process::exit(1);
    }
}
