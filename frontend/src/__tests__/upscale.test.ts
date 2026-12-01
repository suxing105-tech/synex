/**
 * 一键放大的编排：菜单给哪两档、模板怎么认、队列怎么逐条推、坏了怎么跳过。
 *
 * 这一层全是「点一下之后发生什么」，界面上的事在 upscale-entry.test.ts。
 * 接口不真连：模板和提交都 spyOn cloneApi（放大复用的就是它那套通道），
 * 进度按 lib/ws.ts 的真做法推给 cloneJob（applyCloneProgress），不直接改队列内部。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";

// 放大跑完会刷一次流（产物落在监听目录里），单测不去碰真接口
vi.mock("../lib/stores", () => ({ refreshFeed: vi.fn(async () => undefined) }));

import { applyCloneProgress, cloneApi, cloneJob, EMPTY_CLONE_JOB, type CloneTemplate } from "../lib/clone";
import { clearToasts, toasts } from "../lib/toast";
import {
  UPSCALE_MODE_LABELS,
  UPSCALE_PREFIX,
  dropUpscaleTask,
  enqueueUpscale,
  isUpscaleTemplate,
  upscaleActions,
  upscaleFlatActions,
  upscaleGroups,
  upscaleMenuLabel,
  upscaleQueue,
  upscaleRequest,
  upscaleRunning,
  upscaleSlotKey,
} from "../lib/upscale";

/** 库里那四条随包放大工作流的形状（字段照后端 public() 那份抄，只写用例要看的）。 */
function upscaleTemplate(over: Partial<CloneTemplate> & { bundled_key: string; id: number }): CloneTemplate {
  return {
    name: "图片无损放大",
    slots: [],
    default_prompt: "",
    is_active: false,
    created_at: "",
    updated_at: "",
    node_count: 3,
    prompt_count: 0,
    reference_count: 1,
    control_count: 0,
    media_kind: "image",
    reference_cells: [{ key: "3.image", kind: "image" }],
    ...over,
  } as CloneTemplate;
}

const IMAGE_LOSSLESS = upscaleTemplate({ id: 41, bundled_key: `${UPSCALE_PREFIX}image-lossless` });
const IMAGE_REDRAW = upscaleTemplate({
  id: 42, bundled_key: `${UPSCALE_PREFIX}image-redraw`, name: "图片细节放大",
  reference_cells: [{ key: "12.image", kind: "image" }],
});
const VIDEO_LOSSLESS = upscaleTemplate({
  id: 43, bundled_key: `${UPSCALE_PREFIX}video-lossless`, name: "视频无损放大", media_kind: "video",
  reference_cells: [{ key: "2.video", kind: "video" }],
});
const VIDEO_REDRAW = upscaleTemplate({
  id: 44, bundled_key: `${UPSCALE_PREFIX}video-redraw`, name: "视频细节放大", media_kind: "video",
  reference_cells: [{ key: "1.file", kind: "video" }],
});
const FOUR = [IMAGE_LOSSLESS, IMAGE_REDRAW, VIDEO_LOSSLESS, VIDEO_REDRAW];

const source = (id: number, kind = "image") => ({ id, filename: `${kind}-${id}.${kind === "video" ? "mp4" : "png"}`, kind });
const toastLines = () => get(toasts).map((one) => one.message);

/** 让 submit 里那几个 await 走完（提交是异步的，不能靠一次 tick 赌它落定）。 */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  upscaleQueue.set([]);
  upscaleRunning.set(null);
  cloneJob.set(EMPTY_CLONE_JOB);
  clearToasts();
});

afterEach(() => {
  vi.restoreAllMocks();
  upscaleQueue.set([]);
  upscaleRunning.set(null);
  cloneJob.set(EMPTY_CLONE_JOB);
  clearToasts();
});

it("两档只给图片和视频，音频连菜单都不出", () => {
  for (const kind of ["image", "video"]) {
    expect(upscaleActions(kind).map((one) => one.label)).toEqual(["无损放大", "细节放大"]);
  }
  expect(upscaleActions("audio")).toEqual([]);
  expect(upscaleActions("text")).toEqual([]);
  expect(upscaleActions(undefined)).toEqual([]);
  // 两档必须各说一句自己的代价，且两句话不一样——一样就等于没告诉用户怎么选
  const [lossless, redraw] = upscaleActions("image");
  expect(lossless.hint).toBeTruthy();
  expect(redraw.hint).toBeTruthy();
  expect(lossless.hint).not.toBe(redraw.hint);
});

