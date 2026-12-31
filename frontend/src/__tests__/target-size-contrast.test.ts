import { expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PALETTE_THEMES, resolveCssVar, tokenValue, type PaletteTheme } from "./fixtures/css-tokens";

/**
 * 2026-11-11 无障碍审计第二批：文本对比度下限 + 点击目标尺寸下限。
 *
 * 这两类问题都是「肉眼在暗主题的亮屏幕上看不出毛病、拿数值一比就不合格」：
 *  - 侧栏那几档灰是凭手感调的，实测压在 4.5:1 以下（10.5px 的小字最吃亏）；
 *  - 22px 的 chip、22×22 的加号、4px 高的滑块，用鼠标去够都得瞄半天。
 * 所以这里不截图、也不对着源码念数字：色值解出来按 WCAG 公式算，
 * 尺寸直接从样式块里抠数值。
 */

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
};

/** WCAG 相对亮度 */
function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 对比度：1 = 一模一样，21 = 纯黑对纯白 */
function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** 全站界面源码（测试目录不算：断言里要拿这些色值做对照）。 */
function walk(dir: string, out: Record<string, string> = {}): Record<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/.(svelte|css)$/.test(entry.name)) out[p] = readFileSync(p, "utf8");
  }
  return out;
}
const SOURCES = walk("src");

it.each(PALETTE_THEMES)("%s 身：--text-3 是最暗的一档正文灰，压在任何面板底上都要够 4.5:1", (theme: PaletteTheme) => {
  const text3 = tokenValue("--text-3", theme);
  // 侧栏与设置页底 / 画布底 / 抬起面（输入框和 placeholder 落在这上面）
  for (const bg of ["--ink-1", "--ink-0", "--ink-2"]) {
    expect(contrast(text3, tokenValue(bg, theme)), theme + " 身 --text-3 压在 " + bg + " 上").toBeGreaterThanOrEqual(4.5);
  }
});

/**
 * 凭手感挑出来的低对比灰，全站 .svelte / .css 里一颗都不许留。
 * 2026-11-11 无障碍那轮先扫了侧栏和设置页（#6f6f76 / #7d7d86 / #6d6d75，压 #141418
 * 只有 3.7~3.9:1，偏偏都在 10.5~11px 的小字和 placeholder 上）；复跑又抓到同族三处：
 * 再次创作弹窗提示词框的 placeholder、参考格没绑上时那颗编号（都是 #62626a，3.0:1），
 * 和文本编辑器「点击开始写作…」（#72727e，4.1:1）。一律收进 --text-3。
 */
const DEAD_GRAYS = ["#6f6f76", "#7d7d86", "#6d6d75", "#62626a", "#72727e"];

it("全站不再留着凭手感挑出来的低对比灰", () => {
  const offenders: string[] = [];
  for (const [name, src] of Object.entries(SOURCES)) {
    for (const dead of DEAD_GRAYS) {
      if (src.includes(dead)) offenders.push(name + " 还留着 " + dead);
    }
  }
  expect(offenders, offenders.join("；")).toEqual([]);
});

it.each(PALETTE_THEMES)("%s 身：选中项的红色计数够得着正文对比度，且和同一行的标签同档", (theme: PaletteTheme) => {
  // 品牌红当文字用全站只有一颗 token：--accent-text。这一处一度引的是 --accent-strong，
  // 那颗的语义是「红底按钮 hover」：深色身它比正文红更亮（当字读正好），浅色身它是给底用的压暗红，
  // 拿去当字色只有 4.15:1。口径统一之后两身都对着 ink-1 面板底算，见文件末尾那条新闸。
  expect(contrast(tokenValue("--accent-text", theme), tokenValue("--ink-1", theme)), theme + " 身红字压在面板底上").toBeGreaterThanOrEqual(4.5);
  expect(readFileSync("src/components/FolderTree.svelte", "utf8")).toMatch(
    /\.folder-item\.active \.count\) \{\s*\n\s*color: var\(--accent-text\);/,
  );
});

