import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Pin, PinItem, TagColour } from '@wrenmi/api-contract';

import { EntryIcon, NotebookIcon } from './marks.js';
import { MarkIcon, type IconSubject } from './icons.js';
import { PIN_WORDS } from './pin-words.js';
import { TAG_COLOUR_CHOICES } from './tags.js';

type Group = Extract<PinItem, { type: 'group' }>;

export type PinMove = {
  readonly subject: { readonly kind: 'pin'; readonly docId: string } | { readonly kind: 'group'; readonly groupId: string };
  readonly groupId: string | null;
  readonly before: string | null;
};

export function pinGroupsOf(items: readonly PinItem[]): readonly Group[] {
  return items.filter((item): item is Group => item.type === 'group');
}

export function pinnedIdsOf(items: readonly PinItem[]): ReadonlySet<string> {
  return new Set(items.flatMap((item) => (item.type === 'pin' ? [item.docId] : item.pins.map((pin) => pin.docId))));
}

export type PinColourSubject = PinMove['subject'];

export function pinPlaceOf(
  items: readonly PinItem[],
  docId: string,
): { readonly group: string | null; readonly colour: TagColour | null } | null {
  for (const item of items) {
    if (item.type === 'pin' && item.docId === docId) return { group: null, colour: item.colour };
    if (item.type === 'group' && item.pins.some((pin) => pin.docId === docId)) return { group: item.name, colour: item.colour };
  }
  return null;
}

const idOf = (item: PinItem): string => (item.type === 'pin' ? item.docId : item.groupId);

export function stepOf(siblings: readonly string[], id: string, by: -1 | 1): { before: string | null } | null {
  const at = siblings.indexOf(id);
  if (at < 0) return null;
  if (by === -1) return at === 0 ? null : { before: siblings[at - 1]! };
  if (at === siblings.length - 1) return null;
  return { before: at + 2 < siblings.length ? siblings[at + 2]! : null };
}

export const BOOKMARK_MARK = (
  <svg className="bookmark-mark" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6.5 4.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16l-5.5-4-5.5 4Z" />
  </svg>
);

export function PinMenuItems({
  docId,
  pinned,
  groups,
  onPin,
  onUnpin,
  close,
}: {
  docId: string;
  pinned: boolean;
  groups: readonly Group[];
  onPin: (docId: string, groupId: string | null) => void;
  onUnpin: (docId: string) => void;
  close: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (pinned) {
    return (
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          close();
          onUnpin(docId);
        }}
      >
        {PIN_WORDS.Unpin}
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          close();
          onPin(docId, null);
        }}
      >
        {PIN_WORDS.Pin}
      </button>
      {groups.length > 0 && (
        <Branch label={PIN_WORDS.PinTo} open={open} setOpen={setOpen}>
          {groups.map((group, i) => (
            <button
              type="button"
              role="menuitem"
              key={group.groupId}
              autoFocus={i === 0}
              onClick={() => {
                close();
                onPin(docId, group.groupId);
              }}
            >
              {group.name}
            </button>
          ))}
        </Branch>
      )}
    </>
  );
}

export function PinBranch({
  docId,
  pinned,
  groups,
  onPin,
  onUnpin,
  close,
  open,
  setOpen,
}: {
  docId: string;
  pinned: boolean;
  groups: readonly Group[];
  onPin: (docId: string, groupId: string | null) => void;
  onUnpin: (docId: string) => void;
  close: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const item = (label: string, act: () => void, first = false, key?: string) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      autoFocus={first}
      onClick={() => {
        close();
        act();
      }}
    >
      {label}
    </button>
  );
  if (pinned) return item(PIN_WORDS.Unpin, () => onUnpin(docId));
  if (groups.length === 0) return item(PIN_WORDS.Pin, () => onPin(docId, null));
  return (
    <Branch label={PIN_WORDS.Pin} open={open} setOpen={setOpen}>
      {item(PIN_WORDS.NoGroup, () => onPin(docId, null), true)}
      {groups.map((group) => item(group.name, () => onPin(docId, group.groupId), false, group.groupId))}
    </Branch>
  );
}

