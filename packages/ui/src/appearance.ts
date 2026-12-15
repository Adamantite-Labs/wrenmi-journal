import type { Accent, ColourScheme, Theme, Tint, Typeface } from '@wrenmi/api-contract';

export interface Look {
  readonly ground: string;
  readonly pane: string;
  readonly page: string;
  readonly line: string;
  readonly text: string;
  readonly accent: string;
}

export interface StyleChoice {
  readonly value: Tint;
  readonly label: string;
  readonly accent: Accent;
  readonly light: Look;
  readonly dark: Look;
}

export interface AccentChoice {
  readonly value: Accent;
  readonly label: string;
  readonly light: string;
  readonly dark: string;
}

export interface TypefaceChoice {
  readonly value: Typeface;
  readonly label: string;
  readonly family: string;
}

export interface ThemeChoice {
  readonly value: Theme;
  readonly label: string;
  readonly font: string;
  readonly radius: string;
  readonly light: Look;
  readonly dark: Look;
  readonly styles: readonly StyleChoice[];
  readonly accents: readonly AccentChoice[];
  readonly typefaces: readonly TypefaceChoice[];
}

const DUSK_LIGHT: Look = { ground: '#eee8f6', pane: '#f5f1fa', page: '#fdfbff', line: '#c9bedb', text: '#221d33', accent: '#c2185b' };
const DUSK_DARK: Look = { ground: '#1c1a2b', pane: '#27233a', page: '#35304a', line: '#585074', text: '#f0ecf7', accent: '#ff6fa8' };
const CLASSIC_LIGHT: Look = { ground: '#f7f6f3', pane: '#f1efea', page: '#fffefb', line: '#c4bfb3', text: '#1c1b18', accent: '#2f5fa8' };
const CLASSIC_DARK: Look = { ground: '#16171a', pane: '#212229', page: '#27282d', line: '#454b55', text: '#e8e6e1', accent: '#7aa7e8' };

export const THEMES: readonly ThemeChoice[] = [
  {
    value: 'classic',
    label: 'Classic',
    font: "'Libre Baskerville', Georgia, serif",
    radius: '3px',
    light: CLASSIC_LIGHT,
    dark: CLASSIC_DARK,
    styles: [],
    accents: [],
    typefaces: [],
  },
  {
    value: 'dusk',
    label: 'Dusk',
    font: 'Inter, ui-sans-serif, system-ui, sans-serif',
    radius: '8px',
    light: DUSK_LIGHT,
    dark: DUSK_DARK,
    styles: [
      { value: 'classic', label: 'Classic', accent: 'classic-blue', light: CLASSIC_LIGHT, dark: CLASSIC_DARK },
      { value: 'none', label: 'Dusk', accent: 'orchid', light: DUSK_LIGHT, dark: DUSK_DARK },
      {
        value: 'graphite',
        label: 'Graphite',
        accent: 'gunmetal',
        light: { ground: '#d8d5db', pane: '#e1dee4', page: '#e9e7ec', line: '#adacb5', text: '#2d3142', accent: '#2d3142' },
        dark: { ground: '#2d3142', pane: '#31354a', page: '#3a3e52', line: '#626779', text: '#d8d5db', accent: '#e6e4e9' },
      },
      {
        value: 'tide',
        label: 'Tide',
        accent: 'tide-blue',
        light: { ground: '#e8eef6', pane: '#f1f5fa', page: '#fbfdff', line: '#bccbdc', text: '#1a2233', accent: '#1d64b5' },
        dark: { ground: '#161c2b', pane: '#1f273b', page: '#2b354d', line: '#4a5874', text: '#ecf1f8', accent: '#4fb4ff' },
      },
      {
        value: 'fern',
        label: 'Fern',
        accent: 'fern-green',
        light: { ground: '#e7f1ed', pane: '#f0f7f3', page: '#fbfefc', line: '#b9d0c5', text: '#17261f', accent: '#1a734b' },
        dark: { ground: '#141f1c', pane: '#1c2a26', page: '#273a34', line: '#465e54', text: '#ebf5f0', accent: '#3ddc97' },
      },
    ],
    accents: [
      { value: 'orchid', label: 'Orchid', light: '#a41850', dark: '#ff8bb9' },
      { value: 'classic-blue', label: 'Classic blue', light: '#2d5593', dark: '#8ab2eb' },
      { value: 'tide-blue', label: 'Tide blue', light: '#1c5698', dark: '#55b7ff' },
      { value: 'fern-green', label: 'Fern green', light: '#186141', dark: '#3ddc97' },
      { value: 'gunmetal', label: 'Gunmetal', light: '#2d3142', dark: '#e6e4e9' },
      { value: 'grapefruit', label: 'Grapefruit', light: '#a22431', dark: '#f4969f' },
      { value: 'bittersweet', label: 'Bittersweet', light: '#a02a16', dark: '#fd937d' },
      { value: 'sunflower', label: 'Sunflower', light: '#724f08', dark: '#ffce54' },
      { value: 'grass', label: 'Grass', light: '#415d23', dark: '#a0d468' },
      { value: 'mint', label: 'Mint', light: '#1e5f4f', dark: '#48cfad' },
      { value: 'aqua', label: 'Aqua', light: '#195c75', dark: '#4fc1e9' },
      { value: 'blue-jeans', label: 'Blue jeans', light: '#215599', dark: '#83b3f0' },
      { value: 'lavender', label: 'Lavender', light: '#5f38c2', dark: '#baa4ef' },
    ],
    typefaces: [
      { value: 'none', label: 'Inter', family: 'Inter, ui-sans-serif, system-ui, sans-serif' },
      { value: 'bricolage', label: 'Bricolage Grotesque', family: "'Bricolage Grotesque', Inter, sans-serif" },
      { value: 'gabarito', label: 'Gabarito', family: 'Gabarito, Inter, sans-serif' },
      { value: 'national-park', label: 'National Park', family: "'National Park', Inter, sans-serif" },
      { value: 'petrona', label: 'Petrona', family: 'Petrona, Inter, serif' },
    ],
  },
];

