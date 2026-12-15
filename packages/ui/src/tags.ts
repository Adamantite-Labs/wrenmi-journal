import type { TagColour } from '@wrenmi/api-contract';

export const foldTag = (tag: string): string =>
  tag.normalize('NFC').trim().toLocaleLowerCase('en-US');

export const TAG_COLOUR_CHOICES: readonly { readonly id: TagColour; readonly name: string }[] = [
  { id: 'cinnabar', name: 'Cinnabar' },
  { id: 'jaffa', name: 'Jaffa' },
  { id: 'saffron', name: 'Saffron' },
  { id: 'fern', name: 'Fern' },
  { id: 'cornflower', name: 'Cornflower Blue' },
  { id: 'amethyst', name: 'Amethyst' },
  { id: 'rose', name: 'Brilliant Rose' },
];

export type TagColours = ReadonlyMap<string, TagColour>;

export function tagColoursFrom(byName: Readonly<Record<string, TagColour>>): TagColours {
  return new Map(Object.entries(byName).map(([tag, colour]) => [foldTag(tag), colour]));
}

export const colourOf = (colours: TagColours, tag: string): TagColour | undefined =>
  colours.get(foldTag(tag));
