import React, { useState } from "react";
import { BookOpen, FolderOpen, Globe, Plus, X } from "lucide-react";
import type {
  ExampleWorkspaceHint,
  GenreId,
  WorkspaceSummary,
} from "@typibook/contracts";
import { Button, Modal, SegmentedControl, Select } from "@typibook/ui-kit";
import type { RemoteConnectionConfig } from "../desktop-bridge";

export interface WelcomeScreenProps {
  workspaces: WorkspaceSummary[];
  examples: ExampleWorkspaceHint[];
  busy: boolean;
  isDesktop: boolean;
  remoteConfig: RemoteConnectionConfig;
  onSaveRemoteConfig: (next: RemoteConnectionConfig) => void;
  onPickDirectory?: (title?: string) => Promise<string | null>;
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

function joinFolderAndBookName(parentDir: string, bookName: string): string {
  const trimmedParent = parentDir.replace(/[/\\]+$/, "");
  const cleanName = bookName.trim().replace(/[/\\:*?"<>|]+/g, "-");
  if (!cleanName) return trimmedParent;
  const lastSeg = trimmedParent.split(/[/\\]/).pop() ?? "";
  if (lastSeg === cleanName) return trimmedParent;
  return `${trimmedParent}/${cleanName}`;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  workspaces,
  examples,
  busy,
  isDesktop,
  remoteConfig,
  onSaveRemoteConfig,
  onPickDirectory,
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

  // Optional remote connection dialog on welcome screen
  const [connOpen, setConnOpen] = useState(false);
  const [connEnabled, setConnEnabled] = useState(remoteConfig.enabled);
  const [connUrl, setConnUrl] = useState(remoteConfig.baseUrl);
  const [connToken, setConnToken] = useState(remoteConfig.authToken);

  const handleBrowseFolder = async () => {
    if (!onPickDirectory) return;
    const picked = await onPickDirectory(
      mode === "init" ? "选择新作品存放目录" : "选择已有作品目录",
    );
    if (!picked) return;
    if (mode === "open") {
      setRootPath(picked);
      await onMountWorkspace(picked);
    } else {
      setRootPath(name.trim() ? joinFolderAndBookName(picked, name) : picked);
    }
  };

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
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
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

          <Button
            variant="ghost"
            size="sm"
            icon={<Globe size={13} />}
            onClick={() => {
              setConnEnabled(remoteConfig.enabled);
              setConnUrl(remoteConfig.baseUrl);
              setConnToken(remoteConfig.authToken);
              setConnOpen(true);
            }}
          >
            {remoteConfig.enabled ? "远程服务" : "连接"}
          </Button>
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
                <label className="studio-form-label">存放路径</label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    className="tb-input"
                    value={rootPath}
                    onChange={(e) => setRootPath(e.target.value)}
                    placeholder="/Users/you/Documents/my-book"
                  />
                  {isDesktop && onPickDirectory ? (
                    <Button
                      variant="secondary"
                      size="md"
                      icon={<FolderOpen size={13} />}
                      onClick={() => void handleBrowseFolder()}
                    >
                      选择
                    </Button>
                  ) : null}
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

              <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 4 }}>
                <Button
                  variant="primary"
                  size="md"
                  loading={busy}
                  disabled={!rootPath.trim()}
                  onClick={() => void handleSubmit()}
                >
                  创建并开始写作
                </Button>
              </div>
            </>
          ) : (
            <>
              {isDesktop && onPickDirectory ? (
                <Button
                  variant="primary"
                  size="md"
                  icon={<FolderOpen size={14} />}
                  loading={busy}
                  onClick={() => void handleBrowseFolder()}
                >
                  选择本地作品文件夹…
                </Button>
              ) : null}

              <div className="studio-form-field">
                <label className="studio-form-label">
                  {isDesktop ? "或输入目录路径" : "本地目录路径"}
                </label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    className="tb-input"
                    value={rootPath}
                    onChange={(e) => setRootPath(e.target.value)}
                    placeholder="/Users/you/Documents/my-book"
                  />
                  <Button
                    variant={isDesktop ? "secondary" : "primary"}
                    size="md"
                    loading={busy}
                    disabled={!rootPath.trim()}
                    onClick={() => void handleSubmit()}
                  >
                    打开
                  </Button>
                </div>
              </div>
            </>
          )}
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

      <Modal
        open={connOpen}
        onClose={() => setConnOpen(false)}
        title="引擎连接设置"
        maxWidth={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConnOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={connEnabled && !connUrl.trim()}
              onClick={() => {
                onSaveRemoteConfig({
                  enabled: connEnabled,
                  baseUrl: connUrl.trim(),
                  authToken: connToken.trim(),
                });
                setConnOpen(false);
              }}
            >
              保存并重连
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <SegmentedControl<"local" | "remote">
            ariaLabel="服务端模式"
            value={connEnabled ? "remote" : "local"}
            onChange={(v) => setConnEnabled(v === "remote")}
            options={[
              { value: "local", label: isDesktop ? "内置本地引擎" : "当前同源服务" },
              { value: "remote", label: "自定义远程服务" },
            ]}
          />
          {connEnabled ? (
            <>
              <div className="studio-form-field">
                <label className="studio-form-label">服务端地址</label>
                <input
                  className="tb-input"
                  value={connUrl}
                  onChange={(e) => setConnUrl(e.target.value)}
                  placeholder="https://book.example.com"
                />
              </div>
              <div className="studio-form-field">
                <label className="studio-form-label">访问 Token（可选）</label>
                <input
                  className="tb-input"
                  type="password"
                  value={connToken}
                  onChange={(e) => setConnToken(e.target.value)}
                  placeholder="Bearer Token"
                />
              </div>
            </>
          ) : null}
        </div>
      </Modal>
    </div>
  );
};
