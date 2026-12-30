import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { tokenValue } from "./fixtures/css-tokens";

/**
 * 全站缩略图的形状语言钉在这里：常态无框、hover 只放大画面、选中才有那一圈描边。
 * 这条测试读 app.css 而不是截图，是因为「无框」这件事在 jsdom 里量不出来，
 * 但代码写歪（比如有人手滑把 hover 描边加回来）能被它当场抓住。
 */

const css = postcss.parse(readFileSync("src/app.css", "utf8"));
const source = readFileSync("src/app.css", "utf8");

type ThumbRule = Parameters<Parameters<typeof css.walkRules>[0]>[0];

function ruleOf(selector: string): ThumbRule | null {
  let found: ThumbRule | null = null;
  css.walkRules((rule) => {
    const parts = rule.selector.split(",").map((s) => s.trim());
    if (parts.includes(selector) && !found) found = rule;
  });
  return found;
}

function decls(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  ruleOf(selector)?.walkDecls((decl) => { out[decl.prop] = decl.value; });
  return out;
}

function keyframes(): string[] {
  const names: string[] = [];
  css.walkAtRules("keyframes", (atRule) => { names.push(atRule.params); });
  return names;
}

it("卡片常态无框无阴影，圆角和底色走 token", () => {
  const card = decls(".media-card");
  expect(card.border).toBe("0");
  expect(card["box-shadow"]).toBeUndefined();
  expect(card["border-radius"]).toBe("var(--thumb-radius)");
  expect(card["overflow"]).toBe("hidden");
  expect(card.background).toBe("var(--thumb-bg)");
});

it("hover 什么都不加：描边只留给选中态，反馈全在画面放大", () => {
  // 卡片本体在 hover 时不画描边也不画阴影 —— 选中是唯一的描边状态，才有意义
  const hover = decls(".media-card:hover");
  expect(hover["box-shadow"]).toBeUndefined();
  expect(hover.outline).toBeUndefined();
  // 环挪到 ::after 之后，hover 也不许在那颗覆盖层上加戏：选中仍是唯一的描边状态
  expect(ruleOf(".media-card:hover::after")).toBeNull();
  // hover 描边这个概念整体废掉了，token 也不该留下尸体
  expect(source).not.toContain("--thumb-hover-ring");
});

it("唯一的 hover 反馈是画面推近，图片与 hover 播放的视频同一档", () => {
  expect(decls(".media-card:hover .media-card-img").transform).toContain("scale(1.09)");
  expect(decls(".media-card:hover .media-card-video").transform).toContain("scale(1.09)");
});

it("选中态只有画在 ::after 覆盖层上的那一圈 1px 描边，卡片身上什么都不加", () => {
  // 环为什么必须走 ::after：inset 阴影算卡片自己背景层的一环、outline 排在子层之前绘制，
  // 而图区 .media-card-media 是 position:relative 的独立绘制层，两样都被它整个盖住——
  // 描边写了、只有页脚那截看得见（2026-11-15 苏醒：内描边不在最上层）。都不许换回去。
  // 卡片本体现在一颗阴影都没有：那颗 0 4px 14px 的黑投影落在框外，浅色身就是卡外围一圈
  // 灰光（2026-12-29 苏醒点名去掉），也不许拿 inset 阴影或 outline 当替代品塞回来。
  const selected = decls(".media-card.is-selected");
  expect(selected["box-shadow"], "选中态不许再有外投影").toBeUndefined();
  expect(selected.outline).toBeUndefined();
  // 环的载体：铺满整卡、不吃鼠标、圆角跟卡片、压在「再次创作」角标（z-index:2）之上
  const layer = decls(".media-card::after");
  expect(layer.content).toBe('""');
  expect(layer.position).toBe("absolute");
  expect(layer.inset).toBe("0");
  expect(layer["z-index"]).toBe("3");
  expect(layer["pointer-events"]).toBe("none");
  expect(layer["border-radius"]).toBe("inherit");
  expect(layer["box-shadow"]).toBe("none");
  expect(decls(".media-card.is-selected::after")["box-shadow"]).toBe("inset 0 0 0 1px var(--thumb-ring)");
});

it("图区独立裁剪，放大不会溢到页脚上", () => {
  expect(decls(".media-card-media").overflow).toBe("hidden");
  const img = decls(".media-card-img");
  expect(img.position).toBe("absolute");
  expect(img.opacity).toBe("0");
  expect(decls(".media-card-img.is-loaded").opacity).toBe("1");
});

it("hover 播放层铺满图区，淡入压掉海报到首帧的硬切", () => {
  const video = decls(".media-card-video");
  expect(video.position).toBe("absolute");
  expect(video.inset).toBe("0");
  expect(video.animation).toContain("thumbVideoFade");
  expect(keyframes()).toContain("thumbVideoFade");
});

it("图未到达时有扫光占位，页脚不依赖它", () => {
  expect(keyframes()).toContain("thumbShimmer");
  const skeleton = decls(".media-card-skeleton");
  expect(skeleton.animation).toContain("thumbShimmer");
  expect(skeleton["pointer-events"]).toBe("none");
  // 页脚是实体底，必须是不透明色，不能半透明压在图上
  expect(decls(".media-card-footer").background).toBe("var(--thumb-bg)");
});

it("NEW 从呼吸角标退成名字前的红点，动画已删干净", () => {
  const dot = decls(".media-card-name.has-new::before");
  expect(dot["border-radius"]).toBe("var(--r-circle)");
  expect(dot.background).toBe("var(--thumb-accent)");
  expect(source).not.toContain("newGlow");
  expect(source).not.toContain(".new-badge");
});

it("页脚底色是压暗的那一档，不能悄悄漂回亮灰", () => {
  // 用户反馈 #27272a 太亮，文字条压不住画面；定在 #1c1c20，比图区底色 #1a1a1d 略亮一档，
  // letterbox 与页脚还分得开。改值必须同时改这里。
  // 2026-11-06：这两个值收进 :root token（--thumb-bg / --thumb-media-bg），所以比的是
  // 解出来的真值，不是源码字面量。#1c1c20 → #1d1d22（ink-2，肉眼同级），
  // #1a1a1d → #141418（ink-1，图区底压深一档，页脚与 letterbox 反而分得更开）。
  expect(tokenValue("--thumb-bg")).toBe("#1d1d22");
  expect(tokenValue("--thumb-media-bg")).toBe("#141418");
  // 关系比数值更该守：页脚必须比图区底暗得住、又不能亮回原本被嫌弃的那档灰。
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  expect(lum(tokenValue("--thumb-bg"))).toBeGreaterThan(lum(tokenValue("--thumb-media-bg")));
  expect(lum(tokenValue("--thumb-bg"))).toBeLessThan(lum("#27272a"));
});
