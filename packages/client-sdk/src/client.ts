import type {
  ABCompareResponse,
  AcceptProposalRequest,
  AcceptProposalResponse,
  AgentStreamEvent,
  AsOfSnapshotResponse,
  CanonOverviewResponse,
  ContextTraceSnapshot,
  CreateDocumentRequest,
  CreateWorkspaceRequest,
  Diagnostic,
  EngineHealthResponse,
  ExportWorkspaceResponse,
  IgnoreDiagnosticRequest,
  LedgerOverviewResponse,
  MountWorkspaceRequest,
  ParsedDocument,
  Proposal,
  PseudonymEntry,
  ResolveConflictRequest,
  RunABCompareRequest,
  RunBlindReaderRequest,
  RunBlindReaderResponse,
  RunCheckpointRequest,
  RunCheckpointResponse,
  RunWriterTaskRequest,
  SaveCanonDocRequest,
  SaveDocumentRequest,
  ToggleSpanMetaRequest,
  UpdateWorkspaceSettingsRequest,
  UpsertCanonEntityRequest,
  VaultPreviewResponse,
  WorkspaceConfig,
  WorkspaceDetailResponse,
  WorkspaceSummary,
  WorkspaceWatchEvent,
} from "@typibook/contracts";

export interface TypibookClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
}

export interface RebuildIndexResponse {
  ok: boolean;
  documentsIndexed?: number;
  assertionsIndexed?: number;
  symbolsIndexed?: number;
  summary?: WorkspaceSummary;
}

export interface WriterStreamResult {
  events: AgentStreamEvent[];
  proposals: Proposal[];
  traceId: string | null;
}

export class TypibookApiError extends Error {
  readonly status: number;
  readonly url: string;
  readonly body?: unknown;

