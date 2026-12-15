//! Hither's local window, tray and desktop Stop control.
//!
//! The helper starts this process with pipes and owns every decision. Stdin carries newline JSON
//! from the helper (`view`, `open`, `quit`); stdout carries the person's intentions (`ready`,
//! `intent`, `indicator`, `tray`). Holding no permissions, secrets or network access, the UI only
//! shows what it is told and reports what was pressed. The inherited pipes are its authentication:
//! no other process can write to them.

#![forbid(unsafe_code)]

mod approval;
mod brand;
mod home;
use home::{view, Home};
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};

use rune::tok::{radius, space, type_};
use rune::{
    row, text, App, AppHandle, Availability, Cx, El, Key, KeyEvent, OverlayHandle, Tray, TrayEvent,
    TrayIcon, TrayItem, TraySpec, Tx,
};
use serde::Deserialize;
use serde_json::json;

const PROTOCOL: u32 = 1;
/// The overlay's Stop button keeps this width however long the agent's name is.
const STOP_WIDTH: f32 = 64.0;
/// Names longer than this many characters end in "…" before layout truncates them further.
const NAME_CHARS: usize = 40;

/// One line of display text: control and bidirectional formatting characters removed, whitespace
/// collapsed and long names shortened. The helper sanitizes too; this keeps the overlay safe alone.
fn display_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| {
            !c.is_control()
                && !matches!(
                    *c,
                    '\u{200B}'..='\u{200F}'
                        | '\u{202A}'..='\u{202E}'
                        | '\u{2066}'..='\u{2069}'
                        | '\u{FEFF}'
                )
        })
        .collect();
    let words: Vec<&str> = cleaned.split_whitespace().collect();
    let joined = if words.is_empty() {
        "An agent".to_owned()
    } else {
        words.join(" ")
    };
    if joined.chars().count() <= NAME_CHARS {
        return joined;
    }
    let mut short: String = joined.chars().take(NAME_CHARS - 1).collect();
    short.push('…');
    short
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
struct Notice {
    tone: String,
    text: String,
}

/// Everything the window and tray show. The helper builds it; nothing here is a decision.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
struct View {
    machine: String,
    version: Option<String>,
    status: String,
    online: bool,
    checking_agents: bool,
    agents_failed: bool,
    /// The agent holding the desktop, which puts Stop first.
    controller: Option<String>,
    desktop_paused: bool,
    pending: Vec<String>,
    notice: Option<Notice>,
    attention: Vec<Item>,
    agents: Vec<Item>,
    commands: Vec<Item>,
    browser: Option<Item>,
    /// MCP servers found on this machine, each with its switch.
    mcp: Vec<Item>,
    settings: Vec<Action>,
}