export function themesOffered(): readonly ThemeChoice[] {
  const named = (document.documentElement.dataset['themes'] ?? 'dusk').split(' ');
  const offered = named.map((name) => THEMES.find((theme) => theme.value === name)).filter((t) => t !== undefined);
  return offered.length > 0 ? offered : [THEMES[0]!];
}

export function themeFor(saved: Theme): ThemeChoice {
  const offered = themesOffered();
  return offered.find((theme) => theme.value === saved) ?? offered[0]!;
}

export function styleFor(theme: ThemeChoice, saved: Tint): StyleChoice | undefined {
  return theme.styles.find((style) => style.value === saved) ?? theme.styles.find((style) => style.value === 'none');
}

export function accentsFor(theme: ThemeChoice, saved: Tint): readonly AccentChoice[] {
  const style = styleFor(theme, saved);
  if (theme.accents.length === 0 || style === undefined) return [];
  const own = theme.accents.find((choice) => choice.value === style.accent);
  return [
    { value: 'none', label: own?.label ?? style.label, light: style.light.accent, dark: style.dark.accent },
    ...theme.accents.filter((choice) => choice !== own),
  ];
}

function current(): ThemeChoice | undefined {
  return THEMES.find((theme) => theme.value === (document.documentElement.dataset['theme'] ?? 'dusk'));
}

export function applyTheme(saved: Theme): void {
  document.documentElement.dataset['theme'] = themeFor(saved).value;
}

export function applyAccent(accent: Accent): void {
  const root = document.documentElement;
  const theme = current();
  const own = theme === undefined ? undefined : styleFor(theme, (root.dataset['tint'] ?? 'none') as Tint)?.accent;
  if (accent === 'none' || accent === own || !(theme?.accents ?? []).some((choice) => choice.value === accent)) delete root.dataset['accent'];
  else root.dataset['accent'] = accent;
}

export function typefaceFor(theme: ThemeChoice, saved: Typeface): TypefaceChoice | undefined {
  return theme.typefaces.find((face) => face.value === saved) ?? theme.typefaces[0];
}

export function applyTypeface(typeface: Typeface): void {
  const root = document.documentElement;
  if (typeface === 'none' || !(current()?.typefaces ?? []).some((face) => face.value === typeface)) delete root.dataset['typeface'];
  else root.dataset['typeface'] = typeface;
}

export function applyTint(tint: Tint): void {
  const root = document.documentElement;
  if (tint === 'none' || !(current()?.styles ?? []).some((choice) => choice.value === tint)) delete root.dataset['tint'];
  else root.dataset['tint'] = tint;
  drawDark();
}

export function applyColourScheme(scheme: ColourScheme): void {
  const root = document.documentElement;
  if (scheme === 'mixed') {
    root.dataset['scheme'] = 'mixed';
  } else {
    delete root.dataset['scheme'];
  }
  drawDark();
  const bridge = (globalThis as { wrenmi?: { colourScheme?: (s: string) => Promise<void> } }).wrenmi;
  if (typeof bridge?.colourScheme === 'function') void bridge.colourScheme(scheme === 'mixed' ? 'light' : scheme);
}

let drawn: { sheet: CSSStyleSheet; rules: CSSRule[] } | null = null;

function darkValues(): Map<string, string> {
  const root = document.documentElement;
  const found = new Map<string, string>();
  const visit = (rules: CSSRuleList, dark: boolean) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSImportRule) {
        if (rule.styleSheet !== null) visit(rule.styleSheet.cssRules, dark);
      } else if (rule instanceof CSSMediaRule) {
        const isDark = /prefers-color-scheme:\s*dark/.test(rule.media.mediaText);
        if (isDark || dark) visit(rule.cssRules, dark || isDark);
      } else if (dark && rule instanceof CSSStyleRule && root.matches(rule.selectorText)) {
        for (const name of Array.from(rule.style)) {
          if (name.startsWith('--')) found.set(name, rule.style.getPropertyValue(name).trim());
        }
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet.cssRules, false);
    } catch { /* ignored */ }
  }
  return found;
}

function ownSheet(): CSSStyleSheet | null {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      void sheet.cssRules;
      return sheet;
    } catch { /* ignored */ }
  }
  return null;
}

export function drawDark(): void {
  if (drawn !== null) {
    for (const rule of drawn.rules) {
      const at = Array.from(drawn.sheet.cssRules).indexOf(rule);
      if (at >= 0) drawn.sheet.deleteRule(at);
    }
    drawn = null;
  }
  const sheet = ownSheet();
  if (sheet === null) return;
  const values = [...darkValues()].map(([name, value]) => `${name}: ${value};`).join(' ');
  const rules = [
    `:root[data-scheme='mixed'] :is(.sidebar, .settings-rail) { color-scheme: dark; color: var(--text); background: var(--pane-offer); ${values} }`,
    `[data-always-dark] { color-scheme: dark; color: var(--text); background: var(--bg); ${values} }`,
  ].map((text) => sheet.cssRules[sheet.insertRule(text, sheet.cssRules.length)]!);
  drawn = { sheet, rules };
}

export function watchAppearance(): void {
  drawDark();
  new MutationObserver(drawDark).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-tint', 'data-accent'] });
}

export function mixedRule(): string {
  return drawn?.rules[0]?.cssText ?? '';
}
