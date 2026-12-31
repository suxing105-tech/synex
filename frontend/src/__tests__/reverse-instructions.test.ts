import { readFileSync } from "node:fs";
import { compile } from "svelte/compiler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import ReversePromptPanel from "../components/ReversePromptPanel.svelte";
import ReverseInstructionModal from "../components/ReverseInstructionModal.svelte";
import { BUILTIN_ORDER, reverseInstructionDefaultId, reverseInstructions } from "../lib/reverse-instructions";
import type { ReverseInstruction } from "../lib/reverse-instructions";
import type { ReverseRecord } from "../lib/reverse-prompts";
import { clearToasts, toasts } from "../lib/toast";

/**
 * 反推提示词的可切换指令库（面板那一排胶囊 + 背后那屏管理弹窗）。
 *
 * 这一支要钉住的是苏醒真正要的那件事：换一套反推思路＝点一颗胶囊，而且换的那一下要记得住。
 * 所以测的都是「谁被选中、这次发出去的是哪条、这一版是用哪条跑出来的」，
 * 而不是某个 class 名。假后端照 app/reverse_instructions.py 与 routes/reverse_prompts.py 的行为写：
 * 重名 409、内置不许删、PUT 只改出现过的字段、生成时按 instruction_id 落一份指令名快照。
 * 照真源写才不会把弹窗的猜想当成后端的规矩测一遍。
 */
const http = vi.fn();
vi.mock("../lib/api", () => ({ http: (path: string, init?: RequestInit) => (globalThis as any).__http(path, init) }));
(globalThis as any).__http = http;
// 面板还要 dateTimeLabel（日期只有一支笔）：铺开真实 ws，只换掉 copyText。
vi.mock("../lib/ws", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/ws")>()),
  copyText: vi.fn().mockResolvedValue(true),
}));
// stores 的 feed 防抖定时器在测试里会打真网络（happy-dom 默认源 localhost:3000），本用例不碰 feed。
vi.mock("../lib/stores", () => ({
  removeImageFromFeed: vi.fn(), markNew: vi.fn(), refreshFolders: vi.fn(),
  refreshFeed: vi.fn(), refreshScanProgress: vi.fn(), refreshStats: vi.fn(),
}));

const model = {
  id: 1, name: "测试视觉", base_url: "https://example.com/v1", model: "vision", timeout: 120,
  provider: null, has_api_key: true, key_persistence: "encrypted" as const,
};
const LIST = "/api/reverse-prompt-instructions";
const SETTINGS = "/api/reverse-prompt-settings";
const HISTORY = "/api/images/1/reverse-prompts?offset=0";
const GENERATE = "POST /api/images/1/reverse-prompts";
const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body));
/**
 * 面板源码与它编译出的 CSS：那颗三点「更多」要钉的是形状本身（不带字、不许被压扁），
 * DOM 里量不到宽度，只能读编译产物。同一个文件在这里读一次，底下两组用例共用。
 */
const panelSource = readFileSync("src/components/ReversePromptPanel.svelte", "utf8");
const compiledCss = compile(panelSource, { filename: "ReversePromptPanel.svelte", generate: "client" }).css?.code ?? "";
const keyOf = (entry: unknown[]) => ((entry[1] as RequestInit | undefined)?.method ?? "GET") + " " + entry[0];
const callsOf = (key: string) => http.mock.calls.filter((entry) => keyOf(entry) === key);
/** 内置那四颗的出厂口径照 BUILTINS 抄：四件事必须还是四件事，名字也不能在这儿改口。 */
const BUILTIN_SPECS: Record<string, { name: string; note: string; text: string }> = {
  style_only: { name: "图片风格", note: "只学画面怎么拍的", text: "只写风格，不要写画面里有什么" },
  subject_only: { name: "主体描述", note: "只写主体长什么样", text: "只写主体长什么样" },
  faithful: { name: "图片还原", note: "原图有什么写什么", text: "按原图一样一样写清楚" },
  creative: { name: "创意新生", note: "拿它另起一张", text: "同类型但换一个场景" },
};
function fail(status: number, detail: string): never {
  throw Object.assign(new Error(status + " " + detail), { status, detail });
}

type Row = ReverseInstruction;
let rows: Row[] = [];
let defaultId: number | null = 2;
let nextId = 10;
let records: ReverseRecord[] = [];
/** 后端那边有任务在跑：这一位决定 running，面板据此禁掉胶囊。 */
let running = false;

