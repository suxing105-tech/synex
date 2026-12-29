/**
 * 外壳层（Rust/Windows）给外观功能用的两条通道。
 *
 * 都不许在浏览器里裸跑：非 Tauri 环境（vitest、纯浏览器 preview）拿不到 __TAURI__，
 * 一律退回「探测失败 / 不通知」，界面照常按缓存那一身亮起来。
 * 全站没有 @tauri-apps/api 依赖，走的是 withGlobalTauri 挂上来的 window.__TAURI__。
 */
import type { PaletteName } from "./appearance";

interface TauriGlobal {
  core?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
}

function invoker(): ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null {
  const tauri = (globalThis as { __TAURI__?: TauriGlobal }).__TAURI__;
  return tauri?.core?.invoke ?? null;
}

/** 读 Windows 的「应用默认应用模式」；拿不到就回 null，由调用方退回缓存值。 */
export async function probeSystemColorScheme(): Promise<PaletteName | null> {
  const invoke = invoker();
  if (!invoke) return null;
  try {
    const hit = await invoke("system_color_scheme");
    return hit === "light" || hit === "dark" ? hit : null;
  } catch {
    return null;
  }
}

/** 把当前生效的底色交给原生外壳：窗口底色、DWM 描边、系统主题都跟着走。 */
export async function pushNativeAppearance(mode: PaletteName, background: string): Promise<void> {
  const invoke = invoker();
  if (!invoke) return;
  try {
    await invoke("set_native_appearance", { mode, background });
  } catch {
    // 通知失败只影响标题栏/任务栏那一点颜色，界面本身已经生效，不值得报错
  }
}
