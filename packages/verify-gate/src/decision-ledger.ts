import type {
  DecisionRecord,
  Diagnostic,
  ParsedDocument,
} from "@typibook/contracts";
import { normalizeText } from "@typibook/core-text";

let decisionCounter = 0;

function nextDecisionId(): string {
  decisionCounter += 1;
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return `dec_${Date.now().toString(36)}_${decisionCounter.toString(36)}_${rand}`;
}

/**
 * Projects decision records (intentional ignores) and current document text
 * onto a diagnostic list:
 * - If a diagnostic's quote no longer exists in `doc`, marks it `status: "stale"`.
 * - Else if a matching `"intentional_ignore"` decision exists for `diag.stableKey`,
 *   marks it `status: "intentional_ignored"`.
 * - Otherwise marks it `status: "active"`.
 */
export function applyDecisionsAndStaleness(
  diagnostics: Diagnostic[],
  decisions: DecisionRecord[],
  doc: ParsedDocument,
): Diagnostic[] {
  const ignoredKeys = new Set<string>();
  for (let i = 0; i < decisions.length; i++) {
    const decision = decisions[i];
    if (decision.kind === "intentional_ignore") {
      ignoredKeys.add(decision.targetKey);
    }
  }

  const normSpanTexts = doc.spans.map((span) => normalizeText(span.text));
  const normBody = normalizeText(doc.bodyText);

  return diagnostics.map((diag) => {
    const normQuote = normalizeText(diag.quote);
    const quoteExists =
      normQuote.length > 0 &&
      (normSpanTexts.some((spanNorm) => spanNorm.includes(normQuote)) ||
        normBody.includes(normQuote));

    if (!quoteExists) {
      return {
        ...diag,
        status: "stale",
      };
    }

    if (ignoredKeys.has(diag.stableKey)) {
      return {
        ...diag,
        status: "intentional_ignored",
      };
    }

    return {
      ...diag,
      status: "active",
    };
  });
}

export function createIntentionalIgnoreDecision(
  workspaceId: string,
  diag: Diagnostic,
  rationale: string,
): DecisionRecord {
  return {
    id: nextDecisionId(),
    workspaceId,
    kind: "intentional_ignore",
    targetKey: diag.stableKey,
    ruleVersion: `${diag.layer}:${diag.rubric}:v1`,
    rationale,
    createdAt: new Date().toISOString(),
  };
}
