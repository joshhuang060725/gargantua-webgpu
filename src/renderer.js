// WebGPU renderer: progressive geodesic path sampling, astronaut raster, HDR post, tiled export.
import { blackbodyLUT } from './blackbody.js';

const GPU = globalThis.GPUShaderStage ?? {};
const TU = globalThis.GPUTextureUsage ?? {};
const UNIFORM_FLOATS = 17 * 4;

const SHADERS = ['common', 'scene', 'env', 'down', 'irr', 'astro', 'post'];
export async function loadShaders(base) {
  const out = {};
  await Promise.all(SHADERS.map(async (n) => { out[n] = await (await fetch(`${base}/${n}.wgsl`, { cache: "no-store" })).text(); }));
  return out;
}

export const R2 = (n) => [((0.5 + n * 0.7548776662466927) % 1) - 0.5, ((0.5 + n * 0.5698402909980532) % 1) - 0.5];

export class Renderer {
  constructor(device, canvasFormat, src, mesh) {
    this.device = device;
    this.canvasFormat = canvasFormat;
    this.frame = 0;
    const d = device;
    const VF = GPU.VERTEX | GPU.FRAGMENT, F = GPU.FRAGMENT;

    this.ubuf = d.createBuffer({ size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const lut = blackbodyLUT();
    this.bbuf = d.createBuffer({ size: lut.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(this.bbuf, 0, lut);

    const bgl = (entries) => d.createBindGroupLayout({ entries: entries.map(([binding, visibility, kind]) => {
      const e = { binding, visibility };
      if (kind === 'uniform') e.buffer = { type: 'uniform' };
      else if (kind === 'storage') e.buffer = { type: 'read-only-storage' };
      else if (kind === 'sampler') e.sampler = { type: 'filtering' };
      else e.texture = { sampleType: kind };
      return e;
    }) });
    this.g0l = bgl([[0, VF, 'uniform'], [1, VF, 'storage']]);
    this.g0 = d.createBindGroup({ layout: this.g0l, entries: [{ binding: 0, resource: { buffer: this.ubuf } }, { binding: 1, resource: { buffer: this.bbuf } }] });

    const L = {
      scene: bgl([[0, F, 'unfilterable-float'], [1, F, 'unfilterable-float'], [2, F, 'unfilterable-float'], [3, F, 'unfilterable-float']]),
      down: bgl([[0, F, 'float'], [1, F, 'sampler']]),
      irr: bgl([[0, F, 'unfilterable-float']]),
      astro: bgl([[0, F, 'float'], [1, F, 'sampler'], [2, F, 'float'], [3, F, 'float'], [4, F, 'sampler']]),
      prep: bgl([[0, F, 'unfilterable-float']]),
      bloom: bgl([[0, F, 'float'], [2, F, 'sampler']]),
      final: bgl([[0, F, 'float'], [1, F, 'float'], [2, F, 'sampler']]),
    };
    this.L = L;
    const mod = (name) => d.createShaderModule({ label: name, code: src.common + '\n' + src[name] });
    const M = { scene: mod('scene'), env: mod('env'), down: mod('down'), irr: mod('irr'), astro: mod('astro'), post: mod('post') };
    this.modules = M;
    const full = (module, entry, format, layout1, blend) => d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: layout1 ? [this.g0l, layout1] : [this.g0l] }),
      vertex: { module, entryPoint: 'vsFull' },
      fragment: { module, entryPoint: entry, targets: [{ format, blend }] },
      primitive: { topology: 'triangle-list' },
    });
    const add = { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } };
    this.P = {
      scene: full(M.scene, 'fsScene', 'rgba32float', L.scene),
      env: full(M.env, 'fsEnv', 'rgba16float', null),
      down: full(M.down, 'fsDown', 'rgba16float', L.down),
      irr: full(M.irr, 'fsIrr', 'rgba16float', L.irr),
      prep: full(M.post, 'fsPrep', 'rgba16float', L.prep),
      bloomDown: full(M.post, 'fsBloomDown', 'rgba16float', L.bloom),
      bloomUp: full(M.post, 'fsBloomUp', 'rgba16float', L.bloom, add),
      finalCanvas: full(M.post, 'fsFinal', canvasFormat, L.final),
      finalRGBA: full(M.post, 'fsFinal', 'rgba8unorm', L.final),
    };
    this.P.astro = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.g0l, L.astro] }),
      vertex: {
        module: M.astro, entryPoint: 'vsAstro',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
          { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
        ],
      },
      fragment: { module: M.astro, entryPoint: 'fsAstro', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.linear = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.envSampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' });
    this.baseSampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });

    // --- environment (lensed sky in local frame) + irradiance
    this.envMips = 5;
    this.env = d.createTexture({ size: [512, 256], format: 'rgba16float', mipLevelCount: this.envMips, usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    this.envViews = [...Array(this.envMips).keys()].map((i) => this.env.createView({ baseMipLevel: i, mipLevelCount: 1 }));
    this.envDownBG = this.envViews.slice(0, -1).map((v) => d.createBindGroup({ layout: L.down, entries: [{ binding: 0, resource: v }, { binding: 1, resource: this.linear }] }));
    this.irr = d.createTexture({ size: [64, 32], format: 'rgba16float', usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    this.irrBG = d.createBindGroup({ layout: L.irr, entries: [{ binding: 0, resource: this.envViews[this.envMips - 1] }] });

    // --- astronaut mesh
    this.mesh = mesh;
    if (mesh) {
      const vb = (arr) => { const b = d.createBuffer({ size: arr.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(b, 0, arr); return b; };
      this.vbPos = vb(mesh.positions); this.vbNrm = vb(mesh.normals); this.vbUV = vb(mesh.uvs);
      this.ib = d.createBuffer({ size: mesh.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(this.ib, 0, mesh.indices);
      this.indexCount = mesh.indices.length;
      const img = mesh.image;
      this.baseTex = d.createTexture({ size: [img.width, img.height], format: 'rgba8unorm-srgb', usage: TU.TEXTURE_BINDING | TU.COPY_DST | TU.RENDER_ATTACHMENT });
      d.queue.copyExternalImageToTexture({ source: img }, { texture: this.baseTex }, [img.width, img.height]);
    } else {
      this.baseTex = d.createTexture({ size: [1, 1], format: 'rgba8unorm-srgb', usage: TU.TEXTURE_BINDING });
    }
    this.astroBG = d.createBindGroup({ layout: L.astro, entries: [
      { binding: 0, resource: this.baseTex.createView() }, { binding: 1, resource: this.baseSampler },
      { binding: 2, resource: this.irr.createView() }, { binding: 3, resource: this.env.createView() },
      { binding: 4, resource: this.envSampler },
    ] });
  }

  // ------------------------------------------------------------ resources
  makeTargets(w, h) {
    const d = this.device;
    const tex = (format, usage = TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING) => d.createTexture({ size: [w, h], format, usage });
    const t = { w, h, swap: 0 };
    t.accum = [tex('rgba32float'), tex('rgba32float')];
    t.astroCol = tex('rgba16float'); t.astroDist = tex('r32float'); t.astroDepth = tex('depth24plus', TU.RENDER_ATTACHMENT);
    t.reflCol = tex('rgba16float'); t.reflDist = tex('r32float'); t.reflDepth = tex('depth24plus', TU.RENDER_ATTACHMENT);
    t.sceneBG = [0, 1].map((i) => d.createBindGroup({ layout: this.L.scene, entries: [
      { binding: 0, resource: t.accum[i].createView() }, { binding: 1, resource: t.astroCol.createView() },
      { binding: 2, resource: t.astroDist.createView() }, { binding: 3, resource: t.reflCol.createView() },
    ] }));
    t.prepBG = [0, 1].map((i) => d.createBindGroup({ layout: this.L.prep, entries: [{ binding: 0, resource: t.accum[i].createView() }] }));
    t.destroy = () => [...t.accum, t.astroCol, t.astroDist, t.astroDepth, t.reflCol, t.reflDist, t.reflDepth].forEach((x) => x.destroy());
    return t;
  }

  makeImage(w, h, withRGBA = false) {
    const d = this.device;
    const im = { w, h };
    im.hdr = d.createTexture({ size: [w, h], format: 'rgba16float', usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    const bw = Math.max(1, w >> 1), bh = Math.max(1, h >> 1);
    im.levels = Math.max(1, Math.min(9, Math.floor(Math.log2(Math.min(bw, bh) / 6))));
    im.bloom = d.createTexture({ size: [bw, bh], format: 'rgba16float', mipLevelCount: im.levels, usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    im.bloomViews = [...Array(im.levels).keys()].map((i) => im.bloom.createView({ baseMipLevel: i, mipLevelCount: 1 }));
    const bg = (view) => d.createBindGroup({ layout: this.L.bloom, entries: [{ binding: 0, resource: view }, { binding: 2, resource: this.linear }] });
    im.downBG = [bg(im.hdr.createView()), ...im.bloomViews.slice(0, -1).map(bg)];
    im.upBG = im.bloomViews.map(bg);
    im.finalBG = d.createBindGroup({ layout: this.L.final, entries: [
      { binding: 0, resource: im.hdr.createView() }, { binding: 1, resource: im.bloomViews[0] }, { binding: 2, resource: this.linear },
    ] });
    if (withRGBA) im.rgba = d.createTexture({ size: [w, h], format: 'rgba8unorm', usage: TU.RENDER_ATTACHMENT | TU.COPY_SRC });
    im.destroy = () => { im.hdr.destroy(); im.bloom.destroy(); im.rgba?.destroy(); };
    return im;
  }

  // ------------------------------------------------------------ uniforms
  writeUniforms(p, s) {
    const deg = Math.PI / 180;
    const f = (s.H * 0.5) / Math.tan(p.fov * deg * 0.5);
    const u = new Float32Array(UNIFORM_FLOATS);
    u.set([s.W, s.H, s.tileX, s.tileY,
      s.jx, s.jy, s.bhTime ?? p.time, s.blend,
      p.rCam, p.elev * deg, p.tilt * deg, f,
      p.eyeH, p.pitch * deg, p.yaw * deg, p.stepK,
      p.rIn, p.rOut, p.tPeak, p.diskBright,
      p.opacity, p.doppler, p.turb, p.diskDir,
      p.starDensity, p.starBright, p.galaxy, p.seed,
      p.waveAmp, p.rough, p.rippleAmp, p.rippleK,
      p.rippleSpeed, p.rippleDecay, p.reflDistort, p.astroOn ? 1 : 0,
      p.astroX, p.astroZ, p.astroH, p.astroYaw * deg,
      p.exposure, p.bloom, p.grain, p.vignette,
      1 / f * (s.pixScale ?? 1), p.maxSteps, this.frame, s.waterTime ?? p.waterTime,
      p.suitAlbedo, p.envGain, p.flowPeriod, p.saturation,
      s.tileW, s.tileH, p.whiteBal, p.waterClamp ?? 0,
      ...(s.anim ?? [0, 0, 0, 0, 0, 0, 0, 0, 0, p.sink, 1, 0])]);
    this.device.queue.writeBuffer(this.ubuf, 0, u);
  }

  pass(enc, view, pipe, bgs, load = false, viewport) {
    const rp = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
    rp.setPipeline(pipe);
    rp.setBindGroup(0, this.g0);
    if (bgs) rp.setBindGroup(1, bgs);
    if (viewport) { rp.setViewport(...viewport, 0, 1); rp.setScissorRect(...viewport); }
    rp.draw(3);
    rp.end();
  }

  // ------------------------------------------------------------ passes
  encodeEnv(enc) {
    this.pass(enc, this.envViews[0], this.P.env, null);
    for (let i = 1; i < this.envMips; i++) this.pass(enc, this.envViews[i], this.P.down, this.envDownBG[i - 1]);
    this.pass(enc, this.irr.createView(), this.P.irr, this.irrBG);
  }

  encodeAstro(enc, t, astroOn) {
    for (const [col, dist, depth, inst] of [[t.astroCol, t.astroDist, t.astroDepth, 0], [t.reflCol, t.reflDist, t.reflDepth, 1]]) {
      const rp = enc.beginRenderPass({
        colorAttachments: [
          { view: col.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
          { view: dist.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [1e30, 0, 0, 0] },
        ],
        depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      });
      if (astroOn && this.mesh) {
        rp.setPipeline(this.P.astro);
        rp.setBindGroup(0, this.g0); rp.setBindGroup(1, this.astroBG);
        rp.setVertexBuffer(0, this.vbPos); rp.setVertexBuffer(1, this.vbNrm); rp.setVertexBuffer(2, this.vbUV);
        rp.setIndexBuffer(this.ib, 'uint32');
        rp.drawIndexed(this.indexCount, 1, 0, 0, inst);
      }
      rp.end();
    }
  }

  encodeSample(enc, t, astroOn) {
    this.encodeAstro(enc, t, astroOn);
    const src = t.swap, dst = 1 - t.swap;
    this.pass(enc, t.accum[dst].createView(), this.P.scene, t.sceneBG[src]);
    t.swap = dst;
  }

  encodePrep(enc, t, im, viewport) {
    this.pass(enc, im.hdr.createView(), this.P.prep, t.prepBG[t.swap], !!viewport, viewport);
  }

  encodePost(enc, im, outView, rgba = false) {
    for (let i = 0; i < im.levels; i++) this.pass(enc, im.bloomViews[i], this.P.bloomDown, im.downBG[i]);
    for (let i = im.levels - 1; i > 0; i--) this.pass(enc, im.bloomViews[i - 1], this.P.bloomUp, im.upBG[i], true);
    this.pass(enc, outView, rgba ? this.P.finalRGBA : this.P.finalCanvas, im.finalBG);
  }
}

/**
 * Loop clock -> animation uniforms. Everything is periodic in loopSec:
 * integer strides, sky rotates 2π/k, disk advances an integer number of flow periods,
 * water waves are snapped in the shader so the tracked camera sees the same field.
 */
export function loopState(p, tl) {
  const T = p.loopSec;
  const strides = Math.max(1, Math.round(T / p.strideSec));
  const strideT = T / strides;
  const t = ((tl % T) + T) % T;
  const v = p.walkSpeed;
  const k = Math.max(1, Math.round(p.starSym));
  return {
    waterTime: t,
    bhTime: p.time + (t / T) * Math.round(p.diskCycles) * p.flowPeriod,
    anim: [v * t, (2 * Math.PI * t) / strideT, (t / T) * (2 * Math.PI / k) * (p.skyDir || 1), 1,
           T, v * T, k, v > 0 ? p.walkAmp * Math.PI / 180 : 0,
           v, p.wadeDepth, strideT / 4, 0],
  };
}
