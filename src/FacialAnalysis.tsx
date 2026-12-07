import { useEffect, useRef, useState } from "react";

/*
  Purely presentational "AI facial analysis" overlay. It shows the live front
  camera (if allowed) or a fake scan animation, runs a scanning / progress
  sequence, and announces completion. It computes NOTHING and influences the
  trick in no way — it is theatre. The camera stream is display-only, never
  recorded or transmitted, and is released as soon as the overlay closes.

  Optional "funhouse" mode warps the live feed with a WebGL shader (a random
  distortion each time) for laughs. It's cosmetic only; if WebGL is unavailable
  it silently falls back to the plain mirrored video.
*/

const STATUS = [
  "Detecting face…",
  "Mapping facial landmarks…",
  "Analyzing micro-expressions…",
  "Cross-referencing behavioral tells…",
  "Correlating with hole-card priors…",
];

// 0 bulge, 1 pinch, 2 swirl, 3 wave, 4 stretch (global warps),
// 5 bug-eyes, 6 fish-mouth, 7 wide-grin (feature warps — assume a centred face).
const FUNHOUSE_EFFECTS = 8;

// Remember the last effect across scans (module scope survives the overlay
// unmounting between phases) so consecutive scans never repeat the same warp —
// each phase of a routine gets a different one.
let lastFunhouseEffect = -1;
function pickFunhouseEffect(): number {
  const n = FUNHOUSE_EFFECTS;
  if (lastFunhouseEffect < 0 || n <= 1) {
    lastFunhouseEffect = Math.floor(Math.random() * n);
  } else {
    let e = Math.floor(Math.random() * (n - 1)); // uniform over the n-1 others
    if (e >= lastFunhouseEffect) e += 1;
    lastFunhouseEffect = e;
  }
  return lastFunhouseEffect;
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }
`;

// Distortion is applied in centred coords; uCover emulates object-fit: cover.
// Feature anchors (centred UV, +y up) assume the face is framed in the reticle.
const FRAG_SRC = `
precision mediump float;
uniform sampler2D uTex;
uniform float uTime;
uniform int uEffect;
uniform vec2 uCover;
uniform float uAspect;                 // canvas height / width, for round feature lenses
varying vec2 vUv;

const vec2 EYE_L = vec2(-0.13, 0.10);
const vec2 EYE_R = vec2( 0.13, 0.10);
const vec2 MOUTH = vec2( 0.0, -0.16);

// Local lens around anchor a: strength>0 magnifies (bulge), <0 shrinks.
vec2 lens(vec2 c, vec2 a, float radius, float strength) {
  vec2 d = c - a;
  float dist = length(vec2(d.x, d.y * uAspect));
  if (dist < radius) {
    float f = mix(1.0 - strength, 1.0, smoothstep(0.0, 1.0, dist / radius));
    c = a + d * f;
  }
  return c;
}

