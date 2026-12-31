import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  Clock,
  Compass,
  Eye,
  Feather,
  Loader2,
  RefreshCw,
} from "lucide-react";
import type { TypibookClient } from "@typibook/client-sdk";
import type {
  AsOfSnapshotResponse,
  DocumentMeta,
  FoldedSymbolState,
  KnowingLevel,
  WorkspaceWatchEvent,
} from "@typibook/contracts";
import {
  ArcTrajectoryCard,
  Badge,
  Button,
  Card,
  EmptyState,
  TensionPhaseChart,
  type BadgeTone,
} from "@typibook/ui-kit";

export interface MacroSandboxSceneProps {
  client: TypibookClient;
  workspaceId: string;
  documents: DocumentMeta[];
  lastWatchEvent?: WorkspaceWatchEvent | null;
  onNotify: (tone: "info" | "success" | "error", message: string) => void;
}

const KNOWING_BADGE: Record<KnowingLevel, { label: string; tone: BadgeTone }> = {
  knows: { label: "知情", tone: "success" },
  suspects: { label: "起疑", tone: "gold" },
  unaware: { label: "不知", tone: "neutral" },
  misbelieves: { label: "误信", tone: "danger" },
};

export const MacroSandboxScene: React.FC<MacroSandboxSceneProps> = ({
  client,
  workspaceId,
  documents,
  lastWatchEvent,
  onNotify,
}) => {
  const maxTick = useMemo(() => {
    if (documents.length === 0) {
      return 1;
    }
    return Math.max(1, ...documents.map((d) => d.tick));
  }, [documents]);

  const [asOfTick, setAsOfTick] = useState<number>(maxTick);
  const [snapshot, setSnapshot] = useState<AsOfSnapshotResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setAsOfTick(maxTick);
  }, [workspaceId, maxTick]);

  const fetchSnapshot = useCallback(
    async (tick: number) => {
      if (!workspaceId) {
        return;
      }
      setLoading(true);
      try {
        const res = await client.getAsOfSnapshot(workspaceId, tick);
        setSnapshot(res);
      } catch (err) {
        onNotify(
          "error",
          `加载 As-Of 沙盘快照失败：${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        setLoading(false);
      }
    },
    [client, workspaceId, onNotify],
  );

  useEffect(() => {
    void fetchSnapshot(asOfTick);
  }, [asOfTick, fetchSnapshot, lastWatchEvent]);

  const stateBySymbolId = useMemo(() => {
    const map = new Map<string, FoldedSymbolState>();
    for (const st of snapshot?.states ?? []) {
      map.set(st.symbol.id, st);
    }
    return map;
  }, [snapshot]);

  const knowingLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const st of snapshot?.states ?? []) {
      labels[st.symbol.id] = st.effectiveName || st.symbol.canonicalName;
    }
    return labels;
  }, [snapshot]);

  // Build Who-Knows-What matrix: rows = characters with knowing entries, cols = unique secret keys
  const epistemicMatrix = useMemo(() => {
    const secretKeys = new Set<string>();
    const actors = (snapshot?.states ?? []).filter(
      (st) => Object.keys(st.knowing ?? {}).length > 0,
    );
    for (const actor of actors) {
      for (const k of Object.keys(actor.knowing)) {
        secretKeys.add(k);
      }
    }
    return {
      actors,
      secretKeys: Array.from(secretKeys),
    };
  }, [snapshot]);

  const macroMap = snapshot?.macroMap;

  return (
    <div className="studio-page">
      {/* As-Of Narrative Time Slider */}
      <Card
        tone="elevated"
        title="As-Of 叙事时间切片滑块"
        subtitle="沿叙事时间轴实时折叠状态：此刻之后发生的事实、别名演变与真相揭晓将被严格隔离"
        actions={
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Badge tone="accent">
              当前截面：第 {asOfTick} 章 / 共 {maxTick} 章
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw size={13} />}
              loading={loading}
              onClick={() => void fetchSnapshot(asOfTick)}
            >
              刷新截面
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontSize: 12, color: "var(--tb-ink-muted)", whiteSpace: "nowrap" }}>
              第 1 章
            </span>
            <input
              type="range"
              className="studio-slider"
              min={1}
              max={maxTick}
              step={1}
              value={asOfTick}
              aria-label="As-Of 章节时间滑块"
              onChange={(e) => setAsOfTick(Number(e.target.value))}
            />
            <span style={{ fontSize: 12, color: "var(--tb-ink-muted)", whiteSpace: "nowrap" }}>
              第 {maxTick} 章
            </span>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {[...documents]
              .sort((a, b) => a.tick - b.tick)
              .map((doc) => (
                <Button
                  key={doc.docId}
                  variant={doc.tick === asOfTick ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => setAsOfTick(doc.tick)}
                >
                  第{doc.tick}章 · {doc.title}
                </Button>
              ))}
          </div>
        </div>
      </Card>

      {loading && !snapshot ? (
        <EmptyState
          icon={<Loader2 size={18} className="tb-spin" />}
          title="正在沿双时态账本折叠状态截面…"
        />
      ) : macroMap ? (
        <>
          {/* North Star + Current Phase Advice */}
          <div className="studio-grid-2">
            <Card
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Compass size={15} style={{ color: "var(--tb-accent)" }} />
                  北极星主旨 (North Star)
                </span>
              }
            >
              <p
                style={{
                  margin: 0,
                  fontFamily: "var(--tb-font-serif)",
                  fontSize: 15,
                  lineHeight: 1.8,
                  color: "var(--tb-ink-primary)",
                }}
              >
                {macroMap.northStar || "尚未配置北极星主旨。"}
              </p>
            </Card>

            <Card
              tone="subtle"
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Feather size={15} style={{ color: "var(--tb-gold)" }} />
                  当前相位导演建议 (As-Of T{snapshot?.asOfTick})
                </span>
              }
            >
              <p
                style={{
                  margin: 0,
                  fontSize: 13.5,
                  lineHeight: 1.75,
                  color: "var(--tb-ink-primary)",
                }}
              >
                {macroMap.currentPhaseAdvice}
              </p>
            </Card>
          </div>

          {/* Temporal Contradictions Alert */}
          {macroMap.temporalContradictions.length > 0 ? (
            <Card
              title={
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    color: "var(--tb-danger)",
                  }}
                >
                  <AlertTriangle size={15} />
                  时间线自相矛盾告警 ({macroMap.temporalContradictions.length})
                </span>
              }
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {macroMap.temporalContradictions.map((c) => (
                  <div
                    key={c.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "var(--tb-radius-sm)",
                      background: "var(--tb-danger-soft)",
                      color: "var(--tb-danger)",
                      fontSize: 13,
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <strong>{c.message}</strong>
                    <span style={{ fontSize: 12 }}>
                      第 {c.tick} 章「{c.timeExpr}」 ↔ 第 {c.conflictingTick} 章「
                      {c.conflictingTimeExpr}」
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}

          {/* Tension Phase SVG Chart */}
          <Card
            title="章节张力曲线与起承转合相位"
            subtitle="纵轴为张力分值 (0–100)，节点色标识蓄势 / 推进 / 高潮 / 余韵"
          >
            <TensionPhaseChart
              chapters={macroMap.chapters}
              selectedTick={asOfTick}
              onSelectChapter={(ch) => setAsOfTick(ch.tick)}
            />
          </Card>

          {/* Rolling Chapter Digests (Mid-ground Memory) */}
          <Card
            title={`中景滚动章节摘要 (Rolling Chapter Digests · As-Of T${snapshot?.asOfTick})`}
            subtitle="优先级：作者手写 Frontmatter 摘要 > 结算代理派生摘要 > 确定性多节拍启发摘要（严格隔离未来章）"
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {macroMap.chapters.map((ch) => (
                <div
                  key={ch.docId}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "var(--tb-radius-sm)",
                    background: "var(--tb-bg-subtle)",
                    border: "1px solid var(--tb-border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <strong style={{ fontFamily: "var(--tb-font-serif)", fontSize: 14 }}>
                      第 {ch.tick} 章 · {ch.title}
                    </strong>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Badge
                        tone={
                          ch.digestSource === "frontmatter"
                            ? "gold"
                            : ch.digestSource === "checkpoint_agent"
                              ? "success"
                              : "neutral"
                        }
                        size="sm"
                      >
                        {ch.digestSource === "frontmatter"
                          ? "人工摘要"
                          : ch.digestSource === "checkpoint_agent"
                            ? "结算派生"
                            : "启发提炼"}
                      </Badge>
                      <Badge tone="neutral" size="sm">
                        {ch.wordCount} 字
                      </Badge>
                    </div>
                  </div>
                  <p
                    style={{
                      margin: 0,
                      fontSize: 13,
                      lineHeight: 1.7,
                      color: "var(--tb-ink-secondary)",
                    }}
                  >
                    {ch.summary}
                  </p>
                  {ch.keyBeats && ch.keyBeats.length > 0 ? (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {ch.keyBeats.map((beat, idx) => (
                        <Badge key={`${ch.docId}-beat-${idx}`} tone="neutral" size="sm">
                          {beat}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </Card>

          {/* Arc Trajectories Grid */}
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h2 style={{ margin: 0, fontFamily: "var(--tb-font-serif)", fontSize: 18 }}>
                人物与意象弧光轨迹 · 第 {snapshot?.asOfTick} 章截面
              </h2>
              <Badge tone="neutral">
                共 {Math.max(macroMap.trajectories.length, snapshot?.states.length ?? 0)} 个符号节点
              </Badge>
            </div>

            {macroMap.trajectories.length === 0 && (snapshot?.states.length ?? 0) === 0 ? (
              <EmptyState title="该时间截面暂无符号轨迹" />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {(macroMap.trajectories.length > 0
                  ? macroMap.trajectories
                  : (snapshot?.states ?? []).map((st) => ({
                      symbolId: st.symbol.id,
                      name: st.symbol.canonicalName,
                      kind: st.symbol.kind,
                      ...st.trajectory,
                    }))
                ).map((arc) => {
                  const folded = stateBySymbolId.get(arc.symbolId);
                  return (
                    <ArcTrajectoryCard
                      key={arc.symbolId}
                      symbolId={arc.symbolId}
                      name={arc.name}
                      effectiveName={folded?.effectiveName}
                      kind={arc.kind}
                      originState={arc.originState}
                      turningPoint={arc.turningPoint}
                      currentState={arc.currentState}
                      horizonTrend={arc.horizonTrend}
                      attributes={folded?.attributes}
                      knowing={folded?.knowing}
                      knowingLabels={knowingLabels}
                      secretTier={folded?.symbol.secretTier}
                    />
                  );
                })}
              </div>
            )}
          </div>

          {/* Who Knows What Matrix */}
          {epistemicMatrix.actors.length > 0 && epistemicMatrix.secretKeys.length > 0 ? (
            <Card
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Eye size={15} style={{ color: "var(--tb-accent)" }} />
                  Who Knows What 视角认知矩阵（As-Of T{snapshot?.asOfTick}）
                </span>
              }
              subtitle="严格区分上帝视角与各角色在当前章节的知情 / 起疑 / 误信 / 不知状态"
              noPadding
            >
              <div className="studio-table-wrap" style={{ border: "none", borderRadius: 0 }}>
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>角色</th>
                      {epistemicMatrix.secretKeys.map((sk) => (
                        <th key={sk}>{knowingLabels[sk] ?? sk}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {epistemicMatrix.actors.map((actor) => (
                      <tr key={actor.symbol.id}>
                        <td>
                          <strong>{actor.effectiveName}</strong>
                        </td>
                        {epistemicMatrix.secretKeys.map((sk) => {
                          const level = actor.knowing[sk] ?? "unaware";
                          const meta = KNOWING_BADGE[level] ?? KNOWING_BADGE.unaware;
                          return (
                            <td key={sk}>
                              <Badge tone={meta.tone} size="sm">
                                {meta.label}
                              </Badge>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : null}

          {/* Open Loops & Dormant Motifs */}
          <div className="studio-grid-2">
            <Card
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Bookmark size={15} style={{ color: "var(--tb-accent)" }} />
                  未收伏笔 (Open Loops · {macroMap.openLoops.length})
                </span>
              }
            >
              {macroMap.openLoops.length === 0 ? (
                <EmptyState title="暂无未收伏笔" />
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {macroMap.openLoops.map((loop) => (
                    <div
                      key={loop.id}
                      style={{
                        padding: "10px 12px",
                        borderRadius: "var(--tb-radius-sm)",
                        background: "var(--tb-bg-subtle)",
                        border: "1px solid var(--tb-border)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          marginBottom: 4,
                        }}
                      >
                        <strong>{loop.title}</strong>
                        <Badge
                          tone={
                            loop.status === "resolved"
                              ? "success"
                              : loop.status === "echoed"
                                ? "gold"
                                : "accent"
                          }
                          size="sm"
                        >
                          {loop.status === "resolved"
                            ? "已回收"
                            : loop.status === "echoed"
                              ? "已呼应"
                              : "待回收"}
                        </Badge>
                      </div>
                      <p style={{ margin: "0 0 6px", fontSize: 12.5, color: "var(--tb-ink-secondary)" }}>
                        {loop.description}
                      </p>
                      <div style={{ fontSize: 11.5, color: "var(--tb-ink-muted)" }}>
                        埋设于第 {loop.plantedAtTick} 章 · 最近提及第 {loop.lastMentionedTick} 章
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Clock size={15} style={{ color: "var(--tb-gold)" }} />
                  沉睡意象 (Dormant Motifs · {macroMap.dormantMotifs.length})
                </span>
              }
            >
              {macroMap.dormantMotifs.length === 0 ? (
                <EmptyState title="暂无沉睡意象" description="跨章回响意象会在久未出现时浮现提示。" />
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {macroMap.dormantMotifs.map((motif) => (
                    <div
                      key={motif.symbolId}
                      style={{
                        padding: "10px 12px",
                        borderRadius: "var(--tb-radius-sm)",
                        background: "var(--tb-bg-subtle)",
                        border: "1px solid var(--tb-border)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          marginBottom: 4,
                        }}
                      >
                        <strong style={{ fontFamily: "var(--tb-font-serif)" }}>
                          {motif.name}
                        </strong>
                        <Badge tone="gold" size="sm">
                          上次出现：第 {motif.lastSeenTick} 章
                        </Badge>
                      </div>
                      {motif.sampleQuote ? (
                        <blockquote className="tb-diag-quote">「{motif.sampleQuote}」</blockquote>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
};
