use super::brand::{accent_amber, accent_green, accent_red, card, heading, pill, theme, with_icon};
use super::{intent, Action, Item, Notice, View};
use rune::tok::{type_, Theme};
use rune::{col, el, oklch, row, text, text_input, Cx, El, ScrollSpec, TextEdit, Tx};

#[derive(Default)]
pub(super) struct Home {
    pub(super) view: View,
    page: Page,
    setup_code: TextEdit,
}

#[derive(Default, Clone, PartialEq)]
enum Page {
    #[default]
    Overview,
    Setup,
    Settings,
    Tools,
    Activity,
    Browser,
    Access(String),
}

impl Home {
    pub(super) fn update(&mut self, view: View) {
        let prev_agents = self.view.agents.len();
        let confirmed_online = view.online && !view.checking_agents && !view.agents_failed;
        let gone = match &self.page {
            // Never evict an open AI app page during a transient disconnect or failed refresh.
            Page::Access(id) => confirmed_online && !view.agents.iter().any(|a| &a.id == id),
            Page::Browser => view.browser.is_none(),
            Page::Tools => view.mcp.is_empty(),
            Page::Activity => view.attention.is_empty() && view.commands.is_empty(),
            _ => false,
        };
        if gone {
            self.page = Page::Overview;
        }
        // Clear the setup code box and jump straight to the newly connected app when added.
        if self.page == Page::Setup && view.agents.len() > prev_agents {
            self.setup_code = TextEdit::default();
            if let Some(newest) = view
                .agents
                .iter()
                .find(|a| !self.view.agents.iter().any(|old| old.id == a.id))
            {
                self.page = Page::Access(newest.id.clone());
            }
        }
        self.view = view;
    }

    fn submit_setup_code(&mut self) {
        let code = self.setup_code.text.trim().to_owned();
        if code.is_empty() {
            return;
        }
        intent("setup-code", Some(&code));
    }

    #[cfg(test)]
    pub(super) fn open_agent(&mut self, id: &str) {
        self.page = Page::Access(id.to_owned());
    }

