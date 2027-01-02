//! Network-independent decisions. Only explicit address-bar submissions can become searches.
use url::{form_urlencoded, Url};

#[cfg(any(all(target_os = "macos", feature = "appkit"), test))]
pub const ASSET_RULES: &str = include_str!("assets.json");
#[cfg(any(all(target_os = "macos", feature = "appkit"), test))]
pub const RULES: &str = include_str!("rules.json");
pub const MAX_INPUT: usize = 16 * 1024;
const INVALID: &str =
    "Check the address. Use an HTTPS URL, or start a search with ? followed by a space.";
const BLOCKED: &str = "Cairn only opens HTTPS pages without embedded credentials.";

pub fn address(input: &str) -> Result<Url, &'static str> {
    destination(input).map(|(url, _)| url)
}

pub fn preview(input: &str) -> String {
    match destination(input) {
        Ok((_, true)) => "Search DuckDuckGo".to_string(),
        Ok((url, false)) => format!("Open {}", url.origin().ascii_serialization()),
        Err(_) => "Blocked · Check address".to_string(),
    }
}

fn destination(input: &str) -> Result<(Url, bool), &'static str> {
    let s = input.trim();
    if s.is_empty() || s.len() > MAX_INPUT || s.chars().any(unsafe_char) {
        return Err(INVALID);
    }
    if let Some(q) = s.strip_prefix("? ") {
        return search(q.trim()).map(|url| (url, true));
    }

    let first = s.split_whitespace().next().ok_or(INVALID)?;
    let looks_like_url = first.contains(['.', ':', '/', '?', '#', '@', '[', ']', '\\'])
        || first.eq_ignore_ascii_case("localhost")
        || first.contains(['。', '．', '｡']);
    if !looks_like_url {
        // Avoid accidentally sending pasted paths, credentials or URLs as queries.
        if s.contains(['@', '\\']) || s.contains("://") {
            return Err(INVALID);
        }
        return search(s).map(|url| (url, true));
    }

    let lower = s.to_ascii_lowercase();
    let rest = if lower.starts_with("https://") {
        &s[8..]
    } else if lower.starts_with("http://") {
        &s[7..]
    } else {
        s
    };
    let authority = rest.split(['/', '?', '#']).next().ok_or(INVALID)?;
    if authority.is_empty()
        || authority.starts_with(['.', '~'])
        || authority.chars().any(char::is_whitespace)
        || authority.contains('@')
        || rest.contains('\\')
    {
        return Err(BLOCKED);
    }
    let url = remote(&format!("https://{rest}"))?;
    // Reject bare scheme-like strings, even when their suffix happens to parse as a port.
    if rest == s
        && authority.contains(':')
        && !authority.starts_with('[')
        && !authority.contains('.')
        && !lower.starts_with("localhost:")
    {
        return Err(INVALID);
    }
    Ok((clean(url), false))
}

fn search(q: &str) -> Result<Url, &'static str> {
    if q.is_empty() {
        return Err(INVALID);
    }
    let mut url = Url::parse("https://html.duckduckgo.com/html/").unwrap();
    url.query_pairs_mut().append_pair("q", q);
    // URL encoding can expand a query beyond the maximum accepted at navigation.
    remote(url.as_str())
}

pub fn unsafe_char(ch: char) -> bool {
    ch.is_control()
        || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}')
}

/// Do not upgrade, search or repair values received from untrusted pages.
pub fn remote(raw: &str) -> Result<Url, &'static str> {
    if raw.len() > MAX_INPUT
        || raw.chars().any(unsafe_char)
        || !raw
            .get(..8)
            .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
        || raw.contains('\\')
        || raw[8..].starts_with('/')
    {
        return Err(BLOCKED);
    }
    let url = Url::parse(raw).map_err(|_| INVALID)?;
    let host = url.host_str().ok_or(INVALID)?.trim_end_matches('.');
    if !url.username().is_empty() || url.password().is_some() || host.is_empty() {
        return Err(BLOCKED);
    }
    if matches!(host, "onion" | "i2p") || host.ends_with(".onion") || host.ends_with(".i2p") {
        return Err("This address needs a separate network. Cairn uses a direct connection.");
    }
    Ok(url)
}

/// Only for activated GET links. Cross-origin clicks start a fresh request
/// without forwarding the referring page's headers.
pub fn fresh_link(source: &str, destination: Url) -> Option<Url> {
    let crosses_origin = !remote(source).is_ok_and(|s| s.origin() == destination.origin());
    let cleaned = clean(destination.clone());
    (crosses_origin || cleaned != destination).then_some(cleaned)
}

