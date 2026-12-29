import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { get } from "svelte/store";
import CharacterPresetModal from "../components/CharacterPresetModal.svelte";
import { clearToasts, toasts } from "../lib/toast";
import { resetCharacterPresets, type CharacterPreset } from "../lib/character-presets";

/**
 * 预设提示词的管理弹窗（那颗下拉菜单末尾「管理预设…」开的那一屏）。
 *
 * 这个文件要钉住的是「什么时候才真的动库」：清单只是本地快照，只有保存、设默认、删除、
 * 导入、绑比例五个动作会发请求，而「新建」连点都不算——它开的是一格还没落库的草稿。
 * 假后端照 app/character_presets.py 的行为写：重名 409、删掉默认那条就把默认交给剩下的
 * 第一条、第一条建起来就当默认。照着真源写才不会把弹窗的猜想当成后端的规矩测一遍。
 */
const http = vi.fn();
vi.mock("../lib/api", () => ({
  http: (path: string, init?: RequestInit) => (globalThis as any).__http(path, init),
}));
(globalThis as any).__http = http;

const LIST = "/api/clone/character-presets";
const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body));
const keyOf = (entry: unknown[]) =>
  ((entry[1] as RequestInit | undefined)?.method ?? "GET") + " " + entry[0];
const callsOf = (key: string) => http.mock.calls.filter((entry) => keyOf(entry) === key);
/** 抛出去就算这条路走完了：声明成 never，下面的 hit.name = ... 才不会被判成可能为空。 */
function fail(status: number, detail: string): never {
  throw Object.assign(new Error(status + " " + detail), { detail });
}

let db = {
  items: [] as CharacterPreset[],
  default_id: null as number | null,
  file_path: "",
};
/** 非空 = 后端当场拒掉这一份文件，值就是回给用户的那句中文（照真源的 422 detail 写）。 */
let failImport = "";
/** 非空 = 建这一条时后端当场拒掉（模拟另一个窗口刚建了同名的一条）。 */
let clashOnCreate = "";
/** 非空 = 这一档比例后端不认（照 app/character_presets.clean_ratio 的说法回一句中文）。 */
let failRatio = "";
/** 后端那一格只认「宽:高」或空串，写法不对就顶回来——照 clean_ratio 抄，别照弹窗的猜想抄。 */
function checkRatio(value: unknown): string {
  const ratio = String(value ?? "").trim();
  if (failRatio && failRatio === ratio) fail(422, "绑定的出图比例要写成「宽:高」，比如 4:3；不要绑定就留空");
  if (!ratio) return "";
  if (!/^\d{1,3}:\d{1,3}$/.test(ratio)) fail(422, "绑定的出图比例要写成「宽:高」，比如 4:3；不要绑定就留空");
  return ratio;
}

const sorted = () => [...db.items].sort((a, b) => a.sort - b.sort || a.id - b.id);
const nextDefault = () => sorted()[0]?.id ?? null;
/** 从路径尾巴上取 id：PATCH 与 DELETE 都落在同一条 /character-presets/<id> 上。 */
const idOf = (path: string) => Number(path.slice(LIST.length + 1));

