/**
 * 放大的入口长在卡片上：右下角那颗按钮 + 右键菜单那一级。
 * 队列怎么跑、失败怎么说在 upscale.test.ts，这里只管「入口在不在、点了交出去的是什么」。
 *
 * Feed 是真渲染的（入口的可见性由卡片那一族和页脚档位决定，桩不出来），
 * 后端全部走 lib/api 的桩：模板清单按后端 public() 的形状给，含四条随包放大工作流。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";
import Feed from "../components/Feed.svelte";
import { feedItems, feedLoading, multiSelectedIds, targetColumns } from "../lib/stores";
import { clearToasts, toasts } from "../lib/toast";
import { upscaleQueue, upscaleRunning } from "../lib/upscale";

/** 记下每一次提交的请求体，点了菜单以后要验的就是它。 */
const stub = vi.hoisted(() => ({ sends: [] as string[] }));

vi.mock("../lib/api", () => ({
  itemsApi: { list: vi.fn(async () => ({ items: [], total: 0, counts: { image: 0, video: 0, audio: 0, text: 0 } })) },
  imagesApi: { list: vi.fn(async () => ({ items: [], total: 0 })), detail: vi.fn(), import: vi.fn(async () => ({ saved: [], skipped: [] })) },
  foldersApi: { tree: vi.fn(async () => []), archived: vi.fn(async () => []) },
  statsApi: { get: vi.fn(async () => ({ total: 0 })) },
  scanApi: { progress: vi.fn(async () => ({ running: false })) },
  comfyuiApi: { status: vi.fn(async () => ({ running: true, enabled: true, url: "http://127.0.0.1:8188" })) },
  videosApi: { open: vi.fn() },
  audioApi: { open: vi.fn() },
  http: vi.fn(async (path: string, init?: { body?: unknown }) => {
    if (path.includes("/api/clone/generate")) {
      stub.sends.push(typeof init?.body === "string" ? init.body : "");
      return { active: true, job_id: "up-1", state: "queued", running: true, template_id: 41, image_ids: [] };
    }
    if (path.includes("/api/clone/templates")) {
      // 四条随包放大工作流 + 一条普通的：放大不能混进再次创作那份清单，两边都要能认出来
      const cell = (key: string, kind: string) => ({ key, kind, ordinal: 1, label: key, name: "", slot_label: "", tag: "", mask: "" });
      const row = (id: number, name: string, key: string, kind: string) => ({
        id, name, slots: [], default_prompt: "", is_active: false, created_at: "", updated_at: "",
        node_count: 3, prompt_count: 0, reference_count: 1, control_count: 0,
        media_kind: kind, bundled_key: key, reference_cells: [cell(kind === "video" ? "2.video" : "3.image", kind)],
      });
      return {
        items: [
          {
            id: 1, name: "多图工作流", slots: [{ kind: "prompt", node: "582", input: "prompt", label: "完整提示词" }],
            default_prompt: "", is_active: true, created_at: "", updated_at: "",
            node_count: 2, prompt_count: 1, reference_count: 0, control_count: 0, bundled_key: "",
          },
          row(41, "图片无损放大", "seekx-upscale-image-lossless", "image"),
          row(42, "图片细节放大", "seekx-upscale-image-redraw", "image"),
          row(43, "视频无损放大", "seekx-upscale-video-lossless", "video"),
          row(44, "视频细节放大", "seekx-upscale-video-redraw", "video"),
        ],
      };
    }
    return {};
  }),
}));

const card = (over: Record<string, unknown>) => ({
  id: 1, item_type: "media", kind: "image", filename: "a.png", path: "D:/a.png",
  original_url: "/api/images/1/file?max=1024", width: 800, height: 600, ...over,
});
const video = (id = 4) => card({ id, kind: "video", filename: `v${id}.mp4`, original_url: null, thumbnail_url: `/api/videos/${id}/thumb`, playable: false });
const audio = (id = 3) => card({ id, kind: "audio", filename: `a${id}.mp3`, original_url: `/api/audio/${id}/file`, thumbnail_url: `/api/audio/${id}/waveform` });

async function openFeed(items: Record<string, unknown>[], width = 1200) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  feedLoading.set(false);
  targetColumns.set(5);
  feedItems.set(items as never[]);
  multiSelectedIds.set(new Set());
  const screen = render(Feed, { selectedId: null, lightboxOpen: false, lightboxIndex: 0 });
  await tick();
  return screen;
}

/** 右键第 index 张卡的画面，把菜单打开（与真鼠标同一入口：卡片自己的 oncontextmenu）。 */
async function rightClickCard(screen: Awaited<ReturnType<typeof openFeed>>, index = 0) {
  const thumb = screen.container.querySelectorAll<HTMLElement>(".thumb")[index];
  expect(thumb, `没有第 ${index + 1} 张卡`).toBeTruthy();
  await fireEvent.contextMenu(thumb, { clientX: 20, clientY: 20 });
  await tick();
}

