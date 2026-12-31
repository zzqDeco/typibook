import { afterAll, afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
  AgentStreamEvent,
  CompiledWorkspace,
  MediatedToolHandlers,
} from "@typibook/contracts";
import {
  AcpRuntimeAdapter,
  buildLiteraryAgentsMd,
  buildSeatbeltProfile,
  createAcpRoleConfig,
  createSandboxJail,
  detectAcpHarnessStatus,
  escapeSeatbeltString,
  isAllowedTypibookMcpTool,
  KNOWN_ACP_AGENT_PRESETS,
  MockAgentRuntimeAdapter,
  probeSandboxExecAvailable,
  SessionMcpServer,
  verifySandboxBlocksPath,
} from "../src/index";

function createSampleCompiledWorkspace(): CompiledWorkspace {
  return {
    taskId: "task-1",
    workspaceId: "ws-demo",
    genre: "long-fiction",
    targetDocId: "ch-01",
    targetTick: 1,
    prefixCacheOrder: ["styleSpec", "macroMap", "epistemicBoundary", "workingWindow"],
    styleSpec: {
      stance: "Restrained atmospheric realism",
      tabooPhrases: ["suddenly"],
      voiceAnchors: ["quiet precision"],
      rhythmGuidance: "Measured clauses with concrete sensory detail",
    },
    macroMap: {
      workspaceId: "ws-demo",
      asOfTick: 1,
      northStar: "Reveal the hidden ledger only in Act III.",
      chapters: [
        {
          docId: "ch-01",
          title: "Chapter 1: Rain on the Pier",
          tick: 1,
          summary: "Lin arrives at the harbor archive.",
          wordCount: 420,
          tensionScore: 0.45,
          phase: "accumulate",
        },
      ],
      currentPhaseAdvice: "Build quiet tension without exposing the ledger's true owner.",
      trajectories: [
        {
          symbolId: "char-lin",
          name: "Lin",
          kind: "character",
          originState: "Wary archivist",
          turningPoint: "Finds a smudged customs stamp",
          currentState: "Quietly investigating",
          horizonTrend: "Approaching confrontation",
        },
      ],
      openLoops: [],
      dormantMotifs: [],
      temporalContradictions: [],
    },
    epistemicBoundary: {
      mode: "strict_masking",
      povSymbolId: "char-lin",
      povName: "Lin",
      authorSecrets: [],
      appellationTable: [],
      hardProhibitions: ["Do not reveal the harbormaster's true identity."],
    },
    previousTailText: "The rain ticked steadily against the glass transom.",
    targetSpans: [
      {
        spanId: "span-ch01-01",
        index: 0,
        text: "Lin unlocked the brass drawer and checked the docket.",
        isPrivateFolded: false,
        lockedByHuman: false,
        keepSpans: ["brass drawer"],
      },
    ],
    omittedSections: [],
    estimatedTokens: 380,
    privacyRedactionsCount: 0,
    pseudonymReplacementsCount: 0,
  };
}

