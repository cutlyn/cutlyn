export const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }`;

const COMMON = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
float hash(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float hash1(float x){ return fract(sin(x*127.1)*43758.5453); }
vec2 mirrorUV(vec2 q){ return 1.0 - abs(1.0 - mod(q, 2.0)); }
float inside(vec2 uv){ vec2 s = step(vec2(0.0), uv) * step(uv, vec2(1.0)); return s.x*s.y; }
`;

// Draws a source (video/image/text) into the frame: fit/fill + transform via inverse matrix, motion blur by
// sampling between the previous-frame matrix and the current one, plus RGB split, glitch slices, VHS jitter, mirror.
export const LAYER = COMMON + `
uniform sampler2D uTex; uniform vec2 uOut; uniform mat3 uM0; uniform mat3 uM1; uniform int uSamples;
uniform float uRgb; uniform vec2 uRgbDir; uniform float uRgbRadial; uniform float uGlitch; uniform float uTime; uniform float uVhs; uniform int uMirror; uniform float uDark;
// smooth (anti-aliased) picture edges: how much of this pixel the picture covers, from the uv size of one pixel
vec2 gFw = vec2(1e-6);
// green screen: pixels whose colour (ignoring brightness) is close to the key colour turn transparent
uniform int uKeyOn; uniform vec3 uKey; uniform vec3 uKeyP; // uKeyP: similarity, edge softness, spill removal
vec2 cbcr(vec3 c){ return vec2(-0.168736*c.r - 0.331264*c.g + 0.5*c.b, 0.5*c.r - 0.418688*c.g - 0.081312*c.b); }
vec4 chroma(vec4 c){
  if (uKeyOn == 0 || c.a <= 0.0) return c;
  vec3 rgb = c.rgb / c.a;
  float base = distance(cbcr(rgb), cbcr(uKey)) - uKeyP.x;
  float mask = pow(clamp(base / max(uKeyP.y, 1e-3), 0.0, 1.0), 1.5);
  float spill = pow(clamp(base / max(uKeyP.z, 1e-3), 0.0, 1.0), 1.5);
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3(luma), rgb, spill);
  float a = c.a * mask;
  return vec4(rgb * a, a);
}
vec4 fetch(vec2 uv){ vec2 e = clamp(min(uv, 1.0 - uv) / gFw + 0.5, 0.0, 1.0); return chroma(texture(uTex, uv)) * (e.x * e.y); }
// a smooth colour fringe: 7 samples along the split, each weighted toward red / green / blue like a prism
vec4 spectral(vec2 uv, vec2 d){
  vec3 acc = vec3(0.0), wsum = vec3(0.0); float a = 0.0;
  for (int k = -3; k <= 3; k++) {
    float t = float(k) / 3.0;
    vec3 w = vec3(clamp(-t * 1.5 + 0.2, 0.0, 1.0) + 0.0, 1.0 - abs(t), clamp(t * 1.5 + 0.2, 0.0, 1.0));
    w = max(w, vec3(0.0)); w.g = max(w.g, 0.0);
    vec4 c = fetch(uv + d * t);
    acc += c.rgb * w; wsum += w; a = max(a, c.a);
  }
  return vec4(acc / max(wsum, vec3(1e-4)), a);
}
void main(){
  vec2 uv0 = vUv;
  if (uMirror == 1) uv0.x = 0.5 - abs(uv0.x - 0.5);
  else if (uMirror == 2) uv0.y = 0.5 - abs(uv0.y - 0.5);
  else if (uMirror == 3) uv0 = 0.5 - abs(uv0 - 0.5);
  vec2 p = (uv0 - 0.5) * uOut;
  float rgb = uRgb;
  float gShift = 0.0;
  if (uGlitch > 0.0) {
    float tt = floor(uTime * 18.0);
    // blocks of random sizes jump sideways (not whole rows), with their own colour split
    vec2 cells = vec2(mix(3.0, 9.0, hash1(tt + 1.3)), mix(10.0, 34.0, hash1(tt)));
    vec2 cell = floor(uv0 * cells);
    float h = hash(cell + tt);
    float rowH = hash(vec2(cell.y, tt * 1.7));
    if (rowH < uGlitch * 0.6 && h < 0.35 + uGlitch * 0.5) {
      gShift = (hash(cell * 1.7 + tt + 3.0) - 0.5) * uGlitch * 0.28 * uOut.x;
      p.x += gShift; rgb += uGlitch * 18.0 * (0.4 + hash(cell + 9.0));
    }
    float fine = floor(uv0.y * uOut.y / 3.0);                       // thin scan tears
    if (hash(vec2(fine, tt + 11.0)) < uGlitch * 0.08) p.x += (hash(vec2(fine, tt + 13.0)) - 0.5) * uGlitch * 0.06 * uOut.x;
  }
  if (uVhs > 0.0) p.x += (hash(vec2(floor(uv0.y*uOut.y*0.5), floor(uTime*30.0))) - 0.5) * uVhs * 5.0 + sin(uv0.y*14.0 + uTime*3.0) * uVhs * 2.0;
  { vec3 hc = uM1 * vec3(p, 1.0); gFw = max(fwidth(hc.xy / max(hc.z, 1e-6)), vec2(1e-6)); }
  vec4 acc = vec4(0.0);
  int n = max(uSamples, 1);
  for (int i = 0; i < 24; i++) {
    if (i >= n) break;
    float f = n == 1 ? 1.0 : float(i) / float(n - 1);
    mat3 M = uM0 * (1.0 - f) + uM1 * f;
    // w is 1 for 2D layers; 3D layers seen in perspective divide by it, and w <= 0 is behind the camera
    vec3 h = M * vec3(p, 1.0);
    if (h.z <= 1e-6) continue;
    vec2 uv = h.xy / h.z;
    vec4 c;
    vec2 dir = uRgbDir * rgb;
    if (uRgbRadial > 0.0) dir += (uv0 - 0.5) * uOut * uRgbRadial * 0.06;   // lens fringing: grows toward the edges
    if (dot(dir, dir) > 0.04) { vec3 h2 = M * vec3(p + dir, 1.0); c = spectral(uv, h2.xy / max(h2.z, 1e-6) - uv); }
    else c = fetch(uv);
    acc += c;
  }
  o = acc / float(n);
  o.rgb *= 1.0 - uDark;   // 3D cards turned away from the light (the camera) get darker
}`;

