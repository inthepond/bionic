import { useMemo, useState } from 'react';
import { useAppStore } from '../store';
import { shoppingList, type SlotState } from '../core/bom/slots';
import type { AsciiSolid } from '../core/ascii/render';
import { boxSolid } from '../core/ascii/render';
import { PART_TEMPLATES } from '../core/design/templates';
import { familyById, type RobotSpec } from '../core/robots/generate';
import { parseProjectConfig } from '../core/project/template';
import { AsciiPart } from './Ascii';
import { outlineOf } from './partShapes';
import { groupLines, STATE_WORDS, useBodySolids, useRobotModel, type PartLine } from './slotModel';

const BLOCK: AsciiSolid[] = [boxSolid([30, 30, 60])];

function useSolids(line: Pick<PartLine, 'part' | 'design' | 'slots'>): AsciiSolid[] {
  const built = useAppStore((s) => (line.design ? s.built[line.design.id] : undefined));
  const plain = useBodySolids(line.part || line.design ? undefined : line.slots[0]?.body);
  return useMemo(() => {
    if (built) return [built.mesh];
    if (line.part) return outlineOf(line.part).solids;
    return plain.length ? plain : BLOCK;
  }, [built, line.part, plain]);
}

function Row({ line, onOpen, active }: { line: PartLine; onOpen: () => void; active: boolean }) {
  const [hover, setHover] = useState(false);
  const solids = useSolids(line);
  const grams = useAppStore((s) => (line.design ? s.built[line.design.id]?.facts.massG : undefined));
  const right = line.part
    ? line.part.priceUsd !== undefined
      ? `$${(line.part.priceUsd * line.slots.length).toFixed(line.part.priceUsd % 1 ? 2 : 0)}`
      : 'no price'
    : grams !== undefined
      ? `${Math.round(grams * line.slots.length)} g`
      : '';
  return (
    <li>
      <button
        type="button"
        className={`part-row state-${line.state}${active ? ' active' : ''}`}
        onClick={onOpen}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
      >
        <AsciiPart solids={solids} cols={17} rows={9} spin={hover || active} ghost={line.state === 'open'} label="" />
        <span className="part-row-text">
          <span className="part-row-title">
            {line.title}
            {line.slots.length > 1 && <span className="part-row-count"> x {line.slots.length}</span>}
          </span>
          <span className="part-row-detail">{line.detail}</span>
        </span>
        <span className="part-row-end">
          {line.state !== 'make' && line.state !== 'buy' && <span className="state-word">{STATE_WORDS[line.state]}</span>}
          <span className="part-row-value">{right}</span>
        </span>
      </button>
    </li>
  );
}

/** How the robot stands, as colour. No score: rust fades as pieces find a source. */
export function auraStops(states: SlotState[]): string {
  const order: SlotState[] = ['blocked', 'open', 'buy', 'make', 'have'];
  const total = Math.max(1, states.length);
  let at = 0;
  const stops: string[] = [];
  for (const s of order) {
    const n = states.filter((x) => x === s).length;
    if (!n) continue;
    stops.push(`var(--state-${s}) ${((at + n / 2) / total) * 100}%`);
    at += n;
  }
  if (stops.length === 0) return 'var(--hair), var(--hair)';
  return stops.length === 1 ? `${stops[0]}, ${stops[0].replace(/ [\d.]+%$/, ' 100%')}` : stops.join(', ');
}

function Shape() {
  const projectJson = useAppStore((s) => s.files['project.json']);
  const createRobot = useAppStore((s) => s.createRobot);
  const busy = useAppStore((s) => s.agentBusy || s.working !== null);
  const robot = useMemo(() => parseProjectConfig(projectJson).robot, [projectJson]);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const family = robot ? familyById(robot.family) : undefined;
  if (!robot || !family) return null;
  const commit = (key: string, value: number) => {
    setDraft({});
    if (value !== robot.params[key]) void createRobot({ ...(robot as RobotSpec), params: { ...robot.params, [key]: value } });
  };
  return (
    <div className="shape">
      {Object.entries(family.params).map(([key, p]) => {
        const value = draft[key] ?? robot.params[key] ?? p.value;
        if (p.max - p.min === p.step && p.min === 0) {
          return (
            <label key={key} className="switch">
              <input type="checkbox" checked={value >= 1} disabled={busy} onChange={(e) => commit(key, e.target.checked ? 1 : 0)} />
              <span>{p.label}</span>
            </label>
          );
        }
        return (
          <label key={key} className="slider">
            <span>{p.label}</span>
            <output>
              {value}
              {p.unit ? ` ${value === 1 ? p.unit.replace(/s$/, '') : p.unit}` : ''}
            </output>
            <input
              type="range" min={p.min} max={p.max} step={p.step} value={value} disabled={busy}
              onChange={(e) => setDraft({ [key]: Number(e.target.value) })}
              onPointerUp={(e) => commit(key, Number(e.currentTarget.value))}
              onKeyUp={(e) => commit(key, Number(e.currentTarget.value))}
            />
          </label>
        );
      })}
    </div>
  );
}

