import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Compass,
  Cpu,
  Scale,
  X,
} from "lucide-react";
import { createTypibookClient } from "@typibook/client-sdk";
import type {
  EngineHealthResponse,
  GenreId,
  TransparencyMode,
  WorkspaceDetailResponse,
  WorkspaceSummary,
} from "@typibook/contracts";
import {
  applyTheme,
  isValidThemeId,
  type ThemeId,
} from "@typibook/design-tokens";
import {
  Badge,
  Button,
  EmptyState,
  SegmentedControl,
  Select,
  StatusPill,
  Tabs,
  ThemeSwitcher,
} from "@typibook/ui-kit";
import {
  ManuscriptScene,
  type RuntimeChoice,
} from "./scenes/ManuscriptScene";
import { MacroSandboxScene } from "./scenes/MacroSandboxScene";
import { LedgerVaultScene } from "./scenes/LedgerVaultScene";
import { HarnessTraceScene } from "./scenes/HarnessTraceScene";

type SceneId = "manuscript" | "macro" | "ledger" | "harness";

interface ToastMessage {
  tone: "info" | "success" | "error";
  text: string;
}

const THEME_STORAGE_KEY = "typibook.studio.theme";

function loadInitialTheme(): ThemeId {
  if (typeof window === "undefined") {
    return "rice-paper";
  }
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  return saved && isValidThemeId(saved) ? saved : "rice-paper";
}

function parseRuntimeKey(key: string): RuntimeChoice {
  if (key === "mock") {
    return { runtimeOverride: "mock" };
  }
  if (key.startsWith("fx:")) {
    return { runtimeOverride: "fx", model: key.slice(3) };
  }
  return { runtimeOverride: "fx", model: "gemini-3.5-flash-lite" };
}

