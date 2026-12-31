use super::navigation::string;
use super::*;
use std::collections::BTreeSet;

pub(super) struct Tab {
    pub id: u64,
    pub isolated: bool,
    pub store: Retained<WKWebsiteDataStore>,
    pub view: OnceCell<Retained<WKWebView>>,
    pub destination: RefCell<String>,
    pub error: Cell<Option<&'static str>>,
    pub committed: Cell<bool>,
    // Keep the address of the actual document separate from a provisional
    // destination. A download never commits a replacement page.
    pub document: RefCell<String>,
    pub file_only: Cell<bool>,
    pub generation: Cell<u64>,
    pub upload_copies: RefCell<Vec<tempfile::TempDir>>,
    pub assets: Cell<bool>,
    pub granted_scripts: RefCell<Option<String>>,
    pub changed: RefCell<BTreeSet<String>>,
    pub review: RefCell<Option<session::LinkReview>>,
    pub activity: RefCell<session::Activity>,
    pub requested_file: Cell<bool>,
}

impl Tab {
    fn new(id: u64, isolated: bool, store: Retained<WKWebsiteDataStore>) -> Self {
        Self {
            id,
            isolated,
            store,
            view: OnceCell::new(),
            destination: RefCell::default(),
            error: Cell::default(),
            committed: Cell::default(),
            document: RefCell::default(),
            file_only: Cell::default(),
            generation: Cell::default(),
            upload_copies: RefCell::default(),
            assets: Cell::default(),
            granted_scripts: RefCell::default(),
            changed: RefCell::default(),
            review: RefCell::default(),
            activity: RefCell::default(),
            requested_file: Cell::default(),
        }
    }
    fn discard(&self, owner: &Delegate) {
        if let Some(view) = self.view.get() {
            owner.cancel_upload_for(view);
            unsafe {
                view.setNavigationDelegate(None);
                view.setUIDelegate(None);
                view.stopLoading();
            }
            view.removeFromSuperview();
        }
        self.upload_copies.borrow_mut().clear();
    }
    fn is_home(&self) -> bool {
        self.view.get().is_none() || self.file_only.get()
    }
    pub fn url(&self) -> String {
        if self.committed.get() && self.error.get().is_none() {
            return self.document.borrow().clone();
        }
        self.destination.borrow().clone()
    }
    fn refresh_address(&self) {
        let Some(view) = self
            .view
            .get()
            .filter(|_| self.committed.get() && self.error.get().is_none())
        else {
            return;
        };
        unsafe {
            if !view.isLoading() {
                // Fragment and history API changes can occur without didCommit.
                // Only a commit may change the displayed document's origin.
                let url = string(view.URL());
                if url != *self.document.borrow()
                    && origin_for(&url).is_some_and(|o| Some(o) == self.origin())
                {
                    self.document.replace(url);
                }
            }
        }
    }
    pub fn origin(&self) -> Option<String> {
        origin_for(&self.url())
    }
    pub fn event(&self, msg: &'static str) {
        self.activity.borrow_mut().record(msg);
    }
    fn label(&self) -> String {
        if self.error.get().is_some() {
            return "Page unavailable".into();
        }
        if let Some(view) = self.view.get().filter(|_| !self.file_only.get()) {
            if let Some(title) = unsafe { view.title() }.filter(|_| self.committed.get()) {
                let s: String = title
                    .to_string()
                    .chars()
                    .filter(|c| !policy::unsafe_char(*c))
                    .take(120)
                    .collect();
                if !s.trim().is_empty() {
                    return s;
                }
            }
            if let Ok(url) = policy::remote(&self.url()) {
                return url.host_str().unwrap_or("Loading…").into();
            }
        }
        if self.isolated {
            "Isolated tab"
        } else {
            "New tab"
        }
        .into()
    }
}

