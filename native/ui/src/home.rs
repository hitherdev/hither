use super::brand::{heading, theme, with_icon};
use super::{intent, Action, Item, View};
use rune::tok::{type_, Theme};
use rune::{col, el, oklch, row, text, Cx, El, ScrollSpec, Tx};

#[derive(Default)]
pub(super) struct Home {
    pub(super) view: View,
    page: Page,
    /// Actions pressed here that the helper has not answered yet.
    busy: Vec<Busy>,
    /// The removal the person is asked to confirm.
    confirming: Option<String>,
    /// How the last action went.
    notice: Option<String>,
}
struct Busy {
    id: String,
    /// Where a pressed switch was moved to.
    to: Option<bool>,
}
#[derive(Default, Clone, PartialEq)]
enum Page {
    #[default]
    Overview,
    Setup,
    Settings,
    Tools,
    Attention,
    Commands,
    Browser,
    Access(String),
}

impl Home {
    pub(super) fn update(&mut self, view: View) {
        let gone = match &self.page {
            Page::Access(id) => !view.agents.iter().any(|a| &a.id == id),
            Page::Browser => view.browser.is_none(),
            Page::Tools => view.mcp.is_empty(),
            Page::Setup => !view.agents_failed && !view.agents.is_empty(),
            Page::Attention => view.attention.is_empty(),
            _ => false,
        };
        if gone {
            self.page = Page::Overview;
        }
        self.view = view;
    }

    /// Asks the helper to act, and shows the action as working until it answers.
    fn act(&mut self, id: &str, to: Option<bool>) {
        if self.working(id) {
            return;
        }
        self.busy.push(Busy {
            id: id.to_owned(),
            to,
        });
        self.confirming = None;
        self.notice = None;
        intent("action", Some(id));
    }

    pub(super) fn done(&mut self, id: &str, notice: Option<String>) {
        self.busy.retain(|b| b.id != id);
        if notice.is_some() {
            self.notice = notice;
        }
    }

    fn go(&mut self, page: Page) {
        self.page = page;
        self.confirming = None;
        self.notice = None;
    }

    fn working(&self, id: &str) -> bool {
        self.busy.iter().any(|b| b.id == id)
    }
}

fn working_label(id: &str) -> &'static str {
    match id.split(':').next().unwrap_or_default() {
        "update-check" => "Checking…",
        "update-restart" => "Restarting…",
        "remove" => "Removing…",
        _ => "Working…",
    }
}
pub(super) fn button<S: 'static>(
    key: impl Into<String>,
    label: &str,
    primary: bool,
    t: Theme,
    f: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    row()
        .key(key.into())
        .role("button")
        .label(label)
        .focusable(true)
        .h(33.0)
        .shrink_by(0.0)
        .px(11.0)
        .center()
        .radius(8.0)
        .fill(if primary { t.indicator } else { t.card })
        .border(1.0, t.card_border)
        .hover(if primary {
            t.indicator.alpha(0.86)
        } else {
            t.control_off
        })
        .press(t.press)
        .on_press(f)
        .child(
            text(label.to_owned())
                .font(type_::LABEL)
                .color(if primary { t.bg } else { t.text })
                .truncate()
                .shrink(),
        )
}

pub(super) fn scroll(key: &str) -> El {
    col()
        .key(key.to_owned())
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .px(22.0)
        .pt(6.0)
        .pb(24.0)
        .gap(18.0)
}

fn section(key: &str, title: &str, content: El, t: Theme) -> El {
    col()
        .key(key.to_owned())
        .gap(8.0)
        .shrink_by(0.0)
        .child(
            row().center_y().child(
                text(title.to_owned())
                    .font(type_::TITLE)
                    .color(t.text)
                    .wrap_anywhere()
                    .w_full(),
            ),
        )
        .child(content)
}

fn action(s: &Home, a: &Action, t: Theme) -> El {
    let id = a.id.clone();
    let label = match id.as_str() {
        _ if s.working(&id) => working_label(&id),
        "browser:open" => "Open browser",
        _ => a.label.as_str(),
    };
    button(
        id.clone(),
        label,
        matches!(
            id.as_str(),
            "browser:takeover" | "browser:return" | "setup" | "reconnect"
        ),
        t,
        move |s: &mut Home, _: &mut Tx| s.act(&id, None),
    )
}

