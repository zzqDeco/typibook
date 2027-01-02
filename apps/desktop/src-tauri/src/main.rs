#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const READY_PREFIX: &str = "TYPIBOOK_SIDECAR_READY ";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopBootstrapInfo {
    engine_url: String,
    auth_token: String,
    platform: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveTextFileResult {
    saved: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SidecarReadyPayload {
    url: String,
}

#[derive(Clone, Debug)]
enum SidecarStatus {
    Pending,
    Ready(String),
    Failed(String),
}

struct SidecarProcess {
    child: Child,
    stdin: Option<ChildStdin>,
}

#[derive(Clone)]
struct SidecarManager {
    auth_token: String,
    status: Arc<(Mutex<SidecarStatus>, Condvar)>,
    process: Arc<Mutex<Option<SidecarProcess>>>,
}

impl SidecarManager {
    fn start() -> Self {
        let auth_token = generate_auth_token();
        let status = Arc::new((Mutex::new(SidecarStatus::Pending), Condvar::new()));
        let process = Arc::new(Mutex::new(None));

        let manager = Self {
            auth_token: auth_token.clone(),
            status: Arc::clone(&status),
            process: Arc::clone(&process),
        };

        let sidecar_path = match resolve_sidecar_path() {
            Ok(path) => path,
            Err(err) => {
                manager.set_status(SidecarStatus::Failed(err));
                return manager;
            }
        };

        let mut cmd = Command::new(&sidecar_path);
        cmd.args([
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            "0",
            "--desktop-sidecar",
        ])
        .env("TYPIBOOK_AUTH_TOKEN", &auth_token)
        .env("PATH", build_enriched_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                manager.set_status(SidecarStatus::Failed(format!(
                    "Failed to spawn typibook-engine sidecar at {}: {err}",
                    sidecar_path.display()
                )));
                return manager;
            }
        };

        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        if let Ok(mut guard) = process.lock() {
            *guard = Some(SidecarProcess { child, stdin });
        }

        let stderr_tail = Arc::new(Mutex::new(Vec::<String>::new()));

        if let Some(stderr_pipe) = stderr {
            let tail = Arc::clone(&stderr_tail);
            thread::spawn(move || {
                let reader = BufReader::new(stderr_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    eprintln!("[typibook-engine] {line}");
                    if let Ok(mut buf) = tail.lock() {
                        buf.push(line);
                        if buf.len() > 20 {
                            buf.remove(0);
                        }
                    }
                }
            });
        }

        if let Some(stdout_pipe) = stdout {
            let status_clone = Arc::clone(&status);
            let tail_clone = Arc::clone(&stderr_tail);
            thread::spawn(move || {
                let reader = BufReader::new(stdout_pipe);
                let mut became_ready = false;
                for line in reader.lines().map_while(Result::ok) {
                    if !became_ready {
                        if let Some(json_part) = line.strip_prefix(READY_PREFIX) {
                            match serde_json::from_str::<SidecarReadyPayload>(json_part.trim()) {
                                Ok(payload) if !payload.url.is_empty() => {
                                    became_ready = true;
                                    let (lock, cvar) = &*status_clone;
                                    if let Ok(mut st) = lock.lock() {
                                        *st = SidecarStatus::Ready(payload.url);
                                        cvar.notify_all();
                                    }
                                    continue;
                                }
                                Ok(_) => {}
                                Err(err) => {
                                    eprintln!(
                                        "[typibook-desktop] Malformed sidecar ready payload: {err}"
                                    );
                                }
                            }
                        }
                    }
                }

                if !became_ready {
                    let tail_msg = tail_clone
                        .lock()
                        .map(|lines| lines.join("\n"))
                        .unwrap_or_default();
                    let detail = if tail_msg.trim().is_empty() {
                        "Typibook engine sidecar exited before reporting readiness.".to_string()
                    } else {
                        format!(
                            "Typibook engine sidecar exited before reporting readiness:\n{tail_msg}"
                        )
                    };
                    let (lock, cvar) = &*status_clone;
                    if let Ok(mut st) = lock.lock() {
                        if matches!(*st, SidecarStatus::Pending) {
                            *st = SidecarStatus::Failed(detail);
                            cvar.notify_all();
                        }
                    }
                }
            });
        } else {
            manager.set_status(SidecarStatus::Failed(
                "Could not capture typibook-engine sidecar stdout.".to_string(),
            ));
        }

        manager
    }

    fn set_status(&self, next: SidecarStatus) {
        let (lock, cvar) = &*self.status;
        if let Ok(mut st) = lock.lock() {
            *st = next;
            cvar.notify_all();
        }
    }

    fn wait_for_bootstrap(&self, timeout: Duration) -> Result<DesktopBootstrapInfo, String> {
        let (lock, cvar) = &*self.status;
        let deadline = Instant::now() + timeout;
        let mut st = lock
            .lock()
            .map_err(|_| "Sidecar state mutex poisoned.".to_string())?;

        loop {
            match &*st {
                SidecarStatus::Ready(url) => {
                    return Ok(DesktopBootstrapInfo {
                        engine_url: url.clone(),
                        auth_token: self.auth_token.clone(),
                        platform: std::env::consts::OS.to_string(),
                    });
                }
                SidecarStatus::Failed(msg) => return Err(msg.clone()),
                SidecarStatus::Pending => {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(
                            "Timed out waiting for embedded Typibook engine to start.".to_string()
                        );
                    }
                    let (guard, wait_res) = cvar
                        .wait_timeout(st, deadline - now)
                        .map_err(|_| "Sidecar condition wait poisoned.".to_string())?;
                    st = guard;
                    if wait_res.timed_out() && matches!(*st, SidecarStatus::Pending) {
                        return Err(
                            "Timed out waiting for embedded Typibook engine to start.".to_string()
                        );
                    }
                }
            }
        }
    }

    fn shutdown(&self) {
        let taken = self.process.lock().ok().and_then(|mut guard| guard.take());
        if let Some(mut proc_handle) = taken {
            // Closing stdin triggers graceful EOF shutdown inside typibook-engine --desktop-sidecar.
            drop(proc_handle.stdin.take());

            let deadline = Instant::now() + Duration::from_millis(1500);
            while Instant::now() < deadline {
                match proc_handle.child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => thread::sleep(Duration::from_millis(35)),
                    Err(_) => break,
                }
            }

            let _ = proc_handle.child.kill();
            let _ = proc_handle.child.wait();
        }
    }
}

