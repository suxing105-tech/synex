<script lang="ts">
  import ImageCompare from "./ImageCompare.svelte";
  import CompareModeSwitch from "./CompareModeSwitch.svelte";
  import { compareMode, registerCompareToggle } from "../lib/compare-mode";
  import { multiSelectedIds, removeImageFromFeed, refreshFolders } from "../lib/stores";
  import { copyOriginalImage } from "../lib/image-clipboard";
  import { isPsdFilename } from "../lib/media-format";
  import { matchesAction, shortcutBlocked, shortcutLabel, shortcutSettings } from "../lib/shortcut-settings";
  import { modalFocus } from "../lib/modal-focus";
  import { backendUrl } from "../lib/backend-url";
  import { mediaItems, refreshFeed, refreshSelectedDetail, refreshStats } from "../lib/stores";
  import { imagesApi } from "../lib/api";
  import { revealLocation as revealInShell } from "../lib/reveal";
  import { copyText, formatSize } from "../lib/ws";
  import ContextMenu, { type ContextMenuItem } from "./ContextMenu.svelte";
  import { ViewerZoom, ZOOM_HINT, viewerZoomWheel } from "../lib/viewer-zoom.svelte";
  import ViewerZoomControls from "./ViewerZoomControls.svelte";
  import Icon from "./Icon.svelte";
  import { getOrientedImageSize, safeOrientedSize } from "../lib/image-dims";
  import {
    CROP_HANDLES,
    CROP_MIN_EDGE,
    CROP_RATIOS,
    cropCanApply,
    cropContainsPoint,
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
    type CropHandle,
    type CropLayerBox,
    type CropRect,
    type Point,
  } from "../lib/crop-rect";

  interface Props {
    open: boolean;
    index: number;
    selectedId: number | null;
  }
  let { open = $bindable(), index = $bindable(), selectedId = $bindable() }: Props = $props();

  let compareEnabled = $state(true);
  let compareImages = $derived($mediaItems.filter(it => $multiSelectedIds.has(it.id)));
  let comparing = $derived(compareEnabled && compareImages.length === 2);

  // 右键菜单
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuTargetId = $state<number | null>(null);
  let menuTick = $state(0);
  let toast = $state<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** ms 只给「刚做完、需要人看一眼」的回执用（移入回收站）；常规提示保持 1800。 */
  function notify(msg: string, ms = 1800) {
    toast = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), ms);
  }

  let originalUrl = $state<string | null>(null);
  let fullPreviewFailed = $state(false);

  // ---------- 旋转 90°：真的转像素并写回原文件 ----------
  /** 一次只放一个请求在飞：写盘 + 刷 feed 期间按钮置灰，连点、连按快捷键都不重复发。 */
  let rotating = $state(false);
  /**
   * 旋转后刷 feed 会让这一张排到列表最前，index 随之重排；重定位之前先按 id 钉住
   * 正在看的这一张，文件名 / 尺寸 / alt 才不会在中间那一帧跳到别的图上。
   */
  let writePinId = $state<number | null>(null);
  /**
   * 原图 URL 上的旋转版本号。<img> 的 src 一个字符都不变就不会重新取图，
   * 写盘成功后必须换一下 URL（后端是 no-cache + 内容 ETag，换参数就等于拿到新字节）。
   * 换图、关闭预览时归零，回到干净的那一条 URL。
   */
  let writeVersion = $state(0);

  /** 顶栏与 <img> 一律认这一张：正常就是 index 那条，旋转写盘期间是上面钉住的那条。 */
  let viewedItem = $derived(writePinId === null ? $mediaItems[index] : $mediaItems.find((x) => x.id === writePinId) ?? $mediaItems[index]);

  /**
   * 「能不能原地改像素」= 旋转和裁切共用的准入：PSD 只读（psd-tools 写不回原文件），
   * 视频 / 音频 / 文本没有「改一块像素存回原文件」这回事。
   * 名字不叫 canRotate 是因为现在有两颗钮用它 —— 只改名字不改口径。
   */
  function canWriteBack(it: { kind?: string; filename?: string }): boolean {
    return (it.kind ?? "image") === "image" && !isPsdFilename(it.filename ?? "");
  }

  /** 快捷键文案跟着设置页走：用户改过键位，提示不能还写着默认键。 */
  let rotateKeys = $derived({
    left: shortcutLabel($shortcutSettings.rotateLeft),
    right: shortcutLabel($shortcutSettings.rotateRight),
  });

  function rotateTitle(it: { filename?: string }, dir: "left" | "right"): string {
    if (isPsdFilename(it.filename ?? "")) return "PSD 无法写回原文件，不支持旋转";
    return dir === "left"
      ? `向左旋转 90°（逆时针）并保存回原文件（${rotateKeys.left}）`
      : `向右旋转 90°（顺时针）并保存回原文件（${rotateKeys.right}）`;
  }

  /**
   * 原地写盘之后要做完的那串，旋转 / 裁切 / 撤销裁切共用一份：
   * 换 URL 版本号（src 一个字符都不变，浏览器就不会重新取图）、当场给回执、
   * 刷 feed / 统计 / 详情，最后按 id 把 index 认回正在看的这一张 ——
   * 统一流固定「新的在前」，写盘把 mtime 改成现在，这一张会排到列表最前面。
   */
  async function afterPixelWrite(viewedId: number, savedMsg: string, ms = 1800) {
    writeVersion++;
    notify(savedMsg, ms);
    await Promise.allSettled([
      refreshFeed({ keepScroll: true }),
      refreshStats(),
      refreshSelectedDetail([viewedId]),
    ]);
    const at = $mediaItems.findIndex((x) => x.id === viewedId);
    if (at >= 0) index = at;
  }

  async function rotate(dir: "left" | "right") {
    const it = $mediaItems[index];
    if (!it || rotating || !canWriteBack(it)) return;
    // 裁剪态里不转：转完之后这一框的四个数说的是另一版画面，留着就是个说假话的框。
    if (cropping) {
      notify("裁切里不能旋转：先按 Esc 退出裁切");
      return;
    }
    const viewedId = it.id;
    writePinId = viewedId;
    rotating = true;
    try {
      await imagesApi.rotate(viewedId, dir);
      await afterPixelWrite(viewedId, dir === "left" ? "已保存：逆时针旋转 90°" : "已保存：顺时针旋转 90°");
    } catch (e) {
      const detail = (e as { detail?: string }).detail;
      notify(`旋转失败：${detail || (e as Error).message}`);
    } finally {
      // 先落 index 再解钉，解钉那一帧读到的已经是重排后的位置
      writePinId = null;
      rotating = false;
    }
  }

  // ---------- 适应窗口 ⇄ 100% ----------
  // 缩放状态与交互（滚轮 / 抓手拖动 / 双击 / 边界 clamp）全部在 lib/viewer-zoom.svelte.ts，
  // 与视频播放器共用同一份。这里只喂给它两样东西：图片的视觉尺寸、画布的实测尺寸。
  let imgNaturalW = $state(0);
  let imgNaturalH = $state(0);
  // 视觉尺寸（已应用 EXIF 旋转），用于 fitRatio / displayW / clampPan 等所有计算。
  // imgNaturalW/H 来自 bind:naturalWidth，是存储像素；visualW/H 是浏览器实际渲染的尺寸。
  // 不一致 = EXIF 旋转 = 之前大横图变形的根因。
  let visualW = $state(0);
  let visualH = $state(0);
  // 安全视觉尺寸：用于 fitRatio / displayW / displayH / clampPan 的真值源。
  // 防御场景_00002_ 这类大横图切图时 visualW/H 还没异步回来就先用旧值、把新图挤变形。
  // 详见 ../lib/image-dims.ts 的 safeOrientedSize。
  let safeVisualW = $derived(
    safeOrientedSize({ w: imgNaturalW, h: imgNaturalH }, { w: visualW, h: visualH }).w,
  );
  let safeVisualH = $derived(
    safeOrientedSize({ w: imgNaturalW, h: imgNaturalH }, { w: visualW, h: visualH }).h,
  );
  // 以中间预览画布的实际尺寸为准，调整侧栏宽度时自动重新适配。
  let viewportW = $state(0);
  let viewportH = $state(0);
  let imgEl: HTMLImageElement | null = $state(null);

  const zoom = new ViewerZoom({
    content: () => ({ w: safeVisualW, h: safeVisualH }),
    viewport: () => ({ w: viewportW, h: viewportH }),
    inset: 48,
    // 对比模式有自己的分割线手势，缩放整体让路。
    enabled: () => !comparing,
    // 图片永不放大超过原始分辨率：放大只会糊；百分比读数会如实停在 100%。
    upscaleToFit: false,
  });

  function onImgDblClick(e: MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    zoom.toggle();
  }


  // ---------- 裁切：在预览里框一块，写回原文件 ----------
  /** 裁剪态。开着时画布上盖一层和画面同尺寸同 transform 的裁剪层，底栏换成裁剪工具条。 */
  let cropping = $state(false);
  /**
   * 裁切框：源像素整数坐标，左上角原点，口径 = **用户看到的那一版画面**（已按 EXIF 摆正）。
   * 这四个数原样发给后端裁切接口，中间不做任何旋转换算。
   */
  let cropRect = $state<CropRect>({ x: 0, y: 0, w: 0, h: 0 });
  /** 比例档下标，0 = 自由（真源在 lib/crop-rect.ts 的 CROP_RATIOS）。 */
  let cropRatioIndex = $state(0);
  /** 裁 / 撤销都算一次原地写盘：一次只放一个请求在飞，两颗钮一起置灰。 */
  let cropBusy = $state(false);
  /**
   * 刚刚那一刀的备份文件名。撤销要把这个名字原样带回去 —— 后端只认「这张图最新的那一份」
   * 是不是它，所以它是这次操作的收据，不是路径。换图 / 关预览就作废：撤销只在本次查看里给。
   */
  let cropBackup = $state<string | null>(null);
  /** 裁剪层自己。所有「屏幕坐标 → 画面像素」的换算都以它的 rect 为准。 */
  let cropLayerEl: HTMLDivElement | null = $state(null);
  /**
   * 一次拖动的现场。整次拖动都从「按下那一刻」算总位移，不拿上一帧的框做增量：
   * 拿增量算的话，浮点误差会一路攒着，框越拖越歪。
   */
  let cropDrag: {
    kind: "new" | "move" | "handle" | "pan";
    handle: CropHandle | null;
    pointerId: number;
    /** 按下那一刻的框（move / 拖手柄的基准）。 */
    start: CropRect;
    /** 按下那一刻画面上的源坐标（新框的锚角）。 */
    from: Point;
    /** 按下那一刻的屏幕坐标（算总位移）。 */
    fromClient: Point;
    /** 按下那一刻量到的层屏幕盒。中途缩放平移会让它过期，所以只在这一次拖动里用。 */
    box: CropLayerBox;
    moved: boolean;
    /** 按下这一刻框还是整张图吗 —— 决定松手那一下单击算不算「点框外收手」。 */
    whole: boolean;
  } | null = null;

  /** 裁切用的尺寸 = 摆正后的那一版画面（safeVisual*），不是 naturalWidth。 */
  let cropSize = $derived({ w: safeVisualW, h: safeVisualH });
  let cropRatio = $derived(CROP_RATIOS[cropRatioIndex]?.value ?? null);
  let cropReadoutText = $derived(cropReadout(cropRect, cropSize));
  let cropApplicable = $derived(cropCanApply(cropRect, cropSize));
  /** 框在裁剪层里的位置：百分比定位，缩放平移由这一层自己跟着画面走。 */
  let cropStyle = $derived(cropRectToStyle(cropRect, { src: cropSize }));

  /**
   * 这一帧实际生效的比例。Shift 只在「自由」档临时锁 1:1：
   * 已经挑了 4:3 还让 Shift 换成 1:1，等于用户点过的那颗档位 chip 当场说谎。
   */
  function cropRatioFor(shiftKey: boolean): number | null {
    if (cropRatio !== null) return cropRatio;
    return shiftKey ? 1 : null;
  }

  /** 层的屏幕盒。量不到尺寸（还没排版完）就当没有，别拿 0 去除。 */
  function cropLayerBox(): CropLayerBox | null {
    const el = cropLayerEl;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }

  function enterCrop() {
    const it = viewedItem;
    if (!it || !canWriteBack(it) || comparing || cropBusy || cropping) return;
    const size = cropSize;
    if (size.w <= 0 || size.h <= 0) {
      notify("画面尺寸还没读到，稍等一下再裁");
      return;
    }
    cropping = true;
    cropRatioIndex = 0;
    cropRect = fullImageRect(size);
  }

  /** 退出裁剪只作废框，不作废撤销机会 —— 应用完那一刀的人往往还想看一眼原图。 */
  function exitCrop() {
    cropping = false;
    cropDrag = null;
  }

  function toggleCrop() {
    if (cropping) exitCrop();
    else enterCrop();
  }

  /** 换档位：框的中心不动，尺寸按新比例重算（中心跟着左上角跑会把刚对准的构图甩掉）。 */
  function pickCropRatio(i: number) {
    cropRatioIndex = i;
    const ratio = CROP_RATIOS[i]?.value ?? null;
    if (ratio === null) return;
    cropRect = cropRectApplyRatio(cropRect, ratio, cropSize);
  }

  function onCropPointerDown(e: PointerEvent) {
    if (!cropping || cropBusy || cropDrag) return;
    const size = cropSize;
    if (size.w <= 0 || size.h <= 0) return;
    // 中键 = 临时抓手。平移的 clamp / 指针捕获 / dragMoved 只有一份真源，交给 zoom.beginPan。
    if (e.pointerType === "mouse" && e.button === 1) {
      if (!zoom.isZooming()) return;
      const panBox = cropLayerBox();
      if (!panBox) return;
      e.preventDefault();
      cropDrag = {
        kind: "pan", handle: null, pointerId: e.pointerId, start: { ...cropRect },
        from: { x: 0, y: 0 }, fromClient: { x: e.clientX, y: e.clientY }, box: panBox,
        moved: false, whole: false,
      };
      zoom.beginPan(e);
      return;
    }
    if (e.button !== 0) return;
    const box = cropLayerBox();
    if (!box) return;
    const target = e.target as HTMLElement | null;
    const handleName = (target?.dataset?.cropHandle ?? null) as CropHandle | null;
    const p = cropPointFromClient({ x: e.clientX, y: e.clientY }, box, size);
    const whole = cropIsWholeImage(cropRect, size);
    // 整张图那一框不认「移动」：挪它等于没挪。所以那时按下一律算重新框一块。
    const kind = handleName ? "handle" : !whole && cropContainsPoint(cropRect, p) ? "move" : "new";
    e.preventDefault();
    e.stopPropagation();
    cropDrag = {
      kind, handle: handleName, pointerId: e.pointerId, start: { ...cropRect },
      from: p, fromClient: { x: e.clientX, y: e.clientY }, box, moved: false, whole,
    };
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* 不支持指针捕获时照常拖，只是指针移出画面可能丢事件 */
    }
  }

  function onCropPointerMove(e: PointerEvent) {
    const drag = cropDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.kind === "pan") {
      zoom.onPointerMove(e);
      return;
    }
    const size = cropSize;
    if (size.w <= 0 || size.h <= 0) return;
    if (Math.abs(e.clientX - drag.fromClient.x) + Math.abs(e.clientY - drag.fromClient.y) > 2) {
      drag.moved = true;
    }
    const ratio = cropRatioFor(e.shiftKey);
    if (drag.kind === "new") {
      cropRect = cropRectFromDrag(
        drag.from,
        cropPointFromClient({ x: e.clientX, y: e.clientY }, drag.box, size),
        size,
        ratio,
      );
      return;
    }
    const delta = cropDeltaFromClient(
      { x: e.clientX - drag.fromClient.x, y: e.clientY - drag.fromClient.y },
      drag.box,
      size,
    );
    cropRect = drag.kind === "move"
      ? cropRectMove(drag.start, delta, size)
      : cropRectResize(drag.start, drag.handle as CropHandle, delta, size, ratio);
  }

  function onCropPointerUp(e: PointerEvent) {
    const drag = cropDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    cropDrag = null;
    if (drag.kind === "pan") {
      zoom.onPointerUp(e);
      return;
    }
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* 指针已自然结束，没什么可收尾的 */
    }
    if (drag.moved) return;
    // 框外单击 = 退出裁剪：裁剪态里点一下空白，意思是「不要这个框了」。
    // 框内单击什么都不动 —— 用户可能只是想看清框里对没对准，不能把他刚摆好的框抹掉。
    if (drag.kind === "new" && !drag.whole) exitCrop();
  }

  /** 双击裁剪层 = 把框收回整张图（等于「这刀不裁了」，但还留在裁剪态里）。 */
  function onCropDblClick(e: MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    cropRect = fullImageRect(cropSize);
  }

  async function applyCrop() {
    const it = viewedItem;
    if (!it || cropBusy || !canWriteBack(it)) return;
    const rect = cropRect;
    if (!cropCanApply(rect, cropSize)) return;
    const viewedId = it.id;
    writePinId = viewedId;
    cropBusy = true;
    try {
      const res = await imagesApi.crop(viewedId, rect);
      cropBackup = res.backup;
      await afterPixelWrite(viewedId, `已裁切并保存：${rect.w} × ${rect.h}`, 2600);
      // 裁完退回普通查看：这一刀已经在文件上了，接着留在裁剪态只会让人以为还能再按一次应用。
      exitCrop();
    } catch (e) {
      const detail = (e as { detail?: string }).detail;
      notify(`裁切失败：${detail || (e as Error).message}`, 3200);
    } finally {
      writePinId = null;
      cropBusy = false;
    }
  }

  async function undoCrop() {
    const it = viewedItem;
    const backup = cropBackup;
    if (!it || !backup || cropBusy) return;
    const viewedId = it.id;
    writePinId = viewedId;
    cropBusy = true;
    try {
      await imagesApi.cropUndo(viewedId, backup);
      // 那份备份已经被用掉了（后端也把它删了），收据跟着作废。
      cropBackup = null;
      await afterPixelWrite(viewedId, "已撤销这次裁切，原图还原了", 2600);
      exitCrop();
    } catch (e) {
      const detail = (e as { detail?: string }).detail;
      notify(`撤销失败：${detail || (e as Error).message}`, 3200);
    } finally {
      writePinId = null;
      cropBusy = false;
    }
  }

  let cropKeys = $derived({ crop: shortcutLabel($shortcutSettings.crop) });

  /** 灰着的钮也要说清为什么灰：点不动又没理由的按钮，人会以为是坏了。 */
  let cropApplyTitle = $derived.by(() => {
    if (cropBusy) return "正在写回原文件…";
    if (cropIsWholeImage(cropRect, cropSize)) return "框还是整张图，裁下去什么都不会少";
    if (!cropIsReal(cropRect)) return `框小于 ${CROP_MIN_EDGE}px，裁不了`;
    return "把框里的像素存回原文件（Enter）";
  });

  function cropTitle(it: { filename?: string }): string {
    if (isPsdFilename(it.filename ?? "")) return "PSD 无法写回原文件，不支持裁切";
    return cropping
      ? "退出裁切：框作废，不发任何请求（Esc）"
      : `框一块下来存回原文件（${cropKeys.crop}）`;
  }

  /** 手柄在框上的位置（百分比）与光标。顺序跟 CROP_HANDLES 一致。 */
  const CROP_HANDLE_AT: Record<CropHandle, { left: string; top: string; cursor: string }> = {
    nw: { left: "0%", top: "0%", cursor: "nwse-resize" },
    ne: { left: "100%", top: "0%", cursor: "nesw-resize" },
    se: { left: "100%", top: "100%", cursor: "nwse-resize" },
    sw: { left: "0%", top: "100%", cursor: "nesw-resize" },
    n: { left: "50%", top: "0%", cursor: "ns-resize" },
    e: { left: "100%", top: "50%", cursor: "ew-resize" },
    s: { left: "50%", top: "100%", cursor: "ns-resize" },
    w: { left: "0%", top: "50%", cursor: "ew-resize" },
  };

  function close() {
    open = false;
    compareEnabled = true;
    originalUrl = null;
    writeVersion = 0;
    // 撤销机会跟着这次查看一起结束：备份文件还在数据目录里，但界面上不再给那颗钮。
    cropBackup = null;
    exitCrop();
    zoom.reset();
  }

  function toggleCompare() {
    // 对比是另一套画面，裁切框在它上面没有意义。
    exitCrop();
    compareEnabled = !compareEnabled;
  }

  // App 也能把 open 直接置 false（Ctrl+F 先退层再聚焦搜索框），这条兜住没走 close() 的路径，
  // 免得下次打开还停在上一张的 100% 缩放里。
  $effect(() => {
    if (open) return;
    if (compareEnabled && zoom.mode === "fit" && !zoom.dragging && !cropping) return;
    compareEnabled = true;
    // App 也能把 open 直接置 false（Ctrl+F 先退层），那条路不经过 close()，这里一起收。
    cropBackup = null;
    exitCrop();
    zoom.reset();
  });

  // S 键换对比方式：只在对比开着时接管，退出对比后 S 仍是详情栏的「复制 Seed」。
  $effect(() => {
    if (!comparing) return;
    return registerCompareToggle(() => comparing);
  });

  // 换图 = 这一刀的对象换了：框作废、撤销机会也作废（备份还对应着上一张图）。
  function prev() {
    if ($mediaItems.length === 0) return;
    writeVersion = 0;
    cropBackup = null;
    exitCrop();
    index = (index - 1 + $mediaItems.length) % $mediaItems.length;
  }
  function next() {
    if ($mediaItems.length === 0) return;
    writeVersion = 0;
    cropBackup = null;
    exitCrop();
    index = (index + 1) % $mediaItems.length;
  }

  function handleKey(e: KeyboardEvent) {
    if (shortcutBlocked(e)) return;
    if (!open) return;
    if (e.key === "Delete" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      void deleteCurrent();
      return;
    }
    if (comparing && e.key !== "Escape") return;
    // 旋转排在上一张 / 下一张之前：默认键是 Alt + ←/→，裸方向键仍归切图。
    // preventDefault 是给 WebView2 的——它会把 Alt + ←/→ 当「后退 / 前进」加速器抢走。
    if (matchesAction(e, "rotateLeft")) {
      e.preventDefault();
      void rotate("left");
      return;
    }
    if (matchesAction(e, "rotateRight")) {
      e.preventDefault();
      void rotate("right");
      return;
    }
    // 裁切的键盘入口排在 Esc 之前：进和出用同一颗键。
    if (matchesAction(e, "crop")) {
      e.preventDefault();
      toggleCrop();
      return;
    }
    // 裁剪态里 Enter = 应用；Esc 先退这一层，再按一次才轮到退缩放 / 关预览。
    if (cropping && e.key === "Enter") {
      e.preventDefault();
      void applyCrop();
      return;
    }
    if (e.key === "Escape") {
      if (cropping) {
        e.preventDefault();
        exitCrop();
        return;
      }
      if (zoom.isZooming()) {
        e.preventDefault();
        zoom.setFit();
        return;
      }
      e.preventDefault();
      close();
    } else if (matchesAction(e, "previous")) {
      e.preventDefault();
      prev();
    } else if (matchesAction(e, "next")) {
      e.preventDefault();
      next();
    } else if (matchesAction(e, "preview")) {
      e.preventDefault();
      next();
    }
  }

  // ---------- 右键菜单 actions ----------

  function openMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const it = $mediaItems[index];
    if (!it) return;
    menuTargetId = it.id;
    menuX = e.clientX;
    menuY = e.clientY;
    menuTick++;
    menuOpen = true;
  }

  let menuItems = $derived.by<ContextMenuItem[]>(() => {
    void menuTick;
    const id = menuTargetId;
    if (id === null) return [];
    const it = $mediaItems.find((x) => x.id === id);
    if (!it) return [];
    return [
      { label: "复制图片", onClick: () => copyImage(it) },
      { label: "重命名", onClick: () => renameImage(it) },
      { label: "复制文件所在位置", onClick: () => copyLocation(it.path) },
      { label: "图片所在位置", onClick: () => revealImage(it) },
      { kind: "sep" },
      {
        label: "移入回收站",
        danger: true,
        onClick: () => {
          void deleteImage(it);
        },
      },
    ];
  });

  async function copyImage(it: { id: number; filename: string }) {
    try { await copyOriginalImage(it.id); notify(isPsdFilename(it.filename) ? "已复制 PSD 合成画面" : "已复制原图到剪贴板"); }
    catch (e) { notify(`复制原图失败：${(e as Error).message}`); }
  }

  async function copyLocation(path: string) {
    const ok = await copyText(path);
    notify(ok ? "已复制文件所在位置" : "复制文件位置失败");
  }

  async function renameImage(it: any) {
    const stem = it.filename.replace(/.[^.]+$/, "");
    const next = window.prompt("新文件名（保留扩展名）:", stem);
    if (next === null) return;
    if (!next.trim()) return notify("文件名不能为空");
    try {
      await imagesApi.rename(it.id, next.trim());
      notify("已重命名");
      await Promise.all([refreshFeed(), refreshStats()]);
    } catch (e) {
      notify(`重命名失败: ${(e as Error).message}`);
    }
  }

  async function revealImage(it: any) {
    try {
      const via = await revealInShell(it.path, true, () => imagesApi.reveal(it.id));
      if (via === "desktop") notify("已打开图片所在位置");
    } catch (e) {
      notify(`打开位置失败: ${(e as Error).message}`);
    }
  }

  // 和网格里那套同一个口径：一次点击直接移入系统回收站，不再弹确认框
  // （苏醒 2026-11-18：可逆动作不设卡）。后端只做移入回收站、回收站不可用就停手，
  // 永久删除在界面上没有入口（守卫见 __tests__/media-trash.test.ts）。

  let deleting = false;
  async function deleteCurrent() {
    if (deleting) return;
    const targets = comparing ? [...compareImages] : [$mediaItems[index]].filter(Boolean);
    deleting = true;
    for (const it of targets) await deleteImage(it);
    deleting = false;
  }
  async function deleteImage(it: any) {
    try {
      await imagesApi.remove(it.id, true);
      removeImageFromFeed(it.id);
      // 确认框撤了，这一句就是唯一的回执：说清动的是哪一张，多留一会儿。
      notify(`已移入系统回收站：${it.filename}`, 4000);
      if (selectedId === it.id) selectedId = null;
      open = false;
      await Promise.allSettled([refreshStats(), refreshFolders()]);
    } catch (e) {
      notify(`移入回收站失败: ${(e as Error).message}`, 4000);
    }
  }
  // 切换图片 / 重新打开：设置 URL + 选中
  $effect(() => {
    if (open) {
      // 认 viewedItem 而不是 index：旋转写盘后刷 feed 会把这一张顶到列表最前，
      // 重定位 index 之前它仍然是原来那一张，URL 不会中途换到别的图上。
      const it = viewedItem;
      if (it) {
        originalUrl = backendUrl(
          `/api/images/${it.id}/file?cache=2${writeVersion ? `&v=w${writeVersion}` : ""}`,
        );
        fullPreviewFailed = false;
        selectedId = it.id;
      }
    }
  });

  // 切图 → fetch + createImageBitmap 拿视觉尺寸（EXIF 旋转后），写入 visualW/H。
  // createImageBitmap(imageOrientation: from-image) 在 Chrome / Firefox / Safari 都返回浏览器
  // 实际渲染的尺寸，是统一可靠的来源；失败时 fallback 到 imgNaturalW/H。
  $effect(() => {
    const url = originalUrl;
    if (!url) {
      visualW = 0;
      visualH = 0;
      return;
    }
    let cancelled = false;
    getOrientedImageSize(url, { w: imgNaturalW, h: imgNaturalH }).then((dims) => {
      if (cancelled) return;
      if (dims.w > 0 && dims.h > 0) {
        visualW = dims.w;
        visualH = dims.h;
      }
    });
    return () => { cancelled = true; };
  });

  // 真换了一张图才重置 zoom + 拖动状态；不重置 naturalWidth（让 img 直接换 src 复用）。
  // 认 id 而不是认 index：旋转写盘后刷 feed 会把这一张顶到列表最前，index 变了、图却没换，
  // 按 index 重置会把用户正在看的 100% 顶回适应窗口。
  let zoomTrackId: number | null = null;
  $effect(() => {
    const id = viewedItem?.id ?? null;
    if (id === zoomTrackId) return;
    zoomTrackId = id;
    zoom.reset();
    // 等新图加载完再清 natural，避免短暂 0×0 让 fitSize 计算抖动
    // 这里不清，依赖 imgNaturalW 重新绑定新图的尺寸即可
  });



  // 画布尺寸变化（拖侧栏、最大化窗口）时把越界的平移拉回边界
  $effect(() => {
    zoom.clampNow();
  });

