import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 把 app.css 的 token 解回真实值。
 *
 * 2026-11-06 起全站颜色的唯一来源是 app.css 顶部那批 token，所以老断言从
 * :root 里读到的是 var(--ink-2) 这种名字，不再是 hex。直接放宽成 toBeTruthy
 * 等于把「这个颜色必须是这个值」这条约束扔了；这里把 var() 解一层，
 * 断言继续管真值，源码继续保持唯一来源。
 *
 * 0.2.67 外观功能加了第二块调色板（:root[data-theme="light"]），所以这里按选择器
 * 分成套读：同一支变量在两身里必然各有一份，合到一起读就会拿到「后写的那一身」，
 * 深色那 800 处断言会莫名其妙全亮。不存在的名字退回深色身 —— 浅色那一块只覆盖颜色，
 * 字号圆角间距这些还是从 :root 继承，断言拿 --sp-2 时不该报错。
 */

const here = dirname(fileURLToPath(import.meta.url));
const appCss = readFileSync(join(here, "..", "..", "app.css"), "utf8");

export type PaletteTheme = "dark" | "light";

/** 颜色 token 的完整名单：app.css 两身、lib/appearance.ts 的派生结果，三处必须是这一份。 */
export const COLOR_TOKEN_NAMES = [
  "ink-0", "ink-1", "ink-2", "ink-3", "ink-4", "ink-5",
  "ink-rgb-0", "ink-rgb-1", "ink-rgb-2", "ink-rgb-3", "ink-rgb-4", "ink-rgb-5",
  "line", "line-rgb", "line-soft", "line-soft-rgb", "line-strong",
  "text-1", "text-1-rgb", "text-2", "text-2-rgb", "text-3", "text-3-rgb",
  "accent", "accent-rgb", "accent-strong", "accent-ink", "accent-text", "accent-text-rgb",
  "accent-2", "accent-2-rgb", "danger", "danger-rgb", "success", "success-rgb",
  "warn", "warn-rgb", "info", "info-rgb",
  "danger-text", "warn-text", "success-text",
  "raise-1", "raise-2", "raise-3", "raise-4", "shade-1", "shade-2",
] as const;

interface RootBlock { selector: string; decls: Map<string, string> }

/** 按选择器收集 :root 家族：`:root {` 是深色出厂身，`:root[data-theme="light"] {` 是浅色身。 */
function rootBlocks(css: string): RootBlock[] {
  const out: RootBlock[] = [];
  for (const m of css.matchAll(/:root(?:\[[^\]]*\])?\s*\{/g)) {
    const from = (m.index ?? 0) + m[0].length;
    const to = css.indexOf("}", from);
    if (to < 0) continue;
    const decls = new Map<string, string>();
    for (const d of css.slice(from, to).matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      if (decls.has(d[1])) throw new Error("同一个 :root 块里定义了两次 " + d[1]);
      decls.set(d[1], d[2].trim());
    }
    out.push({ selector: m[0].replace(/\s*\{$/, "").trim(), decls });
  }
  return out;
}

/** 合并同一选择器的所有块：app.css 里除了顶部那一大块，卡片那一节还另开过一个 :root。 */
function merge(selectorOf: (selector: string) => boolean, label: string): Map<string, string> | null {
  const merged = new Map<string, string>();
  for (const block of rootBlocks(appCss)) {
    if (!selectorOf(block.selector)) continue;
    for (const [name, value] of block.decls) {
      if (merged.has(name)) throw new Error(label + " 里 " + name + " 定义了两次（分在两个 :root 块里也算两次）");
      merged.set(name, value);
    }
  }
  return merged.size ? merged : null;
}

const mergedDark = merge((selector) => selector === ":root", "深色身 :root");
if (!mergedDark) throw new Error("app.css 里找不到 :root 块");
// 明着收进一个非空的量：不然 declsFor 的返回类型里挂着 null，每个调用点都得 ! 一下。
const darkDecls: Map<string, string> = mergedDark;
const lightDecls = merge((selector) => selector.includes('data-theme="light"'), "浅色身 :root[data-theme]");

export const PALETTE_THEMES: PaletteTheme[] = lightDecls ? ["dark", "light"] : ["dark"];

function declsFor(theme: PaletteTheme): Map<string, string> {
  return theme === "light" && lightDecls ? lightDecls : darkDecls;
}

export function paletteNames(theme: PaletteTheme): string[] {
  return [...declsFor(theme).keys()];
}

/** 未经 var() 展开的原值：判断「这一支是不是颜色 token」要用它，展开后的 var(--ink-2) 也是 hex。 */
export function rawValue(raw: string, theme: PaletteTheme = "dark"): string | undefined {
  const name = raw.startsWith("--") ? raw : "--" + raw;
  return declsFor(theme).get(name);
}

export function resolveCssVar(value: string | undefined, theme: PaletteTheme = "dark"): string | undefined {
  if (value === undefined) return undefined;
  let out = value;
  for (let i = 0; i < 10 && out.includes("var(--"); i += 1) {
    out = out.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_all, name: string, fallback?: string) => {
      const hit = declsFor(theme).get(name) ?? darkDecls.get(name);
      // 运行期才存在的变量（--font-custom 由外观脚本写在 <html style> 上）按 CSS 自己的规矩退回兜底值。
      if (hit === undefined) {
        if (fallback === undefined) throw new Error("app.css 的 :root 里找不到 " + name);
        return fallback.trim();
      }
      return hit;
    });
  }
  if (out.includes("var(--")) throw new Error("变量嵌套超过 10 层，八成是自我引用了：" + value);
  return out.trim();
}

/** 名子带不带 `--` 都认：COLOR_TOKEN_NAMES 存的是裸名，读起来省得满屏加号。 */
export function tokenValue(raw: string, theme: PaletteTheme = "dark"): string {
  const name = raw.startsWith("--") ? raw : "--" + raw;
  const own = declsFor(theme).get(name) ?? darkDecls.get(name);
  if (own === undefined) throw new Error("app.css 的 :root 里找不到 " + name);
  return resolveCssVar(own, theme) as string;
}
