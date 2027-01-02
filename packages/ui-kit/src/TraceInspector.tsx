import React, { useState } from "react";
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Layers,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { Badge, EmptyState } from "./primitives";

export interface TraceZoomPullItem {
  tool: string;
  args: unknown;
  resultPreview: string;
  timestamp: number;
}

export interface TraceWireFrameItem {
  direction: "out" | "in";
  timestamp: number;
  method?: string;
  summary: string;
  payload: unknown;
}

export interface TraceSnapshotView {
  traceId: string;
  taskKind: string;
  agentId: string;
  modelId?: string;
  sandboxMode: "os_enforced" | "protocol_enforced" | "mock";
  compiledAt: string;
  compiledBrief: unknown;
  zoomPullLogs: TraceZoomPullItem[];
  acpFrames: TraceWireFrameItem[];
  blockedNativeTools: string[];
  tokenUsage?: Record<string, number>;
}

export interface TraceInspectorProps {
  trace: TraceSnapshotView | null;
}

const SANDBOX_META: Record<
  TraceSnapshotView["sandboxMode"],
  { label: string; tone: "success" | "gold" | "neutral" }
> = {
  os_enforced: { label: "沙箱已启用", tone: "success" },
  protocol_enforced: { label: "协议隔离", tone: "gold" },
  mock: { label: "离线演示", tone: "neutral" },
};

function classifyZoomScale(tool: string): { label: string; tone: "accent" | "gold" | "success" | "neutral" } {
  const lower = tool.toLowerCase();
  if (lower.includes("macro") || lower.includes("workspace")) {
    return { label: "宏观", tone: "accent" };
  }
  if (lower.includes("arc") || lower.includes("symbol")) {
    return { label: "轨迹", tone: "gold" };
  }
  if (lower.includes("span") || lower.includes("passage") || lower.includes("read")) {
    return { label: "段落", tone: "success" };
  }
  return { label: "提交", tone: "neutral" };
}

function formatTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) {
    return "—";
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) {
    return String(ts);
  }
  return d.toLocaleTimeString("zh-CN", { hour12: false });
}

interface JsonNodeProps {
  label?: string;
  value: unknown;
  depth?: number;
}

