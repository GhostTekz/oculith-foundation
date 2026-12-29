//! Whole-sheet overlay operations: which outlines hold a point, one region
//! cut by several layers of outlines, corridors and buffers around linework,
//! what a shape overlaps, and linework noded where it meets.
//!
//! The editor has a built-in routine for each of these
//! (`open-pdf-studio/js/annotations/page-overlay.js`), used where GEOS is not
//! installed. `tests/overlay-cases.json` holds both to one set of worked
//! answers.

use super::*;

type Point = (f64, f64);
type Ring = Vec<Point>;

/// Segments of a round corner per quarter circle.
const ROUND_STEPS: c_int = 8;

/// The part of a region inside one outline of each layer.
#[derive(Debug, Clone, PartialEq)]
pub struct SplitPiece {
    /// For each layer the index of the outline, or `None` outside them all.
    pub zones: Vec<Option<usize>>,
    pub area: f64,
}

/// A region with its size, in page points.
#[derive(Debug)]
pub struct Region {
    pub area: f64,
    /// Length of every edge: outer rings and holes.
    pub perimeter: f64,
    pub faces: Vec<PolygonFace>,
}

/// Something that may lie under a shape.
pub enum OverlapItem {
    Ring(Ring),
    Line(Vec<Point>),
}

/// What of an item lies inside the shape.
#[derive(Debug, Clone, PartialEq)]
pub struct Overlap {
    pub area: f64,
    pub length: f64,
    /// A point inside both, when they meet.
    pub at: Option<Point>,
}

/// For each ring, whether it holds each point. A point on the edge is held.
pub fn locate_points(rings: &[Ring], points: &[Point]) -> Result<Vec<Vec<bool>>, GeosError> {
    if points.iter().any(|p| !p.0.is_finite() || !p.1.is_finite()) {
        return Err(GeosError("a point needs finite coordinates"));
    }
    with_geos(|handle| {
        let mut places = Vec::with_capacity(points.len());
        for point in points {
            let geometry = unsafe { GEOSGeom_createPointFromXY_r(handle, point.0, point.1) };
            places.push(made(
                handle,
                geometry,
                "GEOSGeom_createPointFromXY_r failed",
            )?);
        }
        rings
            .iter()
            .map(|ring| {
                let shape = repaired_polygon(handle, ring)?;
                let prepared = unsafe { GEOSPrepare_r(handle, shape.geometry) };
                if prepared.is_null() {
                    return Err(GeosError("GEOSPrepare_r failed"));
                }
                let prepared = Prepared {
                    handle,
                    prepared,
                    _source: &shape,
                    _thread: PhantomData,
                };
                places
                    .iter()
                    .map(|place| {
                        let flag = unsafe {
                            GEOSPreparedCovers_r(handle, prepared.prepared, place.geometry)
                        };
                        flag_bool(flag, "GEOSPreparedCovers_r failed")
                    })
                    .collect()
            })
            .collect()
    })
}

/// Cuts the union of `shapes` by layers of outlines, so every part of it is
/// counted once: where two shapes overlap, and where two outlines do. Within a layer an earlier outline wins where two overlap; the caller
/// sorts them. The areas add up to the union's own area.
pub fn split_shapes(
    shapes: &[AreaShape],
    layers: &[Vec<Ring>],
) -> Result<Vec<SplitPiece>, GeosError> {
    with_geos(|handle| {
        if shapes.is_empty() {
            return Err(GeosError("a split needs one shape"));
        }
        let parts = shapes
            .iter()
            .map(|shape| net_geometry(handle, &shape.parts, &shape.holes))
            .collect::<Result<Vec<_>, _>>()?;
        let region = unary_union(handle, parts)?;
        let mut pieces = vec![(Vec::new(), region)];
        for layer in layers {
            let zones = layer
                .iter()
                .map(|ring| repaired_polygon(handle, ring))
                .collect::<Result<Vec<_>, _>>()?;
            let mut next = Vec::new();
            for (path, piece) in pieces {
                let mut rest = piece;
                for (index, zone) in zones.iter().enumerate() {
                    let hit = cut(handle, &rest, zone, GEOSIntersection_r)?;
                    if area_of(handle, hit.geometry)? <= 0.0 {
                        continue;
                    }
                    rest = cut(handle, &rest, zone, GEOSDifference_r)?;
                    next.push((extended(&path, Some(index)), hit));
                }
                next.push((extended(&path, None), rest));
            }
            pieces = next;
        }
        let mut out = Vec::with_capacity(pieces.len());
        for (zones, piece) in pieces {
            let area = area_of(handle, piece.geometry)?;
            if area > 0.0 {
                out.push(SplitPiece { zones, area });
            }
        }
        Ok(out)
    })
}

