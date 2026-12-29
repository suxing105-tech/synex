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
 * 右栏那两块默认就是打开的（2026-12-29 苏醒：「右侧栏的原始提示词和生成参数我希望
 * 默认就是打开状态」）。
 *
 * 改之前两块都得先点一下才看得见：原始提示词默认只剩两行截断预览，完整参数收在
 * 「查看完整参数」那颗箭头后面，而且换一张图又收回去，等于每次都要重新点。右栏最该
 * 读的内容被压在点击后面，这一版把默认方向掉过来：挂上就展开，收起才是用户在这张图
 * 上的手动选择。
 *
 * 反向提示词不在点名范围里，仍旧默认折叠成两行预览——那一块也钉住，别下一轮顺手改掉。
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

describe("右栏挂上一张图片时默认就是打开的", () => {
  it("原始提示词摊开、完整参数展开，展开记号的箭头跟着朝下", async () => {
    stubBackend();
    selectedDetail.set(imageDetail(7));
    const ui = render(DetailPanel, { active: false });
    await tick();

    const opened = ui.container.querySelectorAll(OPEN_BOX);
    expect(opened).toHaveLength(1);
    expect(opened[0].textContent).toContain("请按九宫格排列作画。");
    // 反向提示词不在点名范围：仍旧默认折叠，整栏不至于被两块长文撑满
    expect(ui.container.querySelectorAll(CLAMPED_BOX)).toHaveLength(1);

    const params = ui.container.querySelector("details.workbench-disclosure") as HTMLDetailsElement;
    expect(params, "完整参数那块是 details，默认要带着 open").toBeTruthy();
    expect(params.open).toBe(true);
    expect(params.textContent).toContain("euler_a");
    // 箭头要跟着 open 转成朝下：默认打开时那颗记号不能再指着「没展开」
    expect(panelRaw).toMatch(/\.workbench-disclosure\[open\] > summary::before \{[^}]*rotate\(45deg\)/);
  });

  it("手动收起之后换一张图：回到默认打开，不把上一张的收起带过去", async () => {
    stubBackend();
    selectedDetail.set(imageDetail(7));
    const ui = render(DetailPanel, { active: false });
    await tick();
    const params = ui.container.querySelector("details.workbench-disclosure") as HTMLDetailsElement;
    await fireEvent.click(params.querySelector("summary") as HTMLElement);
    expect(params.open).toBe(false);

    selectedDetail.set(imageDetail(8));
    await tick();
    expect(params.open).toBe(true);
  });
});