/** decorate() 的等价形状：内置才带出厂三件，自建的三个 default_* 一律 null。 */
function shape(row: Row): Row {
  return { ...row };
}
function seed() {
  rows = [
    { id: 1, name: "图片风格", note: "只学画面怎么拍的", instruction: "只写风格，不要写画面里有什么", builtin_key: "style_only", is_builtin: true, is_default: false, default_name: "图片风格", default_note: "只学画面怎么拍的", default_instruction: "只写风格，不要写画面里有什么", created_at: "2026-12-28T01:00:00Z" },
    { id: 2, name: "图片还原", note: "原图有什么写什么", instruction: "按原图一样一样写清楚", builtin_key: "faithful", is_builtin: true, is_default: false, default_name: "图片还原", default_note: "原图有什么写什么", default_instruction: "按原图一样一样写清楚", created_at: "2026-12-28T01:00:00Z" },
    { id: 3, name: "创意新生", note: "拿它另起一张", instruction: "同类型但换一个场景", builtin_key: "creative", is_builtin: true, is_default: false, default_name: "创意新生", default_note: "拿它另起一张", default_instruction: "同类型但换一个场景", created_at: "2026-12-28T01:00:00Z" },
    { id: 4, name: "线稿专用", note: "只画黑白线稿", instruction: "只写线稿与笔触", builtin_key: null, is_builtin: false, is_default: false, default_name: null, default_note: null, default_instruction: null, created_at: "2026-12-28T01:00:00Z" },
    // 「主体描述」是 0.2.70 才加的那一行，id 排在最后＝老库补种后的样子（清单按 id 回）。胶囊顺序因此必须由 BUILTIN_ORDER 定、不跟着 id 走，这颗 fixture 就是在测这件事。
    { id: 5, name: "主体描述", note: "只写主体长什么样", instruction: "只写主体长什么样", builtin_key: "subject_only", is_builtin: true, is_default: false, default_name: "主体描述", default_note: "只写主体长什么样", default_instruction: "只写主体长什么样", created_at: "2026-12-28T01:00:00Z" },
  ];
  defaultId = 2;
  nextId = 10;
  records = [];
  running = false;
}
const findById = (id: number) => rows.find((row) => row.id === id);
/** 面板/弹窗都靠 is_default 认「在用」那一条：它是那根指针的投影，不是第二条数据。 */
const withDefault = () => rows.map((row) => shape({ ...row, is_default: row.id === defaultId }));

/** 照 routes 里那两个 handler + reverse_instructions 的写口径预演一份假后端。 */
function backend() {
  http.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET") + " " + path;
    if (method === "GET /api/model-configs") return [model];
    if (method === "GET /api/model-providers") return [];
    if (method === "GET " + SETTINGS) return { default_model_id: 1, default_instruction_id: defaultId };
    if (method === "PUT " + SETTINGS) {
      const body = bodyOf(init);
      // 补丁式：没出现的字段一个字不动。面板点一颗胶囊只发指令指针，不许顺手把默认服务商顶空。
      if ("default_model_id" in body) throw fail(500, "这条测试不该改默认服务商");
      if ("default_instruction_id" in body) {
        const wanted = body.default_instruction_id;
        if (wanted !== null && !findById(wanted)) fail(404, "这条反推指令不存在，可能刚被删掉");
        defaultId = wanted;
      }
      return { default_model_id: 1, default_instruction_id: defaultId };
    }
    if (method === "GET " + LIST) return { items: withDefault() };
    if (method === "POST " + LIST) {
      const body = bodyOf(init);
      if (rows.some((row) => row.name === body.name)) fail(409, "已经有这样一条反推指令了，换一个名字");
      const created: Row = {
        id: nextId++, name: body.name, note: body.note ?? "", instruction: body.instruction,
        builtin_key: null, is_builtin: false, is_default: false,
        default_name: null, default_note: null, default_instruction: null,
        created_at: "2026-12-28T02:00:00Z",
      };
      rows = [...rows, created];
      return shape(created);
    }
    if (path.startsWith(LIST + "/") && (init?.method === "PATCH" || init?.method === "DELETE" || init?.method === "POST")) {
      const restore = path.endsWith("/restore-default");
      const id = Number((restore ? path.slice(LIST.length + 1, -"/restore-default".length) : path.slice(LIST.length + 1)));
      const row = findById(id);
      if (!row) fail(404, "这条反推指令不存在，可能刚被删掉");
      if (init.method === "DELETE") {
        if (row.is_builtin) fail(422, "内置的这套不能删：可以改它的名字和正文，或点「恢复默认」改回来");
        rows = rows.filter((item) => item.id !== id);
        if (defaultId === id) {
          defaultId = rows.find((item) => item.builtin_key === "faithful")?.id ?? rows[0]?.id ?? null;
        }
        return { deleted: id, default_id: defaultId };
      }
      if (restore) {
        if (!row.is_builtin) fail(422, "这条是自己建的，没有默认文案可恢复");
        const spec = BUILTIN_SPECS[row.builtin_key as string];
        const saved = { ...row, name: spec.name, note: spec.note, instruction: spec.text };
        rows = rows.map((item) => (item.id === id ? saved : item));
        return shape(saved);
      }
      const body = bodyOf(init);
      if (body.name !== undefined && rows.some((item) => item.id !== id && item.name === body.name)) {
        fail(409, "已经有这样一条反推指令了，换一个名字");
      }
      const saved = {
        ...row, name: body.name ?? row.name, note: body.note ?? row.note,
        instruction: body.instruction ?? row.instruction,
      };
      rows = rows.map((item) => (item.id === id ? saved : item));
      return shape(saved);
    }
    if (method === "GET " + HISTORY) return { items: records, total: records.length, running };
    if (method === GENERATE) {
      const body = bodyOf(init);
      // 后端在生成时把「用的哪条」抄一份进这一版：指令后来改名或删掉，历史里那句话不能跟着变。
      const wanted = body.instruction_id ?? defaultId;
      const row = wanted === null || wanted === undefined ? null : findById(wanted);
      if (!row) fail(400, "请先在反推面板上选一条反推指令");
      const record: ReverseRecord = {
        id: records.length + 1, image_id: 1, prompt_zh: "跑出来的中文", prompt_en: "generated english",
        raw_text: "", status: "complete", source: "generated", parent_id: null,
        model_name: model.name, model: model.model, instruction: row.instruction,
        fingerprint: "fp" + records.length, created_at: "2026-12-28T03:00:00Z",
        instruction_id: row.id, instruction_name: row.name,
      };
      records = [record, ...records];
      return record;
    }
    return [];
  });
}

