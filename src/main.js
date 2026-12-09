import { Renderer, loadShaders, R2, loopState } from './renderer.js';
import { muxWebM } from './webm.js';
import { loadGLB } from './glb.js';
import { GROUPS, DEFAULTS, KIND, PRESETS } from './params.js';

const $ = (s) => document.querySelector(s);
const status = (t) => { $('#status').textContent = t; if (t) console.log('[status] ' + t); };

const params = { ...DEFAULTS };
try { Object.assign(params, JSON.parse(decodeURIComponent(location.hash.slice(1)) || '{}')); } catch { /* ignore */ }

let renderer, ctx, targets, image, canvas;
let n = 0, dirty = true, postDirty = false, sizeDirty = true, animate = false, exporting = false;
let loopPreview = false, loopT0 = 0;
let lastT = performance.now(), fpsAcc = 0, fpsN = 0, fps = 0;

async function init() {
  if (!navigator.gpu) { status('此瀏覽器不支援 WebGPU'); return; }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) { status('取得 GPU adapter 失敗'); return; }
  const device = await adapter.requestDevice({
    requiredLimits: { maxBufferSize: Math.min(adapter.limits.maxBufferSize, 1 << 30), maxTextureDimension2D: Math.min(adapter.limits.maxTextureDimension2D, 8192) },
  });
  device.addEventListener('uncapturederror', (e) => { console.error(e.error.message); status('GPU 錯誤：' + e.error.message.slice(0, 200)); });
  device.lost.then((i) => status('GPU 裝置遺失：' + i.message));
  canvas = $('#view');
  ctx = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  status('載入 shader 與宇航員模型…');
  const [src, mesh] = await Promise.all([loadShaders('./src/shaders'), loadGLB('./assets/Astronaut.glb').catch((e) => { console.warn(e); return null; })]);
  renderer = new Renderer(device, format, src, mesh);
  for (const [k, m] of Object.entries(renderer.modules)) {
    const info = await m.getCompilationInfo();
    for (const msg of info.messages) if (msg.type === 'error') { console.error(k, msg.lineNum, msg.message); status(`shader ${k} 第 ${msg.lineNum} 行：${msg.message}`); }
  }
  buildUI();
  status('');
  new ResizeObserver(() => { sizeDirty = true; }).observe($('#stage'));
  requestAnimationFrame(loop);
}

function resize() {
  const st = $('#stage');
  const dpr = devicePixelRatio || 1;
  let w = st.clientWidth, h = st.clientHeight;
  if (w / h > 16 / 9) w = h * 16 / 9; else h = w * 9 / 16;
  canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
  const s = params.renderScale * dpr;
  const W = Math.max(64, Math.round(w * s)), H = Math.max(36, Math.round(h * s));
  if (targets && targets.w === W && targets.h === H) return;
  canvas.width = W; canvas.height = H;
  targets?.destroy(); image?.destroy();
  targets = renderer.makeTargets(W, H);
  image = renderer.makeImage(W, H);
  dirty = true;
}

function loop(now) {
  requestAnimationFrame(loop);
  if (!renderer || exporting) return;
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  if (sizeDirty) { sizeDirty = false; resize(); }
  if (animate) {
    params.time += dt * params.animSpeed;
    params.waterTime += dt;
    syncInput('time'); syncInput('waterTime');
  }
  if (dirty) { n = 0; dirty = false; }
  const W = targets.w, H = targets.h;
  const moving = animate || loopPreview;
  if (n < params.maxSpp || moving) {
    const [jx, jy] = n === 0 ? [0, 0] : R2(n);
    const blend = moving ? Math.max(1 / (n + 1), 0.3) : 1 / (n + 1);
    const ls = loopPreview ? loopState(params, now / 1000 - loopT0) : {};
    renderer.frame++;
    renderer.writeUniforms(params, { W, H, tileX: 0, tileY: 0, tileW: W, tileH: H, jx, jy, blend, ...ls });
    const enc = renderer.device.createCommandEncoder();
    if (n === 0 || moving) renderer.encodeEnv(enc);
    renderer.encodeSample(enc, targets, !!params.astroOn);
    renderer.encodePrep(enc, targets, image);
    renderer.encodePost(enc, image, ctx.getCurrentTexture().createView());
    renderer.device.queue.submit([enc.finish()]);
    n++;
    postDirty = false;
  } else if (postDirty) {
    postDirty = false;
    renderer.writeUniforms(params, { W, H, tileX: 0, tileY: 0, tileW: W, tileH: H, jx: 0, jy: 0, blend: 0 });
    const enc = renderer.device.createCommandEncoder();
    renderer.encodePrep(enc, targets, image);
    renderer.encodePost(enc, image, ctx.getCurrentTexture().createView());
    renderer.device.queue.submit([enc.finish()]);
  }
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
  $('#stats').textContent = `${W}×${H} · ${Math.min(n, params.maxSpp)} spp · ${fps.toFixed(0)} fps${animate ? ' · 動畫中' : ''}${loopPreview ? ` · 循環 ${((now / 1000 - loopT0) % params.loopSec).toFixed(1)}/${params.loopSec}s` : ''}`;
}

