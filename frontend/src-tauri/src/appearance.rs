// 外观（0.2.67）：让原生外壳跟着界面那一身走。
//
// 三件事，各自为什么要在这儿做：
//
// 1. 读系统的深浅色 —— 走注册表而不是 CSS 的 prefers-color-scheme：网页那一侧确实也读得到，
//    但「首帧该用哪一身」要在窗口画出来之前就有答案，而且缓存一份上次生效的值，
//    开机那一帧就不会先深后浅地跳一下。注册表是那条偏好的真源，读它最短。
//
// 2. 把「上一次真正生效的是哪一身、底色是什么」写进 <数据目录>/appearance.json。
//    这份文件只有一个读者：冷启动时的我们自己。窗口底色、任务栏颜色要在网页还没报告
//    之前就有值可取（网页最快也得等 bundle 解析完），所以让前端每次改动顺手推给我们存着。
//    它是单向镜像：删了最多第一次开机按出厂深色亮一下，不参与运行期判断。
//
// 3. 运行期收到新那一身时改窗口底色、系统主题和 DWM 描边色。
//
// 前端是本模块唯一的写入方，浏览器里（没有 Tauri）这条链整体不存在，界面照常按缓存工作。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Theme, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// 出厂深色底。tauri.conf.json 的 backgroundColor 与 app.css 的 --ink-0 是同一个值，
/// 三处同值由 desktop-branding.test.ts / boot-shell.test.ts 钉着，这里只做兜底默认。
pub const FACTORY_BACKGROUND: &str = "#0e0e10";

/// 镜像文件里那一行 JSON。刻意只存两笔：这一身是什么、底色是什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeAppearance {
    /// "dark" | "light"
    pub mode: String,
    /// "#rrggbb"，界面自己那身 --ink-0
    pub background: String,
}

impl NativeAppearance {
    pub fn is_light(&self) -> bool {
        self.mode == "light"
    }

    pub fn rgb(&self) -> Option<[u8; 3]> {
        parse_hex(&self.background)
    }
}

impl Default for NativeAppearance {
    fn default() -> Self {
        Self {
            mode: "dark".to_string(),
            background: FACTORY_BACKGROUND.to_string(),
        }
    }
}

/// 当前生效的那一身。window_style 在别处被重新 apply 时读它，
/// 这样 comfyui.rs 那两处「弹完窗回来补一次描边色」不用跟着改参数。
static CURRENT: Lazy<Mutex<NativeAppearance>> = Lazy::new(Mutex::default);

fn store(appearance: &NativeAppearance) {
    let mut guard = CURRENT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = appearance.clone();
}

/// 当前该用的 DWM 描边（标题栏底色、标题文字色），BGR 打包成 DWM 要的那个 u32。
pub fn caption_colors() -> (u32, u32) {
    let current = CURRENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    caption_colors_for(&current)
}

/// 同一件事的纯函数版：给定一身算描边。拆出来只为可单测 —— `caption_colors()`
/// 读的是全局，测试并行跑会互相踩；这一颗不碰全局，输入什么就是什么。
pub fn caption_colors_for(appearance: &NativeAppearance) -> (u32, u32) {
    let (bg, fg) = match (appearance.rgb(), parse_hex(&foreground_for(appearance))) {
        (Some(bg), Some(fg)) => (bg, fg),
        // 镜像里底色读不出来的兜底：保持改动前那两个写死值，别把标题栏刷成黑的
        _ => return (0x0020_2020, 0x00e8_e8e8),
    };
    // 标题栏取墨阶第一档（底色往前景混 6.5%）、文字取次要档（前景往底色混 30%）：
    // 和界面里「面板比画布亮一档、次要文字比正文淡一档」是同一件事，两套数会打架。
    let caption = mix(bg, fg, 0.065);
    let text = mix(fg, bg, 0.30);
    (bgr(caption), bgr(text))
}

/// 前景色：两身的前景就是「底色那端的反面」，镜像里没存它，按 mode 取一对稳定值。
/// 这里不追求和用户挑的 fg 完全一致，只求标题栏文字永远读得清（描边本来就只有一行标题）。
fn foreground_for(appearance: &NativeAppearance) -> String {
    if appearance.is_light() { "#1f2328".to_string() } else { "#f4f4f5".to_string() }
}

fn bgr(rgb: [u8; 3]) -> u32 {
    ((rgb[2] as u32) << 16) | ((rgb[1] as u32) << 8) | (rgb[0] as u32)
}

