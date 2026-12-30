import type { TemporalContradiction } from "@typibook/contracts";

export type TimeScale = "epoch" | "lunar" | "ordinal" | "relative";

export interface ParsedTimeDetail {
  interval: [number, number];
  scale: TimeScale;
  isRelative: boolean;
  relativeDelta?: [number, number];
  isFlashback: boolean;
}

const MS_PER_DAY = 86_400_000;

function utcEpochDay(year: number, month1Based: number, day: number): number | null {
  if (month1Based < 1 || month1Based > 12 || day < 1 || day > 31) {
    return null;
  }
  const ms = Date.UTC(year, month1Based - 1, day);
  const d = new Date(ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month1Based - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(ms / MS_PER_DAY);
}

function lastDayOfMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function yearFromEpochDay(epochDay: number): number {
  return new Date(epochDay * MS_PER_DAY).getUTCFullYear();
}

const CHINESE_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  俩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const ENGLISH_NUMBER_MAP: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
};

export function parseNumberToken(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;

  if (/^\d+$/.test(s)) {
    return Number.parseInt(s, 10);
  }

  if (s in ENGLISH_NUMBER_MAP) {
    return ENGLISH_NUMBER_MAP[s];
  }

  let cleaned = s.replace(/^初/, "");
  if (!cleaned) return null;

  if (cleaned === "半") return 0.5;
  if (cleaned === "首") return 1;

  if (cleaned.startsWith("廿") || cleaned.startsWith("念")) {
    const rest = cleaned.slice(1);
    if (!rest) return 20;
    const ones = CHINESE_DIGIT_MAP[rest];
    return ones !== undefined ? 20 + ones : null;
  }

  if (cleaned.startsWith("卅")) {
    const rest = cleaned.slice(1);
    if (!rest) return 30;
    const ones = CHINESE_DIGIT_MAP[rest];
    return ones !== undefined ? 30 + ones : null;
  }

  let total = 0;
  let current = 0;
  let matchedAny = false;

  for (const ch of cleaned) {
    if (ch in CHINESE_DIGIT_MAP) {
      current = CHINESE_DIGIT_MAP[ch];
      matchedAny = true;
    } else if (ch === "十") {
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
      matchedAny = true;
    } else if (ch === "百") {
      total += (current === 0 ? 1 : current) * 100;
      current = 0;
      matchedAny = true;
    } else if (ch === "千") {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
      matchedAny = true;
    } else {
      return null;
    }
  }

  if (!matchedAny) return null;
  return total + current;
}

const CHINESE_MONTH_MAP: Record<string, number> = {
  正: 1,
  端: 1,
  元: 1,
  孟春: 1,
  一: 1,
  杏: 2,
  花: 2,
  仲春: 2,
  二: 2,
  桃: 3,
  桐: 3,
  季春: 3,
  三: 3,
  槐: 4,
  梅: 4,
  孟夏: 4,
  四: 4,
  榴: 5,
  蒲: 5,
  仲夏: 5,
  五: 5,
  荷: 6,
  伏: 6,
  荔: 6,
  季夏: 6,
  六: 6,
  巧: 7,
  兰: 7,
  瓜: 7,
  孟秋: 7,
  七: 7,
  桂: 8,
  仲秋: 8,
  八: 8,
  菊: 9,
  玄: 9,
  季秋: 9,
  九: 9,
  阳: 10,
  良: 10,
  露: 10,
  孟冬: 10,
  十: 10,
  霜: 11,
  冬: 11,
  葭: 11,
  雪: 11,
  仲冬: 11,
  十一: 11,
  腊: 12,
  冰: 12,
  嘉: 12,
  季冬: 12,
  十二: 12,
};

const FLASHBACK_PATTERN = /(闪回|倒叙|回忆|追忆|昔日|flashback|memory)/i;

function isEpochScale(interval?: [number, number]): boolean {
  if (!interval) return false;
  return Math.abs(interval[0]) >= 5000 || Math.abs(interval[1]) >= 5000;
}

