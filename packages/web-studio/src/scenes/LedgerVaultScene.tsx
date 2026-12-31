import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookMarked,
  Check,
  Database,
  FileText,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { TypibookClient } from "@typibook/client-sdk";
import type {
  CanonEntityDoc,
  CanonOverviewResponse,
  LedgerOverviewResponse,
  PseudonymEntry,
  SecretTier,
  SymbolKind,
  VaultPreviewResponse,
} from "@typibook/contracts";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Modal,
  Select,
  Tabs,
  type BadgeTone,
} from "@typibook/ui-kit";

export interface LedgerVaultSceneProps {
  client: TypibookClient;
  workspaceId: string;
  onNotify: (tone: "info" | "success" | "error", message: string) => void;
  onWorkspaceMutated: () => Promise<void>;
}

const SOURCE_META: Record<
  "canon" | "extracted" | "override",
  { label: string; tone: BadgeTone }
> = {
  canon: { label: "正典 canon", tone: "gold" },
  extracted: { label: "自动抽取 extracted", tone: "neutral" },
  override: { label: "人工覆写 override", tone: "accent" },
};

function formatValue(val: unknown): string {
  if (val === null || val === undefined) {
    return "—";
  }
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return JSON.stringify(val);
}

const KIND_LABEL: Record<SymbolKind, string> = {
  character: "人物",
  location: "地点",
  item: "器物",
  secret: "暗线/秘密",
  motif: "意象",
  person: "现实人物",
  mood: "心绪",
  concept: "概念",
};

const SECRET_TIER_META: Record<SecretTier, { label: string; tone: BadgeTone }> = {
  open: { label: "公开 open", tone: "neutral" },
  confidential: { label: "机密 confidential", tone: "gold" },
  top_secret: { label: "绝密 top_secret", tone: "danger" },
};

function formatAliasesInput(aliases: Array<{ alias: string; fromTick: number }>): string {
  return aliases.map((a) => (a.fromTick > 0 ? `${a.alias}:${a.fromTick}` : a.alias)).join(", ");
}

function parseAliasesInput(raw: string): Array<{ alias: string; fromTick: number }> {
  return raw
    .split(/[,，\n]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const colonIdx = Math.max(part.lastIndexOf(":"), part.lastIndexOf("："));
      if (colonIdx > 0) {
        const alias = part.slice(0, colonIdx).trim();
        const tick = Number.parseInt(part.slice(colonIdx + 1).trim(), 10);
        if (alias && !Number.isNaN(tick) && tick >= 0) {
          return { alias, fromTick: tick };
        }
      }
      return { alias: part, fromTick: 0 };
    });
}

