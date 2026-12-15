import { useEffect, type RefObject } from 'react';

import { isMac } from './shortcuts.js';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"]';
const MENU_ITEM = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';

function shown(element: Element): boolean {
  return (element as HTMLElement).getClientRects().length > 0 && !element.closest('[hidden], [aria-hidden="true"]');
}

export function focusables(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && shown(element) && !element.closest('[inert]'),
  );
}

interface Layer {
  readonly element: HTMLElement;
  readonly returnTo: HTMLElement | null;
}

function firstStop(dialog: HTMLElement): HTMLElement | null {
  const asked = dialog.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
  if (asked !== null && shown(asked)) return asked;
  const all = focusables(dialog);
  return (
    all.find((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && (e as HTMLInputElement).type !== 'checkbox') ??
    all.find((e) => !/close|dismiss/i.test(e.getAttribute('aria-label') ?? '')) ??
    all[0] ??
    null
  );
}

const REGIONS = '[data-region]';

function regionStop(region: HTMLElement): HTMLElement | null {
  const writing = region.querySelector<HTMLElement>('.ProseMirror[contenteditable="true"]');
  if (writing !== null && shown(writing)) return writing;
  const current = region.querySelector<HTMLElement>('[data-roving-item][tabindex="0"]');
  if (current !== null && shown(current)) return current;
  return focusables(region)[0] ?? null;
}

export function FocusKeeper({ mac = isMac() }: { readonly mac?: boolean } = {}): null {
  useEffect(() => {
    const layers: Layer[] = [];
    let outside: HTMLElement | null = null;

    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target === null || target === document.body) return;
      if (target.closest(LAYER) === null) outside = target;
    };

    const open = (element: HTMLElement): void => {
      if (layers.some((layer) => layer.element === element)) return;
      const active = document.activeElement as HTMLElement | null;
      const returnTo = active !== null && active !== document.body && !element.contains(active) ? active : outside;
      layers.push({ element, returnTo });
      if (element.contains(document.activeElement)) return;
      const menu = element.getAttribute('role') === 'menu';
      const stop = menu ? (focusables(element).find((e) => e.matches(MENU_ITEM)) ?? focusables(element)[0]) : firstStop(element);
      if (stop !== undefined && stop !== null) stop.focus();
      else if (!menu) {
        element.tabIndex = -1;
        element.focus();
      }
    };

    const close = (gone: Layer): void => {
      layers.splice(layers.indexOf(gone), 1);
      const active = document.activeElement;
      if (active !== null && active !== document.body && active.isConnected) return;
      const back = gone.returnTo;
      if (back !== null && back.isConnected && shown(back)) back.focus();
    };

    const scan = (): void => {
      for (const layer of [...layers]) if (!layer.element.isConnected) close(layer);
      for (const element of Array.from(document.querySelectorAll<HTMLElement>(LAYER))) {
        if (shown(element)) open(element);
      }
    };

    let queued = false;
    const observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => {
        queued = false;
        scan();
      }, 0);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    const onKeyDown = (event: KeyboardEvent): void => {
      if (queued) scan();
      const top = layers[layers.length - 1];

      if (event.key === 'F6') {
        const regions = Array.from(document.querySelectorAll<HTMLElement>(REGIONS)).filter(shown);
        if (top !== undefined || regions.length === 0) return;
        event.preventDefault();
        const at = regions.findIndex((region) => region.contains(document.activeElement));
        const step = event.shiftKey ? -1 : 1;
        for (let n = 1; n <= regions.length; n += 1) {
          const region = regions[(((at === -1 ? (step > 0 ? -1 : 0) : at) + step * n) % regions.length + regions.length) % regions.length]!;
          const stop = regionStop(region);
          if (stop !== null) {
            stop.focus();
            return;
          }
        }
        return;
      }

      if (top === undefined) return;
      const role = top.element.getAttribute('role');

      if (role === 'menu' && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const items = focusables(top.element).filter((e) => e.matches(MENU_ITEM));
        if (items.length === 0) return;
        event.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next =
          event.key === 'Home' ? 0
          : event.key === 'End' ? items.length - 1
          : event.key === 'ArrowDown' ? (at + 1) % items.length
          : (at <= 0 ? items.length : at) - 1;
        items[next]!.focus();
        return;
      }

      if (event.key === 'Tab' && role !== 'menu') {
        const stops = focusables(top.element);
        if (stops.length === 0) {
          event.preventDefault();
          return;
        }
        const first = stops[0]!;
        const last = stops[stops.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey && (active === first || !top.element.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !top.element.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    const onEnter = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLInputElement | null;
      if (target?.tagName !== 'INPUT' || target.type !== 'checkbox' || target.disabled) return;
      event.preventDefault();
      target.click();
    };

    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const top = layers[layers.length - 1];
      if (top === undefined || top.element.getAttribute('role') === 'menu') return;
      const dismiss = top.element.querySelector<HTMLButtonElement>('[data-escape]:not(:disabled)');
      if (dismiss === null) return;
      event.preventDefault();
      dismiss.click();
    };

    const onMenuKey = (event: KeyboardEvent): void => {
      if (!mac || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
      const target = document.activeElement;
      if (target === null || target === document.body) return;
      event.preventDefault();
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, button: 2 }));
    };

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keydown', onEnter);
    document.addEventListener('keydown', onEscape);
    document.addEventListener('keydown', onMenuKey);
    scan();
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keydown', onEnter);
      document.removeEventListener('keydown', onEscape);
      document.removeEventListener('keydown', onMenuKey);
    };
  }, [mac]);
  return null;
}

