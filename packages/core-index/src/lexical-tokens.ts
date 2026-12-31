import type { SymbolNode } from "@typibook/contracts";

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

/**
 * Extracts deterministic lexical tokens combining CJK unigrams, contiguous CJK bigrams,
 * and lowercased Latin/numeric words. Zero external dependencies or embedding models.
 */
export function extractSearchTokens(text: string): string[] {
  const tokens: string[] = [];
  if (!text) return tokens;

  const lower = text.toLowerCase();

  // Latin / numeric words
  const latinMatches = lower.match(/[a-z0-9_]+/g);
  if (latinMatches) {
    for (const word of latinMatches) {
      tokens.push(word);
    }
  }

  // CJK unigrams and contiguous CJK bigrams
  let prevCjk: string | null = null;
  for (const ch of lower) {
    if (CJK_CHAR_RE.test(ch)) {
      tokens.push(ch);
      if (prevCjk !== null) {
        tokens.push(prevCjk + ch);
      }
      prevCjk = ch;
    } else {
      prevCjk = null;
    }
  }

  return tokens;
}

/**
 * Expands a lexical query with active symbol aliases (`fromTick <= maxTick`).
 * Enforces strict epistemic & temporal boundaries:
 * - Aliases with `fromTick > maxTick` are never matched or expanded.
 * - Querying an alias of a `confidential` / `top_secret` symbol never expands into its
 *   `canonicalName`, preventing alias searches from leaking secret identities.
 */
export function expandQueryWithActiveAliases(
  query: string,
  symbols: SymbolNode[],
  maxTick: number,
): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const tokenSet = new Set<string>(extractSearchTokens(trimmed));
  const lowerQuery = trimmed.toLowerCase();

  for (const sym of symbols) {
    const activeAliases = sym.aliases.filter(
      (a) => a.fromTick <= maxTick && a.alias.trim().length > 0,
    );
    const canonicalLower = sym.canonicalName.trim().toLowerCase();
    const matchedCanonical =
      canonicalLower.length > 0 && lowerQuery.includes(canonicalLower);
    const matchedActiveAlias = activeAliases.some((a) =>
      lowerQuery.includes(a.alias.trim().toLowerCase()),
    );

    if (!matchedCanonical && !matchedActiveAlias) {
      continue;
    }

    for (const al of activeAliases) {
      for (const tok of extractSearchTokens(al.alias)) {
        tokenSet.add(tok);
      }
    }

    if (sym.secretTier === "open" || matchedCanonical) {
      for (const tok of extractSearchTokens(sym.canonicalName)) {
        tokenSet.add(tok);
      }
    }
  }

  return Array.from(tokenSet).filter((t) => t.length > 0);
}
