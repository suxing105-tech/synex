/**
 * 外观引擎（0.2.67 外观功能第一批）。
 *
 * 这里只放「纯算」的部分：种子色 → 整套 CSS 变量。不引 svelte、不碰 DOM 写入以外的东西，
 * 因为它同时被两处用：设置页（运行期改一下立刻生效）和 index.html 的首帧脚本
 * src/appearance-init.ts（bundle 还没解析完就得把颜色定下来，否则亮色主题下会先闪一帧深色）。
 *
 * 三条设计口径：
 * 1. 用户只挑三颗种子色（背景 bg / 前景 fg / 强调 accent），墨阶、分隔线、文本档位、
 *    海拔这些全部由公式派生。手挑 40 个颜色没人调得动，而且一改就互相脱节。
 * 2. 对比度是算出来的，不是挑出来的：text-2 / text-3 从 fg 往 bg 混，混到「刚好还在
 *    WCAG 4.5:1 以上」为止。设计档（0.35 / 0.45）只是上限，压不住对比度就自动收。
 *    这条是亮色主题能开的唯一前提 —— 深色那套手挑的灰值搬到白底上全部不及格。
 * 3. 出厂默认的深色配置不写内联变量，直接吃 app.css 的 :root。默认外观一个像素都不动。
 */

export type ColorMode = "system" | "dark" | "light";
export type PaletteName = "dark" | "light";

export interface PaletteSeeds {
  bg: string;
  fg: string;
  accent: string;
}

export interface CustomFontRef {
  id: string;
  label: string;
}

export interface AppearanceConfig {
  mode: ColorMode;
  preset: string;
  /** 两套种子：颜色模式决定用哪一套。预设一次给两套，切模式不用重挑颜色。 */
  palettes: Record<PaletteName, PaletteSeeds>;
  highContrast: boolean;
  font: CustomFontRef | null;
}

/** 主题预设：每套都带深/浅两个身位，id 稳定写进 localStorage，不许改。 */
export interface ThemePreset {
  id: string;
  label: string;
  description: string;
  palettes: Record<PaletteName, PaletteSeeds>;
}

export const themePresets: ThemePreset[] = [
  {
    id: "seekx-dark",
    label: "默认深色",
    description: "出厂那套：墨黑底、朱红点缀",
    palettes: {
      dark: { bg: "#0e0e10", fg: "#f4f4f5", accent: "#f24e4e" },
      light: { bg: "#ffffff", fg: "#1f2328", accent: "#f24e4e" },
    },
  },
  {
    id: "slate",
    label: "冷蓝",
    description: "偏蓝灰的冷调，长时间看不刺眼",
    palettes: {
      dark: { bg: "#0f1216", fg: "#e8edf2", accent: "#58a6ff" },
      light: { bg: "#f6f8fa", fg: "#16202b", accent: "#0a66c2" },
    },
  },
  {
    id: "paper",
    label: "暖纸白",
    description: "暖色纸感，强调色偏朱橙",
    palettes: {
      dark: { bg: "#171310", fg: "#f4efe6", accent: "#e0724a" },
      light: { bg: "#fffdf8", fg: "#2a241d", accent: "#c2512b" },
    },
  },
  {
    id: "mist",
    label: "雾灰",
    description: "中性灰，强调色压暗一档",
    palettes: {
      dark: { bg: "#16161a", fg: "#f1f1f4", accent: "#f26d72" },
      light: { bg: "#f7f7f8", fg: "#22222a", accent: "#c92a2f" },
    },
  },
];

export const defaultPreset = themePresets[0];

export const defaultAppearance: AppearanceConfig = {
  // 默认跟随系统：这一版之前只有深色，升级后不该继续把人按在深色上。
  mode: "system",
  preset: defaultPreset.id,
  palettes: structuredClone(defaultPreset.palettes),
  highContrast: false,
  font: null,
};

