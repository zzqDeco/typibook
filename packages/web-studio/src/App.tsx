import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FilePlus2,
  Plus,
  Settings,
  X,
} from "lucide-react";
import { createTypibookClient } from "@typibook/client-sdk";
import type {
  AgentStreamEvent,
  CanonOverviewResponse,
  EngineHealthResponse,
  GenreId,
  ParsedDocument,
  Proposal,
  SecretTier,
  SymbolKind,
  TransparencyMode,
  UpsertCanonEntityRequest,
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
  Button,
  ClauseDiffViewer,
  EmptyState,
  ManuscriptSurface,
  Modal,
  Select,
} from "@typibook/ui-kit";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { AiChatPanel, type ChatMessage } from "./components/AiChatPanel";
import {
  CanonEditorSurface,
  type CanonSelection,
} from "./components/CanonEditorSurface";
import { SettingsModal, type SettingsTabId } from "./components/SettingsModal";
import {
  getDesktopBootstrap,
  isDesktopApp,
  loadRemoteConnectionConfig,
  pickNativeDirectory,
  saveNativeTextFile,
  saveRemoteConnectionConfig,
  type DesktopBootstrapInfo,
  type RemoteConnectionConfig,
} from "./desktop-bridge";

interface ToastMessage {
  tone: "info" | "success" | "error";
  text: string;
}

type CenterTarget =
  | { kind: "chapter"; docId: string }
  | { kind: "canon"; selection: CanonSelection };

const THEME_STORAGE_KEY = "typibook.studio.theme";

function loadInitialTheme(): ThemeId {
  if (typeof window === "undefined") return "rice-paper";
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  return saved && isValidThemeId(saved) ? saved : "rice-paper";
}

function parseRuntimeKey(key: string): {
  runtimeOverride: "acp" | "mock";
  model?: string;
} {
  if (key === "mock") return { runtimeOverride: "mock" };
  if (key === "acp:default" || key === "acp") return { runtimeOverride: "acp" };
  if (key.startsWith("acp:")) return { runtimeOverride: "acp", model: key.slice(4) };
  return { runtimeOverride: "acp" };
}

