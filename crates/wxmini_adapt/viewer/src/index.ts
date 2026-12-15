import { createRenderer } from "./renderer";
import type { Marker, Options, Touch, Viewer } from "./types";
export type { Canvas, Chunk, Marker, Options, Scene, Touch, Viewer } from "./types";

const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
const initialView = () => ({ yaw: 0.35, pitch: 0.83, zoom: 1, x: 0, y: 0 });

function gesture(touches: readonly Touch[]) {
  const [a, b] = touches;
  if (!a) return;
  if (!b) return { x: a.x, y: a.y, span: 0 };
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    span: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
  };
}

export function createViewer(options: Options): Viewer | null {
  const { canvas, scene, onTick, onSelect, onFallback } = options;
  const { center, scale } = scene;
  const { lowDetailOnMotion = false } = options;
  let { width, height, pixelRatio = 1 } = options;
  let dpr = 1;
  let renderer: ReturnType<typeof createRenderer> | undefined;
  let pending: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let playback = false;
  let moving = false;
  let constrained = false;
  let previousTick: number | undefined;
  let samples = 0;
  let slow = 0;
  let view = initialView();
  let last = gesture([]);
  let tap: Touch | undefined;
  const hidden = new Set<string>();
  const matrix = new Float32Array(16);
  let markers: readonly Marker[] = [];
  let points = new Float32Array(0);
  const ids: string[] = [];

  function size() {
    if (!(width > 0 && height > 0 && Number.isFinite(width + height + pixelRatio)))
      throw Error("Invalid canvas size");
    dpr = constrained ? 1 : clamp(pixelRatio, 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (pending !== undefined) canvas.cancelAnimationFrame(pending);
    clearTimeout(timer);
    renderer?.dispose();
    renderer = undefined;
    points = new Float32Array(0);
    markers = [];
    ids.length = 0;
  }

  function fail(error: unknown) {
    dispose();
    onFallback(error instanceof Error ? error : Error("WebGL rendering failed"));
  }

  function project() {
    const { yaw, pitch, zoom } = view;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const u = Math.sin(pitch), v = Math.cos(pitch);
    // Fit the sphere enclosing the quantized cube. Zoom never changes the depth range.
    const depth = 1 / (Math.sqrt(3) * 32767);
    const fit = zoom * depth * Math.min(width, height);
    const sx = fit / width, sy = fit / height;
    matrix.set([
      c * sx, -s * u * sy, -s * v * depth, 0,
      0, v * sy, -u * depth, 0,
      -s * sx, -c * u * sy, -c * v * depth, 0,
      view.x, view.y, 0, 1,
    ]);

    ids.length = 0;
    if (points.length < markers.length * 5) points = new Float32Array(markers.length * 5);
    let i = 0;
    for (const marker of markers) {
      if (marker.group && hidden.has(marker.group)) continue;
      const { position, color } = marker;
      const x = (position[0] - center[0]) / scale;
      const y = (position[1] - center[1]) / scale;
      const z = (position[2] - center[2]) / scale;
      const px = x * matrix[0] + z * matrix[8] + matrix[12];
      const py = x * matrix[1] + y * matrix[5] + z * matrix[9] + matrix[13];
      if (Math.abs(px) > 1 || Math.abs(py) > 1) continue;
      ids.push(marker.id);
      points[i++] = px;
      points[i++] = py;
      points[i++] = color[0] / 255;
      points[i++] = color[1] / 255;
      points[i++] = color[2] / 255;
    }
    return points.subarray(0, i);
  }

  function hitTest(x: number, y: number) {
    let best = 22;
    let id: string | undefined;
    for (let i = 0; i < ids.length; i++) {
      const dx = (1 + points[i * 5]) * width / 2 - x;
      const dy = (1 - points[i * 5 + 1]) * height / 2 - y;
      const d = Math.hypot(dx, dy);
      if (d <= best) {
        best = d;
        id = ids[i];
      }
    }
    return id;
  }

  function schedule() {
    if (!disposed && pending === undefined) pending = canvas.requestAnimationFrame(frame);
  }

  function frame() {
    if (disposed) return;
    const start = Date.now();
    const delta = previousTick === undefined ? 0 : start - previousTick;
    if (playback && onTick && delta >= 0 && delta < 32 && previousTick !== undefined) {
      pending = undefined;
      schedule();
      return;
    }
    if (playback && onTick) {
      previousTick = start;
      onTick(clamp(delta, 0, 150));
    }
    pending = undefined;
    if (!renderer) return;
    try {
      const points = project();
      // Automatic LOD swaps can remove complete parts on each drag and
      // reintroduce them on release. A sustained slowdown is a one-way downgrade.
      const low = constrained || (lowDetailOnMotion && (moving || playback));
      renderer.draw(matrix, hidden, low, points, dpr);
      // Only measure frame gaps for our own clock. Host-driven updates may be sparse.
      if (moving || playback) {
        const gap = playback && onTick && delta < 300 ? delta : 0;
        const cost = Math.max(Date.now() - start, gap);
        if (cost > (constrained ? 75 : 55)) slow++;
        if (++samples === 45) {
          if (slow >= 24) {
            if (constrained) throw Error("Sustained slow rendering at minimum quality");
            constrained = true;
            size();
            schedule();
          }
          samples = slow = 0;
        }
      }
    } catch (error) {
      fail(error);
      return;
    }
    if (playback && onTick) schedule();
  }

  function settle() {
    clearTimeout(timer);
    if (!lowDetailOnMotion || constrained) {
      moving = false;
      return;
    }
    if (moving && !disposed) {
      timer = setTimeout(() => {
        moving = false;
        schedule();
      }, 180);
    }
  }

  try {
    if (scene.version !== 1 || center.length !== 3 || !center.every(Number.isFinite) ||
        !Number.isFinite(scale) || scale <= 0 || !scene.groups.length) throw Error("Invalid scene");
    size();
    renderer = createRenderer(options);
    schedule();
  } catch (error) {
    fail(error);
    return null;
  }

  return {
    resize(w, h, ratio = pixelRatio) {
      if (disposed) return;
      width = w;
      height = h;
      pixelRatio = ratio;
      try {
        size();
        schedule();
      } catch (error) {
        fail(error);
      }
    },
    setPlayback(active) {
      playback = active;
      previousTick = undefined;
      schedule();
    },
    setVisible(group, visible) {
      if (visible) hidden.delete(group);
      else hidden.add(group);
      schedule();
    },
    setMarkers(next) {
      markers = next;
      schedule();
    },
    hitTest,
    touchStart(touches) {
      last = gesture(touches);
      tap = last && !last.span ? last : undefined;
    },
    touchMove(touches) {
      const next = gesture(touches);
      const prev = last;
      last = next;
      if (!next || !prev || !!next.span !== !!prev.span) {
        tap = undefined;
        return;
      }
      if (tap && Math.hypot(next.x - tap.x, next.y - tap.y) > 6) tap = undefined;
      const dx = next.x - prev.x, dy = next.y - prev.y;
      if (next.span) {
        const zoom = clamp(view.zoom * next.span / prev.span, 0.5, 8);
        const ratio = zoom / view.zoom;
        view.x = 2 * next.x / width - 1 + ratio * (view.x - (2 * prev.x / width - 1));
        view.y = 1 - 2 * next.y / height + ratio * (view.y - (1 - 2 * prev.y / height));
        view.zoom = zoom;
      } else {
        view.yaw -= dx * 0.009;
        view.pitch = clamp(view.pitch + dy * 0.009, -Math.PI / 2, Math.PI / 2);
      }
      moving = true;
      clearTimeout(timer);
      schedule();
    },
    touchEnd(touches) {
      const target = tap;
      tap = undefined;
      last = gesture(touches);
      if (last) return;
      settle();
      if (target && onSelect) {
        const id = hitTest(target.x, target.y);
        if (id !== undefined) onSelect(id);
      }
    },
    touchCancel() {
      last = tap = undefined;
      settle();
    },
    reset() {
      view = initialView();
      schedule();
    },
    dispose,
  };
}