/** 抠出某条规则块里的一个数值声明 */
function decl(source: string, selector: string, prop: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = source.match(new RegExp("(?:^|\\n)[ \\t]*" + escaped + "\\s*\\{([^}]*)\\}"));
  if (!block) throw new Error("找不到规则块 " + selector);
  // 前一个字不许是字母/数字/-，否则 min-height 会被当成 height 读到
  const hit = block[1].match(new RegExp("(?<![-\\w])" + prop + ":\\s*([^;]+);"));
  if (!hit) throw new Error(selector + " 里没有 " + prop);
  return hit[1].trim();
}

const px = (v: string) => Number(v.replace("px", ""));

it("点击目标够 WCAG 2.5.8 的 24×24：类型 chips、分组加号、列数滑块", () => {
  const chips = readFileSync("src/components/TypeChips.svelte", "utf8");
  expect(px(decl(chips, ".chip", "height"))).toBeGreaterThanOrEqual(24);

  const tree = readFileSync("src/components/FolderTree.svelte", "utf8");
  expect(px(decl(tree, ".group-add", "width"))).toBeGreaterThanOrEqual(24);
  expect(px(decl(tree, ".group-add", "height"))).toBeGreaterThanOrEqual(24);

  const feed = readFileSync("src/components/Feed.svelte", "utf8");
  // 滑块：命中区抬到 24px，视觉那条细轨仍然是 4px（改画在轨道伪元素上）
  expect(px(decl(feed, ".columns-slider", "height"))).toBeGreaterThanOrEqual(24);
  expect(px(decl(feed, ".columns-slider::-webkit-slider-runnable-track", "height"))).toBe(4);
});

/** 同一个选择器可能有多条规则（.cm-tile-x 一条管外观、一条管尺寸），合起来看 */
function declAll(source: string, selector: string, prop: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blocks = [...source.matchAll(new RegExp("(?:^|\\n)[ \\t]*" + escaped + "\\s*\\{([^}]*)\\}", "g"))];
  if (!blocks.length) throw new Error("找不到规则块 " + selector);
  for (const b of blocks) {
    const hit = b[1].match(new RegExp("(?<![-\\w])" + prop + ":\\s*([^;]+);"));
    if (hit) return hit[1].trim();
  }
  throw new Error(selector + " 里没有 " + prop);
}