// Color grade + finishing (premultiplied in/out).
export const GRADE = COMMON + `
uniform sampler2D uTex; uniform vec2 uOut; uniform float uTime;
uniform float uExposure, uContrast, uSaturation, uTemp, uTint, uFade, uVignette, uGrain, uMono, uSharpen, uLetterbox, uLines;
uniform vec3 uMonoTint, uLift, uGain;
uniform sampler2D uCurves; uniform int uUseCurves;
uniform float uHsl[24]; uniform int uUseHsl;
uniform highp sampler3D uLut; uniform float uLutAmt; uniform float uLutSize;
vec3 rgb2hsv(vec3 c){ vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y); float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x); }
vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
const float HUES[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 225.0, 275.0, 320.0);
vec3 applyHsl(vec3 c){
  vec3 h = rgb2hsv(clamp(c, 0.0, 1.0)); float deg = h.x * 360.0;
  float dh = 0.0, ds = 0.0, dl = 0.0, wsum = 0.0;
  for (int i = 0; i < 8; i++) {
    float prev = HUES[(i + 7) % 8], next = HUES[(i + 1) % 8], ctr = HUES[i];
    float d = deg - ctr; d = d - 360.0 * floor((d + 180.0) / 360.0);
    float span = d < 0.0 ? mod(ctr - prev + 360.0, 360.0) : mod(next - ctr + 360.0, 360.0);
    float w = clamp(1.0 - abs(d) / max(span, 1.0), 0.0, 1.0); w = w * w * (3.0 - 2.0 * w);
    dh += uHsl[i*3] * w; ds += uHsl[i*3+1] * w; dl += uHsl[i*3+2] * w; wsum += w;
  }
  float chroma = smoothstep(0.02, 0.2, h.y); // greys stay grey
  h.x = fract(h.x + dh * 45.0 / 360.0 * chroma);
  h.y = clamp(h.y * (1.0 + ds * chroma), 0.0, 1.0);
  vec3 r = hsv2rgb(h);
  float L = dl * chroma; r = L > 0.0 ? mix(r, vec3(1.0), L * 0.5) : r * (1.0 + L * 0.6);
  return r;
}
void main(){
  vec4 s = texture(uTex, vUv);
  if (s.a < 0.001) { o = vec4(0.0); }
  else {
    vec3 c = s.rgb / s.a;
    if (uSharpen > 0.0) {
      vec2 px = 1.0 / uOut;
      vec4 b = (texture(uTex, vUv+vec2(px.x,0.0)) + texture(uTex, vUv-vec2(px.x,0.0)) + texture(uTex, vUv+vec2(0.0,px.y)) + texture(uTex, vUv-vec2(0.0,px.y))) * 0.25;
      vec3 bb = b.a > 0.0 ? b.rgb / b.a : c;
      c += (c - bb) * uSharpen * 1.5;
    }
    c *= exp2(uExposure * 1.6);
    c.r += uTemp * 0.09; c.b -= uTemp * 0.09; c.g -= uTint * 0.07;
    c = c * uGain + uLift * (1.0 - c);
    c = (c - 0.5) * (1.0 + uContrast) + 0.5;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, 1.0 + uSaturation);
    if (uUseHsl == 1) c = applyHsl(c);
    if (uUseCurves == 1) { vec3 k = clamp(c, 0.0, 1.0) * (255.0/256.0) + 0.5/256.0;
      c = vec3(texture(uCurves, vec2(k.r, 0.5)).r, texture(uCurves, vec2(k.g, 0.5)).g, texture(uCurves, vec2(k.b, 0.5)).b); }
    if (uLutAmt > 0.0) { vec3 k = clamp(c, 0.0, 1.0) * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize; c = mix(c, texture(uLut, k).rgb, uLutAmt); }
    l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(c, vec3(l) * uMonoTint * 1.1, uMono);
    c = c * (1.0 - uFade * 0.55) + uFade * 0.13;
    vec2 q = (vUv - 0.5) * vec2(uOut.x / uOut.y, 1.0);
    float d = length(q) / length(vec2(uOut.x / uOut.y, 1.0) * 0.5);
    c *= 1.0 - uVignette * smoothstep(0.35, 1.05, d) * 0.85;
    if (uLines > 0.0) c *= 1.0 - uLines * 0.28 * (0.5 + 0.5 * sin(vUv.y * uOut.y * 1.6));
    if (uGrain > 0.0) c += (hash(vUv * uOut + fract(uTime) * 91.7) - 0.5) * uGrain * 0.22;
    c = clamp(c, 0.0, 1.0);
    o = vec4(c * s.a, s.a);
  }
  if (uLetterbox > 0.0 && (vUv.y < uLetterbox || vUv.y > 1.0 - uLetterbox)) o = vec4(0.0, 0.0, 0.0, 1.0);
}`;

export const BLUR = COMMON + `
uniform sampler2D uTex; uniform vec2 uStep; uniform float uThreshold; uniform int uBright;
void main(){
  float w[7] = float[](0.1964, 0.1748, 0.1209, 0.0656, 0.0279, 0.0093, 0.0024);
  vec4 acc = texture(uTex, vUv) * w[0];
  for (int i = 1; i < 7; i++) { acc += texture(uTex, vUv + uStep * float(i)) * w[i]; acc += texture(uTex, vUv - uStep * float(i)) * w[i]; }
  acc /= 0.9982;
  if (uBright == 1) { vec3 c = acc.rgb; float l = max(c.r, max(c.g, c.b)); acc.rgb = c * smoothstep(uThreshold, uThreshold + 0.25, l); }
  o = acc;
}`;