</script>

<svelte:window onkeydown={handleKey} />

{#if open && $mediaItems.length > 0 && $mediaItems[index]}
  {@const it = viewedItem}
  <!-- tabindex + modalFocus：这一层是中间栏唯一的「打开态」，背后整块网格已经 inert。
     焦点不主动收进来的话，打开预览后 activeElement 还是 <body>，键盘用户等于站在门外。 -->
<section class="inline-viewer absolute inset-0 z-20 flex flex-col bg-bg overflow-hidden fill-interactions" aria-label="图片细节预览" tabindex="-1" use:modalFocus>
    <header class="lightbox-header flex items-center gap-2 px-4 py-3 shrink-0 border-b border-border bg-surface">
      <button class="rounded-ctl px-3 py-2 text-xs" onclick={close} title="返回缩略图（Esc）">← 返回</button>
      <span class="flex-1 min-w-0 truncate text-xs text-muted" title={it.filename}>{it.filename}</span>
      {#if compareImages.length === 2}<button class="rounded-ctl px-3 py-2 text-xs" aria-pressed={comparing} onclick={toggleCompare}>{comparing ? "查看单图" : "对比图片"}</button>{/if}
      {#if comparing}
        <!-- 顶栏正中间的开关，排在本段最后：Svelte 5 的事件委托里，组件排在
             同分支兄弟元素之前会让后面的按钮点不动。 -->
        <CompareModeSwitch label="图片对比方式" />
      {/if}
      {#if !comparing}
        {#if (it.kind ?? "image") === "image"}
          <!-- 旋转 90°：写回原文件。必须排在缩放开关之前 —— Svelte 5 的事件委托里，
               组件排在同分支兄弟按钮之前会让后面的按钮点不动，原生按钮只能在前。 -->
          <button type="button" class="viewer-icon-btn" aria-label="向左旋转"
            title={rotateTitle(it, "left")} disabled={rotating || isPsdFilename(it.filename)}
            aria-busy={rotating} onclick={() => void rotate("left")}>
            <Icon name="rotate-left" size={14} />
          </button>
          <button type="button" class="viewer-icon-btn" aria-label="向右旋转"
            title={rotateTitle(it, "right")} disabled={rotating || isPsdFilename(it.filename)}
            aria-busy={rotating} onclick={() => void rotate("right")}>
            <Icon name="rotate-right" size={14} />
          </button>
          <!-- 裁切排在两颗旋转之后、缩放组件之前（同上：原生按钮必须在组件前面）。
               和旋转同一类动作 —— 改像素并写回原文件，所以同一排、同一套置灰口径。 -->
          <button type="button" class="viewer-icon-btn" aria-label="裁切"
            title={cropTitle(it)} aria-pressed={cropping}
            disabled={rotating || cropBusy || isPsdFilename(it.filename)} aria-busy={cropBusy}
            onclick={toggleCrop}>
            <Icon name="crop" size={14} />
          </button>
          <span class="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden="true"></span>
        {/if}
        <!-- 缩放开关排在顶栏所有按钮之后：组件排在兄弟按钮前面会让后面的按钮点不动（Svelte 5 事件委托） -->
        <ViewerZoomControls {zoom} />
      {/if}
    </header>
    <div class="viewer-canvas relative flex-1 min-h-0 overflow-hidden" bind:clientWidth={viewportW} bind:clientHeight={viewportH} oncontextmenu={openMenu} ondblclick={(e) => { if (!comparing && e.target === e.currentTarget) close(); }} use:viewerZoomWheel={zoom}>
      <div class="absolute inset-0 flex items-center justify-center overflow-hidden" class:hidden={comparing} ondblclick={(e) => { if (e.target === e.currentTarget) close(); }}>
    <img
      bind:this={imgEl}
      src={originalUrl ?? ""}
      alt={it.filename}
      bind:naturalWidth={imgNaturalW}
      bind:naturalHeight={imgNaturalH}
      class="shrink-0 select-none lightbox-img"
      style:width={zoom.sized ? `${zoom.displayW}px` : null}
      style:height={zoom.sized ? `${zoom.displayH}px` : null}
      style:transform={zoom.isZooming() ? `translate(${zoom.pan.x}px, ${zoom.pan.y}px)` : "none"}
      style:transition={zoom.transition}
      style:cursor={zoom.cursor}
      style:touch-action="none"
      draggable="false"
      onpointerdown={zoom.onPointerDown}
      onpointermove={zoom.onPointerMove}
      onpointerup={zoom.onPointerUp}
      onpointercancel={zoom.onPointerUp}
      ondblclick={onImgDblClick}
      onerror={() => { fullPreviewFailed = true; }}
      onload={() => { fullPreviewFailed = false; }}
    />

      {#if cropping && !comparing}
        <!-- 裁切层：和 <img> 同 width/height、同一条 transform（左上半偏移 + 平移），
             框在层内按百分比定位。缩放平移由这一层自己跟着画面走，不在这里重算一遍 pan
             —— 重算就是第二个真源，下次改缩放必然漏改一处。
             滚轮不在这里拦：它冒泡到画布上那条 viewerZoomWheel，裁剪态照样能缩放。 -->
        <div
          class="crop-layer absolute select-none"
          bind:this={cropLayerEl}
          style:left="50%"
          style:top="50%"
          style:width={zoom.sized ? `${zoom.displayW}px` : null}
          style:height={zoom.sized ? `${zoom.displayH}px` : null}
          style:transform={`translate(-50%, -50%)${zoom.isZooming() ? ` translate(${zoom.pan.x}px, ${zoom.pan.y}px)` : ""}`}
          style:transition={zoom.transition}
          style:touch-action="none"
          onpointerdown={onCropPointerDown}
          onpointermove={onCropPointerMove}
          onpointerup={onCropPointerUp}
          onpointercancel={onCropPointerUp}
          ondblclick={onCropDblClick}
        >
          <div
            class="crop-box"
            style:left={cropStyle.left}
            style:top={cropStyle.top}
            style:width={cropStyle.width}
            style:height={cropStyle.height}
            style:cursor={cropIsWholeImage(cropRect, cropSize) ? "crosshair" : "move"}
          >
            <span class="crop-rule crop-rule-v1" aria-hidden="true"></span>
            <span class="crop-rule crop-rule-v2" aria-hidden="true"></span>
            <span class="crop-rule crop-rule-h1" aria-hidden="true"></span>
            <span class="crop-rule crop-rule-h2" aria-hidden="true"></span>
            <span class="crop-box-size" aria-hidden="true">{cropReadoutText}</span>
            {#each CROP_HANDLES as h}
              <!-- 命中区 24×24（WCAG 2.5.8 的地板），看得见的只有中间那一小块 -->
              <span
                class="crop-handle"
                data-crop-handle={h}
                style:left={CROP_HANDLE_AT[h].left}
                style:top={CROP_HANDLE_AT[h].top}
                style:cursor={CROP_HANDLE_AT[h].cursor}
                aria-hidden="true"
              ></span>
            {/each}
          </div>
        </div>
      {/if}

      </div>
      {#if fullPreviewFailed && !comparing}
        <div class="absolute inset-0 flex items-center justify-center text-sm text-muted" role="status">图片预览不可用</div>
      {/if}
      <div class="absolute inset-0" class:hidden={!comparing}>
        {#if compareImages.length === 2}<ImageCompare images={compareImages} mode={$compareMode} />{/if}
      </div>
    </div>
    <footer class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 shrink-0 border-t border-border bg-surface text-xs">
      {#if cropping && !comparing}
        <!-- 裁切态整条换掉：这一层是在改像素，页码 / 文件大小那些信息先让位。 -->
        <!-- 下面三块平级、不套 {:else}：Svelte 5.57 实测把后两块塞进 else 分支里，
             渲染时取兄弟节点会拿到 null（set_text of null），整个预览渲染不出来。 -->
        <div class="flex items-center gap-2">
          <span class="crop-bar-label">比例</span>
          <div class="flex items-center gap-1">
            {#each CROP_RATIOS as opt, i}
              <button type="button" class="crop-ratio" aria-pressed={cropRatioIndex === i}
                title={opt.value === null ? "不按比例，随便框（按 Shift 临时锁 1:1）" : `锁定 ${opt.label}，拖手柄时另一维跟着长`}
                onclick={() => pickCropRatio(i)}>{opt.label}</button>
            {/each}
          </div>
        </div>
        <span class="crop-readout">{cropReadoutText}</span>
        <p class="crop-note">应用会修改原文件，框外的像素就此丢掉；裁之前先留一份原件，这一次查看里可以撤销。</p>
        <div class="flex items-center gap-2">
          <button type="button" class="rounded-ctl px-3 py-2" onclick={exitCrop}
            title="不发任何请求，原文件一个像素都没动">取消（Esc）</button>
          <button type="button" class="rounded-ctl px-3 py-2 bg-accent" onclick={() => void applyCrop()}
            disabled={!cropApplicable || cropBusy} aria-busy={cropBusy}
            title={cropApplyTitle}>应用裁切（Enter）</button>
        </div>
      {/if}
      {#if !comparing && !cropping}<div class="flex items-center gap-2">
        <button class="rounded-ctl px-3 py-2" onclick={prev} title="上一张">‹</button>
        <span class="text-muted">{index + 1} / {$mediaItems.length}</span>
        <button class="rounded-ctl px-3 py-2" onclick={next} title="下一张">›</button>
        {#if cropBackup}
          <!-- 撤销跟着这次查看走：换了图、关了预览就消失（备份还在数据目录里）。 -->
          <button class="rounded-ctl px-3 py-2" onclick={() => void undoCrop()} disabled={cropBusy}
            title="把原文件还原成裁之前那一份（不重新编码）">撤销这次裁切</button>
        {/if}
      </div>
      <span class="text-muted">{#if it.width && it.height}{it.width} × {it.height} · {/if}{formatSize(it.size_bytes)}</span>
      {/if}
      {#if !cropping}<span class="text-muted">{comparing ? ($compareMode === "split" ? "拖动分割线对比" : "左右并排查看") + " · 按 S 切换对比方式 · Delete 删除两张图片" : (zoom.isZooming() ? ZOOM_HINT.zoom : ZOOM_HINT.fit)}</span>{/if}
    </footer>
  </section>
{/if}

<ContextMenu bind:open={menuOpen} x={menuX} y={menuY} items={menuItems} />

{#if toast}
  <div class="toast">{toast}</div>
{/if}

<style>
  .lightbox-header { position:relative; }
  .lightbox-img {
    max-width: none;
    -webkit-user-drag: none;
    user-select: none;
    -webkit-user-select: none;
  }

  /* ── 裁切层 ─────────────────────────────────────────────────────────────
     值一律走 token（AGENTS §3.1）：这层直接压在用户照片上，随手挑一支灰
     就有半数场合看不清框。 */

  /* 裁切框自己：外扩一整圈实心底色当「会被丢掉的那部分」的遮暗。
     用 spread 不用额外元素：那一圈要跟着框又宽又高，spread 一条声明就够，
     且 overflow 由画布那层裁掉，不会糊到顶栏底栏上。 */
  .crop-box {
    position: absolute;
    outline: 1px solid var(--accent);
    outline-offset: -1px;
    box-shadow: 0 0 0 9999px var(--shade-2);
  }

  /* 三分线：构图参考，压得很轻，不该抢画面 */
  .crop-rule {
    position: absolute;
    background: rgb(var(--text-1-rgb) / 0.28);
  }
  .crop-rule-v1 { top: 0; bottom: 0; left: 33.333%; width: 1px; }
  .crop-rule-v2 { top: 0; bottom: 0; left: 66.667%; width: 1px; }
  .crop-rule-h1 { left: 0; right: 0; top: 33.333%; height: 1px; }
  .crop-rule-h2 { left: 0; right: 0; top: 66.667%; height: 1px; }

  /* 框左上角的实时读数：压在画面上，所以底色必须是不透明的。 */
  .crop-box-size {
    position: absolute;
    left: 0;
    top: 0;
    margin: var(--sp-1);
    padding: 0 var(--sp-1);
    background: var(--ink-0);
    color: var(--text-1);
    border-radius: var(--r-0);
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--fs-xs);
    line-height: var(--lh-label);
    white-space: nowrap;
    pointer-events: none;
  }

  .crop-handle {
    position: absolute;
    /* 命中区 24×24 是 WCAG 2.5.8 的地板；真正看得见的只有 ::before 那一小块 */
    width: var(--sp-6);
    height: var(--sp-6);
    transform: translate(-50%, -50%);
  }
  .crop-handle::before {
    content: "";
    position: absolute;
    left: 50%;
    top: 50%;
    width: var(--sp-2);
    height: var(--sp-2);
    transform: translate(-50%, -50%);
    background: var(--accent);
    border-radius: var(--r-0);
    box-shadow: 0 0 0 1px var(--shade-2);
  }

  /* 底栏裁切工具条 */
  .crop-bar-label {
    font-size: var(--fs-2xs);
    color: var(--text-3);
    letter-spacing: var(--track-label);
    line-height: var(--lh-label);
  }
  /* 档位 chip 只定尺寸和字，选中态 / hover 一律交给 .fill-interactions 那套共享交互
     （底栏整块在那个作用域里）：aria-pressed 会拿到 accent 底，而且按共享口径
     只换底色不换字重 —— 选中一下就把字加粗，按钮宽度会跳。
     默认色用 --text-2 不用 --text-3：hover 那一下底色是 --ink-3，text-3 压上去只剩 4.3:1。 */
  .crop-ratio {
    display: inline-flex;
    align-items: center;
    height: var(--ctl-sm);
    padding: 0 var(--sp-2);
    border-radius: var(--r-1);
    font-size: var(--fs-xs);
    line-height: var(--lh-label);
    color: var(--text-2);
  }
  .crop-readout {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text-2);
    white-space: nowrap;
  }
  .crop-note {
    color: var(--text-3);
    line-height: var(--lh-ui);
    max-width: 34em;
  }
</style>
