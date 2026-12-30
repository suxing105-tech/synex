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
import { defaultDarkSeeds, defaultLightSeeds, deriveTokens } from "../lib/appearance";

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
  { file: "components/CloneModal.svelte", value: "#0c0c0e", count: 4, why: "A/B 等待台台阶条上那两条缝：状态卡是压在图上的深色玻璃，缝就是这张卡自己的底色。换成 ink-0 会在浅色身变成红条上开两道白缝" },
  { file: "components/CloneModal.svelte", value: "#f4f4f5", count: 5, why: "B 压在图上玻璃卡与缩略位玻璃上的读出：等待台那行状态、提示牌、缩略位上换图/删除那两颗的字，以及蒙版编辑器右上角那颗回看胶囊。底板两身都是深色玻璃，字跟着主题变深就一起没了" },
  { file: "components/CloneModal.svelte", value: "#9d9da4", count: 2, why: "B 同上那一组里弱一档的读出：等待台的已用时，以及蒙版编辑器那颗禁用态胶囊（禁用只需要比可用弱一档，不需要跟着主题翻面）" },
  { file: "components/CloneModal.svelte", value: "#6f6f78", count: 1, why: "B 同一组里最弱那一档：还没走到的台阶。深色玻璃上它只剩「还没轮到」这一层意思，换成 text-3 在浅色身会被读成已走过" },
  { file: "components/CloneModal.svelte", value: "#8f8f97", count: 1, why: "B 同一组：已经走过的台阶，比未走到的亮一档、比当前那格暗一档，三档关系必须留在同一套白字里" },
  { file: "components/CloneModal.svelte", value: "#f8a29a", count: 1, why: "B 同一组：正在走的那一格用的是品牌红提亮。底下是深色玻璃不是界面底，换成 accent-text（浅色身那颗是深红）就压在黑底上没了" },
  { file: "components/Feed.svelte", value: "#f4f4f5", count: 1, why: "B 缩略图流右下角那颗「回到顶部 / 回到刚才的位置」的图标：它永远压在缩略图上，底板两身都是 --shade-2 的黑玻璃（换成界面底在浅色身就是纸白压白图，等于没有），字跟着浅色身变深就一起没了" },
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
 * 白叠加走的是另一条闸（0.2.67 外观这一轮补的）。
 *
 * 为什么 hex 归零还不够：白叠加写的是 rgb(255 255 255 / n%)，hex 棘轮根本看不见它，
 * 而它是浅色身最容易留的一类 bug —— 白 7% 压在墨底上读得出「亮一点」，压在白底上是 0 反馈，
 * hover、选中、聚焦环全部静默失效：不报错、不掉任何测试，只有人在浅色身下用一次才看得出来。
 * 界面自己那一身「比所在面亮一点」有专门的档：--raise-1..4，浅色身自动翻成半透明的黑（见 app.css 两身）。
 * 唯一留得住白的还是「压在图片上」那一类（同 THEME_INVARIANT 的 B 类）：图片内容未知，
 * 它的边、扫光、聚焦环必须比任何图都亮，浅色身也一样。canvas 上画的黑白像素是 A 类。
 * count 是精确值，不是上限：界面上新写一处白叠加就红，删掉一处登记也红。
 */
const OVERLAY_INVARIANT: Array<{ file: string; count: number; why: string }> = [
  { file: "components/CloneModal.svelte", count: 15, why: "B 再次创作弹窗里压在成图/参考图上的那 15 处：等待台的扫光与深色玻璃卡、成图的聚焦外圈与导航钮、参考格的描边、CTA 那颗上的高光和扫光。底下是图片或固定深色玻璃，不是界面底" },
  { file: "components/CloneCanvas.svelte", count: 2, why: "B 画布那一排的聚焦环，画在图片边线上" },
  { file: "components/MaskEditor.svelte", count: 8, why: "A 蒙版画布上「白=已涂」的像素（7 处 canvas fillStyle）+ B 压在图上的那圈 70% 白标记" },
  { file: "components/OutpaintBoard.svelte", count: 1, why: "B 外扩板贴在图片边上的拖拽把手，悬停那层底压在图片上" },
  { file: "components/SplashOverlay.svelte", count: 1, why: "B 启动页字标上那道扫光：底下是固定深色的启动玻璃，不跟主题" },
];

