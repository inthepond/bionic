import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Grid, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { SCENE_PATH, sceneObjects } from '../core/project/scene';
import type { GeomMeta } from '../core/sim/engine';
import { frameRef, useAppStore, viewRef } from '../store';
import { prefersStill } from './Ascii';
import { auraStops } from './PartsPanel';
import { useRobotModel } from './slotModel';

// mjtGeom values
const GEOM_PLANE = 0;
const GEOM_SPHERE = 2;
const GEOM_CAPSULE = 3;
const GEOM_ELLIPSOID = 4;
const GEOM_CYLINDER = 5;
const GEOM_BOX = 6;
const GEOM_MESH = 7;

/** MJCF convention: group 3 holds collision geoms, hidden in the viewport. */
const HIDDEN_GROUP = 3;

/** Builds a geometry in the MuJoCo geom frame convention (long axis = Z). */
function buildGeometry(g: GeomMeta): THREE.BufferGeometry {
  switch (g.type) {
    case GEOM_PLANE:
      return new THREE.PlaneGeometry(8, 8);
    case GEOM_SPHERE:
      return new THREE.SphereGeometry(g.size[0], 24, 16);
    case GEOM_CAPSULE: {
      const geo = new THREE.CapsuleGeometry(g.size[0], g.size[1] * 2, 8, 24);
      geo.rotateX(Math.PI / 2); // three capsules are Y-long; MuJoCo's are Z-long
      return geo;
    }
    case GEOM_ELLIPSOID: {
      const geo = new THREE.SphereGeometry(1, 24, 16);
      geo.scale(g.size[0], g.size[1], g.size[2]);
      return geo;
    }
    case GEOM_CYLINDER: {
      const geo = new THREE.CylinderGeometry(g.size[0], g.size[0], g.size[1] * 2, 40);
      geo.rotateX(Math.PI / 2);
      return geo;
    }
    case GEOM_BOX:
      return new THREE.BoxGeometry(g.size[0] * 2, g.size[1] * 2, g.size[2] * 2);
    case GEOM_MESH: {
      if (!g.mesh) return new THREE.BoxGeometry(0.02, 0.02, 0.02);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(g.mesh.vertices, 3));
      geo.setIndex(new THREE.BufferAttribute(g.mesh.faces, 1));
      // Printed parts have crisp edges; averaged normals would melt them.
      const crisp = toCreasedNormals(geo, 0.5);
      geo.dispose();
      return crisp;
    }
    default:
      // Exotic geoms (hfield, sdf) are not rendered yet; show a marker.
      return new THREE.BoxGeometry(0.02, 0.02, 0.02);
  }
}

function slotKeyOf(g: GeomMeta): string | null {
  if (g.name.startsWith('motor_')) return `actuator:${g.name.slice(6)}`;
  return g.body ? `structure:${g.body}` : null;
}

/** Names of what stands around the robot in the model now on screen (the file may already be ahead of it). */
function useSurroundings(scene: GeomMeta[] | null): Set<string> {
  // Only a new model changes the answer.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new Set(sceneObjects(useAppStore.getState().files[SCENE_PATH]).map((o) => o.name)), [scene]);
}
const thingOf = (g: GeomMeta, things: Set<string>): string | null => (things.has(g.body) ? g.body : !g.body && things.has(g.name) ? g.name : null);

/** Things may be partly buried; the floor is see-through, so the buried part is cut off. */
const ABOVE_FLOOR = [new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)];
const SNAP = 0.005;

interface Drag {
  name: string;
  /** The model it was grabbed in: once a newer one is on screen, the thing is already in its new place. */
  scene: GeomMeta[];
  dx: number;
  dy: number;
}

