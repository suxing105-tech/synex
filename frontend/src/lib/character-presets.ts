/**
 * 预设提示词的前端这一侧：接口、store，和「这一次该填哪一条」这件事的判断。
 *
 * 为什么单独一个模块：那颗「预设提示词」要的东西（清单、哪一条是默认、这次填哪条）不该
 * 再往 CloneModal 里堆——它已经四千行了；这些逻辑不挂 DOM，能直接单测。
 *
 * 手感（2026-12-28 改了三次，最终是这样）：点那颗钮出一屏清单，挑一条就填那一条，
 * 挑中的顺带成为默认，也就是下次清单里亮着的那条。库里的名字还叫 character_preset，
 * 那是它第一版「一份角色资产文件」留下的——名字不改，改一次要连着动表名和六个接口，
 * 换来的只有 diff。界面上一律写「预设提示词」。
 */
import { writable } from "svelte/store";
import { http } from "./api";

/** 名字的上限。与后端 character_presets.MAX_NAME 同一个数，改一处要改两处。 */
export const PRESET_NAME_MAX = 40;

/**
 * 「从文件导入」接哪些文件（2026-12-28 苏醒：「从文件导入，能直接可以在本地找 txt 文件
 * 或者 md 文件吗」）。后端 character_presets.IMPORT_SUFFIXES 是同一份名单，加一档两处一起改。
 *
 * 为什么前端也要拦一道：拦在这里是按扩展名判断，挑错了当场就一句话；等交上去才被打回，
 * 等于先把两 MB 传一趟再告诉他「这不是 txt」。
 */
export const PRESET_IMPORT_SUFFIXES = [".txt", ".md", ".markdown"];

/** 文件选择框的 accept 值：系统对话框里默认只看得到这几类（他还是能切「所有文件」，那一刀后端补）。 */
export const PRESET_IMPORT_ACCEPT = PRESET_IMPORT_SUFFIXES.join(",");

/**
 * 「不绑定」这一档的值：挑这条预设时根本不碰出图比例那一格。
 *
 * 为什么要有这一档（2026-12-28 苏醒：「按钮下拉可以选不同比例绑定」）：比例一旦由预设代发，
 * 就得同时能说「这条不管比例」。他完全可能有一条只改说法、不想动档位的预设。
 */
export const PRESET_RATIO_NONE = "";

/**
 * 服务器没回 ratio 时按哪一档算。
 *
 * 「挑一条预设就切 4:3」在 0.2.62 就发出去了，接口被旧版本截断时退到那一版的行为，
 * 比退到「不动比例」更不容易让人觉得功能是坏的。
 */
export const PRESET_RATIO_FALLBACK = "4:3";

/**
 * 能绑的档位：常用横竖两对 + 方形 + 电影宽幅。
 *
 * 为什么不从当前工作流取档：一条预设说的是「他打算怎么出这张图」，跟他此刻选的是哪条工作流
 * 无关；真到填的时候那一档在这条工作流里有没有，由 clone.ts 的 ratioOptionFor 判——
 * 没有就静默不动，绝不替工作流发明一档。
 */
export const PRESET_RATIO_CHOICES = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"];

export interface CharacterPreset {
  id: number;
  name: string;
  text: string;
  /** 挑这条预设时把出图比例切到哪一档；空串＝不绑定（见 PRESET_RATIO_NONE） */
  ratio: string;
  /** manual＝他在管理弹窗里写的，file＝从那份 txt 导进来的 */
  source: "manual" | "file";
  sort: number;
  created_at: string;
  updated_at: string;
}

export interface CharacterPresetDraft {
  name?: string;
  text?: string;
  ratio?: string;
}

export interface CharacterPresetList {
  items: CharacterPreset[];
  /** 那颗钮的下拉清单里亮着哪一条。null = 清单是空的 */
  default_id: number | null;
  /** 「从文件重新导入」认的那份文件——路径要写在按钮上，不能让人猜导的是哪一份 */
  file_path: string;
}

const json = (method: string, payload: unknown) => ({ method, body: JSON.stringify(payload) });

const presetPath = (id: number) => "/api/clone/character-presets/" + id;