  constructor(message: string, status: number, url: string, body?: unknown) {
    super(message);
    this.name = "TypibookApiError";
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

export interface TypibookClient {
  getHealth(): Promise<EngineHealthResponse>;
  listWorkspaces(): Promise<WorkspaceSummary[]>;
  initWorkspace(req: CreateWorkspaceRequest): Promise<WorkspaceDetailResponse>;
  mountWorkspace(req: MountWorkspaceRequest): Promise<WorkspaceDetailResponse>;
  closeWorkspace(wsId: string): Promise<{ ok: boolean }>;
  getWorkspace(wsId: string): Promise<WorkspaceDetailResponse>;
  exportWorkspace(
    wsId: string,
    opts?: { includePrivate?: boolean },
  ): Promise<ExportWorkspaceResponse>;
  subscribeWorkspaceEvents(
    wsId: string,
    onEvent: (event: WorkspaceWatchEvent) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  updateSettings(
    wsId: string,
    req: UpdateWorkspaceSettingsRequest,
  ): Promise<WorkspaceDetailResponse | WorkspaceConfig>;
  rebuildIndex(wsId: string): Promise<RebuildIndexResponse>;

  getDocument(wsId: string, docId: string): Promise<ParsedDocument>;
  createDocument(wsId: string, req: CreateDocumentRequest): Promise<ParsedDocument>;
  saveDocument(
    wsId: string,
    docId: string,
    req: SaveDocumentRequest,
  ): Promise<ParsedDocument>;
  toggleSpanMeta(
    wsId: string,
    docId: string,
    req: ToggleSpanMetaRequest,
  ): Promise<ParsedDocument>;
  revertDocument(wsId: string, docId: string): Promise<ParsedDocument>;

  getAsOfSnapshot(wsId: string, tick: number): Promise<AsOfSnapshotResponse>;

  listProposals(wsId: string): Promise<Proposal[]>;
  acceptProposal(
    wsId: string,
    proposalId: string,
    req?: AcceptProposalRequest,
  ): Promise<AcceptProposalResponse>;
  rejectProposal(wsId: string, proposalId: string): Promise<Proposal>;

  listDiagnostics(wsId: string, docId?: string): Promise<Diagnostic[]>;
  ignoreDiagnostic(
    wsId: string,
    diagId: string,
    req: IgnoreDiagnosticRequest,
  ): Promise<Diagnostic>;

  getCanon(wsId: string): Promise<CanonOverviewResponse>;
  saveCanonDocs(wsId: string, req: SaveCanonDocRequest): Promise<CanonOverviewResponse>;
  upsertCanonEntity(wsId: string, req: UpsertCanonEntityRequest): Promise<CanonOverviewResponse>;
  deleteCanonEntity(wsId: string, entityId: string): Promise<CanonOverviewResponse>;

  getLedger(wsId: string): Promise<LedgerOverviewResponse>;
  resolveConflict(
    wsId: string,
    proposalId: string,
    req: ResolveConflictRequest,
  ): Promise<Proposal>;
  saveVault(wsId: string, entries: PseudonymEntry[]): Promise<PseudonymEntry[]>;
  previewVaultMask(wsId: string, text: string): Promise<VaultPreviewResponse>;

  listTraces(wsId: string): Promise<ContextTraceSnapshot[]>;
  getTrace(wsId: string, traceId: string): Promise<ContextTraceSnapshot>;

  streamWriterTask(
    wsId: string,
    req: RunWriterTaskRequest,
    onEvent?: (event: AgentStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<WriterStreamResult>;
  runABCompare(wsId: string, req: RunABCompareRequest): Promise<ABCompareResponse>;
  runCheckpoint(wsId: string, req: RunCheckpointRequest): Promise<RunCheckpointResponse>;
  runBlindReader(
    wsId: string,
    req: RunBlindReaderRequest,
  ): Promise<RunBlindReaderResponse>;
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

function unwrapArray<T>(payload: unknown, key: string): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === "object" && key in payload) {
    const candidate = (payload as Record<string, unknown>)[key];
    if (Array.isArray(candidate)) {
      return candidate as T[];
    }
  }
  return [];
}

function unwrapObject<T>(payload: unknown, key: string): T {
  if (payload && typeof payload === "object" && key in payload) {
    const inner = (payload as Record<string, unknown>)[key];
    if (inner && typeof inner === "object") {
      return inner as T;
    }
  }
  return payload as T;
}

export function parseSseBlock(block: string): AgentStreamEvent | null {
  const lines = block.split(/\r?\n/);
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine || rawLine.startsWith(":")) {
      continue;
    }
    if (rawLine.startsWith("data:")) {
      const value = rawLine.slice(5);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  const joined = dataLines.join("\n").trim();
  if (!joined || joined === "[DONE]") {
    return null;
  }

  try {
    const parsed = JSON.parse(joined) as AgentStreamEvent;
    if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
      return parsed;
    }
  } catch {
    return {
      type: "status",
      message: joined,
      timestamp: Date.now(),
    };
  }
  return null;
}

export function createTypibookClient(
  options: TypibookClientOptions = {},
): TypibookClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const fetchFn: typeof fetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const defaultHeaders = options.headers ?? {};

  function buildUrl(path: string, query?: Record<string, string | number | undefined>): string {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const full = `${baseUrl}${normalizedPath}`;
    if (!query) {
      return full;
    }
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== "") {
        params.set(k, String(v));
      }
    }
    const qs = params.toString();
    return qs ? `${full}?${qs}` : full;
  }

  async function requestJson<T>(
    method: string,
    path: string,
    opts?: {
      body?: unknown;
      query?: Record<string, string | number | undefined>;
      signal?: AbortSignal;
    },
  ): Promise<T> {
    const url = buildUrl(path, opts?.query);
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...defaultHeaders,
    };

    const init: RequestInit = {
      method,
      headers,
      signal: opts?.signal,
    };

    if (opts?.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    const response = await fetchFn(url, init);
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const errMessage =
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof (parsed as Record<string, unknown>).error === "string"
          ? String((parsed as Record<string, unknown>).error)
          : parsed &&
              typeof parsed === "object" &&
              "message" in parsed &&
              typeof (parsed as Record<string, unknown>).message === "string"
            ? String((parsed as Record<string, unknown>).message)
            : `HTTP ${response.status} ${response.statusText || "Request failed"}`;
      throw new TypibookApiError(errMessage, response.status, url, parsed);
    }

