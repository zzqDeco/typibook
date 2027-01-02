import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Check,
  Eye,
  LocateFixed,
  ShieldCheck,
  Stethoscope,
  Trash2,
  X,
} from "lucide-react";
import type {
  BlindReaderGuess,
  Diagnostic,
  ParsedDocument,
  Proposal,
} from "@typibook/contracts";
import { Badge, Button } from "@typibook/ui-kit";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  quotedSpanText?: string;
  thought?: string;
  streaming?: boolean;
  error?: string;
  proposalIds?: string[];
  diagnostics?: Diagnostic[];
  conflicts?: Proposal[];
  blindGuess?: BlindReaderGuess;
}

export interface AiChatPanelProps {
  doc: ParsedDocument | null;
  attachedSpan: { spanId: string; text: string } | null;
  onClearAttachedSpan: () => void;
  messages: ChatMessage[];
  busy: boolean;
  runtimeBadge: string;
  enableBlindReader: boolean;
  proposalsById: Map<string, Proposal>;
  ignoredDiagIds: Set<string>;
  resolvedConflictIds: Set<string>;
  busyProposalId: string | null;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  onSendMessage: (text: string) => void;
  onQuickReview: () => void;
  onQuickBlindRead: () => void;
  onClearChat: () => void;
  onOpenAgentSettings: () => void;
  onAcceptProposal: (proposalId: string) => void;
  onRejectProposal: (proposalId: string) => void;
  onLocateSpan: (spanId: string) => void;
  onIgnoreDiagnostic: (diagId: string) => void;
  onResolveConflict: (
    proposalId: string,
    resolution: "accept_override" | "reject_incoming",
  ) => void;
}