const JsonTreeNode: React.FC<JsonNodeProps> = ({ label, value, depth = 0 }) => {
  const [expanded, setExpanded] = useState(depth < 2);

  if (value === null || value === undefined || typeof value !== "object") {
    return (
      <div style={{ paddingLeft: depth * 14 }}>
        {label ? <span style={{ color: "var(--tb-ink-muted)" }}>{label}: </span> : null}
        <span
          style={{
            color:
              typeof value === "string"
                ? "var(--tb-success)"
                : typeof value === "number" || typeof value === "boolean"
                  ? "var(--tb-accent)"
                  : "var(--tb-ink-muted)",
          }}
        >
          {typeof value === "string" ? `"${value}"` : String(value)}
        </span>
      </div>
    );
  }

  const isArray = Array.isArray(value);
  const entries = isArray
    ? value.map((item, idx) => [String(idx), item] as const)
    : Object.entries(value as Record<string, unknown>);

  return (
    <div style={{ paddingLeft: depth * 14 }}>
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          border: "none",
          background: "transparent",
          padding: 0,
          cursor: "pointer",
          color: "var(--tb-ink-primary)",
          fontFamily: "var(--tb-font-mono)",
          fontSize: 12,
        }}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {label ? <span style={{ color: "var(--tb-ink-secondary)" }}>{label}: </span> : null}
        <span style={{ color: "var(--tb-ink-muted)" }}>
          {isArray ? `[${entries.length}]` : `{${entries.length}}`}
        </span>
      </button>
      {expanded ? (
        <div>
          {entries.map(([k, v]) => (
            <JsonTreeNode key={k} label={k} value={v} depth={depth + 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
};

export const TraceInspector: React.FC<TraceInspectorProps> = ({ trace }) => {
  const [openZoom, setOpenZoom] = useState(true);
  const [openBrief, setOpenBrief] = useState(false);
  const [openWire, setOpenWire] = useState(true);
  const [expandedFrameIdx, setExpandedFrameIdx] = useState<number | null>(null);

  if (!trace) {
    return <EmptyState icon={<Terminal size={18} />} title="选择一条日志查看详情" />;
  }

  const sandboxMeta = SANDBOX_META[trace.sandboxMode] ?? SANDBOX_META.protocol_enforced;
  const tokenEntries = Object.entries(trace.tokenUsage ?? {});

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div
        className="tb-card"
        style={{
          padding: "12px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Badge tone={sandboxMeta.tone} icon={<ShieldCheck size={12} />}>
              {sandboxMeta.label}
            </Badge>
            <Badge tone="accent">{trace.taskKind}</Badge>
            <Badge tone="neutral">{trace.agentId}</Badge>
            {trace.modelId ? <Badge tone="neutral">{trace.modelId}</Badge> : null}
          </div>
          <span style={{ fontFamily: "var(--tb-font-mono)", fontSize: 11, color: "var(--tb-ink-muted)" }}>
            {trace.traceId}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            fontSize: 12,
            color: "var(--tb-ink-muted)",
          }}
        >
          <span>{trace.compiledAt}</span>
          {tokenEntries.length > 0 ? (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {tokenEntries.map(([k, v]) => (
                <Badge key={k} tone="neutral" size="sm">
                  {k}: {v}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {trace.blockedNativeTools.length > 0 ? (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: "var(--tb-radius-md)",
            border: "1px solid var(--tb-danger)",
            background: "var(--tb-danger-soft)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12.5,
              fontWeight: 600,
              color: "var(--tb-danger)",
            }}
          >
            <ShieldAlert size={14} />
            <span>已拦截 {trace.blockedNativeTools.length} 次越权调用</span>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {trace.blockedNativeTools.map((tool, idx) => (
              <Badge key={`${tool}-${idx}`} tone="danger" size="sm">
                {tool}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}

      <div className="tb-trace-section">
        <button
          type="button"
          className="tb-trace-toggle"
          onClick={() => setOpenZoom((o) => !o)}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Layers size={14} style={{ color: "var(--tb-accent)" }} />
            <span>按需上下文读取</span>
            <Badge tone="neutral" size="sm">
              {trace.zoomPullLogs.length}
            </Badge>
          </span>
          {openZoom ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>

        {openZoom ? (
          <div className="tb-trace-content">
            {trace.zoomPullLogs.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--tb-ink-muted)" }}>
                无额外读取记录。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {trace.zoomPullLogs.map((item, idx) => {
                  const scale = classifyZoomScale(item.tool);
                  return (
                    <div key={`${item.tool}-${idx}`} className="tb-wire-item">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          flexWrap: "wrap",
                          marginBottom: 4,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <Badge tone={scale.tone} size="sm">
                            {scale.label}
                          </Badge>
                          <code style={{ fontFamily: "var(--tb-font-mono)", fontSize: 12 }}>
                            {item.tool}
                          </code>
                        </div>
                        <span style={{ fontSize: 11, color: "var(--tb-ink-muted)" }}>
                          {formatTime(item.timestamp)}
                        </span>
                      </div>
                      <div
                        style={{
                          fontFamily: "var(--tb-font-mono)",
                          fontSize: 11.5,
                          color: "var(--tb-ink-muted)",
                          marginBottom: 4,
                          wordBreak: "break-all",
                        }}
                      >
                        {JSON.stringify(item.args)}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--tb-ink-secondary)" }}>
                        {item.resultPreview}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <div className="tb-trace-section">
        <button
          type="button"
          className="tb-trace-toggle"
          onClick={() => setOpenBrief((o) => !o)}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Terminal size={14} style={{ color: "var(--tb-gold)" }} />
            <span>编译上下文快照</span>
          </span>
          {openBrief ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>

        {openBrief ? (
          <div
            className="tb-trace-content tb-json-tree"
            style={{ maxHeight: 360, overflow: "auto" }}
          >
            <JsonTreeNode value={trace.compiledBrief} />
          </div>
        ) : null}
      </div>

      <div className="tb-trace-section">
        <button
          type="button"
          className="tb-trace-toggle"
          onClick={() => setOpenWire((o) => !o)}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Activity size={14} style={{ color: "var(--tb-success)" }} />
            <span>ACP 通信记录</span>
            <Badge tone="neutral" size="sm">
              {trace.acpFrames.length}
            </Badge>
          </span>
          {openWire ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>

        {openWire ? (
          <div className="tb-trace-content">
            {trace.acpFrames.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--tb-ink-muted)" }}>
                无通信帧记录。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {trace.acpFrames.map((frame, idx) => {
                  const isOut = frame.direction === "out";
                  const isExpanded = expandedFrameIdx === idx;
                  return (
                    <div key={idx} className="tb-wire-item">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          cursor: "pointer",
                        }}
                        onClick={() => setExpandedFrameIdx(isExpanded ? null : idx)}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <Badge
                            tone={isOut ? "accent" : "success"}
                            size="sm"
                            icon={isOut ? <ArrowUpRight size={11} /> : <ArrowDownLeft size={11} />}
                          >
                            {isOut ? "发" : "收"}
                          </Badge>
                          {frame.method ? (
                            <code style={{ fontFamily: "var(--tb-font-mono)", fontSize: 12 }}>
                              {frame.method}
                            </code>
                          ) : null}
                          <span style={{ fontSize: 12.5, color: "var(--tb-ink-primary)" }}>
                            {frame.summary}
                          </span>
                        </div>
                        <span style={{ fontSize: 11, color: "var(--tb-ink-muted)", flexShrink: 0 }}>
                          {formatTime(frame.timestamp)}
                        </span>
                      </div>

                      {isExpanded ? (
                        <pre
                          style={{
                            margin: "8px 0 0",
                            padding: "8px 10px",
                            borderRadius: "var(--tb-radius-sm)",
                            background: "var(--tb-bg-subtle)",
                            fontFamily: "var(--tb-font-mono)",
                            fontSize: 11.5,
                            overflowX: "auto",
                            maxHeight: 220,
                          }}
                        >
                          {JSON.stringify(frame.payload, null, 2)}
                        </pre>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
};