fn mix(from: [u8; 3], to: [u8; 3], t: f64) -> [u8; 3] {
    let step = |a: u8, b: u8| (a as f64 + (b as f64 - a as f64) * t).round().clamp(0.0, 255.0) as u8;
    [step(from[0], to[0]), step(from[1], to[1]), step(from[2], to[2])]
}

/// 收 `#rgb` / `#rrggbb`；其余（空、名字色、带 alpha）一律 None，调用方退回兜底。
pub fn parse_hex(value: &str) -> Option<[u8; 3]> {
    let hex = value.trim().strip_prefix('#')?;
    let expanded: String = match hex.len() {
        3 => hex.chars().flat_map(|c| [c, c]).collect(),
        6 => hex.to_string(),
        _ => return None,
    };
    if !expanded.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let bytes: Vec<u8> = expanded
        .as_bytes()
        .chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
        .collect::<Option<Vec<u8>>>()?;
    if bytes.len() != 3 {
        return None;
    }
    Some([bytes[0], bytes[1], bytes[2]])
}

/// `#rrggbb` 归一：镜像里只存这种写法，前端传来 `#fff` 也先拉长。
pub fn normalize_hex(value: &str) -> Result<String, String> {
    parse_hex(value)
        .map(|rgb| format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2]))
        .ok_or_else(|| "底色必须是 #rgb 或 #rrggbb".to_string())
}

/// <数据目录>/appearance.json 的读写。写走「先写 .tmp 再 rename」：
/// 崩在写的中间也不会留下半份 JSON 让下次开机读不出底色。
pub struct Mirror {
    path: PathBuf,
}

impl Mirror {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join("appearance.json"),
        }
    }

    /// 只给单测确认落盘位置；生产代码只用 read/write，不直接碰路径。
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 读不到就 None（首次安装、刚删过数据目录、文件被手动改坏都算正常）。
    pub fn read(&self) -> Option<NativeAppearance> {
        let raw = std::fs::read_to_string(&self.path).ok()?;
        let parsed: NativeAppearance = serde_json::from_str(&raw).ok()?;
        if parsed.mode != "dark" && parsed.mode != "light" {
            return None;
        }
        if parse_hex(&parsed.background).is_none() {
            return None;
        }
        Some(parsed)
    }

    pub fn write(&self, appearance: &NativeAppearance) -> Result<(), String> {
        let parent = self.path.parent().ok_or_else(|| "镜像路径没有父目录".to_string())?;
        std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败：{e}"))?;
        let tmp = self.path.with_extension("json.tmp");
        let body = serde_json::to_string_pretty(appearance).map_err(|e| format!("序列化失败：{e}"))?;
        std::fs::write(&tmp, body.as_bytes()).map_err(|e| format!("写镜像失败：{e}"))?;
        match std::fs::rename(&tmp, &self.path) {
            Ok(()) => Ok(()),
            // Windows 上目标已存在时 rename 会失败，先删再改名（同一目录内，不会跨卷）
            Err(_) => {
                let _ = std::fs::remove_file(&self.path);
                std::fs::rename(&tmp, &self.path).map_err(|e| format!("替换镜像失败：{e}"))
            }
        }
    }
}

/// 系统当前的应用深浅色。读不到（非 Windows、注册表被策略删了）一律按深色，
/// 和出厂默认一致，不会因此把画面弄错，只是少跟着系统切换。
pub fn system_mode() -> &'static str {
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
        use winreg::RegKey;
        return RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", KEY_READ)
            .and_then(|key| key.get_value::<u32, _>("AppsUseLightTheme"))
            .map(|value| if value == 0 { "dark" } else { "light" })
            .unwrap_or("dark");
    }
    #[cfg(not(windows))]
    {
        "dark"
    }
}

/// 把一身颜色落到窗口上：底色、系统主题、DWM 描边。也在这里记住「现在是哪一身」。
pub fn apply_to_window(window: &WebviewWindow, appearance: &NativeAppearance) {
    store(appearance);
    if let Some([r, g, b]) = appearance.rgb() {
        // Option<Color>：给 Some 才是「设成这个色」，给 None 是「交回系统默认」
        let color = tauri::utils::config::Color(r, g, b, 255);
        if let Err(e) = window.set_background_color(Some(color)) {
            log::warn!("[appearance] set_background_color 失败（不影响界面）：{e}");
        }
    }
    let theme = if appearance.is_light() { Theme::Light } else { Theme::Dark };
    if let Err(e) = window.set_theme(Some(theme)) {
        // Win10 早期版本不支持，失败就是「系统级控件还是深色」，界面本身不受影响
        log::warn!("[appearance] set_theme 失败（不影响界面）：{e}");
    }
    crate::window_style::apply(window);
}