    return parsed as T;
  }

  return {
    async getHealth(): Promise<EngineHealthResponse> {
      return requestJson<EngineHealthResponse>("GET", "/api/v1/health");
    },

    async listWorkspaces(): Promise<WorkspaceSummary[]> {
      const data = await requestJson<unknown>("GET", "/api/v1/workspaces");
      return unwrapArray<WorkspaceSummary>(data, "workspaces");
    },

    async initWorkspace(req: CreateWorkspaceRequest): Promise<WorkspaceDetailResponse> {
      return requestJson<WorkspaceDetailResponse>("POST", "/api/v1/workspaces/init", {
        body: req,
      });
    },

    async mountWorkspace(req: MountWorkspaceRequest): Promise<WorkspaceDetailResponse> {
      return requestJson<WorkspaceDetailResponse>("POST", "/api/v1/workspaces/mount", {
        body: req,
      });
    },

    async closeWorkspace(wsId: string): Promise<{ ok: boolean }> {
      return requestJson<{ ok: boolean }>(
        "DELETE",
        `/api/v1/workspaces/${encodeSegment(wsId)}`,
      );
    },

    async getWorkspace(wsId: string): Promise<WorkspaceDetailResponse> {
      return requestJson<WorkspaceDetailResponse>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}`,
      );
    },

    async exportWorkspace(
      wsId: string,
      opts?: { includePrivate?: boolean },
    ): Promise<ExportWorkspaceResponse> {
      return requestJson<ExportWorkspaceResponse>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/export`,
        {
          query: opts?.includePrivate ? { includePrivate: "true" } : undefined,
        },
      );
    },

    async subscribeWorkspaceEvents(
      wsId: string,
      onEvent: (event: WorkspaceWatchEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> {
      const url = buildUrl(`/api/v1/workspaces/${encodeSegment(wsId)}/events`);
      const response = await fetchFn(url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          ...defaultHeaders,
        },
        signal,
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new TypibookApiError(
          errText || `HTTP ${response.status} Failed to subscribe workspace events`,
          response.status,
          url,
          errText,
        );
      }

      const emitBlock = (block: string) => {
        const lines = block.split(/\r?\n/);
        const dataLines: string[] = [];
        for (const rawLine of lines) {
          if (!rawLine || rawLine.startsWith(":")) continue;
          if (rawLine.startsWith("data:")) {
            const value = rawLine.slice(5);
            dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
          }
        }
        if (dataLines.length === 0) return;
        const joined = dataLines.join("\n").trim();
        if (!joined || joined === "[DONE]") return;
        try {
          const parsed = JSON.parse(joined) as WorkspaceWatchEvent;
          if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
            onEvent(parsed);
          }
        } catch {
          // ignore malformed SSE frame
        }
      };

      const processBuffer = (buf: string, flushAll: boolean): string => {
        const normalized = buf.replace(/\r\n/g, "\n");
        const parts = normalized.split("\n\n");
        const remainder = flushAll ? "" : (parts.pop() ?? "");
        for (const block of parts) {
          if (!block.trim()) continue;
          emitBlock(block);
        }
        return remainder;
      };

      if (!response.body) {
        const fullText = await response.text();
        processBuffer(fullText, true);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            processBuffer(buffer, true);
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          buffer = processBuffer(buffer, false);
        }
      } finally {
        reader.releaseLock();
      }
    },

    async updateSettings(
      wsId: string,
      req: UpdateWorkspaceSettingsRequest,
    ): Promise<WorkspaceDetailResponse | WorkspaceConfig> {
      return requestJson<WorkspaceDetailResponse | WorkspaceConfig>(
        "PATCH",
        `/api/v1/workspaces/${encodeSegment(wsId)}/settings`,
        { body: req },
      );
    },

    async rebuildIndex(wsId: string): Promise<RebuildIndexResponse> {
      return requestJson<RebuildIndexResponse>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/rebuild`,
        { body: {} },
      );
    },

    async getDocument(wsId: string, docId: string): Promise<ParsedDocument> {
      const data = await requestJson<unknown>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/documents/${encodeSegment(docId)}`,
      );
      return unwrapObject<ParsedDocument>(data, "document");
    },

    async createDocument(
      wsId: string,
      req: CreateDocumentRequest,
    ): Promise<ParsedDocument> {
      const data = await requestJson<unknown>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/documents`,
        { body: req },
      );
      return unwrapObject<ParsedDocument>(data, "document");
    },

    async saveDocument(
      wsId: string,
      docId: string,
      req: SaveDocumentRequest,
    ): Promise<ParsedDocument> {
      const data = await requestJson<unknown>(
        "PUT",
        `/api/v1/workspaces/${encodeSegment(wsId)}/documents/${encodeSegment(docId)}`,
        { body: req },
      );
      return unwrapObject<ParsedDocument>(data, "document");
    },

    async toggleSpanMeta(
      wsId: string,
      docId: string,
      req: ToggleSpanMetaRequest,
    ): Promise<ParsedDocument> {
      const data = await requestJson<unknown>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/documents/${encodeSegment(docId)}/span-meta`,
        { body: req },
      );
      return unwrapObject<ParsedDocument>(data, "document");
    },

    async revertDocument(wsId: string, docId: string): Promise<ParsedDocument> {
      const data = await requestJson<unknown>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/documents/${encodeSegment(docId)}/revert`,
        { body: {} },
      );
      return unwrapObject<ParsedDocument>(data, "document");
    },

    async getAsOfSnapshot(wsId: string, tick: number): Promise<AsOfSnapshotResponse> {
      return requestJson<AsOfSnapshotResponse>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/as-of`,
        { query: { tick } },
      );
    },

    async listProposals(wsId: string): Promise<Proposal[]> {
      const data = await requestJson<unknown>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/proposals`,
      );
      return unwrapArray<Proposal>(data, "proposals");
    },

    async acceptProposal(
      wsId: string,
      proposalId: string,
      req?: AcceptProposalRequest,
    ): Promise<AcceptProposalResponse> {
      return requestJson<AcceptProposalResponse>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/proposals/${encodeSegment(proposalId)}/accept`,
        { body: req ?? {} },
      );
    },

    async rejectProposal(wsId: string, proposalId: string): Promise<Proposal> {
      const data = await requestJson<unknown>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/proposals/${encodeSegment(proposalId)}/reject`,
        { body: {} },
      );
      return unwrapObject<Proposal>(data, "proposal");
    },

    async listDiagnostics(wsId: string, docId?: string): Promise<Diagnostic[]> {
      const data = await requestJson<unknown>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/diagnostics`,
        { query: docId ? { docId } : undefined },
      );
      return unwrapArray<Diagnostic>(data, "diagnostics");
    },

    async ignoreDiagnostic(
      wsId: string,
      diagId: string,
      req: IgnoreDiagnosticRequest,
    ): Promise<Diagnostic> {
      const data = await requestJson<unknown>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/diagnostics/${encodeSegment(diagId)}/ignore`,
        { body: req },
      );
      return unwrapObject<Diagnostic>(data, "diagnostic");
    },

    async getLedger(wsId: string): Promise<LedgerOverviewResponse> {
      return requestJson<LedgerOverviewResponse>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/ledger`,
      );
    },

    async resolveConflict(
      wsId: string,
      proposalId: string,
      req: ResolveConflictRequest,
    ): Promise<Proposal> {
      const data = await requestJson<unknown>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/conflicts/${encodeSegment(proposalId)}/resolve`,
        { body: req },
      );
      return unwrapObject<Proposal>(data, "proposal");
    },

    async saveVault(
      wsId: string,
      entries: PseudonymEntry[],
    ): Promise<PseudonymEntry[]> {
      const data = await requestJson<unknown>(
        "PUT",
        `/api/v1/workspaces/${encodeSegment(wsId)}/vault`,
        { body: { entries } },
      );
      if (Array.isArray(data)) {
        return data as PseudonymEntry[];
      }
      if (data && typeof data === "object") {
        const record = data as Record<string, unknown>;
        if (Array.isArray(record.vault)) {
          return record.vault as PseudonymEntry[];
        }
        if (Array.isArray(record.entries)) {
          return record.entries as PseudonymEntry[];
        }
      }
      return entries;
    },

    async getCanon(wsId: string): Promise<CanonOverviewResponse> {
      return requestJson<CanonOverviewResponse>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/canon`,
      );
    },

    async saveCanonDocs(
      wsId: string,
      req: SaveCanonDocRequest,
    ): Promise<CanonOverviewResponse> {
      return requestJson<CanonOverviewResponse>(
        "PUT",
        `/api/v1/workspaces/${encodeSegment(wsId)}/canon`,
        { body: req },
      );
    },

    async upsertCanonEntity(
      wsId: string,
      req: UpsertCanonEntityRequest,
    ): Promise<CanonOverviewResponse> {
      return requestJson<CanonOverviewResponse>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/canon/entities`,
        { body: req },
      );
    },

    async deleteCanonEntity(
      wsId: string,
      entityId: string,
    ): Promise<CanonOverviewResponse> {
      return requestJson<CanonOverviewResponse>(
        "DELETE",
        `/api/v1/workspaces/${encodeSegment(wsId)}/canon/entities/${encodeSegment(entityId)}`,
      );
    },

    async previewVaultMask(
      wsId: string,
      text: string,
    ): Promise<VaultPreviewResponse> {
      return requestJson<VaultPreviewResponse>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/vault/preview`,
        { body: { text } },
      );
    },

    async listTraces(wsId: string): Promise<ContextTraceSnapshot[]> {
      const data = await requestJson<unknown>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/traces`,
      );
      return unwrapArray<ContextTraceSnapshot>(data, "traces");
    },

    async getTrace(wsId: string, traceId: string): Promise<ContextTraceSnapshot> {
      const data = await requestJson<unknown>(
        "GET",
        `/api/v1/workspaces/${encodeSegment(wsId)}/traces/${encodeSegment(traceId)}`,
      );
      return unwrapObject<ContextTraceSnapshot>(data, "trace");
    },

    async streamWriterTask(
      wsId: string,
      req: RunWriterTaskRequest,
      onEvent?: (event: AgentStreamEvent) => void,
      signal?: AbortSignal,
    ): Promise<WriterStreamResult> {
      const url = buildUrl(`/api/v1/workspaces/${encodeSegment(wsId)}/tasks/write`);
      const response = await fetchFn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json",
          ...defaultHeaders,
        },
        body: JSON.stringify(req),
        signal,
      });

      if (!response.ok) {
        const errText = await response.text();
        let body: unknown = errText;
        try {
          body = JSON.parse(errText);
        } catch {
          // keep plain text body
        }
        const message =
          body &&
          typeof body === "object" &&
          "error" in body &&
          typeof (body as Record<string, unknown>).error === "string"
            ? String((body as Record<string, unknown>).error)
            : `HTTP ${response.status} ${response.statusText || "Writer task failed"}`;
        throw new TypibookApiError(message, response.status, url, body);
      }

      const events: AgentStreamEvent[] = [];
      const proposals: Proposal[] = [];
      let traceId: string | null = null;

      const emit = (ev: AgentStreamEvent) => {
        events.push(ev);
        if (ev.type === "proposal_ready") {
          proposals.push(ev.proposal);
        } else if (ev.type === "done") {
          traceId = ev.traceId;
        }
        onEvent?.(ev);
      };

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const json = (await response.json()) as Record<string, unknown>;
        if (Array.isArray(json.events)) {
          for (const item of json.events as AgentStreamEvent[]) {
            emit(item);
          }
        } else if (json.proposal && typeof json.proposal === "object") {
          emit({
            type: "proposal_ready",
            proposal: json.proposal as Proposal,
            timestamp: Date.now(),
          });
          if (typeof json.traceId === "string") {
            emit({ type: "done", traceId: json.traceId, timestamp: Date.now() });
          }
        }
        return { events, proposals, traceId };
      }

      const processBuffer = (buf: string, flushAll: boolean): string => {
        const normalized = buf.replace(/\r\n/g, "\n");
        const parts = normalized.split("\n\n");
        const remainder = flushAll ? "" : (parts.pop() ?? "");
        for (const block of parts) {
          if (!block.trim()) {
            continue;
          }
          const parsed = parseSseBlock(block);
          if (parsed) {
            emit(parsed);
          }
        }
        return remainder;
      };

      if (!response.body) {
        const fullText = await response.text();
        processBuffer(fullText, true);
        return { events, proposals, traceId };
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            processBuffer(buffer, true);
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          buffer = processBuffer(buffer, false);
        }
      } finally {
        reader.releaseLock();
      }

      return { events, proposals, traceId };
    },

    async runABCompare(
      wsId: string,
      req: RunABCompareRequest,
    ): Promise<ABCompareResponse> {
      return requestJson<ABCompareResponse>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/tasks/ab-compare`,
        { body: req },
      );
    },

    async runCheckpoint(
      wsId: string,
      req: RunCheckpointRequest,
    ): Promise<RunCheckpointResponse> {
      return requestJson<RunCheckpointResponse>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/tasks/checkpoint`,
        { body: req },
      );
    },

    async runBlindReader(
      wsId: string,
      req: RunBlindReaderRequest,
    ): Promise<RunBlindReaderResponse> {
      return requestJson<RunBlindReaderResponse>(
        "POST",
        `/api/v1/workspaces/${encodeSegment(wsId)}/tasks/blind-reader`,
        { body: req },
      );
    },
  };
}
