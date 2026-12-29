import { writable } from "svelte/store";
import { http } from "./api";

export interface ProviderModel { id: string; label: string; recommended: boolean }
/**
 * 一家预设服务商。两个字段决定界面长什么样：
 * - credential_scope "cloud" = 这把 Key 的家在「RunningHub 云端生成」那条账号里，
 *   这条模型配置不另存一份（RunningHub 一把 Key 走天下，存两份迟早对不上）；
 * - models_dynamic = 模型清单由服务商自己报（下面 configModels），代码里不抄一份会过期的表。
 */
export interface ProviderPreset {
  id: string; name: string; base_url: string; models: ProviderModel[]; default_timeout: number; note?: string;
  credential_scope?: string; models_dynamic?: boolean;
  /** 只有共用 Key 那几家带：那把 Key 存了没有。是布尔，永远不是 Key 本身。 */
  shared_has_key?: boolean;
  /** 这家真接了哪几路（text=反推，image/video/audio=云端收费模型）。卡片区按它过滤，不靠前端猜。 */
  capabilities?: string[];
  /** 有第二把 Key（工作流·消费级-会员）的那家为 true；回前端的同样只有「有没有」。 */
  workflow_key?: boolean;
  shared_has_workflow_key?: boolean;
  /** 厂商控制台外链。没确认过的家留空，界面就不画那颗按钮。 */
  console_url?: string;
}
/** 一家报回来的模型清单。hidden 是「这家还报了几个没列进反推这一列」——只有现拉那条会给。 */
export interface ProviderModelList { models: ProviderModel[]; source: string; reason: string; hidden?: number }
/**
 * 一条服务商配置 = 这一家的地址 + 这把 Key，仅此而已。
 * model 是「这一家当前用哪个模型」，空串＝还没挑过。挑模型的入口在反推面板的模型下拉里，
 * 不在设置页——存 Key 不需要先决定用哪个脑子。
 */
export interface ModelConfig {
  id: number; name: string; base_url: string; model: string; timeout: number;
  /** 后端把「手动填写」那一条的 provider 存成 NULL；进 modelConfigs 时统一成 "custom"（见 CUSTOM_PROVIDER）。 */
  provider: string | null; has_api_key: boolean; key_persistence: "encrypted" | "session";
  /** 用于反推面板筛选：旧后端未返回时按文本/视觉配置兼容处理。 */
  capabilities?: string[];
}
export type ModelDraft = {
  name?: string; base_url?: string;
  /** 可以不带：存 Key 不需要先挑模型，不带＝这条配置的模型还没定。 */
  model?: string; timeout?: number;
  provider?: string | null; api_key?: string; config_id?: number;
  /** RunningHub 的第二把（工作流·消费级）。只有那一家能带，落进云端账号另一列。 */
  workflow_api_key?: string;
};
/**
 * 反推这一侧只有两条偏好：默认服务商 + 面板上次用的那条反推指令。
 *
 * 0.2.65 起 instruction / default_instruction 两个字段没了：指令搬进 reverse_instructions
 * 那张表（见 lib/reverse-instructions.ts），偏好这里只留「用哪一条」这根指针。
 */
