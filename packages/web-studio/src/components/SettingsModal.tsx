import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import type { TypibookClient } from "@typibook/client-sdk";
import type {
  AgentRoleConfig,
  ContextTraceSnapshot,
  GenreId,
  HarnessStatus,
  PseudonymEntry,
  TransparencyMode,
  WorkspaceConfig,
} from "@typibook/contracts";
import type { ThemeId } from "@typibook/design-tokens";
import type { RemoteConnectionConfig } from "../desktop-bridge";
import {
  Badge,
  Button,
  EmptyState,
  Modal,
  SegmentedControl,
  Select,
  ThemeSwitcher,
  TraceInspector,
} from "@typibook/ui-kit";

export type SettingsTabId = "general" | "agents" | "privacy" | "advanced";

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabId;
  onClose: () => void;
  client: TypibookClient;
  workspaceId: string;
  workspaceConfig: WorkspaceConfig;
  harnessStatus: HarnessStatus | null;
  theme: ThemeId;
  onThemeChange: (theme: ThemeId) => void;
  runtimeKey: string;
  runtimeOptions: Array<{ value: string; label: string }>;
  onRuntimeChange: (key: string) => void;
  onGenreChange: (genre: GenreId) => void;
  onTransparencyChange: (mode: TransparencyMode) => void;
  onExportMarkdown: () => void;
  exporting: boolean;
  isDesktop: boolean;
  remoteConfig: RemoteConnectionConfig;
  onSaveRemoteConfig: (next: RemoteConnectionConfig) => void;
  onNotify: (tone: "info" | "success" | "error", message: string) => void;
  onWorkspaceMutated: () => Promise<void>;
}

type RoleKey = "writer" | "extractor" | "blind_reader";

