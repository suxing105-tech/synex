// 查看器内联裁剪的几何算法：全是纯函数，不碰 DOM、不读全局。
//
// 为什么要单独一个文件：这套算法（反向拖、八向手柄、比例档、夹紧到图内）最容易在边界上出错，
// 而它一旦出错，丢的是用户图片上真实的像素。它必须能逐条单测，不能埋在 Lightbox 的手势回调里
// 靠手点验证。同一件事的另一半在 backend/app/image_ops.py 的 cropped_bytes：那边只认整数像素
// 矩形并再夹紧一次，所以这里就算因浮点漂了 1px，最坏是少裁一个像素，不会裁到图外去。
//
// 坐标口径只有一个：**用户在预览里看到的那一版画面**（已按 EXIF 摆正）的源像素，
// 左上角是原点。这个口径和后端裁切接口要的四个数完全一致 —— 中间不做任何旋转换算。

/** 裁切框，源像素整数坐标（后端 cropped_bytes 要的就是这四个数）。 */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * 能落盘的最小边长（源像素）。与后端 image_ops.CROP_MIN_EDGE 是同一个数，改一处必须改两处：
 * 这边放行 6px、那边拒 6px，界面上就会出现「应用」亮着却必定报错的一颗按钮。
 */
export const CROP_MIN_EDGE = 8;

/** 八个方向的手柄。命名 = 该手柄会动的两条边（"se" = 下边 + 右边）。 */
export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** 模板 each 用的固定顺序：四角在前、四边在后（tab 序与读数顺序都跟着它）。 */
export const CROP_HANDLES: CropHandle[] = ["nw", "ne", "se", "sw", "n", "e", "s", "w"];

/**
 * 底栏那排比例档位。value = 宽 / 高，null 是「自由」。
 * 只给这几档常用的：完整比例数字盘在这里没意义，真要精确尺寸就裁完再resize。
 */
export interface CropRatioOption {
  label: string;
  value: number | null;
}