    #[cfg(test)]
    pub(super) fn is_viewing_agent(&self, id: &str) -> bool {
        matches!(&self.page, Page::Access(current) if current == id)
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
        .h(35.0)
        .shrink_by(0.0)
        .px(14.0)
        .center()
        .radius(9.0)
        .fill(if primary { t.indicator } else { t.card })
        .border(1.0, if primary { t.indicator } else { t.card_border })
        .hover(if primary {
            t.indicator.alpha(0.88)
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
        .px(24.0)
        .pt(12.0)
        .pb(28.0)
        .gap(16.0)
}

fn section(key: &str, title: &str, content: El, t: Theme) -> El {
    col()
        .key(key.to_owned())
        .gap(8.0)
        .shrink_by(0.0)
        .child(
            text(title.to_owned())
                .font(type_::LABEL)
                .color(t.text_secondary)
                .px(2.0),
        )
        .child(card(&format!("{key}-card"), t, content))
}

fn is_pending(v: &View, id: &str) -> bool {
    v.pending.iter().any(|p| p == id)
}

fn action(v: &View, a: &Action, t: Theme) -> El {
    let id = a.id.clone();
    let busy = is_pending(v, &id);
    let label = if busy {
        "Working…".to_owned()
    } else {
        match id.as_str() {
            "browser:open" => "Open AI browser".to_owned(),
            _ => a.label.clone(),
        }
    };
    let primary = matches!(
        id.as_str(),
        "browser:takeover"
            | "browser:return"
            | "setup"
            | "reconnect"
            | "update-restart"
    ) || id.starts_with("extend:allow:");
    if busy {
        return row()
            .key(id)
            .h(35.0)
            .shrink_by(0.0)
            .px(14.0)
            .center()
            .radius(9.0)
            .fill(t.control_off)
            .border(1.0, t.card_border)
            .child(text(label).font(type_::LABEL).color(t.text_secondary));
    }
    button(
        id.clone(),
        &label,
        primary,
        t,
        move |_: &mut Home, _: &mut Tx| intent("action", Some(&id)),
    )
}

fn switch(a: &Action, label: &str, on: bool, busy: bool, t: Theme) -> El {
    let id = a.id.clone();
    let knob_x = if on { 17.0 } else { 2.0 };
    let mut track = el()
        .key(id.clone())
        .role("switch")
        .checked(on)
        .focusable(!busy)
        .label(label.to_string())
        .size(36.0, 21.0)
        .shrink_by(0.0)
        .radius(11.0)
        .fill(if busy {
            t.control_track.alpha(0.6)
        } else if on {
            t.indicator
        } else {
            t.control_track
        })
        .child(
            el().size(17.0, 17.0)
                .absolute(knob_x, 2.0)
                .radius(9.0)
                .fill(t.knob)
                .shadow(0.0, 1.0, t.knob_shadow),
        );
    if !busy {
        track = track.on_press(move |_: &mut Home, _: &mut Tx| intent("action", Some(&id)));
    }
    track
}

fn rule(t: Theme) -> El {
    el().h(1.0).shrink_by(0.0).fill(t.separator)
}

fn action_list<'a>(v: &View, actions: impl IntoIterator<Item = &'a Action>, t: Theme) -> El {
    let mut list = col().key("actions").shrink_by(0.0);
    for (i, a) in actions.into_iter().enumerate() {
        if i > 0 {
            list = list.child(rule(t));
        }
        let id = a.id.clone();
        let busy = is_pending(v, &id);
        let remove = id.starts_with("remove:") || id == "browser:remove" || id == "sharing-stop";
        let mut copy = col().grow(1.0).shrink().gap(2.0).child(
            text(a.label.clone())
                .font(type_::BODY)
                .color(if remove { accent_red(t) } else { t.text })
                .wrap_anywhere()
                .w_full(),
        );
        if !a.detail.is_empty() {
            copy = copy.child(
                text(a.detail.clone())
                    .font(type_::LABEL)
                    .color(t.text_secondary)
                    .wrap_anywhere()
                    .w_full(),
            );
        }
        let mut line = with_icon(
            t,
            row()
                .key(format!("row-{id}"))
                .px(14.0)
                .py(12.0)
                .center_y()
                .gap(12.0),
            &a.icon,
            &[],
            18.0,
        )
        .child(copy);
        if let Some(checked) = a.checked {
            if busy {
                line = line.child(
                    text("Saving…")
                        .font(type_::LABEL)
                        .color(t.text_secondary)
                        .shrink_by(0.0),
                );
            }
            line = line.child(switch(a, &a.label, checked, busy, t));
        } else {
            if busy {
                line = line.child(
                    text("Working…")
                        .font(type_::LABEL)
                        .color(t.text_secondary)
                        .shrink_by(0.0),
                );
            } else if !remove {
                line = line.child(text("›").color(t.text_secondary));
            }
            if !busy {
                line = line
                    .role("button")
                    .label(a.label.clone())
                    .focusable(true)
                    .hover(t.control_off)
                    .press(t.press)
                    .on_press(move |_: &mut Home, _: &mut Tx| intent("action", Some(&id)));
            }
        }
        list = list.child(line);
    }
    list
}

fn label(item: &Item, t: Theme) -> El {
    let mut label = col().grow(1.0).shrink().gap(3.0).child(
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

fn notices_page(v: &View, t: Theme) -> El {
    let mut page = scroll("activity")
        .pt(20.0)
        .child(
            col()
                .gap(4.0)
                .shrink_by(0.0)
                .child(
                    text(if v.attention.is_empty() {
                        "Running commands"
                    } else {
                        "Needs attention"
                    })
                    .font(heading(24.0))
                    .color(t.text),
                )
                .child(
                    text("Items waiting on your action or currently running on this machine.")
                        .font(type_::BODY)
                        .color(t.text_secondary)
                        .wrap()
                        .w_full(),
                ),
        );
    for item in v.attention.iter().chain(&v.commands) {
        let mut actions = row().flex_wrap().gap(8.0);
        for a in &item.actions {
            actions = actions.child(action(v, a, t));
        }
        page = page.child(card(
            &item.id,
            t,
            col()
                .px(16.0)
                .py(14.0)
                .gap(12.0)
                .shrink_by(0.0)
                .child(label(item, t))
                .child(actions),
        ));
    }
    page
}

fn setup(s: &Home, t: Theme) -> El {
    let v = &s.view;
    let mut page = scroll("setup").pt(22.0);
    if v.agents_failed {
        return page.child(card(
            "agents-failed",
            t,
            col()
                .px(18.0)
                .py(16.0)
                .gap(12.0)
                .shrink_by(0.0)
                .child(
                    text("Couldn’t load connected apps")
                        .font(heading(20.0))
                        .color(t.text),
                )
                .child(
                    text("Hither couldn’t reach the server to check which AI apps have access. Your local settings are safe.")
                        .font(type_::BODY)
                        .color(t.text_secondary)
                        .wrap()
                        .w_full(),
                )
                .child(row().gap(8.0).child(button(
                    "retry",
                    "Try again",
                    true,
                    t,
                    |_: &mut Home, _: &mut Tx| intent("action", Some("refresh")),
                ))),
        ));
    }
    let connecting_code = is_pending(v, "setup-code");
    let has_code = !s.setup_code.text.trim().is_empty();
    let code_row = row()
        .gap(8.0)
        .center_y()
        .child(
            row()
                .grow(1.0)
                .shrink()
                .h(37.0)
                .px(12.0)
                .center_y()
                .radius(9.0)
                .fill(t.bg)
                .border(1.0, t.card_border)
                .child(
                    text_input(&s.setup_code, type_::BODY)
                        .key("setup-code-input")
                        .single_line()
                        .placeholder("Paste setup code or link (e.g. C-…)", t.text_secondary)
                        .caret(t.indicator, t.indicator.alpha(0.25))
                        .color(t.text)
                        .grow(1.0)
                        .shrink()
                        .on_edit(|s: &mut Home| &mut s.setup_code)
                        .on_submit(|s: &mut Home, _| s.submit_setup_code()),
                ),
        )
        .child(if connecting_code {
            row()
                .key("connect-busy")
                .h(37.0)
                .px(14.0)
                .center()
                .radius(9.0)
                .fill(t.control_off)
                .child(
                    text("Connecting…")
                        .font(type_::LABEL)
                        .color(t.text_secondary),
                )
        } else if !has_code {
            row()
                .key("connect-disabled")
                .h(37.0)
                .px(14.0)
                .center()
                .radius(9.0)
                .fill(t.control_off)
                .border(1.0, t.card_border)
                .child(text("Connect").font(type_::LABEL).color(t.text_secondary))
        } else {
            button(
                "connect-submit",
                "Connect",
                true,
                t,
                |s: &mut Home, _: &mut Tx| s.submit_setup_code(),
            )
            .h(37.0)
        });

    let hero = card(
        "connect-card",
        t,
        col()
            .px(18.0)
            .py(18.0)
            .gap(12.0)
            .shrink_by(0.0)
            .child(
                text(if v.agents.is_empty() {
                    "Connect your first AI app"
                } else {
                    "Connect an AI app"
                })
                .font(heading(22.0))
                .color(t.text),
            )
            .child(
                text("Paste a setup code, link, or setup command from Claude, ChatGPT, Cursor, or any MCP app. You’ll review and approve every permission right here.")
                    .font(type_::BODY)
                    .color(t.text_secondary)
                    .wrap()
                    .w_full(),
            )
            .child(code_row)
            .child(
                row().gap(8.0).flex_wrap().child(button(
                    "connect-guide",
                    "How to get a setup code",
                    false,
                    t,
                    |_: &mut Home, _: &mut Tx| intent("action", Some("connect")),
                )),
            ),
    );
    page = page.child(hero);
    if v.checking_agents && v.agents.is_empty() {
        page = page.child(
            text("Checking connected apps…")
                .font(type_::LABEL)
                .color(t.text_secondary),
        );
    }
    page
}

fn quick(a: &Action) -> bool {
    matches!(
        a.id.as_str(),
        "browser:open" | "browser:takeover" | "browser:return" | "browser:signin"
    )
}

fn browser(v: &View, item: &Item, desktop_active: bool, t: Theme) -> El {
    let mut controls = row().key("controls").gap(8.0).flex_wrap();
    for a in item.actions.iter().filter(|a| quick(a)) {
        controls = controls.child(action(v, a, t));
    }
    let paused = item.actions.iter().any(|a| a.id == "browser:return");
    let in_use = item.actions.iter().any(|a| a.id == "browser:takeover");
    let badge = if paused {
        pill(
            "Paused for you",
            accent_amber(t),
            accent_amber(t).alpha(0.16),
            Some(accent_amber(t)),
        )
    } else if in_use {
        pill(
            "Active",
            accent_green(t),
            accent_green(t).alpha(0.16),
            Some(accent_green(t)),
        )
    } else {
        pill(
            "Ready for AI",
            accent_green(t),
            accent_green(t).alpha(0.14),
            Some(accent_green(t)),
        )
    };
    let mut hero_inner = col()
        .px(18.0)
        .py(16.0)
        .gap(12.0)
        .shrink_by(0.0)
        .child(
            row()
                .center_y()
                .gap(10.0)
                .child(
                    with_icon(t, row().center_y().gap(10.0).grow(1.0).shrink(), &item.icon, &[], 24.0)
                        .child(label(item, t)),
                )
                .child(badge),
        )
        .child(controls);
    if desktop_active && paused {
        hero_inner = hero_inner.child(
            text("Screen control is still active. Use Stop screen control above to end it.")
                .font(type_::LABEL)
                .color(accent_red(t))
                .wrap()
                .w_full(),
        );
    }
    let mut page = scroll("browser")
        .pt(20.0)
        .child(
            col()
                .gap(4.0)
                .shrink_by(0.0)
                .child(text("AI Browser").font(heading(24.0)).color(t.text))
                .child(
                    text("A dedicated browser for AI apps, kept separate from your personal tabs.")
                        .font(type_::BODY)
                        .color(t.text_secondary)
                        .wrap()
                        .w_full(),
                ),
        )
        .child(card("browser-hero", t, hero_inner));

    let sign_ins: Vec<&Action> = item
        .actions
        .iter()
        .filter(|a| !quick(a) && !a.id.starts_with("browser:copy:"))
        .collect();
    if !sign_ins.is_empty() {
        page = page.child(section(
            "sign-ins",
            "Saved sign-ins",
            action_list(v, sign_ins, t),
            t,
        ));
    }
    let copies: Vec<&Action> = item
        .actions
        .iter()
        .filter(|a| a.id.starts_with("browser:copy:"))
        .collect();
    if !copies.is_empty() {
        page = page.child(section(
            "profiles",
            "Copy sign-ins, history, and bookmarks from",
            action_list(v, copies, t),
            t,
        ));
    }
    page
}

fn servers(v: &View, t: Theme) -> El {
    let active_count = v
        .mcp
        .iter()
        .filter(|i| !i.diagnostic && i.actions.iter().any(|a| a.id.starts_with("mcp:off:")))
        .count();
    let count_pill = pill(
        &if active_count == 1 {
            "1 enabled".to_owned()
        } else {
            format!("{active_count} enabled")
        },
        t.indicator,
        t.control_off,
        None,
    );
    let mut page = scroll("tools").pt(20.0).child(
        col()
            .gap(4.0)
            .shrink_by(0.0)
            .child(
                row()
                    .center_y()
                    .gap(10.0)
                    .child(text("Tools").font(heading(24.0)).color(t.text).grow(1.0))
                    .child(count_pill),
            )
            .child(
                text("Tools discovered in your apps. Turning one on makes it available to AI apps with tool access.")
                    .font(type_::BODY)
                    .color(t.text_secondary)
                    .wrap()
                    .w_full(),
            ),
    );
    for (diagnostic, title) in [(true, "Needs attention"), (false, "Available tools")] {
        let mut list = col().shrink_by(0.0);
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
                row()
                    .key(item.id.clone())
                    .center_y()
                    .px(14.0)
                    .py(12.0)
                    .gap(10.0),
                &item.icon,
                &item.png,
                22.0,
            )
            .child(label(item, t).child(source));
            let mut actions = row().flex_wrap().gap(8.0).px(14.0).pb(12.0);
            let mut has_actions = false;
            for a in &item.actions {
                if diagnostic || a.id.starts_with("mcp:forget:") {
                    has_actions = true;
                    actions = actions.child(action(v, a, t));
                } else {
                    let busy = is_pending(v, &a.id);
                    if busy {
                        line = line.child(
                            text("Saving…")
                                .font(type_::LABEL)
                                .color(t.text_secondary)
                                .shrink_by(0.0),
                        );
                    }
                    line = line.child(switch(
                        a,
                        &item.title,
                        a.id.starts_with("mcp:off:"),
                        busy,
                        t,
                    ));
                }
            }
            list = list.child(line);
            if has_actions {
                list = list.child(actions);
            }
        }
        if count > 0 {
            page = page.child(section(title, title, list, t));
        }
    }
    page
}

fn nav_entry(
    page: Page,
    active: &Page,
    name: &str,
    icon: &str,
    note: &str,
    badge: Option<(String, bool)>,
    t: Theme,
) -> El {
    let selected = &page == active;
    let mut caption = col().grow(1.0).shrink().gap(2.0).child(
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
        .gap(10.0)
        .px(10.0)
        .py(9.0)
        .radius(9.0)
        .shrink_by(0.0)
        .hover(t.control_off)
        .press(t.press)
        .on_press(move |s: &mut Home, _: &mut Tx| s.page = page.clone());
    if selected {
        line = line.fill(t.indicator.alpha(0.18));
    }
    let mut line = with_icon(t, line, icon, &[], 19.0).child(caption);
    if let Some((count, warn)) = badge {
        let fg = if warn { accent_amber(t) } else { t.indicator };
        line = line.child(
            row()
                .px(7.0)
                .py(2.0)
                .radius(999.0)
                .shrink_by(0.0)
                .fill(fg.alpha(0.18))
                .child(text(count).font(type_::LABEL).color(fg)),
        );
    }
    line
}

fn nav(v: &View, active: &Page, t: Theme) -> El {
    let group = |title: &str| {
        text(title.to_owned())
            .font(type_::LABEL)
            .color(t.text_secondary)
            .px(10.0)
            .pt(14.0)
            .pb(4.0)
    };
    let mut side = scroll("nav").px(10.0).pt(10.0).gap(3.0);
    let attention_count = v.attention.len() + v.commands.len();
    if attention_count > 0 {
        side = side.child(nav_entry(
            Page::Activity,
            active,
            if v.attention.is_empty() {
                "Running commands"
            } else {
                "Needs attention"
            },
            "ui-inbox",
            "",
            Some((attention_count.to_string(), !v.attention.is_empty())),
            t,
        ));
    }
    side = side.child(group("AI apps"));
    for item in &v.agents {
        side = side.child(nav_entry(
            Page::Access(item.id.clone()),
            active,
            &item.title,
            &item.icon,
            &item.summary,
            None,
            t,
        ));
    }
    side = side.child(nav_entry(
        Page::Setup,
        active,
        if v.agents_failed {
            "Reconnect apps"
        } else {
            "Connect AI app"
        },
        "ui-plus",
        if v.agents.is_empty() {
            "Paste a setup code"
        } else {
            ""
        },
        None,
        t,
    ));

    side = side.child(group("This machine"));
    if let Some(item) = &v.browser {
        let note = item
            .detail
            .split(" · ")
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("Ready");
        side = side.child(nav_entry(
            Page::Browser,
            active,
            "AI Browser",
            "ui-globe",
            note,
            None,
            t,
        ));
    }
    if !v.mcp.is_empty() {
        let issues = v.mcp.iter().filter(|i| i.diagnostic).count();
        let active_tools = v
            .mcp
            .iter()
            .filter(|i| !i.diagnostic && i.actions.iter().any(|a| a.id.starts_with("mcp:off:")))
            .count();
        let note = if issues > 0 {
            if issues == 1 {
                "1 needs review".into()
            } else {
                format!("{issues} need review")
            }
        } else if active_tools > 0 {
            format!("{active_tools} active")
        } else {
            "None enabled".into()
        };
        side = side.child(nav_entry(
            Page::Tools,
            active,
            "Tools",
            "ui-wrench",
            &note,
            (issues > 0).then(|| (issues.to_string(), true)),
            t,
        ));
    }
    side.child(nav_entry(
        Page::Settings,
        active,
        "Settings",
        "ui-settings",
        "",
        None,
        t,
    ))
}

fn details(s: &Home, page: &Page, t: Theme) -> El {
    let v = &s.view;
    match page {
        Page::Settings => {
            let machine_card = card(
                "machine-card",
                t,
                row()
                    .px(16.0)
                    .py(14.0)
                    .center_y()
                    .gap(12.0)
                    .child(
                        col()
                            .grow(1.0)
                            .shrink()
                            .gap(2.0)
                            .child(
                                text(if v.machine.is_empty() {
                                    "This machine".to_owned()
                                } else {
                                    v.machine.clone()
                                })
                                .font(type_::TITLE)
                                .color(t.text),
                            )
                            .child(
                                text(match &v.version {
                                    Some(ver) => format!("Hither helper v{ver}"),
                                    None => "Hither helper".to_owned(),
                                })
                                .font(type_::LABEL)
                                .color(t.text_secondary),
                            ),
                    )
                    .child(pill(
                        if v.status.is_empty() {
                            "Starting…"
                        } else {
                            &v.status
                        },
                        if v.online {
                            accent_green(t)
                        } else {
                            accent_amber(t)
                        },
                        if v.online {
                            accent_green(t).alpha(0.14)
                        } else {
                            accent_amber(t).alpha(0.16)
                        },
                        Some(if v.online {
                            accent_green(t)
                        } else {
                            accent_amber(t)
                        }),
                    )),
            );
            let prefs: Vec<&Action> = v
                .settings
                .iter()
                .filter(|a| {
                    a.id.starts_with("notify-agents:")
                        || a.id.starts_with("sharing-")
                        || a.id == "update-check"
                })
                .collect();
            let links: Vec<&Action> = v
                .settings
                .iter()
                .filter(|a| matches!(a.id.as_str(), "dashboard" | "connect"))
                .collect();
            let mut p = scroll("preferences")
                .pt(20.0)
                .child(text("Settings").font(heading(24.0)).color(t.text))
                .child(machine_card);
            if !prefs.is_empty() {
                p = p.child(section(
                    "settings-prefs",
                    "Preferences & updates",
                    action_list(v, prefs, t),
                    t,
                ));
            }
            if !links.is_empty() {
                p = p.child(section("settings-links", "Help & links", action_list(v, links, t), t));
            }
            p.child(row().pt(4.0).child(button(
                "quit",
                "Quit Hither",
                false,
                t,
                |_: &mut Home, _: &mut Tx| intent("quit", None),
            )))
        }
        Page::Activity => notices_page(v, t),
        Page::Tools => servers(v, t),
        Page::Browser => v.browser.as_ref().map_or_else(
            || setup(s, t),
            |item| browser(v, item, v.controller.is_some(), t),
        ),
        Page::Access(id) => {
            let Some(item) = v.agents.iter().find(|a| &a.id == id) else {
                return setup(s, t);
            };
            let hero = card(
                &format!("agent-hero-{id}"),
                t,
                row()
                    .px(18.0)
                    .py(16.0)
                    .center_y()
                    .gap(12.0)
                    .child(with_icon(t, row().center_y(), &item.icon, &[], 32.0))
                    .child(
                        col()
                            .grow(1.0)
                            .shrink()
                            .gap(3.0)
                            .child(
                                text(item.title.clone())
                                    .font(heading(22.0))
                                    .color(t.text)
                                    .wrap_anywhere()
                                    .w_full(),
                            )
                            .child(
                                text(if item.detail.is_empty() {
                                    item.summary.clone()
                                } else {
                                    item.detail.clone()
                                })
                                .font(type_::LABEL)
                                .color(t.text_secondary)
                                .wrap_anywhere()
                                .w_full(),
                            ),
                    ),
            );
            let toggles: Vec<&Action> = item
                .actions
                .iter()
                .filter(|a| a.checked.is_some())
                .collect();
            let extra: Vec<&Action> = item
                .actions
                .iter()
                .filter(|a| a.checked.is_none())
                .collect();
            let mut page = scroll(&format!("access-{id}"))
                .pt(20.0)
                .child(hero)
                .child(section(
                    "permission-list",
                    "What this app can do",
                    action_list(v, toggles, t),
                    t,
                ));
            if item
                .actions
                .iter()
                .any(|a| a.id.starts_with("permission:mcp:") && a.checked == Some(true))
            {
                let mut chips = row().flex_wrap().gap(8.0).px(14.0).py(12.0);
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
                    chips = chips.child(
                        with_icon(
                            t,
                            row()
                                .key(tool.id.clone())
                                .gap(6.0)
                                .px(10.0)
                                .py(6.0)
                                .radius(999.0)
                                .fill(t.bg)
                                .border(1.0, t.card_border)
                                .center_y(),
                            &tool.icon,
                            &tool.png,
                            15.0,
                        )
                        .child(
                            text(tool.title.clone())
                                .color(t.text)
                                .font(type_::LABEL)
                                .shrink(),
                        ),
                    );
                }
                if found {
                    page = page.child(section("enabled-tools", "Enabled tools", chips, t));
                }
            }
            if !extra.is_empty() {
                page = page.child(section("agent-more", "Manage", action_list(v, extra, t), t));
            }
            page
        }
        Page::Setup | Page::Overview => setup(s, t),
    }
}

fn notice_banner(notice: &Notice, t: Theme) -> El {
    let accent = match notice.tone.as_str() {
        "success" => accent_green(t),
        "error" => accent_red(t),
        _ => t.indicator,
    };
    row()
        .key("notice-banner")
        .shrink_by(0.0)
        .px(20.0)
        .py(9.0)
        .gap(10.0)
        .center_y()
        .fill(accent.alpha(0.14))
        .child(el().size(8.0, 8.0).radius(4.0).shrink_by(0.0).fill(accent))
        .child(
            text(notice.text.clone())
                .font(type_::BODY)
                .color(t.text)
                .grow(1.0)
                .shrink()
                .wrap(),
        )
        .child(
            row()
                .key("dismiss-notice")
                .role("button")
                .label("Dismiss")
                .focusable(true)
                .px(8.0)
                .py(4.0)
                .radius(6.0)
                .hover(accent.alpha(0.18))
                .on_press(|_: &mut Home, _: &mut Tx| intent("dismiss-notice", None))
                .child(text("×").font(type_::TITLE).color(t.text_secondary)),
        )
}

pub(super) fn view(s: &Home, cx: &mut Cx<Home>) -> El {
    let t = theme(cx.system_dark());
    let v = &s.view;
    let wide = cx.window_size().0 >= 680.0;
    let mut active = s.page.clone();
    if wide && active == Page::Overview && !v.agents_failed {
        if !v.attention.is_empty() || !v.commands.is_empty() {
            active = Page::Activity;
        } else if let Some(first) = v.agents.first() {
            active = Page::Access(first.id.clone());
        }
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
        .pr(20.0)
        .h(62.0)
        .shrink_by(0.0);
    if !wide && active != Page::Overview {
        header = header.child(button(
            "back",
            "‹  Back",
            false,
            t,
            |s: &mut Home, _: &mut Tx| s.page = Page::Overview,
        ));
    }
    let status_fg = if v.online {
        accent_green(t)
    } else {
        accent_amber(t)
    };
    let status_label = if v.status.is_empty() {
        "Starting…"
    } else {
        v.status.as_str()
    };
    let mut brand_title = col().grow(1.0).shrink().gap(1.0).child(
        text("Hither")
            .font(heading(20.0))
            .color(t.text)
            .truncate()
            .w_full(),
    );
    if !v.machine.is_empty() {
        brand_title = brand_title.child(
            text(v.machine.clone())
                .font(type_::LABEL)
                .color(t.text_secondary)
                .truncate()
                .w_full(),
        );
    }
    header = with_icon(t, header, "hither", &[], 34.0)
        .child(brand_title)
        .child(pill(
            status_label,
            status_fg,
            status_fg.alpha(0.14),
            Some(status_fg),
        ));
    root = root.child(header).child(rule(t));

    if v.controller.is_some() || v.desktop_paused {
        let active_ctrl = v.controller.is_some();
        let message = match &v.controller {
            Some(name) => format!("{name} is controlling your screen"),
            None => "Screen control is paused".to_owned(),
        };
        let mut control = button(
            "control",
            if active_ctrl {
                "Stop screen control"
            } else {
                "Resume"
            },
            active_ctrl,
            Theme {
                bg: oklch(1.0, 0.0, 0.0),
                ..t
            },
            move |_: &mut Home, _: &mut Tx| {
                intent(if active_ctrl { "stop" } else { "resume" }, None)
            },
        );
        if active_ctrl {
            control = control
                .h(38.0)
                .shrink_by(0.0)
                .fill(oklch(0.55, 0.21, 29.0))
                .border(1.0, oklch(0.50, 0.21, 29.0))
                .hover(oklch(0.49, 0.20, 29.0));
        }
        let banner_color = if active_ctrl {
            oklch(0.65, 0.2, 29.0).alpha(0.15)
        } else {
            accent_amber(t).alpha(0.16)
        };
        root = root
            .child(
                row()
                    .key("desktop-status")
                    .shrink_by(0.0)
                    .px(20.0)
                    .py(10.0)
                    .gap(12.0)
                    .center_y()
                    .fill(banner_color)
                    .child(
                        text(message)
                            .font(type_::TITLE)
                            .color(t.text)
                            .grow(1.0)
                            .shrink()
                            .wrap(),
                    )
                    .child(control),
            )
            .child(rule(t));
    }

    if !v.online && !v.status.is_empty() && v.status != "Connecting…" {
        root = root
            .child(
                row()
                    .key("offline-banner")
                    .shrink_by(0.0)
                    .px(20.0)
                    .py(8.0)
                    .gap(10.0)
                    .center_y()
                    .fill(accent_amber(t).alpha(0.14))
                    .child(
                        text("Offline. Reconnecting automatically. Your settings stay visible while offline.")
                            .font(type_::LABEL)
                            .color(t.text)
                            .grow(1.0)
                            .shrink()
                            .wrap(),
                    )
                    .child(button(
                        "reconnect-bar",
                        "Reconnect",
                        false,
                        t,
                        |_: &mut Home, _: &mut Tx| intent("action", Some("reconnect")),
                    )),
            )
            .child(rule(t));
    }

    if let Some(notice) = &v.notice {
        root = root.child(notice_banner(notice, t)).child(rule(t));
    }

    if !wide {
        return root.child(if active == Page::Overview {
            nav(v, &active, t)
        } else {
            details(s, &active, t)
        });
    }
    root.child(
        row()
            .key("split")
            .grow(1.0)
            .min_h(0.0)
            .child(
                col()
                    .w(244.0)
                    .min_w(244.0)
                    .shrink_by(0.0)
                    .child(nav(v, &active, t)),
            )
            .child(el().w(1.0).fill(t.separator))
            .child(details(s, &active, t).min_w(0.0).shrink()),
    )
}
