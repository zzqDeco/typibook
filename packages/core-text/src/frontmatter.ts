import type {
  DocumentFrontmatter,
  NarrativePhase,
  PrivacyPolicy,
} from "@typibook/contracts";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

const PRIVACY_POLICIES = new Set<PrivacyPolicy>([
  "public",
  "pseudonymize",
  "local_only",
  "private_none",
]);

const NARRATIVE_PHASES = new Set<NarrativePhase>([
  "accumulate",
  "advance",
  "climax",
  "release",
]);

const KNOWN_FRONTMATTER_KEYS = new Set([
  "title",
  "pov",
  "time_expr",
  "privacy",
  "phase",
  "tension",
  "summary",
  "locked_spans",
  "keep_spans",
  "tags",
  "extra",
]);

/**
 * Matches YAML frontmatter anchored at index 0 of the document, consuming
 * up to one standard blank separator line after the closing `---` so that:
 *   frontmatterRaw + bodyText === rawText
 *   rawText.slice(bodyOffset) === bodyText
 */
const FRONTMATTER_REGEX =
  /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n[ \t]*\r?\n|\r?\n|$)/;

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .filter((item): item is string | number => typeof item === "string" || typeof item === "number")
    .map((item) => String(item));
  return items;
}

function normalizeFrontmatterRecord(rawObj: Record<string, unknown>): DocumentFrontmatter {
  const result: DocumentFrontmatter = {};
  const extra: Record<string, unknown> = {};

  if (typeof rawObj.title === "string") result.title = rawObj.title;
  if (typeof rawObj.pov === "string") result.pov = rawObj.pov;
  if (typeof rawObj.time_expr === "string") result.time_expr = rawObj.time_expr;
  if (
    typeof rawObj.privacy === "string" &&
    PRIVACY_POLICIES.has(rawObj.privacy as PrivacyPolicy)
  ) {
    result.privacy = rawObj.privacy as PrivacyPolicy;
  }
  if (
    typeof rawObj.phase === "string" &&
    NARRATIVE_PHASES.has(rawObj.phase as NarrativePhase)
  ) {
    result.phase = rawObj.phase as NarrativePhase;
  }
  if (typeof rawObj.tension === "number" && Number.isFinite(rawObj.tension)) {
    result.tension = rawObj.tension;
  }
  if (typeof rawObj.summary === "string") result.summary = rawObj.summary;

  const locked = toStringArray(rawObj.locked_spans);
  if (locked !== undefined) result.locked_spans = locked;

  const keep = toStringArray(rawObj.keep_spans);
  if (keep !== undefined) result.keep_spans = keep;

  const tags = toStringArray(rawObj.tags);
  if (tags !== undefined) result.tags = tags;

  if (
    rawObj.extra &&
    typeof rawObj.extra === "object" &&
    !Array.isArray(rawObj.extra)
  ) {
    Object.assign(extra, rawObj.extra as Record<string, unknown>);
  }

  for (const [key, value] of Object.entries(rawObj)) {
    if (!KNOWN_FRONTMATTER_KEYS.has(key) && value !== undefined) {
      extra[key] = value;
    }
  }

  if (Object.keys(extra).length > 0) {
    result.extra = extra;
  }

  return result;
}

export interface ParsedFrontmatterResult {
  frontmatter: DocumentFrontmatter;
  frontmatterRaw: string;
  bodyText: string;
  bodyOffset: number;
}

export function parseFrontmatter(rawText: string): ParsedFrontmatterResult {
  const match = FRONTMATTER_REGEX.exec(rawText);
  if (!match) {
    return {
      frontmatter: {},
      frontmatterRaw: "",
      bodyText: rawText,
      bodyOffset: 0,
    };
  }

  const frontmatterRaw = match[0];
  const yamlBlock = match[1] ?? "";
  const bodyOffset = frontmatterRaw.length;
  const bodyText = rawText.slice(bodyOffset);

  if (yamlBlock.trim().length === 0) {
    return {
      frontmatter: {},
      frontmatterRaw,
      bodyText,
      bodyOffset,
    };
  }

  try {
    const parsed: unknown = parseYaml(yamlBlock);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        frontmatter: normalizeFrontmatterRecord(parsed as Record<string, unknown>),
        frontmatterRaw,
        bodyText,
        bodyOffset,
      };
    }
  } catch {
    // Gracefully fall back to empty frontmatter on malformed YAML
  }

  return {
    frontmatter: {},
    frontmatterRaw,
    bodyText,
    bodyOffset,
  };
}

export function serializeDocument(
  frontmatter: DocumentFrontmatter,
  bodyText: string,
): string {
  const plain: Record<string, unknown> = {};

  if (frontmatter.title !== undefined) plain.title = frontmatter.title;
  if (frontmatter.pov !== undefined) plain.pov = frontmatter.pov;
  if (frontmatter.time_expr !== undefined) plain.time_expr = frontmatter.time_expr;
  if (frontmatter.privacy !== undefined) plain.privacy = frontmatter.privacy;
  if (frontmatter.phase !== undefined) plain.phase = frontmatter.phase;
  if (frontmatter.tension !== undefined) plain.tension = frontmatter.tension;
  if (frontmatter.summary !== undefined) plain.summary = frontmatter.summary;
  if (frontmatter.locked_spans !== undefined) {
    plain.locked_spans = [...frontmatter.locked_spans];
  }
  if (frontmatter.keep_spans !== undefined) {
    plain.keep_spans = [...frontmatter.keep_spans];
  }
  if (frontmatter.tags !== undefined) plain.tags = [...frontmatter.tags];

  if (frontmatter.extra) {
    for (const [key, value] of Object.entries(frontmatter.extra)) {
      if (!KNOWN_FRONTMATTER_KEYS.has(key) && value !== undefined) {
        plain[key] = value;
      }
    }
  }

  if (Object.keys(plain).length === 0) {
    return bodyText;
  }

  const yamlText = stringifyYaml(plain, { lineWidth: 0 });
  const normalizedYaml = yamlText.endsWith("\n") ? yamlText : `${yamlText}\n`;

  if (bodyText.length === 0) {
    return `---\n${normalizedYaml}---\n`;
  }

  return `---\n${normalizedYaml}---\n\n${bodyText}`;
}

export function updateDocumentFrontmatter(
  rawText: string,
  patch: Partial<DocumentFrontmatter>,
): string {
  const parsed = parseFrontmatter(rawText);
  const merged: DocumentFrontmatter = {
    ...parsed.frontmatter,
  };

  if (parsed.frontmatter.extra) {
    merged.extra = { ...parsed.frontmatter.extra };
  }

  const keys = Object.keys(patch) as Array<keyof DocumentFrontmatter>;
  for (const key of keys) {
    const value = patch[key];
    if (value === undefined) {
      delete merged[key];
    } else if (key === "extra" && value && typeof value === "object") {
      merged.extra = {
        ...(merged.extra ?? {}),
        ...(value as Record<string, unknown>),
      };
    } else {
      (merged as Record<string, unknown>)[key] = value;
    }
  }

  return serializeDocument(merged, parsed.bodyText);
}
