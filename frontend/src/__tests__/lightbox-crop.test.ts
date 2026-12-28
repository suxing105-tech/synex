import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { readFileSync } from "node:fs";
import { feedItems, multiSelectedIds, refreshFeed } from "../lib/stores";
import { imagesApi } from "../lib/api";
import Lightbox from "../components/Lightbox.svelte";
import { getOrientedImageSize } from "../lib/image-dims";

/**
 * 预览里的「裁切」：顶栏那颗钮进裁剪态 → 在画面上拖一块 → 应用写回原文件 → 撤销还原。
 *
 * 几何算法本身在 __tests__/crop-rect.test.ts 里逐条钉过了，这一份只管接缝：
 * 钮在哪、什么时候能点；屏幕坐标有没有真的换成**源像素**发给后端；一次只放一个请求；
 * 写盘之后换 URL、认回 index、给撤销留一颗钮；退出的三条路（Esc / 取消 / 换图）各退到哪一层。
 *
 * 后端只有一件事要认：那四个数是「摆正后的那一版画面」的源像素。所以拖框的落点断言全部
 * 按源像素写死（见 BOX：一屏幕像素 = 一源像素，但原点故意不在 0，忘了减 left/top 就会红）。
 */
vi.mock("../lib/image-dims", async (original) => ({
  ...(await original<object>()),
  getOrientedImageSize: vi.fn().mockResolvedValue({ w: 1200, h: 800 }),
}));
// refreshFeed 真身要重新拉整条 feed。替身按真口径重排（mtime 新的在前），
// 「写盘之后仍停在原来那一张」才有东西可验；其余 store 一律用真的。
vi.mock("../lib/stores", async (original) => {
  const mod = await original<Record<string, any>>();
  return {
    ...mod,
    refreshFeed: vi.fn(async () => {
      mod.feedItems.update((items: any[]) => [...items].sort((a, b) => b.mtime - a.mtime));
    }),
    refreshStats: vi.fn(async () => {}),
    refreshSelectedDetail: vi.fn(async () => {}),
  };
});

const SRC = { w: 1200, h: 800 };
/** 画面源像素 1200×800，裁切层在屏幕上给同样的尺寸 —— 一屏幕像素正好一源像素。 */
const BOX = { left: 20, top: 10, width: SRC.w, height: SRC.h };
/** 视口给个确定值：happy-dom 不做排版，量到 0 的话 displayW/H 也是 0，拖框无从验起。 */
const VIEWPORT = { w: 800, h: 600 };

const item = (id: number, filename: string, mtime: number, kind = "image") => ({
  item_type: "media", kind, id, filename, path: "D:/pics/" + filename,
  width: SRC.w, height: SRC.h, size_bytes: 4096, mtime, tags: [],
});

/** 停在最后一张：写盘后它会被新 mtime 顶到列表最前，正好验「仍停在原来那一张」。 */
const openViewer = (...items: ReturnType<typeof item>[]) => {
  feedItems.set(items as any);
  const last = items[items.length - 1];
  return render(Lightbox, { open: true, index: items.length - 1, selectedId: last.id });
};
type UI = ReturnType<typeof openViewer>;

const toast = (ui: UI) => ui.container.querySelector(".toast")?.textContent ?? "";
const btn = (ui: UI, name: string) => ui.getByRole("button", { name }) as HTMLButtonElement;
const has = (ui: UI, name: string) => ui.queryByRole("button", { name });
const cropBtn = (ui: UI) => btn(ui, "裁切");
const applyBtn = (ui: UI) => btn(ui, "应用裁切（Enter）");
const layer = (ui: UI) => ui.container.querySelector(".crop-layer");
const readout = (ui: UI) => ui.container.querySelector(".crop-readout")?.textContent ?? "";
const pic = (ui: UI) => ui.getByRole("img") as HTMLImageElement;
/** 底栏读数是「W × H」开头，取那两个数才能判比例（不跟着具体取整漂）。 */
const boxWH = (ui: UI) => {
  const m = readout(ui).match(/(\d+) × (\d+)/);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
};

const ptr = (clientX: number, clientY: number, id = 1, button = 0, buttons = 1, shiftKey = false) => ({
  pointerId: id, pointerType: "mouse", button, buttons, isPrimary: true, clientX, clientY, shiftKey,
});

