import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  CROP_MIN_EDGE,
  CROP_RATIOS,
  clampCropRect,
  cropCanApply,
  cropDeltaFromClient,
  cropIsReal,
  cropIsWholeImage,
  cropPointFromClient,
  cropReadout,
  cropRectApplyRatio,
  cropRectFromDrag,
  cropRectMove,
  cropRectResize,
  cropRectToStyle,
  fullImageRect,
  type CropRect,
} from "../lib/crop-rect";

/**
 * 裁切框的算法闸。这些用例每一条都对应「用户会怎么把框弄坏」：
 * 反向拖、拖出画外、拖成负数、锁比例时顶到边、竖图切横比例。
 * 算法错了不会报错，只会裁掉本来该留下的像素，而且裁完就回不来了（除了那 20 份备份）。
 */

const SIZE = { w: 100, h: 60 };
const box = (x: number, y: number, w: number, h: number): CropRect => ({ x, y, w, h });
/** 比例对上了没有（整数化允许 ±1px）。 */
const isRatio = (r: CropRect, ratio: number) =>
  Math.abs(r.w / r.h - ratio) < 0.02 || Math.abs(r.w - r.h * ratio) <= 1;

describe("裁切框：夹紧与归一", () => {
  it("越界的框拉回画面里，宽高不许是负的", () => {
    expect(clampCropRect(box(90, 55, 40, 40), SIZE)).toEqual(box(90, 55, 10, 5));
    expect(clampCropRect(box(-10, -10, 30, 20), SIZE)).toEqual(box(0, 0, 20, 10));
    expect(clampCropRect(box(10, 10, -5, -5), SIZE)).toEqual(box(10, 10, 0, 0));
  });

  it("尺寸还没量到（0×0）时给一个空框，不返回 NaN", () => {
    expect(clampCropRect(box(1, 2, 3, 4), { w: 0, h: 0 })).toEqual(box(0, 0, 0, 0));
  });

  it("整图框就是源尺寸", () => {
    expect(fullImageRect(SIZE)).toEqual(box(0, 0, 100, 60));
  });
});

describe("裁切框：拖出来", () => {
  it("往右下拖与往左上拖得到同一个框（反向拖不产生负宽高）", () => {
    const a = cropRectFromDrag({ x: 70, y: 40 }, { x: 20, y: 10 }, SIZE);
    const b = cropRectFromDrag({ x: 20, y: 10 }, { x: 70, y: 40 }, SIZE);
    expect(a).toEqual(box(20, 10, 50, 30));
    expect(a).toEqual(b);
  });

  it("拖出画外夹在边上，不越界", () => {
    expect(cropRectFromDrag({ x: 80, y: 40 }, { x: 400, y: 400 }, SIZE)).toEqual(box(80, 40, 20, 20));
  });

  it("锁着比例拖：框在拖出的外接盒里，锚在按下那一角", () => {
    const r = cropRectFromDrag({ x: 10, y: 10 }, { x: 90, y: 90 }, SIZE, 1);
    expect(r).toEqual(box(10, 10, 50, 50)); // 外接盒 80×80，画面只有 60 高 → 收到 50×50 以内
    expect(isRatio(r, 1)).toBe(true);
  });

  it("往回拖（锚点在右下角）时框贴着右下角长", () => {
    const r = cropRectFromDrag({ x: 90, y: 50 }, { x: 50, y: 10 }, SIZE, 1);
    expect(r.x + r.w).toBe(90);
    expect(r.y + r.h).toBe(50);
  });
});

