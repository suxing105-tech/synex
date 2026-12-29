// 闪寻空间 Seek-X — Tauri run() 实现

use std::sync::Arc;

use tauri::Manager;

mod appearance;
mod commands;
mod folders;
mod sidecar;
mod updates;
mod window_style;
mod image_drag;
mod comfyui;
mod reveal;

use sidecar::{SidecarConfig, SidecarState};

pub fn run() {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.manage(updates::Updates::new(app.handle())?);
            let cfg = SidecarConfig::from_app(app.handle())?;
            // 外观镜像：先按上一次那一身把窗口刷出来，再让网页那边报它的当前值。
            // 顺序反过来会白闪一下深色 —— 这份文件的存在就是为了「网页还没醒」那一段。
            let mirror = appearance::Mirror::new(&cfg.data_dir);
            if let Some(window) = app.get_webview_window("main") {
                appearance::apply_saved(&window, &mirror);
            }
            app.manage(mirror);
            let state = Arc::new(SidecarState::new(cfg.clone()));
            app.manage(state.clone());

            let handle = app.handle().clone();
            let state_for_task = state.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = sidecar::spawn(handle.clone(), state_for_task.clone()).await {
                    state_for_task.set_error(e.to_string());
                    log::error!("[sidecar] spawn failed: {e}");
                    sidecar::emit_died(&handle, &format!("spawn failed: {e}"));
                } else {
                    handle
                        .state::<updates::Updates>()
                        .record_healthy_start(&handle);
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            image_drag::drag_original_images,
            comfyui::open_comfy_workflow,
            comfyui::open_external_url,
            reveal::reveal_path,
            appearance::system_color_scheme,
            appearance::set_native_appearance,
            appearance::select_font_file,
            commands::get_sidecar_status,
            folders::select_import_directory,
            folders::select_text_paths,
            folders::select_skill_source,
            folders::select_workflow_json,
            commands::restart_sidecar,
            updates::get_update_status,
            updates::set_update_automatic,
            updates::set_update_auto_update,
            updates::check_update,
            updates::download_update,
            updates::install_update,
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.app_handle().state::<updates::Updates>().installing() {
                    api.prevent_close();
                    return;
                }
                if let Some(state) = window.app_handle().try_state::<Arc<SidecarState>>() {
                    log::info!("[main] window close requested, killing sidecar");
                    state.kill();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
