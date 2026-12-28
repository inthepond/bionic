import { useMemo } from 'react';
import { frameRef, useAppStore } from '../store';
import { mergedCatalog, partById } from '../catalog';
import type { PartRecord } from '../catalog/types';
import type { AsciiSolid } from '../core/ascii/render';
import { deriveSlots, type Slot, type SlotState } from '../core/bom/slots';
import { designIds, designMetaPath, parseDesignMeta, type DesignMeta } from '../core/design/types';
import { MANIFEST_PATH, parseManifest, type RobotManifest } from '../core/project/manifest';
import { bodySolids } from './partShapes';

export interface PartLine {
  id: string;
  /** Slots this line covers, first one opens it. */
  slots: Slot[];
  state: SlotState;
  title: string;
  detail: string;
  part?: PartRecord;
  design?: DesignMeta;
}

export const STATE_WORDS: Record<SlotState, string> = {
  open: 'Open',
  blocked: "Can't get it",
  make: 'Make',
  buy: 'Buy',
  have: 'Have it',
};

export function useRobotModel(): { slots: Slot[]; parts: PartRecord[]; manifest: RobotManifest; designs: DesignMeta[] } {
  const files = useAppStore((s) => s.files);
  const xml = files['robot.xml'] ?? '';
  const manifestText = files[MANIFEST_PATH];
  const manifest = useMemo(() => parseManifest(manifestText), [manifestText]);
  const slots = useMemo(() => deriveSlots(xml, manifest), [xml, manifest]);
  const parts = useMemo(() => mergedCatalog(files), [files]);
  const designs = useMemo(
    () => designIds(files).map((id) => parseDesignMeta(files[designMetaPath(id)], id)).filter((d): d is DesignMeta => d !== null),
    [files],
  );
  return { slots, parts, manifest, designs };
}

/** The shape a piece has in the simulation right now; empty when it has none. */
export function useBodySolids(body: string | null | undefined): AsciiSolid[] {
  const scene = useAppStore((s) => s.scene);
  const moved = useAppStore((s) => s.tick > 0);
  return useMemo(() => {
    const { xpos, xmat } = frameRef;
    if (!body || !scene || !xpos || !xmat || xpos.length < scene.length * 3) return [];
    return bodySolids(scene, body, xpos, xmat);
    // `moved` turns true with the first pose of a run; later poses don't matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, body, moved]);
}

/** One line per thing to buy or make, however many places it is used. */
export function groupLines(slots: Slot[], parts: PartRecord[], designs: DesignMeta[]): PartLine[] {
  const lines = new Map<string, PartLine>();
  for (const s of slots) {
    const id = s.partId ? `part:${s.partId}:${s.state}` : s.designId ? `design:${s.designId}:${s.state}` : `slot:${s.key}`;
    const line = lines.get(id);
    if (line) {
      line.slots.push(s);
      continue;
    }
    const part = s.partId ? partById(parts, s.partId) : undefined;
    const design = s.designId ? designs.find((d) => d.id === s.designId) : undefined;
    lines.set(id, { id, slots: [s], state: s.state, title: part?.name ?? design?.name ?? s.label, detail: '', part, design });
  }
  const list = [...lines.values()];
  for (const line of list) {
    const names = line.slots.map((s) => s.label.replace(/ motor$/, ''));
    if (line.part) line.detail = names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    else if (line.design) line.detail = line.slots.length > 1 ? 'one print, used in several places' : line.design.purpose;
    else if (line.slots[0].meshFiles.length > 0) line.detail = 'ships with this robot';
    else line.detail = line.slots[0].facet === 'structure' ? 'no design yet' : 'nothing chosen yet';
  }
  return list;
}
