import React, { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  EyeOff,
  Info,
  LocateFixed,
} from "lucide-react";
import { Badge, Button, type BadgeTone } from "./primitives";

export type DiagnosticLayerView =
  | "rule"
  | "fact_narrow"
  | "blind_reader"
  | "soft_critic";
export type DiagnosticSeverityView = "error" | "warning" | "hint";
export type DiagnosticStatusView = "active" | "intentional_ignored" | "stale";

export interface DiagnosticCardProps {
  id: string;
  layer: DiagnosticLayerView;
  severity: DiagnosticSeverityView;
  rubric: string;
  quote: string;
  quoteVerified: boolean;
  message: string;
  suggestion?: string;
  status: DiagnosticStatusView;
  spanId?: string;
  busy?: boolean;
  onLocateSpan?: (spanId: string) => void;
  onIgnore?: (id: string, rationale: string) => void;
}

const LAYER_META: Record<DiagnosticLayerView, { label: string; tone: BadgeTone }> = {
  rule: { label: "文字规范", tone: "neutral" },
  fact_narrow: { label: "设定核对", tone: "accent" },
  blind_reader: { label: "悬念检查", tone: "gold" },
  soft_critic: { label: "行文建议", tone: "success" },
};

const SEVERITY_META: Record<
  DiagnosticSeverityView,
  { label: string; tone: BadgeTone; icon: React.ReactNode }
> = {
  error: { label: "冲突", tone: "danger", icon: <AlertCircle size={12} /> },
  warning: { label: "留意", tone: "warning", icon: <AlertTriangle size={12} /> },
  hint: { label: "建议", tone: "success", icon: <Info size={12} /> },
};

const RUBRIC_LABELS: Record<string, string> = {
  ai_cliche: "套话 / 忌词",
  pov_drift: "视角越界",
  rhythm_monotony: "句式节奏",
  pacing_and_subtext: "节奏与潜台词",
  fact_contradiction: "设定出入",
  spoiler_leak: "悬念泄底",
};

function formatRubric(rubric: string): string {
  return RUBRIC_LABELS[rubric] ?? rubric.replace(/_/g, " ");
}

export const DiagnosticCard: React.FC<DiagnosticCardProps> = ({
  id,
  layer,
  severity,
  rubric,
  quote,
  message,
  suggestion,
  status,
  spanId,
  busy = false,
  onLocateSpan,
  onIgnore,
}) => {
  const [showIgnoreInput, setShowIgnoreInput] = useState(false);
  const [rationale, setRationale] = useState("");

  const layerInfo = LAYER_META[layer];
  const sevInfo = SEVERITY_META[severity];

  return (
    <div
      className="tb-diag-card"
      data-severity={severity}
      data-status={status}
      data-diagnostic-id={id}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Badge tone={sevInfo.tone} size="sm" icon={sevInfo.icon}>
            {sevInfo.label}
          </Badge>
          <Badge tone={layerInfo.tone} size="sm">
            {layerInfo.label}
          </Badge>
          <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
            {formatRubric(rubric)}
          </span>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          {spanId && onLocateSpan ? (
            <button
              type="button"
              className="tb-btn tb-btn-ghost tb-btn-sm"
              style={{ height: 22, padding: "0 6px", fontSize: 11 }}
              onClick={() => onLocateSpan(spanId)}
            >
              <LocateFixed size={11} />
              <span>定位</span>
            </button>
          ) : null}
          {status === "intentional_ignored" ? (
            <Badge tone="neutral" size="sm" icon={<EyeOff size={11} />}>
              已忽略
            </Badge>
          ) : status === "stale" ? (
            <Badge tone="neutral" size="sm">
              已过期
            </Badge>
          ) : null}
        </div>
      </div>

      {quote ? <blockquote className="tb-diag-quote">「{quote}」</blockquote> : null}

      <p style={{ margin: 0, fontSize: 13, color: "var(--tb-ink-primary)", lineHeight: 1.55 }}>
        {message}
      </p>

      {suggestion ? (
        <div className="tb-diag-suggestion">
          <strong>建议：</strong>
          {suggestion}
        </div>
      ) : null}

      {status === "active" && onIgnore ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
          {!showIgnoreInput ? (
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button
                variant="ghost"
                size="sm"
                icon={<CheckCircle2 size={12} />}
                disabled={busy}
                onClick={() => setShowIgnoreInput(true)}
              >
                忽略
              </Button>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <input
                className="tb-input"
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                placeholder="备注忽略原因（可选）…"
                style={{ fontSize: 12, padding: "5px 8px" }}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowIgnoreInput(false)}
                >
                  取消
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  onClick={() => {
                    onIgnore(id, rationale.trim() || "有意保留");
                    setShowIgnoreInput(false);
                    setRationale("");
                  }}
                >
                  确认忽略
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
