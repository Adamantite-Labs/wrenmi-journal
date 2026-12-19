import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';

import {
  FieldType,
  MAX_FIELDS,
  type CreateFieldRequest,
  type FieldDefinition,
  type FieldRefusal,
  type FieldScope,
  type FieldUsageResponse,
  type ListFieldsResponse,
  type ListNotebooksResponse,
  type Notebook,
} from '@wrenmi/api-contract';

import { FieldShown } from './EntryFields.js';
import { TYPE_LABELS } from './fields.js';
import { MarkIcon } from './icons.js';
import { FailMark, Toast } from './Toast.js';
import { IconPicker } from './IconPicker.js';
import { indentOf } from './indent.js';
import { ApiCallError, call, type Transport } from './transport.js';
import { T } from './terms.js';
import { BinIcon } from './BinIcon.js';

function refusalWords(error: unknown): string {
  if (error instanceof ApiCallError && error.code === 'FIELD_REFUSED') {
    const reasons: Record<FieldRefusal, string> = {
      'no-such-field': 'That field was deleted. The list has been read again.',
      'name-taken': 'Another field already has that name.',
      'in-use': 'Entries have values for this field, so its type can’t change. Remove those values first.',
      'no-options': 'Add at least one choice.',
      'too-many': `A ${T.journal} can have up to ${String(MAX_FIELDS)} fields.`,
      'bad-order': 'The list changed. Try again.',
    };
    return reasons[error.detail as FieldRefusal] ?? 'That change could not be made.';
  }
  return 'That change could not be made. Try again in a moment.';
}

