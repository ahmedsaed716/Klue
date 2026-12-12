//! Klue's notice. The app asks for it to be accepted before it signs in to a carrier for the
//! first time (and again after an update), and so does klue-cli, when the signing in
//! happens on this computer: on Klue's data here, or through the open app. Klue Server signs
//! in for itself, as its owner set it up to.

use serde_json::json;

use crate::{Ctx, Fail, Result, ask, backend::View};

/// The app's words for it (`disc_*` in klue-app's i18n), for a terminal.
const TEXT: &str = "\
Before Klue signs in to your carrier, please read and accept:

  Your passwords stay on this device
    Klue keeps them in your system's credential store (Windows Credential
    Manager, the macOS Keychain, or the Secret Service on Linux) and sends them
    nowhere but to your carrier, when it signs in for you.

  Klue isn't an official app
    It talks to your carrier the way the carrier's own app and website do,
    through interfaces worked out from them (reverse engineered). Carriers don't
    seem to look for tools like this today, but they may make them harder to use
    in the future, or even warn or penalise accounts that use them.

  Use it at your own risk
    The developers aren't responsible for anything your carrier does about
    accounts that use Klue.
";

/// Before this computer signs in to a carrier: the notice is accepted already, or it's shown
/// and accepted now. Without a terminal, it says how to accept it.
pub async fn check(ctx: &Ctx, view: &View) -> Result<()> {
    if view.accepted {
        return Ok(());
    }
    if ctx.json || !crate::backend::interactive() {
        return Err(Fail::usage("Klue signs in to carriers only once its notice is accepted on this computer: klue-cli notice shows it, and klue-cli notice --accept accepts it."));
    }
    eprintln!("{TEXT}");
    if !ask::confirm("Do you understand and accept?", "")? {
        return Err(Fail::other("Nothing was done: Klue signs in to carriers only once its notice is accepted."));
    }
    ctx.backend.accept().await?;
    eprintln!();
    Ok(())
}

/// `klue-cli notice`: shows it, and accepts it when asked to, or when the person says so.
pub async fn run(ctx: &Ctx, accept: bool) -> Result<()> {
    let view = ctx.backend.view().await?;
    if ctx.backend.server().is_some() {
        if ctx.json {
            ctx.json(&json!({ "accepted": true, "needed": false }));
        } else {
            println!("{TEXT}");
            println!("Klue Server signs in to carriers for this computer, so there's nothing to accept here.");
        }
        return Ok(());
    }
    if view.accepted {
        if ctx.json {
            ctx.json(&json!({ "accepted": true, "needed": true }));
        } else {
            println!("{TEXT}");
            println!("It's accepted on this computer.");
        }
        return Ok(());
    }
    if !accept {
        if ctx.json || !crate::backend::interactive() {
            if ctx.json {
                ctx.json(&json!({ "accepted": false, "needed": true }));
            } else {
                println!("{TEXT}");
                println!("It isn't accepted on this computer yet: klue-cli notice --accept accepts it.");
            }
            return Ok(());
        }
        println!("{TEXT}");
        if !ask::confirm("Do you understand and accept?", "")? {
            println!("It isn't accepted, so Klue won't sign in to carriers from this computer.");
            return Ok(());
        }
    }
    ctx.backend.accept().await?;
    ctx.done(json!({ "accepted": true, "needed": true }), "Accepted. Klue can sign in to your carriers from this computer now.");
    Ok(())
}
