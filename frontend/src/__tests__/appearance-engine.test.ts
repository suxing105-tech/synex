import { beforeEach, describe, expect, it } from "vitest";
import {
  APPEARANCE_STORAGE_KEY,
  appearanceVars,
  contrastRatio,
  CUSTOM_FONT_FAMILY,
  defaultAppearance,
  defaultDarkSeeds,
  defaultPreset,
  deriveTokens,
  isFactoryDark,
  loadAppearance,
  mixColor,
  normalizeAppearance,
  parseHexColor,
  relativeLuminance,
  resolveMode,
  saveAppearance,
  seedsFor,
  SYSTEM_MODE_CACHE_KEY,
  themePresets,
  type AppearanceConfig,
  type PaletteName,
} from "../lib/appearance";
import { COLOR_TOKEN_NAMES, tokenValue } from "./fixtures/css-tokens";

/**
 * 外观引擎的用例（0.2.67 外观功能第一批）。
 *
 * 这一块最值得测的不是「能不能算出颜色」，而是「算出来的颜色读不读得清」：
 * 亮色主题不是把深色反过来就行，文本三档、强调色当文字用、accent 实心块上的字色，
 * 四处都要各自过对比度。种子有 4 套预设 × 深浅两身 × 高对比开关 = 16 组合，
 * 逐组合实算，别靠「看着还行」。
 */

/** 名单真源在 fixtures/css-tokens.ts：深色身、浅色身、派生结果三处拿同一份对账。 */
const TOKEN_KEYS = [...COLOR_TOKEN_NAMES].map((name) => "--" + name).sort();

/** 两个 hex 的单通道最大差，用来量「肉眼看不看得出来」。 */
function channelGap(a: string, b: string): number {
  const left = parseHexColor(a);
  const right = parseHexColor(b);
  if (!left || !right) return 255;
  return Math.max(...[0, 1, 2].map((i) => Math.abs(left[i] - right[i])));
}

const cases: { label: string; mode: PaletteName; hc: boolean; tokens: Record<string, string>; bg: string; fg: string; accent: string }[] = [];
for (const preset of themePresets) {
  for (const mode of ["dark", "light"] as PaletteName[]) {
    for (const hc of [false, true]) {
      const seeds = preset.palettes[mode];
      cases.push({
        label: `${preset.id} / ${mode}${hc ? " / 高对比" : ""}`,
        mode, hc,
        tokens: deriveTokens(seeds, mode, hc),
        bg: seeds.bg, fg: seeds.fg, accent: seeds.accent,
      });
    }
  }
}

describe("颜色数学", () => {
  it("黑白对比度是 21，同色是 1", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrastRatio("#f24e4e", "#f24e4e")).toBeCloseTo(1, 5);
  });

  it("混色两端与中点", () => {
    expect(mixColor("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixColor("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(mixColor("#000000", "#ffffff", 0.5)).toBe("#808080");
  });

  it("三位缩写按位复制展开", () => {
    expect(mixColor("#fff", "#000", 0)).toBe("#ffffff");
  });

  it("相对亮度只认实际色值，不认写法", () => {
    expect(relativeLuminance("#fff")).toBeCloseTo(relativeLuminance("#ffffff"), 10);
  });
});

