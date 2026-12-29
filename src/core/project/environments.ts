/**
 * Ready-made surroundings. They are made of nothing but the shapes in
 * obstacles.ts, so everything in them can be moved, resized or taken away
 * exactly like something the user placed.
 *
 * The robot starts in the middle facing +x. Each one leaves the start clear,
 * and leaves clear the quarter circle in front and to the left where the desk
 * arm carries its cube.
 */
import { renderObstacle, specFrom, type ObstacleRequest, type ObstacleSpec } from './obstacles';

type Placed = ObstacleRequest & { name: string; pos: number[] };

export interface Environment {
  id: string;
  label: string;
  hint: string;
  objects: Placed[];
}

const ORANGE = '#c9713f';
const PALE = '#c8cfc6';

/** Maze lines are half a metre apart, five squares each way, with the robot in the middle one. */
const line = (i: number) => (i - 2.5) * 0.5;
/** A wall along line `at`, from line `from` to line `to`. `v` walls run left to right as the robot sees it. */
function mazeWall(name: string, kind: 'v' | 'h', at: number, from: number, to: number): Placed {
  const middle = (line(from) + line(to)) / 2;
  return {
    shape: 'wall', name, pos: kind === 'v' ? [line(at), middle] : [middle, line(at)], turn_deg: kind === 'v' ? 90 : 0,
    size: { length: line(to) - line(from) + 0.015, width: 0.015, height: 0.1 },
  };
}

/** x, y, turn, length, width, height in millimetres: loose slabs a small leg or wheel has to deal with. */
const SLABS = [
  [300, 0, 12, 150, 180, 4], [300, 220, -20, 160, 120, 6], [300, -230, 30, 170, 130, 5], [480, 110, 40, 140, 140, 7], [490, -100, -15, 150, 160, 6],
  [660, 10, 5, 160, 150, 8], [670, 240, 25, 140, 160, 5], [660, -240, -35, 160, 120, 8], [850, 120, -10, 170, 140, 6], [860, -110, 20, 150, 150, 9],
  [1040, 10, 35, 160, 140, 7], [80, 340, 15, 160, 120, 6], [500, 390, -30, 150, 140, 8], [60, -350, -25, 170, 130, 7], [-260, 200, 20, 150, 130, 6], [-270, -190, -12, 160, 140, 5],
];

