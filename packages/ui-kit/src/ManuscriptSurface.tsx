import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Award,
  Code2,
  EyeOff,
  FileText,
  Lock,
  LockOpen,
  MessageSquareQuote,
  PanelLeft,
  PanelRight,
  RotateCcw,
  Save,
  Unlock,
  X,
} from "lucide-react";
import { Button } from "./primitives";

export interface ManuscriptSpanItem {
  spanId: string;
  index: number;
  text: string;
  startOffset?: number;
  endOffset?: number;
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
  canRevert?: boolean;
  onRevert?: () => void;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  drawerOpen?: boolean;
  onToggleDrawer?: () => void;
  reviewBadgeCount?: number;
  headerActions?: React.ReactNode;
  externalUpdateBanner?: React.ReactNode;
  onDirtyChange?: (isDirty: boolean) => void;
  onSelectSpan?: (spanId: string) => void;
  onSaveRawText?: (nextRawText: string) => void | Promise<void>;
  onToggleHumanLock?: (spanId: string, nextLocked: boolean) => void;
  onAddKeepSpan?: (spanId: string, phrase: string) => void;
  onRemoveKeepSpan?: (spanId: string, phrase: string) => void;
  onFocusInChat?: (spanId?: string) => void;
  onPolishSpan?: (spanId: string, instruction: string) => void;
  onContinueWriting?: (afterSpanId: string | undefined, instruction: string) => void;
  renderAfterSpan?: (spanId: string) => React.ReactNode;
  footerSlot?: React.ReactNode;
}

function findFrontmatterEnd(raw: string): number {
  const match =
    /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n[ \t]*\r?\n|\r?\n|$)/.exec(raw);
  return match ? match[0].length : 0;
}

function spliceSpanInRawText(
  baseRaw: string,
  span: ManuscriptSpanItem,
  nextText: string,
): string {
  let start = -1;
  let end = -1;

  if (
    typeof span.startOffset === "number" &&
    typeof span.endOffset === "number" &&
    baseRaw.slice(span.startOffset, span.endOffset) === span.text
  ) {
    start = span.startOffset;
    end = span.endOffset;
  } else {
    const bodyStart = findFrontmatterEnd(baseRaw);
    const found = baseRaw.indexOf(span.text, bodyStart);
    if (found !== -1) {
      start = found;
      end = found + span.text.length;
    }
  }

  if (start === -1 || end === -1) {
    return baseRaw;
  }

  if (nextText.trim().length === 0) {
    const fmEnd = findFrontmatterEnd(baseRaw);
    const before = baseRaw.slice(0, start);
    const after = baseRaw.slice(end);
    if (start <= fmEnd) {
      return `${baseRaw.slice(0, fmEnd)}${after.replace(/^(?:[ \t]*\r?\n)+/, "")}`;
    }
    const trimmedBefore = before.replace(/[ \t]*\r?\n[ \t]*$/, "");
    const trimmedAfter = after.replace(/^(?:[ \t]*\r?\n)+/, "");
    if (!trimmedAfter) {
      return `${trimmedBefore}\n`;
    }
    return `${trimmedBefore}\n\n${trimmedAfter}`.replace(/\n{3,}/g, "\n\n");
  }

  return `${baseRaw.slice(0, start)}${nextText}${baseRaw.slice(end)}`;
}