it("角标那一级摊开：两行的字自带是哪一族，右键那两级仍是短名", () => {
  expect(upscaleFlatActions("image").map((one) => one.label)).toEqual(["图片无损放大", "图片细节放大"]);
  expect(upscaleFlatActions("video").map((one) => one.label)).toEqual(["视频无损放大", "视频细节放大"]);
  // 摊开只是换个写法：档位、hint、认模板用的 key 一个都不许变
  const flat = upscaleFlatActions("image");
  const nested = upscaleActions("image");
  expect(flat.map((one) => one.mode)).toEqual(nested.map((one) => one.mode));
  expect(flat.map((one) => one.hint)).toEqual(nested.map((one) => one.hint));
  expect(flat.map((one) => one.bundledKey)).toEqual(nested.map((one) => one.bundledKey));
  // 右键那两级由父项说明族别，子项用短名——两处的档位名必须是同一份
  expect(upscaleMenuLabel("video")).toBe("视频放大");
  expect(nested.map((one) => one.label)).toEqual(["无损放大", "细节放大"]);
  // 音频仍然一档都没有，摊开的那一级也不该凭空长出两行
  expect(upscaleFlatActions("audio")).toEqual([]);
  expect(upscaleFlatActions(undefined)).toEqual([]);
});

it("菜单那一级按族叫：图片放大 / 视频放大", () => {
  expect(upscaleMenuLabel("image")).toBe("图片放大");
  expect(upscaleMenuLabel("video")).toBe("视频放大");
});

it("混选时一族一级，各管自己那族", () => {
  const groups = upscaleGroups([source(1), source(2), source(3, "video"), source(4, "audio")]);
  expect(groups.map((one) => one.label)).toEqual(["图片放大", "视频放大"]);
  expect(groups[0].targets.map((one) => one.id)).toEqual([1, 2]);
  expect(groups[1].targets.map((one) => one.id)).toEqual([3]);
  // 只有音频时一级都不出（不是灰着让人点了才知道不行）
  expect(upscaleGroups([source(9, "audio")])).toEqual([]);
});

it("认放大那四条只认随包 key，不认名字", () => {
  expect(isUpscaleTemplate(IMAGE_LOSSLESS)).toBe(true);
  // 用户自己导入的工作流即使改名成「图片无损放大」也不算，免得把普通配方当放大交空提示词
  expect(isUpscaleTemplate(upscaleTemplate({ id: 7, bundled_key: "", name: "图片无损放大" }))).toBe(false);
  expect(isUpscaleTemplate(null)).toBe(false);
});

it("参考位先挑同一族，只有一位时直接用它", () => {
  expect(upscaleSlotKey(VIDEO_REDRAW, "video")).toBe("1.file");
  // 后端算好的格子按「图片 → 音频 → 视频」排，视频位不在第一位，不能拿 cells[0] 交差
  const mixed = upscaleTemplate({
    id: 55, bundled_key: `${UPSCALE_PREFIX}video-lossless`, media_kind: "video",
    reference_cells: [{ key: "9.image", kind: "image" }, { key: "2.video", kind: "video" }],
  });
  expect(upscaleSlotKey(mixed, "video")).toBe("2.video");
  expect(upscaleSlotKey(upscaleTemplate({ id: 56, bundled_key: "x", reference_cells: [] }), "image")).toBe("");
});

it("提交体里除了那一条素材什么都没有", () => {
  expect(upscaleRequest(41, "3.image", 7)).toEqual({
    template_id: 41,
    prompt: "",
    references: [{ slot: "3.image", image_id: 7 }],
    controls: {},
    source_image_id: 7,
  });
});

it("排两条：上一条没跑完不会提交下一条，跑完自动接上", async () => {
  const templates = vi.spyOn(cloneApi, "templates").mockResolvedValue({ items: FOUR });
  const generate = vi.spyOn(cloneApi, "generate").mockResolvedValue({
    ...EMPTY_CLONE_JOB, active: true, job_id: "j1", state: "queued", running: true, template_id: 41,
  });

  enqueueUpscale([source(1), source(2)], "lossless");
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
  // 队首已经开跑，所以它不在等待清单里（一行不会摆两次），第二条还在排
  expect(get(upscaleRunning)?.id).toBe(1);
  expect(get(upscaleQueue).map((one) => one.id)).toEqual([2]);
  expect(generate.mock.calls[0][0]).toMatchObject({ template_id: 41, references: [{ slot: "3.image", image_id: 1 }] });

  applyCloneProgress({ active: true, job_id: "j1", state: "done", running: false, template_id: 41, image_ids: [90] });
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  expect(get(upscaleQueue)).toEqual([]);
  expect(generate.mock.calls[1][0]).toMatchObject({ references: [{ image_id: 2 }] });
  // 回执要说清是这批里的第几条，不然排了十条的人不知道跑到哪了（第一条 toast 是排队回执）
  const done = toastLines().find((one) => one.includes("放大完成")) ?? "";
  expect(done).toContain("放大完成（第 1/2 条）");
  expect(done).toContain("image-1.png");
});

