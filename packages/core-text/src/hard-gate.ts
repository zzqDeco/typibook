import type {
  HardGateReport,
} from "@typibook/contracts";
import { normalizeText } from "./span-anchor";

const THINK_TAG_REGEX = /<think\b[^>]*>|<\/think>/gi;

/**
 * Strips well-formed `<think>...</think>` blocks.
 * Flags unclosed `<think>` or stray `</think>` as `thinkLeak: true`.
 */
export function stripThinkTags(raw: string): { cleaned: string; thinkLeak: boolean } {
  let depth = 0;
  let thinkLeak = false;
  let cursor = 0;
  const parts: string[] = [];

  for (const match of raw.matchAll(THINK_TAG_REGEX)) {
    const tag = match[0];
    const index = match.index ?? 0;
    const isClose = tag.charCodeAt(1) === 47; // '/'

    if (!isClose) {
      if (depth === 0) {
        parts.push(raw.slice(cursor, index));
      }
      depth++;
    } else {
      if (depth === 0) {
        // Stray </think> without matching <think>
        thinkLeak = true;
        parts.push(raw.slice(cursor, index));
        cursor = index + tag.length;
      } else {
        depth--;
        if (depth === 0) {
          cursor = index + tag.length;
        }
      }
    }
  }

  if (depth > 0) {
    // Unclosed <think>
    thinkLeak = true;
  } else {
    parts.push(raw.slice(cursor));
  }

  return {
    cleaned: parts.join("").trim(),
    thinkLeak,
  };
}

/**
 * Computes sliding 12-char n-gram duplicate ratio over normalized text.
 * Returns 0 when normalized text length is < 120 characters.
 */
export function computeRep12Ratio(text: string): number {
  const chars = Array.from(normalizeText(text));
  if (chars.length < 120) return 0;

  const n = 12;
  const total = chars.length - n + 1;
  const seen = new Set<string>();

  for (let i = 0; i < total; i++) {
    let gram = "";
    for (let j = 0; j < n; j++) {
      gram += chars[i + j];
    }
    seen.add(gram);
  }

  return (total - seen.size) / total;
}

/**
 * Detects whether any substring of length 12..160 repeats consecutively >= 3 times
 * in normalized text.
 */
export function detectPeriodicLoop(text: string): boolean {
  const chars = Array.from(normalizeText(text));
  const len = chars.length;
  if (len < 36) return false;

  const maxPeriod = Math.min(160, Math.floor(len / 3));
  for (let p = 12; p <= maxPeriod; p++) {
    let matchRun = 0;
    const needed = 2 * p;
    for (let i = 0; i < len - p; i++) {
      if (chars[i] === chars[i + p]) {
        matchRun++;
        if (matchRun >= needed) {
          return true;
        }
      } else {
        matchRun = 0;
      }
    }
  }

  return false;
}

/**
 * Verifies every protected keepSpan survives in `newText` after punctuation/whitespace normalization.
 */
export function verifyKeepSpans(
  newText: string,
  keepSpans: string[],
): { passed: boolean; missing: string[] } {
  if (!keepSpans || keepSpans.length === 0) {
    return { passed: true, missing: [] };
  }

  const normNew = normalizeText(newText);
  const missing: string[] = [];

  for (let i = 0; i < keepSpans.length; i++) {
    const ks = keepSpans[i];
    if (!ks) continue;
    const normKs = normalizeText(ks);
    if (normKs.length === 0) {
      if (!newText.includes(ks)) {
        missing.push(ks);
      }
    } else if (!normNew.includes(normKs)) {
      missing.push(ks);
    }
  }

  return {
    passed: missing.length === 0,
    missing,
  };
}

const TRUNCATION_STOP_REASONS = new Set([
  "max_tokens",
  "length",
  "truncated",
  "token_limit",
  "max_output_tokens",
]);

export interface HardGateOptions {
  keepSpans?: string[];
  stopReason?: string;
  maxRep12?: number;
}

export function runDeterministicHardGate(
  rawText: string,
  options?: HardGateOptions,
): HardGateReport {
  const { cleaned, thinkLeak } = stripThinkTags(rawText);
  const stopReason = options?.stopReason?.trim().toLowerCase() ?? "";
  const truncated = stopReason.length > 0 && TRUNCATION_STOP_REASONS.has(stopReason);

  const maxRep12 = options?.maxRep12 ?? 0.1;
  const rep12Ratio = computeRep12Ratio(cleaned);
  const periodicLoop = detectPeriodicLoop(cleaned);
  const keepCheck = verifyKeepSpans(cleaned, options?.keepSpans ?? []);

  const reasons: string[] = [];
  if (thinkLeak) {
    reasons.push("Detected unclosed <think> or stray </think> tag leak");
  }
  if (truncated) {
    reasons.push(`Output truncated (stopReason=${options?.stopReason})`);
  }
  if (cleaned.trim().length === 0) {
    reasons.push("Output text is empty after cleaning");
  }
  if (rep12Ratio >= maxRep12) {
    reasons.push(
      `12-char n-gram repetition ratio ${rep12Ratio.toFixed(3)} >= ${maxRep12}`,
    );
  }
  if (periodicLoop) {
    reasons.push("Detected consecutive periodic repetition loop (>= 3 repeats)");
  }
  if (!keepCheck.passed) {
    reasons.push(`Missing protected keep_spans: ${keepCheck.missing.join(", ")}`);
  }

  const passed =
    !thinkLeak &&
    !truncated &&
    cleaned.trim().length > 0 &&
    rep12Ratio < maxRep12 &&
    !periodicLoop &&
    keepCheck.passed;

  return {
    passed,
    thinkLeak,
    truncated,
    rep12Ratio,
    periodicLoop,
    keepSpansPassed: keepCheck.passed,
    missingKeepSpans: keepCheck.missing,
    cleanedText: cleaned,
    reasons,
  };
}
