// The pages of a document draw the same whichever page the worker had open
// before: a sheet, thumbnails of other pages (an older app sends them with
// `hold: false`, which the worker now ignores), a tile of the sheet, the
// sheet again.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::process::{Command, Stdio};

// Three pages, each a square of its own colour.
fn three_pages() -> Vec<u8> {
    let colours = ["1 0 0", "0 1 0", "0 0 1"];
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>".to_string(),
    ];
    for (i, colour) in colours.iter().enumerate() {
        let content = format!("{colour} rg 10 10 80 80 re f\n");
        objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents {} 0 R >>", 4 + 2 * i));
        objects.push(format!("<< /Length {} >>\nstream\n{}endstream", content.len(), content));
    }
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, object).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).as_bytes());
    pdf
}

fn exchange(stdin: &mut impl Write, stdout: &mut impl BufRead, request: serde_json::Value) -> serde_json::Value {
    writeln!(stdin, "{request}").unwrap();
    stdin.flush().unwrap();
    let mut line = String::new();
    stdout.read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

#[test]
fn pages_draw_the_same_in_any_order() {
    let lib_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../open-pdf-studio/src-tauri/binaries/linux-x64");
    if cfg!(target_os = "linux") && !lib_dir.join("libpdfium.so").exists() {
        eprintln!("Skipping: Linux PDFium runtime is unavailable");
        return;
    }
    let unique = format!("{}-{}", std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
    let path = std::env::temp_dir().join(format!("oculith-hold-{unique}.pdf"));
    std::fs::write(&path, three_pages()).unwrap();

    let slot = 98;
    let mut command = Command::new(env!("CARGO_BIN_EXE_pdfium-worker"));
    command.arg(slot.to_string()).arg(&unique).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
    if cfg!(target_os = "linux") {
        command.current_dir(&lib_dir);
    }
    // On Windows the worker is told where the bundled pdfium.dll is; without
    // this it cannot load the library and never reports ready.
    if cfg!(target_os = "windows") {
        let arch = if cfg!(target_arch = "aarch64") { "win-arm64" } else { "win-x64" };
        command.env(
            "OCUDRAW_PDFIUM_DIR",
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../open-pdf-studio/src-tauri/binaries").join(arch),
        );
    }
    let mut child = command.spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut ready = String::new();
    stdout.read_line(&mut ready).unwrap();
    assert!(ready.contains("\"op\":\"ready\""), "{ready}");
    let shm = std::env::temp_dir().join(format!("pdfium-worker-{unique}-{slot}.shm"));
    let pixels = |response: &serde_json::Value| {
        assert_eq!(response["ok"], true, "{response}");
        let mut file = File::open(&shm).unwrap();
        file.seek(SeekFrom::Start(32)).unwrap();
        let mut bytes = vec![0; response["shm_bytes"].as_u64().unwrap() as usize];
        file.read_exact(&mut bytes).unwrap();
        bytes
    };
    let mut id = 0;
    let mut render = |stdin: &mut std::process::ChildStdin, stdout: &mut BufReader<std::process::ChildStdout>, page: u32, hold: bool| {
        id += 1;
        let mut request = serde_json::json!({ "op":"render", "id":id, "path":path, "page_index":page, "scale":1.0, "rotation":0 });
        if !hold { request["hold"] = serde_json::json!(false); }
        exchange(stdin, stdout, request)
    };
    // The middle pixel of a page: its square's colour.
    let middle = |bytes: &[u8]| { let i = (50 * 100 + 50) * 4; [bytes[i], bytes[i + 1], bytes[i + 2]] };

    // A thumbnail with no page open yet, then the sheet, then thumbnails of
    // the other pages, then the sheet again.
    let thumb_first = pixels(&render(&mut stdin, &mut stdout, 2, false));
    let sheet = pixels(&render(&mut stdin, &mut stdout, 0, true));
    let thumb_1 = pixels(&render(&mut stdin, &mut stdout, 1, false));
    let thumb_2 = pixels(&render(&mut stdin, &mut stdout, 2, false));
    let tile = pixels(&exchange(&mut stdin, &mut stdout, serde_json::json!({ "op":"render_region", "id":90, "path":path,
        "page_index":0, "scale":1.0, "rotation":0, "region_x_pt":0.0, "region_y_pt":0.0, "region_w_pt":100.0, "region_h_pt":100.0 })));
    let sheet_again = pixels(&render(&mut stdin, &mut stdout, 0, true));
    let own_thumb = pixels(&render(&mut stdin, &mut stdout, 0, false));
    let held_1 = pixels(&render(&mut stdin, &mut stdout, 1, true));

    assert_eq!(middle(&sheet), [255, 0, 0]);
    assert_eq!(middle(&thumb_1), [0, 255, 0]);
    assert_eq!(middle(&thumb_2), [0, 0, 255]);
    assert_eq!(thumb_first, thumb_2, "the same page, held or not");
    assert_eq!(thumb_1, held_1, "the same page, held or not");
    assert_eq!(sheet_again, sheet);
    assert_eq!(own_thumb, sheet);
    assert_eq!(tile, sheet, "a tile of the whole page after the thumbnails");

    writeln!(stdin, "{{\"op\":\"shutdown\"}}").unwrap();
    drop(stdin);
    assert!(child.wait().unwrap().success());
    std::fs::remove_file(path).unwrap();
}
