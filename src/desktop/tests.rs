use super::*;
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};

const ORIGIN: &str = "https://reader.example";
const PAGE: &str = "https://reader.example/start";
const FILE: &str = "https://reader.example/sample.txt";

fn ui(b: &mut Browser, name: &str, value: &str) -> Value {
    b.handle(json!(["ui", [name, value]]))
}
fn effect<'a>(reply: &'a Value, name: &str) -> Option<&'a Value> {
    reply["effects"].as_array()?.iter().find(|e| e[0] == name)
}
fn event(b: &mut Browser, name: &str, data: Value) -> Value {
    let tab = b.tab();
    b.handle(json!([name, tab.id, tab.revision, data]))
}
fn visit(b: &mut Browser, url: &str) {
    let out = ui(b, "go", url);
    assert_eq!(effect(&out, "open").unwrap()[3], url);
    let t = b.tab();
    assert_eq!(
        b.handle(json!([
            "request",
            t.id,
            t.revision,
            url,
            "mainFrame",
            "",
            ""
        ]))["answer"]["allow"],
        true
    );
    event(
        b,
        "page",
        json!({"url":url,"title":"Reader","loading":false}),
    );
    assert!(b.tab().ready());
}

#[test]
fn pipe_bounds_and_correlates_each_reply() {
    let mut buf = Vec::new();
    let commands =
        b"[\"ui\",[\"preview\",\"intranet\",42]]\n[\"resize\",840,600]\n[\"ui\",[\"new\",\"\"]]\n";
    exchange(&commands[..], &mut buf).unwrap();
    let replies: Vec<Value> = String::from_utf8(buf)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(replies.len(), 3);
    assert_eq!(
        replies[0]["effects"],
        json!([["preview", 42, "Search DuckDuckGo"]])
    );
    assert!(replies[0].get("state").is_none());
    assert_eq!(replies[1]["state"]["tabs"].as_array().unwrap().len(), 1);
    assert_eq!(replies[2]["state"]["tabs"].as_array().unwrap().len(), 2);
    for bad in [b"[]".to_vec(), b"broken\n".to_vec(), vec![b' '; 256 * 1024]] {
        let mut out = Vec::new();
        assert!(exchange(&bad[..], &mut out).is_err());
        assert!(out.is_empty());
    }
}

#[test]
fn shell_messages_cannot_masquerade_as_native_events() {
    let mut b = Browser::new();
    let before = b.view();
    for name in [
        "page", "error", "request", "focus", "download", "complete", "share", "save-to", "key",
        "reserve", "blocked",
    ] {
        let out = ui(&mut b, name, PAGE);
        assert!(out["answer"].is_null());
        assert_eq!(out["effects"], json!([]));
        assert_eq!(before, b.view());
    }
    let path = tempfile::tempdir().unwrap().path().join("settings.json");
    let out = ui(&mut b, "save-layout", path.to_str().unwrap());
    assert_eq!(out["effects"], json!([["save-layout", 1]]));
    assert!(!path.exists());
}

#[test]
fn a_session_key_never_enters_shell_state_and_cannot_survive_reset() {
    let mut b = Browser::new();
    let key = "b".repeat(64);
    let response = b.handle(json!(["key", 1, key]));
    assert_eq!(response["state"]["files"]["enabled"], true);
    assert!(!response.to_string().contains(&key));
    ui(&mut b, "reset", "");
    b.handle(json!(["key", 1, key]));
    assert_eq!(b.view()["files"]["enabled"], false);
    let session = b.session;
    assert!(effect(&b.handle(json!(["key", session, "invalid"])), "notice").is_some());
    assert_eq!(b.view()["files"]["enabled"], false);
}

