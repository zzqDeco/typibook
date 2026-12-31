import React, { useState } from "react";
import { BookOpen, FolderOpen, Plus, X } from "lucide-react";
import type {
  ExampleWorkspaceHint,
  GenreId,
  WorkspaceSummary,
} from "@typibook/contracts";
import { Button, SegmentedControl, Select } from "@typibook/ui-kit";

export interface WelcomeScreenProps {
  workspaces: WorkspaceSummary[];
  examples: ExampleWorkspaceHint[];
  busy: boolean;
  onSelectWorkspace: (wsId: string) => void;
  onCloseWorkspace: (wsId: string) => Promise<void>;
  onCreateWorkspace: (input: {
    rootPath: string;
    name: string;
    genre: GenreId;
    initialChapterTitle?: string;
  }) => Promise<void>;
  onMountWorkspace: (rootPath: string) => Promise<void>;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  workspaces,
  examples,
  busy,
  onSelectWorkspace,
  onCloseWorkspace,
  onCreateWorkspace,
  onMountWorkspace,
}) => {
  const [mode, setMode] = useState<"init" | "open">("init");
  const [rootPath, setRootPath] = useState("");
  const [name, setName] = useState("");
  const [genre, setGenre] = useState<GenreId>("long-fiction");
  const [initialChapter, setInitialChapter] = useState("");

  const handleSubmit = async () => {
    if (!rootPath.trim()) return;
    if (mode === "init") {
      await onCreateWorkspace({
        rootPath: rootPath.trim(),
        name: name.trim() || rootPath.trim().split(/[/\\]/).pop() || "新作品",
        genre,
        initialChapterTitle: initialChapter.trim() || undefined,
      });
    } else {
      await onMountWorkspace(rootPath.trim());
    }
  };

  return (
    <div className="studio-welcome">
      <div className="studio-welcome-inner">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="studio-seal" aria-hidden="true">
            墨
          </span>
          <span
            style={{
              fontFamily: "var(--tb-font-serif)",
              fontSize: 22,
              fontWeight: 700,
              letterSpacing: "0.02em",
            }}
          >
            Typibook
          </span>
        </div>

        {workspaces.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ fontSize: 12, color: "var(--tb-ink-muted)" }}>已打开的作品</div>
            {workspaces.map((ws) => (
              <div
                key={ws.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "10px 12px",
                  borderRadius: "var(--tb-radius-md)",
                  border: "1px solid var(--tb-border)",
                  background: "var(--tb-bg-subtle)",
                }}
              >
                <button
                  type="button"
                  onClick={() => onSelectWorkspace(ws.id)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    textAlign: "left",
                    border: "none",
                    background: "transparent",
                    padding: 0,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    color: "var(--tb-ink-primary)",
                    fontFamily: "var(--tb-font-serif)",
                    fontSize: 15,
                    fontWeight: 600,
                  }}
                >
                  <BookOpen size={15} style={{ color: "var(--tb-accent)", flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {ws.name}
                  </span>
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`关闭 ${ws.name}`}
                  onClick={() => void onCloseWorkspace(ws.id)}
                >
                  <X size={13} />
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="studio-welcome-panel">
          <SegmentedControl<"init" | "open">
            ariaLabel="打开方式"
            value={mode}
            onChange={setMode}
            options={[
              { value: "init", label: "新建作品", icon: <Plus size={13} /> },
              { value: "open", label: "打开本地目录", icon: <FolderOpen size={13} /> },
            ]}
          />

          <div className="studio-form-field">
            <label className="studio-form-label">本地目录路径</label>
            <input
              className="tb-input"
              value={rootPath}
              onChange={(e) => setRootPath(e.target.value)}
              placeholder="/Users/you/Documents/my-book"
            />
          </div>

          {mode === "init" ? (
            <>
              <div className="studio-grid-2">
                <div className="studio-form-field">
                  <label className="studio-form-label">作品名称</label>
                  <input
                    className="tb-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="我的作品"
                  />
                </div>
                <div className="studio-form-field">
                  <label className="studio-form-label">体裁</label>
                  <Select
                    ariaLabel="作品体裁"
                    value={genre}
                    onChange={(v) => setGenre(v as GenreId)}
                    options={[
                      { value: "long-fiction", label: "长篇小说" },
                      { value: "short-fiction", label: "短篇小说" },
                      { value: "essay", label: "随笔散文" },
                      { value: "diary", label: "私人日记" },
                    ]}
                  />
                </div>
              </div>

              <div className="studio-form-field">
                <label className="studio-form-label">第一章标题（可选）</label>
                <input
                  className="tb-input"
                  value={initialChapter}
                  onChange={(e) => setInitialChapter(e.target.value)}
                  placeholder="第一章"
                />
              </div>
            </>
          ) : null}

          <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 4 }}>
            <Button
              variant="primary"
              size="md"
              loading={busy}
              disabled={!rootPath.trim()}
              onClick={() => void handleSubmit()}
            >
              {mode === "init" ? "创建并开始写作" : "打开作品"}
            </Button>
          </div>
        </div>

        {examples.length > 0 ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              fontSize: 12.5,
              color: "var(--tb-ink-muted)",
            }}
          >
            <span>或体验示例：</span>
            {examples.map((ex, idx) => (
              <React.Fragment key={ex.id}>
                {idx > 0 ? <span>·</span> : null}
                <button
                  type="button"
                  className="studio-example-link"
                  disabled={busy}
                  onClick={() => void onMountWorkspace(ex.rootPath)}
                >
                  {ex.name}
                </button>
              </React.Fragment>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
};
