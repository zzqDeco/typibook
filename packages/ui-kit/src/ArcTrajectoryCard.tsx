import React from "react";
import { ArrowRight, Compass, Eye, Shield } from "lucide-react";
import { Badge, type BadgeTone } from "./primitives";

export type KnowingChipLevel = "knows" | "suspects" | "unaware" | "misbelieves";

export interface ArcRecentEventItem {
  tick: number;
  predicate: string;
  value: unknown;
  source?: string;
}

export interface ArcTrajectoryCardProps {
  symbolId: string;
  name: string;
  effectiveName?: string;
  kind: string;
  originState: string;
  turningPoint: string;
  currentState: string;
  horizonTrend: string;
  attributes?: Record<string, unknown>;
  knowing?: Record<string, KnowingChipLevel>;
  knowingLabels?: Record<string, string>;
  secretTier?: "open" | "confidential" | "top_secret";
  recentEvents?: ArcRecentEventItem[];
  layout?: "horizontal" | "vertical";
}

const KIND_LABELS: Record<string, string> = {
  character: "人物",
  location: "地点",
  item: "器物",
  secret: "秘密",
  motif: "意象",
  person: "现实人物",
  mood: "心绪",
  concept: "母题",
};

const ATTR_LABELS: Record<string, string> = {
  location: "位置",
  silver: "银两",
  injury: "伤势",
  status: "状态",
  mood: "心绪",
  item: "持有物",
};

const KNOWING_META: Record<KnowingChipLevel, { label: string; tone: BadgeTone }> = {
  knows: { label: "知情", tone: "success" },
  suspects: { label: "起疑", tone: "gold" },
  unaware: { label: "不知", tone: "neutral" },
  misbelieves: { label: "误信", tone: "danger" },
};

function formatAttrValue(val: unknown): string {
  if (val === null || val === undefined) {
    return "—";
  }
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return JSON.stringify(val);
}

export const ArcTrajectoryCard: React.FC<ArcTrajectoryCardProps> = ({
  symbolId,
  name,
  effectiveName,
  kind,
  originState,
  turningPoint,
  currentState,
  horizonTrend,
  attributes,
  knowing,
  knowingLabels,
  secretTier,
  layout = "horizontal",
}) => {
  const attrEntries = Object.entries(attributes ?? {}).filter(
    ([, v]) => v !== undefined && v !== null && String(v).trim() !== "",
  );
  const knowingEntries = Object.entries(knowing ?? {});

  const stages = [
    { key: "origin", label: "起点", text: originState, current: false },
    { key: "turning", label: "转折", text: turningPoint, current: false },
    { key: "current", label: "当前", text: currentState, current: true },
    { key: "horizon", label: "后续", text: horizonTrend, current: false },
  ];

  return (
    <article className="tb-arc-card" data-symbol-id={symbolId}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <strong
          style={{
            fontFamily: "var(--tb-font-serif)",
            fontSize: 16,
            color: "var(--tb-ink-primary)",
          }}
        >
          {effectiveName && effectiveName !== name ? `${effectiveName}（${name}）` : name}
        </strong>
        <Badge tone="neutral" size="sm">
          {KIND_LABELS[kind] ?? kind}
        </Badge>
        {secretTier && secretTier !== "open" ? (
          <Badge
            tone={secretTier === "top_secret" ? "danger" : "gold"}
            size="sm"
            icon={<Shield size={11} />}
          >
            {secretTier === "top_secret" ? "绝密" : "机密"}
          </Badge>
        ) : null}
      </div>

      <div
        className={`tb-arc-stages ${layout === "vertical" ? "tb-arc-stages-vertical" : ""}`.trim()}
      >
        {stages.map((stage, idx) => (
          <div
            key={stage.key}
            className="tb-arc-stage"
            data-current={stage.current ? "true" : "false"}
          >
            <div className="tb-arc-stage-label">
              {stage.current ? <Compass size={11} /> : null}
              <span>{stage.label}</span>
              {idx < stages.length - 1 && layout === "horizontal" ? (
                <ArrowRight size={10} style={{ marginLeft: "auto", opacity: 0.6 }} />
              ) : null}
            </div>
            <p className="tb-arc-stage-text">{stage.text || "—"}</p>
          </div>
        ))}
      </div>

      {attrEntries.length > 0 ? (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)", marginRight: 2 }}>
            状态：
          </span>
          {attrEntries.map(([k, v]) => (
            <Badge key={k} tone="neutral" size="sm">
              {ATTR_LABELS[k] ?? k}：{formatAttrValue(v)}
            </Badge>
          ))}
        </div>
      ) : null}

      {knowingEntries.length > 0 ? (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11.5,
              color: "var(--tb-ink-muted)",
              marginRight: 2,
            }}
          >
            <Eye size={12} />
            知情状态：
          </span>
          {knowingEntries.map(([secretKey, level]) => {
            const meta = KNOWING_META[level] ?? KNOWING_META.unaware;
            const displayLabel = knowingLabels?.[secretKey] ?? secretKey;
            return (
              <Badge key={secretKey} tone={meta.tone} size="sm">
                {displayLabel} · {meta.label}
              </Badge>
            );
          })}
        </div>
      ) : null}
    </article>
  );
};
