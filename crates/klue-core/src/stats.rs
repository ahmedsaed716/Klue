//! Usage kept for good: what each bundle used each local day, each hour of those days for
//! a year and a bit, and when it renewed. History keeps the readings for 62 days and thins
//! them as they age; these are worked out from them while they're whole, and stay.
//!
//! Each refresh works out again the days from yesterday on, or from the last reading counted
//! if that's older (the line wasn't checked for a while), as far back as history still has
//! readings; earlier days stay as they were. Usage between two readings is spread evenly over
//! the hours between them, as the graphs do.

use std::collections::BTreeMap;

use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, TimeZone, Timelike, Utc};
use serde::{Deserialize, Serialize, Serializer, ser::SerializeSeq};

use crate::{
    Unit,
    history::{self, History, Sample},
    model::in_unit,
};

/// Days whose hours are kept; days and renewals are kept for good.
const HOURS_KEPT: i64 = 400;

/// Every bundle's usage, by [`crate::Bundle::key`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Stats {
    pub bundles: BTreeMap<String, Ledger>,
    /// Set on what [`Stats::since`] gives: its days from then on replace a copy's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<NaiveDate>,
}

/// One bundle's usage, in its unit.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Ledger {
    pub days: BTreeMap<NaiveDate, Day>,
    /// When it renewed or was topped up, with its size after, oldest first: `[unix seconds,
    /// total]`.
    pub renewals: Vec<(i64, f64)>,
    /// The latest reading counted, in unix seconds.
    #[serde(skip_serializing_if = "is_zero")]
    pub seen: i64,
}

fn is_zero(x: &i64) -> bool {
    *x == 0
}

/// A local day: what was used, and each hour's share while hours are kept. Stored as
/// `[used]` or `[used, hour 0, … hour 23]`.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(from = "Vec<f64>")]
pub struct Day {
    pub used: f64,
    pub hours: Option<[f64; 24]>,
}

impl Default for Day {
    fn default() -> Self {
        Self { used: 0.0, hours: Some([0.0; 24]) }
    }
}

impl From<Vec<f64>> for Day {
    fn from(v: Vec<f64>) -> Self {
        let hours = (v.len() == 25).then(|| std::array::from_fn(|i| v[i + 1]));
        Self { used: v.first().copied().unwrap_or(0.0), hours }
    }
}

impl Serialize for Day {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut seq = s.serialize_seq(Some(if self.hours.is_some() { 25 } else { 1 }))?;
        for v in std::iter::once(self.used).chain(self.hours.into_iter().flatten()) {
            // Whole numbers (mostly the hours nothing was used in) without the ".0".
            if v.fract() == 0.0 && v.abs() < 1e15 {
                seq.serialize_element(&(v as i64))?;
            } else {
                seq.serialize_element(&v)?;
            }
        }
        seq.end()
    }
}

impl Day {
    fn round(&mut self) {
        self.used = round(self.used);
        for h in self.hours.iter_mut().flatten() {
            *h = round(*h);
        }
    }
}

fn round(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

/// What a stretch of time used: a cycle between renewals, a month, a day or an hour.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spent {
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub used: f64,
    /// The bundle's size, for a cycle that started with a renewal seen.
    pub total: Option<f64>,
}

impl Stats {
    pub fn is_empty(&self) -> bool {
        self.bundles.is_empty()
    }