describe("裁切框：八个手柄", () => {
  const start = box(20, 10, 40, 30);

  it("拖右下角只动右下角，左上角钉死", () => {
    expect(cropRectResize(start, "se", { x: 10, y: 5 }, SIZE)).toEqual(box(20, 10, 50, 35));
  });

  it("拖左上角时右下角钉死", () => {
    expect(cropRectResize(start, "nw", { x: -5, y: -5 }, SIZE)).toEqual(box(15, 5, 45, 35));
  });

  it("四条单边各只管自己那条边", () => {
    expect(cropRectResize(start, "n", { x: 0, y: -4 }, SIZE)).toEqual(box(20, 6, 40, 34));
    expect(cropRectResize(start, "s", { x: 0, y: 4 }, SIZE)).toEqual(box(20, 10, 40, 34));
    expect(cropRectResize(start, "w", { x: -4, y: 0 }, SIZE)).toEqual(box(16, 10, 44, 30));
    expect(cropRectResize(start, "e", { x: 4, y: 0 }, SIZE)).toEqual(box(20, 10, 44, 30));
  });

  it("手柄拖过头：边停在画面外沿，宽高不翻负", () => {
    expect(cropRectResize(start, "nw", { x: -999, y: -999 }, SIZE)).toEqual(box(0, 0, 60, 40));
    expect(cropRectResize(start, "se", { x: 999, y: 999 }, SIZE)).toEqual(box(20, 10, 80, 50));
    // 反向拖穿对侧 = 收成 0，不算负框（下一步「太小裁不了」会拦住应用）
    expect(cropRectResize(start, "e", { x: -999, y: 0 }, SIZE)).toEqual(box(20, 10, 0, 30));
  });

  it("锁比例拖角：对侧角钉死，形状是那个比例", () => {
    const r = cropRectResize(start, "se", { x: 40, y: 40 }, SIZE, 1);
    expect(r.x).toBe(20);
    expect(r.y).toBe(10);
    expect(isRatio(r, 1)).toBe(true);
    // 外接盒 80×50，1:1 只能取放得下的 50×50
    expect(r).toEqual(box(20, 10, 50, 50));
  });

  it("锁比例拖单边：另一维跟着长（不是白拖），且绕中心对称", () => {
    // 宽从 20 拖到 40 → 高必须跟着长到 40，竖直中心 y=30 不动
    expect(cropRectResize(box(10, 20, 20, 20), "e", { x: 20, y: 0 }, SIZE, 1)).toEqual(
      box(10, 10, 40, 40),
    );
    expect(cropRectResize(box(40, 10, 20, 20), "s", { x: 0, y: 10 }, SIZE, 2)).toEqual(
      box(20, 10, 60, 30),
    );
  });

  it("锁比例拖单边、另一维顶到画面边：留在图里，比例让位", () => {
    const r = cropRectResize(start, "e", { x: 20, y: 0 }, SIZE, 1);
    expect(r.x).toBe(20);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.y + r.h).toBeLessThanOrEqual(SIZE.h);
    expect(r.w).toBeGreaterThan(40);
  });

  it("锁比例且顶到画面边：先保「不出界」，框仍在图里", () => {
    const r = cropRectResize(box(0, 0, 90, 10), "e", { x: 200, y: 0 }, SIZE, 1);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w).toBeLessThanOrEqual(SIZE.w);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.y + r.h).toBeLessThanOrEqual(SIZE.h);
  });
});

describe("裁切框：移动与切比例", () => {
  it("框贴着画面边走，不会被拖出界", () => {
    const start = box(10, 10, 30, 20);
    expect(cropRectMove(start, { x: 999, y: 999 }, SIZE)).toEqual(box(70, 40, 30, 20));
    expect(cropRectMove(start, { x: -999, y: -999 }, SIZE)).toEqual(box(0, 0, 30, 20));
  });

  it("切比例档：中心不动，比例是对的", () => {
    const start = box(20, 10, 40, 30);
    const r = cropRectApplyRatio(start, 1, SIZE);
    expect(isRatio(r, 1)).toBe(true);
    expect(r.x + r.w / 2).toBeCloseTo(40, 0);
    expect(r.y + r.h / 2).toBeCloseTo(25, 0);
  });

  it("切回「自由」：框原样不动", () => {
    const start = box(7, 4, 33, 21);
    expect(cropRectApplyRatio(start, null, SIZE)).toEqual(start);
  });

  it("竖图切 16:9：框塞不进也要留在图里", () => {
    const r = cropRectApplyRatio(box(0, 0, 60, 200), 16 / 9, { w: 60, h: 200 });
    expect(isRatio(r, 16 / 9)).toBe(true);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w).toBeLessThanOrEqual(60);
    expect(r.y + r.h).toBeLessThanOrEqual(200);
  });

  it("档位表就是底栏那几颗 chip，第一颗永远是「自由」", () => {
    expect(CROP_RATIOS.map((r) => r.label)).toEqual(["自由", "1:1", "4:3", "3:4", "16:9", "9:16"]);
    expect(CROP_RATIOS[0].value).toBeNull();
    // 1:1 与 4:3 的倒数必须各自在表里：竖构图常用
    expect(CROP_RATIOS.some((r) => Math.abs((r.value ?? 0) - 0.75) < 1e-9)).toBe(true);
  });
});