function parseMonthName(token: string): number | null {
  if (token in CHINESE_MONTH_MAP) {
    return CHINESE_MONTH_MAP[token];
  }
  const num = parseNumberToken(token);
  if (num !== null && Number.isInteger(num) && num >= 1 && num <= 12) {
    return num;
  }
  return null;
}

function parseRelativeOffset(cleaned: string): [number, number] | null {
  const lower = cleaned.toLowerCase();

  // Fixed English relative markers
  if (/^(today|same day|that day|that night|that evening|hours later|moments later)$/.test(lower)) {
    return [0, 0];
  }
  if (/^yesterday$/.test(lower)) {
    return [-1, -1];
  }
  if (/^the day before yesterday$/.test(lower)) {
    return [-2, -2];
  }
  if (/^(tomorrow|next day|the next day|following day|the following day)$/.test(lower)) {
    return [1, 1];
  }
  if (/^the day after tomorrow$/.test(lower)) {
    return [2, 2];
  }
  if (/^(a few|several) days (later|after)$/.test(lower)) {
    return [2, 7];
  }
  if (/^(a few|several) days (ago|earlier|before)$/.test(lower)) {
    return [-7, -2];
  }
  if (/^half a month (later|after)$/.test(lower)) {
    return [14, 16];
  }
  if (/^half a month (ago|earlier|before)$/.test(lower)) {
    return [-16, -14];
  }

  // English numeric/word relative expressions: e.g. "3 days later", "two weeks ago"
  const enRel = lower.match(
    /^(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty)\s+(day|days|week|weeks|month|months|year|years)\s+(later|after|from now|ago|earlier|before)$/,
  );
  if (enRel) {
    const qty = parseNumberToken(enRel[1]);
    if (qty === null) return null;
    const unit = enRel[2];
    const dir = enRel[3] === "later" || enRel[3] === "after" || enRel[3] === "from now" ? 1 : -1;
    return scaleUnitDelta(qty, unit, dir, false);
  }

  // Fixed Chinese relative markers
  if (/^(同日|当日|当天|同一天|片刻后|数小时后|当晚|当夜|次晨之前|黄昏|傍晚|午后|深夜)$/.test(cleaned)) {
    return [0, 0];
  }
  if (/^(次日|翌日|隔日|明日|明天|次晨|翌晨)$/.test(cleaned)) {
    return [1, 1];
  }
  if (/^(昨日|昨天|前一天|前一日)$/.test(cleaned)) {
    return [-1, -1];
  }
  if (/^(前天|前日)$/.test(cleaned)) {
    return [-2, -2];
  }
  if (/^(后天|后日)$/.test(cleaned)) {
    return [2, 2];
  }

  // Chinese half-unit phrases: 半月后 / 半个月前 / 半年后 / 半年前
  const cnHalf = cleaned.match(/^半(?:个)?(月|年)(?:之|以)?(后|前)$/);
  if (cnHalf) {
    const unit = cnHalf[1];
    const dir = cnHalf[2] === "后" ? 1 : -1;
    if (unit === "月") {
      return dir > 0 ? [14, 16] : [-16, -14];
    }
    return dir > 0 ? [175, 190] : [-190, -175];
  }

  // Chinese vague phrases: 数日后 / 几天前 / 数月后 / 几年前
  const cnVague = cleaned.match(/^(?:数|几|多)(?:个)?(天|日|周|星期|月|年)(?:之|以)?(后|前)$/);
  if (cnVague) {
    const unit = cnVague[1];
    const dir = cnVague[2] === "后" ? 1 : -1;
    if (unit === "天" || unit === "日") return dir > 0 ? [2, 7] : [-7, -2];
    if (unit === "周" || unit === "星期") return dir > 0 ? [14, 35] : [-35, -14];
    if (unit === "月") return dir > 0 ? [60, 180] : [-180, -60];
    if (unit === "年") return dir > 0 ? [730, 1825] : [-1825, -730];
  }

  // Chinese quantitative relative expressions: 三天后 / 两日前 / 一年前 / 3周后 / 十余日后
  const cnRel = cleaned.match(
    /^(?:约)?([0-9零〇一二两兩俩三四五六七八九十百千廿念卅]+)(余|多)?(?:个)?(天|日|周|星期|礼拜|月|年)(?:左右)?(?:之|以)?(后|前)$/,
  );
  if (cnRel) {
    const qty = parseNumberToken(cnRel[1]);
    if (qty === null) return null;
    const approx = Boolean(cnRel[2]) || cleaned.includes("约") || cleaned.includes("左右");
    const unit = cnRel[3];
    const dir = cnRel[4] === "后" ? 1 : -1;
    return scaleUnitDelta(qty, unit, dir, approx);
  }

  return null;
}

