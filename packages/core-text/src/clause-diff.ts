import type {
  ClauseDiffSegment,
  ParsedDocument,
  Span,
  SpanPatchHunk,
} from "@typibook/contracts";
import { verifyKeepSpans } from "./hard-gate";
import { computeContentHash } from "./span-anchor";

const CLAUSE_BOUNDARY_CHARS = new Set([
  "。",
  "！",
  "？",
  "；",
  "：",
  "，",
  "、",
  ".",
  "!",
  "?",
  ";",
  ":",
  ",",
  "\n",
]);

const TRAILING_CLOSER_CHARS = new Set([
  "”",
  "’",
  "」",
  "』",
  "》",
  "）",
  "】",
  '"',
  "'",
  ")",
  "]",
]);

const ASCII_CLAUSE_BOUNDARY_CHARS = new Set([".", "!", "?", ";", ":", ","]);

/**
 * Splits text into clauses on Chinese & English sentence/clause boundaries
 * (`。！？；：，、.!?;:,\n`), keeping punctuation and immediately trailing
 * closing quotes attached. Preserves `splitClauses(text).join("") === text`.
 */
export function splitClauses(text: string): string[] {
  if (text.length === 0) return [];

  const chars = Array.from(text);
  const clauses: string[] = [];
  let current = "";

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    current += ch;
    i++;

    if (CLAUSE_BOUNDARY_CHARS.has(ch)) {
      // Consume consecutive boundary punctuation (e.g. `？！`, `...`, `——`)
      if (ch !== "\n") {
        while (i < chars.length && CLAUSE_BOUNDARY_CHARS.has(chars[i]) && chars[i] !== "\n") {
          current += chars[i];
          i++;
        }
        // Keep immediately trailing closing quotes/brackets attached
        while (i < chars.length && TRAILING_CLOSER_CHARS.has(chars[i])) {
          current += chars[i];
          i++;
        }
        // Keep single ASCII space after ASCII punctuation attached
        if (
          ASCII_CLAUSE_BOUNDARY_CHARS.has(ch) &&
          i < chars.length &&
          chars[i] === " "
        ) {
          current += chars[i];
          i++;
        }
      }
      clauses.push(current);
      current = "";
    }
  }

  if (current.length > 0) {
    clauses.push(current);
  }

  return clauses;
}

type DiffOp = "equal" | "insert" | "delete";

interface TokenDiffOp {
  op: DiffOp;
  token: string;
}

/**
 * Myers O((N+M)D) shortest edit script diff over token arrays.
 */
function myersDiffTokens(oldTokens: string[], newTokens: string[]): TokenDiffOp[] {
  const n = oldTokens.length;
  const m = newTokens.length;

  if (n === 0 && m === 0) return [];
  if (n === 0) return newTokens.map((token) => ({ op: "insert", token }));
  if (m === 0) return oldTokens.map((token) => ({ op: "delete", token }));

  // Trim shared prefix and suffix in O(min(n, m)) first
  let prefixLen = 0;
  while (prefixLen < n && prefixLen < m && oldTokens[prefixLen] === newTokens[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < n - prefixLen &&
    suffixLen < m - prefixLen &&
    oldTokens[n - 1 - suffixLen] === newTokens[m - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const midOld = oldTokens.slice(prefixLen, n - suffixLen);
  const midNew = newTokens.slice(prefixLen, m - suffixLen);

  const midOps = myersCore(midOld, midNew);

  const result: TokenDiffOp[] = [];
  for (let i = 0; i < prefixLen; i++) {
    result.push({ op: "equal", token: oldTokens[i] });
  }
  for (let i = 0; i < midOps.length; i++) {
    result.push(midOps[i]);
  }
  for (let i = 0; i < suffixLen; i++) {
    result.push({ op: "equal", token: oldTokens[n - suffixLen + i] });
  }
  return result;
}

function myersCore(a: string[], b: string[]): TokenDiffOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return b.map((token) => ({ op: "insert", token }));
  if (m === 0) return a.map((token) => ({ op: "delete", token }));

  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 1);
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

  const reversed: TokenDiffOp[] = [];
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
      reversed.push({ op: "equal", token: a[x - 1] });
      x--;
      y--;
    }

    if (x === prevX) {
      reversed.push({ op: "insert", token: b[y - 1] });
      y--;
    } else {
      reversed.push({ op: "delete", token: a[x - 1] });
      x--;
    }
  }

  while (x > 0 && y > 0) {
    reversed.push({ op: "equal", token: a[x - 1] });
    x--;
    y--;
  }

  reversed.reverse();
  return reversed;
}