fn generate_auth_token() -> String {
    let mut bytes = [0u8; 32];
    let mut filled = false;

    #[cfg(unix)]
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        if file.read_exact(&mut bytes).is_ok() {
            filled = true;
        }
    }

    if !filled {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let mut seed =
            (nanos as u64) ^ ((std::process::id() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
        if seed == 0 {
            seed = 0xD1B5_4A32_D192_ED03;
        }
        for chunk in bytes.chunks_mut(8) {
            seed ^= seed >> 12;
            seed ^= seed << 25;
            seed ^= seed >> 27;
            let val = seed.wrapping_mul(0x2545_F491_4F6C_DD1D);
            chunk.copy_from_slice(&val.to_le_bytes());
        }
    }

    let mut out = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn build_enriched_path() -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let mut seen = HashSet::<String>::new();
    let mut segments = Vec::<String>::new();

    let mut push_path_list = |raw: &str| {
        for part in raw.split(sep) {
            let trimmed = part.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                segments.push(trimmed.to_string());
            }
        }
    };

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = Command::new("/bin/zsh")
            .args(["-lc", "printf '%s' \"$PATH\""])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        {
            if output.status.success() {
                if let Ok(shell_path) = String::from_utf8(output.stdout) {
                    push_path_list(&shell_path);
                }
            }
        }
    }

    if let Ok(current) = std::env::var("PATH") {
        push_path_list(&current);
    }

    if let Ok(home) = std::env::var("HOME") {
        for rel in [".local/bin", ".bun/bin", ".cargo/bin"] {
            let p = PathBuf::from(&home).join(rel);
            let s = p.to_string_lossy().to_string();
            if seen.insert(s.clone()) {
                segments.push(s);
            }
        }
    }

    #[cfg(unix)]
    {
        for fallback in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
        ] {
            if seen.insert(fallback.to_string()) {
                segments.push(fallback.to_string());
            }
        }
    }

    segments.join(sep)
}