/** 全站白叠加：写法两种都认（rgb(255 255 255 / 7%) 与 rgba(255, 255, 255, .07)），注释里不算。 */
const WHITE_OVERLAY =
  /rgba?\(\s*255\s*[,\s]\s*255\s*[,\s]\s*255\s*(?:[,\/][^)]*)?\)/g;

function rawOverlayHits() {
  const hits: string[] = [];
  for (const file of collectSourceFiles(srcRoot)) {
    if (DEFINITION_FILES.has(file)) continue;
    let src = readFileSync(file, "utf8");
    // app.css 的 --raise-* 定义本身就是白叠加，那是真源，不算命中
    if (file === appCssPath.replace(/\\/g, "/")) src = src.slice(0, TOKEN_START) + src.slice(TOKEN_END);
    src = stripComments(src);
    for (const m of src.match(WHITE_OVERLAY) || []) hits.push(file.slice(srcRoot.length + 1) + " " + m.replace(/\s+/g, " "));
  }
  return hits;
}

describe("白叠加不许压在界面上", () => {
  it("名单之外的白叠加一处都不许有（走 --raise-* / rgb(var(--text-1-rgb) / n)）", () => {
    const pool = new Map<string, number>();
    for (const h of rawOverlayHits()) {
      const file = h.slice(0, h.indexOf(" "));
      pool.set(file, (pool.get(file) ?? 0) + 1);
    }
    const drift: string[] = [];
    for (const e of OVERLAY_INVARIANT) {
      const have = pool.get(e.file) ?? 0;
      if (have !== e.count) drift.push(e.file + " 登记 " + e.count + " 处、实际 " + have + " 处（" + e.why + "）");
      pool.delete(e.file);
    }
    for (const [file, n] of pool) drift.push(file + " 有 " + n + " 处没登记的白叠加：压在界面上就换 --raise-*");
    expect(drift, "白叠加名单对不上了：\n" + drift.join("\n")).toEqual([]);
  });
});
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

  it("深色身那几颗「只由公式来」的颜色，出厂值就是派生值（零容差）", () => {
    // 深色身整体是历史上手调出来的，派生结果和它只要求「肉眼同一档」（见 appearance-engine 那条）。
    // 但这几颗不一样：它们不是调出来的颜色，是对比度公式的输出，手抄一份进 CSS 就是静默脱节——
    // 出厂那帧显示 A，用户动过任何一颗种子之后运行期内联变量盖上来变成 B，画面当场跳一档。
    // 2026-12-29 这轮就是手写 --danger-text 少收了一档，压自家淡底只剩 4.01，被配对闸按住。
    const derived = deriveTokens(defaultDarkSeeds, "dark", false);
    for (const name of ["accent-text", "accent-ink", "danger-text", "warn-text", "success-text"]) {
      expect(tokenValue(name, "dark"), "--" + name + " 的出厂值不再是派生值，重算并同步 app.css 顶部那一块").toBe(derived["--" + name]);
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
  // 数字只许降不许升。0.2.67 外观这一轮扫到 0，这一行从此是「除白名单外一个不留」：
  // 想再往上调，唯一的正路是把那处颜色换成 token，或把它登记进 THEME_INVARIANT 并写清为什么两身同值。
  const BASELINE = 0;

  it("两身同值白名单不许与代码分叉：登记的处数必须一处处对得上", () => {
    const { drift } = splitInvariant();
    expect(drift, "THEME_INVARIANT 该改了：" + drift.join(" ; ")).toEqual([]);
  });

  it("token 与 lib/appearance.ts 之外，除 THEME_INVARIANT 外一个裸 hex 都不留", () => {
    const { left } = splitInvariant();
    expect(
      left.length,
      `裸 hex 该是 0，现在有 ${left.length} 处：` + left.slice(0, 12).join("、") +
        `。颜色一律引 app.css 的 :root token；要透明度用 --raise-* / --shade-*，` +
        `或 rgb(var(--x-rgb) / n)。确实两身都该同值，就加进 THEME_INVARIANT 并写清理由。`,
    ).toBeLessThanOrEqual(BASELINE);
  });
});

/**
 * 「白」和「黑」这两个关键字不是 token：写下它们就等于宣布这一块颜色永远不跟主题走。
 * 处理办法和 THEME_INVARIANT 同一套 —— 只登记底下是图片、视频、黑胶片的那几处，
 * 按文件精确计处数，多一处少一处都红。
 *
 * 为什么要单独立一条闸而不是靠 class 侧的 hex 闸：class 写 bg-white/10 时源码里既没有
 * hex 也没有 rgba(255 255 255 / .1)，两道闸都扫不到它。浅色身下它压在白面板上就是透明的
 * —— hover 不出现、不报错、不让任何测试变红（OnboardingModal 那两个按钮的 hover
 * 就是这么静默失效过一整轮的）。「抬起一层」用 --raise-N 或 bg-surface-3，压暗用 --shade-N。
 */
const CSS_KEYWORD =
  /(?<![-\w])(?:color|background-color|fill|stroke|border-color):\s*(?:white|black)\b|(?:(?:fillStyle|strokeStyle|shadowColor)\s*=\s*["\u0027](?:white|black))/g;
const CLASS_KEYWORD =
  /(?<![\w-])(?:text|bg|border|ring|fill|stroke)-(?:white|black)(?:\/\d+)?(?![\w-])/g;

const BLACK_WHITE_ALLOWED: Array<{ file: string; kind: "css" | "class"; count: number; why: string }> = [
  { file: "components/Feed.svelte", kind: "class", count: 2, why: "B 图片缩略图上那枚「在 ComfyUI 打开」：bg-black/70 是垫在画面上的胶片，text-white 是它上面的符号" },
  { file: "components/FolderPickerModal.svelte", kind: "class", count: 1, why: "B 选片弹窗背后的整屏遮罩：遮罩两身都得压暗，浅一条就压不住底下的列表" },
  { file: "components/OnboardingModal.svelte", kind: "class", count: 1, why: "B 第一次启动那屏的整屏遮罩，同上一条；这一屏的按钮 hover 走 bg-surface-3，不走白" },
  { file: "components/VideoCoverModal.svelte", kind: "class", count: 3, why: "B 封面预览台：底板与遮幅两身都是黑（画面自带亮度），另一处是压在预览上的那层" },
  { file: "components/VideoPlayer.svelte", kind: "class", count: 8, why: "B 播放器：遮幅底板、浮在画面上的左右导航钮、读条上的提示文字，底下都是视频画面" },
  { file: "components/ImageCompare.svelte", kind: "css", count: 1, why: "B 接缝正中那颗胶囊的字：底下垫的是 --shade-2 的黑，两身都白" },
  { file: "components/VideoCompare.svelte", kind: "css", count: 1, why: "B 同一颗胶囊的视频比对版，和黑底、#aaa 描边是同一件事" },
];

function keywordHits(kind: "css" | "class"): string[] {
  const re = kind === "css" ? CSS_KEYWORD : CLASS_KEYWORD;
  const hits: string[] = [];
  for (const file of collectSourceFiles(srcRoot)) {
    if (DEFINITION_FILES.has(file)) continue;
    const src = stripComments(readFileSync(file, "utf8"));
    for (const value of src.match(re) || []) {
      hits.push(file.slice(srcRoot.length + 1).replace(/\\/g, "/"));
    }
  }
  return hits;
}

describe("白与黑这两个关键字只许压在图片上", () => {
  it("每一处都在名单里，处数一处处对得上", () => {
    const allowed = new Map<string, number>();
    for (const e of BLACK_WHITE_ALLOWED) allowed.set(e.file + " " + e.kind, e.count);
    const seen = new Map<string, number>();
    for (const kind of ["css", "class"] as const) {
      for (const file of keywordHits(kind)) {
        const key = file + " " + kind;
        seen.set(key, (seen.get(key) || 0) + 1);
      }
    }
    const problems: string[] = [];
    for (const [key, n] of seen) {
      const want = allowed.get(key);
      if (want === undefined) problems.push(key + "：写了 " + n + " 处，名单里没有它（界面底上改用 --raise-* / bg-surface-3 / --accent-ink）");
      else if (want !== n) problems.push(key + "：名单钉的是 " + want + " 处，现在有 " + n + " 处");
    }
    for (const [key, want] of allowed) {
      if (!seen.has(key)) problems.push(key + "：名单里还钉着 " + want + " 处，代码里已经一处都不剩了，把条目删掉");
    }
    expect(problems, "白/黑关键字名单与代码分叉：\n" + problems.join("\n")).toEqual([]);
  });

  it("名单里每一条都得写清它压在什么上面", () => {
    for (const e of BLACK_WHITE_ALLOWED) {
      expect(e.why.startsWith("B "), e.file + " 那条没标类别").toBe(true);
      expect(e.why.length, e.file + " 那条太短，说不清为什么两身同值").toBeGreaterThan(24);
    }
  });
});

/**
 * 非黑非白的 rgb() / rgba() 字面量：写下一个具体色相，就等于宣布它不跟主题翻面。
 *
 * 为什么 hex 闸管不到它：HEX 只认 # 开头那串，而 rgb(12 12 14 / 62%) 这种现代写法
 * 一次都不碰它。0.2.67 外观这轮把裸 hex 扫到 0 之后，深色玻璃全换成了这种写法，
 * 浅色身照样是深色底 —— 选片弹窗那块面板(rgba(20 20 23 / 88%))配 text-1 的深色字，
 * 在白底那一身里就是一块「深色字写在深色玻璃上」。这类 bug 只有这道闸拦得住。
 *
 * 纯黑纯白(三通道同值且是 0 或 255)不算：那是阴影、遮罩、白叠加，本来就设计成两身同值，
 * 各自由 --shade-* / --raise-* 与白叠加名单管着，这里不重复登记。
 */
const RGB_LITERAL = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)[^)]*\)/g;