fn switch(s: &Home, a: &Action, label: &str, on: bool, t: Theme) -> El {
    let id = a.id.clone();
    // Move at once; the helper's answer confirms it or moves it back.
    let on = s
        .busy
        .iter()
        .find(|b| b.id == id)
        .and_then(|b| b.to)
        .unwrap_or(on);
    el().key(id.clone())
        .role("switch")
        .checked(on)
        .focusable(true)
        .label(label.to_string())
        .size(36.0, 21.0)
        .shrink_by(0.0)
        .radius(11.0)
        .fill(if on { t.indicator } else { t.control_track })
        .on_press(move |s: &mut Home, _: &mut Tx| s.act(&id, Some(!on)))
        .child(
            el().size(17.0, 17.0)
                .absolute(if on { 17.0 } else { 2.0 }, 2.0)
                .radius(9.0)
                .fill(t.knob)
                .shadow(0.0, 1.0, t.knob_shadow),
        )
}

fn rule(t: Theme) -> El {
    el().h(1.0).shrink_by(0.0).fill(t.separator)
}

fn action_list<'a>(s: &Home, actions: impl IntoIterator<Item = &'a Action>, t: Theme) -> El {
    let mut list = col().key("actions").shrink_by(0.0);
    for (i, a) in actions.into_iter().enumerate() {
        if i > 0 {
            list = list.child(rule(t));
        }
        let id = a.id.clone();
        if s.confirming.as_deref() == Some(&id) {
            list = list.child(confirm_removal(s, id, t));
            continue;
        }
        let asks = id.starts_with("remove:");
        let remove = asks || id == "browser:remove";
        let mut line = with_icon(
            t,
            row()
                .key(format!("row-{id}"))
                .px(5.0)
                .py(12.0)
                .center_y()
                .gap(10.0),
            &a.icon,
            &[],
            18.0,
        )
        .child(
            text(a.label.clone())
                .font(type_::BODY)
                .color(if remove {
                    if t.bg.g > 0.5 {
                        oklch(0.50, 0.18, 29.0)
                    } else {
                        oklch(0.73, 0.16, 29.0)
                    }
                } else {
                    t.text
                })
                .wrap_anywhere()
                .grow(1.0)
                .shrink(),
        );
        if let Some(checked) = a.checked {
            line = line.child(switch(s, a, &a.label, checked, t));
        } else {
            if s.working(&id) {
                line = line.child(
                    text(working_label(&id))
                        .font(type_::LABEL)
                        .color(t.text_secondary),
                );
            } else if !remove {
                line = line.child(text("›").color(t.text_secondary));
            }
            line = line
                .role("button")
                .label(a.label.clone())
                .focusable(true)
                .hover(t.control_off)
                .press(t.press)
                .on_press(move |s: &mut Home, _: &mut Tx| {
                    if asks && !s.working(&id) {
                        s.confirming = Some(id.clone());
                        s.notice = None;
                    } else {
                        s.act(&id, None);
                    }
                });
        }
        list = list.child(line);
    }
    list
}

fn confirm_removal(s: &Home, id: String, t: Theme) -> El {
    let grant = id.trim_start_matches("remove:");
    let name = s
        .view
        .agents
        .iter()
        .find(|a| a.id == grant)
        .map_or("this app", |a| a.title.as_str());
    let question = format!("Remove {name}? It loses access to this machine now.");
    col()
        .key(format!("confirm-{id}"))
        .shrink_by(0.0)
        .px(5.0)
        .py(12.0)
        .gap(10.0)
        .child(
            text(question)
                .font(type_::BODY)
                .color(t.text)
                .wrap_anywhere()
                .w_full(),
        )
        .child(
            row()
                .gap(7.0)
                .child(button(
                    "keep",
                    "Keep",
                    false,
                    t,
                    |s: &mut Home, _: &mut Tx| s.confirming = None,
                ))
                .child(
                    button(
                        "remove",
                        "Remove",
                        true,
                        Theme {
                            bg: oklch(1.0, 0.0, 0.0),
                            ..t
                        },
                        move |s: &mut Home, _: &mut Tx| s.act(&id, None),
                    )
                    .fill(oklch(0.56, 0.21, 29.0))
                    .hover(oklch(0.50, 0.20, 29.0)),
                ),
        )
}

