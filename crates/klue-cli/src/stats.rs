//! Usage statistics, as the line's page shows them: this cycle so far, and past cycles or
//! months, day by day or hour by hour.

use chrono::{DateTime, Duration, Local, NaiveDate, Utc};
use clap::Args;
use klue_core::{
    Bundle, Unit,
    history::{self, Period},
    stats::{self, Ledger, Spent},
    store::{Account, Clock},
};
use serde_json::{Value, json};

use crate::{
    Ctx, Fail, Result,
    find::{self, Prefer},
    lines::bundle_json,
    text::{self, Style, Table, cell, styled},
};

#[derive(Args, Debug)]
pub struct StatsArgs {
    pub line: String,
    /// A bundle: its number in klue-cli show, its name, or "main" (the default).
    pub bundle: Option<String>,
    /// Each cycle, from a renewal to the next.
    #[arg(long, conflicts_with = "months")]
    pub cycles: bool,
    /// Each calendar month.
    #[arg(long)]
    pub months: bool,
    /// Which cycle or month to look into: its number in the list, "last" (the latest that's
    /// over, the default), "current", or a date in it (YYYY-MM-DD, or YYYY-MM).
    #[arg(long, value_name = "WHICH")]
    pub pick: Option<String>,
    /// Hour by hour instead of day by day.
    #[arg(long)]
    pub hours: bool,
    /// One day, hour by hour: YYYY-MM-DD, "today" or "yesterday".
    #[arg(long, value_name = "DATE", conflicts_with_all = ["cycles", "months", "pick"])]
    pub day: Option<String>,
}

pub async fn run(ctx: &Ctx, args: &StatsArgs) -> Result<()> {
    let view = ctx.backend.view().await?;
    let raw = find::line(&view, &args.line, Prefer::Live)?;
    let account = view.shown(raw);
    let bundle = find::bundle(account, args.bundle.as_deref().unwrap_or("main"))?;
    let usage = account.usage.as_ref().expect("a bundle comes with usage");
    let main = usage.ordered(account.main_bundle.as_deref()).first().is_some_and(|m| m.key == bundle.key);
    // The main bundle follows the package's cycle.
    let (since, until) = if main { (bundle.starts_at.or(usage.cycle_start()), bundle.expires_at.or(usage.renews_at)) } else { (bundle.starts_at, bundle.expires_at) };
    let now = Utc::now();
    let clock = view.clock();
    let title = if main { usage.package_name.clone().unwrap_or_else(|| bundle.name.clone()) } else { bundle.name.clone() };
    let heading = format!("{} · {}", account.display_name(), title);
    if let Some(day) = &args.day {
        return one_day(ctx, account, bundle, &heading, parse_day(day)?, clock);
    }
    if args.cycles || args.months || args.pick.is_some() {
        return past(ctx, account, bundle, &heading, since, until.or(usage.renews_at), args, now, clock);
    }
    so_far(ctx, account, bundle, &heading, since, until, args.hours, now, clock)
}

