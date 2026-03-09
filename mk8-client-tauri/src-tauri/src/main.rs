#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fs, io::Write, path::PathBuf, sync::{Arc, Mutex}, time::Duration};

// ── Settings INI helpers ──────────────────────────────────
fn settings_ini_path() -> PathBuf {
    let appdata = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    appdata.join("mk8-client").join("settings.ini")
}

fn read_setting(key: &str) -> Option<String> {
    let path = settings_ini_path();
    let text = fs::read_to_string(&path).ok()?;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') || line.is_empty() { continue; }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim() == key {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn write_setting(key: &str, value: &str) {
    let path = settings_ini_path();
    let _ = fs::create_dir_all(path.parent().unwrap());
    // Read existing lines, replace if key exists, else append
    let mut lines: Vec<String> = if let Ok(text) = fs::read_to_string(&path) {
        text.lines().map(|l| l.to_string()).collect()
    } else {
        Vec::new()
    };
    let mut found = false;
    for line in lines.iter_mut() {
        if let Some((k, _)) = line.split_once('=') {
            if k.trim() == key {
                *line = format!("{}={}", key, value);
                found = true;
                break;
            }
        }
    }
    if !found {
        lines.push(format!("{}={}", key, value));
    }
    let _ = fs::write(&path, lines.join("\n"));
}