#[test]
fn decisions_require_live_views_and_review_before_network() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    let target = "https://shop.example/goods?utm_medium=ad&item=17&fbclid=x";
    let clean = "https://shop.example/goods?item=17";
    for message in [
        json!(["request", 1, 0, target, "mainFrame", PAGE, "link"]),
        json!(["request", 1, 1, target, "mainFrame", ORIGIN, "link"]),
        json!(["request", 1, 1, target, "other", PAGE, "link"]),
        json!([
            "request",
            1,
            1,
            "file:///blocked",
            "mainFrame",
            PAGE,
            "link"
        ]),
    ] {
        assert_eq!(b.handle(message)["answer"]["allow"], false);
        assert_eq!(b.tab().url, PAGE);
        assert!(b.tab().review.is_none());
    }
    let out = b.handle(json!([
        "request",
        1,
        1,
        target,
        "mainFrame",
        PAGE,
        "link",
        true
    ]));
    assert_eq!(out["answer"]["allow"], false);
    assert_eq!(out["state"]["panel"], "review");
    assert_eq!(out["state"]["review"]["stripped"], 2);
    assert_eq!(out["state"]["review"]["download"], true);
    assert_eq!(out["state"]["review"]["url"], clean);
    assert!(effect(&out, "open").is_none());
    let out = ui(&mut b, "follow", "isolated");
    assert_eq!(
        effect(&out, "open"),
        Some(&json!(["open", 2, 1, clean, 100, true]))
    );
    assert!(b.tab().isolated);
    assert_eq!(b.tabs[0].document, PAGE);
    assert!(effect(&ui(&mut b, "follow", "same"), "open").is_none());
}

#[test]
fn approvals_are_single_use_and_clean_same_site_links() {
    let mut b = Browser::new();
    ui(&mut b, "isolated", "");
    visit(&mut b, PAGE);
    let review = json!([
        "request",
        2,
        1,
        "https://shop.example/",
        "mainFrame",
        PAGE,
        "new"
    ]);
    b.handle(review.clone());
    ui(&mut b, "dismiss", "");
    assert!(effect(&ui(&mut b, "follow", "new"), "open").is_none());
    b.handle(review);
    assert!(effect(&ui(&mut b, "follow", "same"), "open").is_none());
    let out = b.handle(json!([
        "request",
        2,
        1,
        "https://reader.example/next?utm_source=ad",
        "mainFrame",
        PAGE,
        "new",
        true
    ]));
    assert_eq!(out["answer"]["allow"], false);
    assert_eq!(
        effect(&out, "open"),
        Some(&json!([
            "open",
            3,
            1,
            "https://reader.example/next",
            100,
            true
        ]))
    );
    assert!(b.tab().isolated);
}

#[test]
fn permission_refresh_invalidates_old_views_and_is_scoped_to_an_origin() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    ui(&mut b, "new", "");
    visit(&mut b, "https://reader.example:8443/start");
    ui(&mut b, "isolated", "");
    visit(&mut b, PAGE);
    assert!(effect(
        &ui(&mut b, "scripts", "https://reader.example:8443"),
        "notice"
    )
    .is_some());
    let granted = ui(&mut b, "scripts", ORIGIN);
    assert_eq!(granted["state"]["scripts"], true);
    assert_eq!(granted["state"]["assets"], false);
    assert_eq!(
        b.tabs.iter().map(|t| t.revision).collect::<Vec<_>>(),
        [2, 1, 2]
    );
    assert!(b.tabs[1].ready());
    assert!(!b.tabs[0].ready());
    b.handle(json!(["page",3,1,{"url":PAGE,"title":"obsolete"}]));
    assert!(!b.tab().ready());
    let forged = b.handle(json!(["request", 1, 1, PAGE, "mainFrame", "", ""]));
    assert_eq!(forged["answer"]["allow"], false);
    event(&mut b, "page", json!({"url":"https://other.example/"}));
    assert!(!b.tab().ready());
    event(
        &mut b,
        "page",
        json!({"url":PAGE,"title":"Clean\u{202e} title"}),
    );
    assert_eq!(b.tab().title, "Clean title");
    ui(&mut b, "revoke", ORIGIN);
    assert!(b.permissions.list().is_empty());
    assert_eq!(
        b.tabs.iter().map(|t| t.revision).collect::<Vec<_>>(),
        [3, 1, 3]
    );
}

