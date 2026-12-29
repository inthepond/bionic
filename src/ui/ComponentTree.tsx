import { useMemo } from 'react';
import { useAppStore } from '../store';
import { MANIFEST_PATH, parseManifest, type RobotManifest } from '../core/project/manifest';
import { SCENE_PATH, sceneObjects } from '../core/project/scene';
import { buildFeatures } from '../core/spec/features';
import { formatPrice, mergedCatalog, partById } from '../catalog';
import type { PartRecord } from '../catalog/types';

interface TreeNode {
  kind: 'body' | 'joint' | 'geom' | 'site' | 'actuator' | 'sensor' | 'compute';
  label: string;
  detail?: string;
  /** Present on nodes that map to a manifest component ("actuator:elbow"). */
  selectKey?: string;
  children: TreeNode[];
}

function parseBody(el: Element): TreeNode {
  const node: TreeNode = {
    kind: 'body',
    label: el.getAttribute('name') ?? '(unnamed body)',
    children: [],
  };
  for (const child of Array.from(el.children)) {
    const tag = child.tagName.toLowerCase();
    const name = child.getAttribute('name');
    if (tag === 'body') {
      node.children.push(parseBody(child));
    } else if (tag === 'joint' || tag === 'freejoint') {
      node.children.push({
        kind: 'joint',
        label: name ?? '(joint)',
        detail: tag === 'freejoint' ? 'free' : (child.getAttribute('type') ?? 'hinge'),
        children: [],
      });
    } else if (tag === 'geom') {
      node.children.push({
        kind: 'geom',
        label: name ?? '(geom)',
        detail: child.getAttribute('type') ?? 'sphere',
        children: [],
      });
    } else if (tag === 'site') {
      node.children.push({ kind: 'site', label: name ?? '(site)', children: [] });
    }
  }
  return node;
}

/**
 * The component tree is a live view of robot.xml (the MJCF source of truth) —
 * it renders whatever the file says, parsed on every edit. Part assignments
 * come from robot.manifest.json, the sidecar that keeps vendor metadata out
 * of the physics file.
 */
function parseMjcf(xml: string): { bodies: TreeNode[]; actuators: TreeNode[]; sensors: TreeNode[]; error?: string } {
  try {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.querySelector('parsererror')) {
      return { bodies: [], actuators: [], sensors: [], error: 'robot.xml has XML errors' };
    }
    const worldbody = doc.querySelector('worldbody');
    const bodies = worldbody
      ? Array.from(worldbody.children)
          .filter((c) => c.tagName.toLowerCase() === 'body')
          .map(parseBody)
      : [];
    const actuators = Array.from(doc.querySelectorAll('actuator > *')).map((el) => {
      const name = el.getAttribute('name');
      return {
        kind: 'actuator' as const,
        label: name ?? '(actuator)',
        detail: `${el.tagName.toLowerCase()} → ${el.getAttribute('joint') ?? '?'}`,
        selectKey: name ? `actuator:${name}` : undefined,
        children: [],
      };
    });
    const sensors = Array.from(doc.querySelectorAll('sensor > *')).map((el) => ({
      kind: 'sensor' as const,
      label: el.getAttribute('name') ?? '(sensor)',
      detail: el.tagName.toLowerCase(),
      children: [],
    }));
    return { bodies, actuators, sensors };
  } catch {
    return { bodies: [], actuators: [], sensors: [], error: 'failed to parse robot.xml' };
  }
}

function PartBadge({ part }: { part: PartRecord | undefined }) {
  if (!part) return <span className="part-badge part-badge-empty">no part</span>;
  const price = formatPrice(part);
  return (
    <span className="part-badge">
      {part.name}
      {price && <span className="part-badge-price"> {price}</span>}
    </span>
  );
}

function Node({
  node,
  parts,
  manifest,
  selectedKey,
  onSelect,
}: {
  node: TreeNode;
  parts: PartRecord[];
  manifest: RobotManifest;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}) {
  const part = node.selectKey ? partById(parts, manifest.assignments[node.selectKey] ?? '') : undefined;
  const row = (
    <span className={`ctree-row kind-${node.kind}`}>
      <span className="ctree-kind">{node.kind}</span>
      <span className="ctree-label">{node.label}</span>
      {node.detail && <span className="ctree-detail">{node.detail}</span>}
      {node.selectKey && <PartBadge part={part} />}
    </span>
  );
  if (node.selectKey) {
    const key = node.selectKey;
    return (
      <button
        type="button"
        className={`ctree-leaf ctree-selectable${selectedKey === key ? ' selected' : ''}`}
        onClick={() => onSelect(key)}
      >
        {row}
      </button>
    );
  }
  if (node.children.length === 0) return <div className="ctree-leaf">{row}</div>;
  return (
    <details open>
      <summary>{row}</summary>
      <div className="ctree-children">
        {node.children.map((c, i) => (
          <Node key={`${c.label}-${i}`} node={c} parts={parts} manifest={manifest} selectedKey={selectedKey} onSelect={onSelect} />
        ))}
      </div>
    </details>
  );
}

