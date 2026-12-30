import { expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { PALETTE_THEMES, resolveCssVar, type PaletteTheme } from "./fixtures/css-tokens";
import { TEXT_TINT_FLOOR } from "../lib/appearance";

/**
 * 淡底配对闸：一条规则里「自己的字」压在「自己的底」上，两身都要够 4.5:1。
 *
 * 为什么现有的对比度闸抓不到这一类：appearance-engine / target-size-contrast 都是拿
 * 素面 token 两两对算（text-3 压 ink-2、accent-text 压 ink-0 等）。界面上真正难的那批底
 * 不在那批素面值里：chip 的底是 rgb(var(--accent-rgb) / 12~22%)、状态标签的底是
 * rgb(var(--warn-rgb) / 26%)，自家色已经把地面拉向它自己。红字对着 ink-2 算够 4.78，
 * 压进 22% 红淡底只剩 3.6，两身都这样，浅色身更难看。深色身那笔红字债就是这轮还的。
 *
 * 所以这里不念源码也不挑样本：把 app.css 两身 :root 当调色板，把每个 .svelte 的
 * style 块和 app.css 全部过一遍 postcss，凡是同一条规则里既写了 color 又写了
 * background，就按各自身解成实色、把半透明底合成到 --ink-1 上，按 WCAG 公式实算。
 * 数值由这条闸负责，眼睛只负责好不好看。
 */

type Rgba = [number, number, number, number];

/** CSS 关键字色：源码里只用到这两颗，其余关键字一律算量不到，进名单钉上限。 */
const NAMED_COLORS: Record<string, Rgba> = {
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
};

/**
 * 结构上量不出配对的写法，逐条说明为什么不算违规：
 *  - inherit / currentColor：字色来自父级，本条规则里读不到颜色；
 *  - transparent / none / initial / unset：这一条压根没打算显字；
 *  - gradient(...) / url(...)：底色不是一个颜色，两两配对这件事不成立。
 * 跳过不等于放过：这些都记进量不到名单并钉住条数上限，新增就得进来看一眼。
 */
const UNMEASURABLE = /(?:inherit|currentColor|transparent|initial|unset)/i;

/** 底这一侧：写成没有底（图标按钮、悬浮按钮的常态）就不构成配对，直接跳过，不记名单。 */
const NO_PLATE = /gradient\(|url\(|\b(?:none|transparent)\b/i;

/** 解一条颜色声明：token 链交给 css-tokens 那个唯一解压器，这里只负责认字面量。 */
function parseColor(value: string, theme: PaletteTheme): Rgba | null {
  if (/^--[\w-]+$/.test(value.trim())) value = "var(" + value.trim() + ")";
  let text: string;
  try {
    text = resolveCssVar(value, theme) ?? "";
  } catch {
    return null;
  }
  text = text.trim();
  const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    if (h.length === 6) h += "ff";
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
      parseInt(h.slice(6, 8), 16) / 255,
    ];
  }
  const named = NAMED_COLORS[text.toLowerCase()];
  if (named) return named;
  const fn = text.match(/^rgba?\(([^)]*)\)$/i);
  if (!fn) return null;
  const rgb: number[] = [];
  let alpha = 1;
  for (const part of fn[1].split(/[\s,/]+/).filter(Boolean)) {
    const isPercent = part.endsWith("%");
    const num = Number(part.slice(0, isPercent ? -1 : undefined));
    if (!isFinite(num)) return null;
    if (rgb.length < 3) rgb.push(isPercent ? Math.round(num * 2.55) : num);
    // 斜杠后面的百分号是百分数：rgb(... / 22%) 是 0.22，不是 22。这一处写错，
    // 全站淡底会全被当成不透明实色，配对算出来一片假绿。
    else alpha = isPercent ? num / 100 : num;
  }
  if (rgb.length < 3) return null;
  return [rgb[0], rgb[1], rgb[2], Math.min(1, Math.max(0, alpha))];
}

const channelLum = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const lum = (c: Rgba): number =>
  0.2126 * channelLum(c[0]) + 0.7152 * channelLum(c[1]) + 0.0722 * channelLum(c[2]);