function flatTree(notebooks: readonly Notebook[]): { notebook: Notebook; depth: number }[] {
  const out: { notebook: Notebook; depth: number }[] = [];
  const walk = (parent: string | null, depth: number): void => {
    for (const notebook of notebooks.filter((n) => n.parentId === parent && n.role === null)) {
      out.push({ notebook, depth });
      if (depth < 3) walk(notebook.docId, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function scopeWords(scope: FieldScope, notebooks: readonly Notebook[]): string {
  if (scope.kind === 'all') return 'Every notebook';
  const names = scope.notebookIds
    .map((id) => notebooks.find((n) => n.docId === id)?.title)
    .filter((name): name is string => name !== undefined);
  return names.length === 0 ? 'No notebook' : `In ${names.join(', ')}`;
}

export function FieldsSettings({ transport }: { transport: Transport }) {
  const [fields, setFields] = useState<readonly FieldDefinition[] | null>(null);
  const [notebooks, setNotebooks] = useState<readonly Notebook[]>([]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [problem, setProblemState] = useState<{ readonly text: string; readonly at: string } | null>(null);
  const [told, setTold] = useState(0);
  const setProblem = (text: string | null, at = 'list'): void => {
    setProblemState(text === null ? null : { text, at });
    if (text !== null) setTold((n) => n + 1);
  };
  const problemAt = (at: string): string | null => (problem?.at === at ? problem.text : null);
  const [deleting, setDeleting] = useState<{ field: FieldDefinition; entries: number } | null>(null);
  const [removing, setRemoving] = useState(false);

  const reload = useCallback(async () => {
    const [got, books] = await Promise.all([
      call<ListFieldsResponse>(transport, 'GET', '/fields'),
      call<ListNotebooksResponse>(transport, 'GET', '/notebooks'),
    ]);
    setFields(got.fields);
    setNotebooks(books.notebooks);
  }, [transport]);

  useEffect(() => {
    void reload().catch(() => setProblem('The fields could not be read.'));
  }, [reload]);

  const attempt = async (run: () => Promise<unknown>, at = 'list'): Promise<boolean> => {
    setProblem(null);
    try {
      await run();
      await reload();
      return true;
    } catch (error) {
      setProblem(refusalWords(error), at);
      await reload().catch(() => undefined);
      return false;
    }
  };

  const save = (order: string[]): void => {
    if (fields === null) return;
    setFields(order.map((id) => fields.find((f) => f.fieldId === id)!));
    void attempt(() => call(transport, 'PUT', '/fields/order', { fieldIds: order }));
  };

  const move = (index: number, by: -1 | 1): void => {
    if (fields === null) return;
    const order = fields.map((f) => f.fieldId);
    const [taken] = order.splice(index, 1);
    order.splice(index + by, 0, taken!);
    save(order);
  };

  const [dragged, setDraggedState] = useState<string | null>(null);
  const draggedNow = useRef<string | null>(null);
  const setDragged = (id: string | null): void => {
    draggedNow.current = id;
    setDraggedState(id);
  };
  const [over, setOver] = useState<{ readonly fieldId: string; readonly after: boolean } | null>(null);
  const drop = (target: string, after: boolean): void => {
    const moving = draggedNow.current;
    if (fields === null || moving === null || moving === target) return;
    const order = fields.map((f) => f.fieldId).filter((id) => id !== moving);
    order.splice(order.indexOf(target) + (after ? 1 : 0), 0, moving);
    if (order.every((id, i) => id === fields[i]!.fieldId)) return;
    save(order);
  };
  const half = (event: DragEvent<HTMLElement>): boolean => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2;
  };

  if (fields === null) return <p className="hint">{problem?.text ?? 'Loading…'}</p>;

  return (
    <div className="fields-settings">
      {problemAt('list') !== null && (
        <p className="field-problem" role="alert">
          {problemAt('list')}
        </p>
      )}
      {problem !== null && (
        <Toast key={told} tone="bad" mark={<FailMark />} title="Not saved" lifeMs={10_000} corner>
          <span>{problem.text}</span>
        </Toast>
      )}
      {fields.length === 0 && editing !== 'new' && <p className="hint">No fields yet.</p>}
      <ul className="fields-list" aria-label="Fields">
        {fields.map((field, index) => (
          <li
            key={field.fieldId}
            className={[
              'fields-item',
              dragged === field.fieldId ? 'dragging' : '',
              over?.fieldId === field.fieldId ? (over.after ? 'over-after' : 'over-before') : '',
            ]
              .filter(Boolean)
              .join(' ')}
            draggable={editing === null}
            onDragStart={(event) => {
              event.dataTransfer.setData('text/plain', field.name);
              event.dataTransfer.effectAllowed = 'move';
              setDragged(field.fieldId);
            }}
            onDragOver={(event) => {
              if (draggedNow.current === null) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              const after = half(event);
              if (over?.fieldId !== field.fieldId || over.after !== after) setOver({ fieldId: field.fieldId, after });
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((was) => (was?.fieldId === field.fieldId ? null : was));
            }}
            onDrop={(event) => {
              event.preventDefault();
              drop(field.fieldId, half(event));
              setDragged(null);
              setOver(null);
            }}
            onDragEnd={() => {
              setDragged(null);
              setOver(null);
            }}
          >
            {editing === field.fieldId ? (
              <FieldForm
                field={field}
                notebooks={notebooks}
                problem={problemAt(field.fieldId)}
                onCancel={() => {
                  setProblem(null);
                  setEditing(null);
                }}
                onSave={async (request) => {
                  if (await attempt(() => call(transport, 'PATCH', `/fields/${field.fieldId}`, request), field.fieldId)) setEditing(null);
                }}
              />
            ) : (
              <>
                <span className="fields-grip" aria-hidden="true" title="Drag to move">
                  ⠿
                </span>
                <span className="fields-name">
                  <span className="choice-label">
                    {field.icon != null && <MarkIcon icon={field.icon} size={16} />}
                    {field.name}
                  </span>
                  <span className="hint">
                    {TYPE_LABELS[field.type]}
                    {field.type === 'choice' ? `: ${field.options.join(', ')}` : ''} · {scopeWords(field.scope, notebooks)}
                  </span>
                </span>
                <span className="fields-actions">
                  <button
                    type="button"
                    className="link"
                    aria-label={`Move ${field.name} up`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="link"
                    aria-label={`Move ${field.name} down`}
                    disabled={index === fields.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    ↓
                  </button>
                  <button type="button" className="link" onClick={() => setEditing(field.fieldId)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="link danger"
                    onClick={() =>
                      void call<FieldUsageResponse>(transport, 'GET', `/fields/${field.fieldId}/usage`)
                        .then((usage) => setDeleting({ field, entries: usage.entries }))
                        .catch((error: unknown) => setProblem(refusalWords(error)))
                    }
                  >
                    Delete
                  </button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>

      {editing === 'new' ? (
        <FieldForm
          field={null}
          notebooks={notebooks}
          problem={problemAt('new')}
          onCancel={() => {
            setProblem(null);
            setEditing(null);
          }}
          onSave={async (request) => {
            if (await attempt(() => call(transport, 'POST', '/fields', request), 'new')) setEditing(null);
          }}
        />
      ) : (
        <button type="button" className="secondary" disabled={fields.length >= MAX_FIELDS} onClick={() => setEditing('new')}>
          Add field
        </button>
      )}

      {deleting !== null && (
        <div className="scrim">
          <div className="ingest-prompt card" role="dialog" aria-modal="true" aria-label={`Delete the field ${deleting.field.name}`}>
            <h2 className="confirm-title">Delete the field “{deleting.field.name}”?</h2>
            <p>
              {deleting.entries === 0
                ? 'No entry has a value for it.'
                : `${String(deleting.entries)} ${deleting.entries === 1 ? 'entry has a value' : 'entries have a value'} for it, counting any in the trash. The ${deleting.entries === 1 ? 'value is' : 'values are'} removed; the entries are kept.`}
            </p>
            <p className="warn">This cannot be undone.</p>
            <div className="row modal-actions">
              <button type="button" className="secondary" data-escape disabled={removing} onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                autoFocus
                disabled={removing}
                onClick={() => {
                  const { field } = deleting;
                  setRemoving(true);
                  void attempt(() => call(transport, 'DELETE', `/fields/${field.fieldId}`)).finally(() => {
                    setRemoving(false);
                    setDeleting(null);
                  });
                }}
              >
                <BinIcon />
                {removing ? 'Deleting…' : 'Delete field'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const EXAMPLES: Partial<Record<FieldType, string>> = {
  text: 'calm',
  number: '7',
  date: '1 May 2026',
  yesno: 'Yes',
  rating: '★★★★',
  place: 'Lisbon',
  weather: 'Sunny',
};

function FieldForm({
  field,
  notebooks,
  problem,
  onSave,
  onCancel,
}: {
  field: FieldDefinition | null;
  notebooks: readonly Notebook[];
  problem: string | null;
  onSave: (request: CreateFieldRequest) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(field?.name ?? '');
  const [type, setType] = useState<FieldType>(field?.type ?? 'text');
  const [options, setOptions] = useState((field?.options ?? []).join('\n'));
  const [scope, setScope] = useState<FieldScope>(field?.scope ?? { kind: 'all' });
  const [showName, setShowName] = useState(field?.showName === true);
  const [icon, setIcon] = useState<string | null>(field?.icon ?? null);
  const [picking, setPicking] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = new Set(scope.kind === 'notebooks' ? scope.notebookIds : []);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const list = options
      .split('\n')
      .map((o) => o.trim())
      .filter((o, i, all) => o !== '' && all.indexOf(o) === i);
    setBusy(true);
    void onSave({ name, type, options: type === 'choice' ? list : [], scope, showName, icon }).finally(() => setBusy(false));
  };

  return (
    <form className="field-form" aria-label={field === null ? 'New field' : `Edit ${field.name}`} onSubmit={submit}>
      <label>
        <span>Name</span>
        <input value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        <span>Type</span>
        <select value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {FieldType.options.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </label>
      {type === 'choice' && (
        <label>
          <span>Choices, one per line</span>
          <textarea rows={4} value={options} onChange={(e) => setOptions(e.target.value)} />
        </label>
      )}
      <fieldset>
        <legend>On an entry</legend>
        <label className="checkbox">
          <input type="checkbox" checked={showName} onChange={(e) => setShowName(e.target.checked)} />
          <span>Show the name</span>
        </label>
        <p className="hint field-shown-hint">
          Shows <FieldShown name={name.trim() === '' ? 'Mood' : name.trim()} icon={icon} showName={showName} words={EXAMPLES[type] ?? options.split('\n').find((o) => o.trim() !== '')?.trim() ?? 'calm'} />
        </p>
        <div className="field-icon-row">
          <span className="field-label">Icon</span>
          <button
            type="button"
            className="secondary field-icon-choose"
            aria-label={icon === null ? 'Choose an icon' : 'Change the icon'}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              setPicking({ x: box.left, y: box.bottom });
            }}
          >
            {icon === null ? 'Choose…' : <MarkIcon icon={icon} size={18} />}
          </button>
          {icon !== null && (
            <button type="button" className="link" onClick={() => setIcon(null)}>
              No icon
            </button>
          )}
        </div>
        {picking !== null && (
          <IconPicker
            at={picking}
            forName={name.trim() === '' ? 'this field' : name.trim()}
            current={icon}
            onChoose={(chosen) => {
              setIcon(chosen);
              setPicking(null);
            }}
            onClose={() => setPicking(null)}
          />
        )}
      </fieldset>
      <fieldset>
        <legend>Offered in</legend>
        <label className="radio">
          <input type="radio" name="field-scope" checked={scope.kind === 'all'} onChange={() => setScope({ kind: 'all' })} />
          <span>Every notebook</span>
        </label>
        <label className="radio">
          <input
            type="radio"
            name="field-scope"
            checked={scope.kind === 'notebooks'}
            disabled={notebooks.length === 0}
            onChange={() =>
              setScope({ kind: 'notebooks', notebookIds: chosen.size > 0 ? [...chosen] : notebooks.slice(0, 1).map((n) => n.docId) })
            }
          />
          <span>Chosen notebooks, and the notebooks inside them</span>
        </label>
        {scope.kind === 'notebooks' && (
          <ul className="field-scope-list">
            {flatTree(notebooks).map(({ notebook, depth }) => (
              <li key={notebook.docId} style={{ paddingInlineStart: `${String(indentOf(depth) * 1.25)}rem` }}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={chosen.has(notebook.docId)}
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(notebook.docId);
                      else next.delete(notebook.docId);
                      setScope(next.size === 0 ? { kind: 'all' } : { kind: 'notebooks', notebookIds: [...next] });
                    }}
                  />
                  <span>{notebook.title}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      {problem !== null && (
        <p className="field-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="entry-field-actions">
        <button type="submit" className="primary" disabled={busy || name.trim() === ''}>
          {field === null ? 'Add field' : 'Save'}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
