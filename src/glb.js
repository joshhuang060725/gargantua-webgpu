// Minimal glTF-binary loader: first mesh primitive, POSITION/NORMAL/TEXCOORD_0, indices, base colour texture.
export async function loadGLB(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  const binOff = 20 + jsonLen + 8;
  const view = (i) => {
    const bv = json.bufferViews[i];
    return new Uint8Array(buf, binOff + (bv.byteOffset || 0), bv.byteLength);
  };
  const acc = (i) => {
    const a = json.accessors[i];
    const bv = json.bufferViews[a.bufferView];
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const T = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array }[a.componentType];
    const off = binOff + (bv.byteOffset || 0) + (a.byteOffset || 0);
    if (bv.byteStride && bv.byteStride !== comps * T.BYTES_PER_ELEMENT) throw new Error('strided accessor unsupported');
    return new T(buf.slice(off, off + a.count * comps * T.BYTES_PER_ELEMENT));
  };
  const prim = json.meshes[0].primitives[0];
  const mesh = {
    positions: acc(prim.attributes.POSITION),
    normals: acc(prim.attributes.NORMAL),
    uvs: acc(prim.attributes.TEXCOORD_0),
    indices: acc(prim.indices),
  };
  if (!(mesh.indices instanceof Uint32Array)) mesh.indices = new Uint32Array(mesh.indices);
  const mat = json.materials?.[prim.material];
  const texIdx = mat?.pbrMetallicRoughness?.baseColorTexture?.index;
  if (texIdx !== undefined) {
    const img = json.images[json.textures[texIdx].source];
    const blob = new Blob([view(img.bufferView)], { type: img.mimeType });
    mesh.image = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
  }
  return mesh;
}
