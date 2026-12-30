// 详情面板参数分组 + LoRA 抽取（纯函数，便于单测）。
//
// 设计：
// - groupParams 把 ComfyUI 常见参数按「采样器 / 模型 / LoRA / 其他」分组，
//   同时把 <lora:name:weight> 也归到 LoRA 组（即便 parameters 里没有 loras 字段）。
// - extractLoras 支持两种来源：
//     1. parameters.loras（数组或对象）
//     2. 正向 prompt 中 <lora:name:weight> 标记
//   去重按 name，权重取绝对值最大者（多次出现一般取最强）。

export interface LoraItem {
  name: string;
  weight: number;
}

export interface ParamGroup {
  id: "sampler" | "model" | "lora" | "size" | "other";
  label: string;
  entries: Array<[string, string]>; // 与现有 paramsToKv 输出一致
}

const SAMPLER_KEYS = new Set([
  "sampler_name",
  "scheduler",
  "steps",
  "cfg",
  "cfg_scale",
  "cfg_rescale",
  "denoise",
  "seed",
  "noise_seed",
  "add_noise",
  "start_at_step",
  "end_at_step",
  "return_with_leftover_noise",
  "latent_image",
  "model_seed",
  "control_after_generate",
  "script_name",
]);

const MODEL_KEYS = new Set([
  "model",
  "model_name",
  "ckpt_name",
  "checkpoint",
  "unet_name",
  "vae",
  "vae_name",
  "clip_name1",
  "clip_name2",
]);

const SIZE_KEYS = new Set([
  "width",
  "height",
  "size",
  "aspect_ratio",
  "resolution",
  "batch_size",
  "batch",
]);

const LORA_KEYS = new Set(["loras", "lora_name", "lora_strength"]);

// 匹配 <lora:NAME:WEIGHT>；NAME 不含 :，WEIGHT 可负（抑制 LoRA）默认 1.0。
// 允许大括号包住 / 空格 / 复合权重 <lora:a:0.5:0.8> → 只取第一个权重。
const LORA_REGEX = /<lora:([^:>]+):(-?\d+(?:\.\d+)?)(?::[^>]+)?>/gi;

// 把 parameters.used_loras（后端权威来源）归一化成 LoraItem[]。
// 支持数组 / 对象 / 字符串三种形式，与 parameters.loras 一致。
function _extractFromUsedLoras(raw: unknown): LoraItem[] {
  const map = new Map<string, number>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item == null) continue;
      if (typeof item === "string") {
        for (const it of parseLoraString(item)) mergeLora(map, it);
      } else if (typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const name = String(obj.name ?? obj.lora ?? "").trim();
        const w = firstNumber([
          obj.strength,
          obj.model_strength,
          obj.weight,
          obj.strength_model,
          obj.clip_strength,
        ]);
        if (name && w !== null) mergeLora(map, { name, weight: w });
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const w = firstNumber([v]);
      if (w !== null) mergeLora(map, { name: k.trim(), weight: w });
    }
  } else if (typeof raw === "string") {
    for (const it of parseLoraString(raw)) mergeLora(map, it);
  }
  return Array.from(map, ([name, weight]) => ({ name, weight })).sort(
    (a, b) => Math.abs(b.weight) - Math.abs(a.weight),
  );
}

export function extractLoras(
  positivePrompt: string | null | undefined,
  parameters: Record<string, unknown>,
): LoraItem[] {
  // 后端权威来源：API prompt JSON 抽出的"实际使用"的 LoRA 节点列表。
  // bypassed / mode 0/4 节点在 API prompt 里根本不存在，自动被过滤。
  // 优先于 prompt 文本和 parameters.loras。
  const used = parameters.used_loras;
  if (used !== undefined && used !== null) {
    return _extractFromUsedLoras(used);
  }
  const map = new Map<string, number>();

  // 1) prompt 中 <lora:name:weight>
  if (positivePrompt) {
    for (const m of positivePrompt.matchAll(LORA_REGEX)) {
      const name = m[1].trim();
      const w = parseFloat(m[2]);
      if (!name || Number.isNaN(w)) continue;
      const prev = map.get(name);
      if (prev === undefined || Math.abs(w) > Math.abs(prev)) map.set(name, w);
    }
  }

  // 2) parameters.loras 支持：[{name,strength}, {name,model_strength,clip_strength}]、
  //    {name: weight} 对象、或纯字符串 "name:weight, name:weight"
  const raw = parameters.loras ?? parameters.lora;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item == null) continue;
      if (typeof item === "string") {
        const parsed = parseLoraString(item);
        for (const it of parsed) mergeLora(map, it);
      } else if (typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const name = String(obj.name ?? obj.lora ?? "").trim();
        const w = firstNumber([
          obj.strength,
          obj.model_strength,
          obj.weight,
          obj.strength_model,
        ]);
        if (name && w !== null) mergeLora(map, { name, weight: w });
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const w = firstNumber([v]);
      if (w !== null) mergeLora(map, { name: k.trim(), weight: w });
    }
  } else if (typeof raw === "string") {
    for (const it of parseLoraString(raw)) mergeLora(map, it);
  }

  // 按权重绝对值降序
  return Array.from(map, ([name, weight]) => ({ name, weight })).sort(
    (a, b) => Math.abs(b.weight) - Math.abs(a.weight),
  );
}

