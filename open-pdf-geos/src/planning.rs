//! Planning operations on a sheet: points grouped by distance, outlines
//! around groups, the area nearest to each point, what lies out of reach of
//! every point, the largest clear circle and rectangle in a room, the
//! tightest rectangle around a shape, and lines pulled onto points.
//!
//! The editor has a built-in routine for each of these
//! (`open-pdf-studio/js/annotations/page-planning.js`), used where GEOS is not
//! installed. `tests/planning-cases.json` holds both to one set of worked
//! answers.

use super::overlay::{buffered, checked_line, cut, made, region_of};
use super::*;

type Point = (f64, f64);
type Ring = Vec<Point>;

/// Segments per quarter circle of the reach around a point. A reach is
/// compared with a distance, so it is drawn finer than a corridor's corner.
const REACH_STEPS: c_int = 32;
/// Segments of a round corner per quarter circle.
const ROUND_STEPS: c_int = 8;
/// The answer has one cell per point, in the order of the points.
const VORONOI_PRESERVE_ORDER: c_int = 2;

/// What stands in a room: outlines and drawn lines, with the gap kept to them.
pub struct Obstacles {
    pub rings: Vec<Ring>,
    pub lines: Vec<Vec<Point>>,
    pub gap: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Circle {
    pub x: f64,
    pub y: f64,
    pub radius: f64,
}

/// A place where a rectangle fits.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RectangleSpot {
    pub x: f64,
    pub y: f64,
    /// Direction of the rectangle's length, in degrees from the x axis towards y.
    pub angle: f64,
    /// How far the rectangle can move from here in every direction.
    pub slack: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TightRectangle {
    pub corners: Vec<Point>,
    pub length: f64,
    pub width: f64,
    /// Direction of the long side, 0 up to 180 degrees from the x axis towards y.
    pub angle: f64,
}

/// The group of each point, or `None` for a point in no group. A point with
/// at least `least` points within `reach`, itself included, starts or grows a
/// group. Groups are numbered in the order of their first point.
pub fn cluster_points(
    points: &[Point],
    reach: f64,
    least: u32,
) -> Result<Vec<Option<usize>>, GeosError> {
    if !reach.is_finite() || reach <= 0.0 || least == 0 {
        return Err(GeosError("a group needs a distance and a size"));
    }
    if points.is_empty() {
        return Ok(Vec::new());
    }
    with_geos(|handle| {
        let all = point_set(handle, points)?;
        let info = unsafe { GEOSClusterDBSCAN_r(handle, all.geometry, reach, least) };
        if info.is_null() {
            return Err(GeosError("GEOSClusterDBSCAN_r failed"));
        }
        let list = unsafe { GEOSClusterInfo_getClustersForInputs_r(handle, info) };
        if list.is_null() {
            unsafe { GEOSClusterInfo_destroy_r(handle, info) };
            return Err(GeosError("GEOSClusterInfo_getClustersForInputs_r failed"));
        }
        // One entry per input, in a buffer GEOS allocated for the caller.
        let found = unsafe { std::slice::from_raw_parts(list, points.len()) }.to_vec();
        unsafe {
            GEOSFree_r(handle, list as *mut c_void);
            GEOSClusterInfo_destroy_r(handle, info);
        }
        let mut order: Vec<usize> = Vec::new();
        Ok(found
            .into_iter()
            .map(|group| {
                // GEOS_CLUSTER_NONE is the largest size_t.
                if group == usize::MAX {
                    return None;
                }
                Some(order.iter().position(|g| *g == group).unwrap_or_else(|| {
                    order.push(group);
                    order.len() - 1
                }))
            })
            .collect())
    })
}

/// The outline around `points`, `margin` outside them. `tightness` `None`
/// gives the convex outline; a number from 0 (tightest) to 1 (loosest) lets it
/// follow the points inwards. It is always one outline without holes.
pub fn hull(points: &[Point], tightness: Option<f64>, margin: f64) -> Result<Region, GeosError> {
    if points.is_empty() {
        return Err(GeosError("an outline needs a point"));
    }
    if !margin.is_finite() || margin < 0.0 {
        return Err(GeosError("an outline's margin cannot be negative"));
    }
    if tightness.is_some_and(|t| !(0.0..=1.0).contains(&t)) {
        return Err(GeosError("tightness runs from 0 to 1"));
    }
    with_geos(|handle| {
        let all = point_set(handle, points)?;
        let shape = match tightness {
            None => made(
                handle,
                unsafe { GEOSConvexHull_r(handle, all.geometry) },
                "GEOSConvexHull_r failed",
            )?,
            Some(ratio) => made(
                handle,
                unsafe { GEOSConcaveHull_r(handle, all.geometry, ratio, 0) },
                "GEOSConcaveHull_r failed",
            )?,
        };
        if margin == 0.0 {
            return region_of(handle, shape);
        }
        region_of(
            handle,
            buffered(handle, &shape, margin, CAP_ROUND, ROUND_STEPS)?,
        )
    })
}

/// For each point the part of `shape` nearer to it than to any other point.
/// A point repeated in the list gets an empty part after the first time.
pub fn nearest_areas(points: &[Point], shape: &AreaShape) -> Result<Vec<Region>, GeosError> {
    if points.iter().any(|p| !p.0.is_finite() || !p.1.is_finite()) {
        return Err(GeosError("a point needs finite coordinates"));
    }
    let mut sites: Vec<Point> = Vec::new();
    let mut site_of = Vec::with_capacity(points.len());
    for point in points {
        if sites.contains(point) {
            site_of.push(None);
        } else {
            site_of.push(Some(sites.len()));
            sites.push(*point);
        }
    }
    with_geos(|handle| {
        let ground = net_geometry(handle, &shape.parts, &shape.holes)?;
        if sites.len() < 2 {
            return sites
                .iter()
                .map(|_| region_of(handle, cut(handle, &ground, &ground, GEOSIntersection_r)?))
                .chain((1..points.len()).map(|_| Ok(empty_region())))
                .collect();
        }
        let all = point_set(handle, &sites)?;
        let cells = unsafe {
            GEOSVoronoiDiagram_r(
                handle,
                all.geometry,
                ground.geometry,
                0.0,
                VORONOI_PRESERVE_ORDER,
            )
        };
        let cells = made(handle, cells, "GEOSVoronoiDiagram_r failed")?;
        let count = unsafe { GEOSGetNumGeometries_r(handle, cells.geometry) };
        if count < 0 || count as usize != sites.len() {
            return Err(GeosError("a point has no cell"));
        }
        site_of
            .iter()
            .map(|site| {
                let Some(index) = site else {
                    return Ok(empty_region());
                };
                let cell = unsafe { GEOSGetGeometryN_r(handle, cells.geometry, *index as c_int) };
                if cell.is_null() {
                    return Err(GeosError("GEOSGetGeometryN_r failed"));
                }
                let part = unsafe { GEOSIntersection_r(handle, ground.geometry, cell) };
                region_of(handle, made(handle, part, "GEOSIntersection_r failed")?)
            })
            .collect()
    })
}

/// The part of `shape` farther than `reach` from every point.
pub fn out_of_reach(shape: &AreaShape, points: &[Point], reach: f64) -> Result<Region, GeosError> {
    if !reach.is_finite() || reach <= 0.0 {
        return Err(GeosError("a reach must be positive"));
    }
    with_geos(|handle| {
        let ground = net_geometry(handle, &shape.parts, &shape.holes)?;
        if points.is_empty() {
            return region_of(handle, ground);
        }
        let discs = points
            .iter()
            .map(|point| {
                let place = point_at(handle, *point)?;
                buffered(handle, &place, reach, CAP_ROUND, REACH_STEPS)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let reached = unary_union(handle, discs)?;
        region_of(handle, cut(handle, &ground, &reached, GEOSDifference_r)?)
    })
}

/// The part of `shape` at least the gap away from every obstacle.
pub fn clear_ground(shape: &AreaShape, obstacles: &Obstacles) -> Result<Region, GeosError> {
    with_geos(|handle| region_of(handle, free_ground(handle, shape, obstacles)?))
}

/// The largest circle in `shape` clear of the obstacles, its middle found to
/// within `tolerance`. `None` when nothing is clear.
pub fn largest_circle(
    shape: &AreaShape,
    obstacles: &Obstacles,
    tolerance: f64,
) -> Result<Option<Circle>, GeosError> {
    checked_tolerance(tolerance)?;
    with_geos(|handle| {
        let free = free_ground(handle, shape, obstacles)?;
        inscribed(handle, &free, tolerance)
    })
}

/// Where a rectangle of `length` by `width` fits in `shape` clear of the
/// obstacles, tried at each of `angles` (degrees). Of the places found the
/// one with the most room to move is returned.
pub fn rectangle_spot(
    shape: &AreaShape,
    obstacles: &Obstacles,
    length: f64,
    width: f64,
    angles: &[f64],
    tolerance: f64,
) -> Result<Option<RectangleSpot>, GeosError> {
    checked_tolerance(tolerance)?;
    if !(length > 0.0 && width > 0.0 && length.is_finite() && width.is_finite())
        || angles.iter().any(|angle| !angle.is_finite())
    {
        return Err(GeosError(
            "a rectangle needs a length, a width and an angle",
        ));
    }
    with_geos(|handle| {
        let free = free_ground(handle, shape, obstacles)?;
        let mut faces = Vec::new();
        collect_faces(handle, free.geometry, &mut faces)?;
        let mut best: Option<RectangleSpot> = None;
        for angle in angles {
            // The rectangle's middle may be anywhere in the clear ground but
            // where the rectangle would cross its edge: each edge swept by it.
            let (sin, cos) = angle.to_radians().sin_cos();
            let corners: Vec<Point> = [(1.0, 1.0), (1.0, -1.0), (-1.0, -1.0), (-1.0, 1.0)]
                .iter()
                .map(|(along, across)| {
                    let (l, w) = (along * length / 2.0, across * width / 2.0);
                    (l * cos - w * sin, l * sin + w * cos)
                })
                .collect();
            let mut swept = Vec::new();
            for ring in faces
                .iter()
                .flat_map(|face| std::iter::once(&face.shell).chain(&face.holes))
            {
                for (index, start) in ring.iter().enumerate() {
                    let end = ring[(index + 1) % ring.len()];
                    let around: Vec<Point> = corners
                        .iter()
                        .flat_map(|c| [(start.0 + c.0, start.1 + c.1), (end.0 + c.0, end.1 + c.1)])
                        .collect();
                    let around = point_set(handle, &around)?;
                    let sweep = unsafe { GEOSConvexHull_r(handle, around.geometry) };
                    swept.push(made(handle, sweep, "GEOSConvexHull_r failed")?);
                }
            }
            if swept.is_empty() {
                continue;
            }
            let swept = unary_union(handle, swept)?;
            let places = cut(handle, &free, &swept, GEOSDifference_r)?;
            let Some(place) = inscribed(handle, &places, tolerance)? else {
                continue;
            };
            if best.is_none_or(|b| place.radius > b.slack + tolerance) {
                best = Some(RectangleSpot {
                    x: place.x,
                    y: place.y,
                    angle: *angle,
                    slack: place.radius,
                });
            }
        }
        Ok(best)
    })
}

/// The rectangle of least area around `points`, at any angle. Points on one
/// line give a rectangle without width.
pub fn tight_rectangle(points: &[Point]) -> Result<TightRectangle, GeosError> {
    if points.iter().all(|point| *point == points[0]) {
        return Err(GeosError("a rectangle needs two points"));
    }
    with_geos(|handle| {
        let all = point_set(handle, points)?;
        let found = unsafe { GEOSMinimumRotatedRectangle_r(handle, all.geometry) };
        let found = made(handle, found, "GEOSMinimumRotatedRectangle_r failed")?;
        let kind = unsafe { GEOSGeomTypeId_r(handle, found.geometry) };
        let mut corners = if kind == GEOM_POLYGON {
            let shell = unsafe { GEOSGetExteriorRing_r(handle, found.geometry) };
            open_ring(handle, shell)?.ok_or(GeosError("a rectangle has no corners"))?
        } else {
            coord_list(handle, found.geometry)?
        };
        if corners.len() == 2 {
            corners = vec![corners[0], corners[1], corners[1], corners[0]];
        }
        if corners.len() != 4 {
            return Err(GeosError("a rectangle has four corners"));
        }
        let side = |a: Point, b: Point| (b.0 - a.0).hypot(b.1 - a.1);
        let (first, second) = (side(corners[0], corners[1]), side(corners[1], corners[2]));
        let (from, to) = if first >= second {
            (corners[0], corners[1])
        } else {
            (corners[1], corners[2])
        };
        let angle = (to.1 - from.1).atan2(to.0 - from.0).to_degrees();
        Ok(TightRectangle {
            corners,
            length: first.max(second),
            width: first.min(second),
            angle: half_turn(angle),
        })
    })
}

/// `line` pulled onto `targets`: a target within `reach` of a corner moves the
/// nearest corner onto it, and one within `reach` of a stretch between corners
/// becomes a corner there.
pub fn snap_line(line: &[Point], targets: &[Point], reach: f64) -> Result<Vec<Point>, GeosError> {
    if !reach.is_finite() || reach <= 0.0 {
        return Err(GeosError("a snap distance must be positive"));
    }
    with_geos(|handle| {
        let source = checked_line(handle, line)?;
        if targets.is_empty() {
            return coord_list(handle, source.geometry);
        }
        let targets = point_set(handle, targets)?;
        let snapped = unsafe { GEOSSnap_r(handle, source.geometry, targets.geometry, reach) };
        let snapped = made(handle, snapped, "GEOSSnap_r failed")?;
        let mut points = coord_list(handle, snapped.geometry)?;
        points.dedup();
        if points.len() < 2 {
            return Err(GeosError("the whole line lies on one point"));
        }
        Ok(points)
    })
}

/// An angle as 0 up to 180 degrees; a hair under 180 is 0.
fn half_turn(angle: f64) -> f64 {
    let turned = angle.rem_euclid(180.0);
    if 180.0 - turned < 1e-9 {
        0.0
    } else {
        turned
    }
}

fn checked_tolerance(tolerance: f64) -> Result<(), GeosError> {
    if tolerance.is_finite() && tolerance > 0.0 {
        Ok(())
    } else {
        Err(GeosError("a tolerance must be positive"))
    }
}

fn empty_region() -> Region {
    Region {
        area: 0.0,
        perimeter: 0.0,
        faces: Vec::new(),
    }
}

fn point_at(handle: GeosHandle, point: Point) -> Result<Geom, GeosError> {
    if !point.0.is_finite() || !point.1.is_finite() {
        return Err(GeosError("a point needs finite coordinates"));
    }
    let geometry = unsafe { GEOSGeom_createPointFromXY_r(handle, point.0, point.1) };
    made(handle, geometry, "GEOSGeom_createPointFromXY_r failed")
}

fn point_set(handle: GeosHandle, points: &[Point]) -> Result<Geom, GeosError> {
    let places = points
        .iter()
        .map(|point| point_at(handle, *point))
        .collect::<Result<Vec<_>, _>>()?;
    collection(handle, places)
}

fn free_ground(
    handle: GeosHandle,
    shape: &AreaShape,
    obstacles: &Obstacles,
) -> Result<Geom, GeosError> {
    let gap = obstacles.gap;
    if !gap.is_finite() || gap < 0.0 || (gap == 0.0 && !obstacles.lines.is_empty()) {
        return Err(GeosError("a drawn line needs a gap"));
    }
    let ground = net_geometry(handle, &shape.parts, &shape.holes)?;
    let mut taken = Vec::with_capacity(obstacles.rings.len() + obstacles.lines.len());
    for ring in &obstacles.rings {
        let solid = repaired_polygon(handle, ring)?;
        taken.push(if gap > 0.0 {
            buffered(handle, &solid, gap, CAP_ROUND, ROUND_STEPS)?
        } else {
            solid
        });
    }
    for line in &obstacles.lines {
        let line = checked_line(handle, line)?;
        taken.push(buffered(handle, &line, gap, CAP_ROUND, ROUND_STEPS)?);
    }
    if taken.is_empty() {
        return Ok(ground);
    }
    let taken = unary_union(handle, taken)?;
    cut(handle, &ground, &taken, GEOSDifference_r)
}

fn inscribed(
    handle: GeosHandle,
    shape: &Geom,
    tolerance: f64,
) -> Result<Option<Circle>, GeosError> {
    // A cut can leave stray lines beside its areas; only the areas count.
    let mut faces = Vec::new();
    collect_faces(handle, shape.geometry, &mut faces)?;
    let mut best: Option<Circle> = None;
    for face in faces.iter().filter(|face| face.area > 0.0) {
        let solid = net_geometry(handle, std::slice::from_ref(&face.shell), &face.holes)?;
        let line = unsafe { GEOSMaximumInscribedCircle_r(handle, solid.geometry, tolerance) };
        let line = made(handle, line, "GEOSMaximumInscribedCircle_r failed")?;
        // From the middle of the circle to a point on the edge.
        let ends = coord_list(handle, line.geometry)?;
        let [middle, edge] = ends[..] else {
            return Err(GeosError("a circle has a middle and an edge"));
        };
        let radius = (edge.0 - middle.0).hypot(edge.1 - middle.1);
        if radius > 0.0 && best.is_none_or(|b| radius > b.radius) {
            best = Some(Circle {
                x: middle.0,
                y: middle.1,
                radius,
            });
        }
    }
    Ok(best)
}
