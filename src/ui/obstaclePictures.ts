import { boxSolid, tubeSolid, type AsciiSolid } from '../core/ascii/render';
import type { ObstacleShape } from '../core/project/obstacles';

/** A block whose top climbs along +x. */
function wedge(l: number, w: number, h: number): AsciiSolid {
  const [x, y] = [l / 2, w / 2];
  return {
    vertices: [-x, -y, 0, -x, y, 0, x, -y, 0, x, y, 0, x, -y, h, x, y, h],
    triangles: [0, 1, 2, 1, 3, 2, 0, 4, 1, 1, 4, 5, 2, 3, 4, 3, 5, 4, 0, 2, 4, 1, 5, 3],
  };
}

function ball(r: number): AsciiSolid {
  const vertices: number[] = [];
  const triangles: number[] = [];
  const [rings, n] = [10, 20];
  for (let k = 0; k <= rings; k++) {
    const t = -Math.PI / 2 + (Math.PI * k) / rings;
    for (let i = 0; i < n; i++) vertices.push(r * Math.cos(t) * Math.cos((2 * Math.PI * i) / n), r * Math.cos(t) * Math.sin((2 * Math.PI * i) / n), r * Math.sin(t));
  }
  for (let k = 0; k < rings; k++) {
    for (let i = 0; i < n; i++) {
      const [a, b] = [k * n + i, k * n + ((i + 1) % n)];
      triangles.push(a, b, b + n, a, b + n, a + n);
    }
  }
  return { vertices, triangles };
}

/** What each shape looks like on its button. Flat ones are drawn thicker than they are, or there would be nothing to see. */
export const OBSTACLE_PICTURES: Record<ObstacleShape, AsciiSolid[]> = {
  box: [boxSolid([60, 60, 60])],
  ball: [ball(36)],
  post: [tubeSolid(16, 90)],
  wall: [boxSolid([18, 110, 56])],
  ramp: [wedge(96, 70, 40)],
  steps: [0, 1, 2].map((i) => boxSolid([30, 74, 18 * (i + 1)], [30 * (i - 1), 0, 9 * (i + 1)])),
  bump: [boxSolid([44, 116, 3], [0, 0, 1.5], 0.2), boxSolid([30, 116, 5], [0, 0, 5]), boxSolid([14, 116, 4], [0, 0, 9])],
  patch: [boxSolid([92, 92, 3], [0, 0, 0], 0.3)],
  table: [boxSolid([100, 66, 9], [0, 0, 58]), ...[[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([x, y]) => boxSolid([9, 9, 54], [x * 45, y * 28, 27], 0.6))],
};
