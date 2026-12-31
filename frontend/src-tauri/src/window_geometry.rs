//! 主窗口开多大、开在哪儿 —— 以及为什么不能写死一个数。
//!
//! 顶栏那一行（标题 / 搜索框 / 类型 chips / 列数滑块 / 右栏开关）要排成一行，中间列
//! 得有那么宽。0.2.68 拿苏醒那两张截图量的：一行排满约 860 CSS px，中间列只有 697 时
//! 整段折成两行。而中间列不是窗口宽，它是：
//!
//! 中间列 = 窗口宽 - 左侧栏 260 - 分隔条 6 - 右侧详情栏（默认就是最小值 320）
//!
//! 也就是窗口至少要 1446 CSS px 宽，顶栏才是设计里那一行。`tauri.conf.json` 里那
//! 1280x800 是死的：在 4K/150%（2560 CSS px 宽）的机器上只占半屏，于是每次开机都得
//! 再手把窗口拖宽一次。这一份干的就是「开机给一个按屏算出来的尺寸，之后记住用户自己
//! 调过的那一圈」。
//!
//! 三条底线：
//! 1. 不许把窗口开到屏外：换显示器、拔屏之后，落盘那份会被夹回还在的屏里；
//! 2. 任何一步拿不到信息就退回 conf 里那一圈，不因为窗口几何把程序开不起来；
//! 3. 记的是未最大化、未全屏的那一圈尺寸，maximized 单独一个 bool —— 最大化时
//!    Windows 报的尺寸比工作区还大几像素，当成正常尺寸记下来，下次还原就歪了。
//!
//! 坐标系全程是逻辑像素（CSS px）：落盘、规划、还原都在同一套坐标里说话，
//! 显示器换 DPI 时那份记录仍然说得通；只在真正调 Tauri API 时交给 LogicalSize 换算。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use tauri::{LogicalPosition, LogicalSize, Monitor, WebviewWindow};

/// 与 `tauri.conf.json` 的 width/height 同口径：按屏规划出来的尺寸不许比出厂那一圈还小。
const PLAN_MIN_WIDTH: u32 = 1280;
const PLAN_MIN_HEIGHT: u32 = 800;
/// 首启取这块屏的 80%。2560 CSS px 宽（4K/150%）给到 2048，中间列 1462 CSS px，
/// 顶栏一行放得下，还顺带进「搜索框几何居中」那一档（中间列 ≥1280 才走那个布局）。
const SCREEN_RATIO: f64 = 0.80;
/// 高度预算先给任务栏让出这一条（逻辑像素）。不读 monitor 的 work_area，是为了让规划
/// 只依赖「屏的位置和大小」这两个谁都有的数，少一个跨版本口径。
const TASKBAR_LOGICAL: u32 = 48;
/// 窗口横向至少要有这么宽一条落在屏里（逻辑像素）：左右哪一边靠屏就保哪一边。
/// 最小化/关闭按钮在自绘标题栏的右端，窗口左半被推出屏时保住右端同样算摸得到。
/// 整窗大半在屏外但还够捞回来就不算丢，别因此把用户调好的尺寸重置掉。
const GRAB_STRIP: i32 = 120;
/// 纵向只允许推到「标题栏还在屏里」，否则除了退出没法再动它。
const TITLEBAR_KEEP: i32 = 24;
/// 拖一次窗口会来几十上百个 Resized，别每个都写文件：最后一次变化之后再落盘。
const WRITE_DELAY_MS: u64 = 700;

/// 一块屏的位置与大小，已按 scale_factor 换成逻辑像素（和 Frame 同一坐标系）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Screen {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Screen {
    pub fn right(&self) -> i32 {
        self.x + self.width as i32
    }

    pub fn bottom(&self) -> i32 {
        self.y + self.height as i32
    }

    fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }
}

/// 上一次留下的窗口那一圈，落在 `<数据目录>/window-frame.json`。坐标与尺寸都是逻辑像素。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Frame {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// 首启尺寸：这块屏的 SCREEN_RATIO，夹在「出厂那一圈」与「这块屏本身」之间。
/// 屏比出厂尺寸还小（老笔记本、远程桌面）时以屏为准 —— 宁可小，也不能把窗口开到屏外。
pub fn plan_size(screen: Screen) -> (u32, u32) {
    let height_budget = screen.height.saturating_sub(TASKBAR_LOGICAL).max(1);
    let want_w = ((screen.width as f64 * SCREEN_RATIO).round() as u32).min(screen.width);
    let want_h = ((height_budget as f64 * SCREEN_RATIO).round() as u32).min(height_budget);
    (
        want_w.max(PLAN_MIN_WIDTH.min(screen.width)),
        want_h.max(PLAN_MIN_HEIGHT.min(height_budget)),
    )
}

