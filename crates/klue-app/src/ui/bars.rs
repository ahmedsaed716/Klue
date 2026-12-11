//! Past usage: a bar for each cycle, month or day, and a grid of a stretch's hours, day by
//! day. Time runs right to left in Arabic.

use chrono::{DateTime, Datelike, Duration, Local, Utc};
use iced::{
    Color, Point, Rectangle, Renderer, Size, Theme,
    border::Radius,
    font::Weight,
    mouse,
    widget::canvas::{self, Event, Frame, Geometry, LineDash, Path, Stroke},
};
use klue_core::{
    Unit,
    stats::Spent,
    store::{Clock, Lang},
};

use super::chart::{LABEL, Scale, mark_color, measure, text, tooltip};
use crate::{
    app::Message,
    assets, i18n,
    theme::{self, Palette},
};

/// Heights, axis labels included.
pub const BARS_HEIGHT: f32 = 180.0;
pub const GRID_HEIGHT: f32 = 238.0;

/// Where the plot starts, under its caption, and how far its bottom is from the labels under
/// it.
const TOP: f32 = 26.0;
const UNDER: f32 = 24.0;
const COLUMN_MAX: f32 = 34.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Span {
    Cycles,
    Months,
    Days,
}

pub struct Bars {
    pub span: Span,
    /// Oldest first.
    pub bars: Vec<Spent>,
    /// The bar picked, drawn in full, the others fainter. Picking another (cycles and months)
    /// sends [`Message::UsagePick`].
    pub picked: Option<usize>,
    /// The last bar is still going.
    pub ongoing: bool,
    pub unit: Unit,
    pub p: Palette,
    pub lang: Lang,
}

/// Whether the pointer was over the canvas, so leaving it redraws once.
#[derive(Default)]
pub struct State {
    over: bool,
}

/// Redraws while the pointer moves over the canvas, and once when it leaves.
fn hover(state: &mut State, event: &Event, bounds: Rectangle, cursor: mouse::Cursor) -> bool {
    match event {
        Event::Mouse(mouse::Event::CursorMoved { .. } | mouse::Event::CursorLeft) => {
            let over = cursor.is_over(bounds);
            let changed = over || state.over;
            state.over = over;
            changed
        }
        _ => false,
    }
}

/// The plot's left and right edges, leaving a gutter for value labels on the start side.
fn edges(width: f32, gutter: f32, rtl: bool) -> (f32, f32) {
    if rtl { (4.0, width - gutter) } else { (gutter, width - 4.0) }
}

/// The `i`th of `n` equal slots between `left` and `right`, oldest at the start side.
fn slot(i: usize, n: usize, (left, right): (f32, f32), rtl: bool) -> (f32, f32) {
    let w = (right - left) / n.max(1) as f32;
    let k = if rtl { n - 1 - i } else { i };
    (left + w * k as f32, left + w * (k + 1) as f32)
}

/// Which of `n` slots `x` is in.
fn slot_at(x: f32, n: usize, (left, right): (f32, f32), rtl: bool) -> Option<usize> {
    if n == 0 || x < left || x >= right {
        return None;
    }
    let k = (((x - left) / (right - left)) * n as f32).floor() as usize;
    let k = k.min(n - 1);
    Some(if rtl { n - 1 - k } else { k })
}

/// "USED PER MONTH · GB" at the top on the start side.
fn caption(frame: &mut Frame, title: &str, unit: Unit, (left, right): (f32, f32), p: Palette, lang: Lang) {
    let content = format!("{} · {}", title, i18n::unit_name(unit, lang));
    let content = if lang == Lang::Ar { content } else { content.to_uppercase() };
    let font = assets::font(lang, Weight::Semibold);
    let w = measure(&content, LABEL, font).width;
    let x = if lang == Lang::Ar { right - w } else { left };
    text(frame, content, Point::new(x, 0.0), LABEL, font, p.mu);
}

