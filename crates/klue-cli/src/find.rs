//! Lines, bundles and Home tabs, as a person names them.

use klue_core::{
    Bundle, Carrier, format,
    store::{Account, Group},
};

use crate::{Fail, Result, backend::View, text};

/// One way a name can fit: tried in turn, the closest first.
type Test<'a, T> = Box<dyn Fn(&T) -> bool + 'a>;

/// Which lines a name may stand for when it fits several.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Prefer {
    /// Lines in use.
    Live,
    /// Archived lines.
    Archived,
}

/// The line `name` names: its number (the last four digits or more will do), its nickname
/// or the start of it, its id, or its carrier when that has one line.
pub fn line<'a>(view: &'a View, name: &str, prefer: Prefer) -> Result<&'a Account> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Fail::usage("Name a line: its nickname, its number or the last digits of it."));
    }
    let all = &view.data.accounts;
    let lower = name.to_lowercase();
    let digits = format::digits(name);
    let numeric = !digits.is_empty() && name.chars().all(|c| c.is_ascii_digit() || " +-()".contains(c) || format::digits(&c.to_string()).len() == 1);
    let tiers: [Test<Account>; 6] = [
        Box::new(|a| a.id == name),
        Box::new(|a| numeric && (a.number == digits || a.login.as_deref() == Some(digits.as_str()) || format::normalize(name, a.line).is_ok_and(|n| n == a.number))),
        Box::new(|a| a.display_name().to_lowercase() == lower || a.nickname.as_deref().is_some_and(|n| n.trim().to_lowercase() == lower)),
        Box::new(|a| numeric && digits.len() >= 4 && a.number.ends_with(&digits)),
        // A few digits are too few to go by, even at the start of a number shown as a name.
        Box::new(|a| !numeric && a.display_name().to_lowercase().starts_with(&lower)),
        Box::new(|a| !numeric && a.display_name().to_lowercase().contains(&lower)),
    ];
    for tier in &tiers {
        let found: Vec<&Account> = all.iter().filter(|a| tier(a)).collect();
        if let Some(one) = pick(&found, prefer)? {
            return Ok(one);
        }
    }
    if let Some(carrier) = carrier(name) {
        let found: Vec<&Account> = all.iter().filter(|a| a.carrier == carrier).collect();
        if let Some(one) = pick(&found, prefer)? {
            return Ok(one);
        }
    }
    Err(Fail::usage(format!("No line is called \"{name}\". klue-cli lines lists them{}.", if all.iter().any(|a| a.archived) { " (--all for the archived ones too)" } else { "" })))
}

/// The one line among `found`, or none; several are narrowed to the ones in use (or the
/// archived ones), and still several is a question for the person.
fn pick<'a>(found: &[&'a Account], prefer: Prefer) -> Result<Option<&'a Account>> {
    match found {
        [] => Ok(None),
        [one] => Ok(Some(one)),
        many => {
            let preferred: Vec<&&Account> = many.iter().filter(|a| a.archived == (prefer == Prefer::Archived)).collect();
            if let [one] = preferred.as_slice() {
                return Ok(Some(one));
            }
            let list: Vec<String> = many.iter().map(|a| format!("  {} · {} · {}{}", a.display_name(), text::carrier(a.carrier), a.pretty_number(), if a.archived { " (archived)" } else { "" })).collect();
            Err(Fail::usage(format!("That could be any of these lines; name one by its number:\n{}", list.join("\n"))))
        }
    }
}

/// A carrier by name: "we", "vodafone" or "vf", "orange", "etisalat" or "e&".
pub fn carrier(name: &str) -> Option<Carrier> {
    match name.trim().to_lowercase().as_str() {
        "we" | "te" | "telecom egypt" => Some(Carrier::We),
        "vodafone" | "vf" | "voda" => Some(Carrier::Vodafone),
        "orange" | "or" => Some(Carrier::Orange),
        "etisalat" | "e&" | "ea" | "eand" => Some(Carrier::Etisalat),
        _ => None,
    }
}

