import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { readFileSync } from "node:fs";
import { tick } from "svelte";
import Feed from "../components/Feed.svelte";
import { itemsApi } from "../lib/api";
import { defaultShortcuts, saveShortcuts } from "../lib/shortcut-settings";
import { feedItems, feedLoading, feedTotal, scope } from "../lib/stores";

/**
 * 右下角那颗「回到顶部 / 回到刚才的位置」在真组件上的表现。
 * 判断本身在 feed-to-top.test.ts 里已经逐条测过，这儿只管四件接地的东西：
 * 滚动能不能驱动它、点了写不写 scrollTop、提示语跟不跟着状态和改键走、
 * 以及那颗挂在哪一层（挂错进 scroller 里就是「跟着内容滚走 / 被裁」那条老坑）。
 *
 * happy-dom 没有真滚动：scrollTop / scrollHeight / clientHeight / scrollTo 全是假的，
 * 所以这里自己存那一个 scrollTop，并把 scrollHeight 撑到远超一屏——
 * 顺带保证不会误触发距底 320px 的翻页（那会去打真接口）。
 */
vi.mock("../lib/api", () => ({
  itemsApi: { list: vi.fn(async () => ({ items: [], total: 0, counts: { image: 0, video: 0, audio: 0, text: 0 } })) },
  imagesApi: { list: vi.fn(async () => ({ items: [], total: 0 })), detail: vi.fn(), presence: vi.fn(), remove: vi.fn(), rename: vi.fn(), reveal: vi.fn(), copyFile: vi.fn() },
  foldersApi: { tree: vi.fn(async () => []) },
  statsApi: { get: vi.fn(async () => ({ total_images: 1, total_videos: 0, total_audio: 0, total_texts: 0, folders: 0 })) },
  scanApi: { progress: vi.fn() }, comfyuiApi: {}, videosApi: { open: vi.fn() }, audioApi: { open: vi.fn() },
}));

const IMAGE = { id: 1, item_type: "media", kind: "image", filename: "1.jpg", path: "D:/1.jpg", width: 800, height: 600, mtime: 1 };
/** 假滚动的高度口径：一屏 800、整列 8000（滚到底还剩很多，翻页那条闸不会响） */
const VIEWPORT = 800;
const CONTENT = 8000;

let fakeTop = 0;
let scrollToCalls: Array<{ top: number; behavior: string }> = [];

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(2560);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(VIEWPORT);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(CONTENT);
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(() => fakeTop);
  vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation((value: number) => {
    fakeTop = value;
  });
  scrollToCalls = [];
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: function scrollTo(this: HTMLElement, options: { top?: number; behavior?: string }) {
      scrollToCalls.push({ top: options?.top ?? 0, behavior: options?.behavior ?? "auto" });
      fakeTop = options?.top ?? 0;
    },
  });
  localStorage.clear();
  saveShortcuts({ ...defaultShortcuts });
  fakeTop = 0;
  scope.set("all");
  feedLoading.set(false);
  feedItems.set([IMAGE] as never);
  feedTotal.set(1);
  vi.mocked(itemsApi.list).mockResolvedValue({ items: [IMAGE], total: 1, counts: { image: 1, video: 0, audio: 0, text: 0 } } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  feedItems.set([]);
  feedTotal.set(0);
});

function renderFeed(immersive = false) {
  return render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0, immersive });
}
function scroller(ui: ReturnType<typeof renderFeed>) {
  return ui.getByRole("region", { name: /素材流/ });
}
function button(ui: ReturnType<typeof renderFeed>) {
  return ui.container.querySelector<HTMLButtonElement>(".feed-to-top");
}
/** 把滚动条挪到 y 并派发一次 scroll 事件（组件只认这个事件，不认我们改的那个假数）。 */
async function scrollToTop(ui: ReturnType<typeof renderFeed>, y: number) {
  fakeTop = y;
  fireEvent.scroll(scroller(ui));
  await tick();
}
/** 把状态机派出去的那场动画落位（真机上是一串 scroll，最后一下正好落在目标上）。 */
async function land(ui: ReturnType<typeof renderFeed>, y: number) {
  await scrollToTop(ui, y);
}

