//! AppKit calls these delegates on the main thread. Never hold a mutable borrow of
//! the tab collection across WebKit calls, which can re-enter the delegate.
use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadOnly, Message};
use objc2_app_kit::*;
use objc2_foundation::*;
use objc2_web_kit::*;
use std::cell::{Cell, OnceCell, RefCell};
use std::rc::Rc;

use crate::{layout, policy, session};
use serde_json::{json, Value};
use session::origin_for;
use std::ptr::NonNull;
mod browser;
mod checks;
mod files;
mod menu;
mod navigation;
mod page;
mod titlebar;
mod workspace;
use browser::Tab;

#[derive(Default)]
struct State {
    window: OnceCell<Retained<NSWindow>>,
    shell: OnceCell<Retained<WKWebView>>,
    title_space: OnceCell<Retained<NSView>>,
    ready: Cell<bool>,
    rules: OnceCell<Result<Retained<WKContentRuleList>, ()>>,
    tabs: RefCell<Vec<Rc<Tab>>>,
    active: Cell<usize>,
    next_id: Cell<u64>,
    overlay: Cell<Option<&'static str>>,
    editing: Cell<bool>,
    dragging: Cell<bool>,
    split: Cell<Option<[u64; 2]>>,
    session_store: RefCell<Option<Retained<WKWebsiteDataStore>>>,
    permissions: RefCell<session::Permissions>,
    relaxed: OnceCell<Result<Retained<WKContentRuleList>, ()>>,
    layout: RefCell<layout::Layout>,
    transfers: files::Transfers,
    finding: Cell<bool>,
    check: RefCell<Option<checks::Check>>,
    previous: RefCell<String>,
}