function parseLoraString(s: string): LoraItem[] {
  const out: LoraItem[] = [];
  for (const part of s.split(/[,;\n]/)) {
    const t = part.trim();
    if (!t) continue;
    // "name:weight" 或 "name weight"（支持负数）
    const m = t.match(/^([^:]+?)[:\s]+(-?\d+(?:\.\d+)?)$/);
    if (m) {
      const name = m[1].trim();
      const w = parseFloat(m[2]);
      if (name && !Number.isNaN(w)) out.push({ name, weight: w });
    }
  }
  return out;
}

function mergeLora(map: Map<string, number>, it: LoraItem) {
  if (!it.name) return;
  const prev = map.get(it.name);
  if (prev === undefined || Math.abs(it.weight) > Math.abs(prev)) {
    map.set(it.name, it.weight);
  }
}

function firstNumber(values: Array<unknown>): number | null {
  for (const v of values) {
    if (v == null) continue;
    const n = typeof v === "number" ? v : parseFloat(String(v));
    if (!Number.isNaN(n)) return n;
  }
  return null;
}

// 把 parameters 字典拆成 5 组。detail 顶层字段（sampler/steps/cfg/seed/...）会被合并
// 到 sampler 组，避免与 parameters 里的同名键重复。
export function groupParams(
  parameters: Record<string, unknown>,
  detail: {
    sampler?: string | null;
    steps?: number | null;
    cfg?: number | null;
    seed?: number | null;
    model?: string | null;
    width?: number | null;
    height?: number | null;
    size_bytes?: number | null;
  } = {},
): ParamGroup[] {
  const sampler: Array<[string, string]> = [];
  const model: Array<[string, string]> = [];
  const loras: Array<[string, string]> = [];
  const size: Array<[string, string]> = [];
  const other: Array<[string, string]> = [];

  // 顶层 detail 字段优先（detail.sampler > parameters.sampler_name 之类）
  const seen = new Set<string>();
  const topLevel: Array<[string, string]> = [];
  if (detail.sampler) topLevel.push(["sampler_name", detail.sampler]);
  if (detail.steps != null) topLevel.push(["steps", String(detail.steps)]);
  if (detail.cfg != null) topLevel.push(["cfg", String(detail.cfg)]);
  if (detail.seed != null) topLevel.push(["seed", String(detail.seed)]);
  if (detail.model) topLevel.push(["model", detail.model]);
  if (detail.width != null) topLevel.push(["width", String(detail.width)]);
  if (detail.height != null) topLevel.push(["height", String(detail.height)]);
  if (detail.size_bytes != null)
    topLevel.push(["size_bytes", String(detail.size_bytes)]);

  for (const [k, v] of topLevel) {
    seen.add(k);
    push(k, v, sampler, model, loras, size, other);
  }

  for (const [k, v] of Object.entries(parameters)) {
    if (seen.has(k)) continue;
    push(k, v, sampler, model, loras, size, other);
  }

  const groups: ParamGroup[] = [];
  if (sampler.length) groups.push({ id: "sampler", label: "采样", entries: sampler });
  if (model.length) groups.push({ id: "model", label: "模型", entries: model });
  if (loras.length) groups.push({ id: "lora", label: "LoRA", entries: loras });
  if (size.length) groups.push({ id: "size", label: "尺寸", entries: size });
  if (other.length) groups.push({ id: "other", label: "其他", entries: other });
  return groups;
}

