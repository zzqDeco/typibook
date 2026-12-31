import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type {
  BiTemporalAssertion,
  CanonEntityDoc,
  SecretTier,
  StyleSpec,
  SymbolKind,
  SymbolNode,
  UpsertCanonEntityRequest,
} from "@typibook/contracts";
import { parseFrontmatter } from "@typibook/core-text";

export interface CanonFileEntry {
  path: string;
  content: string;
}

const VALID_SYMBOL_KINDS = new Set<SymbolKind>([
  "character",
  "location",
  "item",
  "secret",
  "motif",
  "person",
  "mood",
  "concept",
]);

const VALID_SECRET_TIERS = new Set<SecretTier>(["open", "confidential", "top_secret"]);

function parseRawFrontmatterRecord(content: string): {
  meta: Record<string, unknown>;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: content.trim() };
  }
  try {
    const parsed = parseYaml(match[1]);
    return {
      meta: parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {},
      body: match[2].trim(),
    };
  } catch {
    return { meta: {}, body: content.trim() };
  }
}

export function parseStyleSpecMarkdown(content: string | null): StyleSpec {
  const defaults: StyleSpec = {
    stance: "克制、具象、保留作者原声，拒绝公文腔与空泛套话。",
    tabooPhrases: ["不仅如此", "与此同时", "眼中闪过一丝不易察觉的", "宛如一幅画卷"],
    voiceAnchors: [],
    rhythmGuidance: "长短句交替，以动作与感官细节承载情绪，不代替读者总结意义。",
  };

  if (!content) return defaults;

  const { meta, body } = parseRawFrontmatterRecord(content);
  const stance =
    typeof meta.stance === "string" && meta.stance.trim() ? meta.stance.trim() : defaults.stance;
  const rhythmGuidance =
    typeof meta.rhythm === "string" && meta.rhythm.trim()
      ? meta.rhythm.trim()
      : defaults.rhythmGuidance;
  const tabooPhrases = Array.isArray(meta.taboo_phrases)
    ? meta.taboo_phrases.map(String).filter(Boolean)
    : defaults.tabooPhrases;

  // Extract blockquote paragraphs or list sections as voice anchors
  const anchors: string[] = [];
  if (Array.isArray(meta.voice_anchors)) {
    for (const a of meta.voice_anchors) {
      if (typeof a === "string" && a.trim()) anchors.push(a.trim());
    }
  }
  const quoteBlocks = body.match(/^>.*(?:\n>.*)*/gm);
  if (quoteBlocks) {
    for (const block of quoteBlocks) {
      const cleaned = block
        .split("\n")
        .map((line) => line.replace(/^>\s?/, "").trim())
        .join("")
        .trim();
      if (cleaned.length > 0 && !anchors.includes(cleaned)) {
        anchors.push(cleaned);
      }
    }
  }

  return {
    stance,
    tabooPhrases,
    voiceAnchors: anchors,
    rhythmGuidance,
  };
}