fn dbg_log(msg: &str) {
    // Write debug output to a file next to where watcher.config.json lives
    let log_path = std::env::current_exe()
        .ok()
        .and_then(|p| {
            let mut dir = p.parent()?.to_path_buf();
            for _ in 0..6 {
                if dir.join("watcher.config.json").exists() {
                    return Some(dir.join("watcher_debug.log"));
                }
                dir = dir.parent()?.to_path_buf();
            }
            None
        })
        .unwrap_or_else(|| PathBuf::from("watcher_debug.log"));
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&log_path) {
        let ts = chrono::Local::now().format("%H:%M:%S%.3f");
        let _ = writeln!(f, "[{}] {}", ts, msg);
    }
    eprintln!("[watcher] {}", msg);
}
use tauri::{
    AppHandle, Emitter, Manager, State, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

#[derive(Clone)]
struct RuntimeState {
    seen: Arc<Mutex<HashSet<String>>>,
    running: Arc<Mutex<bool>>,
    sent_count: Arc<Mutex<u32>>,
}

#[derive(Debug, Deserialize)]
struct WatchConfig {
    appwrite_endpoint: String,
    appwrite_project: String,
    appwrite_api_key: String,
    db_id: String,
    collection_id: String,
    ryujinx_log_dir: String,
    player_name: String,
    tournament_id: String,
    #[serde(default = "default_season_id")]
    season_id: String,
}

fn default_season_id() -> String { "season-0".to_string() }

#[derive(Debug, Serialize)]
struct RaceDoc {
    #[allow(non_snake_case)] raceKey: String,
    #[allow(non_snake_case)] tournamentId: String,
    #[allow(non_snake_case)] seasonId: String,
    #[allow(non_snake_case)] playerName: String,
    mode: String,
    rule: String,
    engine: String,
    course: String,
    #[allow(non_snake_case)] raceNo: i32,
    rank: i32,
    points: i32,
    driver: String,
    body: String,
    tire: String,
    wing: String,
    #[allow(non_snake_case)] finishReason: String,
    #[allow(non_snake_case)] beginTimeRaw: String,
    #[allow(non_snake_case)] endTimeRaw: String,
    #[allow(non_snake_case)] raceTimeSec: f64,
    #[allow(non_snake_case)] raceTimeMs: i64,
    #[allow(non_snake_case)] createdAtIso: String,
}

fn pick_str(block: &str, key: &str) -> String {
    let re = Regex::new(&format!(r#"\"{}\"\s*:\s*\"([^\"]+)\""#, key)).unwrap();
    re.captures(block)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| "Unknown".to_string())
}

fn pick_i32(block: &str, key: &str) -> i32 {
    let re = Regex::new(&format!(r#"\"{}\"\s*:\s*([0-9]+)"#, key)).unwrap();
    re.captures(block)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<i32>().ok())
        .unwrap_or(0)
}

fn pick_i64(block: &str, key: &str) -> i64 {
    let re = Regex::new(&format!(r#"\"{}\"\s*:\s*([0-9]+)"#, key)).unwrap();
    re.captures(block)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<i64>().ok())
        .unwrap_or(0)
}

fn extract_reports(log: &str) -> Vec<String> {
    log.split("PlayReport log:").skip(1).map(|s| s.to_string()).collect()
}

fn map_doc(rep: &str, cfg: &WatchConfig, season_id: &str) -> Option<RaceDoc> {
    let mode = pick_str(rep, "Mode");
    if mode != "Local" && mode != "Offline" { return None; }

    let finish = pick_str(rep, "FinishReason");
    if finish != "Finish" { return None; }

    let begin_time_i = pick_i64(rep, "BeginTime");
    let end_time_i = pick_i64(rep, "EndTime");
    if end_time_i <= 0 { return None; }
    let begin_time = if begin_time_i > 0 { begin_time_i.to_string() } else { String::new() };
    let end_time = end_time_i.to_string();

    // Compute race duration from compact timestamps (YYYYMMDDHHmmss)
    let (race_time_sec, race_time_ms) = if begin_time_i > 0 && end_time_i > begin_time_i {
        fn parse_compact(v: i64) -> Option<chrono::NaiveDateTime> {
            let s = v.to_string();
            if s.len() != 14 { return None; }
            chrono::NaiveDateTime::parse_from_str(&s, "%Y%m%d%H%M%S").ok()
        }
        match (parse_compact(begin_time_i), parse_compact(end_time_i)) {
            (Some(b), Some(e)) => {
                let diff = (e - b).num_milliseconds();
                (diff as f64 / 1000.0, diff)
            }
            _ => {
                // Fallback: use RunTimeFrame (60 fps)
                let frames = pick_i64(rep, "RunTimeFrame");
                if frames > 0 {
                    let ms = frames * 1000 / 60;
                    (ms as f64 / 1000.0, ms)
                } else {
                    (0.0, 0)
                }
            }
        }
    } else {
        let frames = pick_i64(rep, "RunTimeFrame");
        if frames > 0 {
            let ms = frames * 1000 / 60;
            (ms as f64 / 1000.0, ms)
        } else {
            (0.0, 0)
        }
    };

    let course = pick_str(rep, "Course");
    if course == "Unknown" { return None; }

    let rank = pick_i32(rep, "Rank");
    if rank <= 0 { return None; }

    let race_no = pick_i32(rep, "RaceNo");
    let points = pick_i32(rep, "Points");

    let race_key = format!("{}-{}-{}-{}", cfg.tournament_id, end_time, course, cfg.player_name);

    Some(RaceDoc {
        raceKey: race_key,
        tournamentId: cfg.tournament_id.clone(),
        seasonId: season_id.to_string(),
        playerName: cfg.player_name.clone(),
        mode,
        rule: pick_str(rep, "Rule"),
        engine: pick_str(rep, "Engine"),
        course,
        raceNo: race_no,
        rank,
        points,
        driver: pick_str(rep, "Driver"),
        body: pick_str(rep, "Body"),
        tire: pick_str(rep, "Tire"),
        wing: pick_str(rep, "Wing"),
        finishReason: finish,
        beginTimeRaw: begin_time,
        endTimeRaw: end_time,
        raceTimeSec: race_time_sec,
        raceTimeMs: race_time_ms,
        createdAtIso: Utc::now().to_rfc3339(),
    })
}

/// Fetch the active season from Appwrite mk8_seasons collection.
/// Lists all seasons and picks the one with status == "active".
/// Falls back to cfg.season_id if the request fails or no active season exists.
async fn fetch_active_season(cfg: &WatchConfig) -> String {
    let url = format!(
        "{}/databases/{}/collections/mk8_seasons/documents",
        cfg.appwrite_endpoint, cfg.db_id
    );
    let client = reqwest::Client::new();
    let res = client
        .get(&url)
        .header("X-Appwrite-Project", &cfg.appwrite_project)
        .header("X-Appwrite-Key", &cfg.appwrite_api_key)
        .send()
        .await;

    match res {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(body) = resp.text().await {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(&body) {
                    if let Some(docs) = json["documents"].as_array() {
                        // Find the document with status == "active"
                        for doc in docs {
                            if doc["status"].as_str() == Some("active") {
                                if let Some(sid) = doc["seasonId"].as_str() {
                                    dbg_log(&format!("season from Appwrite: {}", sid));
                                    return sid.to_string();
                                }
                            }
                        }
                    }
                }
            }
            dbg_log("no active season found in Appwrite, using default");
            cfg.season_id.clone()
        }
        Ok(resp) => {
            dbg_log(&format!("season fetch failed (HTTP {}), using default", resp.status()));
            cfg.season_id.clone()
        }
        Err(e) => {
            dbg_log(&format!("season fetch error: {}, using default", e));
            cfg.season_id.clone()
        }
    }
}

async fn push(cfg: &WatchConfig, doc: &RaceDoc) -> Result<(), String> {
    let url = format!("{}/databases/{}/collections/{}/documents", cfg.appwrite_endpoint, cfg.db_id, cfg.collection_id);
    let payload = serde_json::json!({
        "documentId": "unique()",
        "data": doc
    });

    let client = reqwest::Client::new();
    let res = client.post(url)
        .header("X-Appwrite-Project", &cfg.appwrite_project)
        .header("X-Appwrite-Key", &cfg.appwrite_api_key)
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if res.status().is_success() {
        Ok(())
    } else {
        Err(res.text().await.unwrap_or_else(|_| "unknown error".to_string()))
    }
}

/// Resolve the ryujinx log directory: settings.ini override > config default.
/// If the config path doesn't exist but settings.ini has a valid one, use it.
fn resolve_log_dir(cfg_dir: &str) -> String {
    // If the default dir exists, just use it
    if PathBuf::from(cfg_dir).is_dir() {
        return cfg_dir.to_string();
    }
    // Check settings.ini for a saved override
    if let Some(saved) = read_setting("ryujinx_log_dir") {
        if PathBuf::from(&saved).is_dir() {
            dbg_log(&format!("log dir from settings.ini: {}", saved));
            return saved;
        }
    }
    // Return the config default even though it doesn't exist —
    // the watcher will emit an error and the frontend can prompt the user.
    cfg_dir.to_string()
}

fn load_cfg() -> Result<WatchConfig, String> {
    // Try multiple locations for watcher.config.json:
    // 1. %APPDATA%\mk8-client\  (user-writable, preferred for production)
    // 2. Next to the executable  (works for portable / bundled resource)
    // 3. Current working directory
    // 4. Walk up from exe dir     (dev mode: exe in target/debug, config in project root)
    let mut candidates: Vec<PathBuf> = Vec::new();

    // %APPDATA%\mk8-client\watcher.config.json
    if let Some(appdata) = std::env::var_os("APPDATA") {
        candidates.push(PathBuf::from(appdata).join("mk8-client").join("watcher.config.json"));
    }

    // Next to executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("watcher.config.json"));
            // Tauri bundles resources into a "resources/" subfolder next to the exe
            candidates.push(dir.join("resources").join("watcher.config.json"));
        }
    }

    // Current working directory
    candidates.push(PathBuf::from("watcher.config.json"));

    // Walk up from exe dir (dev mode)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(start) = exe.parent() {
            let mut dir = start.to_path_buf();
            for _ in 0..5 {
                let candidate = dir.join("watcher.config.json");
                if candidate.exists() {
                    candidates.push(candidate);
                    break;
                }
                match dir.parent() {
                    Some(p) => dir = p.to_path_buf(),
                    None => break,
                }
            }
        }
    }

    for p in &candidates {
        if p.as_os_str().is_empty() { continue; }
        if let Ok(txt) = fs::read_to_string(p) {
            dbg_log(&format!("loaded config from: {}", p.display()));

            // If loaded from next-to-exe (bundled resource) but not yet in %APPDATA%, copy it there
            if let Some(appdata) = std::env::var_os("APPDATA") {
                let appdata_dir = PathBuf::from(&appdata).join("mk8-client");
                let appdata_cfg = appdata_dir.join("watcher.config.json");
                if !appdata_cfg.exists() && p != &appdata_cfg {
                    let _ = fs::create_dir_all(&appdata_dir);
                    if fs::copy(p, &appdata_cfg).is_ok() {
                        dbg_log(&format!("copied config to: {}", appdata_cfg.display()));
                    }
                }
            }

            return serde_json::from_str::<WatchConfig>(&txt)
                .map_err(|e| format!("bad watcher.config.json at {}: {}", p.display(), e));
        }
    }

    Err(format!(
        "watcher.config.json not found. Searched: {}",
        candidates.iter().filter(|p| !p.as_os_str().is_empty()).map(|p| p.display().to_string()).collect::<Vec<_>>().join(", ")
    ))
}

