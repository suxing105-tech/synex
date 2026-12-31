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
    // 搜索框是窄列里唯一的弹性元素：96 是能缩到的下限，268 是上限（组件自己 max-w 那颗）。
    // 写死宽度（v1 的 200）不算出真实门槛，只会让下一次改动继续靠估。
    expect(FEED_SOURCE).toMatch(
      /:global\(\.gallery-toolbar \.gallery-search\) \{ flex: 1 1 96px; max-width: 268px; min-width: 0; margin-inline: 0; \}/,
    );
  });

  it("窄列把计数副标题让给 chips，标题不再 grow 抢位（单行门槛从可用 ≈818 降到 ≈646）", () => {
    // 让位规则写在 1280 那一档里，宽列（网格档）不受影响：那两侧轨道有富余，副标题留着更好读。
    expect(FEED_SOURCE).toMatch(/\.has-chips \.toolbar-counts \{ display: none; \}/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-info \{ flex: 0 1 auto; max-width: 150px; min-width: 0; \}/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-info > div \{ min-width: 0; \}/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-info h1 \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
    // 旧的 grow 抢位口径不许复活：它把搜索框顶到行尾、把控件挤下第二行
    expect(FEED_SOURCE).not.toMatch(/\.toolbar-info \{ flex: 1 1 150px; \}/);
    // v1 写死的 200 也不许复活：真机 1280 窗口下 710 > 662，出厂照样折两行
    expect(FEED_SOURCE).not.toMatch(/\.gallery-search\) \{ flex: 0 1 200px; \}/);
  });

  it("标题块按需占位并封顶 150：定宽会把选区那行压成两行，grow 会抢搜索框", () => {
    // 110 定宽是 v4 真机截图暴露的另一半：「已选 7 张图片 · 清空」要 130，被压成两行
    expect(FEED_SOURCE).not.toMatch(/\.toolbar-info \{ flex: 0 1 110px/);
    // 回到 grow（0.2.68 之前）也不行：它把搜索框顶到行尾、把控件挤下第二行
    expect(FEED_SOURCE).not.toMatch(/\.toolbar-info \{ flex: 1 /);
  });

  it("单行门槛按实测值算账：出厂 1280 窗口的中间列排得下", () => {
    // 左栏 260 + 分隔条 6 + 右栏默认最小 320（DETAIL_MIN）→ 中间列
    const centerAtFactoryWindow = 1280 - (260 + 6 + 320);
    expect(centerAtFactoryWindow).toBe(694);
    // 顶栏 px-4：左右各 16。v1 漏的就是这 32
    const usable = centerAtFactoryWindow - 16 * 2;
    expect(usable).toBe(662);
    // 控件组 376 是 1280 截图量的（chips 左沿 561 → 右栏钮右沿 937）。v1 估成 350
    const actions = 376;
    // 最坏进账：标题块顶到上限 150 + 搜索框缩到弹性下限 96 → 646 ≤ 662，仍是一行
    const worst = 150 + 12 + 96 + 12 + actions;
    expect(worst).toBe(646);
    expect(worst).toBeLessThanOrEqual(usable);
    // 常态：副标题让给 chips，标题块只剩标题 64 → 富余全给搜索框
    expect(usable - (64 + 12 + 12 + actions)).toBe(198);
    // 有选区：「已选 N 张图片 · 清空」≈130，一行排完，搜索框 132
    expect(usable - (130 + 12 + 12 + actions)).toBe(132);
    // v1（标题定宽 110 + 搜索框写死 200）：710 > 662 → 出厂窗口必折，v3 预览包验收失败就是它
    expect(110 + 12 + 200 + 12 + actions).toBe(710);
    expect(110 + 12 + 200 + 12 + actions).toBeGreaterThan(usable);
    // 再往前（标题 grow 150 + 搜索框 268）：818 > 662，0.2.68 的截图就是它
    expect(150 + 12 + 268 + 12 + actions).toBe(818);
    expect(150 + 12 + 268 + 12 + actions).toBeGreaterThan(usable);
    // 搜索框长满 268 需要中间列 ≥ 764：出厂窗口排不到，所以进账只能用它下限
    expect(64 + 12 + 268 + 12 + actions + 32).toBe(764);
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

  it("副标题让位时选区那截跟着去掉 ml-2，标题与副标题才左对齐", () => {
    // 真机 1280 窗口量的：h1 左沿 CSS 559、副标题左沿 566，差的 7~8px 就是选区 span 自带的 ml-2。
    // 计数让位以后那颗左边距没有对象了，只剩「第二行比第一行缩进一档」这一个效果。
    expect(FEED_SOURCE).toMatch(/\.has-chips \.toolbar-selection \{ margin-left: 0; \}/);
    // 类挂在 span 自己身上，不写兄弟选择器：命不中模板元素的规则会被 Svelte 静默删掉
    expect(FEED_SOURCE).toMatch(/<span class="toolbar-selection ml-2 inline-flex/);
    expect(FEED_SOURCE).not.toMatch(/\.toolbar-counts \+ span/);
    // 归零只许待在 1280 那一档里：宽列副标题还留着，那颗间距仍有对象
    const tier = FEED_SOURCE.match(/@container \(max-width: 1280px\) \{([\s\S]*?)\r?\n  \}/);
    expect(tier).not.toBeNull();
    expect(tier![1]).toContain(".has-chips .toolbar-selection { margin-left: 0; }");
  });

  it("控件组整组贴右且不参与压缩（宽列靠 justify-content，窄列 margin-left:auto 兜住换行）", () => {
    expect(FEED_SOURCE).toMatch(/\.toolbar-actions \{ min-width: 0; justify-content: flex-end/);
    expect(FEED_SOURCE).toMatch(/\.toolbar-actions \{ flex: 0 0 auto; margin-left: auto; justify-content: flex-end/);
    // 「可压缩」那版会把 chips 内部挤成两行，看着还是折了两行；放不下应该是整组换行
    expect(FEED_SOURCE).not.toMatch(/\.toolbar-actions \{ flex: 0 1 auto; margin-left: auto/);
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

  it("搜索框的上限只有一个口径：组件 max-w-[268px] 与窄列 max-width 同值", () => {
    const comp = SEARCH_SOURCE.match(/max-w-\[(\d+)px\]/);
    const tier = FEED_SOURCE.match(/:global\(\.gallery-toolbar \.gallery-search\) \{[^}]*max-width: (\d+)px/);
    expect(comp).not.toBeNull();
    expect(tier).not.toBeNull();
    expect(tier![1]).toBe(comp![1]);
    // mx-auto 在窄列里被关掉：留着它，搜索框长满 268 之后的富余会被边距分走而不是留在框里
    expect(FEED_SOURCE).toMatch(/\.gallery-search\) \{[^}]*margin-inline: 0/);
  });
});
