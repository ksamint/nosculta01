# wxmini_adapt

Build a small, offline 3D preview for a WeChat Mini Program. The Rust library and CLI turn a static GLB into a JSON asset. The [strict TypeScript viewer](viewer/README.md) draws it with WebGL 1 and exposes touch controls, group visibility, selectable markers and a playback clock. The module is outside the workspace default build.

## Convert an asset

Run from the repository root with a new output path.

```sh
cargo build --locked --release -p wxmini_adapt
target/release/wxmini_adapt model.glb preview.json --medium 25000 --low 10000 --anchors
```

The CLI reads one self-contained GLB up to 32 MiB and refuses to overwrite files. Use trusted inputs. The file size limit does not bound expanded instance or geometry memory. Rust callers can use `wxmini_adapt::adapt(&bytes, Options::default())` directly.

- Groups follow the top level of the imported scene hierarchy. Loose parts share `default`. Use `--single` to combine everything or `--prefix _` to group by the name before the first underscore. Names without a usable prefix also go to `default`.
- The viewer keeps detail stable across gestures by default. See [viewer options](viewer/README.md) for the optional motion switch. The two budgets above are the defaults and apply across all visible groups combined. Set `0 < low <= medium`. Small scenes retain the quantized source triangles at both levels. Larger scenes use per-part vertex clustering and can omit whole parts in order of increasing bounding-box surface area. Each group must retain geometry or conversion fails. Inspect the reported source and retained part counts. Raise budgets or split a scene if key details disappear.
- `--anchors` includes source part names, group names and bounding-box centers, including for parts omitted in a detail level. Check the metadata before sharing a file. Names may repeat. Choose application IDs separately.
- The preview bakes directional shading into opaque vertex colors. Textures, transparency, animation and exact topology are outside this format. Keep the original model for measurement and editing.

## Run the sample

The [sample](demo/sample.sculta) is a synthetic frame and sensor. Build from the repository root with Rust, Node.js 22+ and npm. Use fresh paths for the two generated example files on repeated builds.

```sh
cargo build --locked --release -p sculta-cli -p wxmini_adapt
(cd crates/wxmini_adapt/viewer && npm ci && npm run check && npm test)
D=crates/wxmini_adapt/demo
BIN=crates/wxmini_adapt/viewer/node_modules/.bin
target/release/sculta eval --strict --scene --out target/example.glb "$D/sample.sculta" >/dev/null
target/release/wxmini_adapt target/example.glb target/example.json --anchors --low 200
"$BIN/tsc" -p "$D"
mkdir -p target/wxmini
cp "$D/app.json" "$D/index.json" "$D/project.config.json" "$D"/*.wxml "$D"/*.wxss target/wxmini/
"$BIN/esbuild" "$D/app.ts" "$D/index.ts" --bundle --target=es2018 --minify --outdir=target/wxmini
```

Import `target/wxmini` into WeChat DevTools. If your installation requires an authorized AppID, replace the guest placeholder only in the generated project's settings. Drag to orbit, pinch to zoom and pan, tap a dot, hide a group, then press Play. Reset restores the camera and layers. If WebGL is unavailable the sample switches to a selectable front view of the anchors.

For another model, generate `target/example.json` with `--anchors` before the TypeScript and bundling steps. The demo embeds the JSON, so check package size before distribution. In a host integration you can load the asset separately. Keep simulation logic in the host. Feed changing state through `setMarkers` and `setPlayback` without rebuilding meshes or sending geometry through page data. The sample clock cycles a highlight. See [viewer integration](viewer/README.md) for lifecycle, selection and fallback behavior.

## Version 1 data

All groups and both detail levels share one Y-up frame in metres. Recover a world position as `center + scale * xyz`. The longest side spans 65,534 quantization units. Anchors are already in world coordinates.

Each entry in `groups` has a name, source `parts`, retained `mediumParts` and `lowParts`, and two arrays of draw chunks named `medium` and `low`. Each chunk has a triangle count and two standard base64 strings containing independent raw DEFLATE streams.

| Field | Inflated layout |
| --- | --- |
| `vertices` | 10 bytes per vertex, three little-endian signed 16-bit coordinates followed by RGBA8 |
| `indices` | Three little-endian unsigned 16-bit vertex indices per triangle |
| `triangles` | Integer count, equal to the inflated index byte length divided by six |

Batches split at triangle boundaries to stay within WebGL 1 index limits. Decode only assets from a trusted packer. The viewer checks buffer dimensions and indices after inflation.

Run `cargo test --locked -p wxmini_adapt` for conversion, chunking and CLI tests. The viewer tests above use a mock canvas. Verify gestures and performance on representative devices before release.
