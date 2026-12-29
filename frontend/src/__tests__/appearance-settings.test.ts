import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import AppearanceSettings from "../components/AppearanceSettings.svelte";
import { appearanceApi } from "../lib/api";
import { selectFontFilePath } from "../lib/tauri";
import { ensureCustomFont } from "../lib/custom-font";
import {
  APPEARANCE_STORAGE_KEY,
  defaultAppearance,
  themePresets,
} from "../lib/appearance";
import { appearanceConfig, setAppearance } from "../lib/appearance-runtime";

/**
 * 设置 · 外观那一页（0.2.67）。
 *
 * 这一页最容易出的错不是点不动，而是「屏幕上变了、存下来的没变」和反过来。
 * 所以每条都同时看三处：点下去之后的配置对象、localStorage 里那份、
 * 以及 <html> 上真正生效的那一笔。字体那几条额外看后端调用顺序：
 * 先确认可加载、再落配置、最后删旧的一份，反了就留下「设置说开了、屏幕上没有」。
 */

const fontSpy = vi.hoisted(() => ({
  ensureCustomFont: vi.fn(() => Promise.resolve()),
  dropCustomFont: vi.fn(),
}));
vi.mock("../lib/custom-font", () => fontSpy);
vi.mock("../lib/api", () => ({
  appearanceApi: {
    installFont: vi.fn(async () => ({ id: "aaaabbbbccccdddd", label: "我的字体", format: "TrueType", size: "1048576", url: "/api/appearance/font/aaaabbbbccccdddd" })),
    deleteFont: vi.fn(async () => ({ ok: true, removed: true })),
    fontUrl: (id: string) => `/api/appearance/font/${id}`,
  },
}));
vi.mock("../lib/tauri", () => ({ selectFontFilePath: vi.fn(async () => "C:/fonts/my.ttf") }));
vi.mock("../lib/toast", () => ({ pushToast: vi.fn() }));

const root = () => document.documentElement;
/** 助手只需要 container 和一个按标签取输入框的口子，不需要整套查询类型。 */
type Box = {
  container: HTMLElement;
  getByLabelText: (name: string) => HTMLElement;
};
const modeButtons = (screen: Box) =>
  [...screen.container.querySelectorAll('[role="radiogroup"][aria-label="颜色模式"] [role="radio"]')] as HTMLButtonElement[];
const presetButtons = (screen: Box) =>
  [...screen.container.querySelectorAll('[role="radiogroup"][aria-label="主题预设"] [role="radio"]')] as HTMLButtonElement[];
const hexInput = (screen: Box, title: string) =>
  screen.getByLabelText(`${title}十六进制值`) as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  fontSpy.ensureCustomFont.mockReset().mockResolvedValue(undefined);
  fontSpy.dropCustomFont.mockReset();
  vi.mocked(selectFontFilePath).mockResolvedValue("C:/fonts/my.ttf");
  localStorage.clear();
  setAppearance(structuredClone(defaultAppearance));
});

afterEach(() => cleanup());

describe("控件长什么样", () => {
  it("三张颜色模式卡、四张主题卡、三个颜色行、字体与重置都在", async () => {
    const screen = render(AppearanceSettings);
    expect(modeButtons(screen).map((b) => b.getAttribute("aria-checked"))).toEqual([true, false, false].map(String));
    expect(presetButtons(screen)).toHaveLength(themePresets.length);
    for (const title of ["强调色", "背景色", "前景色"]) {
      expect(screen.getByLabelText(`${title}十六进制值`)).toBeTruthy();
      expect(screen.getByLabelText(`${title}取色器`)).toBeTruthy();
      expect(screen.getByLabelText(`把${title}恢复成${themePresets[0].label}的原值`)).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "恢复默认外观" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "选择字体文件…" })).toBeTruthy();
  });

  it("预览卡的颜色读的就是预设那三颗种子，没有另写一套", async () => {
    const screen = render(AppearanceSettings);
    const cards = presetButtons(screen);
    themePresets.forEach((entry, index) => {
      const face = cards[index].querySelector(".ap-face") as HTMLElement;
      expect(face.style.background).not.toBe("");
      expect(face.getAttribute("style")).toContain(entry.palettes.dark.bg);
      expect(cards[index].textContent).toContain(entry.label);
    });
  });

  it("跟随系统那张卡里两身都在，不是只有深色", async () => {
    const screen = render(AppearanceSettings);
    const halves = modeButtons(screen)[0].querySelectorAll(".ap-half");
    expect(halves).toHaveLength(2);
    const seeds = themePresets[0].palettes;
    expect(halves[0].getAttribute("style")).toContain(seeds.dark.bg);
    expect(halves[1].getAttribute("style")).toContain(seeds.light.bg);
  });
});

