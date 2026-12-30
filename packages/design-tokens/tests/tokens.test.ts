import { describe, expect, test } from "bun:test";
import {
  MOTION_TOKENS,
  RADIUS_TOKENS,
  SPACE_TOKENS,
  THEME_IDS,
  THEMES,
  TYPOGRAPHY_TOKENS,
  applyTheme,
  getThemeTokens,
  isValidThemeId,
  type ThemeId,
} from "../src/index";

const REQUIRED_COLOR_KEYS = [
  "bgCanvas",
  "bgPaper",
  "bgElevated",
  "bgSubtle",
  "border",
  "borderStrong",
  "inkPrimary",
  "inkSecondary",
  "inkMuted",
  "accent",
  "accentHover",
  "accentSoft",
  "success",
  "successSoft",
  "warning",
  "warningSoft",
  "danger",
  "dangerSoft",
  "gold",
  "goldSoft",
  "diffInsertBg",
  "diffInsertFg",
  "diffDeleteBg",
  "diffDeleteFg",
] as const;

const REQUIRED_SHADOW_KEYS = ["sm", "md", "paper", "modal"] as const;

describe("@typibook/design-tokens", () => {
  test("exports all 3 editorial themes with complete non-empty tokens", () => {
    expect(THEME_IDS).toEqual(["rice-paper", "bamboo-ink", "midnight-vellum"]);

    for (const id of THEME_IDS) {
      const theme = THEMES[id];
      expect(theme).toBeDefined();
      expect(theme.id).toBe(id);
      expect(theme.name.length).toBeGreaterThan(0);
      expect(theme.shortLabel.length).toBeGreaterThan(0);
      expect(theme.description.length).toBeGreaterThan(0);
      expect(["light", "dark"]).toContain(theme.colorScheme);

      for (const key of REQUIRED_COLOR_KEYS) {
        expect(typeof theme.colors[key]).toBe("string");
        expect(theme.colors[key].trim().length).toBeGreaterThan(0);
      }
      for (const key of REQUIRED_SHADOW_KEYS) {
        expect(typeof theme.shadows[key]).toBe("string");
        expect(theme.shadows[key].trim().length).toBeGreaterThan(0);
      }
    }
  });

  test("preserves exact East-Asian editorial palette anchor values", () => {
    expect(THEMES["rice-paper"].colors.bgCanvas).toBe("#F6F2EA");
    expect(THEMES["rice-paper"].colors.bgPaper).toBe("#FFFDF9");
    expect(THEMES["rice-paper"].colors.accent).toBe("#9E3B2B");
    expect(THEMES["rice-paper"].colors.success).toBe("#2A6049");
    expect(THEMES["rice-paper"].colors.gold).toBe("#B8862D");

    expect(THEMES["bamboo-ink"].colors.bgCanvas).toBe("#EDE4D0");
    expect(THEMES["bamboo-ink"].colors.bgPaper).toBe("#F6EFE0");
    expect(THEMES["bamboo-ink"].colors.accent).toBe("#8F3524");

    expect(THEMES["midnight-vellum"].colors.bgCanvas).toBe("#121316");
    expect(THEMES["midnight-vellum"].colors.bgPaper).toBe("#191B1F");
    expect(THEMES["midnight-vellum"].colors.accent).toBe("#D96B52");
    expect(THEMES["midnight-vellum"].colorScheme).toBe("dark");
  });

  test("exports typography, spacing, radius, and motion token groups", () => {
    expect(TYPOGRAPHY_TOKENS.measureCh).toBe("68ch");
    expect(TYPOGRAPHY_TOKENS.lineHeights.prose).toBe(1.9);
    expect(TYPOGRAPHY_TOKENS.fontSerif).toContain("serif");
    expect(SPACE_TOKENS[4]).toBe("16px");
    expect(RADIUS_TOKENS.pill).toBe("9999px");
    expect(MOTION_TOKENS.durationBase).toBe("180ms");
  });

  test("validates theme ids and applies theme safely to a mock root", () => {
    expect(isValidThemeId("rice-paper")).toBe(true);
    expect(isValidThemeId("bamboo-ink")).toBe(true);
    expect(isValidThemeId("midnight-vellum")).toBe(true);
    expect(isValidThemeId("neon-purple")).toBe(false);

    const attrs: Record<string, string> = {};
    const mockRoot = {
      setAttribute: (k: string, v: string) => {
        attrs[k] = v;
      },
      style: { colorScheme: "" },
    } as unknown as HTMLElement;

    const chosen: ThemeId = "midnight-vellum";
    applyTheme(chosen, mockRoot);
    expect(attrs["data-tb-theme"]).toBe("midnight-vellum");
    expect(mockRoot.style.colorScheme).toBe("dark");
    expect(getThemeTokens(chosen).id).toBe("midnight-vellum");

    // Calling without a root in a non-DOM runtime must not throw
    expect(() => applyTheme("rice-paper")).not.toThrow();
  });
});
