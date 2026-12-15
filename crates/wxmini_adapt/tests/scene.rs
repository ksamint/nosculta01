use base64::{engine::general_purpose::STANDARD, Engine};
use miniz_oxide::inflate::decompress_to_vec;
use sculta_core::{
    export::{write_glb_bytes, write_scene_glb_bytes_with_options},
    instancing::{GlbSceneOptions, SceneExportNode, Trs},
    math::Vec3,
    primitives::{make_box, make_sphere},
    Unit,
};
use std::{fs, process::Command, sync::Arc};
use wxmini_adapt::{adapt, Chunk, Grouping, Options};

fn assembly() -> Vec<u8> {
    let cube = Arc::new(make_box(2., 2., 2., 1));
    let nodes = [
        ("L_one", "frame/front", -3.),
        ("R_two", "frame/back", 3.),
        ("R_three", "head", 8.),
    ]
    .map(|(name, group, x)| SceneExportNode {
        name,
        group: Some(group),
        mesh: &cube,
        trs: Trs::from_translation(Vec3::new(x, 2., 4.)),
    });
    write_scene_glb_bytes_with_options(&nodes, Unit::Meter, GlbSceneOptions::default())
        .expect("scene")
}

fn decode(s: &str) -> Vec<u8> {
    decompress_to_vec(&STANDARD.decode(s).expect("valid base64")).expect("raw deflate")
}

fn check_chunk(chunk: &Chunk) -> Vec<[i16; 3]> {
    let vertices = decode(&chunk.vertices);
    let indices = decode(&chunk.indices);
    assert_eq!(vertices.len() % 10, 0);
    assert_eq!(indices.len(), 6 * chunk.triangles);
    assert!(indices
        .chunks_exact(2)
        .all(|i| usize::from(u16::from_le_bytes([i[0], i[1]])) < vertices.len() / 10));
    vertices
        .chunks_exact(10)
        .map(|v| {
            assert_eq!(v[9], 255);
            [0, 2, 4].map(|i| i16::from_le_bytes([v[i], v[i + 1]]))
        })
        .collect()
}

#[test]
fn grouped_instances_keep_world_coordinates_and_share_a_frame() {
    let glb = assembly();
    let opts = Options {
        anchors: true,
        low: 24,
        ..Options::default()
    };
    let scene = adapt(&glb, opts).expect("adapt");
    assert_eq!(scene.version, 1);
    assert_eq!(scene.center, [2.5, 4., -2.]);
    assert_eq!(scene.groups.len(), 2);
    let frame = &scene.groups[0];
    assert_eq!(frame.name, "frame");
    assert_eq!(
        (frame.parts, frame.medium_parts, frame.low_parts),
        (2, 2, 1)
    );
    assert_eq!(scene.groups[1].name, "head");
    assert_eq!(scene.anchors.len(), 3);
    let left = scene
        .anchors
        .iter()
        .find(|a| a.name == "L_one")
        .expect("instance");
    assert_eq!(left.position, [-3., 4., -2.]);
    assert_eq!(left.group, "frame");
    for g in &scene.groups {
        assert_eq!(g.low[0].triangles, 12);
        assert_eq!(g.medium[0].triangles, g.parts * 12);
        for chunk in g.low.iter().chain(&g.medium) {
            for p in check_chunk(chunk) {
                let world = [0, 1, 2].map(|i| scene.center[i] + scene.scale * f64::from(p[i]));
                assert!(scene.anchors.iter().any(|a| a.group == g.name
                    && (0..3)
                        .all(|i| ((world[i] - a.position[i]).abs() - 1.).abs() <= scene.scale)));
            }
        }
    }
    assert_eq!(
        serde_json::to_vec(&scene).expect("json"),
        serde_json::to_vec(&adapt(&glb, opts).expect("repeat")).expect("json")
    );
}

#[test]
fn grouping_is_configurable_and_anchors_are_opt_in() {
    let glb = assembly();
    let scene = adapt(
        &glb,
        Options {
            grouping: Grouping::Prefix('_'),
            ..Options::default()
        },
    )
    .expect("prefix");
    assert_eq!(
        scene
            .groups
            .iter()
            .map(|g| (&*g.name, g.parts))
            .collect::<Vec<_>>(),
        [("L", 1), ("R", 2)]
    );
    assert!(serde_json::to_value(&scene)
        .expect("json")
        .get("anchors")
        .is_none());
    let single = adapt(
        &glb,
        Options {
            grouping: Grouping::Single,
            ..Options::default()
        },
    )
    .expect("single");
    assert_eq!(single.groups.len(), 1);
    assert_eq!(single.groups[0].parts, 3);
}

#[test]
fn dense_part_reduces_to_both_budgets() {
    let glb = write_glb_bytes(&make_sphere(2., 64, 32, 1), true).expect("sphere");
    let scene = adapt(
        &glb,
        Options {
            medium: 1500,
            low: 250,
            ..Options::default()
        },
    )
    .expect("lod");
    let g = &scene.groups[0];
    assert!(g.medium[0].triangles <= 1500);
    assert!(g.low[0].triangles <= 250);
    assert!(g.medium[0].triangles > g.low[0].triangles);
    for c in g.medium.iter().chain(&g.low) {
        assert!(!check_chunk(c).is_empty());
    }
}

#[test]
fn rejects_malformed_input_invalid_budgets_and_missing_layers() {
    assert!(adapt(b"invalid", Options::default()).is_err());
    for (medium, low) in [(100, 0), (100, 101), (36, 23)] {
        assert!(adapt(
            &assembly(),
            Options {
                medium,
                low,
                ..Options::default()
            }
        )
        .is_err());
    }
}

#[test]
fn cli_writes_once_and_refuses_conflicting_flags() {
    let folder = std::env::temp_dir().join(format!("wxmini-adapt-{}", std::process::id()));
    fs::create_dir(&folder).expect("new directory");
    let input = folder.join("scene.glb");
    let output = folder.join("scene.json");
    fs::write(&input, assembly()).expect("fixture");
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_wxmini_adapt"))
            .arg(&input)
            .arg(&output)
            .args(args)
            .output()
            .expect("run")
    };
    assert!(!run(&["--single", "--prefix", "_"]).status.success());
    assert!(!output.exists());
    assert!(run(&["--anchors", "--low", "24"]).status.success());
    let original = fs::read(&output).expect("scene");
    assert!(!run(&["--single"]).status.success());
    assert_eq!(fs::read(&output).expect("unchanged"), original);
    fs::remove_dir_all(&folder).expect("cleanup");
}