describe("颜色模式", () => {
  it("点浅色：配置、localStorage、<html> 三处一起跟上", async () => {
    const screen = render(AppearanceSettings);
    await fireEvent.click(modeButtons(screen)[2]);
    expect(appearanceConfig().mode).toBe("light");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toContain('"mode":"light"');
    expect(root().getAttribute("data-theme")).toBe("light");
    expect(modeButtons(screen)[2].getAttribute("aria-checked")).toBe("true");
  });

  it("跟随系统时「当前生效」那一行显示解析出来的那一身", async () => {
    setAppearance({ ...structuredClone(defaultAppearance), mode: "system" });
    const screen = render(AppearanceSettings);
    const row = screen.getByText("当前生效").closest(".setting-row") as HTMLElement;
    expect(row.textContent).toContain("当前生效");
    expect(row.textContent, "控件在另一块里，整行读出来要能看到生效的那一身").toContain("深色");
  });

  it("高对比度开关写 data-hc 也写配置", async () => {
    const screen = render(AppearanceSettings);
    const toggle = screen.getByLabelText("启用高对比度") as HTMLInputElement;
    await fireEvent.click(toggle);
    expect(appearanceConfig().highContrast).toBe(true);
    expect(root().getAttribute("data-hc")).toBe("on");
    await fireEvent.click(toggle);
    expect(root().hasAttribute("data-hc")).toBe(false);
  });
});

describe("主题预设与三个种子色", () => {
  it("选一套预设：两身的种子一起换过来", async () => {
    const screen = render(AppearanceSettings);
    await fireEvent.click(presetButtons(screen)[1]);
    const config = appearanceConfig();
    expect(config.preset).toBe("slate");
    expect(config.palettes.dark).toEqual(themePresets[1].palettes.dark);
    expect(config.palettes.light).toEqual(themePresets[1].palettes.light);
  });

  it("改过一个色就标「已修改」，恢复回原值之后标记跟着消失", async () => {
    const screen = render(AppearanceSettings);
    const restore = screen.getByLabelText(`把强调色恢复成${themePresets[0].label}的原值`) as HTMLButtonElement;
    expect(restore.disabled, "没改过时恢复钮不该可点").toBe(true);

    await fireEvent.input(hexInput(screen, "强调色"), { target: { value: "#00ff00" } });
    expect(appearanceConfig().palettes.dark.accent).toBe("#00ff00");
    const chip = screen.container.querySelector(".ap-chip");
    expect(chip?.textContent).toContain("已修改");

    await fireEvent.click(screen.getByLabelText(`把强调色恢复成${themePresets[0].label}的原值`));
    expect(appearanceConfig().palettes.dark.accent).toBe(themePresets[0].palettes.dark.accent);
    expect(screen.container.querySelector(".ap-chip")).toBeNull();
  });

  it("改深色那一身不会顺手改掉浅色那一身", async () => {
    const screen = render(AppearanceSettings);
    const before = structuredClone(appearanceConfig().palettes.light);
    await fireEvent.input(hexInput(screen, "背景色"), { target: { value: "#123456" } });
    expect(appearanceConfig().palettes.dark.bg).toBe("#123456");
    expect(appearanceConfig().palettes.light).toEqual(before);
  });

  it("打字打到能读出来才生效；读不出来的值只标红不改画面", async () => {
    const screen = render(AppearanceSettings);
    const input = hexInput(screen, "前景色");
    const before = appearanceConfig().palettes.dark.fg;
    const paintBefore = root().style.getPropertyValue("--text-1");

    await fireEvent.input(input, { target: { value: "#12g7" } });
    expect(appearanceConfig().palettes.dark.fg).toBe(before);
    expect(root().style.getPropertyValue("--text-1"), "非法值不该改到画面上").toBe(paintBefore);
    expect(input.getAttribute("aria-invalid")).toBe("true");

    await fireEvent.input(input, { target: { value: "#010203" } });
    expect(appearanceConfig().palettes.dark.fg).toBe("#010203");
    expect(input.getAttribute("aria-invalid")).toBe("false");
  });

  it("三位缩写会拉长成六位再存", async () => {
    const screen = render(AppearanceSettings);
    await fireEvent.input(hexInput(screen, "背景色"), { target: { value: "#123" } });
    expect(appearanceConfig().palettes.dark.bg).toBe("#112233");
  });

  it("三位缩写存的是拉长后的六位，但框里保留人打的那三个字，能接着往下打", async () => {
    const screen = render(AppearanceSettings);
    const input = hexInput(screen, "背景色");
    await fireEvent.input(input, { target: { value: "#123" } });
    expect(appearanceConfig().palettes.dark.bg).toBe("#112233");
    // 当场把框里改写成 #112233 的话，人再敲 456 就打在长值后面，得到一串废值
    expect(input.value).toBe("#123");
    await fireEvent.input(input, { target: { value: "#112233" } });
    expect(input.value).toBe("#112233");
  });

  it("取色器选出来的值当场生效", async () => {
    const screen = render(AppearanceSettings);
    await fireEvent.input(screen.getByLabelText("强调色取色器"), { target: { value: "#ff8800" } });
    expect(appearanceConfig().palettes.dark.accent).toBe("#ff8800");
  });
});