/// A bundle of `account` (as it's shown): its number in `klue-cli show`'s list (1 is the
/// main one), "main", its name or the start of it, or its key.
pub fn bundle<'a>(account: &'a Account, name: &str) -> Result<&'a Bundle> {
    let Some(usage) = &account.usage else { return Err(Fail::usage(format!("{} has no bundles yet: refresh it first.", account.display_name()))) };
    let ordered = usage.ordered(account.main_bundle.as_deref());
    let name = name.trim();
    let lower = name.to_lowercase();
    if lower == "main" {
        return ordered.first().copied().ok_or_else(|| Fail::usage("This line has no bundles."));
    }
    if let Ok(n) = name.parse::<usize>() {
        return ordered.get(n.wrapping_sub(1)).copied().ok_or_else(|| Fail::usage(format!("This line has {} bundle(s); pick one from 1 to {}.", ordered.len(), ordered.len())));
    }
    let tiers: [Test<Bundle>; 4] = [
        Box::new(|b| b.key == name || b.parts.iter().any(|p| p.key == name)),
        Box::new(|b| b.name.to_lowercase() == lower || b.name_ar.as_deref() == Some(name)),
        Box::new(|b| b.name.to_lowercase().starts_with(&lower) || b.name_ar.as_deref().is_some_and(|n| n.starts_with(name))),
        Box::new(|b| b.name.to_lowercase().contains(&lower) || b.parts.iter().any(|p| p.name.to_lowercase().contains(&lower))),
    ];
    for tier in &tiers {
        let found: Vec<&Bundle> = ordered.iter().copied().filter(|b| tier(b)).collect();
        match found.as_slice() {
            [] => continue,
            [one] => return Ok(one),
            many => {
                let list: Vec<String> = many.iter().map(|b| format!("  {}", b.name)).collect();
                return Err(Fail::usage(format!("That could be any of these bundles; give its number from klue-cli show:\n{}", list.join("\n"))));
            }
        }
    }
    Err(Fail::usage(format!("{} has no bundle called \"{name}\". klue-cli show {} lists them.", account.display_name(), quoted(&account.pretty_number()))))
}

/// A Home group: its number (1 is the first), its name or its id.
pub fn group<'a>(groups: &'a [Group], name: &str) -> Result<&'a Group> {
    let lower = name.trim().to_lowercase();
    if let Ok(n) = lower.parse::<usize>()
        && let Some(g) = groups.get(n.wrapping_sub(1))
    {
        return Ok(g);
    }
    groups
        .iter()
        .enumerate()
        .find(|(i, g)| g.id == name || text::group_name(g, *i).to_lowercase() == lower)
        .or_else(|| groups.iter().enumerate().find(|(i, g)| text::group_name(g, *i).to_lowercase().starts_with(&lower)))
        .map(|(_, g)| g)
        .ok_or_else(|| Fail::usage(format!("There's no group called \"{name}\". klue-cli groups lists them.")))
}

/// For the shell: in quotes when it has spaces.
pub fn quoted(s: &str) -> String {
    if s.contains(char::is_whitespace) { format!("\"{s}\"") } else { s.to_string() }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use klue_core::{LineType, store::AppData};

    use super::*;

    fn view(accounts: Vec<Account>) -> View {
        View::for_tests(AppData { accounts, ..AppData::default() }, BTreeSet::new())
    }

    fn line_(carrier: Carrier, line: LineType, number: &str, nickname: Option<&str>) -> Account {
        let mut a = Account::new(carrier, line, number.into());
        a.nickname = nickname.map(String::from);
        a
    }

    #[test]
    fn lines_are_found_by_number_nickname_or_carrier() {
        let mut archived = line_(Carrier::Orange, LineType::Mobile, "01200000003", Some("Old phone"));
        archived.archived = true;
        let v = view(vec![
            line_(Carrier::We, LineType::Landline, "0220000001", Some("Home")),
            line_(Carrier::Vodafone, LineType::Mobile, "01000000002", Some("Work phone")),
            line_(Carrier::Vodafone, LineType::Mobile, "01000000012", None),
            archived,
        ]);
        let found = |name: &str| line(&v, name, Prefer::Live).map(|a| a.number.clone());
        assert_eq!(found("home").unwrap(), "0220000001");
        assert_eq!(found("0220000001").unwrap(), "0220000001");
        assert_eq!(found("02 2000 0001").unwrap(), "0220000001");
        assert_eq!(found("+20 100 000 0002").unwrap(), "01000000002");
        assert_eq!(found("0002").unwrap(), "01000000002");
        assert_eq!(found("work").unwrap(), "01000000002");
        assert_eq!(found("we").unwrap(), "0220000001");
        // The archived one is found when it's the only one, or when archived ones are wanted.
        assert_eq!(found("orange").unwrap(), "01200000003");
        assert_eq!(line(&v, "old", Prefer::Archived).unwrap().number, "01200000003");
        // Two Vodafone lines: the carrier alone doesn't say which.
        assert!(matches!(found("vodafone"), Err(Fail::Usage(t)) if t.contains("could be any")));
        assert!(matches!(found("nobody"), Err(Fail::Usage(_))));
        assert!(found("01").is_err(), "too few digits to go by");
    }
}