/// 落盘那份能不能用、该怎么修。返回 None = 尺寸本身不合法（文件被改坏、或压根没记录），
/// 调用方按首启规划走。屏列表为空（拿不到显示器信息）时只信这份记录、不动它。
pub fn restore_frame(frame: Frame, screens: &[Screen]) -> Option<Frame> {
    if frame.width < PLAN_MIN_WIDTH || frame.height < PLAN_MIN_HEIGHT {
        return None;
    }
    let Some(screen) = pick_screen(frame, screens) else {
        return Some(frame);
    };
    let width = frame.width.min(screen.width).max(PLAN_MIN_WIDTH.min(screen.width));
    let height = frame.height.min(screen.height).max(PLAN_MIN_HEIGHT.min(screen.height));
    // 横向：标题栏至少有 GRAB_STRIP 宽落在屏里，左右两边都按这个口径夹。
    let max_x = (screen.right() - GRAB_STRIP).max(screen.x);
    let min_x = (screen.x - (width as i32 - GRAB_STRIP).max(0)).min(max_x);
    // 纵向：不许把标题栏整条推到屏上方。
    let max_y = (screen.bottom() - TITLEBAR_KEEP).max(screen.y);
    Some(Frame {
        x: frame.x.clamp(min_x, max_x),
        y: frame.y.clamp(screen.y, max_y),
        width,
        height,
        maximized: frame.maximized,
    })
}

/// 窗口中心落在哪块屏上就用哪块；都不在（副屏被拔了）退回第一块。
fn pick_screen(frame: Frame, screens: &[Screen]) -> Option<Screen> {
    let cx = frame.x + frame.width as i32 / 2;
    let cy = frame.y + frame.height as i32 / 2;
    screens
        .iter()
        .find(|s| s.contains(cx, cy))
        .or_else(|| screens.first())
        .copied()
}

fn to_screen(monitor: &Monitor) -> Screen {
    let scale = monitor.scale_factor().max(0.5);
    let (size, position) = (monitor.size(), monitor.position());
    Screen {
        x: (position.x as f64 / scale).round() as i32,
        y: (position.y as f64 / scale).round() as i32,
        width: (size.width as f64 / scale).round() as u32,
        height: (size.height as f64 / scale).round() as u32,
    }
}

/// `set_position` 定的是**外框**左上角，而落盘记的是 `inner_position`（客户区左上角）。
/// 两者差一条隐形缩放边框（`decorations:false` 也有，Windows 留它做拖拽抓手，
/// 这台机器实测左右共 15、上下共 8 物理像素）。直接拿记录值去调 `set_position`，
/// 定位的是外框，客户区因此往右挪一个边框宽；下次记的又是这个挪后的客户区，
/// 于是每开一次机往右下漂一次（实测 +7px），搭久就贴到屏右边。
/// 所以定完读一次真实客户区，把差的那点补回来 —— 边框宽不随位置变，一次就够。
fn apply_inner_position(window: &WebviewWindow, want_x: i32, want_y: i32) {
    if window
        .set_position(LogicalPosition::new(f64::from(want_x), f64::from(want_y)))
        .is_err()
    {
        return;
    }
    let Some(scale) = window.scale_factor().ok().filter(|s| *s > 0.0) else {
        return;
    };
    let Ok(actual) = window.inner_position() else {
        return;
    };
    let (dx, dy) = position_correction(
        (want_x, want_y),
        (
            (actual.x as f64 / scale).round() as i32,
            (actual.y as f64 / scale).round() as i32,
        ),
    );
    if dx != 0 || dy != 0 {
        let _ = window
            .set_position(LogicalPosition::new(f64::from(want_x + dx), f64::from(want_y + dy)));
    }
}

/// 想要的客户区左上角与实际落点的差：补这一笔，记录值才不会被边框一路推着走。
/// 已经准了就返回 (0,0)，不再白挪一次窗口。
fn position_correction(wanted: (i32, i32), actual: (i32, i32)) -> (i32, i32) {
    (wanted.0 - actual.0, wanted.1 - actual.1)
}

/// 当前这些屏，换算成逻辑像素。当前那块排第一（首启按它规划、还原也以它为准），
/// 其余排在后面，只参与「窗口还在不在某块屏里」的判断。
fn screens_of(window: &WebviewWindow) -> Vec<Screen> {
    let mut out: Vec<Screen> = Vec::new();
    if let Ok(Some(monitor)) = window.current_monitor() {
        out.push(to_screen(&monitor));
    }
    if let Ok(list) = window.available_monitors() {
        for monitor in &list {
            let screen = to_screen(monitor);
            if !out.contains(&screen) {
                out.push(screen);
            }
        }
    }
    out
}

