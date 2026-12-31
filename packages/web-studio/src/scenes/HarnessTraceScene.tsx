import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Eye,
  EyeOff,
  GitCompare,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { TypibookClient } from "@typibook/client-sdk";
import type {
  ABCompareResponse,
  AgentRoleConfig,
  ContextTraceSnapshot,
  DocumentMeta,
  HarnessStatus,
  ParsedDocument,
  RuntimeMode,
  WorkspaceConfig,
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
  workspaceConfig: WorkspaceConfig;
  documents: DocumentMeta[];
  harnessStatus: HarnessStatus | null;
  initialTraceId?: string | null;
  onNotify: (tone: "info" | "success" | "error", message: string) => void;
  onWorkspaceMutated: () => Promise<void>;
}

type RoleKey = "writer" | "extractor" | "blind_reader";

const ROLE_LABELS: Record<RoleKey, { title: string; hint: string }> = {
  writer: {
    title: "执笔代理 (writer)",
    hint: "负责按全息大局上下文润色、续写并提交受检提案",
  },
  extractor: {
    title: "结算提取器 (extractor)",
    hint: "负责章节定稿后抽取事实、窄问题核查与滚动章节摘要",
  },
  blind_reader: {
    title: "净室盲读试读者 (blind_reader)",
    hint: "建议配置异构模型或不同厂商代理，检验前文是否过早泄底",
  },
};

interface RoleDraft {
  command: string;
  argsText: string;
  provider: string;
  model: string;
  effort: string;
  trust: "local" | "cloud";
}

function roleToDraft(cfg: AgentRoleConfig | undefined): RoleDraft {
  return {
    command: cfg?.command ?? "",
    argsText: (cfg?.args ?? []).join(" "),
    provider: cfg?.provider ?? "",
    model: cfg?.model ?? "",
    effort: cfg?.effort ?? "",
    trust: cfg?.trust ?? "cloud",
  };
}

