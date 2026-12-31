import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Eye,
  FilePlus2,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Stethoscope,
} from "lucide-react";
import type { TypibookClient } from "@typibook/client-sdk";
import type {
  AgentStreamEvent,
  BlindReaderGuess,
  Diagnostic,
  DocumentMeta,
  ParsedDocument,
  PrivacyPolicy,
  Proposal,
  RunCheckpointResponse,
  WorkspaceWatchEvent,
} from "@typibook/contracts";
import {
  Badge,
  Button,
  Card,
  ClauseDiffViewer,
  DiagnosticCard,
  EmptyState,
  ManuscriptSurface,
  Modal,
  Select,
  StatusPill,
} from "@typibook/ui-kit";

export interface RuntimeChoice {
  runtimeOverride: "acp" | "mock";
  provider?: string;
  model?: string;
}

export interface ManuscriptSceneProps {
  client: TypibookClient;
  workspaceId: string;
  documents: DocumentMeta[];
  canRevertDocIds?: string[];
  lastWatchEvent?: WorkspaceWatchEvent | null;
  runtimeChoice: RuntimeChoice;
  enableBlindReader: boolean;
  onNotify: (tone: "info" | "success" | "error", message: string) => void;
  onWorkspaceMutated: () => Promise<void>;
  onJumpToTrace?: (traceId: string) => void;
}

