import { describe, expect, it } from "vitest";
import {
  PROGRAMMATIC_TIMEOUT_MS,
  RETURN_DROP_VIEWPORTS,
  SETTLE_EPSILON_PX,
  TOP_REVEAL_VIEWPORTS,
  behaviorFor,
  createTopJump,
  revealAfter,
} from "../lib/feed-to-top";

/**
 * 缩略图流右下角那颗「回到顶部 / 回到刚才的位置」的判断（lib/feed-to-top.ts）。
 *
 * 这里假的是一个能拨的滚动位置：writeTop 只记下按钮想写什么，不自己动 top——
 * 真机上「写 scrollTop」会陆续吐出一串 scroll 事件，那串怎么动是人决定的（滚轮能打断），
 * 所以测试必须自己喂动画帧，否则测的就不是那三条「动画结束」判据了。
 */
function makeJump(init: { top?: number; viewport?: number; reduced?: boolean } = {}) {
  let top = init.top ?? 0;
  let clock = 10_000;
  const viewport = init.viewport ?? 800;
  const writes: Array<{ top: number; behavior: ScrollBehavior }> = [];
  const jump = createTopJump({
    readTop: () => top,
    writeTop: (value, behavior) => {
      writes.push({ top: value, behavior });
    },
    viewport: () => viewport,
    reducedMotion: () => init.reduced ?? false,
    now: () => clock,
  });
  return {
    jump,
    writes,
    top: () => top,
    /** 过 ms 毫秒（拨那只兜底表） */
    advance: (ms: number) => { clock += ms; },
    /**
     * 滚到 value 并走一遍 scroll 回调。谁引起的不在这儿区分：
     * 状态机靠「离目标多近 / 有没有被 wheel 打断 / 过了多久」自己判。
     */
    scroll: (value: number) => { top = value; return jump.onScroll(value); },
  };
}

describe("露不露、怎么滚", () => {
  it("滚过一屏才露；回到顶部附近就收起", () => {
    expect(TOP_REVEAL_VIEWPORTS).toBe(1);
    expect(revealAfter(0, 800)).toBe(false);
    expect(revealAfter(799, 800)).toBe(false);
    // 阈值按视口算，不是按像素写死：窗口高了要滚得更深才算「翻了一屏」
    expect(revealAfter(800, 800)).toBe(false);
    expect(revealAfter(801, 800)).toBe(true);
    expect(revealAfter(1200, 1200)).toBe(false);
    expect(revealAfter(1201, 1200)).toBe(true);
  });

  it("容器高度还没量到时一律不露", () => {
    // 首帧 clientHeight 是 0，按公式算会得出「阈值 0、一滚就露」，等于把圆片甩在用户脸上
    expect(revealAfter(500, 0)).toBe(false);
    expect(revealAfter(500, -1)).toBe(false);
  });

  it("系统开了减弱动效就瞬移，没开才平滑", () => {
    expect(behaviorFor(false)).toBe("smooth");
    expect(behaviorFor(true)).toBe("auto");
    const h = makeJump({ top: 5000, reduced: true });
    h.jump.toggle();
    expect(h.writes.map((w) => w.behavior)).toEqual(["auto"]);
  });
});

