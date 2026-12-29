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

/**
 * 两身必须同值的几处（0.2.67 外观这轮逐条定性）。棘轮要归零，但这几处不是「还没来得及换 token」，
 * 是换了就坏。准入只有三条，每条都得在这儿写清为什么：
 *  A 画布像素语义 —— 这个色是给像素/给模型看的，不是给人看的界面（外扩的灰、蒙版的黑白）。
 *  B 压在图片上的遮罩与浮在它上面的读出 —— 图片内容未知，遮罩就得比任何图都暗，浅色身也一样；
 *    遮罩不变，它上面的字就不能跟着主题变深，否则一起隐形。
 *  C 随包的单色图片资源 —— <img> 加载，CSS 够不着它，只能让托它的盘子留在深侧。
 * count 是精确值，不是上限：多一处（又写了一处不该跟主题的色）和少一处（那处删了或换成 token 了）
 * 都直接红。这张表不会悄悄烂掉，也不用靠人记。
 */
const THEME_INVARIANT: Array<{ file: string; value: string; count: number; why: string }> = [
  { file: "lib/outpaint.ts", value: "#808080", count: 1, why: "A 外扩垫灰：主指令里写死了「移除灰色区域」，换成主题色模型就不认识要扩哪里了" },
  { file: "components/VideoPlayer.svelte", value: "#000", count: 1, why: "B 视频遮幅：视频画面自带亮度，letterbox 两身都得是黑，浅一条就变成画面在灰底上漂" },
  { file: "components/VideoFrameThumb.svelte", value: "#000", count: 1, why: "B 同上：放大态是 object-fit: contain，两侧让出来的就是遮幅" },
  { file: "components/CloneCanvas.svelte", value: "#fafafa", count: 2, why: "B 生成结果卡片上那两枚浮控件，底下是 rgb(0 0 0 / 55%|62%) 的黑遮罩，字跟着主题变深就压在黑底上没了" },
  { file: "components/ImageCompare.svelte", value: "#eee", count: 1, why: "B 比对台上压在图片里的说明牌：底板跟着主题变浅，牌子上要是跟着变深字的对比度就没了" },
  { file: "components/ImageCompare.svelte", value: "#aaa", count: 1, why: "B 同一颗牌子（接缝上那颗胶囊）的描边，和它的底色一起留在浅侧" },
  { file: "components/BrandMark.svelte", value: "#26262c", count: 1, why: "C public/brands 那 8 张随包 LOGO 是 <img>，填充全是浅灰到白；盘子跟浅色身变浅，openai/moonshot/zhipu 三张掉到 1.03:1" },
  { file: "components/BrandMark.svelte", value: "#d4d4d8", count: 1, why: "C 没有 LOGO 时兜底的字母块：盘子留在深侧，字就得留在浅侧，两个得一起" },
  { file: "components/VideoCompare.svelte", value: "#000", count: 3, why: "B 视频比对的遮幅与底板：视频画面自带亮度，letterbox 两身都得是黑，浅一条就变成画面在灰底上漂" },
  { file: "components/VideoCompare.svelte", value: "#eee", count: 1, why: "B 比对时压在画面里的说明牌：底板是黑遮罩，字跟着主题变深就压在黑底上没了（同 ImageCompare 那颗牌）" },
  { file: "components/VideoCompare.svelte", value: "#aaa", count: 1, why: "B 同一颗胶囊（接缝正中）的描边，和它的黑底一起留在浅侧" },
  { file: "components/MediaPickerModal.svelte", value: "#fff", count: 3, why: "B 选片弹窗里浮在音频封面上的播放键：底下垫着 rgba(0,0,0,.34) 的黑胶片，盘、描边、符号三处两身都得是白；SVG 呈现属性不认 var()，只能写在 style 里由这条钉住" },
];