export const APPEARANCE_STORAGE_KEY = "seekx.appearance.v1";
/** 上一次「跟随系统」解析出的实际模式：首帧靠它，异步探测回来之后再校正。 */
export const SYSTEM_MODE_CACHE_KEY = "seekx.appearance.system-mode";
/** 给 Rust 冷启动用的镜像键（同一个 storage，值只是 "dark"/"light"）。 */
export const NATIVE_MODE_CACHE_KEY = "seekx.appearance.native-mode";

export const CUSTOM_FONT_FAMILY = "SeekX Custom";

/* ---------- 颜色数学 ---------- */

export function parseHexColor(value: string): [number, number, number] | null {
  const raw = value.trim();
  const m = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(raw);
  if (!m) return null;
  let hex = raw.slice(1);
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

export function toHexColor(rgb: [number, number, number]): string {
  return "#" + rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("");
}

/** 收成六位小写：#fff 和 #ffffff 在 localStorage 里可能是两种写法，派生结果必须一致。 */
export function normalizeHexColor(hex: string): string {
  const rgb = parseHexColor(hex);
  return rgb ? toHexColor(rgb) : hex;
}

/** 从 from 往 to 混，t=0 是 from，t=1 是 to（直接在 sRGB 上混，和肉眼预期一致）。 */
export function mixColor(from: string, to: string, t: number): string {
  const a = parseHexColor(from);
  const b = parseHexColor(to);
  if (!a || !b) return from;
  const k = Math.min(1, Math.max(0, t));
  return toHexColor([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
}

function channelLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** WCAG 相对亮度，0（全黑）到 1（全白）。 */
export function relativeLuminance(hex: string): number {
  const rgb = parseHexColor(hex);
  if (!rgb) return 0;
  return 0.2126 * channelLinear(rgb[0]) + 0.7152 * channelLinear(rgb[1]) + 0.0722 * channelLinear(rgb[2]);
}

/** WCAG 对比度：1 到 21。 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------- 派生 ---------- */

/** 墨阶六档的混合比例（%）：0 就是底色本身，越大越靠上层。 */
const INK_STOPS = [0, 3, 6.5, 11, 16, 21];
const LINE_STOP = 14;
const LINE_SOFT_STOP = 10;

/** 语义色按深浅各给一份：深色那套是给暗底看的柔色，白底上全部不及格。 */
const SEMANTIC: Record<PaletteName, Record<string, string>> = {
  dark: { "accent-2": "#f472b6", danger: "#fb7185", success: "#34d399", warn: "#fbbf24", info: "#93c5fd" },
  light: { "accent-2": "#d6409f", danger: "#cf222e", success: "#1a7f37", warn: "#9a6700", info: "#0550ae" },
};

/** 海拔：深色往白里抬，亮色往黑里压，方向反了就没有「比所在面亮一点」这件事。 */
const RAISE: Record<PaletteName, number[]> = {
  dark: [4, 7, 11, 18],
  light: [3, 5, 8, 14],
};

/**
 * 「同一族颜色的淡底上写这一族的字」那一档地板，数值是全站 background 写法实测出来的：
 * accent 那批 chip / 选中标记最深用到 24%（弹窗主按钮 hover），文本阅读器的告警条是 26% 的琥珀底，
 * 语义色标签一般 16%，danger 那批按钮底只到 14%。
 * 不看 border-color / box-shadow 里那几档 38~45%：那些地方不显字，把它们当底会把红字一路压成黑色，
 * 换来的是界面上再没有一颗读得出颜色的强调色文字。
 * 导出是给 palette-contrast-pairs.test.ts 共用的：闸和引擎必须用同一个数，否则一边算得过、一边算不过。
 */
export const TEXT_TINT_FLOOR: Record<string, number> = { accent: 0.24, danger: 0.14, warn: 0.26, success: 0.16 };

/** 文本两档的设计上限：再淡就该看不清了，实际值由对比度往下收。 */
const TEXT_DESIGN = { normal: [0.35, 0.45], hc: [0.2, 0.3] } as const;

/**
 * 从 fg 往 bg 混，取「压在 floor 上仍满足 ratio」的最大混入比例。
 * 设计档能过就直接用设计档；过不了就二分往回收，收到 0（也就是 fg 本身）为止。
 */
function readableMix(fg: string, bg: string, floor: string, designed: number, ratio: number): number {
  if (contrastRatio(mixColor(fg, bg, designed), floor) >= ratio) return designed;
  let lo = 0;
  let hi = designed;
  if (contrastRatio(fg, floor) < ratio) return 0;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(mixColor(fg, bg, mid), floor) >= ratio) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * 一个颜色当文字/图标用：压在 floor 上不够清楚就往 fg 方向混，最多 60%，再不行退回正文色。
 * 名字不再叫 accent：同一把尺子还要管琥珀、品红、绿这三颗语义色，它们在界面上同样是以
 * 「文字」出现的（状态标签、错误提示、完成徽标），不是只有强调色会被这样用。
 */
/** 一档 0.015：往正文色方向收的最小刻度，收满 40 档是 60%。 */
const TEXT_STEP = 0.015;

function colorAsText(color: string, fg: string, floor: string, ratio: number): string {
  if (contrastRatio(color, floor) >= ratio) return color;
  for (let step = 1; step <= 40; step += 1) {
    if (contrastRatio(mixColor(color, fg, step * TEXT_STEP), floor) < ratio) continue;
    // 过线之后再多走一档。地板那颗 ink-2 在出厂 CSS 和派生结果里不是同一颗（两条口径差几/255，
    // 见 appearance-engine 那条「肉眼同一档」），刚好压在 4.5 上的那一档会在那颗差一点的上掉到
    // 4.49。多一档看不出来，但它保证「配对闸算得过」和「引擎算得过」是同一颗值。
    return mixColor(color, fg, Math.min(0.6, (step + 1) * TEXT_STEP));
  }
  return fg;
}

/**
 * 实心按钮上那行字的颜色：先在 bg / fg 里挑压得住纯色底的一档，再往「更极端」的方向收，
 * 收到它在常态底和 hover 底上都够 4.5 为止。hover 那档（--accent-strong）比常态底深一档，
 * 浅色身按常态底算出来的正文色压在它上面只剩 3.6——鼠标一放上去就看不清，而这正是全站
 * 最主要的按钮。深色身第一次检查就过（t=0），值不变。
 */
function readableInkOn(fillA: string, fillB: string, candidate: string, mode: PaletteName): string {
  if (contrastRatio(candidate, fillA) >= 4.5 && contrastRatio(candidate, fillB) >= 4.5) return candidate;
  // 往哪边收不看深浅身，看这颗字本身比实心块亮还是暗：比它亮就再往白收、比它暗就再往黑收。
  // 只有这个方向的对比度是单调上升的；按 mode 挑极端色在深色身会挑错方向（深色身那颗字是墨底，
  // 往白收是往实心块里钻），只是出厂那身第一次检查就过、走不到这一步，才一直没露出来。
  const extreme = relativeLuminance(candidate) > relativeLuminance(fillA) ? "#ffffff" : "#000000";
  const ok = (t: number): boolean =>
    contrastRatio(mixColor(candidate, extreme, t), fillA) >= 4.5 &&
    contrastRatio(mixColor(candidate, extreme, t), fillB) >= 4.5;
  if (!ok(1)) return extreme;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i += 1) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  return mixColor(candidate, extreme, hi);
}

/**
 * 种子色 → 全套颜色 token。返回的键带 `--`，可以直接 setProperty。
 * 少一个键都会让 app.css 里那条声明掉回出厂深色值，所以这份名单就是契约，
 * design-tokens.test.ts 拿它和 :root[data-theme="light"] 静态那份对账。
 */
export function deriveTokens(seeds: PaletteSeeds, mode: PaletteName, highContrast: boolean): Record<string, string> {
  const bg = normalizeHexColor(seeds.bg);
  const fg = normalizeHexColor(seeds.fg);
  const accent = normalizeHexColor(seeds.accent);
  const ratio = highContrast ? 7 : 4.5;
  const out: Record<string, string> = {};

  const inks = INK_STOPS.map((stop) => mixColor(bg, fg, stop / 100));
  const text2 = mixColor(fg, bg, readableMix(fg, bg, inks[3], highContrast ? TEXT_DESIGN.hc[0] : TEXT_DESIGN.normal[0], ratio));
  const text3 = mixColor(fg, bg, readableMix(fg, bg, inks[2], highContrast ? TEXT_DESIGN.hc[1] : TEXT_DESIGN.normal[1], ratio));
  // 高对比度把两道分隔线各提一档，但顶多提到 --line-strong（= ink-5，21%）以下：
  // 第一版给的是 +8，22% 已经越过 21%，于是「默认分隔线」比「强分隔线」还强，层级反过来。
  const line = mixColor(bg, fg, (highContrast ? 19 : LINE_STOP) / 100);
  const lineSoft = mixColor(bg, fg, (highContrast ? 15 : LINE_SOFT_STOP) / 100);
  // 强调色当文字用的那一档，地板跟 --text-3 同一口径：对着 ink-2（输入框、卡片页脚那一档抬起面）算，
  // 不是只对着 ink-0。第一版只算 ink-0，默认浅色那身算出 #c84546 —— 压在白底 4.78 看着过线，
  // 压到 ink-2 上只剩 4.22，界面上就是「浅色主题里红字发飘」。深色身 ink-2 有 4.78，一颗不动。
  // 地板按「自家淡底压在 ink-2 上」那一档算，不按素面 ink-2：标签、选中标记这类 chip 的底是
  // rgb(var(--accent-rgb) / 12~22%)，自家色已经把地面拉向强调色本身。只按素面算会给出
  // 「对着 ink-2 够 4.5、压进自家淡底只剩 3.6」的红字，两身都这样，浅色身更难看了些。
  const accentText = colorAsText(accent, fg, mixColor(inks[2], accent, TEXT_TINT_FLOOR.accent), highContrast ? ratio : 4.5);
  const accentStrong = mode === "light" ? mixColor(accent, "#000000", 0.12) : mixColor(accent, "#ffffff", 0.2);
  const accentInk = readableInkOn(accent, accentStrong, contrastRatio(accent, bg) > contrastRatio(accent, fg) ? bg : fg, mode);

  const put = (name: string, value: string, withChannels = true) => {
    out[`--${name}`] = value;
    if (withChannels) out[`--${name}-rgb`] = channelsOf(value);
  };
  // 墨阶的通道值叫 --ink-rgb-N（不是 --ink-N-rgb）：这是 app.css 和 tailwind 里既有的名字，
  // 派生那套必须跟着它写，否则亮色主题下 bg-surface/20 这类透明度用法会找不到变量。
  inks.forEach((value, index) => {
    out[`--ink-${index}`] = value;
    out[`--ink-rgb-${index}`] = channelsOf(value);
  });
  out["--line"] = line;
  out["--line-rgb"] = channelsOf(line);
  out["--line-soft"] = lineSoft;
  out["--line-soft-rgb"] = channelsOf(lineSoft);
  out["--line-strong"] = inks[5];
  put("text-1", fg);
  put("text-2", text2);
  put("text-3", text3);
  put("accent", accent);
  put("accent-strong", accentStrong, false);
  put("accent-ink", accentInk, false);
  put("accent-text", accentText);
  for (const [name, value] of Object.entries(SEMANTIC[mode])) put(name, value);
  // 语义色当文字用的那一档，和 --accent-text 同一把尺子、同一口径的地板（自家 26% 淡底压在 ink-2 上）。
  // 深色身算出来与种子色同值（那套柔色本来就是给暗底调的，压自家淡底也够线），只有浅色身收深一档。
  // info 不入这一档：它在两身的素面和自家淡底上都已经够线，多一颗没人用的 token 只是多一处歧义。
  for (const name of ["danger", "warn", "success"])
    put(name + "-text", colorAsText(SEMANTIC[mode][name], fg, mixColor(inks[2], SEMANTIC[mode][name], TEXT_TINT_FLOOR[name]), highContrast ? ratio : 4.5), false);
  RAISE[mode].forEach((percent, index) => {
    out[`--raise-${index + 1}`] = (mode === "light" ? "rgb(0 0 0 / " : "rgb(255 255 255 / ") + percent + "%)";
  });
  out["--shade-1"] = "rgb(0 0 0 / 35%)";
  out["--shade-2"] = "rgb(0 0 0 / 50%)";
  return out;
}

function channelsOf(hex: string): string {
  const rgb = parseHexColor(hex);
  if (!rgb) return "0 0 0";
  return rgb.join(" ");
}

/** app.css 里的浅色静态调色板必须和这份派生结果一字不差，两边都由这条派生生成。 */
export const defaultLightSeeds = defaultPreset.palettes.light;
export const defaultDarkSeeds = defaultPreset.palettes.dark;

/* ---------- 配置读写 ---------- */

const MODES: ColorMode[] = ["system", "dark", "light"];

function isSeeds(value: unknown): value is PaletteSeeds {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.bg === "string" && !!parseHexColor(v.bg)
    && typeof v.fg === "string" && !!parseHexColor(v.fg)
    && typeof v.accent === "string" && !!parseHexColor(v.accent);
}

/** 把任何来历不明的对象收成一份可用配置；坏字段退回默认，不整份作废。 */
export function normalizeAppearance(raw: unknown): AppearanceConfig {
  const fallback = structuredClone(defaultAppearance);
  if (!raw || typeof raw !== "object") return fallback;
  const value = raw as Record<string, unknown>;
  const mode = MODES.includes(value.mode as ColorMode) ? (value.mode as ColorMode) : fallback.mode;
  const preset = themePresets.some((entry) => entry.id === value.preset)
    ? (value.preset as string) : fallback.preset;
  const palettes = { ...fallback.palettes };
  const stored = value.palettes;
  if (stored && typeof stored === "object") {
    const storedPalettes = stored as Record<string, unknown>;
    for (const name of ["dark", "light"] as PaletteName[]) {
      if (isSeeds(storedPalettes[name])) palettes[name] = storedPalettes[name] as PaletteSeeds;
    }
  }
  const font = isFontRef(value.font) ? { id: String(value.font.id), label: String(value.font.label) } : null;
  return {
    mode,
    preset,
    palettes,
    highContrast: value.highContrast === true,
    font,
  };
}

function isFontRef(value: unknown): value is CustomFontRef {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(v.id)
    && typeof v.label === "string" && v.label.length > 0 && v.label.length <= 80;
}

export function readModeCache(): PaletteName | null {
  try {
    const hit = localStorage.getItem(SYSTEM_MODE_CACHE_KEY);
    return hit === "dark" || hit === "light" ? hit : null;
  } catch { return null; }
}

export function writeModeCache(mode: PaletteName) {
  try { localStorage.setItem(SYSTEM_MODE_CACHE_KEY, mode); } catch { /* 隐私模式下写不进去，不影响本帧 */ }
}

export function readNativeMode(): { mode: PaletteName; bg: string } | null {
  try {
    const raw = localStorage.getItem(NATIVE_MODE_CACHE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { mode?: unknown; bg?: unknown };
    if (value.mode !== "dark" && value.mode !== "light") return null;
    if (typeof value.bg !== "string" || !parseHexColor(value.bg)) return null;
    return { mode: value.mode, bg: value.bg };
  } catch { return null; }
}

export function writeNativeMode(mode: PaletteName, bg: string) {
  try { localStorage.setItem(NATIVE_MODE_CACHE_KEY, JSON.stringify({ mode, bg })); } catch { /* 同上 */ }
}

/** 跟随系统还没探测回来时，先按深色亮起来 —— 和窗口底色、出厂 :root 一致，不会闪。 */
export function resolveMode(mode: ColorMode, systemMode: PaletteName | null): PaletteName {
  if (mode !== "system") return mode;
  return systemMode ?? "dark";
}

export function seedsFor(config: AppearanceConfig, mode: PaletteName): PaletteSeeds {
  return config.palettes[mode];
}

export interface AppearanceVars {
  /** data 属性：app.css 与组件靠它选分支（亮色的海拔方向、自定义字体的字重合成都在这儿）。 */
  attrs: Record<string, string>;
  /** 要写在 <html style> 上的变量。出厂深色配置下是空表：一个像素都不动。 */
  vars: Record<string, string>;
  /** 这一帧真正生效的底色，Rust 的窗口底色拿它当参数。 */
  background: string;
  mode: PaletteName;
}

/** 出厂默认（默认深色预设、不高对比、不挂自定义字体）时不写任何内联变量。 */
export function isFactoryDark(config: AppearanceConfig, mode: PaletteName): boolean {
  if (config.highContrast || config.font) return false;
  if (config.preset !== defaultPreset.id) return false;
  if (mode !== "dark") return false;
  const seeds = config.palettes.dark;
  return seeds.bg === defaultDarkSeeds.bg && seeds.fg === defaultDarkSeeds.fg && seeds.accent === defaultDarkSeeds.accent;
}

/** 这套变量名是「内联那一层」的全部覆盖面，回出厂时要逐条擦干净。 */
export const APPEARANCE_VAR_NAMES: string[] = [
  ...Object.keys(deriveTokens(defaultDarkSeeds, "dark", false)),
  "--font-custom",
];

export function loadAppearance(): AppearanceConfig {
  try {
    return normalizeAppearance(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) || "null"));
  } catch {
    return structuredClone(defaultAppearance);
  }
}

export function saveAppearance(config: AppearanceConfig): void {
  try { localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(config)); } catch { /* 存不下只影响下次开机 */ }
}

