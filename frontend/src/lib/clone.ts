/**
 * 再次创作的数据层：工作流模板、槽位、生成任务状态。
 *
 * 为什么单独一个文件：这套东西的契约全在后端（clone_templates / clone_jobs），
 * 前端只负责「把槽位画出来 + 把用户填的原样交回去」。塞进 stores.ts 会把两个不相干
 * 的领域搅在一起，纯函数也不好单测。
 *
 * lib/api 用整模块引入：部分测试用 vi.mock 换掉 lib/api 且只声明自己用到的导出，
 * 具名 import 一个 mock 里不存在的导出会直接炸在 import 阶段（而不是调用阶段）。
 */
import { writable } from "svelte/store";
import * as api from "./api";
import type { ImageDetail, ImageSummary } from "./types";

export type CloneSlotKind = "prompt" | "image" | "audio" | "video" | "select" | "number";
/** 参考素材的三族：图片和音频和视频各排各的号，弹窗一行一族。 */
export type RefKind = "image" | "audio" | "video";
/**
 * 这份工作流出的是图、片子还是一段声音。它决定弹窗默认给哪一族卡片、
 * 工作流菜单里的徒标，以及 @ 引用插什么标签（只有 H3 那类视频工作流认尖括号）。
 */
export type MediaKind = "image" | "video" | "audio";
export const REF_KINDS: RefKind[] = ["image", "audio", "video"];
export const REF_KIND_NAMES: Record<RefKind, string> = { image: "图片", audio: "音频", video: "视频" };
/** 三族的量词：量词跟着族走，在一堆「张」里挑一段音频，读着就别扭。 */
export const REF_KIND_COUNTERS: Record<RefKind, string> = { image: "张", audio: "段", video: "条" };

export interface CloneSlot {
  kind: CloneSlotKind;
  node: string;
  input: string;
  label: string;
  /**
   * image 专用：ComfyUI 的 autogrow 输入组。工作流里往往只连了一台 LoadImage，
   * 但下游那个节点还能继续收图（例如 TextEncodeQwenImage 的 images.image_2…image_16）。
   * names 是还能续的槽名，弹窗按它自动补出「+ 参考」格，生成时后端克隆 LoadImage 接上去。
   */
  grow?: { node: string; group: string; names: string[]; type?: string } | null;
  /**
   * image 专用：这一格那台加载器的 MASK 输出被下游接走了，弹窗里就能给它画遮罩。
   * 后端按连线检测（clone_templates._mask_consumers），值只有 "alpha" 一种；
   * 没把遮罩接出去的工作流不会带这个键，前端也就不许摆画笔。
   */
  mask?: string;
  /** prompt 专用：留空是这份工作流的一个模式（局部重绘那条＝留空走移除），生成不再拦空提示词 */
  allow_empty?: boolean;
  /** prompt 专用：留空时界面要说的那句话，由工作流自己写在前头，前端不替它编 */
  empty_hint?: string;
  /** number 专用：一颗旋钮要同时写进这几个「节点.输入」（同一个参数铺在两台节点上时用它，前端只管提交一次） */
  sync_to?: [string, string][];
  /** select 专用：导入时从 ComfyUI 缓存下来的可选项，ComfyUI 没开也能画下拉 */
  options?: string[];
  /** select 专用：仅改界面显示名，保存与提交仍使用 options 里的原值 */
  option_labels?: Record<string, string>;
  /** select 专用：作者点名的画法是拨动开关（"toggle"），和设置里「监听」那颗同一个控件 */
  ui?: string;
  value?: string | number | null;
  min?: number | null;
  max?: number | null;
  step?: number | null;
  /** number 专用：秒/MP 这类后缀，后端给准，前端不猜 */
  unit?: string | null;
  /** number 专用：后端算好的档位（时长的 5/8/10/12/15），没有就退回通用表 */
  presets?: number[];  /** number 专用：百万像素那台节点上的对齐步长（ResolutionSelector 的 multiple），出图尺寸要照它取整 */
  multiple?: number | null;
  /** 后端给的这句参数说明（云端的「Fast 便宜快」这类），面板上原样显示 */
  hint?: string;
  /**
   * 这颗控件只在同节点那颗下拉框选到某个值时才出现。
   * 「自定义宽高」就是靠它把宽高两个框换掉百万像素：那两个框只在选到它时才是活的，
   * 而百万像素在这条分支里被节点整个忽略——留着它，用户改的是一个不会生效的数。
   */
  show_when?: { input: string; equals?: string; not_equals?: string } | null;
  /**
   * select 专用（Lora 管理器）：这一档管的是清单里点名的那几颗 lora。
   * 选到 lora_on 那一档就把它们全开，其余选项一律全关——「武戏／文戏」就是这么实现的：
   * 关掉之后那台节点等于直通，什么 lora 都不进模型。
   * option_writes 是换档顺带要写的别的参数（武戏多两步采样），由后端落进工作流。
   */
  lora_group?: string[];
  lora_on?: string;
  option_writes?: Record<string, { node: string; input: string; value: string | number }[]>;
  /** number 专用（Lora 管理器）：这一颗拧的是清单里点名的那一颗 lora 的强度 */
  lora?: string;
  /** number 专用：作者点名这一颗要画成滑块（1–6 档那种连续量），区间仍由 min/max 说话 */
  slider?: boolean;
}

/** 云端模型那张声明卡要说的话：模型叫什么、能干什么、哪几条还没实测。 */
export interface CloudInfo {
  model_label?: string;
  blurb?: string;
  provider_label?: string;
  /** false = 这个模型不认 @ 标签（TTS 念提示词，插 <Audio 1> 会被读出来） */
  mentions?: boolean;
  /** 各族最多挂几份：Seedance 是图 9 / 视频 3 / 音频 3 */
  ref_limits?: Record<string, number>;
  /** false = 端点或字段还没实测过，界面上要挂「待实测」 */
  verified?: boolean;
  notes?: string[];
}

export interface CloneTemplate {
  id: number;
  name: string;
  slots: CloneSlot[];
  default_prompt: string;
  is_active: boolean;
  /** 安装包自带的官方工作流：删得掉，但删了不会下次启动又长回来 */
  is_builtin?: boolean;
  /** 安装包带来的哪一条（用户自己导入的没有）。放大专用的那四条靠它认，别靠名字——名字能改。 */
  bundled_key?: string;
  created_at: string;
  updated_at: string;
  node_count: number;
  prompt_count: number;
  /** 这份工作流支持的生成档位；前端只用它判断「一张参考素材都不放」 */
  modes?: CloneMode[];
  reference_count: number;
  control_count: number;
  /** 出片还是出图。老模板没带就当 image，行为和图片再次创作一字不差。 */
  media_kind?: MediaKind;
  /** 后端算好的参考格清单（族、编号、H3 标签）。有就照它画，别再在前端算一遍。 */
  reference_cells?: RefCellWire[];
  /** 工作流里已连线的参考视频音轨数：算 <Audio j> 序号要先扣掉它们 */
  soundtracks?: number;
  /** 这一条跑在本机 ComfyUI 还是云端收费模型 API。老数据没带 = comfyui。 */
  engine?: "comfyui" | "cloud";
  /** 后端算好的「这条要点付费 API」：画花钱的标记、置灰、说明全看它，别在前端再猜一遍 */
  is_cloud?: boolean;
  provider?: string;
  /** 云端那条用的是哪个模型（image / video / audio 三个 spec 键之一） */
  model?: string;
  /** 云端模型的声明：模型名、说明、未实测项。本机条目没有。 */
  cloud?: CloudInfo | null;
  image_reference_count?: number;
  audio_reference_count?: number;
  video_reference_count?: number;
}

/**
 * 这条配方是云端收费模型还是本机 ComfyUI。
 *
 * 只认 is_cloud 会漏（老后端没这个字段），只认 engine 也会漏（inspect 出来的临时模板两个都没）：
 * 两个都看，缺省一律当本机——把没标记的东西当成本机，最坏是少画一个花钱标记；
 * 反过来会把本机工作流说成要扣费，那是会把人吓跑的。
 */
export function isCloudTemplate(template: CloneTemplate | null | undefined): boolean {
  if (!template) return false;
  if (typeof template.is_cloud === "boolean") return template.is_cloud;
  return template.engine === "cloud";
}

export function isVideoTemplate(template: CloneTemplate | null | undefined): boolean {
  return (template?.media_kind ?? "image") === "video";
}

export function isAudioTemplate(template: CloneTemplate | null | undefined): boolean {
  return (template?.media_kind ?? "image") === "audio";
}

/** 工作流属哪一族；库里没带 media_kind 的老模板一律当图片（行为与历史一致）。 */
export function templateMediaKind(template: CloneTemplate | null | undefined): MediaKind {
  const kind = template?.media_kind ?? "image";
  return kind === "video" || kind === "audio" ? kind : "image";
}

/**
 * 音频弹窗顶上那排「模式」按钮吃的是哪几条工作流：出声音的那一族全列出来。
 * 参考音色 / 音色描述 / 指定音色是三份不同模型的工作流，不是一个能中途改的开关
 * （中途换要重载模型），所以按钮换的就是模板本身，不假装成一个参数。
 */
export function audioModeTemplates(
  templates: readonly CloneTemplate[] | null | undefined,
): CloneTemplate[] {
  return (templates ?? []).filter((item) => templateMediaKind(item) === "audio");
}

/**
 * 音频族在「本地工作流」清单里折叠成一条时用的族名——三种出声方式共用一个入口。
 *
 * 2026-11-16 苏醒：三族并列时统一带上「生成」（闪寻图片生成 / 闪寻视频生成 / 闪寻音频生成）。
 * 只写「闪寻音频」读着像左边那排的类型筛选，不像一条能按「生成」跑起来的工作流。
 */
export const AUDIO_MODE_GROUP_LABEL = "\u95ea\u5bfb\u97f3\u9891\u751f\u6210";

/**
 * 「本地工作流」那一列的行。图片、视频各列各的；音频族超过一条时**收成一条**（闪寻音频生成）。
 *
 * 出声音的那几条不是几份可换的配方，是同一件事的三种模式，而模式已经有弹窗顶上那排按钮了——
 * 清单里再列三条，用户就要在两个地方选同一件事，还得先想明白「音色描述」和「指定音色」谁在工作流列表里。
 * 只有一条音频工作流时照旧按名字列（那时候顶上根本没有模式按钮，藏名字就等于让人认错工作流）。
 *
 * targetId = 点这一条要落到的那条工作流：先看这条族里库里标的「当前」，其次现在弹窗正在用的，最后第一条。
 */
export interface WorkflowMenuRow {
  /** 渲染用的稳定 key */
  key: string;
  kind: MediaKind;
  label: string;
  /** 族内所有工作流的 id；当前弹窗用的那条落在里面时这一条要标「当前」 */
  memberIds: number[];
  targetId: number;
  collapsed: boolean;
}

/**
 * 清单里那一行叫什么。**只有一个来源**：底部那颗胶囊、弹窗标题、级联右列都走这里。
 *
 * 云端那几条报的是模型名（即梦 Seedream v5 lite / Seedance 2.0…），不是「图片API」这种通道名：
 * API 那一屏现在按服务商展开成一份模型清单，一行写「图片API」等于把唯一有用的信息省掉。
 * 后端没给 model_label（老后端、或这条是从设置页恢复回来的裸条目）就退回库里的名字，
 * 绝不自己编一个。
 */
export function menuRowLabel(item: CloneTemplate): string {
  const model = String(item.cloud?.model_label ?? "").trim();
  return isCloudTemplate(item) && model ? model : templateDisplayName(item.name);
}

export function workflowMenuRows(
  templates: readonly CloneTemplate[] | null | undefined,
  currentId?: number | null,
): WorkflowMenuRow[] {
  const list = (templates ?? []).filter((item) => item.id != null);
  // 折叠只针对本机那三条「闪寻音频生成」：它们同一件事的三种模式，模式按钮已经在弹窗顶上。
  // 云端那条「音频API」不是模式，是另一条会扣费的通道——一起折进去就等于把它藏了，
  // 用户在这份清单里根本看不见云端（2026-11-03 定的云端接入不能这样静默失效）。
  const audio = list.filter((item) => templateMediaKind(item) === "audio" && !isCloudTemplate(item));
  const collapse = audio.length > 1;
  const target =
    audio.find((item) => item.is_active) ??
    audio.find((item) => item.id === currentId) ??
    audio[0];
  const rows: WorkflowMenuRow[] = [];
  let emittedAudio = false;
  for (const item of list) {
    const kind = templateMediaKind(item);
    if (kind !== "audio" || isCloudTemplate(item)) {
      rows.push({
        key: String(item.id),
        kind,
        label: menuRowLabel(item),
        memberIds: [item.id as number],
        targetId: item.id as number,
        collapsed: false,
      });
      continue;
    }
    if (!collapse) {
      rows.push({
        key: String(item.id),
        kind,
        label: menuRowLabel(item),
        memberIds: [item.id as number],
        targetId: item.id as number,
        collapsed: false,
      });
      continue;
    }
    if (emittedAudio) continue;
    emittedAudio = true;
    rows.push({
      key: "audio-group",
      kind: "audio",
      label: AUDIO_MODE_GROUP_LABEL,
      memberIds: audio.map((item) => item.id as number),
      targetId: (target?.id ?? audio[0]?.id) as number,
      collapsed: true,
    });
  }
  return rows;
}

/** 「创作类型」那颗摆的三族，顺序固定：出图 → 出片 → 出声音。 */
export const CREATION_KIND_ORDER: MediaKind[] = ["image", "video", "audio"];

/**
 * 类型菜单里每行叫什么。叫「图片生成」而不是「图片工作流」：这一族既可能是本机配方，
 * 也可能是云端模型，把工作流三个字写进类型名，选了它就好像排除了云端那条路。
 */
export const CREATION_KIND_WORDS: Record<MediaKind, string> = {
  image: "图片生成",
  video: "视频生成",
  audio: "音频生成",
};

/**
 * 先按创作类型切一刀：这一族之外的一行都不摆（2026-11-04 苏醒）。
 *
 * 之前一份清单里图片、视频、音频（折成一条）混着摆，云端那一屏又把一家的图片/视频/音频
 * 模型混在右列——眼睛得先替人做一遍分类。类型定了，两屏都只剩这一族。
 */
export function rowsForKind(
  rows: readonly WorkflowMenuRow[],
  kind: MediaKind,
): WorkflowMenuRow[] {
  return rows.filter((row) => row.kind === kind);
}

/** 一族铺了几条路。本机与云端分开数：云端那是要扣 RH币的，不混进「有几份配方」。 */
export interface KindTally {
  local: number;
  cloud: number;
}

/**
 * 三族各铺了几条路，给类型菜单那行末尾报数用。
 * 折叠那行（闪寻音频生成）背后是几条就算几条——菜单里那句说的是「这一族有几份可挑」，
 * 不是「清单里有几行」。
 */
export function tallyByKind(
  rows: readonly WorkflowMenuRow[],
  templates: readonly CloneTemplate[] | null | undefined,
): Record<MediaKind, KindTally> {
  const list = templates ?? [];
  const out: Record<MediaKind, KindTally> = {
    image: { local: 0, cloud: 0 },
    video: { local: 0, cloud: 0 },
    audio: { local: 0, cloud: 0 },
  };
  for (const row of rows) {
    // 折叠那行背后是几条就算几条；它只可能是本机那三条（云端那条不参与折叠）。
    const each = row.collapsed ? row.memberIds.length : 1;
    const cloud = row.memberIds.some((id) => isCloudTemplate(list.find((one) => one.id === id)));
    out[row.kind][cloud ? "cloud" : "local"] += each;
  }
  return out;
}

/**
 * 切到某一族时落到哪一行。顺序照「默认用哪份工作流」那套口径走：
 * 这一族里正在用的那条（同族内部换不该跳走）→ 库里标「当前」的 → 本机的
 * （云端要扣 RH币，不做没人认领的默认）→ 第一条。
 *
 * 这一族一行都没有就返回 null：宁可让人看见「这一族还没铺路」，也不把人切进一份空清单。
 */
export function rowForKindSwitch(
  rows: readonly WorkflowMenuRow[],
  kind: MediaKind,
  templates: readonly CloneTemplate[] | null | undefined,
  currentId?: number | null,
): WorkflowMenuRow | null {
  const mine = rowsForKind(rows, kind);
  if (mine.length === 0) return null;
  const list = templates ?? [];
  const isCloudRow = (row: WorkflowMenuRow) =>
    row.memberIds.some((id) => isCloudTemplate(list.find((one) => one.id === id)));
  if (currentId != null) {
    const cur = mine.find((row) => row.memberIds.includes(currentId));
    if (cur) return cur;
  }
  const active = mine.find((row) =>
    row.memberIds.some((id) => list.find((one) => one.id === id)?.is_active),
  );
  if (active) return active;
  return mine.find((row) => !isCloudRow(row)) ?? mine[0];
}