describe("派生出来的每一套都要读得清", () => {
  it("预设 × 深浅 × 高对比的组合都覆盖到了", () => {
    expect(cases).toHaveLength(themePresets.length * 2 * 2);
    expect(themePresets.length).toBe(4);
  });

  it.each(cases)("$label：token 名单一个不多一个不少", (entry) => {
    expect(Object.keys(entry.tokens).sort()).toEqual(TOKEN_KEYS);
  });

  it.each(cases)("$label：文本三档按对比度排队且都不低于下限", (entry) => {
    const ratio = entry.hc ? 7 : 4.5;
    const { "--text-1": t1, "--text-2": t2, "--text-3": t3, "--ink-2": ink2, "--ink-3": ink3 } = entry.tokens;
    const c1 = contrastRatio(t1, entry.bg);
    const c2 = contrastRatio(t2, entry.bg);
    const c3 = contrastRatio(t3, entry.bg);
    expect(c1, "正文色在底色上").toBeGreaterThanOrEqual(ratio);
    expect(c2, "次要色在底色上").toBeGreaterThanOrEqual(ratio);
    expect(c3, "最弱一档在底色上").toBeGreaterThanOrEqual(ratio);
    // 层级：正文 > 次要 > 最弱，一档不该比上一档更醒目
    expect(c2, "次要色不该比正文更醒目").toBeLessThanOrEqual(c1 + 0.001);
    expect(c3, "最弱一档不该比次要色更醒目").toBeLessThanOrEqual(c2 + 0.001);
    // 实际落点：次要色最常压在控件底上，最弱一档最常压在抬起面上
    expect(contrastRatio(t2, ink3), "次要色压在控件底上").toBeGreaterThanOrEqual(ratio);
    expect(contrastRatio(t3, ink2), "最弱一档压在抬起面上").toBeGreaterThanOrEqual(ratio);
  });

  it.each(cases)("$label：强调色当文字用要过线，实心块上的字取两色里更清楚的", (entry) => {
    const ratio = entry.hc ? 7 : 4.5;
    const { "--accent-text": accentText, "--accent-ink": accentInk } = entry.tokens;
    expect(contrastRatio(accentText, entry.bg), "强调色文字压在底色上").toBeGreaterThanOrEqual(ratio);
    // 红字真正住的地方不是 app 底，是输入框/页脚那一档抬起面：地板必须按它算（见上面 text3 同一条）
    expect(contrastRatio(accentText, entry.tokens["--ink-2"]), "强调色文字压在抬起面上").toBeGreaterThanOrEqual(ratio);
    const onBg = contrastRatio(entry.accent, entry.bg);
    const onFg = contrastRatio(entry.accent, entry.fg);
    // 实心按钮上的字不再直接取「两档底里更清楚的那一颗」：浅色身那颗纯白压 hover 那档只剩 3.5，
    // 鼠标一放上去就看不清。现在先按底色挑一边起手，再往更极端的方向收到两档底都够线为止。
    // 这里不跟着高对比抬到 7：那颗字压的是全站最亮的实心块，纯黑压出厂红只有 5.64，抬到 7
    // 等于逼按钮放弃品牌红，不是把字调清楚能解决的事。
    expect(contrastRatio(entry.accent, accentInk), "常态实心底上的字").toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(entry.tokens["--accent-strong"], accentInk), "hover 那档底上的字").toBeGreaterThanOrEqual(4.5);
    expect(Math.max(onBg, onFg), "两档底都不够清楚，这颗强调色不能用作实心底").toBeGreaterThanOrEqual(3);
    // 收的方向只能离实心块更远，不许往块里钻：往回走意味着这颗字在实心块上更糊，
    // 只是那两条 4.5 恰好没抓住它。（起手那颗 = 两档底里更清楚的哪一档）
    const baseInk = onBg > onFg ? entry.bg : entry.fg;
    const gap = (c: string) => relativeLuminance(c) - relativeLuminance(entry.accent);
    expect(
      Math.sign(gap(accentInk)) === Math.sign(gap(baseInk)) || gap(accentInk) === 0,
      "实心块上的字跑到了实心块另一侧",
    ).toBe(true);
    expect(Math.abs(gap(accentInk)), "实心块上的字比起手那颗更贴近实心块").toBeGreaterThanOrEqual(Math.abs(gap(baseInk)));
  });

  it.each(cases)("$label：墨阶从底色往上单调走，分隔线比最强那道还弱", (entry) => {
    // 深色是越往上越亮，亮色是越往上越暗，方向相反但都必须单调 ——
    // 中间任何一档回头，界面上就会出现「面板比它上面那层控件还深」这种脏层。
    const dir = entry.mode === "dark" ? 1 : -1;
    // rise：把「靠上层」统一成正向 —— 深色是越往上越亮，亮色是越往上越暗，
    // 换个符号两边就能用同一条「必须往上走」的断言。
    const rise = (hex: string) => relativeLuminance(hex) * dir;
    const steps = [0, 1, 2, 3, 4, 5].map((n) => rise(entry.tokens[`--ink-${n}`]));
    for (let i = 1; i < steps.length; i += 1) {
      expect(steps[i], "ink-" + i).toBeGreaterThanOrEqual(steps[i - 1] - 1e-9);
    }
    expect(rise(entry.tokens["--line-soft"]), "弱分隔线要比默认分隔线更靠近底色").toBeLessThanOrEqual(rise(entry.tokens["--line"]) + 1e-9);
    expect(rise(entry.tokens["--line"]), "默认分隔线不该强过 --line-strong").toBeLessThanOrEqual(rise(entry.tokens["--line-strong"]) + 1e-9);
  });
});