/// This cycle so far: today, the averages and when the bundle runs out at this rate, and
/// its days or hours.
#[allow(clippy::too_many_arguments)]
fn so_far(ctx: &Ctx, account: &Account, bundle: &Bundle, heading: &str, since: Option<DateTime<Utc>>, until: Option<DateTime<Utc>>, hours: bool, now: DateTime<Utc>, clock: Clock) -> Result<()> {
    if bundle.total <= 0.0 {
        return Err(Fail::usage(format!("{} has no size to measure its use by. klue-cli stats --cycles shows what past cycles used.", bundle.name)));
    }
    let a = history::analyse(account.history.samples(&bundle.key), bundle, since, until, now);
    let periods = if hours || a.daily.is_empty() { &a.hourly } else { &a.daily };
    let by_hour = hours || a.daily.is_empty();
    if ctx.json {
        let period = |p: &Period| json!({ "start": p.start, "end": p.end, "used": p.used, "covered": p.covered, "rough": p.rough() });
        ctx.json(&json!({
            "line": account.id,
            "bundle": bundle_json(bundle),
            "since": since,
            "until": until,
            "enough": a.enough(),
            "today": a.today.map(|t| t.used),
            "estimate": a.estimate.map(|e| json!({ "used": e.used, "days": e.days, "per_day": e.per_day, "per_hour": e.per_hour, "runs_out": e.runs_out, "from_samples": e.from_samples })),
            "daily": a.daily.iter().map(period).collect::<Vec<_>>(),
            "hourly": a.hourly.iter().map(period).collect::<Vec<_>>(),
        }));
        return Ok(());
    }
    let unit = bundle.unit;
    println!("{}", text::paint(heading, Style::Bold));
    let range = match (since, until) {
        (Some(s), Some(u)) => format!("this cycle, {} to {} · {} left", text::date(s), text::date(u), text::of(bundle)),
        (Some(s), None) => format!("since {} · {} left", text::date(s), text::of(bundle)),
        _ => format!("{} left", text::of(bundle)),
    };
    println!("{}", text::paint(&range, Style::Dim));
    if !a.enough() {
        let mut note = "Klue saves what's left at every refresh and works the days out after a few hours of them.".to_string();
        if let Some(e) = &a.estimate {
            note.push_str(if e.from_samples { " Until then, the figures below are estimates from the refreshes so far." } else { " Until then, the figures below are estimates from what this cycle has used so far." });
        }
        println!("\n{note}");
    }
    let Some(e) = a.estimate else {
        println!("\nNothing to go by yet: refresh it a few times.");
        return Ok(());
    };
    let mut figures = Table::new().indent(2);
    if a.enough() {
        match a.today {
            Some(t) => figures.row(vec![styled("Today", Style::Dim), cell(text::quantity(t.used, unit)), styled("so far", Style::Dim)]),
            None => figures.row(vec![styled("Today", Style::Dim), cell("—"), styled("no refresh yet today", Style::Dim)]),
        }
    }
    let over = if e.from_samples { "from the refreshes so far".to_string() } else { format!("over {}", text::days(e.days)) };
    figures.row(vec![styled("A day", Style::Dim), cell(text::quantity(e.per_day, unit)), styled(over, Style::Dim)]);
    figures.row(vec![styled("An hour", Style::Dim), cell(text::quantity(e.per_hour, unit)), styled(if e.from_samples { "from the refreshes so far" } else { "this cycle's average" }, Style::Dim)]);
    let rate = if e.per_day <= 0.0 {
        ("nothing used yet".to_string(), Style::Plain, String::new())
    } else if let Some(out) = e.runs_out {
        (format!("runs out {}", text::when(out, clock)), Style::Red, text::until(out, now))
    } else {
        ("lasts until it renews".to_string(), Style::Plain, until.map(text::day).unwrap_or_default())
    };
    figures.row(vec![styled("At this rate", Style::Dim), styled(rate.0, rate.1), styled(rate.2, Style::Dim)]);
    println!();
    figures.print();
    if a.enough() && !periods.is_empty() {
        println!("\n{}", text::paint(if by_hour { "Hour by hour" } else { "Day by day" }, Style::Bold));
        let max = periods.iter().map(|p| p.used).fold(0.0, f64::max);
        let mut table = Table::new().indent(2).right(&[1]);
        for p in periods {
            let label = if by_hour { format!("{} {}", text::day(p.start), text::time(p.start, clock)) } else { text::day(p.start) };
            let amount = format!("{}{}", if p.rough() { "~" } else { "" }, text::quantity(p.used, unit));
            table.row(vec![cell(label), cell(amount), styled(text::bar(p.used, max, 30), if p.rough() { Style::Dim } else { Style::Plain })]);
        }
        table.print();
        if periods.iter().any(Period::rough) {
            println!("{}", text::paint("~ spans a long wait between refreshes: its usage is spread out evenly.", Style::Dim));
        }
    }
    if !by_hour && !a.hourly.is_empty() {
        println!("{}", text::paint("--hours shows the last two days hour by hour; --cycles and --months show the past.", Style::Dim));
    }
    Ok(())
}

