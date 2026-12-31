import { get, writable } from "svelte/store";
import { http } from "./api";
import { reverseSettings } from "./reverse-prompts";
import type { ReverseSettings } from "./reverse-prompts";

/**
 * 反推指令库：反推面板那一排胶囊背后的条目。
 *
 * 为什么不再是设置页里那一条「反推指令」：苏醒要的是「随时换一种反推思路」——只看风格、
 * 图片还原、还是拿它另起一张。以前每换一次都要回设置页把整段话重打一遍，改完还得记得改回来；
 * 现在面板上点一颗就换，全局只剩「上次用的是哪一条」这一件事要记。
 *
 * 四套内置（style_only / subject_only / faithful / creative）的正文真源在后端 reverse_instructions.py，
 * 这边只认它们的 builtin_key：名字会被改，key 不会。
 */
export interface ReverseInstruction {
  id: number;
  name: string;
  note: string;
  instruction: string;
  builtin_key: string | null;
  is_builtin: boolean;
  is_default: boolean;
  /** 内置才有：出厂的名字 / 说明 / 正文，管理弹窗那颗「恢复默认」就地取用，不再打第二次接口。 */
  default_name: string | null;
  default_note: string | null;
  default_instruction: string | null;
  created_at: string;
}
export interface ReverseInstructionDraft { name: string; note?: string; instruction: string }

export const INSTRUCTION_NAME_MAX = 60;
export const INSTRUCTION_NOTE_MAX = 200;
export const INSTRUCTION_TEXT_MAX = 12000;

/** 面板上那四颗胶囊的固定顺序（后端建库也是这个顺序，但 id 会随删建变化，顺序不能跟着跳）。 */
export const BUILTIN_ORDER = ["style_only", "subject_only", "faithful", "creative"];
/** 记住的那条被删了、或者库里什么都没记住时的落点：图片还原＝升级前那条单一指令的接班人。 */
export const FALLBACK_BUILTIN = "faithful";

export const reverseInstructions = writable<ReverseInstruction[]>([]);
/** 面板上次用的那颗（= 下次的默认）。它是偏好，存在服务端，不用 localStorage 另起一份。 */
export const reverseInstructionDefaultId = writable<number | null>(null);

export const reverseInstructionApi = {
  list: () => http<{ items: ReverseInstruction[] }>("/api/reverse-prompt-instructions"),
  create: (draft: ReverseInstructionDraft) =>
    http<ReverseInstruction>("/api/reverse-prompt-instructions", { method: "POST", body: JSON.stringify(draft) }),
  update: (id: number, patch: Partial<ReverseInstructionDraft>) =>
    http<ReverseInstruction>(`/api/reverse-prompt-instructions/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  remove: (id: number) =>
    http<{ deleted: number; default_id: number | null }>(`/api/reverse-prompt-instructions/${id}`, { method: "DELETE" }),
  restoreDefault: (id: number) =>
    http<ReverseInstruction>(`/api/reverse-prompt-instructions/${id}/restore-default`, { method: "POST" }),
  /**
   * 只发这一条字段。偏好接口是补丁式的（后端按 model_fields_set 决定改哪一列），
   * 要是这里把整个 ReverseSettings 回传，面板每点一次胶囊就顺手把默认服务商覆写一遍。
   */
  remember: (id: number | null) =>
    http<ReverseSettings>("/api/reverse-prompt-settings", {
      method: "PUT",
      body: JSON.stringify({ default_instruction_id: id }),
    }),
};

let loading: Promise<ReverseInstruction[]> | null = null;
/** 清单只拉一次：面板每次换图重挂载、弹窗每次打开都去问一遍后端没有意义。 */
export function loadReverseInstructions(force = false): Promise<ReverseInstruction[]> {
  const cached = get(reverseInstructions);
  if (!force && cached.length) return Promise.resolve(cached);
  if (!force && loading) return loading;
  loading = reverseInstructionApi.list().then((result) => {
    // 形状不对就当清单是空的。这是一个全局 store：塞进去一个 undefined，之后每次渲染都会
    // 在跟这次请求毫不相干的地方炸（测试里 http 桩对未知路径回 [] 时就是这个形状）。
    const items = Array.isArray(result?.items) ? result.items : [];
    reverseInstructions.set(items);
    const picked = items.find((item) => item.is_default);
    reverseInstructionDefaultId.set(picked ? picked.id : null);
    loading = null;
    return items;
  }).catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** 内置那四颗按固定顺序排；库里顺序变了（改过名字、恢复默认）面板也不该跟着跳。 */
export function builtinInstructions(list: readonly ReverseInstruction[]): ReverseInstruction[] {
  return BUILTIN_ORDER.map((key) => list.find((item) => item.builtin_key === key)).filter(
    (item): item is ReverseInstruction => Boolean(item),
  );
}
/** 自建的按建的时间排（后端交回来就是 id 序），面板收在「更多」里。 */
export function customInstructions(list: readonly ReverseInstruction[]): ReverseInstruction[] {
  return list.filter((item) => !item.is_builtin);
}

/**
 * 面板该用哪一条：记住的那颗还在就用它，不在就落「图片还原」，再不行落清单第一条。
 * 落点算在一处：面板和后端 resolve() 的口径一致（后端是 faithful → 第一条）。
 */
export function resolveInstruction(list: readonly ReverseInstruction[], remembered: number | null): ReverseInstruction | null {
  return (
    list.find((item) => item.id === remembered)
    ?? list.find((item) => item.builtin_key === FALLBACK_BUILTIN)
    ?? list[0]
    ?? null
  );
}

/** 挑中一颗：本地立刻生效，再写回服务端。写回失败由调用方把错话说出来，不悄悄回滚选择。 */
export async function rememberInstruction(id: number): Promise<void> {
  const settings = await reverseInstructionApi.remember(id);
  reverseInstructionDefaultId.set(id);
  reverseSettings.update((current) => (current ? { ...current, ...settings } : settings));
}

/** 名字唯一：胶囊和历史版本都靠名字认「这一版是怎么来的」，两条同名等于让人猜点哪颗。 */
export function instructionNameError(name: string, others: readonly string[]): string {
  const value = name.trim();
  if (!value) return "给这条指令起个名字";
  if (value.length > INSTRUCTION_NAME_MAX) return `名字最长 ${INSTRUCTION_NAME_MAX} 个字，胶囊上摆不下更长的`;
  if (others.some((item) => item.trim() === value)) return "已经有这样一条反推指令了，换一个名字";
  return "";
}

export function instructionNoteError(note: string): string {
  return note.trim().length > INSTRUCTION_NOTE_MAX ? `说明最长 ${INSTRUCTION_NOTE_MAX} 个字` : "";
}

export function instructionTextError(text: string): string {
  const value = text.trim();
  if (!value) return "指令正文不能为空";
  if (value.length > INSTRUCTION_TEXT_MAX) return `指令正文最长 ${INSTRUCTION_TEXT_MAX} 字，参考资料请先精简再贴`;
  return "";
}

/** 胶囊上的名字太长按宽度截断，完整名字与说明走 title。 */
export function shortInstructionName(name: string, max = 8): string {
  return name.length <= max ? name : name.slice(0, max) + "…";
}
