<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { subscribeFileDrop } from "../lib/native-drop";
  import { subscribeClipboardPaste } from "../lib/clipboard-paste";
  import { beginOriginalDrag } from "../lib/original-drag";
  import FolderPickerModal from "./FolderPickerModal.svelte";
  import { moveStats, moveSummary } from "../lib/move-result";
  import GallerySearch from "./GallerySearch.svelte";
  import FeedSkeleton from "./FeedSkeleton.svelte";
  import TypeChips from "./TypeChips.svelte";
  import { copyOriginalImage } from "../lib/image-clipboard";
  import { footerHeightFor, footerMetaBits, footerTierFor, textCardHeightFor, parentFolderPath, isAcceptedMediaFile, THUMB_GAP, isPsdFilename, mediaKindOfFilename, thumbnailAspectRatio, thumbnailHeightToWidthRatio, thumbnailObjectFit } from "../lib/media-format";
  import { mediaSummary, selectionSummary } from "../lib/counts";
  import { isTextItem, itemUid, kindsIn } from "../lib/items";
  import { matchesAction, shortcutBlocked, shortcutLabel, shortcutSettings } from "../lib/shortcut-settings";
  import { createTopJump, type JumpState } from "../lib/feed-to-top";
  import { firstBox, nearestInDirection, previewTargetId, type GridBox, type GridDirection } from "../lib/grid-nav";
  import { backendUrl } from "../lib/backend-url";
  import { cardTitleMode, footerTitleFor } from "../lib/card-title";
  import {
    removeImageFromFeed, feedItems, feedTotal, feedLoading, feedLoadingMore, feedCounts,
    refreshFeed, refreshStats, loadMoreFeed, setFeedScrollBridge,
    refreshSelectedDetail,
    targetColumns, activeFolderName, newIds,
    multiSelectedIds, folders, refreshFolders,
    selectedId as selectedIdStore,
    applySelection, clearSelection, removeIdsFromSelection,
    comfyuiStatus, scope, kindFilter, mediaItems, playAudio, playingAudio, stopAudio, audioProgress,
    selectedText, selectTextItem, openTextReader, associateTextPaths, query, selectKind,
    appBooting, typeChipsVisible,
  } from "../lib/stores";
  
  import { imagesApi, comfyuiApi, videosApi, audioApi } from "../lib/api";
  import { pushToast } from "../lib/toast";
  import Icon from "./Icon.svelte";
  import { copyText } from "../lib/ws";
  import { openWorkflowForMedia } from "../lib/comfyui-window";
  import { revealLocation as revealInShell } from "../lib/reveal";
  import type { FolderNode, ImageSummary, ItemSummary, MediaFeedItem, TextFeedItem } from "../lib/types";
  import ContextMenu, { type ContextMenuItem } from "./ContextMenu.svelte";
  import TextCreateModal from "./TextCreateModal.svelte";
  import TextAssociateModal from "./TextAssociateModal.svelte";
  import CloneModal from "./CloneModal.svelte";
