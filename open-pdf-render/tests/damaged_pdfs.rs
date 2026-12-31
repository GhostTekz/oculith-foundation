//! Damaged and hostile PDFs must give an error or a page, never take the app
//! down: this parser runs inside the app, where a crash loses unsaved work.
//! The damage is made up here, the same on every run; a failure names its
//! seed. More with DAMAGED_PDFS=<n>.
use lopdf::{dictionary, Document, Object, Stream};
use open_pdf_render::{tile_render::TileScene, DocumentHandle};

/// The same numbers for the same seed, everywhere (splitmix64).
struct Random(u64);
impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

fn sheet(compress: bool) -> Vec<u8> {
    let mut doc = Document::with_version("1.7");
    let pages = doc.new_object_id();
    let mut content = b"q 1 0 0 1 10 10 cm 0.5 w 0 0 1 RG 0 0 m 180 180 l S 20 20 60 40 re f Q\nBT /F1 12 Tf 20 100 Td (PLAN) Tj ET /X0 Do\n".repeat(20);
    content.extend_from_slice(b"0 0 m 1 2 3 4 5 6 c h W n");
    let mut stream = Stream::new(dictionary! {}, content);
    let mut form = Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 50.into(), 50.into()] }, b"0 0 50 50 re S".to_vec());
    if compress {
        stream.compress().unwrap();
        form.compress().unwrap();
    }
    let (content, form) = (doc.add_object(stream), doc.add_object(form));
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages, "Contents" => content,
        "MediaBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font }, "XObject" => dictionary! { "X0" => form } },
    });
    doc.objects.insert(pages, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn damaged(source: &[u8], seed: u64) -> Vec<u8> {
    let mut r = Random(seed);
    let mut b = source.to_vec();
    match r.below(6) {
        0 => b.truncate(r.below(b.len())),
        1 | 2 => {
            for _ in 0..[1, 5, 50, 500][r.below(4)] {
                let i = r.below(b.len());
                b[i] = r.next() as u8;
            }
        }
        3 => {
            let i = r.below(b.len());
            let end = (i + r.below(400)).min(b.len());
            b.drain(i..end);
        }
        4 => {
            let i = r.below(b.len());
            let end = (i + r.below(400)).min(b.len());
            let part = b[i..end].to_vec();
            b.splice(i..i, part.into_iter().cycle().take((end - i) * 3));
        }
        // Lengths, counts and offsets that are far off.
        _ => {
            let digits: Vec<usize> = (0..b.len()).filter(|&i| b[i].is_ascii_digit()).collect();
            for _ in 0..[1, 10, 60][r.below(3)] {
                b[digits[r.below(digits.len())]] = b"0123456789-"[r.below(11)];
            }
        }
    }
    b
}

/// Everything the app asks of this crate for a page; errors are fine.
fn read(bytes: &[u8]) {
    if let Ok(doc) = DocumentHandle::load(bytes) {
        let pages = doc.page_count().min(3);
        for page in 0..pages {
            let _ = doc.analyze_page_type(page);
            let _ = doc.scene_unsupported_reason(page);
            let _ = doc.page_dimensions(page);
            let _ = doc.extract_draw_commands(page, 0);
            let _ = doc.render_page(page, 0.5, 0);
        }
        let _ = TileScene::build(bytes.to_vec());
    }
}

/// On a thread with the stack the app's workers have, so a file that would
/// overflow it there does so here.
fn on_a_worker(name: String, job: impl FnOnce() + Send + 'static) -> bool {
    std::thread::Builder::new().name(name).stack_size(2 * 1024 * 1024).spawn(job).unwrap().join().is_ok()
}

#[test]
fn a_damaged_file_never_panics() {
    let cases: u64 = std::env::var("DAMAGED_PDFS").ok().and_then(|n| n.parse().ok()).unwrap_or(3000);
    let sheets = [sheet(false), sheet(true)];
    let mut failed = Vec::new();
    for seed in 0..cases {
        let bytes = damaged(&sheets[(seed % 2) as usize], seed);
        if !on_a_worker(format!("seed-{seed}"), move || read(&bytes)) {
            failed.push(seed);
        }
    }
    assert!(failed.is_empty(), "{} of {cases} damaged files panicked, seeds {:?}", failed.len(), &failed[..failed.len().min(20)]);
}

/// A one-page file with `extra` objects from 10 on, a page dictionary with `page` in it, and `content`.
fn by_hand(page: &str, content: &str, extra: &[&str]) -> Vec<u8> {
    let mut objects = vec![
        (1, "<< /Type /Catalog /Pages 2 0 R >>".to_string()),
        (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string()),
        (3, format!("<< /Type /Page /Parent 2 0 R /Contents 4 0 R {page} >>")),
        (4, format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len())),
    ];
    objects.extend(extra.iter().enumerate().map(|(i, text)| (10 + i, text.to_string())));
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut table = String::from("xref\n0 1\n0000000000 65535 f \n");
    for (id, text) in &objects {
        table += &format!("{id} 1\n{:010} 00000 n \n", out.len());
        out.extend_from_slice(format!("{id} 0 obj\n{text}\nendobj\n").as_bytes());
    }
    let start = out.len();
    out.extend_from_slice(format!("{table}trailer\n<< /Size 400 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n").as_bytes());
    out
}