// ------------------------------------------------------------------ UI
const inputs = {};
function syncInput(k) {
  const el = inputs[k]; if (!el) return;
  el.range.value = params[k]; el.num.value = +(+params[k]).toFixed(4);
}
function setParam(k, v) {
  params[k] = v;
  const kind = KIND[k];
  if (kind === 'post') postDirty = true;
  else if (kind === 'size') sizeDirty = true;
  else if (kind === 'scene') dirty = true;
  clearTimeout(setParam.t);
  setParam.t = setTimeout(() => history.replaceState(null, '', '#' + encodeURIComponent(JSON.stringify(diff()))), 300);
}
const diff = () => Object.fromEntries(Object.entries(params).filter(([k, v]) => DEFAULTS[k] !== v));

function buildUI() {
  const panel = $('#controls');
  for (const [title, ps] of GROUPS) {
    const det = document.createElement('details');
    det.open = ['黑洞與觀測者', '吸積盤'].includes(title);
    det.innerHTML = `<summary>${title}</summary>`;
    for (const [k, label, min, max, step] of ps) {
      const row = document.createElement('label');
      row.className = 'row';
      row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><input type="number" step="${step}">`;
      const [range, num] = row.querySelectorAll('input');
      inputs[k] = { range, num };
      range.addEventListener('input', () => { setParam(k, +range.value); num.value = range.value; });
      num.addEventListener('change', () => { setParam(k, +num.value); range.value = num.value; });
      det.appendChild(row);
      syncInput(k);
    }
    panel.appendChild(det);
  }
  const pre = $('#presets');
  for (const [name, p] of Object.entries(PRESETS)) {
    const b = document.createElement('button');
    b.textContent = name;
    b.onclick = () => { for (const [k, v] of Object.entries(p)) { setParam(k, v); syncInput(k); } postDirty = true; };
    pre.appendChild(b);
  }
  $('#animate').onchange = (e) => { animate = e.target.checked; dirty = true; };
  $('#loop').onchange = (e) => { loopPreview = e.target.checked; loopT0 = performance.now() / 1000; dirty = true; };
  $('#expVideo').onclick = () => exportVideo();
  { const q = new URLSearchParams(location.search);
    if (q.get('auto') === 'video') setTimeout(() => exportVideo(), 500);
    if (q.get('auto') === 'png') { if (q.get('spp')) $('#expSpp').value = q.get('spp'); setTimeout(() => exportPNG(+q.get('w'), +q.get('h'), q.get('tag') || ''), 500); } }
  $('#reset').onclick = () => { for (const k of Object.keys(DEFAULTS)) { params[k] = DEFAULTS[k]; syncInput(k); } sizeDirty = true; dirty = true; history.replaceState(null, '', '#'); };
  $('#copy').onclick = () => navigator.clipboard.writeText(JSON.stringify(params, null, 1)).then(() => status('參數已複製'));
  $('#hide').onclick = () => document.body.classList.toggle('clean');
  $('#exp4k').onclick = () => exportPNG(3840, 2160);
  $('#exp8k').onclick = () => exportPNG(7680, 4320);
  window.addEventListener('keydown', (e) => { if (e.key === 'h' && e.target.tagName !== 'INPUT') document.body.classList.toggle('clean'); });
}

// ------------------------------------------------------------------ export

// Save to the project's renders/ folder when served by serve.py; always also trigger a browser download.
async function saveOutput(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  try { const r = await fetch(`./renders/${name}`, { method: 'PUT', body: blob }); return r.ok; } catch { return false; }
}

// ------------------------------------------------------------------ seamless loop video
async function exportVideo() {
  if (exporting) return;
  if (!('VideoEncoder' in window)) { status('此瀏覽器不支援 WebCodecs VideoEncoder'); return; }
  const H = Math.round(params.videoRes / 2) * 2, W = params.videoW ? Math.round(params.videoW / 2) * 2 : Math.round(H * 16 / 9 / 2) * 2;
  const fps = params.videoFps, spp = Math.max(1, params.videoSpp | 0);
  const frames = Math.round(params.loopSec * fps);
  const r = renderer, d = r.device;
  let config = null;
  for (const codec of [H > 1440 ? 'vp09.00.51.08' : 'vp09.00.41.08', 'vp8']) {
    const c = { codec, width: W, height: H, bitrate: Math.round(W * H * fps * 0.3), framerate: fps, latencyMode: 'quality' };
    if ((await VideoEncoder.isConfigSupported(c)).supported) { config = c; break; }
  }
  if (!config) { status('找不到可用的影片編碼器'); return; }
  exporting = true;
  const oc = new OffscreenCanvas(W, H);
  const octx = oc.getContext('webgpu');
  octx.configure({ device: d, format: r.canvasFormat, alphaMode: 'opaque' });
  const t = r.makeTargets(W, H);
  const im = r.makeImage(W, H);
  const chunks = [];
  let encErr = null;
  const encoder = new VideoEncoder({
    output: (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); chunks.push({ data: b, timestampUs: chunk.timestamp, key: chunk.type === 'key' }); },
    error: (e) => { encErr = e; },
  });
  encoder.configure(config);
  const t0 = performance.now();
  try {
    for (let f = 0; f < frames; f++) {
      const tl = f / fps;
      for (let s = 0; s < spp; s++) {
        // stratified shutter samples -> physically plausible motion blur
        const ts = tl + ((s + 0.5) / spp - 0.5) * params.shutter / fps;
        const [jx, jy] = s === 0 ? [0, 0] : R2(s);
        r.frame++;
        r.writeUniforms(params, { W, H, tileX: 0, tileY: 0, tileW: W, tileH: H, jx, jy, blend: 1 / (s + 1), ...loopState(params, ts) });
        const e = d.createCommandEncoder();
        if (s === 0) r.encodeEnv(e);
        r.encodeSample(e, t, !!params.astroOn);
        d.queue.submit([e.finish()]);
        if (s % 4 === 3) await d.queue.onSubmittedWorkDone();
      }
      r.writeUniforms(params, { W, H, tileX: 0, tileY: 0, tileW: W, tileH: H, jx: 0, jy: 0, blend: 1, ...loopState(params, tl) });
      const e = d.createCommandEncoder();
      r.encodePrep(e, t, im);
      r.encodePost(e, im, octx.getCurrentTexture().createView());
      d.queue.submit([e.finish()]);
      await d.queue.onSubmittedWorkDone();
      const vf = new VideoFrame(oc, { timestamp: Math.round(f * 1e6 / fps), duration: Math.round(1e6 / fps) });
      encoder.encode(vf, { keyFrame: f % (fps * 2) === 0 });
      vf.close();
      while (encoder.encodeQueueSize > 4) await new Promise((res) => setTimeout(res, 5));
      if (encErr) throw encErr;
      const el = (performance.now() - t0) / 1000, done = (f + 1) / frames;
      status(`影片 ${W}×${H} ${fps}fps：第 ${f + 1}/${frames} 格（預估剩餘 ${(el / done - el).toFixed(0)} 秒）`);
    }
    await encoder.flush();
    const blob = muxWebM({ width: W, height: H, codec: config.codec.startsWith('vp8') ? 'V_VP8' : 'V_VP9', fps, chunks });
    const saved = await saveOutput(blob, `gargantua_loop_${W}x${H}_${params.loopSec}s_${spp}spp_seed${params.seed}.webm`);
    status(`${saved ? '已存到 renders/ · ' : ''}完成：${frames} 格 ${W}×${H}，${(blob.size / 1e6).toFixed(1)} MB，${((performance.now() - t0) / 1000).toFixed(0)} 秒`);
  } catch (e) {
    console.error(e); status('影片輸出失敗：' + (e.message || e));
  } finally {
    encoder.state !== 'closed' && encoder.close();
    t.destroy(); im.destroy();
    exporting = false; dirty = true;
  }
}

async function exportPNG(W, H, tag = '') {
  if (exporting) return;
  exporting = true;
  const spp = Math.max(1, +$('#expSpp').value | 0);
  const r = renderer, d = r.device;
  const TS = 1024;
  const t = r.makeTargets(TS, TS);
  const im = r.makeImage(W, H, true);
  const nx = Math.ceil(W / TS), ny = Math.ceil(H / TS);
  const t0 = performance.now();
  try {
    let e0 = d.createCommandEncoder(); r.frame++;
    r.writeUniforms(params, { W, H, tileX: 0, tileY: 0, tileW: TS, tileH: TS, jx: 0, jy: 0, blend: 1 });
    r.encodeEnv(e0); d.queue.submit([e0.finish()]);
    for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
      const ox = tx * TS, oy = ty * TS;
      for (let s = 0; s < spp; s++) {
        const [jx, jy] = s === 0 ? [0, 0] : R2(s);
        r.frame++;
        r.writeUniforms(params, { W, H, tileX: ox, tileY: oy, tileW: TS, tileH: TS, jx, jy, blend: 1 / (s + 1) });
        const enc = d.createCommandEncoder();
        r.encodeSample(enc, t, !!params.astroOn);
        d.queue.submit([enc.finish()]);
        if (s % 4 === 3) {
          await d.queue.onSubmittedWorkDone();
          const done = ((ty * nx + tx) * spp + s + 1) / (nx * ny * spp);
          const el = (performance.now() - t0) / 1000;
          status(`輸出 ${W}×${H}：${(done * 100).toFixed(1)}%（tile ${ty * nx + tx + 1}/${nx * ny}，預估剩餘 ${(el / done - el).toFixed(0)} 秒）`);
        }
      }
      r.writeUniforms(params, { W, H, tileX: ox, tileY: oy, tileW: TS, tileH: TS, jx: 0, jy: 0, blend: 1 });
      const enc = d.createCommandEncoder();
      r.encodePrep(enc, t, im, [ox, oy, Math.min(TS, W - ox), Math.min(TS, H - oy)]);
      d.queue.submit([enc.finish()]);
    }
    r.writeUniforms(params, { W, H, tileX: 0, tileY: 0, tileW: TS, tileH: TS, jx: 0, jy: 0, blend: 1, pixScale: 1 });
    const bpr = Math.ceil(W * 4 / 256) * 256;
    const buf = d.createBuffer({ size: bpr * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = d.createCommandEncoder();
    r.encodePost(enc, im, im.rgba.createView(), true);
    enc.copyTextureToBuffer({ texture: im.rgba }, { buffer: buf, bytesPerRow: bpr }, [W, H]);
    d.queue.submit([enc.finish()]);
    status('讀回影像並編碼 PNG…');
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const px = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) px.set(src.subarray(y * bpr, y * bpr + W * 4), y * W * 4);
    buf.unmap(); buf.destroy();
    const oc = new OffscreenCanvas(W, H);
    oc.getContext('2d').putImageData(new ImageData(px, W, H), 0, 0);
    const blob = await oc.convertToBlob({ type: 'image/png' });
    const saved = await saveOutput(blob, `gargantua_${W}x${H}_seed${params.seed}_t${params.time.toFixed(0)}${tag}.png`);
    status(`${saved ? '已存到 renders/ · ' : ''}完成：${W}×${H}，${spp} spp，${((performance.now() - t0) / 1000).toFixed(1)} 秒`);
  } catch (e) {
    console.error(e); status('輸出失敗：' + e.message);
  } finally {
    t.destroy(); im.destroy();
    exporting = false; dirty = true;
  }
}

init();
