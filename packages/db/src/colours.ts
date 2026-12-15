export const TAG_COLOURS = Object.freeze([
  'cinnabar',
  'jaffa',
  'saffron',
  'fern',
  'cornflower',
  'amethyst',
  'rose',
] as const);
export type TagColour = (typeof TAG_COLOURS)[number];