export const ManuscriptScene: React.FC<ManuscriptSceneProps> = ({
  client,
  workspaceId,
  documents,
  canRevertDocIds,
  lastWatchEvent,
  runtimeChoice,
  enableBlindReader,
  onNotify,
  onWorkspaceMutated,
  onJumpToTrace,
}) => {
  const [activeDocId, setActiveDocId] = useState<string>("");
  const [doc, setDoc] = useState<ParsedDocument | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [syncStatus, setSyncStatus] = useState<
    "synced" | "dirty" | "saving" | "external_synced"
  >("synced");
  const [isEditorDirty, setIsEditorDirty] = useState(false);
  const [pendingExternalEvent, setPendingExternalEvent] =
    useState<WorkspaceWatchEvent | null>(null);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);

  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [diagFilter, setDiagFilter] = useState<"active" | "all">("active");
  const [canRevert, setCanRevert] = useState(false);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [busyDiagId, setBusyDiagId] = useState<string | null>(null);

  // Writer streaming state
  const [isWriting, setIsWriting] = useState(false);
  const [streamEvents, setStreamEvents] = useState<AgentStreamEvent[]>([]);

  // Checkpoint & Blind Reader states
  const [runningCheckpoint, setRunningCheckpoint] = useState(false);
  const [lastCheckpoint, setLastCheckpoint] = useState<RunCheckpointResponse | null>(null);
  const [runningBlindReader, setRunningBlindReader] = useState(false);
  const [blindQuestion, setBlindQuestion] = useState("");
  const [lastBlindGuess, setLastBlindGuess] = useState<{
    guess: BlindReaderGuess;
    traceId: string;
  } | null>(null);

  // Create Document Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newPov, setNewPov] = useState("");
  const [newTimeExpr, setNewTimeExpr] = useState("");
  const [newPrivacy, setNewPrivacy] = useState<PrivacyPolicy>("pseudonymize");
  const [newBody, setNewBody] = useState("");
  const [creatingDoc, setCreatingDoc] = useState(false);

  const sortedDocs = useMemo(
    () => [...documents].sort((a, b) => a.tick - b.tick),
    [documents],
  );

  // Select first doc when workspace changes or active doc disappears
  useEffect(() => {
    if (sortedDocs.length === 0) {
      setActiveDocId("");
      setDoc(null);
      return;
    }
    if (!activeDocId || !sortedDocs.some((d) => d.docId === activeDocId)) {
      setActiveDocId(sortedDocs[0].docId);
    }
  }, [workspaceId, sortedDocs, activeDocId]);

  const loadDocumentAndSidecars = useCallback(
    async (docId: string, markExternal = false) => {
      if (!workspaceId || !docId) {
        return;
      }
      setLoadingDoc(true);
      try {
        const [fetchedDoc, fetchedProposals, fetchedDiags] = await Promise.all([
          client.getDocument(workspaceId, docId),
          client.listProposals(workspaceId),
          client.listDiagnostics(workspaceId, docId),
        ]);
        setDoc(fetchedDoc);
        setProposals(fetchedProposals);
        setDiagnostics(fetchedDiags);
        setSyncStatus(markExternal ? "external_synced" : "synced");
      } catch (err) {
        onNotify(
          "error",
          `加载文稿失败：${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        setLoadingDoc(false);
      }
    },
    [client, workspaceId, onNotify],
  );

  useEffect(() => {
    if (activeDocId) {
      setLastCheckpoint(null);
      setLastBlindGuess(null);
      setStreamEvents([]);
      setPendingExternalEvent(null);
      void loadDocumentAndSidecars(activeDocId);
    }
  }, [activeDocId, loadDocumentAndSidecars]);

  useEffect(() => {
    setCanRevert(Boolean(activeDocId && canRevertDocIds?.includes(activeDocId)));
  }, [activeDocId, canRevertDocIds]);

  // React to live external file-watcher events without clobbering unsaved editor edits
  useEffect(() => {
    if (!lastWatchEvent || lastWatchEvent.workspaceId !== workspaceId) {
      return;
    }
    if (!activeDocId) {
      return;
    }
    if (
      lastWatchEvent.type === "document_updated" &&
      lastWatchEvent.docId === activeDocId
    ) {
      if (isEditorDirty) {
        setPendingExternalEvent(lastWatchEvent);
        onNotify(
          "info",
          "检测到外部编辑器已修改当前稿件，已保护未保存草稿；可点击稿纸顶部按钮加载外部最新版。",
        );
        return;
      }
      void loadDocumentAndSidecars(activeDocId, true);
      const rs = lastWatchEvent.reconcileSummary;
      onNotify(
        "info",
        rs
          ? `已热同步外部修改（锚点对账：精确 ${rs.exact} · 位移 ${rs.relocated} · 断开 ${rs.disconnected}）。`
          : "已热同步外部编辑器修改。",
      );
    } else if (lastWatchEvent.type === "canon_updated") {
      void loadDocumentAndSidecars(activeDocId, true);
    }
  }, [lastWatchEvent, workspaceId, activeDocId, isEditorDirty, loadDocumentAndSidecars, onNotify]);

  const docPendingProposals = useMemo(
    () =>
      proposals.filter(
        (p) =>
          p.status === "pending" &&
          p.kind !== "fact_conflict" &&
          (p.docId === activeDocId || p.kind === "outline_adjustment"),
      ),
    [proposals, activeDocId],
  );

  const visibleDiagnostics = useMemo(() => {
    const list =
      diagFilter === "active"
        ? diagnostics.filter((d) => d.status === "active")
        : diagnostics;
    const rank = { error: 0, warning: 1, hint: 2 };
    return [...list].sort((a, b) => rank[a.severity] - rank[b.severity]);
  }, [diagnostics, diagFilter]);

  const diagCountBySpan = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of diagnostics) {
      if (d.status === "active") {
        map.set(d.spanId, (map.get(d.spanId) ?? 0) + 1);
      }
    }
    return map;
  }, [diagnostics]);

  const handleSaveRawText = async (nextRawText: string) => {
    if (!activeDocId) {
      return;
    }
    setSyncStatus("saving");
    try {
      const updated = await client.saveDocument(workspaceId, activeDocId, {
        rawText: nextRawText,
      });
      setDoc(updated);
      setSyncStatus("synced");
      onNotify("success", "纯文本稿件已保存并完成段落锚点对齐。");
      await onWorkspaceMutated();
    } catch (err) {
      setSyncStatus("dirty");
      onNotify("error", `保存失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleToggleLock = async (spanId: string, nextLocked: boolean) => {
    if (!activeDocId) {
      return;
    }
    try {
      const updated = await client.toggleSpanMeta(workspaceId, activeDocId, {
        spanId,
        lockedByHuman: nextLocked,
      });
      setDoc(updated);
      onNotify("info", nextLocked ? "已锁定该段，禁止 AI 改写。" : "已解除该段锁定。");
    } catch (err) {
      onNotify("error", `更新锁状态失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAddKeepSpan = async (spanId: string, phrase: string) => {
    if (!activeDocId) {
      return;
    }
    try {
      const updated = await client.toggleSpanMeta(workspaceId, activeDocId, {
        spanId,
        addKeepSpan: phrase,
      });
      setDoc(updated);
      onNotify("success", `已加盖「留」金句印章：${phrase}`);
    } catch (err) {
      onNotify("error", `标记金句失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRemoveKeepSpan = async (spanId: string, phrase: string) => {
    if (!activeDocId) {
      return;
    }
    try {
      const updated = await client.toggleSpanMeta(workspaceId, activeDocId, {
        spanId,
        removeKeepSpan: phrase,
      });
      setDoc(updated);
      onNotify("info", `已取消金句标记：${phrase}`);
    } catch (err) {
      onNotify("error", `取消金句失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runWriterStream = async (
    mode: "replace" | "insert_after",
    instruction: string,
    targetSpanId?: string,
  ) => {
    if (!activeDocId) {
      return;
    }
    setIsWriting(true);
    setStreamEvents([
      {
        type: "status",
        message: "正在编译上下文简报并建立受控 ACP 会话…",
        timestamp: Date.now(),
      },
    ]);

    try {
      const result = await client.streamWriterTask(
        workspaceId,
        {
          docId: activeDocId,
          instruction,
          targetSpanId,
          mode,
          provider: runtimeChoice.provider,
          model: runtimeChoice.model,
          runtimeOverride: runtimeChoice.runtimeOverride,
        },
        (event) => {
          setStreamEvents((prev) => [...prev, event]);
          if (event.type === "proposal_ready") {
            setProposals((prev) => {
              const filtered = prev.filter((p) => p.id !== event.proposal.id);
              return [event.proposal, ...filtered];
            });
          }
        },
      );

      const refreshedProposals = await client.listProposals(workspaceId);
      setProposals(refreshedProposals);
      await onWorkspaceMutated();

      const streamErr = result.events.find(
        (e): e is Extract<AgentStreamEvent, { type: "error" }> => e.type === "error",
      );
      if (result.proposals.length > 0) {
        onNotify(
          "success",
          `已生成 ${result.proposals.length} 份受检提案，请审阅分句对比。`,
        );
      } else if (streamErr) {
        onNotify("error", `执笔代理返回错误：${streamErr.message}`);
      } else {
        onNotify("info", "执笔会话已结束，请检查右侧或追踪视图。");
      }
    } catch (err) {
      onNotify("error", `执笔任务失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsWriting(false);
    }
  };

  const handleAcceptProposal = async (
    proposalId: string,
    selectedHunkIds?: string[],
  ) => {
    setBusyProposalId(proposalId);
    try {
      const res = await client.acceptProposal(workspaceId, proposalId, {
        selectedHunkIds,
      });
      if (res.document && res.document.meta.docId === activeDocId) {
        setDoc(res.document);
      } else if (activeDocId) {
        const refreshed = await client.getDocument(workspaceId, activeDocId);
        setDoc(refreshed);
      }
      setCanRevert(res.canRevert);
      const nextProposals = await client.listProposals(workspaceId);
      setProposals(nextProposals);
      await onWorkspaceMutated();
      onNotify("success", "已采纳提案并落盘至本地稿件，可随时单步撤回。");
    } catch (err) {
      onNotify("error", `采纳提案失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleRejectProposal = async (proposalId: string) => {
    setBusyProposalId(proposalId);
    try {
      await client.rejectProposal(workspaceId, proposalId);
      setProposals((prev) =>
        prev.map((p) => (p.id === proposalId ? { ...p, status: "rejected" } : p)),
      );
      await onWorkspaceMutated();
      onNotify("info", "已驳回该提案。");
    } catch (err) {
      onNotify("error", `驳回失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleRevertDocument = async () => {
    if (!activeDocId) {
      return;
    }
    try {
      const reverted = await client.revertDocument(workspaceId, activeDocId);
      setDoc(reverted);
      setCanRevert(false);
      const nextProposals = await client.listProposals(workspaceId);
      setProposals(nextProposals);
      await onWorkspaceMutated();
      onNotify("success", "已撤回上一轮采纳的修改，恢复至前一稿件快照。");
    } catch (err) {
      onNotify("error", `撤回失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRunCheckpoint = async () => {
    if (!activeDocId) {
      return;
    }
    setRunningCheckpoint(true);
    try {
      const res = await client.runCheckpoint(workspaceId, {
        docId: activeDocId,
        runtimeOverride: runtimeChoice.runtimeOverride,
        model: runtimeChoice.model,
      });
      setLastCheckpoint(res);
      const refreshedDiags = await client.listDiagnostics(workspaceId, activeDocId);
      setDiagnostics(refreshedDiags);
      await onWorkspaceMutated();
      onNotify(
        "success",
        `章节结算体检完成：入账 ${res.acceptedFacts.length} 条事实，发现 ${res.diagnostics.length} 条诊断，拦截 ${res.discardedHallucinations} 条幻觉引用。`,
      );
    } catch (err) {
      onNotify("error", `章节结算体检失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunningCheckpoint(false);
    }
  };

  const handleRunBlindReader = async () => {
    if (!activeDocId) {
      return;
    }
    setRunningBlindReader(true);
    try {
      const res = await client.runBlindReader(workspaceId, {
        docId: activeDocId,
        question: blindQuestion.trim() || undefined,
        runtimeOverride: runtimeChoice.runtimeOverride,
        model: runtimeChoice.model,
      });
      setLastBlindGuess({ guess: res.guess, traceId: res.traceId });
      const refreshedDiags = await client.listDiagnostics(workspaceId, activeDocId);
      setDiagnostics(refreshedDiags);
      await onWorkspaceMutated();
      onNotify(
        res.guess.leakedEarly ? "error" : "success",
        res.guess.leakedEarly
          ? "净室盲读告警：零设定盲读代理提前猜中了悬念！"
          : "净室盲读通过：当前文本未提前泄露核心悬念。",
      );
    } catch (err) {
      onNotify("error", `净室盲读测试失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunningBlindReader(false);
    }
  };

  const handleIgnoreDiagnostic = async (diagId: string, rationale: string) => {
    setBusyDiagId(diagId);
    try {
      await client.ignoreDiagnostic(workspaceId, diagId, { rationale });
      setDiagnostics((prev) =>
        prev.map((d) =>
          d.id === diagId ? { ...d, status: "intentional_ignored" } : d,
        ),
      );
      await onWorkspaceMutated();
      onNotify("info", "已记录为「作者有意为之」，写入决策账本。");
    } catch (err) {
      onNotify("error", `忽略诊断失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyDiagId(null);
    }
  };

  const handleCreateDocument = async () => {
    if (!newTitle.trim()) {
      return;
    }
    setCreatingDoc(true);
    try {
      const created = await client.createDocument(workspaceId, {
        title: newTitle.trim(),
        pov: newPov.trim() || undefined,
        timeExpr: newTimeExpr.trim() || undefined,
        privacy: newPrivacy,
        initialBody: newBody.trim() || undefined,
      });
      setCreateOpen(false);
      setNewTitle("");
      setNewPov("");
      setNewTimeExpr("");
      setNewBody("");
      await onWorkspaceMutated();
      setActiveDocId(created.meta.docId);
      setDoc(created);
      onNotify("success", `已新建篇章「${created.meta.title}」。`);
    } catch (err) {
      onNotify("error", `新建篇章失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreatingDoc(false);
    }
  };

  // Partition proposals: inline under targeted replace span vs trailing footer
  const proposalsByReplaceSpan = useMemo(() => {
    const map = new Map<string, Proposal[]>();
    for (const p of docPendingProposals) {
      const firstHunk = p.hunks[0];
      if (p.kind === "prose_patch" && firstHunk && firstHunk.mode === "replace") {
        const list = map.get(firstHunk.spanId) ?? [];
        list.push(p);
        map.set(firstHunk.spanId, list);
      }
    }
    return map;
  }, [docPendingProposals]);

  const footerProposals = useMemo(() => {
    const inlineIds = new Set<string>();
    for (const list of proposalsByReplaceSpan.values()) {
      for (const p of list) {
        inlineIds.add(p.id);
      }
    }
    return docPendingProposals.filter((p) => !inlineIds.has(p.id));
  }, [docPendingProposals, proposalsByReplaceSpan]);

  const latestStatus = [...streamEvents]
    .reverse()
    .find((e) => e.type === "status" || e.type === "done" || e.type === "error");
  const thoughtText = streamEvents
    .filter((e): e is Extract<AgentStreamEvent, { type: "thought" }> => e.type === "thought")
    .map((e) => e.text)
    .join("");
  const mcpCalls = streamEvents.filter(
    (e): e is Extract<AgentStreamEvent, { type: "mcp_call" }> => e.type === "mcp_call",
  );
  const securityBlocks = streamEvents.filter(
    (e): e is Extract<AgentStreamEvent, { type: "security_block" }> =>
      e.type === "security_block",
  );
  const lastTraceEvent = [...streamEvents]
    .reverse()
    .find((e): e is Extract<AgentStreamEvent, { type: "done" }> => e.type === "done");

  return (
    <div className="studio-workbench">
      {/* Left Sidebar: Document / Chapter Tree */}
      <aside className="studio-sidebar" aria-label="篇章目录">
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
              fontSize: 13,
              fontWeight: 600,
              color: "var(--tb-ink-primary)",
            }}
          >
            <BookOpen size={15} style={{ color: "var(--tb-accent)" }} />
            篇章目录 ({sortedDocs.length})
          </span>
          <Button
            variant="secondary"
            size="sm"
            icon={<FilePlus2 size={13} />}
            onClick={() => setCreateOpen(true)}
          >
            新建篇章
          </Button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {sortedDocs.map((item) => {
            const active = item.docId === activeDocId;
            return (
              <button
                key={item.docId}
                type="button"
                className="studio-doc-item"
                data-active={active ? "true" : "false"}
                onClick={() => setActiveDocId(item.docId)}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    width: "100%",
                  }}
                >
                  <span
                    style={{
                      fontFamily: "var(--tb-font-serif)",
                      fontSize: 14,
                      fontWeight: active ? 700 : 500,
                      color: "var(--tb-ink-primary)",
                    }}
                  >
                    {item.title}
                  </span>
                  <span
                    style={{
                      fontFamily: "var(--tb-font-mono)",
                      fontSize: 11,
                      color: "var(--tb-ink-muted)",
                    }}
                  >
                    T{item.tick}
                  </span>
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    fontSize: 11.5,
                    color: "var(--tb-ink-muted)",
                  }}
                >
                  <span>{item.wordCount} 字</span>
                  {item.frontmatter.pov ? (
                    <Badge tone="neutral" size="sm">
                      {item.frontmatter.pov}
                    </Badge>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Center Column: Manuscript Surface + Streaming ACP Pill + Inline Diffs */}
      <main className="studio-main-canvas">
        {/* Live ACP Streaming Progress Box */}
        {isWriting || streamEvents.length > 0 ? (
          <div className="studio-stream-box">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <StatusPill
                tone={
                  isWriting
                    ? "accent"
                    : latestStatus?.type === "error"
                      ? "danger"
                      : "success"
                }
                pulse={isWriting}
                label={
                  isWriting
                    ? "ACP 执笔代理运行中"
                    : latestStatus?.type === "error"
                      ? "执笔任务异常"
                      : "本轮执笔已完成"
                }
                detail={
                  latestStatus?.type === "status"
                    ? latestStatus.message
                    : latestStatus?.type === "error"
                      ? latestStatus.message
                      : undefined
                }
              />

              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {lastTraceEvent && onJumpToTrace ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onJumpToTrace(lastTraceEvent.traceId)}
                  >
                    透视 Trace
                  </Button>
                ) : null}
                {!isWriting ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setStreamEvents([])}
                  >
                    收起
                  </Button>
                ) : null}
              </div>
            </div>

            {mcpCalls.length > 0 ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {mcpCalls.map((call, idx) => (
                  <Badge
                    key={`${call.tool}-${idx}`}
                    tone={
                      call.status === "failed"
                        ? "danger"
                        : call.status === "completed"
                          ? "success"
                          : "gold"
                    }
                    size="sm"
                  >
                    MCP · {call.tool} ({call.status})
                    {call.preview ? ` · ${call.preview.slice(0, 32)}` : ""}
                  </Badge>
                ))}
              </div>
            ) : null}

            {securityBlocks.length > 0 ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {securityBlocks.map((blk, idx) => (
                  <Badge key={idx} tone="danger" size="sm" icon={<ShieldAlert size={11} />}>
                    已拦截越权：{blk.tool}（{blk.reason}）
                  </Badge>
                ))}
              </div>
            ) : null}

            {thoughtText ? (
              <div
                style={{
                  fontSize: 12,
                  color: "var(--tb-ink-muted)",
                  background: "var(--tb-bg-subtle)",
                  padding: "6px 10px",
                  borderRadius: "var(--tb-radius-sm)",
                  maxHeight: 84,
                  overflowY: "auto",
                  fontFamily: "var(--tb-font-mono)",
                }}
              >
                {thoughtText}
              </div>
            ) : null}
          </div>
        ) : null}

        {loadingDoc && !doc ? (
          <EmptyState
            icon={<Loader2 size={18} className="tb-spin" />}
            title="正在读取本地稿件与段落锚点…"
          />
        ) : doc ? (
          <ManuscriptSurface
            docKey={doc.meta.docId}
            title={doc.meta.title}
            tick={doc.meta.tick}
            pov={doc.meta.frontmatter.pov}
            timeExpr={doc.meta.frontmatter.time_expr}
            privacy={doc.meta.frontmatter.privacy}
            rawText={doc.rawText}
            wordCount={doc.meta.wordCount}
            syncStatus={syncStatus}
            selectedSpanId={selectedSpanId}
            isWriting={isWriting}
            onDirtyChange={setIsEditorDirty}
            externalUpdateBanner={
              pendingExternalEvent ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "10px 14px",
                    borderRadius: "var(--tb-radius-md)",
                    border: "1px solid var(--tb-warning)",
                    background: "var(--tb-warning-soft)",
                    color: "var(--tb-warning)",
                    fontSize: 12.5,
                  }}
                >
                  <span>
                    外部编辑器已更新该稿件（当前源码区有未保存修改，已自动保护未覆盖）。
                  </span>
                  <div style={{ display: "inline-flex", gap: 6 }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setPendingExternalEvent(null);
                        setIsEditorDirty(false);
                        void loadDocumentAndSidecars(doc.meta.docId, true);
                      }}
                    >
                      加载外部最新稿
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setPendingExternalEvent(null)}
                    >
                      忽略
                    </Button>
                  </div>
                </div>
              ) : null
            }
            spans={doc.spans.map((s) => ({
              spanId: s.spanId,
              index: s.index,
              text: s.text,
              isPrivate: s.isPrivate,
              lockedByHuman: s.lockedByHuman,
              keepSpans: s.keepSpans,
              diagnosticCount: diagCountBySpan.get(s.spanId) ?? 0,
              hasPendingProposal: proposalsByReplaceSpan.has(s.spanId),
            }))}
            headerActions={
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RotateCcw size={12} />}
                  title="撤回上一轮采纳的提案写入"
                  onClick={() => void handleRevertDocument()}
                >
                  撤回上一轮采纳{canRevert ? " ●" : ""}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<RefreshCw size={12} />}
                  title="从本地磁盘重新同步稿件"
                  onClick={() => void loadDocumentAndSidecars(doc.meta.docId, true)}
                >
                  同步
                </Button>
              </div>
            }
            onSelectSpan={setSelectedSpanId}
            onSaveRawText={handleSaveRawText}
            onToggleHumanLock={(spanId, nextLocked) =>
              void handleToggleLock(spanId, nextLocked)
            }
            onAddKeepSpan={(spanId, phrase) => void handleAddKeepSpan(spanId, phrase)}
            onRemoveKeepSpan={(spanId, phrase) =>
              void handleRemoveKeepSpan(spanId, phrase)
            }
            onPolishSpan={(spanId, instruction) =>
              void runWriterStream("replace", instruction, spanId)
            }
            onContinueWriting={(afterSpanId, instruction) =>
              void runWriterStream("insert_after", instruction, afterSpanId)
            }
            renderAfterSpan={(spanId) => {
              const spanProposals = proposalsByReplaceSpan.get(spanId);
              if (!spanProposals || spanProposals.length === 0) {
                return null;
              }
              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, margin: "4px 0 8px" }}>
                  {spanProposals.map((proposal) => (
                    <ClauseDiffViewer
                      key={proposal.id}
                      proposalId={proposal.id}
                      title={proposal.title}
                      kind={proposal.kind}
                      status={proposal.status}
                      macroAlignmentNote={proposal.macroAlignmentNote}
                      outlineSuggestion={proposal.outlineSuggestion}
                      hunks={proposal.hunks}
                      hardGateReport={proposal.hardGateReport}
                      modelLabel={proposal.modelId}
                      agentLabel={proposal.agentId}
                      busy={busyProposalId === proposal.id}
                      onAccept={(ids) => void handleAcceptProposal(proposal.id, ids)}
                      onAcceptAll={() => void handleAcceptProposal(proposal.id)}
                      onReject={() => void handleRejectProposal(proposal.id)}
                    />
                  ))}
                </div>
              );
            }}
            footerSlot={
              footerProposals.length > 0 ? (
                <>
                  {footerProposals.map((proposal) => (
                    <ClauseDiffViewer
                      key={proposal.id}
                      proposalId={proposal.id}
                      title={proposal.title}
                      kind={proposal.kind}
                      status={proposal.status}
                      macroAlignmentNote={proposal.macroAlignmentNote}
                      outlineSuggestion={proposal.outlineSuggestion}
                      hunks={proposal.hunks}
                      hardGateReport={proposal.hardGateReport}
                      modelLabel={proposal.modelId}
                      agentLabel={proposal.agentId}
                      busy={busyProposalId === proposal.id}
                      onAccept={(ids) => void handleAcceptProposal(proposal.id, ids)}
                      onAcceptAll={() => void handleAcceptProposal(proposal.id)}
                      onReject={() => void handleRejectProposal(proposal.id)}
                    />
                  ))}
                </>
              ) : null
            }
          />
        ) : (
          <EmptyState
            icon={<BookOpen size={20} />}
            title="当前工作区尚无篇章"
            description="点击左侧「新建篇章」开始创作。"
            action={
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                新建第一章
              </Button>
            }
          />
        )}
      </main>

      {/* Right Drawer: Async Linter, Checkpoint & Blind Reader */}
      <aside className="studio-drawer" aria-label="异步体检与净室盲读抽屉">
        <Card
          title="章节体检与防泄底检验"
          subtitle="异步运行：规则核查、窄问题事实、净室盲读"
          compact
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Button
              variant="primary"
              size="md"
              icon={<Stethoscope size={14} />}
              loading={runningCheckpoint}
              disabled={!activeDocId}
              onClick={() => void handleRunCheckpoint()}
            >
              运行章节结算体检
            </Button>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                paddingTop: 8,
                borderTop: "1px solid var(--tb-border)",
              }}
            >
              <input
                className="tb-input"
                value={blindQuestion}
                onChange={(e) => setBlindQuestion(e.target.value)}
                placeholder="可选：指定盲读考验问题（留空则自动针对顶密悬念测试）"
                style={{ fontSize: 12 }}
              />
              <Button
                variant="secondary"
                size="md"
                icon={<Eye size={14} />}
                loading={runningBlindReader}
                disabled={!activeDocId || !enableBlindReader}
                title={
                  enableBlindReader
                    ? "派出零设定净室盲读代理，检验前文是否过早泄底"
                    : "当前文类包已关闭净室盲读"
                }
                onClick={() => void handleRunBlindReader()}
              >
                净室盲读防泄底测试
              </Button>
            </div>
          </div>
        </Card>

        {lastCheckpoint ? (
          <Card compact tone="subtle">
            <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <strong style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <CheckCircle2 size={13} style={{ color: "var(--tb-success)" }} />
                  结算体检摘要
                </strong>
                {onJumpToTrace ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onJumpToTrace(lastCheckpoint.traceId)}
                  >
                    Trace
                  </Button>
                ) : null}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <Badge tone="success" size="sm">
                  新入账事实 {lastCheckpoint.acceptedFacts.length}
                </Badge>
                <Badge
                  tone={lastCheckpoint.conflictProposals.length > 0 ? "danger" : "neutral"}
                  size="sm"
                >
                  冲突待裁决 {lastCheckpoint.conflictProposals.length}
                </Badge>
                <Badge tone="gold" size="sm">
                  拦截幻觉引用 {lastCheckpoint.discardedHallucinations}
                </Badge>
              </div>
              {lastCheckpoint.chapterDigest ? (
                <div
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    borderRadius: "var(--tb-radius-sm)",
                    background: "var(--tb-bg-paper)",
                    border: "1px solid var(--tb-border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontWeight: 600, color: "var(--tb-ink-primary)" }}>
                      滚动中景摘要已落库
                    </span>
                    <Badge tone="accent" size="sm">
                      {lastCheckpoint.chapterDigest.source === "checkpoint_agent"
                        ? "结算派生"
                        : "启发提炼"}
                    </Badge>
                  </div>
                  <p style={{ margin: 0, color: "var(--tb-ink-secondary)", lineHeight: 1.6 }}>
                    {lastCheckpoint.chapterDigest.digest}
                  </p>
                </div>
              ) : null}
            </div>
          </Card>
        ) : null}

        {lastBlindGuess ? (
          <Card
            compact
            title="净室盲读防泄底结果"
            actions={
              <Badge
                tone={lastBlindGuess.guess.leakedEarly ? "danger" : "success"}
                icon={
                  lastBlindGuess.guess.leakedEarly ? (
                    <AlertTriangle size={11} />
                  ) : (
                    <ShieldCheck size={11} />
                  )
                }
              >
                {lastBlindGuess.guess.leakedEarly ? "提前泄底告警" : "悬念安全隐藏"}
              </Badge>
            }
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5 }}>
              <div style={{ color: "var(--tb-ink-muted)" }}>
                考题：{lastBlindGuess.guess.question}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span>盲读置信度：</span>
                <Badge
                  tone={
                    lastBlindGuess.guess.certainty === "certain" ||
                    lastBlindGuess.guess.certainty === "strong"
                      ? "danger"
                      : "success"
                  }
                  size="sm"
                >
                  {lastBlindGuess.guess.certainty}
                </Badge>
              </div>
              <div
                style={{
                  padding: "8px 10px",
                  borderRadius: "var(--tb-radius-sm)",
                  background: "var(--tb-bg-subtle)",
                  fontFamily: "var(--tb-font-serif)",
                  lineHeight: 1.65,
                }}
              >
                {lastBlindGuess.guess.guess}
              </div>
              {lastBlindGuess.guess.evidenceQuotes.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
                    盲读引用线索：
                  </span>
                  {lastBlindGuess.guess.evidenceQuotes.map((q, idx) => (
                    <blockquote key={idx} className="tb-diag-quote">
                      「{q}」
                    </blockquote>
                  ))}
                </div>
              ) : null}
            </div>
          </Card>
        ) : null}

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginTop: 4,
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600 }}>
            分层诊断标注 ({visibleDiagnostics.length})
          </span>
          <Select
            ariaLabel="诊断筛选"
            value={diagFilter}
            onChange={(v) => setDiagFilter(v as "active" | "all")}
            options={[
              { value: "active", label: "仅未处理" },
              { value: "all", label: "全部记录" },
            ]}
          />
        </div>

        {visibleDiagnostics.length === 0 ? (
          <EmptyState
            icon={<Sparkles size={16} />}
            title="当前篇章无待处理诊断"
            description="点击上方「运行章节结算体检」触发规则核查、窄问题事实提取与风格软评审。"
          />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {visibleDiagnostics.map((diag) => (
              <DiagnosticCard
                key={diag.id}
                id={diag.id}
                layer={diag.layer}
                severity={diag.severity}
                rubric={diag.rubric}
                quote={diag.quote}
                quoteVerified={diag.quoteVerified}
                message={diag.message}
                suggestion={diag.suggestion}
                status={diag.status}
                spanId={diag.spanId}
                busy={busyDiagId === diag.id}
                onLocateSpan={(spanId) => {
                  setSelectedSpanId(spanId);
                  const el = document.querySelector(`[data-span-id="${spanId}"]`);
                  el?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
                onIgnore={(id, rationale) => void handleIgnoreDiagnostic(id, rationale)}
              />
            ))}
          </div>
        )}
      </aside>

      {/* New Document Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建篇章"
        subtitle="将自动生成带 YAML Frontmatter 的本地 Markdown 文件并纳入双时态索引"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingDoc}
              disabled={!newTitle.trim()}
              onClick={() => void handleCreateDocument()}
            >
              创建篇章
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="studio-form-field">
            <label className="studio-form-label">篇章标题 *</label>
            <input
              className="tb-input"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="例如：第五章 寒山听钟"
            />
          </div>
          <div className="studio-grid-2">
            <div className="studio-form-field">
              <label className="studio-form-label">叙事视角 (POV)</label>
              <input
                className="tb-input"
                value={newPov}
                onChange={(e) => setNewPov(e.target.value)}
                placeholder="例如：沈砚"
              />
            </div>
            <div className="studio-form-field">
              <label className="studio-form-label">模糊时间表达式</label>
              <input
                className="tb-input"
                value={newTimeExpr}
                onChange={(e) => setNewTimeExpr(e.target.value)}
                placeholder="例如：深秋第三日黄昏"
              />
            </div>
          </div>
          <div className="studio-form-field">
            <label className="studio-form-label">隐私策略</label>
            <Select
              ariaLabel="新篇章隐私策略"
              value={newPrivacy}
              onChange={(v) => setNewPrivacy(v as PrivacyPolicy)}
              options={[
                { value: "pseudonymize", label: "pseudonymize · 化名出境脱敏" },
                { value: "public", label: "public · 公开创作文本" },
                { value: "local_only", label: "local_only · 仅本地模型可见" },
                { value: "private_none", label: "private_none · 绝不发送给任何模型" },
              ]}
            />
          </div>
          <div className="studio-form-field">
            <label className="studio-form-label">起笔初稿（可选）</label>
            <textarea
              className="tb-textarea"
              rows={5}
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              placeholder="可留空，稍后在稿纸中撰写或按大局续写…"
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};
