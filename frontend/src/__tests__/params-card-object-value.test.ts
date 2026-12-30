import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/svelte";
import ParamsCard from "../components/ParamsCard.svelte";

// 回归：结构化参数值以前直接 String(v)，界面上渲染成 [object Object]
// （苏醒在浅色身截图里圈到的那一行 used_loras）。这里渲染真组件，
// 证明修的是看得见的地方，而不只是纯函数算得对。
vi.mock("../lib/ws", () => ({ copyText: vi.fn(async () => true) }));

describe("ParamsCard 的结构化参数值", () => {
  it("抽到 LoRA 后不再多出一行读不出来的原始键", () => {
    render(ParamsCard, {
      parameters: { steps: 8, used_loras: [{ name: "ghibsky", strength: 0.6 }] },
      detail: { steps: 8 },
      loras: [{ name: "ghibsky", weight: 0.6 }],
    });
    const text = document.body.textContent || "";
    expect(text).not.toContain("[object Object]");
    expect(text).not.toContain("used_loras");
    expect(text).toContain("ghibsky");
  });

  it("抽不出 LoRA 时那一行仍然在，但显示成能读的值", () => {
    render(ParamsCard, {
      parameters: { used_loras: [{ name: "ghibsky", strength: 0.6 }] },
      detail: {},
      loras: [],
    });
    const text = document.body.textContent || "";
    expect(text).toContain("used_loras");
    expect(text).toContain("ghibsky@0.60");
    expect(text).not.toContain("[object Object]");
  });
});