/**
 * 进裁剪态，并把裁剪层的屏幕盒钉成 BOX。
 *
 * 画面尺寸是 getOrientedImageSize 异步回来的，没回来时点裁切只会得到一句「画面尺寸还没读到」，
 * 所以要重试到那一层真出现为止 —— 没进裁剪态时再点一次只是再试一次，点不出副作用。
 */
async function enterCrop(ui: UI) {
  await waitFor(async () => {
    if (layer(ui)) return;
    await fireEvent.click(cropBtn(ui));
    expect(layer(ui)).toBeTruthy();
  });
  const el = layer(ui) as HTMLElement;
  el.getBoundingClientRect = () => ({
    left: BOX.left, top: BOX.top, width: BOX.width, height: BOX.height,
    right: BOX.left + BOX.width, bottom: BOX.top + BOX.height,
    x: BOX.left, y: BOX.top, toJSON: () => ({}),
  }) as DOMRect;
  return el;
}

/** 一次完整拖动：按下 → 移动 → 松手。handle 给了就是拖那颗手柄。 */
async function drag(
  ui: UI,
  from: [number, number],
  to: [number, number],
  opts: { handle?: string; id?: number; shiftKey?: boolean } = {},
) {
  const node = opts.handle
    ? (ui.container.querySelector("[data-crop-handle=" + opts.handle + "]") as HTMLElement)
    : (layer(ui) as HTMLElement);
  const id = opts.id ?? 1;
  const shiftKey = opts.shiftKey ?? false;
  await fireEvent.pointerDown(node, ptr(from[0], from[1], id, 0, 1, shiftKey));
  await fireEvent.pointerMove(node, ptr(to[0], to[1], id, 0, 1, shiftKey));
  await fireEvent.pointerUp(node, ptr(to[0], to[1], id, 0, 0, shiftKey));
}

/** 按下就松手，中间不动：用来验「框外单击收手、框内单击什么都不动」。 */
async function tap(ui: UI, at: [number, number], id = 7) {
  await fireEvent.pointerDown(layer(ui) as HTMLElement, ptr(at[0], at[1], id));
  await fireEvent.pointerUp(layer(ui) as HTMLElement, ptr(at[0], at[1], id, 0, 0));
}

/** 后端裁切成功的口径：回更新后的行 + 那份备份的文件名；mtime 改成现在（于是会排到最前）。 */
function cropStub(mtime = 999, backup = "2-999.png") {
  return vi.spyOn(imagesApi, "crop").mockImplementation(async (target, rect) => {
    feedItems.update((items) =>
      items.map((it: any) => (it.id === target ? { ...it, mtime, width: rect.w, height: rect.h } : it)),
    );
    return { image: {} as never, backup };
  });
}

function undoStub(mtime = 1500, backup = "2-999.png") {
  return vi.spyOn(imagesApi, "cropUndo").mockImplementation(async (target) => {
    feedItems.update((items) =>
      items.map((it: any) => (it.id === target ? { ...it, mtime, width: SRC.w, height: SRC.h } : it)),
    );
    return { image: {} as never, backup };
  });
}

/** 拖一块 100,100 起、500×300 的框（BOX 是一比一，所以屏幕值减原点就是源值）。 */
async function dragBox(ui: UI) {
  await drag(ui, [120, 110], [620, 410]);
  expect(readout(ui)).toBe("500 × 300");
}

let protoW: PropertyDescriptor | undefined;
let protoH: PropertyDescriptor | undefined;

beforeEach(() => {
  protoW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  protoH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => VIEWPORT.w });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => VIEWPORT.h });
  vi.mocked(getOrientedImageSize).mockResolvedValue({ w: SRC.w, h: SRC.h });
  vi.mocked(refreshFeed).mockClear();
  multiSelectedIds.set(new Set());
});
afterEach(() => {
  if (protoW) Object.defineProperty(HTMLElement.prototype, "clientWidth", protoW);
  if (protoH) Object.defineProperty(HTMLElement.prototype, "clientHeight", protoH);
  cleanup();
  vi.restoreAllMocks();
});