fn label(item: &Item, t: Theme) -> El {
    let mut label = col().grow(1.0).shrink().gap(4.0).child(
        text(item.title.clone())
            .font(type_::TITLE)
            .color(t.text)
            .wrap_anywhere()
            .w_full(),
    );
    if !item.detail.is_empty() {
        label = label.child(
            text(item.detail.clone())
                .font(type_::LABEL)
                .color(t.text_secondary)
                .wrap_anywhere()
                .w_full(),
        );
    }
    label
}

fn items(s: &Home, title: &str, empty: &str, items: &[Item], t: Theme) -> El {
    let mut page = scroll("items")
        .pt(22.0)
        .child(text(title.to_owned()).font(heading(22.0)).color(t.text));
    if items.is_empty() {
        page = page.child(
            text(empty.to_owned())
                .font(type_::BODY)
                .color(t.text_secondary),
        );
    }
    for item in items {
        let mut actions = row().flex_wrap().gap(7.0);
        for a in &item.actions {
            actions = actions.child(action(s, a, t));
        }
        page = page
            .child(
                col()
                    .key(item.id.clone())
                    .gap(10.0)
                    .shrink_by(0.0)
                    .child(label(item, t))
                    .child(actions),
            )
            .child(rule(t));
    }
    page
}

fn setup(s: &Home, t: Theme) -> El {
    let v = &s.view;
    let mut page = scroll("setup").pt(24.0);
    if v.agents_failed {
        return page
            .child(text("Couldn’t refresh access").color(t.text))
            .child(button(
                "retry",
                "Try again",
                false,
                t,
                |s: &mut Home, _: &mut Tx| s.act("refresh", None),
            ));
    }
    if v.checking_agents || !v.online {
        return page.child(
            text("Waiting for a connection…")
                .font(type_::BODY)
                .color(t.text_secondary),
        );
    }
    let mut actions = row().gap(8.0).flex_wrap();
    for a in v
        .settings
        .iter()
        .filter(|a| matches!(a.id.as_str(), "setup" | "connect"))
    {
        actions = actions.child(action(s, a, t));
    }
    page = page
        .child(text("Connect an AI app").font(heading(22.0)).color(t.text))
        .child(
            text("No AI apps have access to this machine.")
                .font(type_::BODY)
                .color(t.text_secondary)
                .wrap()
                .w_full(),
        )
        .child(actions);
    page
}

fn quick(a: &Action) -> bool {
    matches!(
        a.id.as_str(),
        "browser:open" | "browser:takeover" | "browser:return"
    )
}
fn browser(s: &Home, item: &Item, desktop_active: bool, t: Theme) -> El {
    let mut controls = row().key("controls").gap(7.0).flex_wrap();
    for a in item.actions.iter().filter(|a| quick(a)) {
        controls = controls.child(action(s, a, t));
    }
    let mut page = scroll("browser")
        .pt(22.0)
        .child(
            text("Browser for AI apps")
                .font(heading(22.0))
                .color(t.text),
        )
        .child(with_icon(t, row().center_y().gap(9.0), &item.icon, &[], 23.0).child(label(item, t)))
        .child(controls);
    if desktop_active && item.actions.iter().any(|a| a.id == "browser:return") {
        page = page.child(
            text("Screen control is still active. Use Stop above to end it.")
                .font(type_::BODY)
                .color(t.text)
                .wrap()
                .w_full(),
        );
    }
    page = page.child(rule(t)).child(section(
        "sign-ins",
        "Sign-ins",
        col()
            .gap(8.0)
            .child(
                text("AI apps with browser access can use these accounts.")
                    .font(type_::BODY)
                    .color(t.text_secondary)
                    .wrap()
                    .w_full(),
            )
            .child(action_list(
                s,
                item.actions
                    .iter()
                    .filter(|a| !quick(a) && !a.id.starts_with("browser:copy:")),
                t,
            )),
        t,
    ));
    let copies = item
        .actions
        .iter()
        .filter(|a| a.id.starts_with("browser:copy:"))
        .collect::<Vec<_>>();
    if !copies.is_empty() {
        page = page.child(section(
            "profiles",
            "Copy sign-ins, history and bookmarks from",
            action_list(s, copies, t),
            t,
        ));
    }
    page
}

