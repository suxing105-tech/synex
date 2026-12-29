import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { CharacterPreset } from "../lib/character-presets";

/**
 * 预设提示词这一侧的纯逻辑：接口怎么拼、清单怎么缓存、清单亮的是哪一条、
 * 编辑框那两格什么时候算填好了。这些都不挂 DOM，直接单测；管理弹窗那一半在
 * character-preset-modal.test.ts，按钮本身和右键菜单在 clone-modal.test.ts。
 */
const http = vi.fn();
// vi.mock 的工厂会被提到 import 上面，取不到这里的 http，所以走 globalThis 现取。
vi.mock("../lib/api", () => ({
  http: (path: string, init?: RequestInit) => (globalThis as any).__http(path, init),
}));
(globalThis as any).__http = http;

const {
  characterPresetDefaultId,
  characterPresetFilePath,
  characterPresets,
  characterPresetsApi,
  choosePresetAsDefault,
  loadCharacterPresets,
  bytesToBase64,
  presetFileError,
  presetFilePayload,
  presetNameError,
  presetRatioLabel,
  presetRatioOf,
  presetSizeLabel,
  presetTextError,
  presetToInsert,
  PRESET_IMPORT_ACCEPT,
  PRESET_NAME_MAX,
  PRESET_RATIO_CHOICES,
  PRESET_RATIO_FALLBACK,
  PRESET_RATIO_NONE,
  resetCharacterPresets,
} = await import("../lib/character-presets");

function preset(over: Partial<CharacterPreset> = {}): CharacterPreset {
  return {
    id: 1, name: "三宫格设定", text: "以输入的参考图为唯一人物身份与造型依据。", ratio: "4:3",
    source: "manual", sort: 0, created_at: "", updated_at: "",
    ...over,
  };
}

const LIST = "/api/clone/character-presets";
const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body));
/** 只数读清单那一条：读不带 method，写操作都带。 */
const listCalls = () => http.mock.calls.filter((call) => call[0] === LIST && !call[1]).length;

beforeEach(() => {
  http.mockReset();
  resetCharacterPresets();
});

describe("接口怎么拼", () => {
  it("六个方法打的是后端那六个口子，方法对了、id 拼在末尾", async () => {
    http.mockResolvedValue({});
    await characterPresetsApi.list();
    await characterPresetsApi.create({ name: "三宫格", text: "正文" });
    await characterPresetsApi.update(7, { text: "改过的正文" });
    await characterPresetsApi.remove(7);
    await characterPresetsApi.setDefault(null);
    await characterPresetsApi.importPicked({ name: "甲.txt", data: "5Lit5paH" });
    expect(http.mock.calls.map((call) => [String(call[0]), (call[1] as RequestInit | undefined)?.method]))
      .toEqual([
        [LIST, undefined],
        [LIST, "POST"],
        [LIST + "/7", "PATCH"],
        [LIST + "/7", "DELETE"],
        [LIST + "/default", "PUT"],
        [LIST + "/import-text", "POST"],
      ]);
  });

  it("PATCH 只发出现过的字段：没写那一格后端不许动", async () => {
    http.mockResolvedValue({});
    await characterPresetsApi.update(7, { text: "只改正文" });
    expect(bodyOf(http.mock.calls[0][1])).toEqual({ text: "只改正文" });
    await characterPresetsApi.setDefault(9);
    expect(bodyOf(http.mock.calls[1][1])).toEqual({ preset_id: 9 });
    // 导文件交的是「文件名 + 内容 base64」，没有路径这一项
    await characterPresetsApi.importPicked({ name: "甲.txt", data: "5Lit5paH" });
    expect(bodyOf(http.mock.calls[2][1])).toEqual({ name: "甲.txt", data: "5Lit5paH" });
  });

  it("名字上限与后端同一颗数，两边不各定一颗", () => {
    expect(PRESET_NAME_MAX).toBe(40);
  });
});

