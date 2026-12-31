//! A single, explicit file review runs at a time. A page never gets a path from
//! the upload picker until the user confirms the report for that exact file.
use super::*;
use crate::scan;
use std::{
    path::PathBuf,
    sync::{mpsc::TryRecvError, Arc},
};
use tempfile::TempDir;

fn private_folder() -> std::io::Result<TempDir> {
    use std::os::unix::fs::PermissionsExt;
    tempfile::Builder::new()
        .prefix("cairn-review-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()
}

type UploadReply = RcBlock<dyn Fn(*mut NSArray<NSURL>)>;
#[derive(Default)]
pub(super) struct Transfers {
    current: RefCell<Option<Pending>>,
    key: RefCell<Option<Arc<scan::SessionKey>>>,
    serial: Cell<u64>,
}
enum Source {
    Download {
        download: Option<Retained<WKDownload>>,
        _dir: TempDir,
    },
    Upload {
        view: Retained<WKWebView>,
        generation: u64,
        snapshot: Option<TempDir>,
        reply: Option<UploadReply>,
    },
}
enum Phase {
    Receiving,
    Scanning(scan::Job),
    Review(scan::Report),
    Releasing(scan::Release, scan::Report),
    Error(&'static str),
}
struct Pending {
    id: u64,
    origin: String,
    name: String,
    path: PathBuf,
    source: Source,
    phase: Phase,
}
impl Drop for Pending {
    fn drop(&mut self) {
        match &mut self.source {
            Source::Download { download, .. } => {
                if let Some(d) = download.take() {
                    unsafe {
                        d.setDelegate(None);
                        d.cancel(None);
                    }
                }
            }
            Source::Upload { reply, .. } => {
                if let Some(callback) = reply.take() {
                    callback.call((std::ptr::null_mut(),));
                }
            }
        }
    }
}

impl Transfers {
    fn serial(&self) -> u64 {
        let n = self.serial.get() + 1;
        self.serial.set(n);
        n
    }
    fn start(&self, file: &mut Pending, original: Option<PathBuf>) {
        file.phase = Phase::Scanning(scan::start(
            file.path.clone(),
            file.name.clone(),
            self.key.borrow().as_ref().map(Arc::downgrade),
            original,
        ));
    }
}

impl Delegate {
    fn transfers(&self) -> &Transfers {
        &self.ivars().transfers
    }

    pub(super) fn file_state(&self) -> Value {
        let state = self.transfers();
        let file = state.current.borrow();
        let record = file.as_ref().map(|f| {
            let mut data = json!({
                "name":f.name, "id":f.id, "origin":f.origin,
                "upload":matches!(f.source,Source::Upload{..})
            });
            data["phase"] = match &f.phase {
                Phase::Receiving => json!("receiving"),
                Phase::Scanning(_) => json!("scanning"),
                Phase::Releasing(..) => json!("releasing"),
                Phase::Review(report) => {
                    data["report"] = json!(report);
                    data["level"] = json!(report.level());
                    json!("review")
                }
                Phase::Error(msg) => {
                    data["message"] = json!(msg);
                    json!("error")
                }
            };
            data
        });
        json!({"enabled":state.key.borrow().is_some(),"current":record})
    }

    pub(super) fn clear_transfers(&self) {
        let f = self.transfers();
        f.key.take();
        let current = f.current.take();
        drop(current);
        for tab in self.ivars().tabs.borrow().iter() {
            tab.upload_copies.borrow_mut().clear();
        }
    }
    pub(super) fn cancel_upload_for(&self, page: &WKWebView) {
        let f = self.transfers();
        let cancel = f.current.borrow().as_ref().is_some_and(
            |p| matches!(&p.source, Source::Upload { view, .. } if std::ptr::eq(&**view, page)),
        );
        if cancel {
            let old = f.current.take();
            drop(old);
            self.ui(
                "notice",
                "The upload was cancelled because its page changed.",
            );
        }
    }
    pub(super) fn poll_transfer(&self) {
        let f = self.transfers();
        let mut slot = f.current.borrow_mut();
        let Some(file) = slot.as_mut() else {
            return;
        };
        match &file.phase {
            Phase::Scanning(job) => {
                file.phase = match job.result.try_recv() {
                    Ok(Ok(report)) => Phase::Review(report),
                    Err(TryRecvError::Empty) => return,
                    _ => Phase::Error("Could not read the complete file. Release is blocked."),
                };
            }
            Phase::Releasing(worker, report) => {
                match worker.result.try_recv() {
                    Err(TryRecvError::Empty) => return,
                    Ok(Err(e)) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                        file.phase = Phase::Review(report.clone());
                        drop(slot);
                        return self.ui("notice", "That file already exists. Choose a new name.");
                    }
                    Ok(Ok(())) => {}
                    _ => {
                        file.phase = Phase::Error(
                            "The file changed or could not be saved. Release stopped.",
                        );
                        return;
                    }
                }
                let mut finished = slot.take().unwrap();
                drop(slot);
                self.finish_release(&mut finished);
            }
            _ => {}
        }
    }

    fn finish_release(&self, file: &mut Pending) {
        let Source::Upload {
            view,
            generation,
            snapshot,
            reply,
        } = &mut file.source
        else {
            return self.ui("notice", "File saved.");
        };
        // The active page or even its document may change while the worker runs.
        let tab = self.for_view(view).filter(|t| {
            t.origin().as_ref() == Some(&file.origin)
                && self.active().id == t.id
                && t.generation.get() == *generation
                && t.committed.get()
                && t.error.get().is_none()
                && !unsafe { view.isLoading() }
        });
        let (Some(tab), Some(dir)) = (tab, snapshot.take()) else {
            return self.ui("notice", "Page changed. Sharing was cancelled.");
        };
        tab.upload_copies.borrow_mut().push(dir);
        if let Some(callback) = reply.take() {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&file.path.to_string_lossy()));
            let urls = NSArray::from_slice(&[&*url]);
            callback.call((Retained::as_ptr(&urls).cast_mut(),));
        }
        if self.ivars().overlay.get() == Some("downloads") {
            self.dismiss();
        }
    }

    pub(super) unsafe fn attach_download(&self, view: &WKWebView, download: &WKDownload) {
        let Some(tab) = self.for_view(view) else {
            download.cancel(None);
            return;
        };
        if self.transfers().current.borrow().is_some() {
            download.cancel(None);
            self.ui(
                "notice",
                "Finish the current file review before starting another.",
            );
        } else {
            download.setDelegate(Some(ProtocolObject::from_ref(self)));
        }
        // A URL that resolved to a file did not commit a document.
        let previous = tab.document.borrow().clone();
        tab.file_only.set(previous.is_empty());
        tab.committed.set(!previous.is_empty());
        tab.destination.replace(previous);
        self.sync();
    }
    pub(super) unsafe fn stage_download(
        &self,
        download: &WKDownload,
        response: &NSURLResponse,
        name: &NSString,
        done: &DynBlock<dyn Fn(*mut NSURL)>,
    ) {
        let state = self.transfers();
        let origin = origin_for(&navigation::string(response.URL()));
        let Some(origin) = origin.filter(|_| state.current.borrow().is_none()) else {
            return done.call((std::ptr::null_mut(),));
        };
        if download
            .webView()
            .is_none_or(|v| self.for_view(&v).is_none())
        {
            return done.call((std::ptr::null_mut(),));
        }
        let Ok(dir) = private_folder() else {
            done.call((std::ptr::null_mut(),));
            self.ui("notice", "Cannot prepare a private download folder.");
            return;
        };
        let path = dir.path().join("item.part");
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        state.current.replace(Some(Pending {
            id: state.serial(),
            origin,
            name: scan::clean_name(&name.to_string()),
            path,
            source: Source::Download {
                download: Some(download.retain()),
                _dir: dir,
            },
            phase: Phase::Receiving,
        }));
        done.call((Retained::as_ptr(&url).cast_mut(),));
        self.show("downloads");
    }
    pub(super) fn complete_download(&self, download: &WKDownload, ok: bool) {
        let state = self.transfers();
        let mut current = state.current.borrow_mut();
        let Some(file) = current.as_mut() else {
            return;
        };
        if let Source::Download { download: d, .. } = &mut file.source {
            if !d.as_ref().is_some_and(|v| std::ptr::eq(download, &**v)) {
                return;
            }
            d.take();
            if ok {
                state.start(file, None);
            } else {
                file.phase =
                    Phase::Error("Download interrupted. The partial file cannot be saved.");
            }
        }
    }
    pub(super) unsafe fn choose_upload(
        &self,
        view: &WKWebView,
        frame: &WKFrameInfo,
        done: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>,
    ) {
        let cancel = || done.call((std::ptr::null_mut(),));
        let Some(tab) = self.for_view(view) else {
            return cancel();
        };
        if !frame.isMainFrame()
            || tab.id != self.active().id
            || view.isHidden()
            || !tab.committed.get()
            || view.isLoading()
        {
            return cancel();
        }
        let generation = tab.generation.get();
        let Some(origin) = tab.origin() else {
            return cancel();
        };
        if self.transfers().current.borrow().is_some() {
            cancel();
            return self.ui("notice", "Finish the current file review first.");
        }
        let note = if self.transfers().key.borrow().is_some() {
            "Cairn checks a temporary copy and looks up its fingerprint on VirusTotal before you confirm sharing."
        } else {
            "Cairn checks a temporary copy before you confirm sharing."
        };
        let Some(url) =
            workspace::choose_file(self.mtm(), &format!("Choose one file for {origin}. {note}"))
        else {
            return cancel();
        };
        let Some(path) = url.path().map(|v| PathBuf::from(v.to_string())) else {
            return cancel();
        };
        if !path.is_file()
            || self.transfers().current.borrow().is_some()
            || self.for_view(view).is_none()
            || tab.generation.get() != generation
            || view.isLoading()
            || view.isHidden()
        {
            return cancel();
        }
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let name = scan::clean_name(&name);
        let Ok(dir) = private_folder() else {
            cancel();
            return self.ui("notice", "Could not prepare a temporary upload copy.");
        };
        let f = self.transfers();
        let mut file = Pending {
            id: f.serial(),
            origin,
            path: dir.path().join(&name),
            name,
            source: Source::Upload {
                view: view.retain(),
                generation,
                snapshot: Some(dir),
                reply: Some(done.copy()),
            },
            phase: Phase::Receiving,
        };
        f.start(&mut file, Some(path));
        f.current.replace(Some(file));
        self.show("downloads");
    }
    fn set_key(&self) {
        let mtm = self.mtm();
        let alert = NSAlert::new(mtm);
        alert.setMessageText(ns_string!("Enable VirusTotal for this session"));
        alert.setInformativeText(ns_string!("Cairn will send VirusTotal the SHA-256 fingerprint of each download and selected upload, along with your API key. VirusTotal can see your IP and may identify a known file. File contents and names stay local during checks. Reset or quit to forget the key."));
        let field = NSSecureTextField::initWithFrame(
            NSSecureTextField::alloc(mtm),
            NSRect::new(NSPoint::ZERO, NSSize::new(320., 26.)),
        );
        field.setPlaceholderString(Some(ns_string!("VirusTotal API key")));
        alert.setAccessoryView(Some(&field));
        alert.addButtonWithTitle(ns_string!("Enable"));
        alert.addButtonWithTitle(ns_string!("Cancel"));
        alert.window().setInitialFirstResponder(Some(&field));
        let enable = alert.runModal() == NSAlertFirstButtonReturn;
        let key = scan::SessionKey::new(field.stringValue().to_string());
        field.setStringValue(ns_string!(""));
        if !enable {
            return;
        }
        if !scan::valid_key(key.trim()) {
            return self.ui("notice", "Enter a valid 64-character VirusTotal API key.");
        }
        self.transfers()
            .key
            .replace(Some(Arc::new(scan::SessionKey::new(key.trim().to_owned()))));
        self.ui(
            "notice",
            "Fingerprint checks enabled. Retry any existing review to use them.",
        );
    }
    pub(super) fn file_command(&self, action: &str, value: &str) {
        let f = self.transfers();
        if action == "vt-key" {
            return self.set_key();
        }
        if action == "vt-clear" {
            f.key.take();
            return;
        }
        let Ok(id) = value.parse::<u64>() else {
            return;
        };
        if f.current.borrow().as_ref().is_none_or(|p| p.id != id) {
            return;
        }
        if action == "file-delete" {
            let dismissed = f.current.take();
            drop(dismissed);
            return;
        }
        let name = {
            let slot = f.current.borrow();
            let Some(file) = slot.as_ref() else { return };
            let Phase::Review(report) = &file.phase else {
                return;
            };
            // A subsequent unavailable scanner must never erase a detection.
            if report.level() == scan::Level::Blocked {
                return;
            }
            file.name.clone()
        };
        if action == "file-retry" {
            if let Some(file) = f.current.borrow_mut().as_mut() {
                f.start(file, None);
            }
            return;
        }
        let destination = match action {
            "file-save" => {
                // Leave the transfer in its slot while AppKit runs a nested loop.
                let Some(path) = workspace::save_file(
                    self.mtm(),
                    &name,
                    "Choose a new file name. Cairn never opens downloads automatically.",
                ) else {
                    return;
                };
                Some(path)
            }
            "upload-release" => None,
            _ => return,
        };
        let mut slot = f.current.borrow_mut();
        let Some(file) = slot.as_mut().filter(|p| p.id == id) else {
            return;
        };
        let Phase::Review(report) = &file.phase else {
            return;
        };
        if matches!(file.source, Source::Download { .. }) != destination.is_some()
            || report.level() == scan::Level::Blocked
        {
            return;
        }
        let worker = scan::release(file.path.clone(), destination, report.clone());
        file.phase = Phase::Releasing(worker, report.clone());
    }
}
