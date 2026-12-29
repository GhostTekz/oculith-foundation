//! The middle line of a long outline: a cable tray or a duct bank drawn by
//! its two edges becomes one line to measure, with its corners, tees and
//! crossings.
//!
//! GEOS fills the outline with triangles between its edges. The middle of
//! every side that joins two of them lies half way between the walls, so
//! those middles, joined up, run down the middle. The rest is done here: the
//! short spurs into the corners are cut away, each stretch is made straight
//! again, and stretches meet where their lines do.
//!
//! The editor has the same steps on triangles of its own
//! (`open-pdf-studio/js/annotations/page-centerline.js`), used where GEOS is
//! not installed. `tests/centerline-cases.json` holds both to one set of
//! worked answers.

use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};

use super::overlay::region_of;
use super::*;

type Point = (f64, f64);
type Ring = Vec<Point>;
type Side = (usize, usize);

/// Edges are cut into pieces of this share of the usual width, so no
/// triangle reaches along the run.
const PIECE: f64 = 1.0 / 3.0;
/// An outline cut into more pieces than this is not a run.
const MOST_PIECES: usize = 6000;
/// How far, in pieces, the points of a wall are set outwards.
const BULGE: f64 = 1e-7;
/// A triangle this flat lies along a wall.
const SLIVER: f64 = 1e-6;
/// A spur shorter than this many widths leads into a corner.
const SPUR: f64 = 1.05;
/// A line may stray this share of the width before it counts as a corner.
const STRAY: f64 = 0.06;
/// A stretch this many widths long gives its direction to the corner beside it.
const STRETCH: f64 = 0.6;

/// One run between ends, tees and crossings.
#[derive(Debug, Clone, PartialEq)]
pub struct Centerline {
    /// A run that closes on itself ends on its first point.
    pub points: Vec<Point>,
    /// The usual distance between the two edges.
    pub width: f64,
    pub length: f64,
}

/// The middle lines of `shape`, from left to right. An outline less than two
/// widths long has none.
pub fn centerlines(shape: &AreaShape) -> Result<Vec<Centerline>, GeosError> {
    with_geos(|handle| {
        let region = region_of(handle, net_geometry(handle, &shape.parts, &shape.holes)?)?;
        let mut lines = Vec::new();
        for face in region.faces {
            let rings: Vec<Ring> = std::iter::once(face.shell).chain(face.holes).collect();
            lines.extend(middle_lines(handle, &rings)?);
        }
        let mut lines: Vec<Centerline> = lines.into_iter().map(from_the_left).collect();
        lines.sort_by(|a, b| {
            by_place(a.points[0], b.points[0]).then_with(|| by_place(a.points[1], b.points[1]))
        });
        Ok(lines)
    })
}

fn sub(a: Point, b: Point) -> Point {
    (a.0 - b.0, a.1 - b.1)
}
fn dot(a: Point, b: Point) -> f64 {
    a.0 * b.0 + a.1 * b.1
}
fn cross(a: Point, b: Point) -> f64 {
    a.0 * b.1 - a.1 * b.0
}
fn dist(a: Point, b: Point) -> f64 {
    (b.0 - a.0).hypot(b.1 - a.1)
}
fn middle(a: Point, b: Point) -> Point {
    ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0)
}
fn length_along(line: &[Point]) -> f64 {
    line.windows(2).map(|pair| dist(pair[0], pair[1])).sum()
}
fn area_in(ring: &[Point]) -> f64 {
    (0..ring.len())
        .map(|i| cross(ring[i], ring[(i + 1) % ring.len()]))
        .sum::<f64>()
        / 2.0
}
fn side(a: usize, b: usize) -> Side {
    (a.min(b), a.max(b))
}