// SAFETY: NSObject has no subclass requirements. Selectors implement the signatures
// of the corresponding public protocols, with delegate and views kept on the main thread.
define_class!(
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = State]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSApplicationDelegate for Delegate {
        #[unsafe(method(applicationDidFinishLaunching:))]
        fn launch(&self, _: &NSNotification) { self.start(); }
        #[unsafe(method(applicationWillTerminate:))]
        fn terminate(&self, _: &NSNotification) { self.clear_transfers(); }
    }

    unsafe impl NSWindowDelegate for Delegate {
        #[unsafe(method(windowDidResize:))]
        fn resized(&self, _: &NSNotification) { self.sync(); }
        #[unsafe(method(windowWillClose:))]
        fn close_window(&self, _: &NSNotification) {
            NSApplication::sharedApplication(self.mtm()).terminate(None)
        }
    }

    unsafe impl WKScriptMessageHandler for Delegate {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        unsafe fn message(&self, _: &WKUserContentController, msg: &WKScriptMessage) {
            // Only the embedded shell has a handler. Also check the sending view and frame.
            if !msg.frameInfo().isMainFrame() || !msg.webView().is_some_and(|v| self.is_shell(&v)) {
                return;
            }
            if let Ok(body) = msg.body().downcast::<NSString>() {
                self.message_from_ui(&body.to_string());
            }
        }
    }

    unsafe impl WKNavigationDelegate for Delegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:preferences:decisionHandler:))]
        unsafe fn action(&self, view: &WKWebView, action: &WKNavigationAction, prefs: &WKWebpagePreferences,
            decide: &DynBlock<dyn Fn(WKNavigationActionPolicy, NonNull<WKWebpagePreferences>)>) {
            self.navigation(view, action, prefs, decide);
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        unsafe fn action_download(&self, view:&WKWebView, _: &WKNavigationAction, download:&WKDownload) {
            self.attach_download(view,download);
        }
        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        unsafe fn response_download(&self, view:&WKWebView, _: &WKNavigationResponse, download:&WKDownload) {
            self.attach_download(view,download);
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        unsafe fn response(&self, view: &WKWebView, response: &WKNavigationResponse,
            decide: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>) {
            self.response_policy(view, response, decide);
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        unsafe fn committed(&self, view: &WKWebView, _: Option<&WKNavigation>) {
            self.did_commit(view);
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        unsafe fn finished(&self, view: &WKWebView, _: Option<&WKNavigation>) {
            if self.is_shell(view) {
                self.ivars().ready.set(true);
            }
            self.sync();
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        unsafe fn failed(&self, view: &WKWebView, _: Option<&WKNavigation>, err: &NSError) {
            self.load_error(view, err);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        unsafe fn interrupted(&self, view: &WKWebView, _: Option<&WKNavigation>, err: &NSError) {
            self.load_error(view, err);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        unsafe fn terminated(&self, view: &WKWebView) {
            if self.is_shell(view) {
                self.reload_shell();
            } else if let Some(tab) = self.for_view(view) {
                tab.error.set(Some("WebKit stopped this page. Reload to try again."));
                self.sync();
            }
        }
    }

    unsafe impl WKDownloadDelegate for Delegate {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        unsafe fn choose_destination(&self, download:&WKDownload, response:&NSURLResponse, name:&NSString, done:&DynBlock<dyn Fn(*mut NSURL)>) {
            self.stage_download(download, response, name, done);
        }

        #[unsafe(method(download:willPerformHTTPRedirection:newRequest:decisionHandler:))]
        unsafe fn download_redirect(&self, _: &WKDownload, _: &NSHTTPURLResponse, request:&NSURLRequest, done:&DynBlock<dyn Fn(WKDownloadRedirectPolicy)>) {
            let allowed = policy::remote(&navigation::string(request.URL())).is_ok();
            done.call((if allowed { WKDownloadRedirectPolicy::Allow } else { WKDownloadRedirectPolicy::Cancel },));
        }

        #[unsafe(method(downloadDidFinish:))]
        unsafe fn downloaded(&self, download:&WKDownload) { self.complete_download(download,true); }
        #[unsafe(method(download:didFailWithError:resumeData:))]
        unsafe fn download_failed(&self, download:&WKDownload,_:&NSError,_:Option<&NSData>) {
            self.complete_download(download,false);
        }
    }

    unsafe impl WKUIDelegate for Delegate {
        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        unsafe fn capture(&self, view: &WKWebView, _: &WKSecurityOrigin, _: &WKFrameInfo, _: WKMediaCaptureType,
            decide: &DynBlock<dyn Fn(WKPermissionDecision)>) {
            if let Some(tab) = self.for_view(view) { tab.event("Camera or microphone request denied"); }
            decide.call((WKPermissionDecision::Deny,));
        }

        #[unsafe(method(webView:requestDeviceOrientationAndMotionPermissionForOrigin:initiatedByFrame:decisionHandler:))]
        unsafe fn motion(&self, view: &WKWebView, _: &WKSecurityOrigin, _: &WKFrameInfo,
            decide: &DynBlock<dyn Fn(WKPermissionDecision)>) {
            if let Some(tab) = self.for_view(view) { tab.event("Device motion request denied"); }
            decide.call((WKPermissionDecision::Deny,));
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        unsafe fn upload(&self, view: &WKWebView, _: &WKOpenPanelParameters, frame: &WKFrameInfo,
            complete: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>) {
            self.choose_upload(view,frame,complete);
        }
    }

    impl Delegate {
        #[unsafe(method(tick:))]
        fn tick(&self, _: &NSTimer) { self.poll_transfer(); self.observe_focus(); self.sync(); self.poll_check(); }

        #[unsafe(method(command:))]
        fn menu_action(&self, item: &NSMenuItem) {
            self.command(menu::COMMANDS[item.tag() as usize].2, "");
        }
    }
);

impl Delegate {
    fn window(&self) -> &NSWindow {
        self.ivars().window.get().unwrap()
    }
    fn shell(&self) -> &WKWebView {
        self.ivars().shell.get().unwrap()
    }

    fn start(&self) {
        let mtm = self.mtm();
        let app = NSApplication::sharedApplication(mtm);
        app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
        menu::install(self, &app);
        NSWindow::setAllowsAutomaticWindowTabbing(false, mtm);
        // SAFETY: the retained NSWindow is owned by State for the lifetime of the app.
        unsafe {
            app.setAppearance(NSAppearance::appearanceNamed(NSAppearanceNameDarkAqua).as_deref());
            let style = NSWindowStyleMask::Titled
                | NSWindowStyleMask::Closable
                | NSWindowStyleMask::Miniaturizable
                | NSWindowStyleMask::Resizable
                | NSWindowStyleMask::FullSizeContentView;
            let rect = NSRect::new(NSPoint::ZERO, NSSize::new(1210., 810.));
            let window = NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                rect,
                style,
                NSBackingStoreType::Buffered,
                false,
            );
            window.setReleasedWhenClosed(false);
            window.setRestorable(false);
            window.setTitle(ns_string!("Cairn"));
            window.setTitleVisibility(NSWindowTitleVisibility::Hidden);
            window.setTitlebarAppearsTransparent(true);
            window.setContentMinSize(NSSize::new(820., 540.));
            window.setDelegate(Some(ProtocolObject::from_ref(self)));
            window.setBackgroundColor(Some(&NSColor::colorWithSRGBRed_green_blue_alpha(
                0.05, 0.07, 0.08, 1.,
            )));
            window.center();
            let root = window.contentView().unwrap();
            self.ivars().window.set(window).unwrap();

            let config = WKWebViewConfiguration::new(mtm);
            config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
            config.setAllowsInlinePredictions(false);
            config
                .userContentController()
                .addScriptMessageHandler_name(ProtocolObject::from_ref(self), ns_string!("cairn"));
            let shell = WKWebView::initWithFrame_configuration(
                WKWebView::alloc(mtm),
                root.bounds(),
                &config,
            );
            shell.setAutoresizingMask(
                NSAutoresizingMaskOptions::ViewWidthSizable
                    | NSAutoresizingMaskOptions::ViewHeightSizable,
            );
            shell.setNavigationDelegate(Some(ProtocolObject::from_ref(self)));
            shell.setUIDelegate(Some(ProtocolObject::from_ref(self)));
            shell.setAllowsLinkPreview(false);
            root.addSubview(&shell);
            self.ivars()
                .title_space
                .set(titlebar::install(&root))
                .unwrap();
            self.ivars().shell.set(shell).unwrap();
            self.new_tab(false);
            self.reload_shell();
            self.compile_rules(false);
            self.compile_rules(true);
            self.window().makeKeyAndOrderFront(None);
            #[allow(deprecated)]
            app.activateIgnoringOtherApps(true);
            // Includes title and same-document URL changes that do not trigger navigation events.
            let _ = NSTimer::scheduledTimerWithTimeInterval_target_selector_userInfo_repeats(
                0.2,
                self,
                sel!(tick:),
                None,
                true,
            );
        }
    }

    fn reload_shell(&self) {
        self.ivars().ready.set(false);
        self.ivars().previous.borrow_mut().clear();
        let html = include_str!("../../ui/generated/shell.html");
        unsafe {
            self.shell()
                .loadHTMLString_baseURL(&NSString::from_str(html), None);
        }
    }

    fn list(&self, relaxed: bool) -> &OnceCell<Result<Retained<WKContentRuleList>, ()>> {
        if relaxed {
            &self.ivars().relaxed
        } else {
            &self.ivars().rules
        }
    }

    fn compile_rules(&self, relaxed: bool) {
        let owner = self.retain();
        // SAFETY: the store retains the completion block and invokes it on the main thread.
        unsafe {
            let Some(store) = WKContentRuleListStore::defaultStore(self.mtm()) else {
                let _ = self.list(relaxed).set(Err(()));
                return;
            };
            let done = RcBlock::new(move |list: *mut WKContentRuleList, _: *mut NSError| {
                let result = Retained::retain(list).ok_or(());
                if result.is_err() {
                    eprintln!("Cairn could not compile the local content rules.");
                }
                let _ = owner.list(relaxed).set(result);
                owner.sync();
            });
            let (id, rules) = if relaxed {
                ("cairn-assets-v2", policy::ASSET_RULES)
            } else {
                ("cairn-strict-v2", policy::RULES)
            };
            store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
                Some(&NSString::from_str(id)),
                Some(&NSString::from_str(rules)),
                Some(&done),
            );
        }
    }
}

pub(super) fn run() {
    let mtm = MainThreadMarker::new().expect("AppKit must start on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    let alloc = Delegate::alloc(mtm).set_ivars(State::default());
    let delegate: Retained<Delegate> = unsafe { msg_send![super(alloc), init] };
    app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    app.run();
}
