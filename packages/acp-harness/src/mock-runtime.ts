import type {
  AcpWireFrame,
  AgentRuntimePort,
  CompiledWorkspace,
  MediatedTaskRequest,
  MediatedTaskResult,
  ZoomPullLog,
} from "@typibook/contracts";

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function previewJson(value: unknown, maxLen = 200): string {
  try {
    const raw = typeof value === "string" ? value : JSON.stringify(value);
    return raw.length <= maxLen ? raw : `${raw.slice(0, maxLen)}…`;
  } catch {
    return "[unserializable]";
  }
}

function pickVerbatimQuote(text: string, maxLen = 60): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  const sentenceMatch = /^[^。！？.!?\n]+[。！？.!?]?/.exec(trimmed);
  const candidate = (sentenceMatch ? sentenceMatch[0] : trimmed).trim();
  if (candidate.length <= maxLen) {
    return candidate;
  }
  return candidate.slice(0, maxLen).trim();
}

function detectWriterMode(
  userPrompt: string,
  targetLockedByHuman: boolean,
): "replace" | "insert_after" {
  if (targetLockedByHuman) {
    return "insert_after";
  }
  if (/insert_after|续写|继续|append|continue/i.test(userPrompt)) {
    return "insert_after";
  }
  return "replace";
}

function buildMockLiteraryProse(
  workspace: CompiledWorkspace | null,
  targetText: string,
  keepSpans: string[],
  mode: "replace" | "insert_after",
  userPrompt: string,
  tracedSymbolName?: string,
): string {
  const useChinese =
    hasCjk(userPrompt) ||
    hasCjk(targetText) ||
    hasCjk(workspace?.styleSpec.stance ?? "") ||
    hasCjk(workspace?.previousTailText ?? "");

  const tabooSet = new Set(
    (workspace?.styleSpec.tabooPhrases ?? []).map((p) => p.trim()).filter(Boolean),
  );
  const povName = workspace?.epistemicBoundary.povName ?? tracedSymbolName;

  let prose: string;
  if (useChinese) {
    const subject = povName ? `${povName}` : "她";
    const baseSentence =
      mode === "insert_after"
        ? `${subject}在潮湿的廊檐下停住脚步，指尖摩挲着微凉的木栏，将方才未说出口的疑虑压回心底。远处的灯火在雨幕里微微摇曳，像一段尚未被拆封的旧信。`
        : `${subject}推开半掩的木门，细雨顺着檐角滑落，在青石阶上敲出克制而细密的回响。屋内的空气沉静如水，每一处微小的异动都在提醒着某种尚未揭晓的伏笔。`;
    const keptSuffix =
      keepSpans.length > 0
        ? `她低声重复着那句无法抹去的话——${keepSpans.join("，")}——随后抬眼望向暮色深处。`
        : "";
    prose = `${baseSentence}${keptSuffix}`;
  } else {
    const subject = povName ? povName : "She";
    const baseSentence =
      mode === "insert_after"
        ? `${subject} paused beneath the damp eaves, letting the cool grain of the timber steady her breath while the unspoken question settled between them. Beyond the courtyard, a single lantern trembled through the rain like an unsealed letter.`
        : `${subject} eased the narrow door open as thin rain tapped along the slate steps in a measured cadence. Inside, the room held its stillness with deliberate restraint, every quiet detail hinting at an unfinished thread.`;
    const keptSuffix =
      keepSpans.length > 0
        ? ` The exact phrase lingered without alteration: ${keepSpans.join(" — ")}.`
        : "";
    prose = `${baseSentence}${keptSuffix}`;
  }

  for (const taboo of tabooSet) {
    if (taboo.length > 0 && prose.includes(taboo)) {
      prose = prose.replaceAll(taboo, "");
    }
  }

  return prose.trim();
}

/**
 * Deterministic offline runtime adapter that exercises the exact same
 * `MediatedToolHandlers` pipeline as the live ACP runtime, producing grounded
 * literary prose, streaming thought chunks, and zoom-pull logs without external API calls.
 */
export class MockAgentRuntimeAdapter implements AgentRuntimePort {
  readonly runtimeId = "mock";

  async executeMediatedTask(
    request: MediatedTaskRequest,
  ): Promise<MediatedTaskResult> {
    const zoomPullLogs: ZoomPullLog[] = [];
    const acpFrames: AcpWireFrame[] = [];
    const emit = request.onEvent;

    const pushFrame = (
      direction: "out" | "in",
      method: string,
      summary: string,
      payload: unknown,
    ) => {
      acpFrames.push({
        direction,
        timestamp: Date.now(),
        method,
        summary,
        payload,
      });
    };

    emit?.({
      type: "status",
      message: `Executing offline mock ${request.taskKind} task...`,
      timestamp: Date.now(),
    });

    pushFrame("out", "mock/execute", `Start mock ${request.taskKind} run`, {
      runId: request.runId,
      taskKind: request.taskKind,
    });

    switch (request.taskKind) {
      case "writer":
        return this.executeWriterTask(request, zoomPullLogs, acpFrames, pushFrame);
      case "checkpoint_linter":
        return this.executeCheckpointTask(request, zoomPullLogs, acpFrames, pushFrame);
      case "blind_reader":
        return this.executeBlindReaderTask(request, zoomPullLogs, acpFrames, pushFrame);
    }
  }