/** 按「METHOD 路径」预演的一份假后端。 */
function backend() {
  http.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET") + " " + path;
    if (method === "GET " + LIST) {
      return { items: sorted().map((item) => ({ ...item })), default_id: db.default_id, file_path: db.file_path };
    }
    if (method === "POST " + LIST) {
      const values = bodyOf(init);
      const name = String(values.name ?? "").trim();
      const text = String(values.text ?? "").trim();
      if (!name) fail(422, "预设名字不能为空");
      if (!text) fail(422, "预设正文不能为空");
      if (db.items.some((item) => item.name === name)) fail(409, "已经有这样一条预设了，换一个名字");
      if (clashOnCreate) fail(409, clashOnCreate);
      const ratio = values.ratio === undefined ? "4:3" : checkRatio(values.ratio);
      const id = Math.max(0, ...db.items.map((item) => item.id)) + 1;
      const item: CharacterPreset = {
        id, name, text, ratio, source: "manual",
        sort: Math.max(0, ...db.items.map((entry) => entry.sort)) + 10,
        created_at: "", updated_at: "",
      };
      db.items.push(item);
      // 第一条默认就是它：那颗钮的清单不能打开发现没有一条是亮着的
      if (db.default_id === null) db.default_id = id;
      return { ...item };
    }
    if (method === "PUT " + LIST + "/default") {
      const want = bodyOf(init).preset_id;
      if (want !== null && !db.items.some((item) => item.id === want)) fail(404, "这条预设不存在，可能刚被删掉");
      db.default_id = want === null ? nextDefault() : want;
      return { default_id: db.default_id };
    }
    if (method === "POST " + LIST + "/import-text") {
      // 照 app/character_presets.import_stem / import_body / _free_name 抄一遍：
      // 交来的是文件名 + 内容 base64，路径不认，同名顺号，正文去空
      const fileName = String(bodyOf(init).name ?? "");
      const parts = fileName.replace(/\\/g, "/").split("/");
      const base = parts[parts.length - 1] ?? "";
      if (!/\.(txt|md|markdown)$/i.test(base)) fail(422, "只能导入 .txt 或 .md 文件");
      if (failImport) fail(422, failImport);
      const body = Buffer.from(String(bodyOf(init).data ?? ""), "base64")
        .toString("utf8").replace(/\r\n?/g, "\n").trim();
      if (!body) fail(422, "这份文件里没有文字");
      let stem = base.replace(/\.[^.]*$/, "");
      let name = stem;
      for (let at = 2; db.items.some((item) => item.name === name); at += 1) name = stem + "（" + at + "）";
      const id = Math.max(0, ...db.items.map((item) => item.id)) + 1;
      const item: CharacterPreset = {
        id, name, text: body, ratio: "4:3", source: "file",
        sort: Math.max(0, ...db.items.map((entry) => entry.sort)) + 10,
        created_at: "", updated_at: "",
      };
      db.items.push(item);
      if (db.default_id === null) db.default_id = id;
      return { imported: { ...item }, name };
    }
    if (method.startsWith("PATCH " + LIST + "/") || method.startsWith("DELETE " + LIST + "/")) {
      const id = idOf(path);
      const hit = db.items.find((item) => item.id === id);
      if (!hit) fail(404, "这条预设不存在，可能刚被删掉");
      if (method.startsWith("DELETE")) {
        db.items = db.items.filter((item) => item.id !== id);
        if (db.default_id === id) db.default_id = nextDefault();
        return { deleted: id };
      }
      const values = bodyOf(init);
      if (values.name !== undefined) {
        const name = String(values.name).trim();
        if (!name) fail(422, "预设名字不能为空");
        if (db.items.some((item) => item.id !== id && item.name === name)) fail(409, "已经有这样一条预设了，换一个名字");
        hit.name = name;
      }
      if (values.text !== undefined) {
        const text = String(values.text).trim();
        if (!text) fail(422, "预设正文不能为空");
        hit.text = text;
      }
      if (values.ratio !== undefined) hit.ratio = checkRatio(values.ratio);
      return { ...hit };
    }
    throw new Error("未预演的接口：" + method);
  });
}

const TEXT_A = "以输入的参考图为唯一人物身份与造型依据。";
const TEXT_B = "同一人物，纯背面全身一张。";

/** 两条预设：默认是「三宫格设定」，第二条是导进来的。 */
function seed() {
  return {
    items: [
      { id: 1, name: "三宫格设定", text: TEXT_A, ratio: "4:3", source: "manual", sort: 10, created_at: "", updated_at: "" } as CharacterPreset,
      { id: 2, name: "纯背面", text: TEXT_B, ratio: "3:4", source: "file", sort: 20, created_at: "", updated_at: "" } as CharacterPreset,
    ],
    default_id: 1,
    file_path: "F:\\常用\\人物参考图（正面）.txt",
  };
}

