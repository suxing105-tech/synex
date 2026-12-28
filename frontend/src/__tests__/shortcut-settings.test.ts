import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/svelte";
import { get } from "svelte/store";
import ShortcutSettings from "../components/ShortcutSettings.svelte";
import { defaultShortcuts, shortcutSettings, saveShortcuts, loadShortcuts, validateShortcuts, matchesAction } from "../lib/shortcut-settings";
import { registerShortcuts } from "../lib/shortcuts";

beforeEach(() => { localStorage.clear(); shortcutSettings.set({ ...defaultShortcuts }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });
describe("自定义快捷键", () => {
  it("旧配置补充两个侧栏默认键并保留已有改键", () => {
    localStorage.setItem("suxing.shortcuts.v1", JSON.stringify({ positive: "ctrl+q" }));
    expect(loadShortcuts()).toMatchObject({ positive: "ctrl+q", rightSidebar: "tab", leftSidebar: "backquote" });
    // Tab 只给右栏那一条（2026-11-16 苏醒要回来的那一手）：绑到别的动作上只会在素材网格里误触
    expect(validateShortcuts({ ...defaultShortcuts, leftSidebar: "tab" })).toContain("只给「展开 / 收起右侧栏」");
    expect(validateShortcuts({ ...defaultShortcuts, leftSidebar: "shift+tab" })).toContain("只给「展开 / 收起右侧栏」");
    expect(validateShortcuts({ ...defaultShortcuts, rightSidebar: "tab" })).toBeNull();
  });
  it("当年自动写进配置的 ctrl+alt+b 让位给 Tab，其余改键一个不动", () => {
    localStorage.setItem("suxing.shortcuts.v1", JSON.stringify({ rightSidebar: "ctrl+alt+b", positive: "ctrl+q", seed: "" }));
    expect(loadShortcuts()).toMatchObject({ rightSidebar: "tab", positive: "ctrl+q", seed: "" });
    // 右栏之外留着的那手 Tab（2026-11-11 之前的老配置）只清那一条，别的改键不跟着回默认
    localStorage.setItem("suxing.shortcuts.v1", JSON.stringify({ preview: "tab", positive: "ctrl+q" }));
    expect(loadShortcuts()).toMatchObject({ preview: "", positive: "ctrl+q" });
  });
  it("Tab 只录得进右栏那一条，录别的动作就退出录制", async () => {
    const ui = render(ShortcutSettings);
    const right = ui.getByRole("button", { name: "设置展开 / 收起右侧栏快捷键" });
    const left = ui.getByRole("button", { name: "设置展开 / 收起左侧栏快捷键" });
    await fireEvent.click(left);
    // 没被吞：Tab 落到浏览器自己的焦点遍历上，录制同时取消
    expect(await fireEvent.keyDown(left, { key: "Tab" })).toBe(true);
    expect(left.getAttribute("aria-pressed")).toBe("false");
    expect(ui.getByRole("status").textContent).toContain("只给「展开 / 收起右侧栏」");
    // 录右栏这一下 Tab 是一次有效输入：吞掉按键（别让焦点在录制中途被移走），并把键记下来
    await fireEvent.click(right);
    expect(await fireEvent.keyDown(right, { key: "Tab" })).toBe(false);
    expect(right.textContent).toContain("Tab");
    await fireEvent.click(ui.getByText("保存快捷键"));
    expect(loadShortcuts()).toMatchObject({ rightSidebar: "tab", leftSidebar: "backquote" });
  });
  it("Tab 现在算右栏那一条的键，别的动作仍不认它", () => {
    expect(matchesAction(new KeyboardEvent("keydown", { key: "Tab" }), "leftSidebar")).toBe(false);
    shortcutSettings.set({ ...defaultShortcuts, rightSidebar: "tab" });
    expect(matchesAction(new KeyboardEvent("keydown", { key: "Tab" }), "rightSidebar")).toBe(true);
    // 真正的「只在网格里接管」由 sidebar-shortcuts 把关，见 sidebar-shortcuts.test.ts
  });
  it("保存后重载，支持清除，损坏存储回退默认", () => {
    saveShortcuts({ ...defaultShortcuts, positive: "ctrl+q", seed: "" });
    expect(loadShortcuts().positive).toBe("ctrl+q");
    expect(loadShortcuts().seed).toBe("");
    localStorage.setItem("suxing.shortcuts.v1", "broken");
    expect(loadShortcuts()).toEqual(defaultShortcuts);
  });
  it("冲突与保留键不可保存", () => {
    expect(validateShortcuts({ ...defaultShortcuts, positive: "n" })).toContain("冲突");
    for (const key of ["0", "a", "i", "v", "t"])
      expect(validateShortcuts({ ...defaultShortcuts, positive: key })).toContain("保留");
    expect(() => saveShortcuts({ ...defaultShortcuts, positive: "escape" })).toThrow();
    expect(validateShortcuts({ ...defaultShortcuts, positive: "ctrl+shift+q", negative: "shift+ctrl+q" })).toContain("冲突");
  });
  it("已有绑定立即使用新配置且旧键失效", () => {
    const fn = vi.fn();
    const off = registerShortcuts([{ key: "p", action: "positive", handler: fn }]);
    saveShortcuts({ ...defaultShortcuts, positive: "ctrl+q" });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "p" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "q", ctrlKey: true }));
    expect(fn).toHaveBeenCalledTimes(1);
    off();
  });
  it("设置弹窗、输入、输入法和长按不触发", () => {
    expect(matchesAction(new KeyboardEvent("keydown", { key: "p", isComposing: true }), "positive")).toBe(false);
    expect(matchesAction(new KeyboardEvent("keydown", { key: "p", repeat: true }), "positive")).toBe(false);
    const fn = vi.fn();
    const off = registerShortcuts([{ key: "p", action: "positive", handler: fn }]);
    const input = document.createElement("input"); document.body.append(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "p", bubbles: true }));
    const dialog = document.createElement("div"); dialog.setAttribute("data-settings-dialog", ""); document.body.append(dialog);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "p" }));
    expect(fn).not.toHaveBeenCalled(); off();
  });
  it("录制、冲突提示、保存与恢复默认", async () => {
    const ui = render(ShortcutSettings);
    const button = ui.getByRole("button", { name: "设置复制正向 Prompt快捷键" });
    await fireEvent.click(button);
    await fireEvent.keyDown(button, { key: "n" });
    expect(ui.getByRole("status").textContent).toContain("冲突");
    await fireEvent.keyDown(button, { key: "q", ctrlKey: true });
    expect(get(shortcutSettings).positive).toBe("p");
    await fireEvent.click(ui.getByText("保存快捷键"));
    expect(get(shortcutSettings).positive).toBe("ctrl+q");
    await fireEvent.click(ui.getByText("恢复默认"));
    await fireEvent.click(ui.getByText("保存快捷键"));
    expect(get(shortcutSettings)).toEqual(defaultShortcuts);
  });
  it("存储失败时不应用未保存设置", () => {
    vi.stubGlobal("localStorage", { setItem: () => { throw new Error("存储不可用"); } });
    expect(() => saveShortcuts({ ...defaultShortcuts, positive: "q" })).toThrow();
    expect(get(shortcutSettings)).toEqual(defaultShortcuts);
  });
  it("预览旋转：默认 Alt + ←/→，不跟裸方向键的上一张 / 下一张抢", () => {
    expect(defaultShortcuts).toMatchObject({ rotateLeft: "alt+arrowleft", rotateRight: "alt+arrowright" });
    expect(validateShortcuts(defaultShortcuts)).toBeNull();
    const altLeft = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true });
    expect(matchesAction(altLeft, "rotateLeft")).toBe(true);
    expect(matchesAction(altLeft, "previous")).toBe(false);
    const altRight = new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true });
    expect(matchesAction(altRight, "rotateRight")).toBe(true);
    expect(matchesAction(altRight, "next")).toBe(false);
    // 设置页由 shortcutActions 自动渲染，两行新条目要在，键位照 shortcutLabel 显示
    const ui = render(ShortcutSettings);
    expect(ui.getByRole("button", { name: "设置预览：向左旋转 90°（存回原文件）快捷键" }).textContent).toBe("Alt + ←");
    expect(ui.getByRole("button", { name: "设置预览：向右旋转 90°（存回原文件）快捷键" }).textContent).toBe("Alt + →");
    // 改过键也得认：预览里那两个旋转按钮的 hover 提示读的就是这一条
    shortcutSettings.set({ ...defaultShortcuts, rotateRight: "shift+arrowright" });
    expect(matchesAction(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true }), "rotateRight")).toBe(true);
  });
  it("预览裁切：默认裸 c，进出同一颗键，不与这一层已有键位抢", () => {
    expect(defaultShortcuts).toMatchObject({ crop: "c" });
    expect(validateShortcuts(defaultShortcuts)).toBeNull();
    const bare = new KeyboardEvent("keydown", { key: "c" });
    expect(matchesAction(bare, "crop")).toBe(true);
    // c 归裁切之后，Space 仍是「预览下一张」，Shift+C 仍是在 ComfyUI 打开
    expect(matchesAction(bare, "preview")).toBe(false);
    const shiftC = new KeyboardEvent("keydown", { key: "c", shiftKey: true });
    expect(matchesAction(shiftC, "crop")).toBe(false);
    expect(matchesAction(shiftC, "comfy")).toBe(true);
    // 设置页那一行由 shortcutActions 自动渲染，键位照 shortcutLabel 显示
    const ui = render(ShortcutSettings);
    expect(ui.getByRole("button", { name: "设置预览：进入 / 退出裁剪快捷键" }).textContent).toBe("C");
    // 改过键也得认：顶栏那颗裁切钮的 hover 提示读的就是这一条
    shortcutSettings.set({ ...defaultShortcuts, crop: "x" });
    expect(matchesAction(new KeyboardEvent("keydown", { key: "x" }), "crop")).toBe(true);
  });
});