/// 冷启动：读镜像，有就把窗口刷成上一次那一身；顺手把「现在这一身」记下来给 window_style。
pub fn apply_saved(window: &WebviewWindow, mirror: &Mirror) -> Option<NativeAppearance> {
    let saved = mirror.read();
    match saved {
        Some(appearance) => {
            apply_to_window(window, &appearance);
            Some(appearance)
        }
        None => {
            store(&NativeAppearance::default());
            crate::window_style::apply(window);
            None
        }
    }
}

#[tauri::command]
pub fn system_color_scheme() -> String {
    system_mode().to_string()
}

/// 前端唯一的写入口：改窗口、刷镜像。镜像写失败只记日志——它坏了下次开机按出厂色亮一下，
/// 不该让「我刚点的主题」当场报错回滚。
#[tauri::command]
pub fn set_native_appearance(app: AppHandle, mode: String, background: String) -> Result<(), String> {
    let appearance = NativeAppearance {
        mode: if mode == "light" { "light".to_string() } else { "dark".to_string() },
        background: normalize_hex(&background)?,
    };
    match app.get_webview_window("main") {
        Some(window) => apply_to_window(&window, &appearance),
        None => store(&appearance),
    }
    if let Some(mirror) = app.try_state::<Mirror>() {
        if let Err(e) = mirror.write(&appearance) {
            log::warn!("[appearance] 写镜像失败（下次开机按出厂深色）：{e}");
        }
    }
    Ok(())
}

