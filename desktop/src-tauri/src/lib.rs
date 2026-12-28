use ale_core::{agent_may_change_policy, resolve_workspace_path, verify_approved_action};
use serde::Serialize;
use std::fs::OpenOptions;
use std::io::{Read, Seek, SeekFrom};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Manager;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const RUNTIME_URL: &str = "http://127.0.0.1:47321";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const READY_TIMEOUT: Duration = Duration::from_secs(15);

struct RuntimeState {
    child: Mutex<Option<Child>>,
    last_error: Mutex<String>,
    log_path: Mutex<PathBuf>,
}

#[derive(Serialize)]
struct RuntimeStatus {
    ready: bool,
    url: String,
    detail: String,
    log_path: String,
}

#[tauri::command]
fn runtime_url() -> String {
    RUNTIME_URL.into()
}

#[tauri::command]
fn runtime_status(app: tauri::AppHandle) -> RuntimeStatus {
    let ready = port_open();
    let (detail, log_path) = match app.try_state::<RuntimeState>() {
        Some(state) => {
            let error = state.last_error.lock().map(|value| value.clone()).unwrap_or_default();
            let path = state.log_path.lock().map(|value| value.clone()).unwrap_or_default();
            let log_tail = read_log_tail(&path);
            let detail = if ready {
                "The local runtime is ready.".into()
            } else if !error.is_empty() && !log_tail.is_empty() {
                format!("{error}\n{log_tail}")
            } else if !error.is_empty() {
                error
            } else if !log_tail.is_empty() {
                log_tail
            } else {
                "The local runtime is not responding on 127.0.0.1:47321.".into()
            };
            (detail, path.to_string_lossy().into_owned())
        }
        None => (
            if ready {
                "The local runtime is ready.".into()
            } else {
                "The local runtime is not responding on 127.0.0.1:47321.".into()
            },
            String::new(),
        ),
    };
    RuntimeStatus {
        ready,
        url: RUNTIME_URL.into(),
        detail,
        log_path,
    }
}

#[tauri::command]
fn verify_approval(db_path: String, request_id: String) -> Result<String, String> {
    let approved = verify_approved_action(PathBuf::from(db_path).as_path(), &request_id).map_err(|err| err.to_string())?;
    Ok(approved.action_hash)
}

