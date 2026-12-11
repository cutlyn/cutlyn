import { VERT } from "./shaders";

export class Program {
  prog: WebGLProgram; loc = new Map<string, WebGLUniformLocation | null>();
  constructor(public gl: WebGL2RenderingContext, frag: string) {
    const mk = (type: number, src: string) => {
      const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("Shader error: " + gl.getShaderInfoLog(s) + "\n" + src.split("\n").map((l, i) => i + 1 + ": " + l).join("\n"));
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VERT)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(p, 0, "aPos"); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("Link error: " + gl.getProgramInfoLog(p));
    this.prog = p;
  }
  use() { this.gl.useProgram(this.prog); return this; }
  u(name: string) { if (!this.loc.has(name)) this.loc.set(name, this.gl.getUniformLocation(this.prog, name)); return this.loc.get(name)!; }
  f(n: string, v: number) { this.gl.uniform1f(this.u(n), v); return this; }
  i(n: string, v: number) { this.gl.uniform1i(this.u(n), v); return this; }
  v2(n: string, a: number, b: number) { this.gl.uniform2f(this.u(n), a, b); return this; }
  v3(n: string, a: number[]) { this.gl.uniform3f(this.u(n), a[0], a[1], a[2]); return this; }
  v4(n: string, a: number[]) { this.gl.uniform4f(this.u(n), a[0], a[1], a[2], a[3]); return this; }
  m3(n: string, m: Float32Array | number[]) { this.gl.uniformMatrix3fv(this.u(n), false, m); return this; }
  tex(n: string, unit: number, t: WebGLTexture) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(this.u(n), unit); return this; }
}

/** Half-float render targets (smooth glows and blurs without 8-bit banding) when the GPU can render to them. */
export function canFloat(gl: WebGL2RenderingContext) {
  const g = gl as any; if (g.__cwFloat === undefined) g.__cwFloat = !!gl.getExtension("EXT_color_buffer_float"); return g.__cwFloat as boolean;
}

export class FBO {
  tex: WebGLTexture; fb: WebGLFramebuffer; w = 0; h = 0;
  constructor(public gl: WebGL2RenderingContext, w: number, h: number, public float = false) {
    this.tex = gl.createTexture()!; this.fb = gl.createFramebuffer()!; this.resize(w, h);
  }
  resize(w: number, h: number) {
    if (w === this.w && h === this.h) return;
    const gl = this.gl; this.w = w; this.h = h;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.float && canFloat(gl)) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    setParams(gl);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
  }
  bind() { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb); gl.viewport(0, 0, this.w, this.h); }
  dispose() { this.gl.deleteFramebuffer(this.fb); this.gl.deleteTexture(this.tex); }
}

export function setParams(gl: WebGL2RenderingContext) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

export function createQuad(gl: WebGL2RenderingContext) {
  const vao = gl.createVertexArray()!; gl.bindVertexArray(vao);
  const buf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return vao;
}

/** Upload any image-like source into a texture (flipped so uv (0,0) = bottom-left, premultiplied). */
export function upload(gl: WebGL2RenderingContext, tex: WebGLTexture, src: TexImageSource) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  setParams(gl);
}
