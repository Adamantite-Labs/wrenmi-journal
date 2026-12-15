import { useId, useState, type FormEvent } from 'react';

import {
  MAX_RATING,
  valueFitsType,
  type FieldDefinition,
  type FieldValue,
  type Notebook,
  type PlaceValue,
  type WeatherValue,
} from '@wrenmi/api-contract';

import { inScope, valueWords } from './fields.js';
import { MarkIcon } from './icons.js';

export function EntryFields({
  fields,
  values,
  notebookId,
  notebooks,
  onChange,
  onManage,
}: {
  fields: readonly FieldDefinition[];
  values: Readonly<Record<string, FieldValue>>;
  notebookId: string | null;
  notebooks: readonly Notebook[];
  onChange: (fieldId: string, value: FieldValue | null) => void;
  onManage?: () => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const byId = new Map(fields.map((f) => [f.fieldId, f]));
  const shown = [
    ...fields.filter((f) => values[f.fieldId] !== undefined).map((f) => f.fieldId),
    ...Object.keys(values).filter((id) => !byId.has(id)),
  ];
  const addable = fields.filter((f) => values[f.fieldId] === undefined && inScope(f, notebookId, notebooks));
  if (shown.length === 0 && fields.length === 0) return null;

  const editing = open === null ? null : { fieldId: open, field: byId.get(open) ?? null };

  return (
    <div className="entry-fields">
      <ul className="entry-field-row" aria-label="Fields">
        {shown.map((fieldId) => {
          const field = byId.get(fieldId) ?? null;
          const words = valueWords(field, values[fieldId]!);
          const dim = field !== null && !inScope(field, notebookId, notebooks);
          return (
            <li key={fieldId}>
              <button
                type="button"
                className={['entry-field', dim ? 'out-of-scope' : '', open === fieldId ? 'on' : ''].join(' ').trim()}
                aria-expanded={open === fieldId}
                aria-label={`${field?.name ?? 'Deleted field'}: ${words}${dim ? ', not used in this notebook' : ''}`}
                title={field === null ? 'This field was deleted' : dim ? `${field.name} · not used in this notebook` : field.name}
                onClick={() => {
                  setAdding(false);
                  setOpen(open === fieldId ? null : fieldId);
                }}
              >
                {field === null ? words : <FieldShown name={field.name} icon={field.icon ?? null} showName={field.showName === true} words={words} />}
              </button>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            className="link entry-field-add"
            aria-expanded={adding}
            onClick={() => {
              setOpen(null);
              setAdding(!adding);
            }}
          >
            + Add field
          </button>
        </li>
      </ul>

      {adding && (
        <div className="entry-field-menu" role="group" aria-label="Add a field">
          {addable.length === 0 ? (
            <p className="hint">{fields.length === 0 ? 'No fields yet.' : 'Every field has a value here.'}</p>
          ) : (
            <ul>
              {addable.map((field) => (
                <li key={field.fieldId}>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setAdding(false);
                      setOpen(field.fieldId);
                    }}
                  >
                    {field.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {onManage !== undefined && (
            <button type="button" className="link" onClick={onManage}>
              Manage fields…
            </button>
          )}
        </div>
      )}

      {editing !== null && (
        <FieldValueEditor
          key={editing.fieldId}
          field={editing.field}
          value={values[editing.fieldId] ?? null}
          onDone={(value) => {
            if (value !== undefined) onChange(editing.fieldId, value);
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

type Draft = Record<string, string>;

const PLACE_PARTS: ReadonlyArray<readonly [keyof PlaceValue, string, 'text' | 'number']> = [
  ['name', 'Name', 'text'],
  ['street', 'Street', 'text'],
  ['locality', 'Town or city', 'text'],
  ['region', 'Region', 'text'],
  ['country', 'Country', 'text'],
  ['latitude', 'Latitude', 'number'],
  ['longitude', 'Longitude', 'number'],
];

const WEATHER_PARTS: ReadonlyArray<readonly [keyof WeatherValue, string, 'text' | 'number']> = [
  ['conditions', 'Conditions', 'text'],
  ['temperatureC', 'Temperature (°C)', 'number'],
  ['humidity', 'Humidity (%)', 'number'],
  ['windKph', 'Wind (km/h)', 'number'],
  ['pressureHpa', 'Pressure (hPa)', 'number'],
  ['moon', 'Moon', 'text'],
];

function draftOf(value: FieldValue | null): Draft {
  if (value === null || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, String(v)]));
}

function structured(draft: Draft, parts: ReadonlyArray<readonly [string, string, 'text' | 'number']>): Record<string, string | number> | null {
  const out: Record<string, string | number> = {};
  for (const [key, , kind] of parts) {
    const typed = draft[key]?.trim() ?? '';
    if (typed === '') continue;
    out[key] = kind === 'number' ? Number(typed) : typed;
  }
  return Object.keys(out).length === 0 ? null : out;
}

export function FieldValueEditor({
  field,
  value,
  onDone,
}: {
  field: FieldDefinition | null;
  value: FieldValue | null;
  onDone: (value: FieldValue | null | undefined) => void;
}) {
  const id = useId();
  const [text, setText] = useState(value === null || typeof value === 'object' ? '' : String(value));
  const [draft, setDraft] = useState<Draft>(() => draftOf(value));
  const [problem, setProblem] = useState<string | null>(null);

  if (field === null) {
    return (
      <div className="entry-field-editor" role="group" aria-label="Deleted field">
        <p className="hint">This value’s field was deleted. The value is kept until you remove it.</p>
        <div className="entry-field-actions">
          <button type="button" className="secondary" onClick={() => onDone(undefined)}>
            Close
          </button>
          <button type="button" className="link danger" onClick={() => onDone(null)}>
            Remove
          </button>
        </div>
      </div>
    );
  }

  const parts = field.type === 'place' ? PLACE_PARTS : field.type === 'weather' ? WEATHER_PARTS : null;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    let next: FieldValue | null;
    if (parts !== null) {
      next = structured(draft, parts);
    } else if (field.type === 'number' || field.type === 'rating') {
      next = text.trim() === '' ? null : Number(text);
    } else if (field.type === 'yesno') {
      next = text === '' ? null : text === 'true';
    } else {
      next = text.trim() === '' ? null : text.trim();
    }
    if (next !== null && !valueFitsType(field.type, next)) {
      setProblem(field.type === 'rating' ? `Choose from 1 to ${String(MAX_RATING)}.` : 'That is not a value this field holds.');
      return;
    }
    onDone(next);
  };

  return (
    <form className="entry-field-editor" aria-label={field.name} onSubmit={submit}>
      {parts !== null ? (
        <fieldset>
          <legend>{field.name}</legend>
          <div className="entry-field-parts">
            {parts.map(([key, label, kind]) => (
              <label key={key}>
                <span>{label}</span>
                <input
                  type={kind === 'number' ? 'number' : 'text'}
                  step="any"
                  value={draft[key] ?? ''}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
        </fieldset>
      ) : field.type === 'yesno' ? (
        <fieldset>
          <legend>{field.name}</legend>
          {[
            ['true', 'Yes'],
            ['false', 'No'],
          ].map(([v, label]) => (
            <label key={v} className="radio">
              <input type="radio" name={`${id}-yesno`} value={v} checked={text === v} onChange={() => setText(v!)} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      ) : field.type === 'rating' ? (
        <fieldset>
          <legend>{field.name}</legend>
          <div className="entry-field-rating">
            {Array.from({ length: MAX_RATING }, (_, i) => String(i + 1)).map((n) => (
              <label key={n} className="radio">
                <input type="radio" name={`${id}-rating`} value={n} checked={text === n} onChange={() => setText(n)} />
                <span aria-label={`${n} of ${String(MAX_RATING)}`}>{'★'.repeat(Number(n))}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : field.type === 'choice' ? (
        <label>
          <span>{field.name}</span>
          <select value={text} onChange={(e) => setText(e.target.value)}>
            <option value="">—</option>
            {[...field.options, ...(text !== '' && !field.options.includes(text) ? [text] : [])].map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <label>
          <span>{field.name}</span>
          {field.type === 'text' ? (
            <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} />
          ) : (
            <input
              type={field.type === 'date' ? 'date' : 'number'}
              step="any"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
        </label>
      )}
      {problem !== null && (
        <p className="field-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="entry-field-actions">
        <button type="submit" className="primary">
          Done
        </button>
        <button type="button" className="secondary" onClick={() => onDone(undefined)}>
          Cancel
        </button>
        {value !== null && (
          <button type="button" className="link danger" onClick={() => onDone(null)}>
            Remove
          </button>
        )}
      </div>
    </form>
  );
}

export function FieldShown({
  name,
  icon,
  showName,
  words,
}: {
  readonly name: string;
  readonly icon: string | null;
  readonly showName: boolean;
  readonly words: string;
}) {
  return (
    <span className="field-shown">
      {icon !== null && <MarkIcon icon={icon} size={14} />}
      {showName && <span className="field-shown-name">{name}:</span>}
      <span className="field-shown-value">{words}</span>
    </span>
  );
}