function SceneGeoms({ scene }: { scene: GeomMeta[] }) {
  const meshRefs = useRef<(THREE.Mesh | null)[]>([]);
  const drag = useRef<Drag | null>(null);
  const letGo = useRef<(() => void) | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const { camera, gl, controls } = useThree();
  const select = useAppStore((s) => s.select);
  const view = useAppStore((s) => s.view);
  const arranging = useAppStore((s) => s.arranging) && view === 'build';
  const picked = useAppStore((s) => s.picked);
  const things = useSurroundings(scene);
  const { slots } = useRobotModel();
  const known = useMemo(() => new Set(slots.map((s) => s.key)), [slots]);

  const built = useMemo(
    () =>
      scene.map((g) => ({
        geometry: buildGeometry(g),
        material: new THREE.MeshStandardMaterial({
          color: new THREE.Color().setRGB(g.rgba[0], g.rgba[1], g.rgba[2], THREE.SRGBColorSpace),
          transparent: g.rgba[3] < 1,
          opacity: g.rgba[3],
          roughness: 0.7,
          metalness: 0.02,
          ...(thingOf(g, things) ? { clippingPlanes: ABOVE_FLOOR } : {}),
        }),
        slot: thingOf(g, things) ? null : slotKeyOf(g),
        thing: thingOf(g, things),
      })),
    [scene, things],
  );
  useEffect(
    () => () => {
      for (const b of built) {
        b.geometry.dispose();
        b.material.dispose();
      }
    },
    [built],
  );
  useEffect(() => {
    for (const b of built) {
      const held = arranging && b.thing !== null && b.thing === picked;
      const on = held || (hover !== null && (b.slot ?? b.thing) === hover);
      b.material.emissive.set(on ? '#2f9c80' : '#000000');
      b.material.emissiveIntensity = held ? 0.5 : on ? 0.3 : 0;
    }
  }, [built, hover, arranging, picked]);
  useEffect(() => () => letGo.current?.(), []);

  /** Slides a thing over the floor under the pointer; the run starts again from its new place. */
  const grab = (e: ThreeEvent<PointerEvent>, name: string) => {
    const store = useAppStore.getState();
    if (e.button !== 0 || store.agentBusy) return;
    e.stopPropagation();
    letGo.current?.();
    store.pick(name);
    const running = store.simStatus === 'running';
    if (running) store.pause();
    const orbit = controls as unknown as OrbitControlsImpl | null;
    if (orbit) orbit.enabled = false;
    const from = e.point.clone();
    const level = new THREE.Plane(new THREE.Vector3(0, 1, 0), -from.y);
    const ray = new THREE.Raycaster();
    const held: Drag = { name, scene, dx: 0, dy: 0 };
    drag.current = held;
    document.body.style.cursor = 'grabbing';

    const move = (ev: PointerEvent) => {
      const at = gl.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((ev.clientX - at.left) / at.width) * 2 - 1, 1 - ((ev.clientY - at.top) / at.height) * 2), camera);
      const hit = ray.ray.intersectPlane(level, new THREE.Vector3());
      // Near the horizon a pixel is metres.
      if (!hit || hit.distanceTo(camera.position) > 8) return;
      held.dx = hit.x - from.x;
      held.dy = from.z - hit.z;
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', cancel);
      letGo.current = null;
      if (orbit) orbit.enabled = true;
      document.body.style.cursor = '';
    };
    const cancel = () => {
      stop();
      drag.current = null;
      if (running) useAppStore.getState().resume();
    };
    const drop = () => {
      const { files, editEnvironment } = useAppStore.getState();
      const thing = sceneObjects(files[SCENE_PATH]).find((o) => o.name === name);
      if (!thing || Math.hypot(held.dx, held.dy) < SNAP) return cancel();
      stop();
      // A loose thing may have rolled away since the start: it is dropped where it looks like it is.
      const i = built.findIndex((b) => b.thing === name);
      const { xpos, start } = frameRef;
      const rolled = xpos && start && i >= 0 ? [xpos[3 * i] - start[3 * i], xpos[3 * i + 1] - start[3 * i + 1]] : [0, 0];
      const snap = (v: number) => Math.round(v / SNAP) * SNAP;
      const pos = [snap(thing.pos[0] + rolled[0] + held.dx), snap(thing.pos[1] + rolled[1] + held.dy)];
      void editEnvironment(`move ${name.replace(/_/g, ' ')}`, { change: [{ name, pos }] }).then((done) => {
        if (done || drag.current !== held) return;
        drag.current = null;
        if (running) useAppStore.getState().resume();
      });
    };
    letGo.current = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', cancel);
  };

  useFrame(() => {
    const { xpos, xmat } = frameRef;
    if (!xpos || !xmat || xpos.length < scene.length * 3) return;
    const held = drag.current?.scene === useAppStore.getState().scene ? drag.current : null;
    for (let i = 0; i < scene.length; i++) {
      const mesh = meshRefs.current[i];
      if (!mesh) continue;
      const p = i * 3;
      const m = i * 9;
      const [dx, dy] = held && built[i]?.thing === held.name ? [held.dx, held.dy] : [0, 0];
      // geom_xmat is a row-major world rotation; poses are local to the Z-up group.
      mesh.matrix.set(
        xmat[m + 0], xmat[m + 1], xmat[m + 2], xpos[p + 0] + dx,
        xmat[m + 3], xmat[m + 4], xmat[m + 5], xpos[p + 1] + dy,
        xmat[m + 6], xmat[m + 7], xmat[m + 8], xpos[p + 2],
        0, 0, 0, 1,
      );
      mesh.matrixWorldNeedsUpdate = true;
    }
  });

  const point = (key: string | null, cursor: string) => {
    if (drag.current && letGo.current) return;
    setHover(key);
    document.body.style.cursor = key ? cursor : '';
  };
  const handlers = (slot: string | null, thing: string | null): React.ComponentProps<'mesh'> => {
    if (view !== 'build') return {};
    if (thing) {
      return {
        onPointerOver: (e) => {
          e.stopPropagation();
          point(thing, arranging ? 'grab' : 'pointer');
        },
        onPointerOut: () => point(null, ''),
        ...(arranging
          ? { onPointerDown: (e) => grab(e, thing), onClick: (e) => e.stopPropagation() }
          : {
              onClick: (e) => {
                if (e.delta > 4) return;
                e.stopPropagation();
                const { arrange, pick } = useAppStore.getState();
                arrange(true);
                pick(thing);
              },
            }),
      };
    }
    if (arranging || slot === null || !known.has(slot)) return {};
    return {
      onPointerOver: (e) => {
        e.stopPropagation();
        point(slot, 'pointer');
      },
      onPointerOut: () => point(null, ''),
      onClick: (e) => {
        if (e.delta > 4) return; // a drag, not a press
        e.stopPropagation();
        document.body.style.cursor = '';
        select(slot);
      },
    };
  };

  return (
    <>
      {scene.map((g, i) => (
        <mesh
          key={`${g.name}-${i}`}
          ref={(el) => {
            meshRefs.current[i] = el;
          }}
          geometry={built[i].geometry}
          material={built[i].material}
          visible={g.group !== HIDDEN_GROUP && g.type !== GEOM_PLANE}
          matrixAutoUpdate={false}
          receiveShadow
          castShadow
          {...(g.group !== HIDDEN_GROUP ? handlers(built[i].slot, built[i].thing) : {})}
        />
      ))}
    </>
  );
}

