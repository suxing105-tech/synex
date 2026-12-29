/**
 * 外观运行期（0.2.67 外观功能）。
 *
 * 这个模块在「bundle 解析完之前」就得跑起来，所以它刻意不引 svelte：
 * index.html 里那个 appearance-init.ts 只 import 这一份，首帧那一笔颜色写入的依赖
 * 就只有 appearance.ts 的纯算 + 一次 Tauri 探测。挂上 svelte 就得等 svelte 的 chunk，
 * 亮色主题下会先闪一帧深色 —— 那正是它存在的理由。
 *
 * 组件不订阅这里：颜色全部走 CSS 变量，改一次 <html> 上的内联值全站自己跟着变。
 * 只有设置页需要「当前是哪一套」这一份状态，用 onAppearanceChange 挂个回调就够。
 */
import {
  applyAppearanceToDocument,
  loadAppearance,
  readModeCache,
  resolveMode,
  saveAppearance,
  seedsFor,
  writeModeCache,
  writeNativeMode,
  type AppearanceConfig,
  type PaletteName,
} from "./appearance";
import { probeSystemColorScheme, pushNativeAppearance } from "./system-scheme";

let config: AppearanceConfig = loadAppearance();
let mode: PaletteName = resolveMode(config.mode, readModeCache());
const listeners = new Set<(config: AppearanceConfig, mode: PaletteName) => void>();

export function appearanceConfig(): AppearanceConfig {
  return config;
}

export function resolvedMode(): PaletteName {
  return mode;
}

export function resolvedBackground(): string {
  return seedsFor(config, mode).bg;
}

/** 返回「退订」，设置页在 $effect 的清理里调。 */
export function onAppearanceChange(fn: (config: AppearanceConfig, mode: PaletteName) => void): () => void {
  listeners.add(fn);
  fn(config, mode);
  return () => listeners.delete(fn);
}

function paint() {
  const result = applyAppearanceToDocument(config, mode);
  writeNativeMode(mode, result.background);
  void pushNativeAppearance(mode, result.background);
}

/**
 * 跟随系统：探测回来和缓存不一致才重画。
 * 不一致才重画还有个副作用值得记着——稳态下每次聚焦都不会把界面刷新一遍。
 */
export async function refreshSystemMode(): Promise<void> {
  if (config.mode !== "system") return;
  const hit = await probeSystemColorScheme();
  if (!hit) return;
  writeModeCache(hit);
  if (hit === mode) return;
  mode = hit;
  paint();
  for (const fn of listeners) fn(config, mode);
}

/** 设置页唯一的写入口：存盘、画上去、通知、交给原生外壳。 */
export function setAppearance(next: AppearanceConfig): void {
  config = next;
  saveAppearance(config);
  const previous = mode;
  mode = resolveMode(config.mode, readModeCache());
  paint();
  if (mode !== previous) void refreshSystemMode();
  for (const fn of listeners) fn(config, mode);
  if (config.mode === "system") void refreshSystemMode();
}

// 首帧：先按缓存亮起来，异步探测回来再校正。探测错了最多差一帧，不会停在错的上面。
paint();
if (config.mode === "system") void refreshSystemMode();
// 用户在系统设置里翻深浅色时，我们收不到推送，只能在他回到这个窗口时问一次。
if (typeof window !== "undefined") {
  window.addEventListener("focus", () => { void refreshSystemMode(); });
}