function splitArgsText(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export const HarnessTraceScene: React.FC<HarnessTraceSceneProps> = ({
  client,
  workspaceId,
  workspaceConfig,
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

  // Per-role generic ACP agent drafts
  const [roleDrafts, setRoleDrafts] = useState<Record<RoleKey, RoleDraft>>(() => ({
    writer: roleToDraft(workspaceConfig.agents.writer),
    extractor: roleToDraft(workspaceConfig.agents.extractor),
    blind_reader: roleToDraft(workspaceConfig.agents.blind_reader),
  }));
  const [savingAgents, setSavingAgents] = useState(false);

  useEffect(() => {
    setRoleDrafts({
      writer: roleToDraft(workspaceConfig.agents.writer),
      extractor: roleToDraft(workspaceConfig.agents.extractor),
      blind_reader: roleToDraft(workspaceConfig.agents.blind_reader),
    });
  }, [workspaceConfig]);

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

  const discoveredModels = useMemo(
    () => harnessStatus?.availableModels ?? [],
    [harnessStatus],
  );
  const availableAgents = useMemo(
    () => (harnessStatus?.discoveredAgents ?? []).filter((a) => a.available),
    [harnessStatus],
  );

  const [variantARuntime, setVariantARuntime] = useState<RuntimeMode>(
    harnessStatus?.acpAvailable ? "acp" : "mock",
  );
  const [variantAProvider, setVariantAProvider] = useState<string>("");
  const [variantAModel, setVariantAModel] = useState<string>("");
  const [variantAEffort, setVariantAEffort] = useState<string>("low");

  const [variantBRuntime, setVariantBRuntime] = useState<RuntimeMode>(
    harnessStatus?.acpAvailable ? "acp" : "mock",
  );
  const [variantBProvider, setVariantBProvider] = useState<string>("");
  const [variantBModel, setVariantBModel] = useState<string>("");
  const [variantBEffort, setVariantBEffort] = useState<string>("high");

  const [blindMode, setBlindMode] = useState(true);
  const [runningAB, setRunningAB] = useState(false);
  const [abResult, setAbResult] = useState<ABCompareResponse | null>(null);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);

  const handleSaveRoleMatrix = async () => {
    setSavingAgents(true);
    try {
      await client.updateSettings(workspaceId, {
        agents: {
          writer: {
            command: roleDrafts.writer.command.trim(),
            args: splitArgsText(roleDrafts.writer.argsText),
            provider: roleDrafts.writer.provider.trim() || undefined,
            model: roleDrafts.writer.model.trim() || undefined,
            effort: roleDrafts.writer.effort.trim() || undefined,
            trust: roleDrafts.writer.trust,
          },
          extractor: {
            command: roleDrafts.extractor.command.trim(),
            args: splitArgsText(roleDrafts.extractor.argsText),
            provider: roleDrafts.extractor.provider.trim() || undefined,
            model: roleDrafts.extractor.model.trim() || undefined,
            effort: roleDrafts.extractor.effort.trim() || undefined,
            trust: roleDrafts.extractor.trust,
          },
          blind_reader: {
            command: roleDrafts.blind_reader.command.trim(),
            args: splitArgsText(roleDrafts.blind_reader.argsText),
            provider: roleDrafts.blind_reader.provider.trim() || undefined,
            model: roleDrafts.blind_reader.model.trim() || undefined,
            effort: roleDrafts.blind_reader.effort.trim() || undefined,
            trust: roleDrafts.blind_reader.trust,
          },
        },
      });
      await onWorkspaceMutated();
      onNotify("success", "已保存三角色通用 ACP 代理配置至 typibook.yaml。");
    } catch (err) {
      onNotify(
        "error",
        `保存 ACP 代理配置失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSavingAgents(false);
    }
  };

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
          label: `${variantARuntime}${variantAProvider ? ` · ${variantAProvider}` : ""}${variantAModel ? ` · ${variantAModel}` : " · 默认模型"} (${variantAEffort})`,
          runtime: variantARuntime,
          provider: variantARuntime === "acp" && variantAProvider.trim() ? variantAProvider.trim() : undefined,
          model: variantARuntime === "acp" && variantAModel.trim() ? variantAModel.trim() : undefined,
          effort: variantAEffort,
        },
        variantB: {
          label: `${variantBRuntime}${variantBProvider ? ` · ${variantBProvider}` : ""}${variantBModel ? ` · ${variantBModel}` : " · 默认模型"} (${variantBEffort})`,
          runtime: variantBRuntime,
          provider: variantBRuntime === "acp" && variantBProvider.trim() ? variantBProvider.trim() : undefined,
          model: variantBRuntime === "acp" && variantBModel.trim() ? variantBModel.trim() : undefined,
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
      {/* Generic Vendor-Neutral ACP Runtime Status Card */}
      <Card
        tone="elevated"
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Cpu size={15} style={{ color: "var(--tb-accent)" }} />
            通用 ACP Harness 实时运行态与双锁隔离守卫
          </span>
        }
        subtitle="支持接入任意标准 stdio ACP 代理（Claude Code ACP / Codex / OpenCode / Goose / fx / 自定义命令），严禁直接读写工作区"
        actions={
          harnessStatus ? (
            <StatusPill
              tone={harnessStatus.acpAvailable ? "success" : "warning"}
              label={
                harnessStatus.acpAvailable
                  ? `已探测 ${availableAgents.length} 个本地 ACP 代理`
                  : "未探测到本地 ACP CLI（可自定义命令或使用 Mock）"
              }
              detail={harnessStatus.defaultAgentId ?? harnessStatus.defaultRuntime}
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
              本地已探测 ACP 代理
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {availableAgents.length > 0 ? (
                availableAgents.map((agent) => (
                  <Badge key={agent.id} tone="success" size="sm">
                    {agent.name}
                    {agent.version ? ` (${agent.version})` : ""}
                  </Badge>
                ))
              ) : (
                <Badge tone="warning" size="sm">
                  仅内置 Mock / 可在下方手填任意 ACP 命令
                </Badge>
              )}
            </div>
            <span
              style={{
                fontFamily: "var(--tb-font-mono)",
                fontSize: 11,
                color: "var(--tb-ink-muted)",
              }}
            >
              活跃热进程：{harnessStatus?.activeProcesses ?? 0} · 动态发现模型：
              {discoveredModels.length}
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
              第二道锁 · 跨客户端角色级 ACP 白名单
            </span>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <ShieldCheck size={14} style={{ color: "var(--tb-success)" }} />
              仅放行当前角色受控 MCP 工具
            </strong>
            <span style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
              兼容各家 ACP 工具命名空间，默认拒绝所有原生 fs/terminal 及越界角色工具
            </span>
          </div>
        </div>
      </Card>

      {/* Per-Role Generic ACP Agent Matrix */}
      <Card
        title="角色级通用 ACP 代理配置矩阵 (typibook.yaml)"
        subtitle="为执笔、结算提取、净室盲读分别绑定任意 ACP CLI、参数与可选模型/Provider（留空则直接沿用该代理自身默认配置）"
        actions={
          <Button
            variant="primary"
            size="sm"
            icon={<Save size={13} />}
            loading={savingAgents}
            onClick={() => void handleSaveRoleMatrix()}
          >
            保存至 typibook.yaml
          </Button>
        }
      >
        <datalist id="tb-discovered-acp-models">
          {discoveredModels.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>

        <div className="studio-grid-3">
          {(["writer", "extractor", "blind_reader"] as RoleKey[]).map((roleKey) => {
            const draft = roleDrafts[roleKey];
            const meta = ROLE_LABELS[roleKey];
            return (
              <div
                key={roleKey}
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
                <div>
                  <strong style={{ fontSize: 13 }}>{meta.title}</strong>
                  <div style={{ fontSize: 11.5, color: "var(--tb-ink-muted)", marginTop: 2 }}>
                    {meta.hint}
                  </div>
                </div>

                {(harnessStatus?.discoveredAgents ?? []).length > 0 ? (
                  <div className="studio-form-field">
                    <label className="studio-form-label">快速套用预设 CLI</label>
                    <Select
                      ariaLabel={`${roleKey} 预设 ACP 代理`}
                      value=""
                      onChange={(presetId) => {
                        const preset = harnessStatus?.discoveredAgents.find(
                          (a) => a.id === presetId,
                        );
                        if (!preset) return;
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: {
                            ...prev[roleKey],
                            command: preset.command,
                            argsText: preset.defaultArgs.join(" "),
                          },
                        }));
                      }}
                      options={[
                        { value: "", label: "选择预设填入命令与参数…" },
                        ...(harnessStatus?.discoveredAgents ?? []).map((a) => ({
                          value: a.id,
                          label: `${a.name}${a.available ? " ✓" : " (未安装)"}`,
                        })),
                      ]}
                    />
                  </div>
                ) : null}

                <div className="studio-form-field">
                  <label className="studio-form-label">ACP 命令 (command)</label>
                  <input
                    className="tb-input"
                    value={draft.command}
                    onChange={(e) =>
                      setRoleDrafts((prev) => ({
                        ...prev,
                        [roleKey]: { ...prev[roleKey], command: e.target.value },
                      }))
                    }
                    placeholder="如 claude-code-acp / codex / opencode / fx"
                  />
                </div>

                <div className="studio-form-field">
                  <label className="studio-form-label">启动参数 (args，空格分隔)</label>
                  <input
                    className="tb-input"
                    value={draft.argsText}
                    onChange={(e) =>
                      setRoleDrafts((prev) => ({
                        ...prev,
                        [roleKey]: { ...prev[roleKey], argsText: e.target.value },
                      }))
                    }
                    placeholder="如 acp 或留空"
                  />
                </div>

                <div className="studio-grid-2">
                  <div className="studio-form-field">
                    <label className="studio-form-label">Provider（可选）</label>
                    <input
                      className="tb-input"
                      value={draft.provider}
                      onChange={(e) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: { ...prev[roleKey], provider: e.target.value },
                        }))
                      }
                      placeholder="默认留空"
                    />
                  </div>
                  <div className="studio-form-field">
                    <label className="studio-form-label">Model（可选）</label>
                    <input
                      className="tb-input"
                      list="tb-discovered-acp-models"
                      value={draft.model}
                      onChange={(e) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: { ...prev[roleKey], model: e.target.value },
                        }))
                      }
                      placeholder="默认留空"
                    />
                  </div>
                </div>

                <div className="studio-grid-2">
                  <div className="studio-form-field">
                    <label className="studio-form-label">Effort（可选）</label>
                    <input
                      className="tb-input"
                      value={draft.effort}
                      onChange={(e) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: { ...prev[roleKey], effort: e.target.value },
                        }))
                      }
                      placeholder="low / medium / high"
                    />
                  </div>
                  <div className="studio-form-field">
                    <label className="studio-form-label">信任域</label>
                    <Select
                      ariaLabel={`${roleKey} 信任域`}
                      value={draft.trust}
                      onChange={(v) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: {
                            ...prev[roleKey],
                            trust: v as "local" | "cloud",
                          },
                        }))
                      }
                      options={[
                        { value: "cloud", label: "cloud · 遵循脱敏策略" },
                        { value: "local", label: "local · 本地模型" },
                      ]}
                    />
                  </div>
                </div>
              </div>
            );
          })}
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
              <div style={{ display: "grid", gridTemplateColumns: "0.9fr 1fr 1.2fr 0.9fr", gap: 6 }}>
                <Select
                  ariaLabel="方案 A 运行时"
                  value={variantARuntime}
                  onChange={(v) => setVariantARuntime(v as RuntimeMode)}
                  options={[
                    { value: "acp", label: "ACP 代理" },
                    { value: "mock", label: "Mock" },
                  ]}
                />
                <input
                  className="tb-input"
                  aria-label="方案 A Provider"
                  disabled={variantARuntime === "mock"}
                  value={variantAProvider}
                  onChange={(e) => setVariantAProvider(e.target.value)}
                  placeholder="Provider（可选）"
                />
                <input
                  className="tb-input"
                  aria-label="方案 A 模型"
                  list="tb-discovered-acp-models"
                  disabled={variantARuntime === "mock"}
                  value={variantAModel}
                  onChange={(e) => setVariantAModel(e.target.value)}
                  placeholder="Model（留空走默认）"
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
              <div style={{ display: "grid", gridTemplateColumns: "0.9fr 1fr 1.2fr 0.9fr", gap: 6 }}>
                <Select
                  ariaLabel="方案 B 运行时"
                  value={variantBRuntime}
                  onChange={(v) => setVariantBRuntime(v as RuntimeMode)}
                  options={[
                    { value: "acp", label: "ACP 代理" },
                    { value: "mock", label: "Mock" },
                  ]}
                />
                <input
                  className="tb-input"
                  aria-label="方案 B Provider"
                  disabled={variantBRuntime === "mock"}
                  value={variantBProvider}
                  onChange={(e) => setVariantBProvider(e.target.value)}
                  placeholder="Provider（可选）"
                />
                <input
                  className="tb-input"
                  aria-label="方案 B 模型"
                  list="tb-discovered-acp-models"
                  disabled={variantBRuntime === "mock"}
                  value={variantBModel}
                  onChange={(e) => setVariantBModel(e.target.value)}
                  placeholder="Model（留空走默认）"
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
                        : `${variantARuntime}${variantAModel ? ` · ${variantAModel}` : " · 默认模型"} (${variantAEffort})`}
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
                        : `${variantBRuntime}${variantBModel ? ` · ${variantBModel}` : " · 默认模型"} (${variantBEffort})`}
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