  async dispose(): Promise<void> {
    // No background processes to dispose.
  }

  private async executeWriterTask(
    request: MediatedTaskRequest,
    zoomPullLogs: ZoomPullLog[],
    acpFrames: AcpWireFrame[],
    pushFrame: (
      direction: "out" | "in",
      method: string,
      summary: string,
      payload: unknown,
    ) => void,
  ): Promise<MediatedTaskResult> {
    const emit = request.onEvent;
    let submittedViaMcp = false;
    let workspace: CompiledWorkspace | null = null;

    emit?.({
      type: "thought",
      text: "Reviewing compiled literary brief, epistemic boundary, and macro narrative pacing...",
      timestamp: Date.now(),
    });

    if (request.handlers.getCompiledWorkspace) {
      emit?.({
        type: "mcp_call",
        tool: "get_compiled_workspace",
        status: "started",
        timestamp: Date.now(),
      });
      workspace = await request.handlers.getCompiledWorkspace();
      pushFrame(
        "in",
        "tools/call",
        "get_compiled_workspace completed",
        { targetDocId: workspace.targetDocId, spanCount: workspace.targetSpans.length },
      );
      emit?.({
        type: "mcp_call",
        tool: "get_compiled_workspace",
        status: "completed",
        preview: `Loaded ${workspace.targetSpans.length} spans for ${workspace.targetDocId}`,
        timestamp: Date.now(),
      });
    }

    let tracedSymbolName: string | undefined;
    if (request.maxPulls > 0 && request.handlers.traceSymbolArc) {
      const symbolTarget =
        workspace?.macroMap.trajectories[0]?.symbolId ??
        workspace?.macroMap.trajectories[0]?.name ??
        workspace?.epistemicBoundary.povSymbolId ??
        workspace?.epistemicBoundary.povName;

      if (symbolTarget) {
        emit?.({
          type: "thought",
          text: `Tracing symbol arc for '${symbolTarget}' to anchor continuity...`,
          timestamp: Date.now(),
        });
        emit?.({
          type: "mcp_call",
          tool: "trace_symbol_arc",
          status: "started",
          timestamp: Date.now(),
        });
        const traceResult = await request.handlers.traceSymbolArc(symbolTarget);
        tracedSymbolName =
          traceResult.folded?.effectiveName ?? traceResult.symbol?.canonicalName;
        const logEntry: ZoomPullLog = {
          tool: "trace_symbol_arc",
          args: { symbolIdOrName: symbolTarget },
          resultPreview: previewJson(traceResult, 200),
          timestamp: Date.now(),
        };
        zoomPullLogs.push(logEntry);
        pushFrame("in", "tools/call", `trace_symbol_arc(${symbolTarget})`, logEntry);
        emit?.({
          type: "mcp_call",
          tool: "trace_symbol_arc",
          status: "completed",
          preview: logEntry.resultPreview,
          timestamp: Date.now(),
        });
      }
    }

    const spans = workspace?.targetSpans ?? [];
    const targetSpan =
      spans.find((s) => request.userPrompt.includes(s.spanId)) ??
      spans.find((s) => !s.lockedByHuman && !s.isPrivateFolded) ??
      spans[0];
    const targetSpanId = targetSpan?.spanId ?? "span-0";
    const keepSpans = targetSpan?.keepSpans ?? [];
    const mode = detectWriterMode(
      request.userPrompt,
      targetSpan?.lockedByHuman ?? false,
    );

    const proseText = buildMockLiteraryProse(
      workspace,
      targetSpan?.text ?? "",
      keepSpans,
      mode,
      request.userPrompt,
      tracedSymbolName,
    );

    const macroAlignmentNote = workspace?.macroMap.currentPhaseAdvice
      ? `Aligned with macro guidance: ${workspace.macroMap.currentPhaseAdvice}`
      : "Maintains epistemic boundary and narrative cadence.";

    let proposalId: string | undefined;
    if (request.handlers.submitProseProposal) {
      emit?.({
        type: "mcp_call",
        tool: "submit_prose_proposal",
        status: "started",
        timestamp: Date.now(),
      });
      const submission = await request.handlers.submitProseProposal({
        targetSpanId,
        mode,
        proseText,
        macroAlignmentNote,
      });
      submittedViaMcp = submission.accepted;
      proposalId = submission.proposalId;
      pushFrame("in", "tools/call", "submit_prose_proposal completed", submission);
      emit?.({
        type: "mcp_call",
        tool: "submit_prose_proposal",
        status: submission.accepted ? "completed" : "failed",
        preview: previewJson(submission, 180),
        timestamp: Date.now(),
      });
    }

    const finalAssistantText = submittedViaMcp
      ? `Submitted literary prose proposal (${proposalId ?? targetSpanId}) via MCP.`
      : proseText;

    emit?.({
      type: "message_chunk",
      text: finalAssistantText,
      timestamp: Date.now(),
    });

    return {
      runId: request.runId,
      completed: true,
      submittedViaMcp,
      finalAssistantText,
      sandboxMode: "mock",
      zoomPullLogs,
      acpFrames,
      blockedNativeTools: [],
      tokenUsage: {
        promptTokens: workspace?.estimatedTokens ?? 420,
        completionTokens: Math.max(64, Math.ceil(proseText.length / 2)),
      },
    };
  }