/// 「选择界面字体」那颗原生文件框。只回路径，不在这儿读文件。
///
/// 后缀筛子写在这儿，但**不是**一道闸：原生框里输入 `*.*` 就能选到任何文件，
/// 而真正认内容的是后端（看文件头，不看后缀）。这里不再抄一份名单去判断，
/// 否则两份名单一定会在某一轮开始互相不同意，那时候用户看到的是「前端放行了、后端说不要」。
#[tauri::command]
pub async fn select_font_file(window: WebviewWindow) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("请从主窗口选择字体文件".to_string());
    }
    let dialog = window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("选择界面字体（.ttf / .otf / .woff / .woff2）");
    let (send, receive) = tokio::sync::oneshot::channel();
    dialog
        .add_filter("字体", &["ttf", "otf", "woff", "woff2"])
        .pick_files(move |files| {
            // 只取第一颗：界面只有一份自定义字体，多选没有「用哪一个」的好答案
            let _ = send.send(files.and_then(|list| list.into_iter().next()));
        });
    let picked = receive
        .await
        .map_err(|_| "文件选择窗口未返回结果，请重试")?;
    picked
        .map(|file| {
            file.into_path()
                .map_err(|_| "请选择本地路径".to_string())?
                .into_os_string()
                .into_string()
                .map_err(|_| "无法识别路径".to_string())
        })
        .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每个用例一颗独立临时目录，跑完删掉。不碰真数据目录。
    fn scratch_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "seekx-appearance-{}-{}",
            tag,
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        dir
    }

    fn rel_luminance(rgb: [u8; 3]) -> f64 {
        let channel = |v: u8| {
            let c = v as f64 / 255.0;
            if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
        };
        0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
    }

    fn contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
        let (hi, lo) = if rel_luminance(a) >= rel_luminance(b) { (a, b) } else { (b, a) };
        (rel_luminance(hi) + 0.05) / (rel_luminance(lo) + 0.05)
    }

    #[test]
    fn default_is_factory_dark() {
        let d = NativeAppearance::default();
        assert_eq!(d.mode, "dark");
        assert_eq!(d.background, FACTORY_BACKGROUND);
        assert!(!d.is_light());
        assert_eq!(d.rgb(), Some([0x0e, 0x0e, 0x10]));
    }

    #[test]
    fn parse_hex_accepts_short_and_long_forms() {
        assert_eq!(parse_hex("#fff"), Some([255, 255, 255]));
        assert_eq!(parse_hex("  #FFF  "), Some([255, 255, 255]));
        assert_eq!(parse_hex("#0e0e10"), Some([14, 14, 16]));
    }

    #[test]
    fn parse_hex_rejects_unreadable_input() {
        for bad in ["", "fff", "#", "#gggggg", "#12345", "#ff000080", "rgb(1,2,3)", "白色"] {
            assert_eq!(parse_hex(bad), None, "{bad:?} 不该被当成颜色收下来");
        }
    }

    #[test]
    fn normalize_hex_expands_and_lowercases() {
        assert_eq!(normalize_hex("#FFF").unwrap(), "#ffffff");
        assert_eq!(normalize_hex("#0E0E10").unwrap(), "#0e0e10");
        assert!(normalize_hex("papayawhip").unwrap_err().contains("底色"));
    }

    #[test]
    fn mix_endpoints_are_exact() {
        let a = [10, 20, 30];
        let b = [200, 210, 220];
        assert_eq!(mix(a, b, 0.0), a);
        assert_eq!(mix(a, b, 1.0), b);
    }

    #[test]
    fn bgr_packs_blue_green_red() {
        assert_eq!(bgr([0x0e, 0x10, 0x12]), 0x0012_100e);
    }

    #[test]
    fn mirror_round_trips() {
        let dir = scratch_dir("roundtrip");
        let mirror = Mirror::new(&dir);
        assert_eq!(mirror.path(), dir.join("appearance.json").as_path());
        assert!(mirror.read().is_none(), "冷启动没有镜像文件是正常路径");

        let want = NativeAppearance {
            mode: "light".to_string(),
            background: "#ffffff".to_string(),
        };
        mirror.write(&want).expect("写镜像");
        assert_eq!(mirror.read().as_ref(), Some(&want));

        // 覆盖写：Windows 上 rename 遇目标已存在会失败，这里必须还是成功换成新值
        let second = NativeAppearance {
            mode: "dark".to_string(),
            background: "#171310".to_string(),
        };
        mirror.write(&second).expect("第二次写镜像");
        assert_eq!(mirror.read().as_ref(), Some(&second));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn mirror_treats_bad_content_as_absent() {
        let cases = [
            "这不是 JSON",
            "",
            r##"{"mode":"neon","background":"#0e0e10"}"##,
            r##"{"mode":"dark","background":"papayawhip"}"##,
            r##"{"mode":"dark"}"##,
        ];
        for body in cases {
            let dir = scratch_dir("bad");
            let mirror = Mirror::new(&dir);
            std::fs::write(mirror.path(), body.as_bytes()).unwrap();
            assert_eq!(mirror.read(), None, "镜像内容 {body:?} 必须退回默认，不能带病刷窗口");
            std::fs::remove_dir_all(&dir).ok();
        }
    }

    #[test]
    fn caption_colors_fall_back_on_unreadable_background() {
        let broken = NativeAppearance {
            mode: "light".to_string(),
            background: "transparent".to_string(),
        };
        assert_eq!(caption_colors_for(&broken), (0x0020_2020, 0x00e8_e8e8));
    }

    #[test]
    fn both_modes_keep_a_readable_caption() {
        let dark = NativeAppearance::default();
        let light = NativeAppearance {
            mode: "light".to_string(),
            background: "#ffffff".to_string(),
        };
        let (dark_caption, dark_text) = caption_colors_for(&dark);
        let (light_caption, light_text) = caption_colors_for(&light);
        assert_ne!(dark_caption, light_caption, "两身共用一个描边就是没跟着主题走");

        // BGR 还原回 RGB 再算对比度：标题文字压在标题栏上，至少 4.5:1
        let rgb = |packed: u32| -> [u8; 3] {
            [(packed & 0xff) as u8, ((packed >> 8) & 0xff) as u8, ((packed >> 16) & 0xff) as u8]
        };
        for (caption, text, tag) in [
            (dark_caption, dark_text, "深色"),
            (light_caption, light_text, "亮色"),
        ] {
            let ratio = contrast(rgb(caption), rgb(text));
            assert!(ratio >= 4.5, "{tag}那身的标题描边对比度只有 {ratio:.2}");
        }
    }

    #[test]
    fn foreground_is_readable_on_both_backgrounds() {
        let dark = parse_hex(&foreground_for(&NativeAppearance::default())).unwrap();
        assert!(contrast(dark, [0x0e, 0x0e, 0x10]) >= 7.0, "标题栏正文要按大字以外标准读清");
        let light_fg = parse_hex(&foreground_for(&NativeAppearance {
            mode: "light".to_string(),
            background: "#ffffff".to_string(),
        }))
        .unwrap();
        assert!(contrast(light_fg, [0xff, 0xff, 0xff]) >= 7.0);
    }

    #[test]
    fn system_mode_is_dark_or_light() {
        assert!(matches!(system_mode(), "dark" | "light"));
    }

    #[test]
    fn current_defaults_to_factory_dark() {
        // caption_colors() 读全局。apply_to_window 在单测里造不出窗口，
        // 所以这里读到的必须还是 Default —— 它同时也是「网页还没醒」时用户看到的那一身。
        assert_eq!(caption_colors(), caption_colors_for(&NativeAppearance::default()));
    }
}
