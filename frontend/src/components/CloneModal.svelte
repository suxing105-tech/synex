<script lang="ts">
  /**
   * 再次创作弹窗：左边这张图，右边「工作流 + 参考位 + 提示词 + 比例/分辨率 + 生成」。
   *
   * 三条约束都是从用户角度定的：
   * 1. 提示词默认带这张图自己的（ComfyUI 写回的 → 反推的 → 空）；工作流内置那条只给按钮，
   *    因为换完参考图之后原文十有八九对不上画面。
   * 2. 参考位数量由工作流决定（LoadImage 节点数），默认全部填被点的这张图：最常见的用法
   *    就是「拿这张图再抽一张」，一次点击就能出图。
   * 3. 弹窗里不放「在 ComfyUI 中打开」：这是后台出图的入口，调试去设置页看模板 JSON。
   */
  import { get } from "svelte/store";
  import { tick, untrack } from "svelte";
  import { comfyuiApi, imagesApi } from "../lib/api";
  import { backendUrl } from "../lib/backend-url";
  import { basenameOnly, mediaSizeReadout, pixelSizeLabel } from "../lib/media-format";
  import { comfyuiStatus, stopAudio } from "../lib/stores";
  import { dismissToast, pushToast } from "../lib/toast";
  import { modalFocus } from "../lib/modal-focus";
  import { subscribeFileDrop } from "../lib/native-drop";
  import Icon from "./Icon.svelte";
  import MediaPickerModal from "./MediaPickerModal.svelte";
  import CloneCanvas from "./CloneCanvas.svelte";
  import ContextMenu, { type ContextMenuItem } from "./ContextMenu.svelte";
  import PromptSkillModal from "./PromptSkillModal.svelte";
  import CharacterPresetModal from "./CharacterPresetModal.svelte";
  import MaskEditor from "./MaskEditor.svelte";
  import OutpaintBoard from "./OutpaintBoard.svelte";
  import type { CanvasEscape } from "../lib/clone-canvas";
  import {
    apiPopFitsTwoCols, leftOnlyRoom, popAnchor,
  } from "../lib/clone-pop-anchor";
  import {
    applyCloneProgress, buildGenerateRequest, cloneApi, cloneError, cloneJob, cloneStatusLabel,
    allowsTextMode, cleanNodeTitle, controlContextLine, controlSlots, controlSummary, defaultControlValues, defaultReferences, formatTargetSize, latestReversePrompt, sceneTypeOf,
    optionGlyph, pickedRatioOption,
    promptGroupValues, modeFromRefCount, modeLabel, numberPresets, numberUnit, presetLabel, switchPair, isBoardSlot,
    primaryPromptGroup, promptGroupHint, promptPlaceholder, promptSlots, promptSourceLabel, secondaryPromptGroups,
    ratioOptionFor, ratioShape, referenceCells, referenceIssues, resolvePromptSource, shouldOfferWorkflowPrompt, slotKey, slotVisible, visibleRefCells, voiceAvatar, voiceSample, nativeLanguageOverride,
    firstFreeRefKey, mergedRefCells, openRefKinds, REF_DISPLAY_ORDER, replaceCharacterAsset,
    CLONE_SETTINGS_TAB, cloneOpen, cloneBatches, clearCloneBatches, armCloneBatchAspect, cloneOutputsOf,
    cloudApi, coinsLabel, isCloudTemplate, mentionsTags, supportsRefFamily,
    type CloudStatus,
    applyMention, caretCoordinates, mentionAddLabel, mentionChunks, mentionInsertText, mentionItems as buildMentionItems, mentionToken,
    audioModeLabel, audioModeTemplates, familyCells, isAudioTemplate, isVideoTemplate, promptGroupPlaceholder,
    workflowMenuRows, workflowDisplayName, cloudMenuGroups, AUDIO_MODE_GROUP_LABEL,
    CREATION_KIND_ORDER, CREATION_KIND_WORDS, rowsForKind, rowForKindSwitch, tallyByKind,
    referenceCounter, referenceFamilies, referenceNoun,
    REF_KIND_COUNTERS, REF_KIND_NAMES, templateDisplayName, templateMediaKind,
    WF_KIND_WORDS, WF_OUTPUT_WORDS,
    type CloneOutput, type CloneSlot, type MediaKind, type MentionItem, type MentionToken, type PromptGroup, type RefCell, type RefKind,
    type CloneJob, type CloneSources, type CloneTemplate,
  } from "../lib/clone";
  import {
    maskBadgeText, maskBaseImageUrl, maskEntryLabel, maskHeroKey as firstMaskableCell, maskModeLabel, maskPromptSummary,
    maskRequestPayload, maskableCellKeys, paintedMaskCount, promptEmptyHint, promptMayBeEmpty,
    templateAcceptsMask, type MaskEdit,
  } from "../lib/mask";
  import {
    OUTPAINT_MAX_EDGE, boardIssue, boardPads, boardReadout, boardShown, outpaintImageKey, outpaintSlots,
    outputGeometry, readBoard, writeBoard, type OutpaintBoardState,
  } from "../lib/outpaint";
  import { isUpscaleTemplate } from "../lib/upscale";
  import type { ImageSummary, ImportResponse, MediaFeedItem } from "../lib/types";
  import { errorMessage } from "../lib/reverse-prompts";
  import {
    characterPresetDefaultId,
    characterPresets,
    choosePresetAsDefault,
    loadCharacterPresets,
    presetRatioOf,
    presetToInsert,
    type CharacterPreset,
  } from "../lib/character-presets";
  import {
    KIND_WORDS, loadPromptSkills, missingMarks, missingStructure, pickSkillFor, promptSkills,
    promptSkillsApi, promptSkillSettings, setDefaultSkill, targetLanguage, TRANSLATE_WORDS,
    type OptimizeRef, type OptimizeResult, type PromptSkill, type PromptSkillKind, type TranslateResult,
  } from "../lib/prompt-skills";

  interface Props {
    open: boolean;
    /** 被点的那张图；关掉弹窗时父组件会置空，所以允许 null */
    image: MediaFeedItem | null;
    onClose: () => void;
    /** 打开设置页某个分区（没有工作流时要去导入） */
    onOpenSettings?: (tab: string) => void;
    /** 点本次产出的缩略图 → 跳到图库里那一份（图片进对比、视频进播放器，由父组件分派） */
    onOpenImage?: (id: number, kind?: string) => void;
    /**
     * 画布原型（浏览器加 ?cm_canvas=1，只在 DEV 生效）：跑完之后上半区那一格换成
     * 一个可缩放的画布，整批铺开、多轮累积。撤掉这个开关就是现在这一格一张张翻的形态，
     * 两条分支并存着比原地替换好——实拍对比过再决定要不要转正。
     */
    canvasPrototype?: boolean;
  }
  let { open, image, onClose, onOpenSettings, onOpenImage, canvasPrototype = false }: Props = $props();

  let templates = $state<CloneTemplate[]>([]);
  let templatesLoaded = $state(false);
  let templateId = $state<number | null>(null);
  const template = $derived(templates.find((t) => t.id === templateId) ?? null);

  let prompt = $state("");
  let promptOrigin = $state("");
  let promptLoading = $state(false);
  /**
   * 提示词的三个来源分开放，最后由 syncPrompt 定序：文件自带的 → 反推的 → 当初记下的。
   * 读文件那条和读来源那条是两个请求，谁先回来都行；但迟到那份绝不许盖掉用户已经敲进去的字。
   */
  let filePrompt = "";
  let reversePrompt = "";
  let promptTouched = false;
  let refs = $state<Record<string, ImageSummary | null>>({});
  /**
   * 这张图当初喂的参考图。再次创作生成过的才有；读回来之后参考位照它重摆。
   * 用两张参考做出来的画面，点开再次创作就该看到那两张，而不是让人重新选一遍。
   */
  let sources = $state<CloneSources | null>(null);
  let controls = $state<Record<string, string | number>>({});
  /**
   * 主框之外那几个附框填了什么（键 =「节点.输入」）。
   * 音色克隆那类节点要两段文字：要说的话进主框，参考音频里的原话进附框。合成一框就等于
   * 用户改台词的同时把原话冲掉，克隆出来的音色立刻不像——所以各填各的，各交各的。
   */
  let extraPrompts = $state<Record<string, string>>({});
  /**
   * 这一次生成要带的遮罩（键 = 参考位 key）。它和提示词是同一类东西：只属于这一次，
   * 不进库、不写回工作流，关掉弹窗重开就是空的。画在哪一份参考图上记在 edit.imageId 里，
   * 换图之后那份笔迹没有落点了，下面有一条 effect 负责把它清掉。
   */
  let maskEdits = $state<Record<string, MaskEdit | undefined>>({});
  /** 遮罩编辑层开着没 */
  let maskOpen = $state(false);
  /** 编辑层这一趟改的是哪一格 */
  let maskAt = $state("");
  /** 跑完之后这一格默认让给新产出；人想看遮罩圈在原图哪儿，就临时切回参考图 */
  let maskBack = $state(false);
  /** 外补画板开着没：它是又一层全屏编辑面，交代和画遮罩一样（第一下 Esc 按「取消」算） */
  let boardOpen = $state(false);
  let pickerSlot = $state<string | null>(null);
  let error = $state("");
  let submitting = $state(false);
  let jobId = $state("");
  let probing = $state(false);
  let popOpen = $state(false);
  let wfOpen = $state(false);

  /* 悬停/键盘聚焦某一张参考就放大那一张（图二那个 composer 的交互）：格子里只有 84px，
     一眼认不出是哪份素材。坐标现场量、用 fixed 摆——弹窗自己会滚，挂成绝对定位会被裁掉。
     尺寸按这份素材自己的比例算：格子是被裁成方的，放大还按方的摆，就成了「一条黑边裱一张小图」。
     比例直接从格子里那张已经解码完的 <img> 拿，不用再等一次加载；拿不到（音频、图没解码）退回竖版。
     优先朝上开（composer 在这一屏下半部），上面放不下才朝下。 */
  const ZOOM_MAX_W = 224;
  const ZOOM_MAX_H = 268;
  const ZOOM_MIN_H = 96;
  let refZoom = $state<{ src: string; label: string; file: string; style: string } | null>(null);
  function refZoomFor(
    el: HTMLElement,
    picked: { filename: string; thumbnail_url?: string | null; original_url?: string | null } | null | undefined,
    label: string,
  ) {
    if (!picked) { refZoom = null; return; }
    const img = el.querySelector("img");
    const ar = img && img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 0.75;
    let w = ZOOM_MAX_W;
    let h = w / ar;
    if (h > ZOOM_MAX_H) { h = ZOOM_MAX_H; w = h * ar; }
    if (h < ZOOM_MIN_H) { h = ZOOM_MIN_H; w = Math.min(ZOOM_MAX_W, h * ar); }
    const r = el.getBoundingClientRect();
    const left = Math.max(12, Math.min(r.left, innerWidth - w - 12));
    const roomAbove = r.top - 20;
    const above = roomAbove >= h || roomAbove >= innerHeight - r.bottom - 20;
    refZoom = {
      src: backendUrl(picked.thumbnail_url || picked.original_url || ""),
      label,
      file: picked.filename,
      style: `width:${w.toFixed(1)}px; height:${h.toFixed(1)}px; left:${left.toFixed(1)}px; `
        + (above ? `bottom:${(innerHeight - r.top + 10).toFixed(1)}px;` : `top:${(r.bottom + 10).toFixed(1)}px;`),
    };
  }
  /** 弹层顶部那一排的两个屏：本机的配方在「本地工作流」，云端的收费模型在「云端API服务」。 */
  let wfTab = $state<"local" | "cloud">("local");
  /**
   * 音色试听：正在放的那一个选项值，"" = 没在放。
   *
   * 走组件里自己那条隐藏 <audio>，不走全局 AudioEngine：那条只认后端给的 play_url，
   * 而样本是随安装包走的静态文件；更要紧的是它一响就把图库卡片的状态抢过去，
   * 试听个音色不该让右侧的音频卡片跟着变「正在播放」。
   * 两条 <audio> 用 bind:this 拿到（和 AudioEngine 一个口径）。它们只许在事件回调和
   * untrack 里读写：试听开关一读它们就进依赖表，下面那条 effect 会在「刚点起播放」
   * 那一次重跑里自己把声音停掉。
   */
  let hearingVoice = $state("");
  let sampleEl = $state<HTMLAudioElement | null>(null);
  /** 左边那张音频卡自带的播放器：同一时刻只准有一个声音在响。 */
  let heroEl = $state<HTMLAudioElement | null>(null);
  /** 一次只让一条删除在飞：删完要重读列表，中途再点会去删已经不存在的 id。 */
  let wfDeleting = $state(false);
  let workflowLoading = $state(false);
  let wfInput = $state<HTMLInputElement | null>(null);

  /* ── @ 引用素材：提示词里打 @ 弹出参考图菜单，选完把 @图片N 插回正文。 */
  let promptEl = $state<HTMLTextAreaElement | null>(null);
  /** 提示词背后的文字镜像：@图片N 的高亮画在这里，textarea 自己把字涂透明 */
  let promptBg = $state<HTMLDivElement | null>(null);
  let mentionOpen = $state(false);
  let mentionQuery = $state("");
  let mentionAt = $state<MentionToken | null>(null);
  let mentionIndex = $state(0);
  let mentionBox = $state({ left: 0, top: 0 });
  /** 从 @ 菜单点「再挂一张」时记住落在哪个参考位，图挑好了顺手把标签插回提示词 */
  let mentionPickKey = $state<string | null>(null);

  const job = $derived.by<CloneJob | null>(() => {
    const current = $cloneJob;
    if (!current.active || !current.state) return null;
    // 只认自己这次的任务；没提交过时，允许接管一个还在跑的任务
    if (jobId) return current.job_id === jobId ? current : null;
    return current.running ? current : null;
  });
  const busy = $derived(Boolean(job && job.running));
  const done = $derived(Boolean(job && job.state === "done"));
  /** 云端跑挂了但产物还取得回来：给一颗明确的出口，而不是留一句死错误。 */
  const refetchable = $derived(Boolean(
    job && job.recoverable && job.task_row_id
    && (job.state === "error" || job.state === "cancelled"),
  ));
  const workflowPrompt = $derived(template?.default_prompt ?? "");
  const cells = $derived(referenceCells(template));

  /** 点开这张卡的是哪一族：图片 / 视频 / 音频。决定素材默认落哪一格与产出怎么称呼。 */
  const cardKind = $derived<RefKind>(
    image?.kind === "video" ? "video" : image?.kind === "audio" ? "audio" : "image",
  );
  /** 叙述这一份素材的量词 + 名词：「这张视频」「这段音频」别统称成图。 */
  const cardLabel = $derived(
    cardKind === "video" ? "这条视频" : cardKind === "audio" ? "这段音频" : "这张图",
  );
  const isVideoWf = $derived(isVideoTemplate(template));
  // 弹窗的行为跟工作流走，不跟卡片走：在图片卡上换成音频工作流，
  // @ 引用也不该突然开始插 H3 的尖括号标签。
  const mediaKind = $derived<MediaKind>(templateMediaKind(template));
  const paramsLabel = $derived(mediaKind === "audio" ? "音频参数" : "画面参数");
  /* ── 云端那三条 API ─────────────────────────────────────────────────
     可用性只在开弹窗与打开工作流菜单时读一次：它管的是「这一行现在点不动，差点什么」，
     不是要盯着的进度。读不到就当不知道（不置灰、不报原因）——提交那一关后端会拦，
     误灰一条其实能用的 API 比放行更糟。 */
  let cloudStatus = $state<CloudStatus | null>(null);
  let refetching = $state(false);
  const isCloud = $derived(isCloudTemplate(template));
  const cloudReason = $derived(
    cloudStatus && !cloudStatus.availability?.available
      ? cloudStatus.availability?.reason || "云端现在还不能用"
      : "",
  );
  /** 被点那一族这条 API 根本不吃：说清没放进去，这句挂在卡的悬停提示里。 */
  const cardFamilyNote = $derived(
    isCloud && cells.length > 0 && !supportsRefFamily(template, cardKind)
      ? `这条云端 API 不吃${REF_KIND_NAMES[cardKind]}参考，${cardLabel}没放进去。要喂素材就点下面的参考位。`
      : "",
  );
  /* ── 遮罩：这份工作流里有没有能画遮罩的参考位 ────────────────────────────
     云端模板走的是另一套 API，吃不了一份本地透明 PNG，先排除。
     能画的那一格（一般就是图片1）占住左边大图：画遮罩必须看得见自己涂在哪儿，
     所以大图跟着那一格走，不跟着卡走。默认那一格里摆的就是被点的这张卡（2026-11-29
     起参考位不再带当初的来源），用户换过素材之后它才是另一份——那时大图跟着换过去才对。 */
  const maskTemplate = $derived(templateAcceptsMask(template) && !isCloud);
  const maskCellKey = $derived(maskTemplate ? firstMaskableCell(template) : "");
  const maskCell = $derived(cells.find((cell) => cell.key === maskCellKey) ?? null);
  const maskRef = $derived(maskCellKey ? refs[maskCellKey] ?? null : null);
  /* 底图要按参考图的真实分辨率要：列表给的 original_url 是 feed 用的 ?max=1024 预览，
     拿它当底图就是在小图上画大笔——导出后后端还要把遮罩拉回原图尺寸贴上去，
     涂出来的一条会变成两倍粗、四倍面积，涂的位置和改的位置对不上。 */
  const maskSrc = $derived(
    maskRef
      ? backendUrl(maskBaseImageUrl(
          maskRef.original_url || maskRef.thumbnail_url || "", maskRef.width || 0, maskRef.height || 0))
      : "",
  );
  const maskHere = $derived(maskCellKey ? maskEdits[maskCellKey] : undefined);
  /** 「提示词留空会走移除」这句话是工作流自己写的（槽位 empty_hint），前端不替它编 */
  const maskHint = $derived(promptEmptyHint(template));
  const maskModeNow = $derived(maskModeLabel(prompt));
  const maskPromptEcho = $derived(maskPromptSummary(prompt));
  /* ── 外补画板：这份工作流是不是「往四边补画面」那一类 ──────────────────────
     后端在槽位上点名 ui="board" 才算，六颗不齐它自己就拒装（clone_templates.BOARD_INPUTS 同一道闸），
     所以前端这儿不用再防「半条画板」——认不出来就老老实实当普通数字框用。
     画板补的是这份工作流第一颗图片槽位里的图，大图那一格也必须摆这一份，否则拖的是这张、补的是那张。 */
  const boardSlots = $derived(outpaintSlots(template));
  const boardKey = $derived(boardSlots ? outpaintImageKey(template) : "");
  const boardCell = $derived(cells.find((cell) => cell.key === boardKey) ?? null);
  const boardRef = $derived(boardKey ? refs[boardKey] ?? null : null);
  /* 底图按源图分辨率取（借 maskBaseImageUrl 那颗，它管的就是「把 max 档位抬回原图」这一件事）：
     列表给的 original_url 是 feed 用的 ?max=1024 预览，在预览图上量边界，看着差几像素其实差几十。 */
  const boardSrc = $derived(
    boardRef
      ? backendUrl(maskBaseImageUrl(
          boardRef.original_url || boardRef.thumbnail_url || "", boardRef.width || 0, boardRef.height || 0))
      : "",
  );
  /** 四边的百分比按哪张图算：源图真实宽高，不是地址里那个 max 档位压出来的尺寸 */
  const boardSize = $derived({ w: boardRef?.width ?? 0, h: boardRef?.height ?? 0 });
  /** 六颗现在的值从 controls 现读：画板保存、参数弹层、回出厂因此共用同一份事实，没有第二份状态 */
  const boardState = $derived(boardSlots ? readBoard(boardSlots, controls) : null);
  /** 拦生成那句话（四边全空）。null = 能生成。画板底部说的就是这一句，两处不会各讲一套。 */
  const boardBlock = $derived(boardState ? boardIssue(boardState, boardSize) : null);
  const boardNote = $derived.by(() => {
    const state = boardState;
    if (!state) return "";
    if (!(boardSize.w > 0) || !(boardSize.h > 0)) return "打开画板，在画面上把要补的方向拖开";
    const out = outputGeometry(boardPads(state, boardSize), boardSize);
    // 读数走 boardShown：controls 里那四颗是「填之前的数」，凑完比例真会补的是另一份
    return boardReadout(state.unit, boardShown(state, boardSize)) + " · 成图 " + out.w + "×" + out.h
      + (out.scaled ? "（最长边超 " + OUTPAINT_MAX_EDGE + "，整张等比压回）" : "");
  });
  /** 保存画板：换一整个新对象回去，$state 才认这次改动；写的仍是单位值，像素只活在画板上 */
  function commitBoard(next: OutpaintBoardState) {
    const slots = boardSlots;
    if (!slots) return;
    const nextControls = { ...controls };
    writeBoard(slots, nextControls, next);
    controls = nextControls;
  }

  /** 撤掉大图这一格的遮罩。连键一起删——留一个空键会让下面那条清理误判成「图换了」 */
  function clearMaskHere() {
    if (!maskCellKey) return;
    const next = { ...maskEdits };
    delete next[maskCellKey];
    maskEdits = next;
  }

  $effect(() => {
    // 生成中不许还盖着编辑层：那整块地方要让给等待台
    if (busy && maskOpen) maskOpen = false;
    // 画板同一件事：那一整块地方要让给等待台
    if (busy && boardOpen) boardOpen = false;
    // 「回看参考图」只是这批产出的临时对照，产出没了（下一批开跑）就自动还回去
    if (!done) maskBack = false;
  });

  $effect(() => {
    // 换参考图 / 换工作流就把对不上的遮罩清掉：遮罩是画在某一张图上的坐标，图一换
    // 那些笔迹就没有落点，留着等于悄悄拿旧图的范围去改新图。
    // maskEdits 走 untrack：这里只需要跟着「图和模板变了没有」动，自己写自己不该再转一圈。
    const paintable = new Set(maskTemplate ? maskableCellKeys(template) : []);
    const edits = untrack(() => maskEdits);
    const dropped = Object.keys(edits).filter((key) => {
      const edit = edits[key];
      if (!edit) return false;
      const picked = refs[key];
      return !(picked && paintable.has(key) && edit.imageId === picked.id);
    });
    if (!dropped.length) return;
    const next = { ...edits };
    for (const key of dropped) delete next[key];
    maskEdits = next;
    if (dropped.includes(maskAt)) maskOpen = false;
    pushToast(`换了参考图，${dropped.length} 格上画的遮罩跟着清了——遮罩是画在图上的，换图不认。`);
  });
  /** 一族一行。只有图片一族时，参考区与图片再次创作的版面一字不差。 */
  const imageCells = $derived(familyCells(cells, "image"));
  const audioCells = $derived(familyCells(cells, "audio"));
  const videoCells = $derived(familyCells(cells, "video"));
  const families = $derived(referenceFamilies(template));
  /** 「参考图 / 参考素材」与「张 / 份」：三族混在一起时别再一口一个「这张图」。 */
  const refNoun = $derived(referenceNoun(template));
  const refCounter = $derived(referenceCounter(template));
  /**
   * 音频弹窗顶上那排模式按钮：出声音的工作流有几条就有几种出声方式（参考音色 /
   * 音色描述 / 指定音色）。它们各是不同模型的另一份工作流，所以点按钮走的是换模板
   * 那条现成的路——参考位、参数、附框全按新那条重摆，台词留着不冲。
   * 只有一条时不摆：一颗按钮的开关不是模式选择，是噪音。
   */
  const audioModes = $derived(isAudioTemplate(template) ? audioModeTemplates(templates) : []);
  /**
   * 「切换工作流」那一列：图片、视频各列各的，音频那几条收成一条「闪寻音频生成」。
   * 三种出声方式已经有弹窗顶上那排按钮了，清单里再列三条就是让人在两个地方选同一件事。
   */
  const wfRows = $derived(workflowMenuRows(templates, templateId));
  /**
   * 这一屏在产出哪一族——**跟着挂上的那份工作流走，不另开一个状态**：底部那颗写着「图片」、
   * 实际却挂着出声音的配方，是最难查的一种不一致（弹窗的行为本来就跟工作流走，不跟卡片走）。
   * 一条都没挂上时按被点的那张卡说，至少那颗 pill 不会空着。
   */
  const pickedKind = $derived<MediaKind>(template ? templateMediaKind(template) : cardKind);
  /** 三族各铺了几条路（本机几份 / 云端几条）。行末那串小字 2026-11-10 撤了，这数只在悬停提示里说。 */
  const kindTally = $derived(tallyByKind(wfRows, templates));
  /** 「创作类型」那层弹层。与工作流、参数那两层互斥——同一次屏幕上只可能有一层。 */
  let kindPop = $state(false);
  /** 三族的图标。音频用波形：这三条是 TTS 说话，不是做音乐。 */
  const KIND_ICONS: Record<MediaKind, string> = { image: "image", video: "video", audio: "wave" };
  /** 折叠那行悬浮说清它管的是哪三种方式——清单里看不到名字，总得在这儿报到。 */
  const wfGroupTitle = $derived(
    `三种出声方式在弹窗顶上切换：${audioModeTemplates(templates).map((item) => audioModeLabel(item.name)).join(" / ")}`,
  );
  /** 普通一行：名字之外报出片还是出图、几个节点几个参数，跟折叠那行同一套口径。 */
  function wfRowTitle(row: (typeof wfRows)[number]): string {
    const item = templates.find((t) => t.id === row.targetId);
    if (!item) return row.label;
    if (isCloudTemplate(item)) {
      // 云端没有「节点」这件事，报节点数是把本机的口径硬套过去。
      const bits = [row.label, WF_OUTPUT_WORDS[row.kind], "云端收费模型 · 出一次扣 RH币"];
      if (item.cloud?.verified === false) bits.push("端点还没实测过，第一次先拿最便宜的试");
      if (cloudReason) bits.push(`现在点不动：${cloudReason}`);
      bits.push("行末的 X 只是把它从清单里去掉，设置 → 模型API配置里能恢复回来");
      return bits.join(" · ");
    }
    return `${row.label} · ${WF_OUTPUT_WORDS[row.kind]} · ${item.node_count} 个节点 · ${item.control_count} 个参数`;
  }
  /** 菜单这一行对应库里哪一条（折叠那行只可能是本机那三条音频）。 */
  function rowTemplate(row: (typeof wfRows)[number]): CloneTemplate | null {
    return templates.find((item) => item.id === row.targetId) ?? null;
  }
  function rowIsCloud(row: (typeof wfRows)[number]): boolean {
    return isCloudTemplate(rowTemplate(row));
  }
  /** 账号没配 / Key 没填 / 总开关关着：这一行现在点下去只会拿到一句错误，所以先灰掉。 */
  function rowBlocked(row: (typeof wfRows)[number]): boolean {
    return rowIsCloud(row) && Boolean(cloudReason);
  }
  /** 「待实测」：端点或字段还没在真账号上跑通过，画面上就得说实话。 */
  function rowUnverified(row: (typeof wfRows)[number]): boolean {
    return isCloudTemplate(rowTemplate(row)) && rowTemplate(row)?.cloud?.verified === false;
  }
  /**
   * 这一屏摆哪几行：本机的配方与云端的 API 分两屏，不再混在一份清单里。
   * 混着摆的时候六行里其实只有两条路，眼睛得先替人做一遍分类。
   */
  const popRows = $derived(
    rowsForKind(wfRows, pickedKind).filter((row) => rowIsCloud(row) === (wfTab === "cloud")),
  );
  /**
   * 后端按家报的那份 Key 状态。查不到这一家时当作「还配着」：一家都不藏（老后端、或这一眼
   * 没读到）。藏错一家是切掉一条其实能用的路，比多摆一家点不动的更糟。
   */
  const cloudVendors = $derived(cloudStatus?.vendors ?? []);
  function vendorKeyed(key: string): boolean {
    const hit = cloudVendors.find((item) => item.provider === key);
    return hit ? hit.available : true;
  }
  /**
   * API 那一屏的左列：一家服务商一行，右列摆它报的那些模型（2026-11-04 苏醒给的图二版式）。
   * 只有后端标了 is_cloud 的条目会进来，所以这一屏不可能摆出一家假服务商。
   * 再筛一道 Key（2026-11-16 苏醒：「API key 清除时，这里不显示」）：Key 清掉的那一家从这一屏
   * 消失，但它那条工作流没被删、Key 重新保存就回来。少了一家就是少了一家，不另外说一句
   * （2026-11-17 苏醒：「任何厂商删掉了就删掉了，不要显示」）。
   */
  const apiGroupsAll = $derived(cloudMenuGroups(rowsForKind(wfRows, pickedKind).filter((row) => rowIsCloud(row)), templates));
  const apiGroups = $derived(apiGroupsAll.filter((group) => vendorKeyed(group.key)));
  /** 「API」那颗后面的条数：只数现在真摆得出来的行，藏掉的那几家不该还算数。 */
  const cloudRowCount = $derived(apiGroups.reduce((sum, group) => sum + group.rows.length, 0));
  /** 指针停在哪家：悬停或点左列换它。没停过时回落到第一家；一家都没装时整块不画，走下面那句空态。 */
  let apiVendor = $state("");
  const apiActive = $derived(apiGroups.find((group) => group.key === apiVendor) ?? apiGroups[0] ?? null);
  /** 「已实测」只说后端明说 verified=true 的那几条；没说过的一句都不讲。 */
  function rowVerified(row: (typeof wfRows)[number]): boolean {
    return isCloudTemplate(rowTemplate(row)) && rowTemplate(row)?.cloud?.verified === true;
  }
  /**
   * 打开弹层：当前挂的是云端就开在「云端API服务」屏，是本机的就开在「本地工作流」屏。
   * 每次打开重读一次云端状态（Key 可能刚在设置里填过），读失败不置灰——
   * 读不到不等于云端坏了，真点下去再报错。
   */
  function toggleWorkflowPop() {
    // 展开之前照当下的盒子再量一次锚点：RO 只看得到面板自己的宽高，旁边那颗胶囊的名字变长
    // 把这一颗推左右时它不响，量到的还是旧余量。
    measurePops();
    wfOpen = !wfOpen;
    if (!wfOpen) return;
    popOpen = false;
    kindPop = false;
    wfTab = isCloud ? "cloud" : "local";
    void loadCloudStatus();
  }
  /** 这条工作流一个参考位都不吃时该说一句什么：不摆进版面，挂到卡的悬停提示上。 */
  const noRefNote = $derived(
    mediaKind === "audio"
      ? "这一种不用参考音频：想要什么样的声音写在下面的文字格与参数里。"
      : "这份工作流不需要参考素材，写好提示词就能出。",
  );
  /** 主框下面还要多摆几个框（参考音频的原话那种）。没有就一个都不摆。 */
  const secondaryGroups = $derived(secondaryPromptGroups(template));
  /**
   * 提示词框下面不再摆那行灰字（2026-11-04 苏醒：「这种小字提示也删掉」）。提示词来源挂到框的
   * title 上：鼠标悬停才说，版面不占。没有来源可说时不给 title，让框自己的 placeholder
   * （@ 可以引用哪份素材）照常显示。
   */
  const promptFoot = $derived(promptLoading ? "正在读这张图的提示词…" : promptOrigin);
  /**
   * 卡底那几行灰字合并成的一句提示，挂在 composer 卡的 title 上（2026-11-04 苏醒：「这种小字提示
   * 也删掉」）。被点那一族没被这条工作流吃进去、这条工作流本来不吃参考——命中哪个说哪个；
   * 版面不占，悬停才看得到。
   *
   * 「当初那几张参考图丢了」「没找到当初用的参考图，先放了它自己」那两句一起删了（2026-11-29）：
   * 参考位不再照来源记录摆，没打算用那些图，就不该反过来为它们解释一句。
   */
  const composerNote = $derived(cells.length === 0 ? noRefNote : cardFamilyNote);
  const refCount = $derived(cells.filter((cell) => refs[cell.key]).length);
  // 生成方式是参考素材数量的函数，不是一个开关：0 份文生 / 1 份单参考 / 2 份以上多参考。
  const mode = $derived(modeFromRefCount(refCount));
  const canText = $derived(allowsTextMode(template));
  const issues = $derived(referenceIssues(template, refs, canText));
  /**
   * 参考区是一行，不是一族一行：三族各排一行时，用户看到的是三块互不相干的东西，
   * 加一份素材得先判断「这算哪一块」；合成一行之后它就是一个参考列表，末尾一颗「+ 参考」。
   * 排布按 REF_DISPLAY_ORDER（图片 → 视频 → 音频），跟 H3 把参考摆进上下文的顺序一个说法。
   *
   * 只有一族（图片再次创作）时仍走原来的 visibleRefCells：已填的 + 一颗「+ 参考」，
   * 版面、可访问名、悬浮说明与图片再次创作一字不差。
   */
  const singleFamily = $derived(families.length <= 1);
  const onlyFamily = $derived<RefKind>(families[0] ?? "image");
  const rowCells = $derived.by<{ kind: RefKind; cell: RefCell }[]>(() =>
    singleFamily
      ? visibleRefCells(familyCells(cells, onlyFamily), refs).map((cell) => ({ kind: onlyFamily, cell }))
      : mergedRefCells(cells, refs).map((cell) => ({ kind: (cell.kind ?? "image") as RefKind, cell })),
  );
  /** 还有空位的族：那颗「+ 参考」点不点得动、素材选择器给哪几个族 tab，全看它。 */
  const openKinds = $derived(openRefKinds(cells, refs));
  /**
   * 左边那一摞实际摆几块：格子（已填的 + 单族时那颗空格子）+ 那颗不绑族的「+ 参考」。
   *
   * 叠放的错位量、悬停时摊开多少，CSS 自己数不到 DOM，全从这一个数算出来。
   */
  const stackCount = $derived(rowCells.length + (!singleFamily && openKinds.length ? 1 : 0));
  /* 每张照片露多少、悬停再多露一点那两个数撤了（2026-11-10 参考改回横排）：横排不叠，用不着算露多少。 */
  /** 这一族最多吃几份：悬浮说明按族报上限，各族不互相借量词。 */
  function familyTotal(kind: RefKind): number {
    return kind === "audio" ? audioCells.length : kind === "video" ? videoCells.length : imageCells.length;
  }
  // 视频工作流插的是 H3 原生标签（<Picture 1>），图片工作流仍插 @图片1，一条老规矩都没动。
  const mentionOptions = $derived(mentionOpen ? buildMentionItems(cells, refs, mentionQuery, mediaKind, isCloud) : []);
  /**
   * 素材选择器：绑到某一格（替换、@ 菜单、图片再次创作那颗「+」）时只列那一族，标题写死那一族；
   * 点合并行里那颗不绑族的「+ 参考」时几族一起列，标题跟着当前挑的族走。
   */
  const ADD_ANY = "*";
  const pickerCell = $derived(cells.find((cell) => cell.key === pickerSlot) ?? null);
  const pickerKind = $derived<RefKind>(pickerCell?.kind ?? openKinds[0] ?? "image");
  const pickerKinds = $derived<RefKind[]>(pickerCell ? [pickerCell.kind ?? "image"] : openKinds);
  const PICKER_TITLES: Record<RefKind, string> = {
    image: "选一张参考图", audio: "选一段参考音频", video: "选一条参考视频",
  };
  /** 绑格子才有固定称呼；不绑族时留空，让选择器按当前挑的族自己拼标题。 */
  const pickerTitle = $derived(pickerCell ? PICKER_TITLES[pickerCell.kind ?? "image"] : "");

  /**
   * 整块参考区的可访问名。合并成一行之后它管的是这一整块，不再一族一个分组：
   * 「（单图编辑）」这半句仍挂在这儿——生成方式不是开关，是参考素材数量的函数。
   */
  const rowAria = $derived(`${refNoun}（${modeLabel(mode, mediaKind)}）`);

  /** 「添加图片1参考图」保持图片再次创作的原话；音频/视频不硬套「参考图」这三个字。 */
  function addLabel(kind: RefKind, label: string): string {
    return kind === "image" ? `添加${label}参考图` : `添加${label}`;
  }
  /** 单族那一格的悬浮说明：说清这一族最多吃几份。 */
  function addTitle(kind: RefKind): string {
    const total = familyTotal(kind);
    if (kind === "image") return `再加一张参考图（这份工作流最多吃 ${total} 张）`;
    return `再加一份参考${REF_KIND_NAMES[kind]}（这份工作流最多吃 ${total} ${REF_KIND_COUNTERS[kind]}）`;
  }
  /** 那颗不绑族的「+ 参考」要一次说清各族上限，否则用户以为只能往里加图片。 */
  const addAnyTitle = $derived(
    `再加一份参考素材（这份工作流最多吃 ${REF_DISPLAY_ORDER
      .filter((kind) => familyTotal(kind) > 0)
      .map((kind) => `${familyTotal(kind)} ${REF_KIND_COUNTERS[kind]}${REF_KIND_NAMES[kind]}`)
      .join(" / ")}）`,
  );
  // 参数面板：combo 走带方框的比例网格，数值走档位 + 自定义输入。
  // 面板只画「现在活着」的那几颗：比例选到自定义宽高时宽高两个框进来、百万像素出去（那条分支里
  // 节点不看它），换回任何一个比例就反过来。藏起来的控件不进面板、不进胶囊、也不参与算尺寸。
  // 画板那六颗不进面板：四边要在画面上拖着看，六个数字框既说不出方向、又会和画板各说一套
  // （同一件事在 controlSummary 和 visibleControlSlots 那儿也挡了，别只挡这一处）。
  const selectSlots = $derived(
    controlSlots(template).filter(
      (slot) => slot.kind === "select" && slotVisible(template, slot, controls) && !isBoardSlot(slot),
    ),
  );
  const numberSlots = $derived(
    controlSlots(template).filter(
      (slot) => slot.kind !== "select" && slotVisible(template, slot, controls) && !isBoardSlot(slot),
    ),
  );
  const hasParams = $derived(selectSlots.length + numberSlots.length > 0);
  /**
   * 底部胶囊上那颗小脸：当前参数里第一个「认得出是谁」的音色。语种、比例那类选项
   * voiceAvatar 直接返回 null，不会被误配；换成模型自带的其它音色时这颗自然消失。
   */
  const pickedFace = $derived(selectSlots.map((slot) => voiceAvatar(String(controls[slotKey(slot)] ?? ""))).find(Boolean) ?? "");
  /**
   * 时长走滑块，不走档位按钮：「几秒」是连续量，点 5/8/10/12/15 像在猜，
   * 拖到几秒就是几秒。区间 3–15 秒（苏醒点名），同时不越过工作流自己给的上下限。
   */
  const DURATION_MIN = 3;
  const DURATION_MAX = 15;
  function isDurationSlot(slot: CloneSlot): boolean {
    return /时长|duration/i.test(slot.label) || numberUnit(slot) === "秒";
  }
  function durationRange(slot: CloneSlot): [number, number] {
    const lo = Math.max(DURATION_MIN, Math.ceil(slot.min ?? DURATION_MIN));
    const hi = Math.min(DURATION_MAX, Math.floor(slot.max ?? DURATION_MAX));
    return hi > lo ? [lo, hi] : [DURATION_MIN, DURATION_MAX];
  }
  /**
   * 该画滑块的颗：时长（连续量，点档位像在猜），加上工作流自己点名要滑块的
   * （后端给的 slider，比如「武打速度」1–6 档）。
   * 点名那颗不吃 presets：既然要拖，就别再摆一排按钮跟她抢同一件事；
   * 上下限也只认槽位写的 min/max，不像时长那样再套一层 3–15 的常识——
   * 人家是 1–6，凭什么按秒数的经验改它的量程。没给量程就不画滑块，退回数字框。
   */
  function isSliderSlot(slot: CloneSlot): boolean {
    if (slot.slider) {
      const lo = Math.floor(Number(slot.min));
      const hi = Math.ceil(Number(slot.max));
      return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
    }
    return isDurationSlot(slot);
  }
  function sliderRange(slot: CloneSlot): [number, number] {
    if (!slot.slider) return durationRange(slot);
    return [Math.floor(Number(slot.min)), Math.ceil(Number(slot.max))];
  }
  function sliderStep(slot: CloneSlot): number {
    const step = Number(slot.step);
    return slot.slider && Number.isFinite(step) && step > 0 ? step : 1;
  }
  /** 滑块只画落在区间里的值：数字框里刚敲了个 90，滑块就该顶到最右而不是消失。 */
  function slideValue(value: string | number | undefined, range: [number, number]): number {
    return Math.min(range[1], Math.max(range[0], Number(value) || range[0]));
  }
  const summary = $derived(controlSummary(template, controls));
  /**
   * 产出清单：后端给了 outputs 就照它画（视频的海报帧地址不是 /api/images/{id}/file，
   * 前端硬拼必然拼错）；老后端只回 image_ids 时退回原来的拼法，图片和以前一样。
   */
  const outputChips = $derived.by<CloneOutput[]>(() => (done ? cloneOutputsOf(job) : []));

  /**
   * 顶部这一格是一条「舞台」，三种状态轮流占（2026-11-04 苏醒照图：「在生成中的状态，做一个
   * 交互动画，生成后，这里展示新生成的内容」）。以前生成中它仍摆着那张静止的旧图，唯一的动静
   * 是底栏那颗按钮在转——等十分钟的人盯着一张不会变的图，只会以为卡死了。
   */
  /** 本机与云端发的是同一组状态，各有一句 message（clone_jobs 与 cloud/engine 同一口径）。 */
  const STAGES = [
    { state: "uploading", word: "上传素材", percent: 14 },
    { state: "queued", word: "提交配方", percent: 34 },
    { state: "running", word: "正在生成", percent: 76 },
    { state: "downloading", word: "收进图库", percent: 92 },
  ];
  const stageIndex = $derived(STAGES.findIndex((s) => s.state === job?.state));
  /**
   * 那条只承诺「走到哪一档」，不承诺百分比：ComfyUI 不给整条工作流的剩余时间，
   * 编一条会自己往前爬的假百分比比诚实的台阶更坏。跑完补满 100。
   */
  const stagePercent = $derived(done ? 100 : stageIndex >= 0 ? STAGES[stageIndex].percent : busy ? 6 : 0);
  /** 舞台上一句话照后端那句 message：本机与云端说的不是一回事，这里不自己拼。 */
  const stageLine = $derived(job?.message || (busy ? "正在准备…" : ""));
  /**
   * 已经等了多久：后端的 elapsed 只在状态切换那一刻推一次，中间不推，照它显示就是数字不动——
   * 那正是「以为卡死了」的成因。所以本地起一条秒表，起点用后端给的 elapsed 校准。
   */
  let waited = $state(0);
  $effect(() => {
    if (!busy) { waited = 0; return; }
    const anchorAt = Date.now() - untrack(() => Math.max(0, job?.elapsed ?? 0)) * 1000;
    const stepWait = () => { waited = Math.max(0, Math.floor((Date.now() - anchorAt) / 1000)); };
    stepWait();
    const timer = window.setInterval(stepWait, 1000);
    return () => window.clearInterval(timer);
  });
  function waitedLabel(sec: number): string {
    const m = Math.floor(sec / 60);
    return m ? `${m} 分 ${sec % 60} 秒` : `${sec} 秒`;
  }
  /** 舞台底图还是被点的这份素材（虚化着）：等待也看得见在等的是谁。音频没有可虚化的画面，宁可空着。 */
  const stageGhost = $derived(
    image && image.kind !== "audio" ? backendUrl(image.original_url || image.thumbnail_url || "") : "",
  );
  /**
   * 等待这一格的形状 = 将要出来的那一份的形状（2026-11-11 苏醒：「明明选了 16:9 的比例，
   * 但是左边的展示却是 9:16 的展示」）。以前它写死成 min(100%, 620px) × --cm-hero-h，
   * 1080 那一档就是一块竖板：选了横比例的人等的是竖的，跑完「唰」地变横。底图（被点的素材）
   * 该被这一格裁成产出该有的样子，不该反过来由它定形状。
   * 认不出比例（配方里没有认得出宽高的参数）就不加 class，仍旧走写死那一档——那是「不知道」，
   * 不拿一个猜的形状冒充答案。
   */
  /**
   * 这一批要出的画面比例：画面参数里那颗认得出宽高的。取数收在 lib/clone.ts 的 pickedRatioOption，
   * 与「这次会出多大」吃同一颗——两处各挑各的，等待台的形状和报的尺寸就会各说一套。
   */
  const batchAspectOption = $derived(pickedRatioOption(template, controls));
  const stageAspect = $derived(ratioShape(batchAspectOption ?? "").ratio);

  /**
   * 跑完这一格让给刚出来的那一份：多份产出时 heroOut 记着人在看第几份，
   * 提交下一批时清空——旧那批已经不是「刚生成的」了。
   */
  let heroOut = $state<number | null>(null);
  /**
   * 画布上的批次：跑完一批封存一条，最新那条排最前面，旧的变淡。
   * 封存点不在这里，在 lib/clone.ts 的 applyCloneProgress——WS 推进度、重开弹窗接手、
   * 云端「取回来」补的那批全走那一个函数，挂在这里就得三条链路各写一遍。
   */
  const canvasBatches = $derived($cloneBatches);
  /** 画布放大态下 Esc 先退回全览。相机归画布管，这里只拿一个「还在放大吗 / 退回」。 */
  let canvasEscape = $state<CanvasEscape | null>(null);
  const heroOutput = $derived.by<CloneOutput | null>(() => {
    if (!done || !outputChips.length) return null;
    return outputChips.find((o) => o.id === heroOut) ?? outputChips[0];
  });
  const heroOutIndex = $derived(heroOutput ? outputChips.findIndex((o) => o.id === heroOutput.id) : -1);
  /* 展示图下面那行名字跟着这一格真正摆的东西走：跑完报刚出来的那份，还没跑报手上这份。生成中不报——
     那一格是等待台，报文件名等于骗人说图已经出来了。 */
  /** 产出与参考图抢同一格：maskBack 只在这批产出还在时有效，切回去看一眼再切回来。
     必须排在 heroOutput 之后：const 在声明前连闭包里都不许引用。 */
  const heroShowsOutput = $derived(Boolean(heroOutput) && !maskBack);
  const heroCaption = $derived.by(() => {
    if (heroShowsOutput) return heroOutput?.filename ?? "";
    if (busy) return "";
    // 遮罩工作流这一格摆的是参考位里那一份（默认＝被点的卡，换过素材就不是）：名字跟着画面报
    if (maskTemplate) return maskRef?.filename ?? "";
    return image?.filename ?? "";
  });
  /**
   * 主图下面那一行的「这一份有多大」，只吃这一格真正摆着的那一份。
   *
   * 同一格落了苏醒两条批注：先是「图片生成完毕，这里也要有图片尺寸信息」——那一版把计划值
   * 换成后端从库里回读的实测宽高（出图链路里节点自己还要按倍数取整、放大链再乘一次，
   * 计划值冒充实测值是假话）；这一轮又是「缩略图点击再次创作进来，这里也要有尺寸信息…
   * 视频增加一个时长信息」。所以这一格不再是「出片之后才有数」，而是跟着正在摆的这一份走：
   * 产出报产出的，手上的素材报素材的，遮罩工作流摆的是参考位那一份就报那一份。
   * 音频只报时长：库里那两列是波形画布尺寸（840×360），报成这段音频的尺寸是骗人的。
   */
  const heroItem = $derived.by<{
    kind: string; width: number | null; height: number | null; seconds: number | null;
  } | null>(() => {
    if (busy) return null; // 等待台不报还没有的东西：和上面那行文件名同一条理由
    if (heroShowsOutput) {
      const out = heroOutput;
      return out
        ? { kind: String(out.kind), width: out.width ?? null, height: out.height ?? null, seconds: out.duration_seconds ?? null }
        : null;
    }
    const src = maskTemplate ? maskRef : image;
    return src
      ? { kind: String(src.kind), width: src.width ?? null, height: src.height ?? null, seconds: src.duration_seconds ?? null }
      : null;
  });
  /** 眼前这一份的真实宽高（不含时长）：下面拿它和「将生成」比对，数一样就不报第二遍。 */
  const heroRealDims = $derived(heroItem && heroItem.kind !== "audio"
    ? pixelSizeLabel(heroItem.width, heroItem.height)
    : "");
  /** 那一行的读数：时长在前、尺寸在后，和卡片页脚同一排法（见 mediaSizeReadout）。 */
  const heroRealSize = $derived(mediaSizeReadout({
    kind: heroItem?.kind ?? "",
    width: heroItem?.width ?? null,
    height: heroItem?.height ?? null,
    durationSeconds: heroItem?.seconds ?? null,
  }));
  /** 给 tooltip 与读屏的那半句：只有尺寸时说「尺寸」，带上时长就说全。 */
  const heroRealWords = $derived(heroItem && heroItem.kind !== "image" ? "时长与尺寸" : "尺寸");
  /**
   * 「这么点下去会出多大」：只在还没出片时算，且和眼前这一份一样大就不再报第二遍。
   * 这颗要留着（2026-11-12 苏醒：选完比例和分辨率看不见将要出的尺寸），但它和上面那颗
   * 是两件事——一个答「现在这张多大」，一个答「点下去会出多大」，数不同才值得并排两个数。
   */
  const heroPlannedSize = $derived.by(() => {
    if (heroShowsOutput || busy) return "";
    const planned = formatTargetSize(template, controls);
    return planned && planned !== heroRealDims ? planned : "";
  });
  /** 参数弹层最下面那行吃的是同一个数：弹层本来就开着在挑比例和 MP，得跟着手上的选择实时走。 */
  const targetSize = $derived(formatTargetSize(template, controls));
  /* 提示词那一格的小标题用工作流给的槽位名（台词 / 正向提示词…），没名字才退回「完整提示词」。 */
  const promptBlockTitle = $derived(primaryPromptGroup(template)?.label ?? "");
  /** 图片取 1024 那张预览（后端缩好并落盘缓存）；视频与音频只认后端给的地址，前端硬拼必错。 */
  function heroOutSrc(out: CloneOutput): string {
    return out.kind === "image" ? `/api/images/${out.id}/file?max=1024` : out.thumbnail_url;
  }
  function stepHeroOut(delta: number) {
    const n = outputChips.length;
    const next = outputChips[(heroOutIndex + delta + n) % n];
    if (next) heroOut = next.id;
  }

  /* 这一层现在被中间那一列的宽度框住，最宽那颗弹层（云端两栏 452px）不能再用 100vw 封顶——
     量错了对象：列一窄它就从面板右边顶出去，把整块面板顶出横向滚动条。真实上限要实测。
     别改成 container query：container-type 会给 .cm-panel 加 contain:layout，
     面板里那两条 position:fixed（参考图悬停放大预览、弹层那张整屏兜底遮罩）会跟着错位。 */
  // 中间那一列窄到放不下两栏时收回上下结构（CSS 见 .cm-body.is-stacked）。
  let stacked = $state(false);
  /** 云端那一屏这一轮贴胶囊左沿往右长（余量在右边）；false = 贴右沿往左长。见 .cm-pop-wf.is-api。 */
  let wfRoomRight = $state(false);
  /** 两栏真放不下：上下叠，服务商在上、模型清单在下。见 .cm-pop-wf.is-api.is-one-col。 */
  let wfOneCol = $state(false);
  /**
   * 一次量完三件事：云端那一屏往哪边长、最长多长、要不要上下叠；顺手量画面参数那层的左余量
   * 和「这一列放不放得下两栏」。尺子在 lib/clone-pop-anchor.ts，这里只负责量与写。
   * 锚点为什么不能再只认左边：这颗胶囊在底部那一排的第几颗、名字多长都随窗口变。
   * 2026-11-11 定成一律贴左长时量的是「胶囊那一格右沿 − 面板左内沿」，1881px 那一档是对的；
   * 2026-11-26 苏醒照的图是另一档——1304 宽的窗口里侧栏与详情栏都开着，面板只有 657，
   * 这颗落到行首，左边只剩 265、右边有 463，还照左边封顶就把两栏压成 265：右列整列模型名
   * 没了、「已实测」剩「已实」。两侧各量一份，哪边宽往哪边长。
   */
  function measurePops() {
    const host = panelEl;
    if (!host) return;
    const box = host.getBoundingClientRect();
    // 弹层的外裹那一格就是胶囊自己的盒子，量同一只盒子的矩形；量不到（这颗还没画出来）拿面板那一份兜底。
    const wfPill = host.querySelector<HTMLElement>('[aria-label="工作流"]');
    const wfWrap = wfPill?.closest<HTMLElement>('.cm-pop-wrap') ?? wfPill;
    const anchor = popAnchor(box, wfWrap ? wfWrap.getBoundingClientRect() : box);
    host.style.setProperty("--cm-pop-wf-room", anchor.room + "px");
    wfRoomRight = anchor.side === "right";
    wfOneCol = !apiPopFitsTwoCols(anchor.room);
    // 画面参数那层固定在行的最右边，只会贴右往左长，封顶就只认左边那一份余量。
    const paramsPill = host.querySelector<HTMLElement>('.cm-params-pill');
    const paramsWrap = paramsPill?.closest<HTMLElement>('.cm-pop-wrap') ?? paramsPill;
    host.style.setProperty("--cm-pop-left", leftOnlyRoom(box, paramsWrap ? paramsWrap.getBoundingClientRect() : box) + "px");
    // 同一把尺顺手量「这一列放不放得下两栏」。1006 是量出来的下限，不是凑的整数：
    // 底部那一排要单行放得下：实测右列 524（净宽 498）时三颗胶囊 109+109+108 + 两颗间距 20 = 346，
    // 右边那颗 99 + 间隙 8 → 494 ≤ 498，三颗名字都不截。右列 524 + 缝 22 + 展示图那列至少 390 → 面板 980。
    // 2026-11-16 三族改口成「闪寻××生成」，工作流那颗胶囊多了两个字：13px 的汉字一格就是 13px，+26 → 1006。
    // 1440x900 实测过踩这以下的样子：面板 792、输入卡 399，那颗名字被压成「闪寻图片生…」。
    // happy-dom 里 rect 全是 0：量不到就别写，没有布局可判，写一次就把整份单测摁成竖列。
    if (box.width) stacked = box.width < 1006;
  }
  $effect(() => {
    if (!open) return;
    const host = panelEl;
    if (!host) return;
    measurePops();
    if (typeof ResizeObserver !== "function") return; // 单测环境（happy-dom）没有 RO：写一次就够
    const ro = new ResizeObserver(measurePops);
    ro.observe(host);
    return () => ro.disconnect();
  });

  /** 弹窗自己会滚：跑完时人若滚在下面，把这一格滚回视野，否则「直接展示」等于没展示。 */
  let panelEl = $state<HTMLElement | null>(null);
  let revealedId = 0;
  $effect(() => {
    const firstId = done ? outputChips[0]?.id ?? 0 : 0;
    if (!firstId || firstId === revealedId) return;
    revealedId = firstId;
    // 画布分支自己会回到全览（见 CloneCanvas 里那条 batches.length 的 effect），
    // 再去滚面板就是多此一举：画布不靠竖向滚动看东西。
    if (canvasPrototype) return;
    const el = panelEl;
    if (!el || el.scrollTop < 40) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof el.scrollTo !== "function") el.scrollTop = 0;
    else el.scrollTo({ top: 0, behavior: "smooth" });
  });
  /**
   * 弹窗标题与底部那颗胶囊上的名字：跟「切换工作流」清单里那一行同一个叫法。
   * 三条音频工作流在清单里折成一条「闪寻音频生成」，这两处也跟着叫同一个名——一个弹窗里两种叫法，
   * 用户会以为清单那一行和底下这颗管的是两件事（2026-10-30 苏醒点名：三种模式底下都要同步显示）。
   * 具体是哪一种出声方式由顶上那排按钮的高亮说，全名在下面这两处的悬浮提示与设置页里都还在。
   */
  const wfName = $derived(workflowDisplayName(templates, template));
  /** 当前真正在用的那一份的全名：音频族三种模式各自是一条工作流，胶囊上收着，悬浮提示里报到。 */
  const wfDetail = $derived(templateDisplayName(template?.name));
  /** 折叠叫法与实际名字一致时不多余一个字（图片、视频工作流照旧只报自己的名字）。 */
  const wfFullTitle = $derived(
    wfDetail && wfDetail !== wfName ? wfName + `（当前：${wfDetail}）` : wfName,
  );

  // 提示词不再是硬性条件：工作流自己声明了「留空是一个模式」（局部重绘那条＝留空走移除）时，
  // 空着照样能生成。别的工作流留空只会出一张没人要的图，所以那条开关由模板说了算。
  // 四边全空这一道是扩图独有的：那时候这一趟没有要补的画面，ComfyUI 会当场报错，
  // 而报错压在生成之后才响是最没用的一次失败。判的是换算完的像素（1% 落在小图上就是 0），
  // 那句话和画板底部、底部脚注完全同一句，见 boardBlock。
  const canGenerate = $derived(
    Boolean(template) && (promptMayBeEmpty(template) || prompt.trim().length > 0)
    && issues.length === 0 && !busy && !submitting && !boardBlock,
  );

  /**
   * 移除一份就把同族后面的往前挪：编号就是接线顺序，中间不能留洞。
   * 只在本族内挪——删掉「音频1」把「图片2」顶上去，画面上就成了张冠李戴。
   */
  function removeRef(key: string) {
    const kind = cells.find((cell) => cell.key === key)?.kind ?? "image";
    const family = cells.filter((cell) => (cell.kind ?? "image") === kind);
    const kept = family
      .filter((cell) => cell.key !== key && refs[cell.key])
      .map((cell) => refs[cell.key]);
    const next: Record<string, ImageSummary | null> = { ...refs };
    family.forEach((cell, index) => { next[cell.key] = kept[index] ?? null; });
    refs = next;
  }

  /** 按扩展名认族。入库回来的文件名可能因为重名被改过，扩展名一定还在。 */
  function kindFromName(name: string): RefKind | "" {
    const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
    if (["mp3", "wav", "flac", "ogg", "m4a", "aac"].includes(ext)) return "audio";
    if (["mp4", "mov", "webm", "mkv", "avi"].includes(ext)) return "video";
    if (["png", "jpg", "jpeg", "webp", "bmp"].includes(ext)) return "image";
    return "";
  }

  /** 拖进来 / 粘进来的这份是哪一族：先看 MIME，浏览器没给就退回扩展名。 */
  function fileKindOf(file: File): RefKind | "" {
    if (file.type.startsWith("image/")) return "image";
    if (file.type.startsWith("audio/")) return "audio";
    if (file.type.startsWith("video/")) return "video";
    return kindFromName(file.name);
  }

  /** 打 @ 就弹菜单。读 DOM 里的实时值：bind:value 比 input 慢一拍，读 prompt 会漏掉刚敲的那个字符。 */
  function onPromptInput(e: Event) {
    promptTouched = true;
    const el = e.currentTarget as HTMLTextAreaElement;
    const token = mentionToken(el.value, el.selectionStart ?? el.value.length);
    // 云端也有不认 @ 标签的：MiniMax 配音把提示词整段念出来，插 <Audio 1> 就成了台词。
    if (!token || !cells.length || !mentionsTags(template)) { mentionOpen = false; return; }
    const items = buildMentionItems(cells, refs, token.query, mediaKind, isCloudTemplate(template));
    if (!items.length) { mentionOpen = false; return; }
    const caretBox = caretCoordinates(el, token.start);
    const menuWidth = 236;
    const menuHeight = Math.min(items.length * 34 + 44, 214);
    mentionAt = token;
    mentionQuery = token.query;
    mentionIndex = 0;
    // 菜单不许跑出输入框：横向贴左边，纵向快到底就往上收，省得把整块面板顶出滚动条
    mentionBox = {
      left: Math.max(0, Math.min(caretBox.left, el.clientWidth - menuWidth)),
      top: Math.max(0, Math.min(caretBox.top + caretBox.height + 4, el.clientHeight - menuHeight)),
    };
    mentionOpen = true;
  }

  function onPromptKeydown(e: KeyboardEvent) {
    if (!mentionOpen) return;
    if (e.key === "Escape") {
      // 不截住的话 Esc 一路冒泡到 window，菜单和整层弹窗一起没
      e.preventDefault();
      e.stopPropagation();
      mentionOpen = false;
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const total = mentionOptions.length;
      if (!total) return;
      mentionIndex = (mentionIndex + (e.key === "ArrowDown" ? 1 : total - 1)) % total;
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      const picked = mentionOptions[mentionIndex];
      if (!picked) return;
      // 这里的回车是「选中」，不是换行
      e.preventDefault();
      void chooseMention(picked);
    }
  }

  /** 已经挂上的素材直接插标签；还没有合适的，就先走一遍图库选择器再插。 */
  async function chooseMention(item: MentionItem) {
    if (item.add) {
      mentionPickKey = item.key;
      pickerSlot = item.key;
      return;
    }
    promptTouched = true;
    // insert 才是最终写进正文的那串：图片工作流给 @图片1，H3 给 <Picture 1>。菜单上始终显示中文编号。
    await commitMention(item.insert || item.label);
  }

  /** 高亮层是 textarea 背后的镜像，滚动位置必须跟着走，否则一滚就错位。 */
  function syncPromptBg() {
    if (promptBg && promptEl) promptBg.scrollTop = promptEl.scrollTop;
  }

  /**
   * 输入区按内容长高：空着只有两行，写长了才往下撑，撑到上限再自己滚。
   * 写死 224px 的框在只写一句话时是一大片空黑——那张卡就不像「一次表达」了（2026-11-04 截图）。
   * 先量一次 auto：所以 textarea 的 rows 必须是 1，否则 auto 量到的是 rows 撑出来的高度，永远缩不回去。
   * 高亮层是 inset:0 的镜像，改完高度要再对一次滚动位置。
   * 一旦拖过（promptUserH 有值）就不再看内容：那一档就是那一档，打字、粘贴都不许改它。
   */
  const PROMPT_MIN_H = 46;
  /** 自动长高的天花板：这一段只该占屏幕三分之一上下，超了就自己滚（见 autosizePrompt）。 */
  function promptMaxH() {
    return Math.max(120, Math.min(Math.round(innerHeight * 0.34), 280));
  }
  /** 手动拉高的天花板：比自动那档宽裕得多（要的就是「一次看全一整段」），但仍按视口收，
   *  窗口一矮就跟着降——不然「取消」「生成」会被顶出弹窗。 */
  function promptHardMaxH() {
    return Math.max(140, Math.min(Math.round(innerHeight * 0.62), 900));
  }
  /**
   * 用户自己拖出来的那一档高度（px）：拖到哪就是哪，上下都跟手，打字也不改它。
   * 为什么要单独记一档——高度归 autosizePrompt 管，直接改 textarea 自己的 height（原生 resize: vertical
   * 就是干这个的）一打字就被下一次重算冲回去，看着像框在跟人抢方向盘。
   * null = 从没拖过：那时才跟着内容长，空着两行、写长了才撑，撑到自动上限再自己滚。
   * 存 localStorage：弹窗每开一次都是新实例，不记住就得每轮重拖一遍。
   */
  const PROMPT_H_KEY = "suxing.clonePromptH";
  let promptUserH = $state<number | null>(readPromptUserH());
  /** 上一次算出来的实际框高：拖动的起点、aria 报的数都用它，不去问 layout（无头环境量不到）。 */
  let promptShownH = $state(PROMPT_MIN_H);
  /** 正在拖：手柄亮一档，整块面板换成拉高光标并锁掉选字。 */
  let promptGripping = $state(false);
  let gripPointer = -1, gripStartY = 0, gripStartH = 0, gripWasAuto = false;

  function readPromptUserH(): number | null {
    try {
      const raw = Number(localStorage.getItem(PROMPT_H_KEY));
      return Number.isFinite(raw) && raw >= PROMPT_MIN_H ? Math.round(raw) : null;
    } catch {
      return null; /* 无痕模式禁了存储：这次照样能拖，只是记不住 */
    }
  }

  function savePromptUserH(h: number | null) {
    try {
      if (h === null) localStorage.removeItem(PROMPT_H_KEY);
      else localStorage.setItem(PROMPT_H_KEY, String(h));
    } catch {
      /* 同上 */
    }
  }

  /** 拖出来那档每次用之前先按当前窗口钳一遍：窗口变矮，不许还顶着一个够不着的高度。 */
  function promptUserClamp(): number {
    return Math.max(PROMPT_MIN_H, Math.min(promptUserH ?? PROMPT_MIN_H, promptHardMaxH()));
  }

  /**
   * 还剩多少给这一档：弹窗可视高，减去「除了打字框以外的全部内容」。
   * 让位顺序是写死的：上面那格（展示图/等待台）先让，让到它的地板 120（见 .cm-body.is-stacked
   * 那条），还装不下才轮到打字框让，两者都到底才让弹窗自己滚。为什么要有这第二层——
   * 2026-11-11 实测 1440x900 竖排 + 竖构图 + 一千字提示词：图已经压到 120，整弹窗还是 809 > 可视 732，
   * 钉在卡底那条 sticky 仍然压着打字框 65px，静止时看不见光标落点。
   * 只在「没拖过」这条路上起作用：人自己拖出来的那一档不许被这里的量反推掉（promptUserClamp 管它）。
   * 量不到就原样交回：无头环境里 rect 与 scrollHeight 全是 0，动一下就把整份单测摁塌。
   */
  function promptFitH(el: HTMLTextAreaElement, h: number): number {
    const panel = panelEl;
    if (!panel) return h;
    const taH = Math.round(el.getBoundingClientRect().height);
    const rest = panel.scrollHeight - taH;
    if (taH <= 0 || rest <= 0) return h;
    const left = panel.clientHeight - rest;
    if (left >= h) return h;
    return Math.max(PROMPT_MIN_H, left);
  }

  function autosizePrompt() {
    const el = promptEl;
    if (!el) return;
    el.style.height = "auto";
    const full = el.scrollHeight;
    // 拖过就照那一档；没拖过才跟着内容长（撑到自动上限，再长就自己滚）
    let h = promptUserH === null
      ? Math.max(PROMPT_MIN_H, Math.min(full, promptMaxH()))
      : promptUserClamp();
    const userSet = promptUserH !== null;
    el.style.height = `${h}px`;
    // 先落一次高度再量：promptFitH 要问的是「这样排下去弹窗总共多高」，高度没落上去量不准
    if (h < full) el.style.overflowY = "auto";
    if (!userSet) {
      const allow = promptFitH(el, h);
      if (allow < h) h = allow;
    }
    el.style.height = `${h}px`;
    el.style.overflowY = full > h ? "auto" : "hidden";
    if (promptShownH !== h) promptShownH = h;
    syncPromptBg();
  }

  /* ── 提示词框右下角那颗拉高手柄：监听怎么挂，照文本列表那根分隔线（TextListSplitter）的规矩来 ──
     pointermove/up 挂 svelte:window：指针一路跑出手柄、跑到弹窗外也跟得住，
     而且弹窗一卸载这些监听器自己就没了，不留悬空回调。 */

  /** 一次拖动的起点：已经拖过就从那一档接着走，没拖过就从现在的实测高度走，不会跳一格。 */
  function promptGripBase(): number {
    return promptUserH ?? promptShownH;
  }

  function clampPromptH(n: number): number {
    return Math.round(Math.max(PROMPT_MIN_H, Math.min(promptHardMaxH(), n)));
  }

  function onPromptGripDown(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    gripPointer = e.pointerId;
    gripStartY = e.clientY;
    gripStartH = promptGripBase();
    gripWasAuto = promptUserH === null;
    promptGripping = true;
    (e.currentTarget as HTMLElement).focus();
  }

  function onPromptGripMove(e: PointerEvent) {
    if (!promptGripping || e.pointerId !== gripPointer) return;
    e.preventDefault();
    promptUserH = clampPromptH(gripStartH + (e.clientY - gripStartY));
    // 高度还是交给 autosizePrompt 落盘：绕过它直接写 style，下一行字就把拖出来的高度冲掉
    autosizePrompt();
  }

  function onPromptGripFinish() {
    if (!promptGripping) return;
    promptGripping = false;
    savePromptUserH(promptUserH);
  }

  /** 拖到一半松手不算数（pointercancel）：回到起手那一档，别留个半途的高度。 */
  function onPromptGripCancel() {
    if (!promptGripping) return;
    promptUserH = gripWasAuto ? null : gripStartH;
    promptGripping = false;
    autosizePrompt();
  }

  /** 回到「跟着内容长」：双击手柄走这里，键盘按 Home 也走这里。 */
  function resetPromptHeight() {
    promptUserH = null;
    savePromptUserH(null);
    autosizePrompt();
  }

  /** 键盘那条路：上下 ±24 调，Home 复位。用不了鼠标的人不该只有「用不了」这一个选项。 */
  function onPromptGripKey(e: KeyboardEvent) {
    if (e.key === "Home") {
      e.preventDefault();
      resetPromptHeight();
      return;
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    promptUserH = clampPromptH(promptGripBase() + (e.key === "ArrowDown" ? 24 : -24));
    autosizePrompt();
    savePromptUserH(promptUserH);
  }

  $effect(() => {
    // 内容变了浏览器可能自己挪 textarea 的 scrollTop（插入标签、自动滚到光标），跟着补一次
    void prompt;
    autosizePrompt();
  });

  $effect(() => {
    // 上限跟窗口高度走，窗口一矮就得重算（否则长提示词会把卡片顶出弹窗）
    const onResize = () => autosizePrompt();
    addEventListener("resize", onResize);
    return () => removeEventListener("resize", onResize);
  });

  /** 换掉 caret 前那段 @xxx，换成引用文本（@图片N 或 <Picture N>），再把焦点和光标放回原处。 */
  async function commitMention(label: string) {
    const el = promptEl;
    const token = mentionAt;
    mentionOpen = false;
    mentionPickKey = null;
    if (!el || !token) return;
    const next = applyMention(el.value, token, label);
    prompt = next.text;
    await tick();
    el.focus();
    el.setSelectionRange(next.caret, next.caret);
    syncPromptBg();
  }

  /**
   * 默认用哪份工作流按卡片那一族挑：视频卡默认吃出片的那条，图片卡默认吃出图的那条。
   * 这一族一条都没有（库里只导过图片工作流）就退回库里现有的「当前」，至少弹窗不是空的——
   * 空的会让人以为功能坏了，而挂上图片工作流至少还能看见槽位、自己换。
   */
  function pickDefaultTemplate(items: CloneTemplate[]): number | null {
    // 按卡片那一族选当前工作流：音频卡默认吃出声音的那条，不是「非视频就算图片」。
    const want: MediaKind = image?.kind === "video" ? "video" : image?.kind === "audio" ? "audio" : "image";
    const mine = items.filter((item) => templateMediaKind(item) === want);
    // 「当前」是用户在设置页点过的那一条，本机云端都照它开：那是他自己选的，
    // 不算我们替他花钱。种云端模板时后端不会把 is_active 标上去，所以刚装好不会走到这。
    const active = mine.find((item) => item.is_active);
    if (active) return active.id;
    // 没有明确「当前」才自己挑：一族里只要有本机的就先本机——云端那条是要扣 RH币的，
    // 不做没人认领的默认。
    const local = mine.filter((item) => !isCloudTemplate(item));
    const pool = local.length ? local : mine;
    return (pool[0] ?? items.find((item) => item.is_active) ?? items[0])?.id ?? null;
  }

  async function loadTemplates() {
    try {
      const res = await cloneApi.templates();
      // 放大专用的那四条不进这份清单：它们没有提示词位也没有参数位，摆进「挑哪条工作流」
      // 只会让人挑中一条点开以后连一个字都没地方写的配方。放大自己按 bundled_key 去库里取它们，
      // 用户想看、想改、想删仍然在 设置 → 再次创作（那边不过滤）。
      const items = (Array.isArray(res?.items) ? res.items : []).filter((one) => !isUpscaleTemplate(one));
      templates = items;
      const keep = templateId !== null && items.some((t) => t.id === templateId);
      if (!keep) templateId = pickDefaultTemplate(items);
      error = "";
    } catch (e) {
      error = cloneError(e);
      templates = [];
    } finally {
      templatesLoaded = true;
    }
  }

  /** 提示词来源：图片自带 → 最新一条反推 → 空。两个请求并行，读不到也不挡弹窗。 */
  async function loadPrompt(id: number) {
    promptLoading = true;
    try {
      const [detail, history] = await Promise.all([
        cloneApi.detail(id).catch(() => null),
        cloneApi.reverseHistory(id).catch(() => ({ items: [] })),
      ]);
      filePrompt = detail?.positive_prompt ?? "";
      reversePrompt = latestReversePrompt(history.items);
    } finally {
      promptLoading = false;
    }
    syncPrompt();
  }

  /**
   * 提示词该摆哪句：这张产出自带的 → 反推出来的 → 当初生成时记下的。
   * 音频为什么需要第三条：flac 带不走提示词（PNG 有 tEXt、片子有元数据），
   * 不记下来的话点「再次创作」就是一句空白的台词。
   * 用户已经在框里动过手，就一句都不再自动填。
   */
  function syncPrompt() {
    if (promptTouched) return;
    const resolved = resolvePromptSource({
      imagePrompt: filePrompt,
      reversePrompt,
      recordedPrompt: sources?.prompt,
    });
    prompt = resolved.text;
    promptOrigin = resolved.origin === "none" ? "" : promptSourceLabel(resolved.origin);
  }

  /** 读这张图的来源。没记过就是空：在 ComfyUI 里手动出的图本来就没有来源可说。 */
  async function loadSources(id: number) {
    let next: CloneSources | null = null;
    try {
      const res = await cloneApi.sources(id);
      next = Array.isArray(res?.references) ? res : null;
    } catch {
      next = null; // 读不到就当没有：来源只是省一次重新选图，不该拦住弹窗
    }
    // 请求在飞的这段时间里用户可能已经关弹窗或换了一张图，迟到回来的那份不能作数
    if (!open || image?.id !== id) return;
    sources = next;
    syncPrompt();
  }

  /**
   * 换工作流 = 换一整套槽位，参考位重新按新模板摆一遍：只摆被点的那一张＝单图编辑。
   * 这里不收工作流弹层：loadTemplates 每次重读列表都会让这个 effect 再跑一次，
   * 收弹层的话删一条工作流就把弹层一起带走，连着清第二条得先把弹层点开。
   * 该收的地方自己收（pickTemplate / 加载本地 JSON / 遮罩 / Esc）。
   *
   * 参考位不再照 clone_sources 摆当初那几张（2026-11-29 苏醒：「左边和参考图1永远显示当前
   * 缩略图这张图，不要带原本的生图信息」，口径写在 defaultReferences）。
   * 这里还读 sources 是故意的：附框预填的那句原话比模板晚到一步，读过一次，
   * 它到位那次 effect 才会重摆。
   */
  function bindTemplate(next: CloneTemplate | null) {
    // 从视频卡点开的，这张视频默认站在「视频1」；从图片卡点开的仍是「图片1」。
    // 这一族这条 API 根本不吃时别硬塞：把音频塞进「图1」只会换来一句
    // 「先转成 PNG 或 JPG」，那是最没用的报错。不放，并把它写在参考区下面。
    const supported = !isCloudTemplate(next) || supportsRefFamily(next, cardKind);
    refs = defaultReferences(next, supported ? image : null, { kind: cardKind });
    // 母语对齐只读这份局部值：bindTemplate 是被 $effect 调的，在这里读一次 controls
    // 再写回去，effect 就会自己追自己——Svelte 5 这个坑本轮踩过一次，别再踩第二遍。
    const values = defaultControlValues(next);
    // 工作流默认就写着官方九人之一时，语种先挪到他的母语：打开「指定音色」不该先挂
    // 「自动」让他猜一遍，也不该等用户去点一下人才换。格子里没这个语种就原样不动。
    const native = nativeLanguageOverride(
      controlSlots(next).filter((slot) => slot.kind === "select"),
      values,
    );
    controls = Object.keys(native).length > 0 ? { ...values, ...native } : values;
    // 附框预填工作流里此刻写着的那段话：空着就等于把原话交给后端回落成台词，
    // 用户什么也没动，音色却变了。
    extraPrompts = promptGroupValues(next, sources && sources.template_id === next?.id ? sources.slot_prompts : null);
    popOpen = false;
  }

  function pickTemplate(id: number) {
    templateId = id;
    closeWorkflowPop();
  }

  /**
   * 清单里点一行。折叠那行（闪寻音频生成）已经在用的话就只是把弹层收起来——
   * 三种出声方式靠顶上那排按钮换，点族名不该把用户从「音色描述」踢回默认那条。
   */
  function pickMenuRow(row: (typeof wfRows)[number]) {
    if (rowBlocked(row)) {
      error = cloudReason;
      closeWorkflowPop();
      return;
    }
    if (row.collapsed && row.memberIds.includes(templateId ?? -1)) {
      closeWorkflowPop();
      return;
    }
    pickTemplate(row.targetId);
  }

  function closeWorkflowPop() {
    wfOpen = false;
  }

  /** 开类型弹层。顺手把另外两层收掉——三层同时开着，谁盖谁都说不清。 */
  function toggleKindPop() {
    kindPop = !kindPop;
    if (!kindPop) return;
    wfOpen = false;
    popOpen = false;
    void loadCloudStatus();
  }

  /**
   * 这一族有几个能挑的。本机与云端分开报：云端那是要扣 RH币的另一类东西。
   * 只出现在悬停提示里（菜单行末那串灰字 2026-11-10 照图撤了），所以这函数不能删。
   */
  function kindCountWords(kind: MediaKind): string {
    const tally = kindTally[kind];
    const bits: string[] = [];
    if (tally.local) bits.push(`本机 ${tally.local} 份`);
    if (tally.cloud) bits.push(`云端 ${tally.cloud} 条`);
    return bits.length ? bits.join(" / ") : "还没铺路";
  }

  /** 悬浮那一整句：这族出什么、有几份配方、挑不了的话为什么。 */
  function kindRowTitle(kind: MediaKind): string {
    const tally = kindTally[kind];
    const bits = [CREATION_KIND_WORDS[kind], WF_OUTPUT_WORDS[kind], kindCountWords(kind)];
    if (kind === pickedKind) bits.push("现在就是这一族");
    else if (!tally.local && !tally.cloud) bits.push("先加载一份这一族的工作流 JSON，或在设置里配好服务商");
    else bits.push("换过去会连参考位与参数一起换");
    return bits.join(" · ");
  }

  /**
   * 换创作类型 = 换这一族的那份工作流，走清单里点一行那条现成的路：参考位、参数、附框
   * 全按新的那份重摆，不留半套旧状态。这一族一条都没铺就不切——切进一份空清单
   * 只让人以为功能坏了，所以在这儿把话说完。
   */
  function pickCreationKind(kind: MediaKind) {
    kindPop = false;
    if (kind === pickedKind) return;
    const row = rowForKindSwitch(wfRows, kind, templates, templateId);
    if (!row) {
      error = `${CREATION_KIND_WORDS[kind]}这一族还没铺路：先加载一份这一族的工作流 JSON，或在设置 → 模型API配置里配好服务商。`;
      return;
    }
    pickMenuRow(row);
    error = "";
  }

  /** 这一族本机没配方时那句空态。仍然留着下面那颗「加载本地工作流 JSON」，指路得给出路。 */
  const localEmptyNote = $derived(
    kindTally[pickedKind].cloud
      ? `这一族还没有本机工作流。云端那条在「云端API服务」那一屏，或者直接加载一份 JSON。`
      : `这一族还没有工作流。加载一份这一族的 API 格式 JSON：设置 → ${CLONE_SETTINGS_TAB}。`,
  );

  /**
   * 是不是真的让播放器在放东西。普通 let，不进界面也不进依赖表：
   * 它只是 stopVoiceSample 的闸门——没在放就别去按暂停（effect 一挂载就会调 stop）。
   */
  let sampling = false;
  /** 正在听的那一格属于哪个槽位。同样只是普通值：换语种不该把音色试听掐掉。 */
  let hearingKey = "";

  /** 停下试听。只写状态、只碰 DOM，不读任何响应式值——上面那条 effect 靠这一点才安全。 */
  function stopVoiceSample() {
    hearingVoice = "";
    hearingKey = "";
    if (!sampling) return;
    sampling = false;
    sampleEl?.pause();
  }

  /**
   * 选了人就把语种那一格挪到他的母语：Ryan 开口是英文、Sohee 是韩文，还挂着「自动」
   * 等于让他先猜一遍。只挑工作流自己给的那些选项值——语种那一格里没有「英文」就不动，
   * 填一个它不认的值等于把参数丢回给后端猜。
   */
  function followNativeLanguage(voiceKeyArg: string, option: string) {
    // 把刚点的这位当成这格的值交给同一个函数：载入与点人要是分成两套算法，
    // 迟早会出现「打开是自动、点一下才换英文」这种说不上来的差别。
    const patch = nativeLanguageOverride(selectSlots, { ...controls, [voiceKeyArg]: option }, voiceKeyArg);
    for (const [key, value] of Object.entries(patch)) controls[key] = value;
  }

  /**
   * 点一个人：先按原来的规矩选中他，再就地放他那一段。
   * 同一个人再点一下就是停止；换人换源；图库那张卡正在放的声音先让路。
   * 改别的槽位（语种、比例）不许掐掉这段——听的是人，不是语种。
   */
  function pickVoiceValue(key: string, option: string) {
    // 换人才跟着换语种：同一个人再点一下是停/放试听，别把用户手动挑的语种又刷回去
    const changed = controls[key] !== option;
    controls[key] = option;
    if (changed) followNativeLanguage(key, option);
    const el = sampleEl;
    const url = voiceSample(option);
    // 没有样本（用户自己练的音色）或播放器还没挂上：只选中，不出声。
    // 但换的要是正在听的那一格，就得停下——听着 A 的话却选上了 B 比安静更糟。
    if (!url || !el) {
      if (hearingKey === key) stopVoiceSample();
      return;
    }
    if (hearingVoice === option) return stopVoiceSample();
    heroEl?.pause();
    stopAudio();
    hearingVoice = option;
    hearingKey = key;
    sampling = true;
    el.src = url;
    // 宿主放不出来（WebView 缺解码、文件没打进包）就退回静默：小条跟着停，别留着骗人
    void el.play().catch(() => {
      if (hearingVoice === option) stopVoiceSample();
    });
  }

  /**
   * 点 X 直接删掉库里那份 API JSON，不再问第二遍：X 只在悬停那一下才出现，本来就误点不了，
   * 中间插一层「确认删除 / 取消」只是把清理工作流变成两次点击。已经生成过的图不受影响。
   * 删的正好是当前这条也没关系：后端会把另一条顶成 is_active，loadTemplates 顺势切过去。
   * 删完弹层保持打开——清工作流一般是连着清好几条，收起来等于逼人多点一次；
   * 只有最后一条被删光、整块面板换成空态（那颗 pill 已经不在页面上）时才收。
   */
  async function removeTemplate(id: number) {
    if (wfDeleting) return;
    wfDeleting = true;
    try {
      await cloneApi.remove(id);
      await loadTemplates();
      pushToast("工作流已删除，之前生成的图不受影响");
    } catch (e) {
      error = cloneError(e);
    } finally {
      wfDeleting = false;
      if (templateId === null) closeWorkflowPop();
    }
  }

  /**
   * 重名不问用户，直接加序号：这个名字只是给人认的，问一句反而打断「一键」。
   * 比对走显示口径——库里已经躺着一条「x.json」时，再导一次「x.json」不该变成
   * 两条都叫「x」，那用户在切换列表里根本分不出哪条是哪条。
   */
  function uniqueName(base: string): string {
    const wanted = templateDisplayName(base) || "未命名工作流";
    const names = new Set(templates.map((item) => templateDisplayName(item.name)));
    if (!names.has(wanted)) return wanted;
    let n = 2;
    while (names.has(`${wanted} (${n})`)) n += 1;
    return `${wanted} (${n})`;
  }

  /**
   * 导入完成的播报。三族参考位各报各的格数：只说「12 个参考位」的话，
   * 用户不知道那里面是 9 张图 + 3 段音频，还是 9 张图而已。图片工作流保持原来那句。
   */
  function importedMessage(tpl: CloneTemplate): string {
    const list = referenceCells(tpl);
    const fams = referenceFamilies(tpl);
    const refs = fams.length === 1 && fams[0] === "image" && !isVideoTemplate(tpl) && !isAudioTemplate(tpl)
      ? `${list.length} 个参考位`
      : fams.map((kind) => `${REF_KIND_NAMES[kind]} ${familyCells(list, kind).length} 格`).join(" / ") || "没认出参考位";
    return `已载入「${templateDisplayName(tpl.name)}」：${promptSlots(tpl).length} 个提示词位 / ${refs}`;
  }

  /** 弹窗里直接加载本地 JSON：读文本 → 后端解析槽位 → 落库 → 立刻切到新模板。 */
  async function onWorkflowFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ""; // 清掉再选同一个文件也要能触发 change
    closeWorkflowPop();
    if (!file) return;
    workflowLoading = true;
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const inspect = await cloneApi.inspect({ workflow: parsed });
      const saved = await cloneApi.create({
        name: uniqueName(templateDisplayName(inspect.suggested_name || basenameOnly(file.name))),
        workflow: parsed,
        slots: inspect.slots,
        // 出片还是出图由工作流的产出节点判定，别让视频工作流当成图片模板用在图片卡上
        media_kind: inspect.media_kind,
      });
      await loadTemplates();
      templateId = saved.id;
      error = "";
      pushToast(importedMessage(saved));
      // 检测阶段的警告（例如「这份工作流没接音频加载器」）必须跟着报出来：
      // 不报就是让用户带着一个残缺的工作流点生成，等半小时才知道少了什么。
      for (const warning of inspect.warnings ?? []) pushToast(warning);
    } catch (e2) {
      error = e2 instanceof SyntaxError ? "这个文件不是合法的 JSON，请从 ComfyUI 重新导出 API 格式。" : cloneError(e2);
    } finally {
      workflowLoading = false;
    }
  }

  /**
   * 冷启动那次探测经常赶上 ComfyUI 还在装模型，于是缓存里留下一个假的「没在跑」。
   * 开弹窗时补测一次。这里必须用 get() 而不是 $comfyuiStatus：直接读 store 会把这条
   * effect 挂在状态上，之后每轮状态轮询都会重跑，把用户刚敲的提示词冲回预填值。
   */
  let probedThisOpen = false;
  /**
   * 上一次开弹窗时那张卡是哪一族。弹窗常驻在 Feed 里（关掉它不销毁组件），templateId 会一路带下去：
   * 音频卡用完再点图片卡，图片卡就挂着出声音的那条工作流——参考区、参数、产物全错一族，
   * 点下去跑了十几秒才知道不对。跨族必须重挑；同族之间照旧带着用户挑的那条
   * （连着几张卡共用一份配方才是「再次创作」的用法，不能每次开弹窗都跳回库里标的那条）。
   */
  let openedCardKind: RefKind | null = null;

  $effect(() => {
    if (!open || !image) {
      probedThisOpen = false;
      // 这一轮迭代结束了：换了一张卡或者收了弹窗，画布上那几批不该跟着过去。
      clearCloneBatches();
      canvasEscape = null;
      return;
    }
    const id = image.id;
    // 跨族换卡（音频卡 → 图片卡）时丢掉上一族挑的工作流，同族换卡不动它。
    if (openedCardKind !== null && openedCardKind !== cardKind) templateId = null;
    openedCardKind = cardKind;
    error = "";
    jobId = "";
    sources = null;
    // 换了一张卡就得忘掉上一张的提示词状态，包括「用户动过框」这件事，
    // 也包括上一张那句被技能改写前的原文——留着它，这张卡的框右下角会凭空多一颗撤销。
    prompt = "";
    promptOrigin = "";
    filePrompt = "";
    reversePrompt = "";
    promptTouched = false;
    promptUndo = null;
    promptTranslated = null;
    void loadTemplates();
    void loadCloudStatus();
    void loadPrompt(id);
    void loadSources(id);
    void adoptRunningJob();
    const status = get(comfyuiStatus);
    if (!probedThisOpen && status.enabled && !status.running) {
      probedThisOpen = true
      void refreshComfyui();
    }
  });

  $effect(() => {
    if (!open) return;
    bindTemplate(template);
  });

  /*
   * 试听只在这层弹层开着时有意义：收弹层、关弹窗、组件被换掉，声音都得跟着停——
   * 关掉的菜单里有人在说话是 bug，不是彩蛋。untrack 是必须的：stopVoiceSample 要写
   * hearingVoice，让它进依赖表的话，effect 会在刚点起播放那次重跑里把声音停掉。
   */
  $effect(() => {
    const live = open && popOpen;
    untrack(() => {
      if (!live) stopVoiceSample();
    });
    return () => untrack(stopVoiceSample);
  });

  /* 这一层开着时键盘归它。它只盖中间那一列、网格没被 inert，不报一声的话
     在弹窗里按 Delete 会把背后选中的那张删掉（Feed 认 cloneOpen 让位）。 */
  $effect(() => {
    cloneOpen.set(open);
    // 卸载时也清干净：还开着就被整棵树换掉，不能把「让位」留在背景上。
    return () => cloneOpen.set(false);
  });

  /** 弹窗重开时接手正在跑的任务：状态在后端内存里，关弹窗不会让它停下。 */
  async function adoptRunningJob() {
    try {
      // seal:false —— 接手只接状态，不接画布。那条 job 若是上一轮跑完的，界面本来就不显示它
      // （下面那句只认 running），让它悄悄进画布等于把清掉的历史又放回来。
      const current = applyCloneProgress(await cloneApi.currentJob(), { seal: false });
      if (current.running) jobId = current.job_id;
    } catch {
      /* 后端没答话就算了，弹窗照样能填 */
    }
  }

  /**
   * 读一次云端可用性。失败就留 null：宁可不置灰，也不要把一条其实能用的 API 灰掉——
   * 真不能用时后端在提交那一关会给出同一句原因。
   */
  async function loadCloudStatus() {
    try {
      cloudStatus = await cloudApi.status();
    } catch {
      cloudStatus = null;
    }
  }

  async function refreshComfyui() {
    probing = true;
    try {
      comfyuiStatus.set(await comfyuiApi.status());
    } catch {
      pushToast("探测 ComfyUI 失败，确认设置 → ComfyUI 里的服务地址对不对");
    } finally {
      probing = false;
    }
  }

  /** 附框改一次要落到这一组的所有文字位上：一组就是一个框，不是一个输入键。 */
  function setPromptGroup(group: PromptGroup, value: string) {
    for (const key of group.keys) extraPrompts[key] = value;
  }

  /* ── 云端这一条预计花多少：只报官方「价格预估」端点给的数 ─────────────
     绝不自己拿单价乘：价目表会漂，漂了就是骗人。拿不到（没账号、端点没实测、
     服务商没回话）就只说没取到，连「大约」都不写。
     提示词也进指纹：配音按字数计价，只按参数问出来的是个假价。 */
  let cloudCost = $state<number | null | undefined>(undefined);
  let cloudCostTimer: number | undefined;

  $effect(() => {
    window.clearTimeout(cloudCostTimer);
    if (!open || !isCloud || !template || cloudReason) {
      cloudCost = undefined;
      return;
    }
    // 重问期间先把上一个价撤掉：改完画质还挂着旧价，比不显示更容易让人照着花钱
    cloudCost = undefined;
    const body = { template_id: template.id, prompt, controls };
    cloudCostTimer = window.setTimeout(() => {
      void cloudApi.estimate(body)
        .then((res) => { cloudCost = typeof res?.coins === "number" ? res.coins : null; })
        .catch(() => { cloudCost = null; });
    }, 450);
    return () => window.clearTimeout(cloudCostTimer);
  });

  const cloudCostLine = $derived.by(() => {
    if (!isCloud || busy || cloudCost === undefined) return "";
    if (template?.provider === "minimax") return "费用由 MiniMax 平台按账户规则结算";
    return cloudCost === null
      ? "这条云端 API 的价格没取到 · 跑完按余额差值记账"
      : `云端出一次预计 ${coinsLabel(cloudCost)}`;
  });

  /**
   * 云端「取回结果」：钱已经花了，产物还挂在会过期的链接上。
   * 只重新查一次云端任务，绝不重新提交——重新提交就是二次扣费。
   */
  async function refetchResults() {
    const row = job?.task_row_id;
    if (!row) return;
    refetching = true;
    try {
      const back = await cloudApi.refetch(row);
      // 取回来的东西要马上出现在「本次产出」里：走一遍现成的 applyCloneProgress，
      // 不另开一条状态通路（两条链路两个形状的老毛病，这个项目栽过一次）。
      applyCloneProgress({
        active: true,
        job_id: job?.job_id ?? "",
        state: "done",
        message: `取回来了 · 已收进图库 ${back.count} 份`,
        image_ids: back.image_ids,
        outputs: back.outputs,
        media_kind: job?.media_kind ?? "",
        template_id: job?.template_id ?? null,
        source_image_id: job?.source_image_id ?? null,
        engine: "cloud",
        cost_coins: back.cost_coins,
        task_id: job?.task_id ?? "",
        task_row_id: back.task_id,
        recoverable: false,
      });
      error = "";
    } catch (e) {
      error = cloneError(e);
    } finally {
      refetching = false;
    }
  }

  async function generate() {
    if (!template) return;
    if (issues.length) {
      error = `${refNoun}还没放好：${issues.join("、")}`;
      return;
    }
    // 遮罩工作流没画范围就等于整张重画，跟用户以为的「局部」差很远，说一声再走
    if (maskTemplate && !paintedMaskCount(maskEdits)) {
      pushToast("这一张没画遮罩：这一次没有局部范围，整张按提示词走。要局部改就先点大图左上角「画遮罩」。");
    }
    submitting = true;
    error = "";
    // 上一批产出马上要让位：先收掉，这一格才能干净地回到「正在生成」那一态
    heroOut = null;
    maskBack = false;
    // 画布排卡要用比例，而产出清单里不带它——只能在提交这一刻把当前挑的那颗交出去
    armCloneBatchAspect(batchAspectOption);
    // 提交那一刻收掉两个弹层：不然菜单会盖在跑动的界面上，而且它里面的条目马上要全部禁用
    popOpen = false;
    closeWorkflowPop();
    try {
      const started = await cloneApi.generate(buildGenerateRequest({
        templateId: template.id,
        prompt,
        references: refs,
        controls,
        sourceImageId: image?.id ?? null,
        cellOrder: cells.map((cell) => cell.key),
        slotPrompts: extraPrompts,
        masks: maskRequestPayload(maskEdits),
      }));
      jobId = started.job_id;
      applyCloneProgress(started);
    } catch (e) {
      error = cloneError(e);
    } finally {
      submitting = false;
    }
  }

  async function cancel() {
    try {
      applyCloneProgress(await cloneApi.cancelJob());
    } catch (e) {
      pushToast(cloneError(e));
    }
  }

  /**
   * 本地文件 / 剪贴板素材：走现成导入接口先落收件箱再当参考位，语义和拖进图库一致。
   * 一次拖进来几份就依次占满后面的参考位——一份一份拖太慢了。
   *
 * 三族各归各位：拖进「音频2」的那一份只可能填进音频位；没指定格子（拖到那颗「+ 参考」上、
 * 或直接粘在参考区）时按文件自己的族分派，而且只认还有空位的族。往音频位塞图片、
 * 或往已经放满的一族里塞东西，都要当场说清是哪一族不让进，不能默默吞掉。
 */
  async function importFiles(files: File[], slot?: string | null) {
    const target = slot ? cells.find((cell) => cell.key === slot) ?? null : null;
    // 老图片工作流的格子不带 kind，一律按图片算：拖进「图片1」的那一份只可能是图片
    const wantKind: RefKind | null = target ? target.kind ?? "image" : null;
    const open = new Set(openRefKinds(cells, refs));
    const usable = files.filter((file) => {
      const kind = fileKindOf(file);
      if (!kind) return wantKind === null;
      return wantKind ? kind === wantKind : open.has(kind);
    });
    if (!usable.length) {
      if (wantKind && files.length) error = `${target?.label ?? "这一格"}要的是${REF_KIND_NAMES[wantKind]}，你给的这份不是，换一份。`;
      else if (files.length) {
        const first = fileKindOf(files[0]);
        error = first
          ? `这份工作流的${REF_KIND_NAMES[first]}参考位已经放满了。要换就点格子上的替换，或先移掉一份。`
          : "认不出这些素材是哪一族，先确认文件格式。";
      }
      return;
    }
    error = "";
    try {
      adoptRefs(await imagesApi.import(usable, null), wantKind, target);
    } catch (e) {
      pushToast(cloneError(e));
    }
  }

  /**
   * 从资源管理器拖进来的那一份：真机给的是磁盘路径，不是 File（见 subscribeFileDrop）。
   * 语义和拖进图库一致——先复制进收件箱（原文件保留），再自动占参考位。
   */
  async function importPaths(paths: string[], slot?: string | null) {
    const target = slot ? cells.find((cell) => cell.key === slot) ?? null : null;
    const wantKind: RefKind | null = target ? target.kind ?? "image" : null;
    const open = new Set(openRefKinds(cells, refs));
    const usable = paths.filter((path) => {
      const kind = kindFromName(path);
      if (!kind) return wantKind === null;
      return wantKind ? kind === wantKind : open.has(kind);
    });
    if (!usable.length) {
      if (wantKind && paths.length) error = `${target?.label ?? "这一格"}要的是${REF_KIND_NAMES[wantKind]}，你给的这份不是，换一份。`;
      else if (paths.length) {
        const first = kindFromName(paths[0]);
        error = first
          ? `这份工作流的${REF_KIND_NAMES[first]}参考位已经放满了。要换就点格子上的替换，或先移掉一份。`
          : "认不出这些素材是哪一族，先确认文件格式。";
      }
      return;
    }
    error = "";
    try {
      adoptRefs(await imagesApi.copyFiles(usable, null), wantKind, target);
    } catch (e) {
      pushToast(cloneError(e));
    }
  }

  /**
   * 入库回来的那几份按族占位。两条入库路（浏览器的 File、真机的磁盘路径）都汇到这里，
   * 「占哪一格」和那两句提示因此只有一份口径。
   */
  function adoptRefs(res: ImportResponse, wantKind: RefKind | null, target: RefCell | null) {
    if (!res.saved.length) {
      pushToast(res.skipped?.[0] ? `这些素材没能入库（${res.skipped[0].reason}）` : "这些素材没能入库");
      return;
    }
    // 空位按族分桶：一次拖进来一张图加一段音频时各找各的格子，不互相顶位。
    const free: Record<RefKind, string[]> = { image: [], audio: [], video: [] };
    for (const cell of cells) {
      if (!refs[cell.key]) free[(cell.kind ?? "image") as RefKind].push(cell.key);
    }
    // 指定了格子就先占它——那一格已经放了素材也照样占：把素材拖到一张参考缩略图上就是「换掉它」
    //（2026-11-11 苏醒：「当本地图片拖动到参考缩略图时，自动加载参考」）。
    // 同族剩下的顺本族的空位往后排。
    const queue: string[] = [];
    if (target && wantKind) {
      queue.push(target.key);
      free[wantKind] = free[wantKind].filter((key) => key !== target.key);
    }
    const next = { ...refs };
    let used = 0;
    for (const item of res.saved) {
      // 入库回包就是 feed 的那一条，族也带着（kind）；以前只有 id / filename / path，
      // 认族只能看扩展名，而且下面那格画不出缩略图（见 types.ts 的 ImportResultItem）
      const kind: RefKind = item.kind;
      const key = kind === wantKind && queue.length ? queue.shift() : free[kind].shift();
      if (!key) continue;
      next[key] = { ...item, kind };
      used += 1;
    }
    refs = next;
    pushToast(used > 1
      ? `已把 ${used} ${refCounter}素材收进图库并选为${refNoun}`
      : `已把「${res.saved[0].filename}」收进图库并选为${refNoun}`);
    if (res.saved.length > used) pushToast(`${refNoun}位满了，多出的 ${res.saved.length - used} ${refCounter}只收进了图库`);
  }

  /** 整排参考区那一个盒子：原生拖放订阅它，落点按格子逐个点出来。 */
  let refStackEl = $state<HTMLElement | null>(null);
  /** 指针现在停在哪个格子上。null = 没指着具体格子，落位交给「按族分派」。 */
  let refDropSlot = $state<string | null>(null);

  /** 坐标落在哪一格：量不到（还没排版、单测）就不认格子。 */
  function refSlotAt(x: number, y: number): string | null {
    const stack = refStackEl;
    if (!stack) return null;
    for (const el of Array.from(stack.querySelectorAll<HTMLElement>("[data-ref-slot]"))) {
      const box = el.getBoundingClientRect();
      if (!box.width && !box.height) continue;
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return el.dataset.refSlot || null;
    }
    return null;
  }

  /**
   * 真机（Tauri）里从资源管理器拖文件进来，页面收不到 drop，路径只在 tauri://drag-drop 的
   * payload 里——Feed、侧栏、设置页那几处早就接了这条，参考格只挂了 DOM 的 ondrop，所以
   * 「把本地图片拖到参考缩略图上」在真机上毫无反应（2026-11-11 苏醒点名要这条）。
   * 整排只订阅一次：H3 那种十几个格子的配方不该为每次 drag-over 跑十几遍 rect。
   */
  $effect(() => {
    if (!open) return;
    return subscribeFileDrop(
      () => refStackEl,
      () => {},
      (paths, point) => importPaths(paths, point ? refSlotAt(point.x, point.y) : refDropSlot),
      (point) => { refDropSlot = point ? refSlotAt(point.x, point.y) : null; },
    );
  });

  /* ── 提示词优化技能（2026-11-11 苏醒：「输入框右下角加个图标，调用技能优化手动输入的提示词」）──────
     左键＝拿这一族的默认技能重写一句，右键＝换技能或进设置。模型不在这里挑，吃的是反推那一份
     默认配置。技能清单懒加载：开一次再次创作弹窗不该多打两次接口，点到这颗按钮才去拉。 */

  let skillMenu = $state(false);
  let skillMenuAt = $state({ x: 0, y: 0 });
  let skillModal = $state(false);
  let optimizing = $state(false);
  let optimizeAbort: AbortController | null = null;
  /* 翻译和优化各留一把旗子、各留一个 AbortController，不共用一个「忙」：
     亮着的那颗得说清自己取消的是哪一次，共用一个 flag 就只剩下「两个都想要回来」。 */
  let translating = $state(false);
  let translateAbort: AbortController | null = null;
  /**
   * 提示词锁（2026-11-16 苏醒：「提示词在优化状态和生成状态的时候，应该暗下去，不能修改」）。
   * 三个状态合成一把锁：优化中或翻译中改字，模型回来的那一版会把刚敲的冲掉；
   * 生成中改字，提交出去的那一份和框里看见的那一句就不是同一份了。
   * 只锁这一句提示词和那几颗会改写它的图标；正在跑的那一颗仍要点得动——它是那次请求唯一的取消入口。
   * 两颗各管各的：翻译中按不动优化，优化中也按不动翻译，同一次不会有两句要写回这个框。
   */
  const promptLocked = $derived(optimizing || translating || busy);
  const promptLockNote = $derived(optimizing
    ? "正在按技能优化提示词：优化回来之前不能改（再点一下那颗图标可以取消）"
    : translating
      ? "正在翻译提示词：译文回来之前不能改（再点一下那颗图标可以取消）"
      : "正在生成：这一句要等这一轮跑完才改");
  /**
   * 「预设提示词」正在忙：拉清单、往那一格字里写。忙完之前这颗按不动——
   * 预设正文是人手写的，慢盘、网盘同步、杀软扫一遍都可能卡两秒，
   * 让人连点三下就会排进三个请求，回来的顺序谁先谁后没人管。
   */
  let assetBusy = $state(false);
  /* 「预设提示词」的下拉菜单，和菜单末尾那颗「管理预设…」开出来的弹窗。
     菜单本体照旁边提示词优化那一条，用同一个 ContextMenu；区别只有这一颗挂在按钮下沿，
     不跟到鼠标指针上。
     手感改过两次（都是 2026-12-28 苏醒）：先「右键点击角色资产按钮，可以修改添加，管理预设
     提示词」加出一层右键菜单，同日再「按钮显示改为预设提示词，然后做给下拉菜单，可以选我
     预设的提示词」——清单里有什么，点一下就该在眼前，不该藏在右键里。 */
  let assetMenu = $state(false);
  /** 菜单落点：挂在按钮下沿时给 right（面板右沿贴住按钮右沿），量不到那颗才退回指针。 */
  let assetMenuAt = $state<{ x: number; y: number; right?: number }>({ x: 0, y: 0 });
  let presetModal = $state(false);
  /** 那颗按钮本体：下拉菜单要贴着它画，得先量得到它。 */
  let assetBtnEl: HTMLButtonElement | null = $state(null);

  /**
   * 被技能改写掉的那一版提示词（2026-11-12 苏醒：「优化之后我希望旁边还有一个撤销按钮，
   * 点击可以回到原来手动输入的提示词」）。null = 这一轮没被改写过，那颗撤销就不画。
   * 连着优化只留最早那一句：他要回的是「我手打的那句」，不是上一次模型写的那句。
   * touched 跟着各自那一版一起存——退回「没动过框」那一版时，反推那条路才照旧允许填进来。
   */
  let promptUndo = $state<{ text: string; touched: boolean } | null>(null);
  /**
   * 翻成另一种语言之前的那一句（2026-11-18 苏醒：「翻译之后，再次点击是返回原文，再次点击是重新翻译」）。
   * 有值＝框里现在摆的是译文，那颗图标的意思跟着变成「换回原文」；点下去就清空它，
   * 所以第三下是真发一次请求，而不是把旧译文再扣回来——两句之间人是会在框里改字的。
   */
  let promptTranslated = $state<{ text: string; touched: boolean; written: string } | null>(null);

  /** 悬停提示按框里现在这句的主体语言写：中文正文说「译成英文」，不用人先想方向。 */
  const translateTarget = $derived(targetLanguage(prompt));
  const translateLabel = $derived(
    promptTranslated ? "换回翻译前的原文" : "把提示词译成" + TRANSLATE_WORDS[translateTarget],
  );
  const translateTitle = $derived(
    translating
      ? "正在翻译：点一下取消这次翻译"
      : promptTranslated
        ? "换回翻译前的原文\n（再点一次会重新翻一遍）"
        : "译成" + TRANSLATE_WORDS[translateTarget] + "：只翻描述文字，段名、编号、时间、台词一律照抄",
  );

  /** MediaKind 三种里只有图片和视频有对应的技能族：音频那一族不给优化（后端也拒收）。 */
  const skillKind = $derived<PromptSkillKind | null>(mediaKind === "audio" ? null : mediaKind);
  /**
   * 「预设提示词」只给得出图的那几族（2026-12-28 苏醒要的就是图片生成模式）。
   * 视频和音频工作流那句写的是镜头、台词，塞一段「保持同一个人物」的设定进去不相干；
   * 而且那两族的提示词多半已经被工作流自己的结构占满，多一段长文只会挤掉正事。
   */
  const offerCharacterAsset = $derived(mediaKind === "image");

  const offerWorkflowPrompt = $derived(shouldOfferWorkflowPrompt(prompt, workflowPrompt));

  /**
   * 右键菜单那几行：这一族的技能，正在用的那一条高亮文字。
   *
   * 2026-11-16 苏醒：不要「✓ 」那种勾，也不要顶上那行「优化用哪条技能（图片）」的灰标题——
   * 菜单里整片都是技能，那句是给不看界面的人解释界面的。高亮走 ContextMenuItem.active，
   * 读 store 不读 lib 里那份快照：菜单是响应式的，高亮得跟着默认值走。
   */
  const skillRows = $derived.by(() => {
    const kind = skillKind;
    if (!kind) return [];
    const wanted = kind === "video" ? $promptSkillSettings?.default_video_skill : $promptSkillSettings?.default_image_skill;
    return $promptSkills
      .filter((item) => item.kinds.includes(kind))
      .map((item) => ({ item, isDefault: item.id === wanted }));
  });

  const skillMenuItems = $derived.by<ContextMenuItem[]>(() => {
    const kind = skillKind;
    if (!kind) return [];
    if (!skillRows.length) {
      return [{ label: "还没有技能，去建一条", onClick: () => { skillModal = true; } }];
    }
    const picked: ContextMenuItem[] = skillRows.map(({ item, isDefault }) => ({
      label: item.name,
      active: isDefault,
      onClick: () => void chooseSkill(item),
    }));
    return [...picked, { kind: "sep" }, { label: "技能设置…", onClick: () => { skillModal = true; } }];
  });

  const skillTitle = $derived(
    optimizing
      ? "正在按当前技能重写这句，点一下取消"
      : !prompt.trim()
        ? "先写一句提示词，再叫技能重写"
        : "左键：用当前技能重写这句\n右键：换一条技能，或进技能设置",
  );

  /**
   * 一起发给模型的参考图：只带图片族里真挂上素材的格子，编号用格子自己的 ordinal。
   * 空格子时 ordinal 不连续，后端按它把图标成「图 N」——按送过去的先后顺序重编号会把参考错位。
   * 上限 16 是后端的数，超了它整条请求会被顶回来，所以在这头先按编号裁。
   */
  const skillRefs = $derived.by<OptimizeRef[]>(() => {
    const out: OptimizeRef[] = [];
    for (const cell of cells) {
      if ((cell.kind ?? "image") !== "image") continue;
      const hit = refs[cell.key];
      if (hit?.id) out.push({ ordinal: cell.ordinal ?? 1, image_id: hit.id });
    }
    return out.sort((a, b) => a.ordinal - b.ordinal).slice(0, 16);
  });

  /**
   * 右键：先确保清单在手，再把菜单画出来。
   *
   * 顺序不能倒。ContextMenu 有个已知的 Svelte 5 毛病（5.57.0 实测）：菜单开着的时候往 items
   * 里追加条目，新条目的 DOM 不会出来——只多几个空注释节点，长度没变的那种（勾来勾去）反而正常。
   * 所以「先开菜单、清单回来再长全」看着不卡，实际会给人一个永远少两行的菜单。拉一次是本地
   * sidecar 的两个 GET，且 loaded 之后不再拉，只有每回第一次点右键付这点延迟。
   */
  function openSkillMenu(event: MouseEvent) {
    if (!skillKind) return;
    event.preventDefault();
    event.stopPropagation();
    const at = { x: event.clientX + 2, y: event.clientY + 2 };
    void loadPromptSkills()
      .catch((err) => {
        pushToast(errorMessage(err), { kind: "error", ttl: 5000 });
      })
      .then(() => {
        // 拉清单这几毫秒里弹窗可能已经被关掉，别把菜单甩在一个关了的东西上
        if (!open) return;
        skillMenuAt = at;
        skillMenu = true;
      });
  }

  async function chooseSkill(item: PromptSkill) {
    const kind = skillKind;
    if (!kind) return;
    try {
      await setDefaultSkill(kind, item.id);
      pushToast("「" + item.name + "」现在是" + KIND_WORDS[kind] + "提示词的默认技能", { kind: "success" });
    } catch (err) {
      pushToast(errorMessage(err), { kind: "error", ttl: 5000 });
    }
  }

  /**
   * 换掉框里这一句的共同那几步（技能重写、翻译、挑一条预设提示词都走它）：留一版可撤销的快照
   * → 写进去 → 等 DOM 更新之后重算高亮镜像层和框高。少了 touched，反推或来源回来会把
   * 刚写好的那句冲掉；少了 autosize，镜像层和框高还按旧文案量着，字会错位。
   * 撤销把这几样一起还原——改写不落库，能退回原地就够了。
   */
  async function adoptPromptText(next: string) {
    const before = prompt;
    const wasTouched = promptTouched;
    // 只在第一次改写时留快照，连着改写第二句时不动它：撤销要回的是最早手打那句。
    // 一个字都没改就别留——那样点了撤销什么也不发生，看着像坏了。
    if (promptUndo === null && next !== before) promptUndo = { text: before, touched: wasTouched };
    // 整句被换掉，翻译那份快照跟着一起作废：留着它，下一颗「换回原文」会把译文底下
    // 那一句甩进来，三句搅成一团。
    promptTranslated = null;
    prompt = next;
    promptTouched = true;
    await tick();
    autosizePrompt();
  }

  async function writePrompt(next: string, skillName: string, res?: OptimizeResult) {
    await adoptPromptText(next);
    const thin = res?.degraded_refs ? "，参考图只带上 " + res.degraded_refs.sent + " 张" : "";
    // 少带了资料要在小条上说一句：默认那条「丢了要看得见」的规矩。
    // 后端给的reason就是本次的真原因（文戏不带武戏资料），不许在这儿换成别种说法。
    const light = res?.omitted_refs ? "，" + res.omitted_refs.reason : "";
    pushToast("已按「" + skillName + "」重写" + thin + light, {
      kind: "success",
      ttl: 10000,
      // 小条上这颗和框右下角那颗是同一件事，走同一个函数：各存一份「原文」的话，
      // 先点框里那颗再去点小条那颗，会把早就过期的那句甩回来。
      actions: [{ label: "撤销", primary: true, onClick: () => undoPrompt() }],
    });
  }

  /**
   * 两句对调：手上这句存起来，取回上一版。
   *
   * 「存的那一份」是点下去这一刻现取的，不是优化那一刻记下的，所以中途手动改过的字
   * 一个都不丢——不满意撤销回去，再点一下还能回到改过的那一版。这也是不弹确认框的底气：
   * 撤销本身可撤销，误点没有代价。
   */
  function undoPrompt() {
    const prev = promptUndo;
    if (!prev) return;
    // 同一条理由：撤销要回的是技能改写前后那两句，路上不该再夹一份译文快照
    promptTranslated = null;
    promptUndo = { text: prompt, touched: promptTouched };
    prompt = prev.text;
    promptTouched = prev.touched;
    void tick().then(() => autosizePrompt());
  }

  /**
   * 挑一条预设顺带切到哪一档比例——这一档现在长在预设自己身上（2026-12-28 苏醒先是
   * 「点了角色资产，生图比例自动到 4:3」，同日又改口「新增一个绑定尺寸比例的按钮，按钮
   * 下拉可以选不同比例绑定」）：那颗钮不再管比例是多少，只管把那条绑的那一档切过去。
   *
   * 当初那句理由没变：设定写的是三宫格半身像，出图还停在「原始比例」或 1:1 时，长文等于
   * 白写一半。变的只是这个数由谁定——由写这条预设的人定，不由这颗钮替他定。
   */
  /** 切档位那一次的改动记录，只留给小条上那颗撤销用。 */
  type AssetRatioUndo = { key: string; from: string | number | null };

  /**
   * 把比例那一格切到 wanted，改动前那一格的值交回去给撤销。
   *
   * wanted 是空串＝这条预设不绑比例：那一格是他自己在参数弹层里挑的，一颗预设钮不许动它。
   * 这份工作流没有这一档、或者本来就在这一档 → 同样返回 null，什么都不动，小条上也不提比例：
   * 没说出口的那句是「什么都没动」，不是「忘了说」。绝不替工作流发明一个它没给过的档。
   */
  function applyAssetRatio(wanted: string): AssetRatioUndo | null {
    if (!wanted) return null;
    const hit = ratioOptionFor(selectSlots, controls, wanted);
    if (!hit || !hit.changed) return null;
    controls[hit.key] = hit.option;
    return { key: hit.key, from: hit.from };
  }

  /**
   * 撤销那一步里把比例放回去。
   *
   * 提示词那颗撤销（框右下角）不管比例：它管的是那一句字，比例是看得见、点一下就换回来的
   * 参数，两件事各退各的，免得在框里改完字顺手把人的档位也改了。
   */
  function undoAssetRatio(undo: AssetRatioUndo) {
    if (undo.from !== null) controls[undo.key] = undo.from;
  }

  /**
   * 清单里每条正文「去掉首尾空白」的那一份，只在清单本身变了时重算。
   * 正文最长 2MB，比对挂在每次按键上现 trim 一遍不值。
   */
  const assetTextKeys = $derived($characterPresets
    .map((item) => ({ name: item.name, text: item.text.trim() }))
    .filter((item) => item.text));

  /**
   * 框里这一句正好是清单里某一条时的那一条（2026-12-28 苏醒：「我希望选完之后，预设提示词这
   * 几个字跟着变。比如我选了人物三视图，『预设提示词』5个字会变成『人物三视图』」）。
   *
   * 认的是框里那句字，不是「上一次点了哪条」那份记忆——框里的字才是「现在用的是哪条」的真源。
   * 三条因此自己就对了，不用另养一份状态去对齐：
   * ① 撤销把那句退回去，钮上的字跟着退回「预设提示词」；
   * ② 换一张图重开弹窗，框里就是某条正文时用那条的名字，是手打的就说「预设提示词」；
   * ③ 在框里改过字，那句已经不是清单里的任何一条，就不冒充某一条——还挂着名字会让人以为
   *    再点一次「替换」是白点，而实际上那一下会把他改的字整句冲掉。
   * 清单是点开菜单才懒拉的：没拉到手时认不出来，那就先写「预设提示词」——不为认一个名字替
   * 百分之九十九不点这颗钮的人多打一条请求（那条懒加载的规矩钉在「悬停标题」那条用例上）。
   * 比的是去掉首尾空白的正文：填进框里的正是这一份（clone.ts 的 replaceCharacterAsset）。
   * 两条撞同一段正文时取清单里靠前的那条。
   */
  const assetApplied = $derived.by(() => {
    const now = prompt.trim();
    if (!now) return null;
    return assetTextKeys.find((item) => item.text === now) ?? null;
  });

  /** 那颗钮上写的那几个字：框里是清单里某条正文就报那条的名字，否则还是「预设提示词」。 */
  const assetLabel = $derived(assetApplied ? assetApplied.name : "预设提示词");

  /**
   * 下拉菜单上那几行：清单里的预设 + 「管理预设…」。
   *
   * 亮着的那一条＝打了「默认」标记的那一条。口径同技能菜单：在菜单里挑了哪条，下次打开
   * 菜单就亮着哪条，别让「我刚点过的那条」和「亮着的那条」是两个东西。
   * 清单是空的时不画一条死的分隔线，直接给一个进管理弹窗的入口。
   */
  const assetMenuItems = $derived.by<ContextMenuItem[]>(() => {
    const list = $characterPresets;
    if (!list.length) {
      return [{ label: "还没有预设提示词，去建一条", onClick: () => { presetModal = true; } }];
    }
    const picked = list.map((item) => ({
      label: item.name,
      active: item.id === $characterPresetDefaultId,
      onClick: () => void insertCharacterAsset(item),
    }));
    return [...picked, { kind: "sep" }, { label: "管理预设…", onClick: () => { presetModal = true; } }];
  });

  /**
   * 点开「预设提示词」：菜单贴在这颗钮的下沿画出来，右沿跟按钮右沿对齐。
   *
   * 左键、右键走的是同一个入口。原来是左键直接填「默认」那条、右键才出菜单——一颗钮两套
   * 手感，而且清单里有什么非得按右键才看得见（2026-12-28 苏醒：「做给下拉菜单，可以选我
   * 预设的提示词」）。右键留着，是给已经养成按右键的那只手兜底，不是另一套功能。
   *
   * stopPropagation 是给 ContextMenu 挂在 window 上那颗「点外面就关」的监听用的：不挡住它，
   * 同一次点击刚把菜单打开就被自己关掉。
   *
   * 先拉清单再画菜单，顺序不许倒——ContextMenu 在 Svelte 5.57.0 上有个已知毛病：菜单开着时
   * 往 items 里追加条目，新条目只多出几个空注释节点。清单 loaded 之后不再拉，
   * 只有每回第一次点付这点延迟（口径同 openSkillMenu）。
   */
  function openAssetMenu(event: MouseEvent) {
    if (!offerCharacterAsset || assetBusy || promptLocked) return;
    event.preventDefault();
    event.stopPropagation();
    // 再点一下就收起来。上面那颗 stopPropagation 挡住了 ContextMenu 挂在 window 上的
    // 「点外面就关」，这一颗自己不留这条退路，就成了点两下还关不掉。
    if (assetMenu) {
      assetMenu = false;
      return;
    }
    // 菜单要贴的是这颗钮，不是鼠标指针。量不到它（还没画出来）才退回指针位置。
    const box = assetBtnEl?.getBoundingClientRect();
    const at = box && box.right > box.left
      ? { x: box.left, y: box.bottom + 4, right: box.right }
      : { x: event.clientX + 2, y: event.clientY + 2 };
    void loadCharacterPresets()
      .catch((err) => {
        pushToast(errorMessage(err), { kind: "error", ttl: 5000 });
      })
      .then(() => {
        // 拉清单这几毫秒里弹窗可能已经被关掉，别把菜单甩在一个关了的东西上
        if (!open) return;
        assetMenuAt = at;
        assetMenu = true;
      });
  }

  /** 那颗钮的悬停提示：框里现在是哪一条、清单里有几条、默认是哪一条，都说在 pointer 上。 */
  const assetTitle = $derived.by(() => {
    if (promptLocked) return promptLockNote;
    const list = $characterPresets;
    // 清单是点开菜单才懒拉的：没拉到手就不许编一个条数出来。
    if (!list.length) return "挑一条预设提示词填进提示词框\n（还没有预设，菜单里可以先建一条）";
    const marked = presetToInsert(list, $characterPresetDefaultId);
    const tail = "共 " + list.length + " 条，默认是「" + (marked ? marked.name : "还没有") + "」";
    // 钮上写的已经是某条的名字了，第一句就先说清「框里现在是这一条」，别让人再猜这名字是什么意思。
    if (assetApplied) {
      return "框里现在是「" + assetApplied.name + "」这一条预设\n点一下换一条（" + tail
        + "）；菜单末尾可以新建、修改、管理";
    }
    return "挑一条预设提示词填进提示词框（" + tail + "）\n菜单末尾可以新建、修改、管理";
  });

  /**
   * 「预设提示词」：用菜单里挑中那一条整句替换这句提示词，顺带把出图比例切到它绑的那一档。
   *
   * 来路只有「菜单里挑了一条」这一种——这颗钮自己不再替人挑一条（0.2.62 之前左键填「默认」
   * 那条，这一版起是下拉清单：挑哪条是他点的，不该由这颗钮猜）。
   * 挑中的那条顺带成为默认，也就是下次菜单里亮着的那条：他刚点的那条就是下一条要用的那条。
   * 框里空着是填进去，已经有话就是把那一句整句换掉（原话 2026-12-28 苏醒：「我需要的是替换」）——
   * 这份预设本身就是一整套完整的人物要求，接在手打那句后面只会两套要求互相打架。
   * 框里本来就是这一条时一个字都不改，只在小条上说一声（比例照样切，撤销只退比例）。
   * 被换掉的那一句进 promptUndo，小条上那颗撤销原样退回来。
   */
  async function insertCharacterAsset(preset: CharacterPreset) {
    if (assetBusy || promptLocked) return;
    assetBusy = true;
    try {
      const list = await loadCharacterPresets();
      const hadOwnText = Boolean(prompt.trim()); // 原本有字就是被换掉了一句，小条要说实话
      const next = replaceCharacterAsset(prompt, preset.text);
      // 挑的那条顺带成为默认：菜单已经关了，不标一下他会以为刚才点的那条没生效。
      let becameDefault = false;
      if (preset.id !== list.default_id) {
        await choosePresetAsDefault(preset.id);
        becameDefault = true;
      }
      // 比例跟着一起切：文案填进去、档位还停在原处，这一趟就只办了一半。
      // 切到哪一档是这条预设自己说的，不绑定的那条就什么都不动。
      const wanted = presetRatioOf(preset);
      const ratio = applyAssetRatio(wanted);
      const note = ratio ? "，出图比例切到 " + wanted : "";
      if (next === null) {
        pushToast("这句提示词里已经有「" + preset.name + "」了" + note, {
          kind: "info",
          // 只动了比例也给那颗撤销：档位是他没让我改的东西，改了就给退路。
          ttl: ratio ? 10000 : 4000,
          actions: ratio ? [{ label: "撤销", onClick: () => undoAssetRatio(ratio) }] : undefined,
        });
        return;
      }
      await adoptPromptText(next);
      // 框里原本有字就说「替换」：他被换掉了一句，这一下得看得见，旁边就是撤销
      pushToast((hadOwnText ? "已替换成「" : "已填入「") + preset.name + "」" + note
        + (becameDefault ? "，已设为默认" : ""), {
        kind: "success",
        ttl: 10000,
        // 和框右下角那几颗同一个撤销：换错了、多点了一下，点一下回到点之前那一句；
        // 顺带把这一颗改掉的比例一起退回去——一次点击动的两处，一次撤销全收回。
        actions: [{
          label: "撤销",
          primary: true,
          onClick: () => {
            undoPrompt();
            if (ratio) undoAssetRatio(ratio);
          },
        }],
      });
    } catch (err) {
      pushToast(errorMessage(err), { kind: "error", ttl: 6000 });
    } finally {
      assetBusy = false;
    }
  }

  async function optimizePrompt() {
    const kind = skillKind;
    if (!kind || optimizing) return;
    const original = prompt;
    if (!original.trim()) return;
    let toastId = 0;
    optimizing = true;
    try {
      await loadPromptSkills();
      const skill = pickSkillFor(kind);
      if (!skill) {
        pushToast("这一族还没有可用的技能：右键那颗图标，先建一条", { kind: "error", ttl: 6000 });
        return;
      }
      const ctl = new AbortController();
      optimizeAbort = ctl;
      toastId = pushToast("正在用「" + skill.name + "」重写…", {
        kind: "progress",
        ttl: 0,
        actions: [{ label: "取消", onClick: () => ctl.abort() }],
      });
      const res = await promptSkillsApi.optimize(
        skill.id,
        {
          prompt: original,
          kind,
          refs: skill.with_refs ? skillRefs : [],
          // 把弹窗上选的戏种、武打速度、时长、比例一起送过去：技能正文里那些
          // 「按界面上选的戏种写」否则全是空话，模型只看得到这段文字
          context: controlContextLine(template, controls),
          // 戏种另外走一个结构化字段：上面那行是给模型读的话，这一条是给服务端用来
          // 决定这次带哪几份资料（文戏不带武戏那三份）。标签会被用户改，话会被截短，
          // 只有这一个字段是稳的。
          scene_type: sceneTypeOf(template, controls),
        },
        ctl.signal,
      );
      const lost = missingMarks(original, res.prompt);
      if (lost.length) {
        // 模型把 @图片N / <Picture N> 改写掉了：写回去那格参考就静默失效。默认不写，让人自己决定——
        // 参考悄悄不生效比措辞难看得多，而且不报错。
        pushToast("「" + skill.name + "」把 " + lost.join("、") + " 弄丢了，没有写回", {
          kind: "error",
          ttl: 9000,
          actions: [{ label: "仍然写入", onClick: () => void writePrompt(res.prompt, skill.name, res) }],
        });
        return;
      }
      await writePrompt(res.prompt, skill.name, res);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") pushToast("已取消这次优化", { kind: "info" });
      else pushToast(errorMessage(err), { kind: "error", ttl: 6000 });
    } finally {
      if (toastId) dismissToast(toastId);
      optimizeAbort = null;
      optimizing = false;
    }
  }

  /**
   * 从中英互译切回原文。
   *
   * 手上这一版（中途手改过的字也在里面）交给撤销那颗保管，和 undoPrompt 同一个对调口径：
   * 来回切一句字都不丢。快照顺手清掉——所以再点那颗是重新翻一遍，不是读旧译文，
   * 这是苏醒点名要的第三下语义。
   */
  function backToOriginal() {
    const prev = promptTranslated;
    if (!prev) return;
    promptTranslated = null;
    // 只有人在译文上动过手，才把这一版交给撤销那颗保管：没动过的话，这里丢掉的只是一句随时能
    // 重翻一遍的译文，而撤销那颗保管着的往往是手打的原句——那才是回不来的东西。
    if (prompt !== prev.written) promptUndo = { text: prompt, touched: promptTouched };
    prompt = prev.text;
    promptTouched = prev.touched;
    void tick().then(() => autosizePrompt());
  }

  /** 译文写回框里，并留下原文那份快照——那颗图标跟着从「译成英文」翻成「换回原文」。 */
  async function writeTranslation(original: string, next: string, res: TranslateResult) {
    promptTranslated = { text: original, touched: promptTouched, written: next };
    prompt = next;
    promptTouched = true;
    await tick();
    autosizePrompt();
    pushToast("已译成" + TRANSLATE_WORDS[res.target_language] + " · " + res.model_name, {
      kind: "success",
      ttl: 10000,
      // 小条上这颗和框里那颗同一件事、同一个函数：各存一份原文的话，先点框里那颗再点小条那颗，
      // 会把早就过期那一句甩回来（撤销那颗当初就是为这个才合并的）。
      actions: [{ label: "换回原文", primary: true, onClick: () => backToOriginal() }],
    });
  }

  /**
   * 提示词框那颗中英互译（2026-11-18 苏醒：「增加一个中英文互译的图标按钮……点击可以对提示词框的文本
   * 进行翻译，不多加其他的内容。并且翻译之后，再次点击是返回原文，再次点击是重新翻译」）。
   *
   * 点下去那一刻分三条路：正在翻＝取消这一次；框里是译文＝换回原文；其余＝真发一次请求。
   * 它不进技能清单、也不给挑模型的口子：吃的就是反推那一份默认配置，和优化是同一具脑子。
   */
  async function translatePrompt() {
    const original = prompt;
    if (!original.trim() || busy || optimizing || translating) return;
    let toastId = 0;
    translating = true;
    try {
      const ctl = new AbortController();
      translateAbort = ctl;
      toastId = pushToast("正在翻译…", {
        kind: "progress",
        ttl: 0,
        actions: [{ label: "取消", onClick: () => ctl.abort() }],
      });
      const res = await promptSkillsApi.translate(original, ctl.signal);
      const lost = [...missingMarks(original, res.text), ...missingStructure(original, res.text)];
      if (lost.length) {
        // 参考编号、段名、镜头标号或台词块被译没了：写回去那格参考就静默失效、那个节点就吃不到词。
        // 默认不写，让人自己决定——和「仍然写入」那颗按钮当初为的是同一件事。
        pushToast("译文把 " + lost.join("、") + " 弄丢了，没有写回", {
          kind: "error",
          ttl: 9000,
          actions: [{ label: "仍然写入", onClick: () => void writeTranslation(original, res.text, res) }],
        });
        return;
      }
      if (res.text.trim() === original.trim()) {
        // 模型原样退回来：不写、也不记快照。记了就会多一颗「换回原文」，点下去两句一模一样，看着像坏了。
        pushToast("模型一句都没翻，请再点一次或换一家模型", { kind: "error", ttl: 6000 });
        return;
      }
      await writeTranslation(original, res.text, res);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") pushToast("已取消这次翻译", { kind: "info" });
      else pushToast(errorMessage(err), { kind: "error", ttl: 6000 });
    } finally {
      if (toastId) dismissToast(toastId);
      translateAbort = null;
      translating = false;
    }
  }

  function onKey(e: KeyboardEvent) {
    if (!open || pickerSlot !== null) return;
    if (e.key === "Escape") {
      // 画板盖在整块弹窗上面，第一下 Esc 只退它，按「取消」算：这次拖的不落进 controls。
      if (boardOpen) {
        e.preventDefault();
        boardOpen = false;
        return;
      }
      // 遮罩编辑层盖在整块弹窗上面，第一下 Esc 只退它，而且按「取消」算：这次画的不要。
      if (maskOpen) {
        e.preventDefault();
        maskOpen = false;
        return;
      }
      // 技能与预设提示词那四层（一棵右键菜单、一屏下拉菜单 / 两个管理弹窗）比什么都靠上，
      // 第一下 Esc 只收它们。
      if (skillMenu || skillModal || assetMenu || presetModal) {
        e.preventDefault();
        skillMenu = false;
        skillModal = false;
        assetMenu = false;
        presetModal = false;
        return;
      }
      // 弹出的菜单开着时 Esc 先收菜单，别一下把整个弹窗关掉。
      if (mentionOpen || popOpen || wfOpen || kindPop) {
        e.preventDefault();
        mentionOpen = false;
        popOpen = false;
        kindPop = false;
        closeWorkflowPop();
        return;
      }
      // 画布放大着的时候第一下 Esc 先退回全览：一按就把整个弹窗关掉，
      // 等于把人刚放大那一份一起收走了（和图库里那层预览同一个口径）。
      if (canvasEscape?.isZoomed()) {
        e.preventDefault();
        canvasEscape.zoomOut();
        return;
      }
      e.preventDefault();
      onClose();
    }
  }