fn to_segment(p: Point, a: Point, b: Point) -> f64 {
    let d = sub(b, a);
    let long = dot(d, d);
    let t = if long > 0.0 {
        (dot(sub(p, a), d) / long).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (p.0 - a.0 - t * d.0).hypot(p.1 - a.1 - t * d.1)
}

fn wall_gap(rings: &[Ring], p: Point) -> f64 {
    rings
        .iter()
        .flat_map(|ring| {
            (0..ring.len()).map(move |i| to_segment(p, ring[i], ring[(i + 1) % ring.len()]))
        })
        .fold(f64::INFINITY, f64::min)
}

/// The walls cut into pieces. Points along one wall would lie on one line
/// only nearly, some to each side of it; they are set a hair outwards
/// instead, so the wall is always the edge.
fn pieces(rings: &[Ring], step: f64) -> Vec<Ring> {
    rings
        .iter()
        .enumerate()
        .map(|(index, ring)| {
            let out = if (area_in(ring) > 0.0) == (index == 0) {
                1.0
            } else {
                -1.0
            };
            let mut cut = Vec::new();
            for (i, a) in ring.iter().enumerate() {
                let b = ring[(i + 1) % ring.len()];
                let long = dist(*a, b);
                let n = (long / step).ceil().max(1.0);
                let d = sub(b, *a);
                for k in 0..n as usize {
                    let t = k as f64 / n;
                    let bulge = if long > 0.0 {
                        (out * BULGE * step * 4.0 * t * (1.0 - t)) / long
                    } else {
                        0.0
                    };
                    cut.push((a.0 + d.0 * t + d.1 * bulge, a.1 + d.1 * t - d.0 * bulge));
                }
            }
            cut
        })
        .collect()
}

struct Filled {
    points: Vec<Point>,
    found: Vec<[usize; 3]>,
}

/// The triangles between the walls, as numbers into the outline's own points.
fn filled(handle: GeosHandle, rings: &[Ring], step: f64) -> Result<Filled, GeosError> {
    const COMPLEX: GeosError = GeosError("this outline is too complex for a middle line");
    let around: f64 = rings
        .iter()
        .map(|ring| length_along(ring) + dist(ring[ring.len() - 1], ring[0]))
        .sum();
    if around / step > MOST_PIECES as f64 {
        return Err(COMPLEX);
    }
    let cut = pieces(rings, step);
    let points: Vec<Point> = cut.iter().flatten().copied().collect();
    if points.len() > MOST_PIECES {
        return Err(COMPLEX);
    }
    let shape = ground(handle, &cut)?;
    let made = unsafe { GEOSConstrainedDelaunayTriangulation_r(handle, shape.geometry) };
    if made.is_null() {
        return Err(GeosError("GEOSConstrainedDelaunayTriangulation_r failed"));
    }
    let made = Geom {
        handle,
        geometry: made,
    };
    let mut faces = Vec::new();
    collect_faces(handle, made.geometry, &mut faces)?;
    // Its corners are the points it was given, to the last bit.
    let numbers: HashMap<(u64, u64), usize> = points
        .iter()
        .enumerate()
        .map(|(i, p)| ((p.0.to_bits(), p.1.to_bits()), i))
        .collect();
    let mut found = Vec::with_capacity(faces.len());
    for face in &faces {
        let corners: Vec<usize> = face
            .shell
            .iter()
            .filter_map(|p| numbers.get(&(p.0.to_bits(), p.1.to_bits())).copied())
            .collect();
        let [a, b, c] = corners[..] else {
            return Err(COMPLEX);
        };
        let (p, q, r) = (points[a], points[b], points[c]);
        let longest = dist(p, q).max(dist(q, r)).max(dist(r, p));
        if cross(sub(q, p), sub(r, p)).abs() > SLIVER * longest * step {
            found.push([a, b, c]);
        }
    }
    Ok(Filled { points, found })
}

/// A polygon from its outer ring and its holes.
fn ground(handle: GeosHandle, rings: &[Ring]) -> Result<Geom, GeosError> {
    let mut made = rings
        .iter()
        .map(|ring| linear_ring(handle, ring))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|ring| {
            let geometry = ring.geometry;
            // createPolygon frees the rings, including when it fails.
            std::mem::forget(ring);
            geometry
        });
    let shell = made
        .next()
        .ok_or(GeosError("a ring needs three finite points"))?;
    let mut holes: Vec<GeosGeom> = made.collect();
    let geometry = unsafe {
        GEOSGeom_createPolygon_r(handle, shell, holes.as_mut_ptr(), holes.len() as c_uint)
    };
    if geometry.is_null() {
        return Err(GeosError("GEOSGeom_createPolygon_r failed"));
    }
    Ok(Geom { handle, geometry })
}

