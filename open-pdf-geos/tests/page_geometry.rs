use open_pdf_geos::{
    area_with_hole, buffer_around, centerlines, clear_ground, cluster_points, contains_point,
    contains_points, corridor, covers_point, crossing_points, difference_area, flat_buffer_area,
    group_net_area, hull, intersection_area, largest_circle, load, locate_points, nearest_areas,
    net_area, node_lines, offset_curve, out_of_reach, overlaps, polygonize, rectangle_spot,
    ring_area, simplify_line, snap_line, split_shapes, tight_rectangle, union_area, AreaShape,
    Obstacles, OverlapItem,
};

/// Loads the library under GEOS_PREFIX. A run without one fails: these tests
/// must not pass without checking anything.
fn engine() {
    let prefix = std::env::var("GEOS_PREFIX").expect("set GEOS_PREFIX to a GEOS 3.14.1 build");
    let folder = if cfg!(windows) { "bin" } else { "lib" };
    let version = load(&std::path::Path::new(&prefix).join(folder)).expect("GEOS loads");
    assert_eq!(
        version, "3.14.1",
        "the stored areas were worked out with this release"
    );
}

fn near(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "area {actual} is outside {expected} ± {tolerance}"
    );
}

#[test]
fn unit_square_has_area_one() {
    engine();
    let square = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    near(ring_area(&square).unwrap(), 1.0, 1e-9);
}

#[test]
fn half_overlap_of_two_unit_squares_has_union_area_one_and_a_half() {
    engine();
    let left = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    let right = [(0.5, 0.0), (1.5, 0.0), (1.5, 1.0), (0.5, 1.0)];
    near(union_area(&left, &right).unwrap(), 1.5, 1e-9);
}

#[test]
fn square_with_a_square_hole_reports_the_net_area() {
    engine();
    let outer = [(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)];
    let hole = [(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)];
    near(area_with_hole(&outer, &hole).unwrap(), 3.0, 1e-9);
}

#[test]
fn flat_corridor_area_matches_width_times_length() {
    engine();
    let area = flat_buffer_area((0.0, 0.0), (10.0, 0.0), 2.0).unwrap();
    near(area, 20.0, 1e-6);
}

