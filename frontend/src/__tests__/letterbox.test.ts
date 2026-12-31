import { describe, expect, it } from "vitest";
import { containFrame, splitWithinFrame } from "../lib/letterbox";

/**
 * 分割对比的「画面落位」算术（2026-12-30 苏醒：「对比的线不要超出图片或视频」）。
 *
 * 这份除法之所以从两个组件里抽出来放进 lib/letterbox.ts，就是为了让它能像这样直接喂数字：
 * happy-dom 没有 ResizeObserver、getBoundingClientRect 回来全是 0，组件那一侧量不到任何东西，
 * 断言只能写在算术上（同一套口径见 lib/clone-canvas.ts 开头那段）。
 */

describe("containFrame：contain 之后画面到底占哪一圈", () => {
  it("信合比画面高：画面顶满宽度，上下各留一条黑边（截图里线穿出去的那种）", () => {
    // 600×1000 的信合放 2:1 的画面 → 画面只有中间 600×300，上下各 350 是黑边
    expect(containFrame({ w: 600, h: 1000 }, { w: 2000, h: 1000 })).toEqual({
      left: 0, top: 350, width: 600, height: 300,
    });
  });

  it("信合比画面宽：画面顶满高度，左右各留一条黑边", () => {
    // scale = min(1000/1000, 600/2000) = 0.3 → 画面 300×600，左右各 (1000-300)/2 = 350
    expect(containFrame({ w: 1000, h: 600 }, { w: 1000, h: 2000 })).toEqual({
      left: 350, top: 0, width: 300, height: 600,
    });
  });

  it("比例正好相等时没有黑边，框就是信合本身", () => {
    expect(containFrame({ w: 800, h: 450 }, { w: 1920, h: 1080 })).toEqual({
      left: 0, top: 0, width: 800, height: 450,
    });
  });

  it("尺寸还没量到时退回整块信合：宁可先多画一帧，也不把分割线压成 0 宽让人拖不动", () => {
    // 媒体元数据没来（图片 onload 前、视频 loadedmetadata 前）
    expect(containFrame({ w: 800, h: 450 }, { w: 0, h: 0 })).toEqual({ left: 0, top: 0, width: 800, height: 450 });
    // 信合还没排版（单测环境）
    expect(containFrame({ w: 0, h: 0 }, { w: 1920, h: 1080 })).toEqual({ left: 0, top: 0, width: 0, height: 0 });
  });
});

describe("splitWithinFrame：指针的横坐标换成画面内的百分比", () => {
  const frame = { left: 0, top: 350, width: 600, height: 300 };

  it("画面左沿是 0、中线是 50、右沿是 100", () => {
    expect(splitWithinFrame(frame, 0)).toBe(0);
    expect(splitWithinFrame(frame, 300)).toBe(50);
    expect(splitWithinFrame(frame, 600)).toBe(100);
  });

  it("黑边里那一段钳在两端：命中区还是整块信合，但线不跟着跑进黑边", () => {
    // 左右有黑边的框（画面从 200 到 800）：0 和 1000 都在信合里、都在画面外
    const sideBars = { left: 200, top: 0, width: 600, height: 600 };
    expect(splitWithinFrame(sideBars, 0)).toBe(0);
    expect(splitWithinFrame(sideBars, -50)).toBe(0);
    expect(splitWithinFrame(sideBars, 1000)).toBe(100);
    expect(splitWithinFrame(sideBars, 500)).toBe(50);
  });

  it("量不到框的时候不抖：停在中间", () => {
    expect(splitWithinFrame({ left: 0, top: 0, width: 0, height: 0 }, 123)).toBe(50);
  });
});