function mergeSegments(segments: ClauseDiffSegment[]): ClauseDiffSegment[] {
  const merged: ClauseDiffSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.text.length === 0) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.op === seg.op) {
      prev.text += seg.text;
    } else {
      merged.push({ op: seg.op, text: seg.text });
    }
  }
  return merged;
}

/**
 * Normalizes contiguous delete/insert runs so every non-equal block has
 * deletes ordered before inserts, allowing clean pair refinement.
 */
function normalizeDiffOrdering(ops: TokenDiffOp[]): ClauseDiffSegment[] {
  const raw: ClauseDiffSegment[] = [];
  let delBuf = "";
  let insBuf = "";

  const flushChange = () => {
    if (delBuf.length > 0) {
      raw.push({ op: "delete", text: delBuf });
      delBuf = "";
    }
    if (insBuf.length > 0) {
      raw.push({ op: "insert", text: insBuf });
      insBuf = "";
    }
  };

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    if (item.op === "equal") {
      flushChange();
      raw.push({ op: "equal", text: item.token });
    } else if (item.op === "delete") {
      delBuf += item.token;
    } else {
      insBuf += item.token;
    }
  }
  flushChange();

  return mergeSegments(raw);
}

const FINE_TOKEN_REGEX = /[A-Za-z0-9]+|./gsu;

function tokenizeFine(text: string): string[] {
  const matches = text.match(FINE_TOKEN_REGEX);
  return matches ?? [];
}

function refineReplacementPair(
  delText: string,
  insText: string,
): ClauseDiffSegment[] {
  const delTokens = tokenizeFine(delText);
  const insTokens = tokenizeFine(insText);

  // Guard worst-case quadratic memory on massive rewrites
  if (delTokens.length + insTokens.length > 1600) {
    return [
      { op: "delete", text: delText },
      { op: "insert", text: insText },
    ];
  }

  const fineOps = myersDiffTokens(delTokens, insTokens);
  const refined = normalizeDiffOrdering(fineOps);

  // Ensure refinement yields meaningful shared anchors instead of noisy 1-char overlaps
  let equalLen = 0;
  for (let i = 0; i < refined.length; i++) {
    if (refined[i].op === "equal") {
      equalLen += Array.from(refined[i].text).length;
    }
  }

  const maxLen = Math.max(Array.from(delText).length, Array.from(insText).length, 1);
  if (equalLen >= 2 && equalLen / maxLen >= 0.25) {
    return refined;
  }

  return [
    { op: "delete", text: delText },
    { op: "insert", text: insText },
  ];
}

/**
 * Computes a clause-level diff over `oldText` and `newText`, refining adjacent
 * delete+insert clause replacements down to character/word granularity so small
 * edits inside long Chinese paragraphs highlight only the changed words.
 */
export function computeClauseDiff(
  oldText: string,
  newText: string,
): ClauseDiffSegment[] {
  if (oldText === newText) {
    return oldText.length > 0 ? [{ op: "equal", text: oldText }] : [];
  }
  if (oldText.length === 0) {
    return [{ op: "insert", text: newText }];
  }
  if (newText.length === 0) {
    return [{ op: "delete", text: oldText }];
  }

  const oldClauses = splitClauses(oldText);
  const newClauses = splitClauses(newText);

  const clauseOps = myersDiffTokens(oldClauses, newClauses);
  const coarse = normalizeDiffOrdering(clauseOps);

  const refined: ClauseDiffSegment[] = [];
  let i = 0;
  while (i < coarse.length) {
    const cur = coarse[i];
    const next = coarse[i + 1];

    if (cur.op === "delete" && next && next.op === "insert") {
      const sub = refineReplacementPair(cur.text, next.text);
      for (let k = 0; k < sub.length; k++) {
        refined.push(sub[k]);
      }
      i += 2;
    } else {
      refined.push(cur);
      i++;
    }
  }

  return mergeSegments(refined);
}

