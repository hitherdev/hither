//! A short-lived window reads a single form from the helper. Closing or cancelling
//! exits without writing a decision. Only pressing the affirmative button submits.
use super::brand::{heading, theme, with_icon};
use super::home::{button, scroll};
use rune::{col, el, row, text, tok::{type_, Theme}, AppSpec, Cx, El, Tx};
use serde::Deserialize;
use std::collections::BTreeSet;

#[derive(Deserialize)]
struct Choice {
    id: String,
    label: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    requires: Vec<String>,
    group: Option<String>,
    #[serde(default)]
    icon: String,
}

#[derive(Deserialize)]
struct Fact {
    icon: String,
    label: String,
    value: String,
}

#[derive(Deserialize)]
struct Form {
    title: String,
    #[serde(default)]
    icon: String,
    subtitle: String,
    #[serde(default)]
    facts: Vec<Fact>,
    #[serde(default)]
    footnote: String,
    options: Vec<Choice>,
    submit: String,
    #[serde(skip)]
    selected: BTreeSet<String>,
}

impl Form {
    fn visible(&self, option: &Choice) -> bool {
        option.requires.iter().all(|id| self.selected.contains(id))
    }

    fn toggle(&mut self, index: usize) {
        let option = &self.options[index];
        if !self.selected.remove(&option.id) {
            if option.group.is_some() {
                for other in &self.options {
                    if other.group == option.group {
                        self.selected.remove(&other.id);
                    }
                }
            }
            self.selected.insert(option.id.clone());
        }
        for other in &self.options {
            if !self.visible(other) {
                self.selected.remove(&other.id);
            }
        }
    }
}

fn group(key: &str, title: &str, t: Theme) -> El {
    text(title.to_owned())
        .key(key.to_owned())
        .mt(18.0)
        .mb(2.0)
        .font(type_::LABEL)
        .color(t.text_secondary)
}

fn rule(t: Theme) -> El {
    el().h(1.0).shrink_by(0.0).fill(t.separator)
}

fn switch(on: bool, t: Theme) -> El {
    el().size(36.0, 21.0)
        .shrink_by(0.0)
        .radius(11.0)
        .fill(if on { t.indicator } else { t.control_track })
        .child(
            el().size(17.0, 17.0)
                .absolute(if on { 17.0 } else { 2.0 }, 2.0)
                .radius(9.0)
                .fill(t.knob)
                .shadow(0.0, 1.0, t.knob_shadow),
        )
}

fn header(form: &Form, t: Theme) -> El {
    let names = col()
        .grow(1.0)
        .shrink()
        .gap(3.0)
        .child(
            text(form.title.clone())
                .wrap_anywhere()
                .w_full()
                .font(heading(23.0))
                .color(t.text),
        )
        .child(
            text(form.subtitle.clone())
                .wrap_anywhere()
                .w_full()
                .font(type_::LABEL)
                .color(t.text_secondary),
        );
    with_icon(
        t,
        row()
            .key("header")
            .px(22.0)
            .pt(if cfg!(target_os = "macos") { 34.0 } else { 18.0 })
            .pb(6.0)
            .gap(12.0)
            .center_y(),
        &form.icon,
        &[],
        36.0,
    )
    .child(names)
}

fn facts(form: &Form, t: Theme) -> El {
    let mut list = col().key("facts").shrink_by(0.0);
    for (i, fact) in form.facts.iter().enumerate() {
        if i > 0 {
            list = list.child(rule(t));
        }
        list = list.child(
            with_icon(
                t,
                row().key(format!("fact-{i}")).py(10.0).gap(12.0).center_y(),
                &fact.icon,
                &[],
                18.0,
            )
            .child(
                text(fact.label.clone())
                    .font(type_::BODY)
                    .color(t.text)
                    .grow(1.0)
                    .shrink(),
            )
            .child(
                text(fact.value.clone())
                    .font(type_::BODY)
                    .color(t.text_secondary)
                    .shrink()
                    .wrap_anywhere(),
            ),
        );
    }
    list
}

