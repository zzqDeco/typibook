import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Award,
  Code2,
  EyeOff,
  FileText,
  Lock,
  LockOpen,
  PenLine,
  RotateCcw,
  Save,
  Sparkles,
  Unlock,
  Wand2,
  X,
} from "lucide-react";
import { Badge, Button, SegmentedControl, StatusPill } from "./primitives";

export interface ManuscriptSpanItem {
  spanId: string;
  index: number;
  text: string;
  isPrivate: boolean;
  lockedByHuman: boolean;
  keepSpans: string[];
  diagnosticCount?: number;
  hasPendingProposal?: boolean;
}

export interface ManuscriptSurfaceProps {
  docKey?: string;
  title: string;
  tick?: number;
  pov?: string;
  timeExpr?: string;
  privacy?: string;
  rawText: string;
  spans: ManuscriptSpanItem[];
  wordCount: number;
  syncStatus?: "synced" | "dirty" | "saving" | "external_synced";
  selectedSpanId?: string | null;
  isWriting?: boolean;
  headerActions?: React.ReactNode;
  externalUpdateBanner?: React.ReactNode;
  onDirtyChange?: (isDirty: boolean) => void;
  onSelectSpan?: (spanId: string) => void;
  onSaveRawText?: (nextRawText: string) => void | Promise<void>;
  onToggleHumanLock?: (spanId: string, nextLocked: boolean) => void;
  onAddKeepSpan?: (spanId: string, phrase: string) => void;
  onRemoveKeepSpan?: (spanId: string, phrase: string) => void;
  onPolishSpan?: (spanId: string, instruction: string) => void;
  onContinueWriting?: (afterSpanId: string | undefined, instruction: string) => void;
  renderAfterSpan?: (spanId: string) => React.ReactNode;
  footerSlot?: React.ReactNode;
}

const POLISH_PRESETS = [
  "增强感官细节与画面质感，去除解释腔",
  "收紧句式节奏，提升潜台词张力",
  "强化人物微动作与情绪暗流，保留原句金句",
];

const CONTINUE_PRESETS = [
  "承接上文氛围与伏笔，自然推进下一段情节",
  "通过克制的对话与环境留白制造悬念转折",
  "补充人物心理暗线，严格遵守视角认知边界",
];