export interface RovingOptions {
  readonly items: string;
  readonly quiet?: string;
  readonly orientation?: 'vertical' | 'horizontal';
  readonly onKey?: (event: KeyboardEvent, item: HTMLElement, move: (to: HTMLElement) => void) => boolean;
}

export function useRovingFocus(ref: RefObject<HTMLElement | null>, options: RovingOptions): void {
  const { items, quiet, orientation = 'vertical', onKey } = options;
  useEffect(() => {
    const container = ref.current;
    if (container === null) return;
    let last: HTMLElement | null = null;
    let lastIndex = 0;
    let keyedAt = 0;
    let current: HTMLElement | null = null;

    const all = (): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>(items)).filter(
        (e) => shown(e) && !(e as HTMLButtonElement).disabled,
      );

    const arrange = (): void => {
      const list = all();
      const dropped = last !== null && !last.isConnected;
      const lost = document.activeElement === null || document.activeElement === document.body;
      const byKey = Date.now() - keyedAt < 2000;
      if (dropped && lost && byKey && list.length > 0) {
        const heir = list[Math.min(lastIndex, list.length - 1)]!;
        last = heir;
        heir.focus();
      }
      for (const item of list) item.setAttribute('data-roving-item', '');
      if (quiet !== undefined) {
        for (const extra of Array.from(container.querySelectorAll<HTMLElement>(quiet))) extra.tabIndex = -1;
      }
      const marked = list.find((e) => e.getAttribute('aria-current') === 'true' || e.getAttribute('aria-current') === 'page') ?? null;
      if (marked !== null && marked !== current) last = marked;
      current = marked;
      const chosen = (last !== null && list.includes(last) ? last : null) ?? marked ?? list[0];
      for (const item of list) item.tabIndex = item === chosen ? 0 : -1;
      if (last !== null && list.includes(last)) lastIndex = list.indexOf(last);
    };

    const move = (to: HTMLElement): void => {
      last = to;
      arrange();
      to.focus();
      to.scrollIntoView({ block: 'nearest' });
    };

    const onFocusIn = (event: FocusEvent): void => {
      const item = (event.target as HTMLElement).closest<HTMLElement>(items);
      if (item !== null && container.contains(item)) {
        last = item;
        arrange();
      }
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const item = (event.target as HTMLElement).closest<HTMLElement>(items);
      if (item === null || !container.contains(item) || event.target !== item) return;
      keyedAt = Date.now();
      if (onKey?.(event, item, move) === true) {
        event.preventDefault();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const list = all();
      const at = list.indexOf(item);
      const forward = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
      const back = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
      const to =
        event.key === forward ? list[Math.min(at + 1, list.length - 1)]
        : event.key === back ? list[Math.max(at - 1, 0)]
        : event.key === 'Home' ? list[0]
        : event.key === 'End' ? list[list.length - 1]
        : undefined;
      if (to === undefined) return;
      event.preventDefault();
      move(to);
    };

    const observer = new MutationObserver(arrange);
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current', 'disabled'] });
    container.addEventListener('focusin', onFocusIn);
    container.addEventListener('keydown', onKeyDown);
    arrange();
    return () => {
      observer.disconnect();
      container.removeEventListener('focusin', onFocusIn);
      container.removeEventListener('keydown', onKeyDown);
    };
  }, [ref, items, quiet, orientation, onKey]);
}

export function focusRegionWhenReady(name: string): () => void {
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    const active = document.activeElement;
    if ((active !== null && active !== document.body) || tries > 60) {
      clearInterval(timer);
      return;
    }
    const region = document.querySelector<HTMLElement>(`[data-region="${name}"]`);
    if (region === null) return;
    const list = region.querySelector<HTMLElement>('ul.tree [data-roving-item][tabindex="0"], ul.tree [data-roving-item]');
    const ready = list !== null || (tries > 20 && region.querySelector('[data-roving-item]') !== null);
    const stop = list ?? (ready ? regionStop(region) : null);
    if (ready && stop !== null) {
      clearInterval(timer);
      stop.focus();
    }
  }, 50);
  return () => clearInterval(timer);
}

let wantsEditor: string | null = null;

export function requestEditorFocus(docId: string): void {
  wantsEditor = docId;
}

export function takeEditorFocus(docId: string): boolean {
  if (wantsEditor !== docId) return false;
  wantsEditor = null;
  return true;
}

let wantsTitle: string | null = null;

export function requestTitleFocus(docId: string): void {
  wantsTitle = docId;
}

export function takeTitleFocus(docId: string): boolean {
  if (wantsTitle !== docId) return false;
  wantsTitle = null;
  return true;
}

export function usePanelDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current?.contains(event.target as Node) === true) return;
      close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
      box.current?.querySelector<HTMLElement>(':scope > button')?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open, box, close]);
}