#[test]
fn a_file_built_to_break_the_reader_does_not() {
    const BOX: &str = "/MediaBox [0 0 200 200]";
    let form = "/Type /XObject /Subtype /Form /BBox [0 0 50 50]";
    let deep = |open: &str, close: &str, n: usize| format!("{}{}", open.repeat(n), close.repeat(n));
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("a plain page", by_hand(BOX, "0 0 m 9 9 l S", &[])),
        ("a form that draws itself", by_hand(&format!("{BOX} /Resources << /XObject << /X 10 0 R >> >>"), "/X Do",
            &[&format!("<< {form} /Resources << /XObject << /X 10 0 R >> >> /Length 5 >>\nstream\n/X Do\nendstream")])),
        // Packed forms were drawn before plain ones were, so this one has to be tried as well.
        ("a packed form that draws itself", by_hand(&format!("{BOX} /Resources << /XObject << /X 10 0 R >> >>"), "/X Do",
            &[&format!("<< {form} /Filter /ASCII85Decode /Resources << /XObject << /X 10 0 R >> >> /Length 9 >>\nstream\n03B>bDZ~>\nendstream")])),
        ("forms in forms in forms", {
            let forms: Vec<String> = (0..200).map(|i| format!("<< {form} /Resources << /XObject << /X {} 0 R >> >> /Length 5 >>\nstream\n/X Do\nendstream", i + 11)).collect();
            by_hand(&format!("{BOX} /Resources << /XObject << /X 10 0 R >> >>"), "/X Do", &forms.iter().map(String::as_str).collect::<Vec<_>>())
        }),
        ("two forms that draw each other", by_hand(&format!("{BOX} /Resources << /XObject << /X 10 0 R >> >>"), "/X Do",
            &[&format!("<< {form} /Resources << /XObject << /X 11 0 R >> >> /Length 11 >>\nstream\n/X Do /X Do\nendstream"),
              &format!("<< {form} /Resources << /XObject << /X 10 0 R >> >> /Length 11 >>\nstream\n/X Do /X Do\nendstream")])),
        ("a page that is its own parent", by_hand("/Parent 3 0 R", "0 0 m 9 9 l S", &[])),
        ("references in a circle", by_hand("/MediaBox 10 0 R /Resources 10 0 R", "/F Tf", &["11 0 R", "10 0 R"])),
        ("arrays in arrays in the page", by_hand(&format!("{BOX} /Deep {}", deep("[", "]", 50_000)), "n", &[])),
        ("dictionaries in dictionaries", by_hand(&format!("{BOX} /Deep {}", deep("<< /A ", " >>", 50_000)), "n", &[])),
        ("arrays in arrays in the drawing", by_hand(BOX, &format!("{} 0 d", deep("[", "]", 50_000)), &[])),
        ("saved states never restored", by_hand(BOX, &"q ".repeat(200_000), &[])),
        ("a sheet of no size", by_hand("/MediaBox [0 0 0 0]", "0 0 m 9 9 l S", &[])),
        ("a sheet of enormous size", by_hand("/MediaBox [0 0 1e30 1e30]", "0 0 m 9 9 l S", &[])),
        ("a sheet box with a number missing", by_hand("/MediaBox [0 0 200]", "0 0 m 9 9 l S", &[])),
        ("numbers that are none", by_hand(BOX, "1e999 -1e999 m 99999999999999999999 1 l 1e38 w S 0 0 0 0 0 0 cm 0 0 9 9 re f", &[])),
        ("a picture larger than its data", by_hand(&format!("{BOX} /Resources << /XObject << /I 10 0 R >> >>"), "/I Do",
            &["<< /Type /XObject /Subtype /Image /Width 100000 /Height 100000 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Length 3 >>\nstream\nabc\nendstream"])),
    ];
    for (name, bytes) in cases {
        let started = std::time::Instant::now();
        println!("{name}"); // a stack that overflows ends the test here: the last name says which
        assert!(on_a_worker(name.into(), move || read(&bytes)), "{name}");
        assert!(started.elapsed().as_secs() < 20, "{name} took {:?}", started.elapsed());
    }
}