#[test]
fn net_area_subtracts_every_hole_and_counts_an_overlap_once() {
    engine();
    let outer = vec![(0.0, 0.0), (3.0, 0.0), (3.0, 3.0), (0.0, 3.0)];
    let hole_a = vec![(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)];
    // 1 by 1, inside the outer square, and clear of the first hole.
    let hole_b = vec![(1.7, 0.5), (2.7, 0.5), (2.7, 1.5), (1.7, 1.5)];
    near(net_area(&[outer], &[hole_a, hole_b]).unwrap(), 7.0, 1e-6);

    let left = vec![(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    let right = vec![(0.5, 0.0), (1.5, 0.0), (1.5, 1.0), (0.5, 1.0)];
    near(net_area(&[left, right], &[]).unwrap(), 1.5, 1e-6);
}

fn near_xy(actual: (f64, f64), expected: (f64, f64)) -> bool {
    (actual.0 - expected.0).abs() <= 1e-6 && (actual.1 - expected.1).abs() <= 1e-6
}

fn same_cycle(actual: &[(f64, f64)], expected: &[(f64, f64)]) {
    assert_eq!(actual.len(), expected.len(), "offset {actual:?}");
    let count = expected.len();
    let forward = (0..count).any(|shift| {
        (0..count).all(|index| near_xy(actual[(shift + index) % count], expected[index]))
    });
    let reverse = (0..count).any(|shift| {
        (0..count)
            .all(|index| near_xy(actual[(shift + index) % count], expected[count - 1 - index]))
    });
    assert!(
        forward || reverse,
        "offset {actual:?} is not the ring {expected:?}"
    );
}

#[test]
fn a_self_crossing_ring_reports_both_lobes() {
    engine();
    // (0,0)-(1,1) crosses (1,0)-(0,1) at (0.5,0.5). The shoelace of the ring
    // is 0. The two triangles each have area 0.25.
    let bowtie = vec![(0.0, 0.0), (1.0, 1.0), (1.0, 0.0), (0.0, 1.0)];
    near(net_area(&[bowtie], &[]).unwrap(), 0.5, 1e-6);
}

#[test]
fn group_net_counts_an_overlap_once_and_keeps_a_hole_until_it_is_filled() {
    engine();
    let left = shape(&[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)], &[]);
    let right = shape(&[(0.5, 0.0), (1.5, 0.0), (1.5, 1.0), (0.5, 1.0)], &[]);
    near(group_net_area(&[left, right]).unwrap(), 1.5, 1e-6);

    let apart = shape(&[(2.0, 0.0), (3.0, 0.0), (3.0, 1.0), (2.0, 1.0)], &[]);
    let bowtie = shape(&[(0.0, 0.0), (1.0, 1.0), (1.0, 0.0), (0.0, 1.0)], &[]);
    near(group_net_area(&[bowtie, apart]).unwrap(), 1.5, 1e-6);

    let donut = shape(
        &[(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)],
        &[&[(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)]],
    );
    near(group_net_area(&[donut]).unwrap(), 3.0, 1e-6);
    let open = shape(
        &[(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)],
        &[&[(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)]],
    );
    let plug = shape(&[(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)], &[]);
    near(group_net_area(&[open, plug]).unwrap(), 4.0, 1e-6);
}

fn shape(outer: &[(f64, f64)], holes: &[&[(f64, f64)]]) -> AreaShape {
    AreaShape {
        parts: vec![outer.to_vec()],
        holes: holes.iter().map(|ring| ring.to_vec()).collect(),
    }
}

#[test]
fn crossing_points_are_only_the_places_two_paths_meet() {
    engine();
    let horizontal = [(0.0, 1.0), (2.0, 1.0)];
    let vertical = [(1.0, 0.0), (1.0, 2.0)];
    let hit = crossing_points(&horizontal, &vertical).unwrap();
    assert_eq!(hit.len(), 1, "{hit:?}");
    assert!(near_xy(hit[0], (1.0, 1.0)), "{hit:?}");

    let miss = [(0.0, 0.0), (1.0, 0.0)];
    let above = [(0.0, 1.0), (1.0, 1.0)];
    assert!(crossing_points(&miss, &above).unwrap().is_empty());

    let overlap = [(0.0, 0.0), (2.0, 0.0)];
    let along = [(1.0, 0.0), (3.0, 0.0)];
    assert!(
        crossing_points(&overlap, &along).unwrap().is_empty(),
        "a collinear overlap is not a corner"
    );

    let ridge = [(0.0, 0.0), (1.0, 2.0), (2.0, 0.0)];
    let both = crossing_points(&horizontal, &ridge).unwrap();
    assert_eq!(both.len(), 2, "{both:?}");
    assert!(
        both.iter().any(|point| near_xy(*point, (0.5, 1.0)))
            && both.iter().any(|point| near_xy(*point, (1.5, 1.0))),
        "{both:?}"
    );

    let tee = crossing_points(&[(0.0, 0.0), (2.0, 0.0)], &[(1.0, 0.0), (1.0, 1.0)]).unwrap();
    assert_eq!(tee.len(), 1, "{tee:?}");
    assert!(near_xy(tee[0], (1.0, 0.0)), "{tee:?}");
}

#[test]
fn offset_of_a_horizontal_segment_follows_the_page_side() {
    engine();
    let line = [(0.0, 0.0), (10.0, 0.0)];
    let left = offset_curve(&line, 2.0, 1.0, false).unwrap();
    assert_eq!(left.len(), 2, "{left:?}");
    assert!(
        near_xy(left[0], (0.0, -2.0)) && near_xy(left[1], (10.0, -2.0)),
        "{left:?}"
    );

    let right = offset_curve(&line, 2.0, -1.0, false).unwrap();
    assert_eq!(right.len(), 2, "{right:?}");
    assert!(
        near_xy(right[0], (0.0, 2.0)) && near_xy(right[1], (10.0, 2.0)),
        "{right:?}"
    );
}

#[test]
fn offset_of_a_square_expands_through_the_mitred_corners() {
    engine();
    let square = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    let expanded = offset_curve(&square, 1.0, 1.0, true).unwrap();
    same_cycle(
        &expanded,
        &[(-1.0, -1.0), (2.0, -1.0), (2.0, 2.0), (-1.0, 2.0)],
    );

    let inset = offset_curve(&square, 0.25, -1.0, true).unwrap();
    same_cycle(
        &inset,
        &[(0.25, 0.25), (0.75, 0.25), (0.75, 0.75), (0.25, 0.75)],
    );
}

#[test]
fn contains_excludes_the_boundary_and_covers_includes_it() {
    engine();
    let square = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    assert!(contains_point(&square, 0.5, 0.5).unwrap());
    assert!(covers_point(&square, 0.5, 0.5).unwrap());
    assert!(!contains_point(&square, 2.0, 2.0).unwrap());
    assert!(!covers_point(&square, 2.0, 2.0).unwrap());
    assert!(!contains_point(&square, 0.0, 0.0).unwrap());
    assert!(covers_point(&square, 0.0, 0.0).unwrap());

    let answers = contains_points(&square, &[(0.5, 0.5), (2.0, 2.0), (0.0, 0.0)]).unwrap();
    assert_eq!(answers, vec![true, false, false]);
}

#[test]
fn simplify_drops_a_collinear_point_and_keeps_square_corners() {
    engine();
    let line = [(0.0, 0.0), (0.5, 0.0), (1.0, 0.0)];
    assert_eq!(
        simplify_line(&line, 0.0, false).unwrap(),
        vec![(0.0, 0.0), (1.0, 0.0)]
    );
    assert!(simplify_line(&line, -0.1, false).is_err());
    assert!(simplify_line(&[(0.0, 0.0)], 0.0, false).is_err());
    assert!(simplify_line(&[(0.0, 0.0), (1.0, 0.0)], 0.0, true).is_err());

    let square = [(0.0, 0.0), (0.5, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    let closed = simplify_line(&square, 0.0, true).unwrap();
    assert_ne!(closed.first(), closed.last());
    same_cycle(&closed, &[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]);
}

#[test]
fn polygonize_unit_square_edges_have_area_one() {
    engine();
    let lines = vec![
        vec![(0.0, 0.0), (1.0, 0.0)],
        vec![(1.0, 0.0), (1.0, 1.0)],
        vec![(1.0, 1.0), (0.0, 1.0)],
        vec![(0.0, 1.0), (0.0, 0.0)],
    ];
    let faces = polygonize(&lines).unwrap();
    assert_eq!(faces.len(), 1, "{faces:?}");
    near(faces[0].area, 1.0, 1e-9);
    assert!(faces[0].holes.is_empty(), "{faces:?}");
    same_cycle(
        &faces[0].shell,
        &[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
    );
    assert!(polygonize(&[vec![(0.0, 0.0), (1.0, 0.0)]])
        .unwrap()
        .is_empty());
}

#[test]
fn half_overlap_intersection_and_difference_are_one_half() {
    engine();
    let left = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    let right = [(0.5, 0.0), (1.5, 0.0), (1.5, 1.0), (0.5, 1.0)];
    near(intersection_area(&left, &right).unwrap(), 0.5, 1e-9);
    near(difference_area(&left, &right).unwrap(), 0.5, 1e-9);
}

fn square_edges(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<Vec<(f64, f64)>> {
    vec![
        vec![(x0, y0), (x1, y0)],
        vec![(x1, y0), (x1, y1)],
        vec![(x1, y1), (x0, y1)],
        vec![(x0, y1), (x0, y0)],
    ]
}

#[test]
fn polygonize_donut_linework_locks_observed_faces() {
    engine();
    // GEOS 3.14.1 emits both the holed shell and the inner face. They share
    // no area, so the areas sum to the outer square.
    let mut lines = square_edges(0.0, 0.0, 2.0, 2.0);
    lines.extend(square_edges(0.5, 0.5, 1.5, 1.5));
    let faces = polygonize(&lines).unwrap();
    assert_eq!(faces.len(), 2, "{faces:?}");
    near(faces[0].area, 3.0, 1e-9);
    near(faces[1].area, 1.0, 1e-9);
    near(faces[0].area + faces[1].area, 4.0, 1e-9);
    assert_eq!(faces[0].holes.len(), 1, "{faces:?}");
    assert!(faces[1].holes.is_empty(), "{faces:?}");
    let outer = [(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)];
    let inner = [(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)];
    same_cycle(&faces[0].shell, &outer);
    same_cycle(&faces[0].holes[0], &inner);
    same_cycle(&faces[1].shell, &inner);
    assert_ne!(faces[0].shell.first(), faces[0].shell.last());
    assert_ne!(faces[1].shell.first(), faces[1].shell.last());
    assert_ne!(faces[0].holes[0].first(), faces[0].holes[0].last());
}

#[test]
fn an_island_inside_a_cavity_is_counted() {
    engine();
    // Outer 12 by 10, cavity 8 by 6, island 2 by 2: 120 - 48 + 4 = 76.
    // Uniting every part and then removing every hole gave 72: the cavity
    // took the island with it.
    let outer = vec![(0.0, 0.0), (12.0, 0.0), (12.0, 10.0), (0.0, 10.0)];
    let cavity = vec![(2.0, 2.0), (10.0, 2.0), (10.0, 8.0), (2.0, 8.0)];
    let island = vec![(4.0, 3.0), (6.0, 3.0), (6.0, 5.0), (4.0, 5.0)];
    let area = net_area(&[outer.clone(), island.clone()], &[cavity.clone()]).unwrap();
    near(area, 76.0, 1e-9);
    assert!((area - 72.0).abs() > 1e-9, "the island was lost");
    // The order the rings arrive in does not matter.
    near(net_area(&[island, outer], &[cavity]).unwrap(), 76.0, 1e-9);
}

#[test]
fn an_explicit_exterior_cut_removes_nothing() {
    engine();
    // A ring handed in as a hole but lying outside every part: 12*10 = 120.
    let outer = vec![(0.0, 0.0), (12.0, 0.0), (12.0, 10.0), (0.0, 10.0)];
    let outside = vec![(20.0, 0.0), (24.0, 0.0), (24.0, 3.0), (20.0, 3.0)];
    near(net_area(&[outer], &[outside]).unwrap(), 120.0, 1e-9);
}

/// The little of JSON the shared case file uses, so the crate needs no
/// parser dependency for one test.
#[derive(Debug)]
enum Json {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<Json>),
    Object(Vec<(String, Json)>),
}

impl Json {
    fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Object(entries) => entries.iter().find(|(name, _)| name == key).map(|(_, v)| v),
            _ => None,
        }
    }
    fn number(&self) -> Option<f64> {
        match self {
            Json::Number(value) => Some(*value),
            _ => None,
        }
    }
    fn list(&self) -> &[Json] {
        match self {
            Json::List(items) => items,
            other => panic!("expected a list, found {other:?}"),
        }
    }
    fn text(&self) -> &str {
        match self {
            Json::Text(text) => text,
            other => panic!("expected text, found {other:?}"),
        }
    }
}

struct JsonReader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl JsonReader<'_> {
    fn skip(&mut self) {
        while self.at < self.bytes.len() && self.bytes[self.at].is_ascii_whitespace() {
            self.at += 1;
        }
    }
    fn expect(&mut self, byte: u8) {
        self.skip();
        assert_eq!(self.bytes[self.at], byte, "at byte {}", self.at);
        self.at += 1;
    }
    fn string(&mut self) -> String {
        self.expect(b'"');
        let mut out = Vec::new();
        loop {
            let byte = self.bytes[self.at];
            self.at += 1;
            match byte {
                b'"' => break,
                b'\\' => {
                    let escaped = self.bytes[self.at];
                    self.at += 1;
                    out.push(match escaped {
                        b'n' => b'\n',
                        b't' => b'\t',
                        other => other,
                    });
                }
                other => out.push(other),
            }
        }
        String::from_utf8(out).unwrap()
    }
    fn value(&mut self) -> Json {
        self.skip();
        match self.bytes[self.at] {
            b'{' => {
                self.at += 1;
                let mut entries = Vec::new();
                loop {
                    self.skip();
                    if self.bytes[self.at] == b'}' {
                        self.at += 1;
                        break;
                    }
                    let key = self.string();
                    self.expect(b':');
                    entries.push((key, self.value()));
                    self.skip();
                    if self.bytes[self.at] == b',' {
                        self.at += 1;
                    }
                }
                Json::Object(entries)
            }
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                loop {
                    self.skip();
                    if self.bytes[self.at] == b']' {
                        self.at += 1;
                        break;
                    }
                    items.push(self.value());
                    self.skip();
                    if self.bytes[self.at] == b',' {
                        self.at += 1;
                    }
                }
                Json::List(items)
            }
            b'"' => Json::Text(self.string()),
            b't' => {
                self.at += 4;
                Json::Bool(true)
            }
            b'f' => {
                self.at += 5;
                Json::Bool(false)
            }
            b'n' => {
                self.at += 4;
                Json::Null
            }
            _ => {
                let start = self.at;
                while self.at < self.bytes.len()
                    && matches!(
                        self.bytes[self.at],
                        b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E'
                    )
                {
                    self.at += 1;
                }
                let text = std::str::from_utf8(&self.bytes[start..self.at]).unwrap();
                Json::Number(text.parse().unwrap_or_else(|_| panic!("number {text:?}")))
            }
        }
    }
}

