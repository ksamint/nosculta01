//! Offline conversion of static GLB scenes into bounded WeChat WebGL buffers.
//! The two render levels share one world frame. No CAD mesh is modified.
mod lod;
mod pack;

use sculta_core::{
    import::read_glb_parts_with_groups,
    math::{Aabb, Vec3},
    PolyMesh,
};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Default)]
pub enum Grouping {
    /// Top-level scene group. Loose parts share the "default" group.
    #[default]
    Root,
    /// Use the portion of each node name before the first separator.
    Prefix(char),
    /// Combine all parts into a single visibility group.
    Single,
}

#[derive(Clone, Copy, Debug)]
pub struct Options {
    pub medium: usize,
    pub low: usize,
    pub grouping: Grouping,
    /// Include named part centers for picking and host-supplied overlays.
    pub anchors: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            medium: 25_000,
            low: 10_000,
            grouping: Grouping::Root,
            anchors: false,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Scene {
    pub version: u8,
    pub center: [f64; 3],
    pub scale: f64,
    pub groups: Vec<Group>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub anchors: Vec<Anchor>,
}

#[derive(Debug, Serialize)]
pub struct Anchor {
    pub name: String,
    pub group: String,
    pub position: [f64; 3],
}

#[derive(Debug, Serialize)]
pub struct Group {
    pub name: String,
    pub parts: usize,
    #[serde(rename = "mediumParts")]
    pub medium_parts: usize,
    #[serde(rename = "lowParts")]
    pub low_parts: usize,
    pub medium: Vec<Chunk>,
    pub low: Vec<Chunk>,
}

#[derive(Debug, Serialize)]
pub struct Chunk {
    pub vertices: String,
    pub indices: String,
    pub triangles: usize,
}

type Point = [i16; 3];

#[derive(Clone)]
struct Triangle {
    points: [Point; 3],
    colors: [[u8; 3]; 3],
}

struct Part {
    triangles: Vec<Triangle>,
    // Vertices in scene quantization units, before any LOD reduction.
    bounds: Aabb,
}

fn y_up(p: Vec3) -> Vec3 {
    Vec3::new(p.x, p.z, -p.y)
}

fn normal([a, b, c]: [Point; 3]) -> Vec3 {
    let [a, b, c] = [a, b, c].map(|p| Vec3::from_array(p.map(f64::from)));
    (b - a).cross(c - a)
}

fn quantize(mesh: &PolyMesh, center: Vec3, scale: f64) -> Part {
    let mut bounds = Aabb::empty();
    let points: Vec<Point> = mesh
        .verts
        .iter()
        .map(|&p| {
            let q = ((y_up(p) - center) / scale)
                .to_array()
                .map(|v| v.round() as i16);
            bounds.include(Vec3::from_array(q.map(f64::from)));
            q
        })
        .collect();
    let mut triangles = Vec::with_capacity(mesh.faces.len());
    // The core GLB reader emits triangles, including for triangle strips.
    for f in &mesh.faces {
        let points = [0, 1, 2].map(|j| points[f.verts[j]]);
        if normal(points).len_sq() == 0.0 {
            continue;
        }
        let base = mesh
            .materials
            .get(usize::from(f.mat_id))
            .map_or([1.; 4], |m| m.color);
        let colors = [0, 1, 2].map(|j| {
            let tint = f.colors.get(j).copied().unwrap_or([1.; 4]);
            [0, 1, 2].map(|k| (255. * (base[k] * tint[k]).clamp(0., 1.)).round() as u8)
        });
        triangles.push(Triangle { points, colors });
    }
    Part { triangles, bounds }
}

/// Adapt an active static GLB scene. Output coordinates are Y-up metres.
/// Budgets apply to the entire scene, even when all groups are visible.
pub fn adapt(glb: &[u8], options: Options) -> Result<Scene, String> {
    if options.low == 0 || options.medium < options.low {
        return Err("expected 0 < low <= medium triangle budget".into());
    }
    let meshes = read_glb_parts_with_groups(glb, None)?;
    let mut bounds = Aabb::empty();
    for (_, _, mesh) in &meshes {
        for &v in &mesh.verts {
            if !v.is_finite() {
                return Err("non-finite transformed vertex".into());
            }
            bounds.include(y_up(v));
        }
    }
    let center = bounds.center();
    let extents = bounds.size();
    let scale = extents.x.max(extents.y).max(extents.z) / 65534.;
    if !center.is_finite() || !scale.is_finite() || scale <= 0. {
        return Err("empty or invalid scene bounds".into());
    }
    let mut groups = BTreeMap::<String, Vec<Part>>::new();
    let mut anchors = Vec::new();
    for (name, path, mesh) in meshes {
        let key = match options.grouping {
            Grouping::Root => path.split('/').next(),
            Grouping::Prefix(delimiter) => name.split_once(delimiter).map(|p| p.0),
            Grouping::Single => None,
        }
        .filter(|key| !key.is_empty())
        .unwrap_or("default")
        .to_owned();
        let part = quantize(&mesh, center, scale);
        if options.anchors {
            anchors.push(Anchor {
                position: y_up(mesh.aabb().center()).to_array(),
                group: key.clone(),
                name,
            });
        }
        groups.entry(key).or_default().push(part);
    }
    let medium = lod::level(&groups, options.medium)?;
    let low = lod::level(&groups, options.low)?;
    let groups = groups
        .into_iter()
        .zip(medium)
        .zip(low)
        .map(|(((name, parts), medium), low)| Group {
            name,
            parts: parts.len(),
            medium_parts: medium.parts,
            low_parts: low.parts,
            medium: pack::chunks(medium.triangles),
            low: pack::chunks(low.triangles),
        })
        .collect();
    Ok(Scene {
        version: 1,
        center: center.to_array(),
        scale,
        groups,
        anchors,
    })
}
