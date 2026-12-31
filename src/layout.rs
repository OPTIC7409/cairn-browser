//! Only geometry and known panel names may cross the manual file boundary.
use serde::{Deserialize, Serialize};
use std::io::{self, Read};

pub const MAX_LAYOUT: u64 = 4096;
pub const TOOLBAR: f64 = 80.0;
pub const FIND: f64 = 44.0;
pub const EDITOR: f64 = 44.0;
pub const PANE_BAR: f64 = 32.0;
pub const DIVIDER: f64 = 10.0;

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Panel {
    Tabs,
    Site,
    Session,
    Downloads,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub version: u8,
    pub left: Vec<Panel>,
    pub right: Vec<Panel>,
    pub left_width: u16,
    pub right_width: u16,
    pub split_percent: u8,
    #[serde(default)]
    pub split: bool,
}

impl Default for Layout {
    fn default() -> Self {
        Self {
            version: 1,
            left: vec![],
            right: vec![],
            left_width: 216,
            right_width: 222,
            split_percent: 50,
            split: false,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Geometry {
    pub top: f64,
    pub left: f64,
    pub right: f64,
    pub first: f64,
    pub second: f64,
    pub height: f64,
    pub divider: f64,
    pub pane_bar: f64,
    pub inspector: f64,
}
impl Layout {
    pub fn parse(reader: impl Read) -> io::Result<Self> {
        let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Invalid Cairn layout");
        let mut bytes = Vec::new();
        reader.take(MAX_LAYOUT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_LAYOUT {
            return Err(invalid());
        }
        let layout: Self = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        let mut seen = Vec::new();
        for panel in layout.left.iter().chain(&layout.right) {
            if seen.contains(panel) {
                return Err(invalid());
            }
            seen.push(*panel);
        }
        if layout.version != 1
            || !(162..=360).contains(&layout.left_width)
            || !(162..=360).contains(&layout.right_width)
            || !(25..=75).contains(&layout.split_percent)
        {
            return Err(invalid());
        }
        Ok(layout)
    }

    pub fn geometry(
        &self,
        w: f64,
        h: f64,
        split: bool,
        finding: bool,
        editing: bool,
        inspect: bool,
    ) -> Geometry {
        let top = TOOLBAR
            + if editing {
                EDITOR
            } else if finding {
                FIND
            } else {
                0.0
            };
        let pane_bar = if split { PANE_BAR } else { 0.0 };
        let divider = if split { DIVIDER } else { 0.0 };
        // Reserve space for the live inspector without ever overlaying a
        // website on trusted controls. Restore both docks when it closes.
        let inspector = if inspect {
            (w * 0.31).round().clamp(322., 368.)
        } else {
            0.
        };
        let available = (w - inspector - 420.).max(0.);
        let mut left = if self.left.is_empty() {
            0.
        } else {
            self.left_width as f64
        };
        let mut right = if self.right.is_empty() || inspect {
            0.
        } else {
            self.right_width as f64
        };
        if available < 162. {
            left = 0.;
            right = 0.;
        } else if right == 0. {
            left = left.min(available);
        } else if left == 0. {
            right = right.min(available);
        } else if left + right > available {
            // The window's minimum width leaves room for both rails.
            let min = 162_f64.min(available / 2.);
            left = (available * left / (left + right))
                .round()
                .clamp(min, available - min);
            right = available - left;
        }
        let center = (w - inspector - left - right - divider).max(0.);
        let min = 195_f64.min(center / 2.);
        let first = if split {
            (center * self.split_percent as f64 / 100.)
                .round()
                .clamp(min, center - min)
        } else {
            center
        };
        Geometry {
            top,
            left,
            right,
            first,
            second: center - first,
            height: (h - top - pane_bar).max(1.),
            divider,
            pane_bar,
            inspector,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn layout_roundtrip_is_geometry_only() {
        let l = Layout {
            left: vec![Panel::Session, Panel::Downloads],
            right: vec![Panel::Tabs],
            split: true,
            ..Layout::default()
        };
        let encoded = serde_json::to_vec(&l).unwrap();
        assert_eq!(Layout::parse(encoded.as_slice()).unwrap(), l);
        assert_eq!(
            serde_json::to_value(l).unwrap().as_object().unwrap().len(),
            7
        );
    }
    #[test]
    fn restores_a_split_without_embedded_browsing_data() {
        let old = r#"{"version":1,"left":[],"right":["site"],"left_width":200,"right_width":220,"split_percent":64}"#;
        let layout = Layout::parse(old.as_bytes()).unwrap();
        assert!(!layout.split);
        let saved = serde_json::to_value(Layout {
            split: true,
            ..layout
        })
        .unwrap();
        assert_eq!(saved["split"], true);
        assert_eq!(saved["split_percent"], 64);
        assert_eq!(saved.get("tabs"), None);
        assert_eq!(saved.get("url"), None);
    }
    #[test]
    fn rejects_extra_data_duplicates_unknown_panels_and_extreme_sizes() {
        let json = serde_json::to_string(&Layout::default()).unwrap();
        for invalid in [
            json.replace("[]", r#"["tabs"]"#),
            json.replace("[]", r#"["cookies"]"#),
            json.replace("216", "600"),
            json.replace("50", "0"),
            json.replace('{', r#"{"url":"https://example.com","#),
            format!("{json}{}", " ".repeat(4096)),
            "{}".to_string(),
        ] {
            assert!(Layout::parse(invalid.as_bytes()).is_err(), "{invalid}");
        }
    }
    #[test]
    fn panes_fit_inside_the_window_and_below_the_chrome() {
        for w in [820., 960., 1210., 1700.] {
            for percent in [25, 50, 75] {
                let l = Layout {
                    left: vec![Panel::Tabs],
                    right: vec![Panel::Site],
                    left_width: 360,
                    right_width: 300,
                    split_percent: percent,
                    ..Layout::default()
                };
                let g = l.geometry(w, 600., true, true, false, false);
                assert_eq!(g.left + g.right + g.first + g.second + g.divider, w);
                assert_eq!(g.height + g.top + g.pane_bar, 600.);
                assert!(g.left >= 162. && g.right >= 162. && g.first >= 195. && g.second >= 195.);
                assert!(g.top >= TOOLBAR);
                let tools = l.geometry(w, 600., true, false, false, true);
                assert_eq!(
                    tools.left
                        + tools.right
                        + tools.first
                        + tools.second
                        + tools.divider
                        + tools.inspector,
                    w
                );
                assert_eq!(tools.right, 0.);
                assert!(tools.left == 0. || tools.left >= 162.);
                assert!(tools.first >= 195. && tools.second >= 195.);
            }
        }
    }
}