/** 级联菜单左列的一家服务商：一行 = 一家，右列摆它报的那些模型。 */
export interface CloudMenuGroup {
  /** 分组用的稳定 key。后端没标 provider 时兜底成 "cloud"，不让一行掉进 undefined 组里。 */
  key: string;
  label: string;
  /** 名字下面第一行：这一家能干什么（出图/出片/出声音）。 */
  caps: string;
  /** 名字下面第二行：怎么扣费。分两行是因为左列只有 172px，拼一句会被截成「按 R…」。 */
  cost: string;
  /** 完整一句，只进悬浮提示。 */
  blurb: string;
  rows: WorkflowMenuRow[];
}

/** 后端连 provider_label 都没给时说什么。不编品牌名。 */
export const CLOUD_PROVIDER_LABEL_FALLBACK = "云端";

/** 云端那一屏的扣费说法。这一屏只有 RH币这一条路，别家接进来时要跟着分组走。 */
export const CLOUD_COST_WORD = "按 RH币扣费";

/**
 * API 那一屏的左列：能生成什么由后端报的条目决定，前端一家都不猜。
 *
 * 为什么按服务商分组而不是再按图片/视频/音频切一刀：这一屏本来就只有「花钱的模型」一类东西，
 * 按能力切完每列只剩一行，等于多点一次看同样的东西。哪家能生成什么、哪天多接一家，
 * 都只跟着条目长，界面上不会出现点不动的假服务商。
 */
export function cloudMenuGroups(
  rows: readonly WorkflowMenuRow[],
  templates: readonly CloneTemplate[] | null | undefined,
): CloudMenuGroup[] {
  const list = templates ?? [];
  const groups: CloudMenuGroup[] = [];
  for (const row of rows) {
    const item = list.find((one) => one.id === row.targetId);
    if (!isCloudTemplate(item)) continue;
    const key = String(item?.provider ?? "").trim() || "cloud";
    let group = groups.find((one) => one.key === key);
    if (!group) {
      group = {
        key,
        label: String(item?.cloud?.provider_label ?? "").trim() || CLOUD_PROVIDER_LABEL_FALLBACK,
        caps: "",
        cost: CLOUD_COST_WORD,
        blurb: "",
        rows: [],
      };
      groups.push(group);
    }
    group.rows.push(row);
  }
  for (const group of groups) {
    const words = group.rows.map((row) => WF_OUTPUT_WORDS[row.kind] ?? row.kind);
    group.caps = words.join("/");
    group.blurb = group.caps ? `${group.caps} · ${group.cost}` : group.cost;
  }
  return groups;
}

/**
 * 弹窗标题与底部那颗胶囊上的名字：当前工作流在「本地工作流」清单里叫什么，这两处就叫什么。
 *
 * 清单里三条音频折成一条「闪寻音频生成」，底下那颗也必须叫同一个名——同一个弹窗里两种叫法，
 * 用户会以为清单那一行和底部这颗管的是两件事（2026-10-30 苏醒点名：三种模式底下都要同步）。
 * 具体是哪一种出声方式由弹窗顶上那排按钮的高亮说，全名留在悬浮提示与设置页。
 */
export function workflowDisplayName(
  templates: readonly CloneTemplate[] | null | undefined,
  current: CloneTemplate | null | undefined,
): string {
  const id = current?.id ?? null;
  const row = id == null
    ? undefined
    : workflowMenuRows(templates, id).find((item) => item.memberIds.includes(id));
  return row?.label ?? templateDisplayName(current?.name);
}

/** 按钮上的字：品牌前缀在这排按钮里是三份重复信息，去掉；去掉就空了则用全名。 */
export function audioModeLabel(name: string): string {
  const full = templateDisplayName(name);
  return full.replace(/^闪寻/, "").trim() || full;
}

/**
 * 给用户看的工作流名字。
 *
 * 从本地导入的那份文件名尾巴上挂着 .json——那是文件名去不掉的后缀，不是名字的一部分，
 * 显示出来只会让底部那颗 pill 白白变长、切换列表里两条看着一模一样。库里已有的名字
 * 也走这里，用户不必为了去掉后缀重导一遍。
 */
/** 工作流徒标与弹窗菜单里称呼一族；三族并列时不能只有「图片/视频」两个词。 */
export const WF_KIND_WORDS: Record<MediaKind, string> = { image: "图片", video: "视频", audio: "音频" };
export const WF_OUTPUT_WORDS: Record<MediaKind, string> = { image: "出图", video: "出片", audio: "出声音" };

/** 后端回的产出族别只认这三个值，其实不是就当未知（空串）。 */
function asOutputKind(value: unknown): MediaKind | "" {
  return value === "image" || value === "video" || value === "audio" ? value : "";
}

export function templateDisplayName(name: string | null | undefined): string {
  const base = (name ?? "").trim();
  return base.replace(/\.json$/i, "").trim() || base;
}

export interface CloneNodeOverview {
  node: string;
  class_type: string;
  title: string;
  inputs: { input: string; kind: string; literal: boolean }[];
}

export interface CloneInspect {
  slots: CloneSlot[];
  modes?: CloneMode[];
  candidates: CloneSlot[];
  nodes: CloneNodeOverview[];
  default_prompt: string;
  warnings: string[];
  suggested_name: string;
  media_kind?: MediaKind;
  reference_cells?: RefCellWire[];
  soundtracks?: number;
}

/** 把 inspect 的结果当成模板用：设置页在「还没落库」的阶段就要按族画格子。 */
export function inspectAsTemplate(inspect: CloneInspect, id = 0): CloneTemplate {
  return {
    id, name: "", slots: inspect.slots ?? [], default_prompt: inspect.default_prompt ?? "",
    is_active: false, created_at: "", updated_at: "", node_count: (inspect.nodes ?? []).length,
    prompt_count: (inspect.slots ?? []).filter((s) => s.kind === "prompt").length,
    modes: inspect.modes, reference_count: 0, control_count: 0,
    media_kind: inspect.media_kind ?? "image",
    reference_cells: inspect.reference_cells, soundtracks: inspect.soundtracks,
  };
}

export type CloneMode = "text" | "single" | "multi";

export const CLONE_MODES: CloneMode[] = ["text", "single", "multi"];
export const CLONE_MODE_LABELS: Record<CloneMode, string> = {
  text: "文生图",
  single: "单图编辑",
  multi: "多图编辑",
};

export type CloneState = "uploading" | "queued" | "running" | "downloading" | "done" | "error" | "cancelled";

export interface CloneJob {
  active: boolean;
  job_id: string;
  state: CloneState | "";
  running: boolean;
  message: string;
  error: string;
  image_ids: number[];
  /** 产出清单：图片也好视频也好，缩略图一律由后端给准地址 */
  outputs: CloneOutput[];
  media_kind: MediaKind | "";
  template_id: number | null;
  source_image_id: number | null;
  elapsed: number;
  /** 这一条跑在哪一侧。老后端没带 = comfyui。 */
  engine?: "comfyui" | "cloud";
  provider?: string;
  model?: string;
  /** 点生成之前官方给的回价（RH币）。拿不到就是 null，宁可不说也不编。 */
  estimated_cost?: number | null;
  /** 跑完之后按余额差值算出来的实付。没实测出来是 null，不是 0。 */
  cost_coins?: number | null;
  /** 云端任务号：贴给服务商客服对账用的，本机是空串。 */
  task_id?: string;
  /** 这条任务在本库里的行 id。「取回结果」那颗按钮要拿它去调接口，和上面那个不是一回事。 */
  task_row_id?: number | null;
  /** 云端那边可能还在跑 / 产物还能取回来：错误态据此决定给不给「取回结果」。 */
  recoverable?: boolean;
}

export interface CloneOutput {
  id: number;
  kind: MediaKind | string;
  filename: string;
  thumbnail_url: string;
  /**
   * 这一份落盘之后的真实宽高（后端从库里回读，不是提交时挑的目标值）。
   * 老后端不发、或库里认不出就是 null——宁可这行不排，也不报 0×0。
   */
  width?: number | null;
  height?: number | null;
  /**
   * 这一份的真实时长（秒），同样是从库里回读，不是提交时挑的档位。
   * 图片没有、老后端不发、探到 0 都是 null——那一行只报尺寸，不写 0:00
   * （2026-11-17 苏醒：「视频增加一个时长信息」）。
   */
  duration_seconds?: number | null;
}

export const EMPTY_CLONE_JOB: CloneJob = {
  active: false, job_id: "", state: "", running: false, message: "", error: "",
  image_ids: [], outputs: [], media_kind: "", template_id: null, source_image_id: null, elapsed: 0,
  engine: "comfyui", provider: "", model: "", estimated_cost: null, cost_coins: null,
  task_id: "", task_row_id: null, recoverable: false,
};