function scaleUnitDelta(
  qty: number,
  unit: string,
  dir: 1 | -1,
  approx: boolean,
): [number, number] {
  let minDays: number;
  let maxDays: number;

  if (unit === "天" || unit === "日" || unit === "day" || unit === "days") {
    minDays = qty;
    maxDays = approx ? qty + 2 : qty;
  } else if (unit === "周" || unit === "星期" || unit === "礼拜" || unit === "week" || unit === "weeks") {
    minDays = qty * 7;
    maxDays = approx ? qty * 7 + 3 : qty * 7;
  } else if (unit === "月" || unit === "month" || unit === "months") {
    minDays = qty * 28;
    maxDays = qty * 31 + (approx ? 5 : 0);
  } else {
    // year / years / 年
    minDays = qty * 365;
    maxDays = qty * 366 + (approx ? 30 : 0);
  }

  if (dir > 0) {
    return [minDays, maxDays];
  }
  return [-maxDays, -minDays];
}

export function parseFuzzyTimeExprDetailed(
  expr: string,
  prevInterval?: [number, number],
): ParsedTimeDetail | null {
  const raw = expr.trim();
  if (!raw) return null;

  const isFlashback = FLASHBACK_PATTERN.test(raw);
  const cleaned = raw
    .replace(/^(?:[\(（\[【]?(?:闪回|倒叙|回忆|追忆|flashback|memory)[\)）\]】]?[:：\s-]*)/i, "")
    .trim();

  if (!cleaned) return null;

  // 1. ISO date: YYYY-MM-DD or YYYY/MM/DD (with optional time suffix)
  const isoMatch = cleaned.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const y = Number.parseInt(isoMatch[1], 10);
    const m = Number.parseInt(isoMatch[2], 10);
    const d = Number.parseInt(isoMatch[3], 10);
    const day = utcEpochDay(y, m, d);
    if (day === null) return null;
    return { interval: [day, day], scale: "epoch", isRelative: false, isFlashback };
  }

  // 2. Chinese full date: YYYY年M月D日/号
  const cnFullDate = cleaned.match(
    /^(\d{4})年([0-9正端元杏花桃桐槐梅榴蒲荷伏荔巧兰瓜桂菊玄阳良露霜冬葭雪腊冰嘉一二三四五六七八九十]+)月(初?[0-9零〇一二两三四五六七八九十廿念卅]+)[日号]?$/,
  );
  if (cnFullDate) {
    const y = Number.parseInt(cnFullDate[1], 10);
    const m = parseMonthName(cnFullDate[2]);
    const d = parseNumberToken(cnFullDate[3]);
    if (m === null || d === null || !Number.isInteger(d)) return null;
    const day = utcEpochDay(y, m, d);
    if (day === null) return null;
    return { interval: [day, day], scale: "epoch", isRelative: false, isFlashback };
  }

  // 3. Chinese year + season: 2024年冬 / 2024年初春 / 2024年深秋
  const cnSeason = cleaned.match(/^(\d{4})年(?:初|早|仲|盛|深|晚|末)?(春|夏|秋|冬)(?:季|天)?$/);
  if (cnSeason) {
    const y = Number.parseInt(cnSeason[1], 10);
    const season = cnSeason[2];
    let start: number | null = null;
    let end: number | null = null;
    if (season === "春") {
      start = utcEpochDay(y, 3, 1);
      end = utcEpochDay(y, 5, 31);
    } else if (season === "夏") {
      start = utcEpochDay(y, 6, 1);
      end = utcEpochDay(y, 8, 31);
    } else if (season === "秋") {
      start = utcEpochDay(y, 9, 1);
      end = utcEpochDay(y, 11, 30);
    } else if (season === "冬") {
      start = utcEpochDay(y, 12, 1);
      end = utcEpochDay(y + 1, 2, lastDayOfMonth(y + 1, 2));
    }
    if (start === null || end === null) return null;
    return { interval: [start, end], scale: "epoch", isRelative: false, isFlashback };
  }

  // 4. Chinese year + month: 2024年11月 / 2024年霜月
  const cnYearMonth = cleaned.match(
    /^(\d{4})年([0-9正端元杏花桃桐槐梅榴蒲荷伏荔巧兰瓜桂菊玄阳良露霜冬葭雪腊冰嘉一二三四五六七八九十]+)月$/,
  );
  if (cnYearMonth) {
    const y = Number.parseInt(cnYearMonth[1], 10);
    const m = parseMonthName(cnYearMonth[2]);
    if (m === null) return null;
    const start = utcEpochDay(y, m, 1);
    const end = utcEpochDay(y, m, lastDayOfMonth(y, m));
    if (start === null || end === null) return null;
    return { interval: [start, end], scale: "epoch", isRelative: false, isFlashback };
  }

  // 5. Bare Chinese year: 2024年
  const cnYearOnly = cleaned.match(/^(\d{4})年$/);
  if (cnYearOnly) {
    const y = Number.parseInt(cnYearOnly[1], 10);
    const start = utcEpochDay(y, 1, 1);
    const end = utcEpochDay(y, 12, 31);
    if (start === null || end === null) return null;
    return { interval: [start, end], scale: "epoch", isRelative: false, isFlashback };
  }

  // 6. Relative offsets (Chinese & English)
  const relDelta = parseRelativeOffset(cleaned);
  if (relDelta !== null) {
    const base: [number, number] = prevInterval ?? [0, 0];
    return {
      interval: [base[0] + relDelta[0], base[1] + relDelta[1]],
      scale: "relative",
      isRelative: true,
      relativeDelta: relDelta,
      isFlashback,
    };
  }

  // 7. Ordinal day expressions: 第一天 / 第三日 / 第5天 / 首日 / Day 3
  const cnOrdinal = cleaned.match(/^第([0-9零〇一二两兩俩三四五六七八九十百千廿念卅]+)[天日]$/);
  if (cnOrdinal) {
    const num = parseNumberToken(cnOrdinal[1]);
    if (num === null || !Number.isInteger(num) || num < 0) return null;
    return { interval: [num, num], scale: "ordinal", isRelative: false, isFlashback };
  }

  if (/^(首日|初日|第一晨)$/.test(cleaned)) {
    return { interval: [1, 1], scale: "ordinal", isRelative: false, isFlashback };
  }

  const enOrdinal = cleaned.match(/^day\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)$/i);
  if (enOrdinal) {
    const num = parseNumberToken(enOrdinal[1]);
    if (num === null || !Number.isInteger(num)) return null;
    return { interval: [num, num], scale: "ordinal", isRelative: false, isFlashback };
  }

  // 8. Chinese poetic / lunar month + day without year: 霜月五日 / 腊月二十三 / 正月初一 / 三月七日
  const cnLunarDay = cleaned.match(
    /^([0-9正端元杏花桃桐槐梅榴蒲荷伏荔巧兰瓜桂菊玄阳良露霜冬葭雪腊冰嘉一二三四五六七八九十孟仲季春夏秋冬]+)月(初?[0-9零〇一二两三四五六七八九十廿念卅]+)[日号]?$/,
  );
  if (cnLunarDay) {
    const m = parseMonthName(cnLunarDay[1]);
    const d = parseNumberToken(cnLunarDay[2]);
    if (m === null || d === null || !Number.isInteger(d) || d < 1 || d > 31) return null;

    if (isEpochScale(prevInterval)) {
      const anchorYear = yearFromEpochDay(prevInterval![0]);
      const clampedDay = Math.min(d, lastDayOfMonth(anchorYear, m));
      const epoch = utcEpochDay(anchorYear, m, clampedDay);
      if (epoch !== null) {
        return { interval: [epoch, epoch], scale: "epoch", isRelative: false, isFlashback };
      }
    }

    const dayOfYear = (m - 1) * 30 + d;
    return { interval: [dayOfYear, dayOfYear], scale: "lunar", isRelative: false, isFlashback };
  }

  // 9. Yearless month only: 霜月 / 腊月 / 正月
  const cnLunarMonthOnly = cleaned.match(
    /^([正端元杏花桃桐槐梅榴蒲荷伏荔巧兰瓜桂菊玄阳良露霜冬葭雪腊冰嘉一二三四五六七八九十]+)月$/,
  );
  if (cnLunarMonthOnly) {
    const m = parseMonthName(cnLunarMonthOnly[1]);
    if (m === null) return null;
    if (isEpochScale(prevInterval)) {
      const anchorYear = yearFromEpochDay(prevInterval![0]);
      const start = utcEpochDay(anchorYear, m, 1);
      const end = utcEpochDay(anchorYear, m, lastDayOfMonth(anchorYear, m));
      if (start !== null && end !== null) {
        return { interval: [start, end], scale: "epoch", isRelative: false, isFlashback };
      }
    }
    const start = (m - 1) * 30 + 1;
    const end = m * 30;
    return { interval: [start, end], scale: "lunar", isRelative: false, isFlashback };
  }

  return null;
}

