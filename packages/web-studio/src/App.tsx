import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Compass,
  Cpu,
  Download,
  FolderPlus,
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
  WorkspaceWatchEvent,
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
  Modal,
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
  const [lastWatchEvent, setLastWatchEvent] = useState<WorkspaceWatchEvent | null>(null);
  const [liveWatchConnected, setLiveWatchConnected] = useState(false);

  // Create / Mount Workspace Modal state
  const [wsModalOpen, setWsModalOpen] = useState(false);
  const [wsModalMode, setWsModalMode] = useState<"init" | "mount">("init");
  const [wsRootPath, setWsRootPath] = useState("");
  const [wsName, setWsName] = useState("");
  const [wsGenre, setWsGenre] = useState<GenreId>("long-fiction");
  const [wsNorthStar, setWsNorthStar] = useState("");
  const [wsInitialChapter, setWsInitialChapter] = useState("");
  const [wsSubmitting, setWsSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);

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

  // Subscribe to external editor live-sync SSE events for the active workspace
  useEffect(() => {
    if (!activeWorkspaceId) {
      setLiveWatchConnected(false);
      return;
    }
    const controller = new AbortController();
    setLiveWatchConnected(false);

    void client
      .subscribeWorkspaceEvents(
        activeWorkspaceId,
        (event) => {
          if (event.type === "connected") {
            setLiveWatchConnected(true);
            return;
          }
          setLastWatchEvent(event);
          void loadWorkspaceDetail(activeWorkspaceId);
        },
        controller.signal,
      )
      .catch(() => {
        if (!controller.signal.aborted) {
          setLiveWatchConnected(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [client, activeWorkspaceId, loadWorkspaceDetail]);

  const handleWorkspaceMutated = useCallback(async () => {
    if (activeWorkspaceId) {
      await loadWorkspaceDetail(activeWorkspaceId);
    }
  }, [activeWorkspaceId, loadWorkspaceDetail]);

  const handleSubmitWorkspaceModal = async () => {
    if (!wsRootPath.trim()) {
      return;
    }
    setWsSubmitting(true);
    try {
      const detail =
        wsModalMode === "init"
          ? await client.initWorkspace({
              rootPath: wsRootPath.trim(),
              name: wsName.trim() || wsRootPath.trim().split(/[/\\]/).pop() || "新作品",
              genre: wsGenre,
              northStar: wsNorthStar.trim() || undefined,
              initialChapterTitle: wsInitialChapter.trim() || undefined,
            })
          : await client.mountWorkspace({
              rootPath: wsRootPath.trim(),
            });
      setWsModalOpen(false);
      setWsRootPath("");
      setWsName("");
      setWsNorthStar("");
      setWsInitialChapter("");
      const wsList = await client.listWorkspaces();
      setWorkspaces(wsList);
      setActiveWorkspaceId(detail.summary.id);
      setWorkspaceDetail(detail);
      notify(
        "success",
        wsModalMode === "init"
          ? `已初始化新书工作区「${detail.summary.name}」并开启本地热同步监听。`
          : `已挂载本地目录「${detail.summary.name}」并开启热同步监听。`,
      );
    } catch (err) {
      notify(
        "error",
        `${wsModalMode === "init" ? "新建" : "挂载"}工作区失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setWsSubmitting(false);
    }
  };

  const handleExportMarkdown = async () => {
    if (!activeWorkspaceId) {
      return;
    }
    setExporting(true);
    try {
      const res = await client.exportWorkspace(activeWorkspaceId, {
        includePrivate: false,
      });
      const blob = new Blob([res.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify(
        "success",
        `已导出纯净书稿合集 ${res.filename}（${res.documentCount} 篇 · ${res.totalWords} 字，已自动剔除私密段）。`,
      );
    } catch (err) {
      notify("error", `导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  };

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

            <Button
              variant="secondary"
              size="sm"
              icon={<FolderPlus size={13} />}
              onClick={() => setWsModalOpen(true)}
            >
              新建 / 挂载
            </Button>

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
              {liveWatchConnected ? (
                <Badge tone="success" size="sm">
                  外部热同步在线
                </Badge>
              ) : null}
              <Badge tone="neutral" size="sm">
                {workspaceDetail.genrePack.name}
              </Badge>
              <Badge tone="gold" size="sm">
                隐私：{workspaceDetail.config.privacy}
              </Badge>
              <Button
                variant="ghost"
                size="sm"
                icon={<Download size={13} />}
                loading={exporting}
                title="导出剔除私密块的纯净 Markdown 合集"
                onClick={() => void handleExportMarkdown()}
              >
                导出合集
              </Button>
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
              canRevertDocIds={workspaceDetail.canRevertDocIds}
              lastWatchEvent={lastWatchEvent}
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
              lastWatchEvent={lastWatchEvent}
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

      {/* Create / Mount Local Workspace Modal */}
      <Modal
        open={wsModalOpen}
        onClose={() => setWsModalOpen(false)}
        title="新建或挂载本地书稿目录"
        subtitle="纯文本 Markdown 目录即真相源，可与 Obsidian / VS Code / Typora 双开实时热同步"
        footer={
          <>
            <Button variant="ghost" onClick={() => setWsModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={wsSubmitting}
              disabled={!wsRootPath.trim() || (wsModalMode === "init" && !wsName.trim())}
              onClick={() => void handleSubmitWorkspaceModal()}
            >
              {wsModalMode === "init" ? "初始化并打开" : "挂载本地目录"}
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <SegmentedControl<"init" | "mount">
            ariaLabel="工作区操作模式"
            value={wsModalMode}
            onChange={setWsModalMode}
            options={[
              { value: "init", label: "新建作品目录" },
              { value: "mount", label: "挂载已有目录" },
            ]}
          />

          <div className="studio-form-field">
            <label className="studio-form-label">本地目录绝对路径 *</label>
            <input
              className="tb-input"
              value={wsRootPath}
              onChange={(e) => setWsRootPath(e.target.value)}
              placeholder="例如：/Users/you/Documents/my-novel"
            />
          </div>

          {wsModalMode === "init" ? (
            <>
              <div className="studio-grid-2">
                <div className="studio-form-field">
                  <label className="studio-form-label">作品名称 *</label>
                  <input
                    className="tb-input"
                    value={wsName}
                    onChange={(e) => setWsName(e.target.value)}
                    placeholder="例如：江南夜雨录"
                  />
                </div>
                <div className="studio-form-field">
                  <label className="studio-form-label">文类配置包</label>
                  <Select
                    ariaLabel="新书文类包"
                    value={wsGenre}
                    onChange={(v) => setWsGenre(v as GenreId)}
                    options={[
                      { value: "long-fiction", label: "长篇虚构 · long-fiction" },
                      { value: "short-fiction", label: "短篇小说 · short-fiction" },
                      { value: "essay", label: "随笔散文 · essay" },
                      { value: "diary", label: "私人日记 · diary" },
                    ]}
                  />
                </div>
              </div>

              <div className="studio-form-field">
                <label className="studio-form-label">首篇标题（可选）</label>
                <input
                  className="tb-input"
                  value={wsInitialChapter}
                  onChange={(e) => setWsInitialChapter(e.target.value)}
                  placeholder="例如：第一章 起笔"
                />
              </div>

              <div className="studio-form-field">
                <label className="studio-form-label">北极星主旨（可选）</label>
                <textarea
                  className="tb-textarea"
                  rows={3}
                  value={wsNorthStar}
                  onChange={(e) => setWsNorthStar(e.target.value)}
                  placeholder="用一两句话锚定整本书的气质、核心冲突或写作初衷…"
                />
              </div>
            </>
          ) : (
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--tb-ink-muted)", lineHeight: 1.6 }}>
              指向包含 <code>typibook.yaml</code> 或 <code>manuscript/</code> 的本地目录后，引擎将自动建立可重建索引并实时监听外部编辑器保存。
            </p>
          )}
        </div>
      </Modal>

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
