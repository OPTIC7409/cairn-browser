//! Decisions use the full canonical HTTPS origin, including any non-default port.
use crate::policy;
use serde::Serialize;
use std::collections::{BTreeMap, VecDeque};
use url::Url;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, Serialize)]
pub struct Access {
    pub scripts: bool,
    pub assets: bool,
}
#[derive(Default)]
pub struct Permissions(BTreeMap<String, Access>);
impl Permissions {
    pub fn get(&self, origin: &str) -> Access {
        self.0.get(origin).copied().unwrap_or_default()
    }
    pub fn change(&mut self, origin: &str, feature: &str) -> Option<Access> {
        if origin_for(origin).as_deref() != Some(origin) {
            return None;
        }
        let mut a = self.get(origin);
        match feature {
            "scripts" => a.scripts = !a.scripts,
            "assets" => a.assets = !a.assets,
            "revoke" => a = Access::default(),
            _ => return None,
        }
        if a == Access::default() {
            self.0.remove(origin);
        } else {
            self.0.insert(origin.into(), a);
        }
        Some(a)
    }
    pub fn list(&self) -> &BTreeMap<String, Access> {
        &self.0
    }
}
pub fn origin_for(s: &str) -> Option<String> {
    policy::remote(s)
        .ok()
        .map(|url| url.origin().ascii_serialization())
}
#[derive(Clone, Debug)]
pub struct LinkReview {
    pub source: String,
    pub url: Url,
    pub stripped: usize,
    pub new_tab: bool,
    pub download: bool,
}
impl LinkReview {
    pub fn new(source: &str, url: &Url, new_tab: bool, download: bool) -> Option<Self> {
        let source = origin_for(source)?;
        if source == url.origin().ascii_serialization() {
            return None;
        }
        let cleaned = policy::clean(url.clone());
        let stripped = url
            .query_pairs()
            .count()
            .saturating_sub(cleaned.query_pairs().count());
        Some(Self {
            source,
            url: cleaned,
            stripped,
            new_tab,
            download,
        })
    }
    pub fn snapshot(&self) -> serde_json::Value {
        serde_json::json!({"source":self.source, "url":self.url.as_str(),
            "origin": self.url.origin().ascii_serialization(),"stripped":self.stripped,
            "newTab":self.new_tab,"download":self.download})
    }
}
#[derive(Default)]
pub struct Activity(VecDeque<&'static str>);
impl Activity {
    pub fn record(&mut self, event: &'static str) {
        if self.0.front() != Some(&event) {
            self.0.push_front(event);
        }
        self.0.truncate(5);
    }
    pub fn items(&self) -> &VecDeque<&'static str> {
        &self.0
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grants_are_per_origin_until_cleared() {
        let mut session = Permissions::default();
        let site = origin_for("https://EXAMPLE.org:443/a").unwrap();
        assert_eq!(site, "https://example.org");
        session.change(&site, "scripts").unwrap();
        assert!(
            session
                .get(&origin_for("https://example.org/login").unwrap())
                .scripts
        );
        for other in [
            "https://example.org:8080",
            "https://blog.example.org",
            "https://example.org.test",
        ] {
            assert!(!session.get(other).scripts);
        }
        assert!(session
            .change("https://example.org/path", "scripts")
            .is_none());
        session.change(&site, "assets");
        session.change(&site, "scripts");
        assert_eq!(
            session.get(&site),
            Access {
                scripts: false,
                assets: true
            }
        );
        session.change(&site, "revoke");
        assert!(session.list().is_empty());
    }
    #[test]
    fn review_precedes_cross_site_clicks_with_clean_destination() {
        let source = "https://news.example/inbox?q=personal";
        let to =
            Url::parse("https://shop.example/item?a=1&fbclid=2&utm_source=news#details").unwrap();
        let review = LinkReview::new(source, &to, true, false).unwrap();
        assert_eq!(review.source, "https://news.example");
        assert_eq!(review.stripped, 2);
        assert_eq!(review.url.as_str(), "https://shop.example/item?a=1#details");
        assert!(review.new_tab);
        assert!(LinkReview::new("https://shop.example:443/", &to, false, false).is_none());
        assert!(LinkReview::new("https://shop.example:444/", &to, false, false).is_some());
    }
}