const SECTIONS: { title: string; states: SlotState[] }[] = [
  { title: 'Needs a decision', states: ['open', 'blocked'] },
  { title: 'Make', states: ['make'] },
  { title: 'Buy', states: ['buy'] },
  { title: 'On your desk', states: ['have'] },
];

export function PartsPanel() {
  const { slots, parts, designs } = useRobotModel();
  const selected = useAppStore((s) => s.selected);
  const select = useAppStore((s) => s.select);
  const newLoosePart = useAppStore((s) => s.newLoosePart);
  const exportPack = useAppStore((s) => s.exportPack);
  const setStarted = useAppStore((s) => s.setStarted);
  const projectJson = useAppStore((s) => s.files['project.json']);
  const built = useAppStore((s) => s.built);
  const config = useMemo(() => parseProjectConfig(projectJson), [projectJson]);
  const [adding, setAdding] = useState(false);

  const lines = useMemo(() => groupLines(slots, parts, designs), [slots, parts, designs]);
  const loose = designs.filter((d) => !slots.some((s) => s.designId === d.id));
  const { totalUsd, unpriced } = shoppingList(slots, parts);
  const grams = slots.reduce((sum, s) => sum + (s.designId ? (built[s.designId]?.facts.massG ?? 0) : 0), 0);
  const name = (config.robot && familyById(config.robot.family)?.name) || (/^[a-z0-9-]+$/.test(config.name) ? config.name.replace(/-/g, ' ') : config.name);

  return (
    <div className="panel parts">
      <header className="parts-head">
        <h1>{name}</h1>
        <button type="button" className="link-btn" onClick={() => setStarted(false)}>
          New robot
        </button>
      </header>
      <div className="aura-strip" style={{ backgroundImage: `linear-gradient(90deg, ${auraStops(slots.map((s) => s.state))})` }} aria-hidden="true" />
      <div className="parts-scroll">
        <Shape />
        {SECTIONS.map(({ title, states }) => {
          const group = lines.filter((l) => states.includes(l.state));
          if (group.length === 0) return null;
          return (
            <section key={title}>
              <h2 className={`state-${group[0].state}`}>
                <span className="state-word">{title}</span>
              </h2>
              <ul>
                {group.map((line) => (
                  <Row key={line.id} line={line} active={line.slots.some((s) => s.key === selected)} onOpen={() => select(line.slots[0].key)} />
                ))}
              </ul>
            </section>
          );
        })}
        <section>
          <h2>{loose.length > 0 ? 'Parts on their own' : 'Anything else'}</h2>
          <ul>
            {loose.map((d) => (
              <Row
                key={d.id}
                line={{ id: d.id, slots: [{ key: `design:${d.id}` } as PartLine['slots'][number]], state: 'make', title: d.name, detail: d.purpose, design: d }}
                active={selected === `design:${d.id}`}
                onOpen={() => select(`design:${d.id}`)}
              />
            ))}
          </ul>
          {adding ? (
            <div className="starters">
              {PART_TEMPLATES.filter((t) => t.standalone).map((t) => (
                <button key={t.id} type="button" className="chip" onClick={() => { setAdding(false); void newLoosePart(t.id); }}>
                  {t.name}
                </button>
              ))}
            </div>
          ) : (
            <button type="button" className="add-part" onClick={() => setAdding(true)}>
              Design a new part
            </button>
          )}
        </section>
      </div>
      <footer className="parts-foot">
        <div>
          {totalUsd > 0 && <b>${totalUsd}</b>}
          {unpriced > 0 && <span>{totalUsd > 0 ? ` + ${unpriced} without a price` : `${unpriced} parts without a price`}</span>}
          {grams > 0 && <span className="parts-foot-print">{Math.round(grams)} g to print</span>}
        </div>
        <button type="button" className="btn primary" onClick={() => void exportPack()}>
          Save build pack
        </button>
      </footer>
    </div>
  );
}