// LoRA 来源键：extractLoras 已经把它们读成 LoRA 组了，不该再作为原始键重复
// 出现在「其他」里（used_loras 是唯一会漏进 other 的那一个）。
const LORA_SOURCE_KEYS = new Set(["used_loras", "loras"]);

// ParamsCard 真正的入口：分组结果 + LoRA 组合并成一份。放在 lib 而不是组件里，
// 是为了能被单测直接打到（组件里那一版只能靠眼睛验收）。
// - loras 来自 extractLoras（后端 used_loras 优先），是权威：有就覆盖 groupParams
//   从原始键凑出来的那一组，而不是再插一组 —— 两组同 id 会让 ParamsCard 的
//   each 撞 key。
// - 抽不出 LoRA（不认识的形态）时保留原样，此时 other 里那一行仍然有价值。
export function buildParamGroups(
  parameters: Record<string, unknown>,
  detail: Parameters<typeof groupParams>[1] = {},
  loras: LoraItem[] = [],
): ParamGroup[] {
  const base = groupParams(parameters, detail);
  if (!loras.length) return base;
  const loraGroup: ParamGroup = {
    id: "lora",
    label: "LoRA",
    entries: loras.map(
      (l) => [l.name, formatWeight(l.weight)] as [string, string],
    ),
  };
  const next: ParamGroup[] = [];
  let placed = false;
  for (const g of base) {
    if (g.id === "lora") {
      next.push(loraGroup);
      placed = true;
      continue;
    }
    const entries = g.entries.filter(([k]) => !LORA_SOURCE_KEYS.has(k));
    if (entries.length) next.push({ ...g, entries });
  }
  if (!placed) {
    const at = next.findIndex((g) => g.id === "sampler");
    next.splice(at + 1, 0, loraGroup);
  }
  return next;
}

// 未知键的兜底展示。parameters 里除了标量还常有对象和数组（used_loras、
// 节点配置、refiner 设置等），原来这里直接 String(v)，对象就变成
// "[object Object]" —— 那一行在界面上等于被删掉，复制到剪贴板上也一样。
// 口径：能读成人话就读成人话，读不出退回紧凑 JSON，循环引用那种才放弃。
export function formatParamValue(v: unknown, depth = 0): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint")
    return String(v);
  if (typeof v === "function" || typeof v === "symbol") return "—";
  if (Array.isArray(v)) {
    if (depth >= 2) return asJson(v);
    const parts = v.map((it) => formatParamValue(it, depth + 1));
    return parts.length ? parts.join(", ") : "—";
  }
  if (depth >= 2) return asJson(v);
  const o = v as Record<string, unknown>;
  // {name, strength} 这种 LoRA 形态读成 name@0.80，和 LoRA 组同一套写法
  const name = o.name ?? o.lora ?? o.lora_name ?? o.model_name;
  const w = firstNumber([
    o.strength,
    o.model_strength,
    o.strength_model,
    o.weight,
    o.clip_strength,
  ]);
  if (typeof name === "string" && name.trim() && w !== null) {
    return name.trim() + "@" + formatWeight(w);
  }
  const parts = Object.entries(o).map(
    ([k, val]) => k + "=" + formatParamValue(val, depth + 1),
  );
  return parts.length ? parts.join(", ") : "—";
}

// JSON.stringify 会因循环引用抛错，也会给 undefined 返回 undefined。
function asJson(v: unknown): string {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? "—" : s;
  } catch {
    return "…";
  }
}

function push(
  k: string,
  v: unknown,
  sampler: Array<[string, string]>,
  model: Array<[string, string]>,
  loras: Array<[string, string]>,
  size: Array<[string, string]>,
  other: Array<[string, string]>,
) {
  const target = SAMPLER_KEYS.has(k)
    ? sampler
    : MODEL_KEYS.has(k)
      ? model
      : SIZE_KEYS.has(k)
        ? size
        : LORA_KEYS.has(k)
          ? loras
          : other;
  target.push([k, formatParamValue(v)]);
}

// LoRA 强度统一保留 2 位小数（如 "1.00" / "0.80"），让列表右对齐列宽统一。
export function formatWeight(w: number): string {
  return w.toFixed(2);
}

// 工具：长值截断 + tooltip（前端展示用）。
export function truncateValue(s: string, max = 24): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "…";
}

