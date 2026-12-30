import type { Diagnostic, ParsedDocument } from "@typibook/contracts";
import { normalizeText } from "@typibook/core-text";
import {
  computeDiagnosticStableKey,
  MIN_VERIFIED_QUOTE_NORM_LENGTH,
} from "./quote-verifier";

export const BUILTIN_AI_CLICHES: readonly string[] = [
  "不仅如此",
  "与此同时",
  "眼中闪过一丝",
  "不易察觉的",
  "宛如一幅",
  "在这一刻仿佛凝固",
  "嘴角勾起一抹",
  "空气仿佛静止",
  "深吸一口气",
  "不由得",
  "一股难以言喻的",
  "仿佛时间在这一刻",
  "心中涌起一股",
  "令人不禁",
  "话音刚落",
  "嘴角微微上扬",
  "眸光微动",
  "不禁陷入沉思",
];

const DIALOGUE_SEGMENT_REGEX = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/g;

const THIRD_PERSON_OMNISCIENT_PATTERNS =
  /(?:他|她)(?:心想|暗自思忖|不知道的是|心中暗道|暗自庆幸|心里明白|心里清楚|万万没想到|暗想)|在(?:他|她)内心深处/g;

const CLAUSE_STOP_CHARS = new Set([
  "。",
  "！",
  "？",
  "；",
  "，",
  "\n",
  "\r",
  ".",
  "!",
  "?",
  ";",
]);

function isFirstPersonPov(pov: string | undefined): boolean {
  if (!pov) return false;
  const trimmed = pov.trim().toLowerCase();
  if (trimmed.length === 0) return false;
  return (
    trimmed === "我" ||
    trimmed.startsWith("我") ||
    trimmed === "first" ||
    trimmed === "first-person" ||
    trimmed === "first_person" ||
    trimmed.includes("first-person") ||
    trimmed.includes("first person") ||
    trimmed.includes("第一人称")
  );
}

/**
 * Masks quoted dialogue segments with equal-length spaces so regex match
 * indices on the masked string align 1:1 with `text`.
 */
function maskDialogueSegments(text: string): string {
  return text.replace(DIALOGUE_SEGMENT_REGEX, (segment) =>
    " ".repeat(segment.length),
  );
}

/**
 * Extracts an exact substring of `text` covering `[matchStart, matchEnd)`.
 * When the matched token itself has < 4 normalized chars (e.g. `不由得`, `他心想`),
 * expands within clause/window bounds so the quote survives strict QuoteVerifier rules.
 */
function extractAnchoredQuote(
  text: string,
  matchStart: number,
  matchEnd: number,
  boundsMask?: string,
): string {
  const direct = text.slice(matchStart, matchEnd);
  if (normalizeText(direct).length >= MIN_VERIFIED_QUOTE_NORM_LENGTH) {
    return direct;
  }

  let left = matchStart;
  let right = matchEnd;

  // Prefer expanding within the same clause and outside masked dialogue regions
  while (
    normalizeText(text.slice(left, right)).length < MIN_VERIFIED_QUOTE_NORM_LENGTH &&
    (left > 0 || right < text.length)
  ) {
    let progressed = false;

    if (
      right < text.length &&
      !CLAUSE_STOP_CHARS.has(text[right]) &&
      (!boundsMask || boundsMask[right] !== " " || text[right] === " ")
    ) {
      right++;
      progressed = true;
    }

    if (
      normalizeText(text.slice(left, right)).length < MIN_VERIFIED_QUOTE_NORM_LENGTH &&
      left > 0 &&
      !CLAUSE_STOP_CHARS.has(text[left - 1]) &&
      (!boundsMask || boundsMask[left - 1] !== " " || text[left - 1] === " ")
    ) {
      left--;
      progressed = true;
    }

    if (!progressed) break;
  }

  // Fallback: expand across punctuation if clause itself was very short
  while (
    normalizeText(text.slice(left, right)).length < MIN_VERIFIED_QUOTE_NORM_LENGTH &&
    (left > 0 || right < text.length)
  ) {
    if (right < text.length) {
      right++;
    } else if (left > 0) {
      left--;
    } else {
      break;
    }
  }

  return text.slice(left, right);
}

export interface StaticProseLinterOptions {
  extraTabooPhrases?: string[];
  disablePovCheck?: boolean;
  workspaceId?: string;
}

export interface ProseRhythmStats {
  avgSpanLength: number;
  dialogueRatio: number;
  spanCount: number;
}

