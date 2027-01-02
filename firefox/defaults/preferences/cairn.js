// Gecko parses preference declarations using its own grammar. Keep the semicolons.
// Defaults for this application only. The launcher never edits Firefox's
// installation, normal profiles, network proxy or certificate preferences.
pref("toolkit.defaultChromeURI", "chrome://cairn/content/window.xhtml");
pref("toolkit.defaultChromeFeatures", "chrome,dialog=no,all,resizable");
pref("toolkit.singletonWindowType", "cairn:browser");
pref("browser.shell.checkDefaultBrowser", false);
pref("browser.privatebrowsing.autostart", true);
pref("privacy.userContext.enabled", true);
pref("browser.startup.page", 0);
pref("browser.sessionstore.resume_from_crash", false);
pref("browser.sessionstore.resume_session_once", false);
pref("browser.sessionstore.max_tabs_undo", 0);
pref("browser.sessionstore.max_windows_undo", 0);
pref("browser.cache.disk.enable", false);
pref("browser.cache.offline.enable", false);
pref("browser.formfill.enable", false);
pref("signon.rememberSignons", false);
pref("signon.autofillForms", false);
pref("extensions.formautofill.addresses.enabled", false);
pref("extensions.formautofill.creditCards.enabled", false);
pref("places.history.enabled", false);

// Site scripts are controlled per document. The trusted chrome uses script.
pref("dom.serviceWorkers.enabled", false);
pref("dom.webnotifications.enabled", false);
pref("dom.push.enabled", false);
pref("dom.disable_open_during_load", true);
pref("dom.security.https_only_mode", true);
pref("dom.security.https_only_mode_pbm", true);
pref("media.peerconnection.enabled", false);
pref("media.navigator.enabled", false);
pref("geo.enabled", false);
pref("permissions.default.camera", 2);
pref("permissions.default.microphone", 2);
pref("permissions.default.geo", 2);
pref("permissions.default.desktop-notification", 2);
pref("permissions.default.xr", 2);
pref("network.cookie.cookieBehavior", 1);
pref("network.cookie.cookieBehavior.pbmode", 1);

// No network lookups while typing, preloading links, or testing connectivity.
pref("browser.send_pings", false);
pref("network.dns.disablePrefetch", true);
pref("network.dns.disablePrefetchFromHTTPS", true);
pref("network.prefetch-next", false);
pref("network.predictor.enabled", false);
pref("network.http.speculative-parallel-limit", 0);
pref("network.captive-portal-service.enabled", false);
pref("network.connectivity-service.enabled", false);
pref("network.protocol-handler.external-default", false);
pref("network.protocol-handler.external.mailto", false);
pref("network.protocol-handler.external.tel", false);
pref("network.protocol-handler.external.news", false);
pref("network.protocol-handler.external.snews", false);
pref("network.protocol-handler.external.nntp", false);

// Cairn stages files for review. Do not silently save, open a PDF, or add
// a selected filename to a recent-documents list through Firefox defaults.
pref("browser.download.useDownloadDir", false);
pref("browser.download.start_downloads_in_tmp_dir", true);
pref("browser.download.always_ask_before_handling_new_types", true);
pref("browser.download.manager.addToRecentDocs", false);
pref("browser.download.open_pdf_attachments_inline", false);
pref("pdfjs.disabled", true);

// Cairn has no Firefox update URL. Update the installed runtime separately.
pref("app.normandy.enabled", false);
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.unified", false);
pref("toolkit.telemetry.reportingpolicy.firstRun", false);
pref("toolkit.telemetry.server", "");
pref("extensions.update.enabled", false);