fn servers(s: &Home, t: Theme) -> El {
    let v = &s.view;
    let mut page = scroll("tools")
        .pt(22.0)
        .child(text("Tools").font(heading(22.0)).color(t.text))
        .child(
            text("Changes apply to all AI apps with tool access.")
                .font(type_::BODY)
                .color(t.text_secondary)
                .wrap()
                .w_full(),
        );
    for (diagnostic, title) in [(true, "Needs attention"), (false, "Found in your apps")] {
        let mut list = col();
        let mut count = 0;
        for item in v.mcp.iter().filter(|i| i.diagnostic == diagnostic) {
            if count > 0 {
                list = list.child(rule(t));
            }
            count += 1;
            let source = with_icon(t, row().center_y().gap(4.0), &item.source_icon, &[], 14.0)
                .child(
                    text(format!("From {}", item.source))
                        .font(type_::LABEL)
                        .color(t.text_secondary)
                        .wrap_anywhere()
                        .shrink(),
                );
            let mut line = with_icon(
                t,
                row().key(item.id.clone()).center_y().py(11.0).gap(9.0),
                &item.icon,
                &item.png,
                21.0,
            )
            .child(label(item, t).child(source));
            let mut actions = row().flex_wrap().gap(7.0);
            for a in &item.actions {
                if diagnostic || a.id.starts_with("mcp:forget:") {
                    actions = actions.child(action(s, a, t));
                } else {
                    line = line.child(switch(s, a, &item.title, a.id.starts_with("mcp:off:"), t));
                }
            }
            list = list.child(line).child(actions);
        }
        if count > 0 {
            page = page.child(section(title, title, list, t));
        }
    }
    page
}

fn nav_entry(page: Page, active: &Page, name: &str, icon: &str, note: &str, t: Theme) -> El {
    let selected = &page == active;
    let mut caption = col().grow(1.0).shrink().gap(3.0).child(
        text(name.to_owned())
            .font(type_::TITLE)
            .color(t.text)
            .truncate()
            .w_full(),
    );
    if !note.is_empty() {
        caption = caption.child(
            text(note.to_owned())
                .font(type_::LABEL)
                .color(t.text_secondary)
                .truncate()
                .w_full(),
        );
    }
    let mut line = row()
        .key(match &page {
            Page::Access(id) => id.clone(),
            _ => name.to_owned(),
        })
        .role("button")
        .focusable(true)
        .label(name.to_owned())
        .center_y()
        .gap(9.0)
        .px(10.0)
        .py(10.0)
        .radius(8.0)
        .shrink_by(0.0)
        .hover(t.control_off)
        .press(t.press)
        .on_press(move |s: &mut Home, _: &mut Tx| s.go(page.clone()));
    if selected {
        line = line.fill(t.indicator.alpha(0.2));
    }
    with_icon(t, line, icon, &[], 19.0).child(caption)
}

fn nav(v: &View, active: &Page, t: Theme) -> El {
    let group = |title: &str| {
        text(title.to_owned())
            .font(type_::LABEL)
            .color(t.text_secondary)
            .px(10.0)
            .pt(13.0)
            .pb(5.0)
    };
    let mut side = scroll("nav").px(10.0).gap(3.0);
    if !v.attention.is_empty() {
        side = side.child(nav_entry(
            Page::Attention,
            active,
            "Needs attention",
            "ui-inbox",
            "",
            t,
        ));
    }
    if v.online {
        side = side.child(group("AI apps with access"));
        for item in &v.agents {
            side = side.child(nav_entry(
                Page::Access(item.id.clone()),
                active,
                &item.title,
                &item.icon,
                "",
                t,
            ));
        }
        if v.agents.is_empty() || v.agents_failed {
            side = side.child(nav_entry(
                Page::Setup,
                active,
                if v.agents_failed {
                    "Check access"
                } else {
                    "Connect an app"
                },
                "ui-plus",
                "",
                t,
            ));
        } else {
            side = side.child(
                with_icon(
                    t,
                    row()
                        .key("add")
                        .label("Enter setup code")
                        .role("button")
                        .focusable(true)
                        .hover(t.control_off)
                        .radius(8.0)
                        .px(10.0)
                        .py(9.0)
                        .on_press(|s: &mut Home, _: &mut Tx| s.act("setup", None))
                        .center_y()
                        .gap(9.0),
                    "ui-plus",
                    &[],
                    19.0,
                )
                .child(
                    text("Enter setup code")
                        .font(type_::BODY)
                        .color(t.indicator),
                ),
            );
        }
    }
    side = side.child(group("This machine"));
    // Always listed, so a command starting or ending moves nothing else.
    side = side.child(nav_entry(
        Page::Commands,
        active,
        "Commands",
        "ui-terminal",
        &match v.commands.len() {
            0 => "None running".to_owned(),
            n => format!("{n} running"),
        },
        t,
    ));
    if let Some(item) = &v.browser {
        side = side.child(nav_entry(
            Page::Browser,
            active,
            "Browser",
            "ui-globe",
            item.detail.split(" · ").next().unwrap_or_default(),
            t,
        ));
    }
    if !v.mcp.is_empty() {
        let issues = v.mcp.iter().filter(|i| i.diagnostic).count();
        let note = match issues {
            0 => String::new(),
            1 => "1 needs attention".into(),
            _ => format!("{issues} need attention"),
        };
        side = side.child(nav_entry(
            Page::Tools,
            active,
            "Tools",
            "ui-wrench",
            &note,
            t,
        ));
    }
    side.child(nav_entry(
        Page::Settings,
        active,
        "Settings",
        "ui-settings",
        "",
        t,
    ))
}

