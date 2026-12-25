//! CAD plot style tables: `.ctb` (by colour index) and `.stb` (by name).
//!
//! A drawing does not hold its pens; the plot style table next to it does.
//! This module reads such a table and says how an object plots with it:
//! colour, greyscale, screening, line weight, line ends and joins. Line types
//! and fill patterns set in a table are read past and not applied.
//!
//! File layout: a text signature, a codec name and three little-endian sizes
//! ([`HEADER_LEN`] bytes together), then a zlib stream with nested
//! `name=value` / `name{ … }` text. The file is untrusted: its size, the
//! unpacked size and the number of styles all have a limit.

use super::style::Rgb;
use super::xref::open_regular;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

/// Extensions a plot style table may have.
pub const EXTENSIONS: &[&str] = &["ctb", "stb"];

const SIGNATURE: &[u8] = b"PIAFILEVERSION_2.0,";
const HEADER_LEN: usize = 60;
/// A full 255-colour table is about 5 KB packed and 100 KB unpacked.
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TEXT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_STYLES: usize = 4096;
const MAX_LINEWEIGHTS: usize = 1024;
/// Widest pen that is believed; the pen table has the same limit.
const MAX_LINEWEIGHT_MM: f64 = 10.0;

/// Colour values that mean "use the object's own colour".
const OBJECT_COLORS: [i64; 2] = [-1, 0xC3FF_FFFF_u32 as i32 as i64];
const GRAYSCALE: i64 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlotStyleKind {
    /// `.ctb`: the object's colour index picks the style.
    Color,
    /// `.stb`: the object or its layer names the style.
    Named,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PlotStyle {
    pub name: String,
    /// `None` = the object's own colour.
    pub color: Option<Rgb>,
    pub grayscale: bool,
    /// Ink strength in percent; 100 is full strength.
    pub screen: u8,
    /// `None` = the object's own line weight.
    pub lineweight_mm: Option<f64>,
    /// PDF line cap and join; `None` = leave as drawn.
    pub cap: Option<u8>,
    pub join: Option<u8>,
}

impl PlotStyle {
    /// The colour on paper for an object whose own colour on paper is `own`.
    pub fn paint(&self, own: Rgb) -> Rgb {
        let (r, g, b) = self.color.unwrap_or(own);
        let (r, g, b) = if self.grayscale {
            let l = (0.299 * r as f64 + 0.587 * g as f64 + 0.114 * b as f64).round() as u8;
            (l, l, l)
        } else {
            (r, g, b)
        };
        let ink = self.screen.min(100) as f64 / 100.0;
        let tint = |c: u8| (255.0 - (255.0 - c as f64) * ink).round() as u8;
        (tint(r), tint(g), tint(b))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlotStyleError {
    /// Missing, not a regular file, or not readable.
    Unreadable,
    /// Not a plot style table, or a damaged one.
    Invalid,
    TooLarge,
}

impl PlotStyleError {
    /// Fixed word for the window; never holds a path or file contents.
    pub fn code(self) -> &'static str {
        match self {
            PlotStyleError::Unreadable => "unreadable",
            PlotStyleError::Invalid => "invalid",
            PlotStyleError::TooLarge => "too_large",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PlotStyleTable {
    pub kind: PlotStyleKind,
    styles: Vec<PlotStyle>,
    by_aci: HashMap<u8, u16>,
    by_name: HashMap<String, u16>,
}

impl PlotStyleTable {
    pub fn load(path: &Path) -> Result<PlotStyleTable, PlotStyleError> {
        let known = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| EXTENSIONS.iter().any(|known| e.eq_ignore_ascii_case(known)));
        if !known {
            return Err(PlotStyleError::Invalid);
        }
        let file = open_regular(path).ok_or(PlotStyleError::Unreadable)?;
        if file.size() > MAX_FILE_BYTES {
            return Err(PlotStyleError::TooLarge);
        }
        PlotStyleTable::parse(&file.read().ok_or(PlotStyleError::Unreadable)?)
    }

    pub fn parse(data: &[u8]) -> Result<PlotStyleTable, PlotStyleError> {
        if !data.starts_with(SIGNATURE) || data.len() <= HEADER_LEN {
            return Err(PlotStyleError::Invalid);
        }
        let mut raw = Vec::new();
        flate2::read::ZlibDecoder::new(&data[HEADER_LEN..])
            .take(MAX_TEXT_BYTES + 1)
            .read_to_end(&mut raw)
            .map_err(|_| PlotStyleError::Invalid)?;
        if raw.len() as u64 > MAX_TEXT_BYTES {
            return Err(PlotStyleError::TooLarge);
        }
        PlotStyleTable::from_text(&String::from_utf8_lossy(&raw))
    }

    fn from_text(text: &str) -> Result<PlotStyleTable, PlotStyleError> {
        // Whether the table has a colour index says which kind it is; the
        // extension does not (a renamed file keeps its contents).
        let mut kind = None;
        let mut raw_styles: Vec<(usize, HashMap<&str, &str>)> = Vec::new();
        let mut lineweights: HashMap<usize, f64> = HashMap::new();
        let mut path: Vec<&str> = Vec::new();
        for line in text.lines() {
            let line = line.trim_matches(|c: char| c.is_whitespace() || c == '\0');
            if line.is_empty() {
                continue;
            }
            // `name=value` first: a description may well end in a brace.
            if let Some((key, value)) = line.split_once('=') {
                let (key, value) = (key.trim(), value.trim());
                match path.as_slice() {
                    [] if key == "aci_table_available" => {
                        kind = Some(if value.eq_ignore_ascii_case("true") { PlotStyleKind::Color } else { PlotStyleKind::Named });
                    }
                    ["custom_lineweight_table"] => {
                        if let (Ok(index), Some(mm)) = (key.parse::<usize>(), number(value)) {
                            if lineweights.len() < MAX_LINEWEIGHTS {
                                lineweights.insert(index, mm);
                            }
                        }
                    }
                    ["plot_style", _] => {
                        if let Some((_, fields)) = raw_styles.last_mut() {
                            fields.insert(key, value);
                        }
                    }
                    _ => {}
                }
            } else if let Some(name) = line.strip_suffix('{') {
                let name = name.trim();
                if path.as_slice() == ["plot_style"] {
                    let index = name.parse::<usize>().map_err(|_| PlotStyleError::Invalid)?;
                    if raw_styles.len() >= MAX_STYLES {
                        return Err(PlotStyleError::TooLarge);
                    }
                    raw_styles.push((index, HashMap::new()));
                }
                path.push(name);
            } else if line == "}" && path.pop().is_none() {
                return Err(PlotStyleError::Invalid);
            }
        }
        // An unclosed section is a file that was cut short.
        let kind = kind.filter(|_| path.is_empty() && !raw_styles.is_empty()).ok_or(PlotStyleError::Invalid)?;
        let mut table = PlotStyleTable { kind, styles: Vec::new(), by_aci: HashMap::new(), by_name: HashMap::new() };
        for (index, fields) in raw_styles {
            let style = read_style(&fields, &lineweights);
            let position = table.styles.len() as u16;
            match kind {
                // Entry 0 is colour 1.
                PlotStyleKind::Color => {
                    if let Some(aci) = index.checked_add(1).and_then(|aci| u8::try_from(aci).ok()) {
                        table.by_aci.insert(aci, position);
                    }
                }
                PlotStyleKind::Named => {
                    table.by_name.insert(style.name.to_lowercase(), position);
                }
            }
            table.styles.push(style);
        }
        Ok(table)
    }

    pub fn len(&self) -> usize {
        self.styles.len()
    }

    pub fn is_empty(&self) -> bool {
        self.styles.is_empty()
    }

    pub fn style(&self, index: u16) -> Option<&PlotStyle> {
        self.styles.get(index as usize)
    }

    /// The style of a colour index (1 to 255) in a colour table.
    pub fn for_aci(&self, aci: u8) -> Option<&PlotStyle> {
        self.by_aci.get(&aci).and_then(|index| self.style(*index))
    }

    /// Position of a named style; names ignore case, as in CAD.
    pub fn named(&self, name: &str) -> Option<u16> {
        self.by_name.get(&name.to_lowercase()).copied()
    }
}

/// A number; some writers put text in brackets after it.
fn number(value: &str) -> Option<f64> {
    value.split_whitespace().next()?.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn read_style(fields: &HashMap<&str, &str>, lineweights: &HashMap<usize, f64>) -> PlotStyle {
    let integer = |key: &str| fields.get(key).and_then(|v| number(v)).map(|v| v as i64);
    let color = integer("color").filter(|c| !OBJECT_COLORS.contains(c)).map(|color| {
        // `mode_color` holds the real RGB in its low 24 bits; `color` may be
        // the nearest index instead.
        let rgb = integer("mode_color").filter(|c| !OBJECT_COLORS.contains(c)).unwrap_or(color) as u32;
        ((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
    });
    PlotStyle {
        // Text values open with a quote and never close it.
        name: fields.get("name").map(|v| v.strip_prefix('"').unwrap_or(v).to_string()).unwrap_or_default(),
        color,
        grayscale: integer("color_policy").unwrap_or(0) & GRAYSCALE != 0,
        screen: integer("screen").map_or(100, |v| v.clamp(0, 100) as u8),
        // Entry 0 of the weight table is "use the object's line weight".
        lineweight_mm: integer("lineweight")
            .and_then(|index| usize::try_from(index).ok())
            .filter(|index| *index > 0)
            .and_then(|index| lineweights.get(&index).copied())
            .filter(|mm| *mm > 0.0 && *mm <= MAX_LINEWEIGHT_MM),
        cap: match integer("end_style") {
            Some(0) => Some(0),
            Some(1) => Some(2),
            Some(2) => Some(1),
            _ => None,
        },
        join: match integer("join_style") {
            Some(0) => Some(0),
            Some(1) => Some(2),
            Some(2) => Some(1),
            _ => None,
        },
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    //! Synthetic tables, packed the way CAD programs pack them.

    pub fn pack(text: &str, color: bool) -> Vec<u8> {
        use std::io::Write;
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(text.as_bytes()).unwrap();
        encoder.write_all(&[0]).unwrap();
        let body = encoder.finish().unwrap();
        let kind = if color { "CTBVER1" } else { "STBVER1" };
        let mut out = format!("PIAFILEVERSION_2.0,{kind},compress\r\npmzlibcodec").into_bytes();
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&(text.len() as u32 + 1).to_le_bytes());
        out.extend_from_slice(&(body.len() as u32).to_le_bytes());
        out.extend_from_slice(&body);
        out
    }

    /// `styles`: (entry number, name, extra lines).
    pub fn table(color: bool, styles: &[(usize, &str, &str)]) -> Vec<u8> {
        let mut text = format!(
            "description=\"test {{\naci_table_available={}\nscale_factor=1.0\napply_factor=FALSE\nplot_style{{\n",
            if color { "TRUE" } else { "FALSE" }
        );
        for (index, name, extra) in styles {
            text.push_str(&format!(" {index}{{\n  name=\"{name}\n  localized_name=\"{name}\n  description=\"\n{extra}\n }}\n"));
        }
        text.push_str("}\ncustom_lineweight_table{\n 0=0.0000\n 1=0.0500\n 2=0.3500 (x)\n 3=0.7000\n}\n");
        pack(&text, color)
    }

    pub const BLACK: &str = "  color=-16777216\n  mode_color=-16777216\n  color_policy=1\n  screen=100";
    pub const OBJECT: &str = "  color=-1\n  color_policy=1\n  screen=100\n  lineweight=0\n  end_style=4\n  join_style=5";
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;

    #[test]
    fn a_colour_table_gives_colour_weight_screen_and_ends_per_index() {
        let data = table(
            true,
            &[
                (0, "Color_1", &format!("{BLACK}\n  lineweight=2\n  end_style=0\n  join_style=0")),
                (1, "Color_2", "  color=-1006632961\n  color_policy=3\n  screen=50\n  lineweight=0"),
                (254, "Color_255", OBJECT),
                (255, "beyond", BLACK),
            ],
        );
        let table = PlotStyleTable::parse(&data).unwrap();
        assert_eq!((table.kind, table.len()), (PlotStyleKind::Color, 4));
        let red = table.for_aci(1).unwrap();
        assert_eq!((red.color, red.lineweight_mm, red.cap, red.join), (Some((0, 0, 0)), Some(0.35), Some(0), Some(0)));
        assert_eq!(red.paint((255, 0, 0)), (0, 0, 0));
        // Object colour, greyscale, half strength: 76 becomes 166.
        let yellow = table.for_aci(2).unwrap();
        assert_eq!((yellow.color, yellow.lineweight_mm, yellow.cap), (None, None, None));
        assert_eq!(yellow.paint((255, 0, 0)), (166, 166, 166));
        assert_eq!(table.for_aci(255).unwrap().paint((1, 2, 3)), (1, 2, 3));
        assert!(table.for_aci(0).is_none() && table.for_aci(3).is_none());
    }

    #[test]
    fn the_real_colour_comes_from_mode_color() {
        let data = table(true, &[(0, "Color_1", "  color=-1023410170\n  mode_color=-1040154573\n  screen=100")]);
        // -1040154573 = 0xC200_8033.
        assert_eq!(PlotStyleTable::parse(&data).unwrap().for_aci(1).unwrap().color, Some((0, 128, 51)));
    }

    #[test]
    fn a_named_table_is_found_by_name_whatever_the_case() {
        let data = table(false, &[(0, "Normal", OBJECT), (1, "Wall Heavy", "  color=-1\n  screen=100\n  lineweight=3")]);
        let table = PlotStyleTable::parse(&data).unwrap();
        assert_eq!(table.kind, PlotStyleKind::Named);
        let index = table.named("WALL heavy").unwrap();
        assert_eq!(table.style(index).unwrap().lineweight_mm, Some(0.7));
        assert!(table.named("other").is_none() && table.for_aci(1).is_none());
    }

    #[test]
    fn values_out_of_range_fall_back_to_the_object() {
        let data = table(
            true,
            &[
                (0, "a", "  color=-1\n  screen=900\n  lineweight=99"),
                (1, "b", "  color=x\n  screen=-5\n  lineweight=-3"),
                (18446744073709551615, "c", ""),
            ],
        );
        let table = PlotStyleTable::parse(&data).unwrap();
        assert_eq!((table.for_aci(1).unwrap().screen, table.for_aci(1).unwrap().lineweight_mm), (100, None));
        let b = table.for_aci(2).unwrap();
        assert_eq!((b.color, b.screen, b.lineweight_mm, b.paint((0, 0, 0))), (None, 0, None, (255, 255, 255)));
    }

    #[test]
    fn damaged_and_foreign_files_are_refused() {
        let good = table(true, &[(0, "Color_1", BLACK)]);
        assert_eq!(PlotStyleTable::parse(b""), Err(PlotStyleError::Invalid));
        assert_eq!(PlotStyleTable::parse(&good[..HEADER_LEN]), Err(PlotStyleError::Invalid));
        assert_eq!(PlotStyleTable::parse(&good[..good.len() - 20]), Err(PlotStyleError::Invalid));
        assert_eq!(PlotStyleTable::parse(&good[1..]), Err(PlotStyleError::Invalid));
        for text in ["", "aci_table_available=TRUE\n", "aci_table_available=TRUE\nplot_style{\n 0{\n", "}\n", "plot_style{\n 0{\n }\n}\n"] {
            assert_eq!(PlotStyleTable::parse(&pack(text, true)), Err(PlotStyleError::Invalid), "{text:?}");
        }
    }

    #[test]
    fn a_table_that_unpacks_without_end_is_refused() {
        let text = " ".repeat(MAX_TEXT_BYTES as usize + 10);
        assert_eq!(PlotStyleTable::parse(&pack(&text, true)), Err(PlotStyleError::TooLarge));
        let many: Vec<(usize, &str, &str)> = (0..=MAX_STYLES).map(|i| (i, "s", "")).collect();
        assert_eq!(PlotStyleTable::parse(&table(false, &many)), Err(PlotStyleError::TooLarge));
    }

    #[test]
    fn only_plot_style_files_are_opened() {
        let dir = std::env::temp_dir().join(format!("ops-plot-style-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("folder.ctb")).unwrap();
        let data = table(true, &[(0, "Color_1", BLACK)]);
        std::fs::write(dir.join("Mono.CTB"), &data).unwrap();
        std::fs::write(dir.join("mono.txt"), &data).unwrap();
        assert!(PlotStyleTable::load(&dir.join("Mono.CTB")).is_ok());
        assert_eq!(PlotStyleTable::load(&dir.join("mono.txt")), Err(PlotStyleError::Invalid));
        assert_eq!(PlotStyleTable::load(&dir.join("none.ctb")), Err(PlotStyleError::Unreadable));
        assert_eq!(PlotStyleTable::load(&dir.join("folder.ctb")), Err(PlotStyleError::Unreadable));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
