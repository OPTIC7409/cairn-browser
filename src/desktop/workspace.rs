use super::*;
use std::{fs::OpenOptions, io::Write, path::Path};

impl Browser {
    pub(super) fn dismiss(&mut self) {
        self.tabs[self.active].review = None;
        if self.finding {
            self.effects
                .push(json!(["page", self.tab().id, "end-find"]));
        }
        self.finding = false;
        self.panel = None;
    }
    pub(super) fn show(&mut self, name: &'static str) {
        if name != "review" {
            self.dismiss();
        }
        self.finding = false;
        self.editing = false;
        self.dragging = false;
        self.panel = Some(name);
        self.effects.push(json!(["shell"]));
    }
    pub(super) fn panel(&mut self, name: &'static str) {
        if self.panel == Some(name) {
            self.dismiss();
        } else {
            self.show(name);
        }
    }
    pub(super) fn select(&mut self, index: usize) {
        let target = self.tabs[index].id;
        let old = self.tab().id;
        if let Some(pair) = &mut self.pair {
            if !pair.contains(&target) {
                pair[usize::from(pair[1] == old)] = target;
            }
        }
        self.dismiss();
        self.active = index;
        if self.tab().review.is_some() {
            self.show("review");
        } else if !self.editing {
            if self.tab().ready() {
                self.effects.push(json!(["page", target, "focus"]));
            } else if self.tab().url.is_empty() {
                self.effects.push(json!(["focus", "search"]));
            } else {
                self.effects.push(json!(["shell"]));
            }
        }
    }
    pub(super) fn new_tab(&mut self, isolated: bool) {
        let id = self.next_id();
        self.tabs.push(Tab::blank(id, isolated));
        self.select(self.tabs.len() - 1);
    }
    pub(super) fn home(&mut self, i: usize) {
        let id = self.next_id();
        let t = &self.tabs[i];
        let (old, isolated) = (t.id, t.isolated);
        self.cancel_upload(old);
        self.tabs[i] = Tab::blank(id, isolated);
        if let Some(pair) = &mut self.pair {
            for p in pair.iter_mut().filter(|p| **p == old) {
                *p = id;
            }
        }
        self.select(i);
    }
    pub(super) fn close(&mut self, i: usize) {
        if self.tabs.len() == 1 {
            self.home(0);
            return;
        }
        let current = self.tab().id;
        let closed = self.tabs[i].id;
        self.cancel_upload(closed);
        self.dismiss();
        self.tabs.remove(i);
        let mut next = self.index(current).unwrap_or(i.min(self.tabs.len() - 1));
        if let Some([a, b]) = self.pair.filter(|pair| pair.contains(&closed)) {
            self.pair = None;
            if let Some(other) = self.index(if a == closed { b } else { a }) {
                next = other;
            }
        }
        self.active = next;
        self.select(next);
    }
    pub(super) fn layout_for_export(&self) -> Layout {
        Layout {
            split: self.pair.is_some(),
            ..self.layout.clone()
        }
    }
    fn split(&mut self, enabled: bool) {
        if !enabled {
            self.pair = None;
            return;
        }
        if self.pair.is_some() {
            return;
        }
        let current = self.tab().id;
        if self.tabs.len() == 1 {
            self.new_tab(self.tab().isolated);
        }
        if let Some(other) = self.tabs.iter().rev().find(|t| t.id != current) {
            self.pair = Some([current, other.id]);
        }
    }
    pub(super) fn workspace(&mut self, action: &str, value: &str) {
        match action {
            "drag" => self.dragging = value == "start",
            "layout" => match Layout::parse(value.as_bytes()) {
                Ok(layout) => self.layout = layout,
                Err(_) => self.notice("The layout could not be applied."),
            },
            "edit" => {
                self.dismiss();
                self.dragging = false;
                self.editing = !self.editing;
                self.effects.push(json!(["shell"]));
            }
            "defaults" => {
                self.layout = Layout::default();
                self.pair = None;
            }
            "save-layout" | "load-layout" => self.effects.push(json!([action, self.session])),
            "reorder" => {
                if let Ok([from, to]) = serde_json::from_str::<[u64; 2]>(value) {
                    if let (Some(i), Some(j)) = (self.index(from), self.index(to)) {
                        let active = self.tab().id;
                        let tab = self.tabs.remove(i);
                        self.tabs.insert(j, tab);
                        self.active = self.index(active).unwrap();
                    }
                }
            }
            "split" => {
                self.dismiss();
                self.split(self.pair.is_none());
            }
            "split-at" => {
                let Ok([id, side]) = serde_json::from_str::<[u64; 2]>(value) else {
                    return;
                };
                let Some(i) = self.index(id).filter(|_| side <= 1) else {
                    return;
                };
                let other = if self.tab().id != id {
                    Some(self.tab().id)
                } else {
                    self.tabs.iter().rev().find(|t| t.id != id).map(|t| t.id)
                };
                if let Some(b) = other {
                    self.pair = Some(if side == 0 { [id, b] } else { [b, id] });
                    self.select(i);
                } else {
                    self.notice("Open a second tab to split the view.");
                }
            }
            "swap" => {
                if let Some(pair) = &mut self.pair {
                    pair.swap(0, 1);
                }
            }
            _ => {}
        }
    }

    pub(super) fn layout_file(&mut self, msg: &Value) {
        let Some(path) = msg[2].as_str().map(Path::new) else {
            return;
        };
        if msg[0] == "load-layout" {
            match scan::open_regular(path).and_then(Layout::parse) {
                Ok(layout) => {
                    self.split(layout.split);
                    self.layout = layout;
                    self.notice("Layout loaded for this session.");
                }
                Err(_) => self.notice("Invalid layout. Your current layout is unchanged."),
            }
        } else {
            let bytes = serde_json::to_vec_pretty(&self.layout_for_export()).unwrap();
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let saved = options
                .open(path)
                .and_then(|mut f| f.write_all(&bytes))
                .is_ok();
            self.notice(if saved {
                "Layout saved."
            } else {
                "Choose a new file for your layout."
            });
        }
    }
}