/**
 * Parses fuzzy story-time expressions into an `[earliestDayOffset, latestDayOffset]` interval.
 */
export function parseFuzzyTimeExpr(
  expr: string,
  prevInterval?: [number, number],
): [number, number] | null {
  const parsed = parseFuzzyTimeExprDetailed(expr, prevInterval);
  return parsed ? parsed.interval : null;
}

interface StnEdge {
  from: number;
  to: number;
  weight: number;
}

/**
 * Checks consistency of a Simple Temporal Network (difference constraints `t[to] - t[from] <= weight`)
 * via Bellman-Ford negative-cycle detection.
 */
function isStnConsistent(vertexCount: number, edges: StnEdge[]): boolean {
  const dist = new Array<number>(vertexCount).fill(0);

  for (let iter = 0; iter < vertexCount - 1; iter++) {
    let changed = false;
    for (const e of edges) {
      const next = dist[e.from] + e.weight;
      if (next < dist[e.to]) {
        dist[e.to] = next;
        changed = true;
      }
    }
    if (!changed) return true;
  }

  for (const e of edges) {
    if (dist[e.from] + e.weight < dist[e.to]) {
      return false;
    }
  }
  return true;
}

interface AcceptedTimeNode {
  vertexId: number;
  docId: string;
  tick: number;
  timeExpr: string;
  scale: Exclude<TimeScale, "relative">;
  interval: [number, number];
}