    /// Works out the bundles' usage again from `history`: from yesterday on, from the day of
    /// the last reading counted if that's older, and from `since` if that's older still (for
    /// readings that came late), but not before history's first reading; all of it for a
    /// bundle that has none yet.
    pub fn update<'a>(&mut self, history: &History, keys: impl IntoIterator<Item = &'a str>, now: DateTime<Utc>, since: Option<DateTime<Utc>>) {
        let yesterday = day_start(local_date(now) - Duration::days(1));
        // A bundle first seen after the line was is new: bought, or given, then.
        let line_start = history.bundles.values().filter_map(|s| s.first()).map(|s| s.at).min();
        for key in keys {
            let samples = history.samples(key);
            let Some(first) = samples.first() else { continue };
            let new = line_start.is_some_and(|l| first.at > l + Duration::hours(1));
            let ledger = self.bundles.entry(key.to_string()).or_default();
            let fresh = ledger.seen == 0 && ledger.days.is_empty() && ledger.renewals.is_empty();
            let seen = Utc.timestamp_opt(ledger.seen, 0).single().filter(|_| ledger.seen > 0);
            let wanted = [Some(yesterday), seen, since].into_iter().flatten().map(|t| day_start(local_date(t))).min().unwrap_or(yesterday);
            // What history no longer has readings for stays as it was counted.
            let from = (!fresh).then(|| wanted.max(hour_ceil(first.at)));
            ledger.rebuild(samples, from, new);
            ledger.thin(now);
        }
    }

    pub fn ledger(&self, key: &str) -> Option<&Ledger> {
        self.bundles.get(key)
    }

    /// The days from `date` on, and every renewal: what a copy needs to catch up.
    pub fn since(&self, date: NaiveDate) -> Stats {
        let bundles = self
            .bundles
            .iter()
            .map(|(k, l)| (k.clone(), Ledger { days: l.days.range(date..).map(|(d, v)| (*d, *v)).collect(), renewals: l.renewals.clone(), seen: l.seen }))
            .collect();
        Stats { bundles, from: Some(date) }
    }

    /// Takes in what [`Stats::since`] gave: its days replace these from its date on, and its
    /// renewals these. Without a date, its bundles replace these.
    pub fn merge(&mut self, other: &Stats) {
        for (key, theirs) in &other.bundles {
            let mine = self.bundles.entry(key.clone()).or_default();
            match other.from {
                Some(from) => mine.days.retain(|d, _| *d < from),
                None => mine.days.clear(),
            }
            mine.days.extend(theirs.days.iter().map(|(d, v)| (*d, *v)));
            mine.renewals.clone_from(&theirs.renewals);
            mine.seen = theirs.seen;
        }
    }

    /// Adds the days and renewals another copy of the line has that this one doesn't.
    pub fn fill(&mut self, other: &Stats) {
        for (key, theirs) in &other.bundles {
            let mine = self.bundles.entry(key.clone()).or_default();
            for (date, day) in &theirs.days {
                mine.days.entry(*date).or_insert(*day);
            }
            for r in &theirs.renewals {
                if !mine.renewals.iter().any(|m| (m.0 - r.0).abs() < 3600) {
                    mine.renewals.push(*r);
                }
            }
            mine.renewals.sort_by_key(|r| r.0);
            mine.seen = mine.seen.max(theirs.seen);
        }
    }

    /// The earliest day `new` has different from `old`, counting a renewal as its day: what a
    /// copy at `old` needs from `new`.
    pub fn changed_since(old: &Stats, new: &Stats) -> Option<NaiveDate> {
        let mut earliest: Option<NaiveDate> = None;
        let mut note = |d: NaiveDate| earliest = Some(earliest.map_or(d, |e| e.min(d)));
        let empty = Ledger::default();
        for (key, n) in &new.bundles {
            let o = old.bundles.get(key).unwrap_or(&empty);
            if let Some(d) = n.days.iter().find(|(d, v)| o.days.get(d) != Some(v)).map(|(d, _)| *d) {
                note(d);
            }
            if let Some(d) = o.days.keys().find(|d| !n.days.contains_key(d)) {
                note(*d);
            }
            if n.renewals != o.renewals {
                let first = n.renewals.iter().zip(&o.renewals).position(|(a, b)| a != b).unwrap_or(n.renewals.len().min(o.renewals.len()));
                let at = n.renewals.get(first).or(o.renewals.get(first)).map(|r| r.0);
                if let Some(t) = at.and_then(|t| Utc.timestamp_opt(t, 0).single()) {
                    note(local_date(t));
                }
            }
            if n.seen != o.seen
                && let Some(t) = Utc.timestamp_opt(n.seen, 0).single()
            {
                note(local_date(t));
            }
        }
        earliest
    }

    /// Several bundles' usage added up in `unit`, renewing when the first renews: a
    /// consolidated bundle's. Each cycle's size is the first's, and what the others renewed
    /// or were bought with in it.
    pub fn sum(ledgers: &[(&Ledger, Unit)], unit: Unit) -> Ledger {
        let mut renewals: Vec<(i64, f64)> = ledgers.first().map(|(l, from)| l.renewals.iter().map(|(at, total)| (*at, in_unit(*total, *from, unit))).collect()).unwrap_or_default();
        let starts: Vec<i64> = renewals.iter().map(|r| r.0).collect();
        for (i, r) in renewals.iter_mut().enumerate() {
            // Within an hour of the renewal counts with it: the parts renew at the same refresh.
            let (from, to) = (r.0 - 3600, starts.get(i + 1).map_or(i64::MAX, |next| next - 3600));
            for (ledger, part) in ledgers.iter().skip(1) {
                r.1 += ledger.renewals.iter().filter(|x| x.0 >= from && x.0 < to).map(|x| in_unit(x.1, *part, unit)).sum::<f64>();
            }
        }
        let mut out = Ledger { renewals, seen: ledgers.iter().map(|(l, _)| l.seen).max().unwrap_or(0), ..Default::default() };
        for (ledger, from) in ledgers {
            for (date, day) in &ledger.days {
                let sum = out.days.entry(*date).or_insert(Day { used: 0.0, hours: day.hours.map(|_| [0.0; 24]) });
                sum.used += in_unit(day.used, *from, unit);
                match (&mut sum.hours, day.hours) {
                    (Some(total), Some(hours)) => total.iter_mut().zip(hours).for_each(|(t, h)| *t += in_unit(h, *from, unit)),
                    // A day some part has no hours for has none.
                    (hours, _) => *hours = None,
                }
            }
        }
        out
    }
}