const baseRecord = (extra: Partial<ReverseRecord> = {}): ReverseRecord => ({
  id: 10, image_id: 1, prompt_zh: "红色花朵", prompt_en: "red flower", raw_text: "",
  status: "complete", source: "generated", parent_id: null, model_name: "测试视觉", model: "vision",
  instruction: "", fingerprint: "abc", created_at: "2026-09-17T01:00:00Z",
  instruction_id: 1, instruction_name: "图片风格", ...extra,
});

/** 面板那一排胶囊（含最后那颗三点的「更多」）。 */
const pillsIn = (scope: HTMLElement) => [...scope.querySelectorAll<HTMLButtonElement>(".instruction-pick button.mode-pill")];
/**
 * 一颗胶囊叫什么：胶囊上是名字，最后那颗「更多」是三个点没有字，就拿它的 aria-label 认。
 * 这样那一排的五颗在断言里始终各有一个名字，不会因为我把它改成图标就凭空少一颗。
 */
const pillLabel = (b: HTMLButtonElement) => b.textContent?.trim() || b.getAttribute("aria-label") || "";
const pillNames = (scope: HTMLElement) => pillsIn(scope).map(pillLabel);
/** 找不到就直接点名「现有哪几颗」：比一句 undefined 好查，也不会把「胶囊没渲染出来」读成「断言没对上」。 */
const pillOf = (scope: HTMLElement, name: string): HTMLButtonElement => {
  const node = pillsIn(scope).find((b) => pillLabel(b) === name);
  if (!node) throw new Error("没有这颗胶囊：" + name + "（现有：" + pillNames(scope).join("、") + "）");
  return node;
};
/** 弹窗左清单那一项：不能直接 getByText，面板上同名那颗胶囊会一起被匹中。 */
const rowButton = (scope: HTMLElement, name: string): HTMLButtonElement | null =>
  [...scope.querySelectorAll<HTMLButtonElement>(".ri-item")].find((b) => b.textContent?.includes(name)) ?? null;