/// Labels under slots, skipping some so they don't touch. The latest and those marked
/// (where a month or year starts, so they say which) come first; every so many of the rest
/// fill in where there's room.
fn labels(frame: &mut Frame, labels: &[(String, bool)], edges: (f32, f32), y: f32, p: Palette, lang: Lang, rtl: bool) {
    const GAP: f32 = 12.0;
    let n = labels.len();
    if n == 0 {
        return;
    }
    let font_for = |s: &str| if s.is_ascii() { assets::numbers(Weight::Normal) } else { assets::font(lang, Weight::Normal) };
    let widest = labels.iter().filter(|(_, marked)| !marked).map(|(s, _)| measure(s, LABEL, font_for(s)).width).fold(0.0, f32::max);
    let room = (edges.1 - edges.0) / n as f32;
    let every = ((widest + GAP) / room.max(1.0)).ceil().max(1.0) as usize;
    let first = (0..n).rev().filter(|&i| i == n - 1 || labels[i].1);
    let rest = (0..n).rev().filter(|&i| i != n - 1 && !labels[i].1 && (n - 1 - i).is_multiple_of(every));
    let mut taken: Vec<(f32, f32)> = Vec::new();
    for i in first.chain(rest) {
        let label = &labels[i].0;
        let font = font_for(label);
        let w = measure(label, LABEL, font).width;
        let (l, r) = slot(i, n, edges, rtl);
        let x = ((l + r) / 2.0 - w / 2.0).clamp(0.0, (frame.size().width - w).max(0.0));
        if taken.iter().any(|(a, b)| x < b + GAP && *a < x + w + GAP) {
            continue;
        }
        taken.push((x, x + w));
        text(frame, label.clone(), Point::new(x, y), LABEL, font, p.mu);
    }
}

impl Bars {
    fn scale(&self) -> Scale {
        let most = self.bars.iter().map(|b| b.used.max(if self.span == Span::Cycles { b.total.unwrap_or(0.0) } else { 0.0 })).fold(0.0, f64::max);
        Scale::new(0.0, most, self.unit, 3)
    }

    fn gutter(&self, scale: &Scale) -> f32 {
        let numbers = assets::numbers(Weight::Normal);
        scale.ticks().iter().map(|v| measure(&scale.label(*v), LABEL, numbers).width).fold(0.0, f32::max) + 10.0
    }

    fn edges(&self, width: f32) -> (f32, f32) {
        edges(width, self.gutter(&self.scale()), self.lang == Lang::Ar)
    }

    fn under(&self, bounds: Rectangle, cursor: mouse::Cursor) -> Option<usize> {
        let at = cursor.position_in(bounds)?;
        (at.y >= TOP - 6.0 && at.y <= bounds.height).then_some(())?;
        slot_at(at.x, self.bars.len(), self.edges(bounds.width), self.lang == Lang::Ar)
    }

    /// A bar's label, and whether it says the month or year (where one starts).
    fn label(&self, i: usize) -> (String, bool) {
        let b = &self.bars[i];
        let first = i == 0;
        let local = |b: &Spent| b.start.with_timezone(&Local);
        match self.span {
            // The year where it changes, when the cycles run over more than one.
            Span::Cycles => {
                let years = self.bars.first().map(|b| local(b).year()) != self.bars.last().map(|b| local(b).year());
                let marked = years && (first || local(&self.bars[i - 1]).year() != local(b).year());
                let day = i18n::axis_day(b.start, true, self.lang);
                (if marked { format!("{day} {}", local(b).year()) } else { day }, marked)
            }
            Span::Months => {
                let marked = first || local(b).month() == 1;
                (i18n::month_axis(b.start, marked, self.lang), marked)
            }
            Span::Days => {
                let marked = first || local(b).day() == 1;
                (i18n::axis_day(b.start, marked, self.lang), marked)
            }
        }
    }