it("坏一条不堵队：点名失败以后继续跑下一条", async () => {
  vi.spyOn(cloneApi, "templates").mockResolvedValue({ items: FOUR });
  const generate = vi.spyOn(cloneApi, "generate").mockResolvedValue({
    ...EMPTY_CLONE_JOB, active: true, job_id: "j2", state: "queued", running: true, template_id: 42,
  });

  enqueueUpscale([source(5), source(6)], "redraw");
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
  applyCloneProgress({ active: true, job_id: "j2", state: "error", running: false, template_id: 42, error: "CUDA out of memory" });
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  const failed = toastLines().find((one) => one.includes("放大失败")) ?? "";
  expect(failed).toContain("放大失败（第 1/2 条）");
  expect(failed).toContain("CUDA out of memory");
  expect(get(upscaleRunning)?.id).toBe(6);
});

it("ComfyUI 没开时后端原话照说，不静默吞掉", async () => {
  vi.spyOn(cloneApi, "templates").mockResolvedValue({ items: FOUR });
  vi.spyOn(cloneApi, "generate").mockRejectedValue(Object.assign(new Error("Bad Gateway"), { detail: "ComfyUI 没在跑，请先启动它" }));

  enqueueUpscale([source(8)], "lossless");
  await flush();
  await vi.waitFor(() => expect(toastLines().join("\n")).toContain("ComfyUI 没在跑"));
  expect(get(upscaleRunning)).toBeNull();
  expect(get(upscaleQueue)).toEqual([]);
});

it("随包那四条被删过时，话说清去哪儿恢复", async () => {
  vi.spyOn(cloneApi, "templates").mockResolvedValue({ items: [] });
  const generate = vi.spyOn(cloneApi, "generate");

  enqueueUpscale([source(3)], "lossless");
  await vi.waitFor(() => expect(toastLines().join("\n")).toContain("已隐藏的内置工作流"));
  expect(toastLines().join("\n")).toContain("放大失败");
  expect(generate).not.toHaveBeenCalled();
  expect(get(upscaleRunning)).toBeNull();
});

it("工作流里没有参考位时不空跑，直接说去设置里查槽位", async () => {
  vi.spyOn(cloneApi, "templates").mockResolvedValue({
    items: [upscaleTemplate({ id: 61, bundled_key: `${UPSCALE_PREFIX}image-lossless`, reference_cells: [] })],
  });
  const generate = vi.spyOn(cloneApi, "generate");

  enqueueUpscale([source(4)], "lossless");
  await vi.waitFor(() => expect(toastLines().join("\n")).toContain("没有图片参考素材位"));
  expect(generate).not.toHaveBeenCalled();
});

it("撤下只撤还没开跑的那条，正在跑的不归这里管", async () => {
  vi.spyOn(cloneApi, "templates").mockResolvedValue({ items: FOUR });
  vi.spyOn(cloneApi, "generate").mockResolvedValue({
    ...EMPTY_CLONE_JOB, active: true, job_id: "j3", state: "queued", running: true, template_id: 41,
  });

  const tasks = enqueueUpscale([source(10), source(11), source(12)], "lossless");
  await vi.waitFor(() => expect(get(upscaleQueue).map((one) => one.id)).toEqual([11, 12]));
  dropUpscaleTask(tasks[2].uid);
  expect(get(upscaleQueue).map((one) => one.id)).toEqual([11]);
  // 同一张图排两种放大是两件事，撤掉无损那条不能把重绘那条一起带走
  const other = enqueueUpscale([source(10)], "redraw");
  await flush();
  dropUpscaleTask(other[0].uid);
  expect(get(upscaleQueue).map((one) => one.uid)).toEqual([`lossless:11`]);
});

it("只认自己提交的那条任务：弹窗里别的生成不会把队列推进", async () => {
  vi.spyOn(cloneApi, "templates").mockResolvedValue({ items: FOUR });
  const generate = vi.spyOn(cloneApi, "generate").mockResolvedValue({
    ...EMPTY_CLONE_JOB, active: true, job_id: "mine", state: "queued", running: true, template_id: 41,
  });

  enqueueUpscale([source(20), source(21)], "lossless");
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
  // 用户在弹窗里那条生成跑完了——任务号不是我们提交的那个，队列不该动
  applyCloneProgress({ active: true, job_id: "someone-else", state: "done", running: false, template_id: 1, image_ids: [77] });
  await flush();
  expect(generate).toHaveBeenCalledTimes(1);
  expect(get(upscaleRunning)?.id).toBe(20);
});

it("档位名字是队列面板要用的那一份", () => {
  expect(UPSCALE_MODE_LABELS.lossless).toBe("无损放大");
  expect(UPSCALE_MODE_LABELS.redraw).toBe("细节放大");
});