/// `<数据目录>/window-frame.json` 的读写。和 appearance 的镜像同一套写法：
/// 先写 .tmp 再改名，崩在写的中间不会留下半份 JSON 让下次读不出来。
pub struct Store {
    path: PathBuf,
}

impl Store {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join("window-frame.json"),
        }
    }

    /// 只给单测确认落盘位置；生产代码只用 read/write。
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 读不到就 None：首次安装、刚删过数据目录、文件被手动改坏都算正常路径。
    pub fn read(&self) -> Option<Frame> {
        let raw = std::fs::read_to_string(&self.path).ok()?;
        serde_json::from_str::<Frame>(&raw).ok()
    }

    pub fn write(&self, frame: &Frame) -> Result<(), String> {
        let parent = self
            .path
            .parent()
            .ok_or_else(|| "窗口记录路径没有父目录".to_string())?;
        std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败：{e}"))?;
        let tmp = self.path.with_extension("json.tmp");
        let body = serde_json::to_string_pretty(frame).map_err(|e| format!("序列化失败：{e}"))?;
        std::fs::write(&tmp, body.as_bytes()).map_err(|e| format!("写窗口记录失败：{e}"))?;
        match std::fs::rename(&tmp, &self.path) {
            Ok(()) => Ok(()),
            // Windows 上目标已存在时 rename 会失败，先删再改名（同一目录内，不会跨卷）
            Err(_) => {
                let _ = std::fs::remove_file(&self.path);
                std::fs::rename(&tmp, &self.path).map_err(|e| format!("替换窗口记录失败：{e}"))
            }
        }
    }
}

/// 挂在 app state 上的窗口跟踪器。Arc 是为了让延时写那条任务能拿到自己。
pub struct Tracker {
    store: Store,
    current: Mutex<Option<Frame>>,
    scheduled: AtomicBool,
}

impl Tracker {
    pub fn new(store: Store) -> Self {
        Self {
            store,
            current: Mutex::new(None),
            scheduled: AtomicBool::new(false),
        }
    }

    /// 启动时调一次：有能用的记录就摆回记录那一圈（必要时夹回还在的屏），没有就按屏
    /// 规划再居中。全程任何一步失败都只是「维持 conf 里那一圈」，不影响开程序。
    pub fn apply_initial(&self, window: &WebviewWindow) {
        let screens = screens_of(window);
        if let Some(frame) = self.store.read().and_then(|f| restore_frame(f, &screens)) {
            if window
                .set_size(LogicalSize::new(f64::from(frame.width), f64::from(frame.height)))
                .is_err()
            {
                return;
            }
            apply_inner_position(window, frame.x, frame.y);
            if frame.maximized {
                let _ = window.maximize();
            }
            *self.lock_current() = Some(frame);
            log::info!(
                "[window] 恢复上次的窗口 {}x{} @ {},{} maximized={}",
                frame.width,
                frame.height,
                frame.x,
                frame.y,
                frame.maximized
            );
            return;
        }
        let Some(screen) = screens.first().copied() else {
            log::warn!("[window] 拿不到显示器信息，沿用 tauri.conf 的 1280x800");
            return;
        };
        let (width, height) = plan_size(screen);
        if window
            .set_size(LogicalSize::new(f64::from(width), f64::from(height)))
            .is_err()
        {
            return;
        }
        let _ = window.center();
        // center() 的落点没再读一次：这里按屏尺寸算个居中位置先存着，
        // 紧接着的那次 Resized/Moved 会用真实几何把它盖掉（拿不到也只偏几像素，restore 还会夹一道）。
        let frame = Frame {
            x: screen.x + (screen.width as i32 - width as i32) / 2,
            y: screen.y + (screen.height as i32 - height as i32) / 2,
            width,
            height,
            maximized: false,
        };
        *self.lock_current() = Some(frame);
        log::info!(
            "[window] 首启按屏规划 {}x{} @ {},{}（这块屏 {}x{}）",
            width,
            height,
            frame.x,
            frame.y,
            screen.width,
            screen.height
        );
    }