impl Ledger {
    /// Works out the usage from `from` (the start of a local hour) on again, all of it
    /// without one, from `samples`. A `new` bundle's first reading counts as a renewal.
    fn rebuild(&mut self, samples: &[Sample], from: Option<DateTime<Utc>>, new: bool) {
        match from {
            Some(from) => self.forget(from),
            None => {
                self.days.clear();
                self.renewals.clear();
            }
        }
        let samples = history::without_glitches(samples);
        if let Some(first) = samples.first().filter(|f| new && from.is_none_or(|from| f.at + Duration::hours(1) >= from))
            && !self.renewals.iter().any(|r| r.0 == first.at.timestamp())
        {
            self.renewals.push((first.at.timestamp(), first.total));
        }
        // The readings that straddle `from` count from `from` on.
        let first = from.map_or(0, |f| samples.partition_point(|s| s.at < f).saturating_sub(1));
        for pair in samples[first.min(samples.len())..].windows(2) {
            let (a, b) = (pair[0], pair[1]);
            if history::renewed(a, b) {
                if from.is_none_or(|f| b.at >= f) {
                    self.renewals.push((b.at.timestamp(), b.total));
                }
                continue;
            }
            let used = a.remaining - b.remaining;
            if used > 0.0 {
                self.spread(a.at, b.at, used, from);
            }
        }
        let date = from.map(local_date);
        for (_, day) in self.days.range_mut(date.unwrap_or(NaiveDate::MIN)..) {
            day.round();
        }
        if let Some(last) = samples.last() {
            self.seen = self.seen.max(last.at.timestamp());
        }
    }

