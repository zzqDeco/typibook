import { describe, expect, test } from "bun:test";
import type { AgentStreamEvent, Proposal } from "@typibook/contracts";
import {
  TypibookApiError,
  createTypibookClient,
  parseSseBlock,
} from "../src/index";

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("@typibook/client-sdk", () => {
  test("calls REST endpoints with exact paths, methods, query params, and payloads", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });

      if (url.endsWith("/api/v1/health")) {
        return createJsonResponse({
          ok: true,
          version: "0.1.0",
          harness: {
            acpAvailable: true,
            defaultAgentId: "custom-acp",
            discoveredAgents: [],
            discoveredConfigOptions: [],
            sandboxExecAvailable: true,
            activeProcesses: 0,
            defaultRuntime: "acp",
            availableModels: ["demo-model"],
          },
        });
      }

      if (url.endsWith("/api/v1/workspaces")) {
        return createJsonResponse({
          workspaces: [
            {
              id: "ws-jiangnan",
              name: "《江南夜雨录》",
              genre: "long-fiction",
              privacy: "pseudonymize",
              transparencyMode: "authorial_irony",
              documentCount: 4,
              totalWords: 8200,
              pendingProposals: 1,
              activeDiagnostics: 2,
              storageKind: "local_fs",
            },
          ],
        });
      }

      if (url.includes("/as-of?tick=3")) {
        return createJsonResponse({
          asOfTick: 3,
          macroMap: {
            workspaceId: "ws-jiangnan",
            asOfTick: 3,
            northStar: "江南旧案与雨夜重逢",
            chapters: [],
            currentPhaseAdvice: "当前处于推进段，可适度埋设伏笔。",
            trajectories: [],
            openLoops: [],
            dormantMotifs: [],
            temporalContradictions: [],
          },
          states: [],
          assertions: [],
        });
      }

      if (url.includes("/diagnostics?docId=ch01")) {
        return createJsonResponse([]);
      }

      if (url.endsWith("/vault") && method === "PUT") {
        return createJsonResponse({ vault: (body as { entries: unknown[] }).entries });
      }

      if (url.endsWith("/vault/preview") && method === "POST") {
        return createJsonResponse({
          original: "林知夏在苏州留宿",
          masked: "甲客在清河留宿",
          unmasked: "林知夏在苏州留宿",
          appliedCount: 2,
        });
      }

      if (url.endsWith("/proposals/prop-1/accept") && method === "POST") {
        return createJsonResponse({
          proposal: { id: "prop-1", status: "accepted" },
          document: null,
          canRevert: true,
        });
      }

      if (url.endsWith("/rebuild") && method === "POST") {
        return createJsonResponse({ ok: true, documentsIndexed: 4 });
      }

      return createJsonResponse({ ok: true });
    }) as typeof fetch;

    const client = createTypibookClient({
      baseUrl: "http://127.0.0.1:4320/",
      fetchImpl: mockFetch,
    });

    const health = await client.getHealth();
    expect(health.ok).toBe(true);
    expect(health.harness.acpAvailable).toBe(true);

    const workspaces = await client.listWorkspaces();
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0].name).toBe("《江南夜雨录》");

    const snap = await client.getAsOfSnapshot("ws-jiangnan", 3);
    expect(snap.asOfTick).toBe(3);

    const diags = await client.listDiagnostics("ws-jiangnan", "ch01");
    expect(diags).toEqual([]);

    const savedVault = await client.saveVault("ws-jiangnan", [
      { realName: "林知夏", alias: "甲客", category: "character" },
    ]);
    expect(savedVault).toHaveLength(1);

    const preview = await client.previewVaultMask("ws-jiangnan", "林知夏在苏州留宿");
    expect(preview.appliedCount).toBe(2);
    expect(preview.masked).toBe("甲客在清河留宿");

    const accepted = await client.acceptProposal("ws-jiangnan", "prop-1", {
      selectedHunkIds: ["h1"],
    });
    expect(accepted.canRevert).toBe(true);

    const rebuilt = await client.rebuildIndex("ws-jiangnan");
    expect(rebuilt.ok).toBe(true);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://127.0.0.1:4320/api/v1/health",
      "GET http://127.0.0.1:4320/api/v1/workspaces",
      "GET http://127.0.0.1:4320/api/v1/workspaces/ws-jiangnan/as-of?tick=3",
      "GET http://127.0.0.1:4320/api/v1/workspaces/ws-jiangnan/diagnostics?docId=ch01",
      "PUT http://127.0.0.1:4320/api/v1/workspaces/ws-jiangnan/vault",
      "POST http://127.0.0.1:4320/api/v1/workspaces/ws-jiangnan/vault/preview",
      "POST http://127.0.0.1:4320/api/v1/workspaces/ws-jiangnan/proposals/prop-1/accept",
      "POST http://127.0.0.1:4320/api/v1/workspaces/ws-jiangnan/rebuild",
    ]);
  });

  test("throws TypibookApiError with status and message on HTTP errors", async () => {
    const mockFetch = (async () =>
      createJsonResponse({ error: "Workspace not found" }, 404)) as unknown as typeof fetch;

    const client = createTypibookClient({
      baseUrl: "http://localhost:4320",
      fetchImpl: mockFetch,
    });

    await expect(client.getWorkspace("missing")).rejects.toThrow(TypibookApiError);
    try {
      await client.getWorkspace("missing");
    } catch (err) {
      expect(err).toBeInstanceOf(TypibookApiError);
      const apiErr = err as TypibookApiError;
      expect(apiErr.status).toBe(404);
      expect(apiErr.message).toBe("Workspace not found");
    }
  });

  test("parses fragmented SSE streams including split UTF-8 CJK bytes", async () => {
    const sampleProposal: Proposal = {
      id: "prop-42",
      workspaceId: "ws-1",
      kind: "prose_patch",
      docId: "ch01",
      baselineHash: "abc",
      status: "pending",
      title: "雨夜桥头润色",
      macroAlignmentNote: "呼应前文青石板伏笔",
      hunks: [],
      hardGateReport: {
        passed: true,
        thinkLeak: false,
        truncated: false,
        rep12Ratio: 0,
        periodicLoop: false,
        keepSpansPassed: true,
        missingKeepSpans: [],
        cleanedText: "细雨沿着檐角滴落。",
        reasons: [],
      },
      agentId: "writer",
      modelId: "demo-model",
      traceId: "trace-99",
      createdAt: "2026-12-30T00:00:00Z",
    };

    const rawEvents: AgentStreamEvent[] = [
      { type: "status", message: "正在编译上下文快照…", timestamp: 1 },
      {
        type: "mcp_call",
        tool: "inspect_macro_map",
        status: "completed",
        preview: "asOfTick=2",
        timestamp: 2,
      },
      { type: "thought", text: "需保留金句，避免解释腔。", timestamp: 3 },
      { type: "proposal_ready", proposal: sampleProposal, timestamp: 4 },
      { type: "done", traceId: "trace-99", timestamp: 5 },
    ];

    const sseText =
      ": heartbeat\n\n" +
      rawEvents
        .map((ev) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
        .join("");

    const encoded = new TextEncoder().encode(sseText);
    // Deliberately split into tiny 7-byte chunks so multi-byte UTF-8 CJK chars split across chunks!
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < encoded.length; i += 7) {
      chunks.push(encoded.slice(i, i + 7));
    }

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });

    const mockFetch = (async () =>
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      })) as unknown as typeof fetch;

    const client = createTypibookClient({ fetchImpl: mockFetch });
    const received: AgentStreamEvent[] = [];

    const result = await client.streamWriterTask(
      "ws-1",
      { docId: "ch01", instruction: "润色雨夜描写", mode: "replace" },
      (ev) => received.push(ev),
    );

    expect(received).toHaveLength(5);
    expect(result.events).toHaveLength(5);
    expect(result.traceId).toBe("trace-99");
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].title).toBe("雨夜桥头润色");
    expect(received[0].type).toBe("status");
    expect(received[2].type === "thought" && received[2].text).toBe(
      "需保留金句，避免解释腔。",
    );
  });

  test("parseSseBlock handles comment-only and [DONE] frames cleanly", () => {
    expect(parseSseBlock(": keep-alive")).toBeNull();
    expect(parseSseBlock("data: [DONE]")).toBeNull();
    const ev = parseSseBlock('data: {"type":"status","message":"ok","timestamp":10}');
    expect(ev).toEqual({ type: "status", message: "ok", timestamp: 10 });
  });

  test("supports initWorkspace, mountWorkspace, exportWorkspace, and subscribeWorkspaceEvents SSE", async () => {
    const calls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push(`${method} ${url}`);

      if (url.endsWith("/api/v1/workspaces/init")) {
        return createJsonResponse({
          summary: { id: "new-book", name: "新书" },
          config: { id: "new-book", name: "新书" },
          genrePack: { id: "long-fiction" },
          documents: [],
        });
      }
      if (url.endsWith("/api/v1/workspaces/mount")) {
        return createJsonResponse({
          summary: { id: "mounted-book", name: "挂载书" },
          config: { id: "mounted-book", name: "挂载书" },
          genrePack: { id: "diary" },
          documents: [],
        });
      }
      if (url.includes("/export")) {
        return createJsonResponse({
          workspaceId: "new-book",
          name: "新书",
          filename: "新书.md",
          format: "markdown_bundle",
          markdown: "# 新书\n",
          documentCount: 1,
          totalWords: 12,
          exportedAt: "2026-12-31T00:00:00Z",
        });
      }
      if (url.endsWith("/events")) {
        const sse =
          'data: {"type":"connected","workspaceId":"new-book","timestamp":1}\n\n' +
          ': keepalive\n\n' +
          'data: {"type":"document_updated","workspaceId":"new-book","docId":"001-序章","reconcileSummary":{"exact":2,"relocated":1,"disconnected":0},"timestamp":2}\n\n';
        const bytes = new TextEncoder().encode(sse);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, 40));
            controller.enqueue(bytes.slice(40));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      return createJsonResponse({});
    }) as unknown as typeof fetch;

    const client = createTypibookClient({
      baseUrl: "http://127.0.0.1:4320",
      fetchImpl: mockFetch,
    });

    const created = await client.initWorkspace({
      rootPath: "/tmp/new-book",
      name: "新书",
      genre: "long-fiction",
    });
    expect(created.summary.id).toBe("new-book");

    const mounted = await client.mountWorkspace({ rootPath: "/tmp/mounted-book" });
    expect(mounted.summary.id).toBe("mounted-book");

    const exported = await client.exportWorkspace("new-book", { includePrivate: true });
    expect(exported.filename).toBe("新书.md");

    const watchEvents: Array<{ type: string; docId?: string }> = [];
    await client.subscribeWorkspaceEvents("new-book", (ev) => {
      watchEvents.push({ type: ev.type, docId: ev.docId });
    });

    expect(watchEvents).toEqual([
      { type: "connected", docId: undefined },
      { type: "document_updated", docId: "001-序章" },
    ]);
    expect(calls).toEqual([
      "POST http://127.0.0.1:4320/api/v1/workspaces/init",
      "POST http://127.0.0.1:4320/api/v1/workspaces/mount",
      "GET http://127.0.0.1:4320/api/v1/workspaces/new-book/export?includePrivate=true",
      "GET http://127.0.0.1:4320/api/v1/workspaces/new-book/events",
    ]);
  });

  test("supports getCanon, saveCanonDocs, upsertCanonEntity, and deleteCanonEntity", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const sampleOverview = {
      northStarMarkdown: "# 主旨\n克制写雨。",
      styleMarkdown: "---\nstance: 克制\n---\n",
      parsedStyle: {
        stance: "克制",
        tabooPhrases: ["空气仿佛静止"],
        voiceAnchors: [],
        rhythmGuidance: "短句",
      },
      entities: [
        {
          id: "shen-que",
          relativePath: "entities/shen-que.md",
          name: "沈阙",
          kind: "character",
          secretTier: "open",
          aliases: [{ alias: "沈账房", fromTick: 1 }],
          description: "账房先生",
          bodyNotes: "主角",
          rawMarkdown: "---\nid: shen-que\n---\n",
        },
      ],
    };

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      return createJsonResponse(sampleOverview);
    }) as typeof fetch;

    const client = createTypibookClient({
      baseUrl: "http://127.0.0.1:4320",
      fetchImpl: mockFetch,
    });

    const canon = await client.getCanon("ws-1");
    expect(canon.entities[0].id).toBe("shen-que");

    await client.saveCanonDocs("ws-1", { northStarMarkdown: "# 新主旨" });
    await client.upsertCanonEntity("ws-1", {
      id: "lin-yan",
      name: "林砚",
      kind: "character",
      secretTier: "open",
      aliases: [{ alias: "林掌柜", fromTick: 1 }],
      bodyNotes: "茶楼掌柜",
    });
    await client.deleteCanonEntity("ws-1", "lin-yan");
    await client.closeWorkspace("ws-1");

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://127.0.0.1:4320/api/v1/workspaces/ws-1/canon",
      "PUT http://127.0.0.1:4320/api/v1/workspaces/ws-1/canon",
      "POST http://127.0.0.1:4320/api/v1/workspaces/ws-1/canon/entities",
      "DELETE http://127.0.0.1:4320/api/v1/workspaces/ws-1/canon/entities/lin-yan",
      "DELETE http://127.0.0.1:4320/api/v1/workspaces/ws-1",
    ]);
    expect((calls[1].body as { northStarMarkdown: string }).northStarMarkdown).toBe("# 新主旨");
    expect((calls[2].body as { id: string }).id).toBe("lin-yan");
  });
});