/** On a phone the environment panel covers the lower half of the view. */
const PHONE = 700;
/** The camera never backs off further than it takes to see this far around the robot, metres, or the robot gets lost. */
const FARTHEST = 0.75;
/** A place full of things is easier to read from a bit higher up, radians. */
const LOOKOUT = 0.62;

/** Frames a new robot once, then follows it if it wanders. Steps back when things are put around it. */
function CameraRig({ scene, light }: { scene: GeomMeta[] | null; light: React.RefObject<THREE.Group | null> }) {
  const { camera, controls, size } = useThree();
  const arranging = useAppStore((s) => s.arranging && s.view === 'build');
  const things = useSurroundings(scene);
  const known = useRef<Set<string>>(new Set());
  const goal = useRef<{ far: number; up: number } | null>(null);
  const home = useRef(0);
  const shift = useRef({ y: 0, w: 0, h: 0 });
  const framed = useRef<string>('');
  const settled = useRef(true);
  const touched = useRef(false);
  const target = useRef(new THREE.Vector3(0, 0.15, 0));
  const signature = useMemo(() => {
    if (!scene) return '';
    return scene.filter((g) => g.body && !things.has(g.body)).map((g) => g.body).join('|');
  }, [scene, things]);
  /** How far each shape reaches from its own centre. */
  const reaches = useMemo(
    () =>
      (scene ?? []).map((g) => {
        if (g.type !== GEOM_MESH) return Math.max(g.size[0], g.type === GEOM_SPHERE ? 0 : g.size[1], g.type === GEOM_BOX ? g.size[2] : 0);
        let most = 0;
        const v = g.mesh?.vertices ?? [];
        for (let i = 0; i < v.length; i += 3) most = Math.max(most, v[i] ** 2 + v[i + 1] ** 2 + v[i + 2] ** 2);
        return Math.sqrt(most) * 0.75;
      }),
    [scene],
  );

  useEffect(() => {
    const orbit = controls as unknown as OrbitControlsImpl | null;
    if (!orbit) return;
    const start = () => {
      touched.current = true;
      goal.current = null;
    };
    orbit.addEventListener('start', start);
    return () => orbit.removeEventListener('start', start);
  }, [controls]);

  useFrame((_, delta) => {
    // Eased by elapsed time, not by frame, so a slow machine keeps up too.
    const ease = (rate: number) => 1 - Math.exp(-rate * Math.min(delta, 0.5));
    const { xpos } = frameRef;
    const orbit = controls as unknown as OrbitControlsImpl | null;
    // On a phone the open panel covers the lower half, so the robot moves up.
    const covered = arranging && size.width < PHONE;
    const s = shift.current;
    const to = covered ? size.height * 0.24 : 0;
    const y = Math.abs(s.y - to) < 0.5 || prefersStill() ? to : s.y + (to - s.y) * ease(7);
    if (y !== s.y || s.w !== size.width || s.h !== size.height) {
      shift.current = { y, w: size.width, h: size.height };
      const lens = camera as THREE.PerspectiveCamera;
      if (y === 0) lens.clearViewOffset();
      else lens.setViewOffset(size.width, size.height, 0, y, size.width, size.height);
    }
    if (!scene || !xpos || !orbit || xpos.length < scene.length * 3) return;
    let lead = -1;
    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    for (let i = 0; i < scene.length; i++) {
      const g = scene[i];
      if (!g.body || g.type === GEOM_PLANE || g.group === HIDDEN_GROUP || g.body === 'cube' || things.has(g.body)) continue;
      if (lead < 0) lead = i;
      const r = reaches[i];
      point.set(xpos[3 * i], xpos[3 * i + 2], -xpos[3 * i + 1]);
      box.expandByPoint(point.clone().addScalar(r)).expandByPoint(point.clone().addScalar(-r));
    }
    if (lead < 0) return;
    if (framed.current !== signature) {
      framed.current = signature;
      settled.current = false;
      touched.current = false;
      const centre = box.getCenter(new THREE.Vector3());
      const reach = Math.max(0.09, box.getSize(new THREE.Vector3()).length() / 2);
      const narrow = Math.min(1, (camera as THREE.PerspectiveCamera).aspect);
      const far = (reach * 3.15) / Math.max(0.5, narrow ** 1.25);
      camera.position.set(centre.x + far * 0.62, centre.y + far * 0.42, centre.z + far * 0.7);
      orbit.target.copy(centre);
      target.current.copy(centre);
      light.current?.position.set(centre.x, 0, centre.z);
      home.current = camera.position.distanceTo(centre);
      known.current = new Set();
      goal.current = null;
      orbit.update();
      if (things.size === 0) return;
    }
    // Something new around the robot: step back far enough to see both, but never so far that the robot gets lost.
    if (known.current !== things) {
      const added = [...things].filter((t) => !known.current.has(t));
      const away = camera.position.clone().sub(orbit.target);
      const now = { far: away.length(), up: Math.asin(away.y / away.length()) };
      let reach = 0;
      for (let i = 0; i < scene.length; i++) {
        const name = thingOf(scene[i], things);
        if (name && added.includes(name)) reach = Math.max(reach, Math.hypot(xpos[3 * i] - orbit.target.x, xpos[3 * i + 1] + orbit.target.z) + Math.min(reaches[i], 0.3));
      }
      const room = Math.min(size.width, covered ? size.height * 0.52 : size.height) / size.height;
      const need = (Math.min(reach, FARTHEST) * 2.9) / room;
      if (added.length > 0 && need > now.far) goal.current = { far: need, up: added.length > 3 ? Math.max(now.up, LOOKOUT) : now.up };
      else if (things.size === 0 && known.current.size > 0 && now.far > home.current) goal.current = { far: home.current, up: now.up };
      known.current = things;
    }
    if (goal.current !== null) {
      const { far, up } = goal.current;
      const away = camera.position.clone().sub(orbit.target);
      const now = away.length();
      const k = prefersStill() ? 1 : ease(3.2);
      const high = Math.asin(away.y / now) + (up - Math.asin(away.y / now)) * k;
      const next = now + (far - now) * k;
      const flat = Math.hypot(away.x, away.z) || 1;
      camera.position.copy(orbit.target).add(new THREE.Vector3((away.x / flat) * Math.cos(high) * next, Math.sin(high) * next, (away.z / flat) * Math.cos(high) * next));
      orbit.update();
      if (Math.abs(far - now) < 0.01) goal.current = null;
    }
    // Robots start stretched out; once this one is in its working pose, ease the view onto it.
    if (!settled.current && !touched.current && frameRef.time > 1.5) {
      const dy = box.getCenter(new THREE.Vector3()).y - orbit.target.y;
      const k = ease(3);
      orbit.target.y += dy * k;
      camera.position.y += dy * k;
      orbit.update();
      if (Math.abs(dy) < 0.002) settled.current = true;
    }
    // Follow on the ground plane only, so the horizon stays calm.
    const dx = box.min.x + (box.max.x - box.min.x) / 2 - target.current.x;
    const dz = box.min.z + (box.max.z - box.min.z) / 2 - target.current.z;
    const drift = Math.hypot(dx, dz);
    if (drift > 0.025) {
      // A jump is a restart, not a walk: go straight there.
      const k = drift > 0.3 ? 1 : ease(5) * (1 - 0.025 / drift);
      target.current.x += dx * k;
      target.current.z += dz * k;
      orbit.target.x += dx * k;
      orbit.target.z += dz * k;
      camera.position.x += dx * k;
      camera.position.z += dz * k;
      // The shadow only covers a small area, so it travels with the robot.
      light.current?.position.set(target.current.x, 0, target.current.z);
      orbit.update();
    }
  });
  return null;
}

