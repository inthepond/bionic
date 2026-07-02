import { useMemo } from 'react';
import { useAppStore } from '../store';

interface TreeNode {
  kind: 'body' | 'joint' | 'geom' | 'site' | 'actuator' | 'sensor';
  label: string;
  detail?: string;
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
 * it renders whatever the file says, parsed on every edit.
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
    const actuators = Array.from(doc.querySelectorAll('actuator > *')).map((el) => ({
      kind: 'actuator' as const,
      label: el.getAttribute('name') ?? '(actuator)',
      detail: `${el.tagName.toLowerCase()} → ${el.getAttribute('joint') ?? '?'}`,
      children: [],
    }));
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

function Node({ node }: { node: TreeNode }) {
  const row = (
    <span className={`ctree-row kind-${node.kind}`}>
      <span className="ctree-kind">{node.kind}</span>
      <span className="ctree-label">{node.label}</span>
      {node.detail && <span className="ctree-detail">{node.detail}</span>}
    </span>
  );
  if (node.children.length === 0) return <div className="ctree-leaf">{row}</div>;
  return (
    <details open>
      <summary>{row}</summary>
      <div className="ctree-children">
        {node.children.map((c, i) => (
          <Node key={`${c.label}-${i}`} node={c} />
        ))}
      </div>
    </details>
  );
}

export function ComponentTree() {
  const xml = useAppStore((s) => s.files['robot.xml']);
  const parsed = useMemo(() => parseMjcf(xml ?? ''), [xml]);

  return (
    <div className="panel">
      <div className="panel-header">Robot Components</div>
      <div className="panel-body ctree">
        {parsed.error && <div className="ctree-error">{parsed.error}</div>}
        {parsed.bodies.map((b, i) => (
          <Node key={`${b.label}-${i}`} node={b} />
        ))}
        {parsed.actuators.length > 0 && (
          <details open>
            <summary>
              <span className="ctree-row">
                <span className="ctree-kind">group</span>
                <span className="ctree-label">actuation</span>
              </span>
            </summary>
            <div className="ctree-children">
              {parsed.actuators.map((a, i) => (
                <Node key={`${a.label}-${i}`} node={a} />
              ))}
            </div>
          </details>
        )}
        {parsed.sensors.length > 0 && (
          <details open>
            <summary>
              <span className="ctree-row">
                <span className="ctree-kind">group</span>
                <span className="ctree-label">sensing</span>
              </span>
            </summary>
            <div className="ctree-children">
              {parsed.sensors.map((s, i) => (
                <Node key={`${s.label}-${i}`} node={s} />
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