export const characterPresetsApi = {
  list: () => http<CharacterPresetList>("/api/clone/character-presets"),
  create: (draft: CharacterPresetDraft) =>
    http<CharacterPreset>("/api/clone/character-presets", json("POST", draft)),
  update: (id: number, draft: CharacterPresetDraft) =>
    http<CharacterPreset>(presetPath(id), json("PATCH", draft)),
  remove: (id: number) => http<{ deleted: number }>(presetPath(id), { method: "DELETE" }),
  /** 左键那颗钮下次填哪一条。给 null 时后端退回清单第一条 */
  setDefault: (presetId: number | null) =>
    http<{ default_id: number | null }>(
      "/api/clone/character-presets/default",
      json("PUT", { preset_id: presetId }),
    ),
  /**
   * 他在文件选择框里挑的那一份 → 一条新预设。交上去的是文件名 + 内容 base64。
   *
   * 两件事刻意不做：① 不交路径——接口一开口收路径就是「读本机任意文件」的口子（口径同后端
   * import-file 那段注释），而文件框里挑了哪一份只有界面知道；② 不在这里解编码——记事本
   * 「另存为 ANSI」那份是 GBK，前端 file.text() 只认 UTF-8，一句下去就是一堆问号，
   * utf-8-sig / gbk / big5 那三试在后端只有一处（skill_packages.read_text_bytes）。
   */
  importPicked: (payload: { name: string; data: string }) =>
    http<{ imported: CharacterPreset; name: string }>(
      "/api/clone/character-presets/import-text",
      json("POST", payload),
    ),
};

export const characterPresets = writable<CharacterPreset[]>([]);
export const characterPresetDefaultId = writable<number | null>(null);
export const characterPresetFilePath = writable<string>("");

let snapshotItems: CharacterPreset[] = [];
let snapshotDefault: number | null = null;
let snapshotPath = "";
characterPresets.subscribe((value) => {
  snapshotItems = value;
});
characterPresetDefaultId.subscribe((value) => {
  snapshotDefault = value;
});
characterPresetFilePath.subscribe((value) => {
  snapshotPath = value;
});

let loaded = false;
let pending: Promise<CharacterPresetList> | null = null;

function applyList(list: CharacterPresetList): CharacterPresetList {
  const items = Array.isArray(list?.items) ? list.items : [];
  characterPresets.set(items);
  characterPresetDefaultId.set(typeof list?.default_id === "number" ? list.default_id : null);
  characterPresetFilePath.set(typeof list?.file_path === "string" ? list.file_path : "");
  return { items, default_id: snapshotDefault, file_path: snapshotPath };
}

/**
 * 拉一次清单。同一时刻只允许有一个在飞的请求。
 *
 * 左键、右键、管理弹窗三处都会要清单，一次点击里可能连着要两次；不去重的话两份回来的
 * 清单会先后写进 store，后写的要是先发出去的那一份，新的就被旧的盖掉了。
 */