/// A corridor of full `width` along each two-point segment, square at the
/// ends, united with `extra` rings (corner fillers, manholes). Where runs
/// meet or cross the ground is counted once.
pub fn corridor(
    segments: &[(Point, Point)],
    width: f64,
    extra: &[Ring],
) -> Result<Region, GeosError> {
    if !width.is_finite() || width <= 0.0 {
        return Err(GeosError("corridor width must be positive"));
    }
    if segments.is_empty() && extra.is_empty() {
        return Err(GeosError("a corridor needs a segment"));
    }
    with_geos(|handle| {
        let mut parts = Vec::with_capacity(segments.len() + extra.len());
        for (start, end) in segments {
            let line = line_string(handle, &[*start, *end])?;
            parts.push(buffered(handle, &line, width / 2.0, CAP_FLAT, ROUND_STEPS)?);
        }
        for ring in extra {
            parts.push(repaired_polygon(handle, ring)?);
        }
        region_of(handle, unary_union(handle, parts)?)
    })
}

/// Everything within `distance` of the lines and rings, with round corners.
pub fn buffer_around(
    lines: &[Vec<Point>],
    rings: &[Ring],
    distance: f64,
) -> Result<Region, GeosError> {
    if !distance.is_finite() || distance <= 0.0 {
        return Err(GeosError("a buffer distance must be positive"));
    }
    if lines.is_empty() && rings.is_empty() {
        return Err(GeosError("a buffer needs a line or an outline"));
    }
    with_geos(|handle| {
        let mut parts = Vec::with_capacity(lines.len() + rings.len());
        for line in lines {
            let line = checked_line(handle, line)?;
            parts.push(buffered(handle, &line, distance, CAP_ROUND, ROUND_STEPS)?);
        }
        for ring in rings {
            let shape = repaired_polygon(handle, ring)?;
            parts.push(buffered(handle, &shape, distance, CAP_ROUND, ROUND_STEPS)?);
        }
        region_of(handle, unary_union(handle, parts)?)
    })
}

/// What of each item lies inside `shape`. An item that only touches its edge
/// has no area and no length there, so it does not count.
pub fn overlaps(shape: &AreaShape, items: &[OverlapItem]) -> Result<Vec<Overlap>, GeosError> {
    with_geos(|handle| {
        let shape = net_geometry(handle, &shape.parts, &shape.holes)?;
        items
            .iter()
            .map(|item| {
                let (geometry, is_line) = match item {
                    OverlapItem::Ring(ring) => (repaired_polygon(handle, ring)?, false),
                    OverlapItem::Line(line) => (checked_line(handle, line)?, true),
                };
                let hit = cut(handle, &shape, &geometry, GEOSIntersection_r)?;
                let area = area_of(handle, hit.geometry)?;
                let length = if is_line {
                    length_of(handle, hit.geometry)?
                } else {
                    0.0
                };
                let at = if area > 0.0 || length > 0.0 {
                    Some(point_on(handle, &hit)?)
                } else {
                    None
                };
                Ok(Overlap { area, length, at })
            })
            .collect()
    })
}

/// The linework split where lines cross or end on each other, then joined
/// again where exactly two ends meet. A line end left over in the result is
/// the end of a run or a branch.
pub fn node_lines(lines: &[Vec<Point>]) -> Result<Vec<Vec<Point>>, GeosError> {
    if lines.is_empty() {
        return Ok(Vec::new());
    }
    with_geos(|handle| {
        let mut parts = Vec::with_capacity(lines.len());
        for line in lines {
            parts.push(checked_line(handle, line)?);
        }
        let all = collection(handle, parts)?;
        let noded = unsafe { GEOSNode_r(handle, all.geometry) };
        let noded = made(handle, noded, "GEOSNode_r failed")?;
        let merged = unsafe { GEOSLineMerge_r(handle, noded.geometry) };
        let merged = made(handle, merged, "GEOSLineMerge_r failed")?;
        let mut out = Vec::new();
        collect_lines(handle, merged.geometry, &mut out)?;
        Ok(out)
    })
}

