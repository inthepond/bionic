import { zipStore, textBytes, type ZipEntry } from '../pack/zip';
import type { PartMesh } from './types';

/** Binary STL. STL has no units; every slicer reads it as millimetres, which is what we write. */
export function toStl(mesh: PartMesh): Uint8Array {
  const { vertices: v, triangles: t } = mesh;
  const count = t.length / 3;
  const out = new Uint8Array(84 + 50 * count);
  const view = new DataView(out.buffer);
  out.set(textBytes('bionic part, millimetres').subarray(0, 80), 0);
  view.setUint32(80, count, true);
  let o = 84;
  for (let i = 0; i < t.length; i += 3) {
    const a = 3 * t[i], b = 3 * t[i + 1], c = 3 * t[i + 2];
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (const f of [nx, ny, nz, v[a], v[a + 1], v[a + 2], v[b], v[b + 1], v[b + 2], v[c], v[c + 1], v[c + 2]]) {
      view.setFloat32(o, f, true);
      o += 4;
    }
    o += 2;
  }
  return out;
}

/** 3MF: carries units and stays watertight, so prefer it over STL when the slicer allows. */
export function to3mf(mesh: PartMesh, name: string): Uint8Array {
  const { vertices: v, triangles: t } = mesh;
  const f = (x: number) => String(Math.round(x * 1e4) / 1e4);
  const verts: string[] = [];
  for (let i = 0; i < v.length; i += 3) verts.push(`<vertex x="${f(v[i])}" y="${f(v[i + 1])}" z="${f(v[i + 2])}"/>`);
  const tris: string[] = [];
  for (let i = 0; i < t.length; i += 3) tris.push(`<triangle v1="${t[i]}" v2="${t[i + 1]}" v3="${t[i + 2]}"/>`);
  const safe = name.replace(/[<>&"]/g, '');
  const model =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">` +
    `<metadata name="Title">${safe}</metadata><metadata name="Application">bionic</metadata>` +
    `<resources><object id="1" name="${safe}" type="model"><mesh><vertices>${verts.join('')}</vertices>` +
    `<triangles>${tris.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const entries: ZipEntry[] = [
    {
      path: '[Content_Types].xml',
      data: textBytes(
        `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
      ),
    },
    {
      path: '_rels/.rels',
      data: textBytes(
        `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
      ),
    },
    { path: '3D/3dmodel.model', data: textBytes(model) },
  ];
  return zipStore(entries);
}

/** Reads a binary STL back into an indexed mesh (used for vendored robot meshes). */
export function fromStl(bytes: Uint8Array): PartMesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  const vertices = new Float32Array(count * 9);
  const triangles = new Uint32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = 84 + 50 * i + 12;
    for (let k = 0; k < 9; k++) vertices[9 * i + k] = view.getFloat32(o + 4 * k, true);
    triangles[3 * i] = 3 * i;
    triangles[3 * i + 1] = 3 * i + 1;
    triangles[3 * i + 2] = 3 * i + 2;
  }
  return { vertices, triangles };
}
