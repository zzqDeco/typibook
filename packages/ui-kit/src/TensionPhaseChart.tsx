import React, { useMemo, useState } from "react";
import { Badge } from "./primitives";

export type TensionPhaseKind = "accumulate" | "advance" | "climax" | "release";

export interface TensionChapterPoint {
  docId: string;
  title: string;
  tick: number;
  tensionScore: number;
  phase: TensionPhaseKind;
  wordCount?: number;
  summary?: string;
  timeExpr?: string;
}

export interface TensionPhaseChartProps {
  chapters: TensionChapterPoint[];
  selectedTick?: number;
  onSelectChapter?: (chapter: TensionChapterPoint) => void;
  height?: number;
}

const PHASE_STYLE: Record<
  TensionPhaseKind,
  { label: string; color: string; tone: "neutral" | "success" | "accent" | "gold" }
> = {
  accumulate: { label: "蓄势", color: "var(--tb-ink-muted)", tone: "neutral" },
  advance: { label: "推进", color: "var(--tb-success)", tone: "success" },
  climax: { label: "高潮", color: "var(--tb-accent)", tone: "accent" },
  release: { label: "余韵", color: "var(--tb-gold)", tone: "gold" },
};

export const TensionPhaseChart: React.FC<TensionPhaseChartProps> = ({
  chapters,
  selectedTick,
  onSelectChapter,
  height = 220,
}) => {
  const [hoveredTick, setHoveredTick] = useState<number | null>(null);

  const sorted = useMemo(
    () => [...chapters].sort((a, b) => a.tick - b.tick),
    [chapters],
  );

  const width = 680;
  const padLeft = 40;
  const padRight = 24;
  const padTop = 20;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const points = useMemo(() => {
    const count = sorted.length;
    return sorted.map((chapter, idx) => {
      const x =
        count <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (count - 1)) * plotW;
      const clamped = Math.max(0, Math.min(100, chapter.tensionScore));
      const y = padTop + plotH - (clamped / 100) * plotH;
      return { chapter, x, y, clamped };
    });
  }, [sorted, plotW, plotH]);

  const polylinePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath = useMemo(() => {
    if (points.length === 0) {
      return "";
    }
    const baseY = padTop + plotH;
    const first = points[0];
    const last = points[points.length - 1];
    const segments = points.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
    return `M ${first.x.toFixed(1)} ${baseY.toFixed(1)} ${segments} L ${last.x.toFixed(1)} ${baseY.toFixed(1)} Z`;
  }, [points, plotH]);

  const activeChapter =
    sorted.find((c) => c.tick === hoveredTick) ??
    sorted.find((c) => c.tick === selectedTick) ??
    sorted[sorted.length - 1] ??
    null;

  if (sorted.length === 0) {
    return (
      <div
        style={{
          padding: 24,
          textAlign: "center",
          fontSize: 13,
          color: "var(--tb-ink-muted)",
        }}
      >
        暂无章节张力曲线数据
      </div>
    );
  }

  return (
    <div className="tb-chart-wrap">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 8,
        }}
      >
        <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
          点击任意章节节点可跳转 As-Of 叙事时间截面
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {(Object.keys(PHASE_STYLE) as TensionPhaseKind[]).map((phase) => (
            <span
              key={phase}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 11.5,
                color: "var(--tb-ink-secondary)",
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: PHASE_STYLE[phase].color,
                }}
              />
              {PHASE_STYLE[phase].label}
            </span>
          ))}
        </div>
      </div>

      <svg
        className="tb-chart-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="章节张力与叙事相位曲线"
      >
        <defs>
          <linearGradient id="tb-tension-area-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--tb-accent)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--tb-accent)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {[0, 25, 50, 75, 100].map((val) => {
          const y = padTop + plotH - (val / 100) * plotH;
          return (
            <g key={val}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="var(--tb-border)"
                strokeDasharray={val === 0 ? undefined : "3 4"}
                strokeWidth={1}
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                fontSize={10.5}
                fill="var(--tb-ink-muted)"
                style={{ fontFamily: "var(--tb-font-mono)" }}
              >
                {val}
              </text>
            </g>
          );
        })}

        {points.length > 1 ? (
          <>
            <path d={areaPath} fill="url(#tb-tension-area-grad)" />
            <polyline
              fill="none"
              stroke="var(--tb-accent)"
              strokeWidth={2.2}
              strokeLinejoin="round"
              strokeLinecap="round"
              points={polylinePoints}
            />
          </>
        ) : null}

        {points.map(({ chapter, x, y }) => {
          const phaseStyle = PHASE_STYLE[chapter.phase] ?? PHASE_STYLE.accumulate;
          const isSelected = chapter.tick === selectedTick;
          const isHovered = chapter.tick === hoveredTick;

          return (
            <g
              key={chapter.docId}
              style={{ cursor: onSelectChapter ? "pointer" : "default" }}
              onMouseEnter={() => setHoveredTick(chapter.tick)}
              onMouseLeave={() => setHoveredTick(null)}
              onClick={() => onSelectChapter?.(chapter)}
            >
              {isSelected ? (
                <line
                  x1={x}
                  x2={x}
                  y1={padTop}
                  y2={padTop + plotH}
                  stroke="var(--tb-accent)"
                  strokeDasharray="2 3"
                  strokeOpacity={0.55}
                />
              ) : null}

              {isSelected || isHovered ? (
                <circle
                  cx={x}
                  cy={y}
                  r={11}
                  fill={phaseStyle.color}
                  fillOpacity={0.18}
                />
              ) : null}

              <circle
                cx={x}
                cy={y}
                r={isSelected ? 6.5 : 5.2}
                fill={phaseStyle.color}
                stroke="var(--tb-bg-paper)"
                strokeWidth={2}
              />

              <text
                x={x}
                y={height - 10}
                textAnchor="middle"
                fontSize={11}
                fontWeight={isSelected ? 700 : 400}
                fill={isSelected ? "var(--tb-ink-primary)" : "var(--tb-ink-muted)"}
                style={{ fontFamily: "var(--tb-font-sans)" }}
              >
                第{chapter.tick}章
              </text>
            </g>
          );
        })}
      </svg>

      {activeChapter ? (
        <div className="tb-chart-tooltip">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ color: "var(--tb-ink-primary)" }}>
              第 {activeChapter.tick} 章 · {activeChapter.title}
            </strong>
            <Badge tone={PHASE_STYLE[activeChapter.phase].tone} size="sm">
              {PHASE_STYLE[activeChapter.phase].label}
            </Badge>
            <Badge tone="neutral" size="sm">
              张力 {activeChapter.tensionScore} / 100
            </Badge>
            {activeChapter.wordCount !== undefined ? (
              <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
                {activeChapter.wordCount} 字
              </span>
            ) : null}
          </div>
          {activeChapter.summary ? (
            <span style={{ fontSize: 12, color: "var(--tb-ink-secondary)" }}>
              {activeChapter.summary}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