// mix base with blurred (soften) and add bloom
export const COMBINE = COMMON + `
uniform sampler2D uBase; uniform sampler2D uBlur; uniform sampler2D uBloom; uniform float uSoften; uniform float uBloomAmt;
void main(){
  vec4 b = texture(uBase, vUv);
  vec4 c = mix(b, texture(uBlur, vUv), uSoften);
  vec3 bl = texture(uBloom, vUv).rgb * uBloomAmt;
  // add the light, then roll off softly instead of clipping flat white
  vec3 sum = c.rgb + bl;
  c.rgb = sum / (1.0 + max(vec3(0.0), sum - 0.8) * 0.6);
  o = c;
}`;

export const COPY = COMMON + `
uniform sampler2D uTex; uniform float uOpacity;
void main(){ o = texture(uTex, vUv) * uOpacity; }`;

export const TRANSITION = COMMON + `
uniform sampler2D uA; uniform sampler2D uB; uniform float uP; uniform int uType; uniform vec4 uParams; uniform vec3 uColor; uniform vec2 uOut; uniform float uSeed;
float easeIO(float x){ return x < 0.5 ? 4.0*x*x*x : 1.0 - pow(-2.0*x + 2.0, 3.0) / 2.0; }
float easeIOd(float x){ return x < 0.5 ? 12.0*x*x : 3.0*pow(-2.0*x + 2.0, 2.0); }
vec4 A(vec2 uv){ return texture(uA, uv); }
vec4 B(vec2 uv){ return texture(uB, uv); }
vec4 Am(vec2 uv){ return texture(uA, mirrorUV(uv)); }
vec4 Bm(vec2 uv){ return texture(uB, mirrorUV(uv)); }
vec4 strip(vec2 uv, vec2 dir, float e){
  vec2 q = uv + dir * e;
  if (inside(q) > 0.5) return A(q);
  return B(q - dir);
}
// ---- 3D (17-20). Canonical frame: the move always runs toward -x (the real direction is a swap/mirror of the
// screen axes); units = frame height; the frame plane z=0 spans [-gHalf, gHalf]; pinhole camera at (0,0,gD).
bool gH; float gS; vec2 gHalf; vec2 gAsp; float gD;
vec2 toCan(vec2 q){ return gH ? vec2(gS * q.x, q.y) : vec2(gS * q.y, q.x); }
vec2 fromCan(vec2 c){ return gH ? vec2(gS * c.x, c.y) : vec2(c.y, gS * c.x); }
vec4 img(int w, vec2 c){ vec2 uv = fromCan(c) / gAsp + 0.5; return w == 0 ? A(uv) : B(uv); }
// ray vs. plane with center c, yawed by a (about +y; a > 0 turns the right edge away): (t, local x, local y, +1 front / -1 back)
vec4 hitRect(vec3 ro, vec3 rd, vec3 c, float a){
  float ca = cos(a), sa = sin(a); vec3 o = ro - c;
  vec3 lo = vec3(ca * o.x - sa * o.z, o.y, sa * o.x + ca * o.z);
  vec3 ld = vec3(ca * rd.x - sa * rd.z, rd.y, sa * rd.x + ca * rd.z);
  if (abs(ld.z) < 1e-7) return vec4(-1.0);
  float t = -lo.z / ld.z;
  return vec4(t, lo.xy + ld.xy * t, ld.z < 0.0 ? 1.0 : -1.0);
}
bool onRect(vec4 h, vec2 hs){ return h.x > 0.0 && abs(h.y) <= hs.x && abs(h.z) <= hs.y; }
float shade3(float nz){ return 1.0 - 0.62 * pow(1.0 - clamp(abs(nz), 0.0, 1.0), 0.75); }
vec4 scene3d(vec2 cp, float e){
  vec3 ro = vec3(0.0, 0.0, gD), rd = vec3(cp, -gD);
  float hx = gHalf.x; vec2 hs = gHalf; float bt = 1e9; vec4 col = vec4(0.0);
  if (uType == 17) { // cube: B is the right-hand face of a square prism turning about its vertical axis
    float th = e * 1.5707963; float push = uParams.w * hx * 0.6 * sin(3.1415927 * e);
    vec3 C = vec3(0.0, 0.0, -hx - push);
    vec4 ha = hitRect(ro, rd, C + vec3(-hx * sin(th), 0.0, hx * cos(th)), -th);
    vec4 hb = hitRect(ro, rd, C + vec3(hx * cos(th), 0.0, hx * sin(th)), 1.5707963 - th);
    if (ha.w > 0.0 && onRect(ha, hs)) { bt = ha.x; col = img(0, ha.yz) * shade3(cos(th)); }
    if (hb.w > 0.0 && onRect(hb, hs) && hb.x < bt) { col = img(1, hb.yz) * shade3(sin(th)); }
  } else if (uType == 18) { // card flip: A on the front, B on the back
    float a = -3.1415927 * e; float push = uParams.w * max(hs.x, hs.y) * 0.7 * sin(3.1415927 * e);
    vec4 h = hitRect(ro, rd, vec3(0.0, 0.0, -push), a);
    if (onRect(h, hs)) col = (h.w > 0.0 ? img(0, h.yz) : img(1, vec2(-h.y, h.z))) * shade3(cos(a));
  } else if (uType == 19) { // door(s) hinged at the frame edge swing away into the scene; B is seen through the doorway.
    // They turn until edge-on to the camera (90deg + atan(hx/D)), so nothing is left on screen at the end.
    float th = e * (1.5707963 + atan(hx / gD)); float sh = shade3(cos(th));
    vec4 hb = hitRect(ro, rd, vec3(0.0), 0.0);
    if (onRect(hb, hs)) col = img(1, hb.yz) * (0.45 + 0.55 * e);
    if (uParams.z < 1.5) {
      vec4 h = hitRect(ro, rd, vec3(-hx + hx * cos(th), 0.0, -hx * sin(th)), th);
      if (onRect(h, hs)) col = img(0, h.yz) * (h.w > 0.0 ? sh : 0.25);
    } else {
      vec2 h2 = vec2(hx * 0.5, hs.y);
      vec4 l = hitRect(ro, rd, vec3(-hx + h2.x * cos(th), 0.0, -h2.x * sin(th)), th);
      vec4 r = hitRect(ro, rd, vec3(hx - h2.x * cos(th), 0.0, -h2.x * sin(th)), -th);
      if (onRect(l, h2)) { bt = l.x; col = img(0, vec2(l.y - h2.x, l.z)) * (l.w > 0.0 ? sh : 0.25); }
      if (onRect(r, h2) && r.x < bt) { col = img(0, vec2(r.y + h2.x, r.z)) * (r.w > 0.0 ? sh : 0.25); }
    }
  } else { // 20 tilt push: A tilts back and slides off, B swings forward from behind
    float W = 2.0 * hx; float aA = -1.1 * e, aB = 0.75 * (1.0 - e);
    vec4 ha = hitRect(ro, rd, vec3(-W * 0.9 * e, 0.0, -W * 0.8 * e), aA);
    vec4 hb = hitRect(ro, rd, vec3(W * 0.7 * (1.0 - e), 0.0, -W * 1.1 * (1.0 - e)), aB);
    if (onRect(ha, hs)) { bt = ha.x; col = img(0, ha.yz) * (ha.w > 0.0 ? shade3(cos(aA)) : 0.25); }
    if (onRect(hb, hs) && hb.x < bt) { col = img(1, hb.yz) * (hb.w > 0.0 ? shade3(cos(aB)) : 0.25); }
  }
  return col;
}
// ---- shape SDFs (inscribed radius 1, so scale R >= corner distance covers the frame)
float dot2(vec2 v){ return dot(v, v); }
float sdStar5(vec2 p, float r, float rf){
  const vec2 k1 = vec2(0.809016994, -0.587785252); const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x); p -= 2.0 * max(dot(k1, p), 0.0) * k1; p -= 2.0 * max(dot(k2, p), 0.0) * k2; p.x = abs(p.x); p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0); float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
float sdHeart(vec2 p){
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot2(p - vec2(0.25, 0.75))) - 0.35355339;
  return sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
}
float sdHex(vec2 p){
  const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
  p = abs(p); p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy; p -= vec2(clamp(p.x, -k.z, k.z), 1.0);
  return length(p) * sign(p.y);
}
float shapeSD(int k, vec2 p){
  if (k == 0) return (abs(p.x) + abs(p.y) - 1.41421356) * 0.70710678;
  if (k == 1) return sdStar5(p, 2.2222, 0.45);
  if (k == 2) return sdHeart(p * 0.41 + vec2(0.0, 0.58)) / 0.41;
  return sdHex(p);
}
vec3 glowOver(vec3 c, float g){ return 1.0 - (1.0 - c) * (1.0 - clamp(uColor * g, 0.0, 1.0)); }
float edgeGlow(float x, float w){ return exp(-x * x / (w * w)) + 0.45 * exp(-x * x / (w * w * 16.0)); }
float vnoise(vec2 x){ vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
float fbm(vec2 x){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(x); x = x * 2.03 + 17.1; a *= 0.5; } return s / 0.96875; }
void main(){
  float p = clamp(uP, 0.0, 1.0);
  vec2 uv = vUv; vec2 c = vec2(0.5); vec2 asp = vec2(uOut.x / uOut.y, 1.0);
  vec4 res;
  if (uType == 1) { res = mix(A(uv), B(uv), smoothstep(0.0, 1.0, p)); }
  else if (uType == 2) { res = p < 0.5 ? A(uv) * (1.0 - smoothstep(0.0, 0.5, p)) : B(uv) * smoothstep(0.5, 1.0, p); res.a = 1.0; }
  else if (uType == 3) { float w = pow(1.0 - abs(2.0*p - 1.0), 0.7); vec4 base = p < 0.5 ? A(uv) : B(uv); res = vec4(mix(base.rgb, uColor, w), 1.0); }
  else if (uType == 4 || uType == 10) {
    vec2 dir = normalize(uParams.xy + 1e-6);
    float e = easeIO(p);
    vec4 acc = vec4(0.0);
    float L = uType == 4 ? uParams.z * easeIOd(p) * 0.06 : 0.0;
    for (int i = 0; i < 20; i++) { float f = float(i) / 19.0 - 0.5; acc += strip(uv, dir, e + f * L); }
    res = acc / 20.0;
  }
  else if (uType == 5) {
    float k = uParams.x;
    vec4 acc = vec4(0.0);
    if (p < 0.5) { float x = p * 2.0; float s = 1.0 + k * x * x * 1.6; float bl = k * x * x * 0.35;
      for (int i = 0; i < 16; i++) { float f = float(i) / 15.0; acc += Am(c + (uv - c) / (s * (1.0 + bl * f))); } }
    else { float x = 1.0 - (p - 0.5) * 2.0; float s = 1.0 + k * x * x * 1.2; float bl = k * x * x * 0.35;
      for (int i = 0; i < 16; i++) { float f = float(i) / 15.0; acc += Bm(c + (uv - c) / (s * (1.0 + bl * f))); } }
    res = acc / 16.0;
  }
  else if (uType == 6) {
    float k = uParams.x; vec4 acc = vec4(0.0);
    if (p < 0.5) { float x = p * 2.0; float s = 1.0 - 0.55 * k * x * x; float bl = 0.25 * k * x;
      for (int i = 0; i < 16; i++) { float f = float(i) / 15.0; acc += Am(c + (uv - c) / (s * (1.0 - bl * f * 0.5))); } }
    else { float x = 1.0 - (p - 0.5) * 2.0; float s = 1.0 + 0.6 * k * x * x; float bl = 0.25 * k * x;
      for (int i = 0; i < 16; i++) { float f = float(i) / 15.0; acc += Bm(c + (uv - c) / (s * (1.0 + bl * f))); } }
    res = acc / 16.0;
  }
  else if (uType == 7) {
    float ang = uParams.x * 6.2831853 * easeIO(p); float dang = uParams.x * 6.2831853 * easeIOd(p) * 0.03;
    float s = 1.0 + 0.6 * sin(3.14159 * p);
    vec4 acc = vec4(0.0);
    for (int i = 0; i < 16; i++) {
      float a = ang + (float(i) / 15.0 - 0.5) * dang;
      vec2 d = (uv - c) * asp; d = mat2(cos(a), -sin(a), sin(a), cos(a)) * d / s; vec2 q = c + d / asp;
      acc += p < 0.5 ? Am(q) : Bm(q);
    }
    res = acc / 16.0;
  }
  else if (uType == 8) {
    float k = uParams.x; float tt = floor(p * 14.0);
    float rows = mix(10.0, 34.0, hash1(tt + uSeed)); float row = floor(uv.y * rows);
    float off = (hash(vec2(row, tt + uSeed)) - 0.5) * k * 0.3 * sin(3.14159 * p);
    vec2 q = vec2(uv.x + off, uv.y);
    bool useB = hash(vec2(row * 3.1, uSeed)) < (p * 2.0 - 0.4);
    float split = k * 0.02 * sin(3.14159 * p);
    vec4 cA = vec4(Am(q + vec2(split, 0.0)).r, Am(q).g, Am(q - vec2(split, 0.0)).b, 1.0);
    vec4 cB = vec4(Bm(q + vec2(split, 0.0)).r, Bm(q).g, Bm(q - vec2(split, 0.0)).b, 1.0);
    res = useB ? cB : cA;
  }
  else if (uType == 9) {
    float b = sin(3.14159 * p) * 0.035 * uParams.x; vec4 a = vec4(0.0), bb = vec4(0.0);
    for (int i = 0; i < 12; i++) { float an = float(i) * 2.39996; float r = sqrt(float(i) / 12.0) * b; vec2 o2 = vec2(cos(an), sin(an)) * r / asp;
      a += A(uv + o2); bb += B(uv + o2); }
    res = mix(a / 12.0, bb / 12.0, smoothstep(0.25, 0.75, p));
  }
  else if (uType == 11) {
    vec2 dir = normalize(uParams.xy + 1e-6); float s = max(uParams.z, 0.001);
    float edge = dot(uv - 0.5, dir) / (abs(dir.x) + abs(dir.y)) + 0.5;
    float m = smoothstep(p * (1.0 + s) - s, p * (1.0 + s), 1.0 - edge);
    res = mix(A(uv), B(uv), 1.0 - m);
  }
  else if (uType == 12) {
    float d = length((uv - 0.5) * asp); float r = easeIO(p) * length(asp * 0.5) * 1.05; float s = max(uParams.x, 0.001);
    res = mix(A(uv), B(uv), 1.0 - smoothstep(r - s, r, d));
  }
  else if (uType == 13) {
    vec4 base = mix(A(uv), B(uv), smoothstep(0.35, 0.65, p));
    vec2 ctr = vec2(mix(-0.2, 1.2, p), 0.65 + 0.15 * sin(p * 6.0));
    float g = exp(-pow(length((uv - ctr) * asp) / 0.55, 2.0)) * sin(3.14159 * p) * uParams.x;
    vec3 leak = vec3(1.0, 0.55, 0.22) * g * 1.4 + vec3(1.0, 0.9, 0.7) * pow(g, 3.0);
    res = vec4(1.0 - (1.0 - base.rgb) * (1.0 - clamp(leak, 0.0, 1.0)), 1.0);
  }
  else if (uType == 14) {
    float k = uParams.x;
    if (p < 0.5) { float z = 1.0 + 0.08 * k * p * 2.0; res = Am(c + (uv - c) / z); }
    else { float x = (p - 0.5) * 2.0; float amp = pow(1.0 - x, 2.0) * 0.035 * k;
      vec2 off = amp * vec2(sin(x * 38.0 + uSeed * 7.0), cos(x * 51.0 + uSeed * 3.0));
      float z = 1.0 + 0.12 * k * pow(1.0 - x, 2.0); vec2 q = c + (uv - c) / z + off; float sp = amp * 0.6;
      res = vec4(Bm(q + vec2(sp, 0.0)).r, Bm(q).g, Bm(q - vec2(sp, 0.0)).b, 1.0); }
  }
  else if (uType == 15) {
    vec2 dir = normalize(uParams.xy + 1e-6); vec4 acc = vec4(0.0);
    float x = p < 0.5 ? p * 2.0 : 1.0 - (p - 0.5) * 2.0; float st = 1.0 + 4.0 * x * x;
    for (int i = 0; i < 12; i++) { float f = float(i) / 11.0; float s2 = st * (1.0 + 0.15 * x * f);
      vec2 d = uv - c; vec2 along = dir * dot(d, dir); vec2 q = c + (d - along) * (1.0 + 0.3 * x) + along / s2;
      acc += p < 0.5 ? Am(q) : Bm(q); }
    res = acc / 12.0;
  }
  else if (uType == 16) {
    float px = mix(1.0, 70.0, sin(3.14159 * p)); vec2 cell = px / uOut; vec2 q = (floor(uv / cell) + 0.5) * cell;
    res = p < 0.5 ? A(q) : B(q);
  }
  else if (uType >= 17 && uType <= 20) {
    // 3D: per-pixel ray/plane, 16 samples spread over sub-pixel offsets (edge AA) and shutter time (motion blur)
    vec2 dir = uParams.xy; gH = abs(dir.x) >= abs(dir.y); gS = (gH ? dir.x : dir.y) < 0.0 ? 1.0 : -1.0;
    gAsp = asp; gHalf = gH ? vec2(asp.x, 1.0) * 0.5 : vec2(1.0, asp.x) * 0.5; gD = 2.4 * max(gHalf.x, gHalf.y);
    float blur = uType == 19 ? uParams.w : uParams.z;
    float e0 = easeIO(p); float sh = 0.03 * blur * easeIOd(p); float jit = clamp(min(p, 1.0 - p) * 12.0, 0.0, 1.0);
    vec2 q = (uv - 0.5) * asp; vec4 acc = vec4(0.0);
    for (int i = 0; i < 16; i++) {
      float fi = float(i);
      vec2 o2 = (vec2(fract(fi * 0.618034 + 0.25), (fi + 0.5) / 16.0) - 0.5) * jit / uOut.y;
      float e = clamp(e0 + (fract(fi * 0.381966 + 0.5) - 0.5) * sh, 0.0, 1.0);
      acc += scene3d(toCan(q + o2), e);
    }
    res = acc / 16.0;
  }
  else if (uType == 21) { // shape iris: 0 diamond, 1 star, 2 heart, 3 hexagon; z = edge glow (uColor), w = spin
    float s = max(uParams.y, 1.5 / uOut.y); float e = p * p * (3.0 - 2.0 * p);
    vec2 q = (uv - 0.5) * asp; float R = max(e * (length(asp * 0.5) + s) * 1.03, 1e-4);
    float an = uParams.w * (1.0 - e) * 1.3; q = mat2(cos(an), sin(an), -sin(an), cos(an)) * q;
    float d = shapeSD(int(uParams.x + 0.5), q / R) * R;
    res = mix(A(uv), B(uv), smoothstep(0.0, s, -d));
    if (uParams.z > 0.0) {
      float g = uParams.z * edgeGlow(d + s * 0.5, 0.004 + s * 0.35) * smoothstep(0.0, 0.06, e) * (1.0 - smoothstep(0.9, 1.0, e));
      res = vec4(glowOver(res.rgb, g), max(res.a, clamp(g, 0.0, 1.0)));
    }
  }
  else if (uType == 22) { // blinds / bars: xy = direction each slat opens, z = count, w = softness (slat fraction)
    vec2 dir = normalize(uParams.xy + 1e-6); bool hz = abs(dir.y) >= abs(dir.x); float n = max(uParams.z, 1.0);
    float co = hz ? (dir.y < 0.0 ? 1.0 - uv.y : uv.y) : (dir.x < 0.0 ? 1.0 - uv.x : uv.x);
    float f = fract(co * n); float idx = floor(co * n) / max(n - 1.0, 1.0);
    float s = max(uParams.w, 1.5 * n / (hz ? uOut.y : uOut.x));
    float pb = clamp(p * 1.35 - 0.35 * idx, 0.0, 1.0); float w = easeIO(pb) * (1.0 + s);
    res = mix(A(uv), B(uv), 1.0 - smoothstep(w - s, w, f));
  }
  else if (uType == 23) { // barn door: x = 1 for a horizontal seam, y = softness, z = 1 slides the halves of A apart
    bool vt = uParams.x > 0.5; float co = vt ? uv.y : uv.x; float L = vt ? 1.0 : asp.x;
    float s = max(uParams.y, 1.5 / uOut.y) / (L * 0.5); float e = easeIO(p);
    float dist = abs(co - 0.5) * 2.0; float w = e * (1.0 + s);
    float m = 1.0 - smoothstep(w - s, w, dist);
    vec2 ua = uv;
    if (uParams.z > 0.5) { float side = sign(co - 0.5); float ca = co - side * e * 0.5; ca = side < 0.0 ? min(ca, 0.5) : max(ca, 0.5); if (vt) ua.y = ca; else ua.x = ca; }
    vec4 a = A(ua);
    if (uParams.z > 0.5) a.rgb *= 1.0 - 0.35 * e * smoothstep(0.6, 0.0, dist);
    res = mix(a, B(uv), m);
  }
  else if (uType == 24) { // clock wipe from 12 o'clock, clockwise: x = softness, y = edge glow
    vec2 q = (uv - 0.5) * asp; float e = easeIO(p); float r = length(q);
    float a = atan(q.x, q.y); float a2 = a < 0.0 ? a + 6.2831853 : a;
    float s = max(uParams.x, 1.5 / uOut.y); float hp = 0.75 / uOut.y; float sw = e * 6.2831853;
    float lead = smoothstep(0.0, s, (sw - a2) * r);
    float st = smoothstep(-hp, hp, a * r) * smoothstep(0.0, s, (sw - max(a, 0.0)) * r);
    float m = max(a >= 0.0 ? lead * smoothstep(-hp, hp, a * r) : lead, a < 0.0 ? st : 0.0);
    m = mix(m, 1.0, smoothstep(0.96, 1.0, e));
    res = mix(A(uv), B(uv), m);
    if (uParams.y > 0.0) {
      float g = uParams.y * edgeGlow((sw - a2) * r - s * 0.5, 0.004 + s * 0.35) * smoothstep(0.0, 0.05, e) * (1.0 - smoothstep(0.9, 1.0, e));
      res = vec4(glowOver(res.rgb, g), max(res.a, clamp(g, 0.0, 1.0)));
    }
  }
  else if (uType == 25) { // dissolve: x = 1 luma-driven (brights go first) else noise, y = softness, z = burn glow, w = noise scale
    float s = max(uParams.y, 0.004); float n;
    if (uParams.x > 0.5) { vec4 a = A(uv); float l = a.a > 0.0 ? dot(a.rgb / a.a, vec3(0.2126, 0.7152, 0.0722)) : 0.0;
      n = clamp(mix(1.0 - l, fbm((uv - 0.5) * asp * 9.0 + uSeed), 0.12), 0.0, 1.0); }
    else n = clamp((fbm((uv - 0.5) * asp * max(uParams.w, 0.5) + uSeed * 3.1) - 0.5) * 1.7 + 0.5, 0.0, 1.0);
    float w = smoothstep(0.0, 1.0, p) * (1.0 + s);
    float m = 1.0 - smoothstep(w - s, w, n);
    res = mix(A(uv), B(uv), m);
    if (uParams.z > 0.0) {
      float g = uParams.z * edgeGlow(n - (w - s * 0.5), s * 0.4 + 0.012) * smoothstep(0.0, 0.08, p) * (1.0 - smoothstep(0.92, 1.0, p));
      res = vec4(glowOver(res.rgb, g), max(res.a, clamp(g, 0.0, 1.0)));
    }
  }
  else if (uType == 26) { // radial zoom-blur warp: streaks burst out from the center, the swap hides at the peak
    float k = uParams.x; float x = sin(3.1415927 * p); float x2 = x * x;
    float bl = k * 0.3 * x2; float wz = k * 0.3 * x2; float z = 1.0 + 0.25 * k * x2;
    vec2 d = (uv - c) * asp; d *= 1.0 + wz * (dot(d, d) - 0.35);
    float wb = smoothstep(0.4, 0.6, p); vec4 a = vec4(0.0), b = vec4(0.0);
    for (int i = 0; i < 24; i++) { float f = float(i) / 23.0; vec2 q = c + d / (z * (1.0 + bl * f)) / asp;
      if (wb < 1.0) a += Am(q); if (wb > 0.0) b += Bm(q); }
    res = mix(a, b, wb) / 24.0; res.rgb = min(res.rgb * (1.0 + 0.35 * k * x2 * x2), vec3(res.a));
  }
  else if (uType == 27) { // directional blur warp: smear along xy (content travels that way), z = strength
    vec2 dir = normalize(uParams.xy + 1e-6); float k = uParams.z; float x = sin(3.1415927 * p); float e = easeIO(p);
    float L = k * 0.22 * pow(x, 1.5); float wb = smoothstep(0.38, 0.62, p);
    vec2 d = (uv - c) * asp; float al = dot(d, dir); d += dir * al * (-0.2 * k * x * x);
    vec2 offA = -dir * 0.12 * k * e, offB = dir * 0.12 * k * (1.0 - e);
    vec4 a = vec4(0.0), b = vec4(0.0);
    for (int i = 0; i < 24; i++) { float f = float(i) / 23.0 - 0.5; vec2 dd = d + dir * f * L;
      if (wb < 1.0) a += Am(c + (dd + offA) / asp); if (wb > 0.0) b += Bm(c + (dd + offB) / asp); }
    res = mix(a, b, wb) / 24.0; res.rgb = min(res.rgb * (1.0 + 0.2 * k * x * x), vec3(res.a));
  }
  else if (uType == 28) { vec4 a = A(uv), b = B(uv); res = b + a * (1.0 - b.a); } // both shots at once (3D moves that turn together)
  else { res = p < 0.5 ? A(uv) : B(uv); }
  o = res;
}`;