/// The cases the editor's built-in routine is tested on
/// (`open-pdf-studio/js/annotations/area-region.test.mjs`), with the roles
/// recorded in the file: even depth is a part, odd depth a hole.
#[test]
fn the_shared_cases_give_their_worked_answers() {
    engine();
    let text = include_str!("area-cases.json");
    let file = JsonReader {
        bytes: text.as_bytes(),
        at: 0,
    }
    .value();
    let tolerance = file.get("tolerance").and_then(Json::number).unwrap();
    assert_eq!(tolerance, 1e-9);
    let cases = file.get("cases").unwrap().list();
    assert!(cases.len() >= 5);
    let mut seen = Vec::new();
    for case in cases {
        let name = case.get("name").unwrap().text();
        let depths: Vec<f64> = case
            .get("depths")
            .unwrap()
            .list()
            .iter()
            .map(|depth| depth.number().unwrap())
            .collect();
        let mut parts = Vec::new();
        let mut holes = Vec::new();
        for (index, ring) in case.get("rings").unwrap().list().iter().enumerate() {
            let points: Vec<(f64, f64)> = ring
                .list()
                .iter()
                .map(|point| {
                    let pair = point.list();
                    (pair[0].number().unwrap(), pair[1].number().unwrap())
                })
                .collect();
            if depths[index] as u64 % 2 == 0 {
                parts.push(points);
            } else {
                holes.push(points);
            }
        }
        let expected = case.get("expected").and_then(Json::number).unwrap();
        let area = net_area(&parts, &holes).unwrap();
        assert!(
            (area - expected).abs() <= tolerance,
            "{name}: {area} is outside {expected} ± {tolerance}"
        );
        // A target just outside the bound fails, and so do the earlier answers.
        assert!(
            (area - (expected + 2.0 * tolerance)).abs() > tolerance,
            "{name}: control"
        );
        for wrong in ["ringSum", "flatUnion"] {
            if let Some(value) = case.get(wrong).and_then(Json::number) {
                assert!(
                    (area - value).abs() > tolerance,
                    "{name}: {wrong} {value} is not the answer"
                );
            }
        }
        seen.push((name.to_string(), expected));
    }
    // The five takeoff cases are in the file with their worked answers.
    for (name, expected) in [
        ("enclosed hole", 108.0),
        ("second region apart", 132.0),
        ("overlapping parts", 150.0),
        ("bow tie", 8.0),
        ("island in a cavity", 76.0),
    ] {
        assert!(
            seen.iter().any(|(n, e)| n == name && *e == expected),
            "{name} = {expected} is missing from the case file"
        );
    }
}

