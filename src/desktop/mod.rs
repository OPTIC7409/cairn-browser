//! Desktop controller. Only the trusted host has these two anonymous pipes.
//! No listener, local web server, renderer credentials or persistent profile.
use crate::{
    layout::Layout,
    policy, scan,
    session::{origin_for, Activity, LinkReview, Permissions},
};
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use url::Url;

mod files;
mod navigation;
mod workspace;

#[cfg(any(target_os = "linux", target_os = "windows", feature = "desktop-host"))]
mod launcher;
#[cfg(any(target_os = "linux", target_os = "windows", feature = "desktop-host"))]
pub use launcher::*;

pub fn serve() -> io::Result<()> {
    exchange(io::stdin().lock(), io::BufWriter::new(io::stdout().lock()))
}

fn exchange(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut browser = Browser::new();
    let mut line = Vec::new();
    loop {
        line.clear();
        if (&mut input).take(256 * 1024).read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        if line.last() != Some(&b'\n') {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let msg = serde_json::from_slice(&line);
        zeroize::Zeroize::zeroize(&mut line);
        let result = browser.handle(msg?);
        serde_json::to_writer(&mut output, &result)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
}

struct Tab {
    id: u64,
    isolated: bool,
    revision: u64,
    url: String,
    document: String,
    title: String,
    loading: bool,
    error: Option<&'static str>,
    back: bool,
    forward: bool,
    zoom: u16,
    review: Option<LinkReview>,
    activity: Activity,
}
impl Tab {
    fn blank(id: u64, isolated: bool) -> Self {
        Self {
            id,
            isolated,
            revision: 0,
            url: String::new(),
            document: String::new(),
            title: String::new(),
            loading: false,
            error: None,
            back: false,
            forward: false,
            zoom: 100,
            review: None,
            activity: Activity::default(),
        }
    }
    fn ready(&self) -> bool {
        !self.document.is_empty() && self.document == self.url && self.error.is_none()
    }
    fn origin(&self) -> Option<String> {
        origin_for(&self.url)
    }
    fn summary(&self) -> Value {
        let origin = self.origin();
        let label = if self.url.is_empty() {
            if self.isolated {
                "Isolated tab"
            } else {
                "New tab"
            }
        } else if self.ready() && !self.title.is_empty() {
            &self.title
        } else {
            origin.as_deref().unwrap_or("Loading…")
        };
        json!({"id":self.id,"revision":self.revision,"isolated":self.isolated,"home":self.url.is_empty(),
             "ready":self.ready(),"title":label,"origin":origin,"error":self.error})
    }
}

struct Browser {
    tabs: Vec<Tab>,
    active: usize,
    serial: u64,
    session: u64,
    permissions: Permissions,
    panel: Option<&'static str>,
    finding: bool,
    editing: bool,
    dragging: bool,
    pair: Option<[u64; 2]>,
    layout: Layout,
    size: [f64; 2],
    effects: Vec<Value>,
    files: files::Transfers,
}

impl Browser {
    fn new() -> Self {
        Self {
            tabs: vec![Tab::blank(1, false)],
            active: 0,
            serial: 1,
            session: 1,
            permissions: Permissions::default(),
            panel: None,
            finding: false,
            editing: false,
            dragging: false,
            pair: None,
            layout: Layout::default(),
            size: [1210., 810.],
            effects: vec![],
            files: files::Transfers::default(),
        }
    }
    fn tab(&self) -> &Tab {
        &self.tabs[self.active]
    }
    fn index(&self, id: u64) -> Option<usize> {
        self.tabs.iter().position(|t| t.id == id)
    }
    fn live(&self, msg: &Value) -> Option<usize> {
        let i = self.index(msg[1].as_u64()?)?;
        (msg[2].as_u64()? == self.tabs[i].revision).then_some(i)
    }
    fn next_id(&mut self) -> u64 {
        self.serial += 1;
        self.serial
    }
    fn notice(&mut self, msg: &str) {
        self.effects.push(json!(["notice", msg]));
    }
    fn view(&self) -> Value {
        let t = self.tab();
        let origin = t.origin().unwrap_or_default();
        let access = self.permissions.get(&origin);
        let inspector = self
            .panel
            .is_some_and(|name| !matches!(name, "review" | "confirm"));
        let layout = self.layout_for_export();
        let geometry = layout.geometry(
            self.size[0],
            self.size[1],
            self.pair.is_some(),
            self.finding,
            self.editing,
            inspector,
        );
        json!({
            "session":self.session,"tabs":self.tabs.iter().map(Tab::summary).collect::<Vec<_>>(),
            "id":t.id,"isolated":t.isolated,"url":t.url,"origin":origin,"home":t.url.is_empty(),
            "error":t.error,"rules":"ready","loading":t.loading,"progress":if t.loading {45}else{100},
            "back":t.back,"forward":t.forward,"zoom":t.zoom,
            "finding":self.finding,"panel":self.panel,"layout":layout,"geometry":geometry,
            "pair":self.pair,"editing":self.editing,"dragging":self.dragging,
            "scripts":access.scripts,"assets":access.assets,"assetsReady":true,
            "permissions":self.permissions.list(),"activity":t.activity.items(),
            "review":t.review.as_ref().map(LinkReview::snapshot),"files":self.files.snapshot(),
        })
    }

    // Renderer messages always arrive inside an "ui" envelope. Native events
    // (file paths, document commits and network decisions) have a separate origin.
    fn handle(&mut self, mut msg: Value) -> Value {
        let mut answer = Value::Null;
        let mut changed = true;
        match msg[0].as_str().unwrap_or("") {
            "ui" => {
                let m = &msg[1];
                if m[0] == "preview" {
                    if let (Some(input), Some(seq)) = (m[1].as_str(), m[2].as_u64()) {
                        self.effects
                            .push(json!(["preview", seq, policy::preview(input)]));
                    }
                    changed = false;
                } else if let Some(action) = m[0].as_str() {
                    self.command(action, m[1].as_str().unwrap_or(""));
                }
            }
            "resize" => {
                if let (Some(w), Some(h)) = (msg[1].as_f64(), msg[2].as_f64()) {
                    self.size = [w.clamp(1., 65536.), h.clamp(1., 65536.)];
                }
            }
            "page" | "focus" | "error" | "downloaded" | "blocked" => {
                if let Some(i) = self.live(&msg) {
                    self.page(i, &msg);
                } else {
                    changed = false;
                }
            }
            "request" => {
                answer = json!({"allow":false});
                changed = false;
                if let Some(i) = self.live(&msg) {
                    (answer, changed) = self.request(i, &msg);
                }
            }
            "load-layout" | "save-layout" if msg[1] == self.session => self.layout_file(&msg),
            "reserve" | "download" | "upload" | "complete" | "save-to" | "key" | "poll" => {
                (answer, changed) = self.transfer_event(&mut msg);
            }
            _ => changed = false,
        }
        let effects = std::mem::take(&mut self.effects);
        let mut out = json!({"effects":effects,"answer":answer});
        if changed {
            out["state"] = self.view();
        }
        out
    }

    fn command(&mut self, action: &str, value: &str) {
        let i = self.active;
        let id = self.tab().id;
        match action {
            "new" | "isolated" => self.new_tab(action == "isolated"),
            "reset" => {
                let id = self.next_id();
                let size = self.size;
                *self = Self::new();
                self.session = id;
                self.serial = id;
                self.tabs[0].id = id;
                self.size = size;
                self.effects.push(json!(["reset"]));
            }
            "home" => self.home(i),
            "select" | "close" => {
                let target = if value.is_empty() {
                    Some(i)
                } else {
                    value.parse().ok().and_then(|id| self.index(id))
                };
                if let Some(index) = target {
                    if action == "close" {
                        self.close(index)
                    } else {
                        self.select(index);
                    }
                }
            }
            "next" => self.select((i + 1) % self.tabs.len()),
            "previous" => self.select((i + self.tabs.len() - 1) % self.tabs.len()),
            "go" => match policy::address(value) {
                Ok(url) => {
                    self.dismiss();
                    self.editing = false;
                    self.effects.push(json!(["submitted", ""]));
                    self.navigate(i, url, false);
                }
                Err(why) => self.notice(why),
            },
            "follow" => self.follow(value),
            "scripts" | "assets" | "revoke" => self.change_permission(action, value),
            "menu" => self.panel("menu"),
            "protections" => self.panel("protections"),
            "shortcuts" => self.panel("shortcuts"),
            "downloads" => self.panel("downloads"),
            "confirm" => self.panel("confirm"),
            "check" => {
                self.show("check");
                self.effects.push(json!(["check"]));
            }
            "dismiss" => self.dismiss(),
            "location" | "find" => {
                if action == "find" && !self.tab().ready() {
                    return;
                }
                self.dismiss();
                self.editing = false;
                self.finding = action == "find";
                self.effects.push(json!(["focus", action]));
            }
            "back" | "forward" | "stop" | "reload" => {
                if self.tab().url.is_empty() {
                    return;
                }
                self.dismiss();
                if action == "reload" && self.tab().error.is_some() {
                    if let Ok(url) = policy::remote(&self.tab().url) {
                        self.navigate(i, url, true);
                    }
                } else {
                    self.effects.push(json!(["page", id, action]));
                }
            }
            "match" | "reverse"
                if self.finding && !value.is_empty() && value.len() <= policy::MAX_INPUT =>
            {
                self.effects.push(json!(["page", id, action, value]));
            }
            "in" | "out" | "actual" if self.tab().ready() => {
                let zoom = &mut self.tabs[i].zoom;
                *zoom = match action {
                    "in" => (*zoom + 10).min(300),
                    "out" => (*zoom - 10).max(50),
                    _ => 100,
                };
                self.effects.push(json!(["page", id, "zoom", *zoom]));
            }
            "vt-key" | "vt-clear" | "file-delete" | "file-save" | "file-retry"
            | "upload-release" => self.file_command(action, value),
            _ => self.workspace(action, value),
        }
    }
}

#[cfg(test)]
mod tests;
