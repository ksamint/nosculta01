import { createViewer, type Viewer, type Canvas, type Touch } from "../viewer/src/index";
import scene from "../../../target/example.json";

const anchors = scene.anchors;
const groups = scene.groups.map(({ name }) => ({ name, visible: true }));

function pinsFor(layers: typeof groups) {
  const axis = (v: number, i: number) => 38 * (v - scene.center[i]) / (32767 * scene.scale);
  return anchors.map(({ name, position, group }, id) => ({
    id, name, x: 50 + axis(position[0], 0), y: 50 - axis(position[1], 1),
    visible: layers.some(layer => layer.name === group && layer.visible),
  }));
}

function markers(active = -1) {
  return anchors.map(({ position, group }, id) => ({
    id: String(id), position, group, color: active === id ? [255, 98, 24] : [0, 113, 149],
  }));
}

type TouchEvent = { touches: Touch[] };
type Tap = WechatMiniprogram.TouchEvent;

Page({
  data: { groups, selection: "", playing: false, fallback: false, pins: pinsFor(groups) },
  viewer: null as Viewer | null,
  unloaded: false,

  onReady() {
    this.measure((canvas, width, height) => {
      let clock = 0;
      const viewer = createViewer({
        canvas, scene, width, height, pixelRatio: wx.getWindowInfo().pixelRatio,
        decodeBase64: s => wx.base64ToArrayBuffer(s),
        onFallback: () => this.showMap(),
        onSelect: id => this.select(Number(id)),
        onTick: delta => {
          // Only change the marker buffer when the simulated state changes.
          const before = Math.floor(clock / 600);
          clock += delta;
          const after = Math.floor(clock / 600);
          if (after !== before) this.viewer?.setMarkers(markers(after % anchors.length));
        },
      });
      this.viewer = viewer;
      viewer?.setMarkers(markers());
      for (const layer of this.data.groups) viewer?.setVisible(layer.name, layer.visible);
    });
  },

  measure(done: (canvas: Canvas, width: number, height: number) => void) {
    wx.createSelectorQuery().in(this).select("#model").fields({ node: true, size: true })
      .exec(([rect]) => {
        if (this.unloaded || this.data.fallback) return;
        if (!rect?.node) return this.showMap();
        done(rect.node, rect.width, rect.height);
      });
  },
  onResize() {
    if (this.viewer) this.measure((_, w, h) => this.viewer?.resize(w, h));
  },
  onHide() {
    this.viewer?.touchCancel();
    if (this.data.playing) this.play();
  },
  onUnload() {
    this.unloaded = true;
    this.viewer?.dispose();
    this.viewer = null;
  },
  showMap() {
    this.viewer?.dispose();
    this.viewer = null;
    this.setData({ fallback: true, playing: false });
  },
  start(e: TouchEvent) { this.viewer?.touchStart(e.touches); },
  move(e: TouchEvent) { this.viewer?.touchMove(e.touches); },
  end(e: TouchEvent) { this.viewer?.touchEnd(e.touches); },
  cancel() { this.viewer?.touchCancel(); },
  play() {
    if (!this.viewer) return;
    const playing = !this.data.playing;
    this.viewer.setPlayback(playing);
    this.setData({ playing });
  },
  toggle(e: Tap) {
    const index = Number(e.currentTarget.dataset.index);
    const layers = this.data.groups.map((g, i) => i === index ? { ...g, visible: !g.visible } : g);
    this.viewer?.setVisible(layers[index].name, layers[index].visible);
    this.setData({ groups: layers, pins: pinsFor(layers), selection: "" });
  },
  pick(e: Tap) { this.select(Number(e.currentTarget.dataset.id)); },
  select(id: number) {
    this.viewer?.setMarkers(markers(id));
    this.setData({ selection: anchors[id].name });
  },
  reset() {
    if (this.data.playing) this.play();
    this.viewer?.reset();
    this.viewer?.setMarkers(markers());
    for (const layer of groups) this.viewer?.setVisible(layer.name, true);
    this.setData({ groups, pins: pinsFor(groups), selection: "" });
  },
});
