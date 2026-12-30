import type {
  PrivacyPolicy,
  ProjectedSpanView,
  PseudonymEntry,
  PseudonymVaultPort,
  Span,
  WorkspaceStoragePort,
} from "@typibook/contracts";

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pure-TS in-memory PseudonymVaultPort supporting longest-first deterministic masking,
 * exact reverse unmasking, and optional hydration/persistence via WorkspaceStoragePort.
 */
export class InMemoryPseudonymVault implements PseudonymVaultPort {
  private readonly entries = new Map<string, PseudonymEntry>();
  private readonly storage?: WorkspaceStoragePort;

  constructor(initialEntries: PseudonymEntry[] = [], storage?: WorkspaceStoragePort) {
    this.storage = storage;
    for (const entry of initialEntries) {
      if (entry.realName.length > 0 && entry.alias.length > 0) {
        this.entries.set(entry.realName, { ...entry });
      }
    }
  }

  static async fromStorage(storage: WorkspaceStoragePort): Promise<InMemoryPseudonymVault> {
    const entries = await storage.readVaultEntries();
    return new InMemoryPseudonymVault(entries, storage);
  }

  async hydrateFromStorage(storage: WorkspaceStoragePort): Promise<void> {
    const loaded = await storage.readVaultEntries();
    this.entries.clear();
    for (const entry of loaded) {
      if (entry.realName.length > 0 && entry.alias.length > 0) {
        this.entries.set(entry.realName, { ...entry });
      }
    }
  }

  async persistToStorage(storage?: WorkspaceStoragePort): Promise<void> {
    const target = storage ?? this.storage;
    if (!target) return;
    await target.writeVaultEntries(await this.listMappings());
  }

  async listMappings(): Promise<PseudonymEntry[]> {
    return Array.from(this.entries.values())
      .map((e) => ({ ...e }))
      .sort((a, b) => a.realName.localeCompare(b.realName));
  }

  async upsertMapping(entry: PseudonymEntry): Promise<void> {
    if (!entry.realName || !entry.alias) return;
    this.entries.set(entry.realName, { ...entry });
    if (this.storage) {
      await this.persistToStorage(this.storage);
    }
  }

  async removeMapping(realName: string): Promise<void> {
    this.entries.delete(realName);
    if (this.storage) {
      await this.persistToStorage(this.storage);
    }
  }

  /**
   * Single-pass longest-first substitution so longer real names always match before
   * shorter substrings and already-substituted aliases are never re-matched.
   */
  async maskText(text: string): Promise<{ masked: string; appliedCount: number }> {
    if (!text || this.entries.size === 0) {
      return { masked: text, appliedCount: 0 };
    }

    const sorted = Array.from(this.entries.values())
      .filter((e) => e.realName.length > 0 && e.alias.length > 0)
      .sort(
        (a, b) =>
          b.realName.length - a.realName.length || a.realName.localeCompare(b.realName),
      );

    if (sorted.length === 0) {
      return { masked: text, appliedCount: 0 };
    }

    const lookup = new Map<string, string>();
    for (const e of sorted) {
      lookup.set(e.realName, e.alias);
    }

    const regex = new RegExp(sorted.map((e) => escapeRegExp(e.realName)).join("|"), "g");
    let appliedCount = 0;
    const masked = text.replace(regex, (match) => {
      appliedCount += 1;
      return lookup.get(match) ?? match;
    });

    return { masked, appliedCount };
  }

  /**
   * Single-pass longest-first reverse substitution restoring aliases to original real names.
   */
  async unmaskText(masked: string): Promise<string> {
    if (!masked || this.entries.size === 0) {
      return masked;
    }

    const sorted = Array.from(this.entries.values())
      .filter((e) => e.realName.length > 0 && e.alias.length > 0)
      .sort((a, b) => b.alias.length - a.alias.length || a.alias.localeCompare(b.alias));

    if (sorted.length === 0) {
      return masked;
    }

    const reverseLookup = new Map<string, string>();
    for (const e of sorted) {
      if (!reverseLookup.has(e.alias)) {
        reverseLookup.set(e.alias, e.realName);
      }
    }

    const regex = new RegExp(sorted.map((e) => escapeRegExp(e.alias)).join("|"), "g");
    return masked.replace(regex, (match) => reverseLookup.get(match) ?? match);
  }
}

export function formatPrivateFoldPlaceholder(spanId: string, charLength: number): string {
  return `[Span ${spanId}: 作者私密段已折叠，约 ${charLength} 字]`;
}

/**
 * Projects a Span through the EgressGate privacy policy.
 * Guarantees 0-byte raw text leakage for private spans or `private_none` policy.
 */
export async function projectSpanForEgress(
  span: Span,
  privacyPolicy: PrivacyPolicy,
  vault?: PseudonymVaultPort,
): Promise<{ view: ProjectedSpanView; redacted: boolean; pseudonymCount: number }> {
  if (span.isPrivate || privacyPolicy === "private_none") {
    return {
      view: {
        spanId: span.spanId,
        index: span.index,
        text: formatPrivateFoldPlaceholder(span.spanId, span.text.length),
        isPrivateFolded: true,
        lockedByHuman: span.lockedByHuman,
        keepSpans: [],
      },
      redacted: true,
      pseudonymCount: 0,
    };
  }

  if (privacyPolicy === "pseudonymize" && vault) {
    const { masked, appliedCount } = await vault.maskText(span.text);
    let totalCount = appliedCount;
    const maskedKeepSpans: string[] = [];

    for (const phrase of span.keepSpans) {
      const res = await vault.maskText(phrase);
      maskedKeepSpans.push(res.masked);
      totalCount += res.appliedCount;
    }

    return {
      view: {
        spanId: span.spanId,
        index: span.index,
        text: masked,
        isPrivateFolded: false,
        lockedByHuman: span.lockedByHuman,
        keepSpans: maskedKeepSpans,
      },
      redacted: false,
      pseudonymCount: totalCount,
    };
  }

  return {
    view: {
      spanId: span.spanId,
      index: span.index,
      text: span.text,
      isPrivateFolded: false,
      lockedByHuman: span.lockedByHuman,
      keepSpans: [...span.keepSpans],
    },
    redacted: false,
    pseudonymCount: 0,
  };
}

/**
 * Projects arbitrary text (e.g. summaries, quotes, notes) through the EgressGate policy.
 */
export async function projectTextForEgress(
  text: string,
  privacyPolicy: PrivacyPolicy,
  vault?: PseudonymVaultPort,
  redactionLabel = "私密内容",
): Promise<{ text: string; redacted: boolean; pseudonymCount: number }> {
  if (!text) {
    return { text: "", redacted: false, pseudonymCount: 0 };
  }

  if (privacyPolicy === "private_none") {
    return {
      text: `[${redactionLabel}已折叠，约 ${text.length} 字]`,
      redacted: true,
      pseudonymCount: 0,
    };
  }

  if (privacyPolicy === "pseudonymize" && vault) {
    const { masked, appliedCount } = await vault.maskText(text);
    return { text: masked, redacted: false, pseudonymCount: appliedCount };
  }

  return { text, redacted: false, pseudonymCount: 0 };
}