function nextChatId(): string {
  return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export const App: React.FC = () => {
  const desktopMode = useMemo(() => isDesktopApp(), []);
  const [desktopBootstrap, setDesktopBootstrap] = useState<DesktopBootstrapInfo | null>(null);
  const [desktopReady, setDesktopReady] = useState<boolean>(() => !isDesktopApp());
  const [remoteConfig, setRemoteConfig] = useState<RemoteConnectionConfig>(loadRemoteConnectionConfig);

  useEffect(() => {
    if (!desktopMode) return;
    let cancelled = false;
    void getDesktopBootstrap()
      .then((info) => {
        if (!cancelled) {
          setDesktopBootstrap(info);
          setDesktopReady(true);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setApiError(err instanceof Error ? err.message : String(err));
          setDesktopReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [desktopMode]);

  const client = useMemo(() => {
    if (remoteConfig.enabled && remoteConfig.baseUrl) {
      return createTypibookClient({
        baseUrl: remoteConfig.baseUrl,
        headers: remoteConfig.authToken
          ? { Authorization: `Bearer ${remoteConfig.authToken}` }
          : undefined,
      });
    }
    if (desktopBootstrap) {
      return createTypibookClient({
        baseUrl: desktopBootstrap.engineUrl,
        headers: desktopBootstrap.authToken
          ? { Authorization: `Bearer ${desktopBootstrap.authToken}` }
          : undefined,
      });
    }
    return createTypibookClient({ baseUrl: "" });
  }, [remoteConfig, desktopBootstrap]);

  const handleSaveRemoteConfig = useCallback((next: RemoteConnectionConfig) => {
    saveRemoteConnectionConfig(next);
    setRemoteConfig(next);
    setActiveWorkspaceId("");
  }, []);

  const [theme, setTheme] = useState<ThemeId>(loadInitialTheme);
  const [health, setHealth] = useState<EngineHealthResponse | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>("");
  const [workspaceDetail, setWorkspaceDetail] = useState<WorkspaceDetailResponse | null>(null);
  const [canon, setCanon] = useState<CanonOverviewResponse | null>(null);
  const [wsBusy, setWsBusy] = useState(false);

  // 3-column layout state
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [canonExpanded, setCanonExpanded] = useState(false);

  // Active center document (chapter or canon setting doc)
  const [centerTarget, setCenterTarget] = useState<CenterTarget | null>(null);
  const [doc, setDoc] = useState<ParsedDocument | null>(null);
  const [syncStatus, setSyncStatus] = useState<
    "synced" | "dirty" | "saving" | "external_synced"
  >("synced");
  const [isEditorDirty, setIsEditorDirty] = useState(false);
  const [pendingExternalEvent, setPendingExternalEvent] =
    useState<WorkspaceWatchEvent | null>(null);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [attachedSpanId, setAttachedSpanId] = useState<string | null>(null);

  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [canRevert, setCanRevert] = useState(false);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);

  // Right AI Chat state
  const [messagesByWs, setMessagesByWs] = useState<Record<string, ChatMessage[]>>({});
  const [chatBusy, setChatBusy] = useState(false);
  const [ignoredDiagIds, setIgnoredDiagIds] = useState<Set<string>>(() => new Set());
  const [resolvedConflictIds, setResolvedConflictIds] = useState<Set<string>>(() => new Set());
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Runtime & settings modal
  const [runtimeKey, setRuntimeKey] = useState<string>("acp:default");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>("general");
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // New Chapter Modal
  const [newChapterOpen, setNewChapterOpen] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState("");
  const [creatingChapter, setCreatingChapter] = useState(false);

  // New Setting Entity Modal
  const [newEntityOpen, setNewEntityOpen] = useState(false);
  const [newEntityName, setNewEntityName] = useState("");
  const [newEntityId, setNewEntityId] = useState("");
  const [newEntityKind, setNewEntityKind] = useState<SymbolKind>("character");
  const [newEntityTier, setNewEntityTier] = useState<SecretTier>("open");
  const [creatingEntity, setCreatingEntity] = useState(false);

  useEffect(() => {
    applyTheme(theme);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  }, [theme]);

  const notify = useCallback((tone: "info" | "success" | "error", text: string) => {
    setToast({ tone, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3800);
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
      setRuntimeKey(h.harness.acpAvailable ? "acp:default" : "mock");

      // Only auto-enter when exactly 1 workspace was explicitly mounted (e.g. --workspace flag)
      setActiveWorkspaceId((prev) => {
        if (prev && wsList.some((w) => w.id === prev)) return prev;
        return wsList.length === 1 ? wsList[0].id : "";
      });
    } catch (err) {
      setApiError(err instanceof Error ? err.message : String(err));
    }
  }, [client]);

  useEffect(() => {
    if (!desktopReady) return;
    void loadBootstrap();
  }, [desktopReady, loadBootstrap]);

  const loadWorkspaceDetail = useCallback(
    async (wsId: string) => {
      if (!wsId) {
        setWorkspaceDetail(null);
        setCanon(null);
        return;
      }
      try {
        const [detail, canonData, wsList, propsList] = await Promise.all([
          client.getWorkspace(wsId),
          client.getCanon(wsId),
          client.listWorkspaces(),
          client.listProposals(wsId),
        ]);
        setWorkspaceDetail(detail);
        setCanon(canonData);
        setWorkspaces(wsList);
        setProposals(propsList);

        const sorted = [...detail.documents].sort((a, b) => a.tick - b.tick);
        setCenterTarget((prev) => {
          if (prev?.kind === "canon") return prev;
          if (prev?.kind === "chapter" && sorted.some((d) => d.docId === prev.docId)) {
            return prev;
          }
          return sorted[0] ? { kind: "chapter", docId: sorted[0].docId } : null;
        });
      } catch (err) {
        notify("error", `加载作品失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [client, notify],
  );

  useEffect(() => {
    if (activeWorkspaceId) {
      setDoc(null);
      setSelectedSpanId(null);
      setAttachedSpanId(null);
      setCenterTarget(null);
      void loadWorkspaceDetail(activeWorkspaceId);
    } else {
      setWorkspaceDetail(null);
      setCanon(null);
      setDoc(null);
    }
  }, [activeWorkspaceId, loadWorkspaceDetail]);

  const activeDocId = centerTarget?.kind === "chapter" ? centerTarget.docId : "";

  const loadActiveDocument = useCallback(
    async (wsId: string, docId: string, markExternal = false) => {
      if (!wsId || !docId) {
        setDoc(null);
        return;
      }
      try {
        const [fetchedDoc, fetchedProposals] = await Promise.all([
          client.getDocument(wsId, docId),
          client.listProposals(wsId),
        ]);
        setDoc(fetchedDoc);
        setProposals(fetchedProposals);
        setSyncStatus(markExternal ? "external_synced" : "synced");
      } catch (err) {
        notify("error", `读取章节失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [client, notify],
  );

  useEffect(() => {
    if (activeWorkspaceId && activeDocId) {
      setPendingExternalEvent(null);
      setAttachedSpanId(null);
      void loadActiveDocument(activeWorkspaceId, activeDocId);
    }
  }, [activeWorkspaceId, activeDocId, loadActiveDocument]);

  useEffect(() => {
    setCanRevert(Boolean(activeDocId && workspaceDetail?.canRevertDocIds?.includes(activeDocId)));
  }, [activeDocId, workspaceDetail]);

  // Live external file-sync SSE
  useEffect(() => {
    if (!activeWorkspaceId) return;
    const controller = new AbortController();
    void client
      .subscribeWorkspaceEvents(
        activeWorkspaceId,
        (event) => {
          if (event.type === "connected") return;
          void loadWorkspaceDetail(activeWorkspaceId);
          if (event.type === "document_updated" && event.docId === activeDocId) {
            if (isEditorDirty) {
              setPendingExternalEvent(event);
            } else {
              void loadActiveDocument(activeWorkspaceId, activeDocId, true);
            }
          }
        },
        controller.signal,
      )
      .catch(() => {});
    return () => controller.abort();
  }, [client, activeWorkspaceId, activeDocId, isEditorDirty, loadWorkspaceDetail, loadActiveDocument]);

  const handleWorkspaceMutated = useCallback(async () => {
    if (activeWorkspaceId) {
      await loadWorkspaceDetail(activeWorkspaceId);
    }
  }, [activeWorkspaceId, loadWorkspaceDetail]);

  const handleCreateWorkspace = async (input: {
    rootPath: string;
    name: string;
    genre: GenreId;
    initialChapterTitle?: string;
  }) => {
    setWsBusy(true);
    try {
      const detail = await client.initWorkspace(input);
      const wsList = await client.listWorkspaces();
      setWorkspaces(wsList);
      setActiveWorkspaceId(detail.summary.id);
    } catch (err) {
      notify("error", `创建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWsBusy(false);
    }
  };

  const handleMountWorkspace = async (rootPath: string) => {
    setWsBusy(true);
    try {
      const detail = await client.mountWorkspace({ rootPath });
      const wsList = await client.listWorkspaces();
      setWorkspaces(wsList);
      setActiveWorkspaceId(detail.summary.id);
    } catch (err) {
      notify("error", `打开失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWsBusy(false);
    }
  };

  const handleCloseWorkspace = async (wsId: string) => {
    try {
      await client.closeWorkspace(wsId);
      const wsList = await client.listWorkspaces();
      setWorkspaces(wsList);
      if (activeWorkspaceId === wsId) {
        setActiveWorkspaceId("");
      }
    } catch (err) {
      notify("error", `关闭失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveRawText = async (nextRawText: string) => {
    if (!activeWorkspaceId || !activeDocId) return;
    setSyncStatus("saving");
    try {
      const updated = await client.saveDocument(activeWorkspaceId, activeDocId, {
        rawText: nextRawText,
      });
      setDoc(updated);
      setSyncStatus("synced");
      await handleWorkspaceMutated();
    } catch (err) {
      setSyncStatus("dirty");
      notify("error", `保存失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleToggleLock = async (spanId: string, nextLocked: boolean) => {
    if (!activeWorkspaceId || !activeDocId) return;
    try {
      const updated = await client.toggleSpanMeta(activeWorkspaceId, activeDocId, {
        spanId,
        lockedByHuman: nextLocked,
      });
      setDoc(updated);
    } catch (err) {
      notify("error", `操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAddKeepSpan = async (spanId: string, phrase: string) => {
    if (!activeWorkspaceId || !activeDocId) return;
    try {
      const updated = await client.toggleSpanMeta(activeWorkspaceId, activeDocId, {
        spanId,
        addKeepSpan: phrase,
      });
      setDoc(updated);
    } catch (err) {
      notify("error", `操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRemoveKeepSpan = async (spanId: string, phrase: string) => {
    if (!activeWorkspaceId || !activeDocId) return;
    try {
      const updated = await client.toggleSpanMeta(activeWorkspaceId, activeDocId, {
        spanId,
        removeKeepSpan: phrase,
      });
      setDoc(updated);
    } catch (err) {
      notify("error", `操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAcceptProposal = async (proposalId: string, selectedHunkIds?: string[]) => {
    if (!activeWorkspaceId) return;
    setBusyProposalId(proposalId);
    try {
      const res = await client.acceptProposal(activeWorkspaceId, proposalId, {
        selectedHunkIds,
      });
      if (res.document && res.document.meta.docId === activeDocId) {
        setDoc(res.document);
      } else if (activeDocId) {
        await loadActiveDocument(activeWorkspaceId, activeDocId);
      }
      setCanRevert(res.canRevert);
      setProposals(await client.listProposals(activeWorkspaceId));
      await handleWorkspaceMutated();
      notify("success", "已采纳修改。");
    } catch (err) {
      notify("error", `采纳失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleRejectProposal = async (proposalId: string) => {
    if (!activeWorkspaceId) return;
    setBusyProposalId(proposalId);
    try {
      await client.rejectProposal(activeWorkspaceId, proposalId);
      setProposals((prev) =>
        prev.map((p) => (p.id === proposalId ? { ...p, status: "rejected" } : p)),
      );
      await handleWorkspaceMutated();
    } catch (err) {
      notify("error", `操作失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleRevertDocument = async () => {
    if (!activeWorkspaceId || !activeDocId) return;
    try {
      const reverted = await client.revertDocument(activeWorkspaceId, activeDocId);
      setDoc(reverted);
      setCanRevert(false);
      setProposals(await client.listProposals(activeWorkspaceId));
      await handleWorkspaceMutated();
      notify("success", "已撤回上一轮修改。");
    } catch (err) {
      notify("error", `撤回失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleExportMarkdown = useCallback(async () => {
    if (!activeWorkspaceId) return;
    setExporting(true);
    try {
      const res = await client.exportWorkspace(activeWorkspaceId, { includePrivate: false });
      if (desktopMode) {
        const saved = await saveNativeTextFile(res.filename, res.markdown);
        if (saved?.saved) {
          notify("success", `已导出至 ${saved.path ?? res.filename}`);
        }
        return;
      }
      const blob = new Blob([res.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify("success", `已导出 ${res.filename}`);
    } catch (err) {
      notify("error", `导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  }, [activeWorkspaceId, client, desktopMode, notify]);

  // Chat helpers
  const messages = messagesByWs[activeWorkspaceId] ?? [];

  const updateWorkspaceMessages = useCallback(
    (wsId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => {
      setMessagesByWs((prev) => ({
        ...prev,
        [wsId]: updater(prev[wsId] ?? []),
      }));
    },
    [],
  );

  const runtimeChoice = useMemo(() => parseRuntimeKey(runtimeKey), [runtimeKey]);

  const runChatReview = async (userText = "检查本章有没有前后矛盾或套话") => {
    if (!activeWorkspaceId || !activeDocId || chatBusy) return;
    const wsId = activeWorkspaceId;
    const userMsgId = nextChatId();
    const aiMsgId = nextChatId();
    updateWorkspaceMessages(wsId, (prev) => [
      ...prev,
      { id: userMsgId, role: "user", text: userText },
      { id: aiMsgId, role: "assistant", text: "正在审校本章…", streaming: true },
    ]);
    setChatBusy(true);
    try {
      const res = await client.runCheckpoint(wsId, {
        docId: activeDocId,
        runtimeOverride: runtimeChoice.runtimeOverride,
        model: runtimeChoice.model,
      });
      const summaryParts: string[] = [];
      if (res.diagnostics.length === 0 && res.conflictProposals.length === 0) {
        summaryParts.push("本章未发现明显矛盾或套话问题。");
      } else {
        if (res.conflictProposals.length > 0) {
          summaryParts.push(`发现 ${res.conflictProposals.length} 处与前文设定存在出入`);
        }
        if (res.diagnostics.length > 0) {
          summaryParts.push(`整理出 ${res.diagnostics.length} 条修改建议`);
        }
      }
      updateWorkspaceMessages(wsId, (prev) =>
        prev.map((m) =>
          m.id === aiMsgId
            ? {
                ...m,
                streaming: false,
                text: `${summaryParts.join("，")}。`,
                diagnostics: res.diagnostics,
                conflicts: res.conflictProposals,
              }
            : m,
        ),
      );
      await handleWorkspaceMutated();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateWorkspaceMessages(wsId, (prev) =>
        prev.map((m) => (m.id === aiMsgId ? { ...m, streaming: false, text: "", error: msg } : m)),
      );
    } finally {
      setChatBusy(false);
    }
  };

  const runChatBlindRead = async (userText = "帮我测一下当前悬念有没有提前泄底") => {
    if (!activeWorkspaceId || !activeDocId || chatBusy) return;
    const wsId = activeWorkspaceId;
    const userMsgId = nextChatId();
    const aiMsgId = nextChatId();
    const customQuestion =
      userText.length > 10 && !userText.includes("测一下当前悬念") ? userText : undefined;

    updateWorkspaceMessages(wsId, (prev) => [
      ...prev,
      { id: userMsgId, role: "user", text: userText },
      { id: aiMsgId, role: "assistant", text: "正在进行无设定盲读…", streaming: true },
    ]);
    setChatBusy(true);
    try {
      const res = await client.runBlindReader(wsId, {
        docId: activeDocId,
        question: customQuestion,
        runtimeOverride: runtimeChoice.runtimeOverride,
        model: runtimeChoice.model,
      });
      updateWorkspaceMessages(wsId, (prev) =>
        prev.map((m) =>
          m.id === aiMsgId
            ? {
                ...m,
                streaming: false,
                text: res.guess.leakedEarly
                  ? "盲读试读者已从前文线索猜出了底牌，建议收敛过于直白的暗示："
                  : "盲读试读者暂未猜出底牌，当前悬念隐藏得比较稳妥：",
                blindGuess: res.guess,
              }
            : m,
        ),
      );
      await handleWorkspaceMutated();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateWorkspaceMessages(wsId, (prev) =>
        prev.map((m) => (m.id === aiMsgId ? { ...m, streaming: false, text: "", error: msg } : m)),
      );
    } finally {
      setChatBusy(false);
    }
  };

  const handleSendChat = async (text: string) => {
    if (!activeWorkspaceId || !doc || chatBusy) return;

    const enableBlindReader = workspaceDetail?.genrePack.enableBlindReader ?? false;
    if (/^(审校|检查本章|体检|查错|找矛盾|帮我检查)/.test(text) && !/(改|润色|重写|续写)/.test(text)) {
      await runChatReview(text);
      return;
    }
    if (enableBlindReader && /^(盲读|测悬念|防泄底|读者能猜)/.test(text)) {
      await runChatBlindRead(text);
      return;
    }

    const wsId = activeWorkspaceId;
    const attached = attachedSpanId
      ? doc.spans.find((s) => s.spanId === attachedSpanId) ?? null
      : null;
    const wantsContinue = /(续写|接着写|往下写|后面接|加一段)/.test(text);
    const mode: "replace" | "insert_after" =
      attached && !wantsContinue ? "replace" : "insert_after";
    const lastSpan = doc.spans[doc.spans.length - 1];
    const targetSpanId = attached?.spanId ?? lastSpan?.spanId;

    const userMsgId = nextChatId();
    const aiMsgId = nextChatId();

    updateWorkspaceMessages(wsId, (prev) => [
      ...prev,
      {
        id: userMsgId,
        role: "user",
        text,
        quotedSpanText: attached?.text,
      },
      {
        id: aiMsgId,
        role: "assistant",
        text: "",
        thought: "",
        streaming: true,
        proposalIds: [],
      },
    ]);

    setChatBusy(true);
    try {
      const result = await client.streamWriterTask(
        wsId,
        {
          docId: doc.meta.docId,
          instruction: text,
          targetSpanId,
          mode,
          model: runtimeChoice.model,
          runtimeOverride: runtimeChoice.runtimeOverride,
        },
        (event: AgentStreamEvent) => {
          if (event.type === "thought") {
            updateWorkspaceMessages(wsId, (prev) =>
              prev.map((m) =>
                m.id === aiMsgId ? { ...m, thought: `${m.thought ?? ""}${event.text}` } : m,
              ),
            );
          } else if (event.type === "message_chunk") {
            updateWorkspaceMessages(wsId, (prev) =>
              prev.map((m) =>
                m.id === aiMsgId ? { ...m, text: `${m.text}${event.text}` } : m,
              ),
            );
          } else if (event.type === "proposal_ready") {
            setProposals((prev) => [
              event.proposal,
              ...prev.filter((p) => p.id !== event.proposal.id),
            ]);
            updateWorkspaceMessages(wsId, (prev) =>
              prev.map((m) =>
                m.id === aiMsgId
                  ? {
                      ...m,
                      proposalIds: [...(m.proposalIds ?? []), event.proposal.id],
                    }
                  : m,
              ),
            );
          } else if (event.type === "error") {
            updateWorkspaceMessages(wsId, (prev) =>
              prev.map((m) => (m.id === aiMsgId ? { ...m, error: event.message } : m)),
            );
          }
        },
      );

      setProposals(await client.listProposals(wsId));
      await handleWorkspaceMutated();

      updateWorkspaceMessages(wsId, (prev) =>
        prev.map((m) => {
          if (m.id !== aiMsgId) return m;
          const hasProps = (m.proposalIds?.length ?? 0) > 0;
          const fallbackText =
            !m.text.trim() && !m.error
              ? hasProps
                ? "已生成修改建议，可在下方或正文对应位置直接采纳。"
                : "已处理完成。"
              : m.text;
          return { ...m, streaming: false, text: fallbackText };
        }),
      );

      if (result.proposals.length > 0 && attachedSpanId) {
        setAttachedSpanId(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateWorkspaceMessages(wsId, (prev) =>
        prev.map((m) => (m.id === aiMsgId ? { ...m, streaming: false, error: msg } : m)),
      );
    } finally {
      setChatBusy(false);
    }
  };

  const handleFocusInChat = useCallback((spanId?: string) => {
    setRightOpen(true);
    if (spanId) {
      setSelectedSpanId(spanId);
      setAttachedSpanId(spanId);
    }
    window.setTimeout(() => {
      chatInputRef.current?.focus();
    }, 30);
  }, []);

  const handleLocateSpan = useCallback(
    (spanId: string) => {
      if (centerTarget?.kind !== "chapter" && doc) {
        setCenterTarget({ kind: "chapter", docId: doc.meta.docId });
      }
      setSelectedSpanId(spanId);
      window.setTimeout(() => {
        const el = document.querySelector(`[data-span-id="${spanId}"]`);
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 40);
    },
    [centerTarget, doc],
  );

  const handleCreateChapter = async () => {
    if (!activeWorkspaceId || !newChapterTitle.trim()) return;
    setCreatingChapter(true);
    try {
      const created = await client.createDocument(activeWorkspaceId, {
        title: newChapterTitle.trim(),
      });
      setNewChapterOpen(false);
      setNewChapterTitle("");
      await handleWorkspaceMutated();
      setCenterTarget({ kind: "chapter", docId: created.meta.docId });
    } catch (err) {
      notify("error", `新建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreatingChapter(false);
    }
  };

  const handleCreateEntity = async () => {
    if (!activeWorkspaceId || !newEntityName.trim()) return;
    const rawId =
      newEntityId.trim() ||
      newEntityName
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "-");
    setCreatingEntity(true);
    try {
      const updated = await client.upsertCanonEntity(activeWorkspaceId, {
        id: rawId,
        name: newEntityName.trim(),
        kind: newEntityKind,
        secretTier: newEntityTier,
      });
      setCanon(updated);
      setCanonExpanded(true);
      setNewEntityOpen(false);
      setNewEntityName("");
      setNewEntityId("");
      const created = updated.entities.find((e) => e.name === newEntityName.trim());
      if (created) {
        setCenterTarget({ kind: "canon", selection: { kind: "entity", entityId: created.id } });
      }
      await handleWorkspaceMutated();
    } catch (err) {
      notify("error", `创建设定失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreatingEntity(false);
    }
  };

  const handleSaveCanonDocs = async (patch: {
    northStarMarkdown?: string;
    styleMarkdown?: string;
  }) => {
    if (!activeWorkspaceId) return;
    const updated = await client.saveCanonDocs(activeWorkspaceId, patch);
    setCanon(updated);
    await handleWorkspaceMutated();
    notify("success", "已保存设定。");
  };

  const handleSaveCanonEntity = async (req: UpsertCanonEntityRequest) => {
    if (!activeWorkspaceId) return;
    const updated = await client.upsertCanonEntity(activeWorkspaceId, req);
    setCanon(updated);
    await handleWorkspaceMutated();
    notify("success", "已保存设定。");
  };

  const handleDeleteCanonEntity = async (entityId: string) => {
    if (!activeWorkspaceId) return;
    const updated = await client.deleteCanonEntity(activeWorkspaceId, entityId);
    setCanon(updated);
    const firstDoc = workspaceDetail?.documents[0];
    setCenterTarget(firstDoc ? { kind: "chapter", docId: firstDoc.docId } : null);
    await handleWorkspaceMutated();
    notify("success", "已删除设定。");
  };

  const runtimeOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [
      { value: "acp:default", label: "本地 ACP 代理" },
    ];
    for (const m of health?.harness.availableModels ?? []) {
      opts.push({ value: `acp:${m}`, label: `ACP · ${m}` });
    }
    opts.push({ value: "mock", label: "离线演示" });
    return opts;
  }, [health]);

  const proposalsById = useMemo(() => {
    const map = new Map<string, Proposal>();
    for (const p of proposals) map.set(p.id, p);
    return map;
  }, [proposals]);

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
      for (const p of list) inlineIds.add(p.id);
    }
    return docPendingProposals.filter((p) => !inlineIds.has(p.id));
  }, [docPendingProposals, proposalsByReplaceSpan]);

  const sortedDocs = useMemo(
    () => [...(workspaceDetail?.documents ?? [])].sort((a, b) => a.tick - b.tick),
    [workspaceDetail],
  );

  const attachedSpan = useMemo(() => {
    if (!attachedSpanId || !doc) return null;
    const found = doc.spans.find((s) => s.spanId === attachedSpanId);
    return found ? { spanId: found.spanId, text: found.text } : null;
  }, [attachedSpanId, doc]);

  // Waiting for desktop sidecar startup (<100ms)
  if (!desktopReady) {
    return (
      <div className="studio-welcome">
        <EmptyState title="正在启动本地写作引擎…" />
      </div>
    );
  }

  // Error fallback
  if (apiError) {
    return (
      <div className="studio-welcome">
        <EmptyState
          title="未连接到本地写作服务"
          description={apiError}
          action={
            <Button variant="primary" onClick={() => void loadBootstrap()}>
              重试
            </Button>
          }
        />
      </div>
    );
  }

  // State 0: Clean Welcome / Open Book Screen (when no book is active)
  if (!activeWorkspaceId || !workspaceDetail) {
    return (
      <>
        <WelcomeScreen
          workspaces={workspaces}
          examples={health?.examples ?? []}
          busy={wsBusy}
          isDesktop={desktopMode}
          remoteConfig={remoteConfig}
          onSaveRemoteConfig={handleSaveRemoteConfig}
          onPickDirectory={desktopMode ? pickNativeDirectory : undefined}
          onSelectWorkspace={setActiveWorkspaceId}
          onCloseWorkspace={handleCloseWorkspace}
          onCreateWorkspace={handleCreateWorkspace}
          onMountWorkspace={handleMountWorkspace}
        />
        {toast ? (
          <div className="studio-toast" data-tone={toast.tone} role="status">
            <span style={{ flex: 1 }}>{toast.text}</span>
            <button
              type="button"
              aria-label="关闭通知"
              onClick={() => setToast(null)}
              style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", padding: 0, display: "inline-flex" }}
            >
              <X size={14} />
            </button>
          </div>
        ) : null}
      </>
    );
  }

  // State 1: Pure 3-Column Writer Studio [轻量左栏目录] | [中间文章] | [右侧 AI 对话栏]
  return (
    <>
      <div
        className="studio-frame"
        data-left={leftOpen ? "true" : "false"}
        data-right={rightOpen ? "true" : "false"}
      >
        {/* Left: Lightweight Directory */}
        {leftOpen ? (
          <aside className="studio-rail" aria-label="目录">
            <div className="studio-rail-head">
              <button
                type="button"
                className="studio-book-btn"
                title="切换作品"
                onClick={() => setActiveWorkspaceId("")}
              >
                <ChevronLeft size={14} style={{ color: "var(--tb-ink-muted)", flexShrink: 0 }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  {workspaceDetail.summary.name}
                </span>
              </button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="新建章节"
                title="新建章节"
                icon={<FilePlus2 size={14} />}
                onClick={() => setNewChapterOpen(true)}
              />
            </div>

            <div className="studio-rail-scroll">
              <div>
                <div className="studio-rail-section-head">
                  <span>正文</span>
                </div>
                <div className="studio-rail-list">
                  {sortedDocs.map((item) => {
                    const active =
                      centerTarget?.kind === "chapter" && centerTarget.docId === item.docId;
                    return (
                      <button
                        key={item.docId}
                        type="button"
                        className="studio-rail-item"
                        data-active={active ? "true" : "false"}
                        onClick={() => setCenterTarget({ kind: "chapter", docId: item.docId })}
                      >
                        {item.title}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="studio-rail-section-head">
                  <button
                    type="button"
                    className="studio-rail-toggle"
                    onClick={() => setCanonExpanded((v) => !v)}
                  >
                    {canonExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span>设定</span>
                  </button>
                  <button
                    type="button"
                    className="studio-rail-toggle"
                    title="新建设定"
                    onClick={() => setNewEntityOpen(true)}
                  >
                    <Plus size={12} />
                  </button>
                </div>

                {canonExpanded ? (
                  <div className="studio-rail-list">
                    <button
                      type="button"
                      className="studio-rail-item"
                      data-active={
                        centerTarget?.kind === "canon" &&
                        centerTarget.selection.kind === "north_star"
                          ? "true"
                          : "false"
                      }
                      onClick={() =>
                        setCenterTarget({ kind: "canon", selection: { kind: "north_star" } })
                      }
                    >
                      作品主旨
                    </button>
                    <button
                      type="button"
                      className="studio-rail-item"
                      data-active={
                        centerTarget?.kind === "canon" && centerTarget.selection.kind === "style"
                          ? "true"
                          : "false"
                      }
                      onClick={() =>
                        setCenterTarget({ kind: "canon", selection: { kind: "style" } })
                      }
                    >
                      文风与忌词
                    </button>
                    {(canon?.entities ?? []).map((ent) => {
                      const active =
                        centerTarget?.kind === "canon" &&
                        centerTarget.selection.kind === "entity" &&
                        centerTarget.selection.entityId === ent.id;
                      return (
                        <button
                          key={ent.id}
                          type="button"
                          className="studio-rail-item"
                          data-active={active ? "true" : "false"}
                          onClick={() =>
                            setCenterTarget({
                              kind: "canon",
                              selection: { kind: "entity", entityId: ent.id },
                            })
                          }
                        >
                          {ent.name}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="studio-rail-footer">
              <Button
                variant="ghost"
                size="sm"
                icon={<Settings size={13} />}
                onClick={() => {
                  setSettingsTab("general");
                  setSettingsOpen(true);
                }}
              >
                设置
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="导出全书"
                title="导出全书 Markdown"
                icon={<Download size={13} />}
                loading={exporting}
                onClick={() => void handleExportMarkdown()}
              />
            </div>
          </aside>
        ) : null}

        {/* Center: Pure Article */}
        <main className="studio-center">
          {centerTarget?.kind === "canon" && canon ? (
            <CanonEditorSurface
              selection={centerTarget.selection}
              canon={canon}
              sidebarOpen={leftOpen}
              onToggleSidebar={() => setLeftOpen((v) => !v)}
              chatOpen={rightOpen}
              onToggleChat={() => setRightOpen((v) => !v)}
              onSaveDocs={handleSaveCanonDocs}
              onSaveEntity={handleSaveCanonEntity}
              onDeleteEntity={handleDeleteCanonEntity}
            />
          ) : doc ? (
            <ManuscriptSurface
              docKey={doc.meta.docId}
              title={doc.meta.title}
              pov={doc.meta.frontmatter.pov}
              timeExpr={doc.meta.frontmatter.time_expr}
              rawText={doc.rawText}
              wordCount={doc.meta.wordCount}
              syncStatus={syncStatus}
              selectedSpanId={selectedSpanId}
              canRevert={canRevert}
              onRevert={() => void handleRevertDocument()}
              sidebarOpen={leftOpen}
              onToggleSidebar={() => setLeftOpen((v) => !v)}
              drawerOpen={rightOpen}
              onToggleDrawer={() => setRightOpen((v) => !v)}
              onDirtyChange={setIsEditorDirty}
              onFocusInChat={handleFocusInChat}
              externalUpdateBanner={
                pendingExternalEvent ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "8px 12px",
                      borderRadius: "var(--tb-radius-sm)",
                      border: "1px solid var(--tb-warning)",
                      background: "var(--tb-warning-soft)",
                      color: "var(--tb-warning)",
                      fontSize: 12.5,
                    }}
                  >
                    <span>文件已在外部更新，当前未保存草稿已保留。</span>
                    <div style={{ display: "inline-flex", gap: 6 }}>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setPendingExternalEvent(null);
                          setIsEditorDirty(false);
                          void loadActiveDocument(activeWorkspaceId, doc.meta.docId, true);
                        }}
                      >
                        载入新版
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
                startOffset: s.startOffset,
                endOffset: s.endOffset,
                isPrivate: s.isPrivate,
                lockedByHuman: s.lockedByHuman,
                keepSpans: s.keepSpans,
              }))}
              onSelectSpan={setSelectedSpanId}
              onSaveRawText={handleSaveRawText}
              onToggleHumanLock={(spanId, locked) => void handleToggleLock(spanId, locked)}
              onAddKeepSpan={(spanId, phrase) => void handleAddKeepSpan(spanId, phrase)}
              onRemoveKeepSpan={(spanId, phrase) => void handleRemoveKeepSpan(spanId, phrase)}
              renderAfterSpan={(spanId) => {
                const spanProposals = proposalsByReplaceSpan.get(spanId);
                if (!spanProposals || spanProposals.length === 0) return null;
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, margin: "6px 0 10px" }}>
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
            <div style={{ paddingTop: 120 }}>
              <EmptyState
                title="还没有章节"
                action={
                  <Button variant="primary" onClick={() => setNewChapterOpen(true)}>
                    新建第一章
                  </Button>
                }
              />
            </div>
          )}
        </main>

        {/* Right: AI Chat Panel */}
        {rightOpen ? (
          <AiChatPanel
            doc={doc}
            attachedSpan={attachedSpan}
            onClearAttachedSpan={() => setAttachedSpanId(null)}
            messages={messages}
            busy={chatBusy}
            runtimeBadge={runtimeChoice.runtimeOverride === "mock" ? "演示" : "ACP"}
            enableBlindReader={workspaceDetail.genrePack.enableBlindReader}
            proposalsById={proposalsById}
            ignoredDiagIds={ignoredDiagIds}
            resolvedConflictIds={resolvedConflictIds}
            busyProposalId={busyProposalId}
            inputRef={chatInputRef}
            onSendMessage={(t) => void handleSendChat(t)}
            onQuickReview={() => void runChatReview()}
            onQuickBlindRead={() => void runChatBlindRead()}
            onClearChat={() => updateWorkspaceMessages(activeWorkspaceId, () => [])}
            onOpenAgentSettings={() => {
              setSettingsTab("agents");
              setSettingsOpen(true);
            }}
            onAcceptProposal={(id) => void handleAcceptProposal(id)}
            onRejectProposal={(id) => void handleRejectProposal(id)}
            onLocateSpan={handleLocateSpan}
            onIgnoreDiagnostic={(diagId) => {
              void client
                .ignoreDiagnostic(activeWorkspaceId, diagId, { rationale: "有意保留" })
                .then(() => {
                  setIgnoredDiagIds((prev) => new Set(prev).add(diagId));
                })
                .catch(() => {});
            }}
            onResolveConflict={(propId, resolution) => {
              void client
                .resolveConflict(activeWorkspaceId, propId, { resolution })
                .then(() => {
                  setResolvedConflictIds((prev) => new Set(prev).add(propId));
                  void handleWorkspaceMutated();
                })
                .catch(() => {});
            }}
          />
        ) : null}
      </div>

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        client={client}
        workspaceId={activeWorkspaceId}
        workspaceConfig={workspaceDetail.config}
        harnessStatus={health?.harness ?? null}
        theme={theme}
        onThemeChange={setTheme}
        runtimeKey={runtimeKey}
        runtimeOptions={runtimeOptions}
        onRuntimeChange={(k) => {
          setRuntimeKey(k);
          const parsed = parseRuntimeKey(k);
          void client
            .updateSettings(activeWorkspaceId, {
              model: parsed.model,
              useMockRuntime: parsed.runtimeOverride === "mock",
            })
            .then(() => handleWorkspaceMutated())
            .catch(() => {});
        }}
        onGenreChange={(genre) => {
          void client
            .updateSettings(activeWorkspaceId, { genre })
            .then(() => handleWorkspaceMutated())
            .catch(() => {});
        }}
        onTransparencyChange={(transparencyMode) => {
          void client
            .updateSettings(activeWorkspaceId, { transparencyMode })
            .then(() => handleWorkspaceMutated())
            .catch(() => {});
        }}
        onExportMarkdown={() => void handleExportMarkdown()}
        exporting={exporting}
        isDesktop={desktopMode}
        remoteConfig={remoteConfig}
        onSaveRemoteConfig={handleSaveRemoteConfig}
        onNotify={notify}
        onWorkspaceMutated={handleWorkspaceMutated}
      />

      {/* New Chapter Modal */}
      <Modal
        open={newChapterOpen}
        onClose={() => setNewChapterOpen(false)}
        title="新建章节"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewChapterOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingChapter}
              disabled={!newChapterTitle.trim()}
              onClick={() => void handleCreateChapter()}
            >
              创建
            </Button>
          </>
        }
      >
        <div className="studio-form-field">
          <label className="studio-form-label">章节标题</label>
          <input
            className="tb-input"
            autoFocus
            value={newChapterTitle}
            onChange={(e) => setNewChapterTitle(e.target.value)}
            placeholder="例如：第四章 夜雨未歇"
            onKeyDown={(e) => {
              if (e.key === "Enter" && newChapterTitle.trim()) {
                void handleCreateChapter();
              }
            }}
          />
        </div>
      </Modal>

      {/* New Setting Entity Modal */}
      <Modal
        open={newEntityOpen}
        onClose={() => setNewEntityOpen(false)}
        title="新建设定"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewEntityOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={creatingEntity}
              disabled={!newEntityName.trim()}
              onClick={() => void handleCreateEntity()}
            >
              创建
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="studio-grid-2">
            <div className="studio-form-field">
              <label className="studio-form-label">名称</label>
              <input
                className="tb-input"
                autoFocus
                value={newEntityName}
                onChange={(e) => setNewEntityName(e.target.value)}
                placeholder="例如：沈阙"
              />
            </div>
            <div className="studio-form-field">
              <label className="studio-form-label">标识（可选）</label>
              <input
                className="tb-input"
                value={newEntityId}
                onChange={(e) => setNewEntityId(e.target.value)}
                placeholder="例如：shen-que"
              />
            </div>
          </div>
          <div className="studio-grid-2">
            <div className="studio-form-field">
              <label className="studio-form-label">分类</label>
              <Select
                ariaLabel="分类"
                value={newEntityKind}
                onChange={(v) => setNewEntityKind(v as SymbolKind)}
                options={[
                  { value: "character", label: "人物" },
                  { value: "location", label: "地点" },
                  { value: "item", label: "器物" },
                  { value: "secret", label: "暗线" },
                  { value: "motif", label: "意象" },
                ]}
              />
            </div>
            <div className="studio-form-field">
              <label className="studio-form-label">保密级别</label>
              <Select
                ariaLabel="保密级别"
                value={newEntityTier}
                onChange={(v) => setNewEntityTier(v as SecretTier)}
                options={[
                  { value: "open", label: "公开" },
                  { value: "confidential", label: "机密" },
                  { value: "top_secret", label: "绝密" },
                ]}
              />
            </div>
          </div>
        </div>
      </Modal>

      {toast ? (
        <div className="studio-toast" data-tone={toast.tone} role="status">
          <span style={{ flex: 1 }}>{toast.text}</span>
          <button
            type="button"
            aria-label="关闭通知"
            onClick={() => setToast(null)}
            style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", padding: 0, display: "inline-flex" }}
          >
            <X size={14} />
          </button>
        </div>
      ) : null}
    </>
  );
};