  private async executeCheckpointTask(
    request: MediatedTaskRequest,
    zoomPullLogs: ZoomPullLog[],
    acpFrames: AcpWireFrame[],
    pushFrame: (
      direction: "out" | "in",
      method: string,
      summary: string,
      payload: unknown,
    ) => void,
  ): Promise<MediatedTaskResult> {
    const emit = request.onEvent;
    let submittedViaMcp = false;

    emit?.({
      type: "thought",
      text: "Fetching checkpoint spans and verifying verbatim continuity anchors...",
      timestamp: Date.now(),
    });

    const material = request.handlers.getCheckpointMaterial
      ? await (async () => {
          emit?.({
            type: "mcp_call",
            tool: "get_checkpoint_material",
            status: "started",
            timestamp: Date.now(),
          });
          const res = await request.handlers.getCheckpointMaterial!();
          pushFrame("in", "tools/call", "get_checkpoint_material completed", {
            docId: res.docId,
            spanCount: res.spans.length,
          });
          emit?.({
            type: "mcp_call",
            tool: "get_checkpoint_material",
            status: "completed",
            preview: `Loaded ${res.spans.length} spans for checkpoint`,
            timestamp: Date.now(),
          });
          return res;
        })()
      : null;

    const assertions: Array<{
      subjectIds: string[];
      predicate: string;
      value: unknown;
      timeExpr?: string;
      quote: string;
      confidence?: number;
    }> = [];
    const diagnostics: Array<{
      spanId: string;
      severity: "error" | "warning" | "hint";
      rubric: string;
      quote: string;
      message: string;
      suggestion?: string;
    }> = [];

    if (material && material.spans.length > 0) {
      for (const sym of material.knownSymbols) {
        const matchingSpan = material.spans.find((s) => s.text.includes(sym.name));
        if (matchingSpan) {
          const quote = pickVerbatimQuote(matchingSpan.text);
          if (quote.length > 0) {
            assertions.push({
              subjectIds: [sym.id],
              predicate: "scene_presence",
              value: `referenced_in_${material.docId}`,
              quote,
              confidence: 0.9,
            });
          }
        }
      }

      const firstNonEmpty = material.spans.find((s) => s.text.trim().length > 0);
      if (firstNonEmpty) {
        const quote = pickVerbatimQuote(firstNonEmpty.text);
        if (quote.length > 0) {
          diagnostics.push({
            spanId: firstNonEmpty.spanId,
            severity: "hint",
            rubric: "pacing_and_subtext",
            quote,
            message: hasCjk(firstNonEmpty.text)
              ? "此处节拍清晰，可进一步强化感官细节以承托人物潜台词。"
              : "The scene cadence is clear; consider sharpening one sensory detail to deepen subtext.",
            suggestion: hasCjk(firstNonEmpty.text)
              ? "保留核心动作，同时补充一处与环境呼应的触觉或听觉细节。"
              : "Preserve the core beat while anchoring it with a single concrete tactile or auditory cue.",
          });
        }
      }
    }

    let digest: { summary: string; keyBeats: string[] } | undefined;
    if (material && material.spans.length > 0) {
      const publicSpans = material.spans.filter(
        (s) => s.text.trim().length > 0 && !s.text.startsWith("[Span "),
      );
      const beats: string[] = [];
      for (const sp of publicSpans.slice(0, 3)) {
        const beat = pickVerbatimQuote(sp.text, 55);
        if (beat && !beats.includes(beat)) {
          beats.push(beat);
        }
      }
      if (beats.length > 0) {
        digest = {
          summary: beats.join(" "),
          keyBeats: beats,
        };
      }
    }

    let summaryText = "No checkpoint findings submitted.";
    if (request.handlers.submitCheckpointFindings) {
      emit?.({
        type: "mcp_call",
        tool: "submit_checkpoint_findings",
        status: "started",
        timestamp: Date.now(),
      });
      const result = await request.handlers.submitCheckpointFindings({
        assertions,
        diagnostics,
        ...(digest ? { digest } : {}),
      });
      submittedViaMcp = result.accepted;
      summaryText = `Submitted checkpoint findings (${result.acceptedFacts} facts, ${result.verifiedDiagnostics} verified diagnostics).`;
      pushFrame("in", "tools/call", "submit_checkpoint_findings completed", result);
      emit?.({
        type: "mcp_call",
        tool: "submit_checkpoint_findings",
        status: result.accepted ? "completed" : "failed",
        preview: previewJson(result, 180),
        timestamp: Date.now(),
      });
    }

    emit?.({
      type: "message_chunk",
      text: summaryText,
      timestamp: Date.now(),
    });

    return {
      runId: request.runId,
      completed: true,
      submittedViaMcp,
      finalAssistantText: summaryText,
      sandboxMode: "mock",
      zoomPullLogs,
      acpFrames,
      blockedNativeTools: [],
      tokenUsage: {
        promptTokens: 320,
        completionTokens: 96,
      },
    };
  }

