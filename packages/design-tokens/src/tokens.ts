export type ThemeId = "rice-paper" | "bamboo-ink" | "midnight-vellum";

export const THEME_IDS: readonly ThemeId[] = [
  "rice-paper",
  "bamboo-ink",
  "midnight-vellum",
] as const;

export interface ThemeColorTokens {
  bgCanvas: string;
  bgPaper: string;
  bgElevated: string;
  bgSubtle: string;
  border: string;
  borderStrong: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
  gold: string;
  goldSoft: string;
  diffInsertBg: string;
  diffInsertFg: string;
  diffDeleteBg: string;
  diffDeleteFg: string;
}

export interface ThemeShadowTokens {
  sm: string;
  md: string;
  paper: string;
  modal: string;
}

export interface ThemeTokens {
  id: ThemeId;
  name: string;
  shortLabel: string;
  description: string;
  colorScheme: "light" | "dark";
  colors: ThemeColorTokens;
  shadows: ThemeShadowTokens;
}

export interface TypographyTokens {
  fontSerif: string;
  fontSans: string;
  fontMono: string;
  measureCh: string;
  sizes: {
    xs: string;
    sm: string;
    base: string;
    md: string;
    lg: string;
    xl: string;
    "2xl": string;
    prose: string;
  };
  lineHeights: {
    tight: number;
    snug: number;
    normal: number;
    relaxed: number;
    prose: number;
  };
}

export interface SpaceTokens {
  0: string;
  1: string;
  2: string;
  3: string;
  4: string;
  5: string;
  6: string;
  8: string;
  10: string;
  12: string;
  16: string;
}

export interface RadiusTokens {
  xs: string;
  sm: string;
  md: string;
  lg: string;
  xl: string;
  pill: string;
}

export interface MotionTokens {
  durationFast: string;
  durationBase: string;
  durationSlow: string;
  easingStandard: string;
  easingEmphasized: string;
}

export const THEMES: Record<ThemeId, ThemeTokens> = {
  "rice-paper": {
    id: "rice-paper",
    name: "宣纸暖白",
    shortLabel: "宣纸",
    description: "温润宣纸底色与朱砂墨迹，适合日间长篇精读与润色",
    colorScheme: "light",
    colors: {
      bgCanvas: "#F6F2EA",
      bgPaper: "#FFFDF9",
      bgElevated: "#FFFFFF",
      bgSubtle: "#EFE9DD",
      border: "#E4DCCF",
      borderStrong: "#CFC3B0",
      inkPrimary: "#1F1D1A",
      inkSecondary: "#45403A",
      inkMuted: "#6E685F",
      accent: "#9E3B2B",
      accentHover: "#863022",
      accentSoft: "#F7E7E4",
      success: "#2A6049",
      successSoft: "#E4F2EA",
      warning: "#A66A1F",
      warningSoft: "#F8EEDB",
      danger: "#B43428",
      dangerSoft: "#FAE8E5",
      gold: "#B8862D",
      goldSoft: "#F7EEDB",
      diffInsertBg: "#E4F2EA",
      diffInsertFg: "#1E4B38",
      diffDeleteBg: "#FAE8E5",
      diffDeleteFg: "#8D2B20",
    },
    shadows: {
      sm: "0 1px 2px rgba(31, 29, 26, 0.05)",
      md: "0 4px 14px rgba(31, 29, 26, 0.07)",
      paper: "0 1px 3px rgba(31, 29, 26, 0.04), 0 12px 32px rgba(58, 47, 32, 0.06)",
      modal: "0 20px 48px rgba(31, 29, 26, 0.18)",
    },
  },
  "bamboo-ink": {
    id: "bamboo-ink",
    name: "缃黄书房",
    shortLabel: "缃黄",
    description: "古籍缃黄纸面与沉稳竹青，降低长时间写作视觉疲劳",
    colorScheme: "light",
    colors: {
      bgCanvas: "#EDE4D0",
      bgPaper: "#F6EFE0",
      bgElevated: "#FBF6EA",
      bgSubtle: "#E3D8C0",
      border: "#D7C9AE",
      borderStrong: "#BFA986",
      inkPrimary: "#26211A",
      inkSecondary: "#4D4438",
      inkMuted: "#6F6454",
      accent: "#8F3524",
      accentHover: "#762A1B",
      accentSoft: "#EEDDD5",
      success: "#275741",
      successSoft: "#DCECE2",
      warning: "#996018",
      warningSoft: "#F0E2C4",
      danger: "#A62F22",
      dangerSoft: "#F2DDD9",
      gold: "#A5761E",
      goldSoft: "#EFE2C4",
      diffInsertBg: "#DCECE2",
      diffInsertFg: "#1C4432",
      diffDeleteBg: "#F2DDD9",
      diffDeleteFg: "#80251B",
    },
    shadows: {
      sm: "0 1px 2px rgba(38, 33, 26, 0.06)",
      md: "0 4px 14px rgba(38, 33, 26, 0.09)",
      paper: "0 1px 3px rgba(38, 33, 26, 0.05), 0 12px 30px rgba(61, 47, 25, 0.08)",
      modal: "0 20px 48px rgba(38, 33, 26, 0.22)",
    },
  },
  "midnight-vellum": {
    id: "midnight-vellum",
    name: "玄墨夜读",
    shortLabel: "玄墨",
    description: "玄墨暗调羊皮纸与温润亮砂，契合深夜沉浸构思",
    colorScheme: "dark",
    colors: {
      bgCanvas: "#121316",
      bgPaper: "#191B1F",
      bgElevated: "#22252B",
      bgSubtle: "#1E2127",
      border: "#2F333C",
      borderStrong: "#434956",
      inkPrimary: "#E8E3D9",
      inkSecondary: "#C5BEB2",
      inkMuted: "#989286",
      accent: "#D96B52",
      accentHover: "#E57D65",
      accentSoft: "rgba(217, 107, 82, 0.16)",
      success: "#4EA37E",
      successSoft: "rgba(78, 163, 126, 0.16)",
      warning: "#D99B43",
      warningSoft: "rgba(217, 155, 67, 0.16)",
      danger: "#E0685A",
      dangerSoft: "rgba(224, 104, 90, 0.18)",
      gold: "#D9A74A",
      goldSoft: "rgba(217, 167, 74, 0.16)",
      diffInsertBg: "rgba(78, 163, 126, 0.18)",
      diffInsertFg: "#8CD6B4",
      diffDeleteBg: "rgba(217, 107, 82, 0.20)",
      diffDeleteFg: "#F0A292",
    },
    shadows: {
      sm: "0 1px 2px rgba(0, 0, 0, 0.35)",
      md: "0 6px 18px rgba(0, 0, 0, 0.42)",
      paper: "0 1px 4px rgba(0, 0, 0, 0.4), 0 14px 36px rgba(0, 0, 0, 0.48)",
      modal: "0 24px 56px rgba(0, 0, 0, 0.65)",
    },
  },
};