async function ready() {
  const screen = render(CharacterPresetModal, { open: true, onClose: () => {} });
  // 清单落地才算开完：等的是那一片 option，不是某一条（findByRole 见两条就报 multiple）
  await screen.findAllByRole("option");
  return screen;
}
const nameBox = (screen: any) => screen.getByLabelText("预设名字") as HTMLInputElement;
const textBox = (screen: any) => screen.getByLabelText("预设正文") as HTMLTextAreaElement;
const leadBox = (screen: any, label: string) => screen.getByRole("button", { name: label }) as HTMLButtonElement;
const importBtn = (screen: any) => screen.getByRole("button", { name: "从文件导入" }) as HTMLButtonElement;
const fileBox = (screen: any) => document.querySelector("input.cp-file") as HTMLInputElement;
const txtFile = (name: string, text: string) => new File([text], name, { type: "text/plain" });
/** 挑文件：把 File 塞进那颗隐藏框再触发 change，走的是他选完文件之后的同一条路。 */
async function pickFiles(screen: any, files: File[]) {
  const input = fileBox(screen);
  Object.defineProperty(input, "files", { value: files, configurable: true });
  await fireEvent.change(input);
}

beforeEach(() => {
  http.mockReset();
  resetCharacterPresets();
  clearToasts();
  failImport = "";
  clashOnCreate = "";
  failRatio = "";
  db = seed();
});

afterEach(() => {
  cleanup();
  resetCharacterPresets();
  clearToasts();
});

describe("清单与编辑器", () => {
  it("打开就拉一次清单：默认那条落进编辑器，清单上「默认」「字数」「导入」各标各的", async () => {
    backend();
    const screen = await ready();
    expect(callsOf("GET " + LIST)).toHaveLength(1);
    expect(nameBox(screen).value).toBe("三宫格设定");
    expect(textBox(screen).value).toBe(TEXT_A);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain("默认");
    expect(options[0].textContent).toMatch(/\d+ 字/);
    // 只有从 txt 导进来的那条才配「导入」这个来源标记
    expect(options[1].textContent).toContain("导入");
    expect(options[1].textContent).not.toContain("默认");
  });

  it("点另一条只换编辑器：清单已经在手上，不该为切换再打一次接口", async () => {
    backend();
    const screen = await ready();
    const calls = http.mock.calls.length;
    await fireEvent.click(screen.getByRole("option", { name: /纯背面/ }));
    expect(nameBox(screen).value).toBe("纯背面");
    expect(textBox(screen).value).toBe(TEXT_B);
    expect(http.mock.calls).toHaveLength(calls);
  });

  it("一条都没有时给的是「先建一条」的引导，不是一个大空框", async () => {
    db = { items: [], default_id: null, file_path: "" };
    backend();
    const screen = render(CharacterPresetModal, { open: true, onClose: () => {} });
    expect(await screen.findByText(/还没有预设/)).toBeTruthy();
    expect(screen.queryByLabelText("预设正文")).toBeNull();
  });

  it("清单拉不回来时错话落在弹窗里那一行，不是甩一条看不见的小条", async () => {
    http.mockImplementation(async () => {
      throw Object.assign(new Error("500"), { detail: "后端没起来，请先重启闪寻空间" });
    });
    const screen = render(CharacterPresetModal, { open: true, onClose: () => {} });
    expect((await screen.findByRole("alert")).textContent).toContain("后端没起来，请先重启闪寻空间");
    expect(get(toasts)).toHaveLength(0);
  });

  it("点遮罩关掉；库里一条都不该因为关掉而被改动", async () => {
    let closed = 0;
    backend();
    const screen = render(CharacterPresetModal, { open: true, onClose: () => { closed += 1; } });
    await screen.findAllByRole("option");
    const calls = http.mock.calls.length;
    await fireEvent.click(screen.container.querySelector(".cp-scrim")!);
    expect(closed).toBe(1);
    expect(http.mock.calls).toHaveLength(calls);
  });
});