#[tauri::command]
async fn start_watcher(app: AppHandle, state: State<'_, RuntimeState>) -> Result<(), String> {
    {
        let mut running = state.running.lock().unwrap();
        if *running {
            return Ok(());
        }
        *running = true;
    }

    let cfg = load_cfg()?;
    let seen = state.seen.clone();
    let running = state.running.clone();
    let sent_count = state.sent_count.clone();

    // Resolve the log dir (settings.ini override if default doesn't exist)
    let resolved_dir = resolve_log_dir(&cfg.ryujinx_log_dir);
    if !PathBuf::from(&resolved_dir).is_dir() {
        return Err(format!("LOG_DIR_NOT_FOUND:{}", resolved_dir));
    }
    dbg_log(&format!("cfg loaded — log_dir: {}", resolved_dir));
    let _ = app.emit("watcher-event", format!("cfg loaded — log_dir: {}", resolved_dir));

    tauri::async_runtime::spawn(async move {
        let mut last_sizes: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
        let mut first_scan = true;

        // Fetch active season from Appwrite on start
        let mut active_season = fetch_active_season(&cfg).await;
        dbg_log(&format!("active season: {}", active_season));
        let _ = app.emit("watcher-event", format!("🏁 saison active: {}", active_season));
        let mut season_refresh_counter: u32 = 0;
        let season_refresh_interval: u32 = 30; // refresh every ~60s (30 loops × 2s)

        loop {
            if !*running.lock().unwrap() { break; }

            // Periodically refresh the active season from Appwrite
            season_refresh_counter += 1;
            if season_refresh_counter >= season_refresh_interval {
                season_refresh_counter = 0;
                let new_season = fetch_active_season(&cfg).await;
                if new_season != active_season {
                    dbg_log(&format!("season switch: {} -> {}", active_season, new_season));
                    let _ = app.emit("watcher-event", format!("🏁 changement de saison: {} → {}", active_season, new_season));
                    active_season = new_season;
                }
            }

            match fs::read_dir(&resolved_dir) {
                Ok(dir) => {
                    let entries: Vec<_> = dir.flatten().collect();
                    if first_scan {
                        dbg_log(&format!("scan: {} entries in log dir", entries.len()));
                        let _ = app.emit("watcher-event", format!("scan: {} entries in log dir", entries.len()));
                    }
                    for entry in entries {
                        let path = entry.path();
                        if path.extension().map(|x| x == "log").unwrap_or(false) {
                            let key = path.to_string_lossy().to_string();
                            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                            let prev = *last_sizes.get(&key).unwrap_or(&0);
                            if size <= prev { continue; }
                            last_sizes.insert(key.clone(), size);

                            if let Ok(text) = fs::read_to_string(&path) {
                                let reports = extract_reports(&text);
                                if first_scan && !reports.is_empty() {
                                    dbg_log(&format!("file {} → {} PlayReports", path.file_name().unwrap_or_default().to_string_lossy(), reports.len()));
                                    let _ = app.emit("watcher-event", format!("file {} → {} PlayReports", path.file_name().unwrap_or_default().to_string_lossy(), reports.len()));
                                }
                                for (i, rep) in reports.iter().enumerate() {
                                    let mode_val = pick_str(rep, "Mode");
                                    let course_val = pick_str(rep, "Course");
                                    let finish_val = pick_str(rep, "FinishReason");
                                    let rank_val = pick_i32(rep, "Rank");
                                    let end_time_val = pick_i64(rep, "EndTime");

                                    if first_scan {
                                        dbg_log(&format!("  report #{}: mode={} course={} finish={} rank={} endTime={}", i, mode_val, course_val, finish_val, rank_val, end_time_val));
                                    }

                                    if let Some(doc) = map_doc(rep, &cfg, &active_season) {
                                        let should_push = {
                                            let mut s = seen.lock().unwrap();
                                            if s.contains(&doc.raceKey) {
                                                false
                                            } else {
                                                s.insert(doc.raceKey.clone());
                                                true
                                            }
                                        };

                                        if !should_push {
                                            dbg_log(&format!("  → already sent: {}", doc.raceKey));
                                            continue;
                                        }

                                        dbg_log(&format!("  → pushing: {}", doc.raceKey));
                                        match push(&cfg, &doc).await {
                                            Ok(_) => {
                                                {
                                                    let mut count = sent_count.lock().unwrap();
                                                    *count += 1;
                                                }
                                                dbg_log("  → ✅ sent!");
                                                let _ = app.emit("watcher-event", format!("✅ sent {}", doc.raceKey));
                                            }
                                            Err(e) => {
                                                dbg_log(&format!("  → ❌ push error: {}", e));
                                                let _ = app.emit("watcher-event", format!("❌ push error: {}", e));
                                            }
                                        }
                                    } else if first_scan && i < 5 {
                                        dbg_log(&format!("  → filtered: mode={} course={} finish={} rank={} endTime={}", mode_val, course_val, finish_val, rank_val, end_time_val));
                                        let _ = app.emit("watcher-event", format!("⚠ report #{} filtered: mode={} course={} finish={} rank={} endTime={}", i, mode_val, course_val, finish_val, rank_val, end_time_val));
                                    }
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    dbg_log(&format!("❌ cannot read log dir: {}", e));
                    let _ = app.emit("watcher-event", format!("❌ cannot read log dir: {}", e));
                }
            }

            first_scan = false;
            std::thread::sleep(Duration::from_secs(2));
        }
    });

    Ok(())
}

#[tauri::command]
fn stop_watcher(state: State<'_, RuntimeState>) {
    let mut running = state.running.lock().unwrap();
    *running = false;
}

#[tauri::command]
fn watcher_status(state: State<'_, RuntimeState>) -> String {
    if *state.running.lock().unwrap() { "running".into() } else { "stopped".into() }
}

#[tauri::command]
fn get_sent_count(state: State<'_, RuntimeState>) -> u32 {
    *state.sent_count.lock().unwrap()
}

#[cfg(target_os = "windows")]
mod win_focus {
    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetWindowTextW(hwnd: isize, lpstring: *mut u16, nmaxcount: i32) -> i32;
    }

    pub fn foreground_window_title() -> String {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd == 0 { return String::new(); }
            let mut buf = [0u16; 512];
            let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if len <= 0 { return String::new(); }
            String::from_utf16_lossy(&buf[..len as usize])
        }
    }
}

#[tauri::command]
fn is_ryujinx_focused() -> bool {
    #[cfg(target_os = "windows")]
    {
        let title = win_focus::foreground_window_title();
        title.contains("Ryujinx") || title.contains("ryujinx")
    }
    #[cfg(not(target_os = "windows"))]
    { true }
}

#[tauri::command]
async fn fetch_player_mmr() -> Result<String, String> {
    let client = reqwest::Client::new();
    let res = client
        .get("https://mk8.secousse.ovh/mk8-summary")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        res.text().await.map_err(|e| e.to_string())
    } else {
        Err(format!("HTTP {}", res.status()))
    }
}

#[tauri::command]
async fn check_log_dir() -> Result<(String, bool), String> {
    let cfg = load_cfg().map_err(|e| e.to_string())?;
    let resolved = resolve_log_dir(&cfg.ryujinx_log_dir);
    let exists = PathBuf::from(&resolved).is_dir();
    Ok((resolved, exists))
}

#[tauri::command]
async fn pick_log_dir() -> Result<String, String> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_title("Sélectionner le dossier de logs Ryujinx");
    let folder = dialog.pick_folder().await;
    match folder {
        Some(handle) => {
            let path = handle.path().to_string_lossy().to_string();
            write_setting("ryujinx_log_dir", &path);
            dbg_log(&format!("log dir saved to settings.ini: {}", path));
            Ok(path)
        }
        None => Err("cancelled".into()),
    }
}

