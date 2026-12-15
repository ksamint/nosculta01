# wxmini_adapt viewer

A strict TypeScript WebGL 1 viewer for trusted version 1 JSON from the sibling Rust converter. Bundle `src/index.ts` with your Mini Program entry point. The viewer only imports `fflate` at runtime. It does not read files, fetch data, access a global `wx`, or require a DOM at runtime.

## Connect a canvas

Use a dedicated `<canvas type="webgl">` node. Pass its measured CSS dimensions, the parsed scene and the platform's base64 decoder. The host controls the fallback UI and can replace a failed canvas with an image or a separate 2D canvas.

```ts
import { createViewer, type Canvas, type Scene } from "./src/index";

function mount(canvas: Canvas, scene: Scene, width: number, height: number,
               select: (id: string) => void, showPreview: (reason: Error) => void) {
  return createViewer({
    canvas, scene, width, height,
    pixelRatio: wx.getWindowInfo().pixelRatio,
    decodeBase64: value => wx.base64ToArrayBuffer(value),
    onFallback: showPreview,
    onSelect: select,
  });
}
```

An initialization failure calls `onFallback` and returns `null`. Later failures dispose the viewer and call the same callback. Discard the instance after a fallback. Call `dispose()` on unload and `resize(width, height, pixelRatio?)` after layout changes. Do not mutate the source scene after mounting.

## Controls and updates

- Forward canvas-local `event.touches` as `{x, y}[]` to `touchStart`, `touchMove` and `touchEnd`. End events carry remaining touches. Forward cancellation to `touchCancel()`. One finger orbits the Y-up scene. Two fingers pan and zoom around their midpoint. `reset()` restores the camera.
- `setVisible(groupName, visible)` controls a group and its assigned markers. Call it before the first animation frame to skip initial uploads. The viewer caches each visible chunk and detail level on first use until disposal.
- `setMarkers([{ id, position, color, group }])` replaces all overlays. Use unique stable IDs, Y-up world coordinates and RGB channels in 0–255. Group membership is optional. If exported, `scene.anchors` supplies positions and groups. Map names to host IDs explicitly when names repeat. Markers draw over the surface. A tap calls `onSelect` for the nearest visible marker within 22 CSS pixels. `hitTest(x, y)` returns the ID from the last completed frame or `undefined`.
- Call `setPlayback(true)` to start playback. Supply an optional `onTick(elapsedMs)` at creation to drive host updates at up to about 30 Hz, with each step capped at 150 ms. Otherwise only changes schedule frames. Call `setPlayback(false)` when pausing or hiding the page.
- Input changes share a pending animation frame. The default keeps the same mesh during rotation, pinch, release and playback. A reduced mesh may omit entire parts, so switching buffers on every gesture can make them blink. When both levels have suitable coverage, opt in with `lowDetailOnMotion: true` to use low detail during motion and playback and restore medium 180 ms after touch release. Pixel ratio is clamped to 1–1.5. Sustained slow rendering first pins low detail and ratio 1, then requests host fallback if rendering remains slow. Context loss on draw or invalid geometry also triggers fallback.

## Local checks

Run `npm ci`, `npm run check` and `npm test` here. Tests use real raw DEFLATE data and a mock WebGL canvas. Use the sibling demo to check shader execution and touch handling in WeChat.