/** 把白名单登记的次数从命中里扣掉；扣不齐的差额就是「还没销」或「登记过期」。 */
function splitInvariant() {
  const pool = new Map<string, number>();
  for (const h of rawHexHits()) pool.set(h, (pool.get(h) ?? 0) + 1);
  const drift: string[] = [];
  for (const e of THEME_INVARIANT) {
    const key = e.file + " " + e.value;
    const have = pool.get(key) ?? 0;
    if (have !== e.count) drift.push(key + " 登记 " + e.count + " 处、实际 " + have + " 处（" + e.why + "）");
    pool.set(key, Math.max(0, have - e.count));
  }
  const left: string[] = [];
  for (const [key, n] of pool) for (let i = 0; i < n; i++) left.push(key);
  return { left, drift };
}

/**
 * var() 引用名必须真存在（0.2.67 这轮加的闸）。
 *
 * 来历：引用一个没声明过的 CSS 变量不报错，那条声明静默作废，界面掉回兜底值——
 * 这一轮在两个地方真的撞上过：一是历史遗留的 var(--font-ui, sans-serif)（--font-ui 从来没人定义，
 * 那一片界面一直用系统 sans 在跑），二是清扫器把裁定表里带 -- 的裸名拼成 var(----text-2)，
 * pnpm test 和 svelte-check 全都没吭声。这类 bug 只有「拿引用去对声明」这一条路能拦住。
 * 口径：带兜底值的 var(--x, y) 放过（那是外部注入的钩子，本就是这么设计的），
 * 不带兜底的必须能在 token 块或本文件里找到声明。
 */
const VAR_REF = /var\(\s*(-{1,}[A-Za-z0-9][A-Za-z0-9-]*)/g;
/** 三种声明写法都要认：样式块里的 --x:、模板里的 style="--x: …" / style:--x={…}、以及 JS 里的 setProperty("--x", …)。
    上一版只认样式块，App.svelte 那几处 inline 声明全被冤枉了 —— 少认一种就是把正常写法报成 bug。 */
const VAR_DECL = /(--[A-Za-z][A-Za-z0-9-]*)\s*(?::|=\{?)/g;
const VAR_SET = /setProperty\(\s*["'\u0060]([^"'\u0060)]+)/g;

it("每一处不带兜底的 var(--x) 都真有一个 --x 声明", () => {
  const files = collectSourceFiles(srcRoot).map(f => ({ f, src: stripComments(readFileSync(f, "utf8")) }));
  const declared = new Set<string>();
  for (const m of appCss.matchAll(VAR_DECL)) declared.add(m[1]);
  for (const { src } of files) {
    for (const m of src.matchAll(VAR_DECL)) declared.add(m[1]);
    for (const m of src.matchAll(VAR_SET)) declared.add(m[1]);
  }
  const bad: string[] = [];
  for (const { f, src } of files) {
    for (const m of src.matchAll(VAR_REF)) {
      const after = src.slice(m.index! + m[0].length);
      if (after.slice(0, after.indexOf(")") + 1).includes(",")) continue; // 带兜底：外部注入的钩子，本就这么设计
      if (!declared.has(m[1])) bad.push(f.slice(srcRoot.length + 1) + " 引用了 " + m[1]);
    }
  }
  expect(bad, "这些 var() 引用没有对应声明，那条声明是空的：" + bad.join("、")).toEqual([]);});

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
  // 数字只许降不许升；最后一次改成 0，那句提示同时收口成「除白名单外一个不留」。
  const BASELINE = 130;

  it("两身同值白名单不许与代码分叉：登记的处数必须一处处对得上", () => {
    const { drift } = splitInvariant();
    expect(drift, "THEME_INVARIANT 该改了：" + drift.join(" ; ")).toEqual([]);
  });

  it("token 与 lib/appearance.ts 之外，裸 hex 不超过基线", () => {
    const { left } = splitInvariant();
    expect(
      left.length,
      `裸 hex 从基线 ${BASELINE} 涨到 ${left.length}：` + left.slice(0, 12).join("、") +
        `。颜色一律引 app.css 的 :root token；要透明度用 --raise-* / --shade-*，` +
        `或 rgb(var(--x-rgb) / n)。确实两身都该同值，就加进 THEME_INVARIANT 并写清理由。`,
    ).toBeLessThanOrEqual(BASELINE);
  });
});
