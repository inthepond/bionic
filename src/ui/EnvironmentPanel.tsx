import { useEffect, useMemo, useRef, useState } from 'react';
import { AROUND } from '../core/agent/surroundings';
import type { ParamSpec } from '../core/design/types';
import { ENVIRONMENTS } from '../core/project/environments';
import { OBSTACLE_SHAPES, SHAPE_INFO, type DimKey, type ObstacleRequest } from '../core/project/obstacles';
import { environmentOf, SCENE_PATH, sceneObjects, type SceneObject } from '../core/project/scene';
import { useAppStore } from '../store';
import { AsciiPart } from './Ascii';
import { OBSTACLE_PICTURES } from './obstaclePictures';
import { ParamControl } from './ParamControl';

const plain = (name: string) => name.replace(/_/g, ' ');
const mm = (metres: number) => Number((metres * 1000).toFixed(1));

type Field = DimKey | 'x' | 'y' | 'turn' | 'mass';

/** A slider that always reaches the value it shows, even one set by hand or by an AI. */
const range = (label: string, value: number, min: number, max: number, step: number, unit?: string): ParamSpec => ({
  label, value, min: Math.min(min, value), max: Math.max(max, value), step, unit,
});

function sizeSpec(thing: SceneObject, key: DimKey): ParamSpec {
  const d = SHAPE_INFO[thing.spec!.shape].dims[key]!;
  const now = thing.spec!.size[key]!;
  if (key === 'grip') return range(d.label, now, d.min, d.max, 0.01);
  return range(d.label, mm(now), mm(d.min), mm(d.max), d.max > 0.3 ? 5 : d.max > 0.05 ? 1 : 0.5, 'mm');
}

/** Place, size and weight of the one thing that is picked. Changes are saved a moment after the last touch. */
function PickedThing({ thing }: { thing: SceneObject }) {
  const editEnvironment = useAppStore((s) => s.editEnvironment);
  const pick = useAppStore((s) => s.pick);
  const [draft, setDraft] = useState<Partial<Record<Field, number>>>({});
  const waiting = useRef<Partial<Record<Field, number>>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const latest = useRef(thing);
  latest.current = thing;
  const { spec, name } = thing;

  const save = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const w = waiting.current;
    waiting.current = {};
    const { x, y, turn, mass, ...sizes } = w;
    const change: ObstacleRequest = { name };
    const at = latest.current.pos;
    if (x !== undefined || y !== undefined) change.pos = [x !== undefined ? x / 1000 : at[0], y !== undefined ? y / 1000 : at[1]];
    if (turn !== undefined) change.turn_deg = turn;
    if (mass !== undefined) change.mass_kg = mass / 1000;
    const size = Object.entries(sizes).map(([k, v]) => [k, k === 'grip' ? v : v / 1000]);
    if (size.length > 0) change.size = Object.fromEntries(size) as Record<string, number>;
    if (Object.keys(change).length === 1) return;
    // Once saved the file has the value, unless the slider has moved on.
    void editEnvironment(`change ${plain(name)}`, { change: [change] }).then(() =>
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => w[k as Field] !== v))),
    );
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  // Leaving in the middle of a change keeps the change.
  useEffect(() => () => {
    if (timer.current) saveRef.current();
  }, []);
  useEffect(() => {
    top.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const set = (key: Field) => (value: number) => {
    setDraft((d) => ({ ...d, [key]: value }));
    waiting.current[key] = value;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => saveRef.current(), 220);
  };
  const control = (key: Field, p: ParamSpec) => <ParamControl key={key} name={`thing-${key}`} spec={p} value={draft[key] ?? p.value} onChange={set(key)} />;

  return (
    <div className="arrange-thing" ref={top}>
      <div className="arrange-line">
        <h3>{plain(name)}</h3>
        <button type="button" className="link-btn" onClick={() => pick(null)}>Done</button>
      </div>
      {spec
        ? (Object.keys(SHAPE_INFO[spec.shape].dims) as DimKey[]).map((k) => control(k, sizeSpec(thing, k)))
        : <p className="fine">Written by hand, so its shape is changed in scene.xml.</p>}
      {control('x', range('Forward', mm(thing.pos[0]), -1500, 1500, 5, 'mm'))}
      {control('y', range('To the left', mm(thing.pos[1]), -1500, 1500, 5, 'mm'))}
      {spec?.shape !== 'ball' && spec?.shape !== 'post' && control('turn', range('Turned', thing.turn, 0, 355, 5, 'deg'))}
      {spec && SHAPE_INFO[spec.shape].canMove && (
        <>
          <label className="switch">
            <input type="checkbox" checked={spec.loose} onChange={(e) => void editEnvironment(`change ${plain(name)}`, { change: [{ name, movable: e.target.checked }] })} />
            <span>The robot can push it</span>
          </label>
          {spec.loose && control('mass', range('Weight', mm(spec.mass), 5, 1000, 5, 'g'))}
        </>
      )}
      <button type="button" className="link-btn danger" onClick={() => void editEnvironment(`remove ${plain(name)}`, { remove: [name] })}>Remove it</button>
    </div>
  );
}