</script>

  <svelte:window onkeydown={onKey}
    onpointermove={onPromptGripMove} onpointerup={onPromptGripFinish}
    onpointercancel={onPromptGripCancel} onblur={onPromptGripFinish} />

{#if open}
  <!-- 这一层不再糊掉整个窗口（2026-11-04 苏醒：「和放大功能一样，收进缩略图区域，不要模糊背景了，
       和放大一样的纯色背景」）：absolute 落在 <main> 那一列上，底色抄 Lightbox 的 bg-bg。
       侧栏和右侧详情栏因此还在外面——aria-modal 那句假话撤了，role=dialog 留着
       （App / 搜索框 / 侧栏那几处全局快捷键判重认的就是它）。 -->
  <div class="cm-backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="cm-panel" class:is-grabbing={promptGripping} class:is-stacked={stacked} bind:this={panelEl} role="dialog" aria-label="再次创作" use:modalFocus onscroll={() => (refZoom = null)}>
      <!-- 顶栏只留大字那一行（2026-11-11 苏醒：「再次创作四字删除，标题合理上移」）：那四个字在这层的
           可访问名、关闭那颗和入口菜单上都还在，顶栏这一行只回答「我正在用哪一条」。
           底部那颗胶囊管「点进去换一条」，与它不重复。role=dialog 的 aria-label 照留。 -->
      <header class="cm-top">
        <div class="cm-heading">
          <p class="cm-title">{wfDetail || "未选工作流"}</p>
        </div>
        <button class="cm-close" aria-label="关闭再次创作" onclick={onClose}><Icon name="x" size={16} /></button>
      </header>

      <!-- 选了云端 API 就不再挂这条横幅：出图走服务商的 HTTP 接口，本机 ComfyUI 在不在
            跟这一趟没有任何关系。以前不分族，选了 MiniMax 出图，顶上照样拍一句「连不上
            ComfyUI」，等于让人先去开一台根本用不上的机器。本机工作流那侧原样保留。 -->
      {#if !isCloud && (!$comfyuiStatus.enabled || !$comfyuiStatus.running)}
        <div class="cm-banner" role="status">
          <span>{$comfyuiStatus.enabled ? ($comfyuiStatus.reason ? `连不上 ComfyUI：${$comfyuiStatus.reason}` : `连不上 ComfyUI（${$comfyuiStatus.url}），先把它启动起来才能出图。`) : "ComfyUI 集成没打开，去设置 → ComfyUI 里启用。"}</span>
          <button class="cm-btn" disabled={probing} onclick={() => void refreshComfyui()}>{probing ? "探测中…" : "重新探测"}</button>
        </div>
      {/if}

      <div class="cm-body" class:is-stacked={stacked}>
        <div class="cm-left">
          {#if busy && job}
            <!-- 生成中：这一格不再摆一张静止的旧图。底图慢慢呼吸、一条光带慢慢扫过去，中间那张卡说清三件
                 事——在等哪一份、走到第几步、已经等了多久。条子按状态台阶往前走：后端不给整条工作流的剩余
                 时间，就不编一条会自己爬的假百分比。动效只说「它还活着」，不催人。 -->
            <div class="cm-stage" class:is-ratio={Boolean(stageAspect)}
              style={stageAspect ? `--cm-stage-ar-w: ${stageAspect.w}; --cm-stage-ar-h: ${stageAspect.h};` : undefined}
              data-stage={job.state}>
              <!-- 呼吸的底图、红晕、扫光收进同一个帧，裁切只交给帧：状态卡不在帧里，
                   窄窗口 + 竖比例时比例框比卡还窄（2026-11-11 探针量过：860x700 那一档 9:16 的框
                   只有 87 宽，而卡 206），裁在框里就是「生成中」几个字被削掉一半。 -->
              <span class="cm-stage-frame" aria-hidden="true">
                {#if stageGhost}
                  <img class="cm-stage-ghost" src={stageGhost} alt="" aria-hidden="true" draggable="false" />
                {/if}
                <span class="cm-stage-veil"></span>
                <span class="cm-stage-beam"></span>
              </span>
              <div class="cm-stage-card">
                <span class="cm-stage-orb" aria-hidden="true"><i></i><i></i><i></i></span>
                <p class="cm-stage-line" role="status">{stageLine}</p>
                <p class="cm-stage-clock" aria-hidden="true">已等 {waitedLabel(waited)}</p>
                <div class="cm-stage-bar" aria-hidden="true"><span style="width: {stagePercent}%"></span></div>
                <p class="cm-stage-steps" aria-hidden="true">
                  {#each STAGES as st, si (st.state)}
                    <span class="cm-stage-step" class:is-now={si === stageIndex} class:is-past={stageIndex > si}>{st.word}</span>
                  {/each}
                </p>
              </div>
            </div>
          {:else if canvasPrototype && done && canvasBatches.length}
            <!-- 画布分支（?cm_canvas=1）：整批铺开、点哪张看哪张、旧批变淡。
                 下面那条原样留着——两条分支并存，实拍对比过再决定撤哪条。 -->
            <CloneCanvas batches={canvasBatches} {onOpenImage} onCamera={(api) => (canvasEscape = api)} />
          {:else if heroOutput && heroShowsOutput}
            {@const out = heroOutput}
            <!-- 生成完直接在这格看新东西（2026-11-04 苏醒：「生成后，这里展示新生成的内容」）。
                 整块点下去 = 到图库里看那一份（图片进对比、视频进播放器，由父组件分派）；一次出几份时
                 中间那两颗箭头换着看，卡底那排小缩略图仍旧负责跳到图库。 -->
            <button class="cm-hero-out" aria-label={`在图库中打开刚生成的第 ${out.id} ${out.kind === "image" ? "张" : "条"}`}
              onclick={() => onOpenImage?.(out.id, out.kind)}>
              <img class="cm-hero cm-hero-new" src={backendUrl(heroOutSrc(out))}
                alt={out.kind === "image" ? "刚生成的画面" : ""} draggable="false" />
              {#if out.kind !== "image"}
                <span class="cm-hero-out-play" aria-hidden="true"><Icon name="play" size={20} /></span>
              {/if}
              <span class="cm-hero-out-hint" aria-hidden="true"><Icon name="external-link" size={12} />在图库中打开</span>
            </button>
            {#if outputChips.length > 1}
              <div class="cm-hero-pager">
                <button class="cm-hero-nav" aria-label="看上一份产出" onclick={() => stepHeroOut(-1)}><Icon name="chevron-left" size={14} /></button>
                <span class="cm-hero-count">{heroOutIndex + 1} / {outputChips.length}</span>
                <button class="cm-hero-nav" aria-label="看下一份产出" onclick={() => stepHeroOut(1)}><Icon name="chevron-right" size={14} /></button>
              </div>
            {/if}
            {#if maskTemplate || boardSlots}
              <!-- 这一格刚让给新产出。想确认遮罩圈在原图的哪儿、上一次画板补的是哪几条边，
                   切回去看一眼，再点回来 -->
              <button class="cm-mask-corner is-top-right" onclick={() => (maskBack = true)} aria-label="回看参考图">
                <Icon name="mask" size={12} />回看参考图
              </button>
            {/if}
          {:else if boardSlots}
            <!-- 扩图这条：这一格摆的就是画板要补的那张底图，左上角那颗直接开画板。
                 这一族不给「画遮罩」入口——随包那条正文里没有一处接 MASK 输出（后端认的就是这件事），
                 而它的主指令是整张图一个字不改、只在四边补：涂了范围也不会有任何区别，摆在那儿只是让人白涂。 -->
            <div class="cm-mask-hero">
              {#if boardSrc}
                <img class="cm-hero" src={boardSrc} alt={boardRef?.filename ?? ""} draggable="false" />
              {:else}
                <div class="cm-hero cm-hero-empty">{boardCell?.label ?? "参考图"} 还空着，先放一张图才能开画板</div>
              {/if}
              <button class="cm-mask-corner is-enter" disabled={!boardSrc}
                title={boardSrc ? "在画面上把四边拖开：灰的地方就是这一趟要补的画面" : "先在这一格放一张图"}
                onclick={() => (boardOpen = true)}>
                <Icon name="outpaint" size={12} />扩图画板
              </button>
              {#if heroOutput}
                <!-- 刚点过「回看参考图」就得有路回新产出：那颗按钮长在产出那一格里，切过来就看不见了 -->
                <button class="cm-mask-corner is-top-right" onclick={() => (maskBack = false)} aria-label="回到新产出">
                  <Icon name="external-link" size={12} />回到新产出
                </button>
              {/if}
            </div>
          {:else if maskTemplate}
            <!-- 这份工作流有能画遮罩的参考位：这一格摆那一格里的图，并把画出来的范围叠在旁边。
                 默认那就是被点的这张卡；用户换过素材之后就不是了，画遮罩要看见自己涂在哪儿，
                 所以这一格跟着那一格走，不跟着卡走。 -->
            <div class="cm-mask-hero">
              {#if maskSrc}
                <img class="cm-hero" src={maskSrc} alt={maskRef?.filename ?? ""} draggable="false" />
                {#if maskHere}
                  <img class="cm-mask-tint" src={maskHere.tint} alt="" aria-hidden="true" draggable="false" />
                {/if}
              {:else}
                <div class="cm-hero cm-hero-empty">{maskCell?.label ?? "参考图"} 还空着，先放一张图才能画遮罩</div>
              {/if}
              <button class="cm-mask-corner is-enter" disabled={!maskSrc}
                title={maskSrc ? "涂上要改的地方；没涂的地方一个字都不动" : "先在这一格放一张图"}
                onclick={() => { maskAt = maskCellKey; maskOpen = true; }}>
                <Icon name="mask" size={12} />{maskEntryLabel(maskHere)}
              </button>
              {#if maskHere}
                <button class="cm-mask-corner is-bottom-right" onclick={clearMaskHere}
                  aria-label={`撤掉${maskCell?.label ?? "这张"}的遮罩`}>撤掉遮罩</button>
              {/if}
              {#if heroOutput}
                <button class="cm-mask-corner is-top-right" onclick={() => (maskBack = false)} aria-label="回到新产出">
                  <Icon name="external-link" size={12} />回到新产出
                </button>
              {/if}
            </div>
          {:else}
            {#if image?.kind === "video" && image.playable !== false && image.play_url}
                <!-- 视频卡的左边直接能播：再次创作要抄的常常是片子里的节奏、运镜和转场，
                     只给一张首帧等于让人凭记忆写提示词。放不出来的容器（playable=false）退回海报帧。 -->
                <!-- svelte-ignore a11y_media_has_caption -->
                <video
                  class="cm-hero"
                  src={backendUrl(image.play_url)}
                  poster={image.thumbnail_url ? backendUrl(image.thumbnail_url) : undefined}
                  controls
                  playsinline
                  preload="metadata"
                  aria-label={`预览${image.filename}`}
                >
                  <span>这个容器放不出来，去图库里用外部播放器看。</span>
                </video>
              {:else if image?.kind === "audio"}
                <!-- 音频卡的左边：波形 + 一条原生播放器。写提示词时能就地听这段参考音色，
                     不用回图库放一遍再回来；波形是后端画好的那张（thumbnail_url）。 -->
                {#if image.thumbnail_url}
                  <img class="cm-hero cm-hero-wave" src={backendUrl(image.thumbnail_url)} alt={image.filename} />
                {/if}
                {#if image.playable !== false && (image.play_url || image.original_url)}
                  <!-- svelte-ignore a11y_media_has_caption -->
                  <audio
                    bind:this={heroEl}
                    class="cm-hero-audio"
                    src={backendUrl(image.play_url || image.original_url!)}
                    controls
                    preload="metadata"
                    aria-label={`预览${image.filename}`}
                    onplay={stopVoiceSample}
                  ></audio>
                {/if}
              {:else if image?.original_url || image?.thumbnail_url}
                <img class="cm-hero" src={backendUrl(image.original_url || image.thumbnail_url!)} alt={image.filename} />
              {:else}
                <div class="cm-hero cm-hero-empty">没有预览</div>
              {/if}
          {/if}
          {#if heroCaption || heroRealSize || heroPlannedSize}
            <div class="cm-hero-meta">
              {#if heroCaption}
                <!-- 文件名回到展示图下面（旧图那一版有）：一次出几份、或者从这一格跳回图库时，认的就是它。 -->
                <p class="cm-hero-name" title={heroCaption}>{heroCaption}</p>
              {/if}
              {#if heroRealSize}
                <!-- 这一格摆的是哪一份，就报哪一份的真实账：出片之后是产出的实测数，还没出片是手上这份素材的。 -->
                <p class="cm-hero-dims" title={heroShowsOutput ? `这一份实际出图的${heroRealWords}` : `这张素材的实际${heroRealWords}`}>
                  <span class="sr-only">实际{heroRealWords}</span>{heroRealSize}
                </p>
              {/if}
              {#if heroPlannedSize}
                <!-- 这一趟会出多大：公式和 ComfyUI 那台 ResolutionSelector 同一份，挑完比例与分辨率就落地，
                     不用等跑完才发现尺寸不对。认不出这两个数的工作流（云端、局部重绘）不会走到这里。
                     前面那颗小魔杖不是装饰：它和左边那颗窄体数字挨着排，不说清就会被读成同一个数。 -->
                <p class="cm-hero-dims cm-hero-dims--planned" title="按当前比例与分辨率，这一趟会出这么大的图">
                  <span class="sr-only">将生成</span><Icon name="wand" size={12} />{heroPlannedSize}
                </p>
              {/if}
            </div>
          {/if}
        </div>

        <div class="cm-right">
          {#if !templatesLoaded}
            <p class="cm-note">正在读取工作流…</p>
          {:else if !template}
            <div class="cm-empty">
              <p>还没有工作流。导出一份 ComfyUI 的 API 格式工作流 JSON，{cardKind === "video" ? "之后每条片子点一下就能再出一条。" : cardKind === "audio" ? "之后每段配音点一下就能换词重配。" : "之后每张图点一下就能再出一张。"}</p>
              <button class="cm-btn cm-btn-accent" disabled={workflowLoading} onclick={() => wfInput?.click()}>
                {workflowLoading ? "正在读取…" : "加载本地工作流 JSON"}
              </button>
              {#if onOpenSettings}
                <button class="cm-btn" onclick={() => onOpenSettings(CLONE_SETTINGS_TAB)}>去设置里看说明</button>
              {/if}
            </div>
          {:else}
            <!-- 这层 display:contents 的壳不是多余的：happy-dom 里「以注释锚点开头的
                 模板片段」一旦被渲染成 if 分支，Svelte 取子节点就会错位并抛错，
                 测试环境整个弹窗直接白屏。包一层容器让片段的第一个节点变成元素。 -->
            <div class="cm-form">
            <!-- 生成方式不做成开关：放了几个参考就是哪种方式（0 文生图 / 1 单图 / 2+ 多图），
                 开关能和实际画面打架，数量不会。当前方式只在标题里报一下。 -->
            {#if audioModes.length > 1}
              <!-- 出声方式放最上面：它决定下面到底要不要参考音频，摆在参考区下面就得先往下找一趟。 -->
              <section class="cm-block">
                <p class="cm-block-title">音频模式</p>
                <div class="cm-seg" role="radiogroup" aria-label="音频模式">
                  {#each audioModes as item (item.id)}
                    <button class="cm-seg-item cm-seg-mode" role="radio" aria-checked={item.id === templateId}
                      class:is-on={item.id === templateId} disabled={busy}
                      title={busy ? `生成中不能换出声方式：${templateDisplayName(item.name)}` : `换成「${templateDisplayName(item.name)}」`}
                      onclick={() => pickTemplate(item.id)}>{audioModeLabel(item.name)}</button>
                  {/each}
                </div>
              </section>
            {/if}


            <section class="cm-block">
              <!-- composer 那张卡：素材、话、按钮是同一次表达，共用一张卡、一份内边距（2026-11-04 苏醒：像图二
                 那个 composer）。卡里那两行小标题 11-04 撤过一轮，2026-11-10 照旧图放回来——
                 上下排之后每块上面没名字就不成组了；「完整提示词」用的是工作流给的槽位名。 -->
              <div class="cm-composer" title={composerNote}>
                <!-- 参考在上、话在下（2026-11-10 照旧图改回来）：两块各带一行小标题，上下排读着是一件事的
                 两步——先给素材，再写话。一条参考位都没有（纯文生图、只填音色描述）时上面那一排
                 整块不摆，话独占这张卡。 -->
                <div class="cm-input-row">
                  {#if cells.length}
                    <p class="cm-block-title">替换或上传参考</p>
                    <!-- 这一排是参考素材：几族混着放（图片 → 视频 → 音频），末尾一颗不绑族的「+ 参考」。
                         横排不叠（2026-11-10 照旧图改回来），每格 = 一张照片 + 下面那行编号，
                         「图片1／图片2」写在格子底下，一眼数得出这是几份不同的东西；
                         --z 仍旧顺着给（后挂的压在前面那张上头，鼠标抬起时不互相吃），末尾那颗
                         「+ 参考」在最上面——它是下一个要动的地方。可访问名管的是整块参考区，
                         「（单图编辑）」这半句挂在那儿，读屏和测试都还拿得到。
                         只有一族时格子来自 visibleRefCells（已填的 + 一颗空格子）。 -->
                    <div
                      class="cm-ref-stack"
                      bind:this={refStackEl}
                      role="group"
                      aria-label={rowAria}
                      onpaste={(e) => {
                        const files = Array.from(e.clipboardData?.files ?? []);
                        if (files.length) { e.preventDefault(); void importFiles(files, null); }
                      }}
                    >
                      {#each rowCells as item, i (item.cell.key)}
                        {@const picked = refs[item.cell.key]}
                        <div
                          class="cm-ref-cell"
                          class:is-drop-target={refDropSlot === item.cell.key}
                          data-ref-slot={item.cell.key}
                          style="--z: {i + 1}"
                          role="group"
                          aria-label={item.cell.label}
                          onmouseenter={(e) => refZoomFor(e.currentTarget as HTMLElement, picked, item.cell.label)}
                          onmouseleave={() => (refZoom = null)}
                          onfocusin={(e) => refZoomFor(e.currentTarget as HTMLElement, picked, item.cell.label)}
                          onfocusout={() => (refZoom = null)}
                          ondragover={(e) => e.preventDefault()}
                          ondrop={(e) => {
                            const files = Array.from(e.dataTransfer?.files ?? []);
                            if (files.length) { e.preventDefault(); void importFiles(files, item.cell.key); }
                          }}
                        >
                          {#if picked}
                            <div class="cm-tile media-chip" class:cm-tile-audio={item.kind === "audio"} title={`${item.cell.slotLabel}｜${picked.filename}`}>
                              <!-- 整块缩略图本身就是「换一份」：那颗小圆钮只有悬停才亮，点画面别处毫无反应，
                                   用户以为参考换不了（真机实测）。圆钮降级成提示，点哪儿都开选择器。 -->
                              <button class="cm-tile-pick" aria-label={`替换${item.cell.label}`} onclick={() => (pickerSlot = item.cell.key)}>
                                <img class="cm-tile-img" src={backendUrl(picked.thumbnail_url || picked.original_url!)} alt={picked.filename} />
                                <span class="cm-tile-swap" aria-hidden="true"><Icon name="swap" size={14} /></span>
                              </button>
                              <button class="cm-tile-x" aria-label={`移除${item.cell.label}`} onclick={() => removeRef(item.cell.key)}>
                                <Icon name="x" size={12} />
                              </button>
                              {#if maskBadgeText(maskEdits[item.cell.key])}
                                <!-- 84px 的格子认不出涂了哪儿，但至少要说清这一格是带着范围去生成的 -->
                                <span class="cm-mask-flag" title="这一格画了遮罩">{maskBadgeText(maskEdits[item.cell.key])}</span>
                              {/if}
                            </div>
                          {:else}
                            <button class="cm-tile cm-tile-add" aria-label={addLabel(item.kind, item.cell.label)} title={addTitle(item.kind)} onclick={() => (pickerSlot = item.cell.key)}>
                              <Icon name="plus" size={20} />
                              <span>{item.kind === "image" ? "参考" : REF_KIND_NAMES[item.kind]}</span>
                            </button>
                          {/if}
                          <span class="cm-ref-caption">{item.cell.label}</span>
                        </div>
                      {/each}
                      {#if !singleFamily && openKinds.length}
                        <!-- 这一颗不绑族：点进去几族一起挑，选到哪一族就落那一族的第一个空位。 -->
                        <button
                          class="cm-tile cm-tile-add cm-ref-add"
                          style="--z: {stackCount + 1}"
                          aria-label="添加参考素材"
                          title={addAnyTitle}
                          ondragover={(e) => e.preventDefault()}
                          ondrop={(e) => {
                            const files = Array.from(e.dataTransfer?.files ?? []);
                            if (files.length) { e.preventDefault(); void importFiles(files, null); }
                          }}
                          onclick={() => (pickerSlot = ADD_ANY)}
                        >
                          <Icon name="plus" size={20} />
                          <span>参考</span>
                        </button>
                      {/if}
                    </div>
                  {/if}
                  <div class="cm-prompt-col">
                    <div class="cm-prompt-head">
                      <p class="cm-block-title">{promptBlockTitle || "完整提示词"}</p>
                      {#if offerCharacterAsset}
                        <!-- 预设提示词（2026-12-28 苏醒先要的是「增加一个角色资产按钮，点击的时候把这个文件的文字自动输入到完整提示词框中」，
                             同日改成下拉：「按钮显示改为预设提示词，然后做给下拉菜单，可以选我预设的提示词」）。
                             摆在小标题这行的右端：它整句替换的是提示词这一块的内容，属于提示词这一块，
                             不是上面那一排参考素材的按钮，所以不跟它们挤在一排。
                             aria-haspopup + 那颗 chevron：这颗点下去是开一屏清单，不是直接办事，长相上得说清楚。 -->
                        <button class="cm-asset" type="button" bind:this={assetBtnEl}
                          disabled={promptLocked || assetBusy} aria-busy={assetBusy}
                          aria-haspopup="menu" aria-expanded={assetMenu}
                          title={assetTitle}
                          onclick={openAssetMenu}
                          oncontextmenu={openAssetMenu}><span class="cm-asset-name">{assetLabel}</span><Icon
                             name="chevron-down" size={12} /></button>
                      {/if}
                    </div>
                    <div class="cm-prompt-wrap" class:has-tools={skillKind !== null || offerWorkflowPrompt} class:is-locked={promptLocked}>
                      <div class="cm-prompt-bg" bind:this={promptBg} aria-hidden="true">
                        {#each mentionChunks(prompt) as chunk, i (i)}
                          <span class:cm-mention-hl={chunk.mention}>{chunk.text}</span>
                        {/each}
                      </div>
                      <textarea id="clone-prompt" class="cm-textarea cm-textarea-mirror" bind:this={promptEl} oninput={onPromptInput} onkeydown={onPromptKeydown} onscroll={syncPromptBg} rows="1" aria-label="提示词" placeholder={promptPlaceholder(mediaKind, refNoun, cells.length > 0)} title={promptLocked ? promptLockNote : promptFoot} readonly={promptLocked} bind:value={prompt}></textarea>
                      <!-- 右下角这颗拉高手柄（2026-11-10 苏醒：「提示词输入框右下角加一个拉高提示词的功能」）。
                           它改的是 promptUserH 那一档高度，所以拖完接着打字不会被打回原形；
                           双击（或聚焦后按 Home）退回「跟着内容长」。 -->
                      <!-- 它调的就是「提示词框多高」这一个数，所以按 slider 报给读屏：念得出「拉高提示词框 · 自动高度」，
                           上下键与拖动改的是同一个值。Svelte 的 a11y 表认 slider 是可交互角色，不必再挂 svelte-ignore。 -->
                      <div class="cm-prompt-grip" class:is-live={promptGripping} role="slider"
                        aria-label="拉高提示词框" aria-orientation="vertical" tabindex="0"
                        aria-valuemin={PROMPT_MIN_H} aria-valuemax={promptHardMaxH()}
                        aria-valuenow={promptShownH} aria-valuetext={promptUserH === null ? "自动高度" : `已固定 ${promptShownH}px`}
                        title={"按住上下拖动：调提示词框的高度\n双击：恢复跟着内容长高"}
                        onpointerdown={onPromptGripDown} onkeydown={onPromptGripKey}
                        ondblclick={resetPromptHeight}></div>
                      {#if skillKind || offerWorkflowPrompt}
                        <!-- 提示词框右下角这一排（2026-11-12 苏醒：「这个图标（即载入工作流内置提示词图标）也去掉圆框描边，
                                放在优化提示词图标左侧」+「优化之后旁边还有一个撤销按钮」）：
                                左「载入工作流内置的提示词」、中「换回上一版提示词」、再往右「译成另一种语言」、
                                最右「按技能优化」。谁的条件不成立谁不在，最右边那颗永远贴在同一格上；
                                这几颗都是裸图标——静止压暗，滑过或聚焦才亮。 -->
                        <div class="cm-prompt-tools">
                          {#if offerWorkflowPrompt}
                            <button class="cm-wand" type="button"
                              aria-label="载入工作流内置提示词" title={promptLocked ? promptLockNote : "载入工作流内置的提示词"}
                              disabled={promptLocked}
                              onclick={() => { promptTouched = true; prompt = workflowPrompt; }}
                            ><Icon name="wand" size={14} /></button>
                          {/if}
                          {#if promptUndo}
                            <!-- 撤销那颗（2026-11-12 苏醒：「提示词经过优化之后，希望旁边还有一个撤销按钮，
                                 点击可以回到原来手动输入的提示词，方便我继续修改手动提示词」）。
                                 只在真被技能改写过之后出现；点一下是两句对调，回去还能回来。 -->
                            <button class="cm-undo" type="button"
                              aria-label="换回上一版提示词" title={promptLocked ? promptLockNote : "换回上一版提示词\n（技能改写前后那两句可以来回切）"}
                              disabled={promptLocked}
                              onclick={undoPrompt}><Icon name="undo" size={14} /></button>
                          {/if}
                          {#if skillKind}
                            <!-- 中英互译那颗（2026-11-18 苏醒：「提示词优化技能图标左侧，我希望增加一个中英文互译的图标按钮，
                                 同步调用提示词反推的 API……翻译之后，再次点击是返回原文，再次点击是重新翻译」）。
                                 紧贴优化那颗左边：这俩是同一件事的两步——先翻成人话，再按技能重写。
                                 只翻描述文字，段名、参考编号、时间、台词一律照抄，这条口径写死在后端那条指令里，
                                 不开放成一条能改的技能：改一行就能把台词和编号一起翻掉。
                                 和右边那颗同进同退：音频工作流不画它，念出来的台词翻成另一种语言等于换个人说话。 -->
                            <button class="cm-translate" class:is-busy={translating} type="button"
                              disabled={!prompt.trim() || busy || optimizing} aria-busy={translating}
                              aria-label={translateLabel} title={translateTitle}
                              onclick={() => (translating ? translateAbort?.abort() : promptTranslated ? backToOriginal() : void translatePrompt())}
                            ><Icon name="translate" size={14} /></button>
                          {/if}
                          {#if skillKind}
                            <!-- 左键＝拿这一族的默认技能重写一句；右键＝换技能、进设置。音频工作流不画它：台词是念出来的
                                 东西，重写一遍等于换个人说话，后端那一族也拒收。 -->
                            <button class="cm-skill" class:is-busy={optimizing} type="button"
                              disabled={!prompt.trim() || busy || translating} aria-busy={optimizing}
                              aria-label={optimizing ? "正在优化提示词，点一下取消" : "用技能优化提示词"}
                              title={skillTitle}
                              onclick={() => (optimizing ? optimizeAbort?.abort() : void optimizePrompt())}
                              oncontextmenu={openSkillMenu}><Icon name="sparkle" size={14} /></button>
                          {/if}
                        </div>
                      {/if}
                      {#if mentionOpen && mentionOptions.length}
                        <div class="cm-pop-scrim" role="presentation" onclick={() => (mentionOpen = false)}></div>
                        <div class="cm-mention" style="left: {mentionBox.left}px; top: {mentionBox.top}px;" role="listbox" aria-label="引用素材">
                          <p class="cm-mention-title">引用素材</p>
                          {#each mentionOptions as item, index (item.add ? "add" : item.key)}
                            <button class="cm-mention-item" class:is-on={index === mentionIndex} class:cm-mention-add={item.add}
                              role="option" aria-selected={index === mentionIndex}
                              onmousedown={(e) => e.preventDefault()} onclick={() => void chooseMention(item)}>
                              <span class="cm-mention-icon">
                                {#if item.thumb && !item.add}
                                  <img class="cm-mention-thumb" src={backendUrl(item.thumb)} alt="" />
                                {:else}
                                  <Icon name={item.add ? "plus" : "image"} size={14} />
                                {/if}
                              </span>
                              <span class="cm-mention-label">{item.add ? mentionAddLabel(item.kind) : item.label}</span>
                              <span class="cm-mention-file" title={item.filename}>{item.add ? "" : basenameOnly(item.filename)}</span>
                            </button>
                          {/each}
                        </div>
                      {/if}
                    </div>
                    <!-- 提示词框下面不再摆那行灰字，也不再摆那颗文字按钮（2026-11-04 苏醒：
                         「这种小字提示也删掉」＋「做成半透明图标，放在圆角框右上角」）。
                         槽位名与提示词来源挂到提示词框的 title 上，鼠标悬停才说，不占版面。 -->
                  </div>
                </div>

                <!-- 卡底那几行灰字全撤了（2026-11-04 苏醒：「这种小字提示也删掉」）。
                     还想知道「当初那几份参考没认出来」「被点这一族没被吃进去」「这条工作流不吃参考」，
                     鼠标悬停这张卡看提示：几种情况合成一句挂在卡的 title 上，不占版面。 -->

              <!-- 悬停/键盘聚焦某一张参考时放大那一张（图二那种「一眼看清是哪份素材」）。
                   fixed + 量出来的坐标：弹窗自己会滚，绝对定位的放大图会被裁掉。上面放不下就朝下开。 -->
              {#if refZoom}
                <div class="cm-ref-zoom" style={refZoom.style} aria-hidden="true">
                  <img class="cm-ref-zoom-img" src={refZoom.src} alt="" />
                  <p class="cm-ref-zoom-cap"><span>{refZoom.label}</span><span class="cm-ref-zoom-file">{basenameOnly(refZoom.file)}</span></p>
                </div>
              {/if}

              {#each secondaryGroups as group (group.label)}
                <p class="cm-block-title cm-sub-prompt-title">{cleanNodeTitle(group.label)}</p>
                <textarea class="cm-textarea cm-textarea-sub" rows="3" aria-label={group.label} title={promptGroupHint(group.label)}
                  placeholder={promptGroupPlaceholder(group.label)} value={extraPrompts[group.keys[0]] ?? ""}
                  oninput={(e) => setPromptGroup(group, (e.target as HTMLTextAreaElement).value)}></textarea>
              {/each}
              <!-- 「本次产出」那一排缩略图撤了（2026-11-04 苏醒：删掉干扰，生成后直接展示新内容）。
                   它原本管的是「跑完一眼看到结果，不用先滚过一排钉着的按钮」——顶上那一格现在直接摆
                   刚出来的那一份，人滚在下面还会自己滚回视野里，同一件事不必在两处各摆一遍。 -->

              <!-- 这一排是这张卡的底（2026-11-04 苏醒照图一收进同一个框）：族、工作流、参数、生成跟参考和提示词
                   同属一次表达，框外再摆一条深色的坞就等于把一次输入拆成两件事。
                   仍然 sticky：卡比弹窗高时它钉在可视区下沿，「生成」和下面那几行状态不用滚动就点得到。 -->
            <div class="cm-dock">
            <div class="cm-foot">
              <div class="cm-foot-left">
                <div class="cm-pop-wrap">
                  <!-- 先定这一屏出什么（2026-11-04 苏醒要的）：族定了，下面的工作流清单与云端模型只摆这一族。
                       以前六行混在一屏，眼睛得先替人做一遍「哪条出图、哪条出片、哪条出声音」的分类。
                       它显示的是**挂上的那份工作流真正在产出的族**，不是一个会跑偏的独立开关。 -->
                  <button class="cm-pill cm-pill-kind" class:is-on={kindPop} aria-label="创作类型" aria-haspopup="menu"
                    aria-expanded={kindPop} disabled={busy}
                    title={busy ? `生成中不换创作类型，现在出${WF_OUTPUT_WORDS[pickedKind]}` : `现在出${WF_OUTPUT_WORDS[pickedKind]} · ${kindCountWords(pickedKind)}。换一族会连参考位与参数一起换。`}
                    onclick={toggleKindPop}>
                    <Icon name={KIND_ICONS[pickedKind]} size={14} />
                    <span class="cm-pill-text">{CREATION_KIND_WORDS[pickedKind]}</span>
                    <span class="cm-chevron" class:is-open={kindPop} aria-hidden="true"><Icon name="chevron-down" size={12} /></span>
                  </button>
                  {#if kindPop}
                    <div class="cm-pop-scrim" role="presentation" onclick={() => (kindPop = false)}></div>
                    <div class="cm-pop cm-pop-kind" role="menu" aria-label="创作类型">
                      {#each CREATION_KIND_ORDER as kind (kind)}
                        <!-- 还没铺路的那族照旧可点：点下去那句「这一族还没铺路，先加载 JSON」比一个
                             不给理由的 disabled 有用得多。 -->
                        <button class="cm-wf cm-kind-row" role="menuitemradio" aria-checked={kind === pickedKind}
                          title={kindRowTitle(kind)} onclick={() => pickCreationKind(kind)}>
                          <span class="cm-kind-icon" aria-hidden="true"><Icon name={KIND_ICONS[kind]} size={14} /></span>
                          <span class="cm-wf-name">{CREATION_KIND_WORDS[kind]}</span>
                          <!-- 行末那串「本机 N 份 / 云端 N 条」撤了（2026-11-10 苏醒照图圈掉）：三行灰字并排，
                               眼睛先读到的是数而不是「选哪一族」，菜单最该有的那件事被挤成了配角。
                               数没消失：悬停这一行照样报，名字下面不再有第二排字。 -->
                          {#if kind === pickedKind}<span class="cm-kind-check" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </div>
                  {/if}
                </div>
                <div class="cm-pop-wrap cm-fill">
                  <!-- 这一排的顺序：先挑用哪份工作流 / 哪个云端模型，再定它的具体参数（2026-11-04 苏醒）。
                  参数是这份工作流自己的参数，反过来摆会让人先设完参数再发现工作流换了、参数得重来。 -->
                  <!-- 生成中不藏这颗：一藏这一行就空出一块，还看不出正在用哪份工作流出图。
                       但生成期间不给换：中途换工作流会把参考位和参数冲成另一份的，
                       而正在跑的那张既看不见也撤不回。理由写在 title 里，别让人对着点不动的按钮猜。
                       名字长到挤不下时，让位的是这颗胶囊（名字截断 + 收箭头），不是右边的取消和生成。 -->
                  <button class="cm-pill" class:is-busy={busy} aria-label="工作流" aria-haspopup="menu" aria-expanded={wfOpen}
                    disabled={busy} title={busy ? `生成中，等这张图画完再换工作流：${wfFullTitle}` : wfFullTitle}
                    onclick={toggleWorkflowPop}>
                    <Icon name="layers" size={14} />
                    <span class="cm-pill-text">{wfName}</span>
                    <span class="cm-chevron" class:is-open={wfOpen} aria-hidden="true"><Icon name="chevron-down" size={12} /></span>
                  </button>
                  {#if wfOpen}
                    <div class="cm-pop-scrim" role="presentation" onclick={closeWorkflowPop}></div>
                    <div class="cm-pop cm-pop-wf" class:is-api={wfTab === "cloud" && Boolean(apiActive)}
                        class:is-room-right={wfRoomRight} class:is-one-col={wfOneCol} role="menu" aria-label="工作流">
                      <!-- 两屏各摆各的（苏醒要的）：本机的配方在「本地工作流」，云端的收费模型在「云端API服务」。
                           用 aria-pressed 的按钮而不是 tablist：这层容器是 role="menu"，塞 tablist 是错的 ARIA。 -->
                      <div class="cm-pop-tabs">
                        <button class="cm-pop-tab" aria-pressed={wfTab === "local"} onclick={() => wfTab = "local"}>本地工作流</button>
                        <button class="cm-pop-tab" aria-pressed={wfTab === "cloud"} onclick={() => wfTab = "cloud"}>
                          云端API服务
                          {#if cloudRowCount}<span class="cm-pop-tab-count">{cloudRowCount}</span>{/if}
                        </button>
                      </div>
                      {#if wfTab === "local"}
                        <div class="cm-pop-list">
                            {#each popRows as row (row.key)}
                            {@const isOn = row.memberIds.includes(templateId ?? -1)}
                            <div class="cm-wf-row">
                              <button class="cm-wf" role="menuitemradio" aria-checked={isOn} disabled={busy || rowBlocked(row)}
                                title={row.collapsed ? `${AUDIO_MODE_GROUP_LABEL} · ${wfGroupTitle}` : wfRowTitle(row)}
                                onclick={() => pickMenuRow(row)}>
                                <!-- 图片和视频的工作流同列一份清单（用户要的「不分家」），但出片还是出图必须一眼分得清，
                                     否则图片卡挂上一条 H3 视频工作流，等十分钟出一段片子才知道选错。
                                     徽标钉在名字前面：跟在名字后面时它会随名字长短左右漂移，两行对不齐。 -->
                                <span class="cm-wf-kind" class:cm-wf-kind-video={row.kind === "video"}
                                  class:cm-wf-kind-audio={row.kind === "audio"}>{WF_KIND_WORDS[row.kind]}</span>
                                <span class="cm-wf-name">{row.label}</span>
                                {#if isOn}<span class="cm-wf-tag">当前</span>{/if}
                              </button>
                              {#if !row.collapsed}
                                <!-- 折叠那行不给删：一条「闪寻音频生成」背后是三条工作流，删哪条不该由这颗 X 临场决定。 -->
                                <button class="cm-wf-del" aria-label={`删除工作流 ${row.label}`} title="删除这个工作流"
                                  disabled={busy || wfDeleting} onclick={() => void removeTemplate(row.targetId)}>
                                  <Icon name="x" size={14} />
                                </button>
                              {/if}
                            </div>
                            {/each}
                            {#if popRows.length === 0}
                              <p class="cm-pop-empty">{localEmptyNote}</p>
                            {/if}
                        </div>
                      {:else if apiActive}
                        <!-- API 这一屏两列摆：左列一家服务商一行（图标 + 名字），右列是这一家能点的模型。
                             名字下面那两行小字（能干什么 / 怎么扣费）撤了（2026-11-11 苏醒：「左边显示服务商
                             即可，小字删除」）——这一屏总共就一家服务商、几行模型，那两行是给左列添噪，
                             还把右列挤到模型名都截断。信息不丢：整句在那一行的悬浮提示里。
                             为什么不在这屏再按图片/视频/音频切一刀：这一屏本来就只有「花钱的模型」一类东西，
                             切完每列只剩一行，等于多点一次看同样的东西。
                             行名用的是模型名，口径在 clone.ts 的 menuRowLabel——与底部那颗胶囊、弹窗标题同一个来源。 -->
                        <div class="cm-api">
                          <!-- 标签行自己占网格第一行，左右各一格，右边那格是空的（窄窗口叠成一列时撤掉，见 @media）。
                               为什么要空这一格：这句标签只有左列有，它只把左列往下顶 18.75（15.75 字高 + 2 上边距 + 3 行距），
                               右列的模型清单还贴在弹层顶上——1920x1080 实测「Running…」那颗的中线与第一行模型的中线差
                               23.1px，一眼就是没对齐。空一格把两列的清单放到同一条线上开始，标签行多高由这句标签自己撑，
                               不写死数字，哪天字号改了也不会又错开。 -->
                          <p class="cm-api-cap">服务商</p>
                          <span class="cm-api-cap cm-api-cap-void" aria-hidden="true"></span>
                          <div class="cm-api-side">
                            {#each apiGroups as group (group.key)}
                              <button class="cm-api-vendor" role="menuitem" type="button"
                                aria-current={group.key === apiActive.key} title={`${group.label} · ${group.blurb}`}
                                onmouseenter={() => apiVendor = group.key} onclick={() => apiVendor = group.key}>
                                <span class="cm-api-vendor-mark" aria-hidden="true"><Icon name="cloud" size={14} /></span>
                                <span class="cm-wf-name cm-api-vendor-name">{group.label}</span>
                                <span class="cm-api-vendor-arrow" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                              </button>
                            {/each}
                          </div>
                          <div class="cm-api-main">
                            {#each apiActive.rows as row (row.key)}
                              {@const isOn = row.memberIds.includes(templateId ?? -1)}
                              <div class="cm-wf-row cm-api-row">
                                <button class="cm-wf cm-api-model" role="menuitemradio" aria-checked={isOn}
                                  disabled={busy || rowBlocked(row)} title={wfRowTitle(row)}
                                  onclick={() => pickMenuRow(row)}>
                                  <span class="cm-wf-kind" class:cm-wf-kind-video={row.kind === "video"}
                                    class:cm-wf-kind-audio={row.kind === "audio"}>{WF_KIND_WORDS[row.kind]}</span>
                                  <span class="cm-wf-name">{row.label}</span>
                                  <!-- 状态钉在行末同一个位置。黄的是「整条云端路差一把 Key」——灰的是路，不是这一行坏了。 -->
                                  {#if rowBlocked(row)}<span class="cm-wf-tag cm-wf-tag-warn">需配置</span>{/if}
                                  {#if rowUnverified(row)}<span class="cm-wf-tag">待实测</span>{/if}
                                  {#if rowVerified(row)}<span class="cm-wf-tag cm-wf-tag-ok">已实测</span>{/if}
                                  {#if isOn}<span class="cm-wf-tag cm-wf-tag-cur">当前</span>{/if}
                                </button>
                                {#if !row.collapsed}
                                  <button class="cm-wf-del" aria-label={`删除工作流 ${row.label}`} title="删除这个工作流"
                                    disabled={busy || wfDeleting} onclick={() => void removeTemplate(row.targetId)}>
                                    <Icon name="x" size={14} />
                                  </button>
                                {/if}
                              </div>
                            {/each}
                          </div>
                        </div>
                      {:else}
                        <!-- 没填云端 Key 时不再只留一句「去设置里填」：那句话没有出路，读的人得自己关掉这层、
                             摸进设置、再翻到那一页（2026-11-16 苏醒：应该设计成点击跳转到设置的模型API服务页）。
                             这一行抄本机那屏末尾「加载本地工作流 JSON」同一套行样式、同一个位置，
                             图标直接用设置左侧栏那一页自己的 glyph，一眼认得出点下去去哪儿。
                             onOpenSettings 没挂（单独嵌这层的场合）才退回一句说明。 -->
                        <div class="cm-pop-sep"></div>
                        {#if onOpenSettings}
                          <button class="cm-wf cm-wf-add" role="menuitem" onclick={() => { closeWorkflowPop(); onOpenSettings("模型API配置"); }}>
                            <span class="cm-wf-lead" aria-hidden="true"><Icon name="nav-model-api" size={14} /></span>
                            <span class="cm-wf-name">去设置填云端模型的 API Key</span>
                          </button>
                        {:else}
                          <p class="cm-pop-empty">云端这一屏还空着：模型 API Key 在设置 · 模型API配置里填。</p>
                        {/if}
                      {/if}
                      <!-- 清了 Key 的那一家从左边那一列消失之后，末尾不再补一行报它的名字。
                           他自己去清的那把 Key，就是不用这一家了，这里再写一句「某某的 Key 已清除 ·
                           去设置重新保存」等于把做完的事退回来问一遍（2026-11-17 苏醒：「任何厂商删掉了
                           就删掉了，不要显示」）。这一屏整屏空着的时候，上面那条「去设置填云端模型的
                           API Key」还在，要出路的时候路本来就通着。 -->
                      {#if wfTab === "local"}
                        <!-- 分隔线与底部这颗只属于本机这一屏：API 那屏到模型清单就结束（2026-11-04 苏醒圈掉了
                             「设置 RunningHub 的 API Key」那一行）。Key 在设置 -> 模型API配置里填——空态那句话、
                             灰行的悬浮提示和行末 X 的说明都指着那一页，不在这里再挂一颗按钮。 -->
                        <div class="cm-pop-sep"></div>
                        <button class="cm-wf cm-wf-add" role="menuitem" disabled={workflowLoading} onclick={() => wfInput?.click()}>
                          <!-- 占位与上面的族徽同宽，「加载本地工作流 JSON」才跟上面的名字左对齐 -->
                          <span class="cm-wf-lead" aria-hidden="true"><Icon name="plus" size={14} /></span>
                          <span class="cm-wf-name">{workflowLoading ? "正在读取…" : "加载本地工作流 JSON"}</span>
                        </button>
                      {/if}
                    </div>
                  {/if}
                </div>
                {#if hasParams}
                  <div class="cm-pop-wrap">
                    <button class="cm-pill cm-params-pill" aria-label={paramsLabel} aria-haspopup="dialog" aria-expanded={popOpen} onclick={() => { closeWorkflowPop(); popOpen = !popOpen; }}>
                      {#if pickedFace}
                        <img class="cm-pill-face" src={pickedFace} alt="" draggable="false" />
                      {/if}
                      <span class="cm-pill-text">{summary || `设置${paramsLabel}`}</span>
                      <span class="cm-chevron" class:is-open={popOpen} aria-hidden="true"><Icon name="chevron-down" size={12} /></span>
                    </button>
                    {#if popOpen}
                      <div class="cm-pop-scrim" role="presentation" onclick={() => (popOpen = false)}></div>
                      <div class="cm-pop cm-pop-params" role="dialog" aria-label={paramsLabel}>
                        {#each selectSlots as slot (slotKey(slot))}
                          {@const key = slotKey(slot)}
                          {@const pair = switchPair(slot)}
                          {#if pair}
                            <!-- 作者点名画开关的那一颗（低显存模式）：名字在左、开关在右，照设置页「监听」那一行
                                 的长相，控件直接复用 app.css 里那颗 .settings-switch——同一个「开／关」不该有两种长相。 -->
                            <div class="cm-switch-row">
                              <p class="cm-pop-title">{cleanNodeTitle(slot.label)}</p>
                              <label class="settings-switch">
                                <input type="checkbox" aria-label={slot.label} checked={controls[key] === pair.on}
                                       onchange={(e) => (controls[key] = (e.target as HTMLInputElement).checked ? pair.on : pair.off)} />
                                <span class="switch-track"></span>
                              </label>
                            </div>
                          {:else}
                            <p class="cm-pop-title">{cleanNodeTitle(slot.label)}</p>
                            <div class="cm-ratio-grid" role="group" aria-label={`${slot.label}选项`}>
                              {#each slot.options ?? [] as option (option)}
                                {@const optionLabel = slot.option_labels?.[option] ?? option}
                                {@const shape = ratioShape(optionLabel)}
                                {@const face = voiceAvatar(option)}
                                {@const glyph = optionGlyph(option)}
                                {@const hearing = hearingVoice === option && voiceSample(option) !== null}
                                <button
                                  class="cm-ratio"
                                  class:is-voice={face !== null}
                                  class:is-on={controls[key] === option}
                                  class:is-hearing={hearing}
                                  title={face ? `试听并选用：${optionLabel}` : optionLabel}
                                  aria-label={optionLabel}
                                  aria-pressed={controls[key] === option}
                                  onclick={() => pickVoiceValue(key, option)}
                                >
                                  {#if face}
                                    <!-- 内置音色：认得出是谁就摆那张脸。名字仍在下面，不看图也不影响读；
                                         圆形遮罩由 CSS 负责，图自己按「脸居中、头顶留白」出。
                                         正在放的那位右上角挂三条跳动的窄条——扫一眼就知道在听谁。 -->
                                    <span class="cm-ratio-face-wrap">
                                      <img class="cm-ratio-face" src={face} alt="" draggable="false" />
                                      {#if hearing}
                                        <span class="cm-voice-eq" aria-hidden="true"><i></i><i></i><i></i></span>
                                      {/if}
                                    </span>
                                  {:else if shape.ratio}
                                    <span class="cm-ratio-box" style="width: {shape.box.w}px; height: {shape.box.h}px;" aria-hidden="true"></span>
                                  {:else if glyph}
                                    <!-- 戏种那一格：文戏一把摊开的折扇、武戏两条交叉的枪。脸位跟音色那几张脸同一个 40px，两组按钮才不会一高一低；
                                         名字仍在下面，不看图也不影响读。认不出的选项走下面那颗小圆点，不硬配图形。
                                         这 40px 脸位挂在自己的 span 上而不是 <Icon class> 上：挂在组件上 Svelte 认为这条
                                         选择器没人用，整条规则编译时就没了（第一版就是这么静默失效、包里没有那条 CSS）。 -->
                                    <span class="cm-ratio-glyph"><Icon name={glyph} size={36} /></span>
                                  {:else}
                                    <span class="cm-ratio-flat" aria-hidden="true">•</span>
                                  {/if}
                                  <span class="cm-ratio-label">{shape.label}</span>
                                </button>
                              {/each}
                            </div>
                          {/if}
                        {/each}
                        {#each numberSlots as slot (slotKey(slot))}
                          {@const key = slotKey(slot)}
                          {@const range = sliderRange(slot)}
                          {@const steps = numberPresets(slot)}
                          <p class="cm-pop-title">{cleanNodeTitle(slot.label)}</p>
                          {#if isSliderSlot(slot)}
                            <!-- 时长是连续量：档位按钮点起来像在猜，拖滑块到几秒就是几秒（3–15 秒，
                                 也不越过工作流自己给的上下限）。右边留个数字框，要几秒直接敲。 -->
                            <div class="cm-slide">
                              <input
                                type="range"
                                class="cm-slider"
                                min={range[0]}
                                max={range[1]}
                                step={sliderStep(slot)}
                                value={slideValue(controls[key], range)}
                                style="--min: {range[0]}; --span: {range[1] - range[0]}; --value: {slideValue(controls[key], range)}"
                                aria-label={`${slot.label}滑块`}
                                oninput={(e) => (controls[key] = Number((e.target as HTMLInputElement).value))}
                              />
                              <input
                                type="number"
                                class="cm-slide-num"
                                aria-label={slot.label}
                                min={range[0]}
                                max={range[1]}
                                step={sliderStep(slot)}
                                bind:value={controls[key]}
                              />
                              <span class="cm-slide-unit">{numberUnit(slot) || (slot.slider ? "" : "秒")}</span>
                            </div>
                          {:else if steps.length}
                            <div class="cm-seg" role="group" aria-label={`${slot.label}档位`}>
                              {#each steps as preset (preset)}
                                <button
                                  class="cm-seg-item"
                                  class:is-on={Number(controls[key]) === preset}
                                  aria-label={`${presetLabel(steps, preset)}${numberUnit(slot)}`}
                                  aria-pressed={Number(controls[key]) === preset}
                                  onclick={() => (controls[key] = preset)}
                                >{presetLabel(steps, preset)}</button>
                              {/each}
                            </div>
                            <label class="cm-custom" for={`clone-${key}`}>
                              <span>自定义{numberUnit(slot) ? `（${numberUnit(slot)}）` : ""}</span>
                              <input
                                id={`clone-${key}`}
                                type="number"
                                aria-label={slot.label}
                                min={slot.min ?? undefined}
                                max={slot.max ?? undefined}
                                step={slot.step ?? undefined}
                                bind:value={controls[key]}
                              />
                            </label>
                          {:else}
                            <!-- 后端没给档位的那一颗（自定义宽高那两个像素框就是）：直接一个带名字的框。
                                 这时候它不是「自定义」，它就是这一项本身，所以帽子写它的名字不写「自定义」。 -->
                            <label class="cm-custom" for={`clone-${key}`}>
                              <span>{cleanNodeTitle(slot.label)}{numberUnit(slot) ? `（${numberUnit(slot)}）` : ""}</span>
                              <input
                                id={`clone-${key}`}
                                type="number"
                                aria-label={slot.label}
                                min={slot.min ?? undefined}
                                max={slot.max ?? undefined}
                                step={slot.step ?? undefined}
                                bind:value={controls[key]}
                              />
                            </label>
                          {/if}
                        {/each}
                        {#if targetSize}
                          <!-- 上面那几颗的合算结果：挑完比例与分辨率，这一行就是这一趟的出图尺寸，点一档就跟着走 -->
                          <p class="cm-pop-size" title="按当前比例与分辨率，这一趟会出这么大的图">
                            <span class="sr-only">将生成</span>{targetSize}
                          </p>
                        {/if}
                      </div>
                    {/if}
                  </div>
                {/if}
              </div>
              <div class="cm-actions">
                {#if busy}
                  <button class="cm-btn cm-btn-quiet" onclick={() => void cancel()}>取消</button>
                {:else}
                  <!-- 同宽的隐形占位，不是第二颗按钮：aria-hidden，也点不到 -->
                  <span class="cm-btn cm-btn-quiet cm-cancel-slot" aria-hidden="true">取消</span>
                {/if}
                <!-- 圆形品牌钮（2026-11-04 苏醒：「这个按钮做成圆形，用品牌图标」）：圆里放不下
                     「生成」两个字，文字撤了就要把名字从别处补回来——aria-label 与悬浮提示都跟着状态走，
                     读屏和鼠标用户拿到的信息一个字不少。后端的逐句进度仍然不进这颗（名字只有两态，
                     宽度才不会一边跑一边抖）。 -->
                <button class="cm-go" class:is-busy={busy} disabled={!canGenerate}
                  aria-label={busy ? "生成中…" : "生成"} title={busy ? "生成中…" : "生成"}
                  onclick={() => void generate()}>
                  <span class="cm-go-shine" aria-hidden="true"></span>
                  <span class="cm-go-mark" aria-hidden="true"></span>
                  <span class="cm-go-dot" aria-hidden="true"></span>
                </button>
              </div>
            </div>
                <!-- 状态这几行跟着底部这条一起钉着：生成中的进度、云端那句「价格没取到」和报错
                     必须一直看得见，不能藏到要往下滚才出现的地方。 -->
                {#if maskTemplate}
                  <!-- 提示词写没写就是两个模式（写了＝按这句话改涂出来的地方，空着＝把涂出来的地方去掉）。
                       这一行钉在操作行下面常驻，跟着提示词现变。 -->
                  <p class="cm-foot-note cm-status" role="status">{prompt.trim() ? maskModeNow : maskHint || maskModeNow}</p>
                {:else if boardSlots}
                  <!-- 扩图这一行钉在生成钮下面常驻：补了多少、成图多大，点生成之前就得看得见，
                       不用为了确认开一次画板。拦人的那句和画板底部完全同一句（都来自 boardBlock）。 -->
                  <p class="cm-foot-note" class:cm-error={Boolean(boardBlock)} class:cm-status={!boardBlock}
                    role="status">{boardBlock || boardNote}</p>
                {/if}
                {#if error}
                  <p class="cm-foot-note cm-error" role="status">{error}</p>
                {:else if job && job.state === "error"}
                  <p class="cm-foot-note cm-error" role="status">{job.error || job.message}</p>
                {:else if job && (done || job.state === "cancelled")}
                  <!-- 生成中不再单独显示这一行：那颗按钮本身就是进度（转圈 + 扫光 + 「生成中…」），下面再说一遍是噪声。
                       跑完之后才需要的信息（已取消 / 已生成 N 张）照旧留着。 -->
                  <p class="cm-foot-note cm-status" role="status">{cloneStatusLabel(job)}</p>
                {/if}

                {#if cloudCostLine}
                  <!-- 只报官方预估端点给的数；拿不到就说没取到，绝不显示自己乘出来的价 -->
                  <p class="cm-foot-note cm-status" role="status">{cloudCostLine}</p>
                {/if}
                {#if refetchable}
                  <p class="cm-foot-note">
                    <button class="cm-btn" disabled={refetching} onclick={() => void refetchResults()}>
                      {refetching ? "正在取回…" : "取回结果"}
                    </button>
                  </p>
                {/if}
            </div>
              </div>

            </section>

            </div>
          {/if}
        </div>
        <!-- 常驻的隐藏文件框：底部那颗「工作流」按钮和空态共用它，所以不能只在菜单开着的时候存在。
             位置别挪到组件模板最外层：实测挪出去之后元素还在 DOM 里，但 change 事件不再进 handler。 -->
        <!-- 音色试听用的播放器：整个弹窗共用一条，换人只换 src。放在弹层外面，
             收弹层时元素不会被销毁（销毁才是最容易漏掉的一条停音路径）。 -->
        <!-- svelte-ignore a11y_media_has_caption -->
        <audio
          bind:this={sampleEl}
          class="cm-voice-sample"
          preload="none"
          onended={stopVoiceSample}
          onerror={stopVoiceSample}
        ></audio>
        <input
          bind:this={wfInput}
          class="cm-file"
          type="file"
          accept="application/json,.json"
          aria-label="选择本地工作流 JSON"
          onchange={(e) => void onWorkflowFile(e)}
        />
      </div>
    </div>
    {#if maskOpen && maskCell}
      <!-- 编辑层是 .cm-backdrop 的孩子、.cm-panel 的兄弟：它要吃掉整块地方，挂在面板里面
           就会被面板的圆角和内边距切出一条缝，画到边上就画不进去。 -->
      <MaskEditor
        src={maskSrc}
        label={maskCell.label}
        modeText={maskModeNow}
        promptSummary={maskPromptEcho}
        hint={maskHint}
        seed={maskHere?.coverage ?? ""}
        imageId={maskRef?.id ?? 0}
        sourceWidth={maskRef?.width ?? 0}
        onCancel={() => (maskOpen = false)}
        onDone={(edit) => {
          const key = maskCellKey;
          const next = { ...maskEdits };
          if (edit && key) next[key] = edit;
          else if (key) delete next[key];
          maskEdits = next;
          maskOpen = false;
          // 全擦完等于这格没画：说清楚，别让「完成」按钮看起来像保存了个东西
          if (!edit) pushToast("这一格的遮罩全擦掉了：这一次等于没画范围。");
        }}
      />
    {/if}
    {#if boardOpen && boardState && boardSrc}
      <!-- 和画遮罩同一层交代：它是 .cm-backdrop 的孩子、.cm-panel 的兄弟，要吃掉整块地方。
           尺寸读不到（boardSrc 为空）就别开：四边的百分比没地方换算，画出来是一块算错数的白板。 -->
      <OutpaintBoard
        src={boardSrc}
        label={boardCell?.label ?? "参考图"}
        sourceWidth={boardRef?.width ?? 0}
        sourceHeight={boardRef?.height ?? 0}
        board={boardState}
        onCancel={() => (boardOpen = false)}
        onSave={(next) => {
          commitBoard(next);
          boardOpen = false;
        }}
      />
    {/if}
  </div>
{/if}

<MediaPickerModal
  open={open && pickerSlot !== null}
  kind={pickerKind}
  kinds={pickerKinds}
  title={pickerTitle}
  onPick={(picked, chosenKind) => {
    const kind = chosenKind ?? pickerKind;
    // 不绑族那颗「+ 参考」：挑到哪一族就落这一族的第一个空位，从第 1 格连着填，跳不了格。
    const key = pickerSlot === ADD_ANY ? firstFreeRefKey(cells, refs, kind) : pickerSlot;
    if (!key) return;
    refs = { ...refs, [key]: { ...picked, kind } };
    const cell = cells.find((item) => item.key === key);
    // 从 @ 菜单里点「再挂一份」进来的：素材挂上了，顺手把引用标签插回提示词。
    // 插的是 insert 文本而不是中文编号——H3 只认 <Picture 1>，@图片1 对它是一行普通字。
    if (cell && mentionPickKey === key) {
      void commitMention(mentionInsertText(cell, mediaKind, isCloudTemplate(template)));
    }
    mentionPickKey = null;
  }}
  onClose={() => (pickerSlot = null)}
/>

<!-- 技能那两层挂在 {#if open} 外面，和素材选择器同一层：右键菜单要 fixed 到指针位置，技能弹窗还要盖住
     再次创作这一层本身。open 由这里替它们把着，弹窗一关不会残留一个打不开的开关。 -->
<ContextMenu bind:open={skillMenu} x={skillMenuAt.x} y={skillMenuAt.y} items={skillMenuItems} />

<PromptSkillModal open={open && skillModal} onClose={() => (skillModal = false)} />

<!-- 预设提示词那两层同上：菜单要 fixed 在弹窗之外才盖得住参数弹层（挂在按钮下沿还是一样），
     管理弹窗要盖住再次创作这一层。 -->
<ContextMenu bind:open={assetMenu} x={assetMenuAt.x} y={assetMenuAt.y} right={assetMenuAt.right} items={assetMenuItems} />

<CharacterPresetModal open={open && presetModal} onClose={() => (presetModal = false)} />

<style>
  /* 与「放大」同一层、同一块底色（2026-11-04 苏醒：「再次创作和放大功能一样，收进缩略图区域，
     不要模糊背景了，和放大一样的纯色背景」）。absolute 的 containing block 为什么是 <main>：
     Feed 的根是 display:contents（不生成盒子），外面那层 wrapper 没有 position，
     往上最近的就是 main.relative——所以这一层刚好铺满中间那一列，侧栏与详情栏留在外面。
     #0e0e10 就是 tailwind 的 bg-bg，Lightbox 那块用的同一支色；z-30 在 main 的 isolate 里，
     比 Lightbox 的 z-20 高一档，顺序是定的（两者不同屏，但别靠 DOM 顺序赌）。 */
  .cm-backdrop {
    position: absolute; inset: 0; z-index: 30; padding: var(--sp-5);
    display: flex; align-items: center; justify-content: center;
    background: var(--ink-0);
  }
  /* 这一层自己就是那块模块底（2026-11-10 第三轮苏醒：「我想让这个左右结构放在一个模块背景上。
     不要看起来像 2 截」）：图在左、控件在右，两块坐在同一张底上才读成一个东西。
     2026-11-04 那次撤外框当时是对的——只剩输入区一张卡 + 一张裸图，画一圈边等于凭空多贴一张卡片；
     现在两栏共用这张底，卡里那层画撤了（见 .cm-composer），这一层就是唯一那层面。
     纯色 #131316（App 那套卡色）不带虚化：底下是整列 #0e0e10 纯色，糊它等于什么也没糊。
     几何一个字不动：max-height 量的还是这一列去掉 backdrop 那 20px 之后的净高，
     下内边距那 20px 是钉住的坞 bottom:-20px 的测量基准——改它就露一条缝（538x682 踩过）。
     2026-11-10 苏醒「改回左右结构」：宽度上限 820 → 1040，第二轮照旧图放到旧版（53325f0）那个 1080。820 是竖排那一版的行宽需求，两栏要同时
     装下展示图与输入卡就不够了。100% 仍是硬顶——这一层被中间那一列框着：1731x1443（可视 1709x1345，
     侧栏 260 与详情栏 326 都开着）实测那一列 1123、面板吃满 1080；1440x900（可视 1418x802）
     那一列只有 832、面板 792，装不下两栏，跟着 is-stacked 收回上下结构（见 .cm-body）。 */
  .cm-panel {
    position: relative; width: min(1080px, 100%); max-height: 100%; overflow: auto; padding: var(--sp-5) var(--sp-6);
    border: 1px solid var(--line); border-radius: var(--r-3); background: var(--ink-1); color: var(--text-1);
    transition: border-color 160ms ease, box-shadow 160ms ease;
  }

  /* 顶栏只剩大字那一行（2026-11-10 照旧图放回来时是两行，2026-11-11 苏醒「再次创作四字删除，
     标题合理上移」把上面那行小字撤了）：当前挂的工作流 / 模型自己就是顶栏。标题吃左、关闭那颗吃右，
     名字长了截断，全名在悬停提示里。整行上下居中——大字与右边那颗 30px 的关闭键同一条中线。 */
  .cm-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin: calc(var(--sp-05) * -1) calc(var(--sp-1) * -1) var(--sp-2); }
  .cm-heading { min-width: 0; }
  .cm-title { margin: 0; font-size: var(--fs-md); line-height: var(--lh-label); font-weight: 700; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cm-close { flex: none; display: flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: var(--r-1); color: var(--text-3); background: transparent; }
  .cm-close:hover { color: var(--text-1); background: var(--raise-3); }

  .cm-banner { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-bottom: var(--sp-4); padding: var(--sp-2) var(--sp-3); font-size: var(--fs-sm); color: var(--warn-text); background: rgb(var(--warn-rgb) / 0.16); border: 1px solid rgb(var(--warn-rgb) / 0.3); border-radius: var(--r-2); }

  /* 左右两栏（2026-11-10 苏醒照旧图：「改回类似之前的这种版式」）：展示图在左、输入卡在右，
     两栏都从顶上开始（align-items: start）。旧图的读法是左图顶到弹窗上沿一路长到底、右列从上往下排；
     先前一版把两栏垂直居中，两格都在中间飘着、上下各空一大片，看着像弹窗没装满。
     切法照旧版（53325f0）：左列 1fr 吃剩余、右列定宽，22px 缝。旧图那张展示图之所以大，就是因为右列
     本来就定宽、剩余全归图；先前 5:7 对半摊把图压到只剩窗口高的 54%。
     右列上限从旧版 470 抬到 524：底部那一排现在是三颗胶囊 + 圆形生成那颗，470 会把参数胶囊截断。
     1080 那档实测 左 490 / 右 524 → 竖构图展示图 852 高（窗口高的 63%，旧图那版 72%，同量级）。
     轨道最小值一律 minmax(0, …)：写成 minmax(240px, …) 列一窄就不收缩，顶出来的是面板横向滚动条。 */
  .cm-body { --cm-hero-h: min(46vh, 480px); display: grid; grid-template-columns: minmax(0, 1fr) minmax(340px, 524px); gap: var(--sp-6); align-items: start; min-width: 0; }
  /* 中间那一列窄到放不下两栏时收回上下结构。判宽的是面板自己，不是窗口——侧栏折展、详情栏开关改的
     都是这一列的宽度；门槛与推导见脚本里 stacked 那条注释。 */
  .cm-body.is-stacked { grid-template-columns: minmax(0, 1fr); }
  /* 竖排那一档把整列锁在面板可视区里，剩余高度归上面那格，输入卡始终完整可见（2026-11-11 实测）。
     先说为什么要让面板自己变 flex 列：.cm-body 得拿到「可视区还剩多少」这个确定高度，1fr 才有得算。
     不锁高度时它的高等于内容高——1440x900（可视 1418x802）实测面板可视 732、内容 1104，
     只能滚；而卡底那条是 sticky，静止（scrollTop=0）时提示词框整格在可视区以下：框 758..1031，
     可视下沿 754，一条都不露，要往下滚 372 才够得着打字的地方。这不是「图太大」一个数的事：
     图按 46vh 换成 32vh 只省 112，同一档还差 260——除不干净，所以不再靠挑一个 vh。
     现在换成让高：第一行吃剩余、地板 120（图再怎么让也不缩没），
     那一行的 minmax 全文件只许出现一次，漂出第二个数两处就会各让各的（有测试钉住），
     第二行 auto 是「先给够输入卡」——卡里最矮也得能打字，所以让高的是图那一格。
     两栏那一档不受这条影响（判据都挂在 .is-stacked 上），面板不换 display、轨道不重写。
     真让不动了（人自己把提示词框拉到很高、窗口矮到 120+卡都装不下）照旧溢出、照旧滚动，
     sticky 那条仍然兜得住——那是人自己选的，不是布局替他决定的。 */
  .cm-panel.is-stacked { display: flex; flex-direction: column; }
  .cm-body.is-stacked { flex: 1 1 auto; min-height: 0; grid-template-rows: minmax(120px, 1fr) auto; align-items: stretch; }
  /* 住进 1fr 那一行就得允许被压：flex 子项的自动最小尺寸是内容尺寸，图又是替换元素，
     不写 min-height:0 它顶着 intrinsic 高度不让缩，压不动就变成溢出，等于这条白写。 */
  .cm-body.is-stacked .cm-left { min-height: 0; }
  .cm-body.is-stacked .cm-hero, .cm-body.is-stacked .cm-stage { min-height: 0; }
  .cm-body.is-stacked .cm-hero-meta { flex: none; }
  /* 图外面套了一层壳的那两格——画板/遮罩那一格（.cm-mask-hero）与刚生成完那一格
     （button.cm-hero-out）——不参与让高（2026-11-26 苏醒报的坏：窗口一小，大图就压在输入卡上；
     输入卡那层本来不带底，图透在字后面，看着像两屏叠在一起）。
     这两格反着上面那条走，是因为压扁对它们不是让个位置、是砍功能：四个角上的入口和那层红色范围
     都 absolute 挂在那层壳上，而壳的宽度是「收缩到 fit」算的，永远等于整行宽，不跟着画缩放。
     先试过把壳做成 flex 列让画跟着缩（探针：3024×1296 在可视 800 那一档压到 219×94，压字没了），
     可壳还是 822 宽，左上那颗跑到画面外 294px、红范围横向拉伸对不上画面；min-content、fit-content、
     grid 都试过，CSS 里没有一种宽度写法能让装着大图的自动宽度盒等于画缩放后的宽（min-content 直接塌 0）。
     所以这两格不动画的大小，改让第一行按内容排（auto + 回到自动最小尺寸）：行轨道拿住画的高，
     溢出的是网格自己 → 面板滚动，让位顺序交给下面两层现成的——提示词框先跟着窗口矮（promptFitH），
     真让不动才滚动，sticky 那条照旧兜住卡底那排。裸图那一格维持原样（它只是看一眼素材，压扁不伤功能）。 */
  .cm-body.is-stacked:has(.cm-mask-hero, .cm-hero-out) { grid-template-rows: auto auto; }
  .cm-body.is-stacked:has(.cm-mask-hero, .cm-hero-out) .cm-left { min-height: auto; }
  /* 这一格的高度只有 --cm-hero-h 一个来源（展示图、等待台、画布都只读它：同一格轮流占，各自写一个数
     就会在换状态时把输入卡顶一下、坠一下，1478x562 踩过）。
     两栏那一档整列高度归它，取旧版那条 74vh：图是等比的，真正的上限其实是左列宽度（上一条定），74vh 只在
     横构图和超高屏上兜底；1080 封顶（再高就整屏只剩图，字对比难受）。
     竖排那一档这条只是天花板，不是占位：竖排时上面那一格吃的是「可视区剩下的」，见下面 .cm-body.is-stacked。
     所以这里的数往下调并不会让弹窗不滚（1440x900 实测 46vh→32vh 只省 112，同一档还差 260），
     它只决定高屏上让完之后还剩多少给图。 */
  .cm-body:not(.is-stacked) { --cm-hero-h: min(74vh, 1080px); }
  .cm-left { position: relative; display: flex; flex-direction: column; align-items: center; gap: var(--sp-2); min-width: 0; }
  /* 竖排之后展示图由高度定大小（横排时是栏宽撑着的）：限高、等比、居中。
     2026-11-04 苏醒：「适当放大展示图」。26vh/300px 是这张还跟右侧并排时定的数；改成上下结构之后
     顶上这一格独占整宽，先在真浏览器里量了四档（1440x900 可视高 802，展示图是竖构图时）：
       38vh → 图 305 高，弹窗 575 高，离 90vh 上限还差 18vh
       46vh → 图 369 高，弹窗 639 高，差 10vh            ← 取这档
       54vh → 图 433 高，弹窗 703 高，只剩 2vh，弹窗自己开始滚
     所以定 46vh/480px：比原来的 26vh 高一截，又不至于把弹窗顶到要滚动才看得见生成那颗。
     480px 那条封顶是给高屏的：屏越高不等于图可以无限大，图一大字小的对比会更难受。
     2026-11-10 改回左右结构：这一格不再独占整宽，独占的是整列高度，两栏那一档按视口高算（见 .cm-body）。
     数不写在这条上：这里只读 --cm-hero-h，值在 .cm-body 那两条里，见上面那段。 */
  .cm-hero { width: auto; max-width: 100%; max-height: var(--cm-hero-h); object-fit: contain; border-radius: var(--r-3); background: var(--ink-0); }
  /* 展示图下面那行文件名（旧图有这一行，2026-11-10 放回来）：从这一格跳回图库、或一次出几份时，
     认的就是它。长名字截断，完整名字在 title 里。 */
  .cm-hero-name { margin: var(--sp-05) 0 0; max-width: 100%; font-size: var(--fs-xs); line-height: var(--lh-label); color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 文件名与它右边那几颗读数并排一行（2026-11-12 苏醒照图：文件名右边那块空位就是留给它们的；
     2026-11-17 又一轮批注：从卡片点进来也要看得见这一份的尺寸，视频还要多一条时长）。
     被挤的只许是名字——省略号本来就长在它身上；读数不许被顶出这一行。
     center 与 baseline 在这一行里等价：三颗都是同一字号、同一行高、同一条上边距。
     改成 center 只为一件事——「将生成」那颗里的小图标要跟数字对齐，inline-flex 拿不到文字基线。 */
  .cm-hero-meta { display: flex; align-items: center; gap: var(--sp-2); max-width: 100%; min-width: 0; }
  .cm-hero-meta .cm-hero-name { flex: 0 1 auto; min-width: 0; }
  .cm-hero-dims { flex: none; margin: var(--sp-05) 0 0; font-size: var(--fs-xs); line-height: var(--lh-label); color: var(--text-3); font-family: var(--font-condensed); font-variant-numeric: tabular-nums; white-space: nowrap; }
  /* 「将生成」那颗：数字还是同一档窄体，前面那颗小魔杖说清它不是眼前这一张。
     和左边那颗共用 .cm-hero-dims 的字号、行高与字族，这里只加图标与间隙，不另挑数值。 */
  .cm-hero-dims--planned { display: inline-flex; align-items: center; gap: var(--sp-05); }
  /* 波形是一张扁的后端 PNG：照搬 cm-hero 的 contain 会把它拉成一大块模糊，这里锁住高度。 */
  .cm-hero-wave { width: min(100%, 560px); height: clamp(88px, 18vh, 148px); object-fit: cover; }
  .cm-hero-audio { width: min(100%, 560px); margin-top: var(--sp-3); height: 36px; }
  .cm-hero-empty { display: flex; align-items: center; justify-content: center; min-height: 140px; font-size: var(--fs-sm); color: var(--text-3); }

  /* ── 生成中这一格：等待台。三层叠——底图慢慢呼吸、一条光带斜着扫过去、中间那张卡报状态。
     2026-11-04 苏醒：「做一个友好的交互动效，减少用户的等待焦虑」。两条规矩：
     ① 尺寸只认「这一批要出的比例」，不跟素材的宽高比跳，一次生成里也不随阶段重排——来回拉扯
         本身就是在制造焦虑（比例那一档见下面 .cm-stage.is-ratio）；
     ② 节奏一律放慢（呼吸 7.5s、扫光 3.4s），动的是「它还活着」，不是催人。 */
  .cm-stage {
    position: relative; width: min(100%, 620px); height: var(--cm-hero-h);
    display: flex; align-items: center; justify-content: center; border-radius: var(--r-3); background: var(--ink-0);
    border: 1px solid var(--line);
  }
  /* 裁切在帧上，不在这一格上：底图（inset 负 6%）和扫光都探出框外，得有人裁住；状态卡不能跟着挨裁。
     inset:0 落在边框内侧，圆角照抄父级（父级圆角是外沿的 16，这里等比更圆一点，只会多裁不会露角）。 */
  .cm-stage-frame { position: absolute; inset: 0; overflow: hidden; border-radius: inherit; }
  /* 认得出比例时（2026-11-11 苏醒：「选了 16:9，左边的展示却是 9:16」）：这一格就是将要出来的
     那份东西的形状。两条约束一条不落，量的是跑完那张展示图同一把尺——它是 max-width:100% +
     max-height:--cm-hero-h 的 contain，这里用 aspect-ratio 复现同一个「塞进框里」：
     width:100% 先吃满左列（flex 子项的百分比宽度对着确定宽度的容器，解析得出来），max-width 那条
     把它压到「高的天花板 × 比例」以内，于是高 = 宽 ÷ 比例 必然 ≤ --cm-hero-h，所以不必再写一条
     max-height：那会多出第三个读 --cm-hero-h 的地方（clone-canvas.test.ts 数着这个数）。
     这一条里没有新的尺寸字面量，天花板仍旧只有 --cm-hero-h 一个来源。
     为什么不把高钉死成 --cm-hero-h 再由 width:auto 推宽：窄列里宽比例会被 max-width 截成
     竖板，正是要修的 bug；也不把百分比写进 height：宽度百分比坐在那里解析不出来，整条失效。 */
  .cm-stage.is-ratio {
    width: 100%; height: auto;
    max-width: calc(var(--cm-hero-h) * var(--cm-stage-ar-w, 1) / var(--cm-stage-ar-h, 1));
    aspect-ratio: var(--cm-stage-ar-w, 1) / var(--cm-stage-ar-h, 1);
  }
  .cm-stage-ghost { position: absolute; inset: -6%; width: 112%; height: 112%; object-fit: cover; opacity: .32; filter: blur(14px) saturate(105%); animation: cm-breathe 7.5s ease-in-out infinite; }
  .cm-stage-veil { position: absolute; inset: 0; background: radial-gradient(120% 90% at 50% 40%, rgb(var(--accent-rgb) / 0.1), transparent 62%), linear-gradient(180deg, rgb(9 9 11 / 24%), rgb(9 9 11 / 74%)); }
  .cm-stage-beam { position: absolute; top: -40%; left: -20%; width: 38%; height: 180%; transform: rotate(14deg) translateX(-200%); background: linear-gradient(90deg, transparent, rgb(255 255 255 / 11%) 48%, transparent); animation: cm-scan 3.4s ease-in-out infinite; }
  /* 手放上去画面要答一声：底图再抬一点、光带快一点——这是「交互」该有的样子，不是多加一颗按钮。 */
  .cm-stage:hover .cm-stage-ghost { opacity: .44; }
  .cm-stage:hover .cm-stage-beam { animation-duration: 2.1s; }
  .cm-stage-card {
    /* flex: none —— 框比卡窄时不跟着被压窄：宁可探出框外，也别把台阶那排字挤断 */
    position: relative; z-index: 2; flex: none; display: flex; flex-direction: column; align-items: center; gap: var(--sp-2);
    padding: var(--sp-5) var(--sp-6); border-radius: var(--r-3); text-align: center;
    background: rgb(12 12 14 / 62%); border: 1px solid rgb(255 255 255 / 8%);
    -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
  }
  .cm-stage-orb { display: inline-flex; align-items: flex-end; gap: var(--sp-1); height: 22px; }
  .cm-stage-orb i { width: 4px; height: 8px; border-radius: var(--r-0); background: linear-gradient(180deg, var(--accent-strong), var(--accent)); animation: cm-pulse 1.15s ease-in-out infinite; }
  .cm-stage-orb i:nth-child(2) { animation-delay: .16s; }
  .cm-stage-orb i:nth-child(3) { animation-delay: .32s; }
  .cm-stage-line { margin: 0; font-size: var(--fs-base); font-weight: 600; color: #f4f4f5; }
  .cm-stage-clock { margin: 0; font-size: var(--fs-xs); color: #9d9da4; font-family: var(--font-condensed); font-variant-numeric: tabular-nums; }
  /* 台阶条：只在换档时走一段（900ms 缓动），中间不许自己爬——后端不给整条工作流的剩余时间，
     编一条会自己往前蹭的假百分比比诚实的台阶更坏。两条缝钉在 34% 与 76%：跑最久那一段一眼认得出。 */
  .cm-stage-bar { position: relative; width: 212px; height: 3px; border-radius: var(--r-pill); overflow: hidden; background: rgb(255 255 255 / 10%); }
  .cm-stage-bar > span { display: block; height: 100%; border-radius: var(--r-pill); background: linear-gradient(90deg, var(--accent-strong), var(--accent)); transition: width 900ms cubic-bezier(.22, .61, .36, 1); }
  .cm-stage-bar::after { content: ""; position: absolute; inset: 0; pointer-events: none;
    background-image: linear-gradient(90deg, transparent calc(34% - 1px), #0c0c0e calc(34% - 1px), #0c0c0e calc(34% + 1px), transparent calc(34% + 1px)),
      linear-gradient(90deg, transparent calc(76% - 1px), #0c0c0e calc(76% - 1px), #0c0c0e calc(76% + 1px), transparent calc(76% + 1px)); }
  .cm-stage-steps { display: flex; gap: var(--sp-2); margin: 0; padding: 0; font-size: var(--fs-2xs); color: #6f6f78; }
  .cm-stage-step { transition: color 220ms ease; }
  .cm-stage-step.is-past { color: #8f8f97; }
  .cm-stage-step.is-now { color: #f8a29a; }
  @keyframes cm-breathe { 0%, 100% { transform: scale(1); opacity: .30; } 50% { transform: scale(1.045); opacity: .40; } }
  @keyframes cm-scan { 0% { transform: rotate(14deg) translateX(-220%); } 62%, 100% { transform: rotate(14deg) translateX(400%); } }
  @keyframes cm-pulse { 0%, 100% { height: 7px; opacity: .5; } 50% { height: 19px; opacity: 1; } }

  /* 刚跑完：这一格直接换成新出来的那一份。淡入加一点点抬起，「出来了」不用读字也知道。
     整块可点 = 到图库里看那一份；悬停或键盘聚焦才浮出右下角那颗提示，静止时画面上一条多余的字都没有。 */
  .cm-hero-out { position: relative; display: block; padding: 0; border: 0; background: transparent; cursor: pointer; }
  .cm-hero-new { animation: cm-hero-in 320ms cubic-bezier(.22, .61, .36, 1); }
  .cm-hero-out:hover .cm-hero-new, .cm-hero-out:focus-visible .cm-hero-new { outline: 1px solid rgb(255 255 255 / 24%); outline-offset: 3px; }
  .cm-hero-out-play { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); display: flex; align-items: center; justify-content: center; width: 52px; height: 52px; border-radius: var(--r-circle); color: #f4f4f5; background: rgb(12 12 14 / 62%); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); }
  .cm-hero-out-hint { position: absolute; right: 12px; bottom: 12px; display: inline-flex; align-items: center; gap: var(--sp-1); padding: var(--sp-1) var(--sp-3); font-size: var(--fs-xs); color: #f4f4f5; border-radius: var(--r-pill); background: rgb(12 12 14 / 74%); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); opacity: 0; transition: opacity 140ms ease; }
  .cm-hero-out:hover .cm-hero-out-hint, .cm-hero-out:focus-visible .cm-hero-out-hint { opacity: 1; }
  .cm-hero-pager { display: flex; align-items: center; gap: var(--sp-2); }
  .cm-hero-nav { display: flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: var(--r-circle); color: var(--text-2); background: rgb(255 255 255 / 7%); border: 1px solid rgb(255 255 255 / 8%); cursor: pointer; transition: background-color 140ms ease, color 140ms ease; }
  .cm-hero-nav:hover { color: var(--text-1); background: rgb(255 255 255 / 14%); }
  .cm-hero-count { font-size: var(--fs-xs); color: var(--text-3); font-variant-numeric: tabular-nums; }
  @keyframes cm-hero-in { from { opacity: 0; transform: scale(.985) translateY(6px); } to { opacity: 1; transform: none; } }
  /* 不想看动效的人：等待台照样报状态、照样换档，只是不呼吸不扫光不跳——信息一条不少。 */
  @media (prefers-reduced-motion: reduce) {
    .cm-stage-ghost, .cm-stage-beam, .cm-stage-orb i, .cm-hero-new { animation: none; }
    .cm-stage-ghost { opacity: .34; }
    .cm-stage-beam { display: none; }
    .cm-stage-bar > span, .cm-stage-step, .cm-hero-out-hint { transition: none; }
  }

  .cm-right { display: flex; flex-direction: column; gap: var(--sp-4); min-width: 0; }
  .cm-block { display: flex; flex-direction: column; gap: var(--sp-2); min-width: 0; }
  .cm-block-title { margin: 0; font-size: var(--fs-base); font-weight: 600; color: var(--text-1); }

  /* 一次输入从上往下排（2026-11-10 苏醒照旧图：「改回类似之前的这种版式」）：参考在上、话在下、
     操作钉在卡底，两块各带一行小标题。11-04 那一版是「素材在左、话在右」，代价是参考那一摞只有
     84px 宽、编号只能压在照片上，几份参考叠在一起读不出「这是几张不同的东西」。
     参考多到一行装不下（十六格那种配方）时整排换行——以前靠竖摞长高，现在靠 wrap 长。 */
  .cm-input-row { display: flex; flex-direction: column; align-items: stretch; gap: var(--sp-3); min-width: 0; }
  .cm-prompt-col { min-width: 0; display: flex; flex-direction: column; gap: var(--sp-2); }
  /* 提示词那一块的小标题行：标题在左、那颗「预设提示词」在右（2026-12-28 苏醒指定了这一格位置）。 */
  .cm-prompt-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); min-width: 0; }
  /* 这颗是弹窗里唯一一颗文字钮，长相跟着这一屏那几颗工具钮：静止压暗、滑过或聚焦才亮，
     不跟底下那颗生成钮抢注意力。它不改画面，只把框里那一句换成清单里那一条。
     菜单开着的时候它保持「亮着」——那一屏就是从这颗上头开出来的，得看得见来源。 */
  .cm-asset {
    flex: none; display: inline-flex; align-items: center; gap: var(--sp-05); min-height: 24px;
    padding: var(--sp-05) var(--sp-2); border: 1px solid transparent; border-radius: var(--r-pill);
    font-family: inherit; font-size: var(--fs-xs); line-height: var(--lh-label); font-weight: 500;
    color: var(--text-2); background: transparent; cursor: pointer;
    transition: color 140ms ease, background-color 140ms ease, border-color 140ms ease;
  }
  .cm-asset:hover, .cm-asset:focus-visible, .cm-asset[aria-expanded="true"] {
    color: var(--accent-text); background: rgb(var(--accent-rgb) / 12%); border-color: rgb(var(--accent-rgb) / 30%);
  }
  /* 读盘那一下要看得见在等：字保持亮着，光标换成忙，不再响应点击（disabled 会掉焦点）。 */
  .cm-asset[aria-busy="true"] { color: var(--accent-text); cursor: progress; }
  .cm-asset:disabled { opacity: .4; cursor: default; }
  /* 钮上现在写的是挑中那条的名字，名字最长 40 字、由人自己起：超出就截断，全名在 title 上给。
     这一格是 flex 项（默认被 blockify），overflow + text-overflow 因此生效；max-width 用 em，
     跟着字号一起缩放，不是间距尺度。 */
  .cm-asset-name { min-width: 0; max-width: 11em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 参考是一排缩略图（2026-11-10 改回横排）：每格 = 一张照片 + 摆在格子下面的编号，装不下整排换行。
     --z 由行内顺着给（后挂的压在前面那张上头），整排关在 z-index:0 这一层：格子悬停抬起时也会互相压，
     但再也出不去这层；卡底那条与它上面的弹层是 3 层，永远盖得住这一排。 */
  .cm-ref-stack {
    position: relative; z-index: 0; flex: none; display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--sp-3) var(--sp-3); min-width: 0;
  }
  /* 一格 = 一张照片 + 下面那行编号，格子自己就是定位基准。叠放用的那几条负 margin 撤了（横排不叠）。 */
  .cm-ref-cell { position: relative; min-width: 0; flex: none; z-index: var(--z, 1);
    transition: transform 200ms cubic-bezier(0.22, 0.61, 0.36, 1); }
  /* 每格歪一点点那两条撤了：那是「手摆上去的一摞」的做法。横排之后编号要落在格子下面，
     格子一歪字就跟着歪，一排编号读不齐。悬停抬起仍然留着，见下面那条。 */
  /* 指到哪格，哪格抬起来摆正、其余压暗：眼睛只跟着手走。z-index 提到 60 才不被后面那格盖回去。 */
  .cm-ref-stack .cm-ref-cell:hover, .cm-ref-stack .cm-ref-cell:focus-within {
    z-index: 60; transform: translate(6px, -3px) rotate(0deg) scale(1.06);
  }
  /* 压暗只压照片：空格子本来就淡，再压一遍等于没了；压在角上那颗「+」压暗之后，
     白圆钮在深色卡上糊成一块脏灰（1440 实拍）——它是「还能再加一份」，不该跟着退场。 */
  .cm-ref-stack:hover .cm-ref-cell:not(:hover) .cm-tile.media-chip,
  .cm-ref-stack:focus-within .cm-ref-cell:not(:focus-within) .cm-tile.media-chip { opacity: 0.58; }
  /* 不想要动效的人不该被这一排晃：编号、点得动，一样都不少，只是不飞。 */
  @media (prefers-reduced-motion: reduce) {
    .cm-ref-cell { transition: none; }
    .cm-ref-stack .cm-ref-cell:hover, .cm-ref-stack .cm-ref-cell:focus-within { transform: none; }
  }
  .cm-tile { position: relative; width: 84px; height: 84px; overflow: hidden; border-radius: var(--r-3); background: var(--ink-1); border: 1px solid rgb(255 255 255 / 7%); }
  .cm-tile-img { position: absolute; inset: 0; width: 100%; height: 100%; display: block; object-fit: cover; }
  .cm-tile-add { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-1); padding: 0; font-size: var(--fs-sm); color: var(--text-1); background: var(--ink-2); cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease; }
  /* 音频格子里那是波形图（840×360 的透明 PNG）：cover 会把波形切成一条中线，contain 才看得出起伏。
     背景压深一档，透明的波形才不会和卡片糊成一片。 */
  .cm-tile-audio { background: var(--ink-0); }
  .cm-tile-audio .cm-tile-img { object-fit: contain; padding: var(--sp-3) var(--sp-2); }
  .cm-tile-add:hover { background: var(--ink-2); border-color: var(--line-strong); }
  /* 整块缩略图都是替换的热区：这一层铺满格子，只管接点击，画面还是底下那张图。 */
  .cm-tile-pick { position: absolute; inset: 0; display: block; padding: 0; border: 0; background: transparent; cursor: pointer; }
  .cm-tile-swap,
  .cm-tile-x { position: absolute; display: flex; align-items: center; justify-content: center; color: #f4f4f5; background: rgba(18, 18, 20, 0.78); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); opacity: 0; transition: opacity 140ms ease, background-color 140ms ease; cursor: pointer; }
  .cm-tile-swap { left: 50%; top: 50%; width: 30px; height: 30px; border-radius: var(--r-circle); transform: translate(-50%, -50%); pointer-events: none; }
  /* 无障碍：20×20 够不着 24（WCAG 2.5.8）。抬到 24 的同时把偏移收 2px，
     圆心还在原来的位置，看着只是那颗稍微实了一点点。 */
  .cm-tile-x { top: 3px; right: 3px; width: 24px; height: 24px; border-radius: var(--r-circle); }
  .cm-tile:hover .cm-tile-swap,
  .cm-tile:hover .cm-tile-x,
  .cm-tile:focus-within .cm-tile-swap,
  .cm-tile:focus-within .cm-tile-x { opacity: 1; }
  .cm-tile-pick:hover .cm-tile-swap,
  .cm-tile-x:hover { background: rgba(38, 38, 42, 0.95); }
  .cm-tile-x:hover { color: var(--danger-text); }
  /* 编号摆在格子下面（横排之后照片不再互相压着，下沿是空的，读得清了）。提示词里写的是 @图片1，
     编号必须一眼对得上是谁，所以这一行不省。 */
  .cm-ref-caption {
    display: block; margin-top: var(--sp-2); max-width: 100%;
    font-size: var(--fs-2xs); line-height: var(--lh-label); color: var(--text-3); text-align: center;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none;
  }
  /* 绑到位的空格子：小牌上已经写着「图片2」，中间那行「参考」是重复的——只留加号。
     行末那颗不绑族的「+ 参考」不在 .cm-ref-cell 里，它的字照留（那颗没有编号可写）。
     按钮的可访问名来自 aria-label，藏掉这行字不影响读屏。 */
  .cm-ref-cell .cm-tile-add span { display: none; }
  /* 末尾那颗「+ 参考」自己占一格：它没有编号可写，所以「参考」那两个字留在自己身上。
     z-index 必须自己吃 --z：不写的话它是 z-index:auto，正 z 的格子全压在它上头。 */
  .cm-tile.cm-ref-add { width: 84px; height: 84px; min-height: 84px; z-index: var(--z, 1); }
  /* 「只有一份参考时把「+ 参考」缩成压在照片角上的小圆钮」那几条撤了（2026-11-10 改回横排）：
     那是竖摞没地方摆第二格时的省法。横排之后第二格就是它自己的位置，编号也写在它下面。 */

  /* 输入区这层不再自己带面（2026-11-10 第三轮）：模块底已经挂在外层 .cm-panel 上了，这一层再画
     一圈就是卡中卡，左右照样读成两截。这里只剩布局：一份内边距 + 上下两块的间距，几何照旧不动。
     底色走上浅下深的一层薄光 + 内上沿一道高光，卡片才不像在面板上又贴了一块黑纸。 */
  .cm-composer {
    position: relative; display: flex; flex-direction: column; gap: var(--sp-3);
    /* 下内边距 0：这条最后那根卡底条自己带 12px 下内边距，它的下边界就是这条的内边界。留 9px 的话，钉住时那 9px 会留在条下面，滚上去的字从缝里露出来。 */
    padding: var(--sp-3) var(--sp-3) 0;
  }
  /* 整块模块响应聚焦（原先挂在 composer 那圈画上，那层撤了就搬到这里）：人在下面打字，左边那张图
     与上面那几格也还在说「这些就是要用的参考」。描边提亮 + 一层很淡的品牌色外圈，不加底色。 */
  /* 正在拉提示词框：指针跑到哪一格都还是拉高光标，顺手锁掉选字——不锁的话拖一趟回来
     正文被划蓝一片。挂在面板上而不是 body 上，弹窗一卸载这些样式跟着就没了。 */
  .cm-panel.is-grabbing { cursor: nwse-resize; user-select: none; }
  .cm-panel:focus-within {
    border-color: var(--line-strong);
    box-shadow: 0 0 0 3px rgb(var(--accent-rgb) / 0.07);
  }
  /* 打字框自己的边回到基类那档；底色仍留透明——字是高亮层那层显示的，框一填死就把高亮糊掉了。 */
  /* .cm-prompt-bg 那层的底色也回到基类那档（rgba(0,0,0,.35) + 12 圆角）：那是输入区的口，不是第二张卡。 */
  /* 原生拉伸手柄仍然关着：它改的是 textarea 自己的 height，一打字就被 autosizePrompt 当场冲回去，
     看着像框在跟人抢方向盘。要拉高走右下角那颗手柄——它改的是 promptUserH 那一档高度，打字冲不掉。 */
  .cm-composer .cm-textarea { resize: none; }
  /* 附框（参考音频的原话那种）搬进卡里之后，上面那条「卡里的框一律透明」会连它一起吃掉——
     台词和原话糊成同一片，人就分不清哪一格念什么。给它把底和边要回来（同权重，靠顺序赢）。 */
  .cm-composer .cm-textarea-sub,
  .cm-composer .cm-textarea-sub:focus { background: var(--ink-0); border-color: var(--line); }
  /* 素材与话之间不画分隔线：两块上面各有各的小标题，标题就是分组，再画一条线反而把参考框成
     「另一块区域」。 */
  /* 卡底那几行灰字撤了（2026-11-04 苏醒：「这种小字提示也删掉」）：说明不再另起一段摆进版面，
     「丢了几份参考」「这一族没被吃进去」「这条工作流不吃参考」合成一句挂到卡的悬停提示上。 */

  /* 格子里按「一张照片」处理：一点投影 + 描边提亮；末端那颗还没填的走虚线口。
     抬起、摆正整块挂在 .cm-ref-cell 上（上面那一摞那一段）——编号小牌是照片的兄弟，
     只提照片会把小牌丢在原地，所以这里不再自己写 transform。 */
  .cm-tile { box-shadow: 0 6px 16px rgba(0, 0, 0, 0.34); transition: transform 140ms ease, box-shadow 160ms ease, border-color 160ms ease, opacity 160ms ease; }
  .cm-ref-cell:hover .cm-tile,
  .cm-ref-cell:focus-within .cm-tile { border-color: rgb(255 255 255 / 26%); box-shadow: 0 16px 34px rgba(0, 0, 0, 0.52); }
  /* 从资源管理器拖素材进来时，指针底下那一格描一圈品牌红：真机的原生拖放不会给页面任何落点提示，
     画面不响应就等于让人盲投——人只会以为「拖不进来」（2026-11-11）。 */
  .cm-ref-cell.is-drop-target .cm-tile { border-color: transparent; box-shadow: 0 0 0 2px var(--accent), 0 16px 34px rgba(0, 0, 0, 0.52); }
  /* 空格子的底走不透明的 #1a1a1e（和上面那条 .cm-tile-add 同一个色），不再用 4% 白半透：
     叠放反过来之后，末尾那一格是压在最上面的，半透的话会把下面那张照片透上来——
     一个空位看着像已经放了东西。（贴在深色卡上时两种底差不到 1 个 RGB，看不出区别。） */
  .cm-tile-add { border-style: dashed; border-color: var(--line); }
  .cm-tile-add:hover { border-color: var(--line-strong); }

  /* 悬停放大的那一张：只负责让人看清是哪份素材。不接点击（pointer-events:none，
     否则鼠标一移过去就把格子的离开事件吃掉、放大图赖着不走），也不进可访问树——
     格子的 title 早把「槽位｜文件名」念过一遍了。 */
  .cm-ref-zoom {
    position: fixed; z-index: 9; overflow: hidden; border-radius: var(--r-3);
    border: 1px solid var(--line); background: var(--ink-0);
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.6); pointer-events: none;
  }
  /* 宽高由 refZoomFor 按这份素材的真实比例写在行内，所以 cover 不会裁——比例本来就是它算出来的。 */
  .cm-ref-zoom-img { width: 100%; height: 100%; display: block; object-fit: cover; }
  .cm-ref-zoom-cap {
    position: absolute; left: 0; right: 0; bottom: 0; display: flex; align-items: baseline;
    justify-content: space-between; gap: var(--sp-2); margin: 0; padding: var(--sp-5) var(--sp-3) var(--sp-2);
    font-size: var(--fs-xs); color: var(--text-1); background: linear-gradient(180deg, transparent, rgba(8, 8, 10, 0.88));
  }
  .cm-ref-zoom-file { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }

  /* 标题右边那个只读标签：告诉他现在是哪种生成方式，但它不是按钮。 */
  .cm-form { display: contents; }

  /* 高亮遮罩和 textarea 是叠在一起的两层字，盒模型 / 字体 / 折行规则必须一字不差，
     所以两边写进同一条规则：谁要改排版就一起改，拆开改第一次滚动就会看见高亮在飘。 */
  .cm-prompt-bg, .cm-textarea { display: block; box-sizing: border-box; width: 100%; padding: var(--sp-3) var(--sp-3); border: 1px solid transparent; font-family: inherit; font-size: var(--fs-sm); line-height: var(--lh-read); white-space: pre-wrap; overflow-wrap: break-word; word-break: normal; }
  .cm-prompt-bg { position: absolute; inset: 0; z-index: 0; overflow: hidden; pointer-events: none; border-radius: var(--r-2); color: var(--text-1); background: var(--ink-0); }
  .cm-textarea { position: relative; z-index: 1; background: transparent; border-color: var(--line); border-radius: var(--r-2); resize: vertical; }
  /* 提示词框跟着窗口高矮走：窗口矮的时候先让提示词框让出高度，而不是把下面那排按钮挤出弹窗 ——
     「生成中」和「取消」看不见、要滚动才点得到的弹窗，不算能用。 */
  /* 高度不写死了：空着两行、写长了才撑（见 autosizePrompt）。这里只兜住下限，JS 没跑也不至于塌成一条。 */
  .cm-textarea { min-height: 46px; height: auto; }
  /* 透明字只属于「背后有镜像高亮层」的主框：文字由 .cm-prompt-bg 那层显示。
     这条要是挂回 .cm-textarea，任何复用该类的框都会变成看不见字的盲打框。 */
  .cm-textarea-mirror { color: transparent; caret-color: var(--accent-text); }
  .cm-textarea:focus { border-color: var(--line-strong); outline: none; }
  .cm-textarea::placeholder { color: var(--text-3); opacity: 1; }
  /* 优化中 / 生成中：提示词压暗、读着不能改（2026-11-16 苏醒）。
     用 readonly 不用 disabled——disabled 的框连不上焦、选不中，想复制一句还得先等它跑完。
     只压这两层字和那颗拉高手柄；右下角那排图标不压，优化那颗是唯一的取消入口。 */
  .cm-prompt-wrap.is-locked .cm-prompt-bg, .cm-prompt-wrap.is-locked .cm-textarea { opacity: .5; }
  .cm-prompt-wrap.is-locked .cm-textarea { cursor: default; }
  .cm-prompt-wrap.is-locked .cm-prompt-grip { opacity: .3; }
  /* 附框（参考音频的原话那种）比主框矮：它是「别乱动」的东西，占了大半个弹窗反而没人看台词 */
  .cm-textarea-sub { height: auto; min-height: 60px; color: var(--text-1); background: var(--ink-0); }
  .cm-sub-prompt-title { margin-top: var(--sp-3); }
  /* 高亮只许动颜色和背景：padding / border / font-weight 都会推字节，一改高亮就和光标错位。 */
  .cm-mention-hl { color: var(--accent-text); }
  /* 提示词框右下角那一排的容器：每颗各占 24×24，谁的条件不成立谁不在，最右边那颗永远落在同一格。
     整条从 right:24 起——让开拉高手柄那颗 14px（它占 right:4 起那一格），命中区 24 是硬底线。
     z-index 4：压过镜像层 0 和输入框 1，被 mention 弹层（6）盖住，与拉高手柄 3 不重叠。 */
  .cm-prompt-tools {
    position: absolute; right: 24px; bottom: 4px; z-index: 4;
    display: flex; align-items: center; gap: var(--sp-05);
  }
  /* 那一排共用一张脸（2026-11-12 苏醒：「图标不要圆框描边」）：裸图标——不画圆框、不铺底、
     不毛玻璃，静止压暗，滑过或键盘聚焦才亮，反馈只剩透明度和颜色。
     规则挂在容器的直接子 button 上，不再一颗抄一份：这一排本来就是同款，一颗颗进来也不用重抄
     这六行，更不会各改各的跑偏（载入那颗先是从卡右上角的圆框挪进来、再和这颗统一成裸图标，
     两张脸分开写的阶段就是它每次都要被点名一遍的原因）。
     border: 0 / background: none 是清 <button> 的 UA 默认样式，不能省；颜色一律引 token；
     键盘聚焦的框交给浏览器默认焦点环，这里不自己描一圈。 */
  .cm-prompt-tools > button {
    display: inline-flex; align-items: center; justify-content: center;
    width: 24px; height: 24px; padding: 0; border: 0; background: none;
    color: rgb(var(--text-1-rgb) / 62%); cursor: pointer;
    opacity: .6;
    transition: opacity 140ms ease, color 140ms ease;
  }
  .cm-prompt-tools > button:hover, .cm-prompt-tools > button:focus-visible { opacity: 1; color: var(--accent-text); }
  /* 画了这一排就得给正文留位：24 高的图标正压在底部 4..28px 那一条，长提示词最后一行会正好穿到它下面
     （提示词是跟着内容长高的，最后一行就贴着底）。留 28px 把那条让出来——空着时框会高一档（约 46→59），
     这是有意的取舍：宁可空态高一点，也不要字压在图标底下。这一排一颗都不画（音频工作流、又没有内置提示词
     可载入）才不留。高亮镜像层和输入框同一条规则，改一处两处一起动，不然高亮和字会错位。 */
  .cm-prompt-wrap.has-tools .cm-prompt-bg, .cm-prompt-wrap.has-tools .cm-textarea { padding-bottom: var(--sp-7); }
  /* 提示词框右下角那颗拉高手柄（2026-11-10 苏醒：「提示词输入框右下角加一个拉高提示词的功能」）。
     静止时压暗、滑过/拖动/键盘聚焦才亮。斜纹画在伪元素上并裁成三角形：看着只是口内角的一小片纹路，
     命中区仍是整颗方块——好点中，也不会挡住正文文字。整颗往里让 4px：框的口角是 12px 圆角，
     贴着角画会被那道圆弧切掉一截，看着像缺了个口。 */
  .cm-prompt-grip {
    position: absolute; right: 4px; bottom: 4px; z-index: 3;
    width: 14px; height: 14px; outline: none;
    cursor: nwse-resize; touch-action: none;
    opacity: .55; transition: opacity 140ms ease;
  }
  .cm-prompt-grip::before {
    content: ""; position: absolute; inset: 0;
    clip-path: polygon(100% 0, 100% 100%, 0 100%);
    background: repeating-linear-gradient(135deg, transparent 0 3px, var(--text-2) 3px 4.5px);
  }
  .cm-prompt-grip:hover, .cm-prompt-grip.is-live, .cm-prompt-grip:focus-visible { opacity: 1; }
  /* 关掉动效的人不该看不见它：这一档不压暗，只是不再有那 140ms 的过渡 */
  @media (prefers-reduced-motion: reduce) {
    .cm-prompt-grip { opacity: .85; transition: none; }
  }
  /* 禁用态也挂在那一排上：共用的悬停规则比 .cm-skill:disabled 更具体（多了 :hover 那一级），
     不一起挂的话，disabled 的那颗滑过去照样会亮起来。同一条规则写在悬停之后，同权重后来者胜。 */
  .cm-prompt-tools > button:disabled { opacity: .28; cursor: default; }
  /* 正在跑的那颗：不压暗、点亮、慢慢闪。挂在整排上而不是挂在某一颗上——优化和翻译两颗是同一张脸，
     将来谁再进来也不用再抄一遍，也不会各改各的跑偏。 */
  .cm-prompt-tools > button.is-busy { opacity: 1; color: var(--accent-text); animation: cm-skill-pulse 1.2s ease-in-out infinite; }
  @keyframes cm-skill-pulse { 50% { opacity: .45; } }
  /* 关掉动效的人照样看得出它在跑：只是不再闪 */
  @media (prefers-reduced-motion: reduce) {
    .cm-prompt-tools > button.is-busy { animation: none; }
  }
  .cm-note { margin: 0; font-size: var(--fs-xs); color: var(--text-3); }
  .cm-empty { display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-4); font-size: var(--fs-sm); color: var(--text-2); background: var(--ink-2); border: 1px dashed var(--line-strong); border-radius: var(--r-2); }

  /* 让位顺序写死在这一行：右边按钮组不参与压缩（「取消」那一格连静止时都提前占好，按下生成的一瞬间
     右边宽度不变），左边每一格 min-width:0 可以被压缩；容器真装不下就整排换行，让位的永远是左边
     那排胶囊，不是右边的「取消」和「生成」（苏醒 Round 15 截图）。 */
  /* 底部这条「坞」钉在弹窗下沿（图二那条 composer bar 就是这么放的）：竖排之后内容比弹窗高，
     不钉住的话「生成」在初始状态下根本看不见——没钉之前实测 1478×902 那一排在 919..955，弹窗下沿只有 857。
     负 margin 是给弹窗内边距让路的（左右 22、下 20），让这条横到弹窗整宽；压一层不透明底，
     滚动时提示词从它底下过去不会糊成一团。状态与价格那几行说明也在坞里：生成中的进度、
     云端「价格没取到」那句必须一直看得见，不能藏在要往下滚才出现的地方。 */
  .cm-dock {
    /* bottom 是 -20px，不是 0：Chrome 量 sticky 偏移用的是滚动容器的 **content box**，
       而弹窗那 20px 下内边距属于可视区（滚动内容会画到里面）。写 0 的话这条的下边界停在
       content 下沿，底下露出 20px，滚上去的提示词从这条下面露出来（538x682 实测截图）。
       抬到 -20px 之后这条的下边界正好压在可视区下沿上。 */
    position: sticky; bottom: -20px; z-index: 3;
    /* 左右负 margin 只吃**卡片**的内边距（12px）：这一排住在卡里，左右跟卡内边对齐，
       看起来是框的一部分而不是一块外挂的板。下边不需要负——卡的下内边距已经是 0。 */
    margin: var(--sp-05) calc(var(--sp-3) * -1) 0; padding: var(--sp-3) var(--sp-3) var(--sp-3);
    /* 卡不能 overflow:hidden（工作流弹层要往卡外冒），所以这条带自己的下圆角：模块圆角 20px 减 1px 边框。 */
    border-radius: 0 0 calc(var(--r-3) - 1px) calc(var(--r-3) - 1px);
    /* 一点都不许透：0.98/0.9 那一版在 538x682 打长提示词时，「完整提示词 · …」那行从坞底下
       过去，字整个透出来压在按钮上。
       底色跟模块底同一支 #131316（2026-11-10 第三轮：模块底搬到 .cm-panel 上了）：这条住在模块里，
       比模块亮一档或暗一档都会读成外挂的一块板；同色就等于看不见这块板，只在滚动时把从它底下
       过去的字压住。旧值 #0b0b0c 是当年 composer 那张卡下沿的合成色，那张卡的面已经撤了。 */
    background: var(--ink-1);
  }
  /* 上面那 14px 是一条渐隐，不是分隔线：钉住时滚上来的字在这里淡掉，比被这条的上沿切一刀干净。
     不占布局、不接点击（pointer-events:none），弹层与按钮都不受影响。 */
  .cm-dock::before {
    content: ""; position: absolute; left: 0; right: 0; top: -14px; height: 14px;
    background: linear-gradient(180deg, rgb(var(--ink-rgb-1) / 0) 0%, var(--ink-1) 100%);
    pointer-events: none;
  }
  .cm-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2) var(--sp-3); flex-wrap: wrap; }
  /* flex-basis 仍旧定死 240px：这一排要不要换行只跟容器宽度有关，跟工作流名字长短无关
     （名字一长就把「生成」顶到第二行，是苏醒 Round 15 截图里那个毛病）。
     但多出来的宽度不再摊给胶囊——胶囊只包到名字那么宽（苏醒 Round 26：
     「工作流按钮右边空太多」——七个字的胶囊拉到三百像素宽，右边一大片空白）。 */
  /* 2026-10-30 用户点名：左边先跟正文那一列对齐——整排靠右时参数胶囊前面空出一截，读着像漏了一块。
     省下的宽度落在胶囊组与「生成」之间，那是这一行本来就该有的呼吸位；右边按钮组仍不参与压缩。 */
  .cm-foot-left { display: flex; align-items: center; justify-content: flex-start; gap: var(--sp-3); min-width: 0; flex: 1 1 240px; }
  /* min-width:0：flex 子项默认 min-width:auto，长名字会把这一格顶穿，压到右边的按钮上 */
  .cm-pop-wrap { position: relative; min-width: 0; }
  /* 工作流那一格跟着名字收缩；装不下时还是它先让（可压缩 + min-width:0，名字在胶囊里截断），
     全名在弹窗顶部标题和悬浮提示里都还在。弹层钉的是胶囊右边缘，右边缘没动，位置也就没动。 */
  .cm-foot-left > .cm-fill { flex: 0 1 auto; }
  .cm-fill .cm-pill { width: auto; max-width: 100%; }
  .cm-pill:disabled { opacity: .62; cursor: default; }
  /* 那圈圆角矩形撤了（2026-11-04 苏醒照图：「这几个按钮的圆角矩形框也不要。简洁大气」）：
     图标 + 名字 + 下拉箭头已经把「这是一颗能点的当前值」说完了，外面再套一圈框是重复表达。
     静止态完全透明，只在悬浮和展开时给一层极淡的底当反馈——radius 留着，那是反馈的形状不是框。
     左右内边距从 13 收到 10：没有框之后，间隔由 padding + gap 给，读起来还是三件事。 */
  .cm-pill { position: relative; z-index: 5; flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: var(--sp-2); height: 34px; padding: 0 var(--sp-3); font-size: var(--fs-sm); color: var(--text-1); background: transparent; border: 0; border-radius: var(--r-pill); cursor: pointer; transition: background 140ms ease, color 140ms ease; }
  .cm-pill:hover:not(:disabled) { color: var(--text-1); background: var(--raise-2); }
  .cm-pill-text { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 箭头不参与压缩，被挤的只许是中间那段名字（svg 自带尺寸，压不动） */
  .cm-chevron { display: inline-flex; flex: none; transition: transform 160ms ease; }
  .cm-chevron.is-open { transform: rotate(180deg); }
  /* 生成中这颗点不开，箭头是句假话；只收画面不撤位置，胶囊宽度不随生成状态抖 */
  .cm-pill.is-busy .cm-chevron { visibility: hidden; }

  .cm-pop-scrim { position: fixed; inset: 0; z-index: 4; }
  .cm-pop {
    position: absolute; left: 0; bottom: calc(100% + 10px); z-index: 5; width: 328px; max-height: 46vh; overflow: auto;
    display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-4);
    border: 1px solid var(--line); border-radius: var(--r-3); background: var(--ink-2);
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6);
  }
  /* 「画面参数」这一层反过来贴胶囊右边缘往左长（2026-11-10 苏醒照图：「这个弹出菜单会被吃掉一些看不见」）。
     根因是这一排换了位置：两栏那一档它是最右边那颗，弹层却还照竖排时代贴左往右长。1731x1443 实测
     弹层 1065..1393，而面板内容右沿 1339 —— 右边 54px 被 .cm-panel 的 overflow 整条切掉（比例第 4 列、
     分辨率最后一档、自定义那个输入框正好在被切的那截里），顺带顶出 32px 横向滚动条。
     贴右长就回到右栏之内：那颗的右边缘本来就在栏内，328 < 右栏净宽 498。
     写两条类名是为了压过窄窗口那条 .cm-pop { width: min(328px, 78vw) }：锚点换了，封顶得跟着换来源。 */
  .cm-pop.cm-pop-params { left: auto; right: 0; width: min(328px, var(--cm-pop-left, 328px)); }
  .cm-pop-title { margin: var(--sp-05) 0 0; font-size: var(--fs-sm); color: var(--text-2); }
/* 开关那一颗的行：名字在左、开关在右（与下面 .cm-custom 那种「帽子＋值」同一套摆法）。
   开关本体不在这里画，用 app.css 里的 .settings-switch，全站只有一枚开关。 */
.cm-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
}
.cm-switch-row .cm-pop-title { margin: 0; }
  /* 弹层最底那行是上面那几颗的合算结果：只写数字，不套「尺寸：」这类前缀（2026-11-12 定稿）。
     用 --text-2 不用 --text-3：这行压在 #1a1a1e 的弹层底上还要读得出，是结论不是注脚。 */
  .cm-pop-size { margin: 0; font-size: var(--fs-sm); line-height: var(--lh-label); color: var(--text-2); font-family: var(--font-condensed); font-variant-numeric: tabular-nums; }
  /* 弹层锚点跟着胶囊在这一排里的位置走。竖排之后这颗恒在底部那一排的最左边（先挑来源、再定参数），
     所以一律贴它左边缘往右长——贴右长会顶穿面板左边界。横排时代它贴着右栏的右边缘，才有 right:0 那条。
     1478×902 实测：本机屏 352..620、API 屏 352..804，面板内容框 351..1127；820/560 宽同样在框里。 */
  .cm-pop-wf { left: 0; right: auto; width: 268px; gap: 3px; }
  /* 「创作类型」那一层只有三行，收窄；行距与清单同一套，别做出第二种菜单。 */
  /* 宽度按内容收（2026-11-10 照图：行末那串数撤了以后 268 的右半页全是空的）。这层只有一族一名，
  max-content 就是「图标 + 四个字 + 勾」那么宽；留 152 的地板防止哪天名字更短时空成一格。 */
  .cm-pop-kind { left: 0; right: auto; width: max-content; min-width: 152px; max-width: 78vw; gap: 3px; padding: var(--sp-2); }
  .cm-kind-row { padding: var(--sp-2) var(--sp-3); border-radius: var(--r-2); }
  .cm-kind-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 18px; color: var(--text-2); }
  .cm-kind-check { flex: none; display: inline-flex; color: var(--text-1); }
  /* 三颗里它最窄，也最不能截断——截成「图片生…」没人认得那是干什么的。让位的是工作流那颗的名字。 */
  .cm-pill-kind { flex: none; }
  /* 展开态：名字提亮 + 一层淡底。不再描边——静止态没有边，展开时凭空长出一圈边就是闪烁。 */
  .cm-pill-kind.is-on { color: var(--text-1); background: var(--raise-2); }
  /* API 那一屏要装两列（左列服务商 + 右列模型清单），宽度只在这一屏放开。
     别写 100%：这块弹层的包含块是那颗胶囊外面那一格（position:relative），100% = 胶囊那么宽。
     封顶只认实测值（--cm-pop-wf-room），锚点两侧各量一份、哪边宽往哪边长：
     2026-11-11 那次把它定成一律贴右往左长，量的是「胶囊那一格右沿 − 面板左内沿」——1881px
     那一档是对的（那颗在排的中间，贴左只有 389px，两列谁都吃不饱）。可这颗在底部那一排的第几颗、
     名字多长都随窗口变：1304 宽的窗口里侧栏与详情栏都开着，面板只有 657，这颗落到行首，
     左边只剩 265、右边有 463，还照左边封顶就等于把 452 的两栏压成 265——右列整列模型名没了、
     行末那枚「已实测」被自己的盒子切成「已实」（2026-11-26 苏醒照图）。 */
  .cm-pop-wf.is-api { left: auto; right: 0; width: min(452px, var(--cm-pop-wf-room, 452px)); max-height: min(58vh, 430px); }
  /* 余量在右边：贴胶囊左沿往右长，和本机那一屏同一个锚点（上面 .cm-pop-wf 那条就是 left:0）。 */
  .cm-pop-wf.is-api.is-room-right { left: 0; right: auto; }
  /* 选中的那一侧连两栏下限都给不出时，两列改成上下叠：服务商在上、模型清单在下，一样能挑。
     判据跟着那份实测余量走（见 lib/clone-pop-anchor.ts 的 apiPopFitsTwoCols），不照视口宽度猜：
     侧栏与详情栏都开着时窗口 1304 而面板只有 657，照视口判会以为放得下，实际把右列切成半截字。 */
  .cm-pop-wf.is-api.is-one-col .cm-api { grid-template-columns: minmax(0, 1fr); gap: var(--sp-2); }
  .cm-pop-wf.is-api.is-one-col .cm-api-side { padding-right: 0; padding-bottom: var(--sp-1); border-right: 0; border-bottom: 1px solid var(--line); }
  /* 叠成一列就没有右列要对齐了，那格空的留着是在标签和服务商之间凭空多一行。 */
  .cm-pop-wf.is-api.is-one-col .cm-api-cap-void { display: none; }
  /* 本机那一屏那一列行。包一层是为了让 else 挂在外层 if 上（见模板那三条注释），所以行距自己守。 */
  .cm-pop-list { display: flex; flex-direction: column; gap: 3px; }
  /* 左列 140：装「图标 + 服务商名 + 箭头」够了（名字过长自己截断，全名在悬浮提示里）。
     原来是 172，多出来的宽度全给了右边那列的模型名（2026-11-11 苏醒：右边显示具体模型名称即可）。 */
  /* 行距 3 = 原来那句标签与服务商行之间的那 3px（左列自己的 gap 从现在起只管服务商与服务商之间），列距 10 不变。 */
  .cm-api { display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 3px var(--sp-3); min-height: 0; }
  .cm-api-side { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding-right: var(--sp-3); border-right: 1px solid var(--line); }
  /* 左内边距 8 与服务商行那颗图标的左内边距同一个数（原来 6：实测标签墨迹左沿 731、图标左沿 733，差 2px）。 */
  .cm-api-cap { margin: var(--sp-05) 0 0; padding: 0 var(--sp-2); font-size: var(--fs-2xs); color: var(--text-3); }
  /* 服务商那一行：图标方块 + 名字 + 右箭头（小字两行 2026-11-11 撤，见模板那条注释）。
     选中态走 aria-current，不走 aria-pressed——全局 .fill-interactions 会把 pressed 的按钮整颗刷成品牌红底黑字（0.2.34 那轮在设置页栽过一次）。 */
  /* 行高走 --ctl-md 32：26 的图标方块 + 上下各 3 = 32，右边那一行模型也是 32 那一档（见下面 .cm-wf.cm-api-model），
     同一行高才有同一条中线。原来是 7+26+7=40，比模型行高出 6，再叠上标签行顶下来的 18.75，两列怎么都对不齐。 */
  .cm-api-vendor { display: flex; align-items: center; gap: var(--sp-2); width: 100%; min-height: var(--ctl-md); padding: 3px var(--sp-2); text-align: left; color: var(--text-1); background: transparent; border-radius: var(--r-2); cursor: pointer; }
  .cm-api-vendor:hover, .cm-api-vendor[aria-current="true"] { color: var(--text-1); background: var(--raise-2); }
  .cm-api-vendor-mark { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--r-1); color: var(--info); background: rgb(var(--info-rgb) / 14%); }
  .cm-api-vendor-name { flex: 1; min-width: 0; font-size: var(--fs-sm); }
  .cm-api-vendor-arrow { flex: none; display: inline-flex; color: var(--text-3); }
  /* 左下角那一格：族徽 + 当前那条的名字 + 挂在哪一家。顶边一条线把它和上面的清单分开。 */
  .cm-api-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; overflow: auto; }
  /* 模型名允许折两行：这一屏要的就是「用的哪个模型」，截成「即梦 Seedream v…」等于白改。
     两行是上限——再长就是后端那条 label 该收一收了，全名一直在悬浮提示里。 */
  /* 这两条以前写在小写的 .cm-wf（同特异性、声明在后面）之前，被它整个盖掉了：实测 padding 还是 8px、align-items
     还是 center，单行模型行高 34.8 而不是这里要的 32.8。加上 .cm-wf 一起选，特异性高一级才真落得下来——
     徽章那颗也才真按这条钉在第一行，而不是跟着两行名字上下居中。 */
  .cm-wf.cm-api-model { align-items: flex-start; padding-top: var(--sp-2); padding-bottom: var(--sp-2); }
  .cm-api-model .cm-wf-kind { margin-top: 1px; }
  .cm-api-model .cm-wf-name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; white-space: normal; overflow: hidden; line-height: var(--lh-label); }
  .cm-api-model .cm-wf-tag { margin-top: 1px; }
  /* 行末三态：中性说的是「当前」，黄的是差一步配置，红的才是「没验过」。
     别把三态刷成同一个红——那等于把「还没验」和「还没配」说成一件事。 */
  .cm-wf-tag-warn { color: var(--warn-text); background: rgb(var(--warn-rgb) / 16%); }
  .cm-wf-tag-ok { color: var(--success-text); background: rgb(var(--success-rgb) / 16%); }
  .cm-wf-tag-cur { color: var(--text-1); background: var(--raise-3); }
  /* 弹层顶部那两屏：像同一颗胶囊里的两段，选中那段提亮，不额外占一行标题 */
  .cm-pop-tabs { display: flex; gap: var(--sp-1); padding: var(--sp-05); margin-bottom: var(--sp-05); background: var(--raise-1); border-radius: var(--r-2); }
  .cm-pop-tab {
    flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-1);
    padding: var(--sp-1) 0; font-size: var(--fs-xs); color: var(--text-2); background: transparent; border-radius: var(--r-1);
    transition: background-color 120ms ease, color 120ms ease;
  }
  .cm-pop-tab[aria-pressed="true"] { color: var(--text-1); background: var(--raise-2); }
  .cm-pop-tab-count { font-size: var(--fs-2xs); color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.16); border-radius: var(--r-pill); padding: 0 var(--sp-2); }
  .cm-pop-empty { margin: var(--sp-05) 0; padding: 0 var(--sp-1); font-size: var(--fs-xs); color: var(--text-2); }
  .cm-pop-sep { height: 1px; margin: var(--sp-1) 0; background: var(--line); }
  .cm-wf { display: flex; align-items: center; gap: var(--sp-2); width: 100%; padding: var(--sp-2) var(--sp-3); font-size: var(--fs-sm); color: var(--text-1); text-align: left; background: transparent; border-radius: var(--r-2); cursor: pointer; }
  .cm-wf:hover:not(:disabled) { background: var(--raise-2); color: var(--text-1); }
  .cm-wf:disabled { opacity: .5; cursor: default; }
  .cm-wf-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cm-wf-tag { flex: none; padding: 1px var(--sp-2); font-size: var(--fs-2xs); color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.16); border-radius: var(--r-pill); }
  /* 图片和视频的工作流排在同一份清单里，出片还是出图得一眼分得开（颜色之外还有字，不靠颜色独担信息）。 */
  /* 族徽定宽并钉在名字前面：宽度一致 + 位置固定，两行工作流的名称才在同一条竖线上。 */
  .cm-wf-kind { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 34px; padding: 1px 0; font-size: var(--fs-2xs); color: var(--info); background: rgb(var(--info-rgb) / 14%); border-radius: var(--r-pill); }
  .cm-wf-lead { flex: none; display: flex; align-items: center; justify-content: center; width: 34px; }
  .cm-wf-kind-video { color: var(--warn-text); background: rgb(var(--warn-rgb) / 16%); }
  .cm-wf-kind-audio { color: var(--info); background: rgb(var(--info-rgb) / 16%); }
  /* 一行一条工作流：整行就是一颗胶囊，名字和那颗 X 在同一个亮面上，不再像并排的两个控件 */
  .cm-wf-row { display: flex; align-items: center; gap: var(--sp-05); padding-right: var(--sp-1); border-radius: var(--r-2); transition: background-color 120ms ease; }
  .cm-wf-row:hover { background: var(--raise-2); }
  /* 名字自己不再画底，底色归整行；不然名字亮一块、X 亮另一块，看着还是分开的 */
  .cm-wf-row > .cm-wf { flex: 1; min-width: 0; padding-right: 0; border-radius: var(--r-2) 0 0 var(--r-2); }
  .cm-wf-row > .cm-wf:hover:not(:disabled) { background: transparent; }
  .cm-wf-row:hover > .cm-wf:not(:disabled) { color: var(--text-1); }
  /* 删除是一颗中性灰的 X 图标：这里整片菜单都是深色中性调，红色（品牌色）摆上来太抢 */
  .cm-wf-del {
    flex: none; display: grid; place-items: center; width: 24px; height: 24px;
    color: var(--text-3); background: transparent;
    border-radius: var(--r-1); cursor: pointer; opacity: 0; visibility: hidden;
    transition: opacity 120ms ease, color 120ms ease, background 120ms ease;
  }
  .cm-wf-row:hover .cm-wf-del, .cm-wf-del:focus-visible { opacity: 1; visibility: visible; }
  .cm-wf-del:hover:not(:disabled) { color: var(--text-1); background: var(--raise-3); }
  .cm-wf-del:disabled { cursor: default; }
  .cm-file { display: none; }
  .cm-ratio-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sp-2); }
  .cm-ratio { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-05); border-radius: var(--r-2); color: var(--text-2); background: transparent; cursor: pointer; transition: background-color 120ms ease, color 120ms ease; }
  .cm-ratio:hover { background: var(--raise-2); color: var(--text-1); }
  .cm-ratio.is-on { background: var(--raise-3); color: var(--text-1); }
  .cm-ratio-box { border: 1.5px solid currentColor; border-radius: var(--r-0); opacity: .85; }
  .cm-ratio-flat { height: 26px; display: flex; align-items: center; font-size: var(--fs-base); }
  /* 戏种那格的图形走音色脸同一个 40px 脸位（不是圆点那 26px）：同一个面板里摆着两组按钮，
     脸位不同高就会一行高一行低。颜色跟着按钮走（Icon 用 currentColor），不另写一套选中态。 */
  .cm-ratio-glyph { height: 40px; display: flex; align-items: center; } /* 挂在 span 上，见上面模板那段注释 */
  .cm-ratio-label { font-size: var(--fs-xs); white-space: nowrap; }
  /* 内置音色那一格：40px 圆脸。选中时用品牌色描一圈，和顶上音频模式那三颗同一个色，
     不新造一套选中语言；未选中只留一层极淡的内描边，免得黑底头像看起来像没图。 */
  .cm-ratio-face { width: 40px; height: 40px; border-radius: var(--r-circle); object-fit: cover; background: var(--ink-3); box-shadow: inset 0 0 0 1px rgb(255 255 255 / 12%); }
  .cm-ratio.is-on .cm-ratio-face { box-shadow: inset 0 0 0 2px rgb(var(--accent-rgb) / 0.85), 0 0 0 1px rgb(0 0 0 / 45%); }
  /*
   * 音色那一格不拿底色当指示：用户是挨个点九个脸听音色的，每点一下换一块灰底，
   * 整块菜单像被刷花，也看不出到底在放谁。改成——选中 = 名字变品牌红 + 头像描一圈品牌色；
   * 正在试听 = 名字品牌红 + 头像右上角那三条窄条在跳。语种那一格照旧用灰底，
   * 那是一排字，没有脸可以描边。
   */
  .cm-ratio.is-voice,
  .cm-ratio.is-voice:hover,
  .cm-ratio.is-voice.is-on { background: transparent; }
  .cm-ratio.is-voice.is-on .cm-ratio-label,
  .cm-ratio.is-hearing .cm-ratio-label { color: var(--accent-text); }
  .cm-ratio-face-wrap { position: relative; width: 40px; height: 40px; }
  .cm-voice-sample { display: none; }
  /* 右上角那三条：不要圆圈底，就是三根裸着的品牌红窄条压在头像右上角（用户给的那张图）。
     静置时从左到右 6/10/14px 一阶梯，跑起来各自绕底边缩放，错开相位就是波形。
     压到浅色头像上靠一层很淡的投影撑住，深底上看不出来。 */
  .cm-voice-eq { position: absolute; top: -1px; right: -5px; display: flex; align-items: flex-end; gap: var(--sp-05); height: 14px; filter: drop-shadow(0 1px 1.5px rgb(0 0 0 / 45%)); }
  .cm-voice-eq i { width: 3px; border-radius: var(--r-pill); background: var(--accent); transform-origin: bottom center; animation: cm-voice-eq 900ms ease-in-out infinite; }
  .cm-voice-eq i:nth-child(1) { height: 6px; animation-delay: -300ms; }
  .cm-voice-eq i:nth-child(2) { height: 10px; animation-delay: -150ms; }
  .cm-voice-eq i:nth-child(3) { height: 14px; }
  @keyframes cm-voice-eq {
    0%, 100% { transform: scaleY(0.42); }
    50% { transform: scaleY(1); }
  }
  /* 关了动效的人听到的还是同一段声音，只是那三条不跳，停在 6/10/14 那一阶梯上。 */
  @media (prefers-reduced-motion: reduce) {
    .cm-voice-eq i { animation: none; }
  }

  .cm-pill-face { flex: none; width: 20px; height: 20px; border-radius: var(--r-circle); object-fit: cover; background: var(--ink-3); box-shadow: inset 0 0 0 1px rgb(255 255 255 / 14%); }
  .cm-seg { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
  .cm-seg-item { min-width: 46px; height: 30px; padding: 0 var(--sp-3); font-size: var(--fs-sm); color: var(--text-2); background: var(--raise-1); border-radius: var(--r-1); cursor: pointer; }
  .cm-seg-item:hover { background: var(--raise-2); }
  .cm-seg-item.is-on { background: var(--raise-4); color: var(--text-1); font-weight: 600; }
  /* 音频模式那一排：三颗字都短，只加粗读不出选中。品牌色描一圈 + 压深底，与生成按钮同一套色。 */
  .cm-seg-mode.is-on { background: rgb(var(--accent-rgb) / 0.22); color: var(--accent-text); box-shadow: inset 0 0 0 1px rgb(var(--accent-rgb) / 0.75); }
  .cm-seg-mode.is-on:hover:not(:disabled) { background: rgb(var(--accent-rgb) / 0.3); }
  .cm-seg-item:disabled { opacity: .55; cursor: default; }
  .cm-seg-item:hover:disabled { background: var(--raise-1); }
  .cm-seg-item.is-on:hover:disabled { background: var(--raise-4); }
  .cm-custom { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); font-size: var(--fs-xs); color: var(--text-3); }
  .cm-custom input { width: 92px; height: 28px; padding: 0 var(--sp-2); font-size: var(--fs-sm); color: var(--text-1); background: var(--ink-0); border: 1px solid var(--line); border-radius: var(--r-1); }
  /* 时长滑块：细轨 + 圆 thumb + 已填段，跟图库工具栏那条列数滑块一个手感。 */
  .cm-slide { display: flex; align-items: center; gap: var(--sp-3); }
  .cm-slider { -webkit-appearance: none; appearance: none; flex: 1; min-width: 0; height: 4px; border-radius: var(--r-0); outline: none; cursor: pointer;
    background: linear-gradient(to right,
      var(--accent) 0%, var(--accent) calc((var(--value) - var(--min)) * 100% / var(--span)),
      var(--ink-5) calc((var(--value) - var(--min)) * 100% / var(--span)), var(--ink-5) 100%); }
  .cm-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 15px; height: 15px; border-radius: var(--r-circle); background: var(--text-1); border: 2px solid var(--ink-1); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.55), 0 0 0 1px rgb(var(--accent-rgb) / 0.45); cursor: grab; }
  .cm-slider:active::-webkit-slider-thumb { cursor: grabbing; }
  .cm-slider::-moz-range-thumb { width: 15px; height: 15px; border-radius: var(--r-circle); background: var(--text-1); border: 2px solid var(--ink-1); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.55), 0 0 0 1px rgb(var(--accent-rgb) / 0.45); cursor: grab; }
  .cm-slider::-moz-range-track { height: 4px; border-radius: var(--r-0); background: var(--ink-5); }
  .cm-slider:focus-visible::-webkit-slider-thumb { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.55), 0 0 0 4px rgb(var(--accent-rgb) / 0.35); }
  .cm-slide-num { flex: none; width: 62px; height: 28px; padding: 0 var(--sp-2); font-size: var(--fs-sm); color: var(--text-1); background: var(--ink-0); border: 1px solid var(--line); border-radius: var(--r-1); }
  .cm-slide-unit { flex: none; font-size: var(--fs-xs); color: var(--text-3); }

  /* 按钮组画在胶囊之上：哪天再溢出，被压住的也不许是「取消」和「生成」 */
  .cm-actions { position: relative; z-index: 6; display: flex; align-items: center; gap: var(--sp-2); margin-left: auto; flex: none; }
  .cm-btn { height: 34px; padding: 0 var(--sp-4); font-size: var(--fs-sm); color: var(--text-1); background: var(--ink-3); border: 1px solid var(--line); border-radius: var(--r-pill); cursor: pointer; }
/* 生成中只留一颗会动的按钮：取消退成一句安静的话，不再和参数胶囊抢位置。 */
.cm-btn-quiet { color: var(--text-2); background: transparent; border-color: transparent; padding: 0 var(--sp-3); }
.cm-btn-quiet:hover:not(:disabled) { color: var(--text-1); background: var(--raise-2); border-color: transparent; }
/* 静止时先把「取消」那一格占住（同字号同内边距，只是不画出来）：取消出现与消失都不改右边这组的宽度，
   左边胶囊不会在按下「生成」的瞬间重排一次——同一排忽长忽短正是错位的起点。 */
.cm-cancel-slot { display: inline-flex; align-items: center; visibility: hidden; user-select: none; }
  .cm-btn:hover:not(:disabled) { border-color: var(--line-strong); }
  .cm-btn:disabled { opacity: .5; cursor: default; }
  .cm-btn-accent { background: var(--accent); border-color: transparent; color: var(--accent-ink); font-weight: 600; }

  /*
    主按钮收成一颗圆形，中间是品牌字标（2026-11-04 苏醒照图：「这个按钮做成圆形，用品牌图标」）。
    字标不另画一份矢量：走 /logo.png 的透明通道当 mask，和启动页、标题栏同一份资产，
    颜色由这颗按钮自己给（currentColor），换配色不用动图。
    文字撤了，可访问名与悬浮提示必须补上（见模板那颗的 aria-label / title）。
    生成要等十几秒到几十秒，按下去之后必须有东西在动：扫光继续扫，字标换成转圈。
  */
  .cm-go { position: relative; overflow: hidden; display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; padding: 0; color: var(--accent-ink); background: linear-gradient(135deg, var(--accent-strong), var(--accent) 46%, var(--accent-2)); border: 0; border-radius: var(--r-circle); box-shadow: 0 6px 18px rgb(var(--accent-rgb) / 0.26), inset 0 1px 0 rgba(255, 255, 255, .18); cursor: pointer; transition: transform 140ms ease, box-shadow 140ms ease, filter 140ms ease; }
  .cm-go:hover:not(:disabled) { filter: brightness(1.07); transform: translateY(-1px); box-shadow: 0 10px 26px rgb(var(--accent-rgb) / 0.34), inset 0 1px 0 rgba(255, 255, 255, .22); }
  .cm-go:active:not(:disabled) { transform: translateY(0); filter: brightness(.97); }
  .cm-go:disabled { color: var(--text-2); background: var(--ink-3); box-shadow: none; cursor: default; transform: none; filter: none; }
  /* 生成中不能塌成一颗死灰的禁用键：还是同一颗 CTA，只是压暗 + 扫光 + 转圈，
     一眼看得懂「它在干活」，而不是「这个按钮坏了/不能点」。 */
  .cm-go.is-busy { color: var(--accent-ink); cursor: progress; background: linear-gradient(135deg, var(--accent), var(--accent) 46%, var(--accent-2)); box-shadow: 0 4px 14px rgb(var(--accent-rgb) / 0.16), inset 0 1px 0 rgba(255, 255, 255, .12); filter: none; transform: none; }
  /* 品牌字标：mask 只借 /logo.png 的透明通道，颜色是这颗按钮的字色。
     /logo.png 在 public/ 里（vite 不改绝对路径），SplashOverlay 的 mask 用的是同一支。 */
  .cm-go-mark { position: relative; flex: none; width: 21px; height: 21px; background: currentColor; -webkit-mask: url(/logo.png) center / contain no-repeat; mask: url(/logo.png) center / contain no-repeat; }
  .cm-go:disabled .cm-go-mark { color: var(--text-2); }
  .cm-go-shine { position: absolute; inset: 0; transform: translateX(-105%); background: linear-gradient(100deg, transparent 22%, rgba(255, 255, 255, .34) 50%, transparent 78%); pointer-events: none; }
  .cm-go.is-busy .cm-go-shine { animation: cm-sweep 1.45s linear infinite; }
  /* 转圈那一条：圆里同一时刻只许有一个东西，所以生成中把字标藏掉、这一颗绝对居中。
     display:none 那条被测试钉着（真机上它把居中的字标顶偏过），别改写法。 */
  .cm-go-dot { position: absolute; left: 50%; top: 50%; flex: none; width: 14px; height: 14px; margin: calc(var(--sp-2) * -1) 0 0 calc(var(--sp-2) * -1); border-radius: var(--r-circle); /* 长相全交给下面那条 .cm-go.is-busy .cm-go-dot（它只在生成中存在） */ }
  .cm-go:not(.is-busy) .cm-go-dot { display: none; }
  .cm-go.is-busy .cm-go-mark { visibility: hidden; }
  .cm-go.is-busy .cm-go-dot { background: transparent; box-shadow: none; border: 2px solid var(--shade-1); border-top-color: var(--accent-ink); animation: cm-spin .68s linear infinite; }
  @keyframes cm-sweep { to { transform: translateX(105%); } }
  @keyframes cm-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .cm-go.is-busy .cm-go-shine, .cm-go.is-busy .cm-go-dot { animation: none; }
    .cm-go { transition: none; }
  }
  .cm-error { margin: 0; font-size: var(--fs-xs); color: var(--danger-text); }
  .cm-status { margin: 0; font-size: var(--fs-xs); color: var(--success-text); }
/* 状态与报错单独占操作行下面一行：生成前后那颗按钮一动不动。 */
.cm-foot-note { margin: var(--sp-2) 0 0; }
  /* 卡底那排「本次产出」缩略图连同这几条样式一起撤了：刚出来的那一份现在直接摆在顶上那一格，
     视频与音频的角标跟着搬过去（.cm-hero-out-play）。 */

  @media (max-width: 900px) {
    /* 只换竖排那一档：两栏那条 .cm-body:not(.is-stacked) 特异性高一级，本来就不受这条影响。
     窄窗口也走不到两栏——面板最多 vw-84，够不着 1006 那道门槛，走的就是这一档。 */
  .cm-body { --cm-hero-h: min(34vh, 360px); }
    .cm-stage { width: min(100%, 480px); }
    .cm-pop { width: min(328px, 78vw); }
    .cm-pop-wf { width: min(268px, 78vw); }
  .cm-pop-kind { width: max-content; }
    /* 云端那一屏的宽度与锚点不在这里换：只认面板实测余量（--cm-pop-wf-room），
       两栏放不下就上下叠（is-one-col）。538px 那一档以前在这里写死 268px + 贴左，
       量的却是视口——窗口 1304、面板只有 657 的时候它以为很宽，反而把右列切了半截字。 */
  }

  /* 窗口一矮（笔记本、半屏）就给预览图砍一档：素材在 composer 里还有小图可认，顶部那张大图只是参照。
     不砍的话 1478x562 实测整弹窗 573 > 可视 504，钉住的坞直接压在输入区上面，得往下滚才看得见光标。
     放在 max-width 那条之后：又矮又窄时按矮处理。 */
  @media (max-height: 720px) {
    /* 同上：只换竖排那一档。154px 是等待台中间那张卡量出来的最低可用高度。
     两栏那一档不受这条影响：它的值自己带 240px 的地板。 */
  .cm-body { --cm-hero-h: max(154px, 19vh); }
    .cm-stage-card { gap: var(--sp-2); padding: var(--sp-4) var(--sp-5); }
    .cm-stage-bar { width: 168px; }
    .cm-hero-wave { height: clamp(64px, 12vh, 96px); }
    .cm-hero-empty { min-height: 96px; }
  }

  /* ── @ 引用素材菜单：抄图库那套胶囊菜单的版式，只是贴在光标下面。 */
  .cm-prompt-wrap { position: relative; }
  .cm-mention {
    position: absolute; z-index: 6; width: 236px; max-height: 214px; overflow: auto;
    display: flex; flex-direction: column; gap: var(--sp-05); padding: var(--sp-2);
    border: 1px solid var(--line); border-radius: var(--r-3); background: var(--ink-2);
    box-shadow: 0 18px 46px rgba(0, 0, 0, 0.55);
  }
  .cm-mention-title { margin: var(--sp-05) var(--sp-2) var(--sp-2); font-size: var(--fs-xs); color: var(--text-3); }
  .cm-mention-item { display: flex; align-items: center; gap: var(--sp-2); width: 100%; padding: var(--sp-2) var(--sp-2); font-size: var(--fs-sm); color: var(--text-1); text-align: left; background: transparent; border: 0; border-radius: var(--r-1); cursor: pointer; }
  .cm-mention-item:hover, .cm-mention-item.is-on { background: var(--raise-2); color: var(--text-1); }
  .cm-mention-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; overflow: hidden; border-radius: var(--r-1); color: var(--text-2); background: var(--raise-2); }
  .cm-mention-thumb { width: 100%; height: 100%; object-fit: cover; background: var(--ink-0); }
  .cm-mention-label { flex: none; font-weight: 600; color: var(--text-1); }
  .cm-mention-add .cm-mention-icon { color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.12); }
  .cm-mention-file { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-xs); color: var(--text-3); }
  .cm-mention-add .cm-mention-label { font-weight: 500; color: var(--accent-text); }

  /* ── 遮罩：大图上的入口与红色范围、参考格角标 ───────────────────────────
     红色只在叠层里用一次（那张 PNG 就是 MaskEditor 画完交回来的），这几处只是「带着范围」的记号。 */
  .cm-mask-hero { position: relative; max-width: 100%; min-width: 0; }
  /* 叠层盖的正是底下那张图：cm-hero 的圆角是 16px，这里要跟齐，不然四个角露出一圈红 */
  .cm-mask-tint {
    position: absolute; inset: 0; width: 100%; height: 100%;
    pointer-events: none; border-radius: var(--r-3);
  }
  .cm-mask-corner {
    position: absolute; z-index: 1; display: inline-flex; align-items: center; gap: var(--sp-1);
    min-height: var(--ctl-sm); padding: 0 var(--sp-3); border: 0; border-radius: var(--r-pill);
    font-size: var(--fs-xs); color: #f4f4f5; background: rgb(14 14 16 / 78%);
    cursor: pointer; transition: background-color 140ms ease;
  }
  .cm-mask-corner:hover { background: rgb(14 14 16 / 94%); }
  .cm-mask-corner:disabled { color: #9d9da4; background: rgb(14 14 16 / 62%); cursor: not-allowed; }
  .cm-mask-corner.is-enter { left: 8px; top: 8px; }
  .cm-mask-corner.is-top-right { right: 8px; top: 8px; }
  .cm-mask-corner.is-bottom-right { right: 8px; bottom: 8px; }
  .cm-mask-flag {
    position: absolute; left: 3px; bottom: 3px; z-index: 2; padding: var(--sp-05) var(--sp-2);
    border-radius: var(--r-1); font-size: var(--fs-2xs); line-height: var(--lh-label);
    /* 红底配墨底字（token 里 --accent-ink 就是为这个定的）：白字压品牌红只有 3.2:1 */
    color: var(--accent-ink); background: var(--accent); pointer-events: none;
  }
</style>
