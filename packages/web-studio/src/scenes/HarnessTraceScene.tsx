import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Eye,
  EyeOff,
  GitCompare,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { TypibookClient } from "@typibook/client-sdk";
import type {
  ABCompareResponse,
  ContextTraceSnapshot,
  DocumentMeta,
  HarnessStatus,
  ParsedDocument,
} from "@typibook/contracts";
import {
  Badge,
  Button,
  Card,
  ClauseDiffViewer,
  EmptyState,
  Select,
  StatusPill,
  TraceInspector,
} from "@typibook/ui-kit";

export interface HarnessTraceSceneProps {
  client: TypibookClient;
  workspaceId: string;
  documents: DocumentMeta[];
  harnessStatus: HarnessStatus | null;
  initialTraceId?: string | null;
  onNotify: (tone: "info" | "success" | "error", message: string) => void;
  onWorkspaceMutated: () => Promise<void>;
}

const DEFAULT_MODEL_OPTIONS = [
  "gemini-3.5-flash-lite",
  "gemini-4-carbon",
];

export const HarnessTraceScene: React.FC<HarnessTraceSceneProps> = ({
  client,
  workspaceId,
  documents,
  harnessStatus,
  initialTraceId,
  onNotify,
  onWorkspaceMutated,
}) => {
  // Traces
  const [traces, setTraces] = useState<ContextTraceSnapshot[]>([]);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(
    initialTraceId ?? null,
  );
  const [selectedTrace, setSelectedTrace] = useState<ContextTraceSnapshot | null>(null);
  const [loadingTraces, setLoadingTraces] = useState(false);

  // A/B Compare controls
  const sortedDocs = useMemo(
    () => [...documents].sort((a, b) => a.tick - b.tick),
    [documents],
  );
  const [targetDocId, setTargetDocId] = useState<string>("");
  const [targetDoc, setTargetDoc] = useState<ParsedDocument | null>(null);
  const [targetSpanId, setTargetSpanId] = useState<string>("");
  const [mode, setMode] = useState<"replace" | "insert_after">("replace");
  const [instruction, setInstruction] = useState(
    "增强雨夜现场的微声与人物克制神态，保持金句一字不差，避免任何解释性心理独白。",
  );

  const modelChoices = useMemo(() => {
    const set = new Set<string>([
      ...DEFAULT_MODEL_OPTIONS,
      ...(harnessStatus?.availableModels ?? []),
    ]);
    return Array.from(set);
  }, [harnessStatus]);

  const [variantARuntime, setVariantARuntime] = useState<"fx" | "mock">(
    harnessStatus?.fxAvailable ? "fx" : "mock",
  );
  const [variantAModel, setVariantAModel] = useState<string>(modelChoices[0] ?? "gemini-3.5-flash-lite");
  const [variantAEffort, setVariantAEffort] = useState<string>("low");

  const [variantBRuntime, setVariantBRuntime] = useState<"fx" | "mock">(
    harnessStatus?.fxAvailable ? "fx" : "mock",
  );
  const [variantBModel, setVariantBModel] = useState<string>(
    modelChoices[1] ?? modelChoices[0] ?? "gemini-4-carbon",
  );
  const [variantBEffort, setVariantBEffort] = useState<string>("high");

  const [blindMode, setBlindMode] = useState(true);
  const [runningAB, setRunningAB] = useState(false);
  const [abResult, setAbResult] = useState<ABCompareResponse | null>(null);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);

  useEffect(() => {
    if (sortedDocs.length > 0 && (!targetDocId || !sortedDocs.some((d) => d.docId === targetDocId))) {
      setTargetDocId(sortedDocs[0].docId);
    }
  }, [sortedDocs, targetDocId]);

  useEffect(() => {
    if (!workspaceId || !targetDocId) {
      return;
    }
    let cancelled = false;
    client
      .getDocument(workspaceId, targetDocId)
      .then((doc) => {
        if (cancelled) {
          return;
        }
        setTargetDoc(doc);
        const editable = doc.spans.find((s) => !s.lockedByHuman && !s.isPrivate) ?? doc.spans[0];
        setTargetSpanId(editable?.spanId ?? "");
      })
      .catch(() => {
        // ignore transient doc load errors
      });
    return () => {
      cancelled = true;
    };
  }, [client, workspaceId, targetDocId]);

  const loadTraces = useCallback(async () => {
    if (!workspaceId) {
      return;
    }
    setLoadingTraces(true);
    try {
      const list = await client.listTraces(workspaceId);
      setTraces(list);
      if (initialTraceId && list.some((t) => t.traceId === initialTraceId)) {
        setSelectedTraceId(initialTraceId);
      } else if (!selectedTraceId && list.length > 0) {
        setSelectedTraceId(list[0].traceId);
      }
    } catch (err) {
      onNotify("error", `加载追踪列表失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingTraces(false);
    }
  }, [client, workspaceId, initialTraceId, selectedTraceId, onNotify]);

  useEffect(() => {
    void loadTraces();
  }, [workspaceId, loadTraces]);

  useEffect(() => {
    if (initialTraceId) {
      setSelectedTraceId(initialTraceId);
    }
  }, [initialTraceId]);

  useEffect(() => {
    if (!workspaceId || !selectedTraceId) {
      setSelectedTrace(null);
      return;
    }
    let cancelled = false;
    client
      .getTrace(workspaceId, selectedTraceId)
      .then((detail) => {
        if (!cancelled) {
          setSelectedTrace(detail);
        }
      })
      .catch(() => {
        const fallback = traces.find((t) => t.traceId === selectedTraceId) ?? null;
        if (!cancelled) {
          setSelectedTrace(fallback);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, workspaceId, selectedTraceId, traces]);

  const handleRunABCompare = async () => {
    if (!targetDocId || !instruction.trim()) {
      return;
    }
    setRunningAB(true);
    try {
      const res = await client.runABCompare(workspaceId, {
        docId: targetDocId,
        targetSpanId: targetSpanId || undefined,
        mode,
        instruction: instruction.trim(),
        variantA: {
          label: `${variantARuntime} · ${variantAModel} (${variantAEffort})`,
          runtime: variantARuntime,
          model: variantARuntime === "fx" ? variantAModel : undefined,
          effort: variantAEffort,
        },
        variantB: {
          label: `${variantBRuntime} · ${variantBModel} (${variantBEffort})`,
          runtime: variantBRuntime,
          model: variantBRuntime === "fx" ? variantBModel : undefined,
          effort: variantBEffort,
        },
      });
      setAbResult(res);
      await loadTraces();
      if (res.traceIdA) {
        setSelectedTraceId(res.traceIdA);
      }
      onNotify("success", "同源上下文快照 A/B 试写完成，可左右对照盲选采纳。");
    } catch (err) {
      onNotify("error", `A/B 试写失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunningAB(false);
    }
  };

  const handleAcceptVariant = async (
    proposalId: string,
    selectedHunkIds?: string[],
  ) => {
    setBusyProposalId(proposalId);
    try {
      await client.acceptProposal(workspaceId, proposalId, { selectedHunkIds });
      setAbResult((prev) => {
        if (!prev) {
          return prev;
        }
        return {
          ...prev,
          proposalA:
            prev.proposalA?.id === proposalId
              ? { ...prev.proposalA, status: "accepted" }
              : prev.proposalA,
          proposalB:
            prev.proposalB?.id === proposalId
              ? { ...prev.proposalB, status: "accepted" }
              : prev.proposalB,
        };
      });
      await onWorkspaceMutated();
      onNotify("success", "已采纳选中试写方案并落盘至稿件。");
    } catch (err) {
      onNotify("error", `采纳方案失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleRejectVariant = async (proposalId: string) => {
    setBusyProposalId(proposalId);
    try {
      await client.rejectProposal(workspaceId, proposalId);
      setAbResult((prev) => {
        if (!prev) {
          return prev;
        }
        return {
          ...prev,
          proposalA:
            prev.proposalA?.id === proposalId
              ? { ...prev.proposalA, status: "rejected" }
              : prev.proposalA,
          proposalB:
            prev.proposalB?.id === proposalId
              ? { ...prev.proposalB, status: "rejected" }
              : prev.proposalB,
        };
      });
      await onWorkspaceMutated();
      onNotify("info", "已驳回该试写方案。");
    } catch (err) {
      onNotify("error", `驳回失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyProposalId(null);
    }
  };

  return (
    <div className="studio-page">
      {/* Live fx ACP Runtime Status Card */}
      <Card
        tone="elevated"
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Cpu size={15} style={{ color: "var(--tb-accent)" }} />
            ACP Harness 实时运行态与双锁隔离守卫
          </span>
        }
        subtitle="外部编码/写作代理运行于受控 ACP 协议沙箱内，禁止直接读写工作区文件与执行 Shell"
        actions={
          harnessStatus ? (
            <StatusPill
              tone={harnessStatus.fxAvailable ? "success" : "warning"}
              label={harnessStatus.fxAvailable ? "fx ACP 已就绪" : "Mock 离线演示模式"}
              detail={harnessStatus.fxVersion ?? harnessStatus.defaultRuntime}
            />
          ) : null
        }
      >
        <div className="studio-grid-3">
          <div
            style={{
              padding: 12,
              borderRadius: "var(--tb-radius-sm)",
              background: "var(--tb-bg-subtle)",
              border: "1px solid var(--tb-border)",
              display: "flex",
              flexDirection: "column",
              gap: 5,
            }}
          >
            <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
              运行时二进制 (fx CLI)
            </span>
            <strong>
              {harnessStatus?.fxAvailable
                ? `已探测 ${harnessStatus.fxVersion ?? ""}`
                : "未探测到 fx，自动回落 Mock"}
            </strong>
            <span
              style={{
                fontFamily: "var(--tb-font-mono)",
                fontSize: 11,
                color: "var(--tb-ink-muted)",
                wordBreak: "break-all",
              }}
            >
              {harnessStatus?.fxPath ?? "builtin-mock-runtime"} · 活跃进程：
              {harnessStatus?.activeProcesses ?? 0}
            </span>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: "var(--tb-radius-sm)",
              background: "var(--tb-bg-subtle)",
              border: "1px solid var(--tb-border)",
              display: "flex",
              flexDirection: "column",
              gap: 5,
            }}
          >
            <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
              第一道锁 · OS 文件系统沙箱
            </span>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <ShieldCheck
                size={14}
                style={{
                  color: harnessStatus?.sandboxExecAvailable
                    ? "var(--tb-success)"
                    : "var(--tb-warning)",
                }}
              />
              {harnessStatus?.sandboxExecAvailable
                ? "macOS sandbox-exec 可用"
                : "降级为协议级隔离"}
            </strong>
            <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
              在操作系统层拒绝子进程直接读取物理工作区路径，防绕过偷看剧透与隐私库
            </span>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: "var(--tb-radius-sm)",
              background: "var(--tb-bg-subtle)",
              border: "1px solid var(--tb-border)",
              display: "flex",
              flexDirection: "column",
              gap: 5,
            }}
          >
            <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
              第二道锁 · ACP 协议工具白名单
            </span>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <ShieldCheck size={14} style={{ color: "var(--tb-success)" }} />
              仅放行受控中介 MCP 工具
            </strong>
            <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
              默认拒绝所有原生 fs/terminal 权限请求，所有按需拉取均受 ViewToken 与 maxPulls 约束
            </span>
          </div>
        </div>
      </Card>

      {/* Side-by-side A/B Writing Studio */}
      <Card
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <GitCompare size={15} style={{ color: "var(--tb-accent)" }} />
            同源快照 A/B 试写盲选台
          </span>
        }
        subtitle="冻结同一份编译 Context Snapshot，同时发往两套模型/思考深度配置，公平对比文学质感与硬门禁表现"
        actions={
          <Button
            variant="ghost"
            size="sm"
            icon={blindMode ? <EyeOff size={13} /> : <Eye size={13} />}
            onClick={() => setBlindMode((b) => !b)}
          >
            {blindMode ? "盲选模式：隐藏模型名" : "明牌模式：显示模型名"}
          </Button>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="studio-grid-3">
            <div className="studio-form-field">
              <label className="studio-form-label">目标篇章</label>
              <Select
                ariaLabel="A/B 目标篇章"
                value={targetDocId}
                onChange={setTargetDocId}
                options={sortedDocs.map((d) => ({
                  value: d.docId,
                  label: `第${d.tick}章 · ${d.title}`,
                }))}
              />
            </div>

            <div className="studio-form-field">
              <label className="studio-form-label">目标段落</label>
              <Select
                ariaLabel="A/B 目标段落"
                value={targetSpanId}
                onChange={setTargetSpanId}
                options={(targetDoc?.spans ?? []).map((s) => ({
                  value: s.spanId,
                  label: `§${String(s.index + 1).padStart(2, "0")} · ${s.text.slice(0, 18)}…`,
                  disabled: s.lockedByHuman || s.isPrivate,
                }))}
              />
            </div>

            <div className="studio-form-field">
              <label className="studio-form-label">写作模式</label>
              <Select
                ariaLabel="A/B 写作模式"
                value={mode}
                onChange={(v) => setMode(v as "replace" | "insert_after")}
                options={[
                  { value: "replace", label: "replace · 段落润色" },
                  { value: "insert_after", label: "insert_after · 段后续写" },
                ]}
              />
            </div>
          </div>

          <div className="studio-grid-2">
            <div
              style={{
                padding: 12,
                borderRadius: "var(--tb-radius-sm)",
                background: "var(--tb-bg-subtle)",
                border: "1px solid var(--tb-border)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 12.5 }}>方案 A 配置</strong>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr 1fr", gap: 6 }}>
                <Select
                  ariaLabel="方案 A 运行时"
                  value={variantARuntime}
                  onChange={(v) => setVariantARuntime(v as "fx" | "mock")}
                  options={[
                    { value: "fx", label: "fx ACP" },
                    { value: "mock", label: "Mock" },
                  ]}
                />
                <Select
                  ariaLabel="方案 A 模型"
                  value={variantAModel}
                  disabled={variantARuntime === "mock"}
                  onChange={setVariantAModel}
                  options={modelChoices.map((m) => ({ value: m, label: m }))}
                />
                <Select
                  ariaLabel="方案 A 思考深度"
                  value={variantAEffort}
                  onChange={setVariantAEffort}
                  options={[
                    { value: "low", label: "effort: low" },
                    { value: "medium", label: "effort: medium" },
                    { value: "high", label: "effort: high" },
                  ]}
                />
              </div>
            </div>

            <div
              style={{
                padding: 12,
                borderRadius: "var(--tb-radius-sm)",
                background: "var(--tb-bg-subtle)",
                border: "1px solid var(--tb-border)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 12.5 }}>方案 B 配置</strong>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr 1fr", gap: 6 }}>
                <Select
                  ariaLabel="方案 B 运行时"
                  value={variantBRuntime}
                  onChange={(v) => setVariantBRuntime(v as "fx" | "mock")}
                  options={[
                    { value: "fx", label: "fx ACP" },
                    { value: "mock", label: "Mock" },
                  ]}
                />
                <Select
                  ariaLabel="方案 B 模型"
                  value={variantBModel}
                  disabled={variantBRuntime === "mock"}
                  onChange={setVariantBModel}
                  options={modelChoices.map((m) => ({ value: m, label: m }))}
                />
                <Select
                  ariaLabel="方案 B 思考深度"
                  value={variantBEffort}
                  onChange={setVariantBEffort}
                  options={[
                    { value: "low", label: "effort: low" },
                    { value: "medium", label: "effort: medium" },
                    { value: "high", label: "effort: high" },
                  ]}
                />
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <input
              className="tb-input"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="输入统一的导演试写指令…"
            />
            <Button
              variant="primary"
              size="md"
              icon={<GitCompare size={14} />}
              loading={runningAB}
              disabled={!targetDocId || !instruction.trim()}
              onClick={() => void handleRunABCompare()}
            >
              并发 A/B 试写
            </Button>
          </div>

          {abResult ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 4 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                  padding: "8px 12px",
                  borderRadius: "var(--tb-radius-sm)",
                  background: "var(--tb-bg-subtle)",
                  fontSize: 12,
                }}
              >
                <span>
                  共享编译快照 Task: <code>{abResult.compiledBrief.taskId}</code> · 估算{" "}
                  {abResult.compiledBrief.estimatedTokens} tokens · 隐私脱敏{" "}
                  {abResult.compiledBrief.pseudonymReplacementsCount} 处
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedTraceId(abResult.traceIdA)}
                  >
                    透视方案 A Trace
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedTraceId(abResult.traceIdB)}
                  >
                    透视方案 B Trace
                  </Button>
                </div>
              </div>

              <div className="studio-grid-2">
                <div>
                  <div style={{ marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>
                    <Badge tone="accent">方案 A</Badge>
                    <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
                      {blindMode
                        ? "盲选隐藏中（点击右上角揭晓）"
                        : `${variantARuntime} · ${variantAModel} (${variantAEffort})`}
                    </span>
                  </div>
                  {abResult.proposalA ? (
                    <ClauseDiffViewer
                      proposalId={abResult.proposalA.id}
                      title={abResult.proposalA.title}
                      kind={abResult.proposalA.kind}
                      status={abResult.proposalA.status}
                      macroAlignmentNote={abResult.proposalA.macroAlignmentNote}
                      hunks={abResult.proposalA.hunks}
                      hardGateReport={abResult.proposalA.hardGateReport}
                      modelLabel={blindMode ? "候选 A" : abResult.proposalA.modelId}
                      busy={busyProposalId === abResult.proposalA.id}
                      onAccept={(ids) =>
                        void handleAcceptVariant(abResult.proposalA!.id, ids)
                      }
                      onAcceptAll={() =>
                        void handleAcceptVariant(abResult.proposalA!.id)
                      }
                      onReject={() =>
                        void handleRejectVariant(abResult.proposalA!.id)
                      }
                    />
                  ) : (
                    <EmptyState title="方案 A 未生成提案" />
                  )}
                </div>

                <div>
                  <div style={{ marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>
                    <Badge tone="gold">方案 B</Badge>
                    <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
                      {blindMode
                        ? "盲选隐藏中（点击右上角揭晓）"
                        : `${variantBRuntime} · ${variantBModel} (${variantBEffort})`}
                    </span>
                  </div>
                  {abResult.proposalB ? (
                    <ClauseDiffViewer
                      proposalId={abResult.proposalB.id}
                      title={abResult.proposalB.title}
                      kind={abResult.proposalB.kind}
                      status={abResult.proposalB.status}
                      macroAlignmentNote={abResult.proposalB.macroAlignmentNote}
                      hunks={abResult.proposalB.hunks}
                      hardGateReport={abResult.proposalB.hardGateReport}
                      modelLabel={blindMode ? "候选 B" : abResult.proposalB.modelId}
                      busy={busyProposalId === abResult.proposalB.id}
                      onAccept={(ids) =>
                        void handleAcceptVariant(abResult.proposalB!.id, ids)
                      }
                      onAcceptAll={() =>
                        void handleAcceptVariant(abResult.proposalB!.id)
                      }
                      onReject={() =>
                        void handleRejectVariant(abResult.proposalB!.id)
                      }
                    />
                  ) : (
                    <EmptyState title="方案 B 未生成提案" />
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </Card>

      {/* Historical Trace Selector + TraceInspector */}
      <Card
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Terminal size={15} style={{ color: "var(--tb-gold)" }} />
            历史上下文编译与 ACP Wire Trace 透视台
          </span>
        }
        subtitle="每次代理运行均持久化编译简报快照、10km/1km/10m 按需拉取日志与完整 JSON-RPC 帧"
        actions={
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={13} />}
            loading={loadingTraces}
            onClick={() => void loadTraces()}
          >
            刷新 Trace 列表
          </Button>
        }
      >
        <div className="studio-trace-layout">
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {traces.length === 0 ? (
              <EmptyState
                icon={<Terminal size={16} />}
                title="暂无历史 Trace"
                description="在稿纸景运行一次润色、体检或盲读，或运行上方 A/B 试写即可生成追踪记录。"
              />
            ) : (
              traces.map((t) => {
                const active = t.traceId === selectedTraceId;
                return (
                  <button
                    key={t.traceId}
                    type="button"
                    className="studio-trace-list-item"
                    data-active={active ? "true" : "false"}
                    onClick={() => setSelectedTraceId(t.traceId)}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      <Badge tone={active ? "accent" : "neutral"} size="sm">
                        {t.taskKind}
                      </Badge>
                      <Badge
                        tone={
                          t.sandboxMode === "os_enforced"
                            ? "success"
                            : t.sandboxMode === "protocol_enforced"
                              ? "gold"
                              : "neutral"
                        }
                        size="sm"
                      >
                        {t.sandboxMode === "os_enforced"
                          ? "双锁"
                          : t.sandboxMode === "protocol_enforced"
                            ? "协议锁"
                            : "Mock"}
                      </Badge>
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--tb-font-mono)",
                        fontSize: 11.5,
                        color: "var(--tb-ink-primary)",
                        wordBreak: "break-all",
                      }}
                    >
                      {t.traceId}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
                      {t.modelId ?? t.agentId} · Pulls {t.zoomPullLogs.length} · Frames{" "}
                      {t.acpFrames.length}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <TraceInspector trace={selectedTrace} />
        </div>
      </Card>
    </div>
  );
};