describe("滚过一屏才露出来", () => {
  it("刚进列表、以及只滚半屏时看不见；滚过一屏就看得见", async () => {
    const ui = renderFeed();
    await tick();
    const btn = button(ui);
    expect(btn).toBeTruthy();
    expect(btn!.className).not.toContain("is-shown");
    expect(btn!.getAttribute("aria-label")).toBe("回到顶部（Ctrl + ↑）");

    await scrollToTop(ui, 400);
    expect(btn!.className).not.toContain("is-shown");

    await scrollToTop(ui, 1200);
    expect(btn!.className).toContain("is-shown");
  });

  it("回到顶部附近后自己收起（回跳标记还在的时候不许收）", async () => {
    const ui = renderFeed();
    await tick();
    const btn = button(ui)!;
    await scrollToTop(ui, 3000);
    fireEvent.click(btn);
    await land(ui, 0);
    // 此刻 scrollTop 是 0：按浮现阈值该收，但它是「回到刚才的位置」，收了这条回路就断了
    expect(btn.className).toContain("is-shown");
    expect(btn.getAttribute("aria-label")).toBe("回到刚才的位置（Ctrl + ↑）");
  });
});

describe("点一下与再点一下", () => {
  it("点它平滑滚到顶，提示就地换成回跳；再点回到原来那个位置", async () => {
    const ui = renderFeed();
    await tick();
    const btn = button(ui)!;
    await scrollToTop(ui, 4000);
    fireEvent.click(btn);
    await tick();
    expect(scrollToCalls).toEqual([{ top: 0, behavior: "smooth" }]);
    await land(ui, 0);
    expect(btn.getAttribute("aria-label")).toBe("回到刚才的位置（Ctrl + ↑）");

    fireEvent.click(btn);
    await tick();
    expect(scrollToCalls[1]).toEqual({ top: 4000, behavior: "smooth" });
    await land(ui, 4000);
    expect(btn.getAttribute("aria-label")).toBe("回到顶部（Ctrl + ↑）");
    expect(btn.className).toContain("is-shown");
  });

  it("系统开了减弱动效 → 瞬移，不演动画", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as unknown as MediaQueryList);
    const ui = renderFeed();
    await tick();
    const btn = button(ui)!;
    await scrollToTop(ui, 4000);
    fireEvent.click(btn);
    expect(scrollToCalls).toEqual([{ top: 0, behavior: "auto" }]);
  });

  it("挂在 scroller 外面：不跟着内容滚走，也不会被 overflow 裁掉", async () => {
    const ui = renderFeed();
    await tick();
    const btn = button(ui)!;
    // .feed-body 自己就是那个 overflow-y-auto，绝对定位放进去就是 MEMORY 里那条坑
    expect(scroller(ui).contains(btn)).toBe(false);
    expect(ui.container.querySelector(".masonry-scroller")?.contains(btn)).toBe(false);
    // 它的点击也走不到「点空白清选区」那条判据（判据在 .masonry-scroller 上）
    expect(ui.container.querySelector(".masonry-scroller")?.contains(btn)).toBe(false);
  });

  it("清空选区那条判据不许被这颗撞响：选中一张后点这颗，选区还在", async () => {
    const ui = renderFeed();
    await tick();
    const card = ui.getAllByRole("button").find((el) => el.classList.contains("media-card"));
    expect(card).toBeTruthy();
    fireEvent.click(card!);
    await tick();
    expect(card!.className).toContain("is-selected");
    await scrollToTop(ui, 3000);
    fireEvent.click(button(ui)!);
    await tick();
    expect(card!.className).toContain("is-selected");
  });
});

describe("Ctrl+↑ 与悬浮钮是同一个动作", () => {
  it("焦点在网格里冒泡到 window：按 Ctrl+↑ 同样回顶", async () => {
    const ui = renderFeed();
    await tick();
    await scrollToTop(ui, 2600);
    const region = scroller(ui);
    fireEvent.keyDown(region, { key: "ArrowUp", ctrlKey: true });
    await tick();
    expect(scrollToCalls).toEqual([{ top: 0, behavior: "smooth" }]);
  });

  it("焦点在搜索框里时不抢键：同样这一下什么都不做", async () => {
    const ui = renderFeed();
    await tick();
    await scrollToTop(ui, 2600);
    const input = ui.getByLabelText("搜索图片、视频、音频、文本");
    fireEvent.keyDown(input, { key: "ArrowUp", ctrlKey: true });
    await tick();
    expect(scrollToCalls).toEqual([]);
  });

  it("改键之后：新键生效、旧键失效，提示语跟着改", async () => {
    saveShortcuts({ ...defaultShortcuts, feedToTop: "ctrl+alt+k" });
    const ui = renderFeed();
    await tick();
    const btn = button(ui)!;
    expect(btn.getAttribute("aria-label")).toBe("回到顶部（Ctrl + Alt + K）");
    await scrollToTop(ui, 2600);

    fireEvent.keyDown(window, { key: "ArrowUp", ctrlKey: true });
    await tick();
    expect(scrollToCalls).toEqual([]);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true, altKey: true });
    await tick();
    expect(scrollToCalls).toEqual([{ top: 0, behavior: "smooth" }]);
  });

  it("右键菜单开着时不抢这一下；关掉之后同一键照常生效", async () => {
    // 菜单项自己认 ↑ 移焦点。这时候再让背后那一列滚到顶，菜单就钉在一张已经不在原处的卡上。
    const ui = renderFeed();
    await tick();
    await scrollToTop(ui, 2600);
    const card = ui.getAllByRole("button").find((el) => el.classList.contains("media-card"))!;
    fireEvent.contextMenu(card);
    await tick();
    expect(ui.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowUp", ctrlKey: true });
    await tick();
    expect(scrollToCalls).toEqual([]);

    fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(ui.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(window, { key: "ArrowUp", ctrlKey: true });
    await tick();
    expect(scrollToCalls).toEqual([{ top: 0, behavior: "smooth" }]);
  });
  it("把键清空：提示语不再挂一个空括号", async () => {
    saveShortcuts({ ...defaultShortcuts, feedToTop: "" });
    const ui = renderFeed();
    await tick();
    expect(button(ui)!.getAttribute("aria-label")).toBe("回到顶部");
  });
});