describe("SessionMcpServer", () => {
  const servers: SessionMcpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
  });

  async function startServer(): Promise<SessionMcpServer> {
    const server = new SessionMcpServer();
    await server.start();
    servers.push(server);
    return server;
  }

  test("handles server/discover (-32601), initialize, notifications/initialized (202), GET (405), DELETE (200), and Bearer 401", async () => {
    const server = await startServer();
    const token = "secret-session-token-1";

    server.registerSession(token, "writer", {}, 2);
    const endpoint = server.getEndpointUrl(token);

    // GET -> 405
    const getRes = await fetch(endpoint, { method: "GET" });
    expect(getRes.status).toBe(405);

    // Invalid path token -> 401
    const unknownRes = await fetch(server.getEndpointUrl("wrong-token"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(unknownRes.status).toBe(401);

    // Invalid Bearer token -> 401
    const badBearerRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong-bearer",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(badBearerRes.status).toBe(401);

    // server/discover -> HTTP 200 with JSON-RPC -32601
    const discoverRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "server/discover", params: {} }),
    });
    expect(discoverRes.status).toBe(200);
    const discoverBody = (await discoverRes.json()) as {
      jsonrpc: string;
      id: number;
      error?: { code: number; message: string };
    };
    expect(discoverBody.id).toBe(10);
    expect(discoverBody.error?.code).toBe(-32601);

    // initialize -> HTTP 200, echoes protocolVersion + Mcp-Session-Id header
    const initRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("Mcp-Session-Id")).toBe(token);
    const initBody = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initBody.result.protocolVersion).toBe("2025-06-18");
    expect(initBody.result.serverInfo.name).toBe("typibook");

    // notifications/initialized -> HTTP 202 empty body
    const notifRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);
    expect(await notifRes.text()).toBe("");

    // DELETE -> HTTP 200
    const delRes = await fetch(endpoint, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(200);
  });

  test("enforces strict role-scoped tools (blind_reader has ZERO macro/canon tools)", async () => {
    const server = await startServer();

    server.registerSession("tok-writer", "writer", {}, 3);
    server.registerSession("tok-lint", "checkpoint_linter", {}, 0);
    server.registerSession("tok-blind", "blind_reader", {}, 0);

    const listTools = async (token: string): Promise<string[]> => {
      const res = await fetch(server.getEndpointUrl(token), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const json = (await res.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      return json.result.tools.map((t) => t.name);
    };

    expect(await listTools("tok-writer")).toEqual([
      "get_compiled_workspace",
      "inspect_macro_map",
      "trace_symbol_arc",
      "read_projected_spans",
      "submit_prose_proposal",
      "propose_outline_adjustment",
    ]);

    expect(await listTools("tok-lint")).toEqual([
      "get_checkpoint_material",
      "submit_checkpoint_findings",
    ]);

    const blindTools = await listTools("tok-blind");
    expect(blindTools).toEqual([
      "get_blind_reading_passages",
      "submit_blind_reader_guess",
    ]);
    expect(blindTools).not.toContain("inspect_macro_map");
    expect(blindTools).not.toContain("trace_symbol_arc");
    expect(blindTools).not.toContain("get_compiled_workspace");
    expect(blindTools).not.toContain("read_projected_spans");

    // Direct attempt by blind_reader to invoke inspect_macro_map is rejected
    const forbiddenRes = await fetch(server.getEndpointUrl("tok-blind"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-blind",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "inspect_macro_map", arguments: {} },
      }),
    });
    const forbiddenJson = (await forbiddenRes.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(forbiddenJson.result.isError).toBe(true);
    expect(forbiddenJson.result.content[0].text).toContain("not permitted");
  });

  test("enforces maxPulls budget and tracks submittedViaMcp on accepted submit_*", async () => {
    const server = await startServer();
    const token = "tok-pulls";
    const workspace = createSampleCompiledWorkspace();
    let submitted = false;

    const handlers: MediatedToolHandlers = {
      inspectMacroMap: async () => workspace.macroMap,
      readProjectedSpans: async (docId, start, end) => ({
        docId,
        spans: [{ spanId: "s0", index: start, text: `Span ${start}..${end}` }],
      }),
      submitProseProposal: async (input) => {
        if (input.proseText.includes("REJECT_ME")) {
          return { accepted: false, error: "HardGate rejected taboo token" };
        }
        return { accepted: true, proposalId: "prop-42" };
      },
    };

    server.registerSession(token, "writer", handlers, 1, {
      onSubmitted: () => {
        submitted = true;
      },
    });

    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await fetch(server.getEndpointUrl(token), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return (await res.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };
    };

    // Pull #1 succeeds (maxPulls = 1)
    const pull1 = await callTool(1, "inspect_macro_map", { scope: "chapters" });
    expect(pull1.result.isError).toBe(false);

    // Pull #2 fails due to maxPulls enforcement
    const pull2 = await callTool(2, "read_projected_spans", {
      docId: "ch-01",
      startIndex: 0,
      endIndex: 1,
    });
    expect(pull2.result.isError).toBe(true);
    expect(pull2.result.content[0].text).toContain("Zoom pull budget exceeded");

    // Rejected submission returns isError: true and does NOT mark submitted
    const badSubmit = await callTool(3, "submit_prose_proposal", {
      targetSpanId: "span-ch01-01",
      mode: "replace",
      proseText: "REJECT_ME invalid output",
    });
    expect(badSubmit.result.isError).toBe(true);
    expect(submitted).toBe(false);
    expect(server.getSessionStats(token)?.submittedViaMcp).toBe(false);

    // Valid submission marks submittedViaMcp = true
    const goodSubmit = await callTool(4, "submit_prose_proposal", {
      targetSpanId: "span-ch01-01",
      mode: "replace",
      proseText: "Lin eased open the brass drawer beneath the quiet hum of the rain.",
    });
    expect(goodSubmit.result.isError).toBe(false);
    expect(submitted).toBe(true);
    expect(server.getSessionStats(token)?.submittedViaMcp).toBe(true);
    expect(server.getSessionStats(token)?.zoomPullLogs).toHaveLength(1);
  });
});

