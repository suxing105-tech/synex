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
 * 导入四个动作会发请求，而「新建」连点都不算——它开的是一格还没落库的草稿。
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
/** 非空 = 那份登记在案的文件此刻读不出来，值就是要回给用户的那串路径。 */
let failImport = "";
/** 非空 = 建这一条时后端当场拒掉（模拟另一个窗口刚建了同名的一条）。 */
let clashOnCreate = "";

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
      const id = Math.max(0, ...db.items.map((item) => item.id)) + 1;
      const item: CharacterPreset = {
        id, name, text, source: "manual",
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
    if (method === "POST " + LIST + "/import-file") {
      if (failImport) fail(404, "读不到角色资产文件：" + failImport);
      if (!db.file_path) fail(404, "后端还没说该导入哪份文件");
      const id = Math.max(0, ...db.items.map((item) => item.id)) + 1;
      const item: CharacterPreset = {
        id, name: "人物参考图（正面）", text: "从文件读出来的那一段正文", source: "file",
        sort: Math.max(0, ...db.items.map((entry) => entry.sort)) + 10,
        created_at: "", updated_at: "",
      };
      db.items.push(item);
      if (db.default_id === null) db.default_id = id;
      return { imported: { ...item }, path: db.file_path };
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
      { id: 1, name: "三宫格设定", text: TEXT_A, source: "manual", sort: 10, created_at: "", updated_at: "" } as CharacterPreset,
      { id: 2, name: "纯背面", text: TEXT_B, source: "file", sort: 20, created_at: "", updated_at: "" } as CharacterPreset,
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

beforeEach(() => {
  http.mockReset();
  resetCharacterPresets();
  clearToasts();
  failImport = "";
  clashOnCreate = "";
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
    expect(bodyOf(callsOf("POST " + LIST)[0][1])).toEqual({ name: "单人半身", text: "半身，脸要正" });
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
  it("导入是新增一条并选中它；路径由后端登记，前端一个字都不传", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "从文件导入" }));
    await vi.waitFor(() => expect(callsOf("POST " + LIST + "/import-file")).toHaveLength(1));
    // 传路径等于开一个「读本机任意文件」的口子
    expect(bodyOf(callsOf("POST " + LIST + "/import-file")[0][1])).toEqual({});
    await screen.findByRole("option", { name: /人物参考图/ });
    expect(nameBox(screen).value).toBe("人物参考图（正面）");
    expect(db.items).toHaveLength(3);
    // 导入不动默认：他刚建好的那一条不该被一次导入抢走位置
    expect(db.default_id).toBe(1);
    // 底部那句要告诉他读的是哪份文件，出问题不用猜
    expect(screen.getByText(/从文件导入.*读的是这份/s)).toBeTruthy();
  });

  it("后端还没登记文件时那颗是灰的，标题说明为什么", async () => {
    db = { ...db, file_path: "" };
    backend();
    const screen = await ready();
    const btn = screen.getByRole("button", { name: "从文件导入" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe("后端还没说该导入哪份文件");
    expect(screen.getByText(/后端还没配上要导入的文件/)).toBeTruthy();
  });

  it("导入的小条要报得出导进来的是哪一条（那句得等结果回来才算）", async () => {
    backend();
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "从文件导入" }));
    await vi.waitFor(() => expect(
      get(toasts).some((item) => item.message.includes("已导入「人物参考图（正面）」")),
    ).toBe(true));
  });

  it("一次请求还没回来时再点不动：连点两下不许建出两条", async () => {
    backend();
    const screen = await ready();
    // 把导入那一趟挂住不结：busy 没立起来的话，第二下会又发一次、库里多出两条
    const hang = http.getMockImplementation()!;
    let settle: (value: unknown) => void = () => {};
    http.mockImplementation((path: string, init?: RequestInit) => {
      const key = (init?.method ?? "GET") + " " + path;
      if (key === "POST " + LIST + "/import-file") {
        return new Promise((resolve) => (settle = resolve));
      }
      return hang(path, init);
    });
    const btn = screen.getByRole("button", { name: "从文件导入" });
    await fireEvent.click(btn);
    await fireEvent.click(btn);
    expect(callsOf("POST " + LIST + "/import-file")).toHaveLength(1);
    settle({ imported: { id: 9, name: "挂住之后回来的", text: "正文", source: "file", sort: 90, created_at: "", updated_at: "" }, path: "F:/x.txt" });
    await vi.waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
  });
  it("文件读不到时错话落在弹窗里，清单不许多出半条", async () => {
    backend();
    failImport = "F:/常用/被挪走了.txt";
    const screen = await ready();
    await fireEvent.click(screen.getByRole("button", { name: "从文件导入" }));
    expect((await screen.findByRole("alert")).textContent).toContain("读不到角色资产文件");
    expect(db.items).toHaveLength(2);
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });
});