export interface ReverseSettings { default_model_id: number | null; default_instruction_id: number | null }
export interface ReverseRecord {
  id: number; image_id: number; prompt_zh: string; prompt_en: string; raw_text: string;
  status: "complete" | "unstructured"; source: "generated" | "edited"; parent_id: number | null;
  model_name: string; model: string; instruction: string; fingerprint: string; created_at: string; image_changed?: boolean;
  /** 这一版是用哪条反推指令跑出来的。升级前那批版本确实没记，读出来是 null / 空串。 */
  instruction_id?: number | null; instruction_name?: string;
}
export interface History { items: ReverseRecord[]; total: number; running: boolean }
const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });
export const reverseApi = {
  models: () => http<ModelConfig[]>("/api/model-configs"),
  providers: () => http<ProviderPreset[]>("/api/model-providers"),
  saveModel: (draft: ModelDraft, id?: number) => http<ModelConfig>(`/api/model-configs${id ? `/${id}` : ""}`, json(id ? "PATCH" : "POST", draft)),
  deleteModel: (id: number) => http(`/api/model-configs/${id}`, { method: "DELETE" }),
  /** 即时拿掉一条配置自带的 Key：别的字段一个字不动，也不用先把表单填全。 */
  clearModelKey: (id: number) => http<ModelConfig>(`/api/model-configs/${id}/key`, { method: "DELETE" }),
  /** 即时拿掉共用那把 Key（或工作流那把），从它真正的家——云端那一行账号。回的只有布尔。 */
  clearProviderKey: (provider: string, kind: "model" | "workflow" = "model") =>
    http<{ shared_has_key: boolean; shared_has_workflow_key: boolean }>(
      `/api/model-providers/${encodeURIComponent(provider)}/key?kind=${kind}`, { method: "DELETE" }),
  /** 这条配置能挑哪些模型：预设先问它自己（问不到回落注册表），自定义问它自己的 /models。 */
  configModels: (id: number) => http<ProviderModelList>(`/api/model-configs/${id}/models`),
  /** 这把 Key 能不能用，问它自己的模型清单——不挑模型，也不产生模型调用费用。 */
  checkKey: (draft: ModelDraft) =>
    http<{ ok: boolean; count: number; models: string[]; source: string }>(
      "/api/model-configs/check-key", json("POST", draft)),
  /** 只改「这一家当前用哪个模型」，其余字段一个字不动。 */
  setModel: (id: number, model: string) => http<ModelConfig>(`/api/model-configs/${id}`, json("PATCH", { model })),
  settings: () => http<ReverseSettings>("/api/reverse-prompt-settings"),
  saveSettings: (value: ReverseSettings) => http<ReverseSettings>("/api/reverse-prompt-settings", json("PUT", value)),
  history: (id: number, offset = 0) => http<History>(`/api/images/${id}/reverse-prompts?offset=${offset}`),
  /** instructionId＝面板上点中的那颗胶囊；不带＝后端用上次记住的那条（和 modelName 同一口径）。 */
  generate: (id: number, model: number, modelName?: string, instructionId?: number | null) =>
    http<ReverseRecord>(`/api/images/${id}/reverse-prompts`,
      json("POST", { model_config_id: model, model: modelName || null, instruction_id: instructionId ?? null })),
  edit: (id: number, parent_id: number, prompt_zh: string, prompt_en: string) => http<ReverseRecord>(`/api/images/${id}/reverse-prompts/edits`, json("POST", { parent_id, prompt_zh, prompt_en })),
  /** 删掉一个历史版本；删的正好是最新版时 current 回退成次新一版，全删完回 null。 */
  remove: (id: number, recordId: number) => http<{ deleted: number; current: number | null }>(
    `/api/images/${id}/reverse-prompts/${recordId}`, { method: "DELETE" }),
};
/**
 * 「自定义（手动填写）」在库里是 provider 列留空（NULL），界面这一侧只认 "custom" 一个写法。
 * 归一化放在进 store 这一刻：凡读 modelConfigs 的地方都不必再猜「null 算不算自定义」。
 * 以前没归这一步——设置页那句 filter(c => c.provider === "custom") 一条都匹配不上，
 * 已存的自定义配置在设置页就当不存在：卡也不画，点「自定义」永远只开一张空表单，
 * 再保存就是第二条重复配置。反推下拉那侧不认这个键（它按配置名画行），所以一直没暴露。
 */
export const CUSTOM_PROVIDER = "custom";
const withProvider = (item: ModelConfig): ModelConfig =>
  (item.provider ? item : { ...item, provider: CUSTOM_PROVIDER });
