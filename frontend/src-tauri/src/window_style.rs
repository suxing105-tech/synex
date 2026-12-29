/// 把窗口标题栏那一圈刷成「当前那一身」的颜色，与 Windows 的强调色设置无关。
///
/// 0.2.67 之前这两个数写死在函数里（#202020 / #e8e8e8），切到亮色主题后标题栏那一圈还是黑的。
/// 现在向 appearance 要值：窗口本身 decorations:false，标题是我们自己画的，
/// 但窗口阴影、Snap 预览、系统那圈描边归 DWM 管，颜色不跟着主题走就会在白底外面露出一圈黑。
/// 调用点还是三处（setup、以及 comfyui.rs 弹完外部窗口回来补一次），签名不变。
#[cfg(windows)]
pub fn apply(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: *mut c_void, attribute: u32, value: *const c_void, size: u32) -> i32;
    }
    let (caption, text) = crate::appearance::caption_colors();
    if let Ok(hwnd) = window.hwnd() {
        // DWMWA_CAPTION_COLOR / DWMWA_TEXT_COLOR。不支持的系统保持系统默认。
        unsafe {
            DwmSetWindowAttribute(hwnd.0 as _, 35, &caption as *const _ as _, 4);
            DwmSetWindowAttribute(hwnd.0 as _, 36, &text as *const _ as _, 4);
        }
    }
}

#[cfg(not(windows))]
pub fn apply(_window: &tauri::WebviewWindow) {}