export const App: React.FC = () => {
  const client = useMemo(() => createTypibookClient({ baseUrl: "" }), []);

  const [theme, setTheme] = useState<ThemeId>(loadInitialTheme);
  const [activeScene, setActiveScene] = useState<SceneId>("manuscript");
  const [health, setHealth] = useState<EngineHealthResponse | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>("");
  const [workspaceDetail, setWorkspaceDetail] =
    useState<WorkspaceDetailResponse | null>(null);

  const [runtimeKey, setRuntimeKey] = useState<string>("fx:gemini-3.5-flash-lite");
  const [jumpTraceId, setJumpTraceId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Sync theme to document root & localStorage
  useEffect(() => {
    applyTheme(theme);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  }, [theme]);

  const notify = useCallback(
    (tone: "info" | "success" | "error", text: string) => {
      setToast({ tone, text });
    },
    [],
  );

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadBootstrap = useCallback(async () => {
    try {
      const [h, wsList] = await Promise.all([
        client.getHealth(),
        client.listWorkspaces(),
      ]);
      setHealth(h);
      setApiError(null);
      setWorkspaces(wsList);

      if (!h.harness.fxAvailable) {
        setRuntimeKey("mock");
      } else if (h.harness.availableModels.length > 0) {
        const preferred = h.harness.availableModels.includes("gemini-3.5-flash-lite")
          ? "gemini-3.5-flash-lite"
          : h.harness.availableModels[0];
        setRuntimeKey(`fx:${preferred}`);
      }

      setActiveWorkspaceId((prev) => {
        if (prev && wsList.some((w) => w.id === prev)) {
          return prev;
        }
        return wsList[0]?.id ?? "";
      });
    } catch (err) {
      setApiError(err instanceof Error ? err.message : String(err));
    }
  }, [client]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const loadWorkspaceDetail = useCallback(
    async (wsId: string) => {
      if (!wsId) {
        setWorkspaceDetail(null);
        return;
      }
      try {
        const [detail, wsList] = await Promise.all([
          client.getWorkspace(wsId),
          client.listWorkspaces(),
        ]);
        setWorkspaceDetail(detail);
        setWorkspaces(wsList);
      } catch (err) {
        notify(
          "error",
          `加载工作区详情失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [client, notify],
  );

  useEffect(() => {
    if (activeWorkspaceId) {
      void loadWorkspaceDetail(activeWorkspaceId);
    }
  }, [activeWorkspaceId, loadWorkspaceDetail]);

  const handleWorkspaceMutated = useCallback(async () => {
    if (activeWorkspaceId) {
      await loadWorkspaceDetail(activeWorkspaceId);
    }
  }, [activeWorkspaceId, loadWorkspaceDetail]);

  const handleGenreChange = async (genre: GenreId) => {
    if (!activeWorkspaceId) {
      return;
    }
    try {
      await client.updateSettings(activeWorkspaceId, { genre });
      await loadWorkspaceDetail(activeWorkspaceId);
      notify("success", `已切换文类包为 ${genre}。`);
    } catch (err) {
      notify("error", `切换文类包失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleTransparencyChange = async (transparencyMode: TransparencyMode) => {
    if (!activeWorkspaceId) {
      return;
    }
    try {
      await client.updateSettings(activeWorkspaceId, { transparencyMode });
      await loadWorkspaceDetail(activeWorkspaceId);
      notify(
        "info",
        transparencyMode === "authorial_irony"
          ? "已切换为「宽进严验」：执笔代理了解作者暗线以铺设伏笔，由净室盲读防泄底。"
          : "已切换为「严格遮蔽」：执笔代理仅见当前视角人物可知信息。",
      );
    } catch (err) {
      notify(
        "error",
        `切换认知透明模式失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleRuntimeChange = async (nextKey: string) => {
    setRuntimeKey(nextKey);
    const parsed = parseRuntimeKey(nextKey);
    if (!activeWorkspaceId) {
      return;
    }
    try {
      await client.updateSettings(activeWorkspaceId, {
        model: parsed.model,
        useMockRuntime: parsed.runtimeOverride === "mock",
      });
      await loadWorkspaceDetail(activeWorkspaceId);
    } catch {
      // Keep local runtime override even if settings update fails
    }
  };

  const runtimeOptions = useMemo(() => {
    const models = new Set<string>([
      "gemini-3.5-flash-lite",
      "gemini-4-carbon",
      ...(health?.harness.availableModels ?? []),
    ]);
    const opts = Array.from(models).map((m) => ({
      value: `fx:${m}`,
      label: `fx · ${m}`,
    }));
    opts.push({ value: "mock", label: "Mock 离线演示" });
    return opts;
  }, [health]);

  const runtimeChoice = useMemo(() => parseRuntimeKey(runtimeKey), [runtimeKey]);

  const handleJumpToTrace = useCallback((traceId: string) => {
    setJumpTraceId(traceId);
    setActiveScene("harness");
  }, []);

  const summary = workspaceDetail?.summary;

  return (
    <div className="studio-shell">
      {/* Top Editorial Bar */}
      <header className="studio-topbar">
        <div className="studio-topbar-row">
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <div className="studio-brand">
              <span className="studio-seal" aria-hidden="true">
                墨
              </span>
              <div className="studio-wordmark">
                <span className="studio-wordmark-title">Typibook</span>
                <span className="studio-wordmark-sub">文学创作与认知编译工作台</span>
              </div>
            </div>

            {workspaces.length > 0 ? (
              <Select
                ariaLabel="切换工作区"
                value={activeWorkspaceId}
                onChange={setActiveWorkspaceId}
                options={workspaces.map((w) => ({
                  value: w.id,
                  label: `${w.name} (${w.documentCount}篇 · ${w.totalWords}字)`,
                }))}
              />
            ) : null}

            <StatusPill
              tone={apiError ? "danger" : health?.ok ? "success" : "warning"}
              pulse={!health && !apiError}
              label={
                apiError
                  ? "引擎未连接"
                  : health?.ok
                    ? `API 已连接 v${health.version}`
                    : "正在连接引擎…"
              }
              detail={
                health?.harness.fxAvailable
                  ? "fx ACP 就绪"
                  : health
                    ? "Mock 演示"
                    : undefined
              }
            />
          </div>

          <div className="studio-controls">
            {workspaceDetail ? (
              <>
                <Select
                  ariaLabel="文类包选择"
                  value={workspaceDetail.config.genre}
                  onChange={(v) => void handleGenreChange(v as GenreId)}
                  options={[
                    { value: "long-fiction", label: "长篇虚构 · long-fiction" },
                    { value: "short-fiction", label: "短篇小说 · short-fiction" },
                    { value: "essay", label: "随笔散文 · essay" },
                    { value: "diary", label: "私人日记 · diary" },
                  ]}
                />

                <SegmentedControl<TransparencyMode>
                  ariaLabel="叙事认知透明模式"
                  value={workspaceDetail.config.transparencyMode}
                  onChange={(mode) => void handleTransparencyChange(mode)}
                  options={[
                    {
                      value: "authorial_irony",
                      label: "宽进严验",
                      title: "执笔代理知晓全局暗线以精准埋伏笔，由净室盲读检验防泄底",
                    },
                    {
                      value: "strict_masking",
                      label: "严格遮蔽",
                      title: "物理级遮蔽当前视角角色未知的秘密与未来事实",
                    },
                  ]}
                />
              </>
            ) : null}

            <Select
              ariaLabel="运行时与模型选择"
              value={runtimeKey}
              onChange={(v) => void handleRuntimeChange(v)}
              options={runtimeOptions}
            />

            <ThemeSwitcher value={theme} onChange={setTheme} />
          </div>
        </div>

        {/* 4-Scene Editorial Navigation Bar */}
        <nav className="studio-nav-strip" aria-label="工作室场景切换">
          <Tabs<SceneId>
            value={activeScene}
            onChange={setActiveScene}
            items={[
              {
                id: "manuscript",
                label: "稿纸与审阅景",
                icon: <BookOpen size={14} />,
                badge: summary?.pendingProposals ?? 0,
              },
              {
                id: "macro",
                label: "全息大局沙盘景",
                icon: <Compass size={14} />,
              },
              {
                id: "ledger",
                label: "事实账本与隐私保险箱",
                icon: <Scale size={14} />,
                badge: summary?.activeDiagnostics ?? 0,
              },
              {
                id: "harness",
                label: "ACP 透视与 A/B 试写台",
                icon: <Cpu size={14} />,
              },
            ]}
          />

          {workspaceDetail ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, paddingRight: 4 }}>
              <Badge tone="neutral" size="sm">
                {workspaceDetail.genrePack.name}
              </Badge>
              <Badge tone="gold" size="sm">
                隐私：{workspaceDetail.config.privacy}
              </Badge>
            </div>
          ) : null}
        </nav>
      </header>

      {/* Main Active Scene */}
      {apiError ? (
        <div className="studio-page">
          <EmptyState
            icon={<Cpu size={20} />}
            title="无法连接到 Typibook 引擎服务"
            description={`请确认本地引擎已在 127.0.0.1:4320 启动（错误详情：${apiError}）。`}
            action={
              <Button variant="primary" onClick={() => void loadBootstrap()}>
                重新连接
              </Button>
            }
          />
        </div>
      ) : !workspaceDetail ? (
        <div className="studio-page">
          <EmptyState
            icon={<BookOpen size={20} />}
            title="正在展开书房工作区…"
            description="加载本地 Markdown 真源、双时态事实账本与文类包配置。"
          />
        </div>
      ) : (
        <>
          {activeScene === "manuscript" ? (
            <ManuscriptScene
              client={client}
              workspaceId={workspaceDetail.summary.id}
              documents={workspaceDetail.documents}
              runtimeChoice={runtimeChoice}
              enableBlindReader={workspaceDetail.genrePack.enableBlindReader}
              onNotify={notify}
              onWorkspaceMutated={handleWorkspaceMutated}
              onJumpToTrace={handleJumpToTrace}
            />
          ) : null}

          {activeScene === "macro" ? (
            <MacroSandboxScene
              client={client}
              workspaceId={workspaceDetail.summary.id}
              documents={workspaceDetail.documents}
              onNotify={notify}
            />
          ) : null}

          {activeScene === "ledger" ? (
            <LedgerVaultScene
              client={client}
              workspaceId={workspaceDetail.summary.id}
              onNotify={notify}
              onWorkspaceMutated={handleWorkspaceMutated}
            />
          ) : null}

          {activeScene === "harness" ? (
            <HarnessTraceScene
              client={client}
              workspaceId={workspaceDetail.summary.id}
              documents={workspaceDetail.documents}
              harnessStatus={health?.harness ?? null}
              initialTraceId={jumpTraceId}
              onNotify={notify}
              onWorkspaceMutated={handleWorkspaceMutated}
            />
          ) : null}
        </>
      )}

      {/* Subtle Editorial Toast */}
      {toast ? (
        <div className="studio-toast" data-tone={toast.tone} role="status">
          <span style={{ flex: 1 }}>{toast.text}</span>
          <button
            type="button"
            aria-label="关闭通知"
            onClick={() => setToast(null)}
            style={{
              border: "none",
              background: "transparent",
              color: "inherit",
              cursor: "pointer",
              padding: 0,
              display: "inline-flex",
            }}
          >
            <X size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
};
