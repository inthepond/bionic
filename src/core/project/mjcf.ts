/**
 * A small MJCF reader/patcher that works the same in the browser, workers and
 * Node (no DOMParser). It records where every tag sits in the source text, so
 * edits touch only the attribute they mean to and keep comments and layout.
 */
export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  parent: XmlNode | null;
  /** Start tag, [start, end) in the source text. */
  start: number;
  startEnd: number;
  /** End of the whole element. */
  end: number;
  selfClosing: boolean;
}

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = {
    tag: '#root', attrs: {}, children: [], parent: null, start: 0, startEnd: 0, end: xml.length, selfClosing: false,
  };
  let node = root;
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const close = xml.indexOf('-->', lt);
      if (close === -1) throw new Error('unclosed comment');
      i = close + 3;
      continue;
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const close = xml.indexOf('>', lt);
      if (close === -1) throw new Error('unclosed declaration');
      i = close + 1;
      continue;
    }
    // Find the end of this tag, skipping over quoted attribute values.
    let gt = lt + 1;
    let quote = '';
    for (; gt < xml.length; gt++) {
      const ch = xml[gt];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    if (gt >= xml.length) throw new Error('unclosed tag');
    if (xml[lt + 1] === '/') {
      const tag = xml.slice(lt + 2, gt).trim();
      if (node === root || node.tag !== tag) throw new Error(`unexpected </${tag}>`);
      node.end = gt + 1;
      node = node.parent!;
      i = gt + 1;
      continue;
    }
    const selfClosing = xml[gt - 1] === '/';
    const body = xml.slice(lt + 1, selfClosing ? gt - 1 : gt);
    const tag = /^[^\s/]+/.exec(body)?.[0] ?? '';
    if (!tag) throw new Error('tag without a name');
    const attrs: Record<string, string> = {};
    for (const m of body.slice(tag.length).matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      attrs[m[1]] = unescapeXml(m[3] ?? m[4] ?? '');
    }
    const el: XmlNode = { tag, attrs, children: [], parent: node, start: lt, startEnd: gt + 1, end: gt + 1, selfClosing };
    node.children.push(el);
    if (!selfClosing) node = el;
    i = gt + 1;
  }
  if (node !== root) throw new Error(`<${node.tag}> is never closed`);
  return root;
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function* walk(node: XmlNode): Generator<XmlNode> {
  for (const c of node.children) {
    yield c;
    yield* walk(c);
  }
}

export function find(root: XmlNode, tag: string, name?: string): XmlNode | undefined {
  for (const n of walk(root)) if (n.tag === tag && (name === undefined || n.attrs.name === name)) return n;
  return undefined;
}

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

/** Applies non-overlapping edits, whatever order they come in. */
export function applyEdits(source: string, edits: TextEdit[]): string {
  let out = source;
  for (const e of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

/** Edit that sets (or removes, with null) attributes on one start tag. */
export function setAttrs(source: string, node: XmlNode, attrs: Record<string, string | null>): TextEdit {
  let tag = source.slice(node.start, node.startEnd);
  for (const [key, value] of Object.entries(attrs)) {
    const re = new RegExp(`\\s+${key}\\s*=\\s*("[^"]*"|'[^']*')`);
    if (value === null) tag = tag.replace(re, '');
    else if (re.test(tag)) tag = tag.replace(re, () => ` ${key}="${escapeXml(value)}"`);
    else tag = tag.replace(/\s*(\/?>)$/, (_m, close: string) => ` ${key}="${escapeXml(value)}"${close}`);
  }
  return { start: node.start, end: node.startEnd, text: tag };
}

export function indentOf(source: string, node: XmlNode): string {
  const lineStart = source.lastIndexOf('\n', node.start - 1) + 1;
  return /^[ \t]*/.exec(source.slice(lineStart, node.start))?.[0] ?? '';
}