const RGB_LITERAL_ALLOWED: Array<{ file: string; count: number; why: string }> = [
  { file: "components/CloneModal.svelte", count: 11, why: "B 再次创作弹窗里压在成图与参考图上的深色玻璃：等待台的径向暗角和台阶卡、成图正中那颗播放键与右下角提示、参考格右上角那颗叉、放大参考图底部的说明条、蒙版画布四角的工具钮。底下全是图片像素，跟着主题翻面就会在浅图上糊成一片" },
  { file: "components/Feed.svelte", count: 1, why: "B 音频进度钮外那圈暖色辉光：纯装饰，垫在波形上；钮本身的颜色走 --text-1，只有这圈光晕钉死暖色" },
  { file: "components/MaskEditor.svelte", count: 1, why: "A 画布像素：蒙版画布未涂区的底色是直接画进 canvas 的像素值，不是界面色" },
];

function rgbLiteralHits(): string[] {
  const hits: string[] = [];
  for (const file of collectSourceFiles(srcRoot)) {
    if (DEFINITION_FILES.has(file)) continue;
    const src = stripComments(readFileSync(file, "utf8"));
    for (const match of src.matchAll(RGB_LITERAL)) {
      const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
      if (r === g && g === b && (r === 0 || r === 255)) continue;
      hits.push(file.slice(srcRoot.length + 1).replace(/\\/g, "/"));
    }
  }
  return hits;
}

