//! Questions at the terminal: yes or no, and secrets typed without being shown. They're asked
//! on stderr, so what a command prints on stdout stays clean for scripts.

use std::io::{BufRead, IsTerminal, Write};

use crate::{Fail, Result};

/// What a script is told when there's nobody to answer "are you sure?".
pub const ADD_YES: &str = "This can't be undone: add --yes to do it without a question.";

/// Asks a yes-or-no question; no is the default. Without a terminal, fails with `hint`.
pub fn confirm(question: &str, hint: &str) -> Result<bool> {
    if !std::io::stdin().is_terminal() {
        return Err(Fail::usage(hint));
    }
    eprint!("{question} [y/N] ");
    let _ = std::io::stderr().flush();
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer).map_err(|e| Fail::other(e.to_string()))?;
    Ok(matches!(answer.trim().to_lowercase().as_str(), "y" | "yes"))
}

/// A secret: the first line of standard input with `from_stdin`, else typed at the terminal
/// without being shown. Only the line's end is taken off, since a password can start or end
/// with a space. `flag` is what reads it from standard input, for the error without a terminal.
pub fn secret(prompt: &str, from_stdin: bool, flag: &str) -> Result<String> {
    let value = if from_stdin {
        stdin_line()?
    } else {
        if !std::io::stdin().is_terminal() {
            return Err(Fail::usage(format!("There's no terminal to type it at: pipe it in with {flag}.")));
        }
        rpassword::prompt_password(format!("{prompt}: ")).map_err(|e| Fail::other(format!("Couldn't read it: {e}")))?
    };
    if value.is_empty() {
        return Err(Fail::usage("Nothing was given."));
    }
    Ok(value)
}

/// A new secret, typed twice at the terminal so a slip doesn't lock anything away.
pub fn new_secret(prompt: &str, from_stdin: bool, flag: &str) -> Result<String> {
    let first = secret(prompt, from_stdin, flag)?;
    if !from_stdin {
        let again = secret("Again, to be sure", false, flag)?;
        if again != first {
            return Err(Fail::usage("The two didn't match; nothing was done."));
        }
    }
    Ok(first)
}

/// The first line of standard input, without its end.
pub fn stdin_line() -> Result<String> {
    let mut line = String::new();
    std::io::stdin().lock().read_line(&mut line).map_err(|e| Fail::other(format!("Couldn't read standard input: {e}")))?;
    Ok(line.trim_end_matches(['\n', '\r']).to_string())
}