const ROLE_LABELS: Record<RoleKey, string> = {
  writer: "执笔",
  extractor: "章节审校",
  blind_reader: "盲读",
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

function splitArgs(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab = "general",
  onClose,
  client,
  workspaceId,
  workspaceConfig,
  harnessStatus,
  theme,
  onThemeChange,
  runtimeKey,
  runtimeOptions,
  onRuntimeChange,
  onGenreChange,
  onTransparencyChange,
  onExportMarkdown,
  exporting,
  isDesktop,
  remoteConfig,
  onSaveRemoteConfig,
  onNotify,
  onWorkspaceMutated,
}) => {
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [connEnabled, setConnEnabled] = useState(remoteConfig.enabled);
  const [connUrl, setConnUrl] = useState(remoteConfig.baseUrl);
  const [connToken, setConnToken] = useState(remoteConfig.authToken);

  // Agents
  const [roleDrafts, setRoleDrafts] = useState<Record<RoleKey, RoleDraft>>(() => ({
    writer: roleToDraft(workspaceConfig.agents.writer),
    extractor: roleToDraft(workspaceConfig.agents.extractor),
    blind_reader: roleToDraft(workspaceConfig.agents.blind_reader),
  }));
  const [savingAgents, setSavingAgents] = useState(false);

  // Privacy vault
  const [vaultDraft, setVaultDraft] = useState<PseudonymEntry[]>([]);
  const [newReal, setNewReal] = useState("");
  const [newAlias, setNewAlias] = useState("");
  const [savingVault, setSavingVault] = useState(false);

  // Advanced
  const [rebuilding, setRebuilding] = useState(false);
  const [traces, setTraces] = useState<ContextTraceSnapshot[]>([]);
  const [selectedTrace, setSelectedTrace] = useState<ContextTraceSnapshot | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setConnEnabled(remoteConfig.enabled);
      setConnUrl(remoteConfig.baseUrl);
      setConnToken(remoteConfig.authToken);
      setRoleDrafts({
        writer: roleToDraft(workspaceConfig.agents.writer),
        extractor: roleToDraft(workspaceConfig.agents.extractor),
        blind_reader: roleToDraft(workspaceConfig.agents.blind_reader),
      });
    }
  }, [open, initialTab, workspaceConfig, remoteConfig]);

  const loadVault = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const ledger = await client.getLedger(workspaceId);
      setVaultDraft(ledger.vault ?? []);
    } catch {
      // ignore
    }
  }, [client, workspaceId]);

  const loadTraces = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const list = await client.listTraces(workspaceId);
      setTraces(list);
      if (list[0]) {
        const detail = await client.getTrace(workspaceId, list[0].traceId);
        setSelectedTrace(detail);
      } else {
        setSelectedTrace(null);
      }
    } catch {
      // ignore
    }
  }, [client, workspaceId]);

  useEffect(() => {
    if (!open) return;
    if (tab === "privacy") void loadVault();
    if (tab === "advanced") void loadTraces();
  }, [open, tab, loadVault, loadTraces]);

  const availableAgents = useMemo(
    () => (harnessStatus?.discoveredAgents ?? []).filter((a) => a.available),
    [harnessStatus],
  );

  const handleSaveAgents = async () => {
    setSavingAgents(true);
    try {
      await client.updateSettings(workspaceId, {
        agents: {
          writer: {
            command: roleDrafts.writer.command.trim(),
            args: splitArgs(roleDrafts.writer.argsText),
            provider: roleDrafts.writer.provider.trim() || undefined,
            model: roleDrafts.writer.model.trim() || undefined,
            effort: roleDrafts.writer.effort.trim() || undefined,
            trust: roleDrafts.writer.trust,
          },
          extractor: {
            command: roleDrafts.extractor.command.trim(),
            args: splitArgs(roleDrafts.extractor.argsText),
            provider: roleDrafts.extractor.provider.trim() || undefined,
            model: roleDrafts.extractor.model.trim() || undefined,
            effort: roleDrafts.extractor.effort.trim() || undefined,
            trust: roleDrafts.extractor.trust,
          },
          blind_reader: {
            command: roleDrafts.blind_reader.command.trim(),
            args: splitArgs(roleDrafts.blind_reader.argsText),
            provider: roleDrafts.blind_reader.provider.trim() || undefined,
            model: roleDrafts.blind_reader.model.trim() || undefined,
            effort: roleDrafts.blind_reader.effort.trim() || undefined,
            trust: roleDrafts.blind_reader.trust,
          },
        },
      });
      await onWorkspaceMutated();
      onNotify("success", "已保存 AI 代理配置。");
    } catch (err) {
      onNotify("error", `保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingAgents(false);
    }
  };

  const handleSaveVault = async () => {
    setSavingVault(true);
    try {
      const saved = await client.saveVault(workspaceId, vaultDraft);
      setVaultDraft(saved);
      onNotify("success", "已保存化名表。");
    } catch (err) {
      onNotify("error", `保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingVault(false);
    }
  };

  const handleRebuild = async () => {
    setRebuilding(true);
    try {
      await client.rebuildIndex(workspaceId);
      await onWorkspaceMutated();
      onNotify("success", "索引已重建。");
    } catch (err) {
      onNotify("error", `重建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRebuilding(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="设置" maxWidth={680}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <SegmentedControl<SettingsTabId>
          ariaLabel="设置分组"
          value={tab}
          onChange={setTab}
          options={[
            { value: "general", label: "常规" },
            { value: "agents", label: "AI 代理" },
            { value: "privacy", label: "化名保护" },
            { value: "advanced", label: "高级" },
          ]}
        />

        {tab === "general" ? (
          <div>
            <div className="studio-setting-row">
              <span style={{ fontWeight: 500 }}>纸面主题</span>
              <ThemeSwitcher value={theme} onChange={onThemeChange} />
            </div>

            <div className="studio-setting-row">
              <span style={{ fontWeight: 500 }}>作品体裁</span>
              <Select
                ariaLabel="作品体裁"
                value={workspaceConfig.genre}
                onChange={(v) => onGenreChange(v as GenreId)}
                options={[
                  { value: "long-fiction", label: "长篇小说" },
                  { value: "short-fiction", label: "短篇小说" },
                  { value: "essay", label: "随笔散文" },
                  { value: "diary", label: "私人日记" },
                ]}
              />
            </div>

            <div className="studio-setting-row">
              <div>
                <div style={{ fontWeight: 500 }}>视角隔离</div>
                <div style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
                  {workspaceConfig.transparencyMode === "authorial_irony"
                    ? "允许 AI 了解暗线以便埋伏笔"
                    : "仅向 AI 展示当前视角人物已知内容"}
                </div>
              </div>
              <SegmentedControl<TransparencyMode>
                ariaLabel="视角隔离"
                value={workspaceConfig.transparencyMode}
                onChange={onTransparencyChange}
                options={[
                  { value: "authorial_irony", label: "全知铺垫" },
                  { value: "strict_masking", label: "严格隔离" },
                ]}
              />
            </div>

            <div className="studio-setting-row">
              <span style={{ fontWeight: 500 }}>导出全书 Markdown</span>
              <Button
                variant="secondary"
                size="sm"
                icon={<Download size={13} />}
                loading={exporting}
                onClick={onExportMarkdown}
              >
                导出
              </Button>
            </div>

            <div className="studio-setting-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 500 }}>引擎连接</span>
                <SegmentedControl<"local" | "remote">
                  ariaLabel="服务端连接模式"
                  value={connEnabled ? "remote" : "local"}
                  onChange={(v) => {
                    const nextEnabled = v === "remote";
                    setConnEnabled(nextEnabled);
                    if (!nextEnabled && remoteConfig.enabled) {
                      onSaveRemoteConfig({ enabled: false, baseUrl: connUrl.trim(), authToken: connToken.trim() });
                    }
                  }}
                  options={[
                    { value: "local", label: isDesktop ? "内置本地引擎" : "当前同源服务" },
                    { value: "remote", label: "自定义远程服务" },
                  ]}
                />
              </div>
              {connEnabled ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="studio-grid-2">
                    <input
                      className="tb-input"
                      value={connUrl}
                      onChange={(e) => setConnUrl(e.target.value)}
                      placeholder="https://book.example.com"
                    />
                    <input
                      className="tb-input"
                      type="password"
                      value={connToken}
                      onChange={(e) => setConnToken(e.target.value)}
                      placeholder="访问 Token（可选）"
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!connUrl.trim()}
                      onClick={() => {
                        onSaveRemoteConfig({
                          enabled: true,
                          baseUrl: connUrl.trim(),
                          authToken: connToken.trim(),
                        });
                        onNotify("success", "已切换引擎连接。");
                      }}
                    >
                      保存并重连
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {tab === "agents" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="studio-setting-row" style={{ paddingTop: 0 }}>
              <div>
                <div style={{ fontWeight: 500 }}>运行后端</div>
                <div style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>
                  {availableAgents.length > 0
                    ? `已就绪：${availableAgents.map((a) => a.name).join(" / ")}`
                    : "未检测到预置 ACP 命令行"}
                </div>
              </div>
              <Select
                ariaLabel="运行后端"
                value={runtimeKey}
                onChange={onRuntimeChange}
                options={runtimeOptions}
              />
            </div>

            {(["writer", "extractor", "blind_reader"] as RoleKey[]).map((roleKey) => {
              const draft = roleDrafts[roleKey];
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
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <strong style={{ fontSize: 13 }}>{ROLE_LABELS[roleKey]}</strong>
                    {(harnessStatus?.discoveredAgents ?? []).length > 0 ? (
                      <Select
                        ariaLabel={`${ROLE_LABELS[roleKey]} 预设`}
                        value=""
                        onChange={(presetId) => {
                          const preset = harnessStatus?.discoveredAgents.find((a) => a.id === presetId);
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
                          { value: "", label: "套用预设…" },
                          ...(harnessStatus?.discoveredAgents ?? []).map((a) => ({
                            value: a.id,
                            label: `${a.name}${a.available ? "" : "（未安装）"}`,
                          })),
                        ]}
                      />
                    ) : null}
                  </div>
                  <div className="studio-grid-2">
                    <input
                      className="tb-input"
                      value={draft.command}
                      onChange={(e) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: { ...prev[roleKey], command: e.target.value },
                        }))
                      }
                      placeholder="命令（如 claude-code-acp / codex / fx）"
                    />
                    <input
                      className="tb-input"
                      value={draft.argsText}
                      onChange={(e) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: { ...prev[roleKey], argsText: e.target.value },
                        }))
                      }
                      placeholder="参数（如 acp）"
                    />
                  </div>
                  <div className="studio-grid-2">
                    <input
                      className="tb-input"
                      value={draft.provider}
                      onChange={(e) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: { ...prev[roleKey], provider: e.target.value },
                        }))
                      }
                      placeholder="Provider（可选）"
                    />
                    <input
                      className="tb-input"
                      value={draft.model}
                      onChange={(e) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [roleKey]: { ...prev[roleKey], model: e.target.value },
                        }))
                      }
                      placeholder="模型（可选）"
                    />
                  </div>
                </div>
              );
            })}

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button
                variant="primary"
                size="sm"
                icon={<Save size={13} />}
                loading={savingAgents}
                onClick={() => void handleSaveAgents()}
              >
                保存配置
              </Button>
            </div>
          </div>
        ) : null}

        {tab === "privacy" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8 }}>
              <input
                className="tb-input"
                value={newReal}
                onChange={(e) => setNewReal(e.target.value)}
                placeholder="真实名称"
              />
              <input
                className="tb-input"
                value={newAlias}
                onChange={(e) => setNewAlias(e.target.value)}
                placeholder="替换化名"
              />
              <Button
                variant="secondary"
                size="md"
                icon={<Plus size={14} />}
                disabled={!newReal.trim() || !newAlias.trim()}
                onClick={() => {
                  setVaultDraft((prev) => [
                    ...prev.filter((i) => i.realName !== newReal.trim()),
                    { realName: newReal.trim(), alias: newAlias.trim(), category: "person" },
                  ]);
                  setNewReal("");
                  setNewAlias("");
                }}
              >
                添加
              </Button>
            </div>

            {vaultDraft.length === 0 ? (
              <EmptyState title="暂无化名条目" />
            ) : (
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>真实名称</th>
                      <th>替换化名</th>
                      <th style={{ width: 40 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {vaultDraft.map((e) => (
                      <tr key={e.realName}>
                        <td>{e.realName}</td>
                        <td>
                          <Badge tone="gold" size="sm">
                            {e.alias}
                          </Badge>
                        </td>
                        <td>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setVaultDraft((prev) => prev.filter((i) => i.realName !== e.realName))
                            }
                          >
                            <Trash2 size={13} />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button variant="primary" size="sm" loading={savingVault} onClick={() => void handleSaveVault()}>
                保存化名表
              </Button>
            </div>
          </div>
        ) : null}

        {tab === "advanced" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="studio-setting-row" style={{ paddingTop: 0 }}>
              <span style={{ fontWeight: 500 }}>重建本地检索索引</span>
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={13} />}
                loading={rebuilding}
                onClick={() => void handleRebuild()}
              >
                重建索引
              </Button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>最近调用日志 ({traces.length})</span>
                {traces.length > 1 ? (
                  <Select
                    ariaLabel="选择日志"
                    value={selectedTrace?.traceId ?? ""}
                    onChange={(tid) => {
                      void client.getTrace(workspaceId, tid).then(setSelectedTrace).catch(() => {});
                    }}
                    options={traces.map((t) => ({
                      value: t.traceId,
                      label: `${t.taskKind} · ${t.compiledAt.slice(11, 19)}`,
                    }))}
                  />
                ) : null}
              </div>
              <TraceInspector trace={selectedTrace} />
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
};