describe("裁切框：能不能落盘", () => {
  it("框等于整图 → 不给应用（后端也会拒，别让用户白点一次）", () => {
    expect(cropIsWholeImage(fullImageRect(SIZE), SIZE)).toBe(true);
    expect(cropIsWholeImage(box(0, 0, 99, 60), SIZE)).toBe(false);
    expect(cropCanApply(fullImageRect(SIZE), SIZE)).toBe(false);
  });

  it("下限 8px：6px 的框裁不了，8px 刚好能裁", () => {
    expect(cropIsReal(box(0, 0, 6, 40))).toBe(false);
    expect(cropIsReal(box(0, 0, 8, 8))).toBe(true);
    expect(cropCanApply(box(3, 3, 8, 8), SIZE)).toBe(true);
  });

  it("前后端同一个下限：后端改数字这里就红", () => {
    const py = readFileSync("../backend/app/image_ops.py", "utf8");
    const hit = py.match(/^CROP_MIN_EDGE = (\d+)$/m);
    expect(hit, "后端找不到 CROP_MIN_EDGE").not.toBeNull();
    expect(CROP_MIN_EDGE).toBe(Number(hit![1]));
  });

  it("读数一句话说清「为什么不能应用」", () => {
    expect(cropReadout(box(1, 2, 30, 20), SIZE)).toBe("30 × 20");
    expect(cropReadout(box(1, 2, 5, 40), SIZE)).toBe("5 × 40（小于 8px，裁不了）");
    expect(cropReadout(fullImageRect(SIZE), SIZE)).toBe("100 × 60（整张图，没什么可裁）");
  });
});

describe("裁切框：屏幕 <-> 源像素", () => {
  // 画面 100×60 的图缩到 250×150 显示，画布左上角在屏幕 (30, 80)
  const layer = { left: 30, top: 80, width: 250, height: 150 };

  it("源框 → 层内百分比（层与 <img> 同尺寸，所以只看源尺寸）", () => {
    expect(cropRectToStyle(box(25, 15, 50, 30), { src: SIZE })).toEqual({
      left: "25%",
      top: "25%",
      width: "50%",
      height: "50%",
    });
  });

  it("屏幕点 → 源像素：往返闭合", () => {
    const p = cropPointFromClient({ x: 155, y: 155 }, layer, SIZE);
    expect(p.x).toBeCloseTo(50, 6);
    expect(p.y).toBeCloseTo(30, 6);
    // 再按同一个比例换算回屏幕，必须回到按下的那个点
    const style = cropRectToStyle({ x: p.x, y: p.y, w: 0, h: 0 }, { src: SIZE });
    expect(30 + (parseFloat(style.left) / 100) * 250).toBeCloseTo(155, 6);
    expect(80 + (parseFloat(style.top) / 100) * 150).toBeCloseTo(155, 6);
  });

  it("位移只看每屏幕像素代表多少源像素，与层在哪无关", () => {
    expect(cropDeltaFromClient({ x: 25, y: 15 }, layer, SIZE)).toEqual({ x: 10, y: 6 });
    expect(cropDeltaFromClient({ x: 25, y: 15 }, { ...layer, left: 900, top: 40 }, SIZE)).toEqual({
      x: 10,
      y: 6,
    });
  });

  it("尺寸还没量到时给 0，不返回 NaN 把框炸成 undefined", () => {
    const dead = { left: 0, top: 0, width: 0, height: 0 };
    expect(cropPointFromClient({ x: 5, y: 5 }, dead, SIZE)).toEqual({ x: 0, y: 0 });
    expect(cropDeltaFromClient({ x: 5, y: 5 }, dead, SIZE)).toEqual({ x: 0, y: 0 });
    expect(cropRectToStyle(box(1, 1, 1, 1), { src: { w: 0, h: 0 } }).left).toBe("0%");
  });
});