import { cloneOpen, comparePair } from "../lib/clone";
import { enqueueUpscale, upscaleActions, upscaleGroups } from "../lib/upscale";
import { hoverPlay } from "../lib/hover-play";
  import { textsApi } from "../lib/texts";
  import { FEED_SORT_OPTIONS, feedSort, setFeedSort } from "../lib/feed-sort";
  import { isTextFilePath, textFeedItemOf, textFormatLabel } from "../lib/text-reading";
  import { folderId } from "../lib/stores";

  interface Props {
    selectedId: number | null;
    lightboxOpen: boolean;
    lightboxIndex: number;
    /** 中间栏被图片 / 文本 / 视频内嵌层盖住：网格的 Delete / Esc / 空格要让位。 */
    overlayOpen?: boolean;
    /** F 键沉浸满屏：只剩缩略图，工具栏（标题、搜索、类型 chips、列数）整条不渲染。 */
    immersive?: boolean;
    detailCollapsed?: boolean;
    onToggleDetail?: () => void;
    /** 打开设置页的某个分区（再次创作弹窗里没有模板时要去导入工作流）。 */
    onOpenSettings?: (tab: string) => void;
    /** 再次创作弹窗的上半区走画布原型（?cm_canvas=1，DEV only）。见 CloneModal 的 canvasPrototype。 */
    cloneCanvas?: boolean;
  }
  let { selectedId = $bindable(), lightboxOpen = $bindable(), lightboxIndex = $bindable(), overlayOpen = false, immersive = false, detailCollapsed = false, onToggleDetail, onOpenSettings, cloneCanvas = false }: Props = $props();

  // 右键菜单状态
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  // 右键菜单的目标 id 列表：右键目标在多选集合里 → 整个集合；否则 → [右键那张]。单图时菜单走单图逻辑（重命名 / 打开位置 / 复制单图），多图时只暴露「移入回收站」和「复制 URL 列表」两条。
  let menuTargetIds = $state<number[]>([]);
  let menuTick = $state(0);

  // 移动到文件夹选择器
  let movePickerIds = $state<number[]>([]);
  let movePickerCount = $state(0);
  let destinationOpen = $state(false);
  let resolveDestination: ((folder: { id: number; name: string } | null) => void) | undefined;
  function finishDestination(folder: { id: number; name: string } | null) {
    destinationOpen = false;
    resolveDestination?.(folder); resolveDestination = undefined;
  }
  async function dropDestination() {
    if ($folderId !== null) return { id: $folderId, name: $activeFolderName };
    destinationOpen = true;
    return new Promise<{ id: number; name: string } | null>(resolve => resolveDestination = resolve);
  }
  onDestroy(() => resolveDestination?.(null));
  function mediaCount(paths: string[]) {
    const counts = { image: 0, video: 0, audio: 0 };
    for (const path of paths) counts[mediaKindOfFilename(path)] += 1;
    return [counts.image ? `${counts.image} 张图片` : '', counts.video ? `${counts.video} 个视频` : '', counts.audio ? `${counts.audio} 条音频` : '']
      .filter(Boolean).join('、');
  }
  let toast = $state<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** ms 只给「刚做完、需要人看一眼」的回执用（移入回收站）；常规提示保持 1800。 */
  function notify(msg: string, ms = 1800) {
    toast = msg;
    // 后一条不许被前一条的计时器提前抹掉（回收站那条是 4000）
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), ms);
  }
  async function openVideo(it: MediaFeedItem) {
    if (it.kind !== "video") return;
    if (it.playable) {
      window.dispatchEvent(new CustomEvent("open-video-player", { detail: { id: it.id } }));
      return;
    }
    try {
      const r = await videosApi.open(it.id);
      notify(r.ok ? "已用系统播放器打开" : "已请求用系统播放器打开");
    } catch (e) {
      notify("打开失败：" + (e instanceof Error ? e.message : e));
    }
  }
  // 音频不在这里播：统一交给底部播放条（不可播容器由播放条降级成系统播放器）。
  // 当前多选张数（派生：用于工具栏计数）
  let selectedCount = $derived($multiSelectedIds.size);
  let totalLabel = $derived(mediaSummary($feedCounts));
  const searchWord = $derived($query.trim());
  /**
   * 读屏用的结果播报：只有搜索时才给内容。
   * 审计实测搜 zzzqqq9988 之后屏幕上一句都没有——条数变了但没有任何 role=status 区域在说话，
   * 读屏用户只知道「按了回车」，不知道搜到了还是什么都没搜到。
   * 不搜索时留空：滚动懒加载每次多 30 张，跟着播报就成了噪声。
   */
  const searchAnnouncement = $derived(
    searchWord
      ? $feedItems.length > 0
        ? `搜索「${searchWord}」：${$feedItems.length} 项`
        : `搜索「${searchWord}」：没有匹配素材`
      : "",
  );
  let selectedKinds = $derived(kindsIn($mediaItems.filter((it) => $multiSelectedIds.has(it.id))));
  let selectedLabel = $derived(selectionSummary(selectedCount, selectedKinds));
  // ---------- 再次创作 ----------
  // 弹窗目标就是被点的这一份素材；生成在后台跑，关掉弹窗不会中断（状态在后端）。
  // 图片卡、视频卡与音频卡共用同一个入口、同一个弹窗：右下角那颗不管哪一族都是「再次创作」。
  // 从音频卡打开时，这段声音先站进「音频 1」当参考音色——与视频卡把自己放进「视频 1」同一套逻辑。
  let cloneTarget = $state<MediaFeedItem | null>(null);
  function openClone(it: MediaFeedItem) {
    if (it.kind !== "image" && it.kind !== "video" && it.kind !== "audio") return;
    cloneTarget = it;
  }
  /**
   * 右下角那颗「放大」点开的两档菜单。为什么不直接开跑：两档差在快慢、
   * 以及会不会改动画面内容（细节那一档真的会重画手部和小字），这是笔要用户自己认的账，
   * 替他挑一个等于替他担这个后果。所以只把两句话摆出来，点哪个算哪个。
   */
  let upscaleMenuOpen = $state(false);
  let upscaleMenuRight = $state(0);
  let upscaleMenuY = $state(0);
  let upscaleMenuItems = $state<ContextMenuItem[]>([]);

  /** 右键菜单里的放大：一族一级，两档挂在它下面。混选时图片、视频各出一级。 */
  function upscaleMenu(items: MediaFeedItem[]): ContextMenuItem[] {
    return upscaleGroups(items).map((group) => ({
      label: group.label,
      children: group.children.map((action) => ({
        label: action.label,
        hint: action.hint,
        // 花括号包一下：enqueue 回的是排进去的那几条（给测试和调用方看的），菜单项要的是 void
        onClick: () => {
          enqueueUpscale(group.targets, action.mode);
        },
      })),
    }));
  }

  /**
   * 卡片角标点开的两档：直接摊开，不再套一层父项。这一颗只管当前这一张卡，
   * 一共就两档，还先悬停开一级菜单，等于把同一个动作做两遍。
   * 行名用短名（无损放大 / 细节放大）：这张卡就是它的上下文，再冠一次族别只是把菜单撑宽。
   */
  function upscaleFlatMenu(it: MediaFeedItem): ContextMenuItem[] {
    return upscaleActions(it.kind).map((action) => ({
      label: action.label,
      hint: action.hint,
      onClick: () => {
        enqueueUpscale([it], action.mode);
      },
    }));
  }

  function openUpscaleMenu(e: MouseEvent | KeyboardEvent, it: MediaFeedItem) {
    const btn = e.currentTarget as HTMLElement;
    const box = btn.getBoundingClientRect();
    // 右沿对齐这张卡的右边（卡片没有左右内边距，所以也就是缩略图的右边）：
    // 从角标的左边起画的话，菜单再窄也会往右捅出卡外，看着像贴错了东西。
    const card = btn.closest(".media-card") as HTMLElement | null;
    upscaleMenuItems = upscaleFlatMenu(it);
    upscaleMenuRight = (card ?? btn).getBoundingClientRect().right;
    upscaleMenuY = box.bottom + 4;
    upscaleMenuOpen = true;
  }

  function openCloneFromDetail(event: Event) {
    const id = (event as CustomEvent<{ id?: number }>).detail?.id;
    if (typeof id !== "number") return;
    const item = $mediaItems.find((item) => item.id === id);
    if (!item) {
      notify("当前素材不在图库列表中，无法再次创作");
      return;
    }
    openClone(item);
  }
  onMount(() => {
    window.addEventListener("open-clone", openCloneFromDetail);
    return () => window.removeEventListener("open-clone", openCloneFromDetail);
  });
  /**
   * 点弹窗里的产出：出的是图就进「原图 vs 产出图」对比，出的是片子就进播放器。
   * 对比那条路说的是 Lightbox 已经认的规则——正好两张被选中就进对比态——
   * 所以先把原图单选上、再 ctrl 补上产出图，然后把 Lightbox 打开。
   * 两张有一张不在当前列表里（筛选、翻页都可能）就别硬凑，退回只选中产出；
   * 视频更不硬凑：一段片子和一张原图并排不叫对比。
   */
  async function openCloneResult(id: number, kind = "image") {
    const source = cloneTarget;
    cloneTarget = null;
    try {
      await refreshFeed({ keepScroll: true });
    } catch {
      /* 刷新失败也要先把选区挪过去，别让点击没反应 */
    }
    const items = $mediaItems;
    const produced = items.find((it) => it.id === id);
    if (kind === "audio" || produced?.kind === "audio") {
      if (!produced) {
        notify("这段配音还没出现在当前列表里，稍等一下或去图库里找。");
        return;
      }
      applySelection(items, id, "none");
      playAudio(produced);
      return;
    }
    if (kind === "video" || produced?.kind === "video") {
      if (!produced) {
        notify("这次出的片子还没出现在当前列表里，稍等一下或去图库里找。");
        return;
      }
      applySelection(items, id, "none");
      await openVideo(produced);
      return;
    }
    const pair = comparePair(source?.id, id, items.map((it) => it.id));
    if (pair && produced) {
      applySelection(items, pair[0], "none");
      applySelection(items, pair[1], "ctrl");
      lightboxIndex = items.indexOf(produced);
      lightboxOpen = true;
      return;
    }
    applySelection(items, id, "none");
    if (source && source.id !== id) notify("原图和产出图没能同时出现在当前列表里，已选中产出图");
  }

  async function openInComfyui(it: MediaFeedItem) {
    try {
      notify("正在打开工作流…");
      // 图片与视频共用一条路径：桌面版应用内直接加载，浏览器版复用标签 + 落临时文件
      notify(await openWorkflowForMedia(it.id, it.filename, $comfyuiStatus.url));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 403 / 400 / 404 都从 detail 拿
      const detail = msg.match(/→ \d+: (.+)$/)?.[1] || msg;
      notify(`在 ComfyUI 中打开失败：${detail}`);
    }
  }

  // ---------- 「所有素材」里的文本卡 ----------
  //
  // 文本卡与图片卡同构：单击 = 选中并在右侧出详情，双击 / 回车 = 在中间栏就地打开。
  // 选中状态必须走 selectedText，不能借 selectedId —— texts.id 与 images.id 会撞车。
  // 文本不参与多选与批量移动 / 移入回收站，选区始终只覆盖媒体子序列。
  // 文本卡的高度不写在这儿：它和媒体页脚共用同一套档位，见 lib/media-format.ts 的
  // textCardHeightFor / textCardLinesFor。2026-11-13 评审第二刀（T1 + T6）撤掉了原来的
  // 21/9 定比例 —— 那条比例在窄列里把卡压扁（12 列时整卡 36px 高，内容被 overflow 切光），
  // 在宽列里又多出一截空白，摘录连省略号都露不出来。

  /** 文本口径 = 侧栏选「全部文本」或类型筛选只勾了文本。 */
  const isTextScope = $derived($scope === "text" || $kindFilter === "text");
  /** 空场要分三种说：搜不到 / 这个文件夹本来就空 / 文本还没有关联。 */
  const emptyTitle = $derived(
    isTextScope ? "还没有文本" : searchWord ? `没有匹配「${searchWord}」的素材` : "空文件夹",
  );
  let hoveredText = $state<number | null>(null);
  let textMenuOpen = $state(false);
  let textMenuX = $state(0);
  let textMenuY = $state(0);
  let textMenuTarget = $state<TextFeedItem | null>(null);
  /** 网格右键菜单里的改名 / 移入回收站都要 version，只有详情接口给。 */
  let textDialog = $state<"" | "rename">("");
  let textDialogValue = $state("");
  let textDialogBusy = $state(false);
  let textDialogError = $state("");

  /**
   * 「排序」子菜单：媒体卡与文本卡两处菜单共用 FEED_SORT_OPTIONS，当前生效那档点亮。
   * 选了只改 store，重拉由 stores.ts 里 feedSort 的订阅负责（和图片/视频/音频/文本四种口径同一条路）。
   */
  const sortMenu = $derived<ContextMenuItem[]>(
    FEED_SORT_OPTIONS.map((option) => ({
      label: option.label,
      active: $feedSort === option.value,
      onClick: () => setFeedSort(option.value),
    })),
  );

  function openTextCardMenu(e: MouseEvent, it: TextFeedItem) {
    e.preventDefault();
    e.stopPropagation();
    textMenuTarget = it;
    textMenuX = e.clientX;
    textMenuY = e.clientY;
    textMenuOpen = true;
  }

  const textMenuItems = $derived.by<ContextMenuItem[]>(() => {
    const it = textMenuTarget;
    if (!it) return [];
    return [
      { label: "阅读", onClick: () => openTextReader(it) },
      { label: "就地编辑", onClick: () => openTextReader(it, undefined, true) },
      { label: "复制文本文件", onClick: () => void copyTextFile(it) },
      { label: "复制全文", onClick: () => void copyTextBody(it) },
      { label: "复制文件所在位置", onClick: () => void copyTextLocation(it.path) },
      { label: "文件位置", onClick: () => void revealTextFile(it) },
      { label: "重命名", onClick: () => startTextRename(it) },
      { label: "排序", children: sortMenu },
      { kind: "sep" },
      { label: "移入回收站", danger: true, onClick: () => void trashText(it) },
    ];
  });

  /** 复制的是文件本身（可在资源管理器里粘贴），和「复制全文」的正文不是一回事。 */
  async function copyTextFile(it: TextFeedItem) {
    try {
      await textsApi.copyFile(it.id);
      notify(`已复制文本文件到剪贴板（${it.filename}）`);
    } catch (e) { notify(`复制文本文件失败：${e instanceof Error ? e.message : String(e)}`); }
  }
  async function copyTextBody(it: TextFeedItem) {
    try {
      const detail = await textsApi.detail(it.id);
      const ok = await copyText(detail.body).catch(() => false);
      notify(ok ? `已复制全文（${detail.body.length} 字）` : "复制失败，请打开后手动选择");
    } catch (e) { notify(e instanceof Error ? e.message : String(e)); }
  }
  async function revealTextFile(it: TextFeedItem) {
    try { await revealInShell(it.path, true, () => textsApi.reveal(it.id)); }
    catch (e) { await copyText(it.path); notify(`${e instanceof Error ? e.message : String(e)}（已复制文件路径）`); }
  }
  async function copyTextLocation(path: string) {
    const ok = await copyText(path);
    notify(ok ? "已复制文件所在位置" : "复制文件位置失败");
  }
  function startTextRename(it: TextFeedItem) {
    textMenuTarget = it;
    textDialogValue = it.filename;
    textDialog = "rename";
    textDialogError = "";
  }
  async function runTextDialog() {
    const it = textMenuTarget;
    if (!it || textDialog !== "rename") return;
    textDialogBusy = true; textDialogError = "";
    try {
      const detail = await textsApi.detail(it.id);
      const name = textDialogValue.trim();
      if (!name) throw new Error("文件名不能为空");
      if (name !== it.filename) await textsApi.move(it.id, detail.path.replace(/[\\/][^\\/]+$/, ""), name, detail.version);
      textDialog = "";
      await refreshFeed({ keepScroll: true });
    } catch (e) {
      textDialogError = e instanceof Error ? e.message : String(e);
    } finally {
      textDialogBusy = false;
    }
  }

  // 移入回收站一次点击就走，不再弹确认框（同 trashMedia：可逆动作不设卡）。
  // version 只有详情接口给，所以先取详情再动手；成败都只走 toast 回执。
  async function trashText(it: TextFeedItem) {
    try {
      const detail = await textsApi.detail(it.id);
      await textsApi.trash(it.id, detail.version);
      if ($selectedText?.id === it.id) selectedText.set(null);
      await Promise.all([refreshFolders(), refreshFeed({ keepScroll: true })]);
      notify(`已移入系统回收站：${it.filename}`, 4000);
    } catch (e) {
      notify(`移入回收站失败：${e instanceof Error ? e.message : String(e)}`, 4000);
    }
  }

  // ---------- 文本口径的工具栏：新建 / 关联 ----------
  let textCreateOpen = $state(false);
  async function createText(value: { directory: string; name: string; format: string }) {
    try {
      const name = value.name.replace(/\.(txt|md|markdown|srt|vtt)$/i, "") + "." + value.format;
      const created = await textsApi.create({
        directory: value.directory,
        name,
        body: "",
        folder_id: value.directory ? null : $folderId,
      });
      textCreateOpen = false;
      await Promise.all([refreshFolders(), refreshFeed({ keepScroll: true })]);
      openTextReader(textFeedItemOf(created), "", true);
    } catch (e) { notify(e instanceof Error ? e.message : String(e)); }
  }

  // ---------- 拖拽导入状态 ----------
  // 用 dragCounter 避免子元素冒泡触发的 dragenter/leave 闪烁：
  // 进入嵌套子元素时 +1，离开嵌套子元素时 -1，仅归零时才真正隐藏覆盖层。
  let dragCounter = $state(0);
  let dragFileCount = $state(0);  // dragenter 含 file 时统计
  let importing = $state(false);   // 正在上传：用于锁定拖拽区 + 替换 overlay 文案
  let importingProgress = $state({ done: 0, total: 0 });

  // 派生：是否处于"可视的拖拽中"（counter > 0 且 dragenter 至少包含 1 个文件）
  let dragHover = $derived(dragCounter > 0 && dragFileCount > 0 && !importing);

  // 派生：拖拽时的目标文件夹展示名
  let dropTargetLabel = $derived.by(() => {
    if ($folderId == null) return "选择的文件夹";
    return $activeFolderName;
  });

  // 从拖拽事件里挑出可接受的图片/视频 file 列表（与剪贴板粘贴共用同一份格式判断）
  function isAcceptedMedia(f: File): boolean {
    return isAcceptedMediaFile(f);
  }
  function pickImageFiles(dt: DataTransfer | null): File[] {
    if (!dt) return [];
    const out: File[] = [];
    if (dt.items && dt.items.length) {
      for (let i = 0; i < dt.items.length; i++) {
        const it = dt.items[i];
        if (it.kind !== "file") continue;
        const f = it.getAsFile();
        if (f && isAcceptedMedia(f)) out.push(f);
      }
    } else if (dt.files) {
      for (let i = 0; i < dt.files.length; i++) {
        const f = dt.files[i];
        if (isAcceptedMedia(f)) {
          out.push(f);
        }
      }
    }
    return out;
  }

  function onDragEnter(e: DragEvent) {
    if (!e.dataTransfer) return;
    const types = Array.from(e.dataTransfer.types || []);
    if (!types.includes("Files")) return;
    e.preventDefault();
    dragCounter++;
    const files = pickImageFiles(e.dataTransfer);
    if (files.length > 0) dragFileCount = files.length;
  }

  function onDragOver(e: DragEvent) {
    if (!e.dataTransfer) return;
    const types = Array.from(e.dataTransfer.types || []);
    if (!types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  function onDragLeave(e: DragEvent) {
    if (!e.dataTransfer) return;
    e.preventDefault();
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) dragFileCount = 0;
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault();
    dragCounter = 0;
    dragFileCount = 0;
    const files = pickImageFiles(e.dataTransfer);
    if (files.length === 0) {
      notify("未检测到支持的图片或视频格式");
      return;
    }
    await importFiles(files);
  }

  async function importFiles(files: File[]) {
    if (importing) return;
    importing = true;
    importingProgress = { done: 0, total: files.length };
    notify(`导入中… 0/${files.length}`);
    try {
      const destination = await dropDestination();
      if (!destination) return;
      const resp = await imagesApi.import(files, destination.id);
      const saved = resp.saved?.length ?? 0;
      const skipped = resp.skipped ?? [];
      const folderTag = `「${destination.name}」`;
      if (saved > 0 && skipped.length === 0) {
        // 兜底刷新：后端 import 已经入库并广播 image_indexed，
        // 但 WS 偶发丢事件时也能立刻让缩略图出现（不依赖 WS）。
        await Promise.all([refreshFeed(), refreshStats(), refreshFolders()]);
        notify(`已导入 ${mediaCount(resp.saved.map(item => item.filename))}到 ${folderTag}`);
      } else if (saved > 0 && skipped.length > 0) {
        await Promise.all([refreshFeed(), refreshStats(), refreshFolders()]);
        const reasons = new Map<string, number>();
        for (const s of skipped) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1);
        const reasonText = Array.from(reasons.entries())
          .map(([r, n]) => `${n} 张${reasonTextOf(r)}`)
          .join("，");
        notify(`已导入 ${saved} 张；跳过 ${reasonText}`);
      } else if (saved === 0 && skipped.length > 0) {
        notify(`全部 ${skipped.length} 张被跳过（${reasonTextOf(skipped[0].reason)}）`);
      } else {
        notify("导入完成");
      }
    } catch (err) {
      notify(`导入失败：${(err as Error).message}`);
    } finally {
      importing = false;
      importingProgress = { done: 0, total: 0 };
    }
  }

  onMount(() => subscribeFileDrop(
    () => scrollerEl,
    (count) => { dragCounter = count ? 1 : 0; dragFileCount = count; },
    async (dropped) => {
      // 文本文件不是「导入副本」，编辑要写回原文件，所以走关联弹层而不是导入流程。
      const textPaths = dropped.filter(isTextFilePath);
      const paths = dropped.filter((p) => !isTextFilePath(p));
      if (textPaths.length) associateTextPaths.set(textPaths);
      if (!paths.length) return;
      if (importing) return;
      importing = true;
      importingProgress = { done: 0, total: paths.length };
      try {
        const destination = await dropDestination();
        if (!destination) return;
        const targetId = destination.id;
        const label = destination.name;
        const savedNames: string[] = [];
        let done = 0;
        let failed = 0;
        // Each completed file appears immediately, without waiting for the batch.
        for (const path of paths) {
          const result = await imagesApi.copyFiles([path], targetId);
          done += result.saved.length;
          savedNames.push(...result.saved.map(item => item.filename));
          failed += result.skipped.length;
          importingProgress = { done: done + failed, total: paths.length };
          await refreshFeed();
        }
        await Promise.all([refreshStats(), refreshFolders()]);
        notify(`已复制 ${mediaCount(savedNames) || '0 个文件'}到「${label}」${failed ? `，${failed} 个文件未能复制，原文件已保留` : ''}`);
      } catch (error) { notify(`复制失败：${error instanceof Error ? error.message : error}`); }
      finally { importing = false; dragCounter = 0; dragFileCount = 0; }
    },
  ));

  // 鼠标停在缩略图区域时按 Ctrl+V：剪贴板里的图片/视频走和拖拽一样的导入流程。
  onMount(() => subscribeClipboardPaste(() => scrollerEl, async ({ files, hasFileEntry }) => {
    if (files.length > 0) { await importFiles(files); return; }
    if (hasFileEntry) notify("剪贴板里没有支持的图片或视频格式");
  }));

  async function checkMissing(id: number, image: HTMLImageElement) {
    image.style.visibility = 'hidden';
    try {
      const result = await imagesApi.presence(id);
      if (!result.exists) {
        removeImageFromFeed(id);
        await Promise.all([refreshStats(), refreshFolders()]);
      }
    } catch { /* Reconciliation retries after a temporary connection failure. */ }
  }

  function reasonTextOf(reason: string): string {
    switch (reason) {
      case "unsupported_format": return "格式不支持";
      case "too_large": return "超过大小上限";
      case "write_failed": return "写入失败";
      case "indexed_failed": return "索引失败";
      case "name_collision_exhausted": return "同名过多";
      default: return reason;
    }


  }

  let stopOriginalDrag: (() => void) | undefined;
  let draggedOriginal = false;
  onDestroy(() => stopOriginalDrag?.());

  function pointerOnImage(e: PointerEvent, item: MediaFeedItem) {
    if ((e.target as HTMLElement).closest('.comfyui-open-btn')) return;
    stopOriginalDrag?.();
    draggedOriginal = false;
    const images = $multiSelectedIds.has(item.id)
      ? $mediaItems.filter(image => $multiSelectedIds.has(image.id)) : [item];
    stopOriginalDrag = beginOriginalDrag(e, images.map(image => image.path),
      () => { draggedOriginal = true; },
      error => notify(`拖出失败：${error instanceof Error ? error.message : error}`));
  }

  function imageLoaded(item: MediaFeedItem, image: HTMLImageElement) {
    image.style.visibility = "visible";
    if (!loadedIds.has(item.id)) loadedIds = new Set([...loadedIds, item.id]);
    if (brokenIds.has(item.id)) brokenIds = new Set([...brokenIds].filter((id) => id !== item.id));
    if (previewFailedIds.has(item.id)) {
      previewFailedIds = new Set([...previewFailedIds].filter(id => id !== item.id));
    }
    if (waveFailedIds.has(item.id)) {
      waveFailedIds = new Set([...waveFailedIds].filter(id => id !== item.id));
    }
    if (isPsdFilename(item.filename)) return;
    const width = image.naturalWidth, height = image.naturalHeight;
    if (width > 0 && height > 0 && (!item.width || !item.height || Math.abs(item.width / item.height - width / height) > .01)) {
      feedItems.update((rows) => rows.map((row) =>
        !isTextItem(row) && row.id === item.id ? { ...row, width, height } : row,
      ));
    }
  }