it("点击目标够 24×24 第二批：右栏操作、两处文字按钮、侧栏行内菜单、快捷键清除、内置厂商筛选、参考格移除", () => {
  // 这六处是 design-QA 那轮在浏览器里按 getBoundingClientRect 实测挑出来的：
  // 数值都在 16~20px 之间，肉眼在暗色面板上看不出毛病，量出来全部够不着 WCAG 2.5.8。
  // .dock-btn 的定义在 app.css（2026-11-13 从 DetailPanel 的 scoped style 搬上去，两类右栏共用一份），
  // 这里就照着真源量；再回 DetailPanel 里找会把「不许有第二份定义」这条读成找不到规则。
  const appCss = readFileSync("src/app.css", "utf8");
  expect(decl(appCss, ".dock-btn", "height")).toBe("var(--ctl-md)");
  expect(px(tokenValue("--ctl-md"))).toBeGreaterThanOrEqual(24);
  // text-2xs(11px) 的文字按钮走 Tailwind 的 min-h-6（=1.5rem=24px，根字号 16px）。
  // 必须配 items-center：不然字贴在 24 高盒子上沿，看着就是往上跳了一截。
  // 2026-11-14：详情面板顶部那批 11px 文字按钮已被 .dock-btn 一套图标按钮取代
  // （dock-btn 的 --ctl-md ≥24 上一条已经钉过），活着的 text-2xs 文字按钮在 Feed 顶栏的「清空选区」上。
  const feedTag = readFileSync("src/components/Feed.svelte", "utf8");
  expect(feedTag).toMatch(/class="[^"]*text-2xs[^"]*inline-flex min-h-6 items-center/);

  const tree = readFileSync("src/components/FolderTree.svelte", "utf8");
  expect(px(decl(tree, ":global(.folder-item .menu-btn)", "min-height"))).toBeGreaterThanOrEqual(24);

  // 侧栏那截展开箭头：2026-12-29 起它是一颗独立按钮（点它只展开，点名字才进文件夹），
  // 所以命中区也得按 2.5.8 量。版面只占 12px，另外 16px 是左右各 8px 内衬借来的，
  // 等量负外边距再把这 16px 还给行内边距和 8px gap —— 箭头没挪，行高也没被顶。
  expect(decl(tree, ".folder-caret", "margin")).toBe("0 calc(var(--sp-2) * -1)");
  expect(px(decl(tree, ".folder-caret", "width")) + px(tokenValue("--sp-2")) * 2).toBeGreaterThanOrEqual(24);
  expect(px(decl(tree, ".folder-caret", "min-height"))).toBeGreaterThanOrEqual(24);

  const shortcuts = readFileSync("src/components/ShortcutSettings.svelte", "utf8");
  expect(px(decl(shortcuts, ".shortcut-clear", "min-height"))).toBeGreaterThanOrEqual(24);

  // 那颗方框只有 13×13，原生外观不该放大：label 包着方框和文字，整行才是命中区
  const api = readFileSync("src/components/ModelApiSettings.svelte", "utf8");
  expect(px(decl(api, ".api-filter-builtin", "min-height"))).toBeGreaterThanOrEqual(24);

  const clone = readFileSync("src/components/CloneModal.svelte", "utf8");
  expect(px(declAll(clone, ".cm-tile-x", "width"))).toBeGreaterThanOrEqual(24);
  expect(px(declAll(clone, ".cm-tile-x", "height"))).toBeGreaterThanOrEqual(24);
});

it("点击目标够 24×24 第三批：design-QA 同视口复跑剩下的三处", () => {
  // 复跑是在真浏览器里按 getBoundingClientRect 扫整页：首页已经 0 处不合格，
  // 剩下的藏在详情栏和设置页里。那颗「切换」上一轮只抬了高度、还差 1px 宽，
  // 补 min-w-6（断言并到第二批）；这里钉另外两处。

  const feed = readFileSync("src/components/Feed.svelte", "utf8");
  expect(feed).toMatch(/class="px-2 py-0\.5 text-2xs[^"]*inline-flex min-h-6 items-center/);

  // 分段控件里那颗按钮原来写 --ctl-sm 减 6px，等于自己把尺子往下垫了 6px。
  // 抬回 var(--ctl-sm) 之后外框 26+2×2+1×2=32，正好还是 --ctl-md 那一档。
  const appCss = readFileSync("src/app.css", "utf8");
  expect(declAll(appCss, ".settings-seg button", "height")).toBe("var(--ctl-sm)");
  expect(px(tokenValue("--ctl-sm"))).toBeGreaterThanOrEqual(24);
  // 技术上的一条铁律：把命中区抬到 24 不能把行高顶下去。
  // 侧栏那颗 ⋯ 抬到 24 之后，文件夹行的上下内边距从 6 收到 4：24+4×2=32，
  // 还是 --ctl-md 那一档。不收的话复跑实测 20 行全部被撑成 36，侧栏整体变疏。
  const tree = readFileSync("src/components/FolderTree.svelte", "utf8");
  expect(decl(tree, ":global(.folder-item)", "padding")).toBe("var(--sp-1) var(--sp-3)");
  expect(decl(tree, ":global(.folder-item)", "min-height")).toBe("32px");
  expect(px(decl(tree, ":global(.folder-item .menu-btn)", "min-height"))).toBeGreaterThanOrEqual(24);
});

it("尺子本身也在水位线上：--ctl-sm 不许低到 24 以下", () => {
  expect(px(tokenValue("--ctl-sm"))).toBeGreaterThanOrEqual(24);
});

