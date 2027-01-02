use super::*;
use std::{
    path::PathBuf,
    sync::{mpsc::TryRecvError, Arc},
};
use tempfile::TempDir;

fn private_folder() -> io::Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("cairn-review-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder.tempdir()
}

#[derive(Default)]
pub(super) struct Transfers {
    key: Option<Arc<scan::SessionKey>>,
    // Reserve a private destination before Gecko opens a download stream.
    // A reservation can be used only once.
    reservation: Option<(u64, TempDir)>,
    current: Option<Pending>,
    copies: Vec<(u64, TempDir)>,
}

struct Pending {
    id: u64,
    name: String,
    origin: String,
    path: PathBuf,
    recipient: Option<Recipient>,
    phase: Phase,
    directory: TempDir,
}
struct Recipient {
    tab: u64,
    revision: u64,
    document: String,
    token: u64,
}
enum Phase {
    Receiving,
    Scanning(scan::Job),
    Review(scan::Report),
    Releasing(scan::Release, scan::Report),
    Error(&'static str),
}
impl Pending {
    fn scan(&mut self, key: Option<&Arc<scan::SessionKey>>, original: Option<PathBuf>) {
        self.phase = Phase::Scanning(scan::start(
            self.path.clone(),
            self.name.clone(),
            key.map(Arc::downgrade),
            original,
        ));
    }
    fn snapshot(&self) -> Value {
        let mut out = json!({"id":self.id,"name":self.name,"origin":self.origin,"upload":self.recipient.is_some()});
        out["phase"] = match &self.phase {
            Phase::Receiving => "receiving",
            Phase::Scanning(_) => "scanning",
            Phase::Releasing(..) => "releasing",
            Phase::Review(report) => {
                out["report"] = json!(report);
                out["level"] = json!(report.level());
                "review"
            }
            Phase::Error(why) => {
                out["message"] = json!(why);
                "error"
            }
        }
        .into();
        out
    }
}
impl Transfers {
    pub(super) fn snapshot(&self) -> Value {
        json!({"enabled":self.key.is_some(),"current":self.current.as_ref().map(Pending::snapshot)})
    }
}

impl Browser {
    fn discard(&mut self) {
        if let Some(file) = self.files.current.take() {
            if let Some(recipient) = file.recipient {
                self.effects.push(json!(["cancel-upload", recipient.token]));
            } else if matches!(file.phase, Phase::Receiving) {
                self.effects.push(json!(["cancel-download", file.id]));
            }
        }
    }
    pub(super) fn cancel_upload(&mut self, tab: u64) {
        self.files.copies.retain(|(id, _)| *id != tab);
        if self
            .files
            .current
            .as_ref()
            .and_then(|p| p.recipient.as_ref())
            .is_some_and(|r| r.tab == tab)
        {
            self.discard();
        }
    }
    pub(super) fn file_command(&mut self, command: &str, value: &str) {
        match command {
            "vt-key" => {
                self.effects.push(json!(["key", self.session]));
                return;
            }
            "vt-clear" => {
                self.files.key = None;
                return;
            }
            _ => {}
        }
        let Some(file) = self
            .files
            .current
            .as_mut()
            .filter(|p| value.parse::<u64>() == Ok(p.id))
        else {
            return;
        };
        if command == "file-delete" {
            self.discard();
            return;
        }
        let Phase::Review(report) = &file.phase else {
            return;
        };
        if report.level() == scan::Level::Blocked {
            return;
        }
        match command {
            "file-retry" => file.scan(self.files.key.as_ref(), None),
            "file-save" if file.recipient.is_none() => {
                self.effects.push(json!(["save", file.id, file.name]))
            }
            "upload-release" if file.recipient.is_some() => {
                let job = scan::release(file.path.clone(), None, report.clone());
                file.phase = Phase::Releasing(job, report.clone());
            }
            _ => {}
        }
    }
    fn poll(&mut self) -> bool {
        let Some(file) = self.files.current.as_mut() else {
            return false;
        };
        match &file.phase {
            Phase::Scanning(job) => {
                file.phase = match job.result.try_recv() {
                    Ok(Ok(report)) => Phase::Review(report),
                    Err(TryRecvError::Empty) => return false,
                    _ => Phase::Error("The complete file could not be inspected."),
                };
            }
            Phase::Releasing(job, report) => {
                match job.result.try_recv() {
                    Ok(Ok(())) => {}
                    Err(TryRecvError::Empty) => return false,
                    Ok(Err(e)) if e.kind() == io::ErrorKind::AlreadyExists => {
                        file.phase = Phase::Review(report.clone());
                        self.notice("Choose a new filename. Existing files are never replaced.");
                        return true;
                    }
                    _ => {
                        file.phase = Phase::Error(
                            "Release failed. Check the file, destination and available space.",
                        );
                        return true;
                    }
                }
                let file = self.files.current.take().unwrap();
                if let Some(r) = file.recipient {
                    let valid = self.index(r.tab).is_some_and(|i| {
                        let t = &self.tabs[i];
                        t.revision == r.revision && t.ready() && t.document == r.document
                    });
                    if valid {
                        self.effects.push(json!([
                            "share", r.tab, r.revision, r.document, r.token, file.path
                        ]));
                        self.files.copies.push((r.tab, file.directory));
                    } else {
                        self.effects.push(json!(["cancel-upload", r.token]));
                        self.notice("The recipient changed. No file was shared.");
                    }
                } else {
                    self.notice("Download saved.");
                }
            }
            _ => return false,
        }
        true
    }