/// Keep the original byte representation of unrelated fields, including duplicate keys.
pub fn clean(mut url: Url) -> Url {
    if let Some(query) = url.query() {
        let kept = query
            .split('&')
            .filter(|pair| {
                let Some((name, _)) = form_urlencoded::parse(pair.as_bytes()).next() else {
                    return true;
                };
                let key = name.to_ascii_lowercase();
                !key.starts_with("utm_")
                    && !matches!(
                        key.as_str(),
                        "gclid"
                            | "dclid"
                            | "fbclid"
                            | "msclkid"
                            | "twclid"
                            | "ttclid"
                            | "mc_cid"
                            | "mc_eid"
                            | "gbraid"
                            | "wbraid"
                            | "igshid"
                            | "yclid"
                            | "srsltid"
                    )
            })
            .collect::<Vec<_>>()
            .join("&");
        if kept != query {
            url.set_query((!kept.is_empty()).then_some(&kept));
        }
    }
    url
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_uses_the_same_decision_as_submission() {
        assert_eq!(preview("intranet"), "Search DuckDuckGo");
        assert_eq!(preview("? example.org"), "Search DuckDuckGo");
        assert_eq!(
            preview("HTTP://example.com/private?q=test"),
            "Open https://example.com"
        );
        assert_eq!(preview("https://intranet"), "Open https://intranet");
        assert!(preview("invalid@example.com").starts_with("Blocked"));
    }
    #[test]
    fn upgrade_only_user_submissions() {
        for raw in ["example.com", "HTTP://Example.com", "https://example.com"] {
            assert_eq!(address(raw).unwrap().as_str(), "https://example.com/");
        }
        assert!(remote("http://example.com").is_err());
        assert!(remote("example.com").is_err());
        assert_eq!(
            address("[::1]:8443/path").unwrap().as_str(),
            "https://[::1]:8443/path"
        );
        assert_eq!(
            address("localhost:443").unwrap().as_str(),
            "https://localhost/"
        );
        assert_eq!(
            address("例え.テスト").unwrap().host_str(),
            Some("xn--r8jz45g.xn--zckzah")
        );
    }

    #[test]
    fn refuse_local_schemes_secrets_and_malformed_addresses() {
        for s in [
            "file:///private/key",
            "/private/fixture/file",
            "~/private",
            "../notes",
            "javascript:1",
            "data:text/html,hi",
            "about:blank",
            "user:password@example.org",
            "person@example.com",
            "https://u:p@host/",
            "mailto:user@example.com",
            "https:///example.org",
            "bad.host name",
            "https://",
            "bad.onion.",
            "hidden.i2p",
            "https://foo.ONION:9090/",
            "a\nb",
            "https://x.\u{202e}com",
            "example.com:xxx",
            "a\\b.com",
            "ftp://example.com",
            "  ",
        ] {
            assert!(address(s).is_err(), "accepted {s:?}");
            assert!(remote(s).is_err(), "allowed page load {s:?}");
        }
        assert!(address(&"a".repeat(MAX_INPUT + 1)).is_err());
    }

    #[test]
    fn cross_origin_links_do_not_reuse_the_original_request() {
        let source = "https://example.org/private?q=secret";
        for to in [
            "https://example.org:8080/",
            "https://other.example.org/",
            "https://example.org/?utm_campaign=test",
        ] {
            let url = remote(to).unwrap();
            assert_eq!(fresh_link(source, url.clone()), Some(clean(url)));
        }
        assert_eq!(
            fresh_link(source, remote("https://example.org:443/#anchor").unwrap()),
            None
        );
    }

    #[test]
    fn do_not_search_ambiguous_input_unless_explicitly_requested() {
        for raw in [
            "a person@example.org",
            "test https://example.org",
            "bad.host garbage",
            "file:/tmp/data",
        ] {
            assert!(address(raw).is_err());
            assert_eq!(
                address(&format!("? {raw}"))
                    .unwrap()
                    .query_pairs()
                    .next()
                    .unwrap()
                    .1,
                raw
            );
        }
        assert!(address(&"é".repeat(MAX_INPUT / 2)).is_err());
    }

    #[test]
    fn preserve_query_bytes_and_remove_only_known_fields() {
        let url =
            "https://example.com/?A=hello%20world&u%74m_source=a&empty&FBCliD=x&A=+&q=%2f#frag";
        let dest = address(url).unwrap();
        assert_eq!(
            dest.as_str(),
            "https://example.com/?A=hello%20world&empty&A=+&q=%2f#frag"
        );
        assert_eq!(clean(dest.clone()), dest);
        assert_eq!(
            address("example.com?gclid=1#part").unwrap().as_str(),
            "https://example.com/#part"
        );
    }

    #[test]
    fn explicit_or_plain_search_is_one_parameter() {
        for s in ["cats & dogs #2", "? rust-lang.org examples", "cairns"] {
            let url = address(s).unwrap();
            assert_eq!(url.host_str(), Some("html.duckduckgo.com"));
            assert_eq!(url.query_pairs().count(), 1);
            assert_eq!(
                url.query_pairs().next().unwrap().1,
                s.trim_start_matches("? ")
            );
            assert!(url.fragment().is_none());
        }
    }

    #[test]
    fn rules_are_local_deny_rules() {
        for (json, third_party) in [(RULES, "block"), (ASSET_RULES, "block-cookies")] {
            let rules: serde_json::Value = serde_json::from_str(json).unwrap();
            let rules = rules.as_array().unwrap();
            for url in ["^http:", "^ws:", "^ftp:"] {
                assert!(rules.iter().any(|r| r["trigger"]["url-filter"] == url
                    && r["trigger"]["load-type"].is_null()
                    && r["action"]["type"] == "block"));
            }
            for url in ["^https:", "^wss:"] {
                assert!(rules.iter().any(|r| r["trigger"]["url-filter"] == url
                    && r["trigger"]["load-type"][0] == "third-party"
                    && r["action"]["type"] == third_party));
            }
            assert!(rules
                .iter()
                .any(|r| r["trigger"]["resource-type"][0] == "ping"
                    && r["action"]["type"] == "block"));
            assert!(rules
                .iter()
                .all(|r| r["action"]["type"] == "block" || r["action"]["type"] == third_party));
        }
    }
}
