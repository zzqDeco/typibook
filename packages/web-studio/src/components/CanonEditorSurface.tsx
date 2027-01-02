import React, { useEffect, useState } from "react";
import { PanelLeft, PanelRight, Save, Trash2 } from "lucide-react";
import type {
  CanonEntityDoc,
  CanonOverviewResponse,
  SecretTier,
  SymbolKind,
  UpsertCanonEntityRequest,
} from "@typibook/contracts";
import { Button, Select } from "@typibook/ui-kit";

export type CanonSelection =
  | { kind: "north_star" }
  | { kind: "style" }
  | { kind: "entity"; entityId: string };

export interface CanonEditorSurfaceProps {
  selection: CanonSelection;
  canon: CanonOverviewResponse;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  chatOpen: boolean;
  onToggleChat: () => void;
  onSaveDocs: (patch: { northStarMarkdown?: string; styleMarkdown?: string }) => Promise<void>;
  onSaveEntity: (req: UpsertCanonEntityRequest) => Promise<void>;
  onDeleteEntity: (entityId: string) => Promise<void>;
}

function formatAliases(aliases: Array<{ alias: string; fromTick: number }>): string {
  return aliases.map((a) => (a.fromTick > 0 ? `${a.alias}:${a.fromTick}` : a.alias)).join(", ");
}

function parseAliases(raw: string): Array<{ alias: string; fromTick: number }> {
  return raw
    .split(/[,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const idx = Math.max(part.lastIndexOf(":"), part.lastIndexOf("："));
      if (idx > 0) {
        const alias = part.slice(0, idx).trim();
        const tick = Number.parseInt(part.slice(idx + 1).trim(), 10);
        if (alias && !Number.isNaN(tick) && tick >= 0) {
          return { alias, fromTick: tick };
        }
      }
      return { alias: part, fromTick: 0 };
    });
}

