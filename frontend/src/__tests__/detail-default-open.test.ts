import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import DetailPanel from "../components/DetailPanel.svelte";
import PromptCard from "../components/PromptCard.svelte";
import { selectedDetail } from "../lib/stores";
import type { ImageDetail } from "../lib/types";

/**
 * 右栏那两块的默认开合，口径以 2026-12-29 当晚为准：原始提示词摊开、完整参数收起。
 *
 * - 2026-12-28 苏醒：「右侧栏的原始提示词和生成参数我希望默认就是打开状态」——两块一起掉成
 *   挂上就展开。
 * - 2026-12-29 当晚苏醒：「右侧栏的生成参数我希望默认收起」——只把生成参数那一半掉回去。原始
 *   提示词是他天天要读的那一块，仍旧挂上就展开；完整参数（采样 / 模型 / 尺寸 / 其他）是偶尔
 *   核对的东西，整块摊开时把提示词和队列挤出首屏。收起态那一行上留着 Seed，最常看的一项不藏。
 *
 * 展开是用户在这张图上的手动选择，换一张回到默认收起（和 workflowOpen 同一口径）。
 * 反向提示词从来不在点名范围里，一直默认折叠成两行预览，这块也钉住，别下一轮顺手改掉。
 */

const here = dirname(fileURLToPath(import.meta.url));
const panelRaw = readFileSync(resolve(here, "..", "components", "DetailPanel.svelte"), "utf8");

vi.mock("../lib/toast", () => ({ pushToast: vi.fn(() => 1) }));

/** 挂 DetailPanel 会连带挂反推面板，它进来就先问后端：这里一次假掉，不许真连网络。 */
function stubBackend() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = typeof input === "string" ? input : String((input as Request).url ?? "");
      const body: unknown = url.includes("/api/model-configs")
        ? []
        : url.includes("/reverse-prompts")
          ? { items: [], total: 0, running: false }
          : {};
      return { ok: true, status: 200, json: async () => body } as Response;
    }),
  );
}

const LONG_PROMPT = "请按九宫格排列作画。\n" + "每一格换一个景别与技术手法。".repeat(24);

/** 一张带工作流原文与完整参数的图片：字段给全，别拿 as 把类型检查糊过去。 */
function imageDetail(id: number): ImageDetail {
  return {
    id,
    kind: "image",
    path: "C:/SeekX-Data/a-" + id + ".png",
    filename: "a-" + id + ".png",
    original_url: "/api/images/" + id + "/file",
    thumbnail_url: "/api/images/" + id + "/file?max=256",
    play_url: null,
    playable: null,
    width: 1024,
    height: 1024,
    duration_seconds: null,
    video_codec: null,
    audio_codec: null,
    fps: null,
    mtime: 1700000000,
    size_bytes: 2048,
    folder_ids: [],
    tags: [],
    model: "sd_xl_base",
    seed: 4242,
    positive_prompt: LONG_PROMPT,
    negative_prompt: "低质量, 模糊",
    parameters: { seed: 4242, steps: 30 },
    workflow: "",
    sampler: "euler_a",
    steps: 30,
    cfg: 7,
    format: "PNG",
    created_at: null,
    indexed_at: null,
  };
}

/** 展开态那块是 384px 的滚动正文框，折叠态是两行预览。 */
const OPEN_BOX = ".prompt-box.max-h-96";
const CLAMPED_BOX = ".prompt-box.max-h-16";
/** 完整参数那块是原生 details：收起时没有 open 属性，内容留在 DOM 里但不渲染。 */
const PARAMS = "details.workbench-disclosure";

afterEach(() => {
  cleanup();
  selectedDetail.set(null);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("PromptCard 展开与否由调用方定", () => {
  it("传 initiallyExpanded：挂上直接是展开全文那块，不用先点一下", () => {
    const ui = render(PromptCard, {
      title: "原始提示词",
      text: LONG_PROMPT,
      copyLabel: "工作流提示词",
      initiallyExpanded: true,
    });
    const box = ui.container.querySelector(OPEN_BOX);
    expect(box, "默认展开时应该直接渲染展开全文那块").toBeTruthy();
    expect(box!.textContent).toContain("请按九宫格排列作画。");
    expect(ui.container.querySelector("button[aria-expanded='true']")).toBeTruthy();
  });

  it("不传还是默认两行预览：反向提示词那一块靠它兜着", () => {
    const ui = render(PromptCard, { title: "工作流负向提示词", text: "低质量, 模糊", copyLabel: "反向提示词" });
    expect(ui.container.querySelector(OPEN_BOX)).toBeNull();
    expect(ui.container.querySelector(CLAMPED_BOX)).toBeTruthy();
  });
});

describe("右栏挂上一张图片时：提示词摊开、完整参数收起", () => {
  it("原始提示词摊开；完整参数默认收起，Seed 仍旧写在收起那一行上", async () => {
    stubBackend();
    selectedDetail.set(imageDetail(7));
    const ui = render(DetailPanel, { active: false });
    await tick();

    const opened = ui.container.querySelectorAll(OPEN_BOX);
    expect(opened).toHaveLength(1);
    expect(opened[0].textContent).toContain("请按九宫格排列作画。");
    // 反向提示词不在点名范围：仍旧默认折叠，整栏不至于被两块长文撑满
    expect(ui.container.querySelectorAll(CLAMPED_BOX)).toHaveLength(1);

    const params = ui.container.querySelector(PARAMS) as HTMLDetailsElement;
    expect(params, "完整参数那块是原生 details").toBeTruthy();
    expect(params.hasAttribute("open"), "默认收起：别一挂上就把采样/模型/尺寸那一大坨摊在首屏").toBe(false);
    const summary = params.querySelector("summary") as HTMLElement;
    expect(summary.textContent).toContain("查看完整参数");
    expect(summary.textContent, "收起态也要看得见 Seed").toContain("Seed 4242");

    // 点一下才是那块参数表
    await fireEvent.click(summary);
    expect(params.open, "点 summary 要能展开").toBe(true);
    expect(params.textContent).toContain("euler_a");
    // 箭头跟着 open 走：收起朝右、展开朝下，两条规则缺一颗记号就开始骗人
    expect(panelRaw).toMatch(/\.workbench-disclosure > summary::before \{[^}]*rotate\(-45deg\)/);
    expect(panelRaw).toMatch(/\.workbench-disclosure\[open\] > summary::before \{[^}]*rotate\(45deg\)/);
  });

  it("手动展开之后换一张图：回到默认收起，不把上一张的展开带过去", async () => {
    stubBackend();
    selectedDetail.set(imageDetail(7));
    const ui = render(DetailPanel, { active: false });
    await tick();
    const params = ui.container.querySelector(PARAMS) as HTMLDetailsElement;
    await fireEvent.click(params.querySelector("summary") as HTMLElement);
    expect(params.open).toBe(true);

    selectedDetail.set(imageDetail(8));
    await tick();
    expect(params.open, "换图回到默认收起").toBe(false);
  });
});