    /// 窗口被动过之后调（Resized / Moved）。最大化与全屏只改 flag，不把那一圈尺寸
    /// 当正常尺寸记下来。is_maximized 读到的值可能比 Resized 晚一拍，靠后续那几次
    /// 事件纠偏 —— 最坏情况是记下最大化那一圈，下次还原成正常尺寸时偏几像素。
    pub fn remember(self: &Arc<Self>, window: &tauri::Window) {
        let maximized = window.is_maximized().unwrap_or(false);
        let fullscreen = window.is_fullscreen().unwrap_or(false);
        let mut next = self.lock_current().unwrap_or_default();
        if !maximized && !fullscreen {
            let Some(fresh) = read_frame(window) else { return };
            next.x = fresh.x;
            next.y = fresh.y;
            next.width = fresh.width;
            next.height = fresh.height;
        }
        next.maximized = maximized && !fullscreen;
        *self.lock_current() = Some(next);
        self.schedule_write();
    }

    /// 关窗前把最后一次调整落盘（延时写可能还没到点）。写失败只记日志：
    /// 顶多下次开机回到上一个尺寸，不该拦住退出。
    pub fn flush(&self) {
        let Some(frame) = *self.lock_current() else { return };
        if let Err(e) = self.store.write(&frame) {
            log::warn!("[window] 窗口尺寸落盘失败：{e}");
        }
    }

    fn schedule_write(self: &Arc<Self>) {
        if self.scheduled.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(WRITE_DELAY_MS)).await;
            me.scheduled.store(false, Ordering::SeqCst);
            me.flush();
        });
    }

    fn lock_current(&self) -> MutexGuard<'_, Option<Frame>> {
        self.current.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// 读当前这一圈（逻辑像素）。拿不到（窗口已经没了、显示器抽风）返回 None。