describe("点一下回顶、再点回刚才的位置", () => {
  it("已经在顶上时点它什么都不做，不会记下一个 0", () => {
    const h = makeJump({ top: 0 });
    h.jump.toggle();
    expect(h.writes).toEqual([]);
    expect(h.jump.mark()).toBe(0);
    expect(h.jump.state()).toEqual({ show: false, action: "toTop" });
  });

  it("记位置只记 2px 以外的落点（那 2px 是给 smooth 收尾抖动留的余量）", () => {
    expect(SETTLE_EPSILON_PX).toBe(2);
    const h = makeJump({ top: 2 });
    h.jump.toggle();
    expect(h.writes).toEqual([]);
  });

  it("回顶动画一出发就记住原位置，那颗钮就地变成回跳", () => {
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    expect(h.writes).toEqual([{ top: 0, behavior: "smooth" }]);
    expect(h.jump.mark()).toBe(5000);
    // 此刻还没滚：show 已经为真（回跳态无条件看得见），动作已换成 toMark
    expect(h.jump.state().action).toBe("toMark");
  });

  it("回顶途中自己把刚记下的位置作废掉 = 功能直接失效，所以动画期间不参与作废判断", () => {
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    // 动画中途：这些点全都离顶超过半屏（400），按手动判就全作废了
    expect(h.scroll(4000).action).toBe("toMark");
    expect(h.scroll(1000).action).toBe("toMark");
    expect(h.scroll(300).action).toBe("toMark");
    expect(h.jump.mark()).toBe(5000);
    // 落位（|top-0| ≤ 2）那一下也算动画的一部分
    expect(h.scroll(0)).toEqual({ show: true, action: "toMark" });
    expect(h.jump.mark()).toBe(5000);
  });

  it("手动往下滚过半屏，回跳作废，恢复成回顶按钮", () => {
    expect(RETURN_DROP_VIEWPORTS).toBe(0.5);
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    h.scroll(0);
    // 半屏以内还认：这时候「回到刚才的位置」仍然是实话
    expect(h.scroll(300)).toEqual({ show: true, action: "toMark" });
    expect(h.jump.mark()).toBe(5000);
    // 过半屏就不认了，同时按浮现阈值收起（300/500 都还没到一屏）
    expect(h.scroll(500)).toEqual({ show: false, action: "toTop" });
    expect(h.jump.mark()).toBe(0);
  });

  it("再点一下回到刚才的位置，并把标记用掉", () => {
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    h.scroll(0);
    expect(h.jump.state()).toEqual({ show: true, action: "toMark" });
    h.jump.toggle();
    expect(h.writes[1]).toEqual({ top: 5000, behavior: "smooth" });
    expect(h.jump.mark()).toBe(0);
    expect(h.scroll(2000).action).toBe("toTop");
    expect(h.scroll(5000)).toEqual({ show: true, action: "toTop" });
  });

  it("动画途中再点一下：撤销回跳标记，但不追派第二场动画", () => {
    // 第一场的 scrollTo(0) 浏览器已经在滚了，收不回来——这一下只把「回到刚才的位置」那层意思撤掉。
    // 落位之后离顶一屏以内，那颗钮自己收起。
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    const before = h.writes.length;
    h.jump.toggle();
    expect(h.writes.length).toBe(before);
    expect(h.jump.mark()).toBe(0);
    expect(h.jump.state().action).toBe("toTop");
  });

  it("作废之后重新回顶，记的是新位置", () => {
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    h.scroll(0);
    h.scroll(500); // 过半屏 → 作废
    h.jump.reset();
    h.jump.toggle(); // 从 500 重新出发
    expect(h.jump.mark()).toBe(500);
    expect(h.writes.at(-1)).toEqual({ top: 0, behavior: "smooth" });
  });
});

describe("分清是按钮在滚还是人在滚", () => {
  it("wheel / pointerdown 一出现，动画作废，之后的滚动按手动算", () => {
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    h.scroll(2500);
    h.jump.interrupt();
    // 打断后人是往半屏以下去的：该作废
    expect(h.scroll(900)).toEqual({ show: true, action: "toTop" });
    expect(h.jump.mark()).toBe(0);
  });

  it("打断后那一下要是还在半屏以内，标记留着（回跳仍然是实话）", () => {
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    h.jump.interrupt();
    expect(h.scroll(200)).toEqual({ show: true, action: "toMark" });
    expect(h.jump.mark()).toBe(5000);
  });

  it("键盘翻页打断动画时不会有 wheel 事件，所以有 3 秒兜底", () => {
    expect(PROGRAMMATIC_TIMEOUT_MS).toBe(3000);
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    h.scroll(2500);
    h.advance(PROGRAMMATIC_TIMEOUT_MS - 1);
    // 兜底时间没到：还当动画在走
    expect(h.scroll(2400).action).toBe("toMark");
    h.advance(2);
    // 到点：这一下按手动算，过半屏就作废
    expect(h.scroll(900).action).toBe("toTop");
    expect(h.jump.mark()).toBe(0);
  });

  it("换口径 / 换文件夹 / 换搜索词时 reset() 清掉标记与动画", () => {
    const h = makeJump({ top: 5000 });
    h.jump.toggle();
    h.jump.reset();
    expect(h.jump.mark()).toBe(0);
    // 列表被拉回顶部：按浮现阈值收起
    expect(h.scroll(0)).toEqual({ show: false, action: "toTop" });
    // reset 之后动画的尾巴也不该再影响判断：过半屏那一下按手动算，也不会把标记找回来
    expect(h.scroll(900)).toEqual({ show: true, action: "toTop" });
    expect(h.jump.mark()).toBe(0);
  });
});