export const TYPOGRAPHY_TOKENS: TypographyTokens = {
  fontSerif:
    '"Songti SC", "Noto Serif SC", "Source Han Serif SC", "STSong", "FangSong", Georgia, "Times New Roman", serif',
  fontSans:
    '"PingFang SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans GB", sans-serif',
  fontMono:
    '"JetBrains Mono", "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  measureCh: "68ch",
  sizes: {
    xs: "11px",
    sm: "12.5px",
    base: "14px",
    md: "15px",
    lg: "17px",
    xl: "20px",
    "2xl": "26px",
    prose: "16.5px",
  },
  lineHeights: {
    tight: 1.25,
    snug: 1.4,
    normal: 1.55,
    relaxed: 1.75,
    prose: 1.9,
  },
};

export const SPACE_TOKENS: SpaceTokens = {
  0: "0px",
  1: "4px",
  2: "8px",
  3: "12px",
  4: "16px",
  5: "20px",
  6: "24px",
  8: "32px",
  10: "40px",
  12: "48px",
  16: "64px",
};

export const RADIUS_TOKENS: RadiusTokens = {
  xs: "3px",
  sm: "6px",
  md: "10px",
  lg: "14px",
  xl: "18px",
  pill: "9999px",
};

export const MOTION_TOKENS: MotionTokens = {
  durationFast: "120ms",
  durationBase: "180ms",
  durationSlow: "280ms",
  easingStandard: "cubic-bezier(0.2, 0, 0, 1)",
  easingEmphasized: "cubic-bezier(0.22, 1, 0.36, 1)",
};

export function isValidThemeId(value: string): value is ThemeId {
  return value === "rice-paper" || value === "bamboo-ink" || value === "midnight-vellum";
}

export function getThemeTokens(themeId: ThemeId): ThemeTokens {
  return THEMES[themeId];
}

export function applyTheme(themeId: ThemeId, root?: HTMLElement): void {
  const target =
    root ?? (typeof document !== "undefined" ? document.documentElement : undefined);
  if (!target) {
    return;
  }
  target.setAttribute("data-tb-theme", themeId);
  target.style.colorScheme = THEMES[themeId].colorScheme;
}