#[tauri::command]
fn sandbox_path(root: String, relative: String) -> Result<String, String> {
    resolve_workspace_path(PathBuf::from(root).as_path(), &relative)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn policy_actor_allowed(actor: String) -> bool {
    agent_may_change_policy(&actor)
}

#[tauri::command]
fn open_approved_app(db_path: String, request_id: String) -> Result<String, String> {
    let approved = verify_approved_action(PathBuf::from(&db_path).as_path(), &request_id).map_err(|err| err.to_string())?;
    if approved.action_type != "open_app" {
        return Err("That approval is not an application launch.".into());
    }
    if !cfg!(windows) {
        return Err("Opening desktop applications is available in the Windows app. Nothing was launched.".into());
    }
    let name = approved.target.trim();
    if name.is_empty() || !name.chars().all(|ch| ch.is_ascii_alphanumeric() || " ._-".contains(ch)) {
        return Err("Application names may only contain letters, numbers, spaces, dots, underscores, and hyphens.".into());
    }
    Command::new("cmd")
        .args(["/C", "start", "", name])
        .spawn()
        .map_err(|err| err.to_string())?;
    Ok(format!("Started {name}."))
}

#[tauri::command]
fn list_approved_windows(db_path: String, request_id: String) -> Result<String, String> {
    let approved = verify_approved_action(PathBuf::from(&db_path).as_path(), &request_id).map_err(|err| err.to_string())?;
    if approved.action_type != "list_windows" {
        return Err("That approval is not a window listing.".into());
    }
    if !cfg!(windows) {
        return Err("Listing windows is available in the Windows app.".into());
    }
    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-Command",
            "Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -ExpandProperty MainWindowTitle",
        ])
        .output()
        .map_err(|err| err.to_string())?;
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub fn run() {
    tauri::Builder::default()
        .manage(RuntimeState {
            child: Mutex::new(None),
            last_error: Mutex::new(String::new()),
            log_path: Mutex::new(PathBuf::new()),
        })
        .setup(|app| {
            if let Err(err) = start_runtime(app.handle()) {
                set_runtime_error(app.handle(), err.to_string());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_url,
            runtime_status,
            verify_approval,
            sandbox_path,
            policy_actor_allowed,
            open_approved_app,
            list_approved_windows
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(state) = window.app_handle().try_state::<RuntimeState>() {
                    if let Ok(mut child) = state.child.lock() {
                        if let Some(process) = child.as_mut() {
                            let _ = process.kill();
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("ALE AI failed to start");
}

fn start_runtime(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if port_open() {
        return Ok(());
    }
    let script = strip_verbatim(runtime_script(app)?);
    let data_dir = strip_verbatim(app.path().app_data_dir()?.join("data"));
    std::fs::create_dir_all(&data_dir)?;
    let log_path = data_dir.join("runtime.log");
    if let Some(state) = app.try_state::<RuntimeState>() {
        *state.log_path.lock().expect("runtime log lock") = log_path.clone();
    }
    let log_file = OpenOptions::new().create(true).append(true).open(&log_path)?;
    let log_err = log_file.try_clone()?;
    let node = strip_verbatim_str(
        bundled_node(app).unwrap_or_else(|| std::env::var("ALE_NODE").unwrap_or_else(|_| "node".into())),
    );
    let mut command = Command::new(&node);
    command
        .arg(&script)
        .env("ALE_DATA_DIR", &data_dir)
        .env("ALE_HOST", "127.0.0.1")
        .env("ALE_PORT", "47321")
        .current_dir(script.parent().unwrap_or(script.as_path()))
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let mut child = command.spawn().map_err(|err| {
        format!(
            "ALE AI could not start the local runtime with {node}: {err}. See {}.",
            log_path.display()
        )
    })?;

    let deadline = Instant::now() + READY_TIMEOUT;
    while Instant::now() < deadline {
        if port_open() {
            if let Some(state) = app.try_state::<RuntimeState>() {
                *state.child.lock().expect("runtime lock") = Some(child);
            }
            return Ok(());
        }
        if let Some(status) = child.try_wait()? {
            let detail = read_log_tail(&log_path);
            let message = if detail.is_empty() {
                format!("The local runtime exited before it became ready ({status}). See {}.", log_path.display())
            } else {
                format!("The local runtime exited before it became ready ({status}). {detail}")
            };
            return Err(message.into());
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    if let Some(state) = app.try_state::<RuntimeState>() {
        *state.child.lock().expect("runtime lock") = Some(child);
    }
    let detail = read_log_tail(&log_path);
    if detail.is_empty() {
        Err(format!(
            "The local runtime did not become ready within 15 seconds. See {}.",
            log_path.display()
        )
        .into())
    } else {
        Err(format!(
            "The local runtime did not become ready within 15 seconds. {detail}"
        )
        .into())
    }
}

fn runtime_script(app: &tauri::AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    for name in ["runtime/index.mjs", "runtime/index.js"] {
        if let Ok(resource) = app.path().resolve(name, tauri::path::BaseDirectory::Resource) {
            let resource = strip_verbatim(resource);
            if resource.exists() {
                return Ok(resource);
            }
        }
    }
    let dev_mjs = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist-server/index.mjs");
    if dev_mjs.exists() {
        return Ok(dev_mjs);
    }
    let dev_js = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist-server/index.js");
    if dev_js.exists() {
        return Ok(dev_js);
    }
    Err("ALE AI runtime script is missing. Build the desktop package first.".into())
}

fn bundled_node(app: &tauri::AppHandle) -> Option<String> {
    let name = if cfg!(windows) { "runtime/node.exe" } else { "runtime/node" };
    let path = strip_verbatim(app.path().resolve(name, tauri::path::BaseDirectory::Resource).ok()?);
    if path.exists() {
        Some(path.to_string_lossy().into_owned())
    } else {
        None
    }
}

fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(stripped) = text.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path
    }
}

fn strip_verbatim_str(value: String) -> String {
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_string()
}

fn set_runtime_error(app: &tauri::AppHandle, message: String) {
    if let Some(state) = app.try_state::<RuntimeState>() {
        *state.last_error.lock().expect("runtime error lock") = message;
    }
}

fn read_log_tail(path: &Path) -> String {
    let Ok(mut file) = std::fs::File::open(path) else {
        return String::new();
    };
    let len = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    let start = len.saturating_sub(4000);
    let _ = file.seek(SeekFrom::Start(start));
    let mut buf = String::new();
    let _ = file.read_to_string(&mut buf);
    buf.trim().to_string()
}

fn port_open() -> bool {
    TcpStream::connect_timeout(
        &"127.0.0.1:47321".parse().expect("loopback"),
        Duration::from_millis(200),
    )
    .is_ok()
}