/**
 * 把一套配置写到 <html> 上：属性走 data-*，颜色走内联变量。
 * 先逐条 removeProperty 再写：从自定义色回出厂时，出厂那一档是「什么都不写」，
 * 不擦的话上一套内联值会一直盖着 :root，表现为「重置按钮没反应」。
 */
export function applyAppearanceToDocument(config: AppearanceConfig, mode: PaletteName): AppearanceVars {
  const result = appearanceVars(config, mode);
  const root = document.documentElement;
  root.removeAttribute("data-theme");
  root.removeAttribute("data-hc");
  root.removeAttribute("data-font");
  for (const [name, value] of Object.entries(result.attrs)) root.setAttribute(name, value);
  for (const name of APPEARANCE_VAR_NAMES) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(result.vars)) root.style.setProperty(name, value);
  return result;
}

/**
 * 只换「界面字体」那一项，其余原样。
 *
 * 为什么不直接在组件里写 `setAppearance({ ...config, font })`：字体写法闸
 * （font-vocabulary.test.ts）扫的是 .svelte 与 .css 全文，对象字面量里的 `font:`
 * 会被它当成 CSS 的 font 简写报出来。那道闸管的是样式写法，不该为一段 JS 开口子，
 * 所以把这个键挪进 .ts 里写一次，两边都干净。
 */
export function withFont(config: AppearanceConfig, font: CustomFontRef | null): AppearanceConfig {
  return { ...config, font };
}
export function appearanceVars(config: AppearanceConfig, mode: PaletteName): AppearanceVars {
  const seeds = seedsFor(config, mode);
  const factory = isFactoryDark(config, mode);
  const attrs: Record<string, string> = { "data-theme": mode };
  if (config.highContrast) attrs["data-hc"] = "on";
  if (config.font) attrs["data-font"] = "custom";
  const vars = factory ? {} : deriveTokens(seeds, mode, config.highContrast);
  if (config.font) vars["--font-custom"] = '"' + CUSTOM_FONT_FAMILY + '"';
  return { attrs, vars, background: seeds.bg, mode };
}