function Describe() {
  const [text, setText] = useState('');
  const busy = useAppStore((s) => s.agentBusy);
  const { sendChat, setMobileTab } = useAppStore.getState();
  return (
    <form
      className="arrange-ask"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim() || busy) return;
        // On a phone the answer is on another tab.
        if (matchMedia('(max-width: 880px)').matches) setMobileTab('agent');
        void sendChat(`${AROUND} ${text.trim()}`);
        setText('');
      }}
    >
      <label htmlFor="arrange-ask">Or describe it</label>
      <div>
        <input id="arrange-ask" value={text} disabled={busy} placeholder="two loose crates and a ramp" enterKeyHint="send" onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn" disabled={busy || !text.trim()}>Ask</button>
      </div>
    </form>
  );
}

/** Opens the panel, and says what is around the robot now. */
export function EnvironmentButton() {
  const open = useAppStore((s) => s.arranging);
  const xml = useAppStore((s) => s.files[SCENE_PATH]);
  const ready = useAppStore((s) => s.scene !== null);
  const count = useMemo(() => sceneObjects(xml).length, [xml]);
  if (open || !ready) return null;
  return (
    <button type="button" className="arrange-open" onClick={() => useAppStore.getState().arrange(true)}>
      Environment
      {count > 0 && <span>{ENVIRONMENTS.find((e) => e.id === environmentOf(xml))?.label ?? `${count} ${count === 1 ? 'thing' : 'things'}`}</span>}
    </button>
  );
}

/** What stands around the robot: shapes to add, ready-made places, and whatever is there now. Takes the place of the parts list. */
export function EnvironmentPanel() {
  const open = useAppStore((s) => s.arranging);
  const picked = useAppStore((s) => s.picked);
  const xml = useAppStore((s) => s.files[SCENE_PATH]);
  const busy = useAppStore((s) => s.agentBusy);
  const { arrange, pick, editEnvironment } = useAppStore.getState();
  const things = useMemo(() => sceneObjects(xml), [xml]);
  const place = useMemo(() => environmentOf(xml), [xml]);
  const thing = things.find((t) => t.name === picked);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('input:not([type="range"]), textarea, .cm-editor')) return;
      const { picked: name } = useAppStore.getState();
      if (e.key === 'Escape') {
        if (name) pick(null);
        else arrange(false);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && name) {
        e.preventDefault();
        void editEnvironment(`remove ${plain(name)}`, { remove: [name] });
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, arrange, pick, editEnvironment]);

  if (!open) return null;
  return (
    <section className="arrange" aria-label="Environment">
      <div className="arrange-line">
        <h2>Environment</h2>
        <button type="button" className="link-btn" onClick={() => arrange(false)}>Close</button>
      </div>
      <p className="fine">Press a shape to add it. Drag it to move it.</p>
      <ul className="arrange-shapes">
        {OBSTACLE_SHAPES.map((shape) => (
          <li key={shape}>
            <button type="button" disabled={busy} data-shape={shape} title={SHAPE_INFO[shape].hint} onClick={() => void editEnvironment(`add a ${shape}`, { add: [{ shape }] })}>
              <AsciiPart solids={OBSTACLE_PICTURES[shape]} cols={20} rows={9} label="" />
              {SHAPE_INFO[shape].label}
            </button>
          </li>
        ))}
      </ul>
      {thing ? (
        <PickedThing key={thing.name} thing={thing} />
      ) : (
        <>
          <div className="arrange-group">
            <h3>Ready-made</h3>
            <div className="starters">
              {ENVIRONMENTS.map((e) => (
                <button
                  key={e.id} type="button" className="chip" disabled={busy} aria-pressed={place === e.id} title={e.hint}
                  onClick={() => void editEnvironment(`the ${e.label.toLowerCase()}`, { preset: e.id })}
                >
                  {e.label}
                </button>
              ))}
            </div>
            {things.length > 0 && <p className="fine">Picking one replaces what is there. Undo brings it back.</p>}
          </div>
          {things.length > 0 && (
            <div className="arrange-group">
              <div className="arrange-line">
                <h3>There now</h3>
                <button type="button" className="link-btn danger" disabled={busy} onClick={() => void editEnvironment('clear the floor', { preset: 'empty' })}>Remove everything</button>
              </div>
              <div className="starters arrange-things">
                {things.map((t) => (
                  <button key={t.name} type="button" className="chip" disabled={busy} onClick={() => pick(t.name)}>{plain(t.name)}</button>
                ))}
              </div>
            </div>
          )}
          <Describe />
        </>
      )}
    </section>
  );
}