function computeDialogueRatio(spans: ManuscriptSpanItem[]): number {
  const full = spans.map((s) => s.text).join("\n");
  const totalChars = full.replace(/\s+/g, "").length;
  if (totalChars === 0) {
    return 0;
  }
  const matches = full.match(/[“「『"][^”」』"]+[”」』"]/g) ?? [];
  const dialogueChars = matches.reduce((sum, m) => sum + m.replace(/\s+/g, "").length, 0);
  return Math.min(100, Math.round((dialogueChars / totalChars) * 100));
}

function highlightKeepSpans(text: string, keepSpans: string[]): React.ReactNode {
  const activePhrases = keepSpans.filter((k) => k.trim().length > 0);
  if (activePhrases.length === 0) {
    return text;
  }

  interface MatchRange {
    start: number;
    end: number;
  }
  const ranges: MatchRange[] = [];
  for (const phrase of activePhrases) {
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(phrase, from);
      if (idx === -1) {
        break;
      }
      ranges.push({ start: idx, end: idx + phrase.length });
      from = idx + phrase.length;
    }
  }
  if (ranges.length === 0) {
    return text;
  }

  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: MatchRange[] = [];
  for (const r of ranges) {
    const prev = merged[merged.length - 1];
    if (!prev || r.start >= prev.end) {
      merged.push({ ...r });
    } else if (r.end > prev.end) {
      prev.end = r.end;
    }
  }

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  merged.forEach((r, i) => {
    if (r.start > cursor) {
      nodes.push(<React.Fragment key={`t-${i}`}>{text.slice(cursor, r.start)}</React.Fragment>);
    }
    nodes.push(
      <mark key={`m-${i}`} className="tb-span-keep-mark" title="金句留存保护 (keepSpan)">
        {text.slice(r.start, r.end)}
      </mark>,
    );
    cursor = r.end;
  });
  if (cursor < text.length) {
    nodes.push(<React.Fragment key="t-end">{text.slice(cursor)}</React.Fragment>);
  }
  return nodes;
}

function suggestKeepPhrase(spanText: string): string {
  const selection =
    typeof window !== "undefined" ? window.getSelection()?.toString().trim() ?? "" : "";
  if (selection.length >= 2 && spanText.includes(selection)) {
    return selection;
  }
  const clauses = spanText
    .split(/[。！？；\n]/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 4);
  return clauses[0] ?? spanText.slice(0, Math.min(20, spanText.length));
}

export const ManuscriptSurface: React.FC<ManuscriptSurfaceProps> = ({
  docKey,
  title,
  tick,
  pov,
  timeExpr,
  privacy,
  rawText,
  spans,
  wordCount,
  syncStatus = "synced",
  selectedSpanId,
  isWriting = false,
  headerActions,
  externalUpdateBanner,
  onDirtyChange,
  onSelectSpan,
  onSaveRawText,
  onToggleHumanLock,
  onAddKeepSpan,
  onRemoveKeepSpan,
  onPolishSpan,
  onContinueWriting,
  renderAfterSpan,
  footerSlot,
}) => {
  const [viewMode, setViewMode] = useState<"paragraphs" | "source">("paragraphs");
  const [draftRaw, setDraftRaw] = useState(rawText);
  const [polishSpanId, setPolishSpanId] = useState<string | null>(null);
  const [polishPrompt, setPolishPrompt] = useState("");
  const [keepSpanId, setKeepSpanId] = useState<string | null>(null);
  const [keepPhrase, setKeepPhrase] = useState("");
  const [continuePrompt, setContinuePrompt] = useState("");
  const prevRawRef = useRef(rawText);
  const prevDocKeyRef = useRef(docKey);
  const continueInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const docChanged = prevDocKeyRef.current !== docKey;
    const wasClean = draftRaw === prevRawRef.current;
    if (docChanged || wasClean) {
      setDraftRaw(rawText);
    }
    prevRawRef.current = rawText;
    prevDocKeyRef.current = docKey;
  }, [rawText, docKey, draftRaw]);

  const isSourceDirty = draftRaw !== rawText;

  useEffect(() => {
    onDirtyChange?.(isSourceDirty);
  }, [isSourceDirty, onDirtyChange]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") {
        return;
      }
      e.preventDefault();
      if (viewMode === "source") {
        setViewMode("paragraphs");
      }
      const selected = selectedSpanId
        ? spans.find((s) => s.spanId === selectedSpanId)
        : undefined;
      if (selected && !selected.lockedByHuman && !selected.isPrivate && onPolishSpan && !isWriting) {
        setKeepSpanId(null);
        setPolishSpanId((prev) => {
          if (prev === selected.spanId) return null;
          setPolishPrompt(POLISH_PRESETS[0]);
          return selected.spanId;
        });
      } else {
        continueInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [viewMode, selectedSpanId, spans, onPolishSpan, isWriting]);
  const dialogueRatio = useMemo(() => computeDialogueRatio(spans), [spans]);

  const effectiveSync =
    syncStatus === "saving"
      ? { tone: "accent" as const, label: "保存中…", pulse: true }
      : isSourceDirty || syncStatus === "dirty"
        ? { tone: "warning" as const, label: "源码未保存", pulse: false }
        : syncStatus === "external_synced"
          ? { tone: "success" as const, label: "已同步外部编辑", pulse: false }
          : { tone: "success" as const, label: "本地已同步", pulse: false };

  const handleSaveSource = async () => {
    if (!onSaveRawText || !isSourceDirty) {
      return;
    }
    await onSaveRawText(draftRaw);
  };

  const handleSourceKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void handleSaveSource();
    }
  };

  const lastSpanId = spans.length > 0 ? spans[spans.length - 1].spanId : undefined;

  return (
    <div className="tb-manuscript-wrap">
      <div className="tb-manuscript-toolbar">
        <SegmentedControl
          ariaLabel="稿纸视图模式"
          value={viewMode}
          onChange={setViewMode}
          options={[
            {
              value: "paragraphs",
              label: "段落稿纸模式",
              icon: <FileText size={13} />,
            },
            {
              value: "source",
              label: "纯文本源码模式",
              icon: <Code2 size={13} />,
            },
          ]}
        />

        <div className="tb-manuscript-metrics">
          <span>
            字数 <strong style={{ color: "var(--tb-ink-primary)" }}>{wordCount}</strong>
          </span>
          <span>
            对话占比 <strong style={{ color: "var(--tb-ink-primary)" }}>{dialogueRatio}%</strong>
          </span>
          <span>
            段落 <strong style={{ color: "var(--tb-ink-primary)" }}>{spans.length}</strong>
          </span>
          <StatusPill
            tone={effectiveSync.tone}
            label={effectiveSync.label}
            pulse={effectiveSync.pulse}
          />
          {headerActions}
        </div>
      </div>

      {externalUpdateBanner}

      {viewMode === "paragraphs" ? (
        <section className="tb-manuscript-paper" aria-label="稿纸正文">
          <header className="tb-manuscript-head">
            <h1 className="tb-manuscript-title">{title}</h1>
            <div className="tb-manuscript-meta">
              {tick !== undefined ? <Badge tone="neutral">第 {tick} 节 / Tick {tick}</Badge> : null}
              {pov ? <Badge tone="accent">视角：{pov}</Badge> : null}
              {timeExpr ? <Badge tone="gold">时间：{timeExpr}</Badge> : null}
              {privacy ? (
                <Badge tone={privacy === "private_none" ? "danger" : "neutral"}>
                  隐私策略：{privacy}
                </Badge>
              ) : null}
            </div>
          </header>

          <div className="tb-span-list">
            {spans.map((span) => {
              const selected = selectedSpanId === span.spanId;
              const isPolishingThis = polishSpanId === span.spanId;
              const isMarkingKeepThis = keepSpanId === span.spanId;

              return (
                <React.Fragment key={span.spanId}>
                  <div
                    className="tb-span-row"
                    data-span-id={span.spanId}
                    data-selected={selected ? "true" : "false"}
                    data-private={span.isPrivate ? "true" : "false"}
                    onClick={() => onSelectSpan?.(span.spanId)}
                  >
                    <div className="tb-span-gutter">
                      <span className="tb-span-index">
                        §{String(span.index + 1).padStart(2, "0")}
                      </span>
                      {span.isPrivate ? (
                        <span title="私密折叠段（永不出境给云端模型）" style={{ color: "var(--tb-gold)" }}>
                          <EyeOff size={13} />
                        </span>
                      ) : null}
                      {span.lockedByHuman ? (
                        <span title="人类锁定段落（禁止 AI 改写）" style={{ color: "var(--tb-accent)" }}>
                          <Lock size={13} />
                        </span>
                      ) : null}
                      {span.diagnosticCount && span.diagnosticCount > 0 ? (
                        <Badge tone="warning" size="sm">
                          {span.diagnosticCount}
                        </Badge>
                      ) : null}
                    </div>

                    <div style={{ minWidth: 0 }}>
                      {span.isPrivate ? (
                        <div style={{ marginBottom: 4 }}>
                          <Badge tone="gold" size="sm" icon={<EyeOff size={11} />}>
                            私密块 · 本地留存不发送模型
                          </Badge>
                        </div>
                      ) : null}

                      <p className="tb-span-prose">
                        {highlightKeepSpans(span.text, span.keepSpans)}
                      </p>

                      <div className="tb-span-footer">
                        <div className="tb-span-seals">
                          {span.keepSpans.map((phrase) => (
                            <span key={phrase} className="tb-seal-gold">
                              <span className="tb-seal-mark">留</span>
                              <span>{phrase}</span>
                              {onRemoveKeepSpan ? (
                                <button
                                  type="button"
                                  aria-label={`移除金句留存 ${phrase}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRemoveKeepSpan(span.spanId, phrase);
                                  }}
                                  style={{
                                    border: "none",
                                    background: "transparent",
                                    color: "var(--tb-gold)",
                                    cursor: "pointer",
                                    padding: 0,
                                    display: "inline-flex",
                                  }}
                                >
                                  <X size={11} />
                                </button>
                              ) : null}
                            </span>
                          ))}
                        </div>

                        <div
                          className="tb-span-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {onToggleHumanLock ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              title={span.lockedByHuman ? "解除人类锁" : "锁定此段防止 AI 改写"}
                              icon={span.lockedByHuman ? <Unlock size={12} /> : <LockOpen size={12} />}
                              onClick={() => onToggleHumanLock(span.spanId, !span.lockedByHuman)}
                            >
                              {span.lockedByHuman ? "已锁" : "锁段"}
                            </Button>
                          ) : null}

                          {onAddKeepSpan ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              title="标记必留金句 (keepSpan)"
                              icon={<Award size={12} />}
                              onClick={() => {
                                setPolishSpanId(null);
                                if (isMarkingKeepThis) {
                                  setKeepSpanId(null);
                                } else {
                                  setKeepSpanId(span.spanId);
                                  setKeepPhrase(suggestKeepPhrase(span.text));
                                }
                              }}
                            >
                              标金句
                            </Button>
                          ) : null}

                          {onPolishSpan ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={span.lockedByHuman || span.isPrivate || isWriting}
                              title={
                                span.lockedByHuman
                                  ? "该段已锁定，解锁后方可润色"
                                  : span.isPrivate
                                    ? "私密段落禁止发送润色"
                                    : "调用执笔代理润色此段"
                              }
                              icon={<Wand2 size={12} />}
                              onClick={() => {
                                setKeepSpanId(null);
                                if (isPolishingThis) {
                                  setPolishSpanId(null);
                                } else {
                                  setPolishSpanId(span.spanId);
                                  setPolishPrompt(POLISH_PRESETS[0]);
                                }
                              }}
                            >
                              润色此段
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      {isMarkingKeepThis && onAddKeepSpan ? (
                        <div
                          className="tb-inline-composer"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                            <span className="tb-seal-mark">留</span>
                            <strong>标注本段「金句护体」片段（确定性硬门禁将强制保留）</strong>
                          </div>
                          <div style={{ display: "flex", gap: 8 }}>
                            <input
                              className="tb-input"
                              value={keepPhrase}
                              onChange={(e) => setKeepPhrase(e.target.value)}
                              placeholder="输入或粘贴本段中必须一字不差保留的原句片段..."
                            />
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={keepPhrase.trim().length === 0}
                              onClick={() => {
                                onAddKeepSpan(span.spanId, keepPhrase.trim());
                                setKeepSpanId(null);
                                setKeepPhrase("");
                              }}
                            >
                              印章留存
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setKeepSpanId(null)}
                            >
                              取消
                            </Button>
                          </div>
                        </div>
                      ) : null}

                      {isPolishingThis && onPolishSpan ? (
                        <div
                          className="tb-inline-composer"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--tb-accent)" }}>
                            定向润色 §{String(span.index + 1).padStart(2, "0")}
                          </div>
                          <div className="tb-quick-chips">
                            {POLISH_PRESETS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                className="tb-quick-chip"
                                onClick={() => setPolishPrompt(preset)}
                              >
                                {preset}
                              </button>
                            ))}
                          </div>
                          <div style={{ display: "flex", gap: 8 }}>
                            <input
                              className="tb-input"
                              value={polishPrompt}
                              onChange={(e) => setPolishPrompt(e.target.value)}
                              placeholder="输入润色方向，如：强化雨夜声响与留白，避免情绪直白说明..."
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && polishPrompt.trim()) {
                                  onPolishSpan(span.spanId, polishPrompt.trim());
                                  setPolishSpanId(null);
                                }
                              }}
                            />
                            <Button
                              variant="primary"
                              size="sm"
                              icon={<Sparkles size={12} />}
                              loading={isWriting}
                              disabled={!polishPrompt.trim()}
                              onClick={() => {
                                onPolishSpan(span.spanId, polishPrompt.trim());
                                setPolishSpanId(null);
                              }}
                            >
                              发起润色
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setPolishSpanId(null)}
                            >
                              取消
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {renderAfterSpan ? renderAfterSpan(span.spanId) : null}
                </React.Fragment>
              );
            })}
          </div>

          {footerSlot ? (
            <div
              style={{
                maxWidth: "var(--tb-measure)",
                margin: "20px auto 0",
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              {footerSlot}
            </div>
          ) : null}

          {onContinueWriting ? (
            <div className="tb-continue-capsule">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "var(--tb-ink-primary)",
                  }}
                >
                  <PenLine size={14} style={{ color: "var(--tb-accent)" }} />
                  按大局续写
                </span>
                <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
                  基于当前编译大局图、视角认知边界与未收伏笔续写下一段
                </span>
              </div>

              <div className="tb-quick-chips">
                {CONTINUE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="tb-quick-chip"
                    onClick={() => setContinuePrompt(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div style={{ display: "flex", gap: 8 }}>
                <input
                  ref={continueInputRef}
                  className="tb-input"
                  value={continuePrompt}
                  onChange={(e) => setContinuePrompt(e.target.value)}
                  placeholder="输入续写意图（按 ⌘K 快速唤起；例如：沿石阶转入茶寮，借一杯冷茶暗点前章旧约）..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && continuePrompt.trim() && !isWriting) {
                      onContinueWriting(lastSpanId, continuePrompt.trim());
                      setContinuePrompt("");
                    }
                  }}
                />
                <Button
                  variant="primary"
                  size="md"
                  icon={<Sparkles size={14} />}
                  loading={isWriting}
                  disabled={!continuePrompt.trim()}
                  onClick={() => {
                    onContinueWriting(lastSpanId, continuePrompt.trim());
                    setContinuePrompt("");
                  }}
                >
                  按大局续写
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <section className="tb-manuscript-paper" aria-label="纯文本源码编辑器">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 12,
            }}
          >
            <div>
              <strong style={{ fontSize: 14 }}>Markdown + YAML Frontmatter 原始稿件</strong>
              <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--tb-ink-muted)" }}>
                唯一真源即本地纯文本；支持直接编辑 frontmatter、段落与 private 标记，按 ⌘S / Ctrl+S 保存。
              </p>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                variant="ghost"
                size="sm"
                icon={<RotateCcw size={13} />}
                disabled={!isSourceDirty}
                onClick={() => setDraftRaw(rawText)}
              >
                还原
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={<Save size={13} />}
                disabled={!isSourceDirty || syncStatus === "saving"}
                loading={syncStatus === "saving"}
                onClick={() => void handleSaveSource()}
              >
                保存稿件
              </Button>
            </div>
          </div>

          <textarea
            className="tb-source-editor"
            value={draftRaw}
            onChange={(e) => setDraftRaw(e.target.value)}
            onKeyDown={handleSourceKeyDown}
            spellCheck={false}
          />
        </section>
      )}
    </div>
  );
};