export function parseCanonEntitiesFromFiles(
  workspaceId: string,
  files: CanonFileEntry[],
): { symbols: SymbolNode[]; assertions: BiTemporalAssertion[] } {
  const symbols: SymbolNode[] = [];
  const assertions: BiTemporalAssertion[] = [];

  for (const file of files) {
    if (!file.path.startsWith("entities/") || !file.path.endsWith(".md")) {
      continue;
    }

    const { meta, body } = parseRawFrontmatterRecord(file.content);
    const fallbackId = file.path
      .replace(/^entities\//, "")
      .replace(/\.md$/, "")
      .trim();

    const id = typeof meta.id === "string" && meta.id.trim() ? meta.id.trim() : fallbackId;
    const rawKind = typeof meta.kind === "string" ? (meta.kind as SymbolKind) : "character";
    const kind: SymbolKind = VALID_SYMBOL_KINDS.has(rawKind) ? rawKind : "character";
    const canonicalName =
      typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : id;

    const rawSecretTier =
      typeof meta.secret_tier === "string" ? (meta.secret_tier as SecretTier) : "open";
    const secretTier: SecretTier = VALID_SECRET_TIERS.has(rawSecretTier)
      ? rawSecretTier
      : "open";

    const maskPresentation =
      typeof meta.mask_presentation === "string" && meta.mask_presentation.trim()
        ? meta.mask_presentation.trim()
        : undefined;

    const aliases: SymbolNode["aliases"] = [];
    if (Array.isArray(meta.aliases)) {
      for (const item of meta.aliases) {
        if (typeof item === "string" && item.trim()) {
          aliases.push({ alias: item.trim(), fromTick: 0 });
        } else if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          if (typeof obj.alias === "string" && obj.alias.trim()) {
            aliases.push({
              alias: obj.alias.trim(),
              fromTick: typeof obj.fromTick === "number" ? obj.fromTick : 0,
            });
          }
        }
      }
    }

    const attributes: Record<string, unknown> =
      meta.attributes && typeof meta.attributes === "object" && !Array.isArray(meta.attributes)
        ? { ...(meta.attributes as Record<string, unknown>) }
        : {};

    if (typeof meta.origin_state === "string") {
      attributes.originState = meta.origin_state;
    }
    if (typeof meta.horizon_trend === "string") {
      attributes.horizonTrend = meta.horizon_trend;
    }
    if (typeof meta.truth === "string") {
      attributes.truth = meta.truth;
    }
    if (typeof meta.reader_question === "string") {
      attributes.readerQuestion = meta.reader_question;
    }
    if (Array.isArray(meta.secret_keywords)) {
      attributes.secretKeywords = meta.secret_keywords.map(String);
    }

    const description =
      typeof meta.description === "string" && meta.description.trim()
        ? meta.description.trim()
        : body.split(/\n\s*\n/)[0]?.replace(/^#+\s*/, "").trim() || canonicalName;

    symbols.push({
      id,
      workspaceId,
      kind,
      canonicalName,
      aliases,
      secretTier,
      ...(maskPresentation ? { maskPresentation } : {}),
      description,
      attributes,
    });

    // Convert explicit initial attributes into tick=0 canon assertions for conflict triage
    for (const [pred, val] of Object.entries(attributes)) {
      if (
        pred === "originState" ||
        pred === "horizonTrend" ||
        pred === "readerQuestion" ||
        pred === "secretKeywords"
      ) {
        continue;
      }
      assertions.push({
        id: `canon_${id}_${pred}`,
        workspaceId,
        subjectIds: [id],
        predicate: pred,
        value: val,
        tick: 0,
        source: "canon",
        confidence: 1,
        status: "active",
      });
    }

    // Optional initial knowing declarations in entity frontmatter
    if (meta.knowing && typeof meta.knowing === "object" && !Array.isArray(meta.knowing)) {
      for (const [secretId, level] of Object.entries(meta.knowing as Record<string, unknown>)) {
        if (typeof level === "string") {
          assertions.push({
            id: `canon_${id}_knows_${secretId}`,
            workspaceId,
            subjectIds: [id],
            predicate: `knows:${secretId}`,
            value: level,
            tick: 0,
            source: "canon",
            confidence: 1,
            status: "active",
          });
        }
      }
    }
  }

  return { symbols, assertions };
}

export function extractNorthStarText(content: string | null): string {
  if (!content) return "";
  const { bodyText } = parseFrontmatter(content);
  return bodyText.trim() || content.trim();
}

export function sanitizeCanonEntityId(rawId: string): string {
  const cleaned = rawId
    .trim()
    .replace(/[/\\:*?"<>|\s]+/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid canon entity id: "${rawId}"`);
  }
  return cleaned;
}

export function parseCanonEntityDetails(
  _workspaceId: string,
  files: CanonFileEntry[],
): CanonEntityDoc[] {
  const entities: CanonEntityDoc[] = [];

  for (const file of files) {
    if (!file.path.startsWith("entities/") || !file.path.endsWith(".md")) {
      continue;
    }

    const { meta, body } = parseRawFrontmatterRecord(file.content);
    const fallbackId = file.path
      .replace(/^entities\//, "")
      .replace(/\.md$/, "")
      .trim();

    const id = typeof meta.id === "string" && meta.id.trim() ? meta.id.trim() : fallbackId;
    const rawKind = typeof meta.kind === "string" ? (meta.kind as SymbolKind) : "character";
    const kind: SymbolKind = VALID_SYMBOL_KINDS.has(rawKind) ? rawKind : "character";
    const name = typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : id;

    const rawSecretTier =
      typeof meta.secret_tier === "string" ? (meta.secret_tier as SecretTier) : "open";
    const secretTier: SecretTier = VALID_SECRET_TIERS.has(rawSecretTier)
      ? rawSecretTier
      : "open";

    const aliases: Array<{ alias: string; fromTick: number }> = [];
    if (Array.isArray(meta.aliases)) {
      for (const item of meta.aliases) {
        if (typeof item === "string" && item.trim()) {
          aliases.push({ alias: item.trim(), fromTick: 0 });
        } else if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          if (typeof obj.alias === "string" && obj.alias.trim()) {
            aliases.push({
              alias: obj.alias.trim(),
              fromTick: typeof obj.fromTick === "number" ? obj.fromTick : 0,
            });
          }
        }
      }
    }

    const maskPresentation =
      typeof meta.mask_presentation === "string" && meta.mask_presentation.trim()
        ? meta.mask_presentation.trim()
        : undefined;
    const truth =
      typeof meta.truth === "string" && meta.truth.trim() ? meta.truth.trim() : undefined;
    const readerQuestion =
      typeof meta.reader_question === "string" && meta.reader_question.trim()
        ? meta.reader_question.trim()
        : undefined;
    const secretKeywords = Array.isArray(meta.secret_keywords)
      ? meta.secret_keywords.map(String).filter(Boolean)
      : undefined;
    const originState =
      typeof meta.origin_state === "string" && meta.origin_state.trim()
        ? meta.origin_state.trim()
        : undefined;
    const horizonTrend =
      typeof meta.horizon_trend === "string" && meta.horizon_trend.trim()
        ? meta.horizon_trend.trim()
        : undefined;

    const customAttributes =
      meta.attributes && typeof meta.attributes === "object" && !Array.isArray(meta.attributes)
        ? { ...(meta.attributes as Record<string, unknown>) }
        : undefined;

    let knowing: Record<string, string> | undefined;
    if (meta.knowing && typeof meta.knowing === "object" && !Array.isArray(meta.knowing)) {
      const entries = Object.entries(meta.knowing as Record<string, unknown>).filter(
        (pair): pair is [string, string] => typeof pair[1] === "string",
      );
      if (entries.length > 0) {
        knowing = Object.fromEntries(entries);
      }
    }

    const description =
      typeof meta.description === "string" && meta.description.trim()
        ? meta.description.trim()
        : body.split(/\n\s*\n/)[0]?.replace(/^#+\s*/, "").trim() || name;

    entities.push({
      id,
      relativePath: file.path,
      name,
      kind,
      secretTier,
      aliases,
      description,
      ...(maskPresentation ? { maskPresentation } : {}),
      ...(truth ? { truth } : {}),
      ...(readerQuestion ? { readerQuestion } : {}),
      ...(secretKeywords && secretKeywords.length > 0 ? { secretKeywords } : {}),
      ...(originState ? { originState } : {}),
      ...(horizonTrend ? { horizonTrend } : {}),
      ...(customAttributes && Object.keys(customAttributes).length > 0
        ? { attributes: customAttributes }
        : {}),
      ...(knowing ? { knowing } : {}),
      bodyNotes: body,
      rawMarkdown: file.content,
    });
  }

  return entities.sort((a, b) => a.id.localeCompare(b.id));
}

export function serializeCanonEntityMarkdown(req: UpsertCanonEntityRequest): {
  id: string;
  relativePath: string;
  content: string;
} {
  const id = sanitizeCanonEntityId(req.id);
  const name = req.name.trim() || id;
  const kind: SymbolKind = VALID_SYMBOL_KINDS.has(req.kind) ? req.kind : "character";
  const secretTier: SecretTier = VALID_SECRET_TIERS.has(req.secretTier)
    ? req.secretTier
    : "open";

  const frontmatter: Record<string, unknown> = {
    id,
    kind,
    name,
  };

  const cleanedAliases = (req.aliases ?? [])
    .map((a) => ({
      alias: a.alias.trim(),
      fromTick: Number.isFinite(a.fromTick) ? Math.max(0, Math.floor(a.fromTick)) : 0,
    }))
    .filter((a) => a.alias.length > 0);
  if (cleanedAliases.length > 0) {
    frontmatter.aliases = cleanedAliases;
  }

  frontmatter.secret_tier = secretTier;

  if (req.maskPresentation?.trim()) {
    frontmatter.mask_presentation = req.maskPresentation.trim();
  }
  if (req.truth?.trim()) {
    frontmatter.truth = req.truth.trim();
  }
  if (req.readerQuestion?.trim()) {
    frontmatter.reader_question = req.readerQuestion.trim();
  }
  const cleanedKeywords = (req.secretKeywords ?? []).map((k) => k.trim()).filter(Boolean);
  if (cleanedKeywords.length > 0) {
    frontmatter.secret_keywords = cleanedKeywords;
  }
  if (req.originState?.trim()) {
    frontmatter.origin_state = req.originState.trim();
  }
  if (req.horizonTrend?.trim()) {
    frontmatter.horizon_trend = req.horizonTrend.trim();
  }
  if (req.description?.trim()) {
    frontmatter.description = req.description.trim();
  }
  if (req.attributes && Object.keys(req.attributes).length > 0) {
    frontmatter.attributes = req.attributes;
  }
  if (req.knowing && Object.keys(req.knowing).length > 0) {
    frontmatter.knowing = req.knowing;
  }

  const yamlText = stringifyYaml(frontmatter).trimEnd();
  const body = (req.bodyNotes ?? "").trim();
  const content = body ? `---\n${yamlText}\n---\n\n${body}\n` : `---\n${yamlText}\n---\n`;

  return {
    id,
    relativePath: `entities/${id}.md`,
    content,
  };
}
