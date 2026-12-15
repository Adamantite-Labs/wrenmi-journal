import { dayText } from './dates.js';
import * as Y from 'yjs';

import {
  FIELDS_MAP,
  MAX_RATING,
  valueFitsType,
  type FieldDefinition,
  type FieldType,
  type FieldValue,
  type Notebook,
  type PlaceValue,
  type WeatherValue,
} from '@wrenmi/api-contract';

export function fieldValuesIn(bodyState: Uint8Array): Record<string, FieldValue> {
  if (bodyState.length === 0) return {};
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bodyState);
  } catch {
    return {};
  }
  return valuesOfDoc(doc);
}

export function valuesOfDoc(doc: Y.Doc): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const [key, value] of doc.getMap(FIELDS_MAP).entries()) {
    if (value !== null && value !== undefined) out[key] = value as FieldValue;
  }
  return out;
}

export function setValueInDoc(doc: Y.Doc, fieldId: string, value: FieldValue | null): void {
  const map = doc.getMap(FIELDS_MAP);
  if (value === null) map.delete(fieldId);
  else map.set(fieldId, value);
}

export const TYPE_LABELS: Readonly<Record<FieldType, string>> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  yesno: 'Yes / no',
  choice: 'Choice from a list',
  rating: 'Rating',
  place: 'Place',
  weather: 'Weather',
};

export function placeWords(place: PlaceValue): string {
  const parts = [place.name, place.street, place.locality, place.region, place.country]
    .map((p) => p?.trim())
    .filter((p, i, all): p is string => p !== undefined && p !== '' && all.indexOf(p) === i);
  if (parts.length > 0) return parts.join(', ');
  if (place.latitude !== undefined && place.longitude !== undefined) {
    return `${place.latitude.toFixed(4)}, ${place.longitude.toFixed(4)}`;
  }
  return '';
}

export function weatherWords(weather: WeatherValue): string {
  return [
    weather.temperatureC === undefined ? null : `${weather.temperatureC.toFixed(1)} °C`,
    weather.conditions?.trim() || null,
    weather.humidity === undefined ? null : `${String(weather.humidity)}% humidity`,
    weather.windKph === undefined ? null : `wind ${weather.windKph.toFixed(0)} km/h`,
    weather.pressureHpa === undefined ? null : `${weather.pressureHpa.toFixed(0)} hPa`,
    weather.moon?.trim() || null,
  ]
    .filter((p): p is string => p !== null && p !== '')
    .join(', ');
}

function dayWords(day: string): string {
  return dayText(day);
}

export function valueWords(field: Pick<FieldDefinition, 'name' | 'type'> | null, value: FieldValue): string {
  if (field === null || !valueFitsType(field.type, value)) {
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  switch (field.type) {
    case 'yesno':
      return value === true ? field.name : `Not ${field.name.toLocaleLowerCase()}`;
    case 'rating': {
      const n = value as number;
      return `${'★'.repeat(n)}${'☆'.repeat(MAX_RATING - n)}`;
    }
    case 'date':
      return dayWords(value as string);
    case 'place':
      return placeWords(value as PlaceValue);
    case 'weather':
      return weatherWords(value as WeatherValue);
    case 'number':
      return (value as number).toLocaleString();
    default:
      return String(value);
  }
}

export function inScope(field: Pick<FieldDefinition, 'scope'>, notebookId: string | null, notebooks: readonly Notebook[]): boolean {
  if (field.scope.kind === 'all') return true;
  const chosen = new Set(field.scope.notebookIds);
  const parents = new Map(notebooks.map((n) => [n.docId, n.parentId]));
  for (let at = notebookId, steps = 0; at !== null && at !== undefined && steps < 16; at = parents.get(at) ?? null, steps += 1) {
    if (chosen.has(at)) return true;
  }
  return false;
}