    fn paint(&self, frame: &mut Frame, hover: Option<usize>) {
        let p = self.p;
        let rtl = self.lang == Lang::Ar;
        let size = frame.size();
        let n = self.bars.len();
        if n == 0 {
            return;
        }
        let scale = self.scale();
        let edges = self.edges(size.width);
        let (left, right) = edges;
        if right - left < 40.0 {
            return;
        }
        let s = i18n::strings(self.lang);
        let title = match self.span {
            Span::Cycles => s.chart_per_cycle,
            Span::Months => s.chart_per_month,
            Span::Days => s.chart_per_day,
        };
        caption(frame, title, scale.unit, edges, p, self.lang);
        let panel = (TOP, size.height - UNDER);
        let numbers = assets::numbers(Weight::Normal);
        for (i, v) in scale.ticks().iter().enumerate() {
            let y = scale.y(*v, panel);
            frame.fill_rectangle(Point::new(left, y - 0.5), Size::new(right - left, 1.0), if i == 0 { p.dv } else { p.dvs });
            let label = scale.label(*v);
            let w = measure(&label, LABEL, numbers).width;
            let x = if rtl { right + 8.0 } else { left - 8.0 - w };
            text(frame, label, Point::new(x, y - LABEL * 0.62), LABEL, numbers, p.mu);
        }

        if let Some(i) = hover {
            let (l, r) = slot(i, n, edges, rtl);
            frame.fill(&Path::rounded_rectangle(Point::new(l + 1.0, TOP - 6.0), Size::new((r - l - 2.0).max(1.0), panel.1 - TOP + 6.0), Radius::from(5.0)), theme::fade(p.tx, 0.06));
        }

        let mark = mark_color(p);
        let top = Radius { top_left: 4.0, top_right: 4.0, bottom_right: 0.0, bottom_left: 0.0 };
        for (i, b) in self.bars.iter().enumerate() {
            let (l, r) = slot(i, n, edges, rtl);
            let room = r - l;
            let w = (room - (room * 0.32).max(2.0)).clamp(1.5, COLUMN_MAX);
            let x = l + (room - w) / 2.0;
            let picked = self.picked.is_none_or(|k| k == i);
            let color = if picked { mark } else { theme::fade(mark, 0.36) };
            let y = scale.y(b.used, panel);
            if panel.1 - y >= 0.5 {
                let ongoing = self.ongoing && i + 1 == n;
                frame.fill(&Path::rounded_rectangle(Point::new(x, y), Size::new(w, panel.1 - y), top), if ongoing { theme::fade(color, 0.55) } else { color });
            }
            // The package's size, for a cycle.
            if self.span == Span::Cycles
                && let Some(total) = b.total
            {
                let ty = scale.y(total, panel);
                let line = Path::line(Point::new(x - 3.0, ty), Point::new(x + w + 3.0, ty));
                frame.stroke(&line, Stroke { line_dash: LineDash { segments: &[3.0, 2.0], offset: 0 }, ..Stroke::default().with_color(p.mu).with_width(1.5) });
            }
        }

        let names: Vec<(String, bool)> = (0..n).map(|i| self.label(i)).collect();
        labels(frame, &names, edges, size.height - UNDER + 7.0, p, self.lang, rtl);

        if let Some(i) = hover {
            let b = self.bars[i];
            let (l, r) = slot(i, n, edges, rtl);
            let when = match self.span {
                Span::Cycles => i18n::range_label(b.start, b.end, self.lang),
                Span::Months => i18n::month_label(b.start, self.lang),
                Span::Days => i18n::day_label(b.start, self.lang),
            };
            let mut lines = vec![(when, 12.0, Weight::Normal, false), (i18n::used_of(b.used, self.unit, self.lang), 14.0, Weight::ExtraBold, true)];
            if let Some(total) = b.total.filter(|_| self.span == Span::Cycles) {
                lines.push((i18n::share_of(b.used, total, self.unit, self.lang), 12.0, Weight::Normal, false));
            }
            if self.ongoing && i + 1 == n {
                lines.push((s.so_far.to_string(), 12.0, Weight::Normal, false));
            } else if self.span != Span::Days && self.picked != Some(i) {
                lines.push((s.pick_bar.to_string(), 12.0, Weight::Normal, false));
            }
            let y = scale.y(b.used, panel);
            tooltip(frame, Point::new((l + r) / 2.0, y), &lines, p, self.lang);
        }
    }
}

impl canvas::Program<Message> for Bars {
    type State = State;

    fn update(&self, state: &mut State, event: &Event, bounds: Rectangle, cursor: mouse::Cursor) -> Option<canvas::Action<Message>> {
        if let Event::Mouse(mouse::Event::ButtonPressed(mouse::Button::Left)) = event
            && self.span != Span::Days
            && let Some(i) = self.under(bounds, cursor)
        {
            return Some(canvas::Action::publish(Message::UsagePick(Some(self.bars[i].start))).and_capture());
        }
        hover(state, event, bounds, cursor).then(canvas::Action::request_redraw)
    }