fn pairs(value: &Json) -> Vec<(f64, f64)> {
    value
        .list()
        .iter()
        .map(|point| {
            let pair = point.list();
            (pair[0].number().unwrap(), pair[1].number().unwrap())
        })
        .collect()
}

fn rings(value: &Json) -> Vec<Vec<(f64, f64)>> {
    value.list().iter().map(pairs).collect()
}

fn case_shape(case: &Json) -> AreaShape {
    AreaShape {
        parts: rings(case.get("parts").unwrap()),
        holes: rings(case.get("holes").unwrap()),
    }
}

/// The cases the editor's built-in overlay routines are tested on
/// (`open-pdf-studio/js/annotations/page-overlay.test.mjs`).
#[test]
fn the_shared_overlay_cases_give_their_worked_answers() {
    engine();
    let text = include_str!("overlay-cases.json");
    let file = JsonReader {
        bytes: text.as_bytes(),
        at: 0,
    }
    .value();
    let tolerance = file.get("tolerance").and_then(Json::number).unwrap();
    let number = |case: &Json, key: &str| case.get(key).and_then(Json::number).unwrap();
    let cases = |group: &str| {
        let list = file.get(group).unwrap().list();
        assert!(!list.is_empty(), "{group} has cases");
        list
    };

    for case in cases("locate") {
        let held = locate_points(
            &[pairs(case.get("ring").unwrap())],
            &pairs(case.get("points").unwrap()),
        )
        .unwrap();
        let expected: Vec<bool> = case
            .get("expected")
            .unwrap()
            .list()
            .iter()
            .map(|answer| matches!(answer, Json::Bool(true)))
            .collect();
        assert_eq!(held, vec![expected]);
    }

    for case in cases("split") {
        let layers: Vec<_> = case
            .get("layers")
            .unwrap()
            .list()
            .iter()
            .map(rings)
            .collect();
        let shapes: Vec<_> = case
            .get("shapes")
            .unwrap()
            .list()
            .iter()
            .map(case_shape)
            .collect();
        let pieces = split_shapes(&shapes, &layers).unwrap();
        let expected = case.get("expected").unwrap().list();
        assert_eq!(
            pieces.len(),
            expected.len(),
            "{}",
            case.get("name").unwrap().text()
        );
        for (piece, wanted) in pieces.iter().zip(expected) {
            let zones: Vec<Option<usize>> = wanted
                .get("zones")
                .unwrap()
                .list()
                .iter()
                .map(|zone| zone.number().map(|value| value as usize))
                .collect();
            assert_eq!(piece.zones, zones);
            near(piece.area, number(wanted, "area"), tolerance);
        }
    }

    for case in cases("corridor") {
        let segments: Vec<_> = rings(case.get("segments").unwrap())
            .into_iter()
            .map(|line| (line[0], line[1]))
            .collect();
        let ground = corridor(
            &segments,
            number(case, "width"),
            &rings(case.get("extra").unwrap()),
        )
        .unwrap();
        near(ground.area, number(case, "area"), tolerance);
        near(ground.perimeter, number(case, "perimeter"), tolerance);
        assert_eq!(ground.faces.len(), 1);
    }

    for case in cases("buffer") {
        let around = buffer_around(
            &rings(case.get("lines").unwrap()),
            &rings(case.get("rings").unwrap()),
            number(case, "distance"),
        )
        .unwrap();
        near(around.area, number(case, "area"), tolerance);
        near(around.perimeter, number(case, "perimeter"), tolerance);
    }

    for case in cases("overlaps") {
        let items: Vec<_> = case
            .get("items")
            .unwrap()
            .list()
            .iter()
            .map(|item| match item.get("ring") {
                Some(ring) => OverlapItem::Ring(pairs(ring)),
                None => OverlapItem::Line(pairs(item.get("line").unwrap())),
            })
            .collect();
        let hits = overlaps(&case_shape(case), &items).unwrap();
        for (hit, wanted) in hits.iter().zip(case.get("expected").unwrap().list()) {
            let (area, length) = (number(wanted, "area"), number(wanted, "length"));
            near(hit.area, area, tolerance);
            near(hit.length, length, tolerance);
            assert_eq!(hit.at.is_some(), area > 0.0 || length > 0.0);
        }
    }

    for case in cases("node") {
        let lines = node_lines(&rings(case.get("lines").unwrap())).unwrap();
        assert_eq!(
            lines.len(),
            number(case, "count") as usize,
            "{}",
            case.get("name").unwrap().text()
        );
        let mut ends: Vec<(f64, f64)> = lines
            .iter()
            .flat_map(|line| [line[0], line[line.len() - 1]])
            .collect();
        ends.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let single: Vec<_> = ends
            .iter()
            .filter(|end| ends.iter().filter(|other| other == end).count() == 1)
            .copied()
            .collect();
        assert_eq!(single, pairs(case.get("ends").unwrap()));
    }
}