describe("非黑非白的 rgb() 字面量只许压在图片上", () => {
  it("每一处都在名单里，处数一处处对得上", () => {
    const seen = new Map<string, number>();
    for (const file of rgbLiteralHits()) seen.set(file, (seen.get(file) || 0) + 1);
    const allowed = new Map(RGB_LITERAL_ALLOWED.map((e) => [e.file, e.count]));
    const problems: string[] = [];
    for (const [file, n] of seen) {
      const want = allowed.get(file);
      if (want === undefined) {
        problems.push(file + "：写了 " + n + " 个非黑非白的 rgb() 字面量，名单里没有它（跟主题的颜色一律写 rgb(var(--x-rgb) / n)）");
      } else if (want !== n) {
        problems.push(file + "：名单钉的是 " + want + " 处，现在有 " + n + " 处");
      }
    }
    for (const [file, want] of allowed) {
      if (!seen.has(file)) problems.push(file + "：名单里还钉着 " + want + " 处，代码里已经一处都不剩了，把条目删掉");
    }
    expect(problems, "rgb() 字面量名单与代码分叉：\n" + problems.join("\n")).toEqual([]);
  });

  it("名单里每一条都得写清它压在什么上面", () => {
    for (const e of RGB_LITERAL_ALLOWED) {
      expect(/^[AB] /.test(e.why), e.file + " 那条没标类别（A 画布像素 / B 压在图片上）").toBe(true);
      expect(e.why.length, e.file + " 那条太短，说不清为什么两身同值").toBeGreaterThan(24);
    }
  });

});

