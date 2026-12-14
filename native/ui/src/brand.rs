//! Local artwork only. An icon is a visual hint, never proof of identity.
use rune::{
    el, hex, row,
    tok::{self, Family, Theme},
    El, Pixels, TextStyle,
};
use std::sync::OnceLock;

pub fn theme(dark: bool) -> Theme {
    // web/theme.css and the landing page's paper variant.
    let color = |light, night| hex(if dark { night } else { light }).unwrap();
    let rule = color("#d4ccb4", "#303030");
    Theme {
        bg: color("#f2eddd", "#151515"),
        card: color("#faf7ee", "#1a1a1a"),
        text: color("#1b1f1a", "#f1efeb"),
        text_secondary: color("#575c50", "#aba9a6"),
        card_border: rule,
        separator: rule,
        control_track: color("#b0aa99", "#575c50"),
        control_off: color("#dce6f0", "#1b2a3a"),
        indicator: color("#2f5b86", "#8db2da"),
        edge: color("#c88a12", "#f2c14e"),
        ..tok::theme(dark)
    }
}

pub fn heading(size: f32) -> TextStyle {
    TextStyle::new(size, 600.0).family(Family::Named("Newsreader, Georgia, DejaVu Serif"))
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