fn resolve_sidecar_path() -> Result<PathBuf, String> {
    let exe_suffix = if cfg!(windows) { ".exe" } else { "" };
    let target_triple = option_env!("TYPIBOOK_TARGET_TRIPLE");
    let mut candidates = Vec::<PathBuf>::new();

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            // Production macOS/Linux/Windows bundle location: Contents/MacOS/typibook-engine
            candidates.push(exe_dir.join(format!("typibook-engine{exe_suffix}")));
            if let Some(triple) = target_triple {
                candidates.push(exe_dir.join(format!("typibook-engine-{triple}{exe_suffix}")));
            }
        }
    }

    let manifest_binaries = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
    if let Some(triple) = target_triple {
        candidates.push(manifest_binaries.join(format!("typibook-engine-{triple}{exe_suffix}")));
    }
    candidates.push(manifest_binaries.join(format!("typibook-engine{exe_suffix}")));

    for path in &candidates {
        if path.is_file() {
            return Ok(path.clone());
        }
    }

    // Development fallback: pick any compiled typibook-engine-* binary in binaries/
    if let Ok(entries) = fs::read_dir(&manifest_binaries) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("typibook-engine") {
                        return Ok(p);
                    }
                }
            }
        }
    }

    let searched = candidates
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    Err(format!(
        "Embedded typibook-engine sidecar binary not found. Searched: {searched}"
    ))
}

#[tauri::command]
async fn typibook_get_bootstrap(
    sidecar: tauri::State<'_, SidecarManager>,
) -> Result<DesktopBootstrapInfo, String> {
    let manager = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.wait_for_bootstrap(Duration::from_secs(20))
    })
    .await
    .map_err(|err| format!("Failed joining bootstrap wait task: {err}"))?
}

#[tauri::command]
async fn typibook_pick_directory(title: Option<String>) -> Result<Option<String>, String> {
    let mut dialog = rfd::AsyncFileDialog::new();
    if let Some(t) = title {
        let trimmed = t.trim();
        if !trimmed.is_empty() {
            dialog = dialog.set_title(trimmed);
        }
    }
    Ok(dialog
        .pick_folder()
        .await
        .map(|handle| handle.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn typibook_save_text_file(
    default_filename: String,
    content: String,
) -> Result<SaveTextFileResult, String> {
    let file_name = if default_filename.trim().is_empty() {
        "manuscript.md"
    } else {
        default_filename.trim()
    };

    let selected = rfd::AsyncFileDialog::new()
        .set_file_name(file_name)
        .add_filter("Markdown", &["md", "markdown"])
        .save_file()
        .await;

    match selected {
        Some(handle) => {
            let path = handle.path().to_path_buf();
            fs::write(&path, content.as_bytes())
                .map_err(|err| format!("Failed writing file {}: {err}", path.display()))?;
            Ok(SaveTextFileResult {
                saved: true,
                path: Some(path.to_string_lossy().to_string()),
            })
        }
        None => Ok(SaveTextFileResult {
            saved: false,
            path: None,
        }),
    }
}

fn main() {
    if std::env::args()
        .skip(1)
        .any(|arg| arg == "--version" || arg == "-V")
    {
        println!("typibook-desktop {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    let sidecar = SidecarManager::start();
    let sidecar_for_exit = sidecar.clone();

    let app = tauri::Builder::default()
        .manage(sidecar)
        .invoke_handler(tauri::generate_handler![
            typibook_get_bootstrap,
            typibook_pick_directory,
            typibook_save_text_file
        ])
        .build(tauri::generate_context!())
        .expect("error while building Typibook desktop application");

    app.run(move |_app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            sidecar_for_exit.shutdown();
        }
    });
}
