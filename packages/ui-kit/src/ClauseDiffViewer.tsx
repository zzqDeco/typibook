import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCheck,
  Compass,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Badge, Button } from "./primitives";

export interface ClauseSegmentView {
  op: "equal" | "insert" | "delete";
  text: string;
}

export interface DiffHunkView {
  hunkId: string;
  spanId: string;
  mode: "replace" | "insert_after";
  oldText: string;
  newText: string;
  clauses: ClauseSegmentView[];
  keepSpansVerified: boolean;
  missingKeepSpans: string[];
}

export interface HardGateSummaryView {
  passed: boolean;
  thinkLeak: boolean;
  truncated: boolean;
  rep12Ratio: number;
  periodicLoop: boolean;
  keepSpansPassed: boolean;
  missingKeepSpans: string[];
  reasons: string[];
}

export interface ClauseDiffViewerProps {
  proposalId: string;
  title: string;
  kind?: "prose_patch" | "outline_adjustment" | "fact_conflict";
  status?: "pending" | "accepted" | "rejected" | "conflicted" | "reverted";
  macroAlignmentNote?: string;
  outlineSuggestion?: string;
  hunks: DiffHunkView[];
  hardGateReport: HardGateSummaryView;
  modelLabel?: string;
  agentLabel?: string;
  createdAt?: string;
  busy?: boolean;
  onAccept?: (selectedHunkIds: string[]) => void;
  onAcceptAll?: () => void;
  onReject?: () => void;
}

