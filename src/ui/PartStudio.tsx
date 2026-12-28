import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useAppStore } from '../store';
import { alternativesFor, partById, partsInCategory } from '../catalog';
import type { PartRecord } from '../catalog/types';
import { motorBody, stallTorque, voltageRange } from '../catalog/specs';
import { COMFORT, SPARE } from '../core/bom/checks';
import { supplyFor } from '../core/bom/power';
import { FACET_CATEGORY, type Slot, type SlotFacet } from '../core/bom/slots';
import type { AsciiSolid } from '../core/ascii/render';
import { to3mf, toStl } from '../core/design/meshFiles';
import { templateById } from '../core/design/templates';
import { designScriptPath, MATERIALS, type DesignMeta, type MaterialId, type ParamSpec, supportNeed } from '../core/design/types';
import { saveFile } from '../core/pack/save';
import { parseProjectConfig } from '../core/project/template';
import { outlineOf } from './partShapes';
import { useBodySolids, useRobotModel } from './slotModel';
import { deepTheme } from './codeTheme';

function SolidMesh({ solid, color }: { solid: AsciiSolid; color: string }) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(solid.vertices), 3));
    g.setIndex(Array.from(solid.triangles));
    const out = toCreasedNormals(g, 0.5);
    g.dispose();
    return out;
  }, [solid]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} castShadow receiveShadow>
      <meshStandardMaterial color={color} roughness={0.72} metalness={0.02} />
    </mesh>
  );
}

/** Title above and measurements below: the part is framed in the gap between them. */
const TITLE_PX = 118;
const FACTS_PX = 46;

/** Backs the camera off until the whole part fits, whatever shape the panel is. */
function FitCamera({ reach, view }: { reach: number; view: string }) {
  const { camera, size } = useThree();
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    const half = (cam.fov * Math.PI) / 360;
    // In a low, wide panel there is more room beside the title than under it.
    const beside = size.height < 400 && size.width > 420;
    const top = beside ? 34 : TITLE_PX;
    const wide = beside ? 0.52 : 1;
    const clear = Math.max(0.4, (size.height - top - FACTS_PX) / size.height);
    const far = (reach * 1.12) / Math.sin(Math.atan(Math.tan(half) * Math.min(clear, (size.width * wide) / size.height)));
    cam.setViewOffset(size.width, size.height, beside ? -size.width * 0.21 : 0, -(top - FACTS_PX) / 2, size.width, size.height);
    cam.position.set(far * 0.6, far * 0.42, far * 0.68);
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
  }, [camera, view, reach, size.width, size.height]);
  return null;
}

function PartView({ solids, onBed }: { solids: AsciiSolid[]; onBed: boolean }) {
  const box = useMemo(() => {
    const b = new THREE.Box3();
    const p = new THREE.Vector3();
    for (const s of solids) for (let i = 0; i < s.vertices.length; i += 3) b.expandByPoint(p.set(s.vertices[i], s.vertices[i + 1], s.vertices[i + 2]));
    return b;
  }, [solids]);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const reach = Math.max(12, size.length() / 2);
  // Re-frame when the part's overall size changes a lot, not on every slider tick.
  const frame = Math.round(Math.log2(reach) * 3);
  const fitted = 2 ** (frame / 3);
  const far = fitted * 4;
  return (
    <Canvas shadows dpr={[1, 2]} camera={{ fov: 30, near: 1, far: 6000 }} gl={{ alpha: true }}>
      <FitCamera reach={fitted} view={`${frame}-${onBed}`} />
      <hemisphereLight args={['#ffffff', '#9dbab2', 1.5]} />
      <directionalLight position={[far, far * 1.6, far * 0.6]} intensity={2.1} castShadow shadow-mapSize={[1024, 1024]}>
        <orthographicCamera attach="shadow-camera" args={[-reach * 1.4, reach * 1.4, reach * 1.4, -reach * 1.4, 1, far * 5]} />
      </directionalLight>
      <group rotation={[-Math.PI / 2, 0, 0]}>
        <group position={[-centre.x, -centre.y, -centre.z]}>
          {solids.map((s, i) => (
            <SolidMesh key={i} solid={s} color={(s.weight ?? 0) > 0.3 ? '#16292c' : '#f4f1ea'} />
          ))}
          <mesh position={[centre.x, centre.y, box.min.z - 0.1]} receiveShadow>
            <planeGeometry args={[reach * 12, reach * 12]} />
            <shadowMaterial color="#0d2023" opacity={0.18} />
          </mesh>
        </group>
      </group>
      <OrbitControls enablePan={false} autoRotate autoRotateSpeed={0.7} makeDefault />
    </Canvas>
  );
}