/// Spots and, for each, the spots it is joined to.
struct Graph {
    spots: Vec<Point>,
    joined: Vec<BTreeSet<usize>>,
}

impl Graph {
    fn spot(&mut self, p: Point) -> usize {
        self.spots.push(p);
        self.joined.push(BTreeSet::new());
        self.spots.len() - 1
    }
    fn join(&mut self, a: usize, b: usize) {
        self.joined[a].insert(b);
        self.joined[b].insert(a);
    }
    fn part(&mut self, a: usize, b: usize) {
        self.joined[a].remove(&b);
        self.joined[b].remove(&a);
    }
    fn at(&self, chain: &[usize]) -> Vec<Point> {
        chain.iter().map(|i| self.spots[*i]).collect()
    }

    /// The middles joined up.
    fn of(filled: &Filled) -> Graph {
        let sides = |t: &[usize; 3]| [side(t[0], t[1]), side(t[1], t[2]), side(t[2], t[0])];
        let mut owners: HashMap<Side, usize> = HashMap::new();
        for s in filled.found.iter().flat_map(sides) {
            *owners.entry(s).or_default() += 1;
        }
        let mut graph = Graph {
            spots: Vec::new(),
            joined: Vec::new(),
        };
        let mut spot_of: HashMap<Side, usize> = HashMap::new();
        for t in &filled.found {
            let mut inner = Vec::new();
            for s in sides(t) {
                if owners[&s] < 2 {
                    continue;
                }
                let spot = match spot_of.get(&s) {
                    Some(spot) => *spot,
                    None => {
                        let spot = graph.spot(middle(filled.points[s.0], filled.points[s.1]));
                        spot_of.insert(s, spot);
                        spot
                    }
                };
                inner.push(spot);
            }
            if let [a, b] = inner[..] {
                graph.join(a, b);
            }
            if inner.len() == 3 {
                let (p, q, r) = (
                    filled.points[t[0]],
                    filled.points[t[1]],
                    filled.points[t[2]],
                );
                let centre = graph.spot(((p.0 + q.0 + r.0) / 3.0, (p.1 + q.1 + r.1) / 3.0));
                for i in inner {
                    graph.join(centre, i);
                }
            }
        }
        graph
    }

    /// The runs between ends and junctions, then the loops without any.
    fn chains(&self) -> Vec<Vec<usize>> {
        let mut out = Vec::new();
        let mut seen: HashSet<Side> = HashSet::new();
        for loops in [false, true] {
            for (a, set) in self.joined.iter().enumerate() {
                if !loops && set.len() == 2 {
                    continue;
                }
                for b in set {
                    if !seen.insert(side(a, *b)) {
                        continue;
                    }
                    let mut chain = vec![a, *b];
                    let mut last = *b;
                    while last != a && self.joined[last].len() == 2 {
                        let next = self.joined[last]
                            .iter()
                            .copied()
                            .find(|n| !seen.contains(&side(last, *n)));
                        let Some(next) = next else { break };
                        seen.insert(side(last, next));
                        chain.push(next);
                        last = next;
                    }
                    out.push(chain);
                }
            }
        }
        out
    }

    /// Cut the spurs, and make one junction of two that stand within a width
    /// of each other.
    fn prune(&mut self, rings: &[Ring]) {
        let width = |graph: &Graph, i: usize| 2.0 * wall_gap(rings, graph.spots[i]);
        loop {
            let mut again = false;
            let all = self.chains();
            for chain in &all {
                let (first, last) = (chain[0], chain[chain.len() - 1]);
                let ends = (self.joined[first].len(), self.joined[last].len());
                if ends.0.min(ends.1) != 1 || ends.0.max(ends.1) < 3 {
                    continue;
                }
                let foot = if ends.0 == 1 { last } else { first };
                if length_along(&self.at(chain)) > SPUR * width(self, foot) {
                    continue;
                }
                for pair in chain.windows(2) {
                    self.part(pair[0], pair[1]);
                }
                again = true;
            }
            if again {
                continue;
            }
            for chain in &all {
                let (first, last) = (chain[0], chain[chain.len() - 1]);
                if first == last || self.joined[first].len() < 3 || self.joined[last].len() < 3 {
                    continue;
                }
                let widest = width(self, first).max(width(self, last));
                if length_along(&self.at(chain)) > SPUR * widest {
                    continue;
                }
                for pair in chain.windows(2) {
                    self.part(pair[0], pair[1]);
                }
                let centre = middle(self.spots[first], self.spots[last]);
                for n in std::mem::take(&mut self.joined[last]) {
                    self.joined[n].remove(&last);
                    if n != first {
                        self.join(first, n);
                    }
                }
                self.spots[first] = centre;
                again = true;
                break;
            }
            if !again {
                return;
            }
        }
    }
}