#[tauri::command]
async fn get_saved_log_dir() -> Result<String, String> {
    if let Some(saved) = read_setting("ryujinx_log_dir") {
        Ok(saved)
    } else {
        let cfg = load_cfg().map_err(|e| e.to_string())?;
        Ok(cfg.ryujinx_log_dir)
    }
}

#[tauri::command]
async fn toggle_overlay(app: AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("overlay") {
        let visible = win.is_visible().unwrap_or(false);
        if visible {
            win.hide().map_err(|e| e.to_string())?;
        } else {
            win.show().map_err(|e| e.to_string())?;
            let _ = win.set_always_on_top(true);
        }
        Ok(!visible)
    } else {
        Err("overlay window not found".into())
    }
}

#[tauri::command]
async fn show_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("overlay") {
        win.show().map_err(|e| e.to_string())?;
        let _ = win.set_always_on_top(true);
    }
    Ok(())
}

#[tauri::command]
async fn hide_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("overlay") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(RuntimeState {
            seen: Arc::new(Mutex::new(HashSet::new())),
            running: Arc::new(Mutex::new(false)),
            sent_count: Arc::new(Mutex::new(0)),
        })
        .invoke_handler(tauri::generate_handler![start_watcher, stop_watcher, watcher_status, get_sent_count, fetch_player_mmr, toggle_overlay, show_overlay, hide_overlay, is_ryujinx_focused, check_log_dir, pick_log_dir, get_saved_log_dir])
        .on_window_event(|window, event| {
            // Minimize to tray on close
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .setup(|app| {
            // ── System tray ──
            let show_item = MenuItem::with_id(app, "show", "Afficher", true, None::<&str>)?;
            let overlay_toggle = MenuItem::with_id(app, "overlay_toggle", "📊 MMR Overlay", true, None::<&str>)?;
            let watcher_start = MenuItem::with_id(app, "watcher_start", "▶ Démarrer Watcher", true, None::<&str>)?;
            let watcher_stop = MenuItem::with_id(app, "watcher_stop", "■ Arrêter Watcher", true, None::<&str>)?;
            let open_website = MenuItem::with_id(app, "open_website", "🌐 mk8.secousse.ovh", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;

            let menu = Menu::with_items(app, &[
                &show_item,
                &overlay_toggle,
                &watcher_start,
                &watcher_stop,
                &open_website,
                &quit_item,
            ])?;

            let _tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("MK8 Client — Watcher")
                .on_menu_event(move |app, event| {
                    match event.id.as_ref() {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        "overlay_toggle" => {
                            if let Some(win) = app.get_webview_window("overlay") {
                                let visible = win.is_visible().unwrap_or(false);
                                if visible {
                                    let _ = win.hide();
                                } else {
                                    let _ = win.show();
                                    let _ = win.set_always_on_top(true);
                                }
                            }
                        }
                        "watcher_start" => {
                            let _ = app.emit("tray-action", "start_watcher");
                        }
                        "watcher_stop" => {
                            let _ = app.emit("tray-action", "stop_watcher");
                        }
                        "open_website" => {
                            let _ = open::that("https://mk8.secousse.ovh");
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                })
                .build(app)?;

            let _ = app.emit("watcher-event", "app-ready");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