fn details(s: &Home, page: &Page, t: Theme) -> El {
    let v = &s.view;
    match page {
        Page::Settings => scroll("preferences")
            .pt(22.0)
            .child(text("Settings").font(heading(22.0)).color(t.text))
            .child(section(
                "settings-list",
                &format!("Machine · {}", v.machine),
                action_list(s, &v.settings, t),
                t,
            ))
            .child(row().child(button(
                "quit",
                "Quit Hither",
                false,
                t,
                |_: &mut Home, _: &mut Tx| intent("quit", None),
            ))),
        Page::Attention => items(s, "Needs attention", "", &v.attention, t),
        Page::Commands => items(s, "Commands", "Nothing is running.", &v.commands, t),
        Page::Tools => servers(s, t),
        Page::Browser => v.browser.as_ref().map_or_else(
            || setup(s, t),
            |item| browser(s, item, v.controller.is_some(), t),
        ),
        Page::Access(id) => {
            let Some(item) = v.agents.iter().find(|a| &a.id == id) else {
                return setup(s, t);
            };
            let mut page = scroll(&format!("access-{id}")).pt(22.0).child(
                with_icon(t, row().center_y().gap(10.0), &item.icon, &[], 29.0).child(
                    text(item.title.clone())
                        .font(heading(22.0))
                        .color(t.text)
                        .wrap_anywhere()
                        .grow(1.0)
                        .shrink(),
                ),
            );
            if !item.detail.is_empty() {
                page = page.child(
                    text(item.detail.clone())
                        .font(type_::BODY)
                        .color(t.text_secondary)
                        .wrap_anywhere()
                        .w_full(),
                );
            }
            page = page.child(section(
                "permission-list",
                "Access on this machine",
                action_list(s, &item.actions, t),
                t,
            ));
            if item
                .actions
                .iter()
                .any(|a| a.id.starts_with("permission:mcp:") && a.checked == Some(true))
            {
                let mut names = col().gap(6.0);
                let mut found = false;
                for tool in v.mcp.iter().filter(|tool| {
                    !tool.diagnostic
                        && tool.actions.iter().any(|a| a.id.starts_with("mcp:off:"))
                        && item
                            .tool_ids
                            .as_ref()
                            .is_none_or(|ids| ids.contains(&tool.id))
                }) {
                    found = true;
                    names = names.child(
                        with_icon(
                            t,
                            row().key(tool.id.clone()).gap(7.0).center_y(),
                            &tool.icon,
                            &tool.png,
                            17.0,
                        )
                        .child(
                            text(tool.title.clone())
                                .color(t.text)
                                .font(type_::BODY)
                                .wrap_anywhere()
                                .shrink(),
                        ),
                    );
                }
                if found {
                    page = page.child(section("enabled-tools", "Enabled tools", names, t));
                }
            }
            page
        }
        Page::Setup | Page::Overview => setup(s, t),
    }
}