/** 普通 writable 换成这一颗：set/update 进来的清单一律先补上 provider 再存。 */
function configStore() {
  const inner = writable<ModelConfig[]>([]);
  return {
    subscribe: inner.subscribe,
    set: (items: ModelConfig[]) => inner.set(items.map(withProvider)),
    update: (fn: (items: ModelConfig[]) => ModelConfig[]) => inner.update(items => fn(items).map(withProvider)),
  };
}
export const modelConfigs = configStore();
export const reverseSettings = writable<ReverseSettings | null>(null);
export const providerPresets = writable<ProviderPreset[]>([]);
/** 文字反推面板只列出声明支持 text 的配置；手动填写的自定义服务按旧行为放行。 */
export function promptModelConfigs(configs: readonly ModelConfig[]): ModelConfig[] {
  return configs.filter(item => !item.capabilities || item.capabilities.includes("text"));
}
/**
 * 反推面板该落在哪一家：只在还攥着 Key 的几家里挑——先默认那家（它同样得有 Key），
 * 否则第一家有 Key 的；一家都不剩返回 null。
 * 刚被清掉 Key 的那一家绝不当落点（2026-11-16 苏醒：删了这家的 Key，反推自动回落别家）。
 * 只读默认值，不替人改它：默认那一家暂时没 Key，不代表以后不想用它。
 */
export function usableConfigId(configs: readonly ModelConfig[], preferredId: number | null | undefined): number | null {
  const keyed = configs.filter(item => item.has_api_key);
  return (keyed.find(item => item.id === preferredId) ?? keyed[0])?.id ?? null;
}
export async function refreshProviderPresets() {
  try {
    providerPresets.set(await reverseApi.providers());
  } catch {
    providerPresets.set([]);
  }
}
export async function refreshReverseConfig() {
  const [models, settings] = await Promise.all([reverseApi.models(), reverseApi.settings()]);
  modelConfigs.set(models); reverseSettings.set(settings);
}
export const reverseJobs = writable<Record<number, { running: boolean; error?: string; result?: ReverseRecord }>>({});
const active = new Set<number>();
export function errorMessage(error: unknown) {
  return (error as { detail?: string })?.detail || "请求失败，请检查服务连接后重试";
}
// Lives outside the detail component: navigating away never abandons or misattributes a result.
/** 「这一家自动认出的模型」记在这儿：两个面板 + 每次重挂载都去问一遍清单没有意义。 */
const autoModels = new Map<number, string>();
export function clearAutoModelCache() { autoModels.clear(); }
/**
 * 自动认出这一家的语言模型：清单里推荐的那个优先，没有推荐就取第一个。
 * 认出来顺手记回配置，之后两个面板读的是同一份，人不用伸手；认不出来回空串，由界面说清原因。
 */
export async function autoPickModel(configId: number): Promise<string> {
  const cached = autoModels.get(configId);
  if (cached) return cached;
  const list = await reverseApi.configModels(configId);
  const picked = (list.models.find(item => item.recommended) ?? list.models[0])?.id?.trim() ?? "";
  if (!picked) return "";
  await rememberConfigModel(configId, picked);
  autoModels.set(configId, picked);
  return picked;
}
/** 挑完模型顺手记在这条配置上：下次打开、以及视频反推那一侧都从同一处读，不用各记一份。 */
export async function rememberConfigModel(configId: number, model: string) {
  const saved = await reverseApi.setModel(configId, model);
  modelConfigs.update(list => list.map(item => (item.id === saved.id ? saved : item)));
  return saved;
}
export async function generateReverse(id: number, model: number, modelName?: string, instructionId?: number | null) {
  if (active.has(id)) return;
  active.add(id);
  reverseJobs.update(j => ({ ...j, [id]: { running: true } }));
  try {
    const result = await reverseApi.generate(id, model, modelName, instructionId);
    reverseJobs.update(j => ({ ...j, [id]: { running: false, result } }));
  } catch (error) {
    reverseJobs.update(j => ({ ...j, [id]: { running: false, error: errorMessage(error) } }));
  } finally { active.delete(id); }
}
