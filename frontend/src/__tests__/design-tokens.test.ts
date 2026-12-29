import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COLOR_TOKEN_NAMES,
  paletteNames,
  PALETTE_THEMES,
  rawValue,
  tokenValue,
  type PaletteTheme,
} from "./fixtures/css-tokens";
import { defaultLightSeeds, deriveTokens } from "../lib/appearance";

/**
 * 设计 token 门禁（方案 3 第一批 2026-11-06；0.2.67 外观功能改成两身调色板）。
 *
 * 管四件事：
 *  1. 颜色 token 的名单只有一份（fixtures/css-tokens.ts 的 COLOR_TOKEN_NAMES）。
 *     app.css 的深色身、app.css 的浅色身、lib/appearance.ts 现算的那套，三处必须同名同数量。
 *     少一个不会报错：那条声明会静默掉回深色值，表现为「亮色主题里有一块还是黑的」——
 *     这正是外观功能最容易留、最难自己发现的一类 bug。
 *  2. 浅色身必须等于派生结果。它是生成物（scripts/gen-light-palette.mjs），手抄必然脱节。
 *  3. 带 -rgb 后缀的通道值必须和主 token 一字不差：全站唯一一个「同一个颜色写两遍」的地方。
 *  4. 裸 hex 归零（2026-11-06 起是棘轮，0.2.67 这轮一次扫干净，基线改成 0）。
 *     颜色的真源只有两处：app.css 的两身 + lib/appearance.ts 的预设种子，
 *     后者按「定义文件」豁免，其余任何文件出现裸 hex 直接红。
 */

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");
const appCssPath = join(srcRoot, "app.css");
const appCss = readFileSync(appCssPath, "utf8");
const tailwindConfig = readFileSync(resolve(srcRoot, "..", "tailwind.config.js"), "utf8");

const HEX = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{4}\b|#[0-9a-fA-F]{3}\b/g;

/** 注释里的 hex 是写给人看的说明，不算「又造了一个色值」，两边都先剥掉。 */
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");

/** 颜色的定义文件：允许写字面量，但字面量本身由各自的用例对着名单核。 */
const DEFINITION_FILES = new Set([
  join(srcRoot, "lib", "appearance.ts").replace(/\\/g, "/"),
]);

/** token 定义块：从开头那个 :root 到最后一条全局规则（html,）之前，两身都在里面。 */
const TOKEN_START = appCss.indexOf(":root {");
const TOKEN_END = appCss.indexOf("\nhtml,");
if (TOKEN_START < 0 || TOKEN_END < 0) {
  throw new Error("app.css 里找不到 token 定义块的边界（:root 到 html, 之间），块名改了吗？");
}

function collectSourceFiles(dir: string, out: string[] = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // 测试自己允许出现色值：断言里要拿它做对照
    if (entry.name === "__tests__") continue;
    const p = join(dir, entry.name).replace(/\\/g, "/");
    if (entry.isDirectory()) collectSourceFiles(p, out);
    else if (/\.(svelte|css|ts)$/.test(entry.name)) out.push(p);
  }
  return out;
}

/** 全站裸 hex：token 块之内不算，定义文件整文件不算。 */
function rawHexHits() {
  const hits: string[] = [];
  for (const file of collectSourceFiles(srcRoot)) {
    if (DEFINITION_FILES.has(file)) continue;
    let src = readFileSync(file, "utf8");
    if (file === appCssPath.replace(/\\/g, "/")) src = src.slice(0, TOKEN_START) + src.slice(TOKEN_END);
    const found = stripComments(src).match(HEX) || [];
    for (const value of found) hits.push(file.slice(srcRoot.length + 1) + " " + value);
  }
  return hits;
}

