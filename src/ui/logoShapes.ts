/**
 * The logo as SVG markup. Letters are 19-unit strokes on a baseline of 112;
 * the b is an outline: a link 26 wide, joined to a motor boss of radius 34.
 */
export const MARK_BOX = '10 6 104 114';
export const WORD_BOX = '10 6 392 114';

export function logoMark(ink: string, eye: string): string {
  return (
    `<path fill="${ink}" fill-rule="evenodd" d="M18 27a13 13 0 0 1 26 0v12.43a9 9 0 0 0 12.98 8.07A34 34 0 1 1 72 112H31a13 13 0 0 1-13-13Z` +
    `M26.2 27a4.8 4.8 0 1 0 9.6 0a4.8 4.8 0 1 0-9.6 0ZM56 78a16 16 0 1 0 32 0a16 16 0 1 0-32 0Z"/>` +
    `<circle cx="72" cy="78" r="9.2" fill="${eye}"/>`
  );
}

export function logoWord(ink: string, eye: string): string {
  return (
    logoMark(ink, eye) +
    `<g fill="none" stroke="${ink}" stroke-width="19" stroke-linecap="round">` +
    '<path d="M128.5 53.5v49"/><circle cx="183" cy="78" r="24.5"/>' +
    '<path d="M239.5 102.5V53.5M239.5 74a20.5 20.5 0 0 1 41 0v28.5"/><path d="M312.5 53.5v49"/>' +
    '<path d="M385.2 61.6a24.5 24.5 0 1 0 0 32.8"/></g>' +
    `<g fill="${ink}"><circle cx="128.5" cy="25" r="11.2"/><circle cx="312.5" cy="25" r="11.2"/><path d="M239.5 44H260v10h-20.5z"/></g>`
  );
}