const mm = (x: number) => (Math.abs(x - Math.round(x)) < 0.05 ? String(Math.round(x)) : x.toFixed(1));

function ParamControl({ name, spec, value, onChange }: { name: string; spec: ParamSpec; value: number; onChange: (v: number, done: boolean) => void }) {
  if (spec.min === 0 && spec.max === 1 && spec.step === 1) {
    return (
      <label className="switch">
        <input type="checkbox" checked={value >= 1} onChange={(e) => onChange(e.target.checked ? 1 : 0, true)} />
        <span>{spec.label}</span>
      </label>
    );
  }
  return (
    <div className="slider">
      <label htmlFor={`p-${name}`}>{spec.label}</label>
      <span className="slider-number">
        <input
          type="number" aria-label={spec.label} min={spec.min} max={spec.max} step={spec.step} value={value}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && e.target.value !== '') onChange(Math.min(spec.max, Math.max(spec.min, v)), true);
          }}
        />
        {spec.unit && <span className="unit">{spec.unit}</span>}
      </span>
      <input
        id={`p-${name}`} type="range" min={spec.min} max={spec.max} step={spec.step} value={value}
        onChange={(e) => onChange(Number(e.target.value), false)}
      />
    </div>
  );
}

function MadePart({ meta, slots, onClose }: { meta: DesignMeta; slots: Slot[]; onClose: () => void }) {
  const part = useAppStore((s) => s.built[meta.id]);
  const error = useAppStore((s) => s.buildErrors[meta.id]);
  const script = useAppStore((s) => s.files[designScriptPath(meta.id)] ?? '');
  const saveDesign = useAppStore((s) => s.saveDesign);
  const removeDesign = useAppStore((s) => s.removeDesign);
  const fitDesign = useAppStore((s) => s.fitDesign);
  const setSourcing = useAppStore((s) => s.setSourcing);
  const bed = useAppStore((s) => s.files['project.json']);
  const { slots: allSlots } = useRobotModel();
  const [draft, setDraft] = useState(meta);
  const [code, setCode] = useState<string | null>(null);
  const [onBed, setOnBed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(meta);

  // Follow changes made elsewhere (undo, the agent, a motor swap).
  useEffect(() => {
    if (JSON.stringify(meta) !== JSON.stringify(latest.current)) {
      latest.current = meta;
      setDraft(meta);
    }
  }, [meta]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const save = (next: DesignMeta, wait: number, nextScript = code ?? script) => {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      latest.current = next;
      void saveDesign(next, nextScript);
    }, wait);
  };

  const mesh = part ? (onBed ? part.printMesh : part.mesh) : null;
  const solids = useMemo(() => (mesh ? [mesh] : []), [mesh]);
  const material = MATERIALS[draft.material];
  const bedSize = parseProjectConfig(bed).bed;
  const have = slots.length > 0 && slots.every((s) => s.state === 'have');
  const fits = allSlots.filter((s) => s.facet === 'structure' && s.designId !== meta.id);
  const file = async (kind: '3mf' | 'stl') => {
    if (!part) return;
    const bytes = kind === '3mf' ? to3mf(part.printMesh, meta.name) : toStl(part.printMesh);
    await saveFile(`${meta.id}.${kind}`, bytes, kind === '3mf' ? 'model/3mf' : 'model/stl').catch(() => {});
  };

  return (
    <div className="studio">
      <div className="studio-view">
        {part && <PartView solids={solids} onBed={onBed} />}
        <div className="studio-title">
          <button type="button" className="link-btn" onClick={onClose}>
            Back to the robot
          </button>
          <h1>{draft.name}</h1>
          <p>{draft.purpose}</p>
        </div>
        {part && (
          <dl className="facts">
            <div>
              <dt>Size</dt>
              <dd>{part.facts.size.map((x) => mm(x)).join(' x ')} mm</dd>
            </div>
            <div>
              <dt>Weight, about</dt>
              <dd>{part.facts.massG < 10 ? part.facts.massG.toFixed(1) : Math.round(part.facts.massG)} g</dd>
            </div>
            <div>
              <dt>Support</dt>
              <dd className="support">{supportNeed(part.facts)}</dd>
            </div>
          </dl>
        )}
        <div className="studio-toggle" role="group" aria-label="View">
          <button type="button" aria-pressed={!onBed} onClick={() => setOnBed(false)}>On the robot</button>
          <button type="button" aria-pressed={onBed} onClick={() => setOnBed(true)}>On the printer</button>
        </div>
      </div>

      <div className="studio-side">
        {error && <p className="problem">This shape can't be built: {error}</p>}
        {part && part.facts.pieces > 1 && <p className="problem">This part is in {part.facts.pieces} separate pieces.</p>}
        <div className="params">
          {part &&
            Object.entries(part.params).map(([name, spec]) => (
              <ParamControl
                key={name} name={name} spec={spec} value={draft.params[name] ?? part.values[name] ?? spec.value}
                onChange={(v, done) => save({ ...draft, params: { ...draft.params, [name]: v } }, done ? 0 : 90)}
              />
            ))}
        </div>

        <div className="material">
          <label>
            <span>Material</span>
            <select value={draft.material} onChange={(e) => save({ ...draft, material: e.target.value as MaterialId }, 0)}>
              {Object.values(MATERIALS).map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
          </label>
          {!material.solid && (
            <>
              <label>
                <span>Infill %</span>
                <input type="number" min={0} max={100} step={5} value={draft.infill} onChange={(e) => save({ ...draft, infill: Math.min(100, Math.max(0, Number(e.target.value))) }, 250)} />
              </label>
              <label>
                <span>Shell mm</span>
                <input type="number" min={0.4} max={5} step={0.4} value={draft.wall} onChange={(e) => save({ ...draft, wall: Math.min(5, Math.max(0.4, Number(e.target.value))) }, 250)} />
              </label>
            </>
          )}
          <p>{material.hint}</p>
        </div>

        <div className="studio-actions">
          <button type="button" className="btn primary" disabled={!part} onClick={() => void file('3mf')}>Save 3MF</button>
          <button type="button" className="btn" disabled={!part} onClick={() => void file('stl')}>Save STL</button>
          {slots.length > 0 && (
            <button type="button" className="btn" aria-pressed={have} onClick={() => slots.forEach((s) => void setSourcing(s.key, have ? null : 'have'))}>
              {have ? 'Printed' : 'Mark as printed'}
            </button>
          )}
        </div>
        <p className="fine">
          Check it on the real motor before printing the rest. Pockets come from datasheet case sizes; measure the horn screw circle and shaft position. Printer bed: {bedSize.join(' x ')} mm.
        </p>

        {slots.length === 0 && (
          <div className="studio-fit">
            {fits.length > 0 && (
              <label>
                <span>Use it on the robot as</span>
                <select value="" onChange={(e) => e.target.value && void fitDesign(e.target.value, meta.id)}>
                  <option value="">choose a piece</option>
                  {fits.map((s) => (
                    <option key={s.key} value={s.key}>{s.label}</option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="link-btn danger" onClick={() => void removeDesign(meta.id)}>Delete this part</button>
          </div>
        )}

        <details className="studio-code" onToggle={(e) => setCode((e.target as HTMLDetailsElement).open ? script : null)}>
          <summary>Change the shape itself</summary>
          {code !== null && (
            <>
              <CodeMirror
                value={code} theme={deepTheme} extensions={[javascript()]} basicSetup={{ lineNumbers: false, foldGutter: false }}
                onChange={(v) => {
                  setCode(v);
                  save({ ...draft, template: undefined }, 500, v);
                }}
              />
              {templateById(meta.template) === undefined && <p className="fine">This script is your own now.</p>}
            </>
          )}
        </details>
      </div>
    </div>
  );
}

function fitWords(part: PartRecord, need: number | undefined, supply: number | null): { text: string; level: 'good' | 'poor' | '' } {
  if (part.category !== 'actuation') return { text: '', level: '' };
  if (voltageRange(part) && supply === null) {
    const r = voltageRange(part)!;
    return { text: `needs ${r[0] === r[1] ? r[0] : `${r[0]} to ${r[1]}`} V`, level: 'poor' };
  }
  const t = stallTorque(part, supply);
  if (!t) return { text: '', level: '' };
  if (need === undefined || need === 0) return { text: `${t.nm} N·m`, level: '' };
  if (t.nm * COMFORT >= need * SPARE) return { text: `${t.nm} N·m, plenty`, level: 'good' };
  if (t.nm * COMFORT >= need) return { text: `${t.nm} N·m, just enough`, level: '' };
  return t.nm > need ? { text: `${t.nm} N·m, works hard`, level: '' } : { text: `${t.nm} N·m, too weak`, level: 'poor' };
}

function BoughtPart({ slot, onClose }: { slot: Slot; onClose: () => void }) {
  const { slots, parts, manifest } = useRobotModel();
  const assignPart = useAppStore((s) => s.assignPart);
  const setSourcing = useAppStore((s) => s.setSourcing);
  const makePart = useAppStore((s) => s.makePart);
  const newLoosePart = useAppStore((s) => s.newLoosePart);
  const summary = useAppStore((s) => s.summary);
  const working = useAppStore((s) => s.working);
  const part = slot.partId ? partById(parts, slot.partId) : undefined;
  const same = slots.filter((s) => s.partId && s.partId === slot.partId && s.facet === slot.facet);
  const [all, setAll] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const plain = useBodySolids(part ? undefined : slot.body);
  const shape = useMemo(() => (part ? outlineOf(part) : plain.length ? { solids: plain, measured: false } : null), [part, plain]);
  const together = all && same.length > 1;
  const need =
    slot.facet === 'actuator' && summary
      ? Math.max(0, ...(together ? same : [slot]).map((s) => summary.effortPeak[s.name] ?? 0)) || undefined
      : undefined;

  const options = useMemo(() => {
    const base = part ? alternativesFor(parts, part) : slot.facet === 'structure' ? [] : partsInCategory(parts, FACET_CATEGORY[slot.facet as Exclude<SlotFacet, 'structure'>]);
    const rate = (p: PartRecord) => {
      const f = fitWords(p, need, supplyFor(p, manifest, parts));
      return (f.level === 'good' ? 0 : f.level === 'poor' ? 200 : 100) + (p.priceUsd === undefined ? 20 : 0) + (stallTorque(p)?.nm ?? 0);
    };
    return [...base].sort((a, b) => rate(a) - rate(b) || a.name.localeCompare(b.name));
  }, [part, parts, slot.facet, need, manifest]);

  const blocked = slot.state === 'blocked';
  const have = slot.state === 'have';
  const vendored = slot.meshFiles.length > 0;

  return (
    <div className="studio">
      <div className="studio-view">
        {shape && <PartView solids={shape.solids} onBed={false} />}
        <div className="studio-title">
          <button type="button" className="link-btn" onClick={onClose}>
            Back to the robot
          </button>
          <h1>{part?.name ?? slot.label}</h1>
          <p>{part ? part.summary : vendored ? 'This piece comes with the robot model.' : slot.facet === 'structure' ? 'Nobody sells this piece. It is yours to design.' : 'Nothing chosen for this yet.'}</p>
        </div>
        {shape && <p className="studio-caption">{!part ? 'As the simulation has it now' : shape.measured ? 'Outline at datasheet size' : 'Outline only, no size on record'}</p>}
      </div>

      <div className="studio-side">
        {part && (
          <>
            <div className="studio-actions">
              <button type="button" className="btn" aria-pressed={have} onClick={() => void setSourcing(slot.key, have ? null : 'have', together)}>
                {have ? 'I have it' : 'Mark as bought'}
              </button>
              <button type="button" className={`btn${blocked ? ' rust' : ''}`} aria-pressed={blocked} onClick={() => void setSourcing(slot.key, blocked ? null : 'unavailable', together)}>
                {blocked ? "Can't get it" : "I can't get this"}
              </button>
            </div>
            {need !== undefined && (
              <p className="need">
                In this run it needed up to <b>{need.toFixed(2)} N·m</b>.
              </p>
            )}
            <dl className="specs">
              {part.priceUsd !== undefined && (
                <div>
                  <dt>price</dt>
                  <dd>${part.priceUsd}{part.priceNote ? `, ${part.priceNote}` : ''}</dd>
                </div>
              )}
              {Object.entries(part.specs).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            <p className="sources">
              {part.sources.map((s) => (
                <a key={s.url} href={s.url} target="_blank" rel="noreferrer">{s.label}</a>
              ))}
            </p>
          </>
        )}

        {slot.facet === 'structure' && !vendored && (
          <div className="studio-actions">
            <button type="button" className="btn primary" disabled={working !== null} onClick={() => void makePart(slot.key)}>
              Design this piece
            </button>
          </div>
        )}
        {vendored && (
          <p className="fine">
            Its shape is part of the imported model ({slot.meshFiles.join(', ')}). For print files, use the designer's own release rather than the simulation mesh.
          </p>
        )}

        {options.length > 0 && (
          <section className="swap">
            <h2>{part ? (blocked ? 'Use one of these instead' : 'Swap for') : 'Choose a part'}</h2>
            {part && same.length > 1 && (
              <label className="switch">
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
                <span>Change all {same.length} together</span>
              </label>
            )}
            <ul>
              {(showAll ? options : options.slice(0, 6)).map((p) => {
                const fit = fitWords(p, need, supplyFor(p, manifest, parts));
                return (
                  <li key={p.id}>
                    <button type="button" disabled={working !== null} onClick={() => void assignPart(slot.key, p.id, together)}>
                      <span>{p.name}</span>
                      <span className={`fit ${fit.level}`}>{fit.text}</span>
                      <span className="price">{p.priceUsd !== undefined ? `$${p.priceUsd}` : ''}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {options.length > 6 && !showAll && (
              <button type="button" className="link-btn" onClick={() => setShowAll(true)}>
                Show {options.length - 6} more
              </button>
            )}
            {part && motorBody(part) && <p className="fine">The printed parts that touch this motor change shape to fit the one you pick.</p>}
          </section>
        )}
        {blocked && slot.facet !== 'structure' && (
          <section className="swap">
            <h2>Or make something fit</h2>
            <p className="fine">Design a bracket or a case, so a part that isn't in the list can take its place.</p>
            <div className="starters">
              <button type="button" className="chip" onClick={() => void newLoosePart('bracket')}>Motor bracket</button>
              <button type="button" className="chip" onClick={() => void newLoosePart('case')}>Electronics case</button>
              <button type="button" className="chip" onClick={() => void newLoosePart('blank')}>Plain block</button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export function PartStudio() {
  const selected = useAppStore((s) => s.selected);
  const select = useAppStore((s) => s.select);
  const { slots, designs } = useRobotModel();
  const close = () => select(null);
  if (!selected) return null;
  const slot = slots.find((s) => s.key === selected);
  const designId = selected.startsWith('design:') ? selected.slice(7) : slot?.designId;
  const design = designId ? designs.find((d) => d.id === designId) : undefined;
  if (design) return <MadePart key={design.id} meta={design} slots={slots.filter((s) => s.designId === design.id)} onClose={close} />;
  if (slot) return <BoughtPart key={slot.key} slot={slot} onClose={close} />;
  return null;
}