it("placeholder 的灰一律引 token，不再各挑各的", () => {
  // placeholder 最容易「随手调个淡灰」，也恰恰是最常掉到 4.5:1 以下的那处文字
  const offenders: string[] = [];
  for (const [name, src] of Object.entries(SOURCES)) {
    for (const m of src.matchAll(/::placeholder\s*\{([^}]*)\}/g)) {
      if (/#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/.test(m[1])) offenders.push(name + " → " + m[1].trim());
    }
  }
  expect(offenders, "这些 placeholder 还在写 hex：" + offenders.join("；")).toEqual([]);
});

it("--text-3 压不住 ink-3（控件底），不许和 surface-3 配在同一个元素上", () => {
  // 地板是相对底色说的：--text-3 压 ink-0 / ink-1 / ink-2 有 5.6 / 5.4 / 4.9，压 ink-3 只剩 4.3
  expect(contrast(tokenValue("--text-3"), tokenValue("--ink-3"))).toBeLessThan(4.5);
  const offenders: string[] = [];
  for (const [name, src] of Object.entries(SOURCES)) {
    for (const m of src.matchAll(/class="([^"]*)"/g)) {
      const list = m[1].split(/\s+/);
      // 只看静态底色：hover:bg-surface-3 那种一定配着 hover:text-* 一起换，不算
      if (list.includes("bg-surface-3") && list.includes("text-muted")) {
        offenders.push(name + " → " + m[1].trim());
      }
    }
    for (const m of src.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (/background(?:-color)?\s*:\s*var\(--ink-3\)/.test(m[2]) && /(^|;)\s*color\s*:\s*var\(--(?:text-3|accent-text)\)/.test(m[2])) {
        offenders.push(name + " → " + m[1].trim().split("\n").pop());
      }
    }
  }
  expect(offenders, "text-3 压在控件底上：" + offenders.join("；")).toEqual([]);
});

it("文本卡的底色落在墨阶上，摘录压在常态底和 hover 底上都够 4.5:1", () => {
  // 2026-11-13 oil-ui 评审第一刀（T2）。这张卡原先是全站唯一一张自己挑底色的卡：
  // #232326→#1c1c1f 的渐变，两档都不在 ink 阶上，还顺手把摘录那行 --text-3 的地板
  // 从 4.9:1 削到实测 4.56:1。「新挑一个灰」这件事以前没有任何 lint 抓得到，这里补上：
  // 卡底和 hover 底必须落在六档墨阶里，文字压在这两档上都得够正文对比度。
  const feed = readFileSync("src/components/Feed.svelte", "utf8");
  const ladder = ["--ink-0", "--ink-1", "--ink-2", "--ink-3", "--ink-4", "--ink-5"].map((name) => tokenValue(name));
  const rest = resolveCssVar(decl(feed, ".text-card", "background")) as string;
  const hover = resolveCssVar(decl(feed, ".text-card:hover", "background")) as string;
  expect(ladder, ".text-card 的底色不在墨阶上：" + rest).toContain(rest);
  expect(ladder, ".text-card:hover 的底色不在墨阶上：" + hover).toContain(hover);

  // 摘录是正文不是元数据条：hover 抬到 ink-3 之后 --text-3 在那一档只剩 4.3:1，
  // 所以这张卡的正文用 --text-2（§3.1 给 ink-3 场合开的就是这一档）。
  const excerpt = resolveCssVar(decl(feed, ".text-excerpt", "color")) as string;
  for (const bg of [rest, hover]) {
    expect(contrast(excerpt, bg), "文本卡摘录压在 " + bg + " 上").toBeGreaterThanOrEqual(4.5);
  }

  expect(hover, "hover 没换档：卡底和 hover 底同一档，等于没有反馈").not.toBe(rest);

  // 徽标是压在卡面上的抬起面，底色走 --raise-* 那一族：半透明，得先叠到实际卡底上，
  // 才知道眼里看到的到底是哪个颜色。hover 抬一档时它必须跟着走。
  const badgeRaw = decl(feed, ".text-format", "background");
  expect(badgeRaw, "徽标底色又不是 token 了").toMatch(/^var\(--/);
  const badgeDecl = resolveCssVar(badgeRaw) as string;
  const badgeFg = resolveCssVar(decl(feed, ".text-format", "color")) as string;

  const badgeOn = (cardBg: string) => {
    const m = badgeDecl.match(/rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\/\s*([\d.]+)%\s*\)/);
    if (!m) return badgeDecl;
    const alpha = Number(m[4]) / 100;
    const baseRgb = hexToRgb(cardBg);
    return "#" + [1, 2, 3]
      .map((i) => Math.round(Number(m[i]) * alpha + baseRgb[i - 1] * (1 - alpha)))
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("");
  };
  for (const [state, cardBg] of [["常态", rest], ["hover", hover]] as const) {
    const on = badgeOn(cardBg);
    expect(on, state + " 时徽标底色和卡底撞成一档，徽标整颗会消失").not.toBe(cardBg);
    expect(contrast(badgeFg, on), "徽标字压在 " + state + " 底 " + on + " 上").toBeGreaterThanOrEqual(4.5);
  }
});