describe("预览顶栏的裁切钮", () => {
  it("排在两颗旋转之后、缩放开关之前：DOM 顺序和源码顺序都算", () => {
    const ui = openViewer(item(1, "a.png", 100), item(2, "b.png", 200));
    const names = [...ui.container.querySelectorAll("header button")].map(
      (b) => b.getAttribute("aria-label") || b.textContent?.trim(),
    );
    expect(names).toContain("裁切");
    // 和旋转同一类动作（改像素并写回原文件），所以同一排、紧挨着
    expect(names.indexOf("裁切")).toBeGreaterThan(names.indexOf("向右旋转"));
    // Svelte 5 的事件委托：原生按钮排在组件之后会让后面的按钮点不动
    expect(names.indexOf("裁切")).toBeLessThan(names.indexOf("适应窗口"));
    const src = readFileSync("src/components/Lightbox.svelte", "utf8");
    expect(src.indexOf('aria-label="向右旋转"')).toBeLessThan(src.indexOf('aria-label="裁切"'));
    expect(src.indexOf('aria-label="裁切"')).toBeLessThan(src.indexOf("<ViewerZoomControls"));
  });

  it("视频 / 音频 / 对比模式根本没有这颗钮", () => {
    const video = openViewer(item(1, "a.png", 300), item(2, "clip.mp4", 100, "video"));
    expect(has(video, "裁切")).toBeNull();
    cleanup();
    const audio = openViewer(item(1, "a.png", 300), item(2, "氛围底噪.mp3", 100, "audio"));
    expect(has(audio, "裁切")).toBeNull();
    cleanup();
    multiSelectedIds.set(new Set([1, 2]));
    const cmp = openViewer(item(1, "a.png", 300), item(2, "b.png", 100));
    expect(has(cmp, "裁切")).toBeNull();
    expect(cmp.getByRole("button", { name: "查看单图" })).toBeTruthy();
  });

  it("PSD 只给置灰：写不回原文件，点了也不发请求，但要说清为什么灰", async () => {
    const crop = vi.spyOn(imagesApi, "crop");
    const ui = openViewer(item(1, "a.png", 300), item(2, "封面.psd", 100));
    expect(cropBtn(ui).disabled).toBe(true);
    expect(cropBtn(ui).getAttribute("title")).toBe("PSD 无法写回原文件，不支持裁切");
    await fireEvent.click(cropBtn(ui));
    expect(crop).not.toHaveBeenCalled();
    expect(layer(ui)).toBeNull();
  });
});

