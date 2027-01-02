export interface DesktopBootstrapInfo {
  engineUrl: string;
  authToken: string;
  platform: string;
}

export interface SaveTextFileResult {
  saved: boolean;
  path?: string;
}

export interface RemoteConnectionConfig {
  enabled: boolean;
  baseUrl: string;
  authToken: string;
}

interface TauriGlobal {
  core?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

interface InjectedDesktopBridge {
  getBootstrap?: () => Promise<DesktopBootstrapInfo>;
  pickDirectory?: (title?: string) => Promise<string | null>;
  saveTextFile?: (
    defaultFilename: string,
    content: string,
  ) => Promise<SaveTextFileResult>;
}

const REMOTE_STORAGE_KEY = "typibook.studio.remote";

function getTauriInvoke():
  | (<T>(cmd: string, args?: Record<string, unknown>) => Promise<T>)
  | null {
  if (typeof window === "undefined") return null;
  const tauri = (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;
  return typeof tauri?.core?.invoke === "function" ? tauri.core.invoke : null;
}

function getInjectedBridge(): InjectedDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const injected = (window as unknown as { __TYPIBOOK_DESKTOP__?: InjectedDesktopBridge })
    .__TYPIBOOK_DESKTOP__;
  return injected ?? null;
}

export function isDesktopApp(): boolean {
  return getTauriInvoke() !== null || getInjectedBridge() !== null;
}

export async function getDesktopBootstrap(): Promise<DesktopBootstrapInfo | null> {
  const injected = getInjectedBridge();
  if (injected?.getBootstrap) {
    return injected.getBootstrap();
  }
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return invoke<DesktopBootstrapInfo>("typibook_get_bootstrap");
}

export async function pickNativeDirectory(title?: string): Promise<string | null> {
  const injected = getInjectedBridge();
  if (injected?.pickDirectory) {
    return injected.pickDirectory(title);
  }
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return invoke<string | null>("typibook_pick_directory", {
    title: title ?? null,
  });
}

export async function saveNativeTextFile(
  defaultFilename: string,
  content: string,
): Promise<SaveTextFileResult | null> {
  const injected = getInjectedBridge();
  if (injected?.saveTextFile) {
    return injected.saveTextFile(defaultFilename, content);
  }
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return invoke<SaveTextFileResult>("typibook_save_text_file", {
    defaultFilename,
    content,
  });
}

export function loadRemoteConnectionConfig(): RemoteConnectionConfig {
  if (typeof window === "undefined") {
    return { enabled: false, baseUrl: "", authToken: "" };
  }
  try {
    const raw = window.localStorage.getItem(REMOTE_STORAGE_KEY);
    if (!raw) return { enabled: false, baseUrl: "", authToken: "" };
    const parsed = JSON.parse(raw) as Partial<RemoteConnectionConfig>;
    return {
      enabled: Boolean(parsed.enabled && parsed.baseUrl?.trim()),
      baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl.trim() : "",
      authToken: typeof parsed.authToken === "string" ? parsed.authToken.trim() : "",
    };
  } catch {
    return { enabled: false, baseUrl: "", authToken: "" };
  }
}

export function saveRemoteConnectionConfig(cfg: RemoteConnectionConfig): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(REMOTE_STORAGE_KEY, JSON.stringify(cfg));
}
