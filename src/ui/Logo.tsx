import { logoWord, WORD_BOX } from './logoShapes';

/** The name, drawn. It takes its colours from where it sits. */
export function Logo() {
  return <svg className="logo" viewBox={WORD_BOX} role="img" aria-label="bionic" dangerouslySetInnerHTML={{ __html: logoWord('currentColor', 'var(--accent)') }} />;
}
