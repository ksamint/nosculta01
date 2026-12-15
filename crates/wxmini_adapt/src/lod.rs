//! Display-only simplification. Cluster vertices within each part independently;
//! never weld two objects together, even if their boundaries touch.
use super::{normal, Part, Point, Triangle};
use sculta_core::math::Vec3;
use std::collections::{BTreeMap, HashMap, HashSet};

fn clustered(part: &Part, step: f64) -> Vec<Triangle> {
    if step <= 1.0 || part.triangles.len() <= 12 {
        return part.triangles.clone();
    }
    // At least two bins on each non-flat axis keep thin panels from collapsing.
    let span = part.bounds.size().to_array();
    let lo = part.bounds.min.to_array();
    let factor = span.map(|s| (s / step).ceil() / s.max(1.0));
    let key = |p: Point| [0, 1, 2].map(|j| ((f64::from(p[j]) - lo[j]) * factor[j]).round() as u16);
    let mut cells = HashMap::new();
    let mut unique = HashSet::new();
    for &p in part.triangles.iter().flat_map(|t| &t.points) {
        if unique.insert(p) {
            let (sum, count) = cells.entry(key(p)).or_insert((Vec3::ZERO, 0.));
            *sum += Vec3::from_array(p.map(f64::from));
            *count += 1.;
        }
    }
    let mut faces = HashSet::new();
    let mut triangles = Vec::new();
    for tri in &part.triangles {
        let points = tri.points.map(|p| {
            let (sum, count) = cells[&key(p)];
            (sum / count).to_array().map(|v| v.round() as i16)
        });
        let mut canonical = points;
        canonical.sort_unstable();
        if normal(points).len_sq() > 0. && faces.insert(canonical) {
            triangles.push(Triangle {
                points,
                colors: tri.colors,
            });
        }
    }
    triangles
}

struct Item<'a> {
    group: usize,
    part: &'a Part,
    size: f64,
    required: bool,
}

#[derive(Clone, Default)]
pub(super) struct Layer {
    pub triangles: Vec<Triangle>,
    pub parts: usize,
}

pub(super) fn level(
    groups: &BTreeMap<String, Vec<Part>>,
    budget: usize,
) -> Result<Vec<Layer>, String> {
    let mut items = Vec::new();
    for (group, (name, parts)) in groups.iter().enumerate() {
        let start = items.len();
        for part in parts.iter().filter(|p| !p.triangles.is_empty()) {
            let s = part.bounds.size();
            let size = (s.x * s.y + s.y * s.z + s.z * s.x).sqrt();
            items.push(Item {
                group,
                part,
                size,
                required: false,
            });
        }
        let largest = items[start..]
            .iter_mut()
            .max_by(|a, b| a.size.total_cmp(&b.size))
            .ok_or_else(|| format!("group {name:?} is empty at scene precision"))?;
        largest.required = true;
    }
    // Stable ordering makes tied sizes independent of hash iteration order.
    items.sort_by(|a, b| {
        b.required
            .cmp(&a.required)
            .then_with(|| b.size.total_cmp(&a.size))
    });
    let full: usize = items.iter().map(|item| item.part.triangles.len()).sum();
    let mut out = vec![Layer::default(); groups.len()];
    if full <= budget {
        for item in items {
            out[item.group].parts += 1;
            out[item.group]
                .triangles
                .extend_from_slice(&item.part.triangles)
        }
        return Ok(out);
    }

    // Increase the cell size until larger parts fit. When many boxes dominate
    // the budget, keep whole objects in descending surface-area order.
    let mut step = 2.;
    loop {
        let mut remaining = budget;
        let mut fits = true;
        for item in &items {
            let mut reduced = clustered(item.part, step);
            if reduced.is_empty() && item.required {
                reduced.clone_from(&item.part.triangles);
            }
            if reduced.len() > remaining {
                if item.required || (item.size > step && step < 65536.) {
                    fits = false;
                    break;
                }
                continue;
            }
            remaining -= reduced.len();
            out[item.group].parts += usize::from(!reduced.is_empty());
            out[item.group].triangles.extend(reduced);
        }
        if fits {
            return Ok(out);
        }
        if step >= 65536. {
            return Err(format!(
                "triangle budget {budget} too small to retain every group"
            ));
        }
        step *= 2.;
        for layer in &mut out {
            layer.parts = 0;
            layer.triangles.clear()
        }
    }
}
