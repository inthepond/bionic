import { memo, useEffect, useMemo, useState } from 'react';
import { frameOf, renderAscii, type AsciiSolid } from '../core/ascii/render';

export function prefersStill(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** A solid drawn as text. Turns only while `spin` is on, and never for people who prefer stillness. */
export const AsciiPart = memo(function AsciiPart({
  solids, cols, rows, yaw = 32, pitch = 24, spin = false, ghost = false, label,
}: {
  solids: AsciiSolid[];
  cols: number;
  rows: number;
  yaw?: number;
  pitch?: number;
  spin?: boolean;
  ghost?: boolean;
  label: string;
}) {
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!spin || prefersStill()) {
      setTurn(0);
      return;
    }
    const timer = setInterval(() => setTurn((t) => (t + 9) % 360), 90);
    return () => clearInterval(timer);
  }, [spin]);
  const frame = useMemo(() => frameOf(solids), [solids]);
  const text = useMemo(
    () => renderAscii(solids, { cols, rows, yaw: yaw + turn, pitch, frame, ghost }),
    [solids, cols, rows, yaw, pitch, turn, frame, ghost],
  );
  return (
    <pre className="ascii" role="img" aria-label={label}>
      {text}
    </pre>
  );
});

interface Reel {
  cols: number;
  rows: number;
  fps: number;
  frames: string[];
}

let reels: Promise<Record<string, Reel>> | null = null;
const loadReels = () => (reels ??= import('../assets/ascii-robots.json').then((m) => m.default as Record<string, Reel>));

/** A robot family, filmed in text while running its own control script. */
export function AsciiRobot({ family, playing }: { family: string; playing: boolean }) {
  const [reel, setReel] = useState<Reel | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    void loadReels().then((all) => live && setReel(all[family]));
    return () => {
      live = false;
    };
  }, [family]);
  useEffect(() => {
    if (!playing || !reel || prefersStill()) return;
    const timer = setInterval(() => setN((k) => (k + 1) % reel.frames.length), 1000 / reel.fps);
    return () => clearInterval(timer);
  }, [playing, reel]);
  return (
    <pre className="ascii ascii-robot" aria-hidden="true">
      {reel ? reel.frames[n % reel.frames.length] : '\n'.repeat(23)}
    </pre>
  );
}