describe("新建：草稿不预填、不落库", () => {
  it("「新建预设」开的是还没落库的草稿：一个字没发，库里也没有它", async () => {
    backend();
    const screen = await ready();
    const calls = http.mock.calls.length;
    await fireEvent.click(screen.getByRole("button", { name: "新建预设" }));
    // 故意不预填示例正文：那是会被他忘记改掉的废话，下一次会跟着按钮进提示词框
    expect(nameBox(screen).value).toBe("");
    expect(textBox(screen).value).toBe("");
    expect(screen.getByRole("button", { name: "建这一条" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "保存修改" })).toBeNull();
    expect(http.mock.calls).toHaveLength(calls);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(db.items).toHaveLength(2);
  });

  it("名字和正文空着时「建这一条」是灰的，标题说的是为什么按不下去", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "新建预设" }));
    const lead = leadBox(screen, "建这一条");
    expect(lead.disabled).toBe(true);
    expect(lead.title).toBe("先给它起个名字");
    await fireEvent.input(nameBox(screen), { target: { value: "单人半身" } });
    expect(lead.disabled).toBe(true);
    expect(lead.title).toBe("正文不能为空");
    await fireEvent.input(textBox(screen), { target: { value: "半身，脸要正" } });
    expect(lead.disabled).toBe(false);
  });

  it("点「建这一条」才真的 POST：新条目进清单、被选中，那颗跟着变成「保存修改」", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "新建预设" }));
    await fireEvent.input(nameBox(screen), { target: { value: "单人半身" } });
    await fireEvent.input(textBox(screen), { target: { value: "半身，脸要正" } });
    await fireEvent.click(leadBox(screen, "建这一条"));
    await vi.waitFor(() => expect(callsOf("POST " + LIST)).toHaveLength(1));
    // 新建时把绑定一起交出去：不交的话库里给什么由后端 DEFAULT 说了算，两头各挑一个数迟早对不齐
    expect(bodyOf(callsOf("POST " + LIST)[0][1])).toEqual({ name: "单人半身", text: "半身，脸要正", ratio: "4:3" });
    expect(db.items).toHaveLength(3);
    await screen.findByRole("option", { name: /单人半身/ });
    expect(screen.getByRole("button", { name: "保存修改" })).toBeTruthy();
    expect(get(toasts).some((item) => item.message.includes("已建好「单人半身」"))).toBe(true);
    // 库里已经有两条了，新建这一条不该顺手把默认抢走
    expect(db.default_id).toBe(1);
  });

  it("「取消」丢掉草稿：不发请求、清单不变、编辑器回到默认那条", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "新建预设" }));
    await fireEvent.input(nameBox(screen), { target: { value: "写到一半不想写了" } });
    const calls = http.mock.calls.length;
    await fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(http.mock.calls).toHaveLength(calls);
    expect(db.items).toHaveLength(2);
    expect(nameBox(screen).value).toBe("三宫格设定");
  });

  it("名字撞上已有那条：「建这一条」当场就是灰的，标题说的就是那句原话", async () => {
    backend();
    const screen = await ready();
    const calls = http.mock.calls.length;
    await fireEvent.click(screen.getByRole("button", { name: "新建预设" }));
    await fireEvent.input(nameBox(screen), { target: { value: "纯背面" } });
    await fireEvent.input(textBox(screen), { target: { value: "再来一张背面" } });
    const lead = leadBox(screen, "建这一条");
    // 清单就在手上，重名这一件不必跑一趟后端才知道
    expect(lead.disabled).toBe(true);
    expect(lead.title).toBe("已经有这样一条预设了，换一个名字");
    await fireEvent.click(lead);
    expect(http.mock.calls).toHaveLength(calls);
    expect(db.items).toHaveLength(2);
  });

  it("重是当场看不出来的那种（另一边刚建了一条）：后端那句原话落在弹窗里，清单不许多出一条", async () => {
    backend();
    clashOnCreate = "已经有这样一条预设了，换一个名字";
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "新建预设" }));
    await fireEvent.input(nameBox(screen), { target: { value: "刚在那边建过的" } });
    await fireEvent.input(textBox(screen), { target: { value: "同一人物的侧面" } });
    await fireEvent.click(leadBox(screen, "建这一条"));
    expect((await screen.findByRole("alert")).textContent).toContain("已经有这样一条预设了");
    expect(db.items).toHaveLength(2);
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });
});