impl Delegate {
    pub(super) fn active(&self) -> Rc<Tab> {
        self.ivars().tabs.borrow()[self.ivars().active.get()].clone()
    }
    pub(super) fn by_id(&self, id: u64) -> Option<usize> {
        self.ivars().tabs.borrow().iter().position(|t| t.id == id)
    }
    pub(super) fn session_store(&self, isolated: bool) -> Retained<WKWebsiteDataStore> {
        let make = || unsafe { WKWebsiteDataStore::nonPersistentDataStore(self.mtm()) };
        if isolated {
            return make();
        }
        self.ivars()
            .session_store
            .borrow_mut()
            .get_or_insert_with(make)
            .clone()
    }
    fn blank(&self, isolated: bool) -> Rc<Tab> {
        let id = self.ivars().next_id.get();
        self.ivars().next_id.set(id + 1);
        Rc::new(Tab::new(id, isolated, self.session_store(isolated)))
    }
    pub(super) fn new_tab(&self, isolated: bool) {
        let state = self.ivars();
        let index = state.tabs.borrow().len();
        let tab = self.blank(isolated);
        state.tabs.borrow_mut().push(tab);
        self.select(index);
    }
    pub(super) fn dismiss(&self) {
        let state = self.ivars();
        if state.overlay.get() == Some("review") {
            self.active().review.take();
        }
        state.check.take();
        state.overlay.set(None);
        state.finding.set(false);
    }
    pub(super) fn show(&self, panel: &'static str) {
        let state = self.ivars();
        if state.overlay.get() == Some("review") && panel != "review" {
            self.active().review.take();
        }
        state.overlay.set(Some(panel));
        state.editing.set(false);
        state.dragging.set(false);
        state.finding.set(false);
        self.window().makeFirstResponder(Some(self.shell()));
        self.sync();
        if panel == "check" {
            self.start_check();
        }
    }
    pub(super) fn select(&self, index: usize) {
        let state = self.ivars();
        if index >= state.tabs.borrow().len() {
            return;
        }
        let previous = state.active.get();
        if let Some(mut pair) = state.split.get() {
            let target = state.tabs.borrow()[index].id;
            if !pair.contains(&target) {
                let slot = usize::from(pair[1] == self.active().id);
                pair[slot] = target;
                state.split.set(Some(pair));
            }
        }
        if previous != index || state.overlay.get().is_some() {
            self.dismiss();
        }
        state.active.set(index);
        state.finding.set(false);
        if !state.ready.get() {
            return;
        }
        let tab = self.active();
        if tab.review.borrow().is_some() {
            return self.show("review");
        }
        self.sync();
        if let Some(view) = tab.view.get().filter(|v| !v.isHidden()) {
            self.window().makeFirstResponder(Some(view));
        } else {
            self.window().makeFirstResponder(Some(self.shell()));
            if !state.editing.get() {
                self.ui("focus", "search");
            }
        }
    }
    // Swap WebKit views without changing the stable tab ID, storage compartment or split placement.
    pub(super) fn rebuild(&self, old: &Tab) -> Option<Rc<Tab>> {
        let index = self.by_id(old.id)?;
        let new = Rc::new(Tab::new(old.id, old.isolated, old.store.clone()));
        new.activity.replace(old.activity.take());
        self.ivars().tabs.borrow_mut()[index] = new.clone();
        old.discard(self);
        Some(new)
    }
    pub(super) fn home(&self, index: usize) {
        let state = self.ivars();
        let tab = self.blank(state.tabs.borrow()[index].isolated);
        let old = std::mem::replace(&mut state.tabs.borrow_mut()[index], tab.clone());
        if let Some(mut pair) = state.split.get() {
            for id in &mut pair {
                if *id == old.id {
                    *id = tab.id;
                }
            }
            state.split.set(Some(pair));
        }
        old.discard(self);
        self.select(index);
    }
    fn close_tab(&self, index: usize) {
        let state = self.ivars();
        let n = state.tabs.borrow().len();
        if index >= n {
            return;
        }
        self.dismiss();
        if n == 1 {
            return self.home(index);
        }
        let removed = state.tabs.borrow_mut().remove(index);
        let active = state.active.get();
        let mut next = if active > index {
            active - 1
        } else {
            active.min(n - 2)
        };
        if let Some(pair) = state.split.get().filter(|pair| pair.contains(&removed.id)) {
            state.split.set(None);
            let other = if pair[0] == removed.id {
                pair[1]
            } else {
                pair[0]
            };
            if let Some(i) = self.by_id(other) {
                next = i;
            }
        }
        state.active.set(next);
        removed.discard(self);
        self.select(next);
    }
    fn reset(&self) {
        let state = self.ivars();
        self.dismiss();
        state.editing.set(false);
        state.dragging.set(false);
        state.split.set(None);
        state.session_store.take();
        state.permissions.take();
        state.layout.take();
        self.clear_transfers();
        let old = state.tabs.replace(vec![self.blank(false)]);
        state.active.set(0);
        for tab in old {
            tab.discard(self);
        }
        self.reload_shell();
        self.window().makeFirstResponder(Some(self.shell()));
    }
    pub(super) fn ui(&self, kind: &str, value: &str) {
        if self.ivars().ready.get() {
            self.evaluate(&format!("window.receive({},{})", json!(kind), json!(value)));
        }
    }
    fn evaluate(&self, script: &str) {
        unsafe {
            self.shell()
                .evaluateJavaScript_completionHandler(&NSString::from_str(script), None);
        }
    }
    pub(super) fn sync(&self) {
        let s = self.ivars();
        if !s.ready.get() {
            return;
        }
        #[cfg(feature = "ui-fixtures")]
        {
            let w = self.window();
            let f = w.frame();
            let label = NSString::from_str(&format!(
                "Cairn Preview ({:.0}, {:.0}) {:.0}×{:.0}",
                f.origin.x, f.origin.y, f.size.width, f.size.height
            ));
            if w.title() != label {
                w.setTitle(&label);
            }
        }
        let tab = self.active();
        let view = tab.view.get().filter(|_| !tab.file_only.get());
        let geometry = self.geometry();
        let mut labels = vec![];
        let tabs = s.tabs.borrow().clone();
        for item in tabs {
            item.refresh_address();
            self.position(&item, &geometry);
            labels.push(json!({"id":item.id,"title":item.label(),"home":item.is_home(),
                "isolated":item.isolated,"origin":item.origin(),"error":item.error.get(),"ready":item.committed.get()}));
        }
        let rules = match s.rules.get() {
            None => "starting",
            Some(Ok(_)) => "ready",
            Some(Err(_)) => "failed",
        };
        let origin = tab.origin().unwrap_or_default();
        let access = s.permissions.borrow().get(&origin);
        let review = tab
            .review
            .borrow()
            .as_ref()
            .map(session::LinkReview::snapshot);
        let snapshot=unsafe{json!({
            "tabs":labels,"id":tab.id,"isolated":tab.isolated,"url":tab.url(),"origin":origin,
            "home":view.is_none(),"error":tab.error.get(),"rules":rules,
            "loading":view.is_some_and(|v|v.isLoading()),
            "progress":view.map_or(0,|v|(v.estimatedProgress()*100.) as i32),
            "back":view.is_some_and(|v|v.canGoBack()),"forward":view.is_some_and(|v|v.canGoForward()),
            "zoom":view.map_or(100,|v|(v.pageZoom()*100.).round() as i32),
            "finding":s.finding.get(),"panel":s.overlay.get(),"layout":self.current_layout(),"geometry":geometry,
            "pair":s.split.get(),"editing":s.editing.get(),"dragging":s.dragging.get(),
            "scripts":access.scripts,"assets":access.assets,"assetsReady":matches!(s.relaxed.get(),Some(Ok(_))),
            "permissions":s.permissions.borrow().list(),"activity":tab.activity.borrow().items(),
            "review":review,"files":self.file_state(),
        })}.to_string();
        if *s.previous.borrow() != snapshot {
            self.evaluate(&format!("window.render({snapshot})"));
            s.previous.replace(snapshot);
        }
    }
    pub(super) fn message_from_ui(&self, body: &str) {
        if body.len() > 128 * 1024 {
            return;
        }
        let Ok(msg) = serde_json::from_str::<Value>(body) else {
            return;
        };
        if msg[0] == "preview" {
            if let (Some(input), Some(serial)) = (msg[1].as_str(), msg[2].as_u64()) {
                let preview = json!(policy::preview(input));
                self.evaluate(&format!("window.preview({serial},{preview})"));
            }
        } else if let Some(action) = msg[0].as_str() {
            self.command(action, msg[1].as_str().unwrap_or(""));
        }
    }
    pub(super) fn command(&self, action: &str, value: &str) {
        let s = self.ivars();
        if !s.ready.get() {
            return;
        }
        let tab = self.active();
        let index = s.active.get();
        let n = s.tabs.borrow().len();
        match action {
            "title-region" => return self.title_region(value),
            "new" | "isolated" => return self.new_tab(action == "isolated"),
            "reset" => return self.reset(),
            "home" => return self.home(index),
            "select" | "close" => {
                let target = if value.is_empty() {
                    Some(index)
                } else {
                    value.parse().ok().and_then(|id| self.by_id(id))
                };
                if let Some(i) = target {
                    if action == "select" {
                        self.select(i)
                    } else {
                        self.close_tab(i)
                    }
                }
                return;
            }
            "next" => return self.select((index + 1) % n),
            "previous" => return self.select((index + n - 1) % n),
            "go" => match policy::address(value) {
                Ok(url) if matches!(s.rules.get(), Some(Ok(_))) => {
                    self.dismiss();
                    s.editing.set(false);
                    self.ui("submitted", "");
                    return self.open(&tab, url);
                }
                Ok(_) => self.ui("notice", "Privacy rules unavailable. No request was sent."),
                Err(reason) => self.ui("notice", reason),
            },
            "follow" => return self.follow(value),
            "scripts" | "assets" | "revoke" => return self.permission(action, value),
            "protections" | "shortcuts" | "menu" | "downloads"
                if s.overlay.get() == Some(action) =>
            {
                self.dismiss()
            }
            "protections" => return self.show("protections"),
            "shortcuts" => return self.show("shortcuts"),
            "confirm" => return self.show("confirm"),
            "menu" => return self.show("menu"),
            "check" => return self.show("check"),
            "downloads" => return self.show("downloads"),
            "layout" | "defaults" | "edit" | "drag" | "reorder" | "split" | "split-at"
            | "load-layout" | "save-layout" | "swap" => {
                self.workspace(action, value);
            }
            "vt-key" | "vt-clear" | "file-delete" | "file-save" | "file-retry"
            | "upload-release" => self.file_command(action, value),
            "location" | "find" => {
                if action == "find" && (!tab.committed.get() || tab.error.get().is_some()) {
                    return;
                }
                self.dismiss();
                s.editing.set(false);
                s.finding.set(action == "find");
                self.window().makeFirstResponder(Some(self.shell()));
                self.sync();
                self.ui("focus", action);
                return;
            }
            "dismiss" => {
                self.dismiss();
            }
            _ => {
                if s.overlay.get() != Some("menu") || !matches!(action, "in" | "out" | "actual") {
                    self.dismiss();
                }
                let Some(view) = tab.view.get() else {
                    self.sync();
                    return;
                };
                unsafe {
                    match action {
                        "back" if view.canGoBack() => {
                            view.goBack();
                        }
                        "forward" if view.canGoForward() => {
                            view.goForward();
                        }
                        "reload" => {
                            if tab.error.get().is_some() || !tab.committed.get() {
                                if let Ok(url) = policy::remote(&tab.url()) {
                                    self.open(&tab, url);
                                }
                            } else {
                                view.reload();
                            }
                        }
                        "stop" => {
                            view.stopLoading();
                            if !tab.committed.get() {
                                tab.error.set(Some("Loading stopped. Reload to try again."));
                            }
                        }
                        "in" => view.setPageZoom((view.pageZoom() + 0.1).min(3.)),
                        "out" => view.setPageZoom((view.pageZoom() - 0.1).max(0.5)),
                        "actual" => view.setPageZoom(1.),
                        "match" | "reverse" => {
                            s.finding.set(true);
                            let config = WKFindConfiguration::new(self.mtm());
                            config.setBackwards(action == "reverse");
                            config.setWraps(true);
                            let owner = self.retain();
                            let id = tab.id;
                            let done = RcBlock::new(move |result: NonNull<WKFindResult>| {
                                if owner.active().id == id && !result.as_ref().matchFound() {
                                    owner.ui("notice", "No matches on this page.");
                                }
                            });
                            view.findString_withConfiguration_completionHandler(
                                &NSString::from_str(value),
                                Some(&config),
                                &done,
                            );
                        }
                        _ => {}
                    }
                }
            }
        }
        self.sync();
    }
}
