export interface Chunk {
  vertices: string;
  indices: string;
  triangles: number;
}

export interface Scene {
  version: number;
  center: readonly number[];
  scale: number;
  groups: readonly {
    name: string;
    parts: number;
    mediumParts?: number;
    lowParts?: number;
    medium: readonly Chunk[];
    low: readonly Chunk[];
  }[];
  anchors?: readonly {
    name: string;
    group: string;
    position: readonly number[];
  }[];
}

export interface Marker {
  id: string;
  position: readonly number[];
  /** Display RGB, channels from 0 to 255. */
  color: readonly number[];
  group?: string;
}

export interface Canvas {
  width: number;
  height: number;
  getContext(type: "webgl"): unknown;
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(handle: number): void;
}

export interface Touch {
  x: number;
  y: number;
}

export interface Options {
  canvas: Canvas;
  scene: Scene;
  width: number;
  height: number;
  pixelRatio?: number;
  /** Opt in to switching meshes during gestures and playback. Low detail may omit parts. */
  lowDetailOnMotion?: boolean;
  decodeBase64: (base64: string) => ArrayBuffer;
  onFallback: (reason: Error) => void;
  onSelect?: (id: string) => void;
  onTick?: (elapsedMs: number) => void;
}

export interface Viewer {
  resize(width: number, height: number, pixelRatio?: number): void;
  setPlayback(active: boolean): void;
  setVisible(group: string, visible: boolean): void;
  setMarkers(markers: readonly Marker[]): void;
  hitTest(x: number, y: number): string | undefined;
  touchStart(touches: readonly Touch[]): void;
  touchMove(touches: readonly Touch[]): void;
  touchEnd(touches: readonly Touch[]): void;
  touchCancel(): void;
  reset(): void;
  dispose(): void;
}
