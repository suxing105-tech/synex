/**
 * 一键放大：卡片右下角那颗「放大」按钮，和右键菜单里的「图片放大 / 视频放大」。
 *
 * 为什么单独一个模块：放大走的完全是再次创作那条通道（随包模板 + POST /api/clone/generate + WS 进度），
 * 但交互不一样——没有弹窗、没有提示词、没有参数，点一下就该排队跑起来。
 * 所以通道继续用 clone.ts，这里只管编排：认模板、排队、逐条提交、回执。两边都不长第二套。
 *
 * 四条随包工作流（backend/app/bundled_workflows/seekx-upscale-*.json）没有文字位：
 * 素材从唯一的参考位进，成品从 SaveImage / SaveVideo 出，产物由监听目录自动进库（不用这里去登记）。
 *
 * 队列只有一条硬规矩：**上一条结束才提交下一条**。本机 ComfyUI 一次只跑一单（后端 jobs/current 也是这个口径），
 * 中间坏一条就点名跳过，不把后面的一起堵死。
 *
 * 一批全跑完再让 ComfyUI 释放显存（releaseVramIfBatchDone）。逐条清会让下一条重新加载模型，
 * 批尾清一次才是腾地方。
 */
import { get, writable } from "svelte/store";
import {
  WF_KIND_WORDS,
  cloneApi,
  cloneError,
  cloneJob,
  type CloneState,
  type CloneTemplate,
  type GenerateRequest,
  type MediaKind,
} from "./clone";
import { refreshFeed } from "./stores";
import { pushToast } from "./toast";

/** 随包放大那四条的 key 前缀。认「这条是放大专用」只认它，不认名字（名字能被用户改）。 */
export const UPSCALE_PREFIX = "seekx-upscale-";

export type UpscaleMode = "lossless" | "redraw";

export const UPSCALE_MODE_LABELS: Record<UpscaleMode, string> = {
  lossless: "无损放大",
  redraw: "细节放大",
};

export interface UpscaleAction {
  mode: UpscaleMode;
  /** 菜单项上的字 */
  label: string;
  /** 菜单项 title 上那句：两档的差别必须说人话，不然用户只能瞎选 */
  hint: string;
  /** 随包工作流的 key，拿模板只认它 */
  bundledKey: string;
}

const LOSSLESS_HINT = "RTX 超分，2 倍，快，不改画面内容";
const REDRAW_HINT = "模型重绘细节，2 倍，慢，可能改动手部与文字";

const ACTIONS_BY_KIND: Record<MediaKind, UpscaleAction[]> = {
  image: [
    { mode: "lossless", label: UPSCALE_MODE_LABELS.lossless, hint: LOSSLESS_HINT, bundledKey: `${UPSCALE_PREFIX}image-lossless` },
    { mode: "redraw", label: UPSCALE_MODE_LABELS.redraw, hint: REDRAW_HINT, bundledKey: `${UPSCALE_PREFIX}image-redraw` },
  ],
  video: [
    { mode: "lossless", label: UPSCALE_MODE_LABELS.lossless, hint: LOSSLESS_HINT, bundledKey: `${UPSCALE_PREFIX}video-lossless` },
    { mode: "redraw", label: UPSCALE_MODE_LABELS.redraw, hint: REDRAW_HINT, bundledKey: `${UPSCALE_PREFIX}video-redraw` },
  ],
  // 音频没有放大这回事：超分那两条吃的都是画面，硬摆一个菜单项只会让人点了才知道不行。
  audio: [],
};

/**
 * 这一族能不能一键放大、有哪两档。音频和文本一律空数组 = 菜单里根本不出这一项。
 *
 * 两个入口（卡片角标摊开的那两行、右键那一级挂的两档）用的是同一份短名：
 * 右键的父项已经写着「图片放大 / 视频放大」，角标那颗又是长在具体那张卡上的，
 * 行名里再重复一遍族别只是把两行的菜单撑出一截空白（苏醒 2026-12-01）。
 * 族别不影响它找哪条工作流——认的是 bundledKey。
 */
export function upscaleActions(kind: string | null | undefined): UpscaleAction[] {
  return kind === "image" || kind === "video" ? ACTIONS_BY_KIND[kind] : [];
}

/** 右键菜单里那一级叫什么：图片放大 / 视频放大。 */
export function upscaleMenuLabel(kind: string): string {
  return `${WF_KIND_WORDS[asMediaKind(kind)]}放大`;
}

/** 库里没带 media_kind 的老东西一律当图片，与 clone.ts 的 templateMediaKind 同一口径。 */
export function asMediaKind(kind: string | null | undefined): MediaKind {
  return kind === "video" || kind === "audio" ? kind : "image";
}

/** 是不是放大专用的那几条。再次创作弹窗靠它把自己藏起来（放大不该混进「挑哪条配方」那张清单）。 */
export function isUpscaleTemplate(template: CloneTemplate | null | undefined): boolean {
  return String(template?.bundled_key ?? "").startsWith(UPSCALE_PREFIX);
}