fn extended(path: &[Option<usize>], zone: Option<usize>) -> Vec<Option<usize>> {
    let mut out = path.to_vec();
    out.push(zone);
    out
}

pub(super) fn made(
    handle: GeosHandle,
    geometry: GeosGeom,
    failure: &'static str,
) -> Result<Geom, GeosError> {
    if geometry.is_null() {
        return Err(GeosError(failure));
    }
    Ok(Geom { handle, geometry })
}

pub(super) fn checked_line(handle: GeosHandle, points: &[Point]) -> Result<Geom, GeosError> {
    open_line(handle, &offset_line(points, false)?)
}

pub(super) fn cut(
    handle: GeosHandle,
    left: &Geom,
    right: &Geom,
    op: unsafe fn(GeosHandle, *const c_void, *const c_void) -> GeosGeom,
) -> Result<Geom, GeosError> {
    let geometry = unsafe { op(handle, left.geometry, right.geometry) };
    made(handle, geometry, "an overlay failed")
}

pub(super) fn buffered(
    handle: GeosHandle,
    source: &Geom,
    distance: f64,
    cap: c_int,
    steps: c_int,
) -> Result<Geom, GeosError> {
    let geometry = unsafe {
        GEOSBufferWithStyle_r(
            handle,
            source.geometry,
            distance,
            steps,
            cap,
            JOIN_ROUND,
            MITRE_LIMIT,
        )
    };
    made(handle, geometry, "GEOSBufferWithStyle_r failed")
}

fn length_of(handle: GeosHandle, geometry: *const c_void) -> Result<f64, GeosError> {
    let mut length = 0.0;
    let ok = unsafe { GEOSLength_r(handle, geometry, &mut length) };
    if ok != 1 || !length.is_finite() {
        return Err(GeosError("GEOSLength_r failed"));
    }
    Ok(length)
}

fn point_on(handle: GeosHandle, shape: &Geom) -> Result<Point, GeosError> {
    let point = unsafe { GEOSPointOnSurface_r(handle, shape.geometry) };
    let point = made(handle, point, "GEOSPointOnSurface_r failed")?;
    let (mut x, mut y) = (0.0, 0.0);
    let ok = unsafe {
        GEOSGeomGetX_r(handle, point.geometry, &mut x) == 1
            && GEOSGeomGetY_r(handle, point.geometry, &mut y) == 1
    };
    if !ok || !x.is_finite() || !y.is_finite() {
        return Err(GeosError("an overlap has no point"));
    }
    Ok((x, y))
}

pub(super) fn region_of(handle: GeosHandle, shape: Geom) -> Result<Region, GeosError> {
    let mut faces = Vec::new();
    collect_faces(handle, shape.geometry, &mut faces)?;
    Ok(Region {
        area: area_of(handle, shape.geometry)?,
        perimeter: length_of(handle, shape.geometry)?,
        faces,
    })
}

fn collect_lines(
    handle: GeosHandle,
    geometry: *const c_void,
    lines: &mut Vec<Vec<Point>>,
) -> Result<(), GeosError> {
    let kind = unsafe { GEOSGeomTypeId_r(handle, geometry) };
    if kind == GEOM_LINESTRING || kind == GEOM_LINEARRING {
        let line = coord_list(handle, geometry)?;
        if line.len() >= 2 {
            lines.push(line);
        }
        return Ok(());
    }
    if kind == GEOM_MULTILINESTRING || kind == GEOM_COLLECTION {
        let count = unsafe { GEOSGetNumGeometries_r(handle, geometry) };
        if count < 0 {
            return Err(GeosError("GEOSGetNumGeometries_r failed"));
        }
        for index in 0..count {
            let child = unsafe { GEOSGetGeometryN_r(handle, geometry, index) };
            collect_lines(handle, child, lines)?;
        }
    }
    Ok(())
}
