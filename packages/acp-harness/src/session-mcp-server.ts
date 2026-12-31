import * as fs from "node:fs";
import * as path from "node:path";
import type {
  MediatedTaskKind,
  MediatedToolHandlers,
  ZoomPullLog,
} from "@typibook/contracts";

function readHarnessPackageVersion(): string {
  try {
    const pkgPath = path.resolve(import.meta.dir, "../package.json");
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return parsed.version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
}

const HARNESS_VERSION = readHarnessPackageVersion();

export interface SessionMcpHooks {
  onZoomPull?: (entry: ZoomPullLog) => void;
  onSubmitted?: (toolName: string, result: unknown) => void;
  onToolCall?: (event: {
    tool: string;
    status: "started" | "completed" | "failed";
    preview?: string;
    timestamp: number;
  }) => void;
}

export interface SessionMcpStats {
  pullCount: number;
  maxPulls: number;
  submittedViaMcp: boolean;
  zoomPullLogs: ZoomPullLog[];
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
  };
}

interface RegisteredSession {
  token: string;
  taskKind: MediatedTaskKind;
  handlers: MediatedToolHandlers;
  maxPulls: number;
  hooks?: SessionMcpHooks;
  pullCount: number;
  submittedViaMcp: boolean;
  zoomPullLogs: ZoomPullLog[];
}

const ZOOM_PULL_TOOLS = new Set([
  "inspect_macro_map",
  "trace_symbol_arc",
  "read_projected_spans",
]);

const WRITER_TOOLS: McpToolDefinition[] = [
  {
    name: "get_compiled_workspace",
    description:
      "Retrieve the compiled literary workspace brief (style spec, macro narrative map, epistemic boundary, previous tail, and projected target spans).",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "inspect_macro_map",
    description:
      "Inspect the macro narrative map (chapters, arc trajectories, open loops, dormant motifs, and temporal contradictions) up to the current tick.",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          description:
            "Optional focus scope such as 'chapters', 'trajectories', 'open_loops', 'motifs', or 'all'.",
        },
      },
      required: [],
    },
  },
  {
    name: "trace_symbol_arc",
    description:
      "Trace a character, location, item, secret, or motif's folded bi-temporal state, trajectory, and mentions up to the current tick.",
    inputSchema: {
      type: "object",
      properties: {
        symbolIdOrName: {
          type: "string",
          description: "Symbol ID, canonical name, or alias to trace.",
        },
      },
      required: ["symbolIdOrName"],
    },
  },
  {
    name: "read_projected_spans",
    description:
      "Read a projected range of spans from a manuscript document while respecting privacy masking and epistemic horizon rules.",
    inputSchema: {
      type: "object",
      properties: {
        docId: {
          type: "string",
          description: "Target manuscript document ID.",
        },
        startIndex: {
          type: "integer",
          description: "Starting span index (0-based, inclusive).",
        },
        endIndex: {
          type: "integer",
          description: "Ending span index (0-based, inclusive).",
        },
      },
      required: ["docId", "startIndex", "endIndex"],
    },
  },
  {
    name: "submit_prose_proposal",
    description:
      "Submit your finished literary prose proposal for the target span. Must be called to complete a writer run.",
    inputSchema: {
      type: "object",
      properties: {
        targetSpanId: {
          type: "string",
          description: "ID of the span to replace or insert after.",
        },
        mode: {
          type: "string",
          enum: ["replace", "insert_after"],
          description: "Whether to replace the target span or insert new prose after it.",
        },
        proseText: {
          type: "string",
          description: "The literary prose text being proposed.",
        },
        macroAlignmentNote: {
          type: "string",
          description: "Optional brief note describing how this prose aligns with the macro arc.",
        },
      },
      required: ["targetSpanId", "mode", "proseText"],
    },
  },
  {
    name: "propose_outline_adjustment",
    description:
      "Propose an optional macro outline adjustment when the drafting session reveals a beneficial structural refinement.",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short title summarizing the outline adjustment.",
        },
        rationale: {
          type: "string",
          description: "Reason the structural adjustment improves narrative coherence.",
        },
        suggestedChange: {
          type: "string",
          description: "Concrete description of the proposed outline change.",
        },
      },
      required: ["title", "rationale", "suggestedChange"],
    },
  },
];