export const CanonEditorSurface: React.FC<CanonEditorSurfaceProps> = ({
  selection,
  canon,
  sidebarOpen,
  onToggleSidebar,
  chatOpen,
  onToggleChat,
  onSaveDocs,
  onSaveEntity,
  onDeleteEntity,
}) => {
  const [textDraft, setTextDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const entity: CanonEntityDoc | undefined =
    selection.kind === "entity"
      ? canon.entities.find((e) => e.id === selection.entityId)
      : undefined;

  const [name, setName] = useState("");
  const [kind, setKind] = useState<SymbolKind>("character");
  const [secretTier, setSecretTier] = useState<SecretTier>("open");
  const [aliasesText, setAliasesText] = useState("");
  const [description, setDescription] = useState("");
  const [originState, setOriginState] = useState("");
  const [horizonTrend, setHorizonTrend] = useState("");
  const [maskPresentation, setMaskPresentation] = useState("");
  const [truth, setTruth] = useState("");
  const [bodyNotes, setBodyNotes] = useState("");

  useEffect(() => {
    if (selection.kind === "north_star") {
      setTextDraft(canon.northStarMarkdown);
    } else if (selection.kind === "style") {
      setTextDraft(canon.styleMarkdown);
    } else if (entity) {
      setName(entity.name);
      setKind(entity.kind);
      setSecretTier(entity.secretTier);
      setAliasesText(formatAliases(entity.aliases));
      setDescription(entity.description ?? "");
      setOriginState(entity.originState ?? "");
      setHorizonTrend(entity.horizonTrend ?? "");
      setMaskPresentation(entity.maskPresentation ?? "");
      setTruth(entity.truth ?? "");
      setBodyNotes(entity.bodyNotes ?? "");
    }
  }, [selection, canon, entity]);

  const handleSaveDoc = async () => {
    setSaving(true);
    try {
      if (selection.kind === "north_star") {
        await onSaveDocs({ northStarMarkdown: textDraft });
      } else if (selection.kind === "style") {
        await onSaveDocs({ styleMarkdown: textDraft });
      } else if (entity) {
        await onSaveEntity({
          id: entity.id,
          name: name.trim() || entity.name,
          kind,
          secretTier,
          aliases: parseAliases(aliasesText),
          description: description.trim() || undefined,
          originState: originState.trim() || undefined,
          horizonTrend: horizonTrend.trim() || undefined,
          maskPresentation: maskPresentation.trim() || undefined,
          truth: truth.trim() || undefined,
          readerQuestion: entity.readerQuestion,
          secretKeywords: entity.secretKeywords,
          attributes: entity.attributes,
          knowing: entity.knowing,
          bodyNotes,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="tb-article-shell">
      <div className="tb-article-topbar">
        <div className="tb-manuscript-metrics">
          <Button
            variant="ghost"
            size="sm"
            aria-label={sidebarOpen ? "收起目录" : "展开目录"}
            icon={<PanelLeft size={15} />}
            onClick={onToggleSidebar}
          />
          <span>设定</span>
        </div>

        <div className="tb-manuscript-metrics">
          {entity ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 size={13} />}
              onClick={() => void onDeleteEntity(entity.id)}
            >
              删除
            </Button>
          ) : null}
          <Button
            variant="primary"
            size="sm"
            icon={<Save size={13} />}
            loading={saving}
            onClick={() => void handleSaveDoc()}
          >
            保存
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={chatOpen ? "收起 AI 对话" : "展开 AI 对话"}
            icon={<PanelRight size={15} />}
            onClick={onToggleChat}
          />
        </div>
      </div>

      <article className="tb-article-paper">
        <div style={{ maxWidth: "var(--tb-measure)", margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
          {selection.kind === "north_star" || selection.kind === "style" ? (
            <>
              <h1 className="tb-manuscript-title">
                {selection.kind === "north_star" ? "作品主旨" : "文风与忌词"}
              </h1>
              <textarea
                className="tb-source-editor"
                style={{
                  border: "none",
                  background: "transparent",
                  padding: 0,
                  fontFamily:
                    selection.kind === "north_star" ? "var(--tb-font-serif)" : "var(--tb-font-mono)",
                  fontSize: selection.kind === "north_star" ? 17 : 13.5,
                  lineHeight: 1.9,
                  minHeight: "60vh",
                }}
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void handleSaveDoc();
                  }
                }}
              />
            </>
          ) : entity ? (
            <>
              <h1 className="tb-manuscript-title">{entity.name}</h1>

              <div className="studio-grid-2">
                <div className="studio-form-field">
                  <label className="studio-form-label">名称</label>
                  <input
                    className="tb-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="studio-form-field">
                  <label className="studio-form-label">分类</label>
                  <Select
                    ariaLabel="分类"
                    value={kind}
                    onChange={(v) => setKind(v as SymbolKind)}
                    options={[
                      { value: "character", label: "人物" },
                      { value: "location", label: "地点" },
                      { value: "item", label: "器物" },
                      { value: "secret", label: "暗线" },
                      { value: "motif", label: "意象" },
                      { value: "person", label: "现实人物" },
                      { value: "mood", label: "心绪" },
                      { value: "concept", label: "概念" },
                    ]}
                  />
                </div>
              </div>

              <div className="studio-grid-2">
                <div className="studio-form-field">
                  <label className="studio-form-label">别称（支持 别名:起始章）</label>
                  <input
                    className="tb-input"
                    value={aliasesText}
                    onChange={(e) => setAliasesText(e.target.value)}
                    placeholder="例如：沈账房:1"
                  />
                </div>
                <div className="studio-form-field">
                  <label className="studio-form-label">保密级别</label>
                  <Select
                    ariaLabel="保密级别"
                    value={secretTier}
                    onChange={(v) => setSecretTier(v as SecretTier)}
                    options={[
                      { value: "open", label: "公开" },
                      { value: "confidential", label: "机密" },
                      { value: "top_secret", label: "绝密" },
                    ]}
                  />
                </div>
              </div>

              <div className="studio-form-field">
                <label className="studio-form-label">简介</label>
                <input
                  className="tb-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div className="studio-grid-2">
                <div className="studio-form-field">
                  <label className="studio-form-label">初期状态</label>
                  <input
                    className="tb-input"
                    value={originState}
                    onChange={(e) => setOriginState(e.target.value)}
                  />
                </div>
                <div className="studio-form-field">
                  <label className="studio-form-label">后续走向</label>
                  <input
                    className="tb-input"
                    value={horizonTrend}
                    onChange={(e) => setHorizonTrend(e.target.value)}
                  />
                </div>
              </div>

              {secretTier !== "open" || maskPresentation || truth ? (
                <div className="studio-grid-2">
                  <div className="studio-form-field">
                    <label className="studio-form-label">外在表象</label>
                    <textarea
                      className="tb-textarea"
                      rows={2}
                      value={maskPresentation}
                      onChange={(e) => setMaskPresentation(e.target.value)}
                    />
                  </div>
                  <div className="studio-form-field">
                    <label className="studio-form-label">幕后真相</label>
                    <textarea
                      className="tb-textarea"
                      rows={2}
                      value={truth}
                      onChange={(e) => setTruth(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}

              <div className="studio-form-field">
                <label className="studio-form-label">笔记</label>
                <textarea
                  className="tb-textarea"
                  rows={8}
                  style={{ fontFamily: "var(--tb-font-serif)", fontSize: 15.5, lineHeight: 1.85 }}
                  value={bodyNotes}
                  onChange={(e) => setBodyNotes(e.target.value)}
                />
              </div>
            </>
          ) : null}
        </div>
      </article>
    </div>
  );
};