#[test]
fn overlay_operations_refuse_input_without_an_answer() {
    engine();
    let square = vec![(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
    assert!(locate_points(&[square.clone()], &[(f64::NAN, 0.0)]).is_err());
    assert!(corridor(&[((0.0, 0.0), (1.0, 0.0))], 0.0, &[]).is_err());
    assert!(corridor(&[((1.0, 1.0), (1.0, 1.0))], 2.0, &[]).is_err());
    assert!(corridor(&[], 2.0, &[]).is_err());
    assert!(buffer_around(&[], &[square], -1.0).is_err());
    assert!(buffer_around(&[], &[], 1.0).is_err());
    assert!(node_lines(&[vec![(0.0, 0.0)]]).is_err());
    assert!(split_shapes(&[], &[]).is_err());
}

fn case_obstacles(case: &Json) -> Obstacles {
    let obstacles = case.get("obstacles").unwrap();
    Obstacles {
        rings: rings(obstacles.get("rings").unwrap()),
        lines: rings(obstacles.get("lines").unwrap()),
        gap: obstacles.get("gap").and_then(Json::number).unwrap(),
    }
}

/// The cases the editor's built-in planning routines are tested on
/// (`open-pdf-studio/js/annotations/page-planning.test.mjs`).
#[test]
fn the_shared_planning_cases_give_their_worked_answers() {
    engine();
    let text = include_str!("planning-cases.json");
    let file = JsonReader {
        bytes: text.as_bytes(),
        at: 0,
    }
    .value();
    let tolerance = file.get("tolerance").and_then(Json::number).unwrap();
    let search = file.get("search").and_then(Json::number).unwrap();
    let number = |case: &Json, key: &str| case.get(key).and_then(Json::number).unwrap();
    let points = |case: &Json| pairs(case.get("points").unwrap());
    let cases = |group: &str| {
        let list = file.get(group).unwrap().list();
        assert!(!list.is_empty(), "{group} has cases");
        list
    };

    for case in cases("cluster") {
        let groups = cluster_points(
            &points(case),
            number(case, "reach"),
            number(case, "least") as u32,
        )
        .unwrap();
        let expected: Vec<Option<usize>> = case
            .get("expected")
            .unwrap()
            .list()
            .iter()
            .map(|group| group.number().map(|value| value as usize))
            .collect();
        assert_eq!(groups, expected, "{}", case.get("name").unwrap().text());
    }

    for case in cases("hull") {
        let tightness = case.get("tightness").and_then(Json::number);
        let outline = hull(&points(case), tightness, number(case, "margin")).unwrap();
        near(outline.area, number(case, "area"), tolerance);
        near(outline.perimeter, number(case, "perimeter"), tolerance);
        assert_eq!(outline.faces.len(), 1);
    }

    for case in cases("nearest") {
        let parts = nearest_areas(&points(case), &case_shape(case)).unwrap();
        let areas = case.get("areas").unwrap().list();
        assert_eq!(parts.len(), areas.len());
        for (part, area) in parts.iter().zip(areas) {
            near(part.area, area.number().unwrap(), tolerance);
        }
    }

    for case in cases("reach") {
        let left = out_of_reach(&case_shape(case), &points(case), number(case, "reach")).unwrap();
        near(left.area, number(case, "area"), tolerance);
    }

    for case in cases("clear") {
        let left = clear_ground(&case_shape(case), &case_obstacles(case)).unwrap();
        near(left.area, number(case, "area"), tolerance);
    }

    for case in cases("circle") {
        let found = largest_circle(&case_shape(case), &case_obstacles(case), search).unwrap();
        let expected = case.get("expected").unwrap();
        let Some(radius) = expected.get("radius").and_then(Json::number) else {
            assert!(found.is_none());
            continue;
        };
        let found = found.unwrap();
        near(found.radius, radius, 2.0 * search);
        if let Some(x) = expected.get("x").and_then(Json::number) {
            near(found.x, x, 2.0 * search);
            near(found.y, number(expected, "y"), 2.0 * search);
        }
    }

    for case in cases("rectangle") {
        let angles: Vec<f64> = case
            .get("angles")
            .unwrap()
            .list()
            .iter()
            .map(|angle| angle.number().unwrap())
            .collect();
        let found = rectangle_spot(
            &case_shape(case),
            &case_obstacles(case),
            number(case, "length"),
            number(case, "width"),
            &angles,
            search,
        )
        .unwrap();
        let expected = case.get("expected").unwrap();
        let Some(slack) = expected.get("slack").and_then(Json::number) else {
            assert!(found.is_none());
            continue;
        };
        let found = found.unwrap();
        near(found.slack, slack, 2.0 * search);
        assert_eq!(found.angle, number(expected, "angle"));
    }

    for case in cases("tight") {
        let found = tight_rectangle(&points(case)).unwrap();
        near(found.length, number(case, "length"), tolerance);
        near(found.width, number(case, "width"), tolerance);
        near(found.angle, number(case, "angle"), tolerance);
        assert_eq!(found.corners.len(), 4);
    }

    for case in cases("snap") {
        let line = snap_line(
            &pairs(case.get("line").unwrap()),
            &pairs(case.get("targets").unwrap()),
            number(case, "reach"),
        )
        .unwrap();
        assert_eq!(line, pairs(case.get("expected").unwrap()));
    }
}

#[test]
fn planning_operations_refuse_input_without_an_answer() {
    engine();
    let room = AreaShape {
        parts: vec![vec![(0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0)]],
        holes: vec![],
    };
    let wall_without_a_gap = Obstacles {
        rings: vec![],
        lines: vec![vec![(1.0, 0.0), (1.0, 4.0)]],
        gap: 0.0,
    };
    let empty = Obstacles {
        rings: vec![],
        lines: vec![],
        gap: 0.0,
    };
    assert!(cluster_points(&[(0.0, 0.0)], 0.0, 2).is_err());
    assert!(cluster_points(&[(0.0, 0.0)], 1.0, 0).is_err());
    assert!(cluster_points(&[(f64::NAN, 0.0)], 1.0, 1).is_err());
    assert!(hull(&[], None, 1.0).is_err());
    assert!(hull(&[(0.0, 0.0)], Some(1.5), 1.0).is_err());
    assert!(hull(&[(0.0, 0.0)], None, -1.0).is_err());
    assert!(nearest_areas(&[(0.0, f64::INFINITY)], &room).is_err());
    assert!(out_of_reach(&room, &[(0.0, 0.0)], f64::NAN).is_err());
    assert!(clear_ground(&room, &wall_without_a_gap).is_err());
    assert!(largest_circle(&room, &empty, 0.0).is_err());
    assert!(rectangle_spot(&room, &empty, 0.0, 1.0, &[0.0], 0.1).is_err());
    assert!(tight_rectangle(&[]).is_err());
    assert!(tight_rectangle(&[(1.0, 1.0), (1.0, 1.0)]).is_err());
    assert!(snap_line(&[(0.0, 0.0)], &[(0.0, 0.0)], 1.0).is_err());
    assert!(snap_line(&[(0.0, 0.0), (1.0, 0.0)], &[], 0.0).is_err());
}

/// The cases the editor's built-in routine is tested on
/// (`open-pdf-studio/js/annotations/page-centerline.test.mjs`).
#[test]
fn the_shared_centerline_cases_give_their_worked_answers() {
    engine();
    let text = include_str!("centerline-cases.json");
    let file = JsonReader {
        bytes: text.as_bytes(),
        at: 0,
    }
    .value();
    let tolerance = file.get("tolerance").and_then(Json::number).unwrap();
    let cases = file.get("cases").unwrap().list();
    assert!(!cases.is_empty());
    for case in cases {
        let name = case.get("name").unwrap().text();
        let lines = centerlines(&case_shape(case)).unwrap();
        let expected = case.get("expected").unwrap().list();
        assert_eq!(lines.len(), expected.len(), "{name}: {lines:?}");
        for (line, answer) in lines.iter().zip(expected) {
            let points = pairs(answer.get("points").unwrap());
            assert_eq!(line.points.len(), points.len(), "{name}: {line:?}");
            for (at, point) in line.points.iter().zip(&points) {
                assert!(
                    (at.0 - point.0).hypot(at.1 - point.1) <= tolerance,
                    "{name}: {at:?} is not {point:?}"
                );
            }
            if let Some(width) = answer.get("width").and_then(Json::number) {
                near(line.width, width, tolerance);
            }
        }
    }
}

/// A run drawn at any angle and of any width gives one line of its length.
#[test]
fn a_run_at_any_angle_has_one_middle_line() {
    engine();
    for step in 0..60 {
        let turn = f64::from(step) * 0.1047;
        let (long, wide) = (90.0 + f64::from(step) * 7.0, 3.0 + f64::from(step % 9));
        let (sin, cos) = turn.sin_cos();
        let ring = [(0.0, 0.0), (long, 0.0), (long, wide), (0.0, wide)]
            .iter()
            .map(|(x, y)| (700.0 + x * cos - y * sin, 700.0 + x * sin + y * cos))
            .collect();
        let shape = AreaShape {
            parts: vec![ring],
            holes: vec![],
        };
        let lines = centerlines(&shape).unwrap();
        assert_eq!(lines.len(), 1, "turn {turn}: {lines:?}");
        assert_eq!(lines[0].points.len(), 2, "turn {turn}: {lines:?}");
        near(lines[0].length, long, 1e-4);
        near(lines[0].width, wide, 1e-4);
    }
}