/// A row with a title, optional detail and its own actions.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
struct Item {
    id: String,
    title: String,
    detail: String,
    summary: String,
    actions: Vec<Action>,
    diagnostic: bool,
    icon: String,
    png: Vec<u8>,
    source: String,
    #[serde(rename = "sourceIcon")]
    source_icon: String,
    #[serde(rename = "toolIds")]
    tool_ids: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
struct Action {
    checked: Option<bool>,
    id: String,
    label: String,
    detail: String,
    icon: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Incoming {
    View { view: View },
    Open,
    Quit,
}

/// The overlay's state: who controls the desktop, if anyone.
#[derive(Default)]
struct Indicator {
    controller: Option<String>,
}

/// One line to the helper. Stdout's own lock keeps lines whole across threads.
fn send(message: serde_json::Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{message}");
    let _ = out.flush();
}

fn intent(name: &str, target: Option<&str>) {
    match target {
        Some(target) => send(json!({ "type": "intent", "intent": name, "target": target })),
        None => send(json!({ "type": "intent", "intent": name })),
    }
}

fn indicator(s: &Indicator, cx: &mut Cx<Indicator>) -> El {
    let t = brand::theme(cx.system_dark());
    let agent = display_name(s.controller.as_deref().unwrap_or(""));
    row()
        .key("indicator")
        .w_full()
        .h_full()
        .px(space::S3)
        .gap(space::S3)
        .center()
        .radius(22.0)
        .fill(t.card)
        .border(1.0, t.card_border)
        // The label gives up width, never the Stop button: a long agent name truncates.
        .child(
            text(format!("Screen control · {agent}"))
                .key("indicator-text")
                .font(type_::LABEL)
                .color(t.text)
                .truncate()
                .shrink(),
        )
        .child(
            row()
                .key("indicator-stop")
                .role("button")
                .label("Stop")
                .w(STOP_WIDTH)
                .min_w(STOP_WIDTH)
                .shrink_by(0.0)
                .h(28.0)
                .center()
                .radius(radius::MD)
                .fill(rune::oklch(0.6, 0.2, 25.0))
                .on_press(|_: &mut Indicator| intent("stop", None))
                .child(
                    text("Stop")
                        .font(type_::LABEL)
                        .color(rune::oklch(0.98, 0.0, 0.0)),
                ),
        )
}

fn on_indicator(_: &mut Indicator, availability: Availability, _: &mut Tx) {
    send(json!({ "type": "indicator", "visible": availability == Availability::Available }));
}

fn on_key(_: &mut Home, ev: &KeyEvent, tx: &mut Tx) -> bool {
    match ev.key {
        Key::Command('w') => tx.close_window(),
        _ => return false,
    }
    true
}

fn tray_menu(v: &View) -> Vec<TrayItem> {
    let mut items = Vec::new();
    if let Some(agent) = &v.controller {
        items.push(TrayItem::action(
            "stop",
            format!("Stop {}", display_name(agent)),
        ));
        items.push(TrayItem::Separator);
    } else if v.desktop_paused {
        items.push(TrayItem::action("resume", "Resume screen control"));
        items.push(TrayItem::Separator);
    }
    items.push(TrayItem::action(
        "status",
        if v.status.is_empty() {
            "Hither".to_owned()
        } else {
            v.status.clone()
        },
    ));
    items.push(TrayItem::action("open", "Open Hither"));
    if let Some(browser) = &v.browser {
        items.push(TrayItem::action("open-browser", "Open AI browser"));
        // The person holds the agent browser: handing it back is one click away.
        if browser.actions.iter().any(|a| a.id == "browser:return") {
            items.push(TrayItem::action("return-browser", "Hand browser back to AI"));
        }
    }
    items.push(TrayItem::Separator);
    items.push(TrayItem::action("quit", "Quit Hither"));
    items
}

/// Use the menu bar tint when idle. Keep the same silhouette when control starts.
fn tray_icon(active: bool) -> TrayIcon {
    static ICONS: [std::sync::OnceLock<TrayIcon>; 2] = [const { std::sync::OnceLock::new() }; 2];
    ICONS[active as usize]
        .get_or_init(|| {
            let (w, h, mut pixels) =
                rune::image::png_rgba_bytes(include_bytes!("../icons/tray.png")).unwrap();
            for pixel in pixels.chunks_exact_mut(4) {
                pixel[..3].copy_from_slice(if active {
                    &[235, 87, 68]
                } else {
                    &[240, 240, 240]
                });
            }
            TrayIcon::rgba(w, h, pixels)
                .point_size(22.0, 22.0)
                .template(!active)
        })
        .clone()
}

fn apply(
    view: View,
    home: &AppHandle<Home>,
    overlay: &OverlayHandle<Indicator>,
    tray: &Arc<Mutex<Option<Tray>>>,
) {
    let controller = view.controller.clone();
    if let Ok(guard) = tray.lock()
        && let Some(tray) = guard.as_ref()
    {
        tray.set_menu(tray_menu(&view));
        tray.set_tooltip(match &controller {
            Some(agent) => format!(
                "Hither · {} is controlling your screen",
                display_name(agent)
            ),
            None => format!("Hither · {}", view.status),
        });
        let _ = tray.set_icon(tray_icon(controller.is_some()));
    }
    let shown = controller.is_some();
    overlay.update(move |s, _| s.controller = controller);
    if shown {
        overlay.show();
    } else {
        overlay.hide();
    }
    home.update(move |s, _| s.update(view));
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--version") {
        println!("hither-ui protocol {PROTOCOL}");
        return;
    }
    if args.iter().any(|a| a == "--approve") {
        approval::run();
        return;
    }
    let mut app = App::new(rune::AppSpec::<Home> {
        on_key: Some(on_key),
        min_size: Some((440.0, 420.0)),
        ..rune::AppSpec::new("Hither", (820.0, 680.0), Home::default, view)
    })
    .keep_running()
    .release_gpu_when_closed()
    .on_close(|_, _| send(json!({ "type": "closed" })));
    if !args.iter().any(|a| a == "--open") {
        app = app.windowless();
    }
    if cfg!(target_os = "macos") {
        app = app.accessory();
    }
    let overlay = app.overlay(
        rune::OverlaySpec::new("hither-indicator", (360.0, 44.0), indicator)
            .margin(16.0)
            .interactive(true)
            .on_availability(on_indicator),
        Indicator::default(),
    );
    let tray: Arc<Mutex<Option<Tray>>> = Arc::new(Mutex::new(None));
    let home = app.handle();
    let tray_home = app.handle();
    match Tray::new(
        TraySpec::new("computer.hither.ui", "Hither", tray_icon(false))
            .tooltip("Hither")
            .menu(tray_menu(&View::default())),
        move |event| match event {
            TrayEvent::Activate { token } => match token {
                Some(token) => tray_home.activate(token),
                None => tray_home.open(),
            },
            TrayEvent::Menu(id) => match id.as_str() {
                "open" | "status" => tray_home.open(),
                "stop" | "resume" | "open-browser" | "quit" => intent(&id, None),
                "return-browser" => intent("action", Some("browser:return")),
                _ => {}
            },
            TrayEvent::HostChanged(shown) => send(json!({ "type": "tray", "shown": shown })),
            _ => {}
        },
    ) {
        Ok(created) => {
            // Linux reports a tray host later, through HostChanged.
            if let Some(shown) = created.host_shown() {
                send(json!({ "type": "tray", "shown": shown }));
            }
            *tray.lock().unwrap_or_else(|e| e.into_inner()) = Some(created);
        }
        Err(err) => {
            eprintln!("hither-ui: tray unavailable: {err}");
            send(json!({ "type": "tray", "shown": false }));
        }
    }
    let reader_tray = tray.clone();
    let reader_overlay = overlay.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            match serde_json::from_str::<Incoming>(&line) {
                Ok(Incoming::View { view }) => apply(view, &home, &reader_overlay, &reader_tray),
                Ok(Incoming::Open) => home.open(),
                Ok(Incoming::Quit) => home.quit(),
                Err(err) => eprintln!("hither-ui: ignored message: {err}"),
            }
        }
        // The helper closed the pipe or exited: nothing remains to control.
        home.quit();
    });
    send(json!({ "type": "ready", "protocol": PROTOCOL }));
    app.run();
    drop(tray.lock().unwrap_or_else(|e| e.into_inner()).take());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_agent_browser_offers_return_in_the_tray() {
        let ids = |v: &View| -> Vec<String> {
            tray_menu(v)
                .into_iter()
                .filter_map(|item| match item {
                    TrayItem::Action { id, .. } => Some(id),
                    _ => None,
                })
                .collect()
        };
        let mut view = View {
            browser: Some(Item {
                id: "browser".into(),
                ..Item::default()
            }),
            ..View::default()
        };
        assert!(ids(&view).contains(&"open-browser".to_owned()));
        assert!(!ids(&view).contains(&"return-browser".to_owned()));
        view.browser.as_mut().unwrap().actions.push(Action {
            id: "browser:return".into(),
            label: "Hand back to AI".into(),
            ..Action::default()
        });
        assert!(ids(&view).contains(&"return-browser".to_owned()));
    }

    #[test]
    fn display_names_are_one_short_visible_line() {
        assert_eq!(display_name("Claude"), "Claude");
        assert_eq!(display_name(""), "An agent");
        assert_eq!(
            display_name("Evil\u{202E}txt.exe\nnext"),
            "Eviltxt.exe next"
        );
        let long = "the Corporate Network and Customer Support Team assistant";
        let shown = display_name(long);
        assert_eq!(shown.chars().count(), NAME_CHARS);
        assert!(shown.ends_with('…'));
    }

    #[test]
    fn transient_disconnect_preserves_open_agent_page() {
        let mut h = Home::default();
        let online_view = View {
            online: true,
            agents: vec![Item {
                id: "agent-a".into(),
                title: "Claude".into(),
                ..Item::default()
            }],
            ..View::default()
        };
        h.update(online_view);
        h.open_agent("agent-a");
        assert!(h.is_viewing_agent("agent-a"));

        // Brief offline blip with empty agents must not evict the page.
        h.update(View {
            online: false,
            agents: vec![],
            ..View::default()
        });
        assert!(h.is_viewing_agent("agent-a"));

        // Confirmed online refresh without the agent returns to Overview.
        h.update(View {
            online: true,
            checking_agents: false,
            agents_failed: false,
            agents: vec![],
            ..View::default()
        });
        assert!(!h.is_viewing_agent("agent-a"));
    }
}