/// Past cycles or months from the statistics, and one of them day by day or hour by hour.
#[allow(clippy::too_many_arguments)]
fn past(ctx: &Ctx, account: &Account, bundle: &Bundle, heading: &str, current: Option<DateTime<Utc>>, renews: Option<DateTime<Utc>>, args: &StatsArgs, now: DateTime<Utc>, clock: Clock) -> Result<()> {
    let months = args.months || (!args.cycles && args.pick.as_deref().is_some_and(|p| p.len() == 7));
    let ledger = account.stats.ledger(&bundle.key);
    let mut periods = ledger.map(|l| if months { l.months(now) } else { l.cycles(current, now) }).unwrap_or_default();
    // The cycle under way is as big as the bundle is now, whatever was added to it.
    if !months
        && let Some(last) = periods.last_mut()
        && bundle.total > 0.0
    {
        last.total = Some(bundle.total);
    }
    let Some(ledger) = ledger.filter(|_| !periods.is_empty()) else {
        if ctx.json {
            ctx.json(&json!({ "line": account.id, "bundle": bundle_json(bundle), "view": if months { "months" } else { "cycles" }, "periods": [] }));
            return Ok(());
        }
        println!("{}", text::paint(heading, Style::Bold));
        println!("No past usage yet. Klue keeps what every day and hour used, for good, and builds each cycle and month from it as refreshes come in.");
        return Ok(());
    };
    let n = periods.len();
    let picked = pick(&periods, args.pick.as_deref())?;
    let q = periods[picked];
    let ongoing = picked + 1 == n;
    let unit = bundle.unit;
    // Its days, the first and last counted only from and to its edges.
    let end = q.end.min(now);
    let (first, last) = (stats::local_date(q.start), stats::local_date(end - Duration::seconds(1)).max(stats::local_date(q.start)));
    let days: Vec<Spent> = ledger.days(first, last).into_iter().map(|d| Spent { used: ledger.between(d.start.max(q.start), d.end.min(q.end)), ..d }).collect();
    let grid: Vec<(DateTime<Utc>, Option<[f64; 24]>)> = days.iter().map(|d| (d.start, hours_within(ledger, stats::local_date(d.start), &q))).collect();
    let span = ((end - q.start).num_minutes() as f64 / (24.0 * 60.0)).max(1.0 / 24.0);
    let busiest = days.iter().filter(|d| d.used > 0.0).max_by(|a, b| a.used.total_cmp(&b.used)).copied();
    let mut by_hour = [0.0; 24];
    for hours in grid.iter().filter_map(|(_, h)| h.as_ref()) {
        for (sum, v) in by_hour.iter_mut().zip(hours) {
            *sum += v;
        }
    }
    let peak = by_hour.iter().enumerate().filter(|(_, v)| **v > 0.0).max_by(|a, b| a.1.total_cmp(b.1)).map(|(h, _)| h as u32);
    let label = |p: &Spent, i: usize| {
        if months {
            p.start.with_timezone(&Local).format("%B %Y").to_string()
        } else {
            let end = if i + 1 == n { renews.filter(|e| *e > p.start).unwrap_or(p.end) } else { p.end };
            format!("{} – {}", text::date(p.start), text::date(end))
        }
    };

    if ctx.json {
        let spent = |p: &Spent| json!({ "start": p.start, "end": p.end, "used": p.used, "total": p.total });
        ctx.json(&json!({
            "line": account.id,
            "bundle": bundle_json(bundle),
            "view": if months { "months" } else { "cycles" },
            "periods": periods.iter().map(spent).collect::<Vec<_>>(),
            "picked": picked,
            "ongoing": ongoing,
            "figures": {
                "used": q.used,
                "total": q.total,
                "days": span,
                "per_day": q.used / span,
                "busiest_day": busiest.map(|d| json!({ "date": stats::local_date(d.start), "used": d.used })),
                "peak_hour": peak,
            },
            "days": days.iter().zip(&grid).map(|(d, (_, h))| json!({ "date": stats::local_date(d.start), "used": d.used, "hours": h })).collect::<Vec<Value>>(),
        }));
        return Ok(());
    }

    println!("{}", text::paint(heading, Style::Bold));
    println!("{}", text::paint(if months { "Each month" } else { "Each cycle" }, Style::Dim));
    let max = periods.iter().map(|p| p.used).fold(0.0, f64::max);
    let mut table = Table::new().indent(0).right(&[0, 3]);
    for (i, p) in periods.iter().enumerate() {
        let share = p.total.filter(|t| *t > 0.0).map(|t| format!("{:.0}% of {}", p.used / t * 100.0, text::quantity(t, unit))).unwrap_or_default();
        let mark = if i == picked { styled("▸", Style::Bold) } else { cell("") };
        let mut name = label(p, i);
        if i + 1 == n {
            name.push_str(" (so far)");
        }
        table.row(vec![styled(format!("{}", i + 1), Style::Dim), mark, cell(name), cell(text::quantity(p.used, unit)), styled(share, Style::Dim), cell(text::bar(p.used, max, 20))]);
    }
    table.print();

    println!("\n{}{}", text::paint(&label(&q, picked), Style::Bold), if ongoing { text::paint(" · so far", Style::Dim) } else { String::new() });
    let mut figures = Table::new().indent(2);
    let used_sub = match q.total {
        Some(total) if total > 0.0 => format!("{:.0}% of {}", q.used / total * 100.0, text::quantity(total, unit)),
        _ => String::new(),
    };
    figures.row(vec![styled("Used", Style::Dim), cell(text::quantity(q.used, unit)), styled(used_sub, Style::Dim)]);
    figures.row(vec![styled("A day", Style::Dim), cell(text::quantity(q.used / span, unit)), styled(format!("over {}", text::days(span)), Style::Dim)]);
    if let Some(top) = busiest {
        figures.row(vec![styled("Busiest day", Style::Dim), cell(text::quantity(top.used, unit)), styled(text::day(top.start), Style::Dim)]);
    }
    if let Some(hour) = peak {
        figures.row(vec![styled("Peak hour", Style::Dim), cell(text::hour_range(hour, clock)), styled("of the day, all told", Style::Dim)]);
    }
    figures.print();

    println!();
    if args.hours {
        print_grid(&grid, &days, unit);
    } else {
        let max = days.iter().map(|d| d.used).fold(0.0, f64::max);
        let mut table = Table::new().indent(2).right(&[1]);
        for d in &days {
            table.row(vec![cell(text::day(d.start)), cell(text::quantity(d.used, unit)), cell(text::bar(d.used, max, 30))]);
        }
        table.print();
    }
    let other = if months { "--cycles" } else { "--months" };
    println!(
        "{}",
        text::paint(
            &format!("--pick N looks into another; {}; {other} counts the other way. A cycle starts when Klue sees the bundle renew or grow. Hours are kept for about 13 months, days for good.", if args.hours { "without --hours, it's day by day" } else { "--hours shows it hour by hour" }),
            Style::Dim
        )
    );
    Ok(())
}