describe("清单缓存", () => {
  it("第一次要用的时候才拉，之后复用同一份；reset 之后重新拉", async () => {
    http.mockResolvedValue({ items: [preset()], default_id: 1, file_path: "F:/常用/人物参考图.txt" });
    const first = await loadCharacterPresets();
    expect(listCalls()).toBe(1);
    expect(first.items.map((item) => item.name)).toEqual(["三宫格设定"]);
    expect(first.default_id).toBe(1);
    expect(first.file_path).toBe("F:/常用/人物参考图.txt");
    await loadCharacterPresets();
    expect(listCalls()).toBe(1);
    resetCharacterPresets();
    await loadCharacterPresets();
    expect(listCalls()).toBe(2);
  });

  it("右键连着按两下只发一次请求：在飞的那一次就是答案", async () => {
    let settle: (value: unknown) => void = () => {};
    http.mockImplementation(() => new Promise((resolve) => (settle = resolve)));
    const first = loadCharacterPresets();
    const second = loadCharacterPresets();
    expect(listCalls()).toBe(1);
    // 同一个 promise，不是「两个各自 resolve 出长得一样的东西」——两回都得看见同一份清单
    expect(first).toBe(second);
    settle({ items: [preset()], default_id: 1, file_path: "" });
    expect((await first).items).toHaveLength(1);
    expect(listCalls()).toBe(1);
  });

  it("拉失败不许留下「已经加载过」：下一次右键还能重试", async () => {
    http.mockRejectedValueOnce(new Error("后端没起来"));
    await expect(loadCharacterPresets()).rejects.toThrow("后端没起来");
    expect(get(characterPresets)).toEqual([]);
    http.mockResolvedValue({ items: [preset()], default_id: 1, file_path: "" });
    await loadCharacterPresets();
    expect(listCalls()).toBe(2);
    expect(get(characterPresets)).toHaveLength(1);
  });

  it("管理弹窗改完库要 force 拉新：菜单不能还画着缓存那份", async () => {
    http.mockResolvedValue({ items: [preset()], default_id: 1, file_path: "" });
    await loadCharacterPresets();
    http.mockResolvedValue({ items: [preset({ id: 2, name: "纯背面" })], default_id: 2, file_path: "F:/x.txt" });
    const fresh = await loadCharacterPresets(true);
    expect(listCalls()).toBe(2);
    expect(fresh.items.map((item) => item.name)).toEqual(["纯背面"]);
    expect(get(characterPresetDefaultId)).toBe(2);
    expect(get(characterPresetFilePath)).toBe("F:/x.txt");
  });

  it("后端回了个缺字段的东西不许炸：清单退成空、路径退成空串", async () => {
    http.mockResolvedValue({});
    const list = await loadCharacterPresets();
    expect(list.items).toEqual([]);
    expect(list.default_id).toBeNull();
    expect(list.file_path).toBe("");
    expect(get(characterPresets)).toEqual([]);
    expect(get(characterPresetDefaultId)).toBeNull();
    expect(get(characterPresetFilePath)).toBe("");
  });
});

describe("清单亮哪一条、管理弹窗落在哪一条", () => {
  it("默认那条在就填它，不看清单顺序", () => {
    const items = [preset({ id: 1, name: "三宫格" }), preset({ id: 2, name: "纯背面" })];
    expect(presetToInsert(items, 2)?.name).toBe("纯背面");
    expect(presetToInsert(items, 1)?.name).toBe("三宫格");
  });

  it("默认丢了（刚被删、还没设过、接口被旧版本截断）退清单第一条", () => {
    const items = [preset({ id: 5, name: "三宫格" })];
    // 后端删掉默认那条时自己会把默认交给剩下的第一条，退第一条只是兜住没交成的那一下
    expect(presetToInsert(items, 9)?.name).toBe("三宫格");
    expect(presetToInsert(items, null)?.name).toBe("三宫格");
  });

  it("一条都没有时挑不出预设，让调用方去说「去建一条」", () => {
    expect(presetToInsert([], null)).toBeNull();
    expect(presetToInsert(undefined as unknown as CharacterPreset[], null)).toBeNull();
  });
});