export const ClauseDiffViewer: React.FC<ClauseDiffViewerProps> = ({
  proposalId,
  title,
  kind = "prose_patch",
  status = "pending",
  macroAlignmentNote,
  outlineSuggestion,
  hunks,
  hardGateReport,
  modelLabel,
  agentLabel,
  busy = false,
  onAccept,
  onAcceptAll,
  onReject,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    hunks.map((h) => h.hunkId),
  );
  const [viewClean, setViewClean] = useState(false);

  useEffect(() => {
    setSelectedIds(hunks.map((h) => h.hunkId));
  }, [proposalId, hunks.length]);

  const toggleHunk = (hunkId: string) => {
    setSelectedIds((prev) =>
      prev.includes(hunkId) ? prev.filter((id) => id !== hunkId) : [...prev, hunkId],
    );
  };

  const repPercent = (hardGateReport.rep12Ratio * 100).toFixed(1);
  const repPassed = !hardGateReport.periodicLoop && hardGateReport.rep12Ratio < 0.15;
  const isActionable = status === "pending";

  return (
    <article className="tb-diff-card" data-proposal-id={proposalId}>
      <div className="tb-diff-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Sparkles size={15} style={{ color: "var(--tb-accent)" }} />
          <strong style={{ fontSize: 13.5, color: "var(--tb-ink-primary)" }}>{title}</strong>
          <Badge tone={kind === "outline_adjustment" ? "gold" : "accent"} size="sm">
            {kind === "outline_adjustment"
              ? "大纲调整建议"
              : kind === "fact_conflict"
                ? "事实冲突提案"
                : "分句润色提案"}
          </Badge>
          {status !== "pending" ? (
            <Badge
              tone={
                status === "accepted"
                  ? "success"
                  : status === "rejected" || status === "reverted"
                    ? "neutral"
                    : "warning"
              }
              size="sm"
            >
              {status === "accepted"
                ? "已采纳"
                : status === "rejected"
                  ? "已驳回"
                  : status === "reverted"
                    ? "已撤回"
                    : "基线冲突"}
            </Badge>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {modelLabel ? (
            <Badge tone="neutral" size="sm">
              {modelLabel}
            </Badge>
          ) : null}
          {agentLabel ? (
            <Badge tone="neutral" size="sm">
              {agentLabel}
            </Badge>
          ) : null}
          {hunks.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setViewClean((v) => !v)}
              title="切换分句对比与定稿净览"
            >
              {viewClean ? "显示红绿对比" : "定稿净览"}
            </Button>
          ) : null}
        </div>
      </div>

      {macroAlignmentNote ? (
        <div className="tb-diff-macro-note">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontWeight: 600,
              fontSize: 12,
              color: "var(--tb-gold)",
              marginBottom: 2,
            }}
          >
            <Compass size={13} />
            <span>Macro Alignment · 大局对齐导演说明</span>
          </div>
          <div>{macroAlignmentNote}</div>
        </div>
      ) : null}

      <div className="tb-diff-gates" aria-label="确定性硬门禁校验">
        <Badge
          tone={hardGateReport.passed ? "success" : "danger"}
          icon={hardGateReport.passed ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}
        >
          {hardGateReport.passed ? "硬门禁全通过" : "硬门禁有告警"}
        </Badge>
        <Badge
          tone={!hardGateReport.thinkLeak ? "success" : "danger"}
          size="sm"
          icon={!hardGateReport.thinkLeak ? <Check size={11} /> : <AlertTriangle size={11} />}
        >
          无思考泄漏
        </Badge>
        <Badge
          tone={repPassed ? "success" : "warning"}
          size="sm"
          icon={repPassed ? <Check size={11} /> : <AlertTriangle size={11} />}
        >
          12-gram {repPercent}%
        </Badge>
        <Badge
          tone={hardGateReport.keepSpansPassed ? "gold" : "danger"}
          size="sm"
          icon={hardGateReport.keepSpansPassed ? <Check size={11} /> : <AlertTriangle size={11} />}
        >
          keepSpans 护体
        </Badge>
        {hardGateReport.truncated ? (
          <Badge tone="danger" size="sm" icon={<AlertTriangle size={11} />}>
            检测到残句截断
          </Badge>
        ) : null}
      </div>

      {hardGateReport.reasons.length > 0 ? (
        <div
          style={{
            margin: "8px 16px 0",
            padding: "6px 10px",
            borderRadius: "var(--tb-radius-sm)",
            background: "var(--tb-danger-soft)",
            color: "var(--tb-danger)",
            fontSize: 12,
          }}
        >
          {hardGateReport.reasons.join("；")}
        </div>
      ) : null}

      {outlineSuggestion ? (
        <div style={{ padding: "12px 16px 4px" }}>
          <div
            style={{
              padding: "10px 12px",
              borderRadius: "var(--tb-radius-sm)",
              border: "1px solid var(--tb-border)",
              background: "var(--tb-bg-paper)",
              fontFamily: "var(--tb-font-serif)",
              fontSize: 14.5,
              lineHeight: 1.75,
            }}
          >
            {outlineSuggestion}
          </div>
        </div>
      ) : null}

      {hunks.length > 0 ? (
        <div className="tb-diff-hunks">
          {hunks.map((hunk, idx) => {
            const checked = selectedIds.includes(hunk.hunkId);
            return (
              <div key={hunk.hunkId} className="tb-diff-hunk">
                <div className="tb-diff-hunk-head">
                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 7,
                      cursor: isActionable ? "pointer" : "default",
                      color: "var(--tb-ink-secondary)",
                    }}
                  >
                    {isActionable ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleHunk(hunk.hunkId)}
                        style={{ accentColor: "var(--tb-accent)" }}
                      />
                    ) : null}
                    <span style={{ fontFamily: "var(--tb-font-mono)", fontSize: 11.5 }}>
                      #{idx + 1} · {hunk.spanId}
                    </span>
                    <Badge tone={hunk.mode === "insert_after" ? "success" : "neutral"} size="sm">
                      {hunk.mode === "insert_after" ? "段后续写" : "段落润色"}
                    </Badge>
                  </label>
                  {!hunk.keepSpansVerified ? (
                    <Badge tone="danger" size="sm">
                      丢失金句：{hunk.missingKeepSpans.join("、")}
                    </Badge>
                  ) : null}
                </div>

                <div className="tb-diff-prose">
                  {viewClean ? (
                    <span>{hunk.newText}</span>
                  ) : hunk.clauses.length > 0 ? (
                    hunk.clauses.map((seg, segIdx) => {
                      if (seg.op === "delete") {
                        return (
                          <del key={segIdx} className="tb-diff-del">
                            {seg.text}
                          </del>
                        );
                      }
                      if (seg.op === "insert") {
                        return (
                          <ins key={segIdx} className="tb-diff-ins" style={{ textDecoration: "none" }}>
                            {seg.text}
                          </ins>
                        );
                      }
                      return <span key={segIdx}>{seg.text}</span>;
                    })
                  ) : (
                    <ins className="tb-diff-ins" style={{ textDecoration: "none" }}>
                      {hunk.newText}
                    </ins>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {isActionable && (onAccept || onAcceptAll || onReject) ? (
        <div className="tb-diff-footer">
          <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
            {hunks.length > 0
              ? `已勾选 ${selectedIds.length} / ${hunks.length} 处修改块`
              : "确认后将写入工作区文档并保留单步撤回快照"}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {onReject ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<X size={13} />}
                disabled={busy}
                onClick={onReject}
              >
                驳回 (Reject)
              </Button>
            ) : null}
            {onAccept && hunks.length > 1 ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Check size={13} />}
                disabled={busy || selectedIds.length === 0}
                onClick={() => onAccept(selectedIds)}
              >
                采纳所选 ({selectedIds.length})
              </Button>
            ) : null}
            {onAcceptAll || onAccept ? (
              <Button
                variant="primary"
                size="sm"
                icon={<CheckCheck size={13} />}
                loading={busy}
                onClick={() => {
                  if (onAcceptAll) {
                    onAcceptAll();
                  } else if (onAccept) {
                    onAccept(hunks.map((h) => h.hunkId));
                  }
                }}
              >
                全部采纳 (Accept All)
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
};
