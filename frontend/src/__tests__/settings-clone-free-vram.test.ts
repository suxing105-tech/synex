import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import CloneTemplates from "../components/CloneTemplates.svelte";

/**
 * 设置 → 再次创作里那颗「释放显存」。
 *
 * 这一枪本来就有三种收场（清成了 / 后端说不行 / 请求根本没走通），而它清不成不是谁的错：
 * 三条都不许报红，只许在那行灰字里说清没清成。批尾自动清那一次是 lib/upscale.ts 的口径，
 * 这里测的是手动那一次。
 */
const http = vi.fn();
vi.mock("../lib/api", () => ({
  itemsApi: { list: vi.fn(async () => ({ items: [], total: 0 })) },
  imagesApi: { list: vi.fn(async () => ({ items: [], total: 0 })) },
  comfyuiApi: { status: vi.fn(async () => ({ running: true, enabled: true, url: "" })) },
  http: (path: string, init?: RequestInit) => (globalThis as any).__http(path, init),
}));
(globalThis as any).__http = http;
vi.mock("../lib/tauri", () => ({ isTauri: vi.fn(), selectWorkflowJsonPath: vi.fn() }));

const baseRoutes = () => ({
  "/api/clone/templates": { items: [] },
  "/api/clone/templates/hidden": { items: [] },
});

function routes(map: Record<string, unknown>) {
  http.mockImplementation(async (path: string, init?: RequestInit) => {
    const key = Object.keys(map).filter((k) => path.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (!key) throw new Error(`未预演的接口：${path}`);
    const value = map[key];
    return typeof value === "function" ? (value as (i?: RequestInit) => unknown)(init) : value;
  });
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const notice = () => document.querySelector('[role="status"]')?.textContent ?? "";

it("清成了就说清了，并且说清下一条会慢", async () => {
  routes({ ...baseRoutes(), "/api/integrations/comfyui/free-vram": { released: true, reason: "" } });
  const screen = render(CloneTemplates);
  await fireEvent.click(screen.getByRole("button", { name: "释放显存" }));
  await waitFor(() => expect(notice()).toContain("已让 ComfyUI 交还"));
  expect(notice()).toContain("重新加载");
  expect(http).toHaveBeenCalledWith("/api/integrations/comfyui/free-vram", { method: "POST" });
  expect(screen.container.querySelector(".text-danger")).toBeNull();
});

it("后端说没清成也只说一句话，不报红", async () => {
  routes({ ...baseRoutes(), "/api/integrations/comfyui/free-vram": { released: false, reason: "disabled" } });
  const screen = render(CloneTemplates);
  await fireEvent.click(screen.getByRole("button", { name: "释放显存" }));
  await waitFor(() => expect(notice()).toContain("没清成"));
  expect(screen.container.querySelector(".text-danger")).toBeNull();
});

it("请求本身没走通也不报红：清显存是顺手收拾一下，不是任务失败", async () => {
  routes({
    ...baseRoutes(),
    "/api/integrations/comfyui/free-vram": () => { throw new Error("sidecar 挂了"); },
  });
  const screen = render(CloneTemplates);
  await fireEvent.click(screen.getByRole("button", { name: "释放显存" }));
  await waitFor(() => expect(notice()).toContain("没走通"));
  expect(screen.container.querySelector(".text-danger")).toBeNull();
});

it("在飞的时候按钮按下去没反应：连着打两次只是多清一次", async () => {
  // 先给一个空函数占位：写成 | null 会被 TS 在调用点收窄成 never（赋值只发生在回调里）
  let resolveFree: (v: unknown) => void = () => {};
  routes({
    ...baseRoutes(),
    "/api/integrations/comfyui/free-vram": () => new Promise((resolve) => { resolveFree = resolve; }),
  });
  const screen = render(CloneTemplates);
  const button = screen.getByRole("button", { name: "释放显存" }) as HTMLButtonElement;
  await fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(true));
  await fireEvent.click(button);
  expect(http.mock.calls.filter((c) => String(c[0]).endsWith("free-vram"))).toHaveLength(1);
  resolveFree({ released: true, reason: "" });
  await waitFor(() => expect(button.disabled).toBe(false));
});