describe("深浅两身的差异是方向性的", () => {
  it("深色的海拔往白里抬，亮色的海拔往黑里压", () => {
    const dark = deriveTokens(defaultDarkSeeds, "dark", false);
    const light = deriveTokens(defaultPreset.palettes.light, "light", false);
    expect(dark["--raise-1"].startsWith("rgb(255 255 255 /")).toBe(true);
    expect(light["--raise-1"].startsWith("rgb(0 0 0 /")).toBe(true);
    expect(dark["--shade-1"]).toBe(light["--shade-1"]);
  });

  it("亮色下墨阶是从亮到暗，深色下相反", () => {
    const dark = deriveTokens(defaultDarkSeeds, "dark", false);
    const light = deriveTokens(defaultPreset.palettes.light, "light", false);
    expect(relativeLuminance(dark["--ink-5"])).toBeGreaterThan(relativeLuminance(dark["--ink-0"]));
    expect(relativeLuminance(light["--ink-5"])).toBeLessThan(relativeLuminance(light["--ink-0"]));
  });

  it("同一个红：深色那身直接当文字用，亮色那身必须压暗", () => {
    const dark = deriveTokens(defaultDarkSeeds, "dark", false);
    const light = deriveTokens(defaultPreset.palettes.light, "light", false);
    // 两身的红字都不再等于 accent：地板是「自家淡底压在 ink-2 上」，深色身也要往正文色收一档
    // 才能在 rgb(var(--accent-rgb)/22%) 的选中标记上够 4.5（原来等于 accent，压进淡底只剩 3.6）。
    expect(dark["--accent-text"]).not.toBe(dark["--accent"]);
    expect(contrastRatio(dark["--accent-text"], dark["--accent"])).toBeLessThan(4.5);
    expect(light["--accent-text"]).not.toBe(light["--accent"]);
    expect(relativeLuminance(light["--accent-text"])).toBeLessThan(relativeLuminance(light["--accent"]));
  });

  it("高对比度不是只把字调粗一点：文本和描边都收到更紧的档", () => {
    const seeds = defaultPreset.palettes.dark;
    const normal = deriveTokens(seeds, "dark", false);
    const hc = deriveTokens(seeds, "dark", true);
    expect(contrastRatio(hc["--text-2"], hc["--ink-3"])).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(normal["--text-2"], normal["--ink-3"])).toBeLessThan(contrastRatio(hc["--text-2"], hc["--ink-3"]));
    expect(contrastRatio(hc["--line"], hc["--ink-1"])).toBeGreaterThan(contrastRatio(normal["--line"], normal["--ink-1"]));
  });

  it("默认预设的深色派生结果和出厂 :root 在肉眼同一档内（单通道差 ≤8/255）", () => {
    // 这一条是给「默认外观一个像素都不动」兜底的：运行期出厂配置不写内联变量，
    // 但用户只要动过任何一颗种子，颜色就换成现算的那一套。两套差得多的话，
    // 「动一下再改回来」就会看见画面跳一下，所以现在把它们钉在同一档里。
    const derived = deriveTokens(defaultDarkSeeds, "dark", false);
    for (const name of ["--ink-1", "--ink-2", "--ink-3", "--ink-4", "--ink-5", "--line", "--line-soft", "--text-2", "--text-3"]) {
      const gap = channelGap(derived[name], tokenValue(name));
      expect(gap, `${name}：派生 ${derived[name]} 对不上出厂 ${tokenValue(name)}`).toBeLessThanOrEqual(8);
    }
  });
});

