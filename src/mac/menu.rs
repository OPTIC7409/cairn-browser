use super::*;

// Each group follows the macOS menu order. Uppercase key equivalents include Shift.
pub(super) const COMMANDS: &[(&str, &str, &str)] = &[
    ("New Tab", "t", "new"),
    ("Close Tab", "w", "close"),
    ("Reset Session", "K", "reset"),
    ("Find on Page", "f", "find"),
    ("Focus Address Bar", "l", "location"),
    ("Back", "[", "back"),
    ("Forward", "]", "forward"),
    ("Reload", "r", "reload"),
    ("Stop Loading", ".", "stop"),
    ("New Tab Page", "H", "home"),
    ("Next Tab", "}", "next"),
    ("Previous Tab", "{", "previous"),
    ("Zoom In", "=", "in"),
    ("Zoom Out", "-", "out"),
    ("Actual Size", "0", "actual"),
    ("Tab Protections", ",", "protections"),
    ("Keyboard Shortcuts", "/", "shortcuts"),
    ("New Isolated Tab", "T", "isolated"),
    ("Split View", "D", "split"),
    ("Customize Layout", "L", "edit"),
    ("Downloads and Uploads", "J", "downloads"),
];

pub(super) fn install(owner: &Delegate, app: &NSApplication) {
    let mtm = owner.mtm();
    let bar = NSMenu::new(mtm);
    let section = |name: &str| {
        let item = NSMenuItem::new(mtm);
        let submenu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(name));
        item.setSubmenu(Some(&submenu));
        bar.addItem(&item);
        submenu
    };
    // SAFETY: standard AppKit actions use the responder chain. Custom actions all
    // take one NSMenuItem and target the delegate, which lives while the app runs.
    unsafe {
        let main = section("Cairn");
        main.addItemWithTitle_action_keyEquivalent(
            ns_string!("Hide Cairn"),
            Some(sel!(hide:)),
            ns_string!("h"),
        );
        main.addItemWithTitle_action_keyEquivalent(
            ns_string!("Quit Cairn"),
            Some(sel!(terminate:)),
            ns_string!("q"),
        );
        let file = section("File");
        let edit = section("Edit");
        for (label, key, action) in [
            ("Undo", "z", sel!(undo:)),
            ("Redo", "Z", sel!(redo:)),
            ("Cut", "x", sel!(cut:)),
            ("Copy", "c", sel!(copy:)),
            ("Paste", "v", sel!(paste:)),
            ("Select All", "a", sel!(selectAll:)),
        ] {
            edit.addItemWithTitle_action_keyEquivalent(
                &NSString::from_str(label),
                Some(action),
                &NSString::from_str(key),
            );
        }
        let view = section("View");
        let privacy = section("Privacy");
        for (i, (label, key, _)) in COMMANDS.iter().enumerate() {
            let group = match i {
                0..=2 | 17 | 20 => &file,
                3 => &edit,
                4..=14 | 18 | 19 => &view,
                _ => &privacy,
            };
            let item = group.addItemWithTitle_action_keyEquivalent(
                &NSString::from_str(label),
                Some(sel!(command:)),
                &NSString::from_str(key),
            );
            item.setTarget(Some(owner));
            item.setTag(i as isize);
        }
    }
    app.setMainMenu(Some(&bar));
}