pub(super) fn view(s: &Home, cx: &mut Cx<Home>) -> El {
    let t = theme(cx.system_dark());
    let v = &s.view;
    let wide = cx.window_size().0 >= 680.0;
    let mut active = s.page.clone();
    if wide
        && active == Page::Overview
        && !v.agents_failed
        && let Some(first) = v.agents.first()
    {
        active = Page::Access(first.id.clone());
    }
    if wide && active == Page::Overview {
        active = Page::Setup;
    }
    let mut root = col().key("home").role("window").fill(t.bg);
    let mut header = row()
        .key("titlebar")
        .center_y()
        .gap(10.0)
        .pl(if cfg!(target_os = "macos") {
            88.0
        } else {
            18.0
        })
        .pr(21.0)
        .h(64.0)
        .shrink_by(0.0);
    if !wide && active != Page::Overview {
        header = header.child(button(
            "back",
            "‹  Back",
            false,
            t,
            |s: &mut Home, _: &mut Tx| s.go(Page::Overview),
        ));
    }
    header = with_icon(t, header, "hither", &[], 37.0)
        .child(text("Hither").font(heading(21.0)).color(t.text).grow(1.0))
        .child(el().size(8.0, 8.0).radius(4.0).fill(if v.online {
            rune::hex(if cx.system_dark() {
                "#62d17e"
            } else {
                "#2e7d4b"
            })
            .unwrap()
        } else {
            t.text_secondary
        }))
        .child(
            text(if v.status.is_empty() {
                "Starting…".to_owned()
            } else {
                v.status.clone()
            })
            .font(type_::LABEL)
            .color(t.text_secondary)
            .shrink()
            .truncate(),
        );
    root = root.child(header).child(rule(t));
    if v.controller.is_some() || v.desktop_paused {
        let active = v.controller.is_some();
        let message = v.controller.as_ref().map_or_else(
            || "Desktop paused".to_string(),
            |_| "Controlling your screen".to_owned(),
        );
        let mut control = button(
            "control",
            if active { "Stop" } else { "Resume" },
            active,
            Theme {
                bg: oklch(1.0, 0.0, 0.0),
                ..t
            },
            move |_: &mut Home, _: &mut Tx| intent(if active { "stop" } else { "resume" }, None),
        );
        if active {
            control = control
                .w(76.0)
                .h(42.0)
                .shrink_by(0.0)
                .fill(oklch(0.56, 0.21, 29.0))
                .hover(oklch(0.50, 0.20, 29.0));
        }
        let mut warning = col().grow(1.0).shrink().gap(2.0).child(
            text(message)
                .font(type_::TITLE)
                .color(t.text)
                .w_full()
                .wrap(),
        );
        if let Some(name) = &v.controller {
            warning = warning.child(
                text(name.clone())
                    .font(type_::LABEL)
                    .color(t.text_secondary)
                    .truncate()
                    .w_full(),
            );
        }
        root = root.child(
            row()
                .key("desktop-status")
                .shrink_by(0.0)
                .px(20.0)
                .py(10.0)
                .gap(10.0)
                .center_y()
                .fill(oklch(0.65, 0.2, 29.0).alpha(0.14))
                .child(warning)
                .child(control),
        );
    }
    let body = if !wide {
        if active == Page::Overview {
            nav(v, &active, t)
        } else {
            details(s, &active, t)
        }
    } else {
        row()
            .key("split")
            .grow(1.0)
            .min_h(0.0)
            .child(
                col()
                    .w(232.0)
                    .min_w(232.0)
                    .shrink_by(0.0)
                    .child(nav(v, &active, t)),
            )
            .child(el().w(1.0).fill(t.separator))
            .child(details(s, &active, t).min_w(0.0).shrink().fill(t.card))
    };
    root = root.child(body);
    // Below the page, so an answer moves nothing the person is reading.
    if let Some(notice) = &s.notice {
        root = root.child(
            row()
                .key("notice")
                .role("status")
                .shrink_by(0.0)
                .px(20.0)
                .py(9.0)
                .gap(10.0)
                .center_y()
                .fill(t.indicator.alpha(0.14))
                .child(
                    text(notice.clone())
                        .font(type_::BODY)
                        .color(t.text)
                        .wrap_anywhere()
                        .grow(1.0)
                        .shrink(),
                )
                .child(button(
                    "dismiss",
                    "OK",
                    false,
                    t,
                    |s: &mut Home, _: &mut Tx| s.notice = None,
                )),
        );
    }
    root
}