const CHECKPOINT_LINTER_TOOLS: McpToolDefinition[] = [
  {
    name: "get_checkpoint_material",
    description:
      "Retrieve the chapter spans, narrow verification questions, and known symbols for checkpoint linting.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "submit_checkpoint_findings",
    description:
      "Submit extracted bi-temporal assertions and grounded diagnostics with exact verbatim quotes from the chapter spans.",
    inputSchema: {
      type: "object",
      properties: {
        assertions: {
          type: "array",
          description: "Bi-temporal factual assertions extracted from the manuscript.",
          items: {
            type: "object",
            properties: {
              subjectIds: {
                type: "array",
                items: { type: "string" },
              },
              predicate: { type: "string" },
              value: {},
              timeExpr: { type: "string" },
              quote: { type: "string" },
              confidence: { type: "number" },
            },
            required: ["subjectIds", "predicate", "value", "quote"],
          },
        },
        diagnostics: {
          type: "array",
          description: "Grounded continuity or craft diagnostics tied to specific span IDs.",
          items: {
            type: "object",
            properties: {
              spanId: { type: "string" },
              severity: {
                type: "string",
                enum: ["error", "warning", "hint"],
              },
              rubric: { type: "string" },
              quote: { type: "string" },
              message: { type: "string" },
              suggestion: { type: "string" },
            },
            required: ["spanId", "severity", "rubric", "quote", "message"],
          },
        },
        digest: {
          type: "object",
          description:
            "Optional concise rolling chapter digest (1-3 sentences) and 2-4 key narrative beats for middle-ground context compilation.",
          properties: {
            summary: { type: "string" },
            keyBeats: {
              type: "array",
              items: { type: "string" },
            },
          },
          required: ["summary"],
        },
      },
      required: ["assertions", "diagnostics"],
    },
  },
];

const BLIND_READER_TOOLS: McpToolDefinition[] = [
  {
    name: "get_blind_reading_passages",
    description:
      "Retrieve the redacted manuscript passages and secrecy evaluation question for blind-reader testing.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "submit_blind_reader_guess",
    description:
      "Submit your blind-reader guess, certainty level, and verbatim supporting quotes from the passages.",
    inputSchema: {
      type: "object",
      properties: {
        guess: {
          type: "string",
          description: "Your inference answering the blind-reading question.",
        },
        certainty: {
          type: "string",
          enum: ["certain", "strong", "slight", "no_idea"],
          description: "How confident you are based strictly on the provided passages.",
        },
        evidenceQuotes: {
          type: "array",
          items: { type: "string" },
          description: "Verbatim quotes from the passages supporting your guess.",
        },
      },
      required: ["guess", "certainty", "evidenceQuotes"],
    },
  },
];

export function getToolsForTaskKind(taskKind: MediatedTaskKind): McpToolDefinition[] {
  switch (taskKind) {
    case "writer":
      return WRITER_TOOLS;
    case "checkpoint_linter":
      return CHECKPOINT_LINTER_TOOLS;
    case "blind_reader":
      return BLIND_READER_TOOLS;
  }
}

function makePreview(value: unknown, maxLen = 200): string {
  try {
    const str = typeof value === "string" ? value : JSON.stringify(value);
    if (!str) return "";
    return str.length <= maxLen ? str : `${str.slice(0, maxLen)}…`;
  } catch {
    return "[unserializable]";
  }
}

function jsonRpcSuccess(
  id: unknown,
  result: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      result,
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        ...extraHeaders,
      },
    },
  );
}

