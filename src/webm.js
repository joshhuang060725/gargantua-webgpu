// Minimal WebM (Matroska) muxer for one video track of WebCodecs chunks.
// Sizes are written as 8-byte EBML vints, so every element can be built bottom-up in memory.
const enc = new TextEncoder();

function idBytes(id) {
  const out = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
  return out;
}
function sizeBytes(n) {
  const b = new Uint8Array(8);
  b[0] = 0x01;
  for (let i = 7, v = n; i >= 1; i--, v = Math.floor(v / 256)) b[i] = v & 0xff;
  return b;
}
function uintBytes(n) {
  const out = [];
  do { out.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0);
  return new Uint8Array(out);
}
function concat(parts) {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const el = (id, data) => concat([new Uint8Array(idBytes(id)), sizeBytes(data.length), data]);
const uint = (id, n) => el(id, uintBytes(n));
const str = (id, s) => el(id, enc.encode(s));
const f64 = (id, x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return el(id, b); };

/** chunks: [{ data: Uint8Array, timestampUs, key }] in decode order. */
export function muxWebM({ width, height, codec = 'V_VP9', fps, chunks }) {
  const durationMs = chunks.length ? chunks[chunks.length - 1].timestampUs / 1000 + 1000 / fps : 0;
  const header = el(0x1a45dfa3, concat([
    uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8),
    str(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2),
  ]));
  const info = el(0x1549a966, concat([
    uint(0x2ad7b1, 1000000), str(0x4d80, 'gargantua'), str(0x5741, 'gargantua'), f64(0x4489, durationMs),
  ]));
  const tracks = el(0x1654ae6b, el(0xae, concat([
    uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), str(0x86, codec), uint(0x9c, 0),
    uint(0x23e383, Math.round(1e9 / fps)),
    el(0xe0, concat([uint(0xb0, width), uint(0xba, height)])),
  ])));
  const clusters = [];
  let cur = null;
  const flush = () => { if (cur) clusters.push(el(0x1f43b675, concat([uint(0xe7, cur.tc), ...cur.blocks]))); };
  for (const c of chunks) {
    const ms = Math.round(c.timestampUs / 1000);
    if (!cur || c.key || ms - cur.tc > 30000) { flush(); cur = { tc: ms, blocks: [] }; }
    const hdr = new Uint8Array(4);
    hdr[0] = 0x81;
    new DataView(hdr.buffer).setInt16(1, ms - cur.tc);
    hdr[3] = c.key ? 0x80 : 0x00;
    cur.blocks.push(el(0xa3, concat([hdr, c.data])));
  }
  flush();
  const segment = el(0x18538067, concat([info, tracks, ...clusters]));
  return new Blob([header, segment], { type: 'video/webm' });
}