export const CROP_RATIOS: CropRatioOption[] = [
  { label: "自由", value: null },
  { label: "1:1", value: 1 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:4", value: 3 / 4 },
  { label: "16:9", value: 16 / 9 },
  { label: "9:16", value: 9 / 16 },
];

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * 夹紧到画面内：先夹**四条边**再算宽高。
 *
 * 分开夹是有原因的：先夹 x 再拿 size.w - x 去限宽，负原点那侧会把框悄悄放大
 * （x=-10、w=30 本是 20 宽，夹成 x=0 后按「不超过右边界」给到 30 宽 —— 凭空多出的
 * 那 10 像素是画面外的东西，裁下去就是黑边）。夹边的写法两个方向都只会变小，不会变大。
 */
export function clampCropRect(rect: CropRect, size: Size): CropRect {
  if (size.w <= 0 || size.h <= 0) return { x: 0, y: 0, w: 0, h: 0 };
  const left = clamp(rect.x, 0, size.w);
  const top = clamp(rect.y, 0, size.h);
  const right = clamp(rect.x + rect.w, 0, size.w);
  const bottom = clamp(rect.y + rect.h, 0, size.h);
  return {
    x: Math.round(left),
    y: Math.round(top),
    w: Math.round(Math.max(0, right - left)),
    h: Math.round(Math.max(0, bottom - top)),
  };
}

/** 整张图 = 裁切态的初始框。 */
export function fullImageRect(size: Size): CropRect {
  return { x: 0, y: 0, w: size.w, h: size.h };
}

/**
 * 按下点和当前点围成一个框：往左上、右下任意方向拖都算同一个框。
 * 锁着比例时按拖出来的外接盒收敛，锚在按下那一角（手往哪走，框就从哪长出来）。
 */
export function cropRectFromDrag(
  from: Point,
  to: Point,
  size: Size,
  ratio: number | null = null,
): CropRect {
  const box = {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    w: Math.abs(to.x - from.x),
    h: Math.abs(to.y - from.y),
  };
  if (ratio) {
    // 先把外接盒夹进画面，再在里面收敛比例：反过来自适应的那一步会算出「盒里放得下、
    // 但已经出界」的框（100×60 的图拖 80×80 的盒配 1:1，先按比例给 80×80 再夹成 80×50，
    // 比例当场就没了）。
    const bounded = clampCropRect(box, size);
    return clampCropRect(
      fitRatio(
        bounded,
        ratio,
        size,
        to.x >= from.x ? "min" : "max",
        to.y >= from.y ? "min" : "max",
        "fit",
      ),
      size,
    );
  }
  return clampCropRect(box, size);
}

/**
 * 拖动改框：delta 是源像素位移，框不会跑出画面。
 *
 * 这里不能借用 clampCropRect：那个函数是「框越界就削掉越界的那部分」，
 * 移动时框的尺寸必须原样保住（用户是挪构图，不是在改大小），所以越界的那一侧
 * 让位置退回来，而不是把宽高削成 0。
 */
export function cropRectMove(rect: CropRect, delta: Point, size: Size): CropRect {
  const w = Math.min(rect.w, size.w);
  const h = Math.min(rect.h, size.h);
  return {
    x: Math.round(clamp(rect.x + delta.x, 0, Math.max(0, size.w - w))),
    y: Math.round(clamp(rect.y + delta.y, 0, Math.max(0, size.h - h))),
    w: Math.round(w),
    h: Math.round(h),
  };
}

/**
 * 拖手柄改框：对侧那条边钉死，拖动方向决定另一边落在哪。
 *
 * 传 ratio 就顺手补一次比例（手柄是用户唯一能改形状的地方，比例档必须在这里生效，
 * 等松手再补会看着像跳一下）。锚点跟着手柄走：拖角对侧那一角钉死，拖单边对侧那条边钉死、
 * 另一头按中心对称长。补完仍可能顶到画面边，那时以画面边为准 —— 比例让位于「不出界」。
 */
export function cropRectResize(
  rect: CropRect,
  handle: CropHandle,
  delta: Point,
  size: Size,
  ratio: number | null = null,
): CropRect {
  let { x, y, w, h } = rect;
  const right = x + w;
  const bottom = y + h;

  if (handle.includes("w")) {
    const nx = clamp(x + delta.x, 0, right);
    x = nx;
    w = right - nx;
  } else if (handle.includes("e")) {
    w = clamp(w + delta.x, 0, size.w - x);
  }
  if (handle.includes("n")) {
    const ny = clamp(y + delta.y, 0, bottom);
    y = ny;
    h = bottom - ny;
  } else if (handle.includes("s")) {
    h = clamp(h + delta.y, 0, size.h - y);
  }

  // 手柄决定锚点：动的边对面那侧不动；单边还要绕中心对称地长另一维。
  const ax: Anchor = handle.includes("w") ? "max" : handle.includes("e") ? "min" : "center";
  const ay: Anchor = handle.includes("n") ? "max" : handle.includes("s") ? "min" : "center";
  const moved = { x, y, w, h };
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return clampCropRect(moved, size);
  // 拖角 = 在拖出来的外接盒里收敛；拖单边 = 被拖那一维是命令，另一维跟着长。
  const mode = handle.length === 2 ? "fit" : handle === "e" || handle === "w" ? "drive-w" : "drive-h";
  // 长出去以后仍可能越界，由 clampCropRect 削回来：那种场合比例让位于不出界，
  // 底栏读数如实写实际像素，不假装还是那个比例。
  return clampCropRect(fitRatio(moved, ratio, size, ax, ay, mode), size);
}

/** 比例收敛时「哪一角/哪一线不动」。 */
type Anchor = "min" | "max" | "center";

/**
 * 把框收敛成 ratio，并按 anchor 决定它贴在哪。
 *
 * mode 说的是「哪一维是用户的命令」，这一维才准扩张：
 *   fit      拖角 —— 只收缩不扩张。用户拖出来的是一个外接盒，框必须在盒里，撑出去等于
 *            替他多圈了一块他没选的像素；取盒里放得下的最大比例盒，就是 Photoshop 的手感。
 *   drive-w  拖左右边 —— 宽是命令，高跟着长。1:1 档拖右边只让框变宽不让它变高，等于说
 *            「这条边白拖」；长到顶破画面时才以画面边为准缩回去。
 *   drive-h  拖上下边 —— 高是命令，宽跟着长。和上面镜像；写成 drive-w 的话纵向拖动会被
 *            当成「宽没变」，框当场缩掉一截（这条是被用例抓着才改对的）。
 */
function fitRatio(
  box: CropRect,
  ratio: number,
  size: Size,
  ax: Anchor,
  ay: Anchor,
  mode: "fit" | "drive-w" | "drive-h",
): CropRect {
  let w: number;
  let h: number;
  if (mode === "drive-h") {
    h = box.h;
    w = h * ratio;
    if (w > size.w) {
      w = size.w;
      h = w / ratio;
    }
  } else if (mode === "drive-w") {
    w = box.w;
    h = w / ratio;
    if (h > size.h) {
      h = size.h;
      w = h * ratio;
    }
  } else {
    w = box.w;
    h = w / ratio;
    if (h > box.h) {
      h = box.h;
      w = h * ratio;
    }
  }
  const place = (from: number, extent: number, dim: number, a: Anchor): number => {
    if (a === "max") return from + extent - dim;
    if (a === "center") return from + (extent - dim) / 2;
    return from;
  };
  // grow 时框会大于外接盒，锚点要相对外接盒算，再靠 clamp 拉回画面内。
  return {
    x: place(box.x, box.w, w, ax),
    y: place(box.y, box.h, h, ay),
    w,
    h,
  };
}

/**
 * 切比例档：框的中心不动，尺寸按新比例重算，越界就整体往画面里挪。
 *
 * 中心不动是这里唯一说得通的锚：跟着左上角动的话框会朝一个角滑走，用户刚对准的
 * 构图当场跑掉。挪完仍塞不下（竖着 600 宽的图切 16:9 再被边挤）才以画面边为准。
 */
export function cropRectApplyRatio(rect: CropRect, ratio: number | null, size: Size): CropRect {
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return clampCropRect(rect, size);
  let w = rect.w;
  let h = w / ratio;
  if (h > rect.h) {
    h = rect.h;
    w = h * ratio;
  }
  if (w > size.w) {
    w = size.w;
    h = w / ratio;
  }
  if (h > size.h) {
    h = size.h;
    w = h * ratio;
  }
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const x = clamp(cx - w / 2, 0, Math.max(0, size.w - w));
  const y = clamp(cy - h / 2, 0, Math.max(0, size.h - h));
  return clampCropRect({ x, y, w, h }, size);
}

/** 这个源坐标的点落在框里吗（决定按下是「移动框」还是「另起一个框」）。 */
export function cropContainsPoint(rect: CropRect, p: Point): boolean {
  return p.x >= rect.x && p.x <= rect.x + rect.w && p.y >= rect.y && p.y <= rect.y + rect.h;
}

/** 框就是整张图：裁下去什么也不会少，后端会直接拒（别让 JPEG 白重编码一次）。 */
export function cropIsWholeImage(rect: CropRect, size: Size): boolean {
  return rect.x <= 0 && rect.y <= 0 && rect.w >= size.w && rect.h >= size.h;
}

/** 这个框值得落盘吗（下限与后端 CROP_MIN_EDGE 同数）。 */
export function cropIsReal(rect: CropRect): boolean {
  return rect.w >= CROP_MIN_EDGE && rect.h >= CROP_MIN_EDGE;
}

/** 读数后缀：能裁 / 太小 / 整图，底栏那句灰字。 */
export function cropReadout(rect: CropRect, size: Size): string {
  const box = `${Math.round(rect.w)} × ${Math.round(rect.h)}`;
  if (cropIsWholeImage(rect, size)) return `${box}（整张图，没什么可裁）`;
  if (!cropIsReal(rect)) return `${box}（小于 ${CROP_MIN_EDGE}px，裁不了）`;
  return box;
}

/** 能不能应用：既不是整图也过了下限。 */
export function cropCanApply(rect: CropRect, size: Size): boolean {
  return cropIsReal(rect) && !cropIsWholeImage(rect, size);
}

/**
 * 裁切层的尺寸口径：这一层和 <img> 同宽同高、同一条 transform，
 * 所以框在层内用百分比定位就够了 —— 缩放和平移由这一层自己跟着画面走，
 * 不在这里重算一遍 pan（重算就是第二个真源，改缩放时必然漏改一处）。
 */
export interface CropView {
  /** 画面那一版的源像素尺寸（= safeVisualW/H，不是 naturalWidth）。 */
  src: Size;
}

export interface CropStyle {
  left: string;
  top: string;
  width: string;
  height: string;
}

export function cropRectToStyle(rect: CropRect, view: CropView): CropStyle {
  const { src } = view;
  if (src.w <= 0 || src.h <= 0) return { left: "0%", top: "0%", width: "0%", height: "0%" };
  return {
    left: `${(rect.x / src.w) * 100}%`,
    top: `${(rect.y / src.h) * 100}%`,
    width: `${(rect.w / src.w) * 100}%`,
    height: `${(rect.h / src.h) * 100}%`,
  };
}

/** 裁切层自己量出来的屏幕盒（getBoundingClientRect 那四个数）。 */
export interface CropLayerBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 屏幕坐标 → 画面上的源像素坐标。
 *
 * 这是 cropRectToStyle 的逆运算，两条必须闭合：按下去的点转成源坐标、画出来的框再转回屏幕，
 * 位置必须回到按下的那个点。缩放/平移不进这两个函数，所以它们不会跟 viewer-zoom 漂移。
 */
export function cropPointFromClient(client: Point, box: CropLayerBox, src: Size): Point {
  if (box.width <= 0 || box.height <= 0 || src.w <= 0 || src.h <= 0) return { x: 0, y: 0 };
  return {
    x: ((client.x - box.left) / box.width) * src.w,
    y: ((client.y - box.top) / box.height) * src.h,
  };
}

/** 屏幕位移 → 源像素位移（只换算增量，位移与 box 的原点无关，只与每像素代表多少源像素有关）。 */
export function cropDeltaFromClient(delta: Point, box: CropLayerBox, src: Size): Point {
  if (box.width <= 0 || box.height <= 0 || src.w <= 0 || src.h <= 0) return { x: 0, y: 0 };
  return {
    x: (delta.x / box.width) * src.w,
    y: (delta.y / box.height) * src.h,
  };
}