export const AiChatPanel: React.FC<AiChatPanelProps> = ({
  doc,
  attachedSpan,
  onClearAttachedSpan,
  messages,
  busy,
  runtimeBadge,
  enableBlindReader,
  proposalsById,
  ignoredDiagIds,
  resolvedConflictIds,
  busyProposalId,
  inputRef,
  onSendMessage,
  onQuickReview,
  onQuickBlindRead,
  onClearChat,
  onOpenAgentSettings,
  onAcceptProposal,
  onRejectProposal,
  onLocateSpan,
  onIgnoreDiagnostic,
  onResolveConflict,
}) => {
  const [draft, setDraft] = useState("");
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed || busy || !doc) return;
    setDraft("");
    if (inputRef.current) {
      inputRef.current.style.height = "auto";
    }
    onSendMessage(trimmed);
  };

  return (
    <aside className="studio-chat" aria-label="AI 对话栏">
      {/* Compact Header */}
      <div className="studio-chat-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <strong style={{ fontSize: 13.5, fontWeight: 600 }}>AI 助手</strong>
          <button
            type="button"
            className="studio-chat-mode-btn"
            onClick={onOpenAgentSettings}
            title="配置 AI 代理"
          >
            {runtimeBadge}
          </button>
        </div>

        {messages.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            aria-label="清空对话"
            title="清空对话"
            icon={<Trash2 size={13} />}
            onClick={onClearChat}
          />
        ) : null}
      </div>

      {/* Scrollable Conversation Thread */}
      <div className="studio-chat-feed">
        {messages.length === 0 ? (
          <div className="studio-chat-empty">
            <div style={{ fontSize: 12.5, color: "var(--tb-ink-muted)", marginBottom: 4 }}>
              {doc ? `正在围绕「${doc.meta.title}」协作` : "打开一篇正文即可开始对话"}
            </div>
            {doc ? (
              <>
                <button
                  type="button"
                  className="studio-chat-starter"
                  disabled={busy}
                  onClick={() => onSendMessage("顺着当前结尾自然续写一段")}
                >
                  顺着当前结尾自然续写一段
                </button>
                <button
                  type="button"
                  className="studio-chat-starter"
                  disabled={busy}
                  onClick={() =>
                    onSendMessage(
                      attachedSpan
                        ? "把这一段改得更克制具象，突出环境细节"
                        : "帮我润色最后一段的节奏与潜台词",
                    )
                  }
                >
                  {attachedSpan
                    ? "把选中段落改得更克制具象"
                    : "润色最后一段的节奏与潜台词"}
                </button>
                <button
                  type="button"
                  className="studio-chat-starter"
                  disabled={busy}
                  onClick={onQuickReview}
                >
                  帮我检查本章有没有矛盾或套话
                </button>
              </>
            ) : null}
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="studio-chat-user">
                  {msg.quotedSpanText ? (
                    <span className="studio-chat-quote-tag">
                      针对段落：「{msg.quotedSpanText.slice(0, 26)}
                      {msg.quotedSpanText.length > 26 ? "…" : ""}」
                    </span>
                  ) : null}
                  <div className="studio-chat-user-bubble">{msg.text}</div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="studio-chat-ai">
                {msg.thought ? (
                  <details className="studio-chat-thought" open={msg.streaming}>
                    <summary style={{ cursor: "pointer", userSelect: "none" }}>
                      {msg.streaming ? "思考中…" : "思考过程"}
                    </summary>
                    <div
                      style={{
                        marginTop: 6,
                        whiteSpace: "pre-wrap",
                        lineHeight: 1.55,
                        maxHeight: 120,
                        overflowY: "auto",
                      }}
                    >
                      {msg.thought}
                    </div>
                  </details>
                ) : null}

                {msg.text ? (
                  <div className="studio-chat-ai-text">{msg.text}</div>
                ) : msg.streaming ? (
                  <div style={{ fontSize: 12.5, color: "var(--tb-ink-muted)" }}>正在起草…</div>
                ) : null}

                {msg.error ? (
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: "var(--tb-radius-sm)",
                      background: "var(--tb-danger-soft)",
                      color: "var(--tb-danger)",
                      fontSize: 12.5,
                    }}
                  >
                    {msg.error}
                  </div>
                ) : null}

                {/* Proposal Cards */}
                {(msg.proposalIds ?? []).map((pid) => {
                  const prop = proposalsById.get(pid);
                  if (!prop) return null;
                  const firstHunk = prop.hunks[0];
                  const isPending = prop.status === "pending";
                  return (
                    <div key={pid} className="studio-chat-card">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <Badge
                          tone={
                            prop.status === "accepted"
                              ? "success"
                              : prop.status === "rejected"
                                ? "neutral"
                                : "accent"
                          }
                          size="sm"
                        >
                          {firstHunk?.mode === "replace" ? "段落改写" : "段后续写"}
                          {prop.status === "accepted"
                            ? " · 已采纳"
                            : prop.status === "rejected"
                              ? " · 已放弃"
                              : ""}
                        </Badge>
                        {firstHunk?.spanId ? (
                          <button
                            type="button"
                            className="tb-btn tb-btn-ghost tb-btn-sm"
                            style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                            onClick={() => onLocateSpan(firstHunk.spanId)}
                          >
                            <LocateFixed size={11} />
                            <span>定位</span>
                          </button>
                        ) : null}
                      </div>

                      {firstHunk ? (
                        <div className="studio-chat-card-prose">{firstHunk.newText}</div>
                      ) : prop.outlineSuggestion ? (
                        <div className="studio-chat-card-prose">{prop.outlineSuggestion}</div>
                      ) : null}

                      {isPending ? (
                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busyProposalId === pid}
                            onClick={() => onRejectProposal(pid)}
                          >
                            放弃
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<Check size={12} />}
                            loading={busyProposalId === pid}
                            onClick={() => onAcceptProposal(pid)}
                          >
                            采纳
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {/* Canon Conflicts in Chat */}
                {(msg.conflicts ?? []).map((conflict) => {
                  const resolved = resolvedConflictIds.has(conflict.id);
                  const detail = conflict.conflictDetail;
                  return (
                    <div
                      key={conflict.id}
                      className="studio-chat-card"
                      style={{ borderColor: resolved ? "var(--tb-border)" : "var(--tb-danger)" }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 600 }}>
                        <AlertTriangle size={13} style={{ color: "var(--tb-danger)" }} />
                        <span>{conflict.title}</span>
                      </div>
                      {detail ? (
                        <div style={{ fontSize: 12, color: "var(--tb-ink-secondary)", lineHeight: 1.55 }}>
                          原记录：{String(detail.existingAssertion.value)} → 新稿：
                          {String(detail.incomingAssertion.value)}
                        </div>
                      ) : null}
                      {!resolved ? (
                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onResolveConflict(conflict.id, "reject_incoming")}
                          >
                            保留原设定
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => onResolveConflict(conflict.id, "accept_override")}
                          >
                            以新稿为准
                          </Button>
                        </div>
                      ) : (
                        <div style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>已处理</div>
                      )}
                    </div>
                  );
                })}

                {/* Review Diagnostics in Chat */}
                {msg.diagnostics && msg.diagnostics.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {msg.diagnostics.map((d) => {
                      const ignored =
                        d.status === "intentional_ignored" || ignoredDiagIds.has(d.id);
                      return (
                        <div
                          key={d.id}
                          className="studio-chat-card"
                          style={{ opacity: ignored ? 0.55 : 1 }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 6,
                            }}
                          >
                            <Badge
                              tone={
                                d.severity === "error"
                                  ? "danger"
                                  : d.severity === "warning"
                                    ? "warning"
                                    : "neutral"
                              }
                              size="sm"
                            >
                              {d.severity === "error"
                                ? "冲突"
                                : d.severity === "warning"
                                  ? "留意"
                                  : "建议"}
                            </Badge>
                            <div style={{ display: "inline-flex", gap: 4 }}>
                              <button
                                type="button"
                                className="tb-btn tb-btn-ghost tb-btn-sm"
                                style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                                onClick={() => onLocateSpan(d.spanId)}
                              >
                                定位
                              </button>
                              {!ignored ? (
                                <button
                                  type="button"
                                  className="tb-btn tb-btn-ghost tb-btn-sm"
                                  style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                                  onClick={() => onIgnoreDiagnostic(d.id)}
                                >
                                  忽略
                                </button>
                              ) : null}
                            </div>
                          </div>
                          {d.quote ? (
                            <blockquote className="tb-diag-quote" style={{ fontSize: 12 }}>
                              「{d.quote}」
                            </blockquote>
                          ) : null}
                          <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>{d.message}</div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                {/* Blind Reader Verdict in Chat */}
                {msg.blindGuess ? (
                  <div className="studio-chat-card">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>盲读检验</span>
                      <Badge
                        tone={msg.blindGuess.leakedEarly ? "danger" : "success"}
                        size="sm"
                        icon={
                          msg.blindGuess.leakedEarly ? (
                            <AlertTriangle size={11} />
                          ) : (
                            <ShieldCheck size={11} />
                          )
                        }
                      >
                        {msg.blindGuess.leakedEarly ? "可能泄底" : "悬念安全"}
                      </Badge>
                    </div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.6 }}>{msg.blindGuess.guess}</div>
                    {msg.blindGuess.evidenceQuotes.map((q, idx) => (
                      <blockquote key={idx} className="tb-diag-quote" style={{ fontSize: 12 }}>
                        「{q}」
                      </blockquote>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
        <div ref={feedEndRef} />
      </div>

      {/* Bottom Chat Composer */}
      <div className="studio-chat-composer-wrap">
        <div className="studio-chat-context-row">
          {attachedSpan ? (
            <span className="studio-chat-attached">
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  maxWidth: 210,
                }}
              >
                段落：「{attachedSpan.text.slice(0, 18)}
                {attachedSpan.text.length > 18 ? "…" : ""}」
              </span>
              <button
                type="button"
                aria-label="取消引用段落"
                onClick={onClearAttachedSpan}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--tb-ink-muted)",
                  cursor: "pointer",
                  padding: 0,
                  display: "inline-flex",
                }}
              >
                <X size={12} />
              </button>
            </span>
          ) : (
            <div style={{ display: "inline-flex", gap: 6 }}>
              <button
                type="button"
                className="tb-quick-chip"
                disabled={busy || !doc}
                onClick={onQuickReview}
                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <Stethoscope size={11} />
                <span>审校本章</span>
              </button>
              {enableBlindReader ? (
                <button
                  type="button"
                  className="tb-quick-chip"
                  disabled={busy || !doc}
                  onClick={onQuickBlindRead}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                >
                  <Eye size={11} />
                  <span>测悬念</span>
                </button>
              ) : null}
            </div>
          )}
        </div>

        <div className="studio-chat-input-box">
          <textarea
            ref={inputRef}
            className="studio-chat-textarea"
            rows={1}
            disabled={!doc || busy}
            value={draft}
            placeholder={
              doc
                ? attachedSpan
                  ? "说说怎么改这段（Enter 发送）…"
                  : "输入续写或修改想法（Enter 发送）…"
                : "请先打开一章正文"
            }
            onChange={(e) => {
              setDraft(e.target.value);
              e.currentTarget.style.height = "auto";
              e.currentTarget.style.height = `${Math.min(140, e.currentTarget.scrollHeight)}px`;
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button
            type="button"
            className="studio-chat-send"
            aria-label="发送"
            disabled={!doc || busy || !draft.trim()}
            onClick={submit}
          >
            <ArrowUp size={15} />
          </button>
        </div>
      </div>
    </aside>
  );
};