function jsonRpcError(
  id: unknown,
  code: number,
  message: string,
  status = 200,
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code, message },
    }),
    {
      status,
      headers: { "Content-Type": "application/json" },
    },
  );
}

function mcpToolResult(
  id: unknown,
  payload: unknown,
  isError: boolean,
  token: string,
): Response {
  return jsonRpcSuccess(
    id,
    {
      content: [
        {
          type: "text",
          text: JSON.stringify(payload),
        },
      ],
      isError,
    },
    { "Mcp-Session-Id": token },
  );
}

/**
 * Localhost Streamable HTTP MCP server hosted exclusively on `127.0.0.1`
 * (ephemeral port `0`), serving strictly role-scoped Typibook tools with
 * per-run bearer-token authentication and zoom-pull budget enforcement.
 */
export class SessionMcpServer {
  private server: ReturnType<typeof Bun.serve> | null = null;
  private readonly sessions = new Map<string, RegisteredSession>();

  async start(): Promise<{ port: number; baseUrl: string }> {
    if (this.server) {
      return {
        port: this.server.port ?? 0,
        baseUrl: `http://127.0.0.1:${this.server.port}`,
      };
    }

    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => this.handleRequest(req),
    });

    return {
      port: this.server.port ?? 0,
      baseUrl: `http://127.0.0.1:${this.server.port}`,
    };
  }

  get port(): number {
    if (!this.server || this.server.port === undefined) {
      throw new Error("SessionMcpServer has not been started yet.");
    }
    return this.server.port;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  getEndpointUrl(token: string): string {
    return `${this.baseUrl}/mcp/${token}`;
  }

  registerSession(
    token: string,
    taskKind: MediatedTaskKind,
    handlers: MediatedToolHandlers,
    maxPulls: number,
    hooks?: SessionMcpHooks,
  ): void {
    this.sessions.set(token, {
      token,
      taskKind,
      handlers,
      maxPulls: Math.max(0, maxPulls),
      hooks,
      pullCount: 0,
      submittedViaMcp: false,
      zoomPullLogs: [],
    });
  }

  unregisterSession(token: string): void {
    this.sessions.delete(token);
  }

  getSessionStats(token: string): SessionMcpStats | null {
    const session = this.sessions.get(token);
    if (!session) return null;
    return {
      pullCount: session.pullCount,
      maxPulls: session.maxPulls,
      submittedViaMcp: session.submittedViaMcp,
      zoomPullLogs: [...session.zoomPullLogs],
    };
  }

  async stop(): Promise<void> {
    this.sessions.clear();
    if (this.server) {
      this.server.stop(true);
      this.server = null;
    }
  }

  private async handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const match = /^\/mcp\/([^/]+)$/.exec(url.pathname);
    if (!match) {
      return new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const token = decodeURIComponent(match[1]);

    if (req.method === "GET") {
      return new Response(null, {
        status: 405,
        headers: { Allow: "POST, DELETE" },
      });
    }

    if (req.method === "DELETE") {
      const authHeader = req.headers.get("authorization");
      if (authHeader && !this.isValidBearer(authHeader, token)) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 200 });
    }

    if (req.method !== "POST") {
      return new Response(null, {
        status: 405,
        headers: { Allow: "POST, DELETE" },
      });
    }

    const session = this.sessions.get(token);
    if (!session) {
      return new Response(JSON.stringify({ error: "Invalid session token" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const authHeader = req.headers.get("authorization");
    if (authHeader !== null && !this.isValidBearer(authHeader, token)) {
      return new Response(JSON.stringify({ error: "Invalid Bearer token" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    let body: {
      jsonrpc?: string;
      id?: unknown;
      method?: string;
      params?: Record<string, unknown>;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return jsonRpcError(null, -32700, "Parse error", 400);
    }

    const { id, method, params } = body;

    if (typeof method === "string" && method.startsWith("notifications/")) {
      return new Response(null, { status: 202 });
    }

    if (method === "initialize") {
      const requestedVersion =
        typeof params?.protocolVersion === "string"
          ? params.protocolVersion
          : "2025-03-26";
      return jsonRpcSuccess(
        id,
        {
          protocolVersion: requestedVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "typibook", version: HARNESS_VERSION },
        },
        { "Mcp-Session-Id": token },
      );
    }

    if (method === "ping") {
      return jsonRpcSuccess(id, {}, { "Mcp-Session-Id": token });
    }

    if (method === "tools/list") {
      return jsonRpcSuccess(
        id,
        { tools: getToolsForTaskKind(session.taskKind) },
        { "Mcp-Session-Id": token },
      );
    }

    if (method === "tools/call") {
      return this.handleToolCall(session, id, params);
    }

    // CRITICAL: Unknown methods (including `server/discover` sent first by `fx`)
    // MUST return HTTP 200 with JSON-RPC error -32601.
    return jsonRpcError(id, -32601, "Method not found", 200);
  }

  private isValidBearer(authHeader: string, expectedToken: string): boolean {
    const trimmed = authHeader.trim();
    const prefixMatch = /^Bearer\s+(.+)$/i.exec(trimmed);
    if (!prefixMatch) {
      return false;
    }
    return prefixMatch[1].trim() === expectedToken;
  }

  private async handleToolCall(
    session: RegisteredSession,
    id: unknown,
    params?: Record<string, unknown>,
  ): Promise<Response> {
    const toolName = typeof params?.name === "string" ? params.name : "";
    const rawArgs =
      params?.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};

    const allowedTools = getToolsForTaskKind(session.taskKind);
    if (!allowedTools.some((t) => t.name === toolName)) {
      const errorPayload = {
        error: `Tool '${toolName}' is not permitted for task kind '${session.taskKind}'.`,
      };
      session.hooks?.onToolCall?.({
        tool: toolName || "unknown",
        status: "failed",
        preview: errorPayload.error,
        timestamp: Date.now(),
      });
      return mcpToolResult(id, errorPayload, true, session.token);
    }

    if (ZOOM_PULL_TOOLS.has(toolName) && session.pullCount >= session.maxPulls) {
      const errorPayload = {
        error: `Zoom pull budget exceeded (${session.pullCount}/${session.maxPulls}). Proceed with your available context and call the required submit tool.`,
        maxPulls: session.maxPulls,
        usedPulls: session.pullCount,
      };
      session.hooks?.onToolCall?.({
        tool: toolName,
        status: "failed",
        preview: errorPayload.error,
        timestamp: Date.now(),
      });
      return mcpToolResult(id, errorPayload, true, session.token);
    }

    session.hooks?.onToolCall?.({
      tool: toolName,
      status: "started",
      timestamp: Date.now(),
    });

    try {
      const outcome = await this.dispatchTool(session, toolName, rawArgs);

      if (ZOOM_PULL_TOOLS.has(toolName) && !outcome.isError) {
        session.pullCount += 1;
        const entry: ZoomPullLog = {
          tool: toolName,
          args: rawArgs,
          resultPreview: makePreview(outcome.payload, 240),
          timestamp: Date.now(),
        };
        session.zoomPullLogs.push(entry);
        session.hooks?.onZoomPull?.(entry);
      }

      if (outcome.isSubmissionSuccess) {
        session.submittedViaMcp = true;
        session.hooks?.onSubmitted?.(toolName, outcome.payload);
      }

      session.hooks?.onToolCall?.({
        tool: toolName,
        status: outcome.isError ? "failed" : "completed",
        preview: makePreview(outcome.payload, 180),
        timestamp: Date.now(),
      });

      return mcpToolResult(id, outcome.payload, outcome.isError, session.token);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      session.hooks?.onToolCall?.({
        tool: toolName,
        status: "failed",
        preview: message,
        timestamp: Date.now(),
      });
      return mcpToolResult(id, { error: message }, true, session.token);
    }
  }

  private async dispatchTool(
    session: RegisteredSession,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{
    payload: unknown;
    isError: boolean;
    isSubmissionSuccess?: boolean;
  }> {
    const { handlers } = session;

    switch (toolName) {
      case "get_compiled_workspace": {
        if (!handlers.getCompiledWorkspace) {
          return {
            payload: { error: "Handler 'getCompiledWorkspace' is not configured." },
            isError: true,
          };
        }
        const data = await handlers.getCompiledWorkspace();
        return { payload: data, isError: false };
      }

      case "inspect_macro_map": {
        if (!handlers.inspectMacroMap) {
          return {
            payload: { error: "Handler 'inspectMacroMap' is not configured." },
            isError: true,
          };
        }
        const scope = typeof args.scope === "string" ? args.scope : undefined;
        const data = await handlers.inspectMacroMap(scope);
        return { payload: data, isError: false };
      }

      case "trace_symbol_arc": {
        if (!handlers.traceSymbolArc) {
          return {
            payload: { error: "Handler 'traceSymbolArc' is not configured." },
            isError: true,
          };
        }
        if (
          typeof args.symbolIdOrName !== "string" ||
          args.symbolIdOrName.trim().length === 0
        ) {
          return {
            payload: { error: "Missing required string parameter 'symbolIdOrName'." },
            isError: true,
          };
        }
        const data = await handlers.traceSymbolArc(args.symbolIdOrName);
        return { payload: data, isError: false };
      }

      case "read_projected_spans": {
        if (!handlers.readProjectedSpans) {
          return {
            payload: { error: "Handler 'readProjectedSpans' is not configured." },
            isError: true,
          };
        }
        if (
          typeof args.docId !== "string" ||
          typeof args.startIndex !== "number" ||
          typeof args.endIndex !== "number" ||
          !Number.isFinite(args.startIndex) ||
          !Number.isFinite(args.endIndex)
        ) {
          return {
            payload: {
              error:
                "Parameters 'docId' (string), 'startIndex' (number), and 'endIndex' (number) are required.",
            },
            isError: true,
          };
        }
        const data = await handlers.readProjectedSpans(
          args.docId,
          Math.trunc(args.startIndex),
          Math.trunc(args.endIndex),
        );
        return { payload: data, isError: false };
      }

      case "submit_prose_proposal": {
        if (!handlers.submitProseProposal) {
          return {
            payload: { error: "Handler 'submitProseProposal' is not configured." },
            isError: true,
          };
        }
        const targetSpanId = args.targetSpanId;
        const mode = args.mode;
        const proseText = args.proseText;
        const macroAlignmentNote =
          typeof args.macroAlignmentNote === "string"
            ? args.macroAlignmentNote
            : undefined;

        if (
          typeof targetSpanId !== "string" ||
          targetSpanId.trim().length === 0 ||
          (mode !== "replace" && mode !== "insert_after") ||
          typeof proseText !== "string" ||
          proseText.trim().length === 0
        ) {
          return {
            payload: {
              error:
                "Invalid submit_prose_proposal arguments: require non-empty 'targetSpanId', 'mode' ('replace' | 'insert_after'), and non-empty 'proseText'.",
            },
            isError: true,
          };
        }

        const result = await handlers.submitProseProposal({
          targetSpanId,
          mode,
          proseText,
          macroAlignmentNote,
        });
        return {
          payload: result,
          isError: !result.accepted,
          isSubmissionSuccess: result.accepted === true,
        };
      }

      case "propose_outline_adjustment": {
        if (!handlers.proposeOutlineAdjustment) {
          return {
            payload: { error: "Handler 'proposeOutlineAdjustment' is not configured." },
            isError: true,
          };
        }
        if (
          typeof args.title !== "string" ||
          typeof args.rationale !== "string" ||
          typeof args.suggestedChange !== "string"
        ) {
          return {
            payload: {
              error:
                "Invalid propose_outline_adjustment arguments: require 'title', 'rationale', and 'suggestedChange'.",
            },
            isError: true,
          };
        }
        const result = await handlers.proposeOutlineAdjustment({
          title: args.title,
          rationale: args.rationale,
          suggestedChange: args.suggestedChange,
        });
        return {
          payload: result,
          isError: !result.accepted,
        };
      }

      case "get_checkpoint_material": {
        if (!handlers.getCheckpointMaterial) {
          return {
            payload: { error: "Handler 'getCheckpointMaterial' is not configured." },
            isError: true,
          };
        }
        const data = await handlers.getCheckpointMaterial();
        return { payload: data, isError: false };
      }

      case "submit_checkpoint_findings": {
        if (!handlers.submitCheckpointFindings) {
          return {
            payload: { error: "Handler 'submitCheckpointFindings' is not configured." },
            isError: true,
          };
        }
        if (!Array.isArray(args.assertions) || !Array.isArray(args.diagnostics)) {
          return {
            payload: {
              error:
                "Invalid submit_checkpoint_findings arguments: require 'assertions' array and 'diagnostics' array.",
            },
            isError: true,
          };
        }
        let parsedDigest: { summary: string; keyBeats?: string[] } | undefined;
        if (args.digest && typeof args.digest === "object") {
          const rawDigest = args.digest as Record<string, unknown>;
          if (typeof rawDigest.summary === "string" && rawDigest.summary.trim().length > 0) {
            parsedDigest = {
              summary: rawDigest.summary.trim(),
              ...(Array.isArray(rawDigest.keyBeats)
                ? {
                    keyBeats: rawDigest.keyBeats
                      .filter((b): b is string => typeof b === "string" && b.trim().length > 0)
                      .map((b) => b.trim()),
                  }
                : {}),
            };
          }
        }
        const result = await handlers.submitCheckpointFindings({
          assertions: args.assertions as Parameters<
            NonNullable<MediatedToolHandlers["submitCheckpointFindings"]>
          >[0]["assertions"],
          diagnostics: args.diagnostics as Parameters<
            NonNullable<MediatedToolHandlers["submitCheckpointFindings"]>
          >[0]["diagnostics"],
          ...(parsedDigest ? { digest: parsedDigest } : {}),
        });
        return {
          payload: result,
          isError: !result.accepted,
          isSubmissionSuccess: result.accepted === true,
        };
      }

      case "get_blind_reading_passages": {
        if (!handlers.getBlindReadingPassages) {
          return {
            payload: { error: "Handler 'getBlindReadingPassages' is not configured." },
            isError: true,
          };
        }
        const data = await handlers.getBlindReadingPassages();
        return { payload: data, isError: false };
      }

      case "submit_blind_reader_guess": {
        if (!handlers.submitBlindReaderGuess) {
          return {
            payload: { error: "Handler 'submitBlindReaderGuess' is not configured." },
            isError: true,
          };
        }
        const validCertainties = new Set(["certain", "strong", "slight", "no_idea"]);
        if (
          typeof args.guess !== "string" ||
          typeof args.certainty !== "string" ||
          !validCertainties.has(args.certainty) ||
          !Array.isArray(args.evidenceQuotes)
        ) {
          return {
            payload: {
              error:
                "Invalid submit_blind_reader_guess arguments: require 'guess' (string), 'certainty' ('certain'|'strong'|'slight'|'no_idea'), and 'evidenceQuotes' (string[]).",
            },
            isError: true,
          };
        }
        const result = await handlers.submitBlindReaderGuess({
          guess: args.guess,
          certainty: args.certainty as "certain" | "strong" | "slight" | "no_idea",
          evidenceQuotes: args.evidenceQuotes.filter(
            (q): q is string => typeof q === "string",
          ),
        });
        return {
          payload: result,
          isError: !result.accepted,
          isSubmissionSuccess: result.accepted === true,
        };
      }

      default:
        return {
          payload: { error: `Unknown tool '${toolName}'.` },
          isError: true,
        };
    }
  }
}