/** Keeps a layer only where the mask is white (mask drawn on a 2D canvas). */
export const MASK = COMMON + `
uniform sampler2D uTex; uniform sampler2D uMask;
void main(){ o = texture(uTex, vUv) * texture(uMask, vUv).a; }`;

// Track matte: keep the layer where the matte track has alpha (0/1 = inverted) or brightness (2/3 = inverted).
export const MATTE = COMMON + `
uniform sampler2D uTex; uniform sampler2D uMatte; uniform int uMode;
void main(){
  vec4 m = texture(uMatte, vUv);
  float a = uMode < 2 ? m.a : clamp(dot(m.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  if (uMode == 1 || uMode == 3) a = 1.0 - a;
  o = texture(uTex, vUv) * a;
}`;

// Procedural overlays (light leaks, flares, film burn, smoke, dust, embers, bokeh, light rays, snow, sparkles).
// Drawn full-frame, premultiplied, alpha = brightness, so they work with Screen/Add and with Normal.
export const OVERLAY = COMMON + `
uniform vec2 uOut; uniform int uType; uniform float uTime, uIntensity, uScale, uSeed, uAngle;
uniform vec3 uColor, uColor2; uniform vec2 uPos;
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash(i+uSeed), hash(i+vec2(1,0)+uSeed), u.x), mix(hash(i+vec2(0,1)+uSeed), hash(i+vec2(1,1)+uSeed), u.x), u.y); }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ s += a*vnoise(p); p = p*2.03 + 17.1; a *= 0.5; } return s; }
float h1(float x){ return fract(sin(x*127.1 + uSeed*31.7)*43758.5453); }
void main(){
  float asp = uOut.x / uOut.y;
  vec2 uv = vUv; vec2 p = (uv - 0.5) * vec2(asp, 1.0);
  vec2 pos = (vec2(uPos.x, 1.0 - uPos.y) - 0.5) * vec2(asp, 1.0);
  float t = uTime; vec3 col = vec3(0.0);
  if (uType == 0) { // light leak: big soft drifting blobs from the edges
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      vec2 c = vec2(sin(t*0.23 + fi*2.1 + uSeed)*0.9*asp, cos(t*0.17 + fi*1.7 + uSeed*1.3)*0.7);
      c = normalize(c + 0.001) * (0.55 + 0.25*sin(t*0.3 + fi)) * vec2(asp, 1.0) * 0.9;
      float d = length((p - c) / (vec2(0.55, 0.75) * uScale));
      vec3 k = mix(uColor, uColor2, fi / 2.0);
      col += k * exp(-d*d*2.2) * (0.75 + 0.25*sin(t*0.9 + fi*3.0));
    }
    col *= 1.0 + 0.25*(fbm(p*2.0 + t*0.2) - 0.5);
  } else if (uType == 1) { // anamorphic lens flare at uPos
    vec2 d = p - pos; float r = length(d);
    float core = exp(-r * 14.0 / uScale) * 1.4 + exp(-r * 4.0 / uScale) * 0.35;
    float streak = exp(-abs(d.y) * 160.0 / uScale) * exp(-abs(d.x) * 1.6 / uScale) * 0.9;
    col = uColor * core + mix(uColor, uColor2, 0.6) * streak;
    vec2 axis = -pos; // ghosts along the line through the centre
    for (int i = 0; i < 5; i++) {
      float fi = float(i); float k = 0.35 + fi*0.42 - 0.2*h1(fi);
      vec2 gp = pos + axis * k * 2.0; float gr = (0.03 + 0.05*h1(fi+9.0)) * uScale;
      float g = smoothstep(gr, gr*0.6, length(p - gp)) * 0.18 + exp(-abs(length(p - gp) - gr) * 120.0) * 0.12;
      col += mix(uColor2, uColor, h1(fi+3.0)) * g;
    }
    col *= 0.92 + 0.08*sin(t*13.0)*sin(t*7.3);
  } else if (uType == 2) { // film burn: hot blotches eating in from an edge
    float n = fbm(p*1.6/uScale + vec2(t*0.35, -t*0.25));
    float edge = 1.0 - (uv.x*cos(uAngle) + uv.y*sin(uAngle) + 0.2);
    float heat = smoothstep(0.45, 1.0, n + edge*0.55 + 0.25*sin(t*0.8));
    col = mix(uColor2, uColor, smoothstep(0.0, 0.6, heat)) * heat * 1.3 + vec3(1.0, 0.95, 0.85) * smoothstep(0.75, 1.0, heat);
  } else if (uType == 3) { // smoke / fog
    vec2 q = p*1.2/uScale; vec2 w = vec2(fbm(q + t*0.08), fbm(q + 5.2 - t*0.06));
    float n = fbm(q + w*1.6 + vec2(t*0.12, 0.0));
    float dens = smoothstep(0.35, 0.85, n) * (0.6 + 0.4*smoothstep(0.9, -0.2, uv.y*cos(uAngle)));
    col = mix(uColor2, uColor, n) * dens;
  } else if (uType == 4) { // dust, hairs and scratches (film)
    float fr = floor(t*24.0);
    vec2 g = uv * uOut / (6.0*uScale); vec2 cell = floor(g);
    float r = hash(cell + fr*1.37);
    vec2 sp = vec2(hash(cell + fr + 3.1), hash(cell + fr + 7.7));
    float speck = r > 0.992 ? smoothstep(0.32, 0.0, length(fract(g) - sp)) : 0.0;
    float sx = h1(fr*0.37), scratch = h1(fr*1.9) > 0.6 ? smoothstep(0.0012, 0.0, abs(uv.x - sx)) * (0.4 + 0.6*vnoise(vec2(uv.y*30.0, fr))) : 0.0;
    col = uColor * (speck + scratch*0.7);
  } else if (uType == 5 || uType == 8 || uType == 9) { // embers (rise) / snow (fall) / sparkles (twinkle)
    for (int i = 0; i < 70; i++) {
      float fi = float(i); float rx = h1(fi), ry = h1(fi + 11.3), sp = 0.3 + 0.7*h1(fi + 4.7), sz = (0.4 + h1(fi + 8.1)) * uScale;
      vec2 c;
      if (uType == 5) c = vec2((rx - 0.5)*asp + sin(t*1.3*sp + fi)*0.05, fract(ry + t*0.12*sp) * 1.3 - 0.65);
      else if (uType == 8) c = vec2(((rx - 0.5) + sin(t*0.7*sp + fi)*0.03)*asp, 0.65 - fract(ry + t*0.08*sp) * 1.3);
      else c = vec2((rx - 0.5)*asp, ry - 0.5);
      float d = length(p - c);
      float tw = uType == 9 ? pow(max(0.0, sin(t*(2.0 + 3.0*sp) + fi*7.0)), 6.0) : 1.0;
      float glow = exp(-d*d*(uType == 8 ? 26000.0 : 9000.0)/(sz*sz)) * 1.4 + exp(-d*d*600.0/(sz*sz)) * 0.25;
      if (uType == 9) { vec2 a = abs(p - c); glow += (exp(-a.y*900.0/sz) * exp(-a.x*60.0/sz) + exp(-a.x*900.0/sz) * exp(-a.y*60.0/sz)) * 0.8; }
      col += mix(uColor, uColor2, h1(fi + 2.2)) * glow * tw * (uType == 5 ? (0.6 + 0.4*sin(t*6.0*sp + fi)) : 1.0);
    }
  } else if (uType == 6) { // bokeh: soft out-of-focus discs
    for (int i = 0; i < 26; i++) {
      float fi = float(i); float sp = 0.2 + 0.8*h1(fi + 4.0);
      vec2 c = vec2((h1(fi) - 0.5)*asp + sin(t*0.15*sp + fi)*0.12, (h1(fi + 1.7) - 0.5) + cos(t*0.12*sp + fi*1.3)*0.1);
      float r = (0.03 + 0.07*h1(fi + 6.0)) * uScale; float d = length(p - c);
      float disc = smoothstep(r, r*0.85, d) * (0.55 + 0.45*smoothstep(r*0.6, r, d));
      col += mix(uColor, uColor2, h1(fi + 3.3)) * disc * 0.45;
    }
  } else if (uType == 7) { // light rays from uPos
    vec2 d = p - pos; float a = atan(d.y, d.x); float r = length(d);
    float rays = fbm(vec2(a*6.0/uScale, t*0.25)) * fbm(vec2(a*13.0/uScale + 4.0, -t*0.18));
    col = mix(uColor2, uColor, rays) * smoothstep(0.08, 0.55, rays) * 2.2 * exp(-r*1.2) + uColor * exp(-r*9.0) * 0.6;
  }
  col *= uIntensity;
  col = max(col, 0.0);
  float a = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
  o = vec4(min(col, vec3(1.0)), a);
}`;