describe("原生控件跟着两身翻面", () => {
  // color-scheme 是「浏览器自己画的那几块」(勾选、选色、滚动条、原生下拉) 唯一的开关。
  // 全站有 <input type="color"> 和 <input type="checkbox">（就在外观设置页里），
  // 少声明一侧，那一侧的原生控件会停在系统默认色上：深色里留一块白、浅色里留一块黑。
  // 两道闸分开钉，因为浅色身那一整块颜色是生成物，被脚本重写掉是不会报错的。
  const BEGIN = "/* APPEARANCE-LIGHT-PALETTE:BEGIN */";
  const END = "/* APPEARANCE-LIGHT-PALETTE:END */";

  it("深色身声明 dark，浅色身声明 light", () => {
    const rootDark = appCss.slice(appCss.indexOf(":root {"), appCss.indexOf("}", appCss.indexOf(":root {")));
    expect(/color-scheme:\s*dark;/.test(rootDark), ":root 里没有 color-scheme: dark").toBe(true);
    expect(appCss.match(/color-scheme:\s*light;/g) || []).toHaveLength(1);
  });

  it("浅色那一条写在生成块之外，重跑生成脚本抹不掉它", () => {
    const begin = appCss.indexOf(BEGIN);
    const end = appCss.indexOf(END);
    expect(begin).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(begin);
    const generated = appCss.slice(begin, end + END.length);
    expect(/color-scheme/.test(generated), "color-scheme 被写进生成块里了，下次生成就没了").toBe(false);
    const lightBlock = appCss.slice(end, appCss.indexOf("\n}", end));
    expect(/color-scheme:\s*light;/.test(lightBlock), "浅色身那一块里找不到 color-scheme: light").toBe(true);
  });
});


/**
 * Tailwind 自带的灰阶 `text-zinc-*` 那一类不是 token（0.2.67 浅色身「白底白字」之后补的闸）。
 *
 * 为什么会专门立一条：正文色以前写在 index.html / App.svelte 根节点的 class 上，写的是
 * `text-zinc-200`（#e4e4e7，深色身那一档的浅字）。于是所有「不写 color、靠继承」的元素 ——
 * 右栏 `.prompt-box` 的原始提示词正文、ParamsCard 的 `<dd>` 参数值、ModelPicker 的
 * `.mp-trigger`（它写的就是 `color: inherit`）、中间栏标题、右栏文件名 —— 切到浅色身就全变成
 * 白底上的白字。三道对比度闸一道都抓不到它：配对闸看的是「同一条规则里既写 color 又写
 * background」，继承来的颜色在任何一条规则里都不出现；hex 闸与黑白关键字闸扫的是字面量，
 * `text-zinc-300` 这种 class 两边都不命中。**表现是「字变得很淡」，不报错、不掉版式、
 * 不让任何测试变红，只有眼睛看得出来** —— 所以判据只能落在「灰阶 class 不许出现在界面上」。
 *
 * 界面上真需要的两处是压在视频画面上的（两身都是暗），逐条登记在下面。
 * 要正文色用 `text-fg`（= --text-1）、次级用 `text-fg-2`（= --text-2），
 * 和 `text-muted`（= --text-3）一样都从 tailwind.config.js 指回 app.css。
 */
const GRAY_TEXT = /(?<![\w-])text-(?:zinc|neutral|gray|slate|stone)-\d{2,3}(?![\w-])/g;
const GRAY_TEXT_ALLOWED: Array<{ file: string; count: number; why: string }> = [
  {
    file: "components/VideoPlayer.svelte",
    count: 2,
    why: "B 播放器那块「该格式无法直接播放」的两行字：底下是 bg-black 的画面区，两身都浅，和白字那八处是同一块",
  },
];

