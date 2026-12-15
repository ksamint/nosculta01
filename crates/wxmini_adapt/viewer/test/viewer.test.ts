import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { createViewer } from "../src/index";
import type { Canvas, Options } from "../src/index";

const pack = (bytes: Uint8Array) => deflateRawSync(bytes).toString("base64");
function group(name: string) {
  const chunk = {
    vertices: pack(new Uint8Array(30)),
    indices: pack(Uint8Array.of(0, 0, 1, 0, 2, 0)),
    triangles: 1,
  };
  return { name, parts: 1, medium: [chunk], low: [{ ...chunk }] };
}

function fixture() {
  const frames = new Map<number, () => void>();
  const errors: Error[] = [];
  const selected: string[] = [];
  const resources = new Set<object>();
  const allocate = () => {
    const handle = {};
    resources.add(handle);
    return handle;
  };
  const release = (handle: object) => assert.ok(resources.delete(handle));
  const stats = { decoded: 0, draws: 0, points: 0, lost: false };
  const noop = () => {};
  const gl = {
    createProgram: allocate, createShader: allocate, createBuffer: allocate,
    deleteShader: release, deleteProgram: release, deleteBuffer: release,
    shaderSource: noop, compileShader: noop, attachShader: noop, linkProgram: noop,
    bindAttribLocation: noop, getShaderParameter: () => true, getProgramParameter: () => true,
    getUniformLocation: () => ({}), enableVertexAttribArray: noop, clearColor: noop,
    isContextLost: () => stats.lost, getError: () => 0, NO_ERROR: 0,
    viewport: noop, enable: noop, disable: noop, clear: noop, useProgram: noop,
    uniformMatrix4fv: noop, uniform1f: noop, bindBuffer: noop, bufferData: noop,
    vertexAttribPointer: noop,
    drawElements(_: number, count: number) {
      assert.equal(count, 3);
      stats.draws++;
    },
    drawArrays(_: number, first: number, count: number) {
      assert.equal(first, 0);
      stats.points += count;
    },
  };
  let handle = 0;
  const canvas: Canvas = {
    width: 0, height: 0,
    getContext: () => gl,
    requestAnimationFrame(cb) {
      frames.set(handle, cb);
      return handle++;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const scene = { version: 1, center: [20, 4, -2], scale: 0.01, groups: [group("a"), group("b")] };
  const options: Options = {
    canvas, scene, width: 400, height: 300, pixelRatio: 3,
    onFallback(error) { errors.push(error); },
    onSelect(id) { selected.push(id); },
    decodeBase64(s) {
      stats.decoded++;
      return Uint8Array.from(Buffer.from(s, "base64")).buffer;
    },
  };
  function draw() {
    assert.equal(frames.size, 1);
    const [[id, frame]] = frames;
    frames.delete(id);
    frame();
  }
  return { options, scene, canvas, frames, draw, errors, selected, stats, resources };
}

test("DPR, lazy visibility, gesture coalescing, settling, cache and disposal", async () => {
  const { options, canvas, frames, draw, stats, errors, resources } = fixture();
  const viewer = createViewer({ ...options, lowDetailOnMotion: true })!;
  assert.equal(canvas.width, 600);
  viewer.setVisible("b", false);
  assert.equal(stats.decoded, 0);
  draw();
  assert.equal(stats.decoded, 2);
  assert.equal(stats.draws, 1);
  viewer.touchStart([{ x: 0, y: 0 }]);
  for (let x = 1; x <= 20; x++) viewer.touchMove([{ x, y: 2 }]);
  draw();
  assert.equal(stats.decoded, 4);
  viewer.touchEnd([]);
  await new Promise(resolve => setTimeout(resolve, 220));
  viewer.setVisible("b", true);
  draw();
  assert.equal(stats.decoded, 6);
  viewer.setPlayback(true);
  draw();
  assert.equal(stats.decoded, 8);
  assert.equal(frames.size, 0);
  viewer.setPlayback(false);
  viewer.resize(120, 100, 1);
  draw();
  assert.equal(canvas.width, 120);
  assert.equal(stats.decoded, 8);
  viewer.reset();
  viewer.dispose();
  viewer.dispose();
  assert.equal(resources.size, 0);
  assert.equal(frames.size, 0);
  assert.deepEqual(errors, []);
});

test("default gestures and playback keep small parts resident across repeated releases", () => {
  const { options, scene, canvas, frames, draw, stats, errors } = fixture();
  // Simulate a group with one small component absent from its low buffers.
  scene.groups[0].medium.push({ ...scene.groups[0].medium[0] });
  const viewer = createViewer(options)!;
  draw();
  for (let n = 0; n < 4; n++) {
    viewer.touchStart([{ x: 30, y: 25 }]);
    viewer.touchMove([{ x: 80, y: 20 }]);
    draw();
    viewer.touchEnd([]);
    viewer.setPlayback(true);
    draw();
    viewer.setPlayback(false);
    draw();
  }
  assert.equal(stats.draws, 3 * 13);
  assert.equal(stats.decoded, 6);
  assert.equal(canvas.width, 600);
  assert.equal(frames.size, 0);
  assert.deepEqual(errors, []);
  viewer.dispose();
});

test("tap selects by ID, two fingers pan, hidden markers cannot be picked", () => {
  const { options, draw, stats, selected, scene } = fixture();
  const viewer = createViewer(options)!;
  viewer.setMarkers([{ id: "pin", group: "a", position: scene.center, color: [15, 45, 20] }]);
  draw();
  assert.equal(stats.points, 1);
  viewer.touchStart([{ x: 200, y: 150 }]);
  viewer.touchEnd([]);
  assert.deepEqual(selected, ["pin"]);
  viewer.touchStart([{ x: 150, y: 150 }, { x: 250, y: 150 }]);
  viewer.touchMove([{ x: 150, y: 150 }, { x: 350, y: 150 }]);
  viewer.touchEnd([]);
  draw();
  assert.equal(viewer.hitTest(200, 150), undefined);
  assert.equal(viewer.hitTest(250, 150), "pin");
  viewer.setVisible("a", false);
  draw();
  assert.equal(viewer.hitTest(250, 150), undefined);
  assert.deepEqual(selected, ["pin"]);
  viewer.dispose();
});

test("unsupported version, no WebGL, bad indices and context loss fall back once and clean up", () => {
  for (const failure of ["version", "context", "indices", "loss"]) {
    const { scene, options, canvas, stats, errors, draw, frames, resources } = fixture();
    if (failure === "version") scene.version++;
    if (failure === "context") canvas.getContext = () => null;
    if (failure === "indices") scene.groups[1].medium[0].indices = pack(Uint8Array.of(0, 0, 1, 0, 3, 0));
    const viewer = createViewer(options);
    if (failure === "version" || failure === "context") assert.equal(viewer, null);
    else {
      stats.lost = failure === "loss";
      draw();
      viewer!.reset();
    }
    assert.equal(errors.length, 1);
    assert.equal(frames.size, 0);
    assert.equal(resources.size, 0);
  }
});

test("continuous playback lowers DPR before falling back, idle host updates do not", t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { options, draw, canvas, frames, errors, resources } = fixture();
  const ticks: number[] = [];
  const host = createViewer(options)!;
  host.setPlayback(true);
  for (let i = 0; i < 100; i++) {
    host.setMarkers([]);
    now += 120;
    draw();
  }
  assert.equal(canvas.width, 600);
  host.dispose();
  const viewer = createViewer({ ...options, onTick: ms => ticks.push(ms) })!;
  viewer.setPlayback(true);
  for (let i = 0; i < 45; i++) {
    now += 90;
    draw();
  }
  assert.equal(canvas.width, 400);
  assert.equal(errors.length, 0);
  for (let i = 0; i < 45; i++) {
    now += 90;
    draw();
  }
  assert.equal(ticks.length, 90);
  assert.equal(errors.length, 1);
  assert.equal(frames.size, 0);
  assert.equal(resources.size, 0);
});
