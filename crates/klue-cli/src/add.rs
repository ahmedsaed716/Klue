//! Adding a line, as the app's Add a line does: sign in to the carrier with the number and
//! password, save the line, then offer the account's other lines (WE and Orange accounts can
//! hold several).

use clap::{Args, ValueEnum};
use klue_core::{Carrier, LineType, Usage, carriers, format};
use klue_engine::remote::{AddRequest, OthersRequest, VerifyRequest};
use serde_json::{Value, json};

use crate::{Ctx, Fail, NOT_ALLOWED, Result, ask, backend::interactive, find, text};

#[derive(Args, Debug)]
pub struct AddArgs {
    /// we, vodafone or orange.
    carrier: String,
    /// The number it signs in with: the line's own; for WE, the home internet's landline
    /// number; for Orange home internet, the account's My Orange mobile number.
    number: String,
    /// What kind of line; each carrier's usual one if left out (WE: internet, others: mobile).
    #[arg(long, short, value_enum)]
    kind: Option<Kind>,
    /// A name for it.
    #[arg(long, short)]
    nickname: Option<String>,
    /// Read the password from standard input instead of asking for it.
    #[arg(long)]
    password_stdin: bool,
    /// Add the account's other lines too, without asking.
    #[arg(long, conflicts_with = "no_others")]
    others: bool,
    /// Don't look for the account's other lines.
    #[arg(long)]
    no_others: bool,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum Kind {
    Mobile,
    /// Home internet (ADSL, VDSL or fibre).
    #[value(alias = "home", alias = "landline", alias = "adsl", alias = "dsl")]
    Internet,
    /// A home phone line's calls (WE).
    #[value(alias = "voice", alias = "ardy")]
    Phone,
}

impl Kind {
    fn line(self) -> LineType {
        match self {
            Kind::Mobile => LineType::Mobile,
            Kind::Internet => LineType::Landline,
            Kind::Phone => LineType::Voice,
        }
    }
}

pub async fn run(ctx: &Ctx, args: &AddArgs) -> Result<()> {
    let carrier = find::carrier(&args.carrier).ok_or_else(|| Fail::usage(format!("{} isn't a carrier: try we, vodafone or orange.", find::quoted(&args.carrier))))?;
    if !carrier.is_supported() {
        return Err(Fail::usage(format!("Klue can't sign in to {} yet.", text::carrier(carrier))));
    }
    let line = args.kind.map(Kind::line).unwrap_or(carrier.default_line());
    if !carrier.supports_line(line) {
        return Err(Fail::usage(format!("Klue can't read {}'s {} lines yet.", text::carrier(carrier), text::line_kind(line).to_lowercase())));
    }
    // A sub key adds nothing; better said before the password is typed.
    let view = ctx.backend.view().await?;
    if view.access.is_some() {
        return Err(Fail::NotAllowed(NOT_ALLOWED.into()));
    }
    if view.stale.is_some() {
        return Err(Fail::Unreachable("Klue Server can't be reached, so nothing can be added now.".into()));
    }
    let sign_in = format::normalize(&args.number, carrier.sign_in_line(line)).map_err(|_| Fail::usage(number_hint(carrier, line, &args.number)))?;
    crate::notice::check(ctx, &view).await?;
    let password = ask::secret(&format!("{} password for {}", text::carrier(carrier), format::pretty_number(&sign_in)), args.password_stdin, "--password-stdin")?;

    say(ctx, &format!("Signing in to {}…", text::carrier(carrier)));
    let usage = ctx.backend.verify(VerifyRequest { carrier, line, number: sign_in.clone(), password: password.clone() }).await?;
    let own = carriers::line_number(carrier, line, &sign_in, &usage).map_err(|e| Fail::fetch(&e))?;
    let nickname = args.nickname.clone().map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let first = added(ctx, carrier, line, &sign_in, &own, &password, nickname, usage).await?;
    let mut done = vec![first];

    let mut left = Vec::new();
    if matches!(carrier, Carrier::We | Carrier::Orange) && !args.no_others {
        say(ctx, "Looking for the account's other lines…");
        let request = OthersRequest { carrier, line, number: sign_in.clone(), own: own.clone(), password: password.clone() };
        let others = match ctx.backend.others(request).await {
            Ok(others) => others,
            Err(e) => {
                eprintln!("klue-cli: the account's other lines couldn't be looked for: {}", e.text());
                Vec::new()
            }
        };
        for (other, usage) in others {
            let Ok(number) = carriers::line_number(carrier, other, &sign_in, &usage) else { continue };
            let what = format!("{} {} {}{}", text::carrier(carrier), text::line_kind(other).to_lowercase(), format::pretty_number(&number), plan(&usage));
            let take = args.others || (!ctx.json && interactive() && ask::confirm(&format!("The account also has {what}. Add it?"), "")?);
            if take {
                done.push(added(ctx, carrier, other, &sign_in, &number, &password, None, usage).await?);
            } else {
                left.push(json!({ "carrier": carrier, "line": other, "number": number, "plan": usage.package_name }));
                if !ctx.json && !interactive() {
                    println!("The account also has {what}: add it with --others.");
                }
            }
        }
    }
    if ctx.json {
        ctx.json(&json!({ "ok": true, "added": done, "not_added": left }));
    }
    Ok(())
}

/// Saves a line that signed in, and says so.
#[allow(clippy::too_many_arguments)]
async fn added(ctx: &Ctx, carrier: Carrier, line: LineType, sign_in: &str, own: &str, password: &str, nickname: Option<String>, usage: Usage) -> Result<Value> {
    let main = usage.ordered(None).first().map(|b| format!(": {} left", text::of(b))).unwrap_or_default();
    let plan = usage.package_name.clone();
    let request = AddRequest { carrier, line, number: sign_in.to_string(), password: password.to_string(), nickname: nickname.clone(), usage };
    let id = ctx.backend.add(request).await?;
    let name = nickname.clone().unwrap_or_else(|| format::pretty_number(own));
    if !ctx.json {
        println!("Added {} {} {name}{main}.", text::carrier(carrier), text::line_kind(line).to_lowercase());
    }
    if ctx.backend.passwords_lost(std::slice::from_ref(&id)) > 0 {
        eprintln!("klue-cli: {}", text::passwords_lost(1, "add it"));
    }
    Ok(json!({ "id": id, "carrier": carrier, "line": line, "number": own, "nickname": nickname, "plan": plan }))
}

/// " (FREEmax 80)", the plan's name when the carrier gave one.
fn plan(usage: &Usage) -> String {
    usage.package_name.as_deref().map(|p| format!(" ({p})")).unwrap_or_default()
}

/// Progress, for a person: on stderr, and only at a terminal.
fn say(ctx: &Ctx, words: &str) {
    if !ctx.json && interactive() {
        eprintln!("{words}");
    }
}

/// What number was expected, when the one given isn't it.
fn number_hint(carrier: Carrier, line: LineType, given: &str) -> String {
    let given = find::quoted(given);
    match (carrier, carrier.sign_in_line(line)) {
        (Carrier::We, _) => format!("{given} isn't a landline number. WE lines sign in with the home internet's landline number and its area code, like 0223456789."),
        (Carrier::Orange, _) if line != LineType::Mobile => format!("{given} isn't a mobile number. Orange home internet signs in with the account's My Orange mobile number, like 01212345678."),
        (_, LineType::Mobile) => format!("{given} isn't a mobile number: it's 11 digits starting with 01, like 01012345678."),
        _ => format!("{given} isn't a landline number: it's the area code and the number, like 0223456789."),
    }
}