function appendParagraphToRawText(baseRaw: string, paragraphText: string): string {
  const cleaned = paragraphText.trim();
  if (!cleaned) {
    return baseRaw;
  }
  const fmEnd = findFrontmatterEnd(baseRaw);
  const fmPart = baseRaw.slice(0, fmEnd);
  const bodyPart = baseRaw.slice(fmEnd).trimEnd();
  if (!bodyPart.trim()) {
    return `${fmPart}${cleaned}\n`;
  }
  return `${fmPart}${bodyPart}\n\n${cleaned}\n`;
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
      <mark key={`m-${i}`} className="tb-span-keep-mark" title="已保留原句">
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

function autoResizeTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

export const ManuscriptSurface: React.FC<ManuscriptSurfaceProps> = ({
  docKey,
  title,
  pov,
  timeExpr,
  rawText,
  spans,
  wordCount,
  syncStatus = "synced",
  selectedSpanId,
  canRevert = false,
  onRevert,
  sidebarOpen,
  onToggleSidebar,
  drawerOpen,
  onToggleDrawer,
  headerActions,
  externalUpdateBanner,
  onDirtyChange,
  onSelectSpan,
  onSaveRawText,
  onToggleHumanLock,
  onAddKeepSpan,
  onRemoveKeepSpan,
  onFocusInChat,
  renderAfterSpan,
  footerSlot,
}) => {
  const [viewMode, setViewMode] = useState<"paper" | "source">("paper");
  const [draftRaw, setDraftRaw] = useState(rawText);

  const [editingSpanId, setEditingSpanId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [insertAfterSpanId, setInsertAfterSpanId] = useState<string | null>(null);
  const [insertDraft, setInsertDraft] = useState("");

  const [keepSpanId, setKeepSpanId] = useState<string | null>(null);
  const [keepPhrase, setKeepPhrase] = useState("");

  const prevRawRef = useRef(rawText);
  const prevDocKeyRef = useRef(docKey);
  const latestRawRef = useRef(rawText);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const inlineEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const insertEditorRef = useRef<HTMLTextAreaElement | null>(null);

  const clearAutoSaveTimer = useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const docChanged = prevDocKeyRef.current !== docKey;
    const wasClean = draftRaw === prevRawRef.current;
    if (docChanged) {
      clearAutoSaveTimer();
      setEditingSpanId(null);
      setEditingText("");
      setInsertAfterSpanId(null);
      setInsertDraft("");
      setKeepSpanId(null);
      setDraftRaw(rawText);
      latestRawRef.current = rawText;
    } else if (wasClean) {
      setDraftRaw(rawText);
      latestRawRef.current = rawText;
    }
    prevRawRef.current = rawText;
    prevDocKeyRef.current = docKey;
  }, [rawText, docKey, draftRaw, clearAutoSaveTimer]);

  useEffect(() => {
    if (pendingFocusIndexRef.current === null) return;
    const targetIdx = pendingFocusIndexRef.current;
    const target = spans[targetIdx];
    if (target && !target.lockedByHuman) {
      pendingFocusIndexRef.current = null;
      setEditingSpanId(target.spanId);
      setEditingText(target.text);
      onSelectSpan?.(target.spanId);
    }
  }, [spans, onSelectSpan]);

  useEffect(() => {
    if (editingSpanId && inlineEditorRef.current) {
      autoResizeTextarea(inlineEditorRef.current);
      inlineEditorRef.current.focus();
    }
  }, [editingSpanId]);

  useEffect(() => {
    if (insertAfterSpanId && insertEditorRef.current) {
      autoResizeTextarea(insertEditorRef.current);
      insertEditorRef.current.focus();
    }
  }, [insertAfterSpanId]);

  useEffect(() => () => clearAutoSaveTimer(), [clearAutoSaveTimer]);

  const activeEditingSpan = editingSpanId
    ? spans.find((s) => s.spanId === editingSpanId) ?? null
    : null;
  const isInlineDirty =
    Boolean(activeEditingSpan && editingText !== activeEditingSpan.text) ||
    Boolean(insertAfterSpanId && insertDraft.trim().length > 0);
  const isSourceDirty = draftRaw !== rawText;
  const isAnyDirty = isSourceDirty || isInlineDirty;

  useEffect(() => {
    onDirtyChange?.(isAnyDirty);
  }, [isAnyDirty, onDirtyChange]);

  const commitRawText = useCallback(
    async (nextRaw: string) => {
      if (!onSaveRawText || nextRaw === latestRawRef.current) {
        return;
      }
      latestRawRef.current = nextRaw;
      setDraftRaw(nextRaw);
      await onSaveRawText(nextRaw);
    },
    [onSaveRawText],
  );

  const flushInlineEdit = useCallback(
    async (span: ManuscriptSpanItem, textValue: string) => {
      clearAutoSaveTimer();
      if (textValue === span.text) {
        return;
      }
      const nextRaw = spliceSpanInRawText(latestRawRef.current, span, textValue);
      await commitRawText(nextRaw);
    },
    [clearAutoSaveTimer, commitRawText],
  );

  const flushInsertDraft = useCallback(
    async (afterSpanId: string, textValue: string) => {
      clearAutoSaveTimer();
      const trimmed = textValue.trim();
      if (!trimmed) {
        return;
      }
      let nextRaw: string;
      if (afterSpanId === "__end__") {
        nextRaw = appendParagraphToRawText(latestRawRef.current, trimmed);
      } else {
        const anchorSpan = spans.find((s) => s.spanId === afterSpanId);
        if (anchorSpan) {
          nextRaw = spliceSpanInRawText(
            latestRawRef.current,
            anchorSpan,
            `${anchorSpan.text}\n\n${trimmed}`,
          );
        } else {
          nextRaw = appendParagraphToRawText(latestRawRef.current, trimmed);
        }
      }
      await commitRawText(nextRaw);
    },
    [clearAutoSaveTimer, commitRawText, spans],
  );

  const scheduleInlineAutoSave = useCallback(
    (span: ManuscriptSpanItem, nextValue: string) => {
      clearAutoSaveTimer();
      autoSaveTimerRef.current = setTimeout(() => {
        autoSaveTimerRef.current = null;
        void flushInlineEdit(span, nextValue);
      }, 900);
    },
    [clearAutoSaveTimer, flushInlineEdit],
  );

  const beginEditSpan = (span: ManuscriptSpanItem) => {
    if (span.lockedByHuman || !onSaveRawText) {
      onSelectSpan?.(span.spanId);
      return;
    }
    if (editingSpanId === span.spanId) {
      return;
    }
    if (activeEditingSpan && editingText !== activeEditingSpan.text) {
      void flushInlineEdit(activeEditingSpan, editingText);
    }
    if (insertAfterSpanId && insertDraft.trim().length > 0) {
      void flushInsertDraft(insertAfterSpanId, insertDraft);
    }
    setInsertAfterSpanId(null);
    setInsertDraft("");
    setEditingSpanId(span.spanId);
    setEditingText(span.text);
    onSelectSpan?.(span.spanId);
  };

  // Global Cmd/Ctrl+K jumps to Right AI Chat with selected paragraph attached
  useEffect(() => {
    if (typeof window === "undefined" || !onFocusInChat) {
      return;
    }
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") {
        return;
      }
      e.preventDefault();
      onFocusInChat(selectedSpanId ?? undefined);
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [selectedSpanId, onFocusInChat]);

  const handleSaveSource = async () => {
    if (!onSaveRawText || !isSourceDirty) {
      return;
    }
    await commitRawText(draftRaw);
  };

  const handleSourceKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void handleSaveSource();
    }
  };

  const metaSummary = [pov ? `${pov}` : "", timeExpr ?? ""].filter(Boolean).join(" · ");
  const syncText =
    syncStatus === "saving"
      ? "保存中…"
      : isAnyDirty || syncStatus === "dirty"
        ? "未保存"
        : "";

  const renderInsertDraftBox = (afterId: string) => (
    <div className="tb-span-row" data-editing="true">
      <div className="tb-span-gutter" />
      <div style={{ minWidth: 0 }}>
        <textarea
          ref={insertEditorRef}
          className="tb-span-editor"
          rows={1}
          value={insertDraft}
          placeholder="继续写…"
          onChange={(e) => {
            setInsertDraft(e.target.value);
            autoResizeTextarea(e.currentTarget);
          }}
          onBlur={() => {
            const val = insertDraft;
            setInsertAfterSpanId(null);
            setInsertDraft("");
            if (val.trim()) {
              void flushInsertDraft(afterId, val);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              const val = insertDraft;
              setInsertAfterSpanId(null);
              setInsertDraft("");
              if (val.trim()) {
                void flushInsertDraft(afterId, val);
              }
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setInsertAfterSpanId(null);
              setInsertDraft("");
              return;
            }
            if (e.key === "Backspace" && insertDraft === "") {
              e.preventDefault();
              setInsertAfterSpanId(null);
              if (afterId !== "__end__") {
                const anchor = spans.find((s) => s.spanId === afterId);
                if (anchor && !anchor.lockedByHuman) {
                  setEditingSpanId(anchor.spanId);
                  setEditingText(anchor.text);
                }
              }
              return;
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              const trimmed = insertDraft.trim();
              if (!trimmed) {
                setInsertAfterSpanId(null);
                setInsertDraft("");
                return;
              }
              const nextIdx =
                afterId === "__end__"
                  ? spans.length
                  : (spans.find((s) => s.spanId === afterId)?.index ?? spans.length - 1) + 1;
              setInsertDraft("");
              void flushInsertDraft(afterId, trimmed).then(() => {
                setInsertAfterSpanId(spans[nextIdx]?.spanId ?? "__end__");
              });
            }
          }}
        />
      </div>
    </div>
  );

  return (
    <div className="tb-article-shell">
      {/* Ultra-quiet floating corner bar */}
      <div className="tb-article-topbar">
        <div className="tb-manuscript-metrics">
          {onToggleSidebar ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={sidebarOpen ? "收起目录" : "展开目录"}
              title={sidebarOpen ? "收起目录" : "展开目录"}
              icon={<PanelLeft size={15} />}
              onClick={onToggleSidebar}
            />
          ) : null}
          <span>{wordCount} 字</span>
          {syncText ? (
            <span style={{ color: "var(--tb-warning)" }}>· {syncText}</span>
          ) : null}
        </div>

        <div className="tb-manuscript-metrics">
          {canRevert && onRevert ? (
            <Button variant="ghost" size="sm" icon={<RotateCcw size={13} />} onClick={onRevert}>
              撤回
            </Button>
          ) : null}
          {headerActions}
          <Button
            variant="ghost"
            size="sm"
            title={viewMode === "paper" ? "Markdown 原文" : "返回正文"}
            icon={viewMode === "paper" ? <Code2 size={14} /> : <FileText size={14} />}
            onClick={() => setViewMode((m) => (m === "paper" ? "source" : "paper"))}
          >
            {viewMode === "source" ? "正文" : ""}
          </Button>
          {onToggleDrawer ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={drawerOpen ? "收起 AI 对话" : "展开 AI 对话"}
              title={drawerOpen ? "收起 AI 对话" : "展开 AI 对话"}
              icon={<PanelRight size={15} />}
              onClick={onToggleDrawer}
            />
          ) : null}
        </div>
      </div>

      {externalUpdateBanner ? (
        <div className="tb-article-banner">{externalUpdateBanner}</div>
      ) : null}

      {viewMode === "paper" ? (
        <article className="tb-article-paper" aria-label="文章正文">
          <header className="tb-manuscript-head">
            <h1 className="tb-manuscript-title">{title}</h1>
            {metaSummary ? <div className="tb-manuscript-meta-line">{metaSummary}</div> : null}
          </header>

          <div className="tb-span-list">
            {spans.map((span) => {
              const selected = selectedSpanId === span.spanId;
              const isEditingThis = editingSpanId === span.spanId;
              const isMarkingKeepThis = keepSpanId === span.spanId;

              return (
                <React.Fragment key={span.spanId}>
                  <div
                    className="tb-span-row"
                    data-span-id={span.spanId}
                    data-selected={selected || isMarkingKeepThis ? "true" : "false"}
                    data-editing={isEditingThis ? "true" : "false"}
                    data-private={span.isPrivate ? "true" : "false"}
                    onClick={() => {
                      if (!isEditingThis) {
                        beginEditSpan(span);
                      }
                    }}
                  >
                    <div className="tb-span-gutter">
                      {span.isPrivate ? (
                        <span title="私密段落" style={{ color: "var(--tb-gold)" }}>
                          <EyeOff size={12} />
                        </span>
                      ) : null}
                      {span.lockedByHuman ? (
                        <span title="已锁定" style={{ color: "var(--tb-accent)" }}>
                          <Lock size={12} />
                        </span>
                      ) : null}
                    </div>

                    <div style={{ minWidth: 0, position: "relative" }}>
                      <div
                        className="tb-span-floating-tools"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {onFocusInChat && !span.isPrivate ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            title="引用此段到右侧 AI 对话 (⌘K)"
                            icon={<MessageSquareQuote size={12} />}
                            onClick={() => onFocusInChat(span.spanId)}
                          >
                            引用
                          </Button>
                        ) : null}

                        {onAddKeepSpan ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            title="标记原样保留句"
                            icon={<Award size={12} />}
                            onClick={() => {
                              if (isMarkingKeepThis) {
                                setKeepSpanId(null);
                              } else {
                                setKeepSpanId(span.spanId);
                                setKeepPhrase(suggestKeepPhrase(span.text));
                              }
                            }}
                          />
                        ) : null}

                        {onToggleHumanLock ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            title={span.lockedByHuman ? "解除锁定" : "锁定此段"}
                            icon={span.lockedByHuman ? <Unlock size={12} /> : <LockOpen size={12} />}
                            onClick={() => {
                              if (isEditingThis) {
                                setEditingSpanId(null);
                              }
                              onToggleHumanLock(span.spanId, !span.lockedByHuman);
                            }}
                          />
                        ) : null}
                      </div>

                      {isEditingThis ? (
                        <textarea
                          ref={inlineEditorRef}
                          className="tb-span-editor"
                          rows={1}
                          value={editingText}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditingText(val);
                            autoResizeTextarea(e.currentTarget);
                            scheduleInlineAutoSave(span, val);
                          }}
                          onBlur={() => {
                            const val = editingText;
                            setEditingSpanId(null);
                            void flushInlineEdit(span, val);
                          }}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing) return;
                            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                              e.preventDefault();
                              void flushInlineEdit(span, editingText);
                              return;
                            }
                            if (e.key === "Escape") {
                              e.preventDefault();
                              const val = editingText;
                              setEditingSpanId(null);
                              void flushInlineEdit(span, val);
                              return;
                            }
                            if (e.key === "Backspace" && editingText === "") {
                              e.preventDefault();
                              const prevIdx = Math.max(0, span.index - 1);
                              pendingFocusIndexRef.current = spans.length > 1 ? prevIdx : null;
                              setEditingSpanId(null);
                              void flushInlineEdit(span, "");
                              return;
                            }
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              const caret = e.currentTarget.selectionStart ?? editingText.length;
                              const before = editingText.slice(0, caret);
                              const after = editingText.slice(caret);
                              if (before.trim().length > 0 && after.trim().length > 0) {
                                const merged = `${before.trimEnd()}\n\n${after.trimStart()}`;
                                pendingFocusIndexRef.current = span.index + 1;
                                setEditingSpanId(null);
                                void flushInlineEdit(span, merged);
                              } else {
                                setEditingSpanId(null);
                                void flushInlineEdit(span, before.trimEnd() || editingText).then(
                                  () => {
                                    setInsertAfterSpanId(span.spanId);
                                    setInsertDraft("");
                                  },
                                );
                              }
                            }
                          }}
                        />
                      ) : (
                        <p className="tb-span-prose">
                          {highlightKeepSpans(span.text, span.keepSpans)}
                        </p>
                      )}

                      {span.keepSpans.length > 0 ? (
                        <div className="tb-span-seals-hover" onClick={(e) => e.stopPropagation()}>
                          {span.keepSpans.map((phrase) => (
                            <span key={phrase} className="tb-seal-gold">
                              <span className="tb-seal-mark">留</span>
                              <span>{phrase}</span>
                              {onRemoveKeepSpan ? (
                                <button
                                  type="button"
                                  aria-label={`移除保留句 ${phrase}`}
                                  onClick={() => onRemoveKeepSpan(span.spanId, phrase)}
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
                      ) : null}

                      {isMarkingKeepThis && onAddKeepSpan ? (
                        <div
                          className="tb-inline-composer"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div style={{ display: "flex", gap: 8 }}>
                            <input
                              className="tb-input"
                              autoFocus
                              value={keepPhrase}
                              onChange={(e) => setKeepPhrase(e.target.value)}
                              placeholder="输入需原样保留的字句…"
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && keepPhrase.trim()) {
                                  onAddKeepSpan(span.spanId, keepPhrase.trim());
                                  setKeepSpanId(null);
                                  setKeepPhrase("");
                                }
                              }}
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
                              保留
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
                    </div>
                  </div>

                  {insertAfterSpanId === span.spanId ? renderInsertDraftBox(span.spanId) : null}
                  {renderAfterSpan ? renderAfterSpan(span.spanId) : null}
                </React.Fragment>
              );
            })}

            {insertAfterSpanId === "__end__" ? (
              renderInsertDraftBox("__end__")
            ) : onSaveRawText ? (
              <div
                className="tb-paper-append-zone"
                role="button"
                tabIndex={0}
                onClick={() => {
                  setEditingSpanId(null);
                  setInsertAfterSpanId("__end__");
                  setInsertDraft("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setEditingSpanId(null);
                    setInsertAfterSpanId("__end__");
                    setInsertDraft("");
                  }
                }}
              >
                {spans.length === 0 ? "开始写作…" : "继续写下一段…"}
              </div>
            ) : null}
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
        </article>
      ) : (
        <article className="tb-article-paper" aria-label="Markdown 原文编辑器">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 14,
              maxWidth: "var(--tb-measure)",
              marginLeft: "auto",
              marginRight: "auto",
            }}
          >
            <strong style={{ fontSize: 14 }}>Markdown 原文</strong>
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
                保存
              </Button>
            </div>
          </div>

          <div style={{ maxWidth: "var(--tb-measure)", margin: "0 auto" }}>
            <textarea
              className="tb-source-editor"
              value={draftRaw}
              onChange={(e) => setDraftRaw(e.target.value)}
              onKeyDown={handleSourceKeyDown}
              spellCheck={false}
            />
          </div>
        </article>
      )}
    </div>
  );
};