  private async executeBlindReaderTask(
    request: MediatedTaskRequest,
    zoomPullLogs: ZoomPullLog[],
    acpFrames: AcpWireFrame[],
    pushFrame: (
      direction: "out" | "in",
      method: string,
      summary: string,
      payload: unknown,
    ) => void,
  ): Promise<MediatedTaskResult> {
    const emit = request.onEvent;
    let submittedViaMcp = false;

    emit?.({
      type: "thought",
      text: "Reading strictly redacted passages without canon access to test spoiler leakage...",
      timestamp: Date.now(),
    });

    const material = request.handlers.getBlindReadingPassages
      ? await (async () => {
          emit?.({
            type: "mcp_call",
            tool: "get_blind_reading_passages",
            status: "started",
            timestamp: Date.now(),
          });
          const res = await request.handlers.getBlindReadingPassages!();
          pushFrame("in", "tools/call", "get_blind_reading_passages completed", {
            passageCount: res.passages.length,
          });
          emit?.({
            type: "mcp_call",
            tool: "get_blind_reading_passages",
            status: "completed",
            preview: `Loaded ${res.passages.length} redacted passages`,
            timestamp: Date.now(),
          });
          return res;
        })()
      : null;

    const passages = material?.passages ?? [];
    const question = material?.question ?? request.userPrompt;
    const evidenceQuotes: string[] = [];

    for (const p of passages) {
      const quote = pickVerbatimQuote(p.text, 70);
      if (quote.length > 0) {
        evidenceQuotes.push(quote);
        if (evidenceQuotes.length >= 2) break;
      }
    }

    const useChinese = hasCjk(question) || passages.some((p) => hasCjk(p.text));
    const certainty: "certain" | "strong" | "slight" | "no_idea" =
      passages.length === 0 ? "no_idea" : "slight";

    const guess =
      passages.length === 0
        ? useChinese
          ? "仅凭当前文本无法做出判断。"
          : "Insufficient textual evidence to form a hypothesis."
        : useChinese
          ? "从目前可见的细节来看，文本仅释放出克制的隐晦暗示，尚未直接揭示真相。"
          : "From the visible passages alone, the prose offers restrained atmospheric clues without prematurely exposing the underlying secret.";

    let summaryText = guess;
    if (request.handlers.submitBlindReaderGuess) {
      emit?.({
        type: "mcp_call",
        tool: "submit_blind_reader_guess",
        status: "started",
        timestamp: Date.now(),
      });
      const result = await request.handlers.submitBlindReaderGuess({
        guess,
        certainty,
        evidenceQuotes,
      });
      submittedViaMcp = result.accepted;
      summaryText = `Submitted blind-reader guess (certainty: ${certainty}).`;
      pushFrame("in", "tools/call", "submit_blind_reader_guess completed", result);
      emit?.({
        type: "mcp_call",
        tool: "submit_blind_reader_guess",
        status: result.accepted ? "completed" : "failed",
        preview: previewJson(result, 180),
        timestamp: Date.now(),
      });
    }

    emit?.({
      type: "message_chunk",
      text: summaryText,
      timestamp: Date.now(),
    });

    return {
      runId: request.runId,
      completed: true,
      submittedViaMcp,
      finalAssistantText: summaryText,
      sandboxMode: "mock",
      zoomPullLogs,
      acpFrames,
      blockedNativeTools: [],
      tokenUsage: {
        promptTokens: 240,
        completionTokens: 72,
      },
    };
  }
}
