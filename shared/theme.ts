// Generated from the design exploration; the Android copy is ui/theme/Palettes.kt (a test keeps them in step).
// Colors are #RRGGBB, except scrim which is #RRGGBBAA.
export const THEME_KEYS = ["ink","ground","surface","card","muted","line","soft","surfaceHigh","nav","navPill","onNav","onNavMuted","lavender","focusBg","focusAccent","accent","onAccent","accentC","onAccentC","good","goodC","onGoodC","urgBg","urgFg","planBg","planFg","segOff","divider","chipOnBg","chipOnFg","noteAccent","noteRule","scrim","danger"] as const;
export type ThemeKey = typeof THEME_KEYS[number];
export type ThemeColors = Record<ThemeKey, string>;
export interface ThemePalette {
  readonly id: string;
  readonly name: string;
  readonly light: ThemeColors;
  readonly dark: ThemeColors;
  /** Launcher icon and in-app mark colors (same in light and dark). */
  readonly icon: { readonly bg: string; readonly ink: string; readonly accent: string };
}
export const THEME_PALETTES: readonly ThemePalette[] = [
  {
    id: 'lavender',
    name: 'Lavender & peach',
    light: { ink: '#1C1736', ground: '#F4F2FB', surface: '#FAF8FF', card: '#FFFFFF', muted: '#5A557D', line: '#D0C9EA', soft: '#EBE6FA', surfaceHigh: '#E2DBF6', nav: '#1F1A3B', navPill: '#3A3269', onNav: '#F5F2FF', onNavMuted: '#BDB6E3', lavender: '#D6CCFF', focusBg: '#E7E0FF', focusAccent: '#5944C6', accent: '#FF7A38', onAccent: '#1C1736', accentC: '#FFE2D1', onAccentC: '#5B1F00', good: '#B8EC5C', goodC: '#DDF9A5', onGoodC: '#1A2900', urgBg: '#FFD8C8', urgFg: '#8C2708', planBg: '#D7E9FF', planFg: '#123663', segOff: '#D7D1EE', divider: '#EAE5F7', chipOnBg: '#1C1736', chipOnFg: '#FAF8FF', noteAccent: '#FFA876', noteRule: '#4C447E', scrim: '#1C173673', danger: '#B3261E' },
    dark: { ink: '#F4F1FF', ground: '#14122B', surface: '#1B1836', card: '#231F42', muted: '#BBB4E0', line: '#474078', soft: '#2A254D', surfaceHigh: '#332D5C', nav: '#28234A', navPill: '#4E4296', onNav: '#F5F2FF', onNavMuted: '#BEB7E5', lavender: '#3E3578', focusBg: '#322A63', focusAccent: '#CBBFFF', accent: '#FF8C52', onAccent: '#1C1736', accentC: '#5F280C', onAccentC: '#FFDEC9', good: '#C2F06C', goodC: '#2F4704', onGoodC: '#DDF9A5', urgBg: '#5E252C', urgFg: '#FFD8D0', planBg: '#1E3966', planFg: '#CFE4FF', segOff: '#463F75', divider: '#322C59', chipOnBg: '#C2F06C', chipOnFg: '#1C1736', noteAccent: '#FFAD7D', noteRule: '#524A87', scrim: '#070512A6', danger: '#FFB4A8' },
    icon: { bg: '#D6CCFF', ink: '#1C1736', accent: '#FF7A38' },
  },
  {
    id: 'moss',
    name: 'Moss & marigold',
    light: { ink: '#16281E', ground: '#F2F4EA', surface: '#F8FAF1', card: '#FFFFFF', muted: '#4F5E52', line: '#CBD5C0', soft: '#E5ECD9', surfaceHigh: '#D7DFCB', nav: '#17301F', navPill: '#2F5B3C', onNav: '#F2F8EC', onNavMuted: '#9AA89A', lavender: '#CDE7B8', focusBg: '#DCEFC6', focusAccent: '#2F6B3A', accent: '#F5A623', onAccent: '#2A1B00', accentC: '#FFE8B8', onAccentC: '#4A3000', good: '#3FA65F', goodC: '#CDEFD6', onGoodC: '#0B3A1C', urgBg: '#FFD9CC', urgFg: '#8A2A10', planBg: '#D6EAF5', planFg: '#17415C', segOff: '#D3DCC8', divider: '#E1E9D5', chipOnBg: '#16281E', chipOnFg: '#F8FAF1', noteAccent: '#F8BC5A', noteRule: '#2A5236', scrim: '#16281E73', danger: '#B3261E' },
    dark: { ink: '#EEF4E6', ground: '#101A13', surface: '#162219', card: '#1D2C21', muted: '#B3C2B3', line: '#3B5242', soft: '#223427', surfaceHigh: '#304536', nav: '#1F3A27', navPill: '#3C6D4A', onNav: '#F2F8EC', onNavMuted: '#9EAC9D', lavender: '#2F4F36', focusBg: '#264030', focusAccent: '#B5E08F', accent: '#FFB84A', onAccent: '#2A1B00', accentC: '#5A3B00', onAccentC: '#FFE2A8', good: '#6FD08C', goodC: '#1E4A2B', onGoodC: '#CDEFD6', urgBg: '#5E2A1D', urgFg: '#FFD8CC', planBg: '#1D3A4D', planFg: '#CDE7F7', segOff: '#34493A', divider: '#26392B', chipOnBg: '#6FD08C', chipOnFg: '#16281E', noteAccent: '#FFCA77', noteRule: '#366343', scrim: '#070512A6', danger: '#FFB4A8' },
    icon: { bg: '#CDE7B8', ink: '#16281E', accent: '#F5A623' },
  },
  {
    id: 'tide',
    name: 'Tide & coral',
    light: { ink: '#0F2A33', ground: '#EEF5F6', surface: '#F6FBFB', card: '#FFFFFF', muted: '#4A6670', line: '#C3D8DC', soft: '#DDEBED', surfaceHigh: '#CFE1E4', nav: '#0E3440', navPill: '#1E5B6B', onNav: '#EAF8FA', onNavMuted: '#92AAB0', lavender: '#BDE6EC', focusBg: '#CFEEF2', focusAccent: '#0B6B7D', accent: '#FF6F61', onAccent: '#2B0A06', accentC: '#FFDAD5', onAccentC: '#5A1209', good: '#F7D154', goodC: '#FFF0B8', onGoodC: '#3A2D00', urgBg: '#FFD9D2', urgFg: '#8A2412', planBg: '#E3E0FF', planFg: '#2E2A7A', segOff: '#CBDEE1', divider: '#D9E8EA', chipOnBg: '#0F2A33', chipOnFg: '#F6FBFB', noteAccent: '#FF9389', noteRule: '#1B5362', scrim: '#0F2A3373', danger: '#B3261E' },
    dark: { ink: '#E8F6F8', ground: '#0A1C22', surface: '#0F252C', card: '#153038', muted: '#A9C4CB', line: '#2F5560', soft: '#1A3A44', surfaceHigh: '#264953', nav: '#12404D', navPill: '#23707F', onNav: '#EAF8FA', onNavMuted: '#94AEB5', lavender: '#1F5560', focusBg: '#17434D', focusAccent: '#8FE0EE', accent: '#FF8A7D', onAccent: '#2B0A06', accentC: '#5E1F18', onAccentC: '#FFDAD5', good: '#F7D154', goodC: '#4A3B00', onGoodC: '#FFF0B8', urgBg: '#5E2A22', urgFg: '#FFD8D0', planBg: '#2E2A6E', planFg: '#DAD7FF', segOff: '#294D58', divider: '#1D3E48', chipOnBg: '#F7D154', chipOnFg: '#0F2A33', noteAccent: '#FFA79E', noteRule: '#206675', scrim: '#070512A6', danger: '#FFB4A8' },
    icon: { bg: '#BDE6EC', ink: '#0F2A33', accent: '#FF6F61' },
  },
  {
    id: 'paper',
    name: 'Paper & vermilion',
    light: { ink: '#1E1B18', ground: '#F6F1E9', surface: '#FBF8F2', card: '#FFFFFF', muted: '#6A6258', line: '#DDD3C4', soft: '#ECE4D6', surfaceHigh: '#E4DBCC', nav: '#211D19', navPill: '#433C34', onNav: '#F7F2EA', onNavMuted: '#A19D96', lavender: '#EADFCB', focusBg: '#F1E6D0', focusAccent: '#B3321B', accent: '#E8431F', onAccent: '#FFFFFF', accentC: '#FFD9CC', onAccentC: '#5A1405', good: '#9CCB8A', goodC: '#DDEFD3', onGoodC: '#17300F', urgBg: '#FFD6CB', urgFg: '#8A2410', planBg: '#DCE6F2', planFg: '#1D3A5E', segOff: '#E2D8C9', divider: '#EAE1D3', chipOnBg: '#1E1B18', chipOnFg: '#FBF8F2', noteAccent: '#EE7257', noteRule: '#3C362F', scrim: '#1E1B1873', danger: '#B3261E' },
    dark: { ink: '#F4EEE4', ground: '#171411', surface: '#1E1A16', card: '#27221C', muted: '#BDB2A2', line: '#4A4237', soft: '#2F2922', surfaceHigh: '#3E372E', nav: '#2B251F', navPill: '#4F463B', onNav: '#F7F2EA', onNavMuted: '#A5A099', lavender: '#3B3225', focusBg: '#3A2E20', focusAccent: '#FF9A7D', accent: '#FF6A42', onAccent: '#1E0A04', accentC: '#5E2210', onAccentC: '#FFD9CC', good: '#A9D99A', goodC: '#2B4A22', onGoodC: '#DDEFD3', urgBg: '#5E2A1E', urgFg: '#FFD8CC', planBg: '#223A58', planFg: '#D3E3F7', segOff: '#423B31', divider: '#332D25', chipOnBg: '#A9D99A', chipOnFg: '#1E1B18', noteAccent: '#FF8F71', noteRule: '#483F35', scrim: '#070512A6', danger: '#FFB4A8' },
    icon: { bg: '#EADFCB', ink: '#1E1B18', accent: '#E8431F' },
  },
  {
    id: 'dusk',
    name: 'Dusk plum & butter',
    light: { ink: '#2A1530', ground: '#FAF1F4', surface: '#FFF7F9', card: '#FFFFFF', muted: '#6E4F78', line: '#E3CFE0', soft: '#F3E3EE', surfaceHigh: '#EAD8E6', nav: '#3A1A47', navPill: '#5E2F72', onNav: '#FCEFF8', onNavMuted: '#AE9AB1', lavender: '#F2CDE6', focusBg: '#F7DCEE', focusAccent: '#8A2C86', accent: '#FFC53D', onAccent: '#2A1A00', accentC: '#FFEDB5', onAccentC: '#4A3500', good: '#7BD3A4', goodC: '#D3F3E2', onGoodC: '#0B3B25', urgBg: '#FFD6D6', urgFg: '#8A1F2B', planBg: '#DCE3FF', planFg: '#2A3480', segOff: '#E8D5E4', divider: '#F1E0EC', chipOnBg: '#2A1530', chipOnFg: '#FFF7F9', noteAccent: '#FFD46E', noteRule: '#572B69', scrim: '#2A153073', danger: '#B3261E' },
    dark: { ink: '#FBEFF7', ground: '#1A0E20', surface: '#22132A', card: '#2C1A36', muted: '#CDB0D6', line: '#55366A', soft: '#36203F', surfaceHigh: '#472C57', nav: '#3A1F49', navPill: '#6A3A8C', onNav: '#FCEFF8', onNavMuted: '#AE9CB2', lavender: '#4A2A5E', focusBg: '#432652', focusAccent: '#F2A8EA', accent: '#FFD060', onAccent: '#2A1A00', accentC: '#5A4200', onAccentC: '#FFEDB5', good: '#8BE0B2', goodC: '#1B4A33', onGoodC: '#D3F3E2', urgBg: '#5E2230', urgFg: '#FFD8DC', planBg: '#26337A', planFg: '#DCE3FF', segOff: '#4C2F5D', divider: '#3B2345', chipOnBg: '#8BE0B2', chipOnFg: '#2A1530', noteAccent: '#FFDC88', noteRule: '#60357F', scrim: '#070512A6', danger: '#FFB4A8' },
    icon: { bg: '#F2CDE6', ink: '#2A1530', accent: '#FFC53D' },
  },
  {
    id: 'sky',
    name: 'Sky & sun',
    light: { ink: '#0E1B3D', ground: '#F0F4FF', surface: '#F7F9FF', card: '#FFFFFF', muted: '#4A5780', line: '#C9D3F0', soft: '#E1E8FA', surfaceHigh: '#D4DCF5', nav: '#10265C', navPill: '#24449A', onNav: '#F0F5FF', onNavMuted: '#96A2BE', lavender: '#C6D6FF', focusBg: '#D6E2FF', focusAccent: '#1D4ED8', accent: '#FFC400', onAccent: '#2A2000', accentC: '#FFF0B0', onAccentC: '#4A3900', good: '#3DD6A0', goodC: '#C9F5E5', onGoodC: '#07382A', urgBg: '#FFDAD0', urgFg: '#8A2410', planBg: '#E0E7FF', planFg: '#1E2F8A', segOff: '#D0D9F3', divider: '#DDE5F9', chipOnBg: '#0E1B3D', chipOnFg: '#F7F9FF', noteAccent: '#FFD340', noteRule: '#203E8E', scrim: '#0E1B3D73', danger: '#B3261E' },
    dark: { ink: '#EAF0FF', ground: '#0A1228', surface: '#0F1A38', card: '#162347', muted: '#AFBBE0', line: '#33467F', soft: '#1B2A56', surfaceHigh: '#28396D', nav: '#14307A', navPill: '#2C54C0', onNav: '#F0F5FF', onNavMuted: '#98A6CA', lavender: '#1F3A7E', focusBg: '#1B3470', focusAccent: '#A9C3FF', accent: '#FFCE3A', onAccent: '#2A2000', accentC: '#5A4600', onAccentC: '#FFF0B0', good: '#5EE6B6', goodC: '#0F4A38', onGoodC: '#C9F5E5', urgBg: '#5E2822', urgFg: '#FFD8D0', planBg: '#2A3A8E', planFg: '#DCE4FF', segOff: '#2C3E73', divider: '#1F2E5C', chipOnBg: '#5EE6B6', chipOnFg: '#0E1B3D', noteAccent: '#FFDA6B', noteRule: '#274DB2', scrim: '#070512A6', danger: '#FFB4A8' },
    icon: { bg: '#C6D6FF', ink: '#0E1B3D', accent: '#FFC400' },
  },
  {
    id: 'slate',
    name: 'Slate & citrus',
    light: { ink: '#1B2430', ground: '#F1F3F6', surface: '#F8F9FB', card: '#FFFFFF', muted: '#566274', line: '#D0D6E0', soft: '#E4E8EE', surfaceHigh: '#D9DEE6', nav: '#1F2A3A', navPill: '#3A4B66', onNav: '#F1F5FA', onNavMuted: '#9DA4AD', lavender: '#D5DEEB', focusBg: '#E1E8F2', focusAccent: '#3B5B8C', accent: '#C6F135', onAccent: '#1E2A00', accentC: '#E9FAB0', onAccentC: '#2E4000', good: '#FFA24D', goodC: '#FFE3C4', onGoodC: '#4A2600', urgBg: '#FFD6CF', urgFg: '#8A2410', planBg: '#DDE9FF', planFg: '#1D3A6E', segOff: '#D6DBE4', divider: '#E1E5EC', chipOnBg: '#1B2430', chipOnFg: '#F8F9FB', noteAccent: '#D4F568', noteRule: '#35445D', scrim: '#1B243073', danger: '#B3261E' },
    dark: { ink: '#EEF2F8', ground: '#0F141C', surface: '#151C27', card: '#1C2532', muted: '#A9B6C9', line: '#36445A', soft: '#222C3B', surfaceHigh: '#2D394C', nav: '#24324A', navPill: '#43597F', onNav: '#F1F5FA', onNavMuted: '#9FA7B4', lavender: '#2C3C56', focusBg: '#26364F', focusAccent: '#A8C4F0', accent: '#CFF54A', onAccent: '#1E2A00', accentC: '#3E5000', onAccentC: '#E9FAB0', good: '#FFAE60', goodC: '#4F2C08', onGoodC: '#FFE3C4', urgBg: '#5E2A22', urgFg: '#FFD8D0', planBg: '#223C6C', planFg: '#D5E4FF', segOff: '#303D51', divider: '#253040', chipOnBg: '#FFAE60', chipOnFg: '#1B2430', noteAccent: '#DBF877', noteRule: '#3D5174', scrim: '#070512A6', danger: '#FFB4A8' },
    icon: { bg: '#D5DEEB', ink: '#1B2430', accent: '#C6F135' },
  },
];

/** Palette ids for Monday through Sunday. */
export const DEFAULT_WEEK: readonly string[] = ["sky","tide","moss","slate","dusk","paper","lavender"];
