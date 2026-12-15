import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import type { Transport } from './transport.js';
import { CATEGORIES, PAGES, categoryOf } from './settings-index.js';

export type Section =
  | 'Writing'
  | 'Journal Fields'
  | 'Look & feel'
  | 'Pictures'
  | 'Password & locking'
  | 'Keys & recovery'
  | 'Privacy'
  | 'Storage'
  | 'Files'
  | 'Versions'
  | 'Trash'
  | 'Backup'
  | 'Import'
  | 'Export'
  | 'Maintenance';

export async function openJournal(transport: Transport): Promise<void> {
  render(<App transport={transport} />);
  await screen.findByRole('button', { name: 'Lock' });
}

export async function trashByMenu(title: string): Promise<void> {
  const rows = await screen.findAllByText(title, { selector: '.entry-title, .entry-title *' });
  fireEvent.contextMenu(rows[0]!);
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to trash' }));
}

export async function openSettings(transport: Transport, section: Section = 'Writing'): Promise<void> {
  await openJournal(transport);
  await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
  await screen.findByRole('heading', { name: 'Settings', level: 1 });
  if (section !== 'Look & feel') await goTo(section);
}

export async function goTo(section: Section): Promise<void> {
  const rail = screen.getByRole('navigation', { name: 'Settings sections' });
  const page = PAGES.find((entry) => entry.label === section)!;
  const category = CATEGORIES.find((entry) => entry.id === categoryOf(page.id))!;
  const head = within(rail).getByRole('button', { name: category.label });
  if (head.getAttribute('aria-expanded') !== 'true') await userEvent.click(head);
  if (category.label === section) {
    await userEvent.click(within(rail).getByRole('link', { name: page.parts[0]!.label }));
  } else {
    await userEvent.click(within(rail).getByRole('button', { name: section }));
  }
}

export async function openBranch(label: string): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${label}`) }));
  return screen.getByRole('menu', { name: label });
}

export async function searchByTag(tag: string): Promise<HTMLElement> {
  const chip = await within(screen.getByRole('list', { name: 'Tags on this entry' })).findByText(tag);
  fireEvent.contextMenu(chip);
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Show entries with this tag' }));
  return screen.findByRole('dialog', { name: 'Search' });
}

export async function tagUnderGoTo(tag: string): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: 'Search' }));
  const dialog = await screen.findByRole('dialog', { name: 'Search' });
  await userEvent.type(within(dialog).getByRole('combobox', { name: 'Search' }), tag);
  const goTo = await within(dialog).findByRole('group', { name: 'Go to' });
  const option = await waitFor(() => {
    const found = within(goTo)
      .getAllByRole('option')
      .find((one) => one.querySelector('.search-row-meta')?.textContent?.startsWith('Tag') === true && one.querySelector('.search-row-title')?.textContent === tag);
    if (found === undefined) throw new Error(`no tag ${tag} under Go to`);
    return found;
  });
  return option;
}

