import type {
  ParsedDocument,
  Span,
  SpanAnchor,
  SpanReconcileEntry,
} from "@typibook/contracts";
import { parseFrontmatter } from "./frontmatter";

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x00000100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/**
 * Pure-TS UTF-8 encoder (zero Node/DOM dependencies).
 */
function encodeUtf8Bytes(input: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let codePoint = input.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = ((codePoint - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return bytes;
}

function hash64BigInt(input: string): bigint {
  let hash = FNV_OFFSET_BASIS_64;
  const bytes = encodeUtf8Bytes(input);
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  // Murmur3 fmix64 avalanche for uniform 64-bit bit dispersion
  hash ^= hash >> 33n;
  hash = (hash * 0xff51afd7ed558ccdn) & MASK_64;
  hash ^= hash >> 33n;
  hash = (hash * 0xc4ceb9fe1a85ec53n) & MASK_64;
  hash ^= hash >> 33n;
  return hash;
}

/**
 * Strips whitespace and Chinese/English punctuation for resilient text matching.
 */
export function normalizeText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{Z}~`\u200B-\u200D\uFEFF]+/gu, "")
    .toLowerCase();
}

/**
 * Deterministic 64-bit hex FNV-1a + fmix64 pure-TS hash (16 lowercase hex chars).
 */
export function computeContentHash(text: string): string {
  return hash64BigInt(text).toString(16).padStart(16, "0");
}

const CJK_RUN_REGEX =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const LATIN_WORD_REGEX = /[a-z0-9]+/g;

function extractSimHashFeatures(text: string): string[] {
  const prepared = text.normalize("NFKC").toLowerCase();
  const features: string[] = [];

  for (const match of prepared.matchAll(CJK_RUN_REGEX)) {
    const chars = Array.from(match[0]);
    if (chars.length === 1) {
      features.push(`c1:${chars[0]}`);
    } else {
      for (let i = 0; i < chars.length - 1; i++) {
        features.push(`c2:${chars[i]}${chars[i + 1]}`);
      }
    }
  }

  for (const match of prepared.matchAll(LATIN_WORD_REGEX)) {
    features.push(`w:${match[0]}`);
  }

  return features;
}

/**
 * 64-bit CJK bigram + Latin word SimHash encoded as a 16-char lowercase hex string.
 */
export function computeSimHash(text: string): string {
  const features = extractSimHashFeatures(text);
  if (features.length === 0) {
    return "0000000000000000";
  }

  const weights = new Int32Array(64);
  for (let f = 0; f < features.length; f++) {
    const h = hash64BigInt(features[f]);
    for (let bit = 0; bit < 64; bit++) {
      if (((h >> BigInt(bit)) & 1n) === 1n) {
        weights[bit] += 1;
      } else {
        weights[bit] -= 1;
      }
    }
  }

  let fingerprint = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (weights[bit] > 0) {
      fingerprint |= 1n << BigInt(bit);
    }
  }

  return fingerprint.toString(16).padStart(16, "0");
}

/**
 * Computes normalized Hamming similarity (0..1) between two 64-bit hex SimHashes.
 */
export function simHashSimilarity(a: string, b: string): number {
  if (!a || !b) return a === b ? 1 : 0;
  if (a === b) return 1;
  try {
    const ha = BigInt(`0x${a}`) & MASK_64;
    const hb = BigInt(`0x${b}`) & MASK_64;
    let xor = ha ^ hb;
    let diffBits = 0;
    while (xor !== 0n) {
      xor &= xor - 1n;
      diffBits++;
    }
    return (64 - diffBits) / 64;
  } catch {
    return 0;
  }
}

const CJK_CHAR_REGEX =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const LITERARY_LATIN_WORD_REGEX =
  /[A-Za-z0-9\u00C0-\u024F]+(?:['’-][A-Za-z0-9\u00C0-\u024F]+)*/g;

/**
 * Counts CJK ideographs/kana/hangul characters plus Latin/alphanumeric words.
 */
export function countLiteraryWords(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_CHAR_REGEX);
  const latinMatches = text.match(LITERARY_LATIN_WORD_REGEX);
  return (cjkMatches ? cjkMatches.length : 0) + (latinMatches ? latinMatches.length : 0);
}

interface TextRange {
  start: number;
  end: number;
}

function findPrivateRanges(bodyText: string): TextRange[] {
  const ranges: TextRange[] = [];

  // 1. HTML comment private blocks: <!-- private:start --> ... <!-- private:end -->
  const commentTagRegex = /<!--\s*private:(start|end)\s*-->/gi;
  let openCommentStart: number | null = null;
  for (const match of bodyText.matchAll(commentTagRegex)) {
    const kind = match[1].toLowerCase();
    const idx = match.index ?? 0;
    const endIdx = idx + match[0].length;
    if (kind === "start") {
      if (openCommentStart === null) {
        openCommentStart = idx;
      }
    } else if (kind === "end" && openCommentStart !== null) {
      ranges.push({ start: openCommentStart, end: endIdx });
      openCommentStart = null;
    }
  }
  // Fail-safe: unclosed <!-- private:start --> marks until end of document
  if (openCommentStart !== null) {
    ranges.push({ start: openCommentStart, end: bodyText.length });
  }

  // 2. Directive fenced or inline private blocks: :::private ... :::
  const fenceRegex = /:::private\b[\s\S]*?:::/gi;
  let lastFenceEnd = -1;
  for (const match of bodyText.matchAll(fenceRegex)) {
    const idx = match.index ?? 0;
    const endIdx = idx + match[0].length;
    ranges.push({ start: idx, end: endIdx });
    lastFenceEnd = Math.max(lastFenceEnd, endIdx);
  }
  // Fail-safe: unclosed :::private marks until end of document
  const openFenceSearchFrom = lastFenceEnd >= 0 ? lastFenceEnd : 0;
  const unclosedFenceMatch = /:::private\b/i.exec(bodyText.slice(openFenceSearchFrom));
  if (unclosedFenceMatch) {
    ranges.push({
      start: openFenceSearchFrom + unclosedFenceMatch.index,
      end: bodyText.length,
    });
  }

  return ranges;
}

function rangesOverlap(start: number, end: number, privateRanges: TextRange[]): boolean {
  for (let i = 0; i < privateRanges.length; i++) {
    const r = privateRanges[i];
    if (start < r.end && end > r.start) {
      return true;
    }
  }
  return false;
}

const SPAN_ID_OR_HASH_PATTERN = /^(?:[\w-]+:p\d+|p\d+|[0-9a-f]{16})$/;

function isSpanLocked(
  lockedEntries: string[],
  spanId: string,
  index: number,
  normHash: string,
  text: string,
): boolean {
  const shortId = `p${index}`;
  for (let i = 0; i < lockedEntries.length; i++) {
    const entry = lockedEntries[i];
    if (!entry) continue;
    if (entry === spanId || entry === shortId || entry === normHash) {
      return true;
    }
    if (!SPAN_ID_OR_HASH_PATTERN.test(entry) && text.includes(entry)) {
      return true;
    }
  }
  return false;
}

function matchKeepSpans(keepEntries: string[], spanText: string, normSpanText: string): string[] {
  const matched: string[] = [];
  for (let i = 0; i < keepEntries.length; i++) {
    const ks = keepEntries[i];
    if (!ks || ks.trim().length === 0) continue;
    if (spanText.includes(ks)) {
      matched.push(ks);
      continue;
    }
    const normKs = normalizeText(ks);
    if (normKs.length > 0 && normSpanText.includes(normKs)) {
      matched.push(ks);
    }
  }
  return matched;
}

function inferTitle(
  frontmatterTitle: string | undefined,
  bodyText: string,
  path: string,
  docId: string,
): string {
  if (frontmatterTitle && frontmatterTitle.trim().length > 0) {
    return frontmatterTitle.trim();
  }
  const headingMatch = /^#\s+(.+)$/m.exec(bodyText);
  if (headingMatch && headingMatch[1].trim().length > 0) {
    return headingMatch[1].trim();
  }
  const segments = path.split(/[/\\]/);
  const last = segments[segments.length - 1] ?? "";
  const stem = last.replace(/\.[^.]+$/, "");
  return stem || docId;
}

interface RawParagraph {
  text: string;
  localStart: number;
  localEnd: number;
}

function splitParagraphsWithOffsets(bodyText: string): RawParagraph[] {
  const paragraphs: RawParagraph[] = [];
  if (bodyText.length === 0) return paragraphs;

  const separatorRegex = /\r?\n[ \t]*\r?\n+/g;
  let chunkStart = 0;

  const pushChunk = (rawStart: number, rawEnd: number) => {
    if (rawEnd <= rawStart) return;
    let start = rawStart;
    let end = rawEnd;

    // Trim leading pure-blank lines
    const leadingMatch = /^(?:[ \t]*\r?\n)+/.exec(bodyText.slice(start, end));
    if (leadingMatch) {
      start += leadingMatch[0].length;
    }

    // Trim trailing pure-blank lines / trailing EOF newline
    const trailingMatch = /(?:\r?\n[ \t]*)+$/.exec(bodyText.slice(start, end));
    if (trailingMatch) {
      end -= trailingMatch[0].length;
    }

    if (end <= start) return;
    const slice = bodyText.slice(start, end);
    if (slice.trim().length === 0) return;

    paragraphs.push({
      text: slice,
      localStart: start,
      localEnd: end,
    });
  };

  for (const match of bodyText.matchAll(separatorRegex)) {
    const sepStart = match.index ?? 0;
    pushChunk(chunkStart, sepStart);
    chunkStart = sepStart + match[0].length;
  }
  pushChunk(chunkStart, bodyText.length);

  return paragraphs;
}

export function parseDocument(
  docId: string,
  path: string,
  rawText: string,
  tick: number,
  updatedAt?: string,
): ParsedDocument {
  const { frontmatter, frontmatterRaw, bodyText, bodyOffset } =
    parseFrontmatter(rawText);

  const privateRanges = findPrivateRanges(bodyText);
  const rawParagraphs = splitParagraphsWithOffsets(bodyText);
  const lockedEntries = frontmatter.locked_spans ?? [];
  const keepEntries = frontmatter.keep_spans ?? [];

  const normHashes: string[] = rawParagraphs.map((p) =>
    computeContentHash(normalizeText(p.text)),
  );

  const spans: Span[] = rawParagraphs.map((p, index) => {
    const spanId = `${docId}:p${index}`;
    const normText = normalizeText(p.text);
    const normHash = normHashes[index];
    const simHash = computeSimHash(p.text);
    const prevHash = index > 0 ? normHashes[index - 1] : "";
    const nextHash = index < rawParagraphs.length - 1 ? normHashes[index + 1] : "";

    const anchor: SpanAnchor = {
      docId,
      ordinalHint: index,
      normHash,
      simHash,
      prevHash,
      nextHash,
    };

    return {
      spanId,
      docId,
      index,
      text: p.text,
      startOffset: bodyOffset + p.localStart,
      endOffset: bodyOffset + p.localEnd,
      isPrivate: rangesOverlap(p.localStart, p.localEnd, privateRanges),
      lockedByHuman: isSpanLocked(lockedEntries, spanId, index, normHash, p.text),
      keepSpans: matchKeepSpans(keepEntries, p.text, normText),
      anchor,
    };
  });

  return {
    meta: {
      docId,
      path,
      title: inferTitle(frontmatter.title, bodyText, path, docId),
      tick,
      wordCount: countLiteraryWords(bodyText),
      contentHash: computeContentHash(rawText),
      frontmatter,
      updatedAt: updatedAt ?? new Date().toISOString(),
    },
    rawText,
    frontmatterRaw,
    bodyText,
    spans,
  };
}

/**
 * Computes Longest Common Subsequence index pairs (i, j) between two string sequences
 * using Myers O((N+M)D) shortest edit script.
 */
function myersLcsPairs(a: string[], b: string[]): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return [];

  const max = n + m;
  const offset = max;
  let v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];

  let foundD = max;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break outer;
      }
    }
  }

  // Backtrack to collect diagonal (equal) steps
  const pairs: Array<[number, number]> = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prevV[offset + k - 1] < prevV[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[offset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      pairs.push([x - 1, y - 1]);
      x--;
      y--;
    }

    x = prevX;
    y = prevY;
  }

  while (x > 0 && y > 0) {
    pairs.push([x - 1, y - 1]);
    x--;
    y--;
  }

  pairs.reverse();
  return pairs;
}

const SIMHASH_RELOCATE_THRESHOLD = 0.72;
const NEIGHBOR_ASSISTED_SIMHASH_THRESHOLD = 0.62;

/**
 * Reconciles old paragraph spans against new paragraph spans:
 * 1. Exact `normHash` + Myers LCS alignment -> "exact"
 * 2. Exact `normHash` moved out of LCS order -> "relocated"
 * 3. Fuzzy SimHash (>= 0.72) or neighbor-hash match -> "relocated"
 * 4. Remaining unmatched old spans -> "disconnected"
 */
export function reconcileAnchors(
  oldSpans: Span[],
  newSpans: Span[],
): SpanReconcileEntry[] {
  const results = new Array<SpanReconcileEntry | null>(oldSpans.length).fill(null);
  const matchedOld = new Set<number>();
  const matchedNew = new Set<number>();

  // Pass 1: Exact normHash Myers LCS alignment
  const oldHashes = oldSpans.map((s) => s.anchor.normHash);
  const newHashes = newSpans.map((s) => s.anchor.normHash);
  const lcsPairs = myersLcsPairs(oldHashes, newHashes);

  for (const [oi, ni] of lcsPairs) {
    matchedOld.add(oi);
    matchedNew.add(ni);
    results[oi] = {
      oldSpanId: oldSpans[oi].spanId,
      newSpanId: newSpans[ni].spanId,
      status: "exact",
      similarity: 1,
    };
  }

  // Pass 2: Moved verbatim paragraphs (exact normHash outside LCS)
  const unmatchedOldIndices: number[] = [];
  const unmatchedNewIndices: number[] = [];
  for (let i = 0; i < oldSpans.length; i++) {
    if (!matchedOld.has(i)) unmatchedOldIndices.push(i);
  }
  for (let j = 0; j < newSpans.length; j++) {
    if (!matchedNew.has(j)) unmatchedNewIndices.push(j);
  }

  for (const oi of unmatchedOldIndices) {
    const oldSpan = oldSpans[oi];
    let bestNewIdx: number | null = null;
    let bestDist = Infinity;

    for (const ni of unmatchedNewIndices) {
      if (matchedNew.has(ni)) continue;
      if (newSpans[ni].anchor.normHash === oldSpan.anchor.normHash) {
        const dist = Math.abs(
          newSpans[ni].anchor.ordinalHint - oldSpan.anchor.ordinalHint,
        );
        if (dist < bestDist) {
          bestDist = dist;
          bestNewIdx = ni;
        }
      }
    }

    if (bestNewIdx !== null) {
      matchedOld.add(oi);
      matchedNew.add(bestNewIdx);
      results[oi] = {
        oldSpanId: oldSpan.spanId,
        newSpanId: newSpans[bestNewIdx].spanId,
        status: "relocated",
        similarity: 1,
      };
    }
  }

  // Pass 3: Fuzzy SimHash (>= 0.72) or neighbor-hash relocation
  interface RelocateCandidate {
    oi: number;
    ni: number;
    similarity: number;
    score: number;
  }

  const candidates: RelocateCandidate[] = [];
  const maxLen = Math.max(oldSpans.length, newSpans.length, 1);

  for (let oi = 0; oi < oldSpans.length; oi++) {
    if (matchedOld.has(oi)) continue;
    const oldAnchor = oldSpans[oi].anchor;

    for (let ni = 0; ni < newSpans.length; ni++) {
      if (matchedNew.has(ni)) continue;
      const newAnchor = newSpans[ni].anchor;

      const sim = simHashSimilarity(oldAnchor.simHash, newAnchor.simHash);
      const prevMatch =
        oldAnchor.prevHash !== "" && oldAnchor.prevHash === newAnchor.prevHash;
      const nextMatch =
        oldAnchor.nextHash !== "" && oldAnchor.nextHash === newAnchor.nextHash;

      const isSimMatch = sim >= SIMHASH_RELOCATE_THRESHOLD;
      const isBothNeighborMatch = prevMatch && nextMatch;
      const isSingleNeighborAssistedMatch =
        (prevMatch || nextMatch) && sim >= NEIGHBOR_ASSISTED_SIMHASH_THRESHOLD;

      if (isSimMatch || isBothNeighborMatch || isSingleNeighborAssistedMatch) {
        const neighborBonus =
          (prevMatch ? 0.12 : 0) + (nextMatch ? 0.12 : 0);
        const ordinalPenalty =
          (Math.abs(oldAnchor.ordinalHint - newAnchor.ordinalHint) / maxLen) * 0.05;
        candidates.push({
          oi,
          ni,
          similarity: sim,
          score: sim + neighborBonus - ordinalPenalty,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  for (const cand of candidates) {
    if (matchedOld.has(cand.oi) || matchedNew.has(cand.ni)) continue;
    matchedOld.add(cand.oi);
    matchedNew.add(cand.ni);
    results[cand.oi] = {
      oldSpanId: oldSpans[cand.oi].spanId,
      newSpanId: newSpans[cand.ni].spanId,
      status: "relocated",
      similarity: cand.similarity,
    };
  }

  // Pass 4: Remaining unmatched old spans are disconnected
  return results.map((entry, oi) => {
    if (entry) return entry;
    return {
      oldSpanId: oldSpans[oi].spanId,
      newSpanId: null,
      status: "disconnected",
      similarity: 0,
    };
  });
}