const needRow = (scope: HTMLElement, name: string): HTMLButtonElement => {
  const node = rowButton(scope, name);
  if (!node) throw new Error("清单里没有这一条：" + name);
  return node;
};
const menuLabels = (scope: HTMLElement) =>
  [...scope.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map((b) => b.querySelector("span")?.textContent ?? "");
/**
 * 结果区里那些 section-subtitle 行的文本。2026-12-28 起反推面板不该再有一行（溯源那句删了），
 * 所以它测的是「这里必须是空的」；留着 helper 而不是删断言，是因为只有取到全部行才能证明
 * 「一句都没剩」——换成 getByText 查一句具体的话，换个说法写出来的那一行就漏过去了。
 */
const subtitleLines = (scope: HTMLElement) =>
  [...scope.querySelectorAll<HTMLElement>(".section-subtitle")].map((n) => (n.textContent ?? "").replace(/\s+/g, " ").trim());
/** 历史列表那几行的文字拼在一起：整块看比逐行取省事，也不会把「列表没展开」读成「断言没对上」。 */
const historyText = (scope: HTMLElement) =>
  [...scope.querySelectorAll<HTMLButtonElement>(".version-item")].map((b) => b.textContent?.trim() ?? "").join("|");
const byLabel = (scope: HTMLElement, label: string) => scope.querySelector<HTMLElement>('[aria-label="' + label + '"]');
const input = (scope: HTMLElement, label: string) => byLabel(scope, label) as HTMLInputElement;
const area = (scope: HTMLElement, label: string) => byLabel(scope, label) as HTMLTextAreaElement;

beforeEach(() => {
  seed();
  backend();
  clearToasts();
  // 清单与指针都是全局 store：不清就得上一条测试留下的值，面板会拿缓存而不是走那一发 GET。
  reverseInstructions.set([]);
  reverseInstructionDefaultId.set(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("反推面板上那一排指令胶囊", () => {
  it("内置四套按固定顺序摆着，记住的那一颗是亮的", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container)).toEqual(["图片风格", "主体描述", "图片还原", "创意新生", "更多反推指令"]));
    expect(pillOf(panel.container, "图片还原").getAttribute("aria-pressed")).toBe("true");
    expect(pillOf(panel.container, "图片风格").getAttribute("aria-pressed")).not.toBe("true");
    // 悬停能看见这套是干什么的：胶囊上只有名字，说明必须有个地方读得到
    expect(pillOf(panel.container, "图片还原").getAttribute("title")).toBe("原图有什么写什么");
    // 自己建的那条不占胶囊位，收在「更多」里
    expect(pillNames(panel.container)).not.toContain("线稿专用");
  });

  it("点一颗胶囊就换一套，写回服务端的只有「用哪一条」这一根指针", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    await fireEvent.click(pillOf(panel.container, "图片风格"));
    await waitFor(() => expect(callsOf("PUT " + SETTINGS).length).toBe(1));
    expect(bodyOf(callsOf("PUT " + SETTINGS)[0][1])).toEqual({ default_instruction_id: 1 });
    expect(pillOf(panel.container, "图片风格").getAttribute("aria-pressed")).toBe("true");
    expect(get(reverseInstructionDefaultId)).toBe(1);
  });

  it("换完胶囊再按开始反推，发给后端的就是刚点的那一套", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    await fireEvent.click(pillOf(panel.container, "创意新生"));
    await waitFor(() => expect(pillOf(panel.container, "创意新生").getAttribute("aria-pressed")).toBe("true"));
    const go = panel.getByText("开始反推") as HTMLButtonElement;
    await waitFor(() => expect(go.hasAttribute("disabled")).toBe(false));
    await fireEvent.click(go);
    await waitFor(() => expect(callsOf(GENERATE).length).toBe(1));
    expect(bodyOf(callsOf(GENERATE)[0][1])).toMatchObject({ model_config_id: 1, model: "vision", instruction_id: 3 });
    // 结果那一屏不再补一句「这一版是谁跑的」（2026-12-28 苏醒：这句不用展现）：
    // 在用的是哪一条，那一排胶囊亮着哪颗就已经说清了
    await waitFor(() => expect(subtitleLines(panel.container)).toEqual([]));
  });

  it("那颗「更多」是三个点不带字：五颗摆成一排，不靠文字撑宽", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container)).toEqual(["图片风格", "主体描述", "图片还原", "创意新生", "更多反推指令"]));
    const more = pillOf(panel.container, "更多反推指令");
    // 不带字（Icon 画出来的那颗三点：三个 circle，取自 lib/icons.ts 的 more-vertical，不是手画 svg）
    expect(more.textContent?.trim()).toBe("");
    expect(more.querySelectorAll("circle")).toHaveLength(3);
    // 「这儿有菜单」由三点自己说，不再挂下拉箭头：整个面板都不该再用到那颗 chevron-down
    // （认 name="…" 而不是认这个词：上面那句注释里也写着这个词）
    expect(panelSource.match(/name="chevron-down"/g)).toBeNull();
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    // 名字挪进 title：没有自建在用时是那句说明，有自建在用时把名字带上
    expect(more.getAttribute("title")).toContain("自己建的反推指令收在这里");
    // 三点那颗不许被压扁，也不许留文字那侧的宽（这两条是「摆成一排」的真实原因）
    // 编译出的选择器带 Svelte 的哈希类（...button.mode-pill--more:where(.svelte-x)），
    // 所以只认「这颗自己的那条规则里写了什么」，不去拼整条选择器
    expect(compiledCss).toContain("button.mode-pill--more");
    const rule = ((compiledCss.match(/mode-pill--more[^{]*\{([^}]*)\}/) ?? [])[1] ?? "").replace(/\s+/g, " ");
    expect(rule, "三点那颗没了自己的规则").toMatch(/flex:\s*none/);
  });

  /**
   * 「五颗摆成一排」的算术闸（2026-12-31 苏醒第二次反馈「为什么还是在2排」之后补的）。
   * 上一版不是 CSS 写错，是没人把这笔加法算过：需要的宽度比可用的多 4px，肉眼看截图看不出来，
   * 人就只看到「又换行了」。所以这里把两边各自算出来再比——需要那侧逐项从真源取（字号、内边距、
   * 描边、图标尺寸、间距），可用那侧从右栏最小宽一层层扣。谁动了其中之一都会撞这条，撞了要回来
   * 重算，不许把它删了了事。
   */
  it("五颗（四颗内置 + 三点）在右栏最窄处摆得下一排，不靠换行", () => {
    const appCss = readFileSync("src/app.css", "utf8");
    // token 用找标记再 parseFloat，不拼正则：拼正则要在字符串里再套一层转义，最容易写歪
    const token = (name: string) => {
      const marker = "--" + name + ":";
      const at = appCss.indexOf(marker);
      if (at < 0) throw new Error("app.css 里读不到 --" + name);
      const value = Number.parseFloat(appCss.slice(at + marker.length).replace(/^ +/, ""));
      if (!Number.isFinite(value)) throw new Error("--" + name + " 不是像素值");
      return value;
    };
    const glyph = token("fs-2xs"); // 胶囊名字的字号：CJK 全角字宽 = 1em
    const pad = token("sp-1");    // 胶囊左右内边距（比语种那档 --sp-2 收一档，见组件里那笔账）
    const gap = token("sp-1");    // 胶囊之间的间距
    const border = 1;             // 面板里的 button 都带 1px 描边，描边透明的也算宽度
    const icon = Number((panelSource.match(/name="more-vertical" size=\{(\d+)\}/) ?? [])[1]);
    expect(Number.isFinite(icon), "没读到三点那颗的图标尺寸").toBe(true);
    // 先确认这笔账算的东西真在 CSS 里：横向内边距没写进胶囊自己的规则，下面的数字就是自欺欺人
    const baseRule = (compiledCss.match(/button\.mode-pill(?!--)[^{]*\{[^}]*\}/g) ?? [])
      .find((one) => one.includes("inline-flex")) ?? "";
    expect(baseRule, "胶囊没了自己的横向内边距").toContain("padding-inline:var(--sp-1)");
    // 名字用本文件钉住的四套出厂名（上面有条用例保证胶囊显示的就是这四个）
    const names = BUILTIN_ORDER.map((key) => BUILTIN_SPECS[key].name);
    const needed = names.reduce((sum, name) => sum + name.length * glyph + pad * 2 + border * 2, 0)
      + gap * names.length + icon + pad * 2 + border * 2;
    // 可用宽度 = 右栏最小宽 − 滚动条留位 − 正文左右内边距 − 分区左右内边距。
    // 后两个数写在 DetailPanel 里，先把它们钉住再参与减法，改了那边这条立刻红。
    const detail = readFileSync("src/components/DetailPanel.svelte", "utf8");
    expect(detail, "正文内边距不再是 p-3，重算这一排的可用宽度").toContain("overflow-y-auto p-3");
    expect(detail, "正文不再给滚动条留位，重算这一排的可用宽度").toContain("scrollbar-gutter:stable");
    expect(detail, "分区横向内边距变了，重算这一排的可用宽度").toContain("padding:var(--sp-3) var(--sp-05);");
    const detailMin = Number((readFileSync("src/App.svelte", "utf8").match(/const DETAIL_MIN = (\d+)/) ?? [])[1]);
    expect(Number.isFinite(detailMin), "没读到右栏最小宽").toBe(true);
    const scrollbar = Number((appCss.match(/::-webkit-scrollbar\s*\{\s*width:\s*(\d+)px/) ?? [])[1]);
    expect(Number.isFinite(scrollbar), "没读到滚动条宽度").toBe(true);
    const available = detailMin - scrollbar - 12 * 2 - token("sp-05") * 2;
    // 再要一档 --sp-2 的富余：150% 缩放下每条边界都会凑整，贴着算会来回假红假绿
    expect(needed, `五颗要 ${needed}px，右栏最窄处只有 ${available}px，会掉成两排`).toBeLessThanOrEqual(
      available - token("sp-2"),
    );
  });

  it("自己建的那条在「更多」里，正在用的那一条在菜单里是亮的", async () => {
    defaultId = 4;
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    const more = panel.getByLabelText("更多反推指令") as HTMLButtonElement;
    // 那颗只有三个点：名字不摆在胶囊上（2026-12-31 苏醒：做成三个点，别占宽度），
    // 但「正在用的是自建哪一条」还得有个地方读得到 —— title
    expect(more.textContent?.trim()).toBe("");
    expect(more.getAttribute("title")).toContain("线稿专用");
    expect(more.getAttribute("aria-pressed")).toBe("true");
    await fireEvent.click(more);
    await waitFor(() => expect(menuLabels(panel.container)).toEqual(["线稿专用", "管理反推指令…"]));
    expect(panel.container.querySelector('[role="menuitem"].active')?.textContent).toContain("线稿专用");
    await fireEvent.click(more);
    await waitFor(() => expect(panel.container.querySelector('[role="menuitem"]')).toBeNull());
  });

  it("一条自建都没有时，「更多」里也还剩管理那颗入口", async () => {
    rows = rows.filter((row) => row.is_builtin);
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container)).toEqual(["图片风格", "主体描述", "图片还原", "创意新生", "更多反推指令"]));
    await fireEvent.click(panel.getByLabelText("更多反推指令"));
    await waitFor(() => expect(menuLabels(panel.container)).toEqual(["管理反推指令…"]));
    expect(panel.container.querySelector('[role="separator"]')).toBeNull();
  });

  it("反推进行中不许换指令：胶囊和「更多」一起禁用", async () => {
    records = [baseRecord()];
    running = true;   // 上一轮还没跑完就再点一颗，等于让两版结果盖在同一张图上
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    await waitFor(() => expect(pillsIn(panel.container).every((b) => b.hasAttribute("disabled"))).toBe(true));
  });

  it("老记录也一样不写那句溯源，正文照读；「未记指令」只在历史列表里说", async () => {
    records = [baseRecord({ instruction_id: null, instruction_name: undefined })];
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(panel.getByText("红色花朵")).toBeTruthy());
    expect(subtitleLines(panel.container)).toEqual([]);
    // 落点仍然能用：老记录不影响现在这一排胶囊，指针照旧落在图片还原上
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    await fireEvent.click(panel.getByText("历史版本（1）"));
    await waitFor(() => expect(historyText(panel.container)).toContain("未记指令"));
  });

  it("删掉那句溯源没把信息删丢：某一版是谁跑的，历史列表那一行还写着", async () => {
    records = [baseRecord({ instruction_name: "创意新生", instruction_id: 3 })];
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(panel.getByText("红色花朵")).toBeTruthy());
    expect(subtitleLines(panel.container)).toEqual([]);
    await fireEvent.click(panel.getByText("历史版本（1）"));
    await waitFor(() => expect(historyText(panel.container)).toContain("创意新生"));
  });

  it("历史列表每一行都带上当时用的那条指令", async () => {
    records = [
      baseRecord({ id: 12, instruction_name: "创意新生", instruction_id: 3 }),
      baseRecord({ id: 11, source: "edited", instruction_name: undefined, instruction_id: null }),
    ];
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(panel.getByText("历史版本（2）")).toBeTruthy());
    await fireEvent.click(panel.getByText("历史版本（2）"));
    const rowsHtml = [...panel.container.querySelectorAll<HTMLButtonElement>(".version-item")].map((b) => b.textContent?.trim());
    expect(rowsHtml[0]).toContain("创意新生");
    expect(rowsHtml[0]).toContain("模型生成");
    expect(rowsHtml[1]).toContain("未记指令");
    expect(rowsHtml[1]).toContain("手动编辑");
  });

  it("正在用的那条被删掉，面板落到真的存在的一条并说一声", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    // 正用的那条没了、指针还停在旧 id 上：面板要自己找到落点，把指针修好，并说一声
    rows = rows.filter((row) => row.builtin_key !== "faithful");
    reverseInstructions.set(withDefault());
    await waitFor(() => expect(pillNames(panel.container)).toEqual(["图片风格", "主体描述", "创意新生", "更多反推指令"]));
    expect(pillOf(panel.container, "图片风格").getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(get(toasts).some((t) => t.message.includes("已经不在清单里"))).toBe(true));
    // 指针要跟着修好：不写回去，下一张图还会再回落一次、再敲一遍
    await waitFor(() => expect(get(reverseInstructionDefaultId)).toBe(1));
    expect(defaultId).toBe(1);
  });

  it("清单里的名字改了，胶囊跟着改口", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    rows = rows.map((row) => (row.builtin_key === "style_only" ? { ...row, name: "只看味道" } : row));
    reverseInstructions.set(withDefault());
    await waitFor(() => expect(pillNames(panel.container)).toEqual(["只看味道", "主体描述", "图片还原", "创意新生", "更多反推指令"]));
  });
});

