import { z } from 'zod';
import { DocId } from './common.js';
import { TagColour } from './entries.js';
import { Icon } from './icons.js';

export const MAX_PINS = 100;
export const MAX_PIN_GROUPS = 20;
export const MAX_PIN_GROUP_NAME = 100;

export const PinKind = z.enum(['entry', 'notebook']);
export type PinKind = z.infer<typeof PinKind>;

export const Pin = z.object({
  docId: DocId,
  kind: PinKind,
  title: z.string(),
});
export type Pin = z.infer<typeof Pin>;

export const PinGroupId = z.string().length(32).regex(/^[0-9a-f]+$/);

export const PinGroup = z.object({
  groupId: PinGroupId,
  name: z.string(),
  open: z.boolean(),
  pins: z.array(Pin),
});
export type PinGroup = z.infer<typeof PinGroup>;

export const PinItem = z.discriminatedUnion('type', [
  Pin.extend({ type: z.literal('pin'), colour: TagColour.nullable() }),
  PinGroup.extend({ type: z.literal('group'), colour: TagColour.nullable(), icon: Icon.nullable().optional() }),
]);
export type PinItem = z.infer<typeof PinItem>;

export const ListPinsResponse = z.object({
  items: z.array(PinItem),
});
export type ListPinsResponse = z.infer<typeof ListPinsResponse>;

export const PinRequest = z.object({
  groupId: PinGroupId.nullable().default(null),
});
export type PinRequest = z.infer<typeof PinRequest>;

export const CreatePinGroupRequest = z.object({
  name: z.string().trim().min(1).max(MAX_PIN_GROUP_NAME),
});
export type CreatePinGroupRequest = z.infer<typeof CreatePinGroupRequest>;

export const UpdatePinGroupRequest = z.object({
  name: z.string().trim().min(1).max(MAX_PIN_GROUP_NAME).optional(),
  open: z.boolean().optional(),
});
export type UpdatePinGroupRequest = z.infer<typeof UpdatePinGroupRequest>;

export const MovePinRequest = z.object({
  subject: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('pin'), docId: DocId }),
    z.object({ kind: z.literal('group'), groupId: PinGroupId }),
  ]),
  groupId: PinGroupId.nullable(),
  before: z.string().length(32).regex(/^[0-9a-f]+$/).nullable(),
});
export type MovePinRequest = z.infer<typeof MovePinRequest>;

export const SetPinColourRequest = z.object({
  subject: MovePinRequest.shape.subject,
  colour: TagColour.nullable(),
});
export type SetPinColourRequest = z.infer<typeof SetPinColourRequest>;

export const SetPinGroupIconRequest = z.object({ groupId: PinGroupId, icon: Icon.nullable() });
export type SetPinGroupIconRequest = z.infer<typeof SetPinGroupIconRequest>;

export const PinRefusal = z.enum([
  'no-such-item',
  'too-many',
  'too-many-groups',
  'no-such-group',
  'name-taken',
  'bad-name',
  'bad-move',
]);
export type PinRefusal = z.infer<typeof PinRefusal>;
