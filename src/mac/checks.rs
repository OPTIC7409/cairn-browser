//! Optional smoke test using WebKit's simulated responses. Each run creates
//! disposable views. No real tab is inspected, changed or used as a test target.
use super::*;
use std::time::{Duration, Instant};

pub(super) struct Check {
    started: Instant,
    strict: Retained<WKWebView>,
    writer: Retained<WKWebView>,
    readers: Option<(Retained<WKWebView>, Retained<WKWebView>)>,
}

const WRITE: &str = r#"
    <title>inert</title>
    <script>
        document.title = 'script ran';
        localStorage.setItem('marker', 'first');
        document.cookie = 'marker=first; Path=/; Secure; SameSite=Strict';
        if (localStorage.marker === 'first' && document.cookie.includes('marker=first')
            && !window.webkit?.messageHandlers?.cairn) document.title = 'written';
    </script>"#;
const READ: &str = r#"
    <title>waiting</title>
    <script>
        if (window.webkit?.messageHandlers?.cairn) document.title = 'controls exposed';
        else if (!localStorage.getItem('marker') && !document.cookie.includes('marker=first'))
            document.title = 'separate';
        else if (localStorage.marker === 'first' && document.cookie.includes('marker=first'))
            document.title = 'shared';
        else document.title = 'partial';
    </script>"#;

fn simulate(view: &WKWebView, test: &str) {
    // WebKit substitutes our constant HTML for the response without fetching
    // the URL. No resources, forms, links or untrusted text are present.
    let url = NSURL::URLWithString(ns_string!("https://checks.invalid/")).unwrap();
    let html = format!(
        r#"<!doctype html><meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src 'unsafe-inline'">{test}"#
    );
    unsafe {
        view.loadSimulatedRequest_responseHTMLString(
            &NSURLRequest::requestWithURL(&url),
            &NSString::from_str(&html),
        );
    }
}

fn result(view: &WKWebView) -> Option<String> {
    unsafe {
        if view.isLoading() {
            return None;
        }
        view.title()
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
    }
}

impl Delegate {
    pub(super) fn start_check(&self) {
        let (Some(strict), Some(writer)) = (
            self.create_view(&self.session_store(true), false, false),
            self.create_view(&self.session_store(true), true, false),
        ) else {
            return self.ui("result", "Privacy rules are unavailable.");
        };
        simulate(&strict, WRITE);
        simulate(&writer, WRITE);
        self.ivars().check.replace(Some(Check {
            started: Instant::now(),
            strict,
            writer,
            readers: None,
        }));
    }

    pub(super) fn poll_check(&self) {
        let Some(mut check) = self.ivars().check.take() else {
            return;
        };
        if self.ivars().overlay.get() != Some("check") {
            return;
        }
        if check.started.elapsed() > Duration::from_secs(12) {
            return self.ui("result", "The local check timed out. Try again.");
        }
        if let (Some(strict), Some(writer)) = (result(&check.strict), result(&check.writer)) {
            if strict != "inert" {
                return self.ui("result", "A test script ran in strict mode.");
            }
            if writer != "written" {
                return self.ui(
                    "result",
                    "Could not verify the test cookie and local storage.",
                );
            }
            if let Some((shared, isolated)) = &check.readers {
                if let (Some(everyday), Some(separate)) = (result(shared), result(isolated)) {
                    let persistent = [&check.strict, &check.writer, shared, isolated]
                        .iter()
                        .any(|v| unsafe { v.configuration().websiteDataStore().isPersistent() });
                    let message = match (persistent, everyday.as_str(), separate.as_str()) {
                        (true, ..) => "WebKit reported persistent website storage.",
                        (_, "controls exposed", _) | (_, _, "controls exposed") => {
                            "A test page could access a browser control."
                        }
                        (false, "shared", "separate") => "passed",
                        (_, "shared", _) => "Could not verify the isolated tab’s separate storage.",
                        _ => "Could not verify shared sign-in data in everyday tabs.",
                    };
                    return self.ui("result", message);
                }
            } else {
                let store = unsafe { check.writer.configuration().websiteDataStore() };
                let (Some(shared), Some(isolated)) = (
                    self.create_view(&store, true, false),
                    self.create_view(&self.session_store(true), true, false),
                ) else {
                    return self.ui("result", "Could not create the storage test pages.");
                };
                simulate(&shared, READ);
                simulate(&isolated, READ);
                check.readers = Some((shared, isolated));
            }
        }
        self.ivars().check.replace(Some(check));
    }
}