describe("改名、设默认", () => {
  it("改完点「保存修改」走 PATCH：清单上那行的名字立刻跟着改", async () => {
    backend();
    const screen = await ready();
    await fireEvent.input(nameBox(screen), { target: { value: "三宫格设定 V2" } });
    await fireEvent.click(leadBox(screen, "保存修改"));
    await vi.waitFor(() => expect(callsOf("PATCH " + LIST + "/1")).toHaveLength(1));
    expect(bodyOf(callsOf("PATCH " + LIST + "/1")[0][1])).toEqual({ name: "三宫格设定 V2", text: TEXT_A });
    await screen.findByRole("option", { name: /三宫格设定 V2/ });
    expect(db.items.find((item) => item.id === 1)?.name).toBe("三宫格设定 V2");
    expect(db.default_id).toBe(1);
  });

  it("只改正文也认：名字那一格没动就不算重名", async () => {
    backend();
    const screen = await ready();
    await fireEvent.input(textBox(screen), { target: { value: "换一版写法，格子占比改了" } });
    await fireEvent.click(leadBox(screen, "保存修改"));
    await vi.waitFor(() => expect(db.items[0].text).toBe("换一版写法，格子占比改了"));
    expect(callsOf("POST " + LIST)).toHaveLength(0);
  });

  it("挑中的不是默认时才给「设为默认」；点完勾挪过去，那颗就收起来", async () => {
    backend();
    const screen = await ready();
    expect(screen.queryByRole("button", { name: "设为默认" })).toBeNull();
    await fireEvent.click(screen.getByRole("option", { name: /纯背面/ }));
    await fireEvent.click(screen.getByRole("button", { name: "设为默认" }));
    await vi.waitFor(() => expect(callsOf("PUT " + LIST + "/default")).toHaveLength(1));
    expect(bodyOf(callsOf("PUT " + LIST + "/default")[0][1])).toEqual({ preset_id: 2 });
    expect(db.default_id).toBe(2);
    expect(screen.queryByRole("button", { name: "设为默认" })).toBeNull();
    const options = screen.getAllByRole("option");
    expect(options[1].textContent).toContain("默认");
    expect(options[0].textContent).not.toContain("默认");
    expect(get(toasts).some((item) => item.message.includes("现在是那颗钮菜单里亮着的那一条"))).toBe(true);
  });
});

describe("删除要两步", () => {
  it("第一下只把按钮变成「确认删除」，库里那条一条没少", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "删除这条" }));
    expect(screen.getByRole("button", { name: "确认删除" })).toBeTruthy();
    expect(callsOf("DELETE " + LIST + "/1")).toHaveLength(0);
    expect(db.items).toHaveLength(2);
    // 自己写的预设删了就没了，不该一次点没——但也得让他能反悔
    await fireEvent.click(screen.getByRole("option", { name: /纯背面/ }));
    expect(screen.getByRole("button", { name: "删除这条" })).toBeTruthy();
    expect(db.items).toHaveLength(2);
  });

  it("第二下才 DELETE；后端把默认交给了剩下第一条，这边选中跟过去，不留在被删的那条上", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "删除这条" }));
    await fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await vi.waitFor(() => expect(callsOf("DELETE " + LIST + "/1")).toHaveLength(1));
    expect(db.items.map((item) => item.name)).toEqual(["纯背面"]);
    expect(db.default_id).toBe(2);
    // 删完必须重读一次清单（force），默认换人了是后端说的，不是这边猜的
    expect(callsOf("GET " + LIST)).toHaveLength(2);
    await vi.waitFor(() => expect(nameBox(screen).value).toBe("纯背面"));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain("默认");
  });
});