const ratio = (a: Rgba, b: Rgba): number => {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
/** top 半透明地压在 bottom 上之后的实色。 */
const over = (top: Rgba, bottom: Rgba): Rgba => [
  Math.round(top[0] * top[3] + bottom[0] * (1 - top[3])),
  Math.round(top[1] * top[3] + bottom[1] * (1 - top[3])),
  Math.round(top[2] * top[3] + bottom[2] * (1 - top[3])),
  1,
];

/** 全站界面源码（测试目录不算：断言里要写这些色值，扫进来就是自己抓自己）。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "assets") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith(".svelte")) out.push(p);
  }
  return out;
}

function styleBlocks(file: string): string {
  const src = readFileSync(file, "utf8");
  const blocks: string[] = [];
  for (const m of src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) blocks.push(m[1]);
  return blocks.join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
}

const SOURCES: Array<{ file: string; css: string }> = [
  { file: "app.css", css: readFileSync("src/app.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "") },
];
/** 登记名单写的是 src 下面的相对路径、正斜杠；Windows 的 readdirSync 给的是 src\ 加反斜杠。 */
const rel = (p: string): string => p.replace(/\\/g, "/").replace(/^src\//, "");
for (const path of walk("src")) SOURCES.push({ file: rel(path), css: styleBlocks(path) });

/**
 * 压在图片上的玻璃：底板是写死的深色半透明（--shade-1/-2 就是固定的黑 alpha，两身同一颗），
 * 底下是用户那张图，不是界面底。按 --ink-1 合成会把一张照片当成一块浅灰面板，于是浅色身
 * 算出白字压 50% 黑等于 3.6，这个数在界面上根本不存在：图片亮的时候它是 8:1。
 * 登记口径：整条规则两端都不跟着主题翻面（写死的深色 alpha 加固定亮字），逐条写清是哪块玻璃。
 */
const MEDIA_SCRIM: Array<{ file: string; selector: string; why: string }> = [
  { file: "components/ImageCompare.svelte", selector: ".label", why: "对比视图左上角那枚文件名，两半都是用户的图" },
  { file: "components/VideoCompare.svelte", selector: ".label", why: "同上，视频对比那一枚" },
  { file: "components/ImageCompare.svelte", selector: ".divider span", why: "拖缝正中那颗比例读数，压在两张图交界上" },
  { file: "components/VideoCompare.svelte", selector: ".divider span", why: "同上，视频对比那颗" },
  { file: "components/Feed.svelte", selector: ".feed-to-top", why: "缩略图流右下角那颗「回到顶部 / 回到刚才的位置」：两端都不跟主题翻面（写死的 --shade-2 黑玻璃 + 固定亮字 #f4f4f5），底下是用户那张缩略图不是界面底。按 --ink-1 合成量到 3.79，界面上图一暗就有 8:1、最坏的纯白图也有 3.56，过的是图标那条 3:1 地板（1.4.11），不是正文的 4.5" },
];

/**
 * WCAG 1.4.3 原文就把非活动状态的组件排除在对比度要求之外：禁用态只要比可用态弱一档
 * 就合格，不需要够 4.5。目前落在这条下面的是蒙版编辑器右上角那颗禁用胶囊。
 */
const DISABLED = /:disabled|\[disabled[^\]]*\]|\.is-disabled\b/;

const key = (file: string, selector: string): string =>
  file + " :: " + selector.replace(/\s+/g, " ").trim();

// 淡底那一档不在这里另写一份数字：取 lib/appearance.ts 的 TEXT_TINT_FLOOR，闸和引擎同一个数。

it("两身配对：同一条规则里的字压在自己的底上，深浅两身都够 4.5:1", () => {
  const violations: string[] = [];
  const unmeasurable = new Set<string>();
  const scrimHits = new Set<string>();
  let audited = 0;

  for (const source of SOURCES) {
    const root = postcss.parse(source.css, { from: source.file });
    root.walkRules((rule) => {
      let color: string | null = null;
      let background: string | null = null;
      rule.walkDecls((decl) => {
        const prop = decl.prop.toLowerCase();
        if (prop === "color") color = decl.value;
        else if (prop === "background" || prop === "background-color") background = decl.value;
      });
      if (color === null || background === null) return;
      if (NO_PLATE.test(background)) return;
      const id = key(source.file, rule.selector);
      const pair = id + " :: " + color + " / " + background;
      if (UNMEASURABLE.test(color) || UNMEASURABLE.test(background)) {
        unmeasurable.add(pair);
        return;
      }
      let worst = Infinity;
      let worstTheme = "";
      for (const theme of PALETTE_THEMES) {
        const ink = parseColor(color as string, theme);
        const plate0 = parseColor(background as string, theme);
        const page = parseColor("var(--ink-1)", theme);
        if (!ink || !plate0 || !page) {
          unmeasurable.add(pair);
          return;
        }
        const plate = over(plate0, page);
        audited += 1;
        const r = ratio(over(ink, plate), plate);
        if (r < worst) {
          worst = r;
          worstTheme = theme;
        }
      }
      if (worst >= 4.5) return;
      if (DISABLED.test(rule.selector)) return;
      if (MEDIA_SCRIM.some((entry) => key(entry.file, entry.selector) === id)) {
        scrimHits.add(id);
        return;
      }
      violations.push(worst.toFixed(2) + " [" + worstTheme + "] " + id + " :: c=" + color + " bg=" + background);
    });
  }

  // 闸自己也要证明自己真的量到了东西：解析一旦失效（改了 style 块写法、改了 token 读法），
  // 上面那个循环会安静地量到 0 条然后全绿。
  expect(audited, "实际配对数掉到这个数，说明解析没跑起来").toBeGreaterThan(300);
  const unused = MEDIA_SCRIM.filter((entry) => !scrimHits.has(key(entry.file, entry.selector)));
  expect(unused, "登记在册的压图玻璃已经不违规了，删掉条目，别留歧义").toEqual([]);
  expect(unmeasurable.size, "量不到的条数涨了，进来逐条看一眼：" + [...unmeasurable].sort().join("\n")).toBeLessThanOrEqual(26);
  expect(violations.sort((a, b) => Number(a.split(" ")[0]) - Number(b.split(" ")[0])).join("\n")).toBe("");
});

/**
 * 语义色直接当文字用是这批债的根：danger / warn / success 是给块用的（实心徽标、进度条、
 * 描边），当文字压在任何底上都不够线。要显字只能走派生出来的那一档。2026-12-29 这轮把
 * 44 处收干净，现全站 0 处，这里钉住不许复发。
 */
it("语义色不许直接当文字用，只能走 -text 那一档", () => {
  const offenders: string[] = [];
  for (const source of SOURCES) {
    postcss.parse(source.css, { from: source.file }).walkRules((rule) => {
      rule.walkDecls((decl) => {
        if (decl.prop.toLowerCase() !== "color") return;
        if (/^var\(--(?:danger|warn|success)\)$/.test(decl.value.trim()))
          offenders.push(source.file + " :: " + rule.selector + " :: " + decl.value);
      });
    });
  }
  expect(offenders.join("\n")).toBe("");
});

/**
 * 三颗语义文字色加红字那一档，存在的理由就是压得住自家淡底，那就把它钉成定义：
 * 素面 ink-0/1/2 够线，压在最深那档自家淡底（合成到 ink-2 上）也够线。
 * 深色身这三颗算出来与种子色同值（那套柔色本来就是给暗底调的），浅色身收深一档。
 */
it("语义文字色压得住素面底，也压得住自家淡底", () => {
  for (const theme of PALETTE_THEMES) {
    for (const name of ["accent", "danger", "warn", "success"]) {
      const text = parseColor("var(--" + name + "-text)", theme);
      const seed = parseColor("var(--" + name + ")", theme);
      expect(text, theme + " 身缺 --" + name + "-text").not.toBeNull();
      expect(seed, theme + " 身缺 --" + name).not.toBeNull();
      if (!text || !seed) continue;
      for (const surface of ["--ink-0", "--ink-1", "--ink-2"]) {
        const bg = parseColor(surface, theme) as Rgba;
        expect(ratio(text, bg), theme + " 身 --" + name + "-text 压在 " + surface + " 上").toBeGreaterThanOrEqual(4.5);
      }
      const ink2 = parseColor("var(--ink-2)", theme) as Rgba;
      const floor = TEXT_TINT_FLOOR[name];
      const tint = over([seed[0], seed[1], seed[2], floor], ink2);
      expect(
        ratio(text, tint),
        theme + " 身 --" + name + "-text 压在 " + floor * 100 + "% 自家淡底上",
      ).toBeGreaterThanOrEqual(4.5);
    }
  }
});