describe("列表被重置的时候回跳标记跟着清", () => {
  it("换口径之后那颗钮回到「回到顶部」，不会把人弹回上一份列表半腰", async () => {
    const ui = renderFeed();
    await tick();
    const btn = button(ui)!;
    await scrollToTop(ui, 4000);
    fireEvent.click(btn);
    await land(ui, 0);
    expect(btn.getAttribute("aria-label")).toBe("回到刚才的位置（Ctrl + ↑）");

    scope.set("image");
    await tick();
    expect(btn.getAttribute("aria-label")).toBe("回到顶部（Ctrl + ↑）");
    expect(btn.className).not.toContain("is-shown");
  });

  it("沉浸满屏（工具栏整条不渲染）时这颗照旧在", async () => {
    const ui = renderFeed(true);
    await tick();
    expect(ui.container.querySelector(".gallery-toolbar")).toBeNull();
    await scrollToTop(ui, 2000);
    expect(button(ui)!.className).toContain("is-shown");
  });
});

describe("定位与避让的两条配对闸", () => {
  // 这颗是 absolute 的，靠 App.svelte 的 <main> 定位；窄窗口里还要躲开「查看详情」那颗。
  // 两件都是「改了另一处、这颗静默错位」的配对关系，源码钉住比 CSS 快照有用。
  const app = readFileSync("src/App.svelte", "utf8");
  const feed = readFileSync("src/components/Feed.svelte", "utf8");

  it("<main> 仍带 relative / overflow-hidden / isolate，这颗的定位才有着落", () => {
    expect(app).toMatch(/<main class="relative min-w-0 min-h-0 overflow-hidden isolate"/);
    expect(feed).toMatch(/\.feed-to-top \{[^}]*position: absolute;[^}]*z-index: 10;/);
  });

  it("窄窗口的避让开关与「查看详情」那颗的渲染条件逐字相同", () => {
    expect(app).toMatch(/class:drawer-cue-open=\{narrowMode && !!\$selectedDetail && !drawerOpen\}/);
    expect(app).toMatch(/\{#if narrowMode && \$selectedDetail && !drawerOpen\}/);
    expect(feed).toMatch(/:global\(\.drawer-cue-open\) \.feed-to-top \{\s*bottom: calc\(var\(--sp-6\) \+ var\(--ctl-md\) \+ var\(--sp-3\)\);/);
  });

  it("浮层闸点名了 Feed 自己渲染的那几层，一条不漏", () => {
    // 这几层不在 App 传下来的 overlayOpen 里，闸只能按组件自己的状态认。
    // 少一个名字（新增了一层浮层忘了登记）就红着提醒：那条键会在弹窗背后把列表滚走。
    expect(feed).toContain('if (menuOpen || textMenuOpen || upscaleMenuOpen || destinationOpen || textCreateOpen || textDialog !== "" || $associateTextPaths !== null) return;');
  });
  it("隐藏 = 看不见 + 点不到 + 不进 Tab，三件一起；减弱动效时不演", () => {
    expect(feed).toMatch(/\.feed-to-top \{[\s\S]*?opacity: 0;[\s\S]*?visibility: hidden;[\s\S]*?pointer-events: none;/);
    expect(feed).toMatch(/\.feed-to-top\.is-shown \{[\s\S]*?visibility: visible;[\s\S]*?pointer-events: auto;/);
    const block = feed.slice(feed.indexOf("@media (prefers-reduced-motion: reduce) {", feed.indexOf(".feed-to-top {")));
    expect(block).toMatch(/\.feed-to-top \{\s*transition: none;/);
  });
});