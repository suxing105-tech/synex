import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { tokenValue } from "./fixtures/css-tokens";

it("选中缩略图只有 1px 内描边、没有外阴影，且这是唯一的描边状态", () => {
  // 描边口径改了三次：outline 2px 外描边（显粗、啃间距）→ 1px inset box-shadow → outline 1px +
  // outline-offset:-1px。后两种都被图区 .media-card-media（position:relative，独立绘制层）整个
  // 盖住：只有页脚那截看得见，2026-11-15 苏醒因此点名「内描边不在最上层」。现在环画在卡片自己
  // 那颗 ::after 覆盖层上——绝对定位的最后一个子层，按树序排在图区之后，压得住。
  // .masonry-scroller 那 2px 余量留着，但它不再是为投影留的（环收在卡面内侧不外溢）。
  const css = postcss.parse(readFileSync("src/app.css", "utf8"));
  const declarations: Record<string, string> = {};
  css.walkRules(".media-card.is-selected", rule => {
    rule.walkDecls(decl => { declarations[decl.prop] = decl.value; });
  });
  // 卡片本体一颗阴影都不许有：环必须走覆盖层，框外那一圈投影 2026-12-29 被点名撤掉
  // （浅色身白底上糊一圈黑投影 = 一整圈灰光）。inset 阴影和 outline 都不许当替代品。
  expect(declarations["box-shadow"], "选中态不许再有外投影").toBeUndefined();
  expect(declarations.outline).toBeUndefined();
  const ring: Record<string, string> = {};
  css.walkRules(".media-card.is-selected::after", rule => {
    rule.walkDecls(decl => { ring[decl.prop] = decl.value; });
  });
  expect(ring["box-shadow"]).toBe("inset 0 0 0 1px var(--thumb-ring)");
  const layer: Record<string, string> = {};
  css.walkRules(".media-card::after", rule => {
    rule.walkDecls(decl => { layer[decl.prop] = decl.value; });
  });
  expect(layer.position).toBe("absolute");
  expect(layer.inset).toBe("0");
  expect(layer["pointer-events"]).toBe("none");
  expect(layer["box-shadow"]).toBe("none");

  // hover 不画描边：否则选中跟未选中长得一样，圈就没意义了
  let hoverShadow: string | undefined;
  css.walkRules(".media-card:hover", rule => {
    rule.walkDecls(decl => { if (decl.prop === "box-shadow") hoverShadow = decl.value; });
  });
  expect(hoverShadow).toBeUndefined();

  // 环的颜色沿用 2026-09-30 的定案：中性灰白，不用强调色
  const root: Record<string, string> = {};
  css.walkRules(":root", rule => {
    rule.walkDecls(decl => { root[decl.prop] = decl.value; });
  });
  // 2026-11-06 起环色引 --text-1：#d4d4d4 → #f4f4f5，亮一档但仍是中性白，
  // 没有改成强调色（下面这条就是钉住这件事的）。
  expect(root["--thumb-ring"]).toBe("var(--text-1)");
  expect(tokenValue("--thumb-ring")).toBe("#f4f4f5");
  expect(tokenValue("--thumb-ring")).not.toBe(tokenValue("--accent"));
});

// 「选中的样子」在三个地方各写一遍：图片/视频/音频卡在 app.css，文本卡在 Feed 的 <style>，
// 小图（详情面板头图、参考帧、素材选择器）在 app.css 的 .media-chip。只清掉一种，换一类卡
// 就又长出一圈投影——所以这条闸一次扫三处，任何向框外扩散的阴影都不许（2026-12-29 苏醒）。
function splitShadowParts(value: string): string[] {
  // 按逗号分支，但括号里的逗号不算（rgba(0, 0, 0, 0.45) 自己带逗号）
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function outerShadows(file: string, cssText: string): string[] {
  const bad: string[] = [];
  postcss.parse(cssText).walkRules((rule) => {
    if (!rule.selector.includes(".is-selected")) return;
    rule.walkDecls("box-shadow", (decl) => {
      for (const part of splitShadowParts(decl.value)) {
        // 合法写法只有「0 0 0 Npx 颜色」和它的 inset 版本：横向偏移 0、纵向偏移 0、模糊 0,
        // 只有 spread 撑出那一圈 1px 环。模糊或偏移非零，就是往框外画了一圈光。
        const bits = part.trim().split(" ").filter((b) => b !== "" && b !== "inset");
        if (bits.slice(0, 3).some((b) => parseFloat(b) !== 0)) {
          bad.push(file + " :: " + rule.selector + " -> " + decl.value);
        }
      }
    });
  });
  return bad;
}

it("四类卡与小图的选中态都不许向框外扩散的阴影", () => {
  const feed = readFileSync("src/components/Feed.svelte", "utf8");
  const feedCss = feed.slice(feed.indexOf("<style>") + 7, feed.lastIndexOf("</style>"));
  const offenders = [
    ...outerShadows("src/app.css", readFileSync("src/app.css", "utf8")),
    ...outerShadows("Feed.svelte", feedCss),
  ];
  expect(offenders.join(" | "), "选中态不许有外投影（只许那一圈 0 0 0 1px 的环）").toBe("");
});
