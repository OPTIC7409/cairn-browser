use super::*;
use url::Url;

pub(super) fn string(url: Option<Retained<NSURL>>) -> String {
    url.and_then(|u| u.absoluteString())
        .map(|v| v.to_string())
        .unwrap_or_default()
}

impl Delegate {
    pub(super) fn is_shell(&self, view: &WKWebView) -> bool {
        self.ivars()
            .shell
            .get()
            .is_some_and(|s| std::ptr::eq(&**s, view))
    }
    pub(super) fn for_view(&self, view: &WKWebView) -> Option<Rc<Tab>> {
        self.ivars()
            .tabs
            .borrow()
            .iter()
            .find(|tab| tab.view.get().is_some_and(|v| std::ptr::eq(&**v, view)))
            .cloned()
    }

    // Only the main shell owns a script handler. Even the second pane has a
    // standalone controller, with a choice of shared or isolated *memory* store.
    pub(super) fn create_view(
        &self,
        store: &WKWebsiteDataStore,
        scripts: bool,
        assets: bool,
    ) -> Option<Retained<WKWebView>> {
        let rules = self.list(assets).get()?.as_ref().ok()?;
        let mtm = self.mtm();
        unsafe {
            if store.isPersistent() {
                return None;
            }
            let config = WKWebViewConfiguration::new(mtm);
            config.setWebsiteDataStore(store);
            config.setAllowsInlinePredictions(false);
            config.userContentController().addContentRuleList(rules);
            config
                .defaultWebpagePreferences()
                .setAllowsContentJavaScript(scripts);
            config
                .preferences()
                .setJavaScriptCanOpenWindowsAutomatically(false);
            config.setAllowsAirPlayForMediaPlayback(false);
            config.setMediaTypesRequiringUserActionForPlayback(WKAudiovisualMediaTypes::All);
            let g = self.geometry();
            let frame = NSRect::new(NSPoint::ZERO, NSSize::new(g.first, g.height));
            let view = super::page::create(mtm, frame, &config);
            view.setUIDelegate(Some(ProtocolObject::from_ref(self)));
            view.setAllowsLinkPreview(false);
            view.setHidden(true);
            Some(view)
        }
    }
    fn make_page(&self, tab: &Tab, assets: bool) -> Option<Retained<WKWebView>> {
        let view = self.create_view(&tab.store, false, assets)?;
        unsafe {
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(self)));
            self.window().contentView()?.addSubview(&view);
        }
        tab.assets.set(assets);
        Some(view)
    }
    pub(super) fn permission(&self, feature: &str, origin: &str) {
        let s = self.ivars();
        if feature == "assets" && !matches!(s.relaxed.get(), Some(Ok(_))) {
            return self.ui("notice", "The optional resource rules are unavailable.");
        }
        // Require the exact origin the user was shown, including the port.
        let active = self.active();
        if feature != "revoke"
            && (active.origin().as_deref() != Some(origin)
                || !active.committed.get()
                || active.error.get().is_some()
                || active.view.get().is_none_or(|v| unsafe { v.isLoading() }))
        {
            return self.ui(
                "notice",
                "The site changed. Check the address before allowing access.",
            );
        }
        if s.permissions.borrow_mut().change(origin, feature).is_none() {
            return;
        }
        let snapshot = s.tabs.borrow().clone();
        for tab in snapshot {
            if tab.origin().as_deref() == Some(origin) {
                if let Ok(url) = policy::remote(&tab.url()) {
                    // Drop the outgoing document and its back-forward cache. Keep
                    // the same data store so a rule change need not sign anyone out.
                    if let Some(new) = self.rebuild(&tab) {
                        self.open(&new, url);
                    }
                }
            } else {
                // Never reuse a cached document with obsolete permissions.
                tab.changed.borrow_mut().insert(origin.to_owned());
            }
        }
        self.sync();
    }
    pub(super) fn follow(&self, choice: &str) {
        let s = self.ivars();
        if s.overlay.get() != Some("review") {
            return;
        }
        let tab = self.active();
        let Some(link) = tab.review.take() else {
            return;
        };
        self.dismiss();
        if tab.origin().as_deref() != Some(link.source.as_str()) {
            self.ui("notice", "The source page changed. Try the link again.");
            return self.sync();
        }
        let target = match choice {
            "same" => tab,
            "new" | "isolated" => {
                self.new_tab(choice == "isolated" || tab.isolated);
                self.active()
            }
            _ => return self.sync(),
        };
        target.requested_file.set(link.download);
        self.open(&target, link.url);
    }

    pub(super) unsafe fn navigation(
        &self,
        view: &WKWebView,
        action: &WKNavigationAction,
        prefs: &WKWebpagePreferences,
        decide: &DynBlock<dyn Fn(WKNavigationActionPolicy, NonNull<WKWebpagePreferences>)>,
    ) {
        use WKNavigationActionPolicy as Decision;
        let resolve = |decision| decide.call((decision, NonNull::from(prefs)));
        let request = action.request();
        let raw = string(request.URL());
        let target = action.targetFrame();
        if self.is_shell(view) {
            let initial = !self.ivars().ready.get()
                && raw == "about:blank"
                && target.is_some_and(|frame| frame.isMainFrame());
            resolve(if initial {
                Decision::Allow
            } else {
                Decision::Cancel
            });
            return;
        }
        prefs.setAllowsContentJavaScript(false);
        let Some(tab) = self.for_view(view) else {
            return resolve(Decision::Cancel);
        };
        if target.as_ref().is_some_and(|frame| !frame.isMainFrame()) {
            tab.event("Embedded frame blocked");
            return resolve(Decision::Cancel);
        }
        let Ok(url) = policy::remote(&raw) else {
            resolve(Decision::Cancel);
            tab.event("Non-HTTPS or unsupported address blocked");
            if tab.id == self.active().id {
                self.ui(
                    "notice",
                    "This link was blocked. Only HTTPS pages without credentials are allowed.",
                );
            }
            return;
        };
        let get = request
            .HTTPMethod()
            .is_some_and(|method| method.to_string() == "GET");
        let link = action.navigationType() == WKNavigationType::LinkActivated
            && action.sourceFrame().is_some_and(|f| f.isMainFrame())
            && get;
        let separate = target.is_none()
            || action
                .modifierFlags()
                .contains(NSEventModifierFlags::Command);
        let file = action.shouldPerformDownload();
        let requested_file = tab.requested_file.replace(false);
        if target.is_none() && !link {
            tab.event("New window blocked");
            return resolve(Decision::Cancel);
        }
        if link {
            let source = tab.document.borrow().clone();
            if origin_for(&source).is_none() {
                tab.event("Link from an unknown page blocked");
                return resolve(Decision::Cancel);
            }
            if let Some(review) = session::LinkReview::new(&source, &url, separate, file) {
                resolve(Decision::Cancel);
                if !view.isHidden() && tab.review.borrow().is_none() {
                    if let Some(i) = self.by_id(tab.id) {
                        self.ivars().active.set(i);
                    }
                    tab.review.replace(Some(review));
                    self.show("review");
                }
                return;
            }
            if separate {
                resolve(Decision::Cancel);
                self.new_tab(tab.isolated);
                self.active().requested_file.set(file);
                self.open(&self.active(), policy::clean(url));
                return;
            }
            if let Some(clean) = policy::fresh_link(&source, url.clone()) {
                resolve(Decision::Cancel);
                tab.requested_file.set(file);
                self.open(&tab, clean);
                return;
            }
        }
        if file || requested_file {
            if link || requested_file {
                resolve(Decision::Download);
            } else {
                resolve(Decision::Cancel);
            }
            return;
        }
        let origin = url.origin().ascii_serialization();
        let access = self.ivars().permissions.borrow().get(&origin);
        let stale = action.navigationType() == WKNavigationType::BackForward
            && tab.changed.borrow().contains(&origin);
        if tab.assets.get() != access.assets || stale {
            resolve(Decision::Cancel);
            if get {
                if let Some(new) = self.rebuild(&tab) {
                    self.open(&new, url);
                }
            } else {
                tab.event("Form stopped at a site permission boundary");
                self.ui(
                    "notice",
                    "This form crossed a resource permission boundary. No data was resubmitted.",
                );
            }
            return;
        }
        prefs.setAllowsContentJavaScript(access.scripts);
        tab.granted_scripts
            .replace(access.scripts.then_some(origin));
        tab.destination.replace(url.to_string());
        tab.error.set(None);
        resolve(Decision::Allow);
    }

    pub(super) unsafe fn response_policy(
        &self,
        view: &WKWebView,
        response: &WKNavigationResponse,
        decide: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>,
    ) {
        use WKNavigationResponsePolicy as Decision;
        let res = response.response();
        let raw = string(res.URL());
        if self.is_shell(view) {
            let ok = raw == "about:blank" && !self.ivars().ready.get() && response.isForMainFrame();
            return decide.call((if ok {
                Decision::Allow
            } else {
                Decision::Cancel
            },));
        }
        let Some(tab) = self.for_view(view) else {
            return decide.call((Decision::Cancel,));
        };
        if !response.isForMainFrame() {
            return decide.call((Decision::Cancel,));
        }
        let Some(origin) = origin_for(&raw) else {
            decide.call((Decision::Cancel,));
            return self.block(&tab, "Cairn blocked an unsupported response.");
        };
        let access = self.ivars().permissions.borrow().get(&origin);
        let wrong_scripts = tab
            .granted_scripts
            .borrow()
            .as_ref()
            .is_some_and(|site| *site != origin || !access.scripts);
        if (tab.assets.get() && !access.assets) || wrong_scripts {
            decide.call((Decision::Cancel,));
            return self.block(
                &tab,
                "The redirect changed site permissions. Open the destination directly to continue.",
            );
        }
        let disposition = res
            .downcast_ref::<NSHTTPURLResponse>()
            .and_then(|http| http.valueForHTTPHeaderField(ns_string!("Content-Disposition")))
            .map(|h| h.to_string())
            .unwrap_or_default();
        let mime = res.MIMEType().map(|s| s.to_string()).unwrap_or_default();
        if crate::scan::requires_review(&mime, &disposition, response.canShowMIMEType()) {
            decide.call((Decision::Download,));
        } else {
            decide.call((Decision::Allow,));
        }
    }
    pub(super) fn open(&self, tab: &Tab, url: Url) {
        let Some(dest) = NSURL::URLWithString(&NSString::from_str(url.as_str())) else {
            return self.block(tab, "WebKit could not read this address.");
        };
        let assets = self
            .ivars()
            .permissions
            .borrow()
            .get(&url.origin().ascii_serialization())
            .assets;
        if tab.view.get().is_some() && assets != tab.assets.get() {
            if let Some(new) = self.rebuild(tab) {
                new.requested_file.set(tab.requested_file.get());
                self.open(&new, url);
            }
            return;
        }
        if tab.view.get().is_none() {
            let Some(page) = self.make_page(tab, assets) else {
                return self.block(tab, "Privacy rules are unavailable. No request was sent.");
            };
            tab.view.set(page).unwrap();
        }
        *tab.destination.borrow_mut() = url.to_string();
        tab.error.set(None);
        tab.file_only.set(false);
        let same_document = policy::remote(&tab.document.borrow()).is_ok_and(|current| {
            current[..url::Position::AfterQuery] == url[..url::Position::AfterQuery]
        });
        tab.committed.set(same_document);
        let view = tab.view.get().unwrap();
        unsafe {
            let request = NSURLRequest::requestWithURL(&dest);
            #[cfg(feature = "ui-fixtures")]
            if url.as_str() == "https://cairn-fixture.invalid/" {
                let html = NSString::from_str(include_str!("../../tests/fixtures/local.html"));
                view.loadSimulatedRequest_responseHTMLString(&request, &html);
                self.sync();
                return;
            }
            view.loadRequest(&request);
        }
        self.sync();
    }
    fn block(&self, tab: &Tab, reason: &'static str) {
        tab.error.set(Some(reason));
        self.sync();
    }

    pub(super) fn did_commit(&self, view: &WKWebView) {
        if let Some(tab) = self.for_view(view) {
            let url = string(unsafe { view.URL() });
            if origin_for(&url).is_none() {
                return self.block(&tab, "This page did not have a valid HTTPS address.");
            }
            self.cancel_upload_for(view);
            tab.upload_copies.borrow_mut().clear();
            tab.generation.set(tab.generation.get().wrapping_add(1));
            tab.document.replace(url);
            tab.file_only.set(false);
            tab.committed.set(true);
            tab.error.set(None);
            self.sync();
            if self.active().id == tab.id
                && !view.isHidden()
                && !self.ivars().finding.get()
                && self.ivars().overlay.get().is_none()
            {
                self.window().makeFirstResponder(Some(view));
            }
        }
    }

    pub(super) fn load_error(&self, view: &WKWebView, error: &NSError) {
        // NSURLErrorCancelled and WebKitErrorFrameLoadInterruptedByPolicyChange
        // accompany stops, replaced requests and our own policy decisions.
        if matches!(error.code(), -999 | 102) {
            return;
        }
        if let Some(tab) = self.for_view(view) {
            let reason = match error.code() {
                -1206..=-1200 => "The secure connection failed. Check the address and certificate.",
                -1009 => "Your Mac appears to be offline. Check your connection and try again.",
                -1001 => "The connection timed out. Try again in a moment.",
                -1003 => "The host could not be found. Check the address and your connection.",
                _ => "The site did not load. Check your connection and the site’s HTTPS support.",
            };
            self.block(&tab, reason);
        }
    }
}