fn option(form: &Form, i: usize, t: Theme) -> El {
    let option = &form.options[i];
    let checked = form.selected.contains(&option.id);
    let mut words = col().grow(1.0).shrink().gap(2.0).child(
        text(option.label.clone())
            .font(type_::BODY)
            .color(t.text)
            .wrap_anywhere()
            .w_full(),
    );
    if !option.detail.is_empty() {
        words = words.child(
            text(option.detail.clone())
                .font(type_::LABEL)
                .color(t.text_secondary)
                .wrap_anywhere()
                .w_full(),
        );
    }
    with_icon(
        t,
        row()
            .key(option.id.clone())
            .role("switch")
            .label(option.label.clone())
            .checked(checked)
            .focusable(true)
            .on_press(move |s: &mut Form| s.toggle(i))
            .py(10.0)
            .gap(12.0)
            .center_y()
            .radius(6.0)
            .hover(t.control_off)
            .press(t.press),
        &option.icon,
        &[],
        18.0,
    )
    .child(words)
    .child(switch(checked, t))
}

fn view(form: &Form, cx: &mut Cx<Form>) -> El {
    let t = theme(cx.system_dark());
    let mut list = col().gap(0.0).shrink_by(0.0);
    if !form.facts.is_empty() {
        list = list.child(group("can", "Included", t)).child(facts(form, t));
    }
    let mut first = true;
    for (i, choice) in form.options.iter().enumerate() {
        if !form.visible(choice) {
            continue;
        }
        if choice.id == "share" {
            list = list.child(group("future", "Future agents", t));
            first = true;
        } else if i == 0 {
            list = list.child(group("extra", "Also allow", t));
        }
        if !first {
            list = list.child(rule(t));
        }
        first = false;
        list = list.child(option(form, i, t));
    }
    let sharing = form.selected.contains("share");
    let shared = form
        .options
        .iter()
        .filter(|option| {
            option.requires.iter().any(|id| id == "share") && form.selected.contains(&option.id)
        })
        .count();
    let incomplete = sharing && shared == 0;
    let summary = if incomplete {
        "Choose what to share".to_owned()
    } else {
        form.footnote.clone()
    };
    col()
        .key("approval")
        .role("window")
        .fill(t.bg)
        .child(header(form, t))
        .child(scroll("review").child(list))
        .child(rule(t))
        .child(
            row()
                .px(22.0)
                .py(14.0)
                .center_y()
                .gap(8.0)
                .child(
                    text(summary)
                        .font(type_::LABEL)
                        .color(t.text_secondary)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                )
                .child(button(
                    "cancel",
                    "Cancel",
                    false,
                    t,
                    |_: &mut Form, tx: &mut Tx| tx.quit(),
                ))
                .child(if incomplete {
                    row()
                        .px(11.0)
                        .h(31.0)
                        .center()
                        .radius(8.0)
                        .fill(t.control_off)
                        .child(
                            text(form.submit.clone())
                                .font(type_::LABEL)
                                .color(t.text_secondary),
                        )
                } else {
                    button(
                        "confirm",
                        &form.submit,
                        true,
                        t,
                        |s: &mut Form, tx: &mut Tx| {
                            super::send(serde_json::json!(s.selected));
                            tx.quit();
                        },
                    )
                }),
        )
}

pub(super) fn run() {
    let mut line = String::new();
    if std::io::stdin().read_line(&mut line).is_err() {
        return;
    }
    let form = match serde_json::from_str::<Form>(&line) {
        Ok(form) => form,
        Err(error) => {
            eprintln!("hither-ui: invalid approval form: {error}");
            return;
        }
    };
    AppSpec::without_init("Hither · Review access", (540.0, 660.0), view)
        .with_state(form)
        .run();
}