    fn draw(&self, _state: &State, renderer: &Renderer, _theme: &Theme, bounds: Rectangle, cursor: mouse::Cursor) -> Vec<Geometry> {
        let mut frame = Frame::new(renderer, bounds.size());
        // A clear shape over the whole canvas makes tiny-skia repaint all of it (see the
        // usage graph).
        frame.fill_rectangle(Point::ORIGIN, bounds.size(), Color::TRANSPARENT);
        self.paint(&mut frame, self.under(bounds, cursor));
        vec![frame.into_geometry()]
    }

    fn mouse_interaction(&self, _state: &State, bounds: Rectangle, cursor: mouse::Cursor) -> mouse::Interaction {
        if self.span != Span::Days && self.under(bounds, cursor).is_some() { mouse::Interaction::Pointer } else { mouse::Interaction::default() }
    }
}

/// Each day's hours as a row of cells, darker the more was used.
pub struct Grid {
    /// Each day, oldest first: its start, and its hours if they're kept.
    pub days: Vec<(DateTime<Utc>, Option<[f64; 24]>)>,
    pub unit: Unit,
    pub p: Palette,
    pub lang: Lang,
    pub clock: Clock,
}

/// Grid rows start under the caption; hours run down.
const CELL_H: f32 = 7.5;
const HOUR_LABELS: [u32; 4] = [0, 6, 12, 18];

impl Grid {
    fn most(&self) -> f64 {
        self.days.iter().filter_map(|(_, h)| h.as_ref()).flatten().copied().fold(0.0, f64::max)
    }

    fn label_font(&self, s: &str) -> iced::Font {
        if s.is_ascii() { assets::numbers(Weight::Normal) } else { assets::font(self.lang, Weight::Normal) }
    }

    fn gutter(&self) -> f32 {
        HOUR_LABELS.iter().map(|h| i18n::hour_name(*h, self.clock, self.lang)).map(|l| measure(&l, LABEL, self.label_font(&l)).width).fold(0.0, f32::max) + 10.0
    }

    fn edges(&self, width: f32) -> (f32, f32) {
        edges(width, self.gutter(), self.lang == Lang::Ar)
    }

    fn under(&self, bounds: Rectangle, cursor: mouse::Cursor) -> Option<(usize, usize)> {
        let at = cursor.position_in(bounds)?;
        let row = ((at.y - TOP) / CELL_H).floor();
        if !(0.0..24.0).contains(&row) {
            return None;
        }
        let day = slot_at(at.x, self.days.len(), self.edges(bounds.width), self.lang == Lang::Ar)?;
        Some((day, row as usize))
    }

    /// Empty cells, and the colour of a full one.
    fn shade(&self, t: f64) -> Color {
        let p = self.p;
        if t <= 0.0 { theme::fade(p.tx, 0.05) } else { theme::mix(theme::fade(mark_color(p), 0.16), mark_color(p), t.powf(0.6) as f32) }
    }