/// The corners of `line` it cannot do without: nothing left out strays more
/// than `stray`.
fn corners(line: &[Point], stray: f64) -> Vec<usize> {
    let mut keep = BTreeSet::from([0, line.len() - 1]);
    let mut todo = vec![(0, line.len() - 1)];
    while let Some((a, b)) = todo.pop() {
        let (mut far, mut most) = (None, stray);
        for i in a + 1..b {
            let d = to_segment(line[i], line[a], line[b]);
            if d > most {
                (far, most) = (Some(i), d);
            }
        }
        if let Some(far) = far {
            keep.insert(far);
            todo.push((a, far));
            todo.push((far, b));
        }
    }
    keep.into_iter().collect()
}

#[derive(Debug, Clone, Copy)]
struct Straight {
    p: Point,
    u: Point,
    a: Point,
    b: Point,
}

impl Straight {
    /// The straight that lies closest to `points`, or `None` for one spot.
    fn through(points: &[Point]) -> Option<(Point, Point)> {
        let n = points.len() as f64;
        let p = (
            points.iter().map(|q| q.0).sum::<f64>() / n,
            points.iter().map(|q| q.1).sum::<f64>() / n,
        );
        let (mut xx, mut xy, mut yy) = (0.0, 0.0, 0.0);
        for q in points {
            let d = sub(*q, p);
            xx += d.0 * d.0;
            xy += d.0 * d.1;
            yy += d.1 * d.1;
        }
        if xx + yy <= 0.0 {
            return None;
        }
        let turn = (2.0 * xy).atan2(xx - yy) / 2.0;
        let u = (turn.cos(), turn.sin());
        let back = dot(u, sub(points[points.len() - 1], points[0])) < 0.0;
        Some((p, if back { (-u.0, -u.1) } else { u }))
    }

    fn drop(&self, q: Point) -> Point {
        let t = dot(sub(q, self.p), self.u);
        (self.p.0 + self.u.0 * t, self.p.1 + self.u.1 * t)
    }
}

/// Where straights meet: the spot nearest to all of them, or `None` when they
/// run the same way.
fn meeting(straights: &[Straight]) -> Option<Point> {
    let (mut a, mut b, mut c, mut x, mut y) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for s in straights {
        let (nx, ny) = (-s.u.1, s.u.0);
        let d = nx * s.p.0 + ny * s.p.1;
        a += nx * nx;
        b += nx * ny;
        c += ny * ny;
        x += nx * d;
        y += ny * d;
    }
    let det = a * c - b * b;
    (det > 0.01 * (a + c) * (a + c)).then(|| ((c * x - b * y) / det, (a * y - b * x) / det))
}

/// A long straight of a run, or a point between two of them.
#[derive(Debug, Clone, Copy)]
enum Part {
    Straight(Straight),
    Point(Point),
}

impl Part {
    fn straight(&self) -> Option<Straight> {
        match self {
            Part::Straight(straight) => Some(*straight),
            Part::Point(_) => None,
        }
    }
}

fn stretches(line: &[Point], width: f64) -> Vec<Part> {
    corners(line, STRAY * width)
        .windows(2)
        .map(|pair| {
            let (from, to) = (pair[0], pair[1]);
            let (a, b) = (line[from], line[to]);
            let long = dist(a, b);
            if long < STRETCH * width {
                return Part::Point(b);
            }
            // Near a corner the middles already leave the straight: they do
            // not decide its direction.
            let off = (0.75 * width).min(0.3 * long);
            let inner: Vec<Point> = line[from..=to]
                .iter()
                .copied()
                .filter(|p| dist(*p, a) >= off && dist(*p, b) >= off)
                .collect();
            let fitted = if inner.len() > 1 {
                Straight::through(&inner)
            } else {
                None
            };
            match fitted.or_else(|| Straight::through(&[a, b])) {
                Some((p, u)) => Part::Straight(Straight { p, u, a, b }),
                None => Part::Point(b),
            }
        })
        .collect()
}