describe("反推指令库管理弹窗", () => {
  it("打开时落在正在用的那一条上，内置那颗只有恢复出厂没有删除", async () => {
    const modal = render(ReverseInstructionModal, { open: true, onClose: () => {} });
    await waitFor(() => expect(input(modal.container, "指令名字").value).toBe("图片还原"));
    expect(modal.getByText("在用")).toBeTruthy();
    expect(modal.getByText("恢复出厂")).toBeTruthy();
    expect(modal.queryByText("删除这条")).toBeNull();
    // 一个字都没改时「恢复出厂」按不动：没有东西要恢复
    expect(modal.getByText("恢复出厂").hasAttribute("disabled")).toBe(true);
    // 内置的正文与出厂一致时也不该出现那句「你现在改的是它的话」
    expect(modal.queryByText(/你现在改的是它的话/)).toBeNull();
  });

  it("自己建的那一颗给的是删除，没有恢复出厂", async () => {
    const modal = render(ReverseInstructionModal, { open: true, onClose: () => {} });
    await waitFor(() => expect(rowButton(modal.container, "线稿专用")).toBeTruthy());
    await fireEvent.click(needRow(modal.container, "线稿专用"));
    expect(modal.getByText("删除这条")).toBeTruthy();
    expect(modal.queryByText("恢复出厂")).toBeNull();
  });

  it("新建只是一格草稿：不点「建这一条」，库里就没有它", async () => {
    const modal = render(ReverseInstructionModal, { open: true, onClose: () => {} });
    await waitFor(() => expect(rowButton(modal.container, "图片还原")).toBeTruthy());
    await fireEvent.click(modal.getByText("新建指令"));
    expect(input(modal.container, "指令名字").value).toBe("");
    const lead = modal.getByText("建这一条") as HTMLButtonElement;
    expect(lead.hasAttribute("disabled")).toBe(true);
    // 一格空白的新草稿不该一进来就吃一行红字
    expect(modal.queryByRole("alert")).toBeNull();
    await fireEvent.click(lead);
    expect(callsOf("POST " + LIST).length).toBe(0);
  });

  it("两条同名时说不清为什么按不动，就把原因摆在弹窗里", async () => {
    const modal = render(ReverseInstructionModal, { open: true, onClose: () => {} });
    await waitFor(() => expect(input(modal.container, "指令名字").value).toBe("图片还原"));
    const name = input(modal.container, "指令名字");
    name.value = "创意新生";
    await fireEvent.input(name);
    await waitFor(() => expect(modal.getByRole("alert").textContent).toContain("已经有这样一条反推指令了"));
    expect(modal.getByText("保存修改").hasAttribute("disabled")).toBe(true);
    expect(callsOf("PATCH " + LIST + "/2").length).toBe(0);
  });

  it("改名字并保存：面板那颗胶囊立刻跟着改口", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    await fireEvent.click(panel.getByLabelText("更多反推指令"));
    await fireEvent.click(panel.getByText("管理反推指令…"));
    await waitFor(() => expect(rowButton(panel.container, "图片风格")).toBeTruthy());
    await fireEvent.click(needRow(panel.container, "图片风格"));
    expect(input(panel.container, "指令名字").value).toBe("图片风格");
    const name = input(panel.container, "指令名字");
    name.value = "只看味道";
    await fireEvent.input(name);
    await fireEvent.click(panel.getByText("保存修改"));
    await waitFor(() => expect(callsOf("PATCH " + LIST + "/1").length).toBe(1));
    expect(bodyOf(callsOf("PATCH " + LIST + "/1")[0][1])).toMatchObject({ name: "只看味道" });
    await waitFor(() => expect(pillNames(panel.container)).toEqual(["只看味道", "主体描述", "图片还原", "创意新生", "更多反推指令"]));
  });

  it("把内置那套改坏了就点恢复出厂：名字、说明、正文一起回来", async () => {
    const modal = render(ReverseInstructionModal, { open: true, onClose: () => {} });
    await waitFor(() => expect(rowButton(modal.container, "图片风格")).toBeTruthy());
    await fireEvent.click(needRow(modal.container, "图片风格"));
    const text = area(modal.container, "指令正文");
    text.value = "改成一段不像话的话";
    await fireEvent.input(text);
    await waitFor(() => expect(modal.getByText(/你现在改的是它的话/)).toBeTruthy());
    const restore = modal.getByText("恢复出厂") as HTMLButtonElement;
    expect(restore.hasAttribute("disabled")).toBe(false);
    await fireEvent.click(restore);
    await waitFor(() => expect(callsOf("POST " + LIST + "/1/restore-default").length).toBe(1));
    await waitFor(() => expect(area(modal.container, "指令正文").value).toBe(BUILTIN_SPECS.style_only.text));
    expect(modal.queryByText(/你现在改的是它的话/)).toBeNull();
    expect(rows.find((row) => row.id === 1)?.instruction).toBe(BUILTIN_SPECS.style_only.text);
  });

  it("删自己建的那条要按两次，删完把在用交给图片还原", async () => {
    defaultId = 4;
    const modal = render(ReverseInstructionModal, { open: true, onClose: () => {} });
    await waitFor(() => expect(rowButton(modal.container, "线稿专用")).toBeTruthy());
    await fireEvent.click(needRow(modal.container, "线稿专用"));
    await fireEvent.click(modal.getByText("删除这条"));
    expect(callsOf("DELETE " + LIST + "/4").length).toBe(0);
    expect(modal.getByText("确认删除这条")).toBeTruthy();
    await fireEvent.click(modal.getByText("确认删除这条"));
    await waitFor(() => expect(callsOf("DELETE " + LIST + "/4").length).toBe(1));
    await waitFor(() => expect(rowButton(modal.container, "线稿专用")).toBeNull());
    expect(defaultId).toBe(2);
    expect(input(modal.container, "指令名字").value).toBe("图片还原");
    expect(get(reverseInstructionDefaultId)).toBe(2);
    expect(get(reverseInstructions).map((row) => row.id)).toEqual([1, 2, 3, 5]);
  });

  it("在弹窗里点「设为在用」，面板那颗胶囊立刻亮过去", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    await fireEvent.click(panel.getByLabelText("更多反推指令"));
    await fireEvent.click(panel.getByText("管理反推指令…"));
    await waitFor(() => expect(rowButton(panel.container, "创意新生")).toBeTruthy());
    await fireEvent.click(needRow(panel.container, "创意新生"));
    await fireEvent.click(panel.getByText("设为在用"));
    await waitFor(() => expect(callsOf("PUT " + SETTINGS).length).toBe(1));
    expect(bodyOf(callsOf("PUT " + SETTINGS)[0][1])).toEqual({ default_instruction_id: 3 });
    await waitFor(() => expect(pillOf(panel.container, "创意新生").getAttribute("aria-pressed")).toBe("true"));
    // 「设为在用」在用的那颗身上不该出现（它就是当前这颗）
    expect(panel.queryByText("设为在用")).toBeNull();
  });

  it("建一条新的：建好之后能在「更多」里挑到它", async () => {
    const panel = render(ReversePromptPanel, { imageId: 1 });
    await waitFor(() => expect(pillNames(panel.container).length).toBe(5));
    await fireEvent.click(panel.getByLabelText("更多反推指令"));
    await fireEvent.click(panel.getByText("管理反推指令…"));
    await waitFor(() => expect(rowButton(panel.container, "图片还原")).toBeTruthy());
    await fireEvent.click(panel.getByText("新建指令"));
    const name = input(panel.container, "指令名字");
    name.value = "只画夜景";
    await fireEvent.input(name);
    const text = area(panel.container, "指令正文");
    text.value = "只写夜色与灯光";
    await fireEvent.input(text);
    await fireEvent.click(panel.getByText("建这一条"));
    await waitFor(() => expect(callsOf("POST " + LIST).length).toBe(1));
    expect(bodyOf(callsOf("POST " + LIST)[0][1])).toMatchObject({ name: "只画夜景", note: "", instruction: "只写夜色与灯光" });
    await fireEvent.click(panel.getByText("关闭"));
    await fireEvent.click(panel.getByLabelText("更多反推指令"));
    await waitFor(() => expect(menuLabels(panel.container)).toEqual(["线稿专用", "只画夜景", "管理反推指令…"]));
    await fireEvent.click(panel.getByText("只画夜景"));
    await waitFor(() => expect(callsOf("PUT " + SETTINGS).length).toBe(1));
    expect(bodyOf(callsOf("PUT " + SETTINGS)[0][1])).toEqual({ default_instruction_id: 10 });
  });

  it("Esc 关掉这一屏，库里一个字都没动", async () => {
    const modal = render(ReverseInstructionModal, { open: true, onClose: () => {} });
    await waitFor(() => expect(rowButton(modal.container, "图片还原")).toBeTruthy());
    const text = area(modal.container, "指令正文");
    text.value = "随手改了一半没保存";
    await fireEvent.input(text);
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(callsOf("PATCH " + LIST + "/2").length).toBe(0);
    expect(rows.find((row) => row.id === 2)?.instruction).toBe(BUILTIN_SPECS.faithful.text);
  });
});