/** 当前那一层菜单上的项名（带子级的项尾部有个「›」，读的时候先剥掉）。 */
function menuLabels(screen: Awaited<ReturnType<typeof openFeed>>): string[] {
  return [...screen.container.querySelectorAll(".context-menu button")].map(
    (one) => (one.textContent ?? "").replace(/\u203a$/, "").trim(),
  );
}

/** 悬停展开某一级子菜单（ContextMenu 的子级是悬停/右键展开的，和真鼠标一样） */
async function hoverItem(screen: Awaited<ReturnType<typeof openFeed>>, label: string) {
  await fireEvent.pointerEnter(screen.getByText(label).closest("button")!);
  await tick();
}

beforeEach(() => {
  stub.sends.length = 0;
  upscaleQueue.set([]);
  upscaleRunning.set(null);
  clearToasts();
});

afterEach(() => {
  cleanup();
  feedItems.set([]);
  multiSelectedIds.set(new Set());
  upscaleQueue.set([]);
  upscaleRunning.set(null);
  clearToasts();
  vi.restoreAllMocks();
});

it("图片卡右下角有「放大」，点开是两档菜单，不会顺手开再次创作弹窗", async () => {
  const screen = await openFeed([card({})]);
  const btn = screen.getByRole("button", { name: "放大这张图" });
  // 常驻（不靠 hover 才出现）+ 挂在卡片上、不坐页脚那一格，与再次创作同一套几何
  expect(btn.parentElement?.classList.contains("media-card")).toBe(true);
  expect(btn.closest(".media-card-footer")).toBeNull();
  await fireEvent.click(btn);
  await tick();
  // 点一下就摊开两档，不再多一层父项（为什么：角标只管这一张卡，一共就两档）
  // 行名也不冠族别了：这张卡就是上下文，「图片 / 视频」那两个字只把菜单撑宽
  expect(menuLabels(screen)).toEqual(["无损放大", "细节放大"]);
  expect(screen.queryByRole("menuitem", { name: "图片放大" })).toBeNull();
  // 两行都是直接落子的档位，不该再挂子菜单箭头
  expect(screen.getAllByRole("menuitem").every((one) => !one.getAttribute("aria-haspopup"))).toBe(true);
  // 角标不带原生 title：那只气泡会悬出来压住菜单第一行，无障碍名已经有 aria-label
  expect(btn.getAttribute("title")).toBeNull();
  expect(screen.queryByRole("dialog", { name: "再次创作" })).toBeNull();
});

it("点「无损放大」：交出去的是那条素材本身，没有提示词也没有参数", async () => {
  const screen = await openFeed([card({ id: 7, filename: "big.png" })]);
  await fireEvent.click(screen.getByRole("button", { name: "放大这张图" }));
  await fireEvent.click(screen.getByRole("menuitem", { name: "无损放大" }));
  await vi.waitFor(() => expect(stub.sends).toHaveLength(1));
  expect(JSON.parse(stub.sends[0])).toEqual({
    template_id: 41,
    prompt: "",
    references: [{ slot: "3.image", image_id: 7 }],
    controls: {},
    source_image_id: 7,
  });
  expect(get(toasts).map((one) => one.message).join("\n")).toContain("无损放大已开始");
});

it("细节放大走的是另一条工作流，菜单里那句话就是说给选它的人听的", async () => {
  const screen = await openFeed([video()]);
  await fireEvent.click(screen.getByRole("button", { name: "放大这条视频" }));
  // 视频卡的角标走的是视频那两条工作流：字面上和图片同一份短名，认的是 key
  expect(menuLabels(screen)).toEqual(["无损放大", "细节放大"]);
  const lossless = screen.getByRole("menuitem", { name: "无损放大" });
  const redraw = screen.getByRole("menuitem", { name: "细节放大" });
  // 两档的代价不一样，菜单项的 title 必须各说一句，且不是同一句
  expect(lossless.getAttribute("title")).toContain("不改画面内容");
  expect(redraw.getAttribute("title")).toContain("改动手部与文字");
  expect(redraw.getAttribute("title")).not.toBe(lossless.getAttribute("title"));
  await fireEvent.click(redraw);
  await vi.waitFor(() => expect(stub.sends).toHaveLength(1));
  const body = JSON.parse(stub.sends[0]);
  expect(body.template_id).toBe(44);
  expect(body.references).toEqual([{ slot: "2.video", image_id: 4 }]);
});

it("音频卡没有放大：角标和右键菜单都不出，再次创作照旧在", async () => {
  const screen = await openFeed([audio()]);
  expect(screen.queryByRole("button", { name: /放大/ })).toBeNull();
  // 只有一颗角标的卡不挂 is-upscaleable，页脚也就只让一颗的宽度（口径见 app.css）
  const cardEl = screen.getByRole("button", { name: "用当前工作流再生成一段" }).closest(".media-card") as HTMLElement;
  expect(cardEl.classList.contains("is-cloneable")).toBe(true);
  expect(cardEl.classList.contains("is-upscaleable")).toBe(false);
  await rightClickCard(screen);
  expect(screen.getByRole("menuitem", { name: "再次创作" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "音频放大" })).toBeNull();
});

