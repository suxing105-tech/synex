import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { get } from "svelte/store";
import Feed from "../components/Feed.svelte";
import { feedItems, feedLoading, folderId, scope, targetColumns } from "../lib/stores";

/**
 * 「打开右侧详情栏就把工具栏裁掉」的回归测试。
 *
 * jsdom 不跑布局，所以这个文件分两层：
 *  - DOM 层：控件的先后顺序（滑块永远在最右）与结构不变量；
 *  - 源码 CSS 契约层：裁切来自「三列网格 + 内容不可缩」，jsdom 测不出来，
 *    就直接把组件源码里的规则钉住（和 comfyui.rs 那套 flag 计数同一思路）。
 */
vi.mock("../lib/api", () => ({
  itemsApi: { list: vi.fn(async () => ({ items: [], total: 0, counts: { image: 0, video: 0, audio: 0, text: 0 } })) },
  imagesApi: { list: vi.fn(async () => ({ items: [], total: 0 })), detail: vi.fn() },
  foldersApi: { tree: vi.fn(async () => []) },
  statsApi: { get: vi.fn() },
  scanApi: { progress: vi.fn() },
  comfyuiApi: {},
}));

// vitest 里 import.meta.url 是 http，只能按 cwd（frontend/）拼源码路径
const read = (name: string) => readFileSync(resolve(process.cwd(), "src", name), "utf8");
const FEED_SOURCE = read("components/Feed.svelte");
const CHIPS_SOURCE = read("components/TypeChips.svelte");
const SEARCH_SOURCE = read("components/GallerySearch.svelte");
const STORES_SOURCE = read("lib/stores.ts");

const items = [1, 2].map((id) => ({
  id, item_type: "media", kind: "image", filename: `${id}.jpg`, path: `D:/${id}.jpg`,
  original_url: `/api/images/${id}/file`, thumbnail_url: `/api/images/${id}/file`, width: 900, height: 1200, mtime: id,
}));

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640); // 模拟详情栏打开后的窄 feed 列
  feedLoading.set(false);
  scope.set("all");
  feedItems.set(items as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  feedItems.set([]);
  scope.set("all");
});

describe("工具栏结构：图标内容靠左，滑块靠右", () => {
  it("工具栏还是三段：信息 / 搜索 / 控件", () => {
    const { container } = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    const toolbar = container.querySelector(".gallery-toolbar")!;
    expect(toolbar.children).toHaveLength(3);
    expect(toolbar.children[0]).toBe(container.querySelector(".toolbar-info"));
    expect(toolbar.children[1]).toBe(container.querySelector(".gallery-search"));
    expect(toolbar.children[2]).toBe(container.querySelector(".toolbar-actions"));
  });

  it("控件组按类型 chips、列数滑块、右栏切换按钮排列", () => {
    const { container } = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    const kids = [...container.querySelectorAll<HTMLElement>(".toolbar-actions > *")];
    expect(kids.map((el) => el.className.split(" ")[0])).toEqual(["type-chips", "columns-slider", "detail-toggle"]);
  });

  it("排序按钮已经撤掉：统一流只有「新的在前」一个口径", () => {
    const { container } = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    expect(container.querySelector(".sort-picker")).toBeNull();
    expect(container.querySelectorAll(".sort-opt")).toHaveLength(0);
    expect(container.textContent).not.toContain("名称");
  });

  it("单一类型不渲染 chips，右栏切换按钮仍在滑块后", () => {
    scope.set("audio");
    const { container } = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    expect(container.querySelector(".type-chips")).toBeNull();
    const kids = [...container.querySelectorAll<HTMLElement>(".toolbar-actions > *")];
    expect(kids.at(-2)!.className).toContain("columns-slider");
    expect(kids.at(-1)!.className).toContain("detail-toggle");
  });

  it("滑块仍然工作：拖动改列数", async () => {
    const { container } = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    const slider = container.querySelector<HTMLInputElement>(".columns-slider")!;
    await fireEvent.input(slider, { target: { value: "7" } });
    expect(get(targetColumns)).toBe(7);
  });
});