/**
 * Packs the finished frame into I420 (Y, then U, then V planes, BT.709 limited range, top row first) for the encoder.
 * The target is (W/4) × (H·1.5) RGBA texels, each holding 4 consecutive bytes. Needs W % 8 == 0 and H % 4 == 0.
 */
export const YUV = `#version 300 es
precision highp float; precision highp int;
out vec4 o;
uniform sampler2D uTex; uniform int uW; uniform int uH;
vec3 px(int x, int iy){ return texelFetch(uTex, ivec2(x, uH - 1 - iy), 0).rgb; }
float lum(vec3 c){ return (16.0 + 219.0 * dot(c, vec3(0.2126, 0.7152, 0.0722))) / 255.0; }
void main(){
  int tx = int(gl_FragCoord.x), r = int(gl_FragCoord.y);
  vec4 res;
  if (r < uH) {
    for (int k = 0; k < 4; k++) res[k] = lum(px(tx * 4 + k, r));
  } else {
    int qh = uH / 4; bool isV = r >= uH + qh; int rr = r - uH - (isV ? qh : 0);
    int cw = uW / 2;
    for (int k = 0; k < 4; k++) {
      int b = rr * uW + tx * 4 + k; int ux = b - (b / cw) * cw, uy = b / cw;
      vec3 c = (px(2*ux, 2*uy) + px(2*ux+1, 2*uy) + px(2*ux, 2*uy+1) + px(2*ux+1, 2*uy+1)) * 0.25;
      float ch = isV ? dot(c, vec3(0.5, -0.4542, -0.0458)) : dot(c, vec3(-0.1146, -0.3854, 0.5));
      res[k] = (128.0 + 224.0 * ch) / 255.0;
    }
  }
  o = res;
}`;
