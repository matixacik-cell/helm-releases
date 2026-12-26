
export const COLORWAY_IDS = ['codex', 'mono', 'ember', 'liquid-glass'] as const

export type Colorway = (typeof COLORWAY_IDS)[number]

export interface ColorwayTokens {
  surface: string
  sidebar: string
  raised: string
  border: string
  text: string
  muted: string
  accent: string
  accentText: string
  link: string
}

export const COLORWAYS: Record<Colorway, { label: string; dark: ColorwayTokens; light: ColorwayTokens }> = {
  // The workspace adds the measured Codex surfaces in theme-green.css.
  codex: {
    label: 'Tinihero',
    dark: { surface: '#181819', sidebar: '#262628', raised: '#222224', border: '#3a3a3c', text: '#ffffff', muted: '#a9a8ac', accent: '#52a962', accentText: '#060d08', link: '#6bc78e' },
    light: { surface: '#ffffff', sidebar: '#f7f7f8', raised: '#fafafa', border: '#e2e2e4', text: '#0d0d0e', muted: '#5e5e64', accent: '#52a962', accentText: '#060d08', link: '#237a40' }
  },
  mono: {
    label: 'Mono',
    dark: { surface: '#0c0c0c', sidebar: '#181818', raised: '#222222', border: '#424242', text: '#ffffff', muted: '#ababab', accent: '#ffffff', accentText: '#000000', link: '#ffffff' },
    light: { surface: '#f5f5f7', sidebar: '#eaeaec', raised: '#ffffff', border: '#cacacc', text: '#1d1d1f', muted: '#5e5e60', accent: '#1d1d1f', accentText: '#ffffff', link: '#1d1d1f' }
  },
  ember: {
    label: 'Ember',
    dark: { surface: '#201915', sidebar: '#2b211c', raised: '#382a23', border: '#604638', text: '#fff6ec', muted: '#ceb8aa', accent: '#bf4a1f', accentText: '#ffffff', link: '#ffb28a' },
    light: { surface: '#fff9ef', sidebar: '#f5eadd', raised: '#fffdf8', border: '#dec5af', text: '#311f17', muted: '#705649', accent: '#bf4a1f', accentText: '#ffffff', link: '#91350e' }
  },
  'liquid-glass': {
    label: 'Liquid Glass',
    dark: { surface: '#17202d', sidebar: '#1c2534', raised: '#273343', border: '#526179', text: '#f6f9ff', muted: '#c8d3e6', accent: '#b4cdfc', accentText: '#192a47', link: '#b4cdfc' },
    light: { surface: '#f4f7ff', sidebar: '#e5ecfa', raised: '#fcfdff', border: '#b9c8e0', text: '#172641', muted: '#394763', accent: '#2a467f', accentText: '#ffffff', link: '#2a467f' }
  }
}