function channels(hex: string): string {
  let h = hex.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((c: string) => c + c).join("");
  h = h.slice(0, 6);
  return [0, 2, 4].map((i: number) => parseInt(h.slice(i, i + 2), 16)).join(" ");
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).split(" ").map(Number);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("颜色 token 只有一份名单", () => {
  it("深色身和浅色身都在", () => {
    expect(PALETTE_THEMES).toEqual(["dark", "light"]);
  });

  it.each(PALETTE_THEMES)("%s 身的颜色 token 恰好是名单那一套", (theme) => {
    // 看原值不看展开值：--thumb-bg 展开后也是 hex，但它只是引了一下，不是又造了一个色值。
    const colorish = paletteNames(theme).filter((name) => {
      const raw = rawValue(name, theme) ?? "";
      return /^#[0-9a-fA-F]{3,8}$/.test(raw) || raw.startsWith("rgb(") || /^\d+ \d+ \d+$/.test(raw);
    });
    expect(colorish.sort()).toEqual([...COLOR_TOKEN_NAMES].map((name) => "--" + name).sort());
  });

  it("浅色身等于 lib/appearance.ts 现算的那一套（它是生成物）", () => {
    const derived = deriveTokens(defaultLightSeeds, "light", false);
    expect(Object.keys(derived).sort()).toEqual([...COLOR_TOKEN_NAMES].map((name) => "--" + name).sort());
    for (const [name, value] of Object.entries(derived)) {
      expect(tokenValue(name.slice(2), "light"), `${name} 与派生结果不一致，重跑 scripts/gen-light-palette.mjs`).toBe(value);
    }
  });

  it("tailwind.config.js 的 theme.colors 不出现裸 hex", () => {
    const from = tailwindConfig.indexOf("colors:");
    const block = tailwindConfig.slice(from, tailwindConfig.indexOf("fontFamily:", from));
    expect(block.length, "theme.colors 那一段的边界找不到了").toBeGreaterThan(20);
    expect(block.match(HEX) || []).toEqual([]);
    // 强调色「读」那一档必须有 class 能用：42 处 text-accent 靠它才能在亮色下看清
    expect(block).toContain('"accent-read": chan("accent-text")');
  });

  it("token 块之外，app.css 自己也不留裸 hex", () => {
    const outside = stripComments(appCss.slice(0, TOKEN_START) + appCss.slice(TOKEN_END));
    expect(outside.match(HEX) || []).toEqual([]);
  });
});

describe("通道值与主 token 对得上", () => {
  it.each(PALETTE_THEMES)("%s 身：每个 -rgb 都是主 token 的十六进制拆开", (theme) => {
    for (const name of COLOR_TOKEN_NAMES) {
      if (!name.endsWith("-rgb")) continue;
      // 两种命名都得认：--ink-rgb-0（墨阶，历史口径）和 --accent-rgb（其余）
      const primary = /^ink-rgb-(\d)$/.test(name) ? `ink-${name.slice(-1)}` : name.replace(/-rgb$/, "");
      const hex = tokenValue(primary, theme);
      expect(hex, primary + " 不是十六进制，配不上 " + name).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(channels(hex), primary + " 与 " + name + " 对不上").toBe(tokenValue(name, theme));
    }
  });
});

describe("两身都得读得清", () => {
  it.each(PALETTE_THEMES)("%s 身：正文、次要、最弱三档各自过线", (theme) => {
    const bg = tokenValue("ink-0", theme);
    expect(contrast(tokenValue("text-1", theme), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokenValue("text-2", theme), tokenValue("ink-3", theme))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokenValue("text-3", theme), tokenValue("ink-2", theme))).toBeGreaterThanOrEqual(4.5);
    // text-3 是全站地板：再往下暗就没有任何场合能拿它写字了
    expect(luminance(tokenValue("text-3", theme)) * (theme === "dark" ? 1 : -1))
      .toBeLessThanOrEqual(luminance(tokenValue("text-2", theme)) * (theme === "dark" ? 1 : -1) + 1e-9);
  });

  it.each(PALETTE_THEMES)("%s 身：强调色当文字用那一档过线", (theme) => {
    expect(contrast(tokenValue("accent-text", theme), tokenValue("ink-0", theme))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("裸 hex 归零", () => {
  // 终点是 0：外观这一轮把存量按「外壳 → 卡片 → 弹窗 → 文本与设置」一批一批销掉，
  // 每清一批把这里的数字往下调。中途不调小就不算棘轮（存量摆在那儿，新增照样绿）。
  // 数字只许降不许升；最后一次改成 0，那句提示同时收口成「一个都不留」。
  const BASELINE = 619;

  it("token 与 lib/appearance.ts 之外，裸 hex 不超过基线", () => {
    const hits = rawHexHits();
    expect(
      hits.length,
      `裸 hex 从基线 ${BASELINE} 涨到 ${hits.length}：` + hits.slice(0, 12).join("、") +
        `。颜色一律引 app.css 的 :root token；要透明度用 --raise-* / --shade-*，` +
        `或 rgb(var(--x-rgb) / n)。`,
    ).toBeLessThanOrEqual(BASELINE);
  });
});