export const LedgerVaultScene: React.FC<LedgerVaultSceneProps> = ({
  client,
  workspaceId,
  onNotify,
  onWorkspaceMutated,
}) => {
  const [activeTab, setActiveTab] = useState<"canon" | "assertions" | "conflicts" | "vault">(
    "canon",
  );
  const [canon, setCanon] = useState<CanonOverviewResponse | null>(null);
  const [northStarDraft, setNorthStarDraft] = useState("");
  const [styleDraft, setStyleDraft] = useState("");
  const [savingCanonDocs, setSavingCanonDocs] = useState(false);

  // Entity modal editor state
  const [entityModalOpen, setEntityModalOpen] = useState(false);
  const [editingEntity, setEditingEntity] = useState<CanonEntityDoc | null>(null);
  const [entityId, setEntityId] = useState("");
  const [entityName, setEntityName] = useState("");
  const [entityKind, setEntityKind] = useState<SymbolKind>("character");
  const [entitySecretTier, setEntitySecretTier] = useState<SecretTier>("open");
  const [entityAliasesText, setEntityAliasesText] = useState("");
  const [entityDescription, setEntityDescription] = useState("");
  const [entityMaskPresentation, setEntityMaskPresentation] = useState("");
  const [entityTruth, setEntityTruth] = useState("");
  const [entityReaderQuestion, setEntityReaderQuestion] = useState("");
  const [entitySecretKeywordsText, setEntitySecretKeywordsText] = useState("");
  const [entityOriginState, setEntityOriginState] = useState("");
  const [entityHorizonTrend, setEntityHorizonTrend] = useState("");
  const [entityBodyNotes, setEntityBodyNotes] = useState("");
  const [savingEntity, setSavingEntity] = useState(false);
  const [deletingEntityId, setDeletingEntityId] = useState<string | null>(null);

  const [ledger, setLedger] = useState<LedgerOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);

  // Tab 1 filters
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [searchText, setSearchText] = useState("");

  // Tab 2 conflict resolution
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [rationales, setRationales] = useState<Record<string, string>>({});

  // Tab 3 vault + rebuild
  const [vaultDraft, setVaultDraft] = useState<PseudonymEntry[]>([]);
  const [newRealName, setNewRealName] = useState("");
  const [newAlias, setNewAlias] = useState("");
  const [newCategory, setNewCategory] = useState("person");
  const [savingVault, setSavingVault] = useState(false);

  const [previewInput, setPreviewInput] = useState("");
  const [previewResult, setPreviewResult] = useState<VaultPreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const [rebuilding, setRebuilding] = useState(false);
  const [lastRebuildInfo, setLastRebuildInfo] = useState<string | null>(null);

  const loadLedger = useCallback(async () => {
    if (!workspaceId) {
      return;
    }
    setLoading(true);
    try {
      const [canonData, data] = await Promise.all([
        client.getCanon(workspaceId),
        client.getLedger(workspaceId),
      ]);
      setCanon(canonData);
      setNorthStarDraft(canonData.northStarMarkdown);
      setStyleDraft(canonData.styleMarkdown);
      setLedger(data);
      setVaultDraft(data.vault ?? []);
      if (data.vault.length > 0 && !previewInput) {
        const sample = data.vault
          .slice(0, 2)
          .map((v) => v.realName)
          .join("与");
        setPreviewInput(`昨晚我又在书桌前想到${sample}，决定把这段真实记忆写入日记。`);
      }
    } catch (err) {
      onNotify(
        "error",
        `加载正典设定与事实账本失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setLoading(false);
    }
  }, [client, workspaceId, onNotify]);

  useEffect(() => {
    setPreviewResult(null);
    setLastRebuildInfo(null);
    void loadLedger();
  }, [workspaceId, loadLedger]);

  const openNewEntityModal = () => {
    setEditingEntity(null);
    setEntityId("");
    setEntityName("");
    setEntityKind("character");
    setEntitySecretTier("open");
    setEntityAliasesText("");
    setEntityDescription("");
    setEntityMaskPresentation("");
    setEntityTruth("");
    setEntityReaderQuestion("");
    setEntitySecretKeywordsText("");
    setEntityOriginState("");
    setEntityHorizonTrend("");
    setEntityBodyNotes("");
    setEntityModalOpen(true);
  };

  const openEditEntityModal = (entity: CanonEntityDoc) => {
    setEditingEntity(entity);
    setEntityId(entity.id);
    setEntityName(entity.name);
    setEntityKind(entity.kind);
    setEntitySecretTier(entity.secretTier);
    setEntityAliasesText(formatAliasesInput(entity.aliases));
    setEntityDescription(entity.description ?? "");
    setEntityMaskPresentation(entity.maskPresentation ?? "");
    setEntityTruth(entity.truth ?? "");
    setEntityReaderQuestion(entity.readerQuestion ?? "");
    setEntitySecretKeywordsText((entity.secretKeywords ?? []).join(", "));
    setEntityOriginState(entity.originState ?? "");
    setEntityHorizonTrend(entity.horizonTrend ?? "");
    setEntityBodyNotes(entity.bodyNotes ?? "");
    setEntityModalOpen(true);
  };

  const handleSaveCanonDocs = async () => {
    setSavingCanonDocs(true);
    try {
      const updated = await client.saveCanonDocs(workspaceId, {
        northStarMarkdown: northStarDraft,
        styleMarkdown: styleDraft,
      });
      setCanon(updated);
      setNorthStarDraft(updated.northStarMarkdown);
      setStyleDraft(updated.styleMarkdown);
      await onWorkspaceMutated();
      onNotify("success", "已落盘 canon/north-star.md 与 canon/style.md，并刷新静态禁忌词体检。");
    } catch (err) {
      onNotify("error", `保存正典主旨与文风失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingCanonDocs(false);
    }
  };

  const handleSubmitEntityModal = async () => {
    if (!entityId.trim() || !entityName.trim()) {
      return;
    }
    setSavingEntity(true);
    try {
      const keywords = entitySecretKeywordsText
        .split(/[,，\n]+/)
        .map((k) => k.trim())
        .filter(Boolean);
      const updated = await client.upsertCanonEntity(workspaceId, {
        id: entityId.trim(),
        name: entityName.trim(),
        kind: entityKind,
        secretTier: entitySecretTier,
        aliases: parseAliasesInput(entityAliasesText),
        description: entityDescription.trim() || undefined,
        maskPresentation: entityMaskPresentation.trim() || undefined,
        truth: entityTruth.trim() || undefined,
        readerQuestion: entityReaderQuestion.trim() || undefined,
        secretKeywords: keywords.length > 0 ? keywords : undefined,
        originState: entityOriginState.trim() || undefined,
        horizonTrend: entityHorizonTrend.trim() || undefined,
        attributes: editingEntity?.attributes,
        knowing: editingEntity?.knowing,
        bodyNotes: entityBodyNotes,
      });
      setCanon(updated);
      setEntityModalOpen(false);
      await loadLedger();
      await onWorkspaceMutated();
      onNotify("success", `已写入纯文本设定卡 canon/entities/${entityId.trim()}.md 并同步索引。`);
    } catch (err) {
      onNotify("error", `保存实体设定卡失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingEntity(false);
    }
  };

  const handleDeleteEntity = async (entity: CanonEntityDoc) => {
    setDeletingEntityId(entity.id);
    try {
      const updated = await client.deleteCanonEntity(workspaceId, entity.id);
      setCanon(updated);
      await loadLedger();
      await onWorkspaceMutated();
      onNotify("success", `已删除设定卡 ${entity.relativePath} 并清理派生索引符号。`);
    } catch (err) {
      onNotify("error", `删除实体设定卡失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingEntityId(null);
    }
  };

  const filteredAssertions = useMemo(() => {
    const items = ledger?.assertions ?? [];
    return items.filter((a) => {
      if (sourceFilter !== "all" && a.source !== sourceFilter) {
        return false;
      }
      if (searchText.trim()) {
        const needle = searchText.trim().toLowerCase();
        const hay = `${a.subjectIds.join(" ")} ${a.predicate} ${formatValue(a.value)} ${a.quote ?? ""} ${a.timeExpr ?? ""}`.toLowerCase();
        return hay.includes(needle);
      }
      return true;
    });
  }, [ledger, sourceFilter, searchText]);

  const pendingConflicts = useMemo(
    () => (ledger?.conflicts ?? []).filter((c) => c.status === "pending"),
    [ledger],
  );

  const handleResolveConflict = async (
    proposalId: string,
    resolution: "accept_override" | "reject_incoming",
  ) => {
    setResolvingId(proposalId);
    try {
      await client.resolveConflict(workspaceId, proposalId, {
        resolution,
        rationale:
          rationales[proposalId]?.trim() ||
          (resolution === "accept_override"
            ? "以最新稿件为准覆写旧设定"
            : "维持既有正典事实，驳回新抽取事实"),
      });
      await loadLedger();
      await onWorkspaceMutated();
      onNotify(
        "success",
        resolution === "accept_override"
          ? "已采纳覆写，写入人工 override 账本。"
          : "已驳回冲突事实，保持原正典记录。",
      );
    } catch (err) {
      onNotify("error", `冲突裁决失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setResolvingId(null);
    }
  };

  const handleAddVaultEntry = () => {
    if (!newRealName.trim() || !newAlias.trim()) {
      return;
    }
    const next: PseudonymEntry = {
      realName: newRealName.trim(),
      alias: newAlias.trim(),
      category: newCategory.trim() || "person",
    };
    setVaultDraft((prev) => {
      const filtered = prev.filter((item) => item.realName !== next.realName);
      return [...filtered, next];
    });
    setNewRealName("");
    setNewAlias("");
  };

  const handleSaveVault = async () => {
    setSavingVault(true);
    try {
      const saved = await client.saveVault(workspaceId, vaultDraft);
      setVaultDraft(saved);
      await loadLedger();
      onNotify("success", `隐私化名保险箱已本地落盘（共 ${saved.length} 条映射）。`);
    } catch (err) {
      onNotify("error", `保存保险箱失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingVault(false);
    }
  };

  const handlePreviewVault = async () => {
    if (!previewInput.trim()) {
      return;
    }
    setPreviewing(true);
    try {
      const res = await client.previewVaultMask(workspaceId, previewInput);
      setPreviewResult(res);
    } catch (err) {
      onNotify("error", `预览脱敏失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPreviewing(false);
    }
  };

  const handleRebuildIndex = async () => {
    setRebuilding(true);
    try {
      const res = await client.rebuildIndex(workspaceId);
      setLastRebuildInfo(
        `已完成派生缓存清空与全量重建（文档：${res.documentsIndexed ?? "—"}，事实：${res.assertionsIndexed ?? "—"}）。唯一真源 Markdown + JSONL 完好无损。`,
      );
      await loadLedger();
      await onWorkspaceMutated();
      onNotify("success", "派生索引已彻底清空并从本地纯文本真源重算完毕。");
    } catch (err) {
      onNotify("error", `重建索引失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRebuilding(false);
    }
  };

  const leakedNamesInPreview = useMemo(() => {
    if (!previewResult) {
      return [];
    }
    return vaultDraft
      .map((e) => e.realName)
      .filter((name) => name && previewResult.masked.includes(name));
  }, [previewResult, vaultDraft]);

  return (
    <div className="studio-page">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <Tabs
          value={activeTab}
          onChange={setActiveTab}
          items={[
            {
              id: "canon",
              label: "正典设定集 (canon/)",
              icon: <FileText size={14} />,
              badge: canon?.entities.length ?? 0,
            },
            {
              id: "assertions",
              label: "双时态事实账本",
              icon: <BookMarked size={14} />,
              badge: ledger?.assertions.length ?? 0,
            },
            {
              id: "conflicts",
              label: "冲突裁决与刻意忽略",
              icon: <Scale size={14} />,
              badge: pendingConflicts.length,
            },
            {
              id: "vault",
              label: "隐私保险箱与真源重建",
              icon: <Lock size={14} />,
              badge: vaultDraft.length,
            },
          ]}
        />
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshCw size={13} />}
          loading={loading}
          onClick={() => void loadLedger()}
        >
          刷新真源
        </Button>
      </div>

      {/* Tab 0: Pure-Text Canon Markdown & Entity Studio Editor */}
      {activeTab === "canon" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Card
            title="全书北极星主旨与文风契约 (canon/north-star.md · canon/style.md)"
            subtitle="直接落盘为纯文本 Markdown + YAML Frontmatter，保存后立即重算派生索引与静态禁忌词体检"
            actions={
              <Button
                variant="primary"
                size="sm"
                icon={<Check size={13} />}
                loading={savingCanonDocs}
                onClick={() => void handleSaveCanonDocs()}
              >
                保存正典主旨与文风
              </Button>
            }
          >
            <div className="studio-grid-2">
              <div className="studio-form-field">
                <label className="studio-form-label">
                  北极星主旨 (canon/north-star.md)
                </label>
                <textarea
                  className="tb-textarea"
                  rows={10}
                  style={{ fontFamily: "var(--tb-font-serif)", lineHeight: 1.7 }}
                  value={northStarDraft}
                  onChange={(e) => setNorthStarDraft(e.target.value)}
                  placeholder="写下整本书的母题、核心戏剧冲突或气质锚点…"
                />
              </div>

              <div className="studio-form-field">
                <label className="studio-form-label">
                  文风锚点与禁用套话 (canon/style.md)
                </label>
                <textarea
                  className="tb-textarea"
                  rows={10}
                  style={{ fontFamily: "var(--tb-font-mono)", fontSize: 12.5, lineHeight: 1.6 }}
                  value={styleDraft}
                  onChange={(e) => setStyleDraft(e.target.value)}
                  placeholder="---\nstance: 克制准确\nrhythm: 长短句交替\ntaboo_phrases:\n  - 空气仿佛静止\n---"
                />
                {canon?.parsedStyle.tabooPhrases.length ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                    <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
                      当前生效禁忌词：
                    </span>
                    {canon.parsedStyle.tabooPhrases.map((phrase) => (
                      <Badge key={phrase} tone="danger" size="sm">
                        {phrase}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </Card>

          <Card
            title={`正典实体设定卡 (canon/entities/*.md · 共 ${canon?.entities.length ?? 0} 张)`}
            subtitle="人物、地点、器物与暗线秘密均以独立 Markdown 文件存放；支持按章生效的别名表、伪装表象与绝密真相"
            actions={
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={13} />}
                onClick={openNewEntityModal}
              >
                新建实体设定卡
              </Button>
            }
          >
            {(canon?.entities.length ?? 0) === 0 ? (
              <EmptyState
                icon={<FileText size={18} />}
                title="尚未创建实体设定卡"
                description="点击右上角「新建实体设定卡」，在 canon/entities/ 下生成纯文本人物、地点或暗线设定卡。"
              />
            ) : (
              <div className="studio-grid-2">
                {(canon?.entities ?? []).map((entity) => {
                  const tierMeta = SECRET_TIER_META[entity.secretTier] ?? SECRET_TIER_META.open;
                  return (
                    <div
                      key={entity.id}
                      style={{
                        padding: 14,
                        borderRadius: "var(--tb-radius-md)",
                        border: "1px solid var(--tb-border)",
                        background: "var(--tb-bg-elevated)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: 15, color: "var(--tb-ink-primary)" }}>
                              {entity.name}
                            </strong>
                            <code
                              style={{
                                fontFamily: "var(--tb-font-mono)",
                                fontSize: 11.5,
                                color: "var(--tb-ink-muted)",
                              }}
                            >
                              {entity.id}
                            </code>
                            <Badge tone="neutral" size="sm">
                              {KIND_LABEL[entity.kind] ?? entity.kind}
                            </Badge>
                            <Badge tone={tierMeta.tone} size="sm">
                              {tierMeta.label}
                            </Badge>
                          </div>
                          {entity.aliases.length > 0 ? (
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                              {entity.aliases.map((al) => (
                                <Badge key={`${al.alias}-${al.fromTick}`} tone="gold" size="sm">
                                  别名：{al.alias}
                                  {al.fromTick > 0 ? ` (T${al.fromTick}+)` : ""}
                                </Badge>
                              ))}
                            </div>
                          ) : null}
                        </div>

                        <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<Pencil size={13} />}
                            onClick={() => openEditEntityModal(entity)}
                          >
                            编辑
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<Trash2 size={13} />}
                            loading={deletingEntityId === entity.id}
                            onClick={() => void handleDeleteEntity(entity)}
                          >
                            删除
                          </Button>
                        </div>
                      </div>

                      {entity.description ? (
                        <div style={{ fontSize: 13, color: "var(--tb-ink-secondary)", lineHeight: 1.55 }}>
                          {entity.description}
                        </div>
                      ) : null}

                      {entity.maskPresentation ? (
                        <div
                          style={{
                            fontSize: 12,
                            padding: "6px 8px",
                            borderRadius: "var(--tb-radius-sm)",
                            background: "var(--tb-bg-subtle)",
                            color: "var(--tb-ink-secondary)",
                          }}
                        >
                          <strong>外在表象：</strong>
                          {entity.maskPresentation}
                        </div>
                      ) : null}

                      {entity.truth ? (
                        <div
                          style={{
                            fontSize: 12,
                            padding: "6px 8px",
                            borderRadius: "var(--tb-radius-sm)",
                            background: "var(--tb-gold-soft)",
                            border: "1px solid var(--tb-gold)",
                            color: "var(--tb-ink-primary)",
                          }}
                        >
                          <strong>暗线真相：</strong>
                          {entity.truth}
                        </div>
                      ) : null}

                      {entity.originState || entity.horizonTrend ? (
                        <div style={{ fontSize: 12, color: "var(--tb-ink-muted)", display: "flex", flexDirection: "column", gap: 2 }}>
                          {entity.originState ? <div>起点状态：{entity.originState}</div> : null}
                          {entity.horizonTrend ? <div>远景走向：{entity.horizonTrend}</div> : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* Tab 1: Bi-Temporal Assertions Ledger */}
      {activeTab === "assertions" ? (
        <Card
          title="双时态事实账本 (assertions.jsonl)"
          subtitle="每条事实同时记录叙事时间 (tick / timeExpr)、来源层级 (canon / extracted / override) 与原文引证"
          actions={
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                className="tb-input"
                style={{ width: 220, height: 32 }}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="筛选主体、谓词、原句…"
              />
              <Select
                ariaLabel="按来源筛选"
                value={sourceFilter}
                onChange={setSourceFilter}
                options={[
                  { value: "all", label: "全部来源" },
                  { value: "canon", label: "正典 canon" },
                  { value: "extracted", label: "自动抽取 extracted" },
                  { value: "override", label: "人工覆写 override" },
                ]}
              />
            </div>
          }
          noPadding
        >
          {filteredAssertions.length === 0 ? (
            <EmptyState
              icon={<BookMarked size={18} />}
              title="暂无匹配的事实记录"
              description="运行章节结算体检后，自动抽取并经原文核销的事实将汇入此账本。"
            />
          ) : (
            <div className="studio-table-wrap" style={{ border: "none", borderRadius: 0 }}>
              <table className="studio-table">
                <thead>
                  <tr>
                    <th>时点 / 模糊时间</th>
                    <th>主体 (Subjects)</th>
                    <th>谓词与取值</th>
                    <th>来源与状态</th>
                    <th>原句溯源 (Quote)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAssertions.map((item) => {
                    const srcMeta = SOURCE_META[item.source] ?? SOURCE_META.extracted;
                    return (
                      <tr key={item.id}>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <div style={{ fontWeight: 600 }}>第 {item.tick} 章</div>
                          {item.timeExpr ? (
                            <div style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
                              {item.timeExpr}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                            {item.subjectIds.map((sid) => (
                              <Badge key={sid} tone="neutral" size="sm">
                                {sid}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, color: "var(--tb-ink-primary)" }}>
                            {item.predicate}
                          </div>
                          <div style={{ fontSize: 12.5, color: "var(--tb-ink-secondary)" }}>
                            {formatValue(item.value)}
                          </div>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                            <Badge tone={srcMeta.tone} size="sm">
                              {srcMeta.label}
                            </Badge>
                            <Badge
                              tone={
                                item.status === "active"
                                  ? "success"
                                  : item.status === "conflict_pending"
                                    ? "danger"
                                    : "neutral"
                              }
                              size="sm"
                            >
                              {item.status} · {(item.confidence * 100).toFixed(0)}%
                            </Badge>
                          </div>
                        </td>
                        <td style={{ maxWidth: 320 }}>
                          {item.quote ? (
                            <blockquote className="tb-diag-quote" style={{ fontSize: 12 }}>
                              「{item.quote}」
                            </blockquote>
                          ) : (
                            <span style={{ color: "var(--tb-ink-muted)", fontSize: 12 }}>—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {/* Tab 2: Conflict Resolution Inbox + Intentional Ignore Decisions */}
      {activeTab === "conflicts" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Card
            title={`事实冲突裁决箱 (${pendingConflicts.length} 条待决)`}
            subtitle="当新章节抽取出的事实与既有正典冲突时，绝不静默覆盖，必须由作者显式裁决"
          >
            {pendingConflicts.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck size={18} />}
                title="暂无待裁决的事实冲突"
                description="新稿件与正典设定保持一致，或所有冲突均已裁决完毕。"
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {pendingConflicts.map((conflict) => {
                  const detail = conflict.conflictDetail;
                  return (
                    <div
                      key={conflict.id}
                      style={{
                        border: "1px solid var(--tb-danger)",
                        borderRadius: "var(--tb-radius-md)",
                        padding: 14,
                        background: "var(--tb-bg-elevated)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--tb-danger)" }}>
                          <AlertTriangle size={15} />
                          {conflict.title}
                        </strong>
                        <Badge tone="danger" size="sm">
                          待作者裁决
                        </Badge>
                      </div>

                      {detail ? (
                        <>
                          <div style={{ fontSize: 12.5, color: "var(--tb-ink-secondary)" }}>
                            冲突原因：{detail.reason}
                          </div>
                          <div className="studio-grid-2">
                            <div
                              style={{
                                padding: 12,
                                borderRadius: "var(--tb-radius-sm)",
                                background: "var(--tb-gold-soft)",
                                border: "1px solid var(--tb-gold)",
                              }}
                            >
                              <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--tb-gold)", marginBottom: 4 }}>
                                既有正典 / 历史事实（T{detail.existingAssertion.tick} · {detail.existingAssertion.source}）
                              </div>
                              <div style={{ fontWeight: 600 }}>
                                {detail.existingAssertion.subjectIds.join(", ")} · {detail.existingAssertion.predicate} ={" "}
                                {formatValue(detail.existingAssertion.value)}
                              </div>
                              {detail.existingAssertion.quote ? (
                                <blockquote className="tb-diag-quote" style={{ marginTop: 6 }}>
                                  「{detail.existingAssertion.quote}」
                                </blockquote>
                              ) : null}
                            </div>

                            <div
                              style={{
                                padding: 12,
                                borderRadius: "var(--tb-radius-sm)",
                                background: "var(--tb-accent-soft)",
                                border: "1px solid var(--tb-accent)",
                              }}
                            >
                              <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--tb-accent)", marginBottom: 4 }}>
                                新入稿件抽取事实（T{detail.incomingAssertion.tick} · {detail.incomingAssertion.source}）
                              </div>
                              <div style={{ fontWeight: 600 }}>
                                {detail.incomingAssertion.subjectIds.join(", ")} · {detail.incomingAssertion.predicate} ={" "}
                                {formatValue(detail.incomingAssertion.value)}
                              </div>
                              {detail.incomingAssertion.quote ? (
                                <blockquote className="tb-diag-quote" style={{ marginTop: 6 }}>
                                  「{detail.incomingAssertion.quote}」
                                </blockquote>
                              ) : null}
                            </div>
                          </div>
                        </>
                      ) : null}

                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <input
                          className="tb-input"
                          style={{ flex: 1, minWidth: 220 }}
                          value={rationales[conflict.id] ?? ""}
                          onChange={(e) =>
                            setRationales((prev) => ({
                              ...prev,
                              [conflict.id]: e.target.value,
                            }))
                          }
                          placeholder="可选：填写裁决备注写入决策账本…"
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<X size={13} />}
                          loading={resolvingId === conflict.id}
                          onClick={() => void handleResolveConflict(conflict.id, "reject_incoming")}
                        >
                          驳回新事实
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          icon={<Check size={13} />}
                          loading={resolvingId === conflict.id}
                          onClick={() => void handleResolveConflict(conflict.id, "accept_override")}
                        >
                          采纳覆写
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card
            title={`作者决策与刻意忽略记录 (${ledger?.decisions.length ?? 0})`}
            subtitle="记录所有「有意为之 (intentional_ignore)」、大纲采纳与冲突裁决"
          >
            {(ledger?.decisions.length ?? 0) === 0 ? (
              <EmptyState title="暂无决策记录" />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {(ledger?.decisions ?? []).map((dec) => (
                  <div
                    key={dec.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "var(--tb-radius-sm)",
                      background: "var(--tb-bg-subtle)",
                      border: "1px solid var(--tb-border)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Badge
                          tone={
                            dec.kind === "intentional_ignore"
                              ? "gold"
                              : dec.kind === "conflict_resolved"
                                ? "accent"
                                : "success"
                          }
                          size="sm"
                        >
                          {dec.kind}
                        </Badge>
                        <code style={{ fontFamily: "var(--tb-font-mono)", fontSize: 11.5 }}>
                          {dec.targetKey}
                        </code>
                      </div>
                      <div style={{ fontSize: 13 }}>{dec.rationale}</div>
                    </div>
                    <span style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
                      {dec.createdAt}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* Tab 3: Privacy Pseudonym Vault + Principle 1 Rebuild */}
      {activeTab === "vault" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div className="studio-grid-2">
            {/* Editable Vault Table */}
            <Card
              title="隐私化名保险箱 (vault.json)"
              subtitle="真名 ↔ 视图代号仅存本地；任何文本出境给云端代理前自动替换，回传时本地归位"
              actions={
                <Button
                  variant="primary"
                  size="sm"
                  loading={savingVault}
                  onClick={() => void handleSaveVault()}
                >
                  保存保险箱
                </Button>
              }
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 110px auto", gap: 6 }}>
                  <input
                    className="tb-input"
                    placeholder="真实姓名/地名"
                    value={newRealName}
                    onChange={(e) => setNewRealName(e.target.value)}
                  />
                  <input
                    className="tb-input"
                    placeholder="出境代号（如：甲君）"
                    value={newAlias}
                    onChange={(e) => setNewAlias(e.target.value)}
                  />
                  <Select
                    ariaLabel="映射类别"
                    value={newCategory}
                    onChange={setNewCategory}
                    options={[
                      { value: "person", label: "人物" },
                      { value: "location", label: "地点" },
                      { value: "org", label: "机构" },
                      { value: "other", label: "其他" },
                    ]}
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    icon={<Plus size={14} />}
                    disabled={!newRealName.trim() || !newAlias.trim()}
                    onClick={handleAddVaultEntry}
                  >
                    添加
                  </Button>
                </div>

                {vaultDraft.length === 0 ? (
                  <EmptyState
                    icon={<Lock size={16} />}
                    title="保险箱暂无映射条目"
                    description="添加真实人名或地名映射后，点击「保存保险箱」立即生效。"
                  />
                ) : (
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>真名（仅留本地）</th>
                          <th>视图代号（出境可见）</th>
                          <th>类别</th>
                          <th style={{ width: 52 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {vaultDraft.map((entry) => (
                          <tr key={entry.realName}>
                            <td>
                              <strong>{entry.realName}</strong>
                            </td>
                            <td>
                              <Badge tone="gold" size="sm">
                                {entry.alias}
                              </Badge>
                            </td>
                            <td>
                              <Badge tone="neutral" size="sm">
                                {entry.category}
                              </Badge>
                            </td>
                            <td>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`删除 ${entry.realName}`}
                                onClick={() =>
                                  setVaultDraft((prev) =>
                                    prev.filter((i) => i.realName !== entry.realName),
                                  )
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
              </div>
            </Card>

            {/* Live Mask/Unmask Preview Box */}
            <Card
              title="出境脱敏与本地归位实时验真"
              subtitle="证明 0 个真名离开本机：先测试经引擎脱敏后的出境密文，再验证无损归位"
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <textarea
                  className="tb-textarea"
                  rows={3}
                  value={previewInput}
                  onChange={(e) => setPreviewInput(e.target.value)}
                  placeholder="输入包含真名的草稿句子，验证出境脱敏效果…"
                />
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<ShieldCheck size={13} />}
                    loading={previewing}
                    disabled={!previewInput.trim()}
                    onClick={() => void handlePreviewVault()}
                  >
                    运行本地脱敏与归位测试
                  </Button>
                </div>

                {previewResult ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <Badge tone="success" size="sm">
                        命中替换 {previewResult.appliedCount} 处
                      </Badge>
                      <Badge
                        tone={leakedNamesInPreview.length === 0 ? "success" : "danger"}
                        size="sm"
                      >
                        {leakedNamesInPreview.length === 0
                          ? "已验证：0 个真名出境"
                          : `发现未脱敏真名：${leakedNamesInPreview.join("、")}`}
                      </Badge>
                    </div>

                    <div
                      style={{
                        padding: 10,
                        borderRadius: "var(--tb-radius-sm)",
                        background: "var(--tb-gold-soft)",
                        border: "1px solid var(--tb-gold)",
                        fontSize: 13,
                      }}
                    >
                      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--tb-gold)", marginBottom: 3 }}>
                        出境送入模型的投影文本 (Masked)：
                      </div>
                      <div style={{ fontFamily: "var(--tb-font-serif)" }}>
                        {previewResult.masked}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: 10,
                        borderRadius: "var(--tb-radius-sm)",
                        background: "var(--tb-success-soft)",
                        border: "1px solid var(--tb-success)",
                        fontSize: 13,
                      }}
                    >
                      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--tb-success)", marginBottom: 3 }}>
                        代理返回后本地归位文本 (Unmasked)：
                      </div>
                      <div style={{ fontFamily: "var(--tb-font-serif)" }}>
                        {previewResult.unmasked}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </Card>
          </div>

          {/* Principle 1 Proof Card */}
          <Card
            tone="subtle"
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Database size={15} style={{ color: "var(--tb-accent)" }} />
                原则一验证：清空派生缓存并从纯文本真源全量重建
              </span>
            }
            subtitle="SQLite 索引、全文检索与状态快照均属可丢弃的派生缓存；纯文本 Markdown 稿件、设定集与 JSONL 账本即唯一真源"
            actions={
              <Button
                variant="danger"
                size="md"
                icon={<RefreshCw size={14} />}
                loading={rebuilding}
                onClick={() => void handleRebuildIndex()}
              >
                清空派生缓存并重建索引
              </Button>
            }
          >
            {lastRebuildInfo ? (
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: "var(--tb-radius-sm)",
                  background: "var(--tb-success-soft)",
                  color: "var(--tb-success)",
                  fontSize: 13,
                  fontWeight: 500,
                }}
              >
                {lastRebuildInfo}
              </div>
            ) : (
              <div style={{ fontSize: 13, color: "var(--tb-ink-secondary)" }}>
                点击右侧按钮将清空所有派生检索表与折叠状态缓存，随后仅从磁盘上的 Markdown + YAML + JSONL 真源重新构建全量索引与大局图。
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* Canon Entity Create / Edit Modal */}
      <Modal
        open={entityModalOpen}
        onClose={() => setEntityModalOpen(false)}
        title={editingEntity ? `编辑正典设定卡：${editingEntity.name}` : "新建正典实体设定卡"}
        subtitle="保存后直接写入 canon/entities/<id>.md 纯文本文件，并自动刷新双时态索引与别称检索"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEntityModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={savingEntity}
              disabled={!entityId.trim() || !entityName.trim()}
              onClick={() => void handleSubmitEntityModal()}
            >
              保存设定卡
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="studio-grid-2">
            <div className="studio-form-field">
              <label className="studio-form-label">实体 ID（文件名 slug）*</label>
              <input
                className="tb-input"
                value={entityId}
                disabled={Boolean(editingEntity)}
                onChange={(e) => setEntityId(e.target.value)}
                placeholder="例如：shen-que 或 blue-lantern"
              />
            </div>
            <div className="studio-form-field">
              <label className="studio-form-label">正式名称 *</label>
              <input
                className="tb-input"
                value={entityName}
                onChange={(e) => setEntityName(e.target.value)}
                placeholder="例如：沈阙"
              />
            </div>
          </div>

          <div className="studio-grid-2">
            <div className="studio-form-field">
              <label className="studio-form-label">实体类型</label>
              <Select
                ariaLabel="实体类型"
                value={entityKind}
                onChange={(v) => setEntityKind(v as SymbolKind)}
                options={[
                  { value: "character", label: "人物 · character" },
                  { value: "location", label: "地点 · location" },
                  { value: "item", label: "器物 · item" },
                  { value: "secret", label: "暗线秘密 · secret" },
                  { value: "motif", label: "意象 · motif" },
                  { value: "person", label: "现实人物 · person" },
                  { value: "mood", label: "心绪 · mood" },
                  { value: "concept", label: "概念 · concept" },
                ]}
              />
            </div>
            <div className="studio-form-field">
              <label className="studio-form-label">涉密等级 (secret_tier)</label>
              <Select
                ariaLabel="涉密等级"
                value={entitySecretTier}
                onChange={(v) => setEntitySecretTier(v as SecretTier)}
                options={[
                  { value: "open", label: "公开 · open" },
                  { value: "confidential", label: "机密 · confidential" },
                  { value: "top_secret", label: "绝密 · top_secret" },
                ]}
              />
            </div>
          </div>

          <div className="studio-form-field">
            <label className="studio-form-label">
              别称与生效章次（逗号分隔，支持 `别名:起始章` 格式）
            </label>
            <input
              className="tb-input"
              value={entityAliasesText}
              onChange={(e) => setEntityAliasesText(e.target.value)}
              placeholder="例如：沈账房:1, 沈先生:5"
            />
          </div>

          <div className="studio-form-field">
            <label className="studio-form-label">简述 (description)</label>
            <input
              className="tb-input"
              value={entityDescription}
              onChange={(e) => setEntityDescription(e.target.value)}
              placeholder="一句话概括该实体的定位与核心特征…"
            />
          </div>

          <div className="studio-grid-2">
            <div className="studio-form-field">
              <label className="studio-form-label">起点状态 (origin_state)</label>
              <input
                className="tb-input"
                value={entityOriginState}
                onChange={(e) => setEntityOriginState(e.target.value)}
                placeholder="开篇初始状态…"
              />
            </div>
            <div className="studio-form-field">
              <label className="studio-form-label">远景走向 (horizon_trend)</label>
              <input
                className="tb-input"
                value={entityHorizonTrend}
                onChange={(e) => setEntityHorizonTrend(e.target.value)}
                placeholder="后续命运或剧情走向…"
              />
            </div>
          </div>

          <div className="studio-form-field">
            <label className="studio-form-label">外在伪装表象 (mask_presentation)</label>
            <textarea
              className="tb-textarea"
              rows={2}
              value={entityMaskPresentation}
              onChange={(e) => setEntityMaskPresentation(e.target.value)}
              placeholder="在严格遮蔽或未揭底前，视角人物所见的表象…"
            />
          </div>

          <div className="studio-form-field">
            <label className="studio-form-label">暗线真相 (truth)</label>
            <textarea
              className="tb-textarea"
              rows={2}
              value={entityTruth}
              onChange={(e) => setEntityTruth(e.target.value)}
              placeholder="隐藏于幕后的真实设定（严格遮蔽模式下不向执笔代理泄露）…"
            />
          </div>

          {entitySecretTier !== "open" ? (
            <div className="studio-grid-2">
              <div className="studio-form-field">
                <label className="studio-form-label">盲读测试提问 (reader_question)</label>
                <input
                  className="tb-input"
                  value={entityReaderQuestion}
                  onChange={(e) => setEntityReaderQuestion(e.target.value)}
                  placeholder="净室盲读代理需猜测的问题…"
                />
              </div>
              <div className="studio-form-field">
                <label className="studio-form-label">防泄底关键词（逗号分隔）</label>
                <input
                  className="tb-input"
                  value={entitySecretKeywordsText}
                  onChange={(e) => setEntitySecretKeywordsText(e.target.value)}
                  placeholder="例如：萧承昭, 废太子"
                />
              </div>
            </div>
          ) : null}

          <div className="studio-form-field">
            <label className="studio-form-label">设定正文笔记 (Markdown Body)</label>
            <textarea
              className="tb-textarea"
              rows={4}
              value={entityBodyNotes}
              onChange={(e) => setEntityBodyNotes(e.target.value)}
              placeholder="补充背景细则、口癖、随身物品或人物关系备忘…"
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};
