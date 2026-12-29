import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
void resolve;
import {
  appearanceConfig,
  onAppearanceChange,
  refreshSystemMode,
  resolvedBackground,
  resolvedMode,
  setAppearance,
} from "../lib/appearance-runtime";
import { APPEARANCE_STORAGE_KEY, defaultAppearance, themePresets } from "../lib/appearance";
// custom-font 在这一份用例里换成探针：真挂 FontFace 要网络、要字体解析，
// 而这里要看的是「运行期在什么时候叫它、失败之后怎么收场」。
const fontSpy = vi.hoisted(() => ({
  ensureCustomFont: vi.fn((_ref: { id: string; label: string }) => Promise.resolve()),
  dropCustomFont: vi.fn(),
}));
vi.mock("../lib/custom-font", () => fontSpy);
/**
 * 外观运行期的用例（0.2.67 外观功能第二批）。
 *
 * 这一模块是「首帧不闪深色」和「设置页动一下全站跟着变」两件事的交汇点，
 * 所以钉三点：出厂配置一个字都不写、写的时候确实写在 <html> 的内联样式上、
 * 跟随系统在探测回来之后会改身但不会来回刷。
 *
 * Tauri 在这里是假的：__TAURI__ 不存在时探测必须安静地退回缓存值（浏览器里跑预览就这情况）。
 */

const lightPreset = themePresets[0];
const root = () => document.documentElement;

function configFor(presetId: string, mode: "dark" | "light") {
  const preset = themePresets.find((entry) => entry.id === presetId)!;
  return {
    mode: mode as "dark" | "light",
    preset: presetId,
    palettes: structuredClone(preset.palettes),
    highContrast: false,
    font: null,
  };
}

/** 强制回到出厂：这个模块在 import 时就跑过一次首帧，用例之间得能自己复位。 */
function reset(config = structuredClone(defaultAppearance)) {
  localStorage.clear();
  setAppearance(config);
}

describe("首帧写什么", () => {
  beforeEach(() => reset());

  it("出厂配置下 <html> 上一个内联颜色变量都没有", () => {
    // 这条是整个功能的底线：默认外观必须和 0.2.66 一模一样，写多了就已经改到画面了
    const painted = ["--ink-0", "--ink-2", "--text-1", "--accent", "--line"]
      .filter((name) => root().style.getPropertyValue(name) !== "");
    expect(painted, "出厂深色被写上了内联变量").toEqual([]);
    expect(root().getAttribute("data-theme")).toBe("dark");
    expect(root().hasAttribute("data-hc")).toBe(false);
  });

  it("切到亮色：整身变量写在 html 的 style 上，data-theme 跟着换", () => {
    setAppearance(configFor("seekx-dark", "light"));
    expect(root().getAttribute("data-theme")).toBe("light");
    expect(root().style.getPropertyValue("--ink-0")).toBe(lightPreset.palettes.light.bg);
    expect(root().style.getPropertyValue("--text-1")).toBe(lightPreset.palettes.light.fg);
    expect(resolvedBackground()).toBe(lightPreset.palettes.light.bg);
  });

  it("从自定义回到出厂时内联变量会被逐条擦掉", () => {
    setAppearance(configFor("slate", "light"));
    expect(root().style.getPropertyValue("--ink-0")).not.toBe("");
    reset();
    expect(root().style.getPropertyValue("--ink-0"), "回出厂时没擦干净，会一直盖着 :root").toBe("");
    expect(root().getAttribute("data-theme")).toBe("dark");
  });

  it("高对比度挂 data-hc，自定义字体挂 data-font", () => {
    setAppearance({ ...configFor("seekx-dark", "dark"), highContrast: true });
    expect(root().getAttribute("data-hc")).toBe("on");
    setAppearance({ ...configFor("seekx-dark", "dark"), font: { id: "ab12cd34", label: "我的字体" } });
    expect(root().getAttribute("data-font")).toBe("custom");
    reset();
    expect(root().hasAttribute("data-hc")).toBe(false);
    expect(root().hasAttribute("data-font")).toBe(false);
  });
});

describe("存盘与通知", () => {
  beforeEach(() => reset());

  it("setAppearance 写 localStorage，下一份配置读得回来", () => {
    const next = configFor("mist", "light");
    setAppearance(next);
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toContain('"preset":"mist"');
    expect(appearanceConfig().preset).toBe("mist");
  });

  it("onAppearanceChange 立即给一次当前值，返回退订", () => {
    const seen: string[] = [];
    const off = onAppearanceChange((cfg) => seen.push(cfg.preset));
    expect(seen).toEqual([defaultAppearance.preset]);
    setAppearance(configFor("paper", "dark"));
    expect(seen).toEqual([defaultAppearance.preset, "paper"]);
    off();
    setAppearance(configFor("slate", "dark"));
    expect(seen).toHaveLength(2);
  });
});

