//! A process of its own (one test file is one program), so no other test has
//! loaded the library first.

use open_pdf_geos::{load, ring_area, version, LIBRARY_NAME};

#[test]
fn without_a_usable_library_every_operation_answers_with_an_error() {
    let square = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    assert!(ring_area(&square).is_err());

    let folder = std::env::temp_dir().join(format!("open-pdf-geos-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let missing = load(&folder).unwrap_err();
    assert!(missing.contains("not installed"), "{missing}");

    // A damaged or foreign file is refused, not run.
    std::fs::write(folder.join(LIBRARY_NAME), b"not a library").unwrap();
    let damaged = load(&folder).unwrap_err();
    assert!(damaged.contains("did not load"), "{damaged}");
    std::fs::remove_dir_all(&folder).unwrap();

    assert!(load(std::path::Path::new("relative")).unwrap_err().contains("absolute"));
    assert_eq!(version(), None);
    let error = ring_area(&square).unwrap_err().to_string();
    assert_eq!(error, "geometry engine is not available");
}
