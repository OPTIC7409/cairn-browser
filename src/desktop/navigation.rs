use super::*;

// Only fixed summaries cross into the activity panel. Never reflect an
// untrusted page's text, resource URL or headers as a browser notice.
const BLOCKS: &[&str] = &[
    "Non-HTTPS or unsupported address blocked",
    "Embedded frame blocked",
    "Background report blocked",
    "Direct file transfer blocked",
    "Request without a site blocked",
    "Website script blocked",
    "Socket request blocked",
    "Third-party resource blocked",
    "Unsupported redirect blocked",
    "File transfer could not be reviewed",
];

impl Browser {
    pub(super) fn navigate(&mut self, i: usize, url: Url, replace: bool) {
        self.open(i, url, replace, false);
    }
    fn open(&mut self, i: usize, url: Url, replace: bool, download: bool) {
        self.cancel_upload(self.tabs[i].id);
        let t = &mut self.tabs[i];
        if replace || t.revision == 0 {
            t.revision += 1;
            t.back = false;
            t.forward = false;
            t.document.clear();
            t.title.clear();
        }
        t.error = None;
        t.loading = true;
        t.review = None;
        t.url = url.to_string();
        self.effects
            .push(json!(["open", t.id, t.revision, t.url, t.zoom, download]));
    }
    pub(super) fn change_permission(&mut self, action: &str, origin: &str) {
        let tab = self.tab();
        if action != "revoke"
            && (!tab.ready() || tab.loading || tab.origin().as_deref() != Some(origin))
        {
            self.notice("The page changed. Review the current origin first.");
            return;
        }
        if self.permissions.change(origin, action).is_none() {
            return;
        }
        for i in 0..self.tabs.len() {
            let t = &self.tabs[i];
            if (t.origin().as_deref() == Some(origin)
                || origin_for(&t.document).as_deref() == Some(origin))
                && !t.url.is_empty()
            {
                if let Ok(url) = policy::remote(&t.url) {
                    self.navigate(i, url, true);
                }
            }
        }
    }
    pub(super) fn follow(&mut self, choice: &str) {
        let Some(review) = self.tabs[self.active].review.take() else {
            return;
        };
        self.dismiss();
        if !self.tab().ready() || self.tab().origin().as_deref() != Some(&review.source) {
            self.notice("The source page changed. Try the link again.");
            return;
        }
        match choice {
            "same" if !review.new_tab => {}
            "new" | "isolated" => self.new_tab(choice == "isolated" || self.tab().isolated),
            _ => return,
        }
        self.open(self.active, review.url, false, review.download);
    }

    // Gecko suspends top-level requests pending this decision. Source is the
    // committed document address, never a page-provided Referer.
    pub(super) fn request(&mut self, i: usize, msg: &Value) -> (Value, bool) {
        let deny = json!({"allow":false});
        if msg[4] != "mainFrame" {
            return (deny, false);
        }
        let t = &mut self.tabs[i];
        let Ok(url) = policy::remote(msg[3].as_str().unwrap_or_default()) else {
            t.activity
                .record("Non-HTTPS or unsupported address blocked");
            self.notice("Cairn blocked an unsupported address.");
            return (deny, true);
        };
        let intent = msg[6].as_str().unwrap_or_default();
        if matches!(intent, "link" | "new") {
            if !t.ready() || msg[5] != t.document {
                return (deny, false);
            }
            let new = intent == "new";
            let download = msg[7] == true;
            if let Some(review) = LinkReview::new(&t.document, &url, new, download) {
                t.review = Some(review);
                if i == self.active {
                    self.show("review");
                }
                return (deny, true);
            }
            let cleaned = policy::fresh_link(&t.document, url.clone());
            if new {
                let isolated = t.isolated;
                self.new_tab(isolated);
                self.open(self.active, cleaned.unwrap_or(url), false, download);
                return (deny, true);
            }
            if let Some(cleaned) = cleaned {
                self.open(i, cleaned, false, download);
                return (deny, true);
            }
        } else if !intent.is_empty() {
            return (deny, false);
        }
        t.review = None;
        t.url = url.to_string();
        t.loading = true;
        t.error = None;
        let id = t.id;
        self.cancel_upload(id);
        if i == self.active && self.panel == Some("review") {
            self.panel = None;
        }
        (json!({"allow":true}), true)
    }

    pub(super) fn page(&mut self, i: usize, msg: &Value) {
        if msg[0] == "focus" {
            if self.dragging || matches!(self.panel, Some("review" | "confirm")) {
                return;
            }
            if i == self.active
                || self
                    .pair
                    .is_some_and(|pair| pair.contains(&self.tabs[i].id))
            {
                self.active = i;
                if self.panel == Some("menu") {
                    self.dismiss();
                }
            }
            return;
        }
        let t = &mut self.tabs[i];
        match msg[0].as_str() {
            Some("error") => {
                t.loading = false;
                t.error = Some(if msg[3] == "stopped" {
                    "Loading stopped. Reload to try again."
                } else if msg[3] == "protection" {
                    "The browser could not apply the privacy controls. Reload to try again."
                } else {
                    "This page could not be opened securely. Check the address or try again."
                });
                t.review = None;
                if i == self.active && self.panel == Some("review") {
                    self.panel = None;
                }
            }
            Some("downloaded") => {
                t.url.clone_from(&t.document);
                t.loading = false;
                t.error = None;
            }
            Some("blocked") => {
                if let Some(reason) = BLOCKS.iter().find(|&&reason| msg[3] == reason) {
                    t.activity.record(reason);
                }
            }
            Some("page") => {
                let info = &msg[3];
                let Some(url) = info["url"].as_str().and_then(|s| policy::remote(s).ok()) else {
                    return;
                };
                if t.origin().as_deref() != Some(&url.origin().ascii_serialization()) {
                    return;
                }
                t.document = url.to_string();
                t.url.clone_from(&t.document);
                t.loading = info["loading"].as_bool().unwrap_or(false);
                t.back = info["back"].as_bool().unwrap_or(false);
                t.forward = info["forward"].as_bool().unwrap_or(false);
                t.title = info["title"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .filter(|c| !policy::unsafe_char(*c))
                    .take(120)
                    .collect();
                t.error = None;
            }
            _ => {}
        }
    }
}
