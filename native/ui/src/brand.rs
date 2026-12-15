//! Local artwork and visual primitives. An icon is a visual hint, never proof of identity.
use rune::{
    col, el, hex, oklch, row, text,
    tok::{self, Family, Theme, type_},
    Color, El, Pixels, TextStyle,
};
use std::sync::OnceLock;

pub fn theme(dark: bool) -> Theme {
    // web/theme.css and the landing page's paper variant.
    let color = |light, night| hex(if dark { night } else { light }).unwrap();
    let rule = color("#ded6c0", "#2d2d2d");
    Theme {
        bg: color("#f3eee0", "#141414"),
        card: color("#fbf8f0", "#1c1c1c"),
        text: color("#1b1f1a", "#f2f0ec"),
        text_secondary: color("#5f6458", "#a4a29e"),
        card_border: rule,
        separator: rule,
        control_track: color("#b9b29f", "#4c4c48"),
        control_off: color("#e5edf5", "#202e3e"),
        indicator: color("#2b5a84", "#84aee0"),
        edge: color("#c88a12", "#f2c14e"),
        ..tok::theme(dark)
    }
}

pub fn dark_mode(t: Theme) -> bool {
    t.bg.g <= 0.5
}

pub fn accent_green(t: Theme) -> Color {
    hex(if dark_mode(t) { "#62d17e" } else { "#277647" }).unwrap()
}

pub fn accent_amber(t: Theme) -> Color {
    hex(if dark_mode(t) { "#f2be5c" } else { "#a96b09" }).unwrap()
}

pub fn accent_red(t: Theme) -> Color {
    if dark_mode(t) {
        oklch(0.72, 0.17, 29.0)
    } else {
        oklch(0.50, 0.19, 29.0)
    }
}

pub fn heading(size: f32) -> TextStyle {
    TextStyle::new(size, 600.0).family(Family::Named("Newsreader, Georgia, DejaVu Serif"))
}

/// Elevated rounded surface card for grouping related controls cleanly.
pub fn card(key: &str, t: Theme, content: El) -> El {
    let shadow = if dark_mode(t) {
        oklch(0.0, 0.0, 0.0).alpha(0.32)
    } else {
        oklch(0.25, 0.02, 85.0).alpha(0.07)
    };
    col()
        .key(key.to_owned())
        .shrink_by(0.0)
        .radius(12.0)
        .fill(t.card)
        .border(1.0, t.card_border)
        .shadow(0.0, 2.0, shadow)
        .child(content)
}

/// Compact status pill with an optional leading dot.
pub fn pill(label: &str, fg: Color, bg: Color, dot: Option<Color>) -> El {
    let mut r = row()
        .shrink_by(0.0)
        .center_y()
        .gap(6.0)
        .px(10.0)
        .py(4.0)
        .radius(999.0)
        .fill(bg);
    if let Some(dot_color) = dot {
        r = r.child(el().size(7.0, 7.0).radius(4.0).shrink_by(0.0).fill(dot_color));
    }
    r.child(text(label.to_owned()).font(type_::LABEL).color(fg))
}

fn decode(bytes: &[u8]) -> Option<Pixels> {
    let (w, h, data) = rune::image::png_rgba_bytes(bytes)?;
    Some(Pixels::from_rgba(w, h, data))
}

macro_rules! icons {
    ($($name:literal),* $(,)?) => {
        fn bundled(key: &str) -> Option<Pixels> {
            match key {
                $($name => {
                    static IMAGE: OnceLock<Pixels> = OnceLock::new();
                    Some(IMAGE.get_or_init(|| decode(include_bytes!(concat!("../icons/", $name, ".png"))).unwrap()).clone())
                },)*
                _ => None,
            }
        }
    }
}
icons!(
    "ui-globe",
    "ui-wrench",
    "ui-settings",
    "ui-monitor",
    "ui-folder",
    "ui-terminal",
    "ui-plus",
    "ui-inbox",
    "antigravity",
    "arc",
    "atlassian",
    "brave",
    "chrome",
    "chromium",
    "claude",
    "claudecode",
    "cloudflare",
    "codex",
    "context7",
    "cursor",
    "dia",
    "docker",
    "edge",
    "figma",
    "firefox",
    "gemini",
    "github",
    "gitlab",
    "googlecalendar",
    "grok",
    "grokbot",
    "helium",
    "hermesagent",
    "hither",
    "instinct",
    "librewolf",
    "linear",
    "notion",
    "openai",
    "openclaw",
    "opera",
    "playwright",
    "poke",
    "postgres",
    "safari",
    "sentry",
    "slack",
    "stripe",
    "supabase",
    "vercel",
    "vivaldi",
    "vscode",
    "zen"
);

pub fn with_icon(t: Theme, line: El, key: &str, png: &[u8], size: f32) -> El {
    let Some(pixels) = (if png.is_empty() {
        bundled(key)
    } else {
        decode(png).or_else(|| bundled(key))
    }) else {
        return line;
    };
    let image = el().size(size, size).radius(4.0).pixels(&pixels);
    if key.starts_with("ui-") {
        return line.child(image.pixels_tint(t.indicator).shrink_by(0.0));
    }
    if key == "hither" {
        return line.child(image);
    }
    // Keep brand colours. Monochrome artwork follows the window ink.
    let image =
        if png.is_empty() && matches!(key, "github" | "codex" | "openai" | "grok" | "claudecode") {
            image.pixels_tint(t.text)
        } else {
            image
        };
    line.child(
        row()
            .size(size + 8.0, size + 8.0)
            .center()
            .shrink_by(0.0)
            .child(image),
    )
}