describe("SandboxJail", () => {
  test("escapes quotes/backslashes in Seatbelt profile and creates clean literary AGENTS.md", async () => {
    expect(escapeSeatbeltString('/tmp/a"b\\c')).toBe('/tmp/a\\"b\\\\c');

    const profile = buildSeatbeltProfile('/tmp/ws "quoted"\\dir');
    expect(profile).toContain("(version 1)");
    expect(profile).toContain("(allow default)");
    expect(profile).toContain(
      '(deny file-read-data file-write* (subpath "/tmp/ws \\"quoted\\"\\\\dir"))',
    );

    const agentsMd = buildLiteraryAgentsMd("blind_reader");
    expect(agentsMd).toContain("Typibook Literary Sandbox");
    expect(agentsMd).toContain("get_blind_reading_passages");
    expect(agentsMd).toContain("submit_blind_reader_guess");

    const tempWs = fs.mkdtempSync(path.join(os.tmpdir(), "typibook-ws-jail-"));
    const jail = await createSandboxJail("test-jail-run", tempWs, "writer");
    try {
      expect(jail.cwd.startsWith(path.join(fs.realpathSync(os.tmpdir()), "typibook-sandboxes"))).toBe(
        true,
      );
      expect(jail.cwd.startsWith(fs.realpathSync(tempWs))).toBe(false);
      expect(fs.existsSync(path.join(jail.cwd, "AGENTS.md"))).toBe(true);
      const mdContent = fs.readFileSync(path.join(jail.cwd, "AGENTS.md"), "utf8");
      expect(mdContent).toContain("submit_prose_proposal");
      if (probeSandboxExecAvailable()) {
        expect(jail.sandboxMode).toBe("os_enforced");
        const wrapped = jail.wrapCommand("/bin/echo", ["hello"]);
        expect(wrapped.command).toBe("/usr/bin/sandbox-exec");
        expect(wrapped.args[0]).toBe("-p");
      }
    } finally {
      await jail.cleanup();
      fs.rmSync(tempWs, { recursive: true, force: true });
    }
    expect(fs.existsSync(jail.cwd)).toBe(false);
  });

  test("macOS sandbox-exec blocks reading files inside physical workspace while unsandboxed read succeeds", async () => {
    if (!probeSandboxExecAvailable()) {
      // Skip OS-level verification on non-macOS hosts.
      return;
    }

    const tempWs = fs.mkdtempSync(path.join(os.tmpdir(), "typibook-os-jail-ws-"));
    const secretFile = path.join(tempWs, "top-secret-canon.md");
    fs.writeFileSync(secretFile, "SECRET_CANON_TOKEN_98765\n", "utf8");

    try {
      const blocked = await verifySandboxBlocksPath(secretFile, tempWs);
      expect(blocked).toBe(true);

      // Explicitly verify stderr includes Operation not permitted under wrapCommand
      const jail = await createSandboxJail("explicit-cat-check", tempWs, "writer");
      try {
        const realSecret = fs.realpathSync(secretFile);
        const outside = Bun.spawn(["/bin/cat", realSecret], {
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(await outside.exited).toBe(0);
        expect(await new Response(outside.stdout).text()).toContain(
          "SECRET_CANON_TOKEN_98765",
        );

        const wrapped = jail.wrapCommand("/bin/cat", [realSecret]);
        const inside = Bun.spawn([wrapped.command, ...wrapped.args], {
          cwd: jail.cwd,
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exitCode, stderrText] = await Promise.all([
          inside.exited,
          new Response(inside.stderr).text(),
        ]);
        expect(exitCode).not.toBe(0);
        expect(stderrText).toMatch(/Operation not permitted/i);
      } finally {
        await jail.cleanup();
      }
    } finally {
      fs.rmSync(tempWs, { recursive: true, force: true });
    }
  });
});

describe("AcpRuntimeAdapter (against fake Bun ACP stdio server)", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "typibook-fake-acp-"));
  const fakeServerPath = path.join(tempDir, "fake-acp-server.ts");

  const fakeAcpScript = `
const decoder = new TextDecoder();
let buffer = "";
let sessionCounter = 0;
const sessions = new Map();

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

let reverseId = 9000;
const reversePending = new Map();

function sendReverse(method, params) {
  const id = reverseId++;
  return new Promise((resolve) => {
    reversePending.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
}

async function callMcp(mcpServer, body) {
  const headers = { "Content-Type": "application/json" };
  for (const h of mcpServer.headers ?? []) {
    headers[h.name] = h.value;
  }
  return fetch(mcpServer.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function handleMessage(msg) {
  if (msg.id !== undefined && !msg.method && reversePending.has(msg.id)) {
    const resolve = reversePending.get(msg.id);
    reversePending.delete(msg.id);
    resolve(msg);
    return;
  }

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          sessionCapabilities: { close: {} },
        },
      },
    });
    return;
  }

  if (msg.method === "session/new") {
    if (!Array.isArray(msg.params?.systemPrompt)) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32602, message: "systemPrompt must be an array of content blocks" },
      });
      return;
    }
    const sessionId = "sess-" + (++sessionCounter);
    sessions.set(sessionId, {
      mcpServer: msg.params.mcpServers[0],
      promptCount: 0,
      cwd: msg.params.cwd,
    });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId,
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            currentValue: "model-alpha",
            options: [
              { value: "model-alpha", name: "Model Alpha" },
              { value: "model-beta", name: "Model Beta" },
            ],
          },
        ],
      },
    });
    return;
  }

  if (msg.method === "session/set_config_option") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {},
    });
    return;
  }

  if (msg.method === "session/prompt") {
    const session = sessions.get(msg.params.sessionId);
    session.promptCount += 1;
    const promptText = msg.params.prompt?.[0]?.text ?? "";
    const forgetFirstTurn = promptText.includes("FORGET_SUBMIT_TURN_1");

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Thinking on turn " + session.promptCount },
        },
      },
    });

    if (session.promptCount === 1) {
      // 1. Test PermissionGuard: allowed MCP tool vs rejected native shell tool
      const mcpPerm = await sendReverse("session/request_permission", {
        sessionId: msg.params.sessionId,
        toolCall: {
          name: "mcp_typibook_get_compiled_workspace",
          title: "Get compiled workspace",
          kind: "mcp",
          rawInput: {},
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      });
      if (mcpPerm.result?.outcome?.optionId !== "allow_once") {
        throw new Error("Expected allow_once for mcp_typibook_get_compiled_workspace");
      }

      const toolboxPerm = await sendReverse("session/request_permission", {
        sessionId: msg.params.sessionId,
        toolCall: {
          name: "toolbox",
          title: "MCP Toolbox",
          kind: "mcp",
          rawInput: {},
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      });
      if (toolboxPerm.result?.outcome?.optionId !== "allow_once") {
        throw new Error("Expected allow_once for toolbox");
      }

      const shellPerm = await sendReverse("session/request_permission", {
        sessionId: msg.params.sessionId,
        toolCall: {
          name: "shell",
          title: "cat /secret",
          kind: "execute",
          rawInput: { command: "cat /secret" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      });
      if (shellPerm.result?.outcome?.optionId !== "reject_once") {
        throw new Error("Expected reject_once for shell");
      }

      // 2. Real HTTP MCP roundtrip against SessionMcpServer (including server/discover!)
      const discRes = await callMcp(session.mcpServer, {
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: {},
      });
      const discJson = await discRes.json();
      if (discJson.error?.code !== -32601) {
        throw new Error("Expected -32601 for server/discover");
      }

      const initRes = await callMcp(session.mcpServer, {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      });
      if (initRes.status !== 200) throw new Error("MCP initialize failed");

      const notifRes = await callMcp(session.mcpServer, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      if (notifRes.status !== 202) throw new Error("MCP notification expected 202");

      const wsRes = await callMcp(session.mcpServer, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_compiled_workspace", arguments: {} },
      });
      const wsJson = await wsRes.json();
      if (wsJson.result?.isError) throw new Error("get_compiled_workspace failed");

      const zoomRes = await callMcp(session.mcpServer, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "inspect_macro_map", arguments: { scope: "chapters" } },
      });
      const zoomJson = await zoomRes.json();
      if (zoomJson.result?.isError) throw new Error("inspect_macro_map failed");

      if (forgetFirstTurn) {
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: msg.params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Drafted prose in chat only." },
            },
          },
        });
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 25 } },
        });
        return;
      }
    }

    // Submit via MCP (either directly on turn 1 or after nudge on turn 2)
    const submitRes = await callMcp(session.mcpServer, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "submit_prose_proposal",
        arguments: {
          targetSpanId: "span-ch01-01",
          mode: "replace",
          proseText: "Lin slid open the brass drawer and studied the damp docket in silence.",
          macroAlignmentNote: "Keeps tension taut without spoiling Act III.",
        },
      },
    });
    const submitJson = await submitRes.json();
    if (submitJson.result?.isError) throw new Error("submit_prose_proposal failed");

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Submitted proposal on turn " + session.promptCount + "." },
        },
      },
    });

    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn", usage: { inputTokens: 80, outputTokens: 40 } },
    });
    return;
  }

  if (msg.method === "session/close") {
    sessions.delete(msg.params.sessionId);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
}

(async () => {
  for await (const chunk of process.stdin) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx = buffer.indexOf("\\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line);
        void handleMessage(msg);
      }
      idx = buffer.indexOf("\\n");
    }
  }
})();
`;

  fs.writeFileSync(fakeServerPath, fakeAcpScript, "utf8");

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test("executes full ACP handshake, PermissionGuard allow/reject, HTTP MCP roundtrip, and Auto-Convergence Nudge", async () => {
    const adapter = new AcpRuntimeAdapter({
      idleTimeoutMs: 10_000,
      initializeTimeoutMs: 15_000,
      promptTimeoutMs: 15_000,
    });
    const workspace = createSampleCompiledWorkspace();
    const events: AgentStreamEvent[] = [];
    const submittedProposals: Array<{ targetSpanId: string; proseText: string }> = [];

    const tempWorkspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "typibook-acp-run-ws-"),
    );

    try {
      const result = await adapter.executeMediatedTask({
        runId: "acp-nudge-test-1",
        workspaceId: "ws-demo",
        taskKind: "writer",
        physicalWorkspaceRoot: tempWorkspaceRoot,
        roleConfig: {
          agentId: "fake-acp",
          command: process.execPath,
          args: [fakeServerPath],
          trust: "local",
        },
        systemPrompt: "You are a literary writer.",
        userPrompt: "FORGET_SUBMIT_TURN_1 Please rewrite the scene.",
        maxPulls: 3,
        compiledBriefSnapshot: workspace,
        handlers: {
          getCompiledWorkspace: async () => workspace,
          inspectMacroMap: async () => workspace.macroMap,
          submitProseProposal: async (input) => {
            submittedProposals.push({
              targetSpanId: input.targetSpanId,
              proseText: input.proseText,
            });
            return { accepted: true, proposalId: "prop-acp-1" };
          },
        },
        onEvent: (ev) => events.push(ev),
      });

      expect(result.completed).toBe(true);
      expect(result.submittedViaMcp).toBe(true);
      expect(submittedProposals).toHaveLength(1);
      expect(submittedProposals[0].targetSpanId).toBe("span-ch01-01");

      // Verify PermissionGuard blocked `shell` and emitted security_block event
      expect(result.blockedNativeTools.some((t) => t.includes("shell"))).toBe(true);
      expect(
        events.some((e) => e.type === "security_block" && e.tool === "shell"),
      ).toBe(true);

      // Verify StreamTap captured thoughts and message chunks
      expect(events.some((e) => e.type === "thought")).toBe(true);
      expect(result.finalAssistantText).toContain("Drafted prose in chat only.");
      expect(result.finalAssistantText).toContain("Submitted proposal on turn 2.");

      // Verify Auto-Convergence Nudge sent exactly TWO session/prompt frames on same session
      const promptFrames = result.acpFrames.filter(
        (f) => f.direction === "out" && f.method === "session/prompt",
      );
      expect(promptFrames).toHaveLength(2);
      const nudgePayload = promptFrames[1].payload as {
        params: { prompt: Array<{ text: string }> };
      };
      expect(nudgePayload.params.prompt[0].text).toContain("submit_prose_proposal");

      // Verify session/new passed array systemPrompt
      const sessionNewFrame = result.acpFrames.find(
        (f) => f.direction === "out" && f.method === "session/new",
      );
      expect(sessionNewFrame).toBeDefined();
      const sessionNewParams = (
        sessionNewFrame!.payload as { params: { systemPrompt: unknown } }
      ).params;
      expect(Array.isArray(sessionNewParams.systemPrompt)).toBe(true);

      // Verify zoom pull was logged via HTTP MCP roundtrip
      expect(result.zoomPullLogs).toHaveLength(1);
      expect(result.zoomPullLogs[0].tool).toBe("inspect_macro_map");

      // Verify warm pool kept the process alive for reuse & dynamic configOptions cached
      expect(adapter.activeProcessCount).toBe(1);
      const discoveredOpts = adapter.getDiscoveredConfigOptions();
      expect(discoveredOpts).toHaveLength(1);
      expect(discoveredOpts[0].id).toBe("model");
      expect(discoveredOpts[0].options.map((o) => o.value)).toEqual([
        "model-alpha",
        "model-beta",
      ]);

      // Run #2 reuses the warm pooled process (no second initialize frame) & applies session/set_config_option
      const result2 = await adapter.executeMediatedTask({
        runId: "acp-reuse-test-2",
        workspaceId: "ws-demo",
        taskKind: "writer",
        physicalWorkspaceRoot: tempWorkspaceRoot,
        roleConfig: {
          agentId: "fake-acp",
          command: process.execPath,
          args: [fakeServerPath],
          model: "model-beta",
          trust: "local",
        },
        systemPrompt: "You are a literary writer.",
        userPrompt: "Rewrite immediately and submit on turn 1.",
        maxPulls: 3,
        compiledBriefSnapshot: workspace,
        handlers: {
          getCompiledWorkspace: async () => workspace,
          inspectMacroMap: async () => workspace.macroMap,
          submitProseProposal: async () => ({ accepted: true, proposalId: "prop-acp-2" }),
        },
      });
      expect(result2.completed).toBe(true);
      expect(result2.submittedViaMcp).toBe(true);
      expect(
        result2.acpFrames.filter((f) => f.direction === "out" && f.method === "initialize"),
      ).toHaveLength(0);
      expect(
        result2.acpFrames.filter(
          (f) => f.direction === "out" && f.method === "session/set_config_option",
        ),
      ).toHaveLength(1);
      expect(
        result2.acpFrames.filter((f) => f.direction === "out" && f.method === "session/prompt"),
      ).toHaveLength(1);
      expect(adapter.activeProcessCount).toBe(1);
    } finally {
      await adapter.dispose();
      expect(adapter.activeProcessCount).toBe(0);
      fs.rmSync(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  test("vendor-neutral ACP config normalization, cross-client PermissionGuard, and dynamic status discovery", async () => {
    // 1. Default config never hardcodes a vendor model
    const defaultCfg = createAcpRoleConfig();
    expect(defaultCfg.model).toBeUndefined();

    // 2. Arbitrary custom ACP CLI preserves command, args, env, and provider verbatim
    const customCfg = createAcpRoleConfig({
      agentId: "custom-writer",
      command: "/usr/local/bin/my-acp-cli",
      args: ["--stdio", "--custom-flag"],
      env: { MY_ACP_MODE: "literary" },
      provider: "anthropic",
      model: "claude-sonnet",
    });
    expect(customCfg.command).toBe("/usr/local/bin/my-acp-cli");
    expect(customCfg.args).toEqual(["--stdio", "--custom-flag"]);
    expect(customCfg.env).toEqual({ MY_ACP_MODE: "literary" });
    expect(customCfg.provider).toBe("anthropic");
    expect(customCfg.model).toBe("claude-sonnet");

    // 3. When command is `fx`, safety normalization enforces `acp --permission-mode ask` and forwards provider/model/effort
    const fxCfg = createAcpRoleConfig({
      agentId: "writer-fx",
      command: "fx",
      provider: "openai",
      model: "model-alpha",
      effort: "high",
      args: ["acp", "--permission-mode", "full", "--model", "model-old"],
    });
    expect(fxCfg.args).toContain("acp");
    const pmIdx = fxCfg.args.indexOf("--permission-mode");
    expect(pmIdx).toBeGreaterThanOrEqual(0);
    expect(fxCfg.args[pmIdx + 1]).toBe("ask");
    const providerIdx = fxCfg.args.indexOf("--provider");
    expect(providerIdx).toBeGreaterThanOrEqual(0);
    expect(fxCfg.args[providerIdx + 1]).toBe("openai");
    const modelIdx = fxCfg.args.indexOf("--model");
    expect(modelIdx).toBeGreaterThanOrEqual(0);
    expect(fxCfg.args[modelIdx + 1]).toBe("model-alpha");
    expect(fxCfg.args).not.toContain("model-old");
    expect(fxCfg.args).toContain("--effort");
    expect(fxCfg.args).toContain("high");

    // 4. Cross-client role-scoped PermissionGuard allows diverse MCP prefixes & blocks native tools and cross-role tools
    expect(isAllowedTypibookMcpTool("mcp_typibook_get_compiled_workspace", "writer")).toBe(true);
    expect(isAllowedTypibookMcpTool("mcp__typibook__get_compiled_workspace", "writer")).toBe(true);
    expect(isAllowedTypibookMcpTool("typibook/get_compiled_workspace", "writer")).toBe(true);
    expect(isAllowedTypibookMcpTool("toolbox", "writer")).toBe(true);
    expect(isAllowedTypibookMcpTool("mcp__typibook__get_compiled_workspace", "blind_reader")).toBe(
      false,
    );
    expect(isAllowedTypibookMcpTool("mcp__typibook__get_blind_reading_passages", "blind_reader")).toBe(
      true,
    );
    expect(isAllowedTypibookMcpTool("bash", "writer")).toBe(false);
    expect(isAllowedTypibookMcpTool("read_file", "writer")).toBe(false);
    expect(isAllowedTypibookMcpTool("shell", "checkpoint_linter")).toBe(false);

    // 5. detectAcpHarnessStatus probes vendor-neutral presets and derives availableModels only from live configOptions
    const statusEmpty = await detectAcpHarnessStatus();
    expect(statusEmpty.discoveredAgents).toHaveLength(KNOWN_ACP_AGENT_PRESETS.length);
    expect(typeof statusEmpty.acpAvailable).toBe("boolean");
    expect(statusEmpty.availableModels).toEqual([]);
    expect(statusEmpty.sandboxExecAvailable).toBe(probeSandboxExecAvailable());

    const statusWithOptions = await detectAcpHarnessStatus(0, [
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "model-alpha",
        options: [
          { value: "model-alpha", name: "Model Alpha" },
          { value: "model-beta", name: "Model Beta" },
        ],
      },
    ]);
    expect(statusWithOptions.availableModels).toEqual(["model-alpha", "model-beta"]);
  });
});

describe("MockAgentRuntimeAdapter", () => {
  const mockRuntime = new MockAgentRuntimeAdapter();

  test("executes writer task calling getCompiledWorkspace, traceSymbolArc, and submitProseProposal", async () => {
    const workspace = createSampleCompiledWorkspace();
    const events: AgentStreamEvent[] = [];
    let receivedProse = "";
    let tracedSymbol = "";

    const result = await mockRuntime.executeMediatedTask({
      runId: "mock-writer-1",
      workspaceId: "ws-demo",
      taskKind: "writer",
      roleConfig: {
        agentId: "mock-writer",
        command: "mock",
        args: [],
        trust: "local",
      },
      systemPrompt: "Write restrained prose.",
      userPrompt: "Rewrite the brass drawer beat.",
      maxPulls: 2,
      compiledBriefSnapshot: workspace,
      handlers: {
        getCompiledWorkspace: async () => workspace,
        traceSymbolArc: async (symbolIdOrName) => {
          tracedSymbol = symbolIdOrName;
          return { symbol: null, folded: null, mentions: [] };
        },
        submitProseProposal: async (input) => {
          receivedProse = input.proseText;
          return { accepted: true, proposalId: "prop-mock-1" };
        },
      },
      onEvent: (e) => events.push(e),
    });

    expect(result.completed).toBe(true);
    expect(result.submittedViaMcp).toBe(true);
    expect(result.sandboxMode).toBe("mock");
    expect(tracedSymbol).toBe("char-lin");
    expect(receivedProse).toContain("brass drawer");
    expect(result.zoomPullLogs).toHaveLength(1);
    expect(result.zoomPullLogs[0].tool).toBe("trace_symbol_arc");
    expect(events.some((e) => e.type === "thought")).toBe(true);
    expect(events.some((e) => e.type === "message_chunk")).toBe(true);
  });

  test("executes checkpoint_linter task calling getCheckpointMaterial and submitCheckpointFindings", async () => {
    let capturedFindings: {
      assertionsCount: number;
      diagnosticsCount: number;
      quote: string;
      digestSummary?: string;
      digestBeatsCount?: number;
    } | null = null;

    const result = await mockRuntime.executeMediatedTask({
      runId: "mock-lint-1",
      workspaceId: "ws-demo",
      taskKind: "checkpoint_linter",
      roleConfig: {
        agentId: "mock-linter",
        command: "mock",
        args: [],
        trust: "local",
      },
      systemPrompt: "Lint continuity.",
      userPrompt: "Run chapter checkpoint.",
      maxPulls: 0,
      compiledBriefSnapshot: {},
      handlers: {
        getCheckpointMaterial: async () => ({
          docId: "ch-01",
          tick: 1,
          spans: [
            {
              spanId: "span-1",
              index: 0,
              text: "Lin carried the rusted lantern down the stone steps.",
            },
          ],
          narrowQuestions: [
            {
              id: "q1",
              question: "Does Lin still have the lantern?",
              relatedSymbolIds: ["char-lin"],
            },
          ],
          knownSymbols: [{ id: "char-lin", name: "Lin", kind: "character" }],
        }),
        submitCheckpointFindings: async (input) => {
          capturedFindings = {
            assertionsCount: input.assertions.length,
            diagnosticsCount: input.diagnostics.length,
            quote: input.diagnostics[0]?.quote ?? "",
            digestSummary: input.digest?.summary,
            digestBeatsCount: input.digest?.keyBeats?.length,
          };
          return {
            accepted: true,
            verifiedDiagnostics: input.diagnostics.length,
            acceptedFacts: input.assertions.length,
          };
        },
      },
    });

    expect(result.completed).toBe(true);
    expect(result.submittedViaMcp).toBe(true);
    expect(capturedFindings).not.toBeNull();
    expect(capturedFindings!.assertionsCount).toBe(1);
    expect(capturedFindings!.diagnosticsCount).toBe(1);
    expect(capturedFindings!.digestSummary).toContain("Lin carried the rusted lantern");
    expect(capturedFindings!.digestBeatsCount).toBe(1);
    expect("Lin carried the rusted lantern down the stone steps.").toContain(
      capturedFindings!.quote,
    );
  });

  test("executes blind_reader task calling ONLY getBlindReadingPassages and submitBlindReaderGuess", async () => {
    let macroCalled = false;
    let submittedCertainty = "";
    let submittedQuotes: string[] = [];

    const result = await mockRuntime.executeMediatedTask({
      runId: "mock-blind-1",
      workspaceId: "ws-demo",
      taskKind: "blind_reader",
      roleConfig: {
        agentId: "mock-blind",
        command: "mock",
        args: [],
        trust: "local",
      },
      systemPrompt: "Guess the hidden secret.",
      userPrompt: "Who forged the shipping manifest?",
      maxPulls: 0,
      compiledBriefSnapshot: {},
      handlers: {
        inspectMacroMap: async () => {
          macroCalled = true;
          return createSampleCompiledWorkspace().macroMap;
        },
        getBlindReadingPassages: async () => ({
          question: "Who forged the shipping manifest?",
          passages: [
            {
              docTitle: "Chapter 1",
              spanId: "span-1",
              text: "The clerk folded the salt-stained manifest before anyone could read the seal.",
            },
          ],
        }),
        submitBlindReaderGuess: async (input) => {
          submittedCertainty = input.certainty;
          submittedQuotes = input.evidenceQuotes;
          return {
            accepted: true,
            guess: {
              secretId: "sec-1",
              question: "Who forged the shipping manifest?",
              guess: input.guess,
              certainty: input.certainty,
              evidenceQuotes: input.evidenceQuotes,
              leakedEarly: false,
            },
          };
        },
      },
    });

    expect(result.completed).toBe(true);
    expect(result.submittedViaMcp).toBe(true);
    expect(macroCalled).toBe(false);
    expect(submittedCertainty).toBe("slight");
    expect(submittedQuotes).toHaveLength(1);
    expect(
      "The clerk folded the salt-stained manifest before anyone could read the seal.",
    ).toContain(submittedQuotes[0]);
  });
});