/// The days of a cycle or month, each with its hours.
fn print_grid(grid: &[(DateTime<Utc>, Option<[f64; 24]>)], days: &[Spent], unit: Unit) {
    let max = grid.iter().filter_map(|(_, h)| h.as_ref()).flat_map(|h| h.iter().copied()).fold(0.0, f64::max);
    let mut table = Table::new().indent(2).right(&[2]);
    table.row(vec![cell(""), styled("0     6     12    18    ", Style::Dim), cell("")]);
    for ((start, hours), d) in grid.iter().zip(days) {
        let cells = match hours {
            Some(h) => cell(text::spark(h, max)),
            None => styled("hours not kept", Style::Dim),
        };
        table.row(vec![cell(text::day(*start)), cells, cell(text::quantity(d.used, unit))]);
    }
    table.print();
}

/// A day's hours, zeroed outside `q` (and where the clocks skipped).
fn hours_within(ledger: &Ledger, date: NaiveDate, q: &Spent) -> Option<[f64; 24]> {
    ledger.hours(date).map(|mut h| {
        for (i, v) in h.iter_mut().enumerate() {
            if stats::local_time(date, i as u32).is_none_or(|at| at + Duration::hours(1) <= q.start || at >= q.end) {
                *v = 0.0;
            }
        }
        h
    })
}