/// The corners between a run's stretches, without its two ends.
fn bends(parts: &[Part], width: f64) -> Vec<Point> {
    let mut out = Vec::new();
    let mut before: Option<Straight> = None;
    let mut between: Vec<Point> = Vec::new();
    for part in parts {
        let part = match part {
            Part::Point(p) => {
                between.push(*p);
                continue;
            }
            Part::Straight(straight) => *straight,
        };
        if let Some(before) = before {
            let near = meeting(&[before, part])
                .filter(|at| dist(*at, before.b).max(dist(*at, part.a)) <= 1.5 * width);
            let ends = (before.drop(before.b), part.drop(part.a));
            let mut way = vec![before.b];
            way.extend(&between);
            if let Some(at) = near {
                out.push(at);
            } else if length_along(&way) > 1.5 * width || cross(before.u, part.u).abs() > 0.1 {
                // A bend drawn wide keeps its own points.
                out.push(ends.0);
                between.pop();
                out.append(&mut between);
                out.push(ends.1);
            } else if dist(before.drop(part.a), ends.1) > STRAY * width {
                // A change of width between two straights is no bend, only a
                // step when they are not in line.
                out.extend([ends.0, ends.1]);
            }
        }
        before = Some(part);
        between.clear();
    }
    out
}

/// The end of a straight carried on to the wall it runs into, or the spot itself.
fn to_wall(rings: &[Ring], p: Point, u: Point, width: f64) -> Point {
    let mut best = f64::INFINITY;
    for ring in rings {
        for (i, a) in ring.iter().enumerate() {
            let e = sub(ring[(i + 1) % ring.len()], *a);
            let k = cross(u, e);
            if k.abs() < 1e-12 {
                continue;
            }
            let t = cross(sub(*a, p), e) / k;
            let s = cross(sub(*a, p), u) / k;
            if t >= -1e-9 && (-1e-9..=1.0 + 1e-9).contains(&s) {
                best = best.min(t);
            }
        }
    }
    if best <= 1.5 * width {
        (p.0 + u.0 * best, p.1 + u.1 * best)
    } else {
        p
    }
}

struct Run {
    chain: Vec<usize>,
    line: Vec<Point>,
    parts: Vec<Part>,
    width: f64,
    closes: bool,
}

/// What comes together at one junction.
#[derive(Default)]
struct Junction {
    straights: Vec<Straight>,
    width: f64,
}

