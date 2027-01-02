//! `arch-engine query`: the query command as a program of its own.

use std::process::ExitCode;

use arch_engine_host::{commands, print_error_line};

const PROGRAM: &str = "arch-engine";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let Some(args) = args.strip_prefix(&[String::from("query")]) else {
        print_error_line("Usage: arch-engine query [options]");
        return ExitCode::FAILURE;
    };
    match arch_engine_tsrs::with_ts_stack(|| commands::run(PROGRAM, args)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            if !message.is_empty() {
                print_error_line(&message);
            }
            ExitCode::FAILURE
        }
    }
}