/**
   * 缩略图读图失败。三种口径不能混：
   * 视频海报取不到 → 只留图区底色，绝不能走 checkMissing；
   * 音频波形 404 → 只是还没生成，走 waveFailedIds 降级成音符；
   * 图片读不出 → 标 broken（收掉扫光）并做丢失核对。
   */
  function onThumbError(it: MediaFeedItem, image: HTMLImageElement) {
    if (it.kind === "video") return;
    if (it.kind === "audio") {
      waveFailedIds = new Set([...waveFailedIds, it.id]);
      image.style.visibility = "hidden";
      return;
    }
    brokenIds = new Set([...brokenIds, it.id]);
    if (isPsdFilename(it.filename)) previewFailedIds = new Set([...previewFailedIds, it.id]);
    void checkMissing(it.id, image);
  }

  /** 页脚第二行：所属文件夹徽标 + 尺寸/时长 + 时间。尺寸在窄卡上不露面，梯子见 footerMetaBits。 */
  function metaFor(it: MediaFeedItem): { folder: string | null; bits: string[] } {
    return footerMetaBits({
      kind: it.kind,
      width: it.width,
      height: it.height,
      durationSeconds: it.duration_seconds,
      path: it.path,
      mtime: it.mtime,
      columnWidth,
    });
  }

  /** 图区占位：图到了、或已确定出图失败，就不再铺扫光。 */
  function showSkeleton(it: MediaFeedItem): boolean {
    return !loadedIds.has(it.id)
      && !brokenIds.has(it.id)
      && !waveFailedIds.has(it.id)
      && !previewFailedIds.has(it.id);
  }


  /** 缩略图区的高宽比（只服务媒体卡：文本卡整卡高度走 textCardHeightFor，不走比例）。 */
  function aspectFor(it: MediaFeedItem): string {
    return thumbnailAspectRatio(it.filename, it.kind, it.width, it.height);
  }

  /** 贪心分列用的缩略图高宽比（音频波形固定 21:9 由 media-format 给）。
   *  文本卡不在这儿 —— 它整卡高度走 textCardHeightFor，不是「比例 × 列宽」。 */
  function ratioFor(it: MediaFeedItem): number {
    return thumbnailHeightToWidthRatio(it.filename, it.kind, it.width, it.height);
  }


  // 当前鼠标滑过的缩略图 id：只在「一张都没选中」时给空格键当落点。
  // 有选中就让位给选中的那一张（口径见 handleKey 里 previewId 那段）。
  let hoveredId = $state<number | null>(null);
  let previewFailedIds = $state<Set<number>>(new Set());
  // 音频缩略图 = 懒生成的波形图。它 404 只说明「还没生成 / ffmpeg 不可用」，
  // 不能走 checkMissing —— 那会把一条正常入库的音频当成丢失文件删掉索引。
  let waveFailedIds = $state<Set<number>>(new Set());

  // 淡入用：图片解码完成的 id。图片默认 opacity 0，加载完成才浮出来，
  // 替掉以前 onload 里直接 visibility 切换造成的硬 pop-in。
  let loadedIds = $state<Set<number>>(new Set());
  // 出过错的卡片不再铺扫光，不然失败文案会压在一直闪的占位上。
  let brokenIds = $state<Set<number>>(new Set());

  // 反向同步：applySelection 写 store.selectedId 但不会反向写到这里的 prop，
  // 导致 handleKey（空格开 Lightbox）读到旧 prop。
  // 这里把 store 反向写到 prop，比较相等时跳过，避免 prop→store→prop 回环。
  $effect(() => {
    const v = $selectedIdStore;
    if (selectedId !== v) selectedId = v;
  });

  function openLightbox(it: ImageSummary, idx: number) {
    // 双击只对 primary 生效，不动多选集合
    selectedId = it.id;
    lightboxIndex = idx;
    lightboxOpen = true;
  }

  // 缩略图点击：根据修饰键走单选 / Ctrl 多选切换 / Shift 区间
  function onThumbClick(e: MouseEvent, it: MediaFeedItem) {
    const modifier = e.shiftKey ? "shift" : e.ctrlKey || e.metaKey ? "ctrl" : "none";
    if (modifier === "none" && selectedCount === 2 && $multiSelectedIds.has(it.id)) { selectedId = it.id; return; }
    // 选区只覆盖媒体子序列：混排流里的文本卡有自己的点击语义（见 openTextItem）。
    applySelection($mediaItems, it.id, modifier);
    if (it.kind === "audio") toggleAudio(it);
  }

  // 音频卡自己就是播放控件：点一下播、再点停。播放实例是全应用唯一的 AudioEngine（隐藏），
  // 卡片只负责把 audioProgress 画成顶部进度线。内核解不了的容器不假装能播，直接交系统播放器。
  function toggleAudio(it: MediaFeedItem) {
    if ($playingAudio?.id === it.id) { stopAudio(); return; }
    if (it.playable === false) { void openAudioExternally(it); return; }
    playAudio(it);
  }

  async function openAudioExternally(it: MediaFeedItem) {
    try {
      await audioApi.open(it.id);
      pushToast("这个容器无法内嵌播放，已用系统播放器打开");
    } catch (e) {
      pushToast(`打开失败：${e instanceof Error ? e.message : e}`, { kind: "error" });
    }
  }

  /** 顶部进度线的宽度：时长缺失或被夹到 0-100，不让进度条溢出卡片。 */
  function audioPercent(it: MediaFeedItem): number {
    const total = it.duration_seconds || 0;
    if (total <= 0) return 0;
    return Math.max(0, Math.min(100, ($audioProgress / total) * 100));
  }

  // ---------- 右键菜单：action handlers ----------

  function openContextMenu(e: MouseEvent, it: MediaFeedItem) {
    e.preventDefault();
    e.stopPropagation();
    // 右键的图不在当前多选集合里 → 先单选这张（与文件管理器行为一致），菜单对单图生效。
    // 右键的图已在多选集合里 → 不改选区，菜单对整个集合生效（多选才有意义）。
    if (!$multiSelectedIds.has(it.id)) {
      applySelection($mediaItems, it.id, "none");
      menuTargetIds = [it.id];
    } else {
      // 复制当前多选集合快照，避免后续状态变化污染菜单项
      menuTargetIds = [...$multiSelectedIds];
    }
    menuX = e.clientX;
    menuY = e.clientY;
    menuTick++;
    menuOpen = true;
  }

  // 派生：根据 menuTick + menuTargetIds + 当前 feed 派生菜单项。
  // 单图：复制图片 / 重命名 / 打开位置 / 移入回收站。
  // 多图：复制 N 个图片地址（Clipboard 一次只能写一张图，多张降级为 URL 文本）/ 移入回收站。
  let menuItems = $derived.by<ContextMenuItem[]>(() => {
    void menuTick;
    const ids = menuTargetIds;
    if (ids.length === 0) return [];
    const items = $mediaItems.filter((x) => ids.includes(x.id));
    if (items.length === 0) return [];
    if (items.length === 1) {
      const t = items[0];
      const isVideo = t.kind === "video";
      const isAudio = t.kind === "audio";
      const noun = isAudio ? "音频" : isVideo ? "视频" : "图片";
      return [
        // 音频没有「位图复制」这条路，复制的必须是文件本身，否则粘进文件夹是空的。
        ...(isAudio
          ? [
              { label: "复制音频", onClick: () => copyMediaFileToClipboard(t, "音频") },
              { label: $playingAudio?.id === t.id ? "暂停" : "播放", onClick: () => toggleAudio(t) },
            ]
          : [{ label: isVideo ? "复制视频" : "复制图片", onClick: () => isVideo ? copyVideoToClipboard(t) : copyImageToClipboard(t) }]),
        ...(isPsdFilename(t.filename) ? [{ label: "在 Photoshop 中打开", onClick: () => openInPhotoshop(t) }] : []),
        // 图片与视频共用这颗菜单项：弹窗会按卡片这一族挑默认的当前工作流
        ...(t.kind === "image" || t.kind === "video" || t.kind === "audio"
          ? [{ label: "再次创作", onClick: () => openClone(t) }]
          : []),
        // 一键放大：音频族拿不到动作，连父级那一级都不会摆出来（不是灰着让人点了才知道不行）
        ...upscaleMenu([t]),
        { label: "重命名", onClick: () => renameImage(t) },
        { label: "复制文件所在位置", onClick: () => copyMediaLocation(t.path) },
        { label: `${noun}所在位置`, onClick: () => revealImage(t) },
        { label: "移动到…", children: moveMenu(items) },
        { label: "排序", children: sortMenu },
        { kind: "sep" },
        { label: "移入回收站", danger: true, onClick: () => void trashMedia(items) },
      ];
    }
    const noun = items[0].kind === "video" ? "视频" : items[0].kind === "audio" ? "音频" : "图片";
    return [
      { label: `复制 ${items.length} 个${noun}地址`, onClick: () => copyImageUrls(items) },
      { label: "复制文件所在位置", onClick: () => copyMediaLocation(items.map((it) => it.path).join("\n")) },
      // 图片 + 视频混选时这里会出两级：图片放大管图片那几张，视频放大管视频那几条
      ...upscaleMenu(items),
      { label: "移动到…", children: moveMenu(items) },
      { label: "排序", children: sortMenu },
      { kind: "sep" },
      { label: `移入回收站 ${items.length} 个${noun}`, danger: true, onClick: () => void trashMedia(items) },
    ];
  });

  async function copyImageToClipboard(it: MediaFeedItem) {
    try { await copyOriginalImage(it.id); notify(isPsdFilename(it.filename) ? "已复制 PSD 合成画面" : "已复制原图到剪贴板"); }
    catch (e) { notify(`复制原图失败：${(e as Error).message}`); }
  }

  async function openInPhotoshop(it: MediaFeedItem) {
    try {
      await imagesApi.openPhotoshop(it.id);
      notify("已在 Photoshop 中打开 PSD");
    } catch (e) {
      const error = e as Error & { detail?: string };
      notify(error.detail ?? `在 Photoshop 中打开失败：${error.message}`);
    }
  }

  /** 音频的右键复制：后端写 CF_HDROP，粘出去就是那个文件。 */
  async function copyMediaFileToClipboard(it: MediaFeedItem, noun = "素材") {
    try {
      await imagesApi.copyFile(it.id);
      notify(`已复制${noun}文件到剪贴板（${it.filename}）`);
    } catch (e) { notify(`复制${noun}文件失败：${(e as Error).message}`); }
  }

  async function copyVideoToClipboard(it: MediaFeedItem) {
    try { await videosApi.copy(it.id); notify("已复制视频到剪贴板"); }
    catch (e) { notify(`复制视频失败：${e instanceof Error ? e.message : e}`); }
  }

  let renamingId = $state<number | null>(null);
  let renameValue = $state("");
  let renameSaving = $state(false);
  let renameInput: HTMLInputElement | undefined = $state();
  async function renameImage(it: MediaFeedItem) {
    if (renameSaving) return;
    renamingId = it.id;
    renameValue = it.filename.replace(/\.[^.]+$/, "");
    await tick();
    renameInput?.focus(); renameInput?.select();
  }
  async function saveRename(it: MediaFeedItem) {
    if (renamingId !== it.id || renameSaving) return;
    const value = renameValue.trim();
    if (!value) { notify("文件名不能为空"); renameInput?.focus(); return; }
    if (value === it.filename.replace(/\.[^.]+$/, "")) { renamingId = null; return; }
    renameSaving = true;
    try {
      const updated = await imagesApi.rename(it.id, value);
      feedItems.update((rows) => rows.map((row): ItemSummary =>
        isTextItem(row) || row.id !== it.id ? row : { ...row, ...updated, item_type: row.item_type },
      ));
      renamingId = null;
      notify("已重命名");
    } catch (e) {
      notify(`重命名失败: ${(e as Error).message}`);
      await tick(); renameInput?.focus();
    } finally { renameSaving = false; }
  }


  async function revealImage(it: MediaFeedItem) {
    try {
      const via = await revealInShell(it.path, true, () => imagesApi.reveal(it.id));
      const what = it.kind === "video" ? "视频" : it.kind === "audio" ? "音频" : "图片";
      notify(via === "desktop" ? `已打开${what}所在位置` : `已请求打开${what}所在位置`);
    } catch (e) {
      notify(`打开位置失败: ${(e as Error).message}`);
    }
  }


  // 真正执行移入回收站：单图也走这条，传 length=1 的数组即可。
  // 一次点击直接执行，不弹确认框（苏醒 2026-11-18：可逆动作不设卡，原文件在系统回收站里能找回）。
  // 失败的项不会从多选集合里剔除，保留以便用户重试。
  let deleting = false;
  async function trashMedia(items: MediaFeedItem[]) {
    if (items.length === 0 || deleting) return;
    deleting = true;
    const succeeded: MediaFeedItem[] = [];
    const failed: number[] = [];
    for (const it of items) {
      try {
        await imagesApi.remove(it.id, true);
        succeeded.push(it);
        removeImageFromFeed(it.id);
      } catch (e) {
        failed.push(it.id);
        console.error("trash failed", it.id, e);
      }
    }
    // 同步从多选集合里剔除真正移入回收站成功的（失败的保留以便重试）
    removeIdsFromSelection(succeeded.map((it) => it.id));
    const okCount = succeeded.length;
    const failCount = failed.length;
    // 确认框撤了，这一句就是唯一的回执：说清动的是哪一张 / 几张，多留一会儿。
    const done = okCount === 1 ? `已移入系统回收站：${succeeded[0].filename}` : `已移入系统回收站 ${okCount} 项`;
    if (okCount === 0) notify(`移入回收站失败（${failCount} 项）`, 4000);
    else if (failCount > 0) notify(`${done}，${failCount} 项失败`, 4000);
    else notify(done, 4000);
    // 乐观更新本地 feedItems：直接从数组里过滤掉已删 id。
    // 不调 refreshFeed() —— 整个数组替换会让 masonry 贪心分组重算，滚动条跳回顶部。
    // feedItems 用 (it.id) keyed each，Svelte 会复用 DOM，scroll 位置自然保持。
    await Promise.allSettled([refreshStats(), refreshFolders()]);
    deleting = false;
  }

  // 批量复制图片地址（多张时降级为 URL 文本）。
  // 浏览器 Clipboard 一次只能写一张 ClipboardItem（图片），多张只能合并成 text。
  async function copyImageUrls(items: MediaFeedItem[]) {
    const urls = items.map((it) => backendUrl(it.original_url ?? `/api/images/${it.id}/file`));
    const text = urls.join("\n");
    const ok = await copyText(text);
    notify(ok ? `已复制 ${items.length} 个图片地址` : "复制失败");
  }

  async function copyMediaLocation(path: string) {
    const ok = await copyText(path);
    notify(ok ? "已复制文件所在位置" : "复制文件位置失败");
  }

  function moveMenu(items: MediaFeedItem[]): ContextMenuItem[] {
    const choose = (folder: { id: number; name: string } | null) => {
      movePickerIds = items.map(it => it.id);
      movePickerCount = items.length;
      return moveToFolder(folder);
    };
    const walk = (nodes: FolderNode[]): ContextMenuItem[] => nodes.filter(node => !node.is_system).map(node => ({
      label: node.name,
      onClick: () => choose(node),
      children: node.children?.some(child => !child.is_system) ? walk(node.children) : undefined,
    }));
    return [...walk($folders), { kind: "sep" }, { label: "从文件夹移出", onClick: () => choose(null) }];
  }

  // 实际执行批量移动：真实搬文件；folder=null 时只搬应用自己目录里的文件，
  // 外部监听目录里的文件保持原位（后端决定，这里只负责把结果说清楚）
  async function moveToFolder(folder: { id: number; name: string } | null) {
    if (movePickerIds.length === 0) return;
    const ids = movePickerIds;
    try {
      const r = await imagesApi.bulkAssignFolder(ids, folder ? folder.id : null);
      // 后端会真的搬文件：moved=已换目录，kept=只改归类（外部目录的文件不动）
      notify(moveSummary(moveStats(r), folder ? folder.name : null));
      // 刷新 folders（image_count 变化）+ feed（folder_ids 变化）
      await Promise.all([refreshFolders(), refreshFeed()]);
      // 详情面板正好开着被搬走的那一张 → 重拉，「所属文件夹」跟着换成新目录
      await refreshSelectedDetail((r.moved ?? []).map((m) => m.id));
    } catch (e) {
      notify(`移动失败: ${(e as Error).message}`);
    }
  }

  // 全局键盘：Esc 清空选区（仅在 feed 聚焦时；input 焦点时让原生处理）
  function isTypingTarget(t: EventTarget | null): boolean {
    if (!t || !(t instanceof HTMLElement)) return false;
    const tag = t.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (t.isContentEditable) return true;
    return false;
  }

  // ---------- 方向键在网格里移动选中（2026-11-15 苏醒） ----------
  //
  // 位置只从 DOM 量：masonry 的真实排布是贪心分列 + 卡片自然高度，
  // 拿 $feedItems 的下标当左右邻居，屏幕上会斜着跳（判据本身见 lib/grid-nav.ts）。
  const NAV_KEYS: Record<string, GridDirection> = {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    ArrowDown: "down",
  };

  /** 每张卡在自己滚动容器坐标系里的方块。滚动不影响：两边都读同一时刻的视口矩形。 */
  function navBoxes(): GridBox[] {
    if (!scrollerEl) return [];
    const host = scrollerEl.getBoundingClientRect();
    const boxes: GridBox[] = [];
    for (const el of Array.from(scrollerEl.querySelectorAll<HTMLElement>("[data-nav-id]"))) {
      const r = el.getBoundingClientRect();
      boxes.push({
        id: el.dataset.navId as string,
        left: r.left - host.left,
        top: r.top - host.top,
        width: r.width,
        height: r.height,
      });
    }
    return boxes;
  }

  /** 光标当前落在哪张卡：文本卡优先，它和媒体选区不共存。 */
  function currentNavUid(): string | null {
    if ($selectedText) return `text:${$selectedText.id}`;
    return selectedId === null || selectedId === undefined ? null : `media:${selectedId}`;
  }

  function focusNavCard(uid: string) {
    const el = scrollerEl?.querySelector<HTMLElement>(`[data-nav-id="${uid}"]`);
    if (!el) return;
    // preventScroll + 自己 scrollIntoView(nearest)：默认那一下会把卡片拽到视口正中，跳得太狠
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  /** 把「当前条目」落到某张卡上：媒体走选区，文本走文本详情，两者不共存。 */
  function selectNavUid(uid: string, extend: boolean): boolean {
    const item = $feedItems.find((x) => itemUid(x) === uid);
    if (!item) return false;
    if (isTextItem(item)) {
      // 文本没有多选集合：Shift 在这儿只换当前条目，不扩选区
      selectTextItem(item);
    } else {
      // Shift + 方向键 = 沿移动轨迹扩选区，与 Shift + 点击同一套语义（复用同一个 anchor）
      applySelection($mediaItems, item.id, extend ? "shift" : "none");
    }
    focusNavCard(uid);
    return true;
  }

  function moveSelection(e: KeyboardEvent, dir: GridDirection) {
    const boxes = navBoxes();
    if (!boxes.length) return;
    const from = currentNavUid();
    // 一张都没选中（或选中的那张已经不在这一屏）：第一下先落到最上、再最靠左的那张，
    // 与资源管理器一致——先给人一个落点，第二下才开始走。
    if (!from || !boxes.some((b) => b.id === from)) {
      const start = firstBox(boxes);
      if (!start) return;
      e.preventDefault();
      selectNavUid(start, false);
      return;
    }
    const target = nearestInDirection(boxes, from, dir);
    if (!target) return;
    e.preventDefault();
    selectNavUid(target, e.shiftKey);
  }

  function handleKey(e: KeyboardEvent) {
    if (shortcutBlocked(e)) return;
    // 内嵌层（图片预览 / 文本阅读 / 视频播放）开着时，按键归它自己，网格不抢 Delete / Esc / 空格。
    // 「再次创作」走同一条：它现在只盖中间这一列、没给网格加 inert，
    // 焦点又锁在弹窗里——不挡的话在弹窗里按 Delete 会删掉背后选中的那张。
    if (overlayOpen || $cloneOpen) return;
    if (isTypingTarget(e.target) || lightboxOpen) return;
    if (matchesAction(e, "feedToTop")) {
      // 与右下角那颗悬浮钮同一个入口，回跳与作废的判断都在 lib/feed-to-top.ts 里。
      // 设置页、输入框、输入法由上面那三道守卫挡掉，这里不再另立一套判据。
      // 多出来这一道是这条新键自己要的：下面这几层浮层是 Feed 自己渲染的，不在上面
      // overlayOpen 那道里（那道只管 Lightbox / 视频 / 阅读层 / 设置 / 再次创作）。
      // 右键菜单开着时 ↑ 归菜单项移焦点，这时候让背后这一列滚到顶，菜单就钉在一张
      // 已经不在原处的卡上；几个弹窗里同理，人是对着弹窗打字的。
      // 只给这一条新动作加闸——Delete / 空格沿用旧口径，要不要一起收是另一件事，不混进本轮。
      if (menuOpen || textMenuOpen || upscaleMenuOpen || destinationOpen || textCreateOpen || textDialog !== "" || $associateTextPaths !== null) return;
      e.preventDefault();
      toggleTopJump();
      return;
    }
    if (e.key === "Delete" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      const ids = $multiSelectedIds.size ? $multiSelectedIds : new Set(selectedId === null ? [] : [selectedId]);
      void trashMedia($mediaItems.filter((item) => ids.has(item.id)));
      return;
    }
    if (e.key === "Escape") {
      if (selectedCount > 0 || $selectedText) {
        e.preventDefault();
        clearSelection();
      }
      return;
    }
    const navDir = NAV_KEYS[e.key];
    if (navDir && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
      moveSelection(e, navDir);
      return;
    }
    if (matchesAction(e, "preview")) {
      // Lightbox 已开时让位给 Lightbox 自己的 handler（按空格翻下一张）。
      // 否则两个 svelte:window handler 都触发：Feed 先把 lightboxOpen 改成 true，
      // Lightbox 的 handler 看到 open=true 紧接着调 next()，结果展示的是选中图的下一张。
      if (lightboxOpen) return;
      // 悬停 / 选中的是文本卡时，空格打开阅读层：与图片同一手势，不需要另一套键。
      // 先后顺序与下面媒体那一条一致：选中在前、悬停只兜底。
      const hoveredTextItem = hoveredText === null ? null : $feedItems.filter(isTextItem).find((x) => x.id === hoveredText) ?? null;
      const textPreview = $selectedText ?? hoveredTextItem;
      if (textPreview) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openTextReader(textPreview);
        return;
      }
      // 空格放大：开哪一张的判据在 lib/grid-nav.ts 的 previewTargetId（选中优先、悬停兜底，
      // 正好两张走对比），这里只负责取三样现成的状态喂给它。
      // 两边都没有 → 不响应（避免误触发）。
      const previewId = previewTargetId([...$multiSelectedIds], selectedId, hoveredId);
      if (previewId !== null) {
        e.preventDefault();
        // 阻止 Lightbox 的 window keydown 也响应本次空格。
        e.stopImmediatePropagation();
        const media = $mediaItems;
        const idx = media.findIndex((it) => it.id === previewId);
        if (idx >= 0) {
          const preview = media[idx];
          if (preview.kind === "video") { openVideo(preview); return; }
          if (preview.kind === "audio") { playAudio(preview); return; }
          lightboxIndex = idx;
          lightboxOpen = true;
        }
      }
    }
  }

  // 空白区域点击 → 清空选区（不冒泡到 thumb）
  function onScrollerClick(e: MouseEvent) {
    if (e.target === e.currentTarget && selectedCount > 0) {
      clearSelection();
    }
  }

  // ---------- 真 masonry：JS 贪心分列 ----------
  //
  // 列数 = $targetColumns（4-12），列宽 = 容器宽 / 列数 - gap；贪心按 height 投放。
  // 既保留 mtime 顺序（不 shuffle），又让每列内自然横竖混合。
  // 因为列宽是 px 固定，拖动缩放滑块时缩略图会真的变大变小。
  // 卡片间距的唯一事实源在 lib/media-format.ts；app.css 的 --thumb-gap 由测试钉住同值。
  const COL_GAP = THUMB_GAP;
  // 首帧还没量到容器宽度时用的列宽（只影响第一次排到哪一列）
  const FALLBACK_COLUMN_WIDTH = 220;

  // 容器宽度，由 bind:clientWidth 写入
  let containerWidth = $state(0);
  // scroller DOM 引用 + lightbox 关闭时用于恢复 scrollTop
  let scrollerEl: HTMLDivElement | null = $state(null);
  let prevLightboxOpen = false;
  let savedScrollTop = 0;

  // 实时事件（新图入库）会整段重拉 feed。不接这个桥，正在翻的列表会跳回顶部。
  onMount(() => {
    setFeedScrollBridge({
      capture: () => scrollerEl?.scrollTop ?? 0,
      restore: (value) => { if (scrollerEl) scrollerEl.scrollTop = value; },
    });
    return () => setFeedScrollBridge(null);
  });

  // 距底不足一屏的三分之一就接着要下一页（所有 scope 同一套，FEED_PAGE 一页）
  function onScrollerScroll(e: Event) {
    const el = e.currentTarget as HTMLElement;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 320) void loadMoreFeed();
    topJumpState = topJump.onScroll(el.scrollTop);
  }

  // ---------- 右下角「回到顶部 / 回到刚才的位置」 ----------
  //
  // 判断（什么时候露、什么时候作废、怎么分清是按钮在滚还是人在滚）全在 lib/feed-to-top.ts。
  // 这里只剩三件事：给它读写 scrollTop、把状态挂到那颗钮上、在列表被重置的几条路上清掉回跳标记。
  const prefersReducedMotion = () =>
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const topJump = createTopJump({
    readTop: () => scrollerEl?.scrollTop ?? 0,
    // smooth 只从这一处传进去。不给 .feed-body 写 CSS scroll-behavior：那一条是容器的属性，
    // 一写上，Lightbox 关闭时恢复 scrollTop、方向键换卡时的 scrollIntoView({block:"nearest"})
    // 会一起变成动画——本来就要「立刻落到位」的两条路被一颗按钮改了脾气。
    writeTop: (top, behavior) => scrollerEl?.scrollTo({ top, behavior }),
    viewport: () => scrollerEl?.clientHeight ?? 0,
    reducedMotion: prefersReducedMotion,
  });
  let topJumpState = $state<JumpState>({ show: false, action: "toTop" });
  /** 提示语 = 动作 + 当前绑的键。键从配置读，改键之后提示跟着改，不写死 Ctrl+↑。 */
  let topJumpTitle = $derived.by(() => {
    const label = topJumpState.action === "toMark" ? "回到刚才的位置" : "回到顶部";
    const key = $shortcutSettings.feedToTop ? shortcutLabel($shortcutSettings.feedToTop) : "";
    return key ? `${label}（${key}）` : label;
  });
  function toggleTopJump() {
    topJump.toggle();
    topJumpState = topJump.state();
  }
  // 换口径 / 换类型 / 换文件夹 / 换搜索词 / 换排序：这几条路本来就把列表拉回顶部，
  // 留着回跳标记等于留一颗把人弹回上一份列表半腰的空按钮。实时刷新走 keepScroll、
  // 列表不重置，不在这几条里，标记照旧留着。
  $effect(() => {
    void $scope; void $kindFilter; void $folderId; void $query; void $feedSort;
    topJump.reset();
    topJumpState = topJump.state();
  });


  // 载入中且一格都没有时铺骨架（启动期无条件铺：这时候 feedLoading 可能还没来得及翻）。
  // 注意不能只看 feedLoading —— dev 的 ?splash=preview 会把 init 推迟，那段时间
  // feedLoading 是 false、items 是空，不判 appBooting 就会闪一下「空文件夹」。
  let gridSkeleton = $derived($appBooting || ($feedLoading && $feedItems.length === 0));

  // 骨架换成真卡的那一次要材质化（淡入 + 1% 回缩），否则遮罩淡出后看到的是硬切。
  // 只在「刚刚还是骨架」这一帧挂类，翻页追加和切目录都不该重复演。
  let materializing = $state(false);
  let wasSkeleton = false;
  $effect(() => {
    if (gridSkeleton) {
      wasSkeleton = true;
      return;
    }
    if (!wasSkeleton) return;
    wasSkeleton = false;
    materializing = true;
    const timer = setTimeout(() => { materializing = false; }, 420);
    return () => clearTimeout(timer);
  });

  // 列数随容器宽度 + 缩放基线变
  // 列数直接来自 slider（4-12）；不靠容器宽度推算，避免临界点跳动
  let columnCount = $derived(Math.max(1, $targetColumns));

  // 列宽 = 容器宽均分 + gap，用于贪心分列预计算高度
  let columnWidth = $derived.by(() => {
    const n = columnCount;
    // 容器宽度要等首帧布局后才测到。宽度未知时不能返回空列：Svelte 的 each 块
    // 若以空数组创建，之后补进来的卡片（卡里有 {#if}）不会渲染，整屏就是空白。
    // 所以先按兜底列宽排布，测到真实宽度后同一次更新里重排。
    if (containerWidth <= 0) return FALLBACK_COLUMN_WIDTH;
    return (containerWidth - (n - 1) * COL_GAP) / n;
  });

  // 页脚档位只看列宽（同一列所有卡同宽），所以整网一个档位，降级时整网一起降。
  let footerTier = $derived(footerTierFor(columnWidth));

  // 贪心分组
  let columns = $derived.by(() => {
    const n = columnCount;
    const w = columnWidth;
    const cols: { items: ItemSummary[]; height: number }[] = Array.from(
      { length: n },
      () => ({ items: [], height: 0 }),
    );
    for (const it of $feedItems) {
      // 页脚是实体高度，必须算进贪心分列，否则列高系统性偏矮、卡片互相重叠。
      // 文本卡没有页脚：整卡高度由 textCardHeightFor 一把给（徽标 + 文件名 + 摘录几行）。
      // 先前这里也给文本卡加了一份 footerHeightFor，等于替它预留了它根本不占的高度。
      const h = (it.item_type === "text" ? textCardHeightFor(w) : w * ratioFor(it) + footerHeightFor(w)) + COL_GAP;
      // 找当前最矮的列
      let target = cols[0];
      for (let i = 1; i < n; i++) if (cols[i].height < target.height) target = cols[i];
      target.items.push(it);
      target.height += h;
    }
    return cols;
  });

  // Lightbox 开关时保留/恢复 scroller 滚动位置：
  // 关闭瞬间 feed 容器可能因 layout / focus 转移导致 scrollTop 落回 0，
  // 这里在打开时记一次，关闭后下一帧恢复，让用户继续在原来位置浏览。
  $effect(() => {
    const nowOpen = lightboxOpen;
    const wasOpen = prevLightboxOpen;
    prevLightboxOpen = nowOpen;
    if (nowOpen && !wasOpen) {
      if (scrollerEl) savedScrollTop = scrollerEl.scrollTop;
    } else if (!nowOpen && wasOpen) {
      const st = savedScrollTop;
      // 下一帧恢复（让 Svelte 先把 Lightbox 从 DOM 移除）
      queueMicrotask(() => {
        if (scrollerEl) scrollerEl.scrollTop = st;
      });
    }
  });
