use ale_core::{agent_may_change_policy, resolve_workspace_path, verify_approved_action};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

struct RuntimeChild(Mutex<Option<Child>>);

#[tauri::command]
fn runtime_url() -> String {
    "http://127.0.0.1:47321".into()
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
        .manage(RuntimeChild(Mutex::new(None)))
        .setup(|app| {
            start_runtime(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_url,
            verify_approval,
            sandbox_path,
            policy_actor_allowed,
            open_approved_app,
            list_approved_windows
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(state) = window.app_handle().try_state::<RuntimeChild>() {
                    if let Ok(mut child) = state.0.lock() {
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
    let script = runtime_script(app)?;
    let data_dir = app.path().app_data_dir()?.join("data");
    std::fs::create_dir_all(&data_dir)?;
    let node = bundled_node(app).unwrap_or_else(|| std::env::var("ALE_NODE").unwrap_or_else(|_| "node".into()));
    let child = Command::new(node)
        .arg(&script)
        .env("ALE_DATA_DIR", &data_dir)
        .env("ALE_HOST", "127.0.0.1")
        .env("ALE_PORT", "47321")
        .current_dir(script.parent().unwrap_or(script.as_path()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    if let Some(state) = app.try_state::<RuntimeChild>() {
        *state.0.lock().expect("runtime lock") = Some(child);
    }
    for _ in 0..40 {
        if port_open() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Ok(())
}

fn runtime_script(app: &tauri::AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if let Ok(resource) = app.path().resolve("runtime/index.js", tauri::path::BaseDirectory::Resource) {
        if resource.exists() {
            return Ok(resource);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist-server/index.js");
    if dev.exists() {
        return Ok(dev);
    }
    Err("ALE AI runtime script is missing. Build the desktop package first.".into())
}

fn bundled_node(app: &tauri::AppHandle) -> Option<String> {
    let name = if cfg!(windows) { "runtime/node.exe" } else { "runtime/node" };
    let path = app.path().resolve(name, tauri::path::BaseDirectory::Resource).ok()?;
    if path.exists() {
        Some(path.to_string_lossy().into_owned())
    } else {
        None
    }
}

fn port_open() -> bool {
    TcpStream::connect_timeout(
        &"127.0.0.1:47321".parse().expect("loopback"),
        Duration::from_millis(200),
    )
    .is_ok()
}