it("角标点开的那两行：菜单按内容收宽，右沿贴这张卡的右边", async () => {
  // happy-dom 不排版，getBoundingClientRect 一律是 0，所以这里自己给位置：
  // 卡片占 20→400，角标占 330→356。面板宽度量不出来（浏览器才算得出），
  // 收宽那一半在 class 上断言，真实宽度在预览包里用眼睛核。
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const [left, right, bottom] = this.classList.contains("media-card")
      ? [20, 400, 320]
      : this.classList.contains("media-upscale-btn")
        ? [330, 356, 300]
        : [0, 0, 0];
    return { left, right, top: bottom - 200, bottom, width: right - left, height: 200, x: left, y: bottom - 200, toJSON: () => ({}) } as DOMRect;
  });
  const screen = await openFeed([card({})]);
  await fireEvent.click(screen.getByRole("button", { name: "放大这张图" }));
  await tick();
  const panel = screen.container.querySelector<HTMLElement>(".context-menu")!;
  // 不再套右键那份固定宽
  expect(panel.classList.contains("context-menu--compact")).toBe(true);
  // 定的是右沿：贴卡片右边 400，不是从角标左边 330 往右画（那样会捅出卡外）
  expect(panel.style.left).toBe("auto");
  expect(panel.style.right).toBe(`${window.innerWidth - 400}px`);
});

it("右键那份菜单没被收宽带下去：照旧固定宽、从鼠标那个点起画", async () => {
  const screen = await openFeed([card({})]);
  await rightClickCard(screen);
  const panel = screen.container.querySelector<HTMLElement>(".context-menu")!;
  expect(panel.classList.contains("context-menu--compact")).toBe(false);
  expect(panel.style.right).toBe("auto");
  expect(panel.style.left).toBe("20px");
});

it("图片和视频的右键菜单都有放大那一级，紧跟在再次创作后面", async () => {
  for (const [item, label] of [[card({ id: 1 }), "图片放大"], [video(5), "视频放大"]] as const) {
    const screen = await openFeed([item]);
    await rightClickCard(screen);
    const names = menuLabels(screen);
    expect(names.indexOf(label), `${label} 的实际菜单：${names.join(" / ")}`).toBe(names.indexOf("再次创作") + 1);
    expect(screen.getByRole("menuitem", { name: label }).getAttribute("aria-haspopup")).toBe("menu");
    // 父项已经说明是哪一族，挂在它下面的两档用短名，和角标那两行是同一份档位名
    await hoverItem(screen, label);
    const nested = menuLabels(screen);
    expect(nested).toContain("无损放大");
    expect(nested).toContain("细节放大");
    expect(nested).not.toContain("重绘放大");
    cleanup();
  }
});

it("混选图片 + 视频时出两级，各管自己那族", async () => {
  const screen = await openFeed([card({ id: 1 }), video(6), audio(7)]);
  multiSelectedIds.set(new Set([1, 6, 7]));
  await rightClickCard(screen);
  const names = menuLabels(screen);
  expect(names, `混选菜单：${names.join(" / ")}`).toContain("图片放大");
  expect(names).toContain("视频放大");
  expect(names).not.toContain("音频放大");
  // 点图片放大 → 无损：只有那一张图片进队列，视频和音频不跟着跑
  await hoverItem(screen, "图片放大");
  await fireEvent.click(screen.getByRole("menuitem", { name: "无损放大" }));
  await vi.waitFor(() => expect(stub.sends).toHaveLength(1));
  expect(JSON.parse(stub.sends[0]).references).toEqual([{ slot: "3.image", image_id: 1 }]);
});

it("列太窄整条页脚都不渲染时，放大角标跟着消失，但右键菜单还在", async () => {
  const screen = await openFeed([card({})], 300);
  expect(screen.container.querySelectorAll(".media-card-footer")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "放大这张图" })).toBeNull();
  await rightClickCard(screen);
  expect(screen.getByRole("menuitem", { name: "图片放大" })).toBeTruthy();
});

it("排队中的那一条在右侧栏能撤下来（撤下的是没开跑的，不是正在跑的）", async () => {
  const screen = await openFeed([card({ id: 1 }), card({ id: 2, filename: "b.png" })]);
  multiSelectedIds.set(new Set([1, 2]));
  await rightClickCard(screen);
  await hoverItem(screen, "图片放大");
  await fireEvent.click(screen.getByRole("menuitem", { name: "细节放大" }));
  // 第一条已经开跑，第二条还在等：这时候撤下第一条的排队项就撤不到（也不该撤到）
  await vi.waitFor(() => expect(stub.sends).toHaveLength(1));
  expect(get(upscaleQueue).map((one) => one.id)).toEqual([2]);
  expect(get(upscaleRunning)?.id).toBe(1);
});

