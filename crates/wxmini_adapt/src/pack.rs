use super::{normal, Chunk, Point, Triangle};
use base64::{engine::general_purpose::STANDARD, Engine};
use miniz_oxide::deflate::compress_to_vec;
use sculta_core::math::Vec3;
use std::collections::HashMap;

#[derive(Default)]
struct Batch {
    ids: HashMap<(Point, [u8; 3]), u16>,
    vertices: Vec<u8>,
    indices: Vec<u8>,
}

impl Batch {
    fn finish(self) -> Chunk {
        let encode = |data: &[u8]| STANDARD.encode(compress_to_vec(data, 6));
        Chunk {
            vertices: encode(&self.vertices),
            indices: encode(&self.indices),
            triangles: self.indices.len() / 6,
        }
    }
}

pub(super) fn chunks(triangles: Vec<Triangle>) -> Vec<Chunk> {
    let light = Vec3::new(-0.4, 0.85, 0.32).normalized();
    let mut out = Vec::new();
    let mut batch = Batch::default();
    for tri in triangles {
        // Reserve room for all three corners. A draw must not straddle buffers.
        if batch.ids.len() + 3 > usize::from(u16::MAX) {
            out.push(std::mem::take(&mut batch).finish());
        }
        let diffuse = normal(tri.points).normalized().dot(light).max(0.);
        let shade = 0.66 + 0.34 * diffuse;
        for (p, rgb) in tri.points.into_iter().zip(tri.colors) {
            let color = rgb.map(|v| (f64::from(v) * shade).round() as u8);
            let next = batch.ids.len() as u16;
            let idx = batch.ids.entry((p, color)).or_insert_with(|| {
                for v in p {
                    batch.vertices.extend(v.to_le_bytes())
                }
                batch.vertices.extend(color);
                batch.vertices.push(255);
                next
            });
            batch.indices.extend(idx.to_le_bytes());
        }
    }
    if !batch.indices.is_empty() {
        out.push(batch.finish())
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use miniz_oxide::inflate::decompress_to_vec;

    #[test]
    fn splits_before_u16_overflow_and_keeps_triangles_whole() {
        let triangles = (0..22_000)
            .map(|x| Triangle {
                points: [[x, 0, 0], [x, 1, 0], [x, 0, 1]],
                colors: [[255, 0, 0]; 3],
            })
            .collect();
        let batches = chunks(triangles);
        assert_eq!(batches.len(), 2);
        assert_eq!(batches.iter().map(|b| b.triangles).sum::<usize>(), 22_000);
        for batch in batches {
            let bytes = STANDARD.decode(batch.indices).expect("base64 indices");
            let indices = decompress_to_vec(&bytes).expect("deflate indices");
            assert_eq!(indices.len(), batch.triangles * 6);
            for (i, pair) in indices.chunks_exact(2).enumerate() {
                assert_eq!(usize::from(u16::from_le_bytes([pair[0], pair[1]])), i);
            }
        }
    }
}