fn read_frame(window: &tauri::Window) -> Option<Frame> {
    let scale = window.scale_factor().ok()?;
    if scale <= 0.0 {
        return None;
    }
    let size = window.inner_size().ok()?;
    let position = window.inner_position().ok()?;
    Some(Frame {
        x: (position.x as f64 / scale).round() as i32,
        y: (position.y as f64 / scale).round() as i32,
        width: (size.width as f64 / scale).round() as u32,
        height: (size.height as f64 / scale).round() as u32,
        maximized: window.is_maximized().unwrap_or(false),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(width: u32, height: u32) -> Screen {
        Screen { x: 0, y: 0, width, height }
    }

    fn frame(x: i32, y: i32, width: u32, height: u32) -> Frame {
        Frame { x, y, width, height, maximized: false }
    }

    /// 每个用例一颗独立临时目录，跑完删掉，不碰真数据目录。
    fn scratch_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "seekx-window-{}-{}",
            tag,
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        dir
    }

    /// 顶栏排成一行要吃的宽度：中间列实测门槛约 860 CSS px（截图量的）。
    /// 左侧栏 260 + 分隔条 6 + 右栏默认最小 320 = 586 是 App.svelte 里的常量。
    const CENTER_COLUMN_FOR_ONE_ROW: u32 = 860;
    const CHROME: u32 = 260 + 6 + 320;

    #[test]
    fn plan_gives_a_4k_scaled_screen_a_one_row_header() {
        // 2560x1440 = 4K/150% 那块屏（这台机器就是这块）。
        let (w, h) = plan_size(screen(2560, 1440));
        assert_eq!(w, 2048);
        assert_eq!(h, 1114, "(1440 - 48) * 0.8");
        assert!(
            w - CHROME >= CENTER_COLUMN_FOR_ONE_ROW,
            "中间列 {} 放不下顶栏一行",
            w - CHROME
        );
    }

    #[test]
    fn plan_keeps_one_row_on_a_1080p_screen_too() {
        let (w, _) = plan_size(screen(1920, 1080));
        assert_eq!(w, 1536);
        assert!(w - CHROME >= CENTER_COLUMN_FOR_ONE_ROW);
    }

    #[test]
    fn plan_falls_back_to_the_factory_floor_on_a_small_screen() {
        assert_eq!(plan_size(screen(1440, 900)), (1280, 800));
    }

    #[test]
    fn plan_never_larger_than_a_screen_smaller_than_the_floor() {
        // 远程桌面 / 老笔记本：宁可铺满这块屏，也不能开到屏外。
        assert_eq!(plan_size(screen(1000, 700)), (1000, 652));
        let (w, h) = plan_size(screen(1100, 700));
        assert!(w <= 1100 && h <= 700);
    }

    #[test]
    fn restore_keeps_a_frame_that_is_on_screen() {
        let screens = vec![screen(2560, 1440)];
        assert_eq!(
            restore_frame(frame(120, 80, 2048, 1114), &screens),
            Some(frame(120, 80, 2048, 1114))
        );
    }

    #[test]
    fn restore_rejects_sizes_below_the_minimum_window() {
        let screens = vec![screen(2560, 1440)];
        assert_eq!(restore_frame(frame(0, 0, 640, 900), &screens), None);
        assert_eq!(restore_frame(Frame::default(), &screens), None, "空记录不能当窗口用");
    }

    #[test]
    fn restore_clamps_a_window_bigger_than_the_screen_it_landed_on() {
        // 在 4K 上调大，再换到 1080p 开机：尺寸收进这块屏，位置跟着拽回来。
        let got = restore_frame(frame(0, 0, 2560, 1440), &[screen(1600, 900)]).unwrap();
        assert_eq!((got.width, got.height), (1600, 900));
    }

    /// 窗口与这块屏横向的重叠宽度：「摸得到」就是这个数 >= GRAB_STRIP。
    fn overlap_width(f: Frame, s: Screen) -> i32 {
        (f.x + f.width as i32).min(s.right()) - f.x.max(s.x)
    }

    #[test]
    fn restore_pulls_an_offscreen_window_back_within_grab_of_a_screen() {
        let screens = vec![screen(2560, 1440)];
        let primary = screens[0];
        // 被推到右边屏外：保窗口右端（关闭按钮在那一头）
        let right = restore_frame(frame(9000, 400, 1400, 900), &screens).unwrap();
        assert_eq!(right.x, primary.right() - GRAB_STRIP);
        assert_eq!(right.y, 400, "纵向本来在屏里，别动");
        assert_eq!(overlap_width(right, primary), GRAB_STRIP);
        // 被推到左上角屏外：min_x = 0 - (1400 - 120)，y 不许把标题栏推出屏上边
        let left = restore_frame(frame(-4000, -900, 1400, 900), &screens).unwrap();
        assert_eq!((left.x, left.y), (-1280, 0));
        assert_eq!(overlap_width(left, primary), GRAB_STRIP);
    }

    #[test]
    fn position_correction_cancels_the_invisible_border_offset() {
        // 实测：般望客户区在 407，`set_position(407)` 定的是外框，客户区落到 414。
        assert_eq!(position_correction((407, 251), (414, 251)), (-7, 0));
        // 已经准了就别再动，否则每次启动白挪一次窗口。
        assert_eq!(position_correction((407, 251), (407, 251)), (0, 0));
    }

    #[test]
    fn restore_moves_to_a_live_screen_when_the_old_monitor_is_gone() {
        let primary = screen(2560, 1440);
        // 以前副屏在右边（x 从 2560 起），现在只剩主屏。
        let got = restore_frame(frame(2800, 200, 1600, 1000), &[primary]).unwrap();
        assert!(got.x >= primary.x && got.x <= primary.right() - GRAB_STRIP);
        assert_eq!(got.width, 1600, "尺寸留着，只把位置拽回来");
    }

    #[test]
    fn restore_trusts_the_record_when_monitor_info_is_unavailable() {
        assert_eq!(
            restore_frame(frame(300, 200, 1800, 1000), &[]),
            Some(frame(300, 200, 1800, 1000))
        );
    }

    #[test]
    fn store_round_trips_a_frame_including_maximized() {
        let dir = scratch_dir("round-trip");
        let store = Store::new(&dir);
        assert!(store.read().is_none(), "冷启动没有这份文件是正常路径");
        let want = Frame { x: 120, y: 80, width: 2048, height: 1114, maximized: true };
        store.write(&want).expect("写窗口记录");
        assert_eq!(store.read().as_ref(), Some(&want));
        let second = Frame { x: -8, y: 12, width: 1536, height: 884, maximized: false };
        store.write(&second).expect("第二次写要能覆盖");
        assert_eq!(store.read().as_ref(), Some(&second));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn store_treats_bad_content_as_absent() {
        let dir = scratch_dir("bad-content");
        let store = Store::new(&dir);
        for body in ["", "not json", "{\"width\":", "[1,2,3,4,5]", "{\"width\":\"big\"}"] {
            std::fs::write(store.path(), body.as_bytes()).unwrap();
            assert_eq!(store.read(), None, "内容 {body:?} 必须当成没有记录");
        }
        // 结构合法但根本没写尺寸：Store 只管解析得出来，「这么大能不能当窗口用」只在
        // restore_frame 一处判，读取侧不立第二个标准（否则两边各说一句）。
        std::fs::write(store.path(), b"{}").unwrap();
        assert_eq!(store.read(), Some(Frame::default()));
        assert_eq!(restore_frame(store.read().unwrap(), &[]), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}