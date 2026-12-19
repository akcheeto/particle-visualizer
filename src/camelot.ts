// Relative major/minor keys share a number and a swatch. The mode is always printed.
// 4, 5 and 9 are sampled from the supplied Spotify desktop reference.
const colors = [
  '#56D9C8', '#91DB85', '#BCD970', '#DECA73', '#FEA181', '#FF8991',
  '#F488BC', '#E58DE4', '#CB90FF', '#7A91D4', '#67B9ED', '#44D1D9',
];

// Chromatic order from C. A major key shares a slot with the minor a third below it.
const minorSlots = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
const notes: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function camelot(key: string) {
  const raw = key.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const code = /^(1[0-2]|[1-9])([AB])$/i.exec(raw);
  if (code) return { code: raw.toUpperCase(), color: colors[Number(code[1]) - 1] };

  const match = /^([a-g])([#b]?)\s*(maj(?:or)?|min(?:or)?|m)?$/i.exec(raw);
  if (!match) return null;
  const [, note, accidental, mode] = match;
  const pitch = notes[note.toUpperCase()] + (accidental === '#' ? 1 : accidental ? -1 : 0);
  const minor = mode === 'm' || /^min/i.test(mode ?? '');
  const slot = minorSlots[(pitch + (minor ? 12 : 9)) % 12];
  return { code: slot + (minor ? 'A' : 'B'), color: colors[slot - 1] };
}
