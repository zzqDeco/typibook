import type { Diagnostic, ParsedDocument } from "@typibook/contracts";
import { computeContentHash, normalizeText } from "@typibook/core-text";

export const MIN_VERIFIED_QUOTE_NORM_LENGTH = 4;

/**
 * Computes the deterministic stable key used across verification, deduplication,
 * and decision-ledger matching.
 */
export function computeDiagnosticStableKey(
  docId: string,
  layer: Diagnostic["layer"],
  rubric: string,
  quote: string,
): string {
  return `${docId}::${layer}::${rubric}::${computeContentHash(normalizeText(quote))}`;
}

export type RawDiagnosticInput = Omit<Diagnostic, "quoteVerified" | "stableKey">;

export interface QuoteVerificationResult {
  verified: Diagnostic[];
  discardedHallucinations: number;
}

/**
 * Verifies every diagnostic quote against the target span (or ±1 adjacent span).
 * Enforces `normalizeText(quote).length >= 4` and exact normalized substring hit.
 * Hallucinated, mismatched, or too-short quotes are dropped and counted.
 */
export function verifyAndFilterDiagnostics(
  rawDiagnostics: RawDiagnosticInput[],
  doc: ParsedDocument,
): QuoteVerificationResult {
  const spanIndexById = new Map<string, number>();
  const normSpanTexts: string[] = new Array(doc.spans.length);

  for (let i = 0; i < doc.spans.length; i++) {
    spanIndexById.set(doc.spans[i].spanId, i);
    normSpanTexts[i] = normalizeText(doc.spans[i].text);
  }

  const verified: Diagnostic[] = [];
  let discardedHallucinations = 0;

  for (let i = 0; i < rawDiagnostics.length; i++) {
    const raw = rawDiagnostics[i];
    const normQuote = normalizeText(raw.quote ?? "");

    if (normQuote.length < MIN_VERIFIED_QUOTE_NORM_LENGTH) {
      discardedHallucinations++;
      continue;
    }

    const targetIdx = spanIndexById.get(raw.spanId);
    if (targetIdx === undefined) {
      discardedHallucinations++;
      continue;
    }

    // Check target span first, then ±1 adjacent neighbors
    const candidateIndices: number[] = [targetIdx];
    if (targetIdx - 1 >= 0) candidateIndices.push(targetIdx - 1);
    if (targetIdx + 1 < doc.spans.length) candidateIndices.push(targetIdx + 1);

    let matchedSpanId: string | null = null;
    for (let c = 0; c < candidateIndices.length; c++) {
      const idx = candidateIndices[c];
      if (normSpanTexts[idx].includes(normQuote)) {
        matchedSpanId = doc.spans[idx].spanId;
        break;
      }
    }

    if (matchedSpanId === null) {
      discardedHallucinations++;
      continue;
    }

    const stableKey = computeDiagnosticStableKey(
      doc.meta.docId,
      raw.layer,
      raw.rubric,
      raw.quote,
    );

    verified.push({
      ...raw,
      docId: doc.meta.docId,
      spanId: matchedSpanId,
      quoteVerified: true,
      stableKey,
    });
  }

  return {
    verified,
    discardedHallucinations,
  };
}