describe("设默认", () => {
  it("先画本地再写库：菜单里那颗勾不等网络往返", async () => {
    let settle: (value: unknown) => void = () => {};
    http.mockImplementation((_path: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Promise((resolve) => (settle = resolve))
        : Promise.resolve({ items: [preset({ id: 3 })], default_id: null, file_path: "" }));
    await loadCharacterPresets();
    expect(get(characterPresetDefaultId)).toBeNull();
    const saving = choosePresetAsDefault(3);
    // 菜单这时候已经关了，不回一条勾他会以为刚才点的那条没生效
    expect(get(characterPresetDefaultId)).toBe(3);
    settle({ default_id: 3 });
    expect(await saving).toBe(3);
  });

  it("后端回了哪一条就以哪一条为准，不许自己留个假的勾", async () => {
    // 后端在他挑的那条已经不存在时，会把默认交给剩下的某一条
    http.mockResolvedValue({ default_id: 8 });
    expect(await choosePresetAsDefault(3)).toBe(8);
    expect(get(characterPresetDefaultId)).toBe(8);
  });

  it("清空默认（最后一条被删）也要落到 store 上，不能留着指向空气", async () => {
    http.mockResolvedValue({ default_id: null });
    expect(await choosePresetAsDefault(null)).toBeNull();
    expect(get(characterPresetDefaultId)).toBeNull();
  });
});

describe("管理弹窗那两格的即时提示", () => {
  it("名字：空的、超长的、和别条重名的都拦在提交之前", () => {
    expect(presetNameError("", [])).toBe("先给它起个名字");
    expect(presetNameError("   ", [])).toBe("先给它起个名字");
    expect(presetNameError("甲", [" 甲 "])).toBe("已经有这样一条预设了，换一个名字");
    expect(presetNameError("字".repeat(PRESET_NAME_MAX), [])).toBe("");
    expect(presetNameError("字".repeat(PRESET_NAME_MAX + 1), [])).toBe("名字最长 " + PRESET_NAME_MAX + " 个字");
  });

  it("改名时不算自己跟自己重名", () => {
    // 弹窗传进来的 others 已经把这一条排除了，这边只按名单判
    expect(presetNameError("三宫格设定", ["纯背面"])).toBe("");
  });

  it("正文只判空，长度归后端说，两处不各说一遍", () => {
    expect(presetTextError("")).toBe("正文不能为空");
    expect(presetTextError(" \n\t ")).toBe("正文不能为空");
    expect(presetTextError("一个字")).toBe("");
    expect(presetTextError("字".repeat(300_000))).toBe("");
  });
});

describe("清单上的字数读数", () => {
  it("四位数堆在清单里读不出粗细：过一千按千字报", () => {
    expect(presetSizeLabel("")).toBe("空");
    expect(presetSizeLabel("   \n ")).toBe("空");
    expect(presetSizeLabel("字".repeat(999))).toBe("999 字");
    expect(presetSizeLabel("字".repeat(1000))).toBe("1.0k 字");
    expect(presetSizeLabel("字".repeat(1234))).toBe("1.2k 字");
    expect(presetSizeLabel(undefined as unknown as string)).toBe("空");
  });
});

describe("一条预设绑的出图比例", () => {
  it("库里写的是什么就用什么，包括那格明明是空的（空＝不绑定，不是没填）", () => {
    expect(presetRatioOf(preset({ ratio: "3:4" }))).toBe("3:4");
    expect(presetRatioOf(preset({ ratio: "" }))).toBe(PRESET_RATIO_NONE);
    expect(presetRatioOf(preset({ ratio: " 16:9 " }))).toBe("16:9");
  });

  it("服务器压根没回这一格才退到 4:3：那是 0.2.62 的行为，不是随便挑的一个数", () => {
    expect(presetRatioOf(preset({ ratio: undefined as unknown as string }))).toBe(PRESET_RATIO_FALLBACK);
    expect(presetRatioOf(null)).toBe(PRESET_RATIO_FALLBACK);
  });

  it("那颗钮上的字说得出当前是哪一档，不绑定时也说得出口", () => {
    expect(presetRatioLabel("3:4")).toContain("3:4");
    expect(presetRatioLabel(PRESET_RATIO_NONE)).toContain("不绑定");
  });

  it("档位名单里有横有竖有方，且不重复；兜底那一档必须在名单里", () => {
    expect(new Set(PRESET_RATIO_CHOICES).size).toBe(PRESET_RATIO_CHOICES.length);
    expect(PRESET_RATIO_CHOICES).toContain("4:3");
    expect(PRESET_RATIO_CHOICES).toContain(PRESET_RATIO_FALLBACK);
    expect(PRESET_RATIO_CHOICES.filter((r) => Number(r.split(":")[0]) < Number(r.split(":")[1])))
      .toEqual(expect.arrayContaining(["3:4", "2:3", "9:16"]));
  });
});

describe("从文件框里挑来的那份文件", () => {
  it("文件框只认后端肯接的那几类扩展名", () => {
    // 两处一份名单：后端 character_presets.IMPORT_SUFFIXES，前端这一颗
    expect(PRESET_IMPORT_ACCEPT).toBe(".txt,.md,.markdown");
    expect(presetFileError("人物设定.txt")).toBe("");
    expect(presetFileError("三视图.MD")).toBe("");
    expect(presetFileError("SKILL.markdown")).toBe("");
  });

  it("挑错了文件要说人话：.docx 和不带扩展名的都不接", () => {
    expect(presetFileError("人物设定.docx")).toContain("只能导入 .txt 或 .md 文件");
    expect(presetFileError("没有扩展名")).toContain("只能导入 .txt 或 .md 文件");
  });

  it("中文正文按字节交，一个字符都不在这里解", async () => {
    const file = new File(["以输入的参考图为唯一人物身份"], "人物设定.txt", { type: "text/plain" });
    const sent = await presetFilePayload(file);
    expect(sent.name).toBe("人物设定.txt");
    expect(Buffer.from(sent.data, "base64").toString("utf8")).toBe("以输入的参考图为唯一人物身份");
    // 记事本「另存为 ANSI」那份是 GBK：0xD6 0xD0 是 GBK 的「中」，UTF-8 解不开这两个字节。
    // 这一条钉的是「连看一眼都不看，原样带过去」——判编码是后端 read_text_bytes 那三试的事
    const gbkZhong = new Uint8Array([0xd6, 0xd0]);
    expect(bytesToBase64(gbkZhong)).toBe(Buffer.from(gbkZhong).toString("base64"));
  });

  it("一份长文件分块转 base64，边界上不许多出一个字符", () => {
    // 4095 = 内部那块 chunk（3 的倍数：不然每块末尾都带补位，拼起来的串解到第一个补位就停）。
    // 这几档是踩出来的：4096 / 4097 那一档以前实打实少一个字节
    for (const size of [0, 1, 2, 3, 4, 4094, 4095, 4096, 4097, 8191, 12000]) {
      const raw = new Uint8Array(Array.from({ length: size }, (unused, at) => at % 251));
      const back = Buffer.from(bytesToBase64(raw), "base64");
      expect(back.length).toBe(size);
      expect([...back]).toEqual([...raw]);
    }
  });
});