describe("工具栏布局契约：宽列居中、窄列不裁切", () => {
  it("宽列三段网格，左右轨道都是 minmax(0, 1fr) —— 两侧严格等宽，搜索框才真的居中", () => {
    const rule = FEED_SOURCE.match(/\.gallery-toolbar \{ display: grid;([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain("grid-template-columns: minmax(0, 1fr) minmax(200px, 30%) minmax(0, 1fr)");
    // 侧轨下限必须是 0：0.2.22 的裁切正是网格侧列设了 min 下限（minmax(280px, 1fr)）撑破容器
    expect((rule![1].match(/minmax\(0, 1fr\)/g) ?? []).length).toBe(2);
    expect(rule![1]).not.toMatch(/minmax\(\d+px, 1fr\)/);
  });

  it("搜索框在中间那一列，宽度收到 268 且自身 mx-auto", () => {
    // 2026-11-15 苏醒：480 太宽，一行里搜索框抢了主角。中列网格不动（两侧等宽才真居中），
    // 只把框本身的最大宽度压到 268。
    expect(SEARCH_SOURCE).toContain("max-w-[268px] mx-auto");
    expect(SEARCH_SOURCE).not.toContain("max-w-[480px]");
  });

  it("窄容器（详情栏打开、窗口变小）回退成可换行 flex，整组换行不裁切", () => {
    expect(FEED_SOURCE).toMatch(/@container \(max-width: 1280px\) \{\s*\.gallery-toolbar \{ display: flex; flex-wrap: wrap; \}/);
    expect(FEED_SOURCE).toMatch(/:global\(\.gallery-toolbar \.gallery-search\) \{ flex: 0 1 200px; \}/);
  });

  it("窄列把计数副标题让给 chips，标题不再 grow 抢位（单行门槛从 ≈860 降到 ≈684）", () => {
    // 让位规则写在 1280 那一档里，宽列（网格档）不受影响：那两侧轨道有富余，副标题留着更好读。
    expect(FEED_SOURCE).toMatch(/\.has-chips \.toolbar-counts \{ display: none; \}/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-info \{ flex: 0 1 110px; min-width: 0; \}/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-info > div \{ min-width: 0; \}/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-info h1 \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
    // 旧的 grow 抢位口径不许复活：它把搜索框顶到行尾、把控件挤下第二行
    expect(FEED_SOURCE).not.toMatch(/\.toolbar-info \{ flex: 1 1 150px; \}/);
  });

  it("单行门槛对得上账：出厂 1280 窗口的中间列 694 排得下", () => {
    // 三颗实测值：左栏 260 + 分隔条 6 + 右栏默认最小 320 = 586（App.svelte / DETAIL_MIN）
    const centerAtFactoryWindow = 1280 - (260 + 6 + 320);
    expect(centerAtFactoryWindow).toBe(694);
    // 控件组 ≈350 是截图量的：chips 230 + gap 8 + 滑块 80 + gap 8 + 右栏钮 24
    const oneRow = 110 + 12 + 200 + 12 + 350;
    expect(oneRow).toBeLessThanOrEqual(centerAtFactoryWindow);
    // 改之前：150 + 12 + 268 + 12 + 350 = 801 > 694，出厂窗口必折两行（0.2.68 的截图就是它）
    expect(150 + 12 + 268 + 12 + 350).toBeGreaterThan(centerAtFactoryWindow);
  });

  it("chips 的出现条件只有一份：Feed 与 TypeChips 读同一颗 derived", () => {
    expect(CHIPS_SOURCE).toContain("{#if $typeChipsVisible}");
    expect(CHIPS_SOURCE).not.toContain('$scope === "all" || $folderId !== null');
    expect(STORES_SOURCE).toContain("export const typeChipsVisible = derived(");
    expect(FEED_SOURCE).toContain("class:has-chips={$typeChipsVisible}");
  });

  it("计数单独一层：让位不能把选区的「清空」一起藏掉，chips 不在时也不让位", () => {
    const { container } = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    const toolbar = container.querySelector(".gallery-toolbar")!;
    expect(container.querySelector(".toolbar-counts")).not.toBeNull();
    // 统一流：chips 在 → 副标题可以让位
    expect(toolbar.classList.contains("has-chips")).toBe(true);
    cleanup();

    // 单一口径又没选文件夹：chips 不在，这一屏唯一的计数就是副标题，不许让位
    scope.set("video");
    const single = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    expect(single.container.querySelector(".type-chips")).toBeNull();
    expect(single.container.querySelector(".gallery-toolbar")!.classList.contains("has-chips")).toBe(false);
    expect(single.container.querySelector(".toolbar-counts")).not.toBeNull();
    cleanup();

    // 选了文件夹：chips 回来，让位条件跟着回来
    scope.set("video");
    folderId.set(7);
    const foldered = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
    expect(foldered.container.querySelector(".type-chips")).not.toBeNull();
    expect(foldered.container.querySelector(".gallery-toolbar")!.classList.contains("has-chips")).toBe(true);
    folderId.set(null);
  });

  it("控件组整组贴右（宽列靠 justify-content，窄列再加 margin-left:auto，chips 始终挨着滑块）", () => {
    expect(FEED_SOURCE).toMatch(/\.toolbar-actions \{ min-width: 0; justify-content: flex-end/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-actions \{ flex: 0 1 auto; margin-left: auto; justify-content: flex-end/);
  });

  it("滑块不参与压缩，也不再自己 margin-left:auto 撑出空档", () => {
    expect(FEED_SOURCE).toMatch(/\.toolbar-actions \.columns-slider \{ flex-shrink: 0; \}/);
    expect(FEED_SOURCE).not.toMatch(/\.toolbar-actions \.columns-slider \{[^}]*margin-left: auto/);
  });

  it("chips 装不下时自己换行，而不是撑破工具栏", () => {
    expect(CHIPS_SOURCE).toMatch(/\.type-chips \{[^}]*flex-wrap: wrap/);
    expect(CHIPS_SOURCE).not.toMatch(/\.type-chips \{[^}]*flex-shrink: 0/);
  });

  it("搜索框带上可被外层命中的类（跨组件样式需要 :global）", () => {
    expect(SEARCH_SOURCE).toContain("gallery-search");
    expect(FEED_SOURCE).toMatch(/:global\(\.gallery-toolbar \.gallery-search\) \{ flex: /);
  });
});