it("格式徽标不再借朱红当常驻装饰，焦点环也与选中同白（2026-11-16）", () => {
  // 项目定的是「朱红只用于选中 · 进行中 · 主动作」。原先这颗徽标是 #f2a0a0 压在
  // rgba(242,78,78,.12) 上：一张常驻的技术标识，上面三样它一样都不占。
  // 焦点环一度挂在「键盘可见性」这句理由上用朱红，2026-11-16 撤了：
  // 它和选中环共用那颗 ::after 覆盖层，方向键走的又是选中的那一张，两圈颜色没有意义。
  const feed = readFileSync("src/components/Feed.svelte", "utf8");
  const at = feed.indexOf(".text-format {");
  if (at < 0) throw new Error("Feed.svelte 里找不到 .text-format");
  const badge = feed.slice(at, feed.indexOf("}", at));
  expect(badge, "徽标又用回朱红了：" + badge).not.toMatch(/accent|#f24e4e|#f2a0a0|242,? ?78,? ?78/i);
  expect(feed).toMatch(/\.text-card:focus-visible::after \{ box-shadow: inset 0 0 0 1px var\(--thumb-ring\)/);
  // 选中环与焦点环同一条：文本卡也不许再单独冒出第二种颜色
  expect(feed).toMatch(/\.text-card\.is-selected::after \{[\r\n]+\s*box-shadow: inset 0 0 0 1px var\(--thumb-ring\)/);
});

it.each(PALETTE_THEMES)("%s 身：队列那句「耗时」用品牌色，且压在它自己那块面板底上够 4.5:1", (theme: PaletteTheme) => {
  // 2026-11-17 苏醒第二轮批注：「耗时：34S 文字用品牌色」。这是全站唯一一处品牌红文字，
  // 落点写死在那条规则里——品牌色当正文色用的地方每多一处，它就便宜一处。
  const panel = readFileSync("src/components/CloneQueuePanel.svelte", "utf8");
  expect(decl(panel, ".queue-row-cost", "color")).toBe("var(--accent-text)");
  // 对比度是压在这条规则自己的底上算的：同一句换到 --ink-3 控件底上只剩 4.17:1
  expect(decl(panel, ".queue-row", "background")).toBe("var(--ink-2)");
  expect(contrast(tokenValue("--accent-text", theme), tokenValue("--ink-2", theme)), theme + " 身红字压在抬起面上").toBeGreaterThanOrEqual(4.5);
  // 只认那颗 token，不许现场挑一颗红
  expect(panel).not.toMatch(/color:\s*#f24e4e/);
});


it("品牌红当文字/图标用只许引 --accent-text（那颗是按「压在抬起面上够 4.5」算的）", () => {
  // --accent 是「底」那一档：浅色身它仍是 #f24e4e，压在浅底上只有 2.8~3.5:1；
  // --accent-strong 是「红底按钮 hover」那一档，浅色身拿去当字色 4.15:1。
  // border-color / background / accent-color 不算字色——那些场合浅色身就该用原色那颗，
  // 所以这条只管 color: / fill: / stroke:（前面带 - 的一律放过）和 class 里那颗 text-accent。
  const offenders: string[] = [];
  for (const [name, src] of Object.entries(SOURCES)) {
    for (const m of src.matchAll(/(?<![-\w])(color|fill|stroke):\s*var\(--accent(?:-strong)?\)/g)) {
      offenders.push(name + " → " + m[0].trim());
    }
    // class 侧同一个道理：text-accent 指的是「底」那一档（tailwind colors.accent），文字要写 text-accent-read
    for (const m of src.matchAll(/\btext-accent(?![-\w])/g)) offenders.push(name + " → class text-accent");
  }
  expect(offenders, "这些红字要换 --accent-text：" + offenders.join("；")).toEqual([]);
});

it("顶栏的计数与选区、右栏的提示词正文都退到次级：亮的是标题，不是读出（2026-12-30 苏醒）", () => {
  // 他的原话：「字体再统一暗一点，这样有主次」，红框圈了三处 —— 顶栏右上那一排计数、
  // 左上「已选 N 张图片」那一截、右栏两块提示词正文。三处原先都比标题抢眼或一样抢眼。
  const chips = readFileSync("src/components/TypeChips.svelte", "utf8");
  const feed = readFileSync("src/components/Feed.svelte", "utf8");
  const card = readFileSync("src/components/PromptCard.svelte", "utf8");
  const appCss = readFileSync("src/app.css", "utf8");

  // ① 计数：没选中的那几颗退到地板那一档；选中的那颗仍旧是正文那一档，且这不是漏改——
  //    它压在自己那层 14% 红淡底上，浅色身换 --text-2 只有 4.44:1（palette-contrast-pairs
  //    会点名），暗到那儿就是极限。下面那条断言把「亮着的那颗是选中的那颗」钉住。
  expect(decl(chips, ".chip", "color")).toBe("var(--text-3)");
  expect(decl(chips, ".chip.on", "color")).toBe("var(--text-1)");
  // 数字自己压 opacity 那把刀收掉：3.9:1 比地板还低一档，而同一颗里的图标仍旧 6.5:1
  expect(chips).not.toMatch(/\.chip \.n \{[^}]*opacity/);
  expect(chips).not.toMatch(/\.chip\.on \.n/);

  // ② 选区那一截不再自己发红：这一行的正文色由外层 text-muted 给，红是这一行里最亮的东西
  expect(feed).toMatch(/<span class="toolbar-selection ml-2 inline-flex items-center gap-1">/);
  expect(feed).not.toMatch(/toolbar-selection[^"]*text-accent-read/);

  // ③ 提示词正文退到次级；折叠态那处 text-fg 一起摘了，否则它会反过来盖住这条声明
  expect(decl(appCss, ".prompt-box", "color")).toBe("var(--text-2)");
  expect(card).not.toMatch(/class="prompt-box[^"]*\btext-fg/);

  for (const theme of PALETTE_THEMES) {
    // 退档不许退到读不出来：三处都仍站在正文 4.5:1 以上
    expect(contrast(tokenValue("--text-3", theme), tokenValue("--ink-2", theme)), theme + " 身未选中的计数").toBeGreaterThanOrEqual(4.5);
    // 常态必须比「当前那一类」暗：整排同深就等于这一轮白做
    expect(contrast(tokenValue("--text-3", theme), tokenValue("--ink-2", theme)))
      .toBeLessThan(contrast(tokenValue("--text-1", theme), tokenValue("--ink-2", theme)));
    expect(contrast(tokenValue("--text-2", theme), tokenValue("--ink-1", theme)), theme + " 身提示词正文").toBeGreaterThanOrEqual(4.5);
    // 「退一档」要真的退了一档：和标题同深就等于这三条声明白写
    expect(tokenValue("--text-2", theme)).not.toBe(tokenValue("--text-1", theme));
    expect(tokenValue("--text-3", theme)).not.toBe(tokenValue("--text-2", theme));
  }
});