describe("配置收成", () => {
  it("坏数据、缺字段、非法色值一律退回默认，不整份作废", () => {
    expect(normalizeAppearance(null)).toEqual(defaultAppearance);
    expect(normalizeAppearance({ mode: "pink", highContrast: "yes" })).toEqual(defaultAppearance);
    const partial = normalizeAppearance({ mode: "light", palettes: { dark: { bg: "#101010", fg: "#eee", accent: "#f00" } } });
    expect(partial.mode).toBe("light");
    expect(partial.palettes.dark.bg).toBe("#101010");
    expect(partial.palettes.light).toEqual(defaultPreset.palettes.light);
    expect(normalizeAppearance({ palettes: { dark: { bg: "red", fg: "#eee", accent: "#f00" } } }).palettes.dark).toEqual(defaultPreset.palettes.dark);
  });

  it("自定义字体只认后端给的 id 形状，别的都当没挑", () => {
    expect(normalizeAppearance({ font: { id: "a1b2c3", label: "我的字体" } }).font).toEqual({ id: "a1b2c3", label: "我的字体" });
    expect(normalizeAppearance({ font: { id: "../乱来", label: "x" } }).font).toBeNull();
    expect(normalizeAppearance({ font: "SeekX Custom" }).font).toBeNull();
  });

  it("localStorage 走一轮往返", () => {
    localStorage.clear();
    expect(loadAppearance()).toEqual(defaultAppearance);
    const next: AppearanceConfig = {
      mode: "light",
      preset: "mist",
      palettes: { dark: { bg: "#101010", fg: "#eeeeee", accent: "#ff0000" }, light: defaultPreset.palettes.light },
      highContrast: true,
      font: { id: "deadbeef", label: "演示字体" },
    };
    saveAppearance(next);
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).not.toBeNull();
    expect(loadAppearance()).toEqual(next);
    localStorage.setItem(APPEARANCE_STORAGE_KEY, "{坏 JSON");
    expect(loadAppearance()).toEqual(defaultAppearance);
    localStorage.clear();
  });
});

describe("首帧该写什么", () => {
  beforeEach(() => localStorage.clear());

  it("出厂配置在深色下一个内联变量都不写", () => {
    const config = structuredClone(defaultAppearance);
    expect(isFactoryDark(config, "dark")).toBe(true);
    const result = appearanceVars(config, "dark");
    expect(result.vars).toEqual({});
    expect(result.attrs).toEqual({ "data-theme": "dark" });
    expect(result.background).toBe(defaultDarkSeeds.bg);
  });

  it("跟随系统在探测回来之前先按深色亮", () => {
    expect(resolveMode("system", null)).toBe("dark");
    expect(resolveMode("system", "light")).toBe("light");
    expect(resolveMode("light", "dark")).toBe("light");
  });

  it("开了高对比度或挂了字体就不再走「什么都不写」那条路", () => {
    const hc = { ...structuredClone(defaultAppearance), highContrast: true };
    expect(isFactoryDark(hc, "dark")).toBe(false);
    expect(Object.keys(appearanceVars(hc, "dark").vars).length).toBeGreaterThan(40);
    const fonted = { ...structuredClone(defaultAppearance), font: { id: "abcd1234", label: "我的字体" } };
    expect(isFactoryDark(fonted, "dark")).toBe(false);
    expect(appearanceVars(fonted, "dark").vars["--font-custom"]).toBe('"' + CUSTOM_FONT_FAMILY + '"');
    expect(appearanceVars(fonted, "dark").attrs["data-font"]).toBe("custom");
  });

  it("出厂配置解析到亮色时照样要写亮色那一套", () => {
    const config = structuredClone(defaultAppearance);
    const result = appearanceVars(config, "light");
    expect(result.vars["--ink-0"]).toBe(defaultPreset.palettes.light.bg);
    expect(result.background).toBe(defaultPreset.palettes.light.bg);
    expect(isFactoryDark(config, "light")).toBe(false);
  });

  it("模式缓存只认 dark/light", () => {
    localStorage.setItem(SYSTEM_MODE_CACHE_KEY, "light");
    expect(loadAppearance().mode).toBe("system");
    localStorage.setItem(SYSTEM_MODE_CACHE_KEY, "紫色");
    expect(resolveMode("system", null)).toBe("dark");
  });

  it("当前生效的那一身种子跟着解析出的模式走", () => {
    const config = { ...structuredClone(defaultAppearance), mode: "light" as const };
    expect(seedsFor(config, "light")).toEqual(defaultPreset.palettes.light);
    expect(seedsFor(config, "dark")).toEqual(defaultPreset.palettes.dark);
  });
});
