import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCheck,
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

function cleanAlignmentNote(note?: string): string {
  if (!note) return "";
  return note.replace(/^Aligned with macro guidance:\s*/i, "").trim();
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

  const isActionable = status === "pending";
  const cleanedNote = cleanAlignmentNote(macroAlignmentNote);
  const hasGateIssues = !hardGateReport.passed || hardGateReport.reasons.length > 0;

  return (
    <article className="tb-diff-card" data-proposal-id={proposalId}>
      <div className="tb-diff-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Sparkles size={14} style={{ color: "var(--tb-accent)" }} />
          <strong style={{ fontSize: 13.5, color: "var(--tb-ink-primary)" }}>{title}</strong>
          {kind === "outline_adjustment" ? (
            <Badge tone="gold" size="sm">
              大纲建议
            </Badge>
          ) : null}
          {hardGateReport.passed ? (
            <Badge tone="success" size="sm" icon={<ShieldCheck size={11} />}>
              校验通过
            </Badge>
          ) : (
            <Badge tone="danger" size="sm" icon={<ShieldAlert size={11} />}>
              存在告警
            </Badge>
          )}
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
                  ? "已放弃"
                  : status === "reverted"
                    ? "已撤回"
                    : "文档已变更"}
            </Badge>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {modelLabel ? (
            <Badge tone="neutral" size="sm">
              {modelLabel}
            </Badge>
          ) : null}
          {hunks.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setViewClean((v) => !v)}
            >
              {viewClean ? "查看对比" : "净览定稿"}
            </Button>
          ) : null}
        </div>
      </div>

      {cleanedNote ? (
        <div className="tb-diff-macro-note">
          <span style={{ color: "var(--tb-ink-muted)", marginRight: 6 }}>思路：</span>
          <span>{cleanedNote}</span>
        </div>
      ) : null}

      {hasGateIssues ? (
        <div className="tb-diff-gates">
          {hardGateReport.thinkLeak ? (
            <Badge tone="danger" size="sm" icon={<AlertTriangle size={11} />}>
              包含思考过程
            </Badge>
          ) : null}
          {hardGateReport.periodicLoop || hardGateReport.rep12Ratio >= 0.15 ? (
            <Badge tone="warning" size="sm" icon={<AlertTriangle size={11} />}>
              检测到重复语句
            </Badge>
          ) : null}
          {!hardGateReport.keepSpansPassed ? (
            <Badge tone="danger" size="sm" icon={<AlertTriangle size={11} />}>
              丢失保留句
            </Badge>
          ) : null}
          {hardGateReport.truncated ? (
            <Badge tone="danger" size="sm" icon={<AlertTriangle size={11} />}>
              语句可能残缺
            </Badge>
          ) : null}
          {hardGateReport.reasons.length > 0 ? (
            <span style={{ fontSize: 12, color: "var(--tb-danger)" }}>
              {hardGateReport.reasons.join("；")}
            </span>
          ) : null}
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
          {hunks.map((hunk) => {
            const checked = selectedIds.includes(hunk.hunkId);
            return (
              <div key={hunk.hunkId} className="tb-diff-hunk">
                <div className="tb-diff-hunk-head">
                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 7,
                      cursor: isActionable && hunks.length > 1 ? "pointer" : "default",
                      color: "var(--tb-ink-secondary)",
                    }}
                  >
                    {isActionable && hunks.length > 1 ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleHunk(hunk.hunkId)}
                        style={{ accentColor: "var(--tb-accent)" }}
                      />
                    ) : null}
                    <Badge tone={hunk.mode === "insert_after" ? "success" : "neutral"} size="sm">
                      {hunk.mode === "insert_after" ? "段后续写" : "段落改写"}
                    </Badge>
                  </label>
                  {!hunk.keepSpansVerified ? (
                    <Badge tone="danger" size="sm">
                      缺少保留句：{hunk.missingKeepSpans.join("、")}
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
            {hunks.length > 1 ? `已选 ${selectedIds.length} / ${hunks.length} 处` : ""}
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
                放弃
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
                采纳
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
};