#[test]
fn activity_is_bounded_deduplicated_and_uses_fixed_reasons() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    for why in [
        "Third-party resource blocked",
        "Third-party resource blocked",
        "https://sensitive.example/",
    ] {
        event(&mut b, "blocked", json!(why));
    }
    assert_eq!(
        b.view()["activity"],
        json!(["Third-party resource blocked"])
    );
    for why in [
        "Socket request blocked",
        "Background report blocked",
        "Unsupported redirect blocked",
        "Website script blocked",
        "File transfer could not be reviewed",
    ] {
        event(&mut b, "blocked", json!(why));
    }
    assert_eq!(b.tab().activity.items().len(), 5);
    assert_eq!(
        b.view()["activity"][0],
        "File transfer could not be reviewed"
    );
}

#[test]
fn split_docks_reorder_and_layout_export_never_save_browsing_data() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    ui(&mut b, "scripts", ORIGIN);
    let mut layout = json!(Layout::default());
    layout["left"] = json!(["tabs", "downloads"]);
    layout["split_percent"] = json!(39);
    ui(&mut b, "layout", &layout.to_string());
    ui(&mut b, "isolated", "");
    ui(&mut b, "split-at", "[1,0]");
    assert_eq!(b.pair, Some([1, 2]));
    ui(&mut b, "reorder", "[1,2]");
    assert_eq!(b.tab().id, 1);
    assert_eq!(b.tabs[0].id, 2);
    ui(&mut b, "swap", "");
    assert_eq!(b.pair, Some([2, 1]));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.json");
    b.handle(json!(["save-layout", 1, path]));
    let data = fs::read_to_string(&path).unwrap();
    layout["split"] = json!(true);
    assert_eq!(serde_json::from_str::<Value>(&data).unwrap(), layout);
    assert!(!data.contains("reader.example"));
    ui(&mut b, "close", "2");
    assert_eq!(b.pair, None);
    ui(&mut b, "reset", "");
    b.handle(json!(["load-layout", 1, path]));
    assert_eq!(b.layout, Layout::default());
    let session = b.session;
    b.handle(json!(["load-layout", session, path]));
    assert_eq!(b.layout.split_percent, 39);
    assert_eq!(b.tabs.len(), 2);
    assert!(b.tabs.iter().all(|t| t.url.is_empty()));
    ui(&mut b, "defaults", "");
    b.handle(json!(["save-layout", session, path]));
    assert_eq!(fs::read_to_string(path).unwrap(), data);
}