describe("裁剪态：框、层与读数的默认口径", () => {
  it("进去时框就是整张图，「应用」置灰并说清为什么", async () => {
    const ui = openViewer(item(1, "a.png", 100), item(2, "b.png", 200));
    await enterCrop(ui);
    expect(cropBtn(ui).getAttribute("aria-pressed")).toBe("true");
    const box = ui.container.querySelector(".crop-box") as HTMLElement;
    expect(box.style.left).toBe("0%");
    expect(box.style.top).toBe("0%");
    expect(box.style.width).toBe("100%");
    expect(box.style.height).toBe("100%");
    expect(readout(ui)).toBe("1200 × 800（整张图，没什么可裁）");
    expect(applyBtn(ui).disabled).toBe(true);
    expect(applyBtn(ui).getAttribute("title")).toBe("框还是整张图，裁下去什么都不会少");
    // 裁剪态整条底栏换掉：这一层在改像素，页码那些信息先让位
    expect(ui.container.querySelector("footer")?.textContent).not.toContain("2 / 2");
    expect(ui.container.querySelector("footer")?.textContent).toContain("应用会修改原文件");
  });

  it("裁剪层跟画面同尺寸同偏移，八个手柄齐；位置走 data 属性不是动态 class", async () => {
    const ui = openViewer(item(1, "a.png", 100), item(2, "b.png", 200));
    const el = await enterCrop(ui);
    // 框用百分比定位在这一层里，所以这层必须和 <img> 同宽同高、同一条 transform，
    // 否则缩放 / 平移一动，框就和画面分家。
    expect(el.style.width).toBe(pic(ui).style.width);
    expect(el.style.height).toBe(pic(ui).style.height);
    expect(el.style.transform).toContain("translate(-50%, -50%)");
    const handles = [...ui.container.querySelectorAll("[data-crop-handle]")];
    expect(handles.map((h) => (h as HTMLElement).dataset.cropHandle).join(" ")).toBe("nw ne se sw n e s w");
    const se = ui.container.querySelector("[data-crop-handle=se]") as HTMLElement;
    expect(se.style.left).toBe("100%");
    expect(se.style.top).toBe("100%");
    expect(se.style.cursor).toBe("nwse-resize");
    // 位置写在 style 上、标识写在 data 上：动态 class 会被 css-unused-selector 整条删掉
    // （不报错、不让测试变红、dist 里就是没有那条规则），所以这里钉住写法。
    const src = readFileSync("src/components/Lightbox.svelte", "utf8");
    expect(src).toContain("data-crop-handle={h}");
    expect(src).not.toMatch(/class=\{`crop-handle/);
  });
});

describe("裁一刀：写回原文件与撤销", () => {
  it("拖一块应用：发的是拖出来的那四个源像素，换 URL、认回这一张、留下撤销钮", async () => {
    const crop = cropStub();
    const ui = openViewer(item(1, "a.png", 100), item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    expect(applyBtn(ui).disabled).toBe(false);
    await fireEvent.click(applyBtn(ui));
    // 120,110 → 620,410 是屏幕值，减掉层的原点 (20,10) 才是源像素
    expect(crop).toHaveBeenCalledWith(2, { x: 100, y: 100, w: 500, h: 300 });
    await waitFor(() => expect(toast(ui)).toBe("已裁切并保存：500 × 300"));
    // src 一个字符不变浏览器就不会重新取图
    expect(pic(ui).getAttribute("src")).toContain("cache=2&v=w1");
    expect(refreshFeed).toHaveBeenCalledWith({ keepScroll: true });
    // 写盘把 mtime 改成现在 → 这一张排到列表最前，但看的仍是它
    expect(pic(ui).getAttribute("alt")).toBe("b.png");
    // 裁完退回普通查看：这一刀已经在文件上了，留在裁剪态只会让人以为还能再按一次
    expect(layer(ui)).toBeNull();
    // 页码跟着重排后的位置走（它现在是第 1 张），画面却仍是刚裁的那一张
    expect(ui.container.querySelector("footer")?.textContent).toContain("1 / 2");
    expect(has(ui, "撤销这次裁切")).toBeTruthy();
  });

  it("Enter 就是那颗「应用裁切」，不用再摸鼠标", async () => {
    const crop = cropStub();
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(toast(ui)).toContain("已裁切并保存"));
    expect(crop).toHaveBeenCalledTimes(1);
  });

  it("撤销：把后端给的那份备份名原样带回去，用完钮就消失", async () => {
    cropStub(999, "2-999.png");
    const undo = undoStub(1500, "2-999.png");
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.click(applyBtn(ui));
    await waitFor(() => expect(has(ui, "撤销这次裁切")).toBeTruthy());
    await fireEvent.click(btn(ui, "撤销这次裁切"));
    // 撤销要认名字：后端只认「这张图最新那一份」是不是它，不认「最近任意一份」
    await waitFor(() => expect(toast(ui)).toBe("已撤销这次裁切，原图还原了"));
    expect(undo).toHaveBeenCalledWith(2, "2-999.png");
    expect(has(ui, "撤销这次裁切")).toBeNull();
    expect(pic(ui).getAttribute("src")).toContain("cache=2&v=w2");
    expect(pic(ui).getAttribute("alt")).toBe("b.png");
  });

  it("换一张图作废撤销钮：那份备份不跟着人跑到别的图上", async () => {
    cropStub();
    const ui = openViewer(item(1, "a.png", 100), item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.click(applyBtn(ui));
    await waitFor(() => expect(has(ui, "撤销这次裁切")).toBeTruthy());
    await fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(pic(ui).getAttribute("alt")).toBe("a.png");
    expect(has(ui, "撤销这次裁切")).toBeNull();
  });

  it("裁切失败：后端那句中文原样显示、URL 不动、人还停在裁剪态里", async () => {
    const crop = vi
      .spyOn(imagesApi, "crop")
      .mockRejectedValue(
        Object.assign(new Error("POST /api/images/2/crop → 400"), { detail: "裁切区域不在画面里" }),
      );
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    const before = pic(ui).getAttribute("src");
    await fireEvent.click(applyBtn(ui));
    await waitFor(() => expect(toast(ui)).toContain("裁切失败"));
    expect(crop).toHaveBeenCalledWith(2, { x: 100, y: 100, w: 500, h: 300 });
    expect(toast(ui)).toBe("裁切失败：裁切区域不在画面里");
    expect(pic(ui).getAttribute("src")).toBe(before);
    // 没写成就不该退出去：框还在，改一改可以再来一次
    expect(layer(ui)).toBeTruthy();
    expect(applyBtn(ui).disabled).toBe(false);
  });

  it("写盘没回来之前连点只发一个请求，两颗钮一起置灰", async () => {
    let settle: () => void = () => {};
    const crop = vi
      .spyOn(imagesApi, "crop")
      .mockImplementation(() => new Promise<any>((resolve) => (settle = () => resolve({ image: {}, backup: "x" }))));
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.click(applyBtn(ui));
    expect(applyBtn(ui).getAttribute("aria-busy")).toBe("true");
    expect(applyBtn(ui).disabled).toBe(true);
    applyBtn(ui).click();
    await fireEvent.keyDown(window, { key: "Enter" });
    expect(crop).toHaveBeenCalledTimes(1);
    // 裁切在飞的时候顶栏那颗也置灰，不让人在写盘中途重开一个框
    expect(cropBtn(ui).disabled).toBe(true);
    settle();
    await waitFor(() => expect(cropBtn(ui).disabled).toBe(false));
  });
});

describe("裁剪层上的手势", () => {
  it("整张图那一框里按下是重新框一块，不是移动它", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await drag(ui, [120, 110], [220, 210]);
    // 初始那一框铺满画面，挪它等于没挪；这时按下只能算「另起一块」
    expect(readout(ui)).toBe("100 × 100");
    expect(applyBtn(ui).disabled).toBe(false);
  });

  it("框小于 8px 不给应用，读数直接把原因说了", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await drag(ui, [120, 110], [124, 114]);
    expect(readout(ui)).toBe("4 × 4（小于 8px，裁不了）");
    expect(applyBtn(ui).disabled).toBe(true);
    expect(applyBtn(ui).getAttribute("title")).toBe("框小于 8px，裁不了");
  });

  it("框外单击收手退出裁剪；框内单击什么都不动", async () => {
    const crop = vi.spyOn(imagesApi, "crop");
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await tap(ui, [320, 210]);
    // 用户可能只是想看清框里对没对准，不能把他刚摆好的框抹掉
    expect(layer(ui)).toBeTruthy();
    expect(readout(ui)).toBe("500 × 300");
    await tap(ui, [1120, 760]);
    expect(layer(ui)).toBeNull();
    expect(crop).not.toHaveBeenCalled();
  });

  it("双击裁剪层把框收回整张图，但仍留在裁剪态里", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.dblClick(layer(ui) as HTMLElement);
    expect(readout(ui)).toBe("1200 × 800（整张图，没什么可裁）");
    expect(layer(ui)).toBeTruthy();
    expect(applyBtn(ui).disabled).toBe(true);
  });

  it("比例档：框的中心不动，只亮一颗 chip，切回自由原样留着", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await fireEvent.click(btn(ui, "1:1"));
    // 1200×800 里塞最大的一方 800×800，居中 → x=(1200-800)/2
    expect(readout(ui)).toBe("800 × 800");
    expect(btn(ui, "1:1").getAttribute("aria-pressed")).toBe("true");
    expect(btn(ui, "自由").getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(btn(ui, "9:16"));
    expect(readout(ui)).toBe("450 × 800");
    expect(btn(ui, "1:1").getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(btn(ui, "自由"));
    // 「自由」不改框：否则切回来一次，刚对准的构图就白摆了
    expect(readout(ui)).toBe("450 × 800");
  });

  it("Shift 只在「自由」档临时锁 1:1，已选的档位 chip 不许当场改口", async () => {
    const free = openViewer(item(2, "b.png", 200));
    await enterCrop(free);
    await drag(free, [120, 110], [620, 410], { shiftKey: true });
    const sq = boxWH(free);
    expect(sq).not.toBeNull();
    expect(sq!.w).toBe(sq!.h);
    cleanup();
    multiSelectedIds.set(new Set());
    const locked = openViewer(item(2, "b.png", 200));
    await enterCrop(locked);
    await fireEvent.click(btn(locked, "16:9"));
    await drag(locked, [1220, 748], [1120, 698], { handle: "se", shiftKey: true });
    const r = boxWH(locked);
    expect(r).not.toBeNull();
    // 用户点过 16:9，Shift 就不能把框扭成正方 —— 那颗 chip 会当场说谎
    expect(Math.abs(r!.w / r!.h - 16 / 9)).toBeLessThan(0.01);
    expect(r!.w).not.toBe(r!.h);
  });

  it("中键是临时抓手：画面平移，裁切框一个数都不动", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.click(btn(ui, "100%"));
    await fireEvent.pointerDown(layer(ui) as HTMLElement, ptr(400, 300, 9, 1, 4));
    await fireEvent.pointerMove(layer(ui) as HTMLElement, ptr(450, 340, 9, 1, 4));
    expect(pic(ui).style.transform).toContain("translate(50px, 40px)");
    expect(readout(ui)).toBe("500 × 300");
    await fireEvent.pointerUp(layer(ui) as HTMLElement, ptr(450, 340, 9, 1, 0));
    expect(readout(ui)).toBe("500 × 300");
  });

  it("裁剪态里滚轮仍然归缩放（不在这一层被吞掉）", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    const el = await enterCrop(ui);
    const before = pic(ui).style.width;
    await fireEvent.wheel(el, { deltaY: -240 });
    expect(pic(ui).style.width).not.toBe(before);
    expect(readout(ui)).toBe("1200 × 800（整张图，没什么可裁）");
  });
});

describe("进出裁剪态的三条路", () => {
  it("c 键进、c 键出，与顶栏那颗钮同一个开关", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await fireEvent.keyDown(window, { key: "c" });
    expect(layer(ui)).toBeNull();
    expect(cropBtn(ui).getAttribute("aria-pressed")).toBe("false");
    await fireEvent.keyDown(window, { key: "c" });
    expect(layer(ui)).toBeTruthy();
  });

  it("Esc 一层层退：先退裁剪，再退缩放，第三次才关预览", async () => {
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await fireEvent.click(btn(ui, "100%"));
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(layer(ui)).toBeNull();
    expect(ui.getByRole("region", { name: "图片细节预览" })).toBeTruthy();
    // 缩放还在：第二下 Esc 归它，不该一步把人踢回缩略图
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(btn(ui, "适应窗口").getAttribute("aria-pressed")).toBe("true");
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(ui.queryByRole("region")).toBeNull();
  });

  it("「取消」只是收手：不发任何请求，原文件一个像素都没动", async () => {
    const crop = vi.spyOn(imagesApi, "crop");
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.click(btn(ui, "取消（Esc）"));
    expect(layer(ui)).toBeNull();
    expect(crop).not.toHaveBeenCalled();
    // 退出裁剪不作废撤销机会：应用完那一刀的人往往还想看一眼原图 —— 这里没应用过，本来就没有
    expect(has(ui, "撤销这次裁切")).toBeNull();
  });

  it("裁剪态里点旋转直接拒：转完之后的框说的就是另一版画面了", async () => {
    const rotate = vi.spyOn(imagesApi, "rotate");
    const ui = openViewer(item(2, "b.png", 200));
    await enterCrop(ui);
    await dragBox(ui);
    await fireEvent.click(btn(ui, "向右旋转"));
    expect(rotate).not.toHaveBeenCalled();
    expect(toast(ui)).toBe("裁切里不能旋转：先按 Esc 退出裁切");
    expect(layer(ui)).toBeTruthy();
  });

  it("底栏三块平级，不许把后两块塞进 {:else} 分支", () => {
    // Svelte 5.57 实测：外层 if 的 else 分支里再放 {#if} + 后面的兄弟节点，
    // 渲染时 alternate 分支取兄弟会拿到 null（set_text of null），整个预览渲染不出来。
    // 这条一旦被人「顺手加个 else」复活，坏的是所有挂载预览的用例，报的还是一句看不懂的 null。
    const src = readFileSync("src/components/Lightbox.svelte", "utf8");
    // 注释里会提到 {:else}（就是记这个坑的），先看掉注释再判
    const footer = src
      .slice(src.indexOf("<footer"), src.indexOf("</footer>"))
      .replace(/<!--[\s\S]*?-->/g, "");
    expect(footer).not.toContain("{:else}");
    expect(footer.split("{#if").length - 1).toBeGreaterThanOrEqual(3);
  });
});
