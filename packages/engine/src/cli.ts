#!/usr/bin/env bun
import * as fs from "node:fs";
import * as path from "node:path";
import type { GenreId } from "@typibook/contracts";
import { discoverExampleWorkspaces, TypibookEngine } from "./engine";
import { TypibookHttpServer } from "./server";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function readCliVersion(repoRoot: string): string {
  const envVersion = process.env.TYPIBOOK_VERSION?.trim();
  if (envVersion) return envVersion;
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "0.2.0";
  } catch {
    return "0.2.0";
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "serve";
  const repoRoot = path.resolve(import.meta.dir, "../../..");

  if (cmd === "--version" || cmd === "-v" || cmd === "-V" || cmd === "version") {
    console.log(`typibook-engine ${readCliVersion(repoRoot)}`);
    return;
  }

  const explicitWorkspace = parseFlag(args, "--workspace");
  const useMock = args.includes("--mock");

  const engine = new TypibookEngine({
    defaultRuntime: useMock ? "mock" : "acp",
  });

  if (cmd === "init") {
    const targetDir = args[1] && !args[1].startsWith("--") ? args[1] : parseFlag(args, "--dir");
    if (!targetDir) {
      console.error("Usage: typibook init <dir> [--name <name>] [--genre long-fiction|short-fiction|essay|diary]");
      process.exit(1);
    }
    const genreArg = (parseFlag(args, "--genre") ?? "long-fiction") as GenreId;
    const nameArg = parseFlag(args, "--name") ?? path.basename(path.resolve(targetDir));
    const northStarArg = parseFlag(args, "--north-star");
    const detail = await engine.initLocalWorkspace({
      rootPath: targetDir,
      name: nameArg,
      genre: genreArg,
      ...(northStarArg ? { northStar: northStarArg } : {}),
    });
    console.log(JSON.stringify(detail.summary, null, 2));
    await engine.dispose();
    return;
  }

  const dirs = explicitWorkspace
    ? [path.resolve(explicitWorkspace)]
    : cmd === "serve" && !args.includes("--examples")
      ? []
      : discoverExampleWorkspaces(repoRoot);

  for (const dir of dirs) {
    await engine.openLocalWorkspace(dir, {
      useMockRuntime: useMock,
      watchFiles: cmd === "serve",
    });
  }

  if (cmd === "export") {
    const wsId = parseFlag(args, "--id") ?? (await engine.listWorkspaces())[0]?.id;
    if (!wsId) {
      console.error("No workspaces loaded.");
      process.exit(1);
    }
    const outPath = parseFlag(args, "--out");
    const includePrivate = args.includes("--include-private");
    const exported = await engine.exportWorkspaceMarkdown(wsId, { includePrivate });
    if (outPath) {
      const resolvedOut = path.resolve(outPath);
      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      fs.writeFileSync(resolvedOut, exported.markdown, "utf8");
      console.log(
        JSON.stringify(
          {
            ok: true,
            workspaceId: exported.workspaceId,
            outputPath: resolvedOut,
            documentCount: exported.documentCount,
            totalWords: exported.totalWords,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(exported.markdown);
    }
    await engine.dispose();
    return;
  }

  if (cmd === "status") {
    const [health, workspaces] = await Promise.all([
      engine.getHarnessStatus(),
      engine.listWorkspaces(),
    ]);
    console.log(JSON.stringify({ harness: health, workspaces }, null, 2));
    await engine.dispose();
    return;
  }

  if (cmd === "rebuild") {
    const workspaces = await engine.listWorkspaces();
    for (const ws of workspaces) {
      const res = await engine.rebuildWorkspaceIndex(ws.id);
      console.log(`[rebuild] ${ws.id}:`, res);
    }
    await engine.dispose();
    return;
  }

  if (cmd === "lint") {
    const wsId = parseFlag(args, "--id") ?? (await engine.listWorkspaces())[0]?.id;
    const docId = parseFlag(args, "--doc");
    if (!wsId) {
      console.error("No workspaces loaded.");
      process.exit(1);
    }
    const detail = await engine.getWorkspaceDetail(wsId);
    const targetDocId = docId ?? detail.documents[detail.documents.length - 1]?.docId;
    if (!targetDocId) {
      console.error("No documents found.");
      process.exit(1);
    }
    const res = await engine.runCheckpoint(wsId, {
      docId: targetDocId,
      runtimeOverride: useMock ? "mock" : "acp",
    });
    console.log(JSON.stringify(res, null, 2));
    await engine.dispose();
    return;
  }

  if (cmd === "draft") {
    const wsId = parseFlag(args, "--id") ?? (await engine.listWorkspaces())[0]?.id;
    const docId = parseFlag(args, "--doc");
    const instruction = parseFlag(args, "--instruction") ?? "续写一段承接当前氛围的克制文字";
    if (!wsId) {
      console.error("No workspaces loaded.");
      process.exit(1);
    }
    const detail = await engine.getWorkspaceDetail(wsId);
    const targetDocId = docId ?? detail.documents[detail.documents.length - 1]?.docId;
    if (!targetDocId) {
      console.error("No documents found.");
      process.exit(1);
    }
    const res = await engine.runWriterTask(
      wsId,
      {
        docId: targetDocId,
        instruction,
        mode: "insert_after",
        runtimeOverride: useMock ? "mock" : "acp",
      },
      (ev) => {
        if (ev.type === "status" || ev.type === "mcp_call" || ev.type === "security_block") {
          console.error(`[${ev.type}]`, JSON.stringify(ev));
        }
      },
    );
    console.log(JSON.stringify({ proposal: res.proposal, traceId: res.traceId }, null, 2));
    await engine.dispose();
    return;
  }

  // Default: serve
  const port = Number.parseInt(parseFlag(args, "--port") ?? "4320", 10);
  const hostname = parseFlag(args, "--host") ?? "127.0.0.1";
  const isDesktopSidecar = args.includes("--desktop-sidecar");
  const explicitStaticDir = parseFlag(args, "--static-dir");
  const explicitExamplesDir = parseFlag(args, "--examples-dir");
  const authToken = parseFlag(args, "--auth-token") ?? process.env.TYPIBOOK_AUTH_TOKEN;

  const staticDirCandidate =
    explicitStaticDir ?? path.join(repoRoot, "packages", "web-studio", "dist");
  const staticDir =
    staticDirCandidate && fs.existsSync(staticDirCandidate)
      ? path.resolve(staticDirCandidate)
      : undefined;

  const server = new TypibookHttpServer({
    engine,
    hostname,
    port,
    staticDir,
    authToken,
    examplesRootDir: explicitExamplesDir ? path.resolve(explicitExamplesDir) : undefined,
  });
  const started = server.start();
  const workspaces = await engine.listWorkspaces();

  if (isDesktopSidecar) {
    console.log(
      `TYPIBOOK_SIDECAR_READY ${JSON.stringify({ url: started.url, port: started.port })}`,
    );
  }
  console.log(`Typibook Engine Server listening at ${started.url}`);
  console.log(`Loaded workspaces (${workspaces.length}): ${workspaces.map((w) => `${w.id} [${w.genre}]`).join(", ")}`);
  if (staticDir) {
    console.log(`Serving decoupled Web Studio from ${staticDir}`);
  }

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.stop();
    await engine.dispose();
    process.exit(0);
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
  if (isDesktopSidecar) {
    // Exit immediately if the parent desktop host closes stdin or crashes
    process.stdin.resume();
    process.stdin.on("end", () => {
      void shutdown();
    });
    process.stdin.on("close", () => {
      void shutdown();
    });
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