fn reserve(b: &mut Browser) -> (u64, PathBuf) {
    let session = b.session;
    serde_json::from_value(b.handle(json!(["reserve", session]))["answer"].take()).unwrap()
}
fn stage(b: &mut Browser) -> (u64, PathBuf) {
    let (id, path) = reserve(b);
    let t = b.tab();
    let out = b.handle(json!([
        "download",
        t.id,
        t.revision,
        FILE,
        "sample.txt",
        id
    ]));
    assert_eq!(out["answer"], id);
    assert_eq!(out["state"]["files"]["current"]["phase"], "receiving");
    assert!(!out["state"].to_string().contains("download.part"));
    (id, path)
}
fn settled(b: &mut Browser) -> Value {
    let start = Instant::now();
    loop {
        let out = b.handle(json!(["poll"]));
        if !matches!(
            b.view()["files"]["current"]["phase"].as_str(),
            Some("scanning" | "releasing")
        ) {
            return out;
        }
        assert!(
            start.elapsed() < Duration::from_secs(100),
            "file worker timeout"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn download_requires_approval_rechecks_bytes_and_never_overwrites() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    let (id, path) = stage(&mut b);
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("sample.txt");
    b.handle(json!(["save-to", id, dest]));
    assert!(!dest.exists());
    fs::write(&path, b"review these bytes").unwrap();
    b.handle(json!(["complete", id, true]));
    let report = settled(&mut b);
    assert_eq!(report["state"]["files"]["current"]["level"], "incomplete");
    assert_eq!(report["state"]["files"]["current"]["report"]["size"], 18);
    assert!(effect(&ui(&mut b, "file-save", &id.to_string()), "save").is_some());
    fs::write(&dest, b"keep").unwrap();
    b.handle(json!(["save-to", id, dest]));
    assert!(effect(&settled(&mut b), "notice").is_some());
    assert_eq!(fs::read(&dest).unwrap(), b"keep");
    let next = dir.path().join("approved.txt");
    b.handle(json!(["save-to", id, next]));
    settled(&mut b);
    assert_eq!(fs::read(next).unwrap(), b"review these bytes");
    assert!(!path.exists());
    assert!(b.view()["files"]["current"].is_null());
}

#[test]
fn incomplete_or_changed_transfers_do_not_release_files() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    let (id, path) = stage(&mut b);
    fs::write(&path, b"partial").unwrap();
    b.handle(json!(["complete", id, false]));
    assert_eq!(b.view()["files"]["current"]["phase"], "error");
    assert!(effect(&ui(&mut b, "file-save", &id.to_string()), "save").is_none());
    ui(&mut b, "file-delete", &id.to_string());
    assert!(!path.exists());
    let (id, path) = stage(&mut b);
    fs::write(&path, b"original").unwrap();
    b.handle(json!(["complete", id, true]));
    settled(&mut b);
    fs::write(&path, b"modified").unwrap();
    let root = tempfile::tempdir().unwrap();
    let dest = root.path().join("must-not-exist.txt");
    b.handle(json!(["save-to", id, dest]));
    settled(&mut b);
    assert_eq!(b.view()["files"]["current"]["phase"], "error");
    assert!(!dest.exists());
}

#[test]
fn stale_reservations_cannot_be_reused_or_completed_after_reset() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    let (id, path) = reserve(&mut b);
    fs::write(&path, b"stale").unwrap();
    assert!(b.handle(json!(["download", 1, 0, FILE, "old", id]))["answer"].is_null());
    assert!(!path.exists());
    let (next, other) = stage(&mut b);
    assert_ne!(id, next);
    assert_ne!(path, other);
    assert!(b.handle(json!(["reserve", 1]))["answer"].is_null());
    fs::write(&other, b"pending").unwrap();
    ui(&mut b, "reset", "");
    assert!(!other.exists());
    assert!(b
        .handle(json!(["complete", next, true]))
        .get("state")
        .is_none());
    assert!(b.handle(json!(["reserve", 1]))["answer"].is_null());
    assert_eq!(b.view()["files"]["current"], Value::Null);
}

#[test]
fn upload_releases_only_a_snapshot_to_the_original_recipient() {
    let mut b = Browser::new();
    visit(&mut b, PAGE);
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("example.txt");
    fs::write(&original, b"sample").unwrap();
    let wrong = b.handle(json!(["upload", 1, 1, FILE, 5, original]));
    assert!(wrong["answer"].is_null());
    let response = b.handle(json!(["upload", 1, 1, PAGE, 6, original]));
    let id = response["answer"].as_u64().unwrap().to_string();
    assert!(!response["state"]
        .to_string()
        .contains(dir.path().file_name().unwrap().to_str().unwrap()));
    settled(&mut b);
    fs::write(&original, b"newer data").unwrap();
    ui(&mut b, "upload-release", &id);
    let result = settled(&mut b);
    let share = effect(&result, "share").unwrap();
    assert_eq!(
        (&share[1], &share[2], &share[3], &share[4]),
        (&json!(1), &json!(1), &json!(PAGE), &json!(6))
    );
    let copy = PathBuf::from(share[5].as_str().unwrap());
    assert_ne!(copy, original);
    assert_eq!(fs::read(&copy).unwrap(), b"sample");
    ui(&mut b, "home", "");
    assert!(!copy.exists());
    assert_eq!(fs::read(original).unwrap(), b"newer data");
}

#[test]
fn navigating_or_closing_cancels_a_file_selection() {
    for action in ["go", "close", "home"] {
        let mut b = Browser::new();
        visit(&mut b, PAGE);
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("fixture.txt");
        fs::write(&original, b"sample").unwrap();
        let out = b.handle(json!(["upload", 1, 1, PAGE, 8, original]));
        assert!(!out["answer"].is_null());
        let next = ui(&mut b, action, if action == "go" { FILE } else { "" });
        assert_eq!(
            effect(&next, "cancel-upload"),
            Some(&json!(["cancel-upload", 8]))
        );
        assert!(b.view()["files"]["current"].is_null());
        assert!(original.exists());
    }
}
