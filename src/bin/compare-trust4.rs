use std::process;

fn main() {
    if let Err(error) = cdr3po::run_compare_trust4_from_env() {
        eprintln!("{error}");
        process::exit(1);
    }
}