describe("跟随系统", () => {
  const invoke = vi.fn();

  function stubTauri(result: unknown) {
    invoke.mockResolvedValue(result);
    (globalThis as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  }

  beforeEach(() => {
    invoke.mockReset();
    reset({ ...structuredClone(defaultAppearance), mode: "system" });
  });

  it("探测到亮色就换身，并缓存下来给下一次首帧用", async () => {
    stubTauri("light");
    await refreshSystemMode();
    expect(resolvedMode()).toBe("light");
    expect(localStorage.getItem("seekx.appearance.system-mode")).toBe("light");
    expect(root().getAttribute("data-theme")).toBe("light");
  });

  it("探测失败就停在缓存那一身，不报错也不闪", async () => {
    stubTauri(null);
    await refreshSystemMode();
    expect(resolvedMode()).toBe("dark");
    expect(root().getAttribute("data-theme")).toBe("dark");
    delete (globalThis as { __TAURI__?: unknown }).__TAURI__;
    await expect(refreshSystemMode()).resolves.toBeUndefined();
  });

  it("手动指定深/浅时不去问系统，缓存值也不改它", async () => {
    setAppearance({ ...structuredClone(defaultAppearance), mode: "dark" });
    stubTauri("light");
    await refreshSystemMode();
    expect(invoke).not.toHaveBeenCalled();
    expect(resolvedMode()).toBe("dark");
  });

  it("每次改动都会把当前底色交给原生外壳", async () => {
    stubTauri("dark");
    setAppearance(configFor("slate", "dark"));
    await Promise.resolve();
    // 取最后一次：beforeEach 里那次复位本身也通知过一轮，这里要看的是「刚改的那一下」
    const call = invoke.mock.calls.filter(([cmd]) => cmd === "set_native_appearance").at(-1);
    expect(call, "没通知 Rust，标题栏和窗口底色会停在深色").toBeTruthy();
    expect(call![1]).toMatchObject({ mode: "dark", background: themePresets[1].palettes.dark.bg });
  });
});

describe("自定义字体挂上去那一段", () => {
  const picked = { id: "ab12cd34ef567890", label: "我的字体" };

  beforeEach(() => {
    fontSpy.ensureCustomFont.mockReset().mockResolvedValue(undefined);
    fontSpy.dropCustomFont.mockReset();
  });

  it("配置里挑了字体就叫它挂；撤成内置就叫它撤", async () => {
    setAppearance({ ...configFor("seekx-dark", "dark"), font: picked });
    // 动态 import 是异步的：这一笔在下一轮微任务里才落到 custom-font 上
    await vi.waitFor(() => expect(fontSpy.ensureCustomFont).toHaveBeenCalledWith(picked));
    reset();
    await vi.waitFor(() => expect(fontSpy.dropCustomFont).toHaveBeenCalled());
  });

  it("挂不上就把配置里的字体撤掉：屏幕用默认栈，设置页也不许还写着已启用", async () => {
    fontSpy.ensureCustomFont.mockRejectedValueOnce(new Error("这份字体已经不在了"));
    setAppearance({ ...configFor("seekx-dark", "dark"), font: picked });
    await vi.waitFor(() => expect(appearanceConfig().font).toBeNull());
    expect(root().hasAttribute("data-font"), "字体没生效，data-font 得跟着撤").toBe(false);
    expect(root().style.getPropertyValue("--font-custom")).toBe("");
  });

  it("慢失败不背锅：期间已经换成另一份时，那份的失败不许把新的撤掉", async () => {
    const first = { id: "1111111111111111", label: "第一份" };
    const second = { id: "2222222222222222", label: "第二份" };
    let rejectFirst: (error: Error) => void = () => {};
    fontSpy.ensureCustomFont.mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => { rejectFirst = reject; }),
    );
    setAppearance({ ...configFor("seekx-dark", "dark"), font: first });
    setAppearance({ ...configFor("seekx-dark", "dark"), font: second });
    rejectFirst(new Error("超时"));
    await Promise.resolve();
    expect(appearanceConfig().font).toEqual(second);
  });
});

describe("首帧那颗脚本的依赖", () => {
  const read = (rel: string) => readFileSync(join(here, rel), "utf8").replace(/\r\n/g, "\n");

  it("appearance-init 只引运行期那一颗", () => {
    expect(read("../appearance-init.ts")).toMatch(/^import "\.\/lib\/appearance-runtime";$/m);
  });

  it("运行期不静态引 svelte、api、toast：第一笔颜色不该等它们", () => {
    const source = read("../lib/appearance-runtime.ts");
    const statics = [...source.matchAll(/^import[\s\S]*?from\s+"([^"]+)"|^import "([^"]+)"/gm)]
      .map((m) => m[1] ?? m[2] ?? "");
    // 自己那两个纯函数模块之外一个都不许有；custom-font 是动态 import，不在这份名单里
    expect(statics.sort()).toEqual(["./appearance", "./system-scheme"]);
    expect(source).not.toContain("from \"svelte");
    expect(source, "字体走后端地址，把它静态引进来就是把首帧挂在网络请求后面").not.toMatch(/^import .*from "\.\/(api|toast)"/m);
  });
});