describe("从文件导入", () => {
  it("挑一份 txt：交上去的是文件名和内容 base64，路径一个字都不传", async () => {
    backend();
    const screen = await ready();
    await pickFiles(screen, [txtFile("三宫格设定.txt", TEXT_A)]);
    await vi.waitFor(() => expect(callsOf("POST " + LIST + "/import-text")).toHaveLength(1));
    const sent = bodyOf(callsOf("POST " + LIST + "/import-text")[0][1]);
    expect(sent.name).toBe("三宫格设定.txt");
    // 编码不在前端猜：交的是这文件的原字节
    expect(Buffer.from(sent.data, "base64").toString("utf8")).toBe(TEXT_A);
    expect("path" in sent).toBe(false);
    expect(db.items).toHaveLength(3);
    // 清单里本来就有一条叫「三宫格设定」：文件起的名不许覆盖他写过的那一条，顺号
    expect(nameBox(screen).value).toBe("三宫格设定（2）");
    // 导入不动默认：他刚建好的那一条不该被一次导入抢走位置
    expect(db.default_id).toBe(1);
    await vi.waitFor(() => expect(nameBox(screen).value).toBe("三宫格设定（2）"));
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("一次挑几份就导几份：两份都进清单，选中最后那条，小条把两个名字都报出来", async () => {
    backend();
    const screen = await ready();
    await pickFiles(screen, [txtFile("三视图.txt", TEXT_A), txtFile("纯背面.md", TEXT_B)]);
    await vi.waitFor(() => expect(db.items).toHaveLength(4));
    expect(nameBox(screen).value).toBe("纯背面（2）");
    await vi.waitFor(() => expect(
      get(toasts).some((item) => item.message === "已导入「三视图」「纯背面（2）」"),
    ).toBe(true));
  });

  it("文件框只认 txt / md，而且允许一次挑多份", async () => {
    backend();
    const screen = await ready();
    const input = fileBox(screen);
    expect(input.accept).toBe(".txt,.md,.markdown");
    expect(input.multiple).toBe(true);
    // 系统对话框只能由那颗钮开：这颗框自己没长在任何地方，点它是那颗钮的事
    expect(input.type).toBe("file");
    const opened = vi.spyOn(input, "click").mockImplementation(() => {});
    await fireEvent.click(importBtn(screen));
    expect(opened).toHaveBeenCalledTimes(1);
    opened.mockRestore();
  });

  it("挑错了文件（.docx）：一句话在弹窗里，一趟请求都不发", async () => {
    backend();
    const screen = await ready();
    await pickFiles(screen, [txtFile("设定.docx", "随便什么内容")]);
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain("只能导入 .txt 或 .md 文件");
    expect(screen.getByRole("alert").textContent).toContain("设定.docx");
    expect(callsOf("POST " + LIST + "/import-text")).toHaveLength(0);
    expect(db.items).toHaveLength(2);
  });

  it("后端拒掉这一份时错话落在弹窗里、点名是哪一份，清单不许多出半条", async () => {
    backend();
    failImport = "这份文件里没有文字";
    const screen = await ready();
    await pickFiles(screen, [txtFile("空的.txt", "   ")]);
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain("这份文件里没有文字");
    expect(screen.getByRole("alert").textContent).toContain("空的.txt");
    expect(db.items).toHaveLength(2);
  });

  it("一次挑五份里坏一份：好的照样进库，只报第一个问题", async () => {
    backend();
    const screen = await ready();
    await pickFiles(screen, [
      txtFile("能导.txt", TEXT_A),
      txtFile("坏掉的.docx", "不算"),
      txtFile("也能导.md", TEXT_B),
    ]);
    await vi.waitFor(() => expect(db.items).toHaveLength(4));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain("坏掉的.docx");
    expect(get(toasts).some((item) => item.message === "已导入「能导」「也能导」")).toBe(true);
  });

  it("后端登记的那份文件不在了也照样能导：这颗钮不再靠它才亮着", async () => {
    // 换一台机器没有 F 盘那份文件（上一版这里那颗是灰的），现在挑本机任意 txt 就能建库
    db = { ...db, file_path: "" };
    backend();
    const screen = await ready();
    const btn = importBtn(screen);
    expect(btn.disabled).toBe(false);
    await pickFiles(screen, [txtFile("我自己写的.txt", "第一份设定")]);
    await vi.waitFor(() => expect(db.items).toHaveLength(3));
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("同一份文件连着挑两次要有反应：交完就清空文件框", async () => {
    backend();
    const screen = await ready();
    await pickFiles(screen, [txtFile("三视图.txt", TEXT_A)]);
    await vi.waitFor(() => expect(callsOf("POST " + LIST + "/import-text")).toHaveLength(1));
    expect(fileBox(screen).value).toBe("");
    await pickFiles(screen, [txtFile("三视图.txt", TEXT_A)]);
    await vi.waitFor(() => expect(callsOf("POST " + LIST + "/import-text")).toHaveLength(2));
    // 同名不覆盖：库里那条顺成了「（2）」
    expect(db.items.map((item) => item.name)).toContain("三视图（2）");
  });

  it("上一份还没交完时再点那颗钮不开第二屏", async () => {
    backend();
    const screen = await ready();
    const hang = http.getMockImplementation()!;
    let settle: (value: unknown) => void = () => {};
    http.mockImplementation((path: string, init?: RequestInit) => {
      const key = (init?.method ?? "GET") + " " + path;
      if (key === "POST " + LIST + "/import-text") {
        return new Promise((resolve) => (settle = resolve));
      }
      return hang(path, init);
    });
    await pickFiles(screen, [txtFile("挂住的.txt", "正文")]);
    await vi.waitFor(() => expect(callsOf("POST " + LIST + "/import-text")).toHaveLength(1));
    // 第二下连系统对话框都不该开：busy 没立起来的话库里会多出两条一样的
    const input = fileBox(screen);
    const clicked = vi.spyOn(input, "click").mockImplementation(() => {});
    await fireEvent.click(importBtn(screen));
    expect(clicked).not.toHaveBeenCalled();
    expect(callsOf("POST " + LIST + "/import-text")).toHaveLength(1);
    settle({ imported: { id: 9, name: "挂住之后回来的", text: "正文", ratio: "4:3", source: "file", sort: 90, created_at: "", updated_at: "" }, name: "挂住之后回来的" });
    await vi.waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    clicked.mockRestore();
  });

  it("底部那句说的是「导入是新增一条」，不再报一个读不到的固定路径", async () => {
    backend();
    const screen = await ready();
    const foot = (await screen.findByText(/导入是新增一条/)).textContent ?? "";
    expect(foot).toContain("路径不交");
    // 登记的那份文件还是提一句：清单上打了「导入」那条是从它来的
    expect(foot).toContain("人物参考图（正面）.txt");
  });
});

// ---------- 绑定出图比例（2026-12-28 苏醒：「把删除和保存放在右边，左边新增一个绑定尺寸比例
// 的按钮，按钮下拉可以选不同比例绑定」；那颗钮从此不再写死 4:3）----------

const bindBtn = (screen: any) => screen.getByRole("button", { name: /^尺寸比例/ }) as HTMLButtonElement;
const openPop = async (screen: any) => {
  await fireEvent.click(bindBtn(screen));
  return screen.findByRole("menu", { name: "绑定出图比例" });
};
const itemOf = (screen: any, label: string) =>
  screen.getByRole("menuitem", { name: label }) as HTMLButtonElement;

describe("绑定出图比例", () => {
  it("这颗排在左边、保存与删除收到右边：改设置和存盘不在同一堆里", async () => {
    backend();
    const screen = await ready();
    const actions = screen.container.querySelector(".cp-actions")!;
    const bind = actions.querySelector(".cp-bind")!;
    const main = actions.querySelector(".cp-actions-main")!;
    expect(bind.compareDocumentPosition(main)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(main.textContent).toContain("保存修改");
    expect(main.textContent).toContain("删除这条");
    // 绑定那颗不许混进右边那组：它是这条预设的一个属性，不是对这条做的动作
    expect(bind.textContent).toContain("尺寸比例");
    expect(main.textContent).not.toContain("尺寸比例");
  });

  it("按钮上写着这一条现在绑的是哪一档；挑另一条就跟着换", async () => {
    backend();
    const screen = await ready();
    expect(bindBtn(screen).textContent).toContain("4:3");
    await fireEvent.click(screen.getByRole("option", { name: /纯背面/ }));
    expect(bindBtn(screen).textContent).toContain("3:4");
    // 换一条不是存盘：光是挑着看，一个字都不该发给后端
    expect(callsOf("PATCH " + LIST + "/2")).toHaveLength(0);
  });

  it("点开出的是档位清单，亮着的是当前那一档；点一档只发 ratio，名字正文一个字不动", async () => {
    backend();
    const screen = await ready();
    const menu = await openPop(screen);
    expect(menu.querySelectorAll("[role=menuitem]").length).toBeGreaterThan(4);
    expect(itemOf(screen, "4:3").getAttribute("aria-current")).toBe("true");
    expect(itemOf(screen, "16:9").getAttribute("aria-current")).toBe("false");
    await fireEvent.click(itemOf(screen, "16:9"));
    await vi.waitFor(() => expect(callsOf("PATCH " + LIST + "/1")).toHaveLength(1));
    expect(bodyOf(callsOf("PATCH " + LIST + "/1")[0][1])).toEqual({ ratio: "16:9" });
    expect(db.items.find((item) => item.id === 1)?.ratio).toBe("16:9");
    expect(db.items.find((item) => item.id === 1)?.text).toBe(TEXT_A);
    expect(bindBtn(screen).textContent).toContain("16:9");
    expect(get(toasts).some((item) => item.message.includes("「三宫格设定」出图比例绑定为 16:9"))).toBe(true);
    // 菜单收掉了：一次选择办完就该走人
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("下拉里有「不绑定比例」这一档，选了它就交空串而不是把那一格删掉", async () => {
    backend();
    const screen = await ready();
    await openPop(screen);
    await fireEvent.click(itemOf(screen, "不绑定比例"));
    await vi.waitFor(() => expect(bodyOf(callsOf("PATCH " + LIST + "/1")[0][1])).toEqual({ ratio: "" }));
    expect(db.items.find((item) => item.id === 1)?.ratio).toBe("");
    expect(bindBtn(screen).textContent).toContain("不绑定");
    expect(get(toasts).some((item) => item.message.includes("不再绑定出图比例"))).toBe(true);
  });

  it("没落库的草稿只改本地：选一档不发请求，点「建这一条」才一起交", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "新建预设" }));
    await fireEvent.input(nameBox(screen), { target: { value: "单人半身" } });
    await fireEvent.input(textBox(screen), { target: { value: "半身，脸要正" } });
    const calls = http.mock.calls.length;
    await openPop(screen);
    await fireEvent.click(itemOf(screen, "3:2"));
    expect(http.mock.calls).toHaveLength(calls);
    expect(bindBtn(screen).textContent).toContain("3:2");
    await fireEvent.click(leadBox(screen, "建这一条"));
    await vi.waitFor(() => expect(callsOf("POST " + LIST)).toHaveLength(1));
    expect(bodyOf(callsOf("POST " + LIST)[0][1])).toEqual({ name: "单人半身", text: "半身，脸要正", ratio: "3:2" });
    expect(db.items.find((item) => item.name === "单人半身")?.ratio).toBe("3:2");
  });

  it("后端不认这一档时按钮退回原来那一档，错话落在弹窗里", async () => {
    backend();
    failRatio = "21:9";
    const screen = await ready();
    await openPop(screen);
    await fireEvent.click(itemOf(screen, "21:9"));
    expect((await screen.findByRole("alert")).textContent).toContain("宽:高");
    await vi.waitFor(() => expect(bindBtn(screen).textContent).toContain("4:3"));
    expect(db.items.find((item) => item.id === 1)?.ratio).toBe("4:3");
  });

  it("下拉开着时 Esc 只收这一层，第二下才轮到关掉整屏", async () => {
    let closed = 0;
    backend();
    const screen = render(CharacterPresetModal, { open: true, onClose: () => { closed += 1; } });
    await screen.findAllByRole("option");
    await openPop(screen);
    await fireEvent.keyDown(screen.getByRole("menu", { name: "绑定出图比例" }), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(closed).toBe(0);
    expect(screen.getByRole("dialog", { name: "预设提示词" })).toBeTruthy();
  });

  it("点下拉外面就收起来，不改任何一档", async () => {
    backend();
    const screen = await ready();
    await openPop(screen);
    const calls = http.mock.calls.length;
    await fireEvent.click(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(http.mock.calls).toHaveLength(calls);
  });
});