/** Lets an AI app look at the robot: draws a frame now, even in a background tab, and hands it over. */
function Snapshot() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    viewRef.capture = () => {
      const { gl, size, advance } = get();
      if (size.width < 50 || size.height < 50 || !frameRef.xpos || !useAppStore.getState().scene) return null;
      advance(performance.now());
      const scale = Math.min(1, 900 / gl.domElement.width);
      const flat = document.createElement('canvas');
      flat.width = Math.round(gl.domElement.width * scale);
      flat.height = Math.round(gl.domElement.height * scale);
      const pen = flat.getContext('2d');
      if (!pen) return null;
      pen.fillStyle = '#d9e4db';
      pen.fillRect(0, 0, flat.width, flat.height);
      pen.drawImage(gl.domElement, 0, 0, flat.width, flat.height);
      return flat.toDataURL('image/jpeg', 0.86);
    };
    return () => {
      viewRef.capture = null;
    };
  }, [get]);
  return null;
}

export function Viewport({ hidden = false }: { hidden?: boolean }) {
  const scene = useAppStore((s) => s.scene);
  const view = useAppStore((s) => s.view);
  const { slots } = useRobotModel();
  const deep = view === 'code';
  const light = useRef<THREE.Group | null>(null);
  const aim = useMemo(() => new THREE.Object3D(), []);
  const crowded = useSurroundings(scene).size > 0;
  const lit = crowded ? 1.7 : 0.8;
  return (
    <div className="viewport" style={hidden ? { display: 'none' } : undefined}>
      {!deep && (
        <div className="aura" aria-hidden="true" style={{ backgroundImage: `linear-gradient(100deg, ${auraStops(slots.map((s) => s.state))})` }} />
      )}
      <Canvas camera={{ position: [0.55, 0.42, 0.6], fov: 34, near: 0.01, far: 60 }} shadows dpr={[1, 2]} gl={{ alpha: true, localClippingEnabled: true }} onPointerMissed={() => useAppStore.getState().pick(null)} frameloop={hidden ? 'never' : 'always'}>
        <hemisphereLight args={['#ffffff', deep ? '#12383a' : '#a9c7be', deep ? 0.9 : 1.5]} />
        <group ref={light}>
          <directionalLight position={[0.9, 1.8, 0.7]} target={aim} intensity={deep ? 1.6 : 2.1} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004}>
            <orthographicCamera key={lit} attach="shadow-camera" args={[-lit, lit, lit, -lit, 0.1, 6]} />
          </directionalLight>
          <primitive object={aim} />
        </group>
        {/* MuJoCo world is Z-up; three.js is Y-up. All sim poses live in this group. */}
        <group rotation={[-Math.PI / 2, 0, 0]}>{scene && <SceneGeoms scene={scene} />}</group>
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[60, 60]} />
          <shadowMaterial color="#0d2023" opacity={deep ? 0.45 : 0.16} />
        </mesh>
        <Grid
          position={[0, 0.0005, 0]} args={[8, 8]} cellSize={0.05} sectionSize={0.25} cellThickness={0.5} sectionThickness={0.8}
          cellColor={deep ? '#16373a' : '#c3d6ce'} sectionColor={deep ? '#235054' : '#a8c4ba'} fadeDistance={crowded ? 5 : 2.6} fadeStrength={1.6} infiniteGrid
        />
        <OrbitControls makeDefault enableDamping={false} minDistance={0.12} maxDistance={7} maxPolarAngle={Math.PI * 0.52} />
        <CameraRig scene={scene} light={light} />
        <Snapshot />
      </Canvas>
    </div>
  );
}
