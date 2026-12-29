import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { resolveCssVar } from "./fixtures/css-tokens";

const read = (path: string) => readFileSync(resolve(process.cwd(), "src", path), "utf8");
const css = postcss.parse(read("app.css"));

describe("设置与反推使用底色交互", () => {
  it("设置占满窗口，正文按窗口加宽、文字限行长并独立滚动", () => {
    const source = read("components/SettingsModal.svelte");
    expect(source).toContain('fixed inset-0 z-[60] bg-bg');
    expect(source).toContain('settings-shell w-full h-full');
    expect(source).toContain('settings-content min-w-0 overflow-y-auto');
    // 正文宽度跟着窗口加宽：最大化时不再是一条 820px 的窄柱（0.2.23 后用户反馈「太空」）。
    expect(source).toMatch(/\.settings-page \{ width: min\(100%, 1440px\); padding: 40px clamp\(/);
    expect(source).toContain('.settings-page { width: min(100%, 1440px);');
    expect(source).not.toContain('max-width: 820px');
    expect(source).not.toMatch(/\.settings-page \{ max-width: \d+px/);
    // 加宽的是卡片与行，文字仍限行长，避免说明拉成一条横线。
    expect(source).toMatch(/\.section-description \{[^}]*max-width: 88ch/);
    expect(read('app.css')).toMatch(/\.setting-row-desc \{[^}]*max-width: 88ch/);
    expect(read('app.css')).toMatch(/\.settings-hint \{[^}]*max-width: 88ch/);
    // 竖排表单右边缘必须与卡片/保存条对齐（固定宽度会在右边留一条空白）
    // 拆成两页之后，两页各自都要把竖排表单铺满卡片：fieldset 不限宽这条规则两页都得有。
    const apiCss = read('components/ModelApiSettings.svelte');
    const promptCss = read('components/ReversePromptSettings.svelte');
    expect(apiCss).toMatch(/\.model-settings fieldset \{ max-width: none; \}/);
    expect(promptCss).toMatch(/\.model-settings fieldset \{ max-width: none; \}/);
    // 指令框只出现在「反推指令」那一页：文字比正文压灰一档并加行距，白字压黑底太刺眼。
    // 钉的是「比正文低一档」这个角色（--text-2），不是某颗具体灰：换成 token 之后
    // 浅色身它跟着变成深灰，写死 hex 的旧断言反而在浅色身下是错的。
    expect(promptCss).toMatch(/\.model-settings textarea \{ color: var\(--text-2\); line-height: var\(--lh-prose\)/);
    expect(apiCss).not.toMatch(/textarea \{ color: /);
    expect(source).not.toMatch(/max-w-\[94vw\]|88vh|bg-black\/75/);
  });
  it("底部保留设置入口，导入目录进入通用设置", () => {
    expect(read("App.svelte")).not.toContain('sidebar-settings');
    expect(read("App.svelte")).not.toContain('<HeaderBar');
    expect(read("App.svelte")).toContain('sidebar-actions fill-interactions flex items-center mt-auto pt-4 pb-2 shrink-0');
    expect(read("App.svelte")).not.toContain('aria-label="导入目录"');
    expect(read("components/SettingsModal.svelte")).toContain('onclick={onOpenOnboarding}>导入目录</button>');
    expect(read("components/Feed.svelte")).toContain('<GallerySearch label=');
    const source = read("components/SettingsModal.svelte");
    expect(source).toContain('settings-rail');
    expect(source).toContain('aria-controls={`settings-${section.id}`}');
    expect(source).toContain('grid-template-columns: 264px minmax(0, 1fr)');
    expect(source).toContain('aria-label="搜索设置"');
    // 目录挪到正文左边：源码里 settings-rail 必须出现在 settings-content 之前（旧版是正文 + 右侧索引）。
    expect(source.indexOf('settings-rail')).toBeLessThan(source.indexOf('settings-content'));
    expect(source).not.toContain('settings-index');
    expect(source).toContain('aria-label="返回图库"');
    expect(source).not.toContain('>×</button>');
    expect(read('components/FolderTree.svelte')).not.toContain('本地缓存');
  });
  it("返回图标悬停与键盘焦点使用品牌底色", () => {
    const states: string[] = [];
    css.walkRules(rule => {
      if (!rule.selector.includes('button.settings-return')) return;
      states.push(rule.selector);
      // 底色从 app.css 挪进了 :root token（--accent），所以比的是解出来的真值，不是源码字面量。
      expect(rule.nodes.some(n => n.type === 'decl' && n.prop === 'background-color' && resolveCssVar(n.value) === '#f24e4e')).toBe(true);
    });
    expect(states.join()).toContain(':enabled:hover');
    expect(states.join()).toContain(':enabled:focus-visible');
  });
  it.each(["SettingsModal", "ModelApiSettings", "ReversePromptSettings", "ReversePromptPanel", "UpdatePanel"])(
    "%s 不引入悬停或选中的高亮边框", (name) => {
      const source = read(`components/${name}.svelte`);
      expect(source).not.toMatch(/(?:hover|focus|focus-visible):border-(?:accent|danger)|class:!?border-accent/);
      expect(source).not.toMatch(/(?:button:hover|button\.active|button\.chosen)[^{]*\{[^}]*border-color/);
    },
  );
  it("共享交互只改变底色或文字，不改变边框、阴影或轮廓颜色", () => {
    let states = 0;
    css.walkRules(rule => {
      if (!rule.selector.includes(".fill-interactions") || !/hover|focus|aria-pressed/.test(rule.selector)) return;
      states++;
      rule.walkDecls(declaration => {
        expect(declaration.prop).not.toMatch(/^(border|box-shadow|outline-color)/);
      });
    });
    expect(states).toBeGreaterThan(5);
  });
  it("选中为品牌底色；悬停排除禁用控件；键盘焦点用底色与下划线", () => {
    const rules: Record<string, Record<string, string>> = {};
    css.walkRules(rule => {
      const declarations: Record<string, string> = {};
      rule.walkDecls(d => { declarations[d.prop] = d.value; });
      rules[rule.selector] = declarations;
    });
    // 同上：这两个底色现在写的是 var(--accent) / var(--ink-3)，解出来仍是具体颜色才算守住。
    const filled = (d: Record<string, string>) => resolveCssVar(d["background-color"]);
    expect(Object.entries(rules).some(([s, d]) => s.includes('button[aria-pressed="true"]') && filled(d) === "#f24e4e")).toBe(true);
    // 悬停底 #323237 → ink-3 #28282e：整组中性灰随 6 级墨阶收档，跟控件底
    // bg-surface-2（ink-2 #1d1d22）仍然差着一档，跟原来 #27272a→#323237 的落差一致。
    expect(Object.entries(rules).some(([s, d]) => s.includes("button:enabled:hover") && filled(d) === "#28282e")).toBe(true);
    expect(rules[".fill-interactions button:focus-visible"]["text-decoration"]).toBe("underline");
    expect(rules[".fill-interactions button:focus-visible"].outline).toBe("none");
  });
});
