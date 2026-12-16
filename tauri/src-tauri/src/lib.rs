// Desktop shell for VEXA Forge. It starts the bundled Node server (hidden, if it is not already running)
// and shows it in a native window. Closing the window does not stop a running job: the server keeps going
// and exits by itself when it is idle and no window is open.
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;
use tauri::Manager;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const PORT: u16 = 4777;

fn is_ours() -> bool {
    let addr = format!("127.0.0.1:{}", PORT).parse().unwrap();
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
    let req = format!("GET /api/ping HTTP/1.0\r\nHost: 127.0.0.1:{}\r\n\r\n", PORT);
    if s.write_all(req.as_bytes()).is_err() { return false; }
    let mut buf = String::new();
    let _ = s.read_to_string(&mut buf);
    buf.contains("local-ai-studio")
}

fn find_res(base: PathBuf) -> Option<PathBuf> {
    [base.join("resources"), base.clone()].into_iter().find(|p| p.join("node.exe").exists() && p.join("app").join("server.js").exists())
}

fn start_server(res: PathBuf) -> Result<(), String> {
    // a plain folder in the user's home (not AppData, which some Windows setups redirect), so the data is always found
    let data = std::env::var("USERPROFILE").map(|a| PathBuf::from(a).join(".vexa-forge")).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(res.join("node.exe"));
    cmd.arg(res.join("app").join("server.js")).arg("--no-window").env("STUDIO_DATA", data).current_dir(&res);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000 | 0x0000_0200); // no console window, own process group (survives this app closing)
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if !is_ours() {
                let base = app.path().resource_dir().map_err(|e| e.to_string())?;
                // when running from the build folder (not installed) the resources sit next to the project
                let res = find_res(base.clone()).or_else(|| find_res(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")));
                match res {
                    Some(r) => { let _ = start_server(r); }
                    None => eprintln!("Studio files not found under {:?}", base),
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running VEXA Forge");
}