export function buildSpanPatchHunk(params: {
  hunkId?: string;
  span: Span;
  mode: "replace" | "insert_after";
  newText: string;
}): SpanPatchHunk {
  const { span, mode, newText } = params;
  const hunkId =
    params.hunkId ??
    `hunk_${span.index}_${computeContentHash(`${span.spanId}\0${mode}\0${newText}`).slice(0, 8)}`;

  if (mode === "insert_after") {
    return {
      hunkId,
      spanId: span.spanId,
      mode,
      oldText: "",
      newText,
      clauses: newText.length > 0 ? [{ op: "insert", text: newText }] : [],
      keepSpansVerified: true,
      missingKeepSpans: [],
    };
  }

  const clauses = computeClauseDiff(span.text, newText);
  const keepCheck = verifyKeepSpans(newText, span.keepSpans);

  return {
    hunkId,
    spanId: span.spanId,
    mode,
    oldText: span.text,
    newText,
    clauses,
    keepSpansVerified: keepCheck.passed,
    missingKeepSpans: keepCheck.missing,
  };
}

/**
 * Applies span patch hunks in reverse `startOffset` order so earlier offsets
 * never shift, preserving YAML frontmatter and untouched spans byte-for-byte.
 */
export function applyReverseSpanPatches(
  doc: ParsedDocument,
  hunks: SpanPatchHunk[],
): string {
  if (hunks.length === 0) return doc.rawText;

  const spanById = new Map<string, Span>();
  for (let i = 0; i < doc.spans.length; i++) {
    spanById.set(doc.spans[i].spanId, doc.spans[i]);
  }

  const replaceTargets = new Set<string>();
  const resolved: Array<{ hunk: SpanPatchHunk; span: Span; order: number }> = [];

  for (let i = 0; i < hunks.length; i++) {
    const hunk = hunks[i];
    const span = spanById.get(hunk.spanId);
    if (!span) {
      throw new Error(`Target span not found in document ${doc.meta.docId}: ${hunk.spanId}`);
    }
    if (hunk.mode === "replace") {
      if (replaceTargets.has(hunk.spanId)) {
        throw new Error(`Duplicate replace hunk for span ${hunk.spanId}`);
      }
      replaceTargets.add(hunk.spanId);
    }
    resolved.push({ hunk, span, order: i });
  }

  // Sort by startOffset descending; for identical spanId, apply insert_after before replace
  // (insert_after modifies endOffset without invalidating [startOffset, endOffset)).
  // For multiple insert_after hunks on the same span, apply in reverse order so they appear in input order.
  resolved.sort((a, b) => {
    if (b.span.startOffset !== a.span.startOffset) {
      return b.span.startOffset - a.span.startOffset;
    }
    if (a.hunk.mode !== b.hunk.mode) {
      return a.hunk.mode === "insert_after" ? -1 : 1;
    }
    return b.order - a.order;
  });

  const eol = doc.rawText.includes("\r\n") ? "\r\n" : "\n";
  const paragraphSep = `${eol}${eol}`;

  let result = doc.rawText;
  for (let i = 0; i < resolved.length; i++) {
    const { hunk, span } = resolved[i];
    if (hunk.mode === "replace") {
      result =
        result.slice(0, span.startOffset) +
        hunk.newText +
        result.slice(span.endOffset);
    } else {
      result =
        result.slice(0, span.endOffset) +
        paragraphSep +
        hunk.newText +
        result.slice(span.endOffset);
    }
  }

  return result;
}
