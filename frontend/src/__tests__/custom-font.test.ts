import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropCustomFont, ensureCustomFont, loadedFontId } from "../lib/custom-font";
import { CUSTOM_FONT_FAMILY, type CustomFontRef } from "../lib/appearance";

/**
 * 自定义界面字体（0.2.67 外观）。
 *
 * 这里没有真字体也没有真网络：FakeFontFace 只回答两件事——挂上去的 family 是什么、
 * 加载成功还是失败。用例钉的是这个模块真正会做错的地方：
 * 同名 family 不许并存两份、失败之后不许留下一条挂在册上的空记录、
 * 重复调用不许把同一份字体下一次。
 */

class FakeFontFace {
  static created: FakeFontFace[] = [];
  static failNext = false;
  /** 按这份字体的地址决定「什么时候才算加载完」，用来造「慢的那份后来才失败」那种交错。 */
  static onLoad: ((face: FakeFontFace) => Promise<void>) | null = null;
  loads = 0;
  constructor(
    readonly family: string,
    readonly source: string,
  ) {
    FakeFontFace.created.push(this);
  }
  async load(): Promise<void> {
    if (FakeFontFace.onLoad) await FakeFontFace.onLoad(this);
    if (FakeFontFace.failNext) {
      FakeFontFace.failNext = false;
      throw new Error("404");
    }
    this.loads += 1;
  }
}

const added: FakeFontFace[] = [];
const removed: FakeFontFace[] = [];

const ref: CustomFontRef = { id: "0123456789abcdef", label: "我的字体" };

beforeEach(() => {
  FakeFontFace.created = [];
  FakeFontFace.failNext = false;
  FakeFontFace.onLoad = null;
  added.length = 0;
  removed.length = 0;
  vi.stubGlobal("FontFace", FakeFontFace);
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { add: (face: FakeFontFace) => added.push(face), delete: (face: FakeFontFace) => removed.push(face) },
  });
  dropCustomFont();
});

afterEach(() => {
  dropCustomFont();
  vi.unstubAllGlobals();
});

describe("挂上去的那一份", () => {
  it("family 用的就是全站约定那个，地址指向后端存的那份文件", async () => {
    await ensureCustomFont(ref);
    expect(added).toHaveLength(1);
    expect(added[0].family).toBe(CUSTOM_FONT_FAMILY);
    // app.css 的 --font-custom 写的也是这个名字，两边对不上字体就永远不生效
    expect(added[0].source).toBe(`url("/api/appearance/font/${ref.id}")`);
    expect(loadedFontId()).toBe(ref.id);
  });

  it("同一个 id 再叫一次不会重新挂、也不会重新下载", async () => {
    await ensureCustomFont(ref);
    await ensureCustomFont(ref);
    expect(added).toHaveLength(1);
    expect(FakeFontFace.created).toHaveLength(1);
    expect(loadedFontId()).toBe(ref.id);
  });

  it("换字体是换掉不是并存：旧那份当场从字体栈里撤走", async () => {
    await ensureCustomFont(ref);
    const first = added[0];
    const next: CustomFontRef = { id: "fedcba9876543210", label: "另一套" };
    await ensureCustomFont(next);
    expect(removed).toEqual([first]);
    expect(added).toHaveLength(2);
    expect(loadedFontId()).toBe(next.id);
  });

  it("等的是加载真的完成，不是把 FontFace 交出去就算数", async () => {
    let done = false;
    const pending = ensureCustomFont(ref).then(() => {
      done = true;
    });
    expect(done).toBe(false);
    await pending;
    expect(done).toBe(true);
    expect(added[0].loads).toBe(1);
  });
});

describe("挂不上之后不许装作没事", () => {
  it("加载失败时把挂上去的半份撤干净，并让调用方收到 reject", async () => {
    FakeFontFace.failNext = true;
    await expect(ensureCustomFont(ref)).rejects.toThrow("404");
    expect(removed).toEqual([added[0]]);
    expect(loadedFontId()).toBeNull();
  });

  it("失败之后可以再试一次（上一条留下的半成品不会再被当成在册的那一份）", async () => {
    FakeFontFace.failNext = true;
    await expect(ensureCustomFont(ref)).rejects.toThrow();
    await ensureCustomFont(ref);
    expect(loadedFontId()).toBe(ref.id);
  });

  it("慢的那一份后来才失败，不许把期间刚换上的那一份一起撤走", async () => {
    // 交错是这样：A 挂上去、加载还没回；用户等不及换成了 B，B 当场加载好了；
    // 这时 A 的失败才回来。收尾若不看 id，撤的就是 B —— 屏幕上没换、设置页还写着 B。
    const slow: CustomFontRef = { id: "0f0f0f0f0f0f0f0f", label: "慢的那份" };
    const quick: CustomFontRef = { id: "1e1e1e1e1e1e1e1e", label: "刚换的那份" };
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    FakeFontFace.onLoad = (face) =>
      (face.source.includes(slow.id)
        ? gate.then(() => { throw new Error("慢了才失败"); })
        : Promise.resolve());

    const pending = ensureCustomFont(slow).catch((error: unknown) => error);
    await ensureCustomFont(quick);
    const slowFace = added[0];
    release();
    expect(await pending).toBeInstanceOf(Error);

    expect(loadedFontId(), "刚挂上的那一份该还在册").toBe(quick.id);
    expect(removed, "只许撤慢的那一份").toEqual([slowFace]);
  });

  it("没有 FontFace 的环境里明确报错，而不是悄悄用默认字体冒充已经换好了", async () => {
    vi.stubGlobal("FontFace", undefined);
    await expect(ensureCustomFont(ref)).rejects.toThrow("不支持");
    expect(added).toHaveLength(0);
  });
});

describe("撤掉", () => {
  it("drop 之后可以再挂同一份，并且重复 drop 不出错", async () => {
    await ensureCustomFont(ref);
    dropCustomFont();
    expect(loadedFontId()).toBeNull();
    dropCustomFont();
    await ensureCustomFont(ref);
    expect(added).toHaveLength(2);
  });

  it("字体栈自己报错也不把撤销卡住（撤销失败没有可恢复的动作）", async () => {
    await ensureCustomFont(ref);
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { add: () => {}, delete: () => { throw new Error("崩了"); } },
    });
    expect(() => dropCustomFont()).not.toThrow();
    expect(loadedFontId()).toBeNull();
  });
});