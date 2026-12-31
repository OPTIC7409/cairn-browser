use super::*;
use std::fs::File;
use std::path::PathBuf;

pub(super) fn choose_file(mtm: MainThreadMarker, message: &str) -> Option<Retained<NSURL>> {
    let dialog = NSOpenPanel::openPanel(mtm);
    dialog.setCanChooseDirectories(false);
    dialog.setCanChooseFiles(true);
    dialog.setAllowsMultipleSelection(false);
    dialog.setMessage(Some(&NSString::from_str(message)));
    if dialog.runModal() == NSModalResponseOK {
        dialog.URL()
    } else {
        None
    }
}

pub(super) fn save_file(mtm: MainThreadMarker, name: &str, message: &str) -> Option<PathBuf> {
    let dialog = NSSavePanel::savePanel(mtm);
    dialog.setNameFieldStringValue(&NSString::from_str(name));
    dialog.setMessage(Some(&NSString::from_str(message)));
    if dialog.runModal() != NSModalResponseOK {
        return None;
    }
    Some(PathBuf::from(dialog.URL()?.path()?.to_string()))
}

impl Delegate {
    pub(super) fn current_layout(&self) -> layout::Layout {
        let mut layout = self.ivars().layout.borrow().clone();
        layout.split = self.ivars().split.get().is_some();
        layout
    }

    fn set_split(&self, enabled: bool) {
        let s = self.ivars();
        if !enabled {
            s.split.set(None);
            return;
        }
        if s.split.get().is_some() {
            return;
        }
        let active = self.active();
        if s.tabs.borrow().len() == 1 {
            self.new_tab(active.isolated);
        }
        let next = s
            .tabs
            .borrow()
            .iter()
            .rev()
            .find(|t| t.id != active.id)
            .map(|t| t.id);
        if let Some(other) = next {
            s.split.set(Some([active.id, other]));
        }
    }

    pub(super) fn geometry(&self) -> layout::Geometry {
        let s = self.ivars();
        let size = self.window().contentView().unwrap().bounds().size;
        s.layout.borrow().geometry(
            size.width,
            size.height,
            s.split.get().is_some(),
            s.finding.get(),
            s.editing.get(),
            matches!(
                s.overlay.get(),
                Some("protections" | "downloads" | "menu" | "shortcuts" | "check")
            ),
        )
    }
    pub(super) fn position(&self, tab: &Tab, g: &layout::Geometry) {
        let Some(view) = tab.view.get() else {
            return;
        };
        let s = self.ivars();
        let pane = s.split.get().map_or_else(
            || (tab.id == self.active().id).then_some(0),
            |ids| ids.iter().position(|id| *id == tab.id),
        );
        let visible = pane.is_some()
            && tab.committed.get()
            && tab.error.get().is_none()
            && (s.overlay.get().is_none() || g.inspector > 0.)
            && !s.dragging.get();
        if visible {
            let (x, w) = if pane == Some(1) {
                (g.left + g.first + g.divider, g.second)
            } else {
                (g.left, g.first)
            };
            let frame = NSRect::new(NSPoint::new(x, 0.), NSSize::new(w, g.height));
            if view.frame() != frame {
                view.setFrame(frame);
            }
        }
        if view.isHidden() == visible {
            view.setHidden(!visible);
        }
    }

    pub(super) fn observe_focus(&self) {
        let s = self.ivars();
        if (s.split.get().is_none() && s.overlay.get() != Some("menu"))
            || matches!(s.overlay.get(), Some("review" | "confirm"))
            || !s.ready.get()
            || s.dragging.get()
        {
            return;
        }
        let Some(responder) = self.window().firstResponder() else {
            return;
        };
        let Some(focus) = responder.downcast_ref::<NSView>() else {
            return;
        };
        let active = s.tabs.borrow().iter().position(|t| {
            t.view
                .get()
                .is_some_and(|v| !v.isHidden() && focus.isDescendantOf(v))
        });
        if active.is_some() && s.overlay.get() == Some("menu") {
            self.dismiss();
        }
        if let Some(i) = active.filter(|i| *i != s.active.get()) {
            s.active.set(i);
            s.finding.set(false);
        }
    }

    pub(super) fn workspace(&self, action: &str, value: &str) {
        let s = self.ivars();
        match action {
            "drag" => s.dragging.set(value == "start"),
            "layout" => match layout::Layout::parse(value.as_bytes()) {
                Ok(l) => {
                    s.layout.replace(l);
                }
                Err(_) => self.ui("notice", "The layout could not be applied."),
            },
            "edit" => {
                self.dismiss();
                s.dragging.set(false);
                s.editing.set(!s.editing.get());
            }
            "defaults" => {
                s.layout.take();
                self.set_split(false);
            }
            "save-layout" => {
                if let Some(path) = save_file(
                    self.mtm(),
                    "Cairn layout.json",
                    "Save panel positions, sizes and split view. Pages and sign-ins are excluded.",
                ) {
                    let encoded = serde_json::to_vec_pretty(&self.current_layout()).unwrap();
                    let target =
                        NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
                    let ok = NSData::with_bytes(&encoded).writeToURL_atomically(&target, true);
                    self.ui(
                        "notice",
                        if ok {
                            "Layout saved."
                        } else {
                            "Could not save the layout."
                        },
                    );
                }
            }
            "load-layout" => {
                if let Some(file) = choose_file(self.mtm(), "Choose a Cairn layout file.") {
                    let result = file
                        .path()
                        .map(|path| path.to_string())
                        .filter(|path| std::path::Path::new(path).is_file())
                        .and_then(|path| File::open(path).ok())
                        .and_then(|file| layout::Layout::parse(file).ok());
                    if let Some(layout) = result {
                        let split = layout.split;
                        s.layout.replace(layout);
                        self.set_split(split);
                        self.ui("notice", "Layout loaded for this session.");
                    } else {
                        self.ui(
                            "notice",
                            "Invalid layout. Your current layout is unchanged.",
                        );
                    }
                }
            }
            "reorder" => {
                let Ok([from, before]) = serde_json::from_str::<[u64; 2]>(value) else {
                    return;
                };
                let active = self.active().id;
                if let (Some(i), Some(j)) = (self.by_id(from), self.by_id(before)) {
                    let mut tabs = s.tabs.borrow_mut();
                    let tab = tabs.remove(i);
                    tabs.insert(j, tab);
                }
                if let Some(i) = self.by_id(active) {
                    s.active.set(i);
                }
            }
            "split" => {
                self.dismiss();
                self.set_split(s.split.get().is_none());
            }
            "split-at" => {
                self.dismiss();
                let Ok((id, side)) = serde_json::from_str::<(u64, usize)>(value) else {
                    return;
                };
                let Some(index) = self.by_id(id) else {
                    return;
                };
                let old = self.active().id;
                let other = if old != id {
                    Some(old)
                } else {
                    s.tabs
                        .borrow()
                        .iter()
                        .rev()
                        .find(|t| t.id != id)
                        .map(|t| t.id)
                };
                if let Some(second) = other {
                    s.split.set(Some(if side == 0 {
                        [id, second]
                    } else {
                        [second, id]
                    }));
                    self.select(index);
                } else {
                    self.ui("notice", "Open a second tab to split the view.");
                }
            }
            "swap" => {
                if let Some([a, b]) = s.split.get() {
                    s.split.set(Some([b, a]));
                }
            }
            _ => {}
        }
    }
}
