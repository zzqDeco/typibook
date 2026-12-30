import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookMarked,
  Check,
  Database,
  Lock,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { TypibookClient } from "@typibook/client-sdk";
import type {
  LedgerOverviewResponse,
  PseudonymEntry,
  VaultPreviewResponse,
} from "@typibook/contracts";
import {
  Badge,
  Button,
  Card,
  EmptyState,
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

export const LedgerVaultScene: React.FC<LedgerVaultSceneProps> = ({
  client,
  workspaceId,
  onNotify,
  onWorkspaceMutated,
}) => {
  const [activeTab, setActiveTab] = useState<"assertions" | "conflicts" | "vault">(
    "assertions",
  );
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
      const data = await client.getLedger(workspaceId);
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
        `加载事实账本与保险箱失败：${err instanceof Error ? err.message : String(err)}`,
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
          刷新账本
        </Button>
      </div>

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
    </div>
  );
};
