/**
 * 缩略图流右下角那颗「回到顶部 / 回到刚才的位置」的全部判断，单独放这儿。
 *
 * 为什么不写在 Feed.svelte 里：Feed 已经一千八百行，而这件事的判断（什么时候露出来、
 * 什么时候作废、怎么分清「是我在滚」还是「是按钮在滚」）跟 DOM 没有关系，只有两个出口——
 * 读一个 scrollTop、写一个 scrollTop。拆出来它能直接单测，不必先渲染整个 Feed
 * 再跟 happy-dom 的假滚动搏斗（那边 scrollTop 存不存在都要自己 defineProperty）。
 */

/** 滚过整整一屏才露出来。不到一屏就冒一颗钮，等于常驻一个盖住缩略图的圆片。 */
export const TOP_REVEAL_VIEWPORTS = 1;
/**
 * 回顶之后手动往下滚过半屏，「刚才的位置」已经不算刚才了 —— 作废，那颗钮恢复成回顶。
 * 半屏是「一眼看得出不是同一屏」和「别让人滚半天才发现按钮换了意思」中间的那个数。
 */
export const RETURN_DROP_VIEWPORTS = 0.5;
/**
 * 平滑滚动的兜底超时。动画结束的三条判据之一（见 createTopJump 的注释），
 * 另两条（落到目标、容器上出现 wheel/pointerdown）都覆盖不到键盘翻页打断动画这一路。
 */
export const PROGRAMMATIC_TIMEOUT_MS = 3000;
/** 落点判据：离目标不到 2px 算到位。smooth 的收尾常有 1px 级别的抖动，不能判 0。 */
export const SETTLE_EPSILON_PX = 2;

/** 那颗钮此刻是「回顶」还是「回跳到刚才的位置」。 */
export type JumpAction = "toTop" | "toMark";

export interface JumpState {
  /** 现在该不该看得见（回跳态无条件看得见：那时候 scrollTop 正好是 0，按浮现阈值会被藏掉）。 */
  show: boolean;
  action: JumpAction;
}

export interface TopJumpDeps {
  readTop(): number;
  writeTop(top: number, behavior: ScrollBehavior): void;
  /** 滚动视口高（= scroller 的 clientHeight），阈值都按它算，不按像素写死。 */
  viewport(): number;
  /** 系统的「减弱动效」。不给就当不减弱。 */
  reducedMotion?(): boolean;
  /** 计时入口，测试要能拨表。 */
  now?(): number;
}

export interface TopJump {
  /** 点按钮 / 按快捷键：同一个入口。 */
  toggle(): void;
  /** 滚动容器每一次 scroll 都进来一次，返回此刻该呈现的状态。 */
  onScroll(top: number): JumpState;
  state(): JumpState;
  /** 用户在动画途中动了滚轮或按住滚动条：动画作废，之后的滚动按手动算。 */
  interrupt(): void;
  /** 换口径 / 换文件夹 / 换搜索词：列表本来就被重置到顶，回跳标记没有意义，清掉。 */
  reset(): void;
  /** 记住的那个位置，0 表示没有。测试和 title 文案用得上。 */
  mark(): number;
}

/** 系统开了「减弱动效」就瞬移，别硬演一段动画。 */
export function behaviorFor(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "auto" : "smooth";
}

/**
 * 露不露：滚过一屏才露。
 * clientHeight 还没量到（0 或负）时一律不露 —— 首帧容器高度未知，
 * 按公式算会得出「阈值 0，一滚就露」，那是把按钮甩在用户脸上。
 */
export function revealAfter(scrollTop: number, clientHeight: number): boolean {
  if (clientHeight <= 0) return false;
  return scrollTop > clientHeight * TOP_REVEAL_VIEWPORTS;
}

export function createTopJump(deps: TopJumpDeps): TopJump {
  /** 回跳的落点；null = 没有待回的位置，此刻那颗钮是回顶。 */
  let mark: number | null = null;
  /**
   * 自己发起的滚动。scroll 事件不会说明是谁滚的，而「手动离顶超过半屏就作废」这条
   * 判据要是作用在按钮自己那场动画上，回顶动画一出发就把刚记下的位置作废掉，
   * 功能直接失效。所以动画期间的事件一律不参与作废判断，结束判据三条任一命中：
   *   ① 某次 scroll 里离目标不到 2px（正常落位）；
   *   ② 容器上出现 wheel / pointerdown（人打断了动画，从这一下起按手动算）；
   *   ③ 超过 PROGRAMMATIC_TIMEOUT_MS 还没落位（键盘翻页打断时不会有上面那两条）。
   */
  let pending: { target: number; startedAt: number } | null = null;

  const now = () => (deps.now ? deps.now() : Date.now());
  const viewport = () => deps.viewport();

  function snapshot(): JumpState {
    const action: JumpAction = mark === null ? "toTop" : "toMark";
    return {
      show: action === "toMark" || revealAfter(deps.readTop(), viewport()),
      action,
    };
  }

  function glide(target: number) {
    pending = { target, startedAt: now() };
    deps.writeTop(target, behaviorFor(deps.reducedMotion ? deps.reducedMotion() : false));
  }

  return {
    toggle() {
      const top = deps.readTop();
      if (mark === null) {
        // 已经在顶上：没有值得记住的位置。别记一个 0 让那颗钮变成「回到 0」的空按钮。
        if (top <= SETTLE_EPSILON_PX) return;
        mark = top;
        glide(0);
      } else {
        const target = mark;
        mark = null;
        // 已经站在那个位置上了（例如刚回跳完又点一次）：只清标记，不派一场不会动的动画。
        if (Math.abs(top - target) <= SETTLE_EPSILON_PX) return;
        glide(target);
      }
    },

    onScroll(top: number) {
      if (pending) {
        if (Math.abs(top - pending.target) <= SETTLE_EPSILON_PX) {
          // ① 落位。这一下是自己滚出来的，不参与作废判断，直接给状态。
          pending = null;
          return snapshot();
        }
        if (now() - pending.startedAt >= PROGRAMMATIC_TIMEOUT_MS) {
          pending = null; // ③ 兜底。从这一下起按手动算，所以这一下照常往下参与判断。
        } else {
          return snapshot(); // 动画还在走，这一下不判断。
        }
      }
      const vp = viewport();
      if (mark !== null && vp > 0 && top > vp * RETURN_DROP_VIEWPORTS) mark = null;
      return snapshot();
    },

    state: snapshot,

    interrupt() {
      pending = null;
    },

    reset() {
      mark = null;
      pending = null;
    },

    mark: () => mark ?? 0,
  };
}