    /// Forgets what was counted from `from`, the start of a local hour, on.
    fn forget(&mut self, from: DateTime<Utc>) {
        let local = from.with_timezone(&Local);
        let date = local.date_naive();
        self.days.retain(|d, _| *d <= date);
        if let Some(day) = self.days.get_mut(&date) {
            match &mut day.hours {
                Some(hours) => {
                    hours[local.hour() as usize..].fill(0.0);
                    day.used = round(hours.iter().sum());
                }
                None => day.used = 0.0,
            }
            if day.used <= 0.0 {
                self.days.remove(&date);
            }
        }
        self.renewals.retain(|(at, _)| *at < from.timestamp());
    }

    /// Adds `used` evenly over `start` to `end`, by local hour; only what falls from `from` on.
    fn spread(&mut self, start: DateTime<Utc>, end: DateTime<Utc>, used: f64, from: Option<DateTime<Utc>>) {
        let span = (end - start).num_milliseconds().max(1) as f64;
        let mut t = from.map_or(start, |f| start.max(f));
        while t < end {
            let local = t.with_timezone(&Local);
            let next = next_hour(t).min(end);
            let share = used * (next - t).num_milliseconds() as f64 / span;
            let day = self.days.entry(local.date_naive()).or_default();
            day.used += share;
            if let Some(hours) = &mut day.hours {
                hours[local.hour() as usize] += share;
            }
            t = next;
        }
    }

    /// Drops the hours of days older than [`HOURS_KEPT`].
    fn thin(&mut self, now: DateTime<Utc>) {
        let oldest = local_date(now) - Duration::days(HOURS_KEPT);
        for (_, day) in self.days.range_mut(..oldest) {
            day.hours = None;
        }
    }

    /// The first day anything was used.
    pub fn first_day(&self) -> Option<NaiveDate> {
        self.days.keys().next().copied()
    }

    /// Each local day from `from` to `to`, both included, with what it used (nothing for a
    /// day without usage).
    pub fn days(&self, from: NaiveDate, to: NaiveDate) -> Vec<Spent> {
        from.iter_days()
            .take_while(|d| *d <= to)
            .map(|d| Spent { start: day_start(d), end: day_start(d + Duration::days(1)), used: self.days.get(&d).map_or(0.0, |x| x.used), total: None })
            .collect()
    }

    /// Each local hour of a day, if its hours are kept (or nothing was used that day).
    pub fn hours(&self, date: NaiveDate) -> Option<[f64; 24]> {
        match self.days.get(&date) {
            Some(day) => day.hours,
            None => Some([0.0; 24]),
        }
    }

    /// What each calendar month used, oldest first, from the first with usage to `now`'s.
    pub fn months(&self, now: DateTime<Utc>) -> Vec<Spent> {
        let Some(first) = self.first_day() else { return Vec::new() };
        let mut month = first_of_month(first);
        let last = first_of_month(local_date(now).max(first));
        let mut out = Vec::new();
        while month <= last {
            let next = next_month(month);
            let used = self.days.range(month..next).map(|(_, d)| d.used).sum();
            out.push(Spent { start: day_start(month), end: day_start(next), used, total: None });
            month = next;
        }
        out
    }