fn middle_lines(handle: GeosHandle, rings: &[Ring]) -> Result<Vec<Centerline>, GeosError> {
    let around: f64 = rings
        .iter()
        .map(|ring| length_along(ring) + dist(ring[ring.len() - 1], ring[0]))
        .sum();
    let area = rings.iter().enumerate().fold(0.0, |sum, (i, ring)| {
        sum + if i == 0 { 1.0 } else { -1.0 } * area_in(ring).abs()
    });
    let usual = 2.0 * area / around;
    if usual.is_nan() || usual <= 0.0 {
        return Ok(Vec::new());
    }
    let mut graph = Graph::of(&filled(handle, rings, usual * PIECE)?);
    let widest = graph
        .spots
        .iter()
        .map(|p| 2.0 * wall_gap(rings, *p))
        .fold(0.0, f64::max);
    graph.prune(rings);
    let mut runs: Vec<Run> = graph
        .chains()
        .into_iter()
        .map(|chain| {
            let line = graph.at(&chain);
            let mut gaps: Vec<f64> = line.iter().map(|p| wall_gap(rings, *p)).collect();
            gaps.sort_by(f64::total_cmp);
            let closes = chain[0] == chain[chain.len() - 1] && graph.joined[chain[0]].len() == 2;
            Run {
                width: 2.0 * gaps[gaps.len() / 2],
                chain,
                line,
                parts: Vec::new(),
                closes,
            }
        })
        .collect();
    for run in &mut runs {
        if run.closes {
            // Start a loop in the middle of its longest straight, so no
            // corner is lost there.
            let keep = corners(&run.line, STRAY * run.width);
            let mut best = 0;
            for k in 1..keep.len() - 1 {
                let long = |k: usize| dist(run.line[keep[k]], run.line[keep[k + 1]]);
                if long(k) > long(best) {
                    best = k;
                }
            }
            let ring = &run.line[..run.line.len() - 1];
            let start = (keep[best] + keep[best + 1]) / 2 % ring.len();
            run.line = [&ring[start..], &ring[..=start]].concat();
        }
        run.parts = stretches(&run.line, run.width);
    }
    // Where runs meet: the spot nearest to the straights that come in.
    let mut meet: HashMap<usize, Junction> = HashMap::new();
    for run in runs.iter().filter(|run| !run.closes) {
        let (first, last) = (run.chain[0], run.chain[run.chain.len() - 1]);
        // The last long stretch, when only a short one lies between it and
        // the junction.
        let from_first = run.parts.iter().take(3).find_map(Part::straight);
        let from_last = run.parts.iter().rev().take(3).find_map(Part::straight);
        for (end, near) in [(first, from_first), (last, from_last)] {
            if graph.joined[end].len() < 2 {
                continue;
            }
            let junction = meet.entry(end).or_default();
            junction.width = junction.width.max(run.width);
            junction.straights.extend(near);
        }
    }
    let meet: HashMap<usize, Point> = meet
        .into_iter()
        .map(|(end, junction)| {
            let at = meeting(&junction.straights)
                .filter(|at| dist(*at, graph.spots[end]) <= 1.5 * junction.width);
            (end, at.unwrap_or(graph.spots[end]))
        })
        .collect();
    let made: Vec<Centerline> = runs
        .iter()
        .map(|run| {
            let between = bends(&run.parts, run.width);
            let first = run.parts.iter().find_map(Part::straight);
            let last = run.parts.iter().rev().find_map(Part::straight);
            // An end goes on to the wall it runs into; short pieces beside it
            // only led to a corner.
            let end = |i: usize, straight: Option<Straight>, start: bool| {
                meet.get(&i).copied().unwrap_or_else(|| match straight {
                    Some(s) => {
                        let (at, way) = if start { (s.a, -1.0) } else { (s.b, 1.0) };
                        to_wall(rings, s.drop(at), (way * s.u.0, way * s.u.1), run.width)
                    }
                    None => graph.spots[i],
                })
            };
            let mut points = Vec::with_capacity(between.len() + 2);
            if run.closes {
                points.extend(&between);
                points.extend(between.first());
            } else {
                points.push(end(run.chain[0], first, true));
                points.extend(&between);
                points.push(end(run.chain[run.chain.len() - 1], last, false));
            }
            points.dedup_by(|p, before| dist(*p, *before) <= 1e-9);
            Centerline {
                length: length_along(&points),
                width: run.width,
                points,
            }
        })
        .filter(|run| run.points.len() > 1)
        .collect();
    let total: f64 = made.iter().map(|run| run.length).sum();
    Ok(if total < 2.0 * widest {
        Vec::new()
    } else {
        made
    })
}

/// Left before right, then up before down; closer than a millionth is equal.
fn by_place(a: Point, b: Point) -> Ordering {
    if (a.0 - b.0).abs() > 1e-6 {
        a.0.total_cmp(&b.0)
    } else if (a.1 - b.1).abs() > 1e-6 {
        a.1.total_cmp(&b.1)
    } else {
        Ordering::Equal
    }
}

/// Whichever triangles were drawn, a line runs from its left end.
fn from_the_left(mut run: Centerline) -> Centerline {
    let points = &mut run.points;
    let (first, last) = (points[0], points[points.len() - 1]);
    if dist(first, last) > 1e-9 {
        if by_place(first, last) == Ordering::Greater {
            points.reverse();
        }
        return run;
    }
    points.pop();
    let mut start = 0;
    for i in 1..points.len() {
        if by_place(points[i], points[start]) == Ordering::Less {
            start = i;
        }
    }
    points.rotate_left(start);
    if points.len() > 2 && by_place(points[1], points[points.len() - 1]) == Ordering::Greater {
        points[1..].reverse();
    }
    points.push(points[0]);
    run
}