export function Branch({
  label,
  open,
  setOpen,
  className = 'sub-menu',
  disabled = false,
  mark,
  children,
}: {
  label: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  disabled?: boolean;
  mark?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const list = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<{ readonly left: boolean; readonly up: number }>({ left: false, up: 0 });
  useLayoutEffect(() => {
    if (!open || disabled || list.current === null) {
      setPlace({ left: false, up: 0 });
      return;
    }
    const box = list.current.getBoundingClientRect();
    const item = list.current.parentElement?.getBoundingClientRect();
    const left = box.right > window.innerWidth - 8 && (item?.left ?? 0) - box.width > 8;
    const up = Math.max(0, box.bottom - (window.innerHeight - 8));
    setPlace((was) => (was.left === left && was.up === up ? was : { left, up }));
  }, [open, disabled]);
  return (
    <div className="menu-branch">
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open && !disabled}
        disabled={disabled}
        className={open && !disabled ? 'open' : ''}
        onMouseEnter={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {mark}
        {label}
        <span className="menu-more" aria-hidden="true">
          ›
        </span>
      </button>
      {open && !disabled && (
        <div
          ref={list}
          className={`tree-menu ${className}${place.left ? ' to-left' : ''}`}
          style={place.up === 0 ? undefined : { marginTop: `-${String(place.up)}px` }}
          role="menu"
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              (event.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
            }
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function EntryPin({
  place,
  groups,
  onPin,
  onUnpin,
}: {
  place: { readonly group: string | null; readonly colour: TagColour | null } | null;
  groups: readonly Group[];
  onPin: (groupId: string | null) => void;
  onUnpin: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node) === true) return;
      setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  if (place !== null) {
    return (
      <div className="entry-pin-group">
        <button
          type="button"
          className="entry-pin-badge"
          data-testid="entry-pin-badge"
          data-colour={place.colour ?? undefined}
          aria-pressed="true"
          title={PIN_WORDS.TipOn}
          onClick={onUnpin}
        >
          {BOOKMARK_MARK}
          {place.group === null ? (
            PIN_WORDS.Marked
          ) : (
            <>
              <span className="sr-only">{`${PIN_WORDS.Marked} in`}</span> {place.group}
            </>
          )}
        </button>
      </div>
    );
  }

  return (
    <div className="entry-pin-group" ref={ref}>
      <button type="button" className="entry-pin" aria-pressed="false" title={PIN_WORDS.TipOff} onClick={() => onPin(null)}>
        {BOOKMARK_MARK}
        {PIN_WORDS.Pin}
      </button>
      {groups.length > 0 && (
        <button
          type="button"
          className="entry-pin entry-pin-more"
          aria-label={PIN_WORDS.PinTo}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
        >
          <span aria-hidden="true">▾</span>
        </button>
      )}
      {open && (
        <div className="tree-menu dropdown from-start" role="menu" aria-label={PIN_WORDS.PinTo}>
          {groups.map((group, i) => (
            <button
              type="button"
              role="menuitem"
              key={group.groupId}
              autoFocus={i === 0}
              onClick={() => {
                setOpen(false);
                onPin(group.groupId);
              }}
            >
              {group.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

type Menu =
  | { readonly kind: 'heading'; readonly x: number; readonly y: number }
  | { readonly kind: 'pin'; readonly pin: Pin; readonly groupId: string | null; readonly x: number; readonly y: number }
  | { readonly kind: 'group'; readonly group: Group; readonly x: number; readonly y: number };

type Dragging = { readonly kind: 'pin'; readonly docId: string } | { readonly kind: 'group'; readonly groupId: string };

export function Pinned({
  items,
  open,
  selected,
  onGo,
  onUnpin,
  onMove,
  onCreateGroup,
  onRenameGroup,
  onFoldGroup,
  onDeleteGroup,
  onColour,
  iconOf,
  onChooseIcon,
}: {
  items: readonly PinItem[];
  open: string | null;
  selected: string | null;
  onGo: (pin: Pin) => void;
  onUnpin: (docId: string) => void;
  onMove: (move: PinMove) => void;
  onCreateGroup: (name: string) => Promise<string | null>;
  onRenameGroup: (groupId: string, name: string) => Promise<string | null>;
  onFoldGroup: (groupId: string, open: boolean) => void;
  onDeleteGroup: (groupId: string) => void;
  onColour: (subject: PinColourSubject, colour: TagColour | null) => void;
  iconOf?: (pin: Pin) => string | null;
  onChooseIcon?: (subject: IconSubject, at: { readonly x: number; readonly y: number }) => void;
}) {
  const [shown, setShown] = useState(true);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [branch, setBranchTo] = useState<'move' | 'colour' | null>(null);
  const branchOf = (which: 'move' | 'colour') => ({
    open: branch === which,
    setOpen: (open: boolean) => setBranchTo(open ? which : null),
  });
  const [naming, setNaming] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (menu === null) return;
    setBranchTo(null);
    const away = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node) === true) return;
      setMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [menu]);

  const groups = pinGroupsOf(items);
  if (pinnedIdsOf(items).size === 0 && naming === null) return null;

  const topIds = items.map(idOf);
  const siblingsOf = (groupId: string | null): readonly string[] =>
    groupId === null ? topIds : (groups.find((g) => g.groupId === groupId)?.pins.map((p) => p.docId) ?? []);

  const commitName = async (): Promise<void> => {
    const clean = name.trim();
    if (naming === null) return;
    if (clean === '') {
      setNaming(null);
      return;
    }
    const said = naming === 'new' ? await onCreateGroup(clean) : await onRenameGroup(naming, clean);
    setRefusal(said);
    if (said === null) {
      setNaming(null);
      setName('');
    }
  };

  const nameField = (label: string) => (
    <div className="tree-naming">
      <label className="sr-only" htmlFor="pin-group-name">
        {label}
      </label>
      <input
        id="pin-group-name"
        autoFocus
        value={name}
        placeholder="Group name"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commitName();
          if (e.key === 'Escape') {
            setNaming(null);
            setRefusal(null);
          }
        }}
        onBlur={() => void commitName()}
      />
    </div>
  );

  const dropOnPin = (target: Pin, groupId: string | null): PinMove | null => {
    if (dragging === null) return null;
    if (dragging.kind === 'pin') {
      return dragging.docId === target.docId ? null : { subject: dragging, groupId, before: target.docId };
    }
    return { subject: dragging, groupId: null, before: groupId ?? target.docId };
  };
  const dropOnGroup = (group: Group): PinMove | null => {
    if (dragging === null) return null;
    if (dragging.kind === 'pin') return { subject: dragging, groupId: group.groupId, before: null };
    return dragging.groupId === group.groupId ? null : { subject: dragging, groupId: null, before: group.groupId };
  };

  const dropProps = (key: string, move: () => PinMove | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (move() === null) return;
      event.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((was) => (was === key ? null : was)),
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      const wanted = move();
      setOver(null);
      setDragging(null);
      if (wanted !== null) onMove(wanted);
    },
  });

  const pinRow = (pin: Pin, groupId: string | null, colour: TagColour | null = null) => {
    const label = pin.title === '' ? (pin.kind === 'entry' ? 'Untitled' : 'Unnamed notebook') : pin.title;
    const here = pin.kind === 'entry' ? open === pin.docId : selected === pin.docId && open === null;
    return (
      <li
        key={pin.docId}
        className={['pinned-pin', over === pin.docId ? 'over' : '', colour !== null ? 'tinted' : ''].filter(Boolean).join(' ')}
        data-colour={colour ?? undefined}
        {...dropProps(pin.docId, () => dropOnPin(pin, groupId))}
      >
        <button
          type="button"
          className={here ? 'pinned-row on' : 'pinned-row'}
          aria-current={here ? 'true' : undefined}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData('text/plain', label);
            event.dataTransfer.effectAllowed = 'move';
            setDragging({ kind: 'pin', docId: pin.docId });
          }}
          onDragEnd={() => {
            setDragging(null);
            setOver(null);
          }}
          onClick={() => onGo(pin)}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ kind: 'pin', pin, groupId, x: event.clientX, y: event.clientY });
          }}
        >
          <span className="pinned-mark" aria-hidden="true">
            <MarkIcon icon={iconOf?.(pin)} fallback={pin.kind === 'entry' ? <EntryIcon /> : <NotebookIcon />} />
          </span>
          <span className="pinned-name">{label}</span>
          <span className="sr-only">{pin.kind === 'entry' ? ', entry' : ', notebook'}</span>
        </button>
      </li>
    );
  };

  const groupRow = (group: Group) => (
    <li
      key={group.groupId}
      className={group.colour !== null ? 'pinned-group tinted' : 'pinned-group'}
      data-testid="pinned-group"
      data-colour={group.colour ?? undefined}
    >
      {naming === group.groupId ? (
        nameField(`New name for ${group.name}`)
      ) : (
        <div
          className={over === group.groupId ? 'pinned-group-head over' : 'pinned-group-head'}
          {...dropProps(group.groupId, () => dropOnGroup(group))}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ kind: 'group', group, x: event.clientX, y: event.clientY });
          }}
        >
          <button
            type="button"
            className="pinned-group-name"
            aria-expanded={group.open}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData('text/plain', group.name);
              event.dataTransfer.effectAllowed = 'move';
              setDragging({ kind: 'group', groupId: group.groupId });
            }}
            onDragEnd={() => {
              setDragging(null);
              setOver(null);
            }}
            onClick={() => onFoldGroup(group.groupId, !group.open)}
          >
            <span className="pinned-twisty" aria-hidden="true">
              {group.open ? '⌄' : '›'}
            </span>
            <MarkIcon icon={group.icon} size={14} />
            <span className="pinned-name">{group.name}</span>
          </button>
        </div>
      )}
      {group.open && (
        <ul className="pinned pinned-in-group" aria-label={group.name}>
          {group.pins.map((pin) => pinRow(pin, group.groupId))}
        </ul>
      )}
    </li>
  );

  const step = (id: string, groupId: string | null, by: -1 | 1, subject: PinMove['subject']) => {
    const to = stepOf(siblingsOf(groupId), id, by);
    return to === null ? null : () => onMove({ subject, groupId, before: to.before });
  };

  const moveItems = (moves: readonly [string, (() => void) | null][]) =>
    moves.map(([label, act]) =>
      act === null ? null : (
        <button
          type="button"
          role="menuitem"
          key={label}
          onClick={() => {
            setMenu(null);
            act();
          }}
        >
          {label}
        </button>
      ),
    );

  const looseColourOf = (docId: string): TagColour | null => {
    const found = items.find((item) => item.type === 'pin' && item.docId === docId);
    return found?.type === 'pin' ? found.colour : null;
  };

  const colourBranch = (label: string, subject: PinColourSubject, current: TagColour | null) => (
    <Branch label={label} className="colour-menu" {...branchOf('colour')}>
      {TAG_COLOUR_CHOICES.map((choice, i) => (
        <button
          type="button"
          role="menuitemradio"
          key={choice.id}
          aria-checked={current === choice.id}
          autoFocus={i === 0}
          onClick={() => {
            setMenu(null);
            onColour(subject, choice.id);
          }}
        >
          <span className="swatch" data-colour={choice.id} aria-hidden="true" />
          {choice.name}
        </button>
      ))}
      <button
        type="button"
        role="menuitemradio"
        className="no-colour"
        aria-checked={current === null}
        onClick={() => {
          setMenu(null);
          onColour(subject, null);
        }}
      >
        <span className="swatch" aria-hidden="true" />
        No colour
      </button>
    </Branch>
  );

  const startNewGroup = () => {
    setMenu(null);
    setShown(true);
    setName('');
    setRefusal(null);
    setNaming('new');
  };

  return (
    <div className="shelf pinned-shelf">
      <h2
        className="shelf-head"
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ kind: 'heading', x: event.clientX, y: event.clientY });
        }}
      >
        <button type="button" className="shelf-name" aria-expanded={shown} onClick={() => setShown((was) => !was)}>
          <span className="shelf-label">{PIN_WORDS.Pinned}</span>
        </button>
        <button type="button" className="shelf-add" aria-label="Add a group" title="New group" onClick={startNewGroup}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none"
               stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5.5v13M5.5 12h13" />
          </svg>
        </button>
      </h2>
      {shown && (
        <ul
          className={over === 'end' ? 'pinned over-end' : 'pinned'}
          aria-label={PIN_WORDS.Pinned}
          onDragOver={(event) => {
            if (dragging === null || event.target !== event.currentTarget) return;
            event.preventDefault();
            setOver('end');
          }}
          onDrop={(event) => {
            if (dragging === null || event.target !== event.currentTarget) return;
            event.preventDefault();
            const subject = dragging;
            setOver(null);
            setDragging(null);
            onMove({ subject, groupId: null, before: null });
          }}
        >
          {items.map((item) => (item.type === 'pin' ? pinRow(item, null, item.colour) : groupRow(item)))}
        </ul>
      )}
      {naming === 'new' && nameField('Name for the new group')}
      {refusal !== null && (
        <p className="tree-refusal" role="status">
          {refusal}
        </p>
      )}
      {menu !== null && (
        <div
          ref={menuRef}
          className="tree-menu"
          role="menu"
          aria-label={menu.kind === 'pin' ? (menu.pin.title === '' ? PIN_WORDS.Pinned : menu.pin.title) : menu.kind === 'group' ? menu.group.name : PIN_WORDS.Pinned}
          style={{ left: `${String(menu.x)}px`, top: `${String(menu.y)}px` }}
        >
          {menu.kind === 'heading' && (
            <button
              type="button"
              role="menuitem"
              autoFocus
              onClick={startNewGroup}
            >
              New group
            </button>
          )}
          {menu.kind === 'group' && (
            <>
              <button
                type="button"
                role="menuitem"
                autoFocus
                onClick={() => {
                  setMenu(null);
                  setName(menu.group.name);
                  setRefusal(null);
                  setNaming(menu.group.groupId);
                }}
              >
                Rename
              </button>
              {moveItems([
                ['Move up', step(menu.group.groupId, null, -1, { kind: 'group', groupId: menu.group.groupId })],
                ['Move down', step(menu.group.groupId, null, 1, { kind: 'group', groupId: menu.group.groupId })],
              ])}
              {colourBranch('Change colour to', { kind: 'group', groupId: menu.group.groupId }, menu.group.colour)}
              {onChooseIcon !== undefined && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    onChooseIcon(
                      { kind: 'group', groupId: menu.group.groupId, name: menu.group.name, current: menu.group.icon ?? null },
                      menu,
                    );
                  }}
                >
                  {menu.group.icon == null ? 'Add icon…' : 'Change icon…'}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="danger"
                onClick={() => {
                  setMenu(null);
                  onDeleteGroup(menu.group.groupId);
                }}
              >
                Delete group
              </button>
            </>
          )}
          {menu.kind === 'pin' && (
            <>
              {moveItems([
                ['Move up', step(menu.pin.docId, menu.groupId, -1, { kind: 'pin', docId: menu.pin.docId })],
                ['Move down', step(menu.pin.docId, menu.groupId, 1, { kind: 'pin', docId: menu.pin.docId })],
              ])}
              {(groups.length > (menu.groupId === null ? 0 : 1) || menu.groupId !== null) && (
                <Branch label="Move to group" {...branchOf('move')}>
                  {menu.groupId !== null && (
                    <button
                      type="button"
                      role="menuitem"
                      autoFocus
                      onClick={() => {
                        setMenu(null);
                        onMove({ subject: { kind: 'pin', docId: menu.pin.docId }, groupId: null, before: null });
                      }}
                    >
                      Out of the group
                    </button>
                  )}
                  {groups
                    .filter((group) => group.groupId !== menu.groupId)
                    .map((group, i) => (
                      <button
                        type="button"
                        role="menuitem"
                        key={group.groupId}
                        autoFocus={menu.groupId === null && i === 0}
                        onClick={() => {
                          setMenu(null);
                          onMove({ subject: { kind: 'pin', docId: menu.pin.docId }, groupId: group.groupId, before: null });
                        }}
                      >
                        {group.name}
                      </button>
                    ))}
                </Branch>
              )}
              {menu.groupId === null
                ? colourBranch('Change colour to', { kind: 'pin', docId: menu.pin.docId }, looseColourOf(menu.pin.docId))
                : colourBranch('Change group colour to', { kind: 'group', groupId: menu.groupId }, groups.find((g) => g.groupId === menu.groupId)?.colour ?? null)}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  onUnpin(menu.pin.docId);
                }}
              >
                {PIN_WORDS.Unpin}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
