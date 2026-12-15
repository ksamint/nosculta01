import { inflateSync } from "fflate";
import type { Chunk, Options } from "./types";

const meshVertex = `
  attribute vec3 pos;
  attribute vec4 color;
  uniform mat4 transform;
  varying lowp vec3 rgb;
  void main() {
    gl_Position = transform * vec4(pos, 1.0);
    rgb = color.rgb;
  }`;

const pointVertex = `
  attribute vec2 pos;
  attribute vec3 color;
  uniform float diameter;
  varying lowp vec3 rgb;
  void main() {
    gl_Position = vec4(pos, 0.0, 1.0);
    gl_PointSize = diameter;
    rgb = color;
  }`;

const pointFragment = `
  float radius = distance(gl_PointCoord, vec2(0.5));
  if (radius > 0.5) discard;
  gl_FragColor = vec4(mix(rgb, vec3(1.0), smoothstep(0.33, 0.43, radius)), 1.0);`;

interface Mesh {
  vertices: WebGLBuffer;
  indices: WebGLBuffer;
}

export function createRenderer({ canvas, scene, decodeBase64 }: Options) {
  const gl = canvas.getContext("webgl") as WebGLRenderingContext | null;
  if (!gl) throw Error("WebGL unavailable");
  const cache = new Map<Chunk, Mesh>();
  const buffers: WebGLBuffer[] = [];
  const programs: WebGLProgram[] = [];

  const dispose = () => {
    cache.clear();
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    for (const program of programs) gl.deleteProgram(program);
    buffers.length = programs.length = 0;
  };

  const buffer = () => {
    const handle = gl.createBuffer();
    if (!handle) throw Error("Cannot allocate WebGL buffer");
    buffers.push(handle);
    return handle;
  };

  const program = (vertex: string, fragment: string) => {
    const handle = gl.createProgram();
    if (!handle) throw Error("Cannot allocate WebGL program");
    programs.push(handle);
    const attach = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw Error("Cannot allocate WebGL shader");
      try {
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error("Shader compilation failed");
        gl.attachShader(handle, shader);
      } finally {
        gl.deleteShader(shader);
      }
    };
    attach(gl.VERTEX_SHADER, vertex);
    attach(gl.FRAGMENT_SHADER, `precision mediump float; varying lowp vec3 rgb; void main() { ${fragment} }`);
    gl.bindAttribLocation(handle, 0, "pos");
    gl.bindAttribLocation(handle, 1, "color");
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw Error("Shader link failed");
    return handle;
  };

  const mesh = (chunk: Chunk): Mesh => {
    const cached = cache.get(chunk);
    if (cached) return cached;
    const vertices = inflateSync(new Uint8Array(decodeBase64(chunk.vertices)));
    const indices = inflateSync(new Uint8Array(decodeBase64(chunk.indices)));
    const count = vertices.length / 10;
    if (!Number.isInteger(count) || count < 1 || count > 65536 ||
        !Number.isInteger(chunk.triangles) || chunk.triangles < 1 ||
        indices.length !== chunk.triangles * 6) throw Error("Invalid mesh dimensions");
    const view = new DataView(indices.buffer, indices.byteOffset, indices.byteLength);
    for (let i = 0; i < indices.length; i += 2) {
      if (view.getUint16(i, true) >= count) throw Error("Invalid vertex index");
    }
    const entry = { vertices: buffer(), indices: buffer() };
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.vertices);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, entry.indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    if (gl.getError() !== gl.NO_ERROR) throw Error("WebGL mesh upload failed");
    cache.set(chunk, entry);
    return entry;
  };

  try {
    const surface = program(meshVertex, "gl_FragColor = vec4(rgb, 1.0);");
    const dots = program(pointVertex, pointFragment);
    const transform = gl.getUniformLocation(surface, "transform");
    const diameter = gl.getUniformLocation(dots, "diameter");
    const stream = buffer();
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.clearColor(0.955, 0.962, 0.97, 1);

    const draw = (matrix: Float32Array, hidden: Set<string>, low: boolean, points: Float32Array, dpr: number) => {
      if (gl.isContextLost?.()) throw Error("WebGL context lost");
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(surface);
      gl.uniformMatrix4fv(transform, false, matrix);
      for (const group of scene.groups) {
        if (hidden.has(group.name)) continue;
        for (const chunk of low ? group.low : group.medium) {
          const item = mesh(chunk);
          gl.bindBuffer(gl.ARRAY_BUFFER, item.vertices);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.indices);
          gl.vertexAttribPointer(0, 3, gl.SHORT, false, 10, 0);
          gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 10, 6);
          gl.drawElements(gl.TRIANGLES, chunk.triangles * 3, gl.UNSIGNED_SHORT, 0);
        }
      }
      if (!points.length) return;
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(dots);
      gl.uniform1f(diameter, 16 * dpr);
      gl.bindBuffer(gl.ARRAY_BUFFER, stream);
      gl.bufferData(gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 20, 8);
      gl.drawArrays(gl.POINTS, 0, points.length / 5);
    };
    return { draw, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
