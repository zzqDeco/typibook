import React, { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  EyeOff,
  Info,
  LocateFixed,
  ShieldCheck,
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
  rule: { label: "规则", tone: "neutral" },
  fact_narrow: { label: "窄问题事实", tone: "accent" },
  blind_reader: { label: "净室盲读", tone: "gold" },
  soft_critic: { label: "软评审", tone: "success" },
};

const SEVERITY_META: Record<
  DiagnosticSeverityView,
  { label: string; tone: BadgeTone; icon: React.ReactNode }
> = {
  error: { label: "硬冲突", tone: "danger", icon: <AlertCircle size={12} /> },
  warning: { label: "需留意", tone: "warning", icon: <AlertTriangle size={12} /> },
  hint: { label: "润色建议", tone: "success", icon: <Info size={12} /> },
};

export const DiagnosticCard: React.FC<DiagnosticCardProps> = ({
  id,
  layer,
  severity,
  rubric,
  quote,
  quoteVerified,
  message,
  suggestion,
  status,
  spanId,
  busy = false,
  onLocateSpan,
  onIgnore,
}) => {
  const [showIgnoreInput, setShowIgnoreInput] = useState(false);
  const [rationale, setRationale] = useState("作者有意为之（叙事留白或修辞设计）");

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
          <Badge tone={layerInfo.tone} size="sm">
            {layerInfo.label}
          </Badge>
          <Badge tone={sevInfo.tone} size="sm" icon={sevInfo.icon}>
            {sevInfo.label}
          </Badge>
          <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)", fontWeight: 500 }}>
            {rubric}
          </span>
        </div>
        {status === "intentional_ignored" ? (
          <Badge tone="neutral" size="sm" icon={<EyeOff size={11} />}>
            已标记有意为之
          </Badge>
        ) : status === "stale" ? (
          <Badge tone="neutral" size="sm">
            已过期
          </Badge>
        ) : null}
      </div>

      {quote ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <Badge
              tone={quoteVerified ? "success" : "warning"}
              size="sm"
              icon={quoteVerified ? <ShieldCheck size={11} /> : <AlertTriangle size={11} />}
            >
              {quoteVerified ? "已核销原句" : "原句待核验"}
            </Badge>
            {spanId && onLocateSpan ? (
              <button
                type="button"
                className="tb-btn tb-btn-ghost tb-btn-sm"
                style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                onClick={() => onLocateSpan(spanId)}
              >
                <LocateFixed size={11} />
                <span>定位段落</span>
              </button>
            ) : null}
          </div>
          <blockquote className="tb-diag-quote">「{quote}」</blockquote>
        </div>
      ) : null}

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
                有意为之 (Ignore)
              </Button>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <input
                className="tb-input"
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                placeholder="记录刻意保留的理由，避免后续体检重复打扰..."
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
                    onIgnore(id, rationale.trim() || "作者有意为之");
                    setShowIgnoreInput(false);
                  }}
                >
                  确认忽略并记录
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