    /// Each cycle, oldest first: from a renewal to the next, the last until `now`. `current`
    /// is when the cycle under way started, if the carrier says. Days before the first renewal
    /// seen make a cycle of their own.
    pub fn cycles(&self, current: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Vec<Spent> {
        let mut starts: Vec<(DateTime<Utc>, Option<f64>)> = self.renewals.iter().filter_map(|(at, total)| Utc.timestamp_opt(*at, 0).single().map(|t| (t, Some(*total)))).collect();
        if let Some(c) = current.filter(|c| *c < now) {
            // The carrier's start is more exact than the reading that saw the renewal.
            match starts.iter_mut().find(|(s, _)| (*s - c).num_hours().abs() < 48) {
                Some(seen) => seen.0 = c,
                None => starts.push((c, None)),
            }
            starts.sort_by_key(|(s, _)| *s);
        }
        // What was used before the first renewal seen, if anything: whole days before its
        // day, or hours before it where they are kept. Without hours the renewal's day can't
        // be split, so the first cycle takes all of it.
        if let Some(day) = self.first_day() {
            let first = day_start(day);
            match starts.first_mut() {
                None => starts.insert(0, (first, None)),
                Some((s, _)) if *s > first => {
                    let date = local_date(*s);
                    let hours = self.days.get(&date).is_none_or(|d| d.hours.is_some());
                    let before = self.days.range(..date).map(|(_, d)| d.used).sum::<f64>() + if hours { self.between(day_start(date), *s) } else { 0.0 };
                    if before > 0.0 {
                        starts.insert(0, (first, None));
                    } else if !hours {
                        *s = day_start(date);
                    }
                }
                Some(_) => {}
            }
        }
        starts
            .iter()
            .enumerate()
            .map(|(i, (start, total))| {
                let end = starts.get(i + 1).map_or(now, |(s, _)| *s);
                Spent { start: *start, end, used: self.between(*start, end), total: *total }
            })
            .filter(|c| c.end > c.start)
            .collect()
    }

    /// What was used between two times: by hour where hours are kept, by share of the day
    /// otherwise, and by share of an hour or day cut at either end.
    pub fn between(&self, start: DateTime<Utc>, end: DateTime<Utc>) -> f64 {
        let share = |used: f64, from: DateTime<Utc>, to: DateTime<Utc>| {
            let overlap = (end.min(to) - start.max(from)).num_seconds().max(0) as f64;
            used * overlap / (to - from).num_seconds().max(1) as f64
        };
        let mut sum = 0.0;
        for (date, day) in self.days.range(local_date(start)..=local_date(end)) {
            let (ds, de) = (day_start(*date), day_start(*date + Duration::days(1)));
            if start <= ds && de <= end {
                sum += day.used;
                continue;
            }
            match day.hours {
                Some(hours) => {
                    for (hour, used) in hours.into_iter().enumerate() {
                        if let Some(at) = local_time(*date, hour as u32) {
                            sum += share(used, at, next_hour(at));
                        }
                    }
                }
                None => sum += share(day.used, ds, de),
            }
        }
        sum
    }
}

/// The local date of `t`.
pub fn local_date(t: DateTime<Utc>) -> NaiveDate {
    t.with_timezone(&Local).date_naive()
}

/// When a local day starts (an hour later when the clocks skip midnight).
pub fn day_start(d: NaiveDate) -> DateTime<Utc> {
    local_time(d, 0).or_else(|| local_time(d, 1)).unwrap_or_else(|| Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0).unwrap_or_default()))
}

/// A local hour of a day, as UTC; the earlier of two when clocks go back, none when they
/// skip it.
pub fn local_time(d: NaiveDate, hour: u32) -> Option<DateTime<Utc>> {
    Local.from_local_datetime(&d.and_hms_opt(hour, 0, 0)?).earliest().map(|t| t.with_timezone(&Utc))
}

/// `t` if it starts a local hour, else the start of the next.
fn hour_ceil(t: DateTime<Utc>) -> DateTime<Utc> {
    let local = t.with_timezone(&Local);
    if local_time(local.date_naive(), local.hour()) == Some(t) { t } else { next_hour(t) }
}

/// The start of the next local hour after `t`.
fn next_hour(t: DateTime<Utc>) -> DateTime<Utc> {
    let local = t.with_timezone(&Local);
    let floor = local_time(local.date_naive(), local.hour()).unwrap_or(t);
    let next = floor + Duration::hours(1);
    if next > t { next } else { t + Duration::hours(1) }
}

fn first_of_month(d: NaiveDate) -> NaiveDate {
    d.with_day(1).unwrap_or(d)
}