describe("灰阶 class 不许当界面文字色", () => {
  const seen = new Map<string, number>();
  for (const file of collectSourceFiles(srcRoot)) {
    if (DEFINITION_FILES.has(file)) continue;
    const src = stripComments(readFileSync(file, "utf8"));
    for (const _hit of src.match(GRAY_TEXT) || []) {
      const key = file.slice(srcRoot.length + 1).replace(/\\/g, "/");
      seen.set(key, (seen.get(key) || 0) + 1);
    }
  }

  it("每一处都登记在案，处数一处处对得上", () => {
    const problems: string[] = [];
    const allowed = new Map(GRAY_TEXT_ALLOWED.map((e) => [e.file, e]));
    for (const [file, n] of seen) {
      const entry = allowed.get(file);
      if (!entry) problems.push(`${file}：${n} 处灰阶 text-*，名单里没有它（正文用 text-fg，次级 text-fg-2，第三级 text-muted）`);
      else if (entry.count !== n) problems.push(`${file}：名单登记 ${entry.count} 处，实际 ${n} 处`);
    }
    for (const entry of GRAY_TEXT_ALLOWED) {
      if (!seen.has(entry.file)) problems.push(`${entry.file}：名单还登记着 ${entry.count} 处，实际已经一处都没有了，删条目`);
    }
    expect(problems, "\n" + problems.join("\n")).toEqual([]);
  });

  it("正文色只有 app.css 那一个入口", () => {
    // 根节点的 class 一旦再写灰阶，等于把正文色从 token 手上抢回去 —— 浅色身立刻白底白字
    const html = readFileSync(resolve(srcRoot, "..", "index.html"), "utf8");
    const app = readFileSync(resolve(srcRoot, "App.svelte"), "utf8");
    const rootClasses = [...html.matchAll(/<body[^>]*class="([^"]*)"/g), ...app.matchAll(/<div[^>]*class="([^"]*)"/g)]
      .map((m) => m[1])
      .filter((c) => /\bbg-bg\b/.test(c));
    expect(rootClasses.length, "找不到那个铺满全屏的根节点").toBeGreaterThan(0);
    for (const cls of rootClasses) {
      expect(cls, "根节点 class 上不许有文字色：" + cls).not.toMatch(GRAY_TEXT);
      expect(cls, "根节点 class 上不许有黑白文字色：" + cls).not.toMatch(/(?<![\w-])text-(?:white|black)(?![\w-])/);
    }
    expect(appCss, "app.css 里 body 的正文色应当写 var(--text-1)").toMatch(/\nbody\s*\{\s*\n\s*color:\s*var\(--text-1\);/);
  });

  it("text-fg / text-fg-2 指回 app.css 的那两颗，不许自己带色值", () => {
    expect(tailwindConfig).toMatch(/fg:\s*chan\("text-1"\)/);
    expect(tailwindConfig).toMatch(/"fg-2":\s*chan\("text-2"\)/);
  });
});


describe("继承来的正文色压得住每一层界面底", () => {
  // 组件不写 color 时用的就是 app.css 里 body 那一颗 --text-1。它压不住哪一层，那一层上
  // 所有「没写颜色的字」就一起糊掉 —— 0.2.67 浅色身那批（生成参数值、原始提示词正文、
  // 反推模型下拉、中间栏标题、右栏文件名）正是这样。挨个组件补颜色永远补不完，
  // 只能钉住这一颗。ink-0 那一层上面那条已经量过，这里补上另外三层。
  const SURFACES = ["ink-1", "ink-2", "ink-3"];
  for (const theme of PALETTE_THEMES) {
    it(theme + "身：--text-1 压在面板底、抬起面、控件底上都 >= 4.5", () => {
      const ink = tokenValue("text-1", theme);
      const bad = SURFACES.filter((s) => contrast(ink, tokenValue(s, theme)) < 4.5).map(
        (s) => `${s} 上只有 ${contrast(ink, tokenValue(s, theme)).toFixed(2)}`,
      );
      expect(bad, `--text-1 = ${ink}：\n` + bad.join("\n")).toEqual([]);
    });
  }
});