export interface StaticProseLinterResult {
  diagnostics: Diagnostic[];
  rhythmStats: ProseRhythmStats;
}

export function runStaticProseLinter(
  doc: ParsedDocument,
  options?: StaticProseLinterOptions,
): StaticProseLinterResult {
  const diagnostics: Diagnostic[] = [];
  const workspaceId = options?.workspaceId ?? "";
  const now = new Date().toISOString();

  // Deduplicate combined cliché / taboo phrase list
  const phraseSet = new Set<string>(BUILTIN_AI_CLICHES);
  if (options?.extraTabooPhrases) {
    for (let i = 0; i < options.extraTabooPhrases.length; i++) {
      const phrase = options.extraTabooPhrases[i].trim();
      if (phrase.length > 0) {
        phraseSet.add(phrase);
      }
    }
  }
  const phrases = Array.from(phraseSet);

  const checkPovDrift =
    !options?.disablePovCheck && isFirstPersonPov(doc.meta.frontmatter.pov);

  let totalChars = 0;
  let totalDialogueChars = 0;
  let diagCounter = 0;

  for (let s = 0; s < doc.spans.length; s++) {
    const span = doc.spans[s];
    const text = span.text;
    totalChars += text.length;

    const dialogueMatches = text.match(DIALOGUE_SEGMENT_REGEX);
    if (dialogueMatches) {
      for (let d = 0; d < dialogueMatches.length; d++) {
        totalDialogueChars += dialogueMatches[d].length;
      }
    }

    const seenKeysInSpan = new Set<string>();

    // 1. AI cliché / taboo phrase detection
    for (let p = 0; p < phrases.length; p++) {
      const phrase = phrases[p];
      const hitIndex = text.indexOf(phrase);
      if (hitIndex === -1) continue;

      const quote = extractAnchoredQuote(text, hitIndex, hitIndex + phrase.length);
      const stableKey = computeDiagnosticStableKey(
        doc.meta.docId,
        "rule",
        "ai_cliche",
        quote,
      );
      if (seenKeysInSpan.has(stableKey)) continue;
      seenKeysInSpan.add(stableKey);

      diagCounter++;
      diagnostics.push({
        id: `lint_${doc.meta.docId}_${span.index}_${diagCounter}`,
        stableKey,
        workspaceId,
        docId: doc.meta.docId,
        spanId: span.spanId,
        layer: "rule",
        severity: "hint",
        rubric: "ai_cliche",
        quote,
        quoteVerified: true,
        message: `检测到常见套话或禁用表达「${phrase}」，建议替换为更具体的动作或感官细节。`,
        suggestion: `尝试改写「${phrase}」，用具体细节而非抽象套语传达情绪与节奏。`,
        status: "active",
        createdAt: now,
      });
    }

    // 2. First-person POV drift detection (non-dialogue prose only)
    if (checkPovDrift) {
      const masked = maskDialogueSegments(text);
      THIRD_PERSON_OMNISCIENT_PATTERNS.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = THIRD_PERSON_OMNISCIENT_PATTERNS.exec(masked)) !== null) {
        const hitStart = match.index;
        const hitEnd = hitStart + match[0].length;
        const quote = extractAnchoredQuote(text, hitStart, hitEnd, masked);
        const stableKey = computeDiagnosticStableKey(
          doc.meta.docId,
          "rule",
          "pov_drift",
          quote,
        );
        if (seenKeysInSpan.has(stableKey)) continue;
        seenKeysInSpan.add(stableKey);

        diagCounter++;
        diagnostics.push({
          id: `lint_${doc.meta.docId}_${span.index}_${diagCounter}`,
          stableKey,
          workspaceId,
          docId: doc.meta.docId,
          spanId: span.spanId,
          layer: "rule",
          severity: "warning",
          rubric: "pov_drift",
          quote,
          quoteVerified: true,
          message: `第一人称视角下出现全知心理描写「${match[0]}」，可能导致视角漂移。`,
          suggestion: `改为通过「我」可见的表情、停顿或动作来侧面推测对方心理。`,
          status: "active",
          createdAt: now,
        });
      }
    }
  }

  const spanCount = doc.spans.length;
  const avgSpanLength = spanCount > 0 ? totalChars / spanCount : 0;
  const dialogueRatio =
    totalChars > 0 ? Math.min(1, totalDialogueChars / totalChars) : 0;

  return {
    diagnostics,
    rhythmStats: {
      avgSpanLength,
      dialogueRatio,
      spanCount,
    },
  };
}
