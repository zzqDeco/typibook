import * as fs from "node:fs";
import * as path from "node:path";
import type {
  AcceptProposalRequest,
  AgentStreamEvent,
  CreateDocumentRequest,
  CreateWorkspaceRequest,
  IgnoreDiagnosticRequest,
  MountWorkspaceRequest,
  PseudonymEntry,
  ResolveConflictRequest,
  RunABCompareRequest,
  RunBlindReaderRequest,
  RunCheckpointRequest,
  RunWriterTaskRequest,
  SaveCanonDocRequest,
  SaveDocumentRequest,
  ToggleSpanMetaRequest,
  UpdateWorkspaceSettingsRequest,
  UpsertCanonEntityRequest,
  WorkspaceWatchEvent,
} from "@typibook/contracts";
import { discoverExampleWorkspaceHints, type TypibookEngine } from "./engine";

function readEngineVersion(): string {
  const envVersion = process.env.TYPIBOOK_VERSION?.trim();
  if (envVersion) return envVersion;
  try {
    const pkgPath = path.resolve(import.meta.dir, "../../../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.2.0";
  } catch {
    return "0.2.0";
  }
}

const ENGINE_VERSION = readEngineVersion();

export interface TypibookHttpServerOptions {
  engine: TypibookEngine;
  hostname?: string;
  port?: number;
  staticDir?: string;
  corsOrigin?: string;
  authToken?: string;
  examplesRootDir?: string;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/**
 * Decoupled HTTP REST + SSE transport server wrapping TypibookEngine.
 * Can run as a local daemon, desktop sidecar, or multi-tenant cloud API server.
 */
export class TypibookHttpServer {
  private readonly engine: TypibookEngine;
  private readonly hostname: string;
  private readonly requestedPort: number;
  private readonly staticDir?: string;
  private readonly corsOrigin: string;
  private readonly authToken?: string;
  private readonly examplesRootDir?: string;
  private server: ReturnType<typeof Bun.serve> | null = null;
  private readonly activeSseCleanups = new Set<() => void>();

  constructor(options: TypibookHttpServerOptions) {
    this.engine = options.engine;
    this.hostname = options.hostname ?? "127.0.0.1";
    this.requestedPort = options.port ?? 4320;
    this.staticDir = options.staticDir;
    this.corsOrigin = options.corsOrigin ?? "*";
    this.authToken = options.authToken?.trim() || undefined;
    this.examplesRootDir = options.examplesRootDir;
  }

  get url(): string {
    if (!this.server) throw new Error("Server not started");
    return `http://${this.hostname}:${this.server.port}`;
  }

  get port(): number {
    if (!this.server) throw new Error("Server not started");
    return this.server.port ?? this.requestedPort;
  }

  private corsHeaders(): Record<string, string> {
    return {
      "Access-Control-Allow-Origin": this.corsOrigin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept",
    };
  }

  private json(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...this.corsHeaders(),
      },
    });
  }

  private async readBody<T>(req: Request): Promise<T> {
    const text = await req.text();
    if (!text.trim()) return {} as T;
    return JSON.parse(text) as T;
  }

  private serveStatic(pathname: string): Response | null {
    if (!this.staticDir || !fs.existsSync(this.staticDir)) {
      return null;
    }

    const cleanRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const resolvedRoot = path.resolve(this.staticDir);
    let candidate = path.resolve(resolvedRoot, cleanRel);
    if (!candidate.startsWith(resolvedRoot)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (!fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
      candidate = path.join(resolvedRoot, "index.html");
    }
    if (!fs.existsSync(candidate)) {
      return null;
    }

    const ext = path.extname(candidate).toLowerCase();
    const mime = MIME_TYPES[ext] ?? "application/octet-stream";
    return new Response(Bun.file(candidate), {
      status: 200,
      headers: { "Content-Type": mime },
    });
  }

  private async handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: this.corsHeaders() });
    }

    if (this.authToken && pathname.startsWith("/api/")) {
      const authHeader = req.headers.get("authorization") ?? "";
      const expected = `Bearer ${this.authToken}`;
      if (authHeader !== expected) {
        return this.json({ error: "Unauthorized" }, 401);
      }
    }

    try {
      // Health
      if (method === "GET" && pathname === "/api/v1/health") {
        const repoRoot =
          this.examplesRootDir ??
          process.env.TYPIBOOK_EXAMPLES_DIR ??
          path.resolve(import.meta.dir, "../../..");
        const [harness, examples] = await Promise.all([
          this.engine.getHarnessStatus(),
          discoverExampleWorkspaceHints(repoRoot),
        ]);
        return this.json({ ok: true, version: ENGINE_VERSION, harness, examples });
      }

      // List / Init / Mount workspaces
      if (method === "GET" && pathname === "/api/v1/workspaces") {
        const workspaces = await this.engine.listWorkspaces();
        return this.json(workspaces);
      }

      if (method === "POST" && pathname === "/api/v1/workspaces/init") {
        const body = await this.readBody<CreateWorkspaceRequest>(req);
        return this.json(await this.engine.initLocalWorkspace(body), 201);
      }

      if (method === "POST" && pathname === "/api/v1/workspaces/mount") {
        const body = await this.readBody<MountWorkspaceRequest>(req);
        return this.json(await this.engine.mountLocalWorkspace(body), 200);
      }

      // Workspace-scoped routes: /api/v1/workspaces/:wsId/...
      const wsMatch = pathname.match(/^\/api\/v1\/workspaces\/([^/]+)(\/.*)?$/);
      if (wsMatch) {
        const wsId = decodeURIComponent(wsMatch[1]);
        const sub = wsMatch[2] ?? "";

        if (method === "GET" && (sub === "" || sub === "/")) {
          return this.json(await this.engine.getWorkspaceDetail(wsId));
        }

        if (method === "DELETE" && (sub === "" || sub === "/")) {
          return this.json(await this.engine.closeWorkspace(wsId));
        }

        if (method === "GET" && sub === "/export") {
          const includePrivate = url.searchParams.get("includePrivate") === "true";
          return this.json(
            await this.engine.exportWorkspaceMarkdown(wsId, { includePrivate }),
          );
        }

        if (method === "GET" && sub === "/events") {
          // Validate workspace exists before opening SSE stream
          await this.engine.getWorkspaceDetail(wsId);
          const encoder = new TextEncoder();
          let cleanup = () => {};

          const stream = new ReadableStream<Uint8Array>({
            start: (controller) => {
              let closed = false;
              const safeEnqueue = (chunk: string) => {
                if (closed) return;
                try {
                  controller.enqueue(encoder.encode(chunk));
                } catch {
                  cleanup();
                }
              };

              const sendWatchEvent = (ev: WorkspaceWatchEvent) => {
                safeEnqueue(`data: ${JSON.stringify(ev)}\n\n`);
              };

              const unsubscribe = this.engine.subscribeWorkspaceEvents(wsId, sendWatchEvent);
              const heartbeat = setInterval(() => {
                safeEnqueue(": keepalive\n\n");
              }, 20_000);
              if (typeof (heartbeat as unknown as { unref?: () => void }).unref === "function") {
                (heartbeat as unknown as { unref: () => void }).unref();
              }

              cleanup = () => {
                if (closed) return;
                closed = true;
                clearInterval(heartbeat);
                unsubscribe();
                this.activeSseCleanups.delete(cleanup);
                try {
                  controller.close();
                } catch {
                  // ignore double close
                }
              };

              this.activeSseCleanups.add(cleanup);
              req.signal.addEventListener("abort", cleanup, { once: true });

              sendWatchEvent({
                type: "connected",
                workspaceId: wsId,
                timestamp: Date.now(),
              });
            },
            cancel: () => {
              cleanup();
            },
          });

          return new Response(stream, {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache, no-transform",
              Connection: "keep-alive",
              ...this.corsHeaders(),
            },
          });
        }

        if (method === "PATCH" && sub === "/settings") {
          const body = await this.readBody<UpdateWorkspaceSettingsRequest>(req);
          return this.json(await this.engine.updateSettings(wsId, body));
        }

        if (method === "POST" && sub === "/rebuild") {
          const stats = await this.engine.rebuildWorkspaceIndex(wsId);
          const detail = await this.engine.getWorkspaceDetail(wsId);
          return this.json({
            ok: stats.ok,
            documentCount: stats.documentCount,
            symbolCount: stats.symbolCount,
            assertionCount: stats.assertionCount,
            documentsIndexed: stats.documentCount,
            symbolsIndexed: stats.symbolCount,
            assertionsIndexed: stats.assertionCount,
            summary: detail.summary,
          });
        }

        if (method === "GET" && sub === "/as-of") {
          const rawTick = url.searchParams.get("tick");
          const tick = rawTick !== null ? Number.parseInt(rawTick, 10) : undefined;
          return this.json(
            await this.engine.getAsOfSnapshot(
              wsId,
              tick !== undefined && !Number.isNaN(tick) ? tick : undefined,
            ),
          );
        }

        // Documents
        if (method === "POST" && sub === "/documents") {
          const body = await this.readBody<CreateDocumentRequest>(req);
          return this.json(await this.engine.createDocument(wsId, body), 201);
        }

        const docMetaMatch = sub.match(/^\/documents\/([^/]+)\/span-meta$/);
        if (method === "POST" && docMetaMatch) {
          const docId = decodeURIComponent(docMetaMatch[1]);
          const body = await this.readBody<ToggleSpanMetaRequest>(req);
          return this.json(await this.engine.toggleSpanMeta(wsId, docId, body));
        }

        const docRevertMatch = sub.match(/^\/documents\/([^/]+)\/revert$/);
        if (method === "POST" && docRevertMatch) {
          const docId = decodeURIComponent(docRevertMatch[1]);
          return this.json(await this.engine.revertDocument(wsId, docId));
        }

        const docMatch = sub.match(/^\/documents\/([^/]+)$/);
        if (docMatch) {
          const docId = decodeURIComponent(docMatch[1]);
          if (method === "GET") {
            return this.json(await this.engine.getDocument(wsId, docId));
          }
          if (method === "PUT") {
            const body = await this.readBody<SaveDocumentRequest>(req);
            return this.json(await this.engine.saveDocument(wsId, docId, body));
          }
        }

        // Proposals
        if (method === "GET" && sub === "/proposals") {
          return this.json(await this.engine.listProposals(wsId));
        }

        const propAcceptMatch = sub.match(/^\/proposals\/([^/]+)\/accept$/);
        if (method === "POST" && propAcceptMatch) {
          const propId = decodeURIComponent(propAcceptMatch[1]);
          const body = await this.readBody<AcceptProposalRequest>(req);
          return this.json(await this.engine.acceptProposal(wsId, propId, body));
        }

        const propRejectMatch = sub.match(/^\/proposals\/([^/]+)\/reject$/);
        if (method === "POST" && propRejectMatch) {
          const propId = decodeURIComponent(propRejectMatch[1]);
          return this.json(await this.engine.rejectProposal(wsId, propId));
        }

        // Diagnostics
        if (method === "GET" && sub === "/diagnostics") {
          const docId = url.searchParams.get("docId") ?? undefined;
          return this.json(await this.engine.listDiagnostics(wsId, docId));
        }

        const diagIgnoreMatch = sub.match(/^\/diagnostics\/([^/]+)\/ignore$/);
        if (method === "POST" && diagIgnoreMatch) {
          const diagId = decodeURIComponent(diagIgnoreMatch[1]);
          const body = await this.readBody<IgnoreDiagnosticRequest>(req);
          return this.json(await this.engine.ignoreDiagnostic(wsId, diagId, body));
        }

        // Canon (north-star.md, style.md, entities/*.md)
        if (method === "GET" && sub === "/canon") {
          return this.json(await this.engine.getCanonOverview(wsId));
        }

        if (method === "PUT" && sub === "/canon") {
          const body = await this.readBody<SaveCanonDocRequest>(req);
          return this.json(await this.engine.saveCanonDocs(wsId, body));
        }

        if (method === "POST" && sub === "/canon/entities") {
          const body = await this.readBody<UpsertCanonEntityRequest>(req);
          return this.json(await this.engine.upsertCanonEntity(wsId, body));
        }

        const canonEntityMatch = sub.match(/^\/canon\/entities\/([^/]+)$/);
        if (method === "DELETE" && canonEntityMatch) {
          const entityId = decodeURIComponent(canonEntityMatch[1]);
          return this.json(await this.engine.deleteCanonEntity(wsId, entityId));
        }

        // Ledger & Conflicts & Vault
        if (method === "GET" && sub === "/ledger") {
          return this.json(await this.engine.getLedgerOverview(wsId));
        }

        const conflictMatch = sub.match(/^\/conflicts\/([^/]+)\/resolve$/);
        if (method === "POST" && conflictMatch) {
          const propId = decodeURIComponent(conflictMatch[1]);
          const body = await this.readBody<ResolveConflictRequest>(req);
          return this.json(await this.engine.resolveConflict(wsId, propId, body));
        }

        if (method === "PUT" && sub === "/vault") {
          const body = await this.readBody<{ entries: PseudonymEntry[] }>(req);
          return this.json(await this.engine.saveVault(wsId, body.entries ?? []));
        }

        if (method === "POST" && sub === "/vault/preview") {
          const body = await this.readBody<{ text: string }>(req);
          return this.json(await this.engine.previewVaultMask(wsId, body.text ?? ""));
        }

        // Traces
        if (method === "GET" && sub === "/traces") {
          return this.json(await this.engine.listTraces(wsId));
        }

        const traceMatch = sub.match(/^\/traces\/([^/]+)$/);
        if (method === "GET" && traceMatch) {
          const traceId = decodeURIComponent(traceMatch[1]);
          const trace = await this.engine.getTrace(wsId, traceId);
          if (!trace) return this.json({ error: `Trace not found: ${traceId}` }, 404);
          return this.json(trace);
        }

        // Streaming Writer Task (SSE)
        if (method === "POST" && sub === "/tasks/write") {
          const body = await this.readBody<RunWriterTaskRequest>(req);
          const encoder = new TextEncoder();

          const stream = new ReadableStream<Uint8Array>({
            start: async (controller) => {
              const sendEvent = (event: AgentStreamEvent) => {
                try {
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
                } catch {
                  // Stream already closed by client
                }
              };

              try {
                await this.engine.runWriterTask(wsId, body, sendEvent);
              } catch (err) {
                sendEvent({
                  type: "error",
                  message: err instanceof Error ? err.message : String(err),
                  timestamp: Date.now(),
                });
              } finally {
                try {
                  controller.close();
                } catch {
                  // ignore double close
                }
              }
            },
          });

          return new Response(stream, {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache, no-transform",
              Connection: "keep-alive",
              ...this.corsHeaders(),
            },
          });
        }

        if (method === "POST" && sub === "/tasks/ab-compare") {
          const body = await this.readBody<RunABCompareRequest>(req);
          return this.json(await this.engine.runABCompare(wsId, body));
        }

        if (method === "POST" && sub === "/tasks/checkpoint") {
          const body = await this.readBody<RunCheckpointRequest>(req);
          return this.json(await this.engine.runCheckpoint(wsId, body));
        }

        if (method === "POST" && sub === "/tasks/blind-reader") {
          const body = await this.readBody<RunBlindReaderRequest>(req);
          return this.json(await this.engine.runBlindReader(wsId, body));
        }
      }

      // Static Web Studio fallback (when hosted alongside engine)
      if (!pathname.startsWith("/api/")) {
        const staticRes = this.serveStatic(pathname);
        if (staticRes) return staticRes;
      }

      return this.json({ error: `Not found: ${method} ${pathname}` }, 404);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 500;
      return this.json({ error: msg }, status);
    }
  }

  start(): { url: string; port: number } {
    if (this.server) {
      return { url: this.url, port: this.port };
    }
    this.server = Bun.serve({
      hostname: this.hostname,
      port: this.requestedPort,
      idleTimeout: 120,
      fetch: (req) => this.handleRequest(req),
    });
    return { url: this.url, port: this.port };
  }

  stop(): void {
    for (const cleanup of Array.from(this.activeSseCleanups)) {
      cleanup();
    }
    this.activeSseCleanups.clear();
    if (this.server) {
      this.server.stop(true);
      this.server = null;
    }
  }
}