export const ENVIRONMENTS: Environment[] = [
  {
    id: 'obstacle-course', label: 'Obstacle course', hint: 'a sill, a ramp over and down, ice, steps, posts and loose crates',
    objects: [
      { shape: 'bump', name: 'sill', pos: [0.27, 0], size: { width: 0.4, height: 0.004 } },
      { shape: 'ramp', name: 'ramp_up', pos: [0.62, 0], size: { length: 0.36, width: 0.36, height: 0.03 } },
      { shape: 'ramp', name: 'ramp_down', pos: [0.98, 0], turn_deg: 180, size: { length: 0.36, width: 0.36, height: 0.03 } },
      { shape: 'patch', name: 'ice', pos: [1.4, 0], size: { length: 0.36, width: 0.44, grip: 0.12 } },
      { shape: 'steps', name: 'steps', pos: [1.85, 0], size: { length: 0.36, width: 0.44, height: 0.03 } },
      { shape: 'post', name: 'post_1', pos: [0.3, 0.42], color: ORANGE },
      { shape: 'post', name: 'post_2', pos: [0.62, 0.5], color: ORANGE },
      { shape: 'post', name: 'post_3', pos: [0.94, 0.42], color: ORANGE },
      { shape: 'box', name: 'crate_1', pos: [0.78, 0.3], size: { length: 0.05, width: 0.05, height: 0.05 }, movable: true, mass_kg: 0.03 },
      { shape: 'box', name: 'crate_2', pos: [1.15, 0.55], size: { length: 0.05, width: 0.05, height: 0.05 }, movable: true, mass_kg: 0.03 },
      { shape: 'ball', name: 'ball', pos: [0.45, -0.32] },
      { shape: 'wall', name: 'wall', pos: [0.9, -0.42], size: { length: 0.7 } },
    ],
  },
  {
    id: 'maze', label: 'Maze', hint: 'walled squares with one way out',
    objects: [
      mazeWall('north', 'h', 5, 0, 5), mazeWall('south', 'h', 0, 0, 5), mazeWall('west', 'v', 0, 0, 5),
      mazeWall('east', 'v', 5, 1, 5), // the way out is the gap at its right-hand end
      mazeWall('inner_1', 'v', 1, 1, 4), mazeWall('inner_2', 'h', 1, 2, 3), mazeWall('inner_3', 'v', 2, 2, 5), mazeWall('inner_4', 'h', 2, 1, 4),
      mazeWall('inner_5', 'v', 3, 0, 1), mazeWall('inner_6', 'h', 3, 2, 3), mazeWall('inner_7', 'v', 4, 1, 4), mazeWall('inner_8', 'h', 4, 3, 4),
      { shape: 'patch', name: 'way_out', pos: [1.42, -1], size: { length: 0.3, width: 0.4, grip: 1 }, color: '#7fe3c3' },
    ],
  },
  {
    id: 'rough-ground', label: 'Rough ground', hint: 'low slabs and half-buried stones',
    objects: [
      ...SLABS.map(([x, y, turn, l, w, h], i): Placed => ({
        shape: 'box', name: `slab_${i + 1}`, pos: [x / 1000, y / 1000], turn_deg: turn, size: { length: l / 1000, width: w / 1000, height: h / 1000 }, color: i % 2 ? '#a49a86' : '#b3a891',
      })),
      { shape: 'ball', name: 'stone_1', pos: [0.4, 0.31, -0.05], size: { radius: 0.035 }, movable: false, color: '#7f8a86' },
      { shape: 'ball', name: 'stone_2', pos: [0.78, -0.3, -0.06], size: { radius: 0.045 }, movable: false, color: '#7f8a86' },
      { shape: 'ball', name: 'stone_3', pos: [0.96, 0.27, -0.055], size: { radius: 0.04 }, movable: false, color: '#7f8a86' },
    ],
  },
  {
    id: 'warehouse', label: 'Warehouse aisle', hint: 'shelves on both sides and parcels in the way',
    objects: [
      ...[0.5, -0.5].flatMap((y, row) =>
        [-0.35, 0.3, 0.95].flatMap((x, i): Placed[] => [
          { shape: 'table', name: `shelf_${row * 3 + i + 1}`, pos: [x, y], size: { length: 0.56, width: 0.2, height: 0.24 }, color: '#5f7f93' },
          { shape: 'box', name: `parcel_${row * 3 + i + 1}`, pos: [x + (i - 1) * 0.08, y, 0.24], turn_deg: 6 * (i - 1), size: { length: 0.16, width: 0.12, height: 0.09 + 0.02 * ((i + row) % 3) } },
        ]),
      ),
      { shape: 'box', name: 'dropped_1', pos: [0.75, 0.06], turn_deg: 20, size: { length: 0.06, width: 0.05, height: 0.04 }, movable: true, mass_kg: 0.03 },
      { shape: 'box', name: 'dropped_2', pos: [1.15, -0.12], turn_deg: -30, size: { length: 0.07, width: 0.05, height: 0.05 }, movable: true, mass_kg: 0.04 },
      { shape: 'post', name: 'pillar', pos: [1.5, 0.05], size: { radius: 0.04, height: 0.3 }, color: ORANGE },
      { shape: 'patch', name: 'loading_bay', pos: [-0.75, 0], size: { length: 0.3, width: 0.6, grip: 1 }, color: '#d3b34e' },
    ],
  },
  {
    id: 'desk', label: 'Cluttered desk', hint: 'a mug, books, a pen pot and a screen around the edge',
    objects: [
      { shape: 'post', name: 'mug', pos: [0.12, -0.25], size: { radius: 0.04, height: 0.09 }, movable: true, mass_kg: 0.3, color: ORANGE },
      { shape: 'post', name: 'pen_pot', pos: [-0.2, -0.22], size: { radius: 0.034, height: 0.1 }, color: '#5f7f93' },
      { shape: 'ball', name: 'ball', pos: [0.28, -0.19], size: { radius: 0.02 }, movable: true, mass_kg: 0.02, color: '#0f6f55' },
      { shape: 'box', name: 'book_1', pos: [-0.3, 0.12], turn_deg: 12, size: { length: 0.15, width: 0.22, height: 0.03 }, color: '#6d8fa3' },
      { shape: 'box', name: 'book_2', pos: [-0.3, 0.12, 0.03], turn_deg: 25, size: { length: 0.13, width: 0.19, height: 0.022 }, color: '#b98a4e' },
      { shape: 'box', name: 'screen_foot', pos: [0.06, 0.56], size: { length: 0.22, width: 0.14, height: 0.01 }, color: '#48595a' },
      { shape: 'post', name: 'screen_neck', pos: [0.06, 0.59, 0.01], size: { radius: 0.014, height: 0.13 }, color: '#48595a' },
      { shape: 'box', name: 'screen', pos: [0.06, 0.565, 0.1], size: { length: 0.56, width: 0.02, height: 0.32 }, color: '#2c3d40' },
      { shape: 'box', name: 'keyboard', pos: [0.05, -0.42], size: { length: 0.3, width: 0.11, height: 0.012 }, color: PALE },
    ],
  },
  {
    id: 'room', label: 'Living room', hint: 'real furniture sizes: a sofa, tables, a rug and a door sill',
    objects: [
      { shape: 'patch', name: 'rug', pos: [0.2, 0], size: { length: 1.7, width: 1.2, grip: 1.2 }, color: '#c3a79a' },
      { shape: 'table', name: 'coffee_table', pos: [0.95, 0], turn_deg: 90, size: { length: 0.8, width: 0.45, height: 0.38 } },
      { shape: 'box', name: 'sofa_seat', pos: [0, -1.05], size: { length: 1.6, width: 0.6, height: 0.4 }, color: '#6d8fa3' },
      { shape: 'box', name: 'sofa_back', pos: [0, -1.42], size: { length: 1.6, width: 0.16, height: 0.72 }, color: '#5f7f93' },
      { shape: 'box', name: 'cabinet', pos: [0.1, 1.3], size: { length: 1.2, width: 0.35, height: 0.45 } },
      { shape: 'table', name: 'stool', pos: [-1.05, 0.55], turn_deg: 15, size: { length: 0.36, width: 0.36, height: 0.44 } },
      { shape: 'post', name: 'plant_pot', pos: [1.45, 1.2], size: { radius: 0.13, height: 0.26 }, color: ORANGE },
      { shape: 'ball', name: 'plant', pos: [1.45, 1.2, 0.2], size: { radius: 0.2 }, movable: false, color: '#5f8f6a' },
      { shape: 'ball', name: 'ball', pos: [0.45, -0.4], size: { radius: 0.05 }, movable: true, mass_kg: 0.05 },
      { shape: 'wall', name: 'wall_left', pos: [0, 1.6], size: { length: 3.6, width: 0.05, height: 0.2 }, color: PALE },
      { shape: 'wall', name: 'wall_right', pos: [0, -1.6], size: { length: 3.6, width: 0.05, height: 0.2 }, color: PALE },
      { shape: 'wall', name: 'wall_behind', pos: [-1.8, 0], turn_deg: 90, size: { length: 3.2, width: 0.05, height: 0.2 }, color: PALE },
      { shape: 'wall', name: 'wall_ahead_1', pos: [1.8, 1], turn_deg: 90, size: { length: 1.2, width: 0.05, height: 0.2 }, color: PALE },
      { shape: 'wall', name: 'wall_ahead_2', pos: [1.8, -1], turn_deg: 90, size: { length: 1.2, width: 0.05, height: 0.2 }, color: PALE },
      { shape: 'bump', name: 'door_sill', pos: [1.8, 0], size: { width: 0.8, height: 0.01 } },
    ],
  },
];

export function environmentById(id: string): Environment | undefined {
  return ENVIRONMENTS.find((e) => e.id === id);
}

const place = (o: Placed): ObstacleSpec => {
  const spec = specFrom(o);
  return { ...spec, name: o.name, pos: spec.pos! };
};

/** A scene file. `model` names the ready-made environment it started from, if any. */
export function sceneXml(model: string, bodies: string): string {
  return `<mujoco model="${model}">
  <!-- What stands around the robot. The robot itself is in robot.xml. -->
  <include file="robot.xml"/>

  <worldbody>
${bodies}  </worldbody>
</mujoco>
`;
}

export const environmentXml = (e: Environment): string => sceneXml(e.id, e.objects.map((o) => renderObstacle(place(o))).join(''));
