/**
 * A tiny software renderer that draws solids as text. It is how bionic shows
 * a part in the list: real geometry, no images, nothing to download.
 */
export interface AsciiSolid {
  vertices: ArrayLike<number>;
  triangles: ArrayLike<number>;
  /** 0 (light) to 1 (dark): how heavy this solid reads next to others. */
  weight?: number;
}

export interface AsciiView {
  cols: number;
  rows: number;
  /** Degrees. */
  yaw: number;
  pitch: number;
  /** Shared framing, so an animation does not breathe: centre and half-extent. */
  frame?: { centre: [number, number, number]; reach: number };
  /** Draw only the silhouette in dots: a piece that does not exist yet. */
  ghost?: boolean;
}

/** Width of a character cell over its height, for a mono face at line-height 1. */
export const CELL_ASPECT = 0.6;

const RAMP = [' ', '.', ':', '-', '=', '+', '*', '#', '%', '@'];

export function frameOf(solids: AsciiSolid[]): { centre: [number, number, number]; reach: number } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const s of solids) {
    for (let i = 0; i < s.vertices.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        if (s.vertices[i + a] < min[a]) min[a] = s.vertices[i + a];
        if (s.vertices[i + a] > max[a]) max[a] = s.vertices[i + a];
      }
    }
  }
  if (!Number.isFinite(min[0])) return { centre: [0, 0, 0], reach: 1 };
  const d = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return {
    centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    reach: Math.sqrt(d[0] ** 2 + d[1] ** 2 + d[2] ** 2) / 2 || 1,
  };
}

export function renderAscii(solids: AsciiSolid[], view: AsciiView): string {
  const { cols, rows, ghost } = view;
  const SS = 2; // samples per cell side
  const w = cols * SS;
  const h = rows * SS;
  const depth = new Float32Array(w * h).fill(-Infinity);
  const tone = new Float32Array(w * h).fill(-1);
  const { centre, reach } = view.frame ?? frameOf(solids);
  const scale = Math.min((w * CELL_ASPECT) / 2, h / 2) / reach; // sub-rows per unit
  const cy = Math.cos((view.yaw * Math.PI) / 180);
  const sy = Math.sin((view.yaw * Math.PI) / 180);
  const cp = Math.cos((view.pitch * Math.PI) / 180);
  const sp = Math.sin((view.pitch * Math.PI) / 180);
  // Light from the upper left, a little towards the viewer.
  const L = [-0.45, 0.55, 0.7];

  for (const s of solids) {
    const n = s.vertices.length / 3;
    const px = new Float32Array(n);
    const py = new Float32Array(n);
    const pz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = s.vertices[3 * i] - centre[0];
      const y = s.vertices[3 * i + 1] - centre[1];
      const z = s.vertices[3 * i + 2] - centre[2];
      const x1 = x * cy - y * sy;
      const y1 = x * sy + y * cy;
      const up = z * cp + y1 * sp; // screen up
      px[i] = w / 2 + (x1 * scale) / CELL_ASPECT;
      py[i] = h / 2 - up * scale;
      pz[i] = -y1 * cp + z * sp; // towards the viewer
    }
    const weight = s.weight ?? 0;
    const t = s.triangles;
    for (let k = 0; k < t.length; k += 3) {
      const a = t[k], b = t[k + 1], c = t[k + 2];
      const area = (px[b] - px[a]) * (py[c] - py[a]) - (px[c] - px[a]) * (py[b] - py[a]);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(px[a], px[b], px[c])));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(px[a], px[b], px[c])));
      const y0 = Math.max(0, Math.floor(Math.min(py[a], py[b], py[c])));
      const y1 = Math.min(h - 1, Math.ceil(Math.max(py[a], py[b], py[c])));
      if (x0 > x1 || y0 > y1) continue;
      // Face normal in view space (x right, y up, z to the viewer).
      const ux = (px[b] - px[a]) * CELL_ASPECT, uy = -(py[b] - py[a]), uz = (pz[b] - pz[a]) * scale;
      const vx = (px[c] - px[a]) * CELL_ASPECT, vy = -(py[c] - py[a]), vz = (pz[c] - pz[a]) * scale;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const lit = Math.max(0, (nx * L[0] + ny * L[1] + nz * L[2]) / len);
      const shade = Math.min(1, 0.2 + 0.72 * (1 - lit) + weight * 0.55);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const qx = x + 0.5, qy = y + 0.5;
          const w0 = ((px[b] - qx) * (py[c] - qy) - (px[c] - qx) * (py[b] - qy)) / area;
          const w1 = ((px[c] - qx) * (py[a] - qy) - (px[a] - qx) * (py[c] - qy)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          const z = w0 * pz[a] + w1 * pz[b] + w2 * pz[c];
          const at = y * w + x;
          if (z > depth[at]) {
            depth[at] = z;
            tone[at] = shade;
          }
        }
      }
    }
  }

  const lines: string[] = [];
  const covered = (r: number, c: number) => {
    if (r < 0 || c < 0 || r >= rows || c >= cols) return false;
    for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) if (tone[(r * SS + j) * w + c * SS + i] >= 0) return true;
    return false;
  };
  for (let r = 0; r < rows; r++) {
    let line = '';
    for (let c = 0; c < cols; c++) {
      if (ghost) {
        const on = covered(r, c);
        const edge = on && (!covered(r - 1, c) || !covered(r + 1, c) || !covered(r, c - 1) || !covered(r, c + 1));
        line += edge ? '.' : ' ';
        continue;
      }
      let sum = 0;
      for (let j = 0; j < SS; j++) {
        for (let i = 0; i < SS; i++) {
          const v = tone[(r * SS + j) * w + c * SS + i];
          if (v >= 0) sum += v;
        }
      }
      const v = sum / (SS * SS);
      line += v <= 0.02 ? ' ' : RAMP[Math.min(RAMP.length - 1, 1 + Math.floor(v * (RAMP.length - 1.2)))];
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Simple stand-in solids for things bionic buys rather than makes
// ---------------------------------------------------------------------------

export function boxSolid(size: [number, number, number], at: [number, number, number] = [0, 0, 0], weight = 0): AsciiSolid {
  const [x, y, z] = size.map((v) => v / 2);
  const vertices: number[] = [];
  for (const k of [-z, z]) for (const j of [-y, y]) for (const i of [-x, x]) vertices.push(i + at[0], j + at[1], k + at[2]);
  const triangles = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  return { vertices, triangles, weight };
}

export function tubeSolid(r: number, h: number, at: [number, number, number] = [0, 0, 0], axis: 'x' | 'y' | 'z' = 'z', weight = 0, n = 24): AsciiSolid {
  const vertices: number[] = [];
  const put = (u: number, v: number, k: number) => {
    const p = axis === 'z' ? [u, v, k] : axis === 'y' ? [u, k, v] : [k, u, v];
    vertices.push(p[0] + at[0], p[1] + at[1], p[2] + at[2]);
  };
  for (const k of [-h / 2, h / 2]) {
    for (let i = 0; i < n; i++) put(r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), k);
    put(0, 0, k);
  }
  const triangles: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    triangles.push(i, j, n + 1 + i, j, n + 1 + j, n + 1 + i, n, j, i, 2 * n + 1, n + 1 + i, n + 1 + j);
  }
  return { vertices, triangles, weight };
}
