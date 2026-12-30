import { afterEach, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { modalFocus } from "../lib/modal-focus";

/**
 * 弹层 root 的那一圈浏览器默认焦点环（2026-12-29 苏醒：按空格放大缩略图，图片四周多一条黑边线；
 * 双击同一张卡却没有）。
 *
 * 差的不是打开方式，是焦点的来路：两种路径最后都把焦点收进同一颗面板 root
 * （`<section class="inline-viewer …" tabindex="-1" use:modalFocus>`），但键盘路径会让浏览器判定
 * `:focus-visible` 命中，于是给整块面板补一圈 UA 默认环（outline-style: auto）。这圈环铺满整个
 * 中间栏，顶边画在视口外被裁掉，剩下的左右下三段正好把图片框起来 —— 浅色身上它是近黑色，
 * 读起来就是「图片自带黑边」。鼠标双击时 :focus-visible 不命中，所以没有环。
 *
 * 修法是一处真源：modalFocus 给面板 root 打 data-modal-focus，app.css 只在这一颗标记上关环。
 * 面板不是控件，画在它身上的一圈环没有信息量；Tab 走进面板里真正的按钮、输入框、开关时，
 * 那些可见焦点环必须原样保留 —— 所以下面第三、四条同时钉住「不许把焦点环全站关掉」。
 */

const read = (rel: string) => readFileSync(rel, "utf8");
let destroyers: Array<() => void> = [];

afterEach(() => {
  destroyers.forEach((f) => f());
  destroyers = [];
  document.body.innerHTML = "";
});

it("modalFocus 把焦点收进面板 root，并给这颗 root 打上焦点环标记", () => {
  const panel = document.createElement("section");
  panel.setAttribute("tabindex", "-1");
  document.body.append(panel);

  const handle = modalFocus(panel);
  destroyers.push(() => handle.destroy());

  // 这颗属性是 app.css 唯一的抓手：没有它，那一圈 UA 环就只能靠 14 处组件各挂一个 class 去关
  expect(panel.hasAttribute("data-modal-focus"), "root 必须带 data-modal-focus").toBe(true);
  expect(document.activeElement).toBe(panel);
});

it("app.css 关掉带标记面板 root 的焦点环，且那颗标记的名字与 action 写的对得上", () => {
  // 名字两头各写一遍就会静默失效：action 改成别的 dataset key，CSS 那条规则照样解析得过、
  // 就是匹配不上任何元素，环又回来了。所以这里拿 modal-focus.ts 的源码对账。
  expect(read("src/lib/modal-focus.ts")).toMatch(/dataset\.modalFocus\s*=/);

  const css = postcss.parse(read("src/app.css"));
  const off: string[] = [];
  css.walkRules((rule) => {
    if (!rule.selectors.some((s) => s.includes("[data-modal-focus]"))) return;
    rule.walkDecls(/^outline/, (decl) => {
      const bare = decl.value.trim().toLowerCase();
      if (bare === "none" || bare === "0" || bare === "medium none currentcolor") off.push(decl.prop + ": " + decl.value);
    });
  });
  expect(off.length, "必须有一条 [data-modal-focus] 的 outline: none").toBeGreaterThan(0);
  // :focus 与 :focus-visible 都要盖住：UA 那圈 auto 环算的是 visible，只写前者照样画得出来
  const selectors: string[] = [];
  css.walkRules((rule) => {
    selectors.push(...rule.selectors.filter((s) => s.includes("[data-modal-focus]")));
  });
  expect(selectors.some((s) => s.endsWith(":focus")), "要覆盖 :focus").toBe(true);
  expect(selectors.some((s) => s.endsWith(":focus-visible")), "要覆盖 :focus-visible").toBe(true);
});

it("焦点环只许在带标记的面板 root 上关，不许出现全站关掉的写法", () => {
  const css = postcss.parse(read("src/app.css"));
  const global: string[] = [];
  css.walkRules((rule) => {
    rule.walkDecls(/^outline(-style)?$/, (decl) => {
      const value = decl.value.trim().toLowerCase();
      if (value !== "none" && value !== "0" && value !== "medium none currentcolor") return;
      for (const sel of rule.selectors) {
        // 去掉伪类后什么都不剩 = 这条规则对所有元素的焦点都生效，键盘可达性当场归零
        const anchor = sel.replace(/:focus(-visible|-within)?/g, "").replace(/\*|[\s>+,~]+/g, "");
        if (!anchor) global.push(sel + " { " + decl.prop + ": " + decl.value + " }");
      }
    });
  });
  expect(global.join(" | "), "不许全站关闭焦点环（只许挂在具体控件或面板 root 上）").toBe("");
});

it("开关那颗可见焦点环还在：修黑边线时不许顺手把控件的环一起关掉", () => {
  const css = postcss.parse(read("src/app.css"));
  const ring: Record<string, string> = {};
  css.walkRules(".settings-switch input:focus-visible + .switch-track", (rule) => {
    rule.walkDecls((decl) => { ring[decl.prop] = decl.value; });
  });
  expect(ring.outline, "开关聚焦时必须还有一圈 accent 环").toBe("2px solid var(--accent)");
});