/**
 * Lightweight Simple Temporal Network (STN) consistency checker across story-order chapters.
 * Detects impossible intervals, explicit dates earlier than prior non-flashback chapters,
 * and contradictory relative jumps.
 */
export function detectTemporalContradictions(
  nodes: Array<{ docId: string; tick: number; timeExpr?: string }>,
): TemporalContradiction[] {
  const sorted = [...nodes].sort((a, b) => a.tick - b.tick || a.docId.localeCompare(b.docId));
  const contradictions: TemporalContradiction[] = [];

  // Separate STNs per absolute calendar scale so mixing e.g. "第一天" and "2026-05-01" doesn't false-positive.
  const scaleEdges = new Map<Exclude<TimeScale, "relative">, StnEdge[]>();
  const scaleNextVertex = new Map<Exclude<TimeScale, "relative">, number>();
  const scaleLastAccepted = new Map<Exclude<TimeScale, "relative">, AcceptedTimeNode>();
  let lastGlobalAccepted: AcceptedTimeNode | null = null;

  for (const node of sorted) {
    const timeExpr = node.timeExpr?.trim();
    if (!timeExpr) continue;

    const prevInterval = lastGlobalAccepted?.interval;
    const parsed = parseFuzzyTimeExprDetailed(timeExpr, prevInterval);
    if (!parsed) continue;

    // Impossible single-node interval check
    if (parsed.interval[0] > parsed.interval[1]) {
      contradictions.push({
        id: `tc_${node.docId}_${node.tick}_impossible`,
        docId: node.docId,
        tick: node.tick,
        timeExpr,
        message: `时间表达「${timeExpr}」解析为无效区间 [${parsed.interval[0]}, ${parsed.interval[1]}]。`,
        conflictingTick: node.tick,
        conflictingTimeExpr: timeExpr,
      });
      continue;
    }

    // Explicit flashbacks are intentionally non-monotonic and do not anchor the forward timeline.
    if (parsed.isFlashback) {
      continue;
    }

    const activeScale: Exclude<TimeScale, "relative"> =
      parsed.scale === "relative"
        ? (lastGlobalAccepted?.scale ?? "ordinal")
        : parsed.scale;

    const edges = scaleEdges.get(activeScale) ?? [];
    const vertexId = scaleNextVertex.get(activeScale) ?? 1; // 0 is STN origin t_0 = 0
    const prevInScale =
      parsed.scale === "relative"
        ? lastGlobalAccepted
        : (scaleLastAccepted.get(activeScale) ?? null);

    const candidateEdges: StnEdge[] = [...edges];

    if (parsed.isRelative && parsed.relativeDelta) {
      const [dMin, dMax] = parsed.relativeDelta;
      if (prevInScale) {
        // Difference constraint: dMin <= t_v - t_prev <= dMax
        candidateEdges.push({ from: prevInScale.vertexId, to: vertexId, weight: dMax });
        candidateEdges.push({ from: vertexId, to: prevInScale.vertexId, weight: -dMin });
        // Story-order monotonicity: t_v >= t_prev  <=>  t_prev - t_v <= 0
        candidateEdges.push({ from: vertexId, to: prevInScale.vertexId, weight: 0 });
      } else {
        // First chapter is relative; bound against origin 0
        candidateEdges.push({ from: 0, to: vertexId, weight: dMax });
        candidateEdges.push({ from: vertexId, to: 0, weight: -dMin });
        if (dMax < 0) {
          contradictions.push({
            id: `tc_${node.docId}_${node.tick}_neg_start`,
            docId: node.docId,
            tick: node.tick,
            timeExpr,
            message: `非倒叙章节使用回溯相对时间「${timeExpr}」，与正向时间轴矛盾。`,
            conflictingTick: node.tick,
            conflictingTimeExpr: timeExpr,
          });
          continue;
        }
      }
    } else {
      // Absolute domain constraint: L <= t_v - t_0 <= U
      const [low, high] = parsed.interval;
      candidateEdges.push({ from: 0, to: vertexId, weight: high });
      candidateEdges.push({ from: vertexId, to: 0, weight: -low });
      if (prevInScale) {
        // Story-order monotonicity: t_v >= t_prev  <=>  t_prev - t_v <= 0
        candidateEdges.push({ from: vertexId, to: prevInScale.vertexId, weight: 0 });
      }
    }

    const consistent = isStnConsistent(vertexId + 1, candidateEdges);
    if (!consistent && prevInScale) {
      contradictions.push({
        id: `tc_${node.docId}_${node.tick}_${prevInScale.tick}`,
        docId: node.docId,
        tick: node.tick,
        timeExpr,
        message: `时间线矛盾：第 ${node.tick} 章「${timeExpr}」与前文第 ${prevInScale.tick} 章「${prevInScale.timeExpr}」无法满足顺序时间约束。`,
        conflictingTick: prevInScale.tick,
        conflictingTimeExpr: prevInScale.timeExpr,
      });
      // Do not commit contradictory edges so later valid chapters can still check cleanly.
      continue;
    }

    scaleEdges.set(activeScale, candidateEdges);
    scaleNextVertex.set(activeScale, vertexId + 1);

    const accepted: AcceptedTimeNode = {
      vertexId,
      docId: node.docId,
      tick: node.tick,
      timeExpr,
      scale: activeScale,
      interval: parsed.interval,
    };
    scaleLastAccepted.set(activeScale, accepted);
    lastGlobalAccepted = accepted;
  }

  return contradictions;
}