describe("界面字体", () => {
  it("选完文件：先确认可加载，再落配置，最后删掉上一份", async () => {
    setAppearance({ ...structuredClone(defaultAppearance), font: { id: "1111222233334444", label: "旧字体" } });
    const screen = render(AppearanceSettings);
    await fireEvent.click(screen.getByRole("button", { name: "选择字体文件…" }));

    await waitFor(() => expect(appearanceConfig().font).toEqual({ id: "aaaabbbbccccdddd", label: "我的字体" }));
    expect(vi.mocked(appearanceApi.installFont)).toHaveBeenCalledWith("C:/fonts/my.ttf");
    expect(fontSpy.ensureCustomFont).toHaveBeenCalledWith({ id: "aaaabbbbccccdddd", label: "我的字体" });
    expect(vi.mocked(appearanceApi.deleteFont)).toHaveBeenCalledWith("1111222233334444");
    expect(root().getAttribute("data-font")).toBe("custom");
  });

  it("确认能加载之前不落配置：加载失败时不许出现「设置里已启用、屏幕上没有」", async () => {
    fontSpy.ensureCustomFont.mockRejectedValueOnce(new Error("这份字体已经损坏"));
    const screen = render(AppearanceSettings);
    await fireEvent.click(screen.getByRole("button", { name: "选择字体文件…" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(appearanceConfig().font).toBeNull();
    expect(root().hasAttribute("data-font")).toBe(false);
    expect(vi.mocked(appearanceApi.deleteFont)).not.toHaveBeenCalled();
  });

  it("后端那句人话原样显示，不换成兜底文案", async () => {
    vi.mocked(appearanceApi.installFont).mockRejectedValueOnce(
      Object.assign(new Error("POST /api/appearance/font → 400"), { detail: "这是 TrueType 集合（.ttc，一个字库里装了好几套字），界面加载不了。" }),
    );
    const screen = render(AppearanceSettings);
    await fireEvent.click(screen.getByRole("button", { name: "选择字体文件…" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.getByRole("status").textContent).toContain("TrueType 集合");
    expect(appearanceConfig().font).toBeNull();
  });

  it("取消文件框等于什么都没发生：不上传、不改配置、不报错", async () => {
    vi.mocked(selectFontFilePath).mockResolvedValueOnce(null);
    const screen = render(AppearanceSettings);
    await fireEvent.click(screen.getByRole("button", { name: "选择字体文件…" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(appearanceApi.installFont).not.toHaveBeenCalled();
    expect(appearanceConfig().font).toBeNull();
    expect(screen.container.querySelector(".ap-error")).toBeNull();
  });

  it("恢复随包字体：配置撤掉、文件也删掉，按钮跟着消失", async () => {
    setAppearance({ ...structuredClone(defaultAppearance), font: { id: "abcdabcdabcdabcd", label: "临时字体" } });
    const screen = render(AppearanceSettings);
    await fireEvent.click(screen.getByRole("button", { name: "恢复随包字体" }));
    await waitFor(() => expect(appearanceConfig().font).toBeNull());
    expect(vi.mocked(appearanceApi.deleteFont)).toHaveBeenCalledWith("abcdabcdabcdabcd");
    expect(root().hasAttribute("data-font")).toBe(false);
    expect(screen.queryByRole("button", { name: "恢复随包字体" })).toBeNull();
  });

  it("删文件失败不该让这个按钮看起来没起作用", async () => {
    vi.mocked(appearanceApi.deleteFont).mockRejectedValueOnce(new Error("文件被占用"));
    setAppearance({ ...structuredClone(defaultAppearance), font: { id: "eeeeffff00001111", label: "占用中的字体" } });
    const screen = render(AppearanceSettings);
    await fireEvent.click(screen.getByRole("button", { name: "恢复随包字体" }));
    await waitFor(() => expect(appearanceConfig().font).toBeNull());
    expect(screen.container.querySelector(".ap-error")).toBeNull();
  });

  it("恢复默认外观时把他挑的那份字体文件也删掉，不留没人能再引用的孤儿", async () => {
    setAppearance({ ...structuredClone(defaultAppearance), font: { id: "9999888877776666", label: "用完就没人要的字体" } });
    const screen = render(AppearanceSettings);
    await fireEvent.click(screen.getByRole("button", { name: "恢复默认外观" }));
    expect(appearanceConfig().font).toBeNull();
    await waitFor(() => expect(vi.mocked(appearanceApi.deleteFont)).toHaveBeenCalledWith("9999888877776666"));
  });

  it("没挑字体时不显示「恢复随包字体」，显示的是随包那一套", async () => {
    const screen = render(AppearanceSettings);
    expect(screen.getByText("随包 SeekX Sans")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "恢复随包字体" })).toBeNull();
  });
});

describe("重置", () => {
  it("把改过的颜色、模式、高对比度和字体一次带回出厂，并擦干净内联变量", async () => {
    const screen = render(AppearanceSettings);
    await fireEvent.click(modeButtons(screen)[2]);
    await fireEvent.click(presetButtons(screen)[2]);
    const toggle = screen.getByLabelText("启用高对比度") as HTMLInputElement;
    await fireEvent.click(toggle);
    expect(root().style.getPropertyValue("--ink-0")).not.toBe("");

    await fireEvent.click(screen.getByRole("button", { name: "恢复默认外观" }));
    expect(appearanceConfig()).toEqual(structuredClone(defaultAppearance));
    expect(root().hasAttribute("data-hc")).toBe(false);
    expect(root().getAttribute("data-theme")).toBe("dark");
    expect(root().style.getPropertyValue("--ink-0")).toBe("");
  });

  it("恢复默认之后，之前那个读不出来的值不该还标着非法", async () => {
    const screen = render(AppearanceSettings);
    const input = hexInput(screen, "强调色");
    await fireEvent.input(input, { target: { value: "#12g7" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");

    await fireEvent.click(screen.getByRole("button", { name: "恢复默认外观" }));
    expect(input.value).toBe(themePresets[0].palettes.dark.accent);
    expect(input.getAttribute("aria-invalid"), "框里已经是一个合法值了，不该还标红").toBe("false");
  });
});