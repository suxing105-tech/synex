// 分割对比的「画面实际落在哪一圈」算术（图片对比与视频对比共用）。
//
// 为什么单独一个不带 Svelte 的文件：这批除法必须能单测（house 口径见 lib/clone-canvas.ts 开头）——
// happy-dom 没有 ResizeObserver、getBoundingClientRect 回来全是 0，量出来的东西一条断言都写不了。
//
// 为什么要算这个框：分割对比的两层画面都是 object-fit:contain，信合（stage）比画面宽或高时
// 上下或左右留出黑边。原先分割线、A/B 说明牌都按信合画，于是那条线会从画面里穿出去，
// 在画面上下各拖一截（2026-12-30 苏醒：「对比的线不要超出图片或视频」）。
// 画面这一圈到底在哪儿，以这一份算法为准，组件只负责把它画出来。

export interface StageBox { w: number; h: number }
export interface MediaSize { w: number; h: number }
/** 画面在信合里的实际落位（CSS 像素，相对信合左上角）。 */
export interface FrameBox { left: number; top: number; width: number; height: number }

/**
 * contain 落位：等比缩放到刚好放得下，剩下的两边均分就是黑边。
 *
 * 尺寸还没量到（信合没排版、媒体元数据还没到）时退回整块信合 —— 也就是改之前的画法：
 * 宁可乐观地先多画一帧，也不要把分割线压成 0 宽，让人一上来拖不动。
 */
export function containFrame(stage: StageBox, media: MediaSize): FrameBox {
  if (!(stage.w > 0) || !(stage.h > 0) || !(media.w > 0) || !(media.h > 0)) {
    return { left: 0, top: 0, width: Math.max(0, stage.w), height: Math.max(0, stage.h) };
  }
  const scale = Math.min(stage.w / media.w, stage.h / media.h);
  const width = media.w * scale;
  const height = media.h * scale;
  return { left: (stage.w - width) / 2, top: (stage.h - height) / 2, width, height };
}

/**
 * 指针的横坐标（调用方已经减过信合左边）换成画面内的 0-100：画面左沿是 0、右沿是 100。
 *
 * 黑边里那一段照旧钳在 0 / 100，不是「不响应」：命中区仍旧是整块信合（触屏上够好按），
 * 只是线本身不再跟着走进黑边。
 */
export function splitWithinFrame(frame: FrameBox, xInStage: number): number {
  if (!(frame.width > 0)) return 50;
  const pct = ((xInStage - frame.left) / frame.width) * 100;
  return Math.max(0, Math.min(100, pct));
}