export function loadCharacterPresets(force = false): Promise<CharacterPresetList> {
  if (loaded && !force) {
    return Promise.resolve({ items: snapshotItems, default_id: snapshotDefault, file_path: snapshotPath });
  }
  if (pending) return pending;
  pending = characterPresetsApi
    .list()
    .then((list) => {
      loaded = true;
      return applyList(list);
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** 关掉再次创作弹窗时不清（清单不大，下次开还要用）；换库、退出登录那种整站重置才调它。 */
export function resetCharacterPresets(): void {
  loaded = false;
  pending = null;
  characterPresets.set([]);
  characterPresetDefaultId.set(null);
  characterPresetFilePath.set("");
}

/**
 * 把某一条设成默认：先写本地再回读。
 *
 * 菜单点下去到接口回来之间那几毫秒，高亮就该已经在新那条上——等回读才动的话，菜单已经
 * 关了，人看不出自己刚才点的那条到底生效没有。
 */
export async function choosePresetAsDefault(presetId: number | null): Promise<number | null> {
  characterPresetDefaultId.set(presetId);
  const saved = await characterPresetsApi.setDefault(presetId);
  const next = typeof saved?.default_id === "number" ? saved.default_id : null;
  characterPresetDefaultId.set(next);
  return next;
}

/**
 * 这一次左键该填哪一条：默认那条；默认丢了（被删掉、或老数据里根本没设过）退清单第一条。
 *
 * 退第一条不是随手兜底：后端删掉默认那条时会把默认交给剩下的第一条，所以「默认为空但
 * 清单里有东西」只剩两种来路——刚导完还没设，或者接口被旧版本截断。那种时候让人点一颗
 * 没反应的按钮，比填进去一段他立刻看得出不对的话更糟。
 */
export function presetToInsert(
  items: CharacterPreset[],
  defaultId: number | null,
): CharacterPreset | null {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return null;
  return list.find((item) => item.id === defaultId) ?? list[0];
}

/**
 * 管理弹窗里名字那一格的即时提示。空、超长、同名之外的事后端说了算，这里不抢它的说法。
 * 返回空串＝这一格现在能提交。
 */
export function presetNameError(name: string, others: string[]): string {
  const value = String(name ?? "").trim();
  if (!value) return "先给它起个名字";
  if (value.length > PRESET_NAME_MAX) return "名字最长 " + PRESET_NAME_MAX + " 个字";
  if (others.some((other) => other.trim() === value)) return "已经有这样一条预设了，换一个名字";
  return "";
}

/** 正文那一格现在能不能存：只判「空」这一件，长度的话由后端说，两处不各说一遍。 */
export function presetTextError(text: string): string {
  return String(text ?? "").trim() ? "" : "正文不能为空";
}

/**
 * 这一条要切到哪个比例：原样交出，空串就是不绑定。
 *
 * 只有「服务器压根没回这个字段」才用兜底值——那种时候按 0.2.62 的行为切 4:3。
 * 空串是他说过的「不绑定」，不许当成缺失值盖回去。
 */
export function presetRatioOf(preset: Pick<CharacterPreset, "ratio"> | null | undefined): string {
  if (!preset || typeof preset.ratio !== "string") return PRESET_RATIO_FALLBACK;
  return preset.ratio.trim();
}

/** 那颗钮上写的字：绑着就报档位，没绑就说不绑定，不留一颗看不出此刻是什么状态的钮。 */
export function presetRatioLabel(ratio: string): string {
  return ratio ? "尺寸比例 " + ratio : "尺寸比例 不绑定";
}

/** 清单里那条的字数读数：超过一千按千字报，四位数堆在清单里读不出粗细。 */
export function presetSizeLabel(text: string): string {
  const length = String(text ?? "").trim().length;
  if (!length) return "空";
  if (length < 1000) return length + " 字";
  return (Math.round(length / 100) / 10).toFixed(1) + "k 字";
}

/**
 * base64 每次喂多少字节。两个约束叠在一起：
 * - 一次 String.fromCharCode 铺几万个参数会把调用栈撑爆，所以不能整份一次过；
 * - 必须是 3 的倍数——不是的话每一块末尾都带一个 "=" 补位，拼起来的串 Node/浏览器解到
 *   第一个补位就停了。4097 字节的文件在 4096 那一档实测少一截，就是这么丢的。
 */
const BASE64_CHUNK = 4095;

/** 字节 → base64 字符串。分块走，一份两千字的中文设定也要走同一条路。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += BASE64_CHUNK) {
    const slice = bytes.subarray(at, at + BASE64_CHUNK);
    parts.push(btoa(String.fromCharCode.apply(null, slice as unknown as number[])));
  }
  return parts.join("");
}

/** 文件选择框的扩展名预检。返回空串＝可以交上去。 */
export function presetFileError(name: string): string {
  const lower = String(name ?? "").toLowerCase();
  return PRESET_IMPORT_SUFFIXES.some((suffix) => lower.endsWith(suffix))
    ? ""
    : "只能导入 .txt 或 .md 文件";
}

/** 一份文件 → 接口要的那两样。内容只按字节交，一个字都不在这里解。 */
export async function presetFilePayload(file: File): Promise<{ name: string; data: string }> {
  return { name: file.name, data: bytesToBase64(new Uint8Array(await file.arrayBuffer())) };
}
