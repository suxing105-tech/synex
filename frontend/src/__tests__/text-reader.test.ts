import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import TextReaderHarness from "./fixtures/TextReaderHarness.svelte";
import { textsApi } from "../lib/texts";
import { closeTextReader, feedItems, openTextReader, query, readerItem, readerTerm, selectedText } from "../lib/stores";
import type { ItemSummary, TextFeedItem } from "../lib/types";

/**
 * stores.ts 给 folderId / scope / query / tag / kindFilter / feedSort 挂了六个防抖订阅，
 * 导入这个文件时它们各立刻触发一次，200ms 后 refreshFeed() 拿 itemsApi.list 的结果覆盖 feedItems。
 * 哪个用例正好跑在那 200ms 上，它在 beforeEach 里摆好的两篇就会被换成空表：翻页序列
 * (feedItems.filter(isTextItem)) 一空，← / → 按下去不动也不报错，页码退成「不在当前列表」
 * ——CI 上连续两次红掉的那条就是这个（本机跑不出，因为那 200ms 落在了别处）。
 * 所以流里必须回同样两篇，这次覆盖才没有破坏力；seed 只有下面这一个来源。
 */
const { seedTextCard } = vi.hoisted(() => ({
  seedTextCard: (id: number) => ({
    item_type: "text", id, filename: `${id}.md`, path: `C:/demo/${id}.md`,
    kind: "text", mtime: 1, tags: [] as string[], format: "md", excerpt: `摘录 ${id}`,
  }),
}));
vi.mock("../lib/api", () => ({
  itemsApi: { list: vi.fn(async () => ({ items: [seedTextCard(1), seedTextCard(2)], total: 2, counts: { image: 0, video: 0, audio: 0, text: 2 } })) },
  imagesApi: { list: vi.fn(async () => ({ items: [], total: 0 })), detail: vi.fn(), presence: vi.fn(), remove: vi.fn(), rename: vi.fn() },
  foldersApi: { tree: vi.fn(async () => []) },
  statsApi: { get: vi.fn(async () => ({ total_images: 0, total_videos: 0, total_audio: 0, total_texts: 0, folders: 0 })) },
  scanApi: { progress: vi.fn() }, comfyuiApi: {}, videosApi: { open: vi.fn(async () => ({ ok: true })) }, audioApi: { open: vi.fn() },
}));

// 与 mock 里的 itemsApi.list 同一个 seed（见上面注释）：流里和用例里永远是同两篇
const card = (id: number): TextFeedItem => seedTextCard(id) as TextFeedItem;
const detail = (id: number, body = `# 标题 ${id}\n\n正文段落 ${id}。`) => ({
  ...card(id), created: 1, opened: 1, missing: false, error: "",
  body, version: "v1", encoding: "utf-8", newline: "LF", bom: false, readonly: false, needs_encoding: false,
});

beforeEach(() => {
  localStorage.clear();
  feedItems.set([card(1), card(2)] as ItemSummary[]);
  vi.spyOn(textsApi, "detail").mockImplementation(async (id) => detail(Number(id)));
});
afterEach(async () => {
  cleanup(); vi.restoreAllMocks();
  await closeTextReader();
  query.set(""); readerItem.set(null); readerTerm.set(""); selectedText.set(null); feedItems.set([]);
});

it("阅读态：顶栏返回 + 底栏页码 + 只读没有输入框", async () => {
  openTextReader(card(1), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/正文段落 1/);
  expect(ui.getByRole("region", { name: "文本阅读" })).toBeTruthy();
  expect(ui.getByTitle("返回缩略图（Esc）")).toBeTruthy();
  expect(ui.getByText("1 / 2")).toBeTruthy();
  expect(ui.getByText("已保存")).toBeTruthy();
  expect(ui.getByText("MD")).toBeTruthy();
  // 阅读态不该出现编辑框：读和复制是主路径
  expect(ui.container.querySelector("textarea")).toBeNull();
  expect(ui.queryByText("历史版本")).toBeNull();
});

it("Esc 返回缩略图：阅读层从中间栏移除，文档状态留在 store 外", async () => {
  openTextReader(card(1), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/正文段落 1/);
  await fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(get(readerItem)).toBeNull());
  expect(ui.queryByRole("region", { name: "文本阅读" })).toBeNull();
});

it("顶栏返回按钮与 Esc 等价", async () => {
  openTextReader(card(2), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/正文段落 2/);
  await fireEvent.click(ui.getByTitle("返回缩略图（Esc）"));
  await waitFor(() => expect(get(readerItem)).toBeNull());
});

it("底栏翻文档：页码跟随，正文换成下一篇", async () => {
  openTextReader(card(1), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/正文段落 1/);
  await fireEvent.click(ui.getByRole("button", { name: "下一篇文本" }));
  await ui.findByText(/正文段落 2/);
  expect(ui.getByText("2 / 2")).toBeTruthy();
  await fireEvent.click(ui.getByRole("button", { name: "上一篇文本" }));
  await ui.findByText(/正文段落 1/);
  expect(ui.getByText("1 / 2")).toBeTruthy();
});

it("键盘 ← / → 翻文本，但在输入框里时不抢光标", async () => {
  openTextReader(card(1), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/正文段落 1/);
  await fireEvent.keyDown(window, { key: "ArrowRight" });
  await ui.findByText(/正文段落 2/);
  expect(get(readerItem)?.id).toBe(2);
});

// 运行期搜索框一动就会走这条防抖重拉（和开屏那一次同一条路径）。
// 重拉之后翻页序列必须还在：序列一空，← / → 就是「按了没反应」，而且不报错。
it("自动重拉之后← / →仍翻得动（翻页序列不许被换空）", async () => {
  openTextReader(card(1), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/正文段落 1/);
  query.set("段落");
  await new Promise((resolve) => setTimeout(resolve, 260));
  await fireEvent.keyDown(window, { key: "ArrowRight" });
  await ui.findByText(/正文段落 2/);
  expect(get(readerItem)?.id).toBe(2);
});

it("不在当前列表里（从引用跳进来）就显示「不在当前列表」，不给假页码", async () => {
  feedItems.set([card(9)] as ItemSummary[]);
  openTextReader(card(7), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/正文段落 7/);
  expect(ui.getByText("不在当前列表")).toBeTruthy();
  expect(ui.queryByText(/\/ 1/)).toBeNull();
});

it("引用素材：文本在层内切换，图片交给图库事件", async () => {
  vi.mocked(textsApi.detail).mockImplementation(async (id, encoding, opened) => {
    if (Number(id) === 1) return detail(1, "看图 ![封面](cover.png)");
    return detail(Number(id));
  });
  const assetInfo = vi.spyOn(textsApi, "assetInfo").mockResolvedValue({ id: 3, kind: "text" });
  openTextReader(card(1), "");
  const ui = render(TextReaderHarness);
  await ui.findByText(/封面/);
  await fireEvent.click(ui.getByRole("button", { name: /封面 · 打开 \/ 重新定位/ }));
  await ui.findByText(/正文段落 3/);
  expect(assetInfo).toHaveBeenCalledWith(1, "cover.png");
  expect(get(readerItem)?.id).toBe(3);
});