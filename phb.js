// PHB format reference: Joschka's original Noesis plugin (fmt_phb.py).
// FFXIII modding community: https://discord.gg/SVTXMX4EV
import {BufferGeometry, BufferAttribute} from 'three';

export function decode(buffer) {
  const data = new DataView(buffer);
  if (buffer.byteLength < 296) throw Error('Truncated PHB header');
  const uint = offset => data.getUint32(offset, true);
  const vo = 192 + uint(248), nv = uint(252), io = 192 + uint(288), nt = uint(292);
  if (!nv || !nt || vo + nv*12 > buffer.byteLength || io + nt*8 > buffer.byteLength)
    throw Error('Unsupported PHB buffer layout');
  const positions = new Float32Array(buffer, vo, nv*3);
  if (!positions.every(Number.isFinite)) throw Error('Invalid PHB vertex');
  const indices = new Uint16Array(nt*3);
  for (let i=0; i<indices.length; i++) {
    const index = data.getUint16(io + Math.floor(i/3)*8 + i%3*2, true);
    if (index >= nv) throw Error('Invalid PHB triangle');
    indices[i] = index;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setIndex(new BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  return geo;
}
