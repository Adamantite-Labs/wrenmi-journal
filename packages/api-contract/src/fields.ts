import { z } from 'zod';

import { Icon } from './icons.js';
import { DocId } from './common.js';

export const FieldType = z.enum(['text', 'number', 'date', 'yesno', 'choice', 'rating', 'place', 'weather']);
export type FieldType = z.infer<typeof FieldType>;

export const MAX_FIELD_NAME = 80;
export const MAX_FIELD_OPTIONS = 50;
export const MAX_FIELD_OPTION = 80;
export const MAX_FIELDS = 100;
export const MAX_FIELD_TEXT = 2000;
export const MAX_RATING = 5;

export const FieldRole = z.enum(['todo', 'done', 'due']);
export type FieldRole = z.infer<typeof FieldRole>;

export const FieldScope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('notebooks'), notebookIds: z.array(DocId).min(1).max(200) }),
]);
export type FieldScope = z.infer<typeof FieldScope>;

const FieldName = z.string().trim().min(1).max(MAX_FIELD_NAME);
const FieldOptions = z.array(z.string().trim().min(1).max(MAX_FIELD_OPTION)).max(MAX_FIELD_OPTIONS);

export const FieldDefinition = z.object({
  fieldId: DocId,
  name: z.string(),
  type: FieldType,
  options: z.array(z.string()),
  scope: FieldScope,
  role: FieldRole.nullable().optional(),
  showName: z.boolean().optional(),
  icon: Icon.nullable().optional(),
  position: z.int(),
  createdAt: z.int(),
  updatedAt: z.int(),
});
export type FieldDefinition = z.infer<typeof FieldDefinition>;

export const ListFieldsResponse = z.object({ fields: z.array(FieldDefinition) });
export type ListFieldsResponse = z.infer<typeof ListFieldsResponse>;

export const CreateFieldRequest = z.object({
  name: FieldName,
  type: FieldType,
  options: FieldOptions.default([]),
  scope: FieldScope.default({ kind: 'all' }),
  showName: z.boolean().optional(),
  icon: Icon.nullable().optional(),
});
export type CreateFieldRequest = z.input<typeof CreateFieldRequest>;

export const UpdateFieldRequest = z
  .object({
    name: FieldName.optional(),
    type: FieldType.optional(),
    options: FieldOptions.optional(),
    scope: FieldScope.optional(),
    showName: z.boolean().optional(),
    icon: Icon.nullable().optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), { message: 'no change was given' });
export type UpdateFieldRequest = z.infer<typeof UpdateFieldRequest>;

export const OrderFieldsRequest = z.object({ fieldIds: z.array(DocId).max(MAX_FIELDS) });
export type OrderFieldsRequest = z.infer<typeof OrderFieldsRequest>;

export const FieldRolesResponse = z.object({ todo: DocId, done: DocId, due: DocId });
export type FieldRolesResponse = z.infer<typeof FieldRolesResponse>;

export const FieldUsageResponse = z.object({ entries: z.int().nonnegative() });
export type FieldUsageResponse = z.infer<typeof FieldUsageResponse>;

export const FieldRefusal = z.enum(['no-such-field', 'name-taken', 'in-use', 'no-options', 'too-many', 'bad-order']);
export type FieldRefusal = z.infer<typeof FieldRefusal>;

const Text = z.string().max(MAX_FIELD_TEXT);
const Finite = z.number().finite();

export const PlaceValue = z
  .object({
    name: Text.optional(),
    street: Text.optional(),
    locality: Text.optional(),
    region: Text.optional(),
    country: Text.optional(),
    latitude: Finite.min(-90).max(90).optional(),
    longitude: Finite.min(-180).max(180).optional(),
  })
  .strict();
export type PlaceValue = z.infer<typeof PlaceValue>;

export const WeatherValue = z
  .object({
    conditions: Text.optional(),
    temperatureC: Finite.optional(),
    humidity: Finite.min(0).max(100).optional(),
    windKph: Finite.min(0).optional(),
    pressureHpa: Finite.min(0).optional(),
    moon: Text.optional(),
  })
  .strict();
export type WeatherValue = z.infer<typeof WeatherValue>;

export const DateValue = z.string().regex(/^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/);

export const FieldValue = z.union([z.string().max(MAX_FIELD_TEXT), Finite, z.boolean(), PlaceValue, WeatherValue]);
export type FieldValue = z.infer<typeof FieldValue>;

export function valueFitsType(type: FieldType, value: unknown): boolean {
  switch (type) {
    case 'text':
    case 'choice':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'rating':
      return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_RATING;
    case 'date':
      return DateValue.safeParse(value).success;
    case 'yesno':
      return typeof value === 'boolean';
    case 'place':
      return PlaceValue.safeParse(value).success;
    case 'weather':
      return WeatherValue.safeParse(value).success;
  }
}

export const FieldValuesPatch = z.record(DocId, FieldValue.nullable());
export type FieldValuesPatch = z.infer<typeof FieldValuesPatch>;

export const FIELDS_MAP = 'fields';