describe("那一排胶囊的选中态要真的上色", () => {
  /**
   * 2026-12-28：面板一直给在用的那颗胶囊设着 aria-pressed，界面上一颗都不亮。原因是上色交给了
   * app.css 的 .fill-interactions button[aria-pressed="true"]，而本文件那条未选中底色编译成
   * .instruction-pick.svelte-x button.mode-pill:where(.svelte-x)（特异度 301）压住了它（201）——
   * DOM 对、属性对、样式表里却没人赢。这种坑测 DOM 测不出来，只能拿编译出的 CSS 算一遍特异度：
   * 下面把「谁在给这颗胶囊铺底色」全捞出来（本文件 + 全局两处），按状态算出赢的那一条。
   */
  const compiled = compile(readFileSync("src/components/ReversePromptPanel.svelte", "utf8"),
    { filename: "ReversePromptPanel.svelte", generate: "client" }).css?.code ?? "";
  const appCss = readFileSync("src/app.css", "utf8");

  /** 特异度 (a,b,c) 压成一个整数。只覆盖本项目写得出来的形式，:where() 按定义不贡献（哈希类挂在里面）。 */
  function specificity(selector: string): number {
    let s = selector.replace(/:where\([^()]*\)/g, " ");
    let a = 0, b = 0, c = 0;
    const take = (re: RegExp, hit: () => void) => { s = s.replace(re, () => { hit(); return " "; }); };
    take(/#[\w-]+/g, () => a++);
    take(/::[\w-]+/g, () => c++);
    take(/\[[^\]]+\]/g, () => b++);
    take(/:[\w-]+(?:\([^()]*\))?/g, () => b++);   // 伪类（伪元素上面已摘掉）
    take(/\.[\w-]+/g, () => b++);
    take(/(?:^|[\s>+~,])\s*[a-zA-Z][\w-]*/g, () => c++);
    return a * 10000 + b * 100 + c;
  }
  /** 这颗胶囊能不能被这条选择器匹到：本文件那几条认 class；全局那几条只认「button 之后不带别的 class」的。 */
  const paintsPill = (s: string) => {
    if (s.includes(":disabled") || s.includes(":has(") || s.includes(":is(")) return false;
    return s.includes(".mode-pill")
      || /^\.fill-interactions(?![\w-])\s+button(?![\w.])[^,]*$/.test(s);
  };
  /** 平铺 CSS 里给这颗胶囊铺底色的每一条：选择器、底色值、特异度。注释先整段摘掉，
   *  剩下的按「选择器 { 声明 }」一条条扫——选择器那段不许含花括号，所以一条也不会串到邻居家。 */
  function paints(css: string): { selector: string; background: string; spec: number }[] {
    const found: { selector: string; background: string; spec: number }[] = [];
    const flat = css.replace(/\/\*[\s\S]*?\*\//g, " ");
    for (const match of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const group = (match[1] ?? "").trim();
      const decls = match[2] ?? "";
      if (!group || group.startsWith("@")) continue;
      const bg = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/.exec(decls)?.[1]?.trim();
      if (!bg) continue;
      for (const one of group.split(",").map((s) => s.trim())) {
        if (paintsPill(one)) found.push({ selector: one, background: bg, spec: specificity(one) });
      }
    }
    return found;
  }
  const isPressed = (s: string) => /\[aria-pressed\s*=\s*"?true"?/.test(s);
  const isHover = (s: string) => /:hover|:focus-visible/.test(s);
  /** 某个状态下生效的那些条里特异度最高的，就是界面真正画出来的那一条；并列即判失败（谁赢变成看文件顺序）。 */
  function winner(state: { pressed: boolean; hover: boolean }) {
    const pool = [...paints(compiled), ...paints(appCss)]
      .filter((p) => state.pressed || !isPressed(p.selector))
      .filter((p) => state.hover || !isHover(p.selector));
    expect(pool.length).toBeGreaterThan(0);
    const best = Math.max(...pool.map((p) => p.spec));
    const winning = pool.filter((p) => p.spec === best);
    // 同一条规则的选择器组里，:hover 与 :focus-visible 特异度天生相同、声明也相同，那不算两个赢家；
    // 只有赢家之间颜色不一样才是真问题（谁画到屏幕上变成看文件顺序）。
    const colors = [...new Set(winning.map((p) => p.background))];
    expect(colors.length, "最高特异度上并列着几种底色：" + winning.map((p) => p.selector + "=" + p.background).join(" / ")).toBe(1);
    return winning[0];
  }

  it("选中且不悬停：赢的是面板自己那条品牌红，不是未选中的控件底", () => {
    const w = winner({ pressed: true, hover: false });
    expect({ winner: w.selector, background: w.background })
      .toEqual({ winner: expect.stringContaining(".mode-pill"), background: "var(--accent)" });
  });
  it("选中又悬停：还在红这一族，不被未选中态的 hover 顶回灰色", () => {
    const w = winner({ pressed: true, hover: true });
    expect({ winner: w.selector, background: w.background })
      .toEqual({ winner: expect.stringContaining(".mode-pill"), background: "var(--accent-strong)" });
  });
  it("没选中的那两颗必须是灰底：整排都红等于没有选中", () => {
    expect(winner({ pressed: false, hover: false }).background).toBe("var(--ink-3)");
    expect(winner({ pressed: false, hover: true }).background).toBe("var(--ink-4)");
  });
  it("选中态写在面板自己手里，不靠全局那条（它打不赢本文件的未选中底色）", () => {
    const globalPressed = paints(appCss).find((p) => isPressed(p.selector) && !isHover(p.selector));
    const scopedPressed = paints(compiled).find((p) => isPressed(p.selector) && !isHover(p.selector));
    expect(globalPressed).toBeTruthy();
    expect(scopedPressed, "面板里没写胶囊的选中态底色").toBeTruthy();
    expect(scopedPressed!.spec).toBeGreaterThan(globalPressed!.spec);
  });
});