fn next_month(first: NaiveDate) -> NaiveDate {
    let (y, m) = if first.month() == 12 { (first.year() + 1, 1) } else { (first.year(), first.month() + 1) };
    NaiveDate::from_ymd_opt(y, m, 1).unwrap_or(first)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: u32, hour: u32, minute: u32) -> DateTime<Utc> {
        Local.with_ymd_and_hms(2026, 11, day, hour, minute, 0).earliest().unwrap().with_timezone(&Utc)
    }

    fn date(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 11, day).unwrap()
    }

    fn history(samples: &[(DateTime<Utc>, f64, f64)]) -> History {
        let mut h = History::default();
        h.bundles.insert("data".into(), samples.iter().map(|(at, remaining, total)| Sample { at: *at, remaining: *remaining, total: *total }).collect());
        h
    }

    fn used(stats: &Stats, day: u32) -> f64 {
        stats.ledger("data").unwrap().days.get(&date(day)).map_or(0.0, |d| d.used)
    }

    #[test]
    fn usage_is_spread_over_the_hours_between_readings_and_renewals_start_cycles() {
        let h = history(&[
            (at(1, 10, 0), 100.0, 100.0),
            // 10 used over two hours, 5 an hour.
            (at(1, 12, 0), 90.0, 100.0),
            // 30 used from 23:00 to 01:00, across midnight.
            (at(1, 23, 0), 90.0, 100.0),
            (at(2, 1, 0), 60.0, 100.0),
            // Renewed: that isn't usage.
            (at(3, 9, 0), 140.0, 140.0),
            (at(3, 10, 0), 130.0, 140.0),
        ]);
        let mut stats = Stats::default();
        stats.update(&h, ["data"], at(3, 10, 0), None);
        assert_eq!((used(&stats, 1), used(&stats, 2), used(&stats, 3)), (25.0, 15.0, 10.0));
        let ledger = stats.ledger("data").unwrap();
        let hours = ledger.hours(date(1)).unwrap();
        assert_eq!((hours[10], hours[11], hours[23]), (5.0, 5.0, 15.0));
        assert_eq!(ledger.renewals, [(at(3, 9, 0).timestamp(), 140.0)]);
        // A cycle until the renewal, and the one since.
        let cycles = ledger.cycles(None, at(3, 12, 0));
        assert_eq!(cycles.iter().map(|c| (c.used, c.total)).collect::<Vec<_>>(), [(40.0, None), (10.0, Some(140.0))]);
        // The carrier's own start replaces the reading that saw it.
        assert_eq!(ledger.cycles(Some(at(3, 8, 30)), at(3, 12, 0))[1].start, at(3, 8, 30));
        assert_eq!(ledger.months(at(3, 12, 0)).iter().map(|m| m.used).collect::<Vec<_>>(), [50.0]);
        assert_eq!(ledger.between(at(1, 11, 0), at(2, 0, 0)), 5.0 + 15.0);
        // A cut hour counts by the minute.
        assert_eq!(ledger.between(at(1, 10, 30), at(1, 11, 0)), 2.5);
        assert_eq!(ledger.days(date(1), date(4)).iter().map(|d| d.used).collect::<Vec<_>>(), [25.0, 15.0, 10.0, 0.0]);
    }

    #[test]
    fn earlier_days_stay_as_they_were_while_recent_ones_are_worked_out_again() {
        let mut stats = Stats::default();
        stats.update(&history(&[(at(1, 10, 0), 100.0, 100.0), (at(1, 12, 0), 90.0, 100.0)]), ["data"], at(1, 12, 0), None);
        // Once history has forgotten a day's readings, the day keeps what it used.
        let later = history(&[(at(4, 20, 0), 70.0, 100.0), (at(5, 8, 0), 70.0, 100.0), (at(5, 9, 0), 65.0, 100.0)]);
        stats.update(&later, ["data"], at(5, 9, 0), None);
        assert_eq!((used(&stats, 1), used(&stats, 5)), (10.0, 5.0));
        // Working the same days out again doesn't count them twice.
        stats.update(&later, ["data"], at(5, 9, 30), None);
        assert_eq!((used(&stats, 1), used(&stats, 5)), (10.0, 5.0));
    }

    #[test]
    fn a_line_not_checked_for_days_spreads_what_it_used_over_them() {
        let mut stats = Stats::default();
        let mut h = history(&[(at(1, 0, 0), 100.0, 100.0), (at(1, 12, 0), 88.0, 100.0)]);
        stats.update(&h, ["data"], at(1, 12, 0), None);
        // Checked again four days later: 96 used since, 1 an hour.
        h.bundles.get_mut("data").unwrap().push(Sample { at: at(5, 12, 0), remaining: -8.0, total: 100.0 });
        stats.update(&h, ["data"], at(5, 12, 0), None);
        assert_eq!([1, 2, 3, 4, 5].map(|d| used(&stats, d)), [24.0, 24.0, 24.0, 24.0, 12.0]);
    }

    #[test]
    fn a_bundle_that_comes_later_starts_with_a_renewal_and_nothing_before_it_is_a_cycle() {
        let mut h = history(&[(at(1, 10, 0), 100.0, 100.0), (at(1, 12, 0), 90.0, 100.0)]);
        h.bundles.insert("addon".into(), vec![Sample { at: at(1, 12, 0), remaining: 25.0, total: 25.0 }]);
        let mut stats = Stats::default();
        stats.update(&h, ["data", "addon"], at(1, 12, 0), None);
        assert!(stats.ledger("data").unwrap().renewals.is_empty());
        assert_eq!(stats.ledger("addon").unwrap().renewals, [(at(1, 12, 0).timestamp(), 25.0)]);
        // Worked out again, it's still one renewal.
        h.bundles.get_mut("addon").unwrap().push(Sample { at: at(1, 13, 0), remaining: 20.0, total: 25.0 });
        stats.update(&h, ["data", "addon"], at(1, 13, 0), None);
        assert_eq!(stats.ledger("addon").unwrap().renewals.len(), 1);
        // Its first cycle starts when it came; nothing was used before.
        let addon = stats.ledger("addon").unwrap();
        assert_eq!(addon.cycles(None, at(1, 14, 0)).iter().map(|c| (c.start, c.used)).collect::<Vec<_>>(), [(at(1, 12, 0), 5.0)]);
        // Added up with the bundle it adds to, its size counts in that cycle.
        let data = Ledger { renewals: vec![(at(1, 0, 0).timestamp(), 100.0), (at(2, 0, 0).timestamp(), 100.0)], ..Default::default() };
        let sum = Stats::sum(&[(&data, Unit::Gb), (addon, Unit::Gb)], Unit::Gb);
        assert_eq!(sum.renewals.iter().map(|r| r.1).collect::<Vec<_>>(), [125.0, 100.0]);
    }

    #[test]
    fn a_reading_that_dips_and_comes_back_is_neither_usage_nor_a_renewal() {
        let h = history(&[(at(1, 10, 0), 100.0, 100.0), (at(1, 11, 0), 0.0, 100.0), (at(1, 12, 0), 100.0, 100.0), (at(1, 13, 0), 99.0, 100.0)]);
        let mut stats = Stats::default();
        stats.update(&h, ["data"], at(1, 13, 0), None);
        let ledger = stats.ledger("data").unwrap();
        assert!(ledger.renewals.is_empty());
        assert_eq!(ledger.days.values().map(|d| d.used).sum::<f64>(), 1.0);
    }

    #[test]
    fn days_keep_their_hours_for_a_year_and_a_bit_and_are_stored_compactly() {
        let mut ledger = Ledger::default();
        ledger.days.insert(NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(), Day { used: 3.0, hours: Some([0.125; 24]) });
        ledger.days.insert(date(1), Day { used: 2.5, hours: Some([0.0; 24]) });
        ledger.thin(at(5, 9, 0));
        assert_eq!(ledger.days.values().map(|d| d.hours.is_some()).collect::<Vec<_>>(), [false, true]);
        let json = serde_json::to_string(&ledger).unwrap();
        assert!(json.contains(r#""2025-01-01":[3]"#) && json.contains(r#""2026-11-01":[2.5,0,0,"#), "{json}");
        let back: Ledger = serde_json::from_str(&json).unwrap();
        assert_eq!(back, ledger);
    }

    #[test]
    fn a_renewal_on_a_day_without_hours_takes_the_whole_day_into_its_cycle() {
        // Days that old keep no hours, so what came before the renewal that day is unknown.
        let mut ledger = Ledger { renewals: vec![(at(1, 4, 15).timestamp(), 100.0)], ..Default::default() };
        ledger.days.insert(date(1), Day { used: 24.0, hours: None });
        ledger.days.insert(date(2), Day { used: 10.0, hours: None });
        let cycles = ledger.cycles(None, at(3, 0, 0));
        assert_eq!(cycles.iter().map(|c| (c.start, c.used)).collect::<Vec<_>>(), [(at(1, 0, 0), 34.0)]);
        // With the hours kept, what came before the renewal is a cycle of its own.
        ledger.days.insert(date(1), Day { used: 24.0, hours: Some([1.0; 24]) });
        let cycles = ledger.cycles(None, at(3, 0, 0));
        assert_eq!(cycles.iter().map(|c| (c.start, c.used)).collect::<Vec<_>>(), [(at(1, 0, 0), 4.25), (at(1, 4, 15), 29.75)]);
    }

    #[test]
    fn a_copy_catches_up_with_the_days_that_changed() {
        let mut h = history(&[(at(1, 10, 0), 100.0, 100.0), (at(1, 12, 0), 90.0, 100.0), (at(3, 10, 0), 80.0, 100.0)]);
        let mut server = Stats::default();
        server.update(&h, ["data"], at(3, 10, 0), None);
        let mut device = Stats::default();
        device.merge(&server.since(date(1)));
        assert_eq!(device.bundles, server.bundles);

        let before = server.clone();
        h.bundles.get_mut("data").unwrap().push(Sample { at: at(4, 10, 0), remaining: 70.0, total: 100.0 });
        server.update(&h, ["data"], at(4, 10, 0), None);
        let changed = Stats::changed_since(&before, &server).unwrap();
        assert_eq!(changed, date(3));
        device.merge(&server.since(changed));
        assert_eq!(device.bundles, server.bundles);
        assert_eq!(Stats::changed_since(&server, &server), None);
    }

    #[test]
    fn consolidated_bundles_add_up_and_copies_fill_each_other_in() {
        let gb = Ledger { days: [(date(1), Day { used: 1.0, hours: Some([0.0; 24]) })].into(), renewals: vec![(0, 140.0)], seen: 5 };
        let mb = Ledger { days: [(date(1), Day { used: 512.0, hours: None })].into(), renewals: Vec::new(), seen: 9 };
        let sum = Stats::sum(&[(&gb, Unit::Gb), (&mb, Unit::Mb)], Unit::Gb);
        let day = sum.days.values().next().unwrap();
        assert_eq!((day.used, day.hours, sum.renewals.as_slice(), sum.seen), (1.5, None, &[(0, 140.0)][..], 9));

        let mut mine = Stats { bundles: [("data".to_string(), gb.clone())].into(), from: None };
        let theirs = Stats { bundles: [("data".to_string(), Ledger { days: [(date(1), Day::default()), (date(2), Day { used: 2.0, hours: None })].into(), renewals: vec![(60, 140.0), (86400, 140.0)], seen: 7 })].into(), from: None };
        mine.fill(&theirs);
        let l = mine.ledger("data").unwrap();
        assert_eq!((l.days[&date(1)].used, l.days[&date(2)].used, l.renewals.len(), l.seen), (1.0, 2.0, 2, 7));
    }
}