</script>

<svelte:window onkeydown={handleKey} />

<!-- display:contents：壳子不参与布局，工具栏仍然是这一列的 flex item。 -->
<div class="toolbar-slot" style="display:contents">
  {#if !immersive}
<div
  class="gallery-toolbar px-4 py-3 items-center border-b border-border bg-surface shrink-0"
  class:has-chips={$typeChipsVisible}
>
  <div class="toolbar-info flex items-center gap-3 min-w-0">
  <div>
    <!-- 全站原来一个标题都没有：读屏按 H 找内容是空的。当前口径名就是这一页的标题。 -->
    <h1 class="text-md font-medium">{$activeFolderName}</h1>
    <div class="text-xs text-muted mt-0">
      <span class="toolbar-counts">{totalLabel}</span>
      {#if selectedCount > 0}
        <!-- 这一行的正文色由外层 text-muted 给，这里不再改成品牌红：红是这一行里最亮的东西，
             比上面的标题还抢眼，「已选几张」只是句状态读出（2026-12-30 苏醒：字体再统一暗一点，
             这样有主次）。选中本身该有的反馈在卡面上那圈环，不靠这一截字发红。
             ml-2 留着：chips 不在时它还是「计数 · 选区」两截之间该有的间隔。 -->
        <span class="toolbar-selection ml-2 inline-flex items-center gap-1">
          <span>{selectedLabel}</span>
          <button
            type="button"
            class="px-2 py-0.5 text-2xs rounded border border-border inline-flex min-h-6 items-center hover:border-accent"
            onclick={() => clearSelection()}
            title="清空选区（Esc）"
          >清空</button>
        </span>
      {/if}
    </div>
  </div>
  </div>
  <GallerySearch label={$scope === 'all' ? '搜索图片、视频、音频、文本' : $scope === 'video' ? '搜索视频' : $scope === 'audio' ? '搜索音频' : $scope === 'text' ? '搜索文本' : '搜索图片'} />
  <div class="toolbar-actions flex flex-wrap items-center text-sm text-muted">
    {#if isTextScope}
      <button type="button" class="text-tool shrink-0 rounded-ctl px-3 py-2 text-xs" onclick={() => { textCreateOpen = true; }}>新建文本</button>
      <button type="button" class="text-tool shrink-0 rounded-ctl px-3 py-2 text-xs" onclick={() => associateTextPaths.set([])} title="把本地 TXT / MD / SRT / VTT 关联进图库，编辑直接写原文件">关联本地文本</button>
    {/if}
    <TypeChips />
    <input
      type="range"
      min="4"
      max="12"
      step="1"
      value={$targetColumns}
      oninput={(e) => targetColumns.set(Number((e.target as HTMLInputElement).value))}
      aria-label="列数"
      class="columns-slider w-20"
      style="--value: {$targetColumns}"
    />
    <button
      type="button"
      class="detail-toggle"
      onclick={onToggleDetail}
      title={detailCollapsed ? "展开右侧栏" : "收起右侧栏"}
      aria-label={detailCollapsed ? "展开右侧栏" : "收起右侧栏"}
      aria-expanded={!detailCollapsed}
    >
      <Icon name={detailCollapsed ? "panel-right-expand" : "panel-right-collapse"} size={20} />
    </button>
  </div>
</div>
  {/if}
</div>

<!-- 搜索结果播报：role=status 常驻，内容只在搜索时变化（见上面的 searchAnnouncement） -->
<span class="sr-only" role="status">{searchAnnouncement}</span>

<div
  bind:this={scrollerEl}
  class="overflow-y-auto p-3 feed-body relative flex-1 min-h-0"
  ondragenter={onDragEnter}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
  onscroll={onScrollerScroll}
  onwheel={() => topJump.interrupt()}
  onpointerdown={() => topJump.interrupt()}
  role="region"
  aria-label="素材流；可拖拽文件到此处导入，鼠标停在此处按 Ctrl+V 导入剪贴板内容"
>
  {#if dragHover}
    <div
      class="absolute inset-2 rounded-tight border-2 border-dashed border-accent bg-accent/10 backdrop-blur-sm flex items-center justify-center pointer-events-none z-20"
      role="presentation"
    >
      <div class="text-center px-6 py-4 rounded bg-surface-2/80 border border-accent shadow-2xl">
        {#if importing}
          <div class="text-xl mb-2">⏳</div>
          <div class="text-md font-medium">导入中…</div>
          <div class="text-xs text-muted mt-1 font-mono">
            {importingProgress.done}/{importingProgress.total}
          </div>
        {:else}
          <div class="text-xl mb-2">📥</div>
          <div class="text-md font-medium">释放以保存到{dropTargetLabel}</div>
          <div class="text-xs text-muted mt-1">
            {#if dragFileCount > 0}
              <span class="inline-block px-2 py-0.5 rounded bg-accent/20 text-accent-read font-mono">
                {dragFileCount} 个文件
              </span>
            {/if}
          </div>
          <div class="text-xs leading-read text-muted/80 mt-2">支持图片 / 视频 / 音频（MP3 · WAV · FLAC · M4A · AAC · OPUS · OGG）；也可以按 Ctrl+V 导入剪贴板内容</div>
        {/if}
      </div>
    </div>
  {/if}

  {#if importing}<div class="import-progress" role="status">正在保存 {importingProgress.done}/{importingProgress.total}</div>{/if}
  {#if gridSkeleton}
    <FeedSkeleton />
  {:else if $feedItems.length === 0}
    <div class="empty-feed" role="status" aria-label={emptyTitle}>
      {#if searchWord}
        <!-- 审计实测：搜不到时中间是一片纯黑，531 变成 5 个 0 的 chips 还占着主视觉。
             空场至少要说清楚「没搜到」，并给一条回去的路。 -->
        <div class="empty-search">
          <p>没有匹配「{searchWord}」的素材</p>
          <div>
            <button type="button" class="primary" onclick={() => query.set("")}>清除搜索</button>
            {#if $kindFilter !== "all"}
              <button type="button" onclick={() => selectKind("all")}>看全部类型</button>
            {/if}
          </div>
          <small>换个词，或在左侧栏换个口径</small>
        </div>
      {:else if !isTextScope}
        <div class="empty-search">
          <p>这里还没有素材</p>
          <small>把图片或视频文件夹拖到左侧栏，也可以按 Ctrl+V 导入剪贴板里的内容</small>
        </div>
      {/if}
      {#if isTextScope}
        <div class="empty-text-actions">
          <p>文本直接读你的本地文件，改完就写回原文件。</p>
          <div>
            <button type="button" class="primary" onclick={() => { textCreateOpen = true; }}>新建文本</button>
            <button type="button" onclick={() => associateTextPaths.set([])}>关联本地文本</button>
          </div>
          <small>TXT · Markdown · SRT · VTT</small>
        </div>
      {/if}
    </div>
  {:else}
    <!--
      贪心 masonry：
        - 列数固定 = $targetColumns，列宽 = 容器宽 / 列数 - gap（拖滑块时缩略图真切变大变小）
        - 列数直接 = $targetColumns（不再推算）
        - 每张图放进当前最矮的列
        - 外层 overflow-x: auto 处理极窄屏兜底
        - onScrollerClick: 点击空白区域时清空选区
    -->
    <div
      class="masonry-scroller"
      bind:clientWidth={containerWidth}
      onclick={onScrollerClick}
    >
      <div
        class="masonry-grid"
        role="group"
        aria-label="素材网格"
        class:is-materializing={materializing}
        style="grid-template-columns: repeat({columnCount}, minmax(0, 1fr)); gap: {COL_GAP}px;"
      >
        {#each columns as col}
          <div class="masonry-col" style="gap: {COL_GAP}px;">
            {#each col.items as it (itemUid(it))}
              {#if it.item_type === "text"}
                <button
                  type="button"
                  class="text-card text-card--t{footerTier}"
                  class:is-selected={$selectedText?.id === it.id}
                  aria-pressed={$selectedText?.id === it.id}
                  style="height: {textCardHeightFor(columnWidth)}px; width: 100%;"
                  title={it.filename}
                  aria-label={it.filename}
                  data-nav-id={itemUid(it)}
                  onclick={() => selectTextItem(it)}
                  ondblclick={() => openTextReader(it)}
                  oncontextmenu={(e) => openTextCardMenu(e, it)}
                  onmouseenter={() => (hoveredText = it.id)}
                  onmouseleave={() => { if (hoveredText === it.id) hoveredText = null; }}
                  onkeydown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openTextReader(it); } }}
                >
                  <span class="text-format">{textFormatLabel(it.format)}</span>
                  <span class="text-name">{it.filename}</span>
                  <p class="text-excerpt">{it.excerpt || "（空文档）"}</p>
                </button>
              {:else}
              <!-- 无障碍：aria-label 取眼睛看到的那一串（标题模式可能是提示词首句，硬写
                   filename 会让念的和看到的不是一回事）。2026-11-11 design-QA 在浏览器里量过：
                   不写的时候读屏把这张卡念成「文件名 文件名 inbox 5 分前 用当前工作流再生成一张」
                   ——文件名两遍，页脚徽标、时间和角标那句全糊在名字里。 -->
              <button
                type="button"
                class="thumb media-card {footerTier === 0 ? 'media-card--compact' : ''} {it.kind === 'audio' ? 'is-audio ' : ''}{(it.kind === 'image' || it.kind === 'video' || it.kind === 'audio') && footerTier > 0 ? 'is-cloneable ' : ''}{(it.kind === 'image' || it.kind === 'video') && footerTier > 0 ? 'is-upscaleable ' : ''}text-left {$multiSelectedIds.has(it.id) ? 'is-selected' : ''} {$playingAudio?.id === it.id && it.kind === 'audio' ? 'is-playing' : ''}"
                style="--card-footer-h: {footerHeightFor(columnWidth)}px"
                aria-pressed={$multiSelectedIds.has(it.id)}
                aria-label={footerTitleFor(it, $cardTitleMode)}
                title={it.filename}
                data-nav-id={itemUid(it)}
                onclick={(e) => { if (draggedOriginal) { draggedOriginal = false; return; } if (renamingId === it.id) return; onThumbClick(e, it); }}
                onpointerdown={(e) => pointerOnImage(e, it)}
                ondragstart={(e) => e.preventDefault()}
                ondblclick={() => { if (it.kind === "audio") { playAudio(it); return; } if (it.kind === "video") { void openVideo(it); return; } openLightbox(it, $mediaItems.findIndex((x) => x.item_type === "media" && x.id === it.id)); }}
                oncontextmenu={(e) => openContextMenu(e, it)}
                onkeydown={(e) => { if (e.key === "F2" && renamingId !== it.id) { e.preventDefault(); void renameImage(it); } }}
                onmouseenter={() => (hoveredId = it.id)}
                onmouseleave={() => { if (hoveredId === it.id) hoveredId = null; }}
              >
                <!-- 图区与页脚分开：aspect-ratio 只能给图区，给整张卡会把页脚高度算进画面比例。
                     图区自己 overflow-hidden，所以 hover 放大不会溢到页脚上。 -->
<div class="media-card-media" style="aspect-ratio: {aspectFor(it)};">
                  <img
                    src={it.thumbnail_url ? backendUrl(it.thumbnail_url) : (it.original_url ? backendUrl(it.original_url) : undefined)}
                    alt={it.filename}
                    draggable="false"
                    onload={(e) => imageLoaded(it, e.currentTarget as HTMLImageElement)}
                    loading="lazy"
                    decoding="async"
                    onerror={(e) => onThumbError(it, e.currentTarget as HTMLImageElement)}
                    class="thumb-img media-card-img"
                    class:is-loaded={loadedIds.has(it.id)}
                    class:object-cover={thumbnailObjectFit(it.filename) === "cover"}
                    class:object-contain={thumbnailObjectFit(it.filename) === "contain"}
                  />
                  {#if showSkeleton(it)}
                    <span class="media-card-skeleton" aria-hidden="true"></span>
                  {/if}
                  {#if it.kind === "audio" && !waveFailedIds.has(it.id)}
                    <!-- 音频卡不直接显示后端那张单色波形 PNG：拿它当蒙版，用 CSS 渐变 + 发光
                         重画一遍。真振幅数据保留（每张形状仍然不同），观感全站统一。 -->
                    <span
                      class="audio-wave"
                      class:is-live={loadedIds.has(it.id)}
                      style="--wave: url({backendUrl(it.thumbnail_url || it.original_url || '')})"
                      aria-hidden="true"
                    >
                      <span class="audio-wave-halo"><i class="audio-wave-fill"></i></span>
                      <i class="audio-wave-fill audio-wave-core"></i>
                      <i class="audio-wave-line"></i>
                      <i class="audio-wave-sweep"></i>
                    </span>
                    <span class="audio-track" aria-hidden="true">
                      {#if $playingAudio?.id === it.id}
                        <span class="audio-progress" style="width: {audioPercent(it)}%;"><i class="audio-progress-knob"></i></span>
                      {/if}
                    </span>
                  {/if}
                  {#if it.kind === "video" && it.playable && hoveredId === it.id}
                    <!-- 悬停即播：视频卡不再挂播放按钮，画面自己就是预览。
                         只把 hovered 这一张挂进 DOM，移开就卸载，绝不让整屏同时解码。 -->
                    <video
                      class="media-card-video"
                      src={it.play_url ? backendUrl(it.play_url) : undefined}
                      muted
                      loop
                      autoplay
                      playsinline
                      tabindex="-1"
                      aria-hidden="true"
                      use:hoverPlay
                    ></video>
                  {/if}
                  {#if waveFailedIds.has(it.id)}
                    <span class="absolute inset-0 flex items-center justify-center text-muted" aria-label="波形暂不可用"><Icon name="music" size={24} /></span>
                  {/if}
                  {#if previewFailedIds.has(it.id)}
                    <span class="absolute inset-0 flex items-center justify-center px-2 text-center text-xs text-muted" aria-label="PSD 预览不可用">PSD 预览不可用</span>
                  {/if}
                  {#if $comfyuiStatus.running && it.has_workflow && (hoveredId === it.id || $selectedIdStore === it.id || $multiSelectedIds.has(it.id))}
                    <div
                      role="button"
                      tabindex="-1"
                      class="comfyui-open-btn absolute top-3 right-3 w-7 h-7 rounded-ctl flex items-center justify-center bg-black/70 hover:bg-accent text-white backdrop-blur-sm transition-colors cursor-pointer"
                      title="在 ComfyUI 中打开工作流"
                      aria-label="在 ComfyUI 中打开工作流"
                      onclick={(e) => { e.stopPropagation(); e.preventDefault(); openInComfyui(it); }}
                      onmousedown={(e) => e.stopPropagation()}
                    >
                      <Icon name="comfyui" size={14} />
                    </div>
                  {/if}
                  <!-- 音频卡不放播放角标：整张卡就是播放控件（点一下播、再点停），
                       悬停时压一颗圆按钮在波形上只是噪声。暂停状态靠波形呼吸 + 进度轨读，
                       右键菜单里也还有「播放 / 暂停」这一项。 -->
                </div>
                {#if footerTier > 0}
                  <!-- 页脚不依赖图片，立即渲染，本身就是加载占位；NEW 从呼吸角标退成名字前一个红点，
                       那个点是 .media-card-name.has-new 的 ::before。不要在这里再嵌一层 {#if}：
                       Svelte 5 会把 {:else} 解析成空分支，整段文件名直接不渲染（踩过，别改回去）。 -->
                  <div class="media-card-footer {footerTier === 2 ? 'media-card-footer--2l' : 'media-card-footer--1l'}">
                    <!-- 文件名只是卡里的一个文本节点。卡片本身就是一颗按钮，
                         这里再摆一个 tabindex="0" 的 role="button" 等于在一张卡里多设一个停留点，
                         而且那个 aria-label="图片名称" 把真正的文件名从读屏里盖掉了。
                         改名：鼠标双击这里，键盘在卡片上按 F2（见上面那颗卡片按钮的 onkeydown）。
                         双击改名是鼠标侧的快捷动作（和文件管理器一样），读屏不需要在它上面再摸到一颗按钮，
                         所以这里故意不给 role —— 键盘那条路是 F2。
                         这里也不写 onclick：一个静态文本节点不该声称自己能单击，
                         改名中挡住卡片点击的活儿交给卡片自己的 onclick。 -->
                    <!-- svelte-ignore a11y_no_static_element_interactions a11y_no_noninteractive_element_interactions -->
                    <span class="media-card-name" class:has-new={$newIds.has(it.id)}
                      onpointerdown={(e) => e.stopPropagation()}
                      ondblclick={(e) => { e.stopPropagation(); e.preventDefault(); if (renamingId !== it.id) void renameImage(it); }}>
                      {#if renamingId === it.id}
                        <input bind:this={renameInput} bind:value={renameValue} aria-label="编辑图片名称" class="image-rename" style="width: 180px; max-width: 100%;"
                          readonly={renameSaving}
                          onkeydown={(e) => { e.stopPropagation(); if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void saveRename(it); } else if (e.key === 'Escape') { e.preventDefault(); renamingId = null; } }}
                          onblur={() => saveRename(it)} />
                      {:else}
                        {footerTitleFor(it, $cardTitleMode)}
                      {/if}
                    </span>
                    {#if footerTier === 2}
                      {@const meta = metaFor(it)}
                      <span class="media-card-meta">
                        {#if meta.folder}<span class="media-card-folder" title={parentFolderPath(it.path)}>{meta.folder}</span>{/if}
                        {#if meta.bits.length}<span class="media-card-bits">{meta.bits.join(" · ")}</span>{/if}
                      </span>
                    {/if}
                  </div>
                  {#if it.kind === "image" || it.kind === "video" || it.kind === "audio"}
                    <!-- 右下角这一排角标：图片、视频两颗（放大 + 再次创作），音频只有再次创作。
                         尺寸、悬停、焦点那套规矩在 app.css 的 .media-card-corner 上，两颗共用，这里只管各自站哪边。
                         卡片本身是 <button>，所以这里只能再用 role="button" 的 div，并且按下的事件都要拦，
                         否则点图标会变成选中/拖动那张卡。点开再次创作还是同一个弹窗，只是默认换成那一族的当前工作流。 -->
                    <div
                      role="button"
                      tabindex="-1"
                      class="media-card-corner media-clone-btn"
                      title="再次创作"
                      aria-label={`用当前工作流再生成${it.kind === "image" ? "一张" : it.kind === "audio" ? "一段" : "一条"}`}
                      onclick={(e) => { e.stopPropagation(); e.preventDefault(); openClone(it); }}
                      onpointerdown={(e) => e.stopPropagation()}
                      onmousedown={(e) => e.stopPropagation()}
                      onkeydown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openClone(it); } }}
                    >
                      <Icon name="clone" size={20} />
                    </div>
                    {#if it.kind === "image" || it.kind === "video"}
                      <!-- 「放大」：点开的是两档二选一的小菜单，不直接开跑（理由见 openUpscaleMenu）。
                           摆在再次创作左边；和它一样不进 Tab 序（键盘走右键菜单那条路），按下的事件也都要拦。
                           位置有讲究：这一层的条件只能摆在再次创作那颗之后。当第一个节点时 Svelte 5 会解析错位、
                           整排角标直接不渲染（页脚上面那行注释记过一次同一个坑，别挪到前头试）。 -->
                      <div
                        role="button"
                        tabindex="-1"
                        class="media-card-corner media-upscale-btn"
                        aria-label={`放大${it.kind === "image" ? "这张图" : "这条视频"}`}
                        onclick={(e) => { e.stopPropagation(); e.preventDefault(); openUpscaleMenu(e, it); }}
                        onpointerdown={(e) => e.stopPropagation()}
                        onmousedown={(e) => e.stopPropagation()}
                        onkeydown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openUpscaleMenu(e, it); } }}
                      >
                        <Icon name="upscale" size={20} />
                      </div>
                    {/if}
                  {/if}
                {/if}
              </button>
              {/if}
            {/each}
          </div>
        {/each}
      </div>
      {#if $feedLoadingMore}
        <div class="feed-more" role="status">正在加载…</div>
      {:else if $feedItems.length > 0 && $feedItems.length < $feedTotal}
        <div class="feed-more feed-more-hint">已加载 {$feedItems.length} / {$feedTotal}，继续滚动</div>
      {/if}
    </div>
  {/if}
</div>

<!--
  右下角「回到顶部 / 回到刚才的位置」。必须挂在 scroller 外面：.feed-body 自己就是那个
  overflow-y-auto，把 absolute 的东西放进去，它要么跟着内容一起滚走、要么被裁半截
  （MEMORY 里那条坑）。定位靠 App.svelte 的 <main class="relative … isolate">。
  z-index 10 是挑过的：压得住卡片角标的 2/3，又低于内嵌层 Lightbox / TextReader /
  VideoPlayer 的 z-20，也压不过设置弹窗。这颗在 data-tab-sidebar 那一列里面，
  所以内嵌层开着时它跟着 inert，Tab 不会走到一颗看不见的控件上。
-->
<button
  type="button"
  class="feed-to-top backdrop-blur-sm"
  class:is-shown={topJumpState.show}
  onclick={toggleTopJump}
  title={topJumpTitle}
  aria-label={topJumpTitle}
>
  <Icon name={topJumpState.action === "toMark" ? "arrow-down" : "arrow-up"} size={20} />
</button>

<ContextMenu bind:open={menuOpen} x={menuX} y={menuY} items={menuItems} />
<ContextMenu bind:open={textMenuOpen} x={textMenuX} y={textMenuY} items={textMenuItems} />
<ContextMenu bind:open={upscaleMenuOpen} y={upscaleMenuY} items={upscaleMenuItems} compact right={upscaleMenuRight} />

{#if textDialog && textMenuTarget}
  <div class="text-dialog-backdrop" role="presentation">
    <div class="text-dialog" role="dialog" aria-modal="true" aria-label="重命名文本">
      <h2>重命名</h2>
      {#if textDialogError}<p class="dialog-error" role="alert">{textDialogError}</p>{/if}
      <label>文件名称<input bind:value={textDialogValue} onkeydown={(e) => { if (e.key === "Enter") void runTextDialog(); }} /></label>
      <p class="dialog-muted">改名作用在磁盘原文件上，图库记录跟着走。</p>
      <div class="dialog-actions">
        <button type="button" onclick={() => { textDialog = ""; }}>取消</button>
        <button type="button" class="primary" disabled={textDialogBusy} onclick={() => void runTextDialog()}>
          {textDialogBusy ? "处理中…" : "保存"}
        </button>
      </div>
    </div>
  </div>
{/if}

<TextCreateModal open={textCreateOpen} title="新建文本" defaultDirectory=""
  onSubmit={(value) => void createText(value)} onClose={() => { textCreateOpen = false; }} />
<TextAssociateModal open={$associateTextPaths !== null} paths={$associateTextPaths ?? []} onClose={() => associateTextPaths.set(null)} />



{#if toast}
  <div class="toast">{toast}</div>
{/if}

<CloneModal
  open={cloneTarget !== null}
  image={cloneTarget}
  onClose={() => (cloneTarget = null)}
  {onOpenSettings}
  onOpenImage={(id, kind) => void openCloneResult(id, kind)}
  canvasPrototype={cloneCanvas}
/>

<FolderPickerModal open={destinationOpen} folders={$folders} title="选择保存文件夹" subtitle="原文件会保留，复制到所选文件夹。" allowNone={false} includeSystem={true} onPick={finishDestination} onClose={() => finishDestination(null)} />

<style>
  /* 缩略图的形状语言（圆角 / hover 描边 / 选中外圈环 / 淡入 / 页脚）统一在 app.css 的
     .media-card* 上，Feed 与详情面板、参考帧、素材选择器共用同一套，这里不再各自定义。 */
  .image-rename { min-width: 0; border: 1px solid var(--text-3); border-radius: var(--r-0); background: var(--ink-2); color: var(--text-1); padding: 1px 3px; outline: none; font: inherit; }
  .import-progress { position: sticky; top: 0; z-index: 25; width: fit-content; margin: 0 auto var(--sp-2); padding: var(--sp-2) var(--sp-3); background: var(--ink-3); border-radius: var(--r-3); font-size: var(--fs-xs); color: var(--text-1); }
  /* 「所有素材」里的文本卡：没有画面的一条横幅，徽标 + 文件名 + 摘录，点开进中间栏的阅读层。
     摘录取几行随列宽降级（t2 两行 / t1 一行 / t0 收掉），整卡高度与贪心分列同源于
     lib/media-format.ts 的 textCardHeightFor，所以窄列里不再出现「内容比卡高」。

     底色在 2026-11-13 评审第一刀（T2）里收回墨阶。原来是这张卡自己挑的
     #232326→#1c1c1f 渐变：两个值都不在 ink 阶上（ink-2 是 #1d1d22、ink-3 是 #28282e），
     而且把 --text-3 的地板从 4.9:1 削到 4.56:1。现在卡底就是卡片页脚那一档
     --thumb-bg（= ink-2），和图片卡同一张脸；hover 抬一档到 ink-3，动作还是「只换底色」。
     行间距从 3px 收到 2px：3 不在 4px 网格上，2 是 §3.1 那半步（只用在图标和文字之间），
     徽标和标题、标题和摘录正是这两处。字号往档位上迁会多占的 2px 也由这里还回去。 */
  .text-card {
    position: relative; display: flex; flex-direction: column; gap: var(--sp-05); flex: none; min-height: 0;
    padding: var(--sp-2) var(--sp-3); border: 0; border-radius: var(--thumb-radius); overflow: hidden;
    background: var(--thumb-bg); color: var(--text-1);
    text-align: left; cursor: pointer; user-select: none;
  }
  /* hover 不描边：文本卡没有可放大的画面，只换一档底色 */
  .text-card:hover {
    background: var(--ink-3);
  }
  /* 选中的文本卡与图片卡同一套 1px 内描边：环画在整卡 ::after 覆盖层上（为什么不能用 inset 阴影、
     outline 也不行，见 app.css 那段）。文本卡眼下没有定位子层，outline 也画得出来，但四类卡共用
     一套画法，才不会换一类卡就看不见。右侧栏随之切换成文本详情。
     那一圈环就是选中的全部，卡片身上没有外投影（2026-12-29 苏醒：选中不要四周的投影）——
     .text-card.is-selected 这条规则因此删掉了，也不许再写回来。 */
  .text-card::after {
    content: ""; position: absolute; inset: 0; z-index: 3; border-radius: inherit;
    pointer-events: none; box-shadow: none; transition: box-shadow 160ms ease;
  }
  .text-card.is-selected::after {
    box-shadow: inset 0 0 0 1px var(--thumb-ring);
  }
  .text-tool { border: 1px solid var(--line-strong); background: var(--ink-2); color: var(--text-1); margin-left: var(--sp-2); }
  /* 搜索没结果 / 文件夹本来就空的空态。颜色一律走 token（这几条是 2026-11-11 无障碍那轮加的，
     别跟着旁边那套老 hex 走）；按钮 min-height 用 --ctl-sm，24×24 是 WCAG 2.2 的下限。 */
  .empty-search { display: flex; flex-direction: column; align-items: center; gap: var(--sp-3); padding: var(--sp-7) var(--sp-3); color: var(--text-2); font-size: var(--fs-sm); }
  .empty-search button { min-height: var(--ctl-sm); border: 1px solid var(--line-strong); border-radius: var(--r-1); background: var(--ink-3); color: var(--text-1); padding: var(--sp-2) var(--sp-3); font-size: var(--fs-sm); cursor: pointer; margin: 0 var(--sp-1); }
  .empty-search button:hover { background: var(--ink-4); }
  .empty-search button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  .empty-search small { color: var(--text-3); }
  .empty-text-actions { display: flex; flex-direction: column; align-items: center; gap: var(--sp-3); padding: var(--sp-7) var(--sp-3); color: var(--text-2); font-size: var(--fs-sm); }
  .empty-text-actions button { border: 1px solid var(--line-strong); border-radius: var(--r-1); background: var(--ink-2); color: var(--text-1); padding: var(--sp-2) var(--sp-3); font-size: var(--fs-xs); cursor: pointer; margin: 0 var(--sp-1); }
  .empty-text-actions button.primary { background: rgb(var(--accent-rgb) / 0.46); border-color: var(--accent); }
  .empty-text-actions small { color: var(--text-3); }
  .text-dialog-backdrop { position: fixed; inset: var(--desktop-titlebar-height, 0px) 0 0; background: var(--shade-2); z-index: 90; display: flex; align-items: center; justify-content: center; padding: var(--sp-6); }
  .text-dialog { width: 460px; max-width: 96vw; border: 1px solid var(--line-strong); border-radius: var(--r-3); background: var(--ink-1); padding: var(--sp-5); color: var(--text-1); font-size: var(--fs-sm); }
  .text-dialog h2 { font-size: var(--fs-md); font-weight: 700; margin-bottom: var(--sp-3); }
  .text-dialog label { display: flex; flex-direction: column; gap: var(--sp-2); margin: var(--sp-3) 0; }
  .text-dialog input { background: var(--ink-0); border: 1px solid var(--line-strong); border-radius: var(--r-1); color: inherit; padding: var(--sp-2) var(--sp-2); }
  .dialog-muted { color: var(--text-3); font-size: var(--fs-xs); line-height: var(--lh-read); }
  .dialog-error { color: var(--warn-text); font-size: var(--fs-xs); margin-bottom: var(--sp-2); }
  .dialog-actions { display: flex; justify-content: flex-end; gap: var(--sp-2); margin-top: var(--sp-4); }
  .dialog-actions button { border: 1px solid var(--line-strong); border-radius: var(--r-1); background: var(--ink-3); color: var(--text-1); padding: var(--sp-2) var(--sp-3); font-size: var(--fs-xs); cursor: pointer; }
  .dialog-actions button:disabled { opacity: .45; cursor: default; }
  .dialog-actions .primary { background: rgb(var(--accent-rgb) / 0.46); border-color: var(--accent); }
  /* 键盘焦点与选中同一圈白，和图片卡同口径（2026-11-16 苏醒：高亮不要红色）；
     焦点环不再单独用品牌红，撤它的理由记在 app.css 那条旁边 */
  .text-card:focus-visible::after { box-shadow: inset 0 0 0 1px var(--thumb-ring); }
  /* 格式徽标：TXT / MD / SRT 这种技术标识留着等宽小字，但朱红撤了 —— 项目定的是
     「朱红只用于选中 · 进行中 · 主动作」，一张常驻徽标不算任何一样。
     底色走 --raise-2（海拔那一族本来就是给「比所在面亮一点」准备的）：常驻时压在 ink-2 上
     得到 #2d2d31，hover 卡底抬到 ink-3 时它跟着抬到 #37373d，两种状态都稳压卡底一档。
     先前在这儿写死 ink-3，hover 那一下卡底也是 ink-3，徽标整颗融进卡里——这条由
     target-size-contrast.test.ts 钉住（叠色后比底色，撞色就红）。
     字 --text-2：压在 #2d2d31 上 5.4:1、压在 #37373d 上 4.6:1，两种状态都够正文地板。
     字号 9.5px 是「比 10.5 更小的存量」，这一处迁掉之后全站只剩 9px 两颗。
     圆角走 --r-pill：4px 不在圆角四档里，chip 该是胶囊。 */
  .text-format {
    align-self: flex-start; padding: 1px var(--sp-1); border-radius: var(--r-pill); background: var(--raise-2);
    color: var(--text-2); font-size: var(--fs-2xs); line-height: var(--lh-label); letter-spacing: var(--track-label);
  }
  .text-name {
    font-size: var(--fs-sm); line-height: var(--lh-label); white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis;
  }
  /* 摘录是正文不是元数据条，而且 hover 时压在 ink-3 上：--text-3 在那一档只剩 4.3:1，
     所以按 §3.1 的口径用 --text-2（ink-2 上 6.6:1、ink-3 上 5.7:1）。
     行高走 --lh-read：摘录是要读成句的，不是标签；文本卡那三档卡高按同一颗数算。 */
  .text-excerpt {
    margin: 0; flex: 1; font-size: var(--fs-xs); line-height: var(--lh-read); color: var(--text-2);
    display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden;
  }
  /* 档位降级（2026-11-13 评审第二刀 T1 + T6）。行数与卡高同源于 lib/media-format.ts：
     先前在这儿写死 clamp 2，可 157px 列宽只给到 13px 可用高度（不到一行），
     省略号永远落在被 overflow 切掉的那一行里 —— 看着就是「字被齐腰砍断」。 */
  .text-card--t2 .text-excerpt { -webkit-line-clamp: 2; }
  .text-card--t1 .text-excerpt { -webkit-line-clamp: 1; }
  .text-card--t0 .text-excerpt { display: none; }
  /* 播放中的音频卡不描红边 —— 边框与图片/视频完全一致，只靠顶部进度线和暂停图标表意 */
  /* ---------- 音频缩略图：全站一套「频谱波形」 ----------
     后端那张 PNG 是透明底的单色波形，这里只把它当蒙版，颜色与发光全由 CSS 给：
     频谱从左到右走蓝→青→绿→白核→紫→accent 红，两端安静处自然收细（真振幅决定的）。
     改颜色只动 --wave-hue 一个变量。
     2026-12-30 外观这轮：七个色标全部落到 token 上，浅色身才有对应的一档（原来那套
     蓝青绿白紫金是深色身里挑的实色，压到白卡上紫和青几乎看不见）。对位口径：
     冷端两颗走 --info，青绿两颗走 --success，白峰走 --text-1（浅色身自动变深，仍然是最亮
     那一档），紫与靛走 --accent-2（全站唯一一颗品红/紫），热端仍是 --accent。 */
  .audio-wave {
    --wave-hue: linear-gradient(90deg, var(--info) 0%, var(--info) 24%, var(--success) 42%, var(--text-1) 52%, var(--accent-2) 68%, var(--accent-2) 84%, var(--accent) 100%);
    /* 波形纵向放大倍数：后端那张 PNG 只在中间约 55% 高的一条里画波形，上下是透明留白，
       蒙版铺满卡片时看着就细长。放大只走 mask-size，不写静态 transform ——
       transform 是播放中呼吸动画 audioWaveBreath 的地盘，静态值会被动画整条覆盖。
       嫌细就调大这个数（180% = 波形占满卡面约九成高），嫌挤就调小。 */
    --wave-size-y: 180%;
    position: absolute;
    inset: 0;
    opacity: 0;
    pointer-events: none;
    /* 播放中轻轻呼吸：只有 $playingAudio 那一张在动，不是一满屏一起抖 */
    transform-origin: 50% 50%;
    transition: opacity 180ms ease-out;
  }
  .audio-wave.is-live { opacity: 1; }
  /* 波形 PNG 退成加载/失败探针：还要它触发 onload/onerror，但不再显示 */
  .media-card.is-audio .media-card-img { opacity: 0; }
  .audio-wave-fill,
  .audio-wave-core {
    position: absolute;
    inset: 0;
    background-image: var(--wave-hue);
    -webkit-mask-image: var(--wave);
    mask-image: var(--wave);
    -webkit-mask-size: 100% var(--wave-size-y);
    mask-size: 100% var(--wave-size-y);
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
  }
  /* 外圈光晕：filter 在 mask 之后作用于子树，所以 blur 必须套在没蒙版的父层上 */
  .audio-wave-halo { filter: blur(7px) saturate(1.4); opacity: .7; }
  .audio-wave-core { filter: saturate(1.1); }
  /* 贯穿整幅的那条细亮线：波形两端静默时也有它，参考图就是这个骨架 */
  .audio-wave-line {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(50% - 0.5px);
    height: 1px;
    background: linear-gradient(90deg, transparent 0%, var(--info) 10%, var(--text-1) 50%, var(--info) 90%, transparent 100%);
    opacity: .55;
  }
  /* hover 扫光：一次一道，同一时刻最多一张卡在扫 */
  .audio-wave-sweep {
    position: absolute;
    inset: 0;
    background: linear-gradient(100deg, transparent 40%, rgb(var(--text-1-rgb) / .9) 50%, transparent 60%);
    -webkit-mask-image: var(--wave);
    mask-image: var(--wave);
    -webkit-mask-size: 100% var(--wave-size-y);
    mask-size: 100% var(--wave-size-y);
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    opacity: 0;
  }
  .media-card:hover .audio-wave-sweep { animation: audioWaveSweep 900ms ease-out; }
  .media-card.is-playing .audio-wave { animation: audioWaveBreath 2.6s ease-in-out infinite alternate; }
  @keyframes audioWaveSweep {
    from { transform: translateX(-55%); opacity: 0; }
    20% { opacity: .95; }
    to { transform: translateX(55%); opacity: 0; }
  }
  @keyframes audioWaveBreath {
    from { transform: scaleY(1); }
    to { transform: scaleY(1.14); }
  }
  /* 进度条挪到波形下面（参考图的位置），不再是压在图区顶上的那条红线 */
  .audio-track {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 8px;
    height: 2px;
    border-radius: var(--r-0);
    background: rgb(var(--text-1-rgb) / .14);
    pointer-events: none;
  }
  .audio-progress { position: absolute; top: 0; left: 0; height: 2px; border-radius: var(--r-0); background: linear-gradient(90deg, var(--info), var(--accent-2)); opacity: .95; pointer-events: none; transition: width .12s linear; }
  .audio-progress-knob {
    position: absolute;
    right: -3px;
    top: -2px;
    width: 6px;
    height: 6px;
    border-radius: var(--r-circle);
    background: var(--text-1);
    box-shadow: 0 0 8px 1px rgba(255, 214, 170, .75);
  }
  .feed-more { text-align: center; padding: var(--sp-4) 0 var(--sp-2); font-size: var(--fs-xs); color: var(--text-3); }
  .feed-more-hint { color: var(--text-3); }
  /* 工具栏两段式布局（单行门槛 2026-12-30 从可用 ≈818 压到 ≈606，见下面 1280 那一档）。
     宽列（≥1280px）：三段网格，左右两条轨道都是 minmax(0,1fr) —— 两侧严格等宽，
     中列才是几何居中，搜索框不再因为「左边标题短、右边控件长」被拽偏。
     侧轨 min 必须留 0：0.2.22 的裁切事故就是网格侧列设了 min 下限，撑破容器把控件整段切掉。
     窄列（详情栏打开 / 窗口变小）：退回可换行 flex，控件整组贴右、放不下整段换行，不裁切。 */
  .gallery-toolbar { display: grid; grid-template-columns: minmax(0, 1fr) minmax(200px, 30%) minmax(0, 1fr); column-gap: var(--sp-3); row-gap: var(--sp-2); }
  .toolbar-info { min-width: 0; }
  .toolbar-actions { min-width: 0; justify-content: flex-end; column-gap: var(--sp-2); row-gap: var(--sp-2); }
  .toolbar-actions .columns-slider { flex-shrink: 0; }
  .detail-toggle { display:flex; align-items:center; justify-content:center; flex-shrink:0; padding:var(--sp-1); border:0; background:transparent; color:var(--text-3); box-shadow:none; outline:none; }
  .detail-toggle:hover, .detail-toggle:focus-visible { color:var(--text-1); background:transparent; border:0; box-shadow:none; outline:none; }
  /* 侧轨要装下控件组（排序 + chips + 滑块约 416px），中列取 30% 才留得下：
     代数关系 sides = 0.35 * 内容宽 - 12 ≥ 416 → 容器要 ≥ 1255，这里取 1280。
     再窄就退回可换行 flex（0.2.22 的行为），不为了居中把滑块挤到第二行。 */
  @container (max-width: 1280px) {
    .gallery-toolbar { display: flex; flex-wrap: wrap; }
    /* 窄列三件让位事（2026-12-30 苏醒「按建议做」；v2 拿截图实测值把账重算了一遍）：
       ① 计数副标题让给 chips：那串「272 张图片 · 131 个视频」与 chips 上的数是同一批，
          窄列里摆两份就是把整组控件挤到第二行的主因。只在 chips 真在屏上时让位
          （单一口径又没选文件夹时 chips 不在，副标题是这屏唯一的计数，必须留着）；
          选区那颗「已选 N · 清空」在另一个 span 里，不跟着让位。
       ② 标题块不再 flex-grow 去抢剩余空间，改成按需占位 + 上限 150（h1 超出省略号）。
          grow 的时候它把搜索框顶到行尾，看着像搜索框靠右是设计，其实是在挤控件的位置；
          写死 110 是另一个极端 —— v4 真机截图里「已选 7 张图片 · 清空」被压成两行。
          按需占位两侧都不吃亏：没选东西时副标题让位、只剩标题 64，搜索框能到 198；
          有选区时它要 130 就给 130，一行排完，搜索框 132。进账按上限 150 算。
       ③ 搜索框是这一档里唯一的弹性元素：基准 96 是它能缩到的下限，最长仍由组件自己的
          max-w 268 封顶，中间列多出来的富余全部长在它身上。v1 这里写死 200 并据它算出
          「684 排得下」，真机 1280 窗口照样折两行 —— 控件组实测 376（估成了 350），
          px-4 的左右 32 也没进账。改成弹性后不用猜常数：有多少空间长多少，
          长到 96 还不够才让控件组整段换行。placeholder 会被裁几个字，但输入框的
          无障碍名是 aria-label，不靠这句提示。
       账（出厂 1280 窗口 + 详情栏打开，全是 CSS px，按 DPI 1.5 截图量的）：
         可用 = 中间列 694 − px-4 左右各 16 = 662
         最坏 = 150（标题块上限）+ 12 + 96（搜索框下限）+ 12 + 376（控件组）= 646 ≤ 662 ✓
         常态（副标题让位，标题 64）→ 搜索框实排 198；有选区（130）→ 132
         搜索框要长满 268 得可用 ≥ 732（64 + 12 + 268 + 12 + 376），即中间列 ≥ 764
       退路：控件组实测 376，最坏情况只剩 16 的余量（没选区时有 102）—— 五位数计数
       或文本口径那两个按钮一上来就整段换到第二行，不裁切。650 那一档标题整块隐掉，
       门槛再降一档。 */
    .toolbar-info { flex: 0 1 auto; max-width: 150px; min-width: 0; }
    .toolbar-info > div { min-width: 0; }
    .toolbar-info h1 { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .has-chips .toolbar-counts { display: none; }
    /* 副标题让位以后，选区那截自带的 ml-2 就从「与计数的间隔」变成相对标题的缩进：
       真机 1280 窗口量到 h1 左沿 CSS 559、副标题左沿 566，差的正是那颗 8。计数都
       不在了，间隔也就没有对象，跟着归零，两行才左对齐。
       类必须挂在这截 span 自己身上：写成 .toolbar-counts 加兄弟选择器命不中模板里的
       元素，Svelte 的 css-unused-selector 会静默删掉整条规则，不报错也不让测试变红。
       ml-2 留在模板里不许删：chips 不在（副标题留着）时它仍是两截之间的间隔。 */
    .has-chips .toolbar-selection { margin-left: 0; }
    /* GallerySearch 是另一个组件，样式拿不到作用域类，只能用 :global 命中。
       margin-inline:0 关掉组件自带的 mx-auto：搜索框长到 max-w 268 封顶以后，
       剩下的富余会被左右自动外边距分走，不会继续加宽框 —— 宽度只留 flex 一个口径。 */
    :global(.gallery-toolbar .gallery-search) { flex: 1 1 96px; max-width: 268px; min-width: 0; margin-inline: 0; }
    /* 控件组不参与压缩：压它只会把 chips 内部挤成两行，看着还是「折了」。
       放不下交给 flex-wrap 把整组挪到第二行，margin-left:auto 保证它在哪一行都贴右。 */
    .toolbar-actions { flex: 0 0 auto; margin-left: auto; justify-content: flex-end; min-width: 0; column-gap: var(--sp-2); row-gap: var(--sp-2); }
  }
  @container (max-width: 650px) {
    .gallery-toolbar { padding-inline: var(--sp-3); }
    .toolbar-info { display:none; }
    .gallery-toolbar .columns-slider { width:48px; }
  }
  .masonry-scroller {
    /* 容器宽变化时整排可能溢出，横向滚动兜底；
       纵向交给父级 overflow-y-auto 处理 */
    overflow-x: auto;
    overflow-y: visible;
    /* 四周留 2px 余量：选中的环现在收在卡面内侧不外溢，这点余量只是让最外侧那列卡
       不贴着滚动条（2026-12-29 撤掉选中投影之前，它还是给那颗投影留的） */
    padding: var(--sp-05);
  }
  /* 骨架 -> 真卡：420ms 的窗口里刚挂载的卡片淡入。类会自动摘掉，不影响后续翻页。
     时长与缓动必须和 SplashOverlay 的 splash-fade-out 一模一样：遮罩在 1->0、卡片在
     0->1，同曲线时两者之和恒等于 1，就是干净的交叉溶解；不同曲线会在中间暗一下。 */
  .masonry-grid.is-materializing :global(.media-card),
  .masonry-grid.is-materializing :global(.text-card) {
    animation: card-materialize 220ms cubic-bezier(.4, 0, .2, 1) both;
  }
  @keyframes card-materialize { from { opacity: 0; transform: scale(.99); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) {
    .masonry-grid.is-materializing :global(.media-card),
    .masonry-grid.is-materializing :global(.text-card) { animation: none; }
  }

  .masonry-grid {
    display: grid;
    /* align-items: start 防止 grid 拉伸列高 */
    align-items: start;
    /* 不再 width: max-content，让 grid 占满父级；
       repeat(n, minmax(0, 1fr)) 由 grid 平分容器宽，0 右缺口 */
  }
  .masonry-col {
    display: flex;
    flex-direction: column;
  }
  /* ComfyUI 圆形按钮：thumb 上 hover/选中时浮起的强调按钮 */
  .comfyui-open-btn {
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.5);
    z-index: 2;
  }
  /* 音频卡不再有播放角标（悬停那颗圆标已删：整张卡就是播放控件）。
     右下角那一颗是图片/视频/音频共用的「再次创作」，页脚右侧的让位由 app.css 的
     .media-card.is-cloneable 一处负责，这里不再重复第二条尺寸公式。 */
  /* 图片的淡入与 hover 放大搬到了全局 .media-card-img；这里只留卡片自身的交互约束 */
  .thumb { user-select: none; touch-action: none; flex: none; min-height: 0; }
  /* 列数滑块：精致风格 — 细轨 + 圆形 thumb + filled 进度 + hover 反馈 */
  .columns-slider {
    -webkit-appearance: none;
    appearance: none;
    /* 2026-11-11 无障碍那轮：input 自己抬到 24px 高当命中区（WCAG 2.5.8 最小 24×24——
       原来整只控件只有 4px 高，用鼠标去够等于逼人去瞄一条 4 像素的线）。
       4px 那条细轨改画在 ::-webkit-slider-runnable-track 上，视觉一寸没动。 */
    height: 24px;
    background: transparent;
    outline: none;
    cursor: pointer;
    transition: opacity 0.15s ease;
  }
  .columns-slider::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: var(--r-0);
    background: linear-gradient(
      to right,
      rgb(var(--accent-rgb)) 0%,
      rgb(var(--accent-rgb)) calc((var(--value) - 4) * 100% / 8),
      var(--ink-4) calc((var(--value) - 4) * 100% / 8),
      var(--ink-4) 100%
    );
  }
  .columns-slider:hover { opacity: 0.92; }
  .columns-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    /* 轨道 4px、thumb 14px：Chrome 把 thumb 顶边贴在轨道顶边上，(4-14)/2 才居中 */
    margin-top: calc(var(--sp-1) * -1);
    border-radius: var(--r-circle);
    background: rgb(var(--accent-rgb));
    border: 2px solid var(--ink-1);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5), 0 0 0 1px rgb(var(--accent-rgb) / 0.4);
    cursor: grab;
    transition: transform 0.15s cubic-bezier(0.2, 0.6, 0.2, 1), box-shadow 0.15s ease;
  }
  .columns-slider:hover::-webkit-slider-thumb {
    transform: scale(1.15);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6), 0 0 0 4px rgb(var(--accent-rgb) / 0.2);
  }
  .columns-slider:active::-webkit-slider-thumb {
    cursor: grabbing;
    transform: scale(1.1);
  }
  .columns-slider::-moz-range-thumb {
    width: 14px;
    height: 14px;
    border-radius: var(--r-circle);
    background: rgb(var(--accent-rgb));
    border: 2px solid var(--ink-1);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5), 0 0 0 1px rgb(var(--accent-rgb) / 0.4);
    cursor: grab;
  }
  .columns-slider::-moz-range-track {
    height: 4px;
    border-radius: var(--r-0);
    background: var(--ink-4);
  }
  /* Firefox 不跑那条 calc 渐变，已走的部分交给它自己的 progress 伪元素 */
  .columns-slider::-moz-range-progress {
    height: 4px;
    border-radius: var(--r-0);
    background: rgb(var(--accent-rgb));
  }
  .columns-slider:focus-visible::-webkit-slider-thumb {
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5), 0 0 0 4px rgb(var(--accent-rgb) / 0.35);
  }

  /* 右下角那颗「回到顶部 / 回到刚才的位置」。
     底用 --shade-2（两身同值的黑玻璃）而不是界面底：这颗永远压在缩略图上，
     界面底在浅色身是纸白，压在一张白图上就等于没有。
     图标色因此不许跟着主题翻面（同一条理由登记在 design-tokens 的 THEME_INVARIANT）：
     底板两身都是深色玻璃，字跟着浅色身变深就一起没了。最坏情况如实记着——
     纯白缩略图上 #f4f4f5 约 3.5:1，过的是非文字控件 3:1 的地板（图标不是正文）。 */
  .feed-to-top {
    position: absolute;
    right: var(--sp-4);
    bottom: var(--sp-6);
    z-index: 10;
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--ctl-md);
    height: var(--ctl-md);
    padding: 0;
    border: none;
    border-radius: var(--r-circle);
    background: var(--shade-2);
    color: #f4f4f5;
    box-shadow: 0 6px 24px var(--shade-2);
    cursor: pointer;
    /* 隐藏 = 看不见 + 点不到 + 不进 Tab：visibility 一把管掉这三件，只写 opacity 会留下
       一颗看不见却能吃点击、能吃 Tab 的控件。命中区 24×24 的底线由 --ctl-md 的 32 给。 */
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transform: translateY(var(--sp-1));
    transition: opacity 140ms ease, transform 140ms ease, box-shadow 140ms ease;
  }
  .feed-to-top.is-shown {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transform: none;
  }
  /* 浮在图上的一层玻璃能给的反馈只有高度：底板两身都是 --shade-2，
     再往深一档就没档了，再往亮一档就得新造叠加色。抬起 + 投影放大就够了。 */
  .feed-to-top.is-shown:enabled:hover {
    transform: translateY(calc(var(--sp-05) * -1));
    box-shadow: 0 var(--sp-1) var(--sp-7) var(--shade-2);
  }
  /* 焦点环走 --accent：两身同一颗亮红，压在黑玻璃上两身都看得见。
     不用 --accent-text（浅色身那颗是深红）——深红压黑玻璃正好糊进底里。 */
  .feed-to-top.is-shown:enabled:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: var(--sp-05);
  }
  /* 窄窗口（<768px）右下角已经被「查看详情」那颗占了：App.svelte 的 .drawer-toggle 是
     fixed / right 16 / bottom 24，两颗会叠在一起。这一颗抬到它头顶，中间留 --sp-3 的缝。
     开关打在 app-grid 上（class:drawer-cue-open），口径和那颗的渲染条件逐字相同。 */
  :global(.drawer-cue-open) .feed-to-top {
    bottom: calc(var(--sp-6) + var(--ctl-md) + var(--sp-3));
  }
  /* 系统开了「减弱动效」：这颗自己不演淡入和抬起（滚动那段瞬移由 behaviorFor 管） */
  @media (prefers-reduced-motion: reduce) {
    .feed-to-top {
      transition: none;
    }
  }
</style>
