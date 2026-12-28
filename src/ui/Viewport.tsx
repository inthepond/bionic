import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Grid, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { GeomMeta } from '../core/sim/engine';
import { frameRef, useAppStore, viewRef } from '../store';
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

function SceneGeoms({ scene }: { scene: GeomMeta[] }) {
  const meshRefs = useRef<(THREE.Mesh | null)[]>([]);
  const [hover, setHover] = useState<string | null>(null);
  const select = useAppStore((s) => s.select);
  const view = useAppStore((s) => s.view);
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
        }),
        slot: slotKeyOf(g),
      })),
    [scene],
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
      const on = hover !== null && b.slot === hover;
      b.material.emissive.set(on ? '#2f9c80' : '#000000');
      b.material.emissiveIntensity = on ? 0.45 : 0;
    }
  }, [built, hover]);

  useFrame(() => {
    const { xpos, xmat } = frameRef;
    if (!xpos || !xmat || xpos.length < scene.length * 3) return;
    for (let i = 0; i < scene.length; i++) {
      const mesh = meshRefs.current[i];
      if (!mesh) continue;
      const p = i * 3;
      const m = i * 9;
      // geom_xmat is a row-major world rotation; poses are local to the Z-up group.
      mesh.matrix.set(
        xmat[m + 0], xmat[m + 1], xmat[m + 2], xpos[p + 0],
        xmat[m + 3], xmat[m + 4], xmat[m + 5], xpos[p + 1],
        xmat[m + 6], xmat[m + 7], xmat[m + 8], xpos[p + 2],
        0, 0, 0, 1,
      );
      mesh.matrixWorldNeedsUpdate = true;
    }
  });

  return (
    <>
      {scene.map((g, i) => {
        const slot = built[i].slot;
        const pickable = view === 'build' && slot !== null && known.has(slot);
        return (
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
            {...(pickable && g.group !== HIDDEN_GROUP
              ? {
                  onPointerOver: (e) => {
                    e.stopPropagation();
                    setHover(slot);
                    document.body.style.cursor = 'pointer';
                  },
                  onPointerOut: () => {
                    setHover(null);
                    document.body.style.cursor = '';
                  },
                  onClick: (e) => {
                    if (e.delta > 4) return; // a drag, not a press
                    e.stopPropagation();
                    document.body.style.cursor = '';
                    select(slot);
                  },
                }
              : {})}
          />
        );
      })}
    </>
  );
}

/** Frames a new robot once, then follows it if it wanders. */
function CameraRig({ scene, light }: { scene: GeomMeta[] | null; light: React.RefObject<THREE.Group | null> }) {
  const { camera, controls } = useThree();
  const framed = useRef<string>('');
  const settled = useRef(true);
  const touched = useRef(false);
  const target = useRef(new THREE.Vector3(0, 0.15, 0));
  const signature = useMemo(() => {
    if (!scene) return '';
    return scene.filter((g) => g.body).map((g) => g.body).join('|');
  }, [scene]);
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
    };
    orbit.addEventListener('start', start);
    return () => orbit.removeEventListener('start', start);
  }, [controls]);

  useFrame((_, delta) => {
    // Eased by elapsed time, not by frame, so a slow machine keeps up too.
    const ease = (rate: number) => 1 - Math.exp(-rate * Math.min(delta, 0.5));
    const { xpos } = frameRef;
    const orbit = controls as unknown as OrbitControlsImpl | null;
    if (!scene || !xpos || !orbit || xpos.length < scene.length * 3) return;
    let lead = -1;
    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    for (let i = 0; i < scene.length; i++) {
      const g = scene[i];
      if (!g.body || g.type === GEOM_PLANE || g.group === HIDDEN_GROUP || g.body === 'cube') continue;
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
      orbit.update();
      return;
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
  return (
    <div className="viewport" style={hidden ? { display: 'none' } : undefined}>
      {!deep && (
        <div className="aura" aria-hidden="true" style={{ backgroundImage: `linear-gradient(100deg, ${auraStops(slots.map((s) => s.state))})` }} />
      )}
      <Canvas camera={{ position: [0.55, 0.42, 0.6], fov: 34, near: 0.01, far: 60 }} shadows dpr={[1, 2]} gl={{ alpha: true }} frameloop={hidden ? 'never' : 'always'}>
        <hemisphereLight args={['#ffffff', deep ? '#12383a' : '#a9c7be', deep ? 0.9 : 1.5]} />
        <group ref={light}>
          <directionalLight position={[0.9, 1.8, 0.7]} target={aim} intensity={deep ? 1.6 : 2.1} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004}>
            <orthographicCamera attach="shadow-camera" args={[-0.8, 0.8, 0.8, -0.8, 0.1, 5]} />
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
          cellColor={deep ? '#16373a' : '#c3d6ce'} sectionColor={deep ? '#235054' : '#a8c4ba'} fadeDistance={2.6} fadeStrength={1.6} infiniteGrid
        />
        <OrbitControls makeDefault enableDamping={false} minDistance={0.12} maxDistance={4} maxPolarAngle={Math.PI * 0.52} />
        <CameraRig scene={scene} light={light} />
        <Snapshot />
      </Canvas>
    </div>
  );
}