/// The cycle or month asked for: by its number, "last", "current", or a date in it.
fn pick(periods: &[Spent], which: Option<&str>) -> Result<usize> {
    let n = periods.len();
    let Some(which) = which.map(str::trim) else { return Ok(n.saturating_sub(2)) };
    match which {
        "last" | "previous" => return Ok(n.saturating_sub(2)),
        "current" | "now" => return Ok(n - 1),
        _ => {}
    }
    if let Ok(i) = which.parse::<usize>() {
        return (1..=n).contains(&i).then(|| i - 1).ok_or_else(|| Fail::usage(format!("There are {n} to pick from: 1 to {n}.")));
    }
    let date = NaiveDate::parse_from_str(which, "%Y-%m-%d").or_else(|_| NaiveDate::parse_from_str(&format!("{which}-01"), "%Y-%m-%d")).map_err(|_| Fail::usage(format!("\"{which}\" isn't a number from the list, \"last\", \"current\" or a date (YYYY-MM-DD, or YYYY-MM).")))?;
    let at = stats::day_start(date);
    periods.iter().position(|p| p.start <= at && at < p.end).or_else(|| periods.iter().position(|p| stats::local_date(p.start) == date)).ok_or_else(|| Fail::usage(format!("None of them has {}.", text::date(at))))
}

fn parse_day(text: &str) -> Result<NaiveDate> {
    let today = Local::now().date_naive();
    match text.trim() {
        "today" => Ok(today),
        "yesterday" => Ok(today - Duration::days(1)),
        t => NaiveDate::parse_from_str(t, "%Y-%m-%d").map_err(|_| Fail::usage(format!("\"{t}\" isn't a day: YYYY-MM-DD, \"today\" or \"yesterday\"."))),
    }
}

/// One day, hour by hour.
fn one_day(ctx: &Ctx, account: &Account, bundle: &Bundle, heading: &str, date: NaiveDate, clock: Clock) -> Result<()> {
    let ledger = account.stats.ledger(&bundle.key);
    let used = ledger.map(|l| l.days(date, date).first().map_or(0.0, |d| d.used)).unwrap_or(0.0);
    let hours = ledger.and_then(|l| l.hours(date));
    if ctx.json {
        ctx.json(&json!({ "line": account.id, "bundle": bundle_json(bundle), "date": date, "used": used, "hours": hours }));
        return Ok(());
    }
    let start = stats::day_start(date);
    println!("{}", text::paint(heading, Style::Bold));
    println!("{} · {} used", text::day(start), text::quantity(used, bundle.unit));
    let Some(hours) = hours else {
        println!("{}", text::paint("Hours aren't kept that far back: about 13 months.", Style::Dim));
        return Ok(());
    };
    let max = hours.iter().copied().fold(0.0, f64::max);
    let mut table = Table::new().indent(2).right(&[1]);
    for (h, v) in hours.iter().enumerate() {
        table.row(vec![cell(text::hour_range(h as u32, clock)), cell(text::quantity(*v, bundle.unit)), cell(text::bar(*v, max, 30))]);
    }
    table.print();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spent(day: u32, days: i64) -> Spent {
        let start = stats::day_start(NaiveDate::from_ymd_opt(2026, 10, day).unwrap());
        Spent { start, end: start + Duration::days(days), used: 1.0, total: None }
    }

    #[test]
    fn cycles_are_picked_by_number_word_or_date() {
        let periods = [spent(1, 10), spent(11, 10), spent(21, 5)];
        assert_eq!(pick(&periods, None).unwrap(), 1, "the latest one that's over");
        assert_eq!(pick(&periods, Some("current")).unwrap(), 2);
        assert_eq!(pick(&periods, Some("1")).unwrap(), 0);
        assert!(pick(&periods, Some("4")).is_err());
        assert_eq!(pick(&periods, Some("2026-10-15")).unwrap(), 1);
        assert_eq!(pick(&periods, Some("2026-10")).unwrap(), 0);
        assert!(pick(&periods, Some("2027-01-01")).is_err());
        assert!(pick(&periods, Some("soon")).is_err());
        assert_eq!(pick(&periods[..1], None).unwrap(), 0, "one cycle: the one under way");
    }
}
