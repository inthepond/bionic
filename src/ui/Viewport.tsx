import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Grid, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { GeomMeta } from '../core/sim/engine';
import { frameRef, useAppStore } from '../store';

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
    case GEOM_PLANE: {
      const w = g.size[0] > 0 ? g.size[0] * 2 : 8;
      const h = g.size[1] > 0 ? g.size[1] * 2 : 8;
      return new THREE.PlaneGeometry(w, h);
    }
    case GEOM_SPHERE:
      return new THREE.SphereGeometry(g.size[0], 24, 16);
    case GEOM_CAPSULE: {
      const geo = new THREE.CapsuleGeometry(g.size[0], g.size[1] * 2, 8, 16);
      geo.rotateX(Math.PI / 2); // three capsules are Y-long; MuJoCo's are Z-long
      return geo;
    }
    case GEOM_ELLIPSOID: {
      const geo = new THREE.SphereGeometry(1, 24, 16);
      geo.scale(g.size[0], g.size[1], g.size[2]);
      return geo;
    }
    case GEOM_CYLINDER: {
      const geo = new THREE.CylinderGeometry(g.size[0], g.size[0], g.size[1] * 2, 24);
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
      geo.computeVertexNormals();
      return geo;
    }
    default:
      // Exotic geoms (hfield, sdf) are not rendered yet; show a marker.
      return new THREE.BoxGeometry(0.02, 0.02, 0.02);
  }
}

function SceneGeoms({ scene }: { scene: GeomMeta[] }) {
  const meshRefs = useRef<(THREE.Mesh | null)[]>([]);

  const built = useMemo(
    () =>
      scene.map((g) => ({
        geometry: buildGeometry(g),
        material: new THREE.MeshStandardMaterial({
          color: new THREE.Color(g.rgba[0], g.rgba[1], g.rgba[2]),
          transparent: g.rgba[3] < 1,
          opacity: g.rgba[3],
          roughness: 0.55,
          metalness: 0.15,
        }),
      })),
    [scene],
  );

  useFrame(() => {
    const { xpos, xmat } = frameRef;
    if (!xpos || !xmat) return;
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
    }
  });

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
          visible={g.group !== HIDDEN_GROUP}
          matrixAutoUpdate={false}
          receiveShadow
          castShadow
        />
      ))}
    </>
  );
}

export function Viewport() {
  const scene = useAppStore((s) => s.scene);
  return (
    <div className="viewport">
      <Canvas
        camera={{ position: [0.75, 0.55, 0.75], fov: 42, near: 0.01, far: 100 }}
        shadows
        dpr={[1, 2]}
      >
        <color attach="background" args={['#0c0f14']} />
        <hemisphereLight intensity={0.5} groundColor="#1a1d24" />
        <directionalLight position={[2, 4, 2]} intensity={1.4} castShadow />
        {/* MuJoCo world is Z-up; three.js is Y-up. All sim poses live in this group. */}
        <group rotation={[-Math.PI / 2, 0, 0]}>{scene && <SceneGeoms scene={scene} />}</group>
        <Grid
          position={[0, 0.001, 0]}
          args={[8, 8]}
          cellSize={0.1}
          sectionSize={0.5}
          cellColor="#2a2f3a"
          sectionColor="#3d4454"
          fadeDistance={6}
          infiniteGrid
        />
        <OrbitControls target={[0, 0.18, 0]} makeDefault />
      </Canvas>
    </div>
  );
}