// ---------- 模板 ----------

/** 一次放大期间的模板查询共用一个请求（多选 20 条不该打 20 次接口），跑完就丢，下次重新查。 */
let inflight: Promise<CloneTemplate[]> | null = null;

function fetchTemplates(): Promise<CloneTemplate[]> {
  if (!inflight) {
    inflight = cloneApi.templates()
      .then((res) => (Array.isArray(res?.items) ? res.items : []))
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/** 素材进哪一格：优先同一族的那个参考位，只有一位时（放大那四条就是一位）直接用它。 */
export function upscaleSlotKey(template: CloneTemplate, kind: MediaKind): string {
  const cells = Array.isArray(template.reference_cells) ? template.reference_cells : [];
  const cell = cells.find((one) => one.kind === kind) ?? cells[0];
  return String(cell?.key ?? "");
}

/** 提交体。放大的全部输入就是「这一条素材」：没有提示词、没有参数，所以 prompt 与 controls 是空的。 */
export function upscaleRequest(templateId: number, slot: string, imageId: number): GenerateRequest {
  return {
    template_id: templateId,
    prompt: "",
    references: [{ slot, image_id: imageId }],
    controls: {},
    source_image_id: imageId,
  };
}

// ---------- 队列 ----------

/** 排一条放大要知道的三件事：放哪张、怎么放、它是这批里的第几条。 */
export interface UpscaleSource {
  id: number;
  filename: string;
  kind: string;
}

export interface UpscaleTask {
  /** 素材 + 档位。同一张图可以同时排两种放大，所以不能只拿 id 当键。 */
  uid: string;
  id: number;
  filename: string;
  kind: MediaKind;
  mode: UpscaleMode;
  /** 回执里那句「第 i/n 条」；单次点选时 total 是 1，话术就省掉这段 */
  index: number;
  total: number;
}

export function upscaleTaskUid(id: number, mode: UpscaleMode): string {
  return `${mode}:${id}`;
}

/** 还没开跑的那几条（右侧栏「放大排队中」列的就是它）。 */
export const upscaleQueue = writable<UpscaleTask[]>([]);
/** 正在跑的那一条。跑完才从这里下来，所以它不在 upscaleQueue 里，一行不会摆两次。 */
export const upscaleRunning = writable<UpscaleTask | null>(null);

/**
 * 排进放大队列，立刻开始跑第一条（有空位的话）。
 * 不支持这一档的素材（音频、文本，或混选里不该出这一档的那一族）直接跳过，不计进条数。
 */
export function enqueueUpscale(items: readonly UpscaleSource[], mode: UpscaleMode): UpscaleTask[] {
  const mine = items.filter((one) => upscaleActions(one.kind).some((action) => action.mode === mode));
  if (!mine.length) return [];
  const before = get(upscaleQueue).length;
  // 空队列上开跑＝新的一批，这一批谁都还没碰上 GPU
  if (!before && !get(upscaleRunning)) touchedComfyUI = false;
  const tasks: UpscaleTask[] = mine.map((one, offset) => ({
    uid: upscaleTaskUid(one.id, mode),
    id: one.id,
    filename: one.filename,
    kind: asMediaKind(one.kind),
    mode,
    index: before + offset + 1,
    total: before + mine.length,
  }));
  upscaleQueue.update((list) => [...list, ...tasks]);
  pushToast(
    tasks.length === 1
      ? `${UPSCALE_MODE_LABELS[mode]}已开始 · ${tasks[0].filename}`
      : `${UPSCALE_MODE_LABELS[mode]}已排入队列 · ${tasks.length} 条`,
  );
  pump();
  return tasks;
}

/** 撤下还没开跑的一条。正在跑的那条不归这里管（取消走右侧栏任务面板那颗「取消」）。 */
export function dropUpscaleTask(uid: string): void {
  upscaleQueue.update((list) => list.filter((one) => one.uid !== uid));
}

/** 这一批里有没有真跑过 ComfyUI。一次都没碰上 GPU 就别去打那一枪（清了个空，还白等一次请求）。 */
let touchedComfyUI = false;

/**
 * 整批结束（没有正在跑的、也没有排着的）就让 ComfyUI 把显存交还给系统。
 *
 * ComfyUI 默认 smart-memory：跑完不清，模型连着一整批的中间张量一直占着显存——实测空转
 * 也占十六个 G，整机被挤到共享显存里，这就是「越用越卡」。清一次之后下一条要重新加载模型，
 * 所以只在批尾打一次。失败静默：收尾没打成不该在放大完成的当口报红。
 */
function releaseVramIfBatchDone(): void {
  if (get(upscaleRunning) || get(upscaleQueue).length > 0) return;
  if (!touchedComfyUI) return;
  touchedComfyUI = false;
  void cloneApi.freeVram().catch(() => undefined);
}


let trackedJobId = "";

/** 有空位就把队首推出去。上一条没结束之前不会再提交，这是队列唯一的硬规矩。 */
function pump(): void {
  if (get(upscaleRunning)) return;
  const [next, ...rest] = get(upscaleQueue);
  if (!next) return;
  upscaleQueue.set(rest);
  upscaleRunning.set(next);
  void submit(next);
}

async function submit(task: UpscaleTask): Promise<void> {
  const action = upscaleActions(task.kind).find((one) => one.mode === task.mode);
  if (!action) {
    settle(task, { state: "error", error: `没有「${UPSCALE_MODE_LABELS[task.mode]}」这一档。` });
    return;
  }
  let rows: CloneTemplate[] = [];
  try {
    rows = await fetchTemplates();
  } catch (e) {
    settle(task, { state: "error", error: cloneError(e) });
    return;
  }
  const template = rows.find((one) => one.bundled_key === action.bundledKey);
  if (!template) {
    settle(task, {
      state: "error",
      error: "随包的放大工作流不在库里（可能被删过）。去设置 → 再次创作 → 已隐藏的内置工作流里恢复它。",
    });
    return;
  }
  const slot = upscaleSlotKey(template, task.kind);
  if (!slot) {
    settle(task, {
      state: "error",
      error: `「${action.label}」那条工作流里没有${WF_KIND_WORDS[task.kind]}参考素材位，去设置 → 再次创作 里检查它的槽位。`,
    });
    return;
  }
  try {
    const job = await cloneApi.generate(upscaleRequest(template.id, slot, task.id));
    touchedComfyUI = true; // ComfyUI 收了这一条，显存就开始欠了
    const state = job?.state;
    // 后端当场就给出终态（槽位对不上、模型缺文件）就别再等 WS 那一下推送
    if (state === "done" || state === "error" || state === "cancelled") {
      settle(task, { state, error: job.error, message: job.message });
      return;
    }
    const jobId = String(job?.job_id ?? "");
    if (!jobId) {
      settle(task, { state: "error", error: "ComfyUI 收了任务却没给任务号，这条没跑起来。" });
      return;
    }
    // 之后的进度由 lib/ws.ts 推给 cloneJob，那份订阅负责收尾（见下面 onCloneJobUpdate）
    trackedJobId = jobId;
  } catch (e) {
    // ComfyUI 没开、端口被占、工作流跑炸了……话由后端说，这里只补一句是哪条素材
    settle(task, { state: "error", error: cloneError(e) });
  }
}

/** 收尾：点名回执 → 让位给下一条。坏的不堵队，跳过去继续。 */
function settle(task: UpscaleTask, outcome: { state: CloneState; error?: string; message?: string }): void {
  upscaleRunning.set(null);
  const batch = task.total > 1 ? `（第 ${task.index}/${task.total} 条）` : "";
  if (outcome.state === "done") {
    pushToast(`放大完成${batch} · ${task.filename}`, { kind: "success" });
    // 产物落在监听目录里，刷一次流就能看见，不用用户自己去翻文件夹
    void refreshFeed({ keepScroll: true }).catch(() => undefined);
  } else if (outcome.state === "cancelled") {
    pushToast(`放大已取消 · ${task.filename}`);
  } else {
    pushToast(`放大失败${batch} · ${task.filename}：${outcome.error || outcome.message || "ComfyUI 没给出原因"}`, {
      kind: "error",
      ttl: 8000,
    });
  }
  pump();
  releaseVramIfBatchDone();
}

/**
 * 只认我们提交的那一条任务：弹窗里同时可能有别的生成在跑，
 * 别把别人的完成当成自己排队那批的完成。
 */
cloneJob.subscribe((job) => {
  const task = get(upscaleRunning);
  if (!task) return;
  if (!trackedJobId || job.job_id !== trackedJobId) return;
  const state = job.state;
  if (state !== "done" && state !== "error" && state !== "cancelled") return;
  trackedJobId = "";
  settle(task, { state, error: job.error, message: job.message });
});

// ---------- 菜单 ----------

/** 一级菜单「图片放大 / 视频放大」及其两个子项；混选时每一族各一级，各管自己那族。 */
export interface UpscaleGroup {
  kind: MediaKind;
  label: string;
  targets: UpscaleSource[];
  children: UpscaleAction[];
}

export function upscaleGroups(items: readonly UpscaleSource[]): UpscaleGroup[] {
  const groups: UpscaleGroup[] = [];
  for (const kind of ["image", "video"] as MediaKind[]) {
    const targets = items.filter((one) => asMediaKind(one.kind) === kind && upscaleActions(one.kind).length > 0);
    if (!targets.length) continue;
    groups.push({ kind, label: upscaleMenuLabel(kind), targets, children: upscaleActions(kind) });
  }
  return groups;
}