/** RH币金额：只收真数字，空串 / null / "abc" 一律当「不知道」（null），不当 0。 */
function asCoins(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** 行 id：认不出的值一律当「没有这条任务」，不能拿 0 或 NaN 去调接口。 */
function asRowId(value: unknown): number | null {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/** 宽或高：只认正整数，其余（null / 0 / "abc"）都是「不知道」，不是「0 像素」。 */
function asDim(value: unknown): number | null {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/** 时长（秒）：只认正数，其余（null / 0 / "abc"）当「不知道」。探到 0 秒只可能是坏探测。 */
function asSeconds(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

const CLONE_STATES: CloneState[] = ["uploading", "queued", "running", "downloading", "done", "error", "cancelled"];
const RUNNING_STATES: CloneState[] = ["uploading", "queued", "running", "downloading"];

/** 任务状态只活在内存 + WS：出图本身就是历史，不需要再造一张生成记录表。 */
export const cloneJob = writable<CloneJob>(EMPTY_CLONE_JOB);

/**
 * 再次创作那一层开着时置真。它现在和「放大」一样只盖中间那一列（缩略图区域），
 * 侧栏与右侧详情栏没被盖住、也没被 inert，所以键盘归谁必须由状态说话：
 * 网格的 Delete / Esc / 空格在这一层开着时全部让位，全局内容快捷键也认这条。
 */
export const cloneOpen = writable<boolean>(false);

/**
 * 画布原型（?cm_canvas=1）的批次历史：每跑完一批封存一条，最新那条排最前面，旧的在画布上变淡。
 *
 * 为什么挂在 lib/clone.ts 而不是画布组件里：封存点必须在 applyCloneProgress 上。WS 推的进度、
 * 重开弹窗时 jobs/current 的接手、云端「取回来」补的那批，三条链路全走这一个函数；封存写在
 * 组件里就得各补一遍入批逻辑（「两条链路两个形状」这个老毛病这个项目栽过一次）。
 *
 * 只活过弹窗开关，不活过应用重启：画布是这一轮迭代的工作台，不是文档实体，所以不落盘、不带位置。
 */
export interface CloneBatch {
  /** 一条 job 一批。重开弹窗会照同一个 job_id 再读回一次 done，靠它去重。 */
  key: string;
  jobId: string;
  outputs: CloneOutput[];
  /** 提交时挑的画面比例；认不出来为 null，画布按 1:1 排卡。 */
  aspect: { w: number; h: number } | null;
}

/** 画布上最多留几批：再多就不是「回看上一轮」而是翻相册了，fit 出来每张都小得没法看。 */
export const CLONE_BATCH_LIMIT = 5;

export const cloneBatches = writable<CloneBatch[]>([]);

/** 产出清单：后端给了 outputs 就照它走；老后端只给 image_ids 时按图片补一份缩略地址。 */
export function cloneOutputsOf(job: CloneJob | null | undefined): CloneOutput[] {
  if (!job) return [];
  if (job.outputs.length) return job.outputs;
  return job.image_ids.map((id) => ({
    id, kind: "image", filename: "", thumbnail_url: `/api/images/${id}/file?max=256`,
  }));
}

/**
 * 本次运行生成过的批次（右侧栏「队列」那一页读它）。
 *
 * 为什么不复用上面那个 cloneBatches：那是画布的历史，收了弹窗或换了卡就整叠清掉
 * （CloneModal 的 effect 里 clearCloneBatches），对画布是对的——旧批留在新卡的画布上
 * 只会误导；但右侧栏要回答的是「我刚才跑的那批到哪去了」，弹窗一关就清空等于没答。
 * 两者封存点同一个（applyCloneProgress），只是寿命不同。
 *
 * 只到「本次运行」为止是刻意的：本地产出后端不落库（图就在 output 目录里，图库自己会扫到），
 * 这里要是写成「历史」就会让人以为重启后还在。
 */
export interface CloneHistoryEntry {
  key: string;
  jobId: string;
  outputs: CloneOutput[];
  mediaKind: string;
  engine: string;
  provider: string;
  costCoins: number | null;
  /** 前端收到「跑完」那一刻的时间戳，只用来排序与显示「几分前」。 */
  at: number;
  /**
   * 这一批跑了多久（秒），拿不到是 null。
   *
   * 「几分前」答的是什么时候跑完的，回答不了「这批比上一批快不快」——那是 2026-11-17 苏醒
   * 在队列那一页圈出来要的：右栏每批右侧要写耗时，单位秒。
   */
  elapsedSec: number | null;
}

/** 右侧栏那一页放得下的量；再多就成了翻相册，不是「刚跑完的那几批」。 */
export const CLONE_HISTORY_LIMIT = 8;

export const cloneHistory = writable<CloneHistoryEntry[]>([]);

export function clearCloneHistory(): void {
  cloneHistory.set([]);
}

/**
 * 队列历史里「这一张已经不在了」的那些产出。
 *
 * 为什么不能拿「缩略图 404」直接当「删了」：音频波形、视频海报都可能是「还没生成」，
 * 后端刚重启那一下也会读不到——照 404 收格子，会把还在的东西从界面上抹掉。
 * 所以沿用 Feed 那把尺子（Feed 的 checkMissing 走的就是它）：问一次 /presence，
 * 它既查库里那行、也 stat 磁盘上的文件（文件真没了还顺手把索引清掉）。
 * 它说不在了才登记；问不动（后端没答）就不登记——宁可留着那颗，不猜「删了」。
 *
 * 状态放模块级而不是组件里：详情栏一换选中就把队列面板重建一次，状态跟着组件走的话，
 * 每次重建都要重新裂一次图再收掉，看着像界面在闪。
 */
export const cloneGoneOutputs = writable<Set<number>>(new Set());

/** 查证 + 登记：确认不在了才登记，返回这一张是不是真的没了。 */
export async function probeCloneOutputGone(id: number): Promise<boolean> {
  let exists = true;
  try {
    exists = (await api.imagesApi.presence(id)).exists;
  } catch {
    return false;
  }
  if (exists) return false;
  cloneGoneOutputs.update((set) => (set.has(id) ? set : new Set([...set, id])));
  return true;
}

function sealCloneHistory(job: CloneJob): void {
  const outputs = cloneOutputsOf(job);
  if (!outputs.length) return;
  const key = job.job_id || "out-" + String(outputs[0]?.id);
  cloneHistory.update((list) => {
    const at = list.findIndex((h) => h.key === key);
    const prev = at >= 0 ? list[at] : undefined;
    // 时长在封存这一刻从进度里取：后端 public_state 的 elapsed 是「现在几点减开始时间」，
    // 跑完之后每次再读都会变大，只有 done 那一条推过来的数才是真跑完用的秒数。
    // 记第一次（和上面 at 同一口径）：WS 会重复推 done，重复推不该把耗时改大。
    const seconds = Math.round(Number(job.elapsed) || 0);
    const entry: CloneHistoryEntry = {
      key,
      jobId: job.job_id,
      outputs,
      mediaKind: job.media_kind,
      engine: job.engine ?? "",
      provider: job.provider ?? "",
      costCoins: job.cost_coins ?? null,
      at: prev?.at ?? Date.now(),
      elapsedSec: prev?.elapsedSec ?? (seconds > 0 ? seconds : null),
    };
    if (at >= 0 && prev) {
      const copy = [...list];
      copy[at] = entry;
      return copy;
    }
    return [entry, ...list].slice(0, CLONE_HISTORY_LIMIT);
  });
}

/** 点生成时记下这一批要出的比例——产出清单里不带比例，封存那刻只能提前备着。 */
let armedAspect: { w: number; h: number } | null = null;

export function armCloneBatchAspect(option: string | null | undefined): void {
  armedAspect = ratioShape(String(option ?? "")).ratio;
}

/** 换卡、关弹窗：这一轮迭代结束了，画布上的批次跟着清掉。 */
export function clearCloneBatches(): void {
  armedAspect = null;
  cloneBatches.set([]);
}

function sealCloneBatch(job: CloneJob): void {
  const outputs = cloneOutputsOf(job);
  if (!outputs.length) return;
  // 一条 job 一批。同一条 job 反复推 done（WS 会补推、重开弹窗会接手、云端还会补取）
  // 只在原位更新那一条，不把它挪到最前面——挪一次就等于把一批旧结果冒充成刚出的。
  const key = job.job_id || `out-${outputs[0].id}`;
  cloneBatches.update((list) => {
    const at = list.findIndex((b) => b.key === key);
    if (at >= 0) {
      const copy = [...list];
      // 重开弹窗接手时没人在点生成，armedAspect 是空的——别把已经记下的比例擦掉。
      copy[at] = { key, jobId: job.job_id, outputs, aspect: armedAspect ?? list[at].aspect };
      return copy;
    }
    return [{ key, jobId: job.job_id, outputs, aspect: armedAspect }, ...list].slice(0, CLONE_BATCH_LIMIT);
  });
}


/**
 * WS 的 clone_progress 与 REST 的 jobs/current 都走这里；认不出的状态退回空壳。
 *
 * `seal:false` 只留给「弹窗打开时那一次接手读」。后端内存里那条 job 可能是上一轮的、
 * 甚至上一张卡的，界面本来就不认它（那条 derived 只认 running 的或自己提交过的），
 * 把它封进画布等于往人面前摆一屏本来不打算显示的东西——实拍采到过一次：
 * 关窗再重开，上一批自己复活成「旧批」，怎么解释都不对。
 */
export function applyCloneProgress(payload: unknown, opts: { seal?: boolean } = {}): CloneJob {
  if (!payload || typeof payload !== "object") return EMPTY_CLONE_JOB;
  const raw = payload as Record<string, unknown>;
  const state = String(raw.state ?? "") as CloneState;
  const known = CLONE_STATES.includes(state);
  const job: CloneJob = {
    active: Boolean(raw.active),
    job_id: String(raw.job_id ?? ""),
    state: known ? state : "",
    running: known ? RUNNING_STATES.includes(state) : Boolean(raw.running),
    message: String(raw.message ?? ""),
    error: String(raw.error ?? ""),
    // Number(null) 是 0，直接放过去会在弹窗里多出一个坏掉的缩略图，所以要正整数才算。
    image_ids: Array.isArray(raw.image_ids) ? raw.image_ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0) : [],
    outputs: Array.isArray(raw.outputs)
      ? (raw.outputs as Record<string, unknown>[])
        .map((item) => ({
          id: Number(item.id ?? 0),
          kind: String(item.kind ?? "image"),
          filename: String(item.filename ?? ""),
          thumbnail_url: String(item.thumbnail_url ?? ""),
          width: asDim(item.width),
          height: asDim(item.height),
          duration_seconds: asSeconds(item.duration_seconds),
        }))
        .filter((item) => Number.isInteger(item.id) && item.id > 0)
      : [],
    media_kind: asOutputKind(raw.media_kind),
    template_id: raw.template_id === null || raw.template_id === undefined ? null : Number(raw.template_id),
    source_image_id: raw.source_image_id === null || raw.source_image_id === undefined ? null : Number(raw.source_image_id),
    elapsed: Number(raw.elapsed ?? 0) || 0,
    // 云端那几样是新加的：老后端一条都不发，缺字段必须照本机口径填好而不是留 undefined，
    // 否则模板里 job.cost_coins.toFixed() 这种写法会把整个弹窗炸掉。
    engine: raw.engine === "cloud" ? "cloud" : "comfyui",
    provider: String(raw.provider ?? ""),
    model: String(raw.model ?? ""),
    estimated_cost: asCoins(raw.estimated_cost),
    cost_coins: asCoins(raw.cost_coins),
    task_id: String(raw.task_id ?? ""),
    task_row_id: asRowId(raw.task_row_id),
    recoverable: Boolean(raw.recoverable),
  };
  cloneJob.set(job);
  // 画布的批次：任何一条 job 走到 done 就封存一份，重复推的那几次由 key 去重兜住。
  if (job.state === "done" && opts.seal !== false) sealCloneBatch(job);
  // 右侧栏「队列」那份历史不受弹窗开关影响，所以单独封一份（见上面那段注释）。
  if (job.state === "done" && opts.seal !== false) sealCloneHistory(job);
  return job;
}

const STATE_LABELS: Record<CloneState, string> = {
  uploading: "上传参考素材…",
  queued: "提交到 ComfyUI…",
  running: "生成中…",
  downloading: "登记生成结果…",
  done: "已生成",
  error: "生成失败",
  cancelled: "已取消",
};

/**
 * 云端那一侧的话术。
 *
 * 复用本机那张表会说假话：云端那条从头到尾没碰过 ComfyUI，「提交到 ComfyUI…」
 * 挂在一条 Seedance 任务上是把用户往错的地方找。产物也不是本机那种「从输出目录认领」，
 * 是把云端给的链接下载下来再登记，所以那一句也得换。
 */
const CLOUD_STATE_LABELS: Partial<Record<CloneState, string>> = {
  queued: "提交到云端…",
  downloading: "取回产物并登记…",
  cancelled: "已停止等待",
};

/** 按这一条跑在哪一侧取话术；云端没写的那几条（running / done / error）沿用通用说法。 */
export function stateLabel(job: Pick<CloneJob, "state" | "engine">): string {
  const state = job.state as CloneState;
  return (job.engine === "cloud" ? CLOUD_STATE_LABELS[state] : undefined) ?? STATE_LABELS[state] ?? "";
}

/** 生成时长说人话：一条片子跑了三分十二秒，只显示「3分」或「192秒」都看不出快慢。 */
export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (!minutes) return `${total}秒`;
  return rest ? `${minutes}分${rest}秒` : `${minutes}分钟`;
}

/**
 * 「耗时：40 S」——队列那一页右侧那句：这一批从头到尾跑了多久。
 *
 * 单位一律秒，不跳成「3分12秒」（2026-11-17 苏醒点名用秒）：这一页比的是快慢，
 * 一句「3分12秒」还得在心算一次才知道和上一条差几秒；formatElapsed 那句是给等待中的人
 * 看的进度读数，两句话不共用一个口径。
 * 数字与单位之间空一格（2026-11-23 苏醒：「耗时的 35S 中间加空格显示」）：读数挤在一起时
 * 单位像是数字的一部分，扫一眼得先认一遍才知道是多久。
 * 拿不到时长（老封存记录、后端没给 elapsed）返回空串，那一格整个不排——写个「0 S」是假话。
 */
export function elapsedCostLabel(seconds: number | null | undefined): string {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total <= 0) return "";
  return `耗时：${Math.round(total)} S`;
}

export function cloneStatusLabel(job: CloneJob): string {
  if (!job.state) return "";
  const label = stateLabel(job);
  const count = job.outputs.length || job.image_ids.length;
  // 声音也说「条」：一段配音说「一张」比说「一条」更别扭。
  const counter = job.media_kind === "video" || job.media_kind === "audio" ? "条" : "张";
  if (job.state === "done" && count) {
    // 云端这一句必须带上实付：钱是这次生成唯一会走出去的东西，藏起来等于没说
    // 0 也要报：真没收钱的跑一次却什么花费都不写，和「没测出来」是两回事
    return `${label} ${count} ${counter}${job.cost_coins === null ? "" : ` · 花 ${coinsLabel(job.cost_coins)}`}`;
  }
  // 云端取消 ≠ 取消成功：钱已经花了，云端照跑，产物还能取回。这句必须说，
  // 否则用户以为按了取消就不用付钱，回头看见账单才发现不是。
  if (job.state === "cancelled" && job.engine === "cloud" && job.recoverable) {
    return "已停止等待，云端仍在跑：跑完后点「取回结果」把产物拿回来";
  }
  if (job.running) {
    // 「生成中 · 3分12秒」：视频要等十分钟级，不给个走动的秒数，用户只会以为卡死了。
    return `${job.message || label} · ${formatElapsed(job.elapsed)}`;
  }
  return job.message || label;
}

/** 这条进度属不属于当前弹窗：同一时刻后端只允许一个任务在跑。 */
export function jobForTemplate(job: CloneJob, templateId: number | null): CloneJob | null {
  if (!job.active || job.state === "") return null;
  if (templateId !== null && job.template_id !== null && job.template_id !== templateId) return null;
  return job;
}

// ---------- 槽位 ----------

/** 整组开关那颗（lora_group）的键尾，与后端 clone_templates.LORA_GROUP_SUFFIX 同值 */
export const LORA_GROUP_SUFFIX = "#@";

/** lora 名里最后那一段：MinimaxH3/H3_speed_slider_1.1 → H3_speed_slider_1.1 */
export function loraShortName(name: string): string {
  return String(name ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/**
 * 槽位的键，两边共用一套口径（后端 clone_templates.slot_key）。
 * 一台 Lora 管理器常挂两颗控件（整组开关 + 某一颗的强度），它们写的是同一个
 * node.input——只靠「节点.输入」两颗粒键会撞，撞了就是后提交的那颗悄悄盖掉前一颗，
 * 弹窗里两根都填过、工作流里只留一份。所以 lora 槽位的键带一段身份。
 */
export function slotKey(
  slot: Pick<CloneSlot, "node" | "input"> & Partial<Pick<CloneSlot, "lora" | "lora_group">>,
): string {
  const base = `${slot.node}.${slot.input}`;
  if (slot.lora) return `${base}#${loraShortName(slot.lora)}`;
  if (slot.lora_group?.length) return `${base}${LORA_GROUP_SUFFIX}`;
  return base;
}

/* 装饰记号：emoji、杂项符号与 Dingbats、变体选择符（摄影机、闪光灯、方框字母那一类）。
   这些码位不在随包的中文子集里，留在界面上是一串空块方框，比不写还乱。
   分隔符那一串里的短横、长横写成转义：源码里多一个生僻码位，字体子集闸就多一个要登记的。 */
const DECORATIVE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
const TRAILING_SEP = /(?:\s*[-:|,/\u2013\u2014\u00B7])+$/;

/**
 * 槽位的显示名：剥掉装饰记号，收掉多余空格和尾巴上那截分隔符。
 *
 * 只改显示，不动 slot.label。label 是后端的对账凭据——提示词那几处按
 * label == 「完整提示词」认主框，动一个字节那条工作流就在弹窗里填不进字。
 * 所以清洗只能在渲染出来的这一刻做，提交回去的还是工作流里那一份。
 */
export function cleanNodeTitle(text: string | null | undefined): string {
  return String(text ?? "")
    .replace(DECORATIVE, "")
    .replace(/\s+/g, " ")
    .replace(TRAILING_SEP, "")
    .trim();
}

/** 节点号排序：不是数字的排到最后，彼此之间保持原顺序。 */
function nodeOrder(node: string): number {
  const n = Number.parseInt(node, 10);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

/**
 * 一组槽位的显示名，数组与传进来的槽位一一对应。
 *
 * 为什么要编号：一条多图工作流里常常六台一模一样的 CLIPTextEncode，标题全是
 * 「CLIP Text Encode (Prompt)」——六行同样的字，谁也分不清勾掉的是哪一台。
 * 清洗之后撞名的按节点号排开：号最小的那台留本名，往后 ·2、·3。
 * 同一个节点每次拿到同一个名字，不因为这次少了几条就换号。
 */
export function chipLabels(slots: Pick<CloneSlot, "node" | "input" | "label">[]): string[] {
  const keys = slots.map((slot) => slotKey(slot));
  const names = slots.map((slot, i) => cleanNodeTitle(slot.label) || keys[i]);
  const rows = new Map<string, number[]>();
  names.forEach((name, i) => {
    const list = rows.get(name);
    if (list) list.push(i);
    else rows.set(name, [i]);
  });
  for (const [name, index] of rows) {
    if (index.length < 2) continue;
    index
      .sort((a, b) => nodeOrder(slots[a].node) - nodeOrder(slots[b].node) || keys[a].localeCompare(keys[b]))
      .slice(1)
      .forEach((i, n) => { names[i] = `${name}\u00B7${n + 2}`; });
  }
  return names;
}

export function promptSlots(template: CloneTemplate | null | undefined): CloneSlot[] {
  return (template?.slots ?? []).filter((s) => s.kind === "prompt");
}

/** 弹窗顶上那个大框的槽位标签，与后端 clone_templates.PRIMARY_PROMPT_LABEL 同一个词。 */
export const PRIMARY_PROMPT_LABEL = "完整提示词";

export interface PromptGroup {
  label: string;
  /** 这一框的话要写进哪些文字位（「节点.输入」）；同名的文字位共用一框。 */
  keys: string[];
  /** 工作流里此刻写着的那段字：弹窗拿它预填，用户不碰就原样交回去。 */
  value: string;
  /** true = 顶上那个大框（要生成什么）；其余是附框，例如音色克隆的「参考音频的文本」。 */
  primary: boolean;
}

/**
 * 按标签把工作流的文字位分成几个框。
 *
 * 为什么不能只有一个框：音色克隆那类节点要两段文字——要说的话 + 参考音频里的原话。
 * 合成一框就等于用户改台词的同时把原话冲掉，克隆出来的音色立刻不像了。
 * 主框认标签（后端保证一台节点只有一个主框），万一整条工作流没有主框标签就退回第一组，
 * 免得那条工作流在弹窗里填不进字。
 */
export function promptGroups(template: CloneTemplate | null | undefined): PromptGroup[] {
  const groups: PromptGroup[] = [];
  const byLabel = new Map<string, PromptGroup>();
  for (const slot of promptSlots(template)) {
    const label = (slot.label ?? "").trim() || PRIMARY_PROMPT_LABEL;
    let group = byLabel.get(label);
    if (!group) {
      group = {
        label,
        keys: [],
        value: typeof slot.value === "string" ? slot.value : "",
        primary: false,
      };
      byLabel.set(label, group);
      groups.push(group);
    }
    group.keys.push(slotKey(slot));
  }
  const primary = groups.find((g) => g.label === PRIMARY_PROMPT_LABEL) ?? groups[0];
  if (primary) primary.primary = true;
  return groups;
}

/** 主框对应的那组文字位；这条工作流没有文字位时 null。 */
export function primaryPromptGroup(template: CloneTemplate | null | undefined): PromptGroup | null {
  return promptGroups(template).find((g) => g.primary) ?? null;
}

/** 主框之外的附框（音色克隆的参考原话就在这儿）。 */
export function secondaryPromptGroups(template: CloneTemplate | null | undefined): PromptGroup[] {
  return promptGroups(template).filter((g) => !g.primary);
}

/**
 * 附框的初始值。预填的是工作流里那段原文本身，不是空框：空框等于让后端把原话
 * 回落成台词，用户没动那个框，音色却变了。
 */
export function defaultPromptGroupValues(template: CloneTemplate | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const group of secondaryPromptGroups(template)) {
    if (!group.value) continue;
    for (const key of group.keys) out[key] = group.value;
  }
  return out;
}

/**
 * 附框该摆哪句：工作流里此刻写着的那段打底，生成当时记下的那句盖在上面——
 * 重开「再次创作」要看到的是当初那句原话，不是别人后来改过的工作流默认值。
 * 只认这条工作流真有的附框键：换到别的工作流时不能把上一家的键带过去，
 * 后端认那些键不存在的请求会直接 400。
 */
export function promptGroupValues(
  template: CloneTemplate | null | undefined,
  recorded?: Record<string, string> | null,
): Record<string, string> {
  const out = defaultPromptGroupValues(template);
  if (!recorded) return out;
  for (const group of secondaryPromptGroups(template)) {
    for (const key of group.keys) {
      const value = recorded[key];
      if (typeof value === "string" && value.trim()) out[key] = value;
    }
  }
  return out;
}

/**
 * 把「角色资产」那段人物设定并进提示词框里现在这句话。
 *
 * 返回 null = 没什么可并的，调用方一个字都不该改：
 * - 资产本身是空的（文件读回来了但里面没字，或被后端拦掉了）；
 * - 那段话本来就在框里。连点两下不该把同一段设定接两遍——这份文案是整段复用的
 *   人物设定，接两遍模型不会更准，只会让框里长出两坨一模一样的长文。
 * 框里空着就直接放进去；已经有话就在后面空一行接上，不动前面那一句里的一个字。
 */
export function mergeCharacterAsset(current: string, asset: string): string | null {
  const block = String(asset ?? "").trim();
  if (!block) return null;
  const head = String(current ?? "");
  if (!head.trim()) return block;
  if (head.includes(block)) return null;
  return head.replace(/\s+$/, "") + "\n\n" + block;
}

/** 参考音频原话那一格的标签，与后端 clone_templates.SECONDARY_PROMPT_KEYS 的取值一致。 */
export const REFERENCE_TRANSCRIPT_LABEL = "\u53c2\u8003\u97f3\u9891\u7684\u6587\u672c";
/** 用文字描述音色那一格（VoiceDesign 的 instruct），同样与后端那张键名表同词。 */
export const VOICE_DESIGN_LABEL = "\u97f3\u8272\u63cf\u8ff0";
/** 「指定音色」那条工作流里可选的语气/风格那一格。 */
export const VOICE_STYLE_LABEL = "\u8bed\u6c14\u4e0e\u98ce\u683c";

/**
 * 附框下面那句解释。只认得出用途的那种才说得出人话——别的附框（工作流自己多出来的
 * 第二段文字）用途不明，硬编一句「照原话填」就是瞎指挥。
 */
export function promptGroupHint(label: string): string {
  if (label === REFERENCE_TRANSCRIPT_LABEL)
    return "\u8fd9\u4e00\u683c\u586b\u7684\u662f\u53c2\u8003\u97f3\u9891\u91cc\u8bf4\u7684\u90a3\u53e5\u539f\u8bdd\uff0c\u4e0d\u662f\u53f0\u8bcd\uff1b\u586b\u9519\u4e86\u97f3\u8272\u4f1a\u660e\u663e\u8dd1\u504f\u3002";
  if (label === VOICE_DESIGN_LABEL)
    return "\u8fd9\u4e00\u683c\u51b3\u5b9a\u58f0\u97f3\u957f\u4ec0\u4e48\u6837\uff08\u6027\u522b\u3001\u5e74\u9f84\u3001\u6c14\u8d28\u3001\u8bed\u6c14\uff09\uff0c\u4e0a\u9762\u90a3\u683c\u51b3\u5b9a\u5ff5\u4ec0\u4e48\uff1b\u522b\u628a\u53f0\u8bcd\u5199\u8fdb\u6765\u3002";
  if (label === VOICE_STYLE_LABEL)
    return "\u53ef\u4ee5\u7559\u7a7a\u3002\u60f3\u8c03\u8bed\u6c14\u3001\u60c5\u7eea\u6216\u8bed\u901f\u5c31\u5728\u8fd9\u91cc\u8bf4\u4e00\u53e5\uff0c\u4e0d\u5199\u5c31\u6309\u9ed8\u8ba4\u8bf4\u8bdd\u65b9\u5f0f\u3002";
  return "";
}

/**
 * 附框的占位语。「留空则跟随上面那段提示词」只对参考原话成立：
 * 音色描述留空＝没告诉模型想要什么声音，语气留空＝按默认说话方式，
 * 三种附框共用一句就是骗人。
 */
export function promptGroupPlaceholder(label: string): string {
  if (label === VOICE_DESIGN_LABEL)
    return "\u5fc5\u586b\uff1a\u60f3\u8981\u4ec0\u4e48\u6837\u7684\u58f0\u97f3\uff0c\u4f8b\u5982\u300c\u5e74\u8f7b\u5973\u6027\uff0c\u6e29\u67d4\uff0c\u8bed\u901f\u504f\u6162\u300d";
  if (label === VOICE_STYLE_LABEL)
    return "\u53ef\u7559\u7a7a\uff1a\u60f3\u8c03\u8bed\u6c14\u3001\u60c5\u7eea\u6216\u8bed\u901f\u5c31\u8bf4\u4e00\u53e5";
  return "\u7559\u7a7a\u5219\u8ddf\u968f\u4e0a\u9762\u90a3\u6bb5\u63d0\u793a\u8bcd";
}

/** 提示词框的提示语：出声音的工作流别问「要生成什么画面」。 */
export function promptPlaceholder(
  mediaKind: MediaKind | undefined = "image",
  refNoun = "参考图片",
  hasRefs = true,
): string {
  const ask = mediaKind === "audio" ? "要念什么" : "要生成什么画面";
  // 一个参考位都没有的工作流（音色描述、指定音色）里 @ 点了不会出东西，
  // 提示语就不许再写「打 @ 可以引用」。
  if (!hasRefs) return ask;
  return ask + "，打 @ 可以引用" + refNoun;
}

export function imageSlots(template: CloneTemplate | null | undefined): CloneSlot[] {
  return (template?.slots ?? []).filter((s) => s.kind === "image");
}

export function controlSlots(template: CloneTemplate | null | undefined): CloneSlot[] {
  return (template?.slots ?? []).filter((s) => s.kind === "select" || s.kind === "number");
}

/**
 * 后端点名「画进画板」的那六颗：四边 + 按什么单位记 + 凑哪个比例（ui="board"）。
 *
 * 它们不是参数弹层上的旋钮。往四边各补多少画面，要在画面上把边框拖出来才说得清楚，
 * 所以面板、底部胶囊、送进提示词优化那一行都不报它们，改由外补画板（lib/outpaint.ts）自己管。
 * 槽位本身照旧留在 template.slots 里跟着提交——提交要的正是那六颗；比例那颗还要留给排卡认
 * （pickedRatioOption 从 controlSlots 里找），所以这里只挡「显示」，不挡「存在」。
 */
export function isBoardSlot(slot: CloneSlot): boolean {
  return slot.ui === "board";
}

/**
 * 这颗控件现在该不该出现。没写 show_when 的（绝大多数）永远出现。
 *
 * 条件挂在「同一台节点的另一个下拉框」上，所以判定只吃弹窗里那份 controls。
 * 挂的那颗下拉不在槽位里时按「出现」处理：算不出条件就把控件藏掉，用户看到的是一颗
 * 凭空消失的旋钮，比多显示一颗更糟——而且那一档本来也没人替它把关。
 */
export function slotVisible(
  template: CloneTemplate | null | undefined,
  slot: CloneSlot,
  controls: Record<string, string | number>,
): boolean {
  const when = slot.show_when;
  if (!when || !when.input) return true;
  const gate = controlSlots(template).find(
    (one) =>
      one.kind === "select" &&
      // 整颗键优先：一台 Lora 管理器上两颗控件共用同一个 node.input，
      // 只有按整颗键找才不会把「戏种」认成并排那颗「武打速度」。
      (slotKey(one) === when.input || (one.node === slot.node && one.input === when.input)),
  );
  if (!gate) return true;
  const value = controls[slotKey(gate)] ?? gate.value ?? "";
  if (typeof when.equals === "string") return String(value) === when.equals;
  if (typeof when.not_equals === "string") return String(value) !== when.not_equals;
  return true;
}

/**
 * 面板上真该画出来的那几颗控件（隐藏的既不进面板，也不进胶囊汇总、不参与算尺寸）。
 * 画板那六颗也一并挡在这儿：它们由画板自己管，混进来会变成同一件事有两个入口。
 */
export function visibleControlSlots(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): CloneSlot[] {
  return controlSlots(template).filter(
    (slot) => !isBoardSlot(slot) && slotVisible(template, slot, controls),
  );
}

/**
 * 弹窗支持的生成档位。老模板没带 modes 时按槽位兜底：有几台 LoadImage 就有几档。
 */
export function modesFor(template: CloneTemplate | null | undefined): CloneMode[] {
  const declared = (template?.modes ?? []).filter((m): m is CloneMode => CLONE_MODES.includes(m));
  if (declared.length) return CLONE_MODES.filter((m) => declared.includes(m));
  const refs = imageSlots(template).length;
  if (!refs) return ["text"];
  const grow = (template?.slots ?? []).some((s) => (s.grow?.names?.length ?? 0) > 0);
  return CLONE_MODES.filter((m) => m === "single" || (m === "multi" && (refs > 1 || grow)));
}

/**
 * 生成方式不是用户选的，是参考图数量的函数：0 张＝文生图、1 张＝单图编辑、2 张以上＝多图编辑。
 * 少一个开关就少一处能和实际画面打架的状态，和后端 clone_templates.mode_from_count 同一条规则。
 */
export function modeFromRefCount(count: number): CloneMode {
  if (count <= 0) return "text";
  return count === 1 ? "single" : "multi";
}

/** 这份工作流允许一张参考图都不放吗（把参考链摘掉之后还跑得起）。 */
export function allowsTextMode(template: CloneTemplate | null | undefined): boolean {
  return modesFor(template).includes("text");
}

const CLONE_VIDEO_MODE_LABELS: Record<CloneMode, string> = {
  text: "文生视频",
  single: "图生视频",
  multi: "多参考视频",
};
const CLONE_AUDIO_MODE_LABELS: Record<CloneMode, string> = {
  text: "文本配音",
  single: "参考音色克隆",
  multi: "多参考音频",
};

export function modeLabel(mode: CloneMode, mediaKind: MediaKind | undefined = "image"): string {
  const table = mediaKind === "video"
    ? CLONE_VIDEO_MODE_LABELS
    : mediaKind === "audio"
      ? CLONE_AUDIO_MODE_LABELS
      : CLONE_MODE_LABELS;
  return table[mode] ?? mode;
}

export interface RefCell {
  key: string;
  label: string;
  /** 这一格最终喂给哪台加载器（节点标题），放进 title 里方便核对 */
  slotLabel: string;
  /** 哪一族：图片 / 音频 / 视频 */
  kind?: RefKind;
  /** 族内编号（1 起），H3 标签的序号就是它，音频族另加音轨偏移 */
  ordinal?: number;
  /** H3 原生标签：<Picture 1> / <Audio 2> / <Video 1>。只有视频工作流会插进提示词 */
  tag?: string;
  /** 这一格吃不吃遮罩（"alpha" = 吃）。画笔摆不摆出来只看它，判定在 lib/mask.ts。 */
  mask?: string;
}

/**
 * 后端传来的参考格（wire 形状，snake_case，照 /api/clone/templates 的真实返回）。
 *
 * 进渲染层之前一律过 referenceCells() 归一化成 RefCell。字段名两边各写一套是真踩过的坑：
 * 后端发 slot_label、前端类型写 slotLabel，展开后就剩一个 undefined，格子悬停只剩
 * 「undefined｜文件名」；当时假数据写的是 camelCase，所以测试一路绿灯。
 */
export interface RefCellWire {
  key: string;
  kind?: RefKind;
  ordinal?: number;
  label?: string;
  /** 扩位用的下游槽名（ref_image_2 之类），真槽位为空串 */
  name?: string;
  /** 这一格最终喂给哪台加载器（节点标题） */
  slot_label?: string;
  tag?: string;
  /** 后端 _cell() 给的遮罩标记，照原样收下来 */
  mask?: string;
}

const TAG_TEMPLATES: Record<RefKind, string> = {
  image: "<Picture {n}>",
  audio: "<Audio {n}>",
  video: "<Video {n}>",
};

export function refKindOf(slot: CloneSlot): RefKind | "" {
  return slot.kind === "image" || slot.kind === "audio" || slot.kind === "video" ? slot.kind : "";
}

export function referenceSlotsOf(template: CloneTemplate | null | undefined, kind: RefKind): CloneSlot[] {
  return (template?.slots ?? []).filter((slot) => slot.kind === kind);
}

/**
 * 某一族的 H3 标签序号：图片/视频按族内编号，音频要从已连线的参考视频音轨之后接着数。
 * H3 把参考摆进上下文时按 图片 → 视频（音轨在该视频之前先占一个 Audio 号）→ 独立音频 排，
 * 所以独立音频的 <Audio j> 必须整体后移，否则插进去的 <Audio 1> 指的是视频的音轨，指错人。
 */
export function refTag(kind: RefKind, ordinal: number, soundtracks = 0): string {
  const n = kind === "audio" ? ordinal + Math.max(0, soundtracks) : ordinal;
  return (TAG_TEMPLATES[kind] ?? "").replace("{n}", String(n));
}

/**
 * 弹窗里的参考格：一族一族排（图片 → 音频 → 视频），每族先排工作流真槽位、再排扩位。
 *
 * 后端把这份清单算好带回来（template.reference_cells），因为「第 3 格到底接到
 * ref_audio_2 还是 ref_video_1」这种事两边各算一遍早晚会分家；后端没带（老模板、
 * 老后端）时才在这里按同一套规则现算，规则与 clone_templates.reference_cells 一致。
 */
export function referenceCells(template: CloneTemplate | null | undefined): RefCell[] {
  const fromBackend = template?.reference_cells;
  if (Array.isArray(fromBackend) && fromBackend.length) {
    return fromBackend.map((cell) => {
      const kind = (cell.kind ?? "image") as RefKind;
      const ordinal = cell.ordinal ?? 0;
      return {
        key: cell.key,
        label: cell.label || `${REF_KIND_NAMES[kind]}${ordinal}`,
        slotLabel: cell.slot_label || cell.label || cell.key,
        kind,
        ordinal,
        mask: cell.mask ?? "",
        // 本机：后端没带标签就按老规则补一个 <Picture n>，行为和历史一字不差。
        // 云端：空串是模型自己报的「我不认标签」（TTS 把 <Audio 1> 念出来就是事故），照空串留着。
        tag: cell.tag || (isCloudTemplate(template) ? "" : refTag(kind, ordinal || 1, template?.soundtracks ?? 0)),
      };
    });
  }
  const soundtracks = template?.soundtracks ?? 0;
  const cells: RefCell[] = [];
  for (const kind of REF_KINDS) {
    const slots = referenceSlotsOf(template, kind);
    if (!slots.length) continue;
    const label = (slot: CloneSlot) => slot.label || slotKey(slot);
    let ordinal = 0;
    // 先把真槽位排完再排扩位：交错排的话，第二台加载器会被第一台的十几个扩位推到最后，
    // 用户看到的就是「图片1、图片2、图片16」——编号像坏了。
    for (const slot of slots) {
      ordinal += 1;
      cells.push({
        key: slotKey(slot), label: `${REF_KIND_NAMES[kind]}${ordinal}`, slotLabel: label(slot),
        kind, ordinal, tag: refTag(kind, ordinal, soundtracks), mask: slot.mask ?? "",
      });
    }
    const claimed = new Set<string>();
    for (const slot of slots) {
      for (const name of slot.grow?.names ?? []) {
        const target = `${slot.grow?.node}.${slot.grow?.group}::${name}`;
        if (claimed.has(target)) continue;
        claimed.add(target);
        ordinal += 1;
        cells.push({
          // 扩位是照着这台加载器克隆出来的新加载器，MASK 也跟着接：所以遮罩能力跟着母槽走，
          // 与后端 reference_cells() 同一口径，别在这儿把扩位当成不能画遮罩的格子。
          key: `${slotKey(slot)}::${name}`, label: `${REF_KIND_NAMES[kind]}${ordinal}`,
          slotLabel: label(slot), kind, ordinal, tag: refTag(kind, ordinal, soundtracks),
          mask: slot.mask ?? "",
        });
      }
    }
  }
  return cells;
}

/** 某一族的格子。弹窗按族分三行画，跳族编号（图片9 后面接音频1）也靠它对齐。 */
export function familyCells(cells: RefCell[], kind: RefKind): RefCell[] {
  return cells.filter((cell) => (cell.kind ?? "image") === kind);
}

/** 这份工作流有几族参考位。只有一族（图片）时，弹窗版面和图片再次创作一字不差。 */
export function referenceFamilies(template: CloneTemplate | null | undefined): RefKind[] {
  const cells = referenceCells(template);
  return REF_KINDS.filter((kind) => familyCells(cells, kind).length > 0);
}

/**
 * 参考条实际画出来的格子：已填的 + 永远只有最后一颗「+ 参考」。
 * 十颗空格排在那儿不像能加十张，只像版面没收干净。
 */
export function visibleRefCells(cells: RefCell[], refs: Record<string, ImageSummary | null>): RefCell[] {
  const firstEmpty = cells.find((cell) => !refs[cell.key])?.key;
  return cells.filter((cell) => refs[cell.key] || cell.key === firstEmpty);
}

/**
 * 参考区合并成一行时的展示族序：图片 → 视频 → 音频。
 *
 * 这不是 REF_KINDS（那一处是编号与接线口径，动了等于改接线顺序），只管「挤在同一行里谁先出现」。
 * 取这个顺序是因为它和 H3 把参考摆进上下文的顺序一致——眼睛看到的次序与 <Audio j> 的
 * 偏移口径同一套说法，用户照着画面写标签不会数错人。
 */
export const REF_DISPLAY_ORDER: RefKind[] = ["image", "video", "audio"];

/** 按展示族序重排；族内原有顺序（＝接线顺序）原样保留。 */
export function sortByDisplayFamily(cells: RefCell[]): RefCell[] {
  return REF_DISPLAY_ORDER.flatMap((kind) => cells.filter((cell) => (cell.kind ?? "image") === kind));
}

/**
 * 合并进同一行的格子：只画已经填上的，族与族之间按展示序排。
 *
 * 只有一族时调用方仍走 visibleRefCells——图片再次创作的版面一个字都不动。
 * 「+参考」不绑族，所以合并行不再替每一族摆一颗空格子。
 */
export function mergedRefCells(cells: RefCell[], refs: Record<string, ImageSummary | null>): RefCell[] {
  return sortByDisplayFamily(cells).filter((cell) => refs[cell.key]);
}

/** 还有空位的族（展示序）：决定那颗「+参考」点不点得动、素材选择器给哪几个族 tab。 */
export function openRefKinds(cells: RefCell[], refs: Record<string, ImageSummary | null>): RefKind[] {
  return REF_DISPLAY_ORDER.filter((kind) => cells.some((cell) => (cell.kind ?? "image") === kind && !refs[cell.key]));
}

/**
 * 某一族第一个空位。+参考不绑族：挑到哪一族就落这一格，
 * 天然从第 1 格连着填，跳格校验（referenceIssues）永远不会被这条路径触发。
 */
export function firstFreeRefKey(cells: RefCell[], refs: Record<string, ImageSummary | null>, kind: RefKind): string {
  return familyCells(cells, kind).find((cell) => !refs[cell.key])?.key ?? "";
}

/**
 * 弹窗打开时参考位的初始摆法：永远只有被点的那一张，站在它那一族的第一格。
 *
 * 2026-11-29 苏醒定的口径（原话「缩略图点击再次创作进来，左边和参考图1永远显示当前
 * 缩略图这张图，不要带原本的生图信息」）。以前这里分两种情况：这张图自己是再次创作出的，
 * 就照 `clone_sources` 把当初那几张参考图摆回去（多图编辑的图就该摆两张）。听着合理，
 * 实际是「点这张、编辑的却是另一张」——遮罩那条工作流最明显：左边那张大图跟着参考位走，
 * 于是点开一张局部重绘出来的成图，看到的是它当初吃进去的底图，连文件名和尺寸都是那张的。
 * 来源记录照旧在库里、照旧读，只是不再决定参考位：音频那句文件带不走的台词还靠它
 * （见 resolvePromptSource），要多图请自己点「+ 参考」。
 *
 * 从图片卡点开进「图片1」，从视频卡点开进「视频1」。这份工作流没接那一族的加载器时
 * 退回第一格，至少用户放的素材不会凭空消失。要文生图点掉 X。
 */
export function defaultReferences(
  template: CloneTemplate | null | undefined,
  source: ImageSummary | null,
  options: { kind?: RefKind } = {},
): Record<string, ImageSummary | null> {
  const out: Record<string, ImageSummary | null> = {};
  const cells = referenceCells(template);
  const want = options.kind ?? "image";
  const first = familyCells(cells, want)[0] ?? cells[0];
  if (first) out[first.key] = source ?? null;
  return out;
}

/** 这份工作流是不是只有图片一族（＝图片再次创作的老样子）。 */
export function isImageOnlyRefs(template: CloneTemplate | null | undefined): boolean {
  const families = referenceFamilies(template);
  if (families.some((family) => family !== "image")) return false;
  return !isVideoTemplate(template) && !isAudioTemplate(template);
}

/** 音频工作流且只有音频一族：叙述里直接说「参考音频/一段」，别泛称「参考素材」。 */
export function isAudioOnlyRefs(template: CloneTemplate | null | undefined): boolean {
  const families = referenceFamilies(template);
  if (families.some((family) => family !== "audio")) return false;
  return isAudioTemplate(template);
}

/** 报错文案里怎么称呼参考素材：视频工作流里说「参考图」是骗人。 */
export function referenceNoun(template: CloneTemplate | null | undefined): string {
  if (isImageOnlyRefs(template)) return "参考图";
  if (isAudioOnlyRefs(template)) return "参考音频";
  return "参考素材";
}

/** 量词跟着称呼走：三族素材混在一起时别硬说「一张」。 */
export function referenceCounter(template: CloneTemplate | null | undefined): string {
  if (isImageOnlyRefs(template)) return "张";
  if (isAudioOnlyRefs(template)) return "段";
  return "份";
}

/** 这一族根本没有参考位（图片 API 不收音频）：弹窗据此把整行置灰，而不是报「第 1 格还空着」。 */
export function supportsRefFamily(
  template: CloneTemplate | null | undefined,
  kind: RefKind,
): boolean {
  return referenceCells(template).some((cell) => (cell.kind ?? "image") === kind);
}

/**
 * 提交前的参考图问题，空数组＝可以生成。两种情况：
 * 一张都没放但这工作流摘不掉参考链；或者中间空了一格（序号就是接线顺序，不能跳着填）。
 */
export function referenceIssues(
  template: CloneTemplate | null | undefined,
  refs: Record<string, ImageSummary | null>,
  canText = true,
): string[] {
  const cells = referenceCells(template);
  if (!cells.length) return [];
  const filled = cells.filter((cell) => refs[cell.key]);
  if (!filled.length) {
    return canText ? [] : [`至少放一${referenceCounter(template)}${referenceNoun(template)}`];
  }
  // 一族一族查跳格：图片填到第 6 张、音频只填第 2 段，报的是「音频1 还空着」，
  // 不会把跨族的编号混成一句看不懂的话。
  const issues: string[] = [];
  for (const kind of REF_KINDS) {
    const family = familyCells(cells, kind);
    let last = -1;
    family.forEach((cell, index) => { if (refs[cell.key]) last = index; });
    // 这一族一份都没放不算「跳格」：slice(0, -1) 会把整族除了最后一格全报成空着，
    // 于是只喂图片的用户会看到「音频1 还空着、视频1 还空着」这种莫名其妙的话。
    if (last < 0) continue;
    for (const cell of family.slice(0, last).filter((c) => !refs[c.key])) issues.push(`${cell.label} 还空着`);
  }
  return issues;
}

export function defaultControlValues(template: CloneTemplate | null | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const slot of controlSlots(template)) {
    if (typeof slot.value === "number" || typeof slot.value === "string") out[slotKey(slot)] = slot.value;
  }
  return out;
}

export interface GenerateRequest {
  template_id: number;
  prompt: string;
  /** 主框之外的文字位（键 =「节点.输入」）；没有附框就不带这个键。 */
  slot_prompts?: Record<string, string>;
  references: { slot: string; image_id: number }[];
  controls: Record<string, string | number>;
  source_image_id: number | null;
  /** 画了遮罩的格子 → 灰度 PNG 的 base64（白＝要改的地方）。没画就整个键都不带。 */
  masks?: Record<string, string>;
}

/**
 * 只提交填好的参考位与非空控件值，键名一定是模板声明过的那些。
 * 请求里没有 mode：生成方式是「几张参考图」这件事的结果，后端自己数（clone_jobs.plan_request）。
 */
export function buildGenerateRequest(args: {
  templateId: number;
  prompt: string;
  references: Record<string, ImageSummary | null>;
  controls: Record<string, string | number>;
  sourceImageId: number | null;
  /** referenceCells 的 key 顺序；不传就按 references 里已有的键序 */
  cellOrder?: string[];
  /** 附框（参考音频的原话等）填的内容；空的那几条不提交，让后端回落成主提示词 */
  slotPrompts?: Record<string, string>;
  /** { 参考位: 灰度 PNG base64 }；只提交真画了的格子（maskRequestPayload 已经筛过一遍） */
  masks?: Record<string, string>;
}): GenerateRequest {
  const rawReferences: { slot: string; image_id: number }[] = [];
  for (const [slot, image] of Object.entries(args.references)) {
    if (image) rawReferences.push({ slot, image_id: image.id });
  }
  const controls: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(args.controls)) {
    if (value !== null && value !== undefined && value !== "") controls[key] = value;
  }
  // 按参考位的画面顺序提交：序号＝接线顺序，后端据此数出文生图/单图/多图
  const order = new Map((args.cellOrder ?? Object.keys(args.references)).map((key, index) => [key, index]));
  const references = rawReferences
    .sort((a, b) => (order.get(a.slot) ?? 0) - (order.get(b.slot) ?? 0));
  const masks: Record<string, string> = {};
  for (const [key, value] of Object.entries(args.masks ?? {})) {
    if (typeof value === "string" && value.trim()) masks[key] = value;
  }
  const slotPrompts: Record<string, string> = {};
  for (const [key, value] of Object.entries(args.slotPrompts ?? {})) {
    if (typeof value === "string" && value.trim()) slotPrompts[key] = value;
  }
  const request: GenerateRequest = { template_id: args.templateId, prompt: args.prompt.trim(), references, controls, source_image_id: args.sourceImageId };
  // 没有附框的工作流不该凭空多出一个键：老请求体一字不改，测试与后端都按原样认。
  if (Object.keys(slotPrompts).length) request.slot_prompts = slotPrompts;
  // 同理：一张遮罩都没画就不许凭空多出一个 masks 键，老请求体保持一字不差
  if (Object.keys(masks).length) request.masks = masks;
  return request;
}

// ---------- 提示词来源 ----------

export type PromptOrigin = "image" | "recorded" | "none";

/**
 * 预填顺序：这张产出自带的 ComfyUI 提示词 → 当初生成时记下的那句 → 最新一条反推提示词 → 空。
 * 中间那条为什么要有：flac 之类的产出带不走提示词（PNG 有 tEXt、片子有元数据），
 * 不记下来，点「再次创作」就是一句空白的台词。
 * 工作流内置那条不自动填：换了参考图之后，工作流里的原文十有八九对不上内容；
 * 但给一个按钮让人一键填回来（见 shouldOfferWorkflowPrompt）。
 */
export function resolvePromptSource(input: {
  imagePrompt?: string | null;
  reversePrompt?: string | null;
  /** 生成当时记在来源里的那句：音频文件带不走提示词，只有这条路说得清。 */
  recordedPrompt?: string | null;
}): { text: string; origin: PromptOrigin } {
  const image = (input.imagePrompt ?? "").trim();
  if (image) return { text: image, origin: "image" };
  // 记下来的那句排在反推前面：反推是看图猜的，记下来的是当初真喂进去的
  const recorded = (input.recordedPrompt ?? "").trim();
  if (recorded) return { text: recorded, origin: "recorded" };
  const reverse = (input.reversePrompt ?? "").trim();
  if (reverse) return { text: reverse, origin: "image" };
  return { text: "", origin: "none" };
}

export function promptSourceLabel(origin: PromptOrigin): string {
  if (origin === "image") return "已带上这张图自己的提示词";
  if (origin === "recorded") return "已带上当初生成时用的提示词";
  return "提示词为空时会用工作流里内置的那条";
}

/** 提示词框下面的「填入工作流内置提示词」什么时候出现。 */
export function shouldOfferWorkflowPrompt(promptText: string, workflowPrompt: string): boolean {
  return !promptText.trim() && Boolean(workflowPrompt.trim());
}

/** 反推历史按新→旧排，只要第一条有中文的。 */
export function latestReversePrompt(items: { prompt_zh?: string | null }[] | undefined | null): string {
  for (const item of items ?? []) {
    const text = (item?.prompt_zh ?? "").trim();
    if (text) return text;
  }
  return "";
}

// ---------- 参数面板（弹窗底部那颗 pill 弹出来的菜单） ----------

/** 去掉 ComfyUI 选项里括号中的说明：「9:16 (Portrait Widescreen)」→「9:16」。 */
/**
 * ComfyUI 的 combo 选项常常是英文原名（语种最典型：Auto / Chinese / Japanese）。
 * 面板上按中文念，提交给 ComfyUI 的仍然是原值——翻译只发生在显示这一层。
 * 认不出的照原样显示，绝不猜：宁可多一个英文词，也不能把某个自定义选项翻译成奇怪的东西。
 */
const LANGUAGE_LABELS: Record<string, string> = {
  auto: "自动", none: "不指定", default: "默认", multilingual: "多语种",
  chinese: "中文", zh: "中文", mandarin: "普通话", cantonese: "粤语", yue: "粤语",
  english: "英文", en: "英文", japanese: "日文", ja: "日文", korean: "韩文", ko: "韩文",
  german: "德文", de: "德文", french: "法文", fr: "法文", spanish: "西班牙文", es: "西班牙文",
  italian: "意大利文", it: "意大利文", portuguese: "葡萄牙文", pt: "葡萄牙文",
  russian: "俄文", ru: "俄文", thai: "泰文", th: "泰文", vietnamese: "越南文", vi: "越南文",
  arabic: "阿拉伯文", ar: "阿拉伯文", hindi: "印地文", hi: "印地文",
};

export function languageLabel(option: string): string {
  const key = String(option ?? "").trim().toLowerCase().replace(/[_\s]+/g, " ");
  return LANGUAGE_LABELS[key] ?? "";
}

export function optionLabel(option: string): string {
  const text = String(option ?? "").trim();
  const cut = text.search(/[（(\[]/);
  const base = (cut > 0 ? text.slice(0, cut).trim() : text) || text;
  // 语种这类选项在这里换成中文；括号后缀（比如「Chinese（中文）」）已经先被切掉了
  const zh = languageLabel(base);
  if (zh) return zh;
  // 音色那类下拉的选项是模型内部的名字（Uncle_Fu、Ono_Anna）：下划线在按钮里读着像代码，
  // 换成空格。认不出是谁就照原样显示，绝不替模型编一个中文人名。
  return base.replace(/_+/g, " ").trim() || base;
}

/**
 * 九个内置音色的人脸头像（Qwen3-TTS CustomVoice 自带的那九个）。
 *
 * 为什么靠「选项自己认得出是谁」而不是看槽位标签：标签是用户在 ComfyUI 里随手可改的
 * （「音色」改成「Speaker」面板就瞎了），选项值却是模型给的。认不出的一律回落到
 * 原来那颗小圆点，绝不给陌生选项硬配一张脸。
 *
 * 图放在 frontend/public/voices/ 走静态托管（和 /logo.png 同一条路），路径就是文件名，
 * 不进 import、不依赖打包哈希。键 = 显示名去掉空格下划线后的小写。
 */
const VOICE_AVATARS: Record<string, string> = {
  vivian: "/voices/vivian.webp",
  serena: "/voices/serena.webp",
  unclefu: "/voices/uncle-fu.webp",
  dylan: "/voices/dylan.webp",
  eric: "/voices/eric.webp",
  ryan: "/voices/ryan.webp",
  aiden: "/voices/aiden.webp",
  onoanna: "/voices/ono-anna.webp",
  sohee: "/voices/sohee.webp",
};

/**
 * 九个内置音色的试听样本：官方 speaker 一人一段，文件名跟头像走同一套 kebab 名。
 *
 * 为什么和头像分开两张表：认得出是谁 ≠ 手上有那段声音。用户自己练的音色有脸也没样本，
 * 硬拼路径会让点击变成一次 404。所以两张表各自兜底，认不出的一律 null。
 */
const VOICE_SAMPLES: Record<string, string> = {
  vivian: "/voices/vivian.flac",
  serena: "/voices/serena.flac",
  unclefu: "/voices/uncle-fu.flac",
  dylan: "/voices/dylan.flac",
  eric: "/voices/eric.flac",
  ryan: "/voices/ryan.flac",
  aiden: "/voices/aiden.flac",
  onoanna: "/voices/ono-anna.flac",
  sohee: "/voices/sohee.flac",
};

/** 「Uncle_Fu」「Ono_Anna（日语）」这类选项 → 谁都可以共用的身份键；先把显示名切干净。 */
function voiceKey(option: string): string {
  return optionLabel(option).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** 「Uncle_Fu」「Ono_Anna（日语）」这类选项 → 头像路径；认不出返回 null。 */
export function voiceAvatar(option: string): string | null {
  return VOICE_AVATARS[voiceKey(option)] ?? null;
}

/** 同一个选项 → 试听样本路径；没有样本（含用户自己练的音色）返回 null。 */
export function voiceSample(option: string): string | null {
  return VOICE_SAMPLES[voiceKey(option)] ?? null;
}

/**
 * 选项自己带的小图形（戏种那一格：文戏一把摊开的折扇、武戏两条交叉的枪）。
 *
 * 和音色头像同一套做法：认的是选项值，不是槽位标签——标签是用户在 ComfyUI 里随手可改的，
 * 选项值才是工作流给的。认不出来返回 null，那一格回落到原来那颗小圆点，
 * 绝不给一个不认识的选项硬配图形（配错了比空着更误导）。
 *
 * 键走 optionLabel 切掉括号后缀再 trim，所以「文戏（对白）」这样的写法照样认得。
 */
const OPTION_GLYPHS: Record<string, string> = {
  "文戏": "drama-civil",
  "武戏": "drama-martial",
};

/** 同一个选项 → lib/icons.ts 里的图形名；认不出返回 null。 */
export function optionGlyph(option: string): string | null {
  return OPTION_GLYPHS[optionLabel(option).trim()] ?? null;
}

/**
 * 官方九人的母语（官方表里那列 Native language）。
 *
 * 北京话、四川话按「中文」算：语种那一格里没有方言选项，硬填一个工作流没有的值
 * 等于把参数丢回给后端猜。存中文标签而不是选项值，是因为语种格的选项是工作流里的
 * 原值（Chinese / zh / 中文 都可能），只能先把两边收到同一张中文口径上对齐，
 * 交回去的仍然是它自己那份原值。
 */
const NATIVE_LANGUAGE: Record<string, string> = {
  vivian: "中文", serena: "中文", unclefu: "中文", dylan: "中文", eric: "中文",
  ryan: "英文", aiden: "英文", onoanna: "日文", sohee: "韩文",
};

/** 这个音色开口说什么语种（中文标签）；不是官方九人之一就返回 ""。 */
export function voiceNativeLanguage(option: string): string {
  return NATIVE_LANGUAGE[voiceKey(option)] ?? "";
}

const LANGUAGE_ZH_LABELS = new Set(Object.values(LANGUAGE_LABELS));

/**
 * 选项 → 中文语种名。后端给的可能是 Chinese、zh，也可能已经写成「中文」——
 * languageLabel 只认英式键名和代码，所以「中文」这种要反过来查一次值表。
 */
function languageOf(option: string): string {
  const direct = languageLabel(option);
  if (direct) return direct;
  const shown = optionLabel(option);
  return LANGUAGE_ZH_LABELS.has(shown) ? shown : "";
}

/** 这一格是不是语种格：整列选项都能收成中文语种名，且至少两个选项。 */
export function isLanguageSlot(slot: Pick<CloneSlot, "kind" | "options">): boolean {
  const list = slot.options ?? [];
  return slot.kind === "select" && list.length >= 2 && list.every((o) => languageOf(o) !== "");
}

/** 同一份工作流里「语种」那一格。excludeKey 是刚点进去的那格，不许自己指自己。 */
export function languageSlotAmong(slots: CloneSlot[], excludeKey: string): CloneSlot | null {
  return slots.find((slot) => slotKey(slot) !== excludeKey && isLanguageSlot(slot)) ?? null;
}

/** 要说的语种在这一格里对应哪个原值选项；这一格没这个语种就 null，绝不替工作流发明选项。 */
export function languageOptionFor(slot: CloneSlot, wanted: string): string | null {
  if (!wanted || !isLanguageSlot(slot)) return null;
  return (slot.options ?? []).find((o) => languageOf(o) === wanted) ?? null;
}

/**
 * 「刚点了某个人」和「刚载入这份工作流」共用的一条规矩：值表里出现官方九人之一，
 * 语种那一格就换成他的母语。两边口径必须一样，否则同一条工作流打开是一个语种、
 * 点一下人变成另一个语种。
 *
 * priorityKey 是刚点进去的那一格，先认它的值——两个音色格时不能让另一格自带的默认
 * 压过用户刚点的那位。载入时没有「刚点的格子」，留空，按槽位顺序认默认值。
 * 交回「语种格键 → 这一格自己的原值选项」；对不上就是空对象，绝不替工作流发明选项。
 */
export function nativeLanguageOverride(
  slots: CloneSlot[],
  values: Record<string, string | number>,
  priorityKey = "",
): Record<string, string> {
  const language = languageSlotAmong(slots, priorityKey);
  if (!language) return {};
  const rest = slots.filter((slot) => slotKey(slot) !== slotKey(language));
  const preferred = priorityKey ? rest.find((slot) => slotKey(slot) === priorityKey) ?? null : null;
  const ordered = preferred ? [preferred, ...rest.filter((slot) => slot !== preferred)] : rest;
  for (const slot of ordered) {
    const current = values[slotKey(slot)];
    if (typeof current !== "string") continue;
    const match = languageOptionFor(language, voiceNativeLanguage(current));
    if (match !== null) return { [slotKey(language)]: match };
  }
  return {};
}

const RATIO_PATTERN = /^\s*(\d+(?:\.\d+)?)\s*[:：xX×]\s*(\d+(?:\.\d+)?)\s*$/;

export interface RatioShape {
  /** 面板上显示的字，认不出比例时就是原选项文字 */
  label: string;
  /** 真实宽高比，认不出来时为 null（那就只排文字，不画框） */
  ratio: { w: number; h: number } | null;
  /** 小方框的像素尺寸（最长边 26px，最短边不低于 7px），认不出比例时为 0 */
  box: { w: number; h: number };
}

/** 把 combo 里的一个选项变成能画小方框的数据，版式照的是主流生图工具的比例菜单。 */
export function ratioShape(option: string): RatioShape {
  const label = optionLabel(option);
  const matched = RATIO_PATTERN.exec(label);
  const w = matched ? Number(matched[1]) : 0;
  const h = matched ? Number(matched[2]) : 0;
  if (!matched || !w || !h || !Number.isFinite(w) || !Number.isFinite(h)) {
    return { label, ratio: null, box: { w: 0, h: 0 } };
  }
  const scale = 26 / Math.max(w, h);
  return { label, ratio: { w, h }, box: { w: Math.max(7, Math.round(w * scale)), h: Math.max(7, Math.round(h * scale)) } };
}

/**
 * 「比例」那一格：select、而且至少两个选项认得出宽高比。
 *
 * 为什么不看当前值：随包那条图片工作流默认是「原始比例」（跟着参考图走，没参考图出正方形），
 * 那串字认不出宽高比——照 pickedRatioSlot 那种「当前值得是个比例」的认法，默认状态下一格
 * 都不是比例，什么也改不动。为什么不看槽位标签：标签是用户在 ComfyUI 里随手可改的（「比例」
 * 改成「Aspect」就认不出），选项值是节点给的。至少两个才算：只有一档的格子没有得挑。
 * 选项值自己认不出时看 option_labels（面板上那颗小方框照的就是它）：云端那类工作流的
 * 选项值是 r_standard 这种内部代号，比例只写在显示名里，那一格仍是比例格。
 */
export function isRatioSlot(slot: Pick<CloneSlot, "kind" | "options" | "option_labels">): boolean {
  if (slot.kind !== "select") return false;
  const list = slot.options ?? [];
  return list.filter((option) => optionRatioOf(slot, option) !== null).length >= 2;
}

/** 一个选项对应哪个宽高比：option_labels 那个显示名也算，面板上那颗小方框就是照它画的。 */
function optionRatioOf(slot: Pick<CloneSlot, "option_labels">, option: string) {
  const direct = ratioShape(option).ratio;
  if (direct) return direct;
  const label = slot.option_labels?.[option];
  return label ? ratioShape(label).ratio : null;
}

/** 把「4:3」「4：3」「4 x 3」这类写法收成一个能直接比字符串的键；认不出比例就给原字。 */
function ratioKeyOf(text: string): string {
  return optionLabel(text).replace(/\s+/g, "").replace(/[：:xX×]/g, ":");
}

export interface RatioOptionPick {
  /** 那一格的键（节点.输入），调用方直接写进 controls */
  key: string;
  /** 要写回去的原值选项，不是界面上显示的那串字：提交给工作流的必须是它自己给过的值 */
  option: string;
  /** 改之前这一格是什么，留给撤销；从来没赋过值时是 null */
  from: string | number | null;
  /** 本来就在 wanted 那一档上：调用方一个字都不该动 */
  changed: boolean;
}

/**
 * 想要的比例（默认 4:3）在这份工作流里对应哪个原值选项，在哪一格。
 *
 * 只在认得出比例的 select 格里找，找不到返回 null——绝不替工作流发明一个它没有的档，
 * 发明出来的值提交上去等于把参数丢回给后端猜（和 languageOptionFor 同一条口径）。
 * 分两轮：先认字面对得上的那一档（「4:3」就是「4:3」，带括号的「4:3 (Standard)」也算），
 * 再认数值相等的（「1024x768」是 4:3 的另一种写法，但那是分辨率口吻，字面没有时才用它兜底）。
 * 同一格里好几个数值相等就取工作流自己排在前面那个，不自己挑。
 */
export function ratioOptionFor(
  slots: CloneSlot[],
  values: Record<string, string | number>,
  wanted = "4:3",
): RatioOptionPick | null {
  const target = ratioShape(wanted).ratio;
  if (!target) return null;
  const wantedKey = ratioKeyOf(wanted);
  for (const exact of [true, false]) {
    for (const slot of slots) {
      if (!isRatioSlot(slot)) continue;
      const key = slotKey(slot);
      for (const option of slot.options ?? []) {
        const label = slot.option_labels?.[option] ?? option;
        const ratio = optionRatioOf(slot, option);
        const sameText = ratioKeyOf(option) === wantedKey || ratioKeyOf(label) === wantedKey;
        const sameRatio = ratio !== null && ratio.w * target.h === ratio.h * target.w;
        if (!(exact ? sameText : sameRatio)) continue;
        const current = values[key];
        return {
          key,
          option,
          from: current === undefined ? null : current,
          changed: current !== option,
        };
      }
    }
  }
  return null;
}

/** 数值控件的单位后缀：只有百万像素那种带 MP，别的一律裸数字，不瞎猜单位。 */
export function numberUnit(slot: CloneSlot): string {
  // 后端认得出的单位才显示（时长带「秒」）；剩下仍只认百万像素那种 MP，不瞎猜。
  if (slot.unit) return slot.unit;
  const text = `${slot.label ?? ""} ${slot.input ?? ""}`.toLowerCase();
  return /mega|百万/.test(text) ? "MP" : "";
}

/**
 * 拨动开关那两颗档：作者写 ui="toggle" 才认，第一档＝关、第二档＝开。
 *
 * 为什么不让前端自己猜：两档的下拉多的是（戏种的「文戏／武戏」也是两档），
 * 那种两档是有名字的选项，画成开关就读不出它管的是什么。所以只认作者点名，
 * 而且点名了却不是两档就当普通下拉画——画一个说不清的开关，比多两颗按钮更糟。
 */
export function switchPair(slot: CloneSlot): { off: string; on: string } | null {
  if (slot.ui !== "toggle") return null;
  const options = slot.options ?? [];
  if (options.length !== 2) return null;
  return { off: options[0], on: options[1] };
}

const NUMBER_PRESETS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 6, 8];
const DURATION_PRESETS = [5, 8, 10, 12, 15];

/**
 * 数值档位：后端给了 presets 就照它的（时长那档是 5/8/10/12/15 秒，
 * 用分辨率那张通用表会给出 0.5 秒这种没人能跑的片子）。没给才退回通用表 + min/max 收窄。
 */
export function numberPresets(slot: CloneSlot): number[] {
  // 像素档没有通用档位可退：那两张通用表是给百万像素（0.5–8）和时长（5–15 秒）准备的，
  // 套到 px 上只会筛出一个「8」，一颗点下去把用户要的 1536 改成 8 像素。
  // 尺寸的档因模型而异（同一条工作流换个检查点上限就变了），后端没点名就不给。
  if ((slot.unit ?? "").toLowerCase() === "px") return [];
  const min = typeof slot.min === "number" ? slot.min : -Infinity;
  const max = typeof slot.max === "number" ? slot.max : Infinity;
  const declared = (slot.presets ?? []).filter((v) => typeof v === "number" && v >= min && v <= max);
  if (declared.length) {
    const current = typeof slot.value === "number" ? slot.value : null;
    if (current !== null && !declared.includes(current)) declared.push(current);
    return declared.sort((a, b) => a - b).slice(0, 12);
  }
  const values = ((slot.label ?? "").includes("时长") || (slot.unit ?? "") === "秒"
    ? DURATION_PRESETS
    : NUMBER_PRESETS).filter((v) => v >= min && v <= max);
  const current = typeof slot.value === "number" ? slot.value : null;
  if (current !== null && current >= min && current <= max && !values.includes(current)) values.push(current);
  return values.sort((a, b) => a - b).slice(0, 10);
}

/**
 * 档位按钮上写的那个数：同一排里只要有带小数的档，整数就得跟着写成 1.0 / 2.0。
 *
 * 分辨率那一排是 0.6 0.7 0.8 0.9 0.98 1.0 1.2 1.5 1.8 2.0，JS 把 1.0 存成 1、
 * 直接印出来就是「0.9 1 1.2」，一排里两种写法，看着像单位不一样。纯整数的排
 * （时长 5/8/10/12/15 秒）不补小数点：那一排补了只会多占地方读得更慢。
 */
export function presetLabel(values: number[], value: number): string {
  const fractional = values.some((v) => Number.isFinite(v) && !Number.isInteger(v));
  return fractional && Number.isInteger(value) ? value.toFixed(1) : String(value);
}

export function formatControlValue(slot: CloneSlot, value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  if (slot.kind === "select") return optionLabel(String(value));
  // 作者点名了档位表的那一颗（H3 的分辨率十档）：摘要跟着档位用同一套写法，
  // 免得上面点的是「1.0」、下面胶囊报的是「1」。没点名的照旧直接印数——
  // 「武打速度 5 档」「2MP」本来就该是整数，给它补个 .0 是凭空多一个字符。
  const ladder = (slot.presets ?? []).filter((v) => typeof v === "number");
  const shown = ladder.length ? presetLabel(ladder, Number(value)) : String(value);
  return `${shown}${numberUnit(slot)}`;
}

/**
 * 云端那条 pill 报哪几样：比例、画质、时长。
 *
 * pill 是说「这一次会出个什么东西」，不是把所有参数复述一遍。云端一条模型有七八个参数
 * （档位 / 生成声音 / 取回尾帧 / 随机种子…），全列上去那颗胶囊会比工作流名字还长。
 * 顺序按这里定的来，不按槽位顺序——Seedance 的「档位」排在最前面，读起来像型号清单。
 */
const CLOUD_PILL_INPUTS = ["ratio", "quality", "resolution", "duration"];

/** 底部 pill 上的汇总，例：「9:16 / 2.2MP」；云端是「9:16 / 2K」。 */
export function controlSummary(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): string {
  const slots = controlSlots(template);
  if (isCloudTemplate(template)) {
    // megapixels 是本机工作流的控件名，云端没有这个参数，不该在这颗 pill 上冒出来
    const picked = CLOUD_PILL_INPUTS
      .map((name) => slots.find((slot) => slot.input === name))
      .filter((slot): slot is CloneSlot => Boolean(slot))
      .slice(0, 3);
    return picked
      .map((slot) => formatControlValue(slot, controls[slotKey(slot)]))
      .filter(Boolean)
      .join(" / ");
  }
  // 自定义宽高那一档：两个框在胶囊上说成一件事（「1536×1024」），不报成两条孤零零的 px；
  // 同时百万像素在这条分支里不出现——它是被节点忽略的那颗，留在胶囊上是谎报参数。
  const pair = customSizeSlots(template);
  const sizeText = customPixelSize(template, controls);
  return slots
    // 开关那一颗不上胶囊：它改的是「这台机器跑得快还是省显存」，不出片的参数报在
    // 摘要里只会多一个读不懂的「关」字（和「云端没有 megapixels 就别冒出来」同一条尺）。
    // 画板那六颗不上胶囊：胶囊那一行是「这一趟的出图参数」，四边填 0 时报四个 0 既读不出方向
    // 也说明不了什么，真要看得去画板（那边有「向左 10% · 向右 10% … 成图 1280×720」那句完整读数）。
    .filter((slot) => slotVisible(template, slot, controls) && !switchPair(slot) && !isBoardSlot(slot))
    .map((slot) => {
      if (pair && slotKey(slot) === slotKey(pair.w)) {
        return sizeText ? `${sizeText.w}×${sizeText.h}` : "";
      }
      if (pair && slotKey(slot) === slotKey(pair.h)) return "";
      return formatControlValue(slot, controls[slotKey(slot)]);
    })
    .filter(Boolean)
    .join(" / ");
}


/**
 * 一行送进提示词优化的「界面上选定了什么」。
 *
 * 为什么非送不可：技能正文写着「按弹窗上选的戏种写武戏或文戏」，可优化请求里只有提示词
 * 原文——模型看不见那个弹窗。不送就只能让它从文字里猜这次要武戏还是文戏，猜错了整条
 * 六段提示词白写，用户还得重按一次（那次调用是真花钱的）。
 *
 * 只报看得见的旋钮，顺序和弹窗一致：选文戏时不会报出武打速度，报了等于教模型自己加一段
 * 打斗。自定义宽高那一对合成一件（「1536×1088」），不报成两条孤零零的 px——同一个道理。
 *
 * 500 字是接口那层 max_length，超了整条请求 422，所以从尾部丢。戏种、比例、时长在槽位
 * 最前面，被丢掉的只会是尾巴上的种子、步数这类不影响画面性质的参数。
 * 宁可整行空着也不硬截断：截一半会送出「戏种：武」这种半截值，比不送更容易误导模型。
 */
export const CONTEXT_LINE_LIMIT = 500;

export function controlContextLine(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): string {
  if (!template) return "";
  const pair = customSizeSlots(template);
  const sizeText = customPixelSize(template, controls);
  const parts = visibleControlSlots(template, controls)
    // 同上：省显存还是跑满，是这台机器的选择，与这句提示词该怎么写无关
    .filter((slot) => !switchPair(slot))
    .map((slot) => {
      const label = String(slot.label ?? "").trim() || slotKey(slot);
      if (pair && slotKey(slot) === slotKey(pair.h)) return "";
      if (pair && slotKey(slot) === slotKey(pair.w)) {
        // 宽高合成一条报「出图尺寸」，不跟着宽度那颗控件的节点名走：
        // 模型看不懂「自定宽度」是什么，但看得懂这次要出多大一张图。
        return sizeText ? "出图尺寸：" + sizeText.w + "×" + sizeText.h : "";
      }
      const value = formatControlValue(slot, controls[slotKey(slot)]);
      return value ? label + "：" + value : "";
    })
    .filter(Boolean);
  let picked = parts;
  while (picked.length && picked.join("｜").length > CONTEXT_LINE_LIMIT) {
    picked = picked.slice(0, -1);
  }
  return picked.join("｜");
}

/** 这一次弹窗上是武戏还是文戏；"" 表示这份工作流根本没有那个开关，或者值还没落定。 */
export type SceneType = "combat" | "drama" | "";

/**
 * 从「整组开关那颗控件」现在的值算出这次是武戏还是文戏。
 *
 * 为什么不从 controlContextLine 那行字里抓「戏种：武戏」：那行里「戏种」两个字是槽位标签，
 * 而标签是用户在控件面板上改得动的东西（clone.ts 的 label 一路走的是 slot.label）。
 * 抓法一改就静默失效，失效的方向还是「悄悄退回整份塞资料」——最难查的那种坏。
 *
 * 判据照抄后端 clone_templates._apply_lora_group 那一条式子：值等于 lora_on 就是那几颗
 * lora 活着，也就是武戏。同一条式子，两边对「这次是不是武戏」永远不会有两种说法；
 * 标签改名、选项换成别的词都不影响，认的是开关自己的口径，不是中文词。
 */
export function sceneTypeOf(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): SceneType {
  const slot = (template?.slots ?? []).find(
    (item) => item.kind === "select" && item.lora_group?.length && item.lora_on,
  );
  if (!slot) return "";
  const value = controls[slotKey(slot)];
  if (value === undefined || value === null || String(value).trim() === "") return "";
  return String(value) === String(slot.lora_on) ? "combat" : "drama";
}

/**
 * 槽位带不上对齐步长时的兜底：8 就是 ComfyUI 那台节点自己的默认值
 * （comfy_extras/nodes_resolution.py 里 `multiple` 是 default 8、min 8、max 128、step 4）。
 *
 * 别照某一条工作流把它改成 32：内置那两条本来就不一样（图片那条 8、视频那条 32），
 * 写死任何一个都会把另一条报歪几十像素。真值在槽位上，后端从工作流节点读
 * （clone_templates.attach_pixel_multiple），这个数只在节点真的没这个输入时才用得上。
 */
const DEFAULT_PIXEL_MULTIPLE = 8;

export interface TargetPixelSize {
  w: number;
  h: number;
}

/** 当前挑中的那颗认得出宽高的画面比例选项；一颗都认不出返回 null。 */
export function pickedRatioOption(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): string | null {
  for (const slot of controlSlots(template)) {
    const value = controls[slotKey(slot)];
    if (typeof value === "string" && ratioShape(value).ratio) return value;
  }
  return null;
}

function pickedRatioSlot(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): CloneSlot | null {
  for (const slot of controlSlots(template)) {
    const value = controls[slotKey(slot)];
    if (typeof value === "string" && ratioShape(value).ratio) return slot;
  }
  return null;
}

/** Python 的 round 是「四舍六入五成双」，节点跑的就是 Python：半分处不照着来会差一整个 multiple。 */
function roundHalfToEven(value: number): number {
  const floor = Math.floor(value);
  const rest = value - floor;
  if (rest > 0.5) return floor + 1;
  if (rest < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** 孤海「比例与分辨率」的自定义宽高那两个输入（中文键），以及英文名的那种写法。 */
const PIXEL_WIDTH_INPUTS = ["自定宽度", "custom_width", "自定义宽度"];
const PIXEL_HEIGHT_INPUTS = ["自定高度", "custom_height", "自定义高度"];

/**
 * 一对像素宽高槽：单位得是 px、名字认得出宽和高、挂在同一台节点上，缺一条都不算。
 * 认错的代价比认不出大——把别的数字当成宽度，报的出图尺寸就是编的。
 */
function customSizeSlots(
  template: CloneTemplate | null | undefined,
): { w: CloneSlot; h: CloneSlot } | null {
  const px = controlSlots(template).filter(
    (slot) => slot.kind === "number" && numberUnit(slot) === "px",
  );
  const w = px.find((slot) => PIXEL_WIDTH_INPUTS.includes(slot.input));
  const h = px.find((slot) => PIXEL_HEIGHT_INPUTS.includes(slot.input));
  if (!w || !h || w.node !== h.node) return null;
  return { w, h };
}

/**
 * 自定义宽高那一档的出图尺寸。
 *
 * 走的是节点那套账（Goohaitools-comfyui/nodes/比例与分辨率.py）：这一档不看模式也不看百万像素，
 * 宽度＝自定宽度、高度＝自定高度，ComfyUI 先按输入框自己的上下限夹一次，节点再各自按「倍数取整」
 * 就近取整（`max(multiple, round(v / multiple) * multiple)`）。倍数取整那条工作流里是 32，
 * 所以填 1500 出的是 1504——弹窗报 1500 就是骗人。
 * 这两个框只在比例选到「自定义宽高」时才是活的，所以可见性就是这一档的开关。
 */
function customPixelSize(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): TargetPixelSize | null {
  const pair = customSizeSlots(template);
  if (!pair) return null;
  if (!slotVisible(template, pair.w, controls) || !slotVisible(template, pair.h, controls)) {
    return null;
  }
  const side = (slot: CloneSlot): number => {
    const raw = Number(controls[slotKey(slot)] ?? slot.value);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    const low = typeof slot.min === "number" ? slot.min : 1;
    const high = typeof slot.max === "number" ? slot.max : Infinity;
    const clamped = Math.min(Math.max(raw, low), high);
    const multiple = Number(slot.multiple) > 0 ? Number(slot.multiple) : DEFAULT_PIXEL_MULTIPLE;
    return Math.max(multiple, roundHalfToEven(clamped / multiple) * multiple);
  };
  const w = side(pair.w);
  const h = side(pair.h);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return { w, h };
}

/**
 * 「这么点下去会出多大一张图」——把 ComfyUI 那台 ResolutionSelector 的算法在前端先跑一遍。
 *
 * 为什么前端自己算而不等后端回报：这一格答的是提交之前就该知道的事，而 width/height 是节点
 * 跑起来才有的产物。公式照抄 comfy_extras/nodes_resolution.py：总像素 = 百万像素 × 1024²，
 * 按宽高比开方得出比例因子，再各自对齐到 multiple 的最近倍数。两边吃的是同一份输入
 * （弹窗里挑的比例 + 那颗 MP），所以数字对得上。
 *
 * 只认「比例和百万像素挂在同一台节点上」那种：这正是 ResolutionSelector 的形状（一台节点出宽和高）。
 * 分开挂就说明这份工作流不是这一套算法，套同一个公式属于瞎猜，宁可不显示。
 * 云端那份没有百万像素（只有 2K 这类档位名）、局部重绘那条跟着原图走，都拿不到 null 之外的数。
 */
export function targetPixelSize(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): TargetPixelSize | null {
  // 自定义宽高那一档先答：那条分支压根不用下面的公式（没有比例、也没有百万像素），
  // 而且比例选项「自定义宽高」认不出宽高比，走到下面必然返回 null。
  const custom = customPixelSize(template, controls);
  if (custom) return custom;
  const ratioSlot = pickedRatioSlot(template, controls);
  if (!ratioSlot) return null;
  const ratio = ratioShape(String(controls[slotKey(ratioSlot)])).ratio;
  if (!ratio) return null;
  const mega = controlSlots(template).find(
    (slot) => slot.kind === "number"
      && slot.node === ratioSlot.node
      && (slot.input.toLowerCase() === "megapixels" || numberUnit(slot) === "MP")
      && slotVisible(template, slot, controls),
  );
  if (!mega) return null;
  const megapixels = Number(controls[slotKey(mega)] ?? mega.value);
  if (!Number.isFinite(megapixels) || megapixels <= 0) return null;
  const multiple = Number(mega.multiple) > 0 ? Number(mega.multiple) : DEFAULT_PIXEL_MULTIPLE;
  const scale = Math.sqrt((megapixels * 1024 * 1024) / (ratio.w * ratio.h));
  const w = roundHalfToEven((ratio.w * scale) / multiple) * multiple;
  const h = roundHalfToEven((ratio.h * scale) / multiple) * multiple;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return { w, h };
}

/** 展示用的那串字：算得出就写「1136×2024」，算不出给空串——没把握的那行就整个不排。 */
export function formatTargetSize(
  template: CloneTemplate | null | undefined,
  controls: Record<string, string | number>,
): string {
  const size = targetPixelSize(template, controls);
  return size ? `${size.w}×${size.h}` : "";
}

/** 一张参考图，外加生成当时记下的参考位（只有库里记的那份才有，见 defaultReferences）。 */
export type CloneSourceImage = ImageSummary & { slot?: string; kind?: string };

/**
 * 这份来源是怎么来的，弹窗据此决定要不要跟用户解释：
 * db＝生成当时记下的；file＝从成图自己的 workflow 认回来的（只有顺序，没有 slot）；
 * unrecorded＝这张是 AI 出的图，但参考图认不出来；""＝说不清（导入的照片、没带 workflow）。
 */
export type CloneSourceOrigin = "db" | "file" | "unrecorded" | "";

/**
 * 再次创作的来源：产出图当初喂的参考图（已按参考位顺序排好）。
 * dropped 是「当初喂过、如今在图库里认不出来」的张数，弹窗要如实说出来，不能默默少一张。
 */
export interface CloneSources {
  references: CloneSourceImage[];
  template_id: number | null;
  source_image_id: number | null;
  dropped: number;
  origin?: CloneSourceOrigin;
  /** 当初提交的那句提示词。音频（以及任何不带元数据的产出）只能从这里拿回来。 */
  prompt?: string;
  /** 附框当初的值，键是「节点.输入」。只用于当初那条工作流。 */
  slot_prompts?: Record<string, string>;
}

export const CLONE_SETTINGS_TAB = "再次创作";

// ---------- 接口 ----------

/** 被删掉的随包工作流：设置页「已隐藏的内置工作流」那一栏用它。 */
export type CloneHiddenBuiltin = { key: string; name: string; media_kind: string };

/** 角色资产：用户在自己盘上长期维护的那份人物设定文案，一键填进提示词框。 */
export type CharacterAsset = { path: string; text: string };

export const cloneApi = {
  templates(): Promise<{ items: CloneTemplate[] }> {
    return api.http<{ items: CloneTemplate[] }>("/api/clone/templates");
  },
  inspect(payload: { workflow?: unknown; path?: string }): Promise<CloneInspect> {
    return api.http<CloneInspect>("/api/clone/templates/inspect", { method: "POST", body: JSON.stringify(payload) });
  },
  create(payload: {
    name: string; workflow?: unknown; path?: string; slots?: CloneSlot[]; media_kind?: MediaKind;
  }): Promise<CloneTemplate> {
    return api.http<CloneTemplate>("/api/clone/templates", { method: "POST", body: JSON.stringify(payload) });
  },
  update(id: number, patch: {
    name?: string; workflow?: unknown; slots?: CloneSlot[]; is_active?: boolean; media_kind?: MediaKind;
  }): Promise<CloneTemplate> {
    return api.http<CloneTemplate>(`/api/clone/templates/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
  },
  remove(id: number): Promise<{ ok: boolean; deleted: number }> {
    return api.http<{ ok: boolean; deleted: number }>(`/api/clone/templates/${id}`, { method: "DELETE" });
  },
  /** 已隐藏的随包工作流。只认带 key 的条目：老后端没这个接口、测试里按前缀路由
      也可能把 /api/clone/templates 的答话一起给它，没 key 就不是隐藏项。 */
  hiddenTemplates(): Promise<CloneHiddenBuiltin[]> {
    return api.http<{ items?: CloneHiddenBuiltin[] }>("/api/clone/templates/hidden")
      .then((res) => (Array.isArray(res?.items)
        ? res.items.filter((one) => typeof one?.key === "string") : []));
  },
  /** 恢复一条被删掉的随包工作流：名字被占时后端回 409，话由它说。 */
  restoreHidden(key: string): Promise<{ ok: boolean; id: number; name: string }> {
    return api.http<{ ok: boolean; id: number; name: string }>(
      `/api/clone/templates/hidden/${encodeURIComponent(key)}/restore`, { method: "POST" });
  },
  /** 导出：把 JSON 文本交给调用方落盘，不新增上传接口。 */
  workflow(id: number): Promise<string> {
    return api.http<string>(`/api/clone/templates/${id}/workflow`);
  },
  /** 按存着的工作流重新检测槽位：导入时 ComfyUI 没开的话，比例/分辨率靠这个补回来。 */
  redetect(id: number): Promise<CloneTemplate> {
    return api.http<CloneTemplate>(`/api/clone/templates/${id}/redetect`, { method: "POST" });
  },
  nodes(id: number): Promise<CloneNodeOverview[]> {
    return api.http<{ nodes: CloneNodeOverview[] }>(`/api/clone/templates/${id}/nodes`).then((r) => r.nodes);
  },
  generate(body: GenerateRequest): Promise<CloneJob> {
    return api.http<CloneJob>("/api/clone/generate", { method: "POST", body: JSON.stringify(body) });
  },
  /** 反推历史：弹窗取最新一条中文提示词。走 clone 自己的接口层，省得把整个反推模块拖进这个弹窗。 */
  reverseHistory(id: number): Promise<{ items: { prompt_zh?: string | null }[] }> {
    return api.http<{ items: { prompt_zh?: string | null }[] }>(`/api/images/${id}/reverse-prompts?offset=0`);
  },
  detail(id: number): Promise<ImageDetail> {
    return api.http<ImageDetail>(`/api/images/${id}`);
  },
  /** 这张图当初喂了哪几张参考图。再次创作生成过的才有，没记过时 references 是空的。 */
  sources(id: number): Promise<CloneSources> {
    return api.http<CloneSources>(`/api/clone/sources/${id}`);
  },
  /**
   * 「角色资产」那颗按钮的数据源：读用户自己维护的那份人物设定文案。
   * 每次点都真发一次请求——文案在他手里改，缓存只会让他以为改了没生效。
   * 读不到时后端回 404，detail 里是说清了哪份文件读不了的话，这里不换说法。
   */
  characterAsset(): Promise<CharacterAsset> {
    return api.http<CharacterAsset>("/api/clone/character-asset");
  },
  currentJob(): Promise<CloneJob> {
    return api.http<CloneJob>("/api/clone/jobs/current");
  },
  cancelJob(): Promise<CloneJob> {
    return api.http<CloneJob>("/api/clone/jobs/current/cancel", { method: "POST" });
  },
  /**
   * 让 ComfyUI 把模型和显存交还给系统。放大专用：一批全跑完时在批尾打一次
   * （见 lib/upscale.ts），后端不认的时候只回 released=false，不抛错。
   */
  freeVram(): Promise<{ released?: boolean; reason?: string }> {
    return api.http<{ released?: boolean; reason?: string }>("/api/integrations/comfyui/free-vram", { method: "POST" });
  },
};

// ---------- 云端生成（RunningHub 收费模型 API）----------

/** 一条云端模型的声明。设置页三节、弹窗的参数面板、置灰判断都吃这一份，不各写一遍。 */
export interface CloudPresetItem {
  key: string;
  capability: MediaKind;
  capability_word: string;
  action_word: string;
  /** 这条快捷方式在清单里叫什么（图片API / 视频API / 音频API） */
  name: string;
  model_label: string;
  blurb: string;
  provider: string;
  provider_label: string;
  modes?: CloneMode[];
  ref_limits?: Partial<Record<RefKind, number>>;
  tags?: Partial<Record<RefKind, string>>;
  mentions?: boolean;
  slots?: CloneSlot[];
  controls?: Record<string, string | number>;
  /** false = 端点或字段还没实测过。界面上必须挂「待实测」，别让人以为是稳的。 */
  verified?: boolean;
  notes?: string[];
}

/**
 * 一家云端账号。**没有 api_key 这个字段**：后端只回 has_api_key。
 * 前端拿到什么就只可能显示什么——「读不回显」不是靠前端小心，是靠这里根本没有那个值。
 */
export interface CloudAccount {
  id: number;
  provider: string;
  provider_label: string;
  name: string;
  base_url: string;
  proxy_mode: string;
  proxy_label: string;
  enabled: boolean;
  has_api_key: boolean;
  /** "encrypted" = 落盘时走系统加密；其它值 = 只活在本进程，重启要重填 */
  key_persistence: string;
  /** 后端标的那一行 = 再次创作真正会用的那把 Key。界面跟着它说话，不按下标猜。 */
  is_shared?: boolean;
}

export interface CloudAvailability {
  available: boolean;
  reason: string;
}

/**
 * 一家的 Key 家在自己的表里（RunningHub 在云端账号表，MiniMax 在「模型API配置」那张卡上），
 * 整片云端那一句 availability 说不出「这一家现在还能不能用」。云端那一屏照这份把
 * Key 已清除的那几家藏起来。
 */
export interface CloudVendor {
  provider: string;
  label: string;
  available: boolean;
  /** 不能用时的那句原因，只进说明/悬停提示，不占版面。 */
  reason: string;
}

export interface CloudSpend {
  today_coins: number;
  month: string;
  counts: Partial<Record<MediaKind, number>>;
  month_coins: number;
  recent: {
    id: number; capability: string; model: string; state: string; state_label: string;
    cost_coins: number | null; estimated_coins: number | null; remote_task_id: string;
    error: string; created_at: string;
  }[];
}

/** 钱已经花了、产物还没落到图库的那些任务。「取回结果」那颗按钮就挂在这一列上。 */
export interface CloudPendingTask {
  id: number;
  job_id: string;
  capability: string;
  model: string;
  state: string;
  state_label: string;
  remote_task_id: string;
  cost_coins: number | null;
  error: string;
  created_at: string;
}

/** 两道花费闸，0 = 不限。云端没有总开关：填了 Key 就是愿意走这条路。 */
export interface CloudSettings {
  cloud_max_single_coins: number;
  cloud_max_daily_coins: number;
}

export interface CloudStatus extends CloudSettings {
  availability: CloudAvailability;
  /** 一家一条。**没这个字段就当一家都不藏**（老后端/读失败时别切掉人能用的路）。 */
  vendors?: CloudVendor[];
  accounts: CloudAccount[];
  presets: CloudPresetItem[];
  spend: CloudSpend;
  pending: CloudPendingTask[];
  seeded: boolean;
}

export interface CloudTestResult {
  ok: boolean;
  reason_code: string;
  message: string;
  remain_coins?: number | null;
}

export const cloudApi = {
  /** 设置页与弹窗共用的一眼：能不能用、差哪一步、账号、花费闸、待取回。 */
  status(): Promise<CloudStatus> {
    return api.http<CloudStatus>("/api/clone/cloud/status");
  },
  /** 只要「还没拿到产物」那几条：右侧栏每开一次队列取一次，别拉整份 status。 */
  pending(): Promise<{ items: CloudPendingTask[] }> {
    return api.http<{ items: CloudPendingTask[] }>("/api/clone/cloud/pending");
  },
  presets(): Promise<{ provider: string; provider_label: string; base_url: string; items: CloudPresetItem[] }> {
    return api.http("/api/clone/cloud/presets");
  },
  saveSettings(patch: Partial<CloudSettings>): Promise<CloudSettings> {
    return api.http<CloudSettings>("/api/clone/cloud/settings", { method: "PUT", body: JSON.stringify(patch) });
  },
  /** api_key 只写不读：不出现 = 不动，空串 = 清掉。回包里永远没有 key 本身。 */
  saveAccount(payload: {
    name?: string; api_key?: string; base_url?: string; proxy_mode?: string; enabled?: boolean;
  }, id?: number | null): Promise<CloudAccount> {
    const path = id ? `/api/clone/cloud/accounts/${id}` : "/api/clone/cloud/accounts";
    return api.http<CloudAccount>(path, { method: id ? "PATCH" : "POST", body: JSON.stringify(payload) });
  },
  removeAccount(id: number): Promise<{ ok: boolean; deleted: number }> {
    return api.http(`/api/clone/cloud/accounts/${id}`, { method: "DELETE" });
  },
  testAccount(id: number): Promise<CloudTestResult> {
    return api.http<CloudTestResult>(`/api/clone/cloud/accounts/${id}/test`, { method: "POST" });
  },
  /** 官方价格预估。拿不到后端回 coins: null——宁可不说价，也不显示一个自己乘出来的假数。 */
  estimate(payload: { template_id: number; prompt?: string; controls?: Record<string, string | number> }):
    Promise<{ coins: number | null; raw?: unknown; mode: string }> {
    return api.http("/api/clone/cloud/estimate", { method: "POST", body: JSON.stringify(payload) });
  },
  refetch(taskId: number): Promise<{ task_id: number; image_ids: number[]; outputs: CloneOutput[]; count: number; cost_coins: number | null }> {
    return api.http(`/api/clone/cloud/tasks/${taskId}/refetch`, { method: "POST" });
  },
  /** 删掉了那三条 API 快捷方式想再要回来。账号与 Key 一个都不动。 */
  syncTemplates(): Promise<{ ok: boolean; created: number; updated: number }> {
    return api.http("/api/clone/cloud/templates/sync", { method: "POST" });
  },
};

/** RH币说法统一：小数只留两位，整数不带小数点，null 说「没测出来」而不说 0。 */
export function coinsLabel(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "未实测";
  const num = Number(value);
  return `${Number.isInteger(num) ? num : num.toFixed(2)} RH币`;
}

/** 后端错误统一是 {detail:"中文"}；没有 detail 时退回 message，绝不显示 undefined。 */
export function cloneError(error: unknown): string {
  const withDetail = error as { detail?: string; message?: string };
  return withDetail?.detail || withDetail?.message || "操作失败，请确认图库后端正在运行。";
}


/* ── @ 引用素材 ──────────────────────────────────────────────────────
   提示词里打 @ 就能指着参考图说话（@图片1 换衣服，@图片2 借姿势）。
   这里只放纯逻辑：命中判断、候选列表、插入文本、光标测位。
   弹窗那边只管「什么时候弹、弹在哪儿」，这几件事全部可单测。 */

/* ── 点产出图 → 直接和原图对比 ───────────────────────────────────────
   Lightbox 的对比条件是「正好两张被选中」，所以点弹窗里的产出图要做的是
   把「原图 + 产出图」这两张一起选中，再让 Lightbox 打开。
   前提是两张都还在当前列表里（筛选、翻页都可能把原图挪出去）：
   少一张就别硬凑对比，交回调用方退回「只选中产出图」。 */

export function comparePair(sourceId: number | null | undefined, producedId: number, feedIds: number[]): number[] | null {
  if (!sourceId || sourceId === producedId) return null;
  return feedIds.includes(sourceId) && feedIds.includes(producedId) ? [sourceId, producedId] : null;
}


export interface MentionToken { start: number; end: number; query: string }

/**
 * caret 前面是不是一个还没打完的 @token。
 * 查询串只收「汉字 / 字母 / 数字 / _ / -」，长度上限 32：
 * 中文逗号句号不是 \s，只用「遇空格才收」的话，打完「@图片1，一镜到底」菜单会一直挂着。
 */
export function mentionToken(text: string, caret: number): MentionToken | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  const hit = /@([\u4e00-\u9fff\w-]{0,32})$/.exec(before);
  if (!hit) return null;
  return { start: before.length - hit[0].length, end: before.length, query: hit[1] };
}

export interface MentionItem {
  key: string;
  /** 菜单上显示的「图片N / 音频N / 视频N」，跟参考条上的编号一字不差 */
  label: string;
  /** 真正写进提示词的文本：图片工作流是 @图片N，H3 视频工作流是 <Picture 1> */
  insert: string;
  kind: RefKind;
  filename: string;
  thumb: string;
  /** true = 「再从图库挂一张」那条动作，不是一张已经存在的图 */
  add: boolean;
}

/**
 * 写进提示词的引用文本。
 *
 * 图片那条链路一个字不改：Qwen 的工作流里 @图片N 是提示词自己写的记号，
 * 模型读的就是这两个字符加编号。H3 不认这个——它在自己拼上下文时用的是
 * "<Picture 1>: "（comfy/text_encoders/minimax.py），提示词里只有写成同样的
 * 尖括号标签，模型才知道「Picture 1」指的是第 1 张参考图，写 @图片1 就是一行普通文字。
 */
export function mentionInsertText(
  cell: RefCell,
  mediaKind: MediaKind | undefined,
  cloud = false,
): string {
  // 云端插什么标签是模型 spec 说的事（Seedream 认「图1」这种自然语言，Seedance 认 @Image 1，
  // TTS 什么都不认），前端不猜：后端给什么插什么，给空串就是「这一族别插标签」。
  if (cloud) return cell.tag ?? "";
  if (mediaKind !== "video") return `@${cell.label}`;
  return cell.tag || refTag((cell.kind ?? "image") as RefKind, cell.ordinal ?? 1);
}

/**
 * 这条配方认不认 @ 引用标签。
 *
 * 不认的话弹窗连那层菜单都不该弹——插进去一段模型看不懂的尖括号，
 * 对 TTS 更是直接把标签念进台词里。本机的老规则：一律认（@图片N 是提示词自己的记号）。
 */
export function mentionsTags(template: CloneTemplate | null | undefined): boolean {
  if (!isCloudTemplate(template)) return true;
  return template?.cloud?.mentions !== false;
}

/**
 * 「@」菜单末尾那颗「再去挂一份」的文案。它指向的是第一个空着的格子，那一格可能是音频也可能是视频，
 * 量词与名词必须跟着那一族走——音频位空着时菜单上还写着「再挂一张参考图」，用户会以为点进去挑的是图。
 */
export function mentionAddLabel(kind: RefKind): string {
  if (kind === "image") return "从图库再挂一张参考图";
  return `从图库再挂一${REF_KIND_COUNTERS[kind]}参考${REF_KIND_NAMES[kind]}`;
}

const mentionNorm = (value: string) => value.toLowerCase().replace(/[^0-9a-z\u4e00-\u9fff]/g, "");

/** 「图2」「图片2」「2」都命中图片2；文件名也搜——只记得画面不记得编号的时候用得上。 */
export function matchMention(label: string, filename: string, query: string): boolean {
  const q = mentionNorm(query);
  if (!q) return true;
  if (mentionNorm(label).includes(q) || mentionNorm(filename).includes(q)) return true;
  const digits = q.replace(/\D/g, "");
  const tail = /(\d+)$/.exec(label)?.[1] ?? "";
  return Boolean(digits) && digits === tail;
}

/**
 * 菜单 = 已经挂上参考位的图（图片N + 文件名）+ 末尾一条「再从图库挂一张」。
 * 只有挂进参考位的图才值得 @：模型看得见的是那几张，没挂上来的图 @ 了也是空话。
 */
export function mentionItems(
  cells: RefCell[],
  refs: Record<string, ImageSummary | null>,
  query = "",
  mediaKind: MediaKind | undefined = "image",
  cloud = false,
): MentionItem[] {
  if (!cells.length) return [];
  // 不认标签的模型（云端 TTS）：整个 @ 菜单没有能插的东西，直接不给弹
  if (cloud) {
    const usable = cells.filter((cell) => refs[cell.key] && mentionInsertText(cell, mediaKind, true));
    if (!usable.length) return [];
  }
  const filled: MentionItem[] = cells
    .filter((cell) => refs[cell.key])
    .map((cell) => {
      const picked = refs[cell.key];
      return {
        key: cell.key,
        label: cell.label,
        insert: mentionInsertText(cell, mediaKind, cloud),
        kind: (cell.kind ?? "image") as RefKind,
        filename: picked?.filename ?? "",
        thumb: picked?.thumbnail_url || picked?.original_url || "",
        add: false,
      };
    });
  const items = query ? filled.filter((item) => matchMention(item.label, item.filename, query)) : filled;
  const room = cells.find((cell) => !refs[cell.key]);
  if (room) {
    items.push({
      key: room.key, label: "", insert: "", kind: (room.kind ?? "image") as RefKind,
      filename: "", thumb: "", add: true,
    });
  }
  return items;
}

/**
 * 把 caret 前那段 @xxx 换成引用文本，后面补一个空格，光标停在空格后面接着打字。
 * 传进来的已经是最终文本（@图片1 或 <Picture 1>），这里不再自己拼 @。
 */
export function applyMention(
  text: string,
  token: MentionToken,
  labelOrInsert: string,
): { text: string; caret: number } {
  const inserted = labelOrInsert.startsWith("@") || labelOrInsert.startsWith("<")
    ? labelOrInsert
    : `@${labelOrInsert}`;
  const withSpace = `${inserted} `;
  return {
    text: text.slice(0, token.start) + withSpace + text.slice(token.end),
    caret: token.start + withSpace.length,
  };
}

export interface CaretBox { left: number; top: number; height: number }

const CARET_STYLE_PROPS = [
  "boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight",
  "textTransform", "textIndent", "whiteSpace", "wordBreak",
];

/**
 * 光标在 textarea 里的像素位置：抄一份同样式的隐形 div，量光标处那个 span 的 rect。
 * 没有布局引擎（happy-dom）时所有 rect 都是 0，菜单退回框子左上角，不炸就行。
 */
export function caretCoordinates(el: HTMLTextAreaElement, position: number): CaretBox {
  const fallback: CaretBox = { left: 0, top: 0, height: 20 };
  const host = el.parentElement;
  if (!host || typeof window === "undefined") return fallback;
  const kebab = (name: string) => name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
  let mirror: HTMLDivElement | null = null;
  try {
    const computed = window.getComputedStyle(el);
    const lineHeight = Number.parseFloat(computed.lineHeight) || Number.parseFloat(computed.fontSize) * 1.5 || 20;
    const value = el.value;
    const at = Math.max(0, Math.min(position, value.length));
    mirror = document.createElement("div");
    mirror.style.position = "absolute";
    mirror.style.top = "0";
    mirror.style.left = "0";
    mirror.style.visibility = "hidden";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.wordBreak = "break-word";
    mirror.style.overflow = "hidden";
    for (const prop of CARET_STYLE_PROPS) mirror.style.setProperty(kebab(prop), computed.getPropertyValue(kebab(prop)));
    mirror.textContent = value.slice(0, at);
    const marker = document.createElement("span");
    marker.textContent = value.slice(at) || ".";
    mirror.appendChild(marker);
    host.appendChild(mirror);
    const markerBox = marker.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { left: markerBox.left - box.left, top: markerBox.top - box.top - el.scrollTop, height: lineHeight };
  } catch {
    return fallback;
  } finally {
    mirror?.remove();
  }
}

export interface PromptChunk { text: string; mention: boolean }

/**
 * 把提示词切成「普通文字 / @图片N 引用」两段一类，喂给输入框背后的高亮遮罩。
 * 只认 @图片N 和 @图N（@ 后面必须紧跟数字）——邮箱、@谁谁 这类不点亮，免得满屏红。
 * 结尾是换行时补一个零宽字符：textarea 会为此多画一行，遮罩少一行的话滚到底就错位。
 */
export function mentionChunks(text: string): PromptChunk[] {
  const chunks: PromptChunk[] = [];
  // @图片N（图片工作流）与 <Picture 1> / <Audio 2> / <Video 1>（H3）都算引用，
  // 遮罩高亮必须跟插入的文本一致，否则插进去的东西在输入框里成了普通字。
  const re = /@(?:图片|图|音频|音|视频|片)\d+|<(?:Picture|Audio|Video)\s*\d+>/gi;
  let cursor = 0;
  let hit = re.exec(text);
  while (hit) {
    if (hit.index > cursor) chunks.push({ text: text.slice(cursor, hit.index), mention: false });
    chunks.push({ text: hit[0], mention: true });
    cursor = hit.index + hit[0].length;
    hit = re.exec(text);
  }
  const rest = text.slice(cursor) + (text.endsWith("\n") ? "\u200b" : "");
  if (rest) chunks.push({ text: rest, mention: false });
  return chunks;
}