    fn paint(&self, frame: &mut Frame, hover: Option<(usize, usize)>) {
        let p = self.p;
        let rtl = self.lang == Lang::Ar;
        let size = frame.size();
        let n = self.days.len();
        if n == 0 {
            return;
        }
        let edges = self.edges(size.width);
        let (left, right) = edges;
        if right - left < 40.0 {
            return;
        }
        let s = i18n::strings(self.lang);
        caption(frame, s.chart_per_hour, self.unit, edges, p, self.lang);

        // Less ▪▪▪▪▪ More, on the end side; mirrored in Arabic.
        let font = assets::font(self.lang, Weight::Normal);
        let (first, last) = if rtl { (s.more, s.less) } else { (s.less, s.more) };
        let swatches = 5;
        let width = measure(first, LABEL, font).width + 6.0 + swatches as f32 * 12.0 + 4.0 + measure(last, LABEL, font).width;
        let mut x = if rtl { left } else { right - width };
        text(frame, first.to_string(), Point::new(x, 0.0), LABEL, font, p.mu);
        x += measure(first, LABEL, font).width + 6.0;
        for k in 0..swatches {
            let t = k as f64 / (swatches - 1) as f64;
            frame.fill(&Path::rounded_rectangle(Point::new(x, 2.0), Size::new(10.0, 10.0), Radius::from(2.0)), self.shade(if rtl { 1.0 - t } else { t }));
            x += 12.0;
        }
        text(frame, last.to_string(), Point::new(x + 4.0, 0.0), LABEL, font, p.mu);

        // Hours down the start side.
        for h in HOUR_LABELS {
            let label = i18n::hour_name(h, self.clock, self.lang);
            let f = self.label_font(&label);
            let w = measure(&label, LABEL, f).width;
            let y = TOP + CELL_H * h as f32 + CELL_H / 2.0 - LABEL * 0.62;
            let x = if rtl { right + 8.0 } else { left - 8.0 - w };
            text(frame, label, Point::new(x, y), LABEL, f, p.mu);
        }

        let most = self.most();
        for (i, (_, hours)) in self.days.iter().enumerate() {
            let (l, r) = slot(i, n, edges, rtl);
            let w = (r - l - 1.0).max(1.0);
            match hours {
                Some(hours) => {
                    for (h, v) in hours.iter().enumerate() {
                        let t = if most > 0.0 { v / most } else { 0.0 };
                        frame.fill_rectangle(Point::new(l + 0.5, TOP + CELL_H * h as f32 + 0.5), Size::new(w, CELL_H - 1.0), self.shade(t));
                    }
                }
                // Hours no longer kept.
                None => frame.fill_rectangle(Point::new(l + 0.5, TOP), Size::new(w, CELL_H * 24.0), theme::fade(p.tx, 0.025)),
            }
        }

        let names: Vec<(String, bool)> = self
            .days
            .iter()
            .enumerate()
            .map(|(i, (d, _))| {
                let marked = i == 0 || d.with_timezone(&Local).day() == 1;
                (i18n::axis_day(*d, marked, self.lang), marked)
            })
            .collect();
        labels(frame, &names, edges, TOP + CELL_H * 24.0 + 8.0, p, self.lang, rtl);

        if let Some((i, h)) = hover {
            let (start, hours) = self.days[i];
            let (l, r) = slot(i, n, edges, rtl);
            let cell = Path::rectangle(Point::new(l, TOP + CELL_H * h as f32), Size::new(r - l, CELL_H));
            frame.stroke(&cell, Stroke::default().with_color(p.tx).with_width(1.5));
            let at = start + Duration::hours(h as i64);
            let mut lines = vec![(i18n::hour_span(at, at + Duration::hours(1), self.clock, self.lang), 12.0, Weight::Normal, false)];
            match hours {
                Some(hours) => lines.push((i18n::used_of(hours[h], self.unit, self.lang), 14.0, Weight::ExtraBold, true)),
                None => lines.push((s.hours_not_kept.to_string(), 12.0, Weight::Normal, false)),
            }
            tooltip(frame, Point::new((l + r) / 2.0, TOP + CELL_H * h as f32), &lines, p, self.lang);
        }
    }
}

impl canvas::Program<Message> for Grid {
    type State = State;

    fn update(&self, state: &mut State, event: &Event, bounds: Rectangle, cursor: mouse::Cursor) -> Option<canvas::Action<Message>> {
        hover(state, event, bounds, cursor).then(canvas::Action::request_redraw)
    }

    fn draw(&self, _state: &State, renderer: &Renderer, _theme: &Theme, bounds: Rectangle, cursor: mouse::Cursor) -> Vec<Geometry> {
        let mut frame = Frame::new(renderer, bounds.size());
        frame.fill_rectangle(Point::ORIGIN, bounds.size(), Color::TRANSPARENT);
        self.paint(&mut frame, self.under(bounds, cursor));
        vec![frame.into_geometry()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_run_right_to_left_in_arabic_and_find_the_one_under_the_pointer() {
        let edges = (10.0, 110.0);
        assert_eq!(slot(0, 4, edges, false), (10.0, 35.0));
        assert_eq!(slot(0, 4, edges, true), (85.0, 110.0));
        assert_eq!(slot_at(36.0, 4, edges, false), Some(1));
        assert_eq!(slot_at(36.0, 4, edges, true), Some(2));
        assert_eq!(slot_at(5.0, 4, edges, false), None);
        assert_eq!(slot_at(109.9, 4, edges, false), Some(3));
    }
}