function Group({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <details open>
      <summary>
        <span className="ctree-row">
          <span className="ctree-kind">group</span>
          <span className="ctree-label">{label}</span>
        </span>
      </summary>
      <div className="ctree-children">{children}</div>
    </details>
  );
}

function FeatureRows() {
  const info = useAppStore((s) => s.info);
  const features = useMemo(() => (info ? buildFeatures(info) : null), [info]);
  if (!features) return null;
  const entries = [
    ...Object.entries(features.observation),
    ...Object.entries(features.action),
  ];
  if (entries.length === 0) return null;
  return (
    <Group label="interface">
      {entries.map(([key, spec]) => (
        <div key={key} className="ctree-leaf">
          <span className="ctree-row kind-sensor">
            <span className="ctree-kind">{key.startsWith('action') ? 'action' : 'obs'}</span>
            <span className="ctree-label">{key}</span>
            <span className="ctree-detail" title={spec.names.join(', ')}>
              float64[{spec.shape[0]}]
            </span>
          </span>
        </div>
      ))}
    </Group>
  );
}

/** What stands around the robot, from scene.xml. Pressing one opens it above the robot, where it can be moved. */
function Surroundings() {
  const xml = useAppStore((s) => s.files[SCENE_PATH]);
  const things = useMemo(() => sceneObjects(xml), [xml]);
  if (things.length === 0) return null;
  const { arrange, pick } = useAppStore.getState();
  return (
    <Group label="environment">
      {things.map((t) => (
        <button key={t.name} type="button" className="ctree-leaf ctree-selectable" onClick={() => { arrange(true); pick(t.name); }}>
          <span className="ctree-row">
            <span className="ctree-kind">{t.movable ? 'loose' : 'fixed'}</span>
            <span className="ctree-label">{t.name}</span>
            <span className="ctree-detail">{t.spec?.shape ?? 'by hand'}</span>
          </span>
        </button>
      ))}
    </Group>
  );
}

export function ComponentTree() {
  const files = useAppStore((s) => s.files);
  const selectedKey = useAppStore((s) => s.selected);
  const select = useAppStore((s) => s.select);
  const setView = useAppStore((s) => s.setView);
  const parsed = useMemo(() => parseMjcf(files['robot.xml'] ?? ''), [files]);
  const manifest = useMemo(() => parseManifest(files[MANIFEST_PATH]), [files]);
  const parts = useMemo(() => mergedCatalog(files), [files]);

  // Every non-actuator manifest facet (compute:main, power:main, gripper:...)
  // renders as its own group; actuators attach to their MJCF nodes above.
  const facetGroups = useMemo(() => {
    const groups = new Map<string, TreeNode[]>();
    for (const key of Object.keys(manifest.assignments).sort()) {
      const facet = key.slice(0, key.indexOf(':'));
      if (facet === 'actuator' || facet === '') continue;
      const node: TreeNode = { kind: 'compute', label: key.slice(facet.length + 1), selectKey: key, children: [] };
      groups.set(facet, [...(groups.get(facet) ?? []), node]);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [manifest]);

  // Choosing a part happens at the surface, in the parts list.
  const onSelect = (key: string) => {
    select(key);
    setView('build');
  };

  return (
    <div className="panel">
      <div className="panel-header">Robot model</div>
      <div className="panel-body ctree">
        {parsed.error && <div className="ctree-error">{parsed.error}</div>}
        {parsed.bodies.map((b, i) => (
          <Node key={`${b.label}-${i}`} node={b} parts={parts} manifest={manifest} selectedKey={selectedKey} onSelect={onSelect} />
        ))}
        {parsed.actuators.length > 0 && (
          <Group label="actuation">
            {parsed.actuators.map((a, i) => (
              <Node key={`${a.label}-${i}`} node={a} parts={parts} manifest={manifest} selectedKey={selectedKey} onSelect={onSelect} />
            ))}
          </Group>
        )}
        {parsed.sensors.length > 0 && (
          <Group label="sensing">
            {parsed.sensors.map((s, i) => (
              <Node key={`${s.label}-${i}`} node={s} parts={parts} manifest={manifest} selectedKey={selectedKey} onSelect={onSelect} />
            ))}
          </Group>
        )}
        <FeatureRows />
        {facetGroups.map(([facet, nodes]) => (
          <Group key={facet} label={facet}>
            {nodes.map((c) => (
              <Node key={c.selectKey} node={c} parts={parts} manifest={manifest} selectedKey={selectedKey} onSelect={onSelect} />
            ))}
          </Group>
        ))}
        <Surroundings />
      </div>
    </div>
  );
}