    fn acquire(&mut self, msg: &Value) -> Option<u64> {
        let i = self.live(msg)?;
        let address = msg[3].as_str()?;
        let origin = origin_for(address)?;
        if self.files.current.is_some() {
            return None;
        }
        let (id, name, path, directory, recipient, original) = if msg[0] == "download" {
            let id = msg[5].as_u64()?;
            if self.files.reservation.as_ref()?.0 != id {
                return None;
            }
            let (_, dir) = self.files.reservation.take()?;
            (
                id,
                scan::clean_name(msg[4].as_str()?),
                dir.path().join("download.part"),
                dir,
                None,
                None,
            )
        } else {
            let t = &self.tabs[i];
            if !t.ready() || t.document != address || i != self.active {
                return None;
            }
            let r = Recipient {
                tab: t.id,
                revision: t.revision,
                document: t.document.clone(),
                token: msg[4].as_u64()?,
            };
            let source = PathBuf::from(msg[5].as_str()?);
            let name = scan::clean_name(source.file_name()?.to_str()?);
            let dir = private_folder().ok()?;
            (
                self.next_id(),
                name.clone(),
                dir.path().join(name),
                dir,
                Some(r),
                Some(source),
            )
        };
        let mut file = Pending {
            id,
            name,
            path,
            origin,
            directory,
            recipient,
            phase: Phase::Receiving,
        };
        if original.is_some() {
            file.scan(self.files.key.as_ref(), original);
        }
        self.files.current = Some(file);
        self.show("downloads");
        Some(id)
    }
    pub(super) fn transfer_event(&mut self, msg: &mut Value) -> (Value, bool) {
        match msg[0].as_str().unwrap_or("") {
            "poll" => return (Value::Null, self.poll()),
            "reserve" if msg[1] == self.session && self.files.current.is_none() => {
                if self.files.reservation.is_none() {
                    if let Ok(dir) = private_folder() {
                        self.files.reservation = Some((self.next_id(), dir));
                    }
                }
                let path = self
                    .files
                    .reservation
                    .as_ref()
                    .map(|(id, dir)| json!([id, dir.path().join("download.part")]));
                return (json!(path), false);
            }
            "key" if msg[1] == self.session => {
                if let Value::String(input) = msg[2].take() {
                    let key = scan::SessionKey::new(input);
                    if scan::valid_key(&key) {
                        self.files.key = Some(Arc::new(key));
                    } else {
                        self.notice("Enter a 64-character hexadecimal API key.");
                    }
                }
            }
            "download" | "upload" => {
                let accepted = self.acquire(msg);
                if accepted.is_none() {
                    // The parent can start writing before it receives the
                    // acknowledgement. Never issue the same path on rejection.
                    if msg[0] == "download"
                        && self
                            .files
                            .reservation
                            .as_ref()
                            .is_some_and(|(id, _)| msg[5] == *id)
                    {
                        self.files.reservation = None;
                    }
                    self.notice(
                        "Could not start this file review. Check the tab and any pending file.",
                    );
                }
                return (json!(accepted), true);
            }
            "complete" | "save-to" => {
                let Some(file) = self
                    .files
                    .current
                    .as_mut()
                    .filter(|p| msg[1] == p.id && p.recipient.is_none())
                else {
                    return (Value::Null, false);
                };
                if msg[0] == "complete" && matches!(file.phase, Phase::Receiving) {
                    if msg[2] == true {
                        file.scan(self.files.key.as_ref(), None);
                    } else {
                        file.phase = Phase::Error("The download did not finish.");
                    }
                } else if msg[0] == "save-to" {
                    if let (Phase::Review(report), Some(dest)) = (&file.phase, msg[2].as_str()) {
                        if report.level() != scan::Level::Blocked {
                            let job =
                                scan::release(file.path.clone(), Some(dest.into()), report.clone());
                            file.phase = Phase::Releasing(job, report.clone());
                        }
                    }
                }
            }
            _ => return (Value::Null, false),
        }
        (Value::Null, true)
    }
}