void main() {
  vec2 uv = vec2(1.0 - vUv.x, vUv.y);   // mirror (selfie view)
  vec2 c = uv - 0.5;
  float r = length(c);
  if (uEffect == 0) {                    // BULGE — fat face / big nose
    float f = mix(0.42, 1.0, smoothstep(0.0, 0.55, r)) - 0.06 * sin(uTime * 1.6);
    c *= f;
  } else if (uEffect == 1) {             // PINCH — tiny pinhead
    float f = mix(1.9, 1.0, smoothstep(0.0, 0.55, r)) + 0.12 * sin(uTime * 1.4);
    c *= f;
  } else if (uEffect == 2) {             // SWIRL
    float ang = atan(c.y, c.x) + (0.55 - r) * (2.4 + 0.5 * sin(uTime));
    c = vec2(cos(ang), sin(ang)) * r;
  } else if (uEffect == 3) {             // WAVE — wobbly mirror
    c.x += 0.05 * sin(uv.y * 16.0 + uTime * 3.0);
    c.y += 0.05 * sin(uv.x * 16.0 + uTime * 2.2);
  } else if (uEffect == 4) {             // STRETCH — breathing tall/wide
    c.x *= 1.0 + 0.45 * sin(uTime * 1.3 + 1.57);
    c.y /= 1.0 + 0.45 * sin(uTime * 1.3);
  } else if (uEffect == 5) {             // BUG EYES — two pulsing googly eyes
    c = lens(c, EYE_L, 0.17, 0.60 + 0.12 * sin(uTime * 3.0));
    c = lens(c, EYE_R, 0.17, 0.60 + 0.12 * sin(uTime * 3.0 + 1.7));
  } else if (uEffect == 6) {             // FISH MOUTH — puckered pout
    c = lens(c, MOUTH, 0.22, 0.42 + 0.12 * sin(uTime * 2.4));
    vec2 d = c - MOUTH;
    float dm = length(vec2(d.x, d.y * uAspect));
    if (dm < 0.22) c.x = MOUTH.x + d.x * (1.0 + 0.55 * (1.0 - smoothstep(0.0, 0.22, dm)));
  } else {                               // WIDE GRIN — stretched-wide mouth
    vec2 d = c - MOUTH;
    float dm = length(vec2(d.x, d.y * uAspect));
    if (dm < 0.28) {
      float k = 1.0 - 0.48 * (1.0 - smoothstep(0.0, 0.28, dm));
      c.x = MOUTH.x + d.x * k;
      c.y = MOUTH.y + d.y * (1.0 - 0.12 * (1.0 - smoothstep(0.0, 0.28, dm)));
    }
  }
  vec2 suv = clamp(c * uCover + 0.5, 0.002, 0.998);
  gl_FragColor = texture2D(uTex, suv);
}
`;

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
  return sh;
}

export function FacialAnalysis(
  { liveCamera, funhouse, onClose }: { liveCamera: boolean; funhouse: boolean; onClose: () => void },
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const effectRef = useRef<number>(-1);
  if (effectRef.current < 0) effectRef.current = pickFunhouseEffect(); // once per scan, != last
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [glFailed, setGlFailed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusIdx, setStatusIdx] = useState(0);
  const done = progress >= 100;
  const usingCamera = stream !== null;

  // Acquire the front camera (and reliably release it on close).
  useEffect(() => {
    if (!liveCamera) return;
    let cancelled = false;
    let acquired: MediaStream | null = null;
    (async () => {
      try {
        const md = navigator.mediaDevices;
        if (!md || !md.getUserMedia) return; // unsupported -> fake fallback
        const s = await md.getUserMedia({ video: { facingMode: "user" }, audio: false });
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        acquired = s;
        setStream(s); // triggers the render that mounts <video>; the effect below attaches it
      } catch {
        /* permission denied / no camera -> fake fallback */
      }
    })();
    return () => {
      cancelled = true;
      if (acquired) acquired.getTracks().forEach((t) => t.stop());
    };
  }, [liveCamera]);

  // Attach the stream only once the <video> element is actually in the DOM.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return;
    v.srcObject = stream;
    v.muted = true; // iOS honors the property, not just the attribute, for autoplay
    const p = v.play();
    if (p && typeof p.catch === "function") p.catch(() => { /* autoPlay will cover it */ });
    return () => { v.srcObject = null; };
  }, [stream]);

  // Funhouse WebGL pipeline: draw the (mirrored, distorted) video onto a canvas
  // laid over the raw feed. Cosmetic only; any failure falls back to the video.
  useEffect(() => {
    if (!funhouse || !stream) return;
    const canvas = canvasRef.current, video = videoRef.current;
    if (!canvas || !video) return;
    let raf = 0;
    try {
      const gl = (canvas.getContext("webgl") || canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
      if (!gl) { setGlFailed(true); return; }
      const vs = compile(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      const prog = gl.createProgram();
      if (!vs || !fs || !prog) { setGlFailed(true); return; }
      gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { setGlFailed(true); return; }
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      const aPos = gl.getAttribLocation(prog, "aPos");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

      const uTime = gl.getUniformLocation(prog, "uTime");
      const uEffect = gl.getUniformLocation(prog, "uEffect");
      const uCover = gl.getUniformLocation(prog, "uCover");
      const uAspect = gl.getUniformLocation(prog, "uAspect");
      gl.uniform1i(uEffect, effectRef.current);

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const start = performance.now();
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (video.readyState < 2 || !video.videoWidth) return;
        const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
        const va = video.videoWidth / video.videoHeight;
        const ca = w / h;
        gl.uniform2f(uCover, va > ca ? ca / va : 1, va > ca ? 1 : va / ca);
        gl.uniform1f(uAspect, h / w);
        gl.uniform1f(uTime, (now - start) / 1000);
        try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video); } catch { return; }
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      };
      raf = requestAnimationFrame(loop);
      return () => {
        cancelAnimationFrame(raf);
        gl.deleteTexture(tex); gl.deleteBuffer(buf);
        gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      };
    } catch {
      setGlFailed(true);
      return () => cancelAnimationFrame(raf);
    }
  }, [funhouse, stream]);

  // Progress fills to 100% over ~4.5s, then holds at "complete".
  useEffect(() => {
    const id = setInterval(() => setProgress((p) => Math.min(100, p + 100 / 75)), 60);
    return () => clearInterval(id);
  }, []);

  // Cycle the status captions until analysis "completes".
  useEffect(() => {
    if (done) return;
    const id = setInterval(() => setStatusIdx((i) => (i + 1) % STATUS.length), 1050);
    return () => clearInterval(id);
  }, [done]);

  return (
    <div className="aip-facial" role="dialog" aria-modal aria-label="Facial analysis">
      {usingCamera ? (
        <>
          <video ref={videoRef} className="aip-facial-video" autoPlay playsInline muted />
          {funhouse && !glFailed && <canvas ref={canvasRef} className="aip-facial-canvas" aria-hidden />}
        </>
      ) : <div className="aip-facial-fake" aria-hidden />}

      <div className="aip-facial-overlay">
        <div className={"aip-facial-reticle" + (done ? " locked" : "")} aria-hidden>
          <span className="c tl" /><span className="c tr" /><span className="c bl" /><span className="c br" />
          {!done && <span className="aip-facial-scanline" />}
          <span className="aip-facial-dot d1" /><span className="aip-facial-dot d2" />
          <span className="aip-facial-dot d3" /><span className="aip-facial-dot d4" />
          <span className="aip-facial-dot d5" />
        </div>

        <div className="aip-facial-readout">
          <div className={"aip-facial-status" + (done ? " ok" : "")}>
            {done ? "Analysis complete" : STATUS[statusIdx]}
          </div>
          <div className="aip-facial-bar"><div className="aip-facial-bar-fill" style={{ width: `${progress}%` }} /></div>
          <div className="aip-facial-pct">{Math.round(progress)}%</div>
        </div>

        <button className={"aip-facial-done" + (done ? " ready" : "")} onClick={onClose}>
          {done ? "Done" : "Cancel"}
        </button>
      </div>
    </div>
  );
}
