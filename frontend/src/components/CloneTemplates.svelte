<script lang="ts">
  /**
   * 设置 → 再次创作：工作流模板的导入与确认。
   *
   * 为什么导入要人确认一遍槽位：自动检测只能猜「哪个输入框是提示词、哪个节点收参考图、
   * 哪两个控件值得放进弹窗」。猜错的代价是生成出来的图不对，而用户在弹窗里根本看不出
   * 是哪个节点没被写。所以这里先把检测结果摊开给人勾选，确认后才落库。
   *
   * 工作流随时可换：再导一份新的，旧模板留着，切哪一条在列表里点「设为当前」。
   */
  import { onMount, tick } from "svelte";
  import { basenameOnly } from "../lib/media-format";
  import { isTauri, selectWorkflowJsonPath } from "../lib/tauri";
  import SettingsRow from "./SettingsRow.svelte";
  import Icon from "./Icon.svelte";
  import {
    cloneApi, cloneError, promptSlots, imageSlots, controlSlots, referenceCells, slotKey, templateDisplayName, chipLabels,
    familyCells, isAudioTemplate, isVideoTemplate, referenceFamilies, REF_KIND_NAMES,
    templateMediaKind, WF_KIND_WORDS, WF_OUTPUT_WORDS,
    type CloneHiddenBuiltin, type CloneInspect, type CloneSlot, type CloneTemplate,
  } from "../lib/clone";

  let templates = $state<CloneTemplate[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  let busy = $state(false);
  let error = $state("");
  let notice = $state("");
  // 删掉的内置工作流。以前删了就是永别，这一栏是后悔药；老后端没这个接口时留空。
  let hidden = $state<CloneHiddenBuiltin[]>([]);

  // 手动清一次显存。批尾那次自动清只在「这一批真跑过 ComfyUI」时才打（见 lib/upscale.ts），
  // 在图库外面跑完一批、或者只是想把显存让给别的应用，以前没有入口，只能重启 ComfyUI。
  let freeingVram = $state(false);
  let vramNotice = $state("");

  // 导入口只有「选文件」这一条：桌面版走原生文件框（只回路径，读文件是后端的活），
  // 浏览器 dev 没有原生框，退化成一颗 display:none 的文件框——真机上它不进版面。
  let pickedFile = $state("");
  let fileEl = $state<HTMLInputElement | null>(null);

  // 导入预览：pending 保存原始工作流，确认后才带着勾选过的 slots 落库。
  let pending = $state<{ inspect: CloneInspect; workflow?: unknown; path?: string } | null>(null);
  let pendingName = $state("");
  let picked = $state<Record<string, boolean>>({});
  // 槽位一多（H3 那条 17 个）就得分组收起、按名字找，否则确认一次要滚半屏。
  // 这两样只决定「看不看得见」，一律不动 picked：过滤框里剩几条、哪一组收起来，
  // 都不该让本来勾上的槽位悄悄掉出提交——那是最难查的一种丢法。
  let filter = $state("");
  let collapsed = $state<Record<string, boolean>>({});
  // 确认面板排在卡片下半屏，长列表里点完「选择工作流 JSON」不滚过去就像没反应。
  let confirmEl = $state<HTMLDivElement | null>(null);

  async function reload(quiet = false) {
    if (!quiet) loading = true;
    try {
      const res = await cloneApi.templates();
      // 后端答话形状不对也不该白屏：当成「没有模板」，右下角给提示。
      templates = Array.isArray(res?.items) ? res.items : [];
      failed = false;
      // 隐藏列表读不到不能牵连模板本身（老后端根本没这个接口），单独吞掉。
      hidden = await cloneApi.hiddenTemplates().catch(() => []);
    } catch (e) {
      failed = true;
      if (!quiet) error = cloneError(e);
    } finally {
      loading = false;
    }
  }
  onMount(() => void reload());

  /**
   * 槽位确认的分组。参考位按族分开列（图片 / 音频 / 视频）：H3 那种工作流一次冒出
   * 十几条参考槽，混在「参考图」一栏里，谁看得出哪三条其实是音频加载器。
   */
  const groups = $derived.by(() => {
    if (!pending) return [];
    const all = [...pending.inspect.slots, ...pending.inspect.candidates];
    const groupOf = (slot: CloneSlot) => (slot.kind === "prompt" ? "提示词"
      : slot.kind === "image" ? "参考图片"
      : slot.kind === "audio" ? "参考音频"
      : slot.kind === "video" ? "参考视频" : "弹窗控件");
    return ["提示词", "参考图片", "参考音频", "参考视频", "弹窗控件"].map((label) => ({
      label,
      items: all.filter((slot) => groupOf(slot) === label),
    })).filter((group) => group.items.length);
  });

  /**
   * 槽位清单的计数 / 过滤 / 折叠。三者都只做显示，不回写勾选。
   *
   * 过滤框只在槽位多到一屏放不下时出现：五六个槽位的工作流摆着那个框，
   * 只是多一个没人打的输入框，还抢走「确认槽位」那一行的注意力。
   */
  const slotTotal = $derived(groups.reduce((n, group) => n + group.items.length, 0));
  const pickedCount = $derived(groups.reduce((n, group) => n + groupPicked(group), 0));
  const showFilter = $derived(slotTotal > 12);
  const needle = $derived(filter.trim().toLowerCase());
  const shownGroups = $derived.by(() => groups
    .map((group) => ({ ...group, shown: group.items.filter(slotMatches) }))
    .filter((group) => group.shown.length));

  /** 名字、节点号、输入名、族别都参与匹配：记不住「87 号那台」的人打 87 也能找到。 */
  function slotMatches(slot: CloneSlot): boolean {
    if (!needle) return true;
    return `${slot.label} ${slot.node} ${slot.input} ${slot.kind}`.toLowerCase().includes(needle);
  }

  function groupPicked(group: { items: CloneSlot[] }): number {
    return group.items.filter((slot) => picked[slotKey(slot)]).length;
  }

  function allPicked(group: { items: CloneSlot[] }): boolean {
    return group.items.every((slot) => picked[slotKey(slot)]);
  }

  /** 一键整组勾上或去勾，只碰这一组：参考图九格里想全去掉不该连累别的族。 */
  function setGroupAll(group: { items: CloneSlot[] }, on: boolean): void {
    const next = { ...picked };
    for (const slot of group.items) next[slotKey(slot)] = on;
    picked = next;
  }

  /**
   * chip 的显示名，按「整组」算而不是按「过滤后剩下的」算：过滤一下就换号，
   * 同一条槽位在上一次确认里叫 X·3、这次叫 X·2，反而更说不清。
   */
  const slotNames = $derived.by(() => {
    const map: Record<string, string> = {};
    for (const group of groups) {
      chipLabels(group.items).forEach((name, i) => { map[slotKey(group.items[i])] = name; });
    }
    return map;
  });

  /** 导入完成后报的各族格数；只有图片一族时不罗嗦。 */
  function refSummary(tpl: CloneTemplate): string {
    const cells = referenceCells(tpl);
    const fams = referenceFamilies(tpl);
    if (!fams.length) return "没认出参考位";
    if (fams.length === 1 && fams[0] === "image" && !isVideoTemplate(tpl) && !isAudioTemplate(tpl)) return `${cells.length} 个参考位`;
    return fams.map((kind) => `${REF_KIND_NAMES[kind]} ${familyCells(cells, kind).length} 格`).join(" / ");
  }

  /**
   * 那颗「选择工作流 JSON」。桌面版开原生框，浏览器 dev 点隐藏的文件框。
   *
   * 原生框取消返回 null，那是用户改了主意，不许报错也不许动已经确认到一半的那份。
   */
  async function pickWorkflowJson() {
    if (busy) return;
    error = "";
    if (!isTauri()) {
      fileEl?.click();
      return;
    }
    let path: string | null = null;
    try {
      path = await selectWorkflowJsonPath();
    } catch (e) {
      error = cloneError(e);
      return;
    }
    if (!path) return;
    pickedFile = path;
    void inspect({ path });
  }

  /** 浏览器版那条文件框：网页里拿不到磁盘路径，只能读成正文直接交后端。 */
  async function onWorkflowFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file || busy) return;
    error = "";
    let workflow: unknown;
    try {
      workflow = JSON.parse(await file.text());
    } catch {
      error = "这份文件读不成 JSON，检查一下是不是 ComfyUI「Workflow → Export (API)」导出的那一份。";
      return;
    }
    pickedFile = file.name;
    void inspect({ workflow });
  }
  async function reloadAfter<T>(fn: () => Promise<T>): Promise<void> {
    await fn();
    await reload(true);
  }

  async function inspect(payload: { workflow?: unknown; path?: string }) {
    error = "";
    busy = true;
    try {
      const result = await cloneApi.inspect(payload);
      pending = { inspect: result, ...payload };
      pendingName = templateDisplayName(result.suggested_name) || "未命名工作流";
      // 检测出来的槽位默认全留；candidates（步数、采样器之类）默认不加，避免弹窗一上来全是旋钮。
      picked = {};
      for (const slot of result.slots) picked[slotKey(slot)] = true;
      for (const slot of result.candidates) picked[slotKey(slot)] = false;
      // 上一份的过滤词和折叠状态不能带进这一份：换了工作流还留着旧关键词，
      // 看上去就像「新工作流少了几个槽位」。
      filter = "";
      collapsed = {};
      notice = "";
      await tick();
      confirmEl?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    } catch (e) {
      error = cloneError(e);
      pending = null;
    } finally {
      busy = false;
    }
  }

  /** 原生框那条只回路径，读文件与认格式全在后端，坏格式回来的那句中文原样贴给用户。 */
  async function savePending() {
    if (!pending) return;
    const chosen = [...pending.inspect.slots, ...pending.inspect.candidates]
      .filter((slot) => picked[slotKey(slot)])
      .map((slot) => ({ kind: slot.kind, node: slot.node, input: slot.input, label: slot.label,
                        ...(slot.options ? { options: slot.options } : {}),
                        ...(slot.value !== undefined && slot.value !== null ? { value: slot.value } : {}),
                        ...(slot.min !== undefined && slot.min !== null ? { min: slot.min } : {}),
                        ...(slot.max !== undefined && slot.max !== null ? { max: slot.max } : {}),
                        ...(slot.step !== undefined && slot.step !== null ? { step: slot.step } : {}),
                        // 时长那档的单位与档位是检测出来的：丢了就退成「0.5 秒」这种没人跑得动的预设
                        ...(slot.unit ? { unit: slot.unit } : {}),
                        ...(slot.presets?.length ? { presets: slot.presets } : {}),
                        // 多图参考的扩位信息必须原样带回去：在这儿丢一次，弹窗就只剩一个参考位
                        ...(slot.grow ? { grow: slot.grow } : {}),
                        // 遮罩那四条约定同样是检测出来的，丢一次就少一样：丢了 mask 那颗「画遮罩」
                        // 就不出现；丢了 allow_empty / empty_hint，「提示词留空＝移除」那个模式退回
                        // 成「必须填提示词」；丢了 sync_to，一台采样器的步数不再带动另一台
                        ...(slot.mask ? { mask: slot.mask } : {}),
                        ...(slot.allow_empty ? { allow_empty: true } : {}),
                        ...(slot.empty_hint ? { empty_hint: slot.empty_hint } : {}),
                        ...(slot.sync_to?.length ? { sync_to: slot.sync_to } : {}) }));
    if (!chosen.some((s) => s.kind === "prompt")) {
      error = "至少留一个提示词槽，否则弹窗里没有可改的文案，再次创作就只是重复出一样的图。";
      return;
    }
    busy = true;
    error = "";
    try {
      const saved = await cloneApi.create({
        name: pendingName.trim() || "未命名工作流",
        workflow: pending.workflow,
        path: pending.path,
        slots: chosen,
        // 出片还是出图跟着检测结果走：判错了在这儿改判，别让用户自己猜哪条会出片子
        media_kind: pending.inspect.media_kind ?? "image",
      });
      pending = null;
      pickedFile = "";
      notice = `已导入「${templateDisplayName(saved.name)}」：${refSummary(saved)}。` 
        + `${WF_KIND_WORDS[templateMediaKind(saved)]}卡右下角的图标就是它。`;
      await reload(true);
    } catch (e) {
      error = cloneError(e);
    } finally {
      busy = false;
    }
  }

  /** 恢复一条内置工作流。产出族别的中文名自己判：隐藏项没有模板那些字段。 */
  function hiddenKindWord(kind: string): string {
    return kind === "video" || kind === "audio" || kind === "image"
      ? WF_KIND_WORDS[kind as "image" | "video" | "audio"] : kind;
  }

  async function run(fn: () => Promise<void>, okMessage = "") {
    busy = true;
    error = "";
    try {
      await fn();
      if (okMessage) notice = okMessage;
    } catch (e) {
      error = cloneError(e);
    } finally {
      busy = false;
    }
  }

  let renaming = $state<number | null>(null);
  let renameValue = $state("");
  let confirmDelete = $state<number | null>(null);

  /** 导出走 Blob：图库不新增上传接口，也不该替用户决定文件存哪儿。 */
  /**
   * 让 ComfyUI 交还显存。这一枪是 best-effort，三种结果都要说人话：清成了、
   * 后端说不行（集成关了 / ComfyUI 没起 / 那个版本不认 /free）、请求根本没走通。
   * 三条都只写那行灰字，不走 run() 那套报红——清不成不是谁的错，更不值得一块红。
   */
  async function releaseVram(): Promise<void> {
    if (freeingVram) return;
    freeingVram = true;
    vramNotice = "";
    try {
      const res = await cloneApi.freeVram();
      vramNotice = res?.released
        ? "已让 ComfyUI 交还模型与显存。下一条要重新加载模型，头几步会慢一些。"
        : "没清成：ComfyUI 的集成没开，或者它现在没在跑。";
    } catch {
      vramNotice = "没清成：问 ComfyUI 要显存这一步没走通。";
    } finally {
      freeingVram = false;
    }
  }

  async function exportTemplate(tpl: CloneTemplate) {
    await run(async () => {
      const raw = await cloneApi.workflow(tpl.id);
      const blob = new Blob([JSON.stringify(raw, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${templateDisplayName(tpl.name)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  function counts(tpl: CloneTemplate): string {
    const cells = referenceCells(tpl);
    const fams = referenceFamilies(tpl);
    // 三族参考位分开报，混成「15 个参考位」没人知道那是 9 图 + 3 音频 + 3 视频；
    // 只有图片一族时保持原来那句，顺带说清工作流原生能吃几张。
    let refs: string;
    if (fams.length > 1 || isVideoTemplate(tpl) || isAudioTemplate(tpl)) {
      refs = fams.map((kind) => `${REF_KIND_NAMES[kind]} ${familyCells(cells, kind).length}`).join(" / ") || "没有参考位";
    } else {
      const slots = imageSlots(tpl).length || tpl.reference_count || cells.length;
      refs = cells.length > slots ? `${slots} 个参考位（最多吃 ${cells.length} 张）` : `${slots} 个参考位`;
    }
    return [
      `${tpl.node_count} 个节点`,
      `${promptSlots(tpl).length || tpl.prompt_count} 个提示词位`,
      refs,
      `${controlSlots(tpl).length || tpl.control_count} 个弹窗控件`,
    ].join(" · ");
  }
</script>

<div class="settings-card">
  <SettingsRow title="工作流" description="图片卡、视频卡与音频卡右下角的图标都是这个入口：每一族各自记住「当前」那一条——图片卡用出图的，视频卡用出片的，音频卡用出声音的。导一次 ComfyUI 的 API 格式工作流，之后随时替换。" top>
    {#snippet control()}
      <button class="setting-button" disabled={busy} onclick={() => void reload()}>重新读取</button>
    {/snippet}
    {#if loading}
      <div class="clone-load" role="status"><p>正在读取工作流…</p></div>
    {:else if failed}
      <div class="clone-load" role="status"><p>暂时读不到模板，可以重试。</p><button class="setting-button" onclick={() => void reload()}>重新加载</button></div>
    {:else if !templates.length}
      <p class="settings-hint">还没有模板。下面导出一份 ComfyUI 的 API 格式工作流（菜单 Workflow → Export (API)）。</p>
    {:else}
      <ul class="clone-tpl-list">
        {#each templates as tpl (tpl.id)}
          <li class="clone-tpl" class:is-active={tpl.is_active}>
            <div class="clone-tpl-main">
              {#if renaming === tpl.id}
                <input class="setting-control" aria-label="模板名称" bind:value={renameValue}
                  onkeydown={(e) => { if (e.key === "Enter") { void run(async () => { await cloneApi.update(tpl.id, { name: renameValue.trim() }); renaming = null; await reload(true); }); } if (e.key === "Escape") renaming = null; }} />
                <button class="setting-button" disabled={busy || !renameValue.trim()} onclick={() => void run(async () => { await cloneApi.update(tpl.id, { name: renameValue.trim() }); renaming = null; await reload(true); })}>存名</button>
              {:else}
                <span class="clone-tpl-name" title={tpl.name}>{templateDisplayName(tpl.name)}</span>
                <!-- 出片还是出图直接写在行首：它决定这条工作流给哪一类卡片当默认，
                     混在提示词位/参考位那串数字里根本看不见。 -->
                <span class="clone-tpl-kind" class:is-video={templateMediaKind(tpl) === "video"}
                  class:is-audio={templateMediaKind(tpl) === "audio"}>{WF_KIND_WORDS[templateMediaKind(tpl)]}</span>
                {#if tpl.is_active}<span class="clone-tpl-tag">当前</span>{/if}
                {#if tpl.is_builtin}<span class="clone-tpl-tag clone-tpl-tag-builtin"
                  title="安装包自带的官方工作流。删掉后不再自动装回来，设置页下方可以恢复；自己改过之后，版本更新也不会覆盖你这份。">内置</span>{/if}
                <span class="settings-hint">{counts(tpl)}</span>
              {/if}
            </div>
            <div class="clone-tpl-actions">
              {#if !tpl.is_active}
                <button class="setting-button" disabled={busy} onclick={() => void run(() => reloadAfter(() => cloneApi.update(tpl.id, { is_active: true })), `已把「${templateDisplayName(tpl.name)}」设为当前模板`)}>设为当前</button>
              {/if}
              <!-- 内置那几条不给重检：随包那份的槽位约定（哪一格吃遮罩、提示词留空算哪个模式、
                   哪几颗旋钮是一组）是写好并测过的，重扫一遍会把它们冲掉，后端对这条直接回 409。
                   按钮留着说清为什么点不动，比让人以为程序坏了强。 -->
              <button class="setting-button" disabled={busy || tpl.is_builtin}
                title={tpl.is_builtin
                  ? "内置工作流的槽位是随包定好的（包括哪一格能吃遮罩、提示词留空算哪个模式），重新检测会把它们冲掉，所以点不动。要改就「导出 JSON」，改完再导入一条自己的。"
                  : "按这份工作流重新检测一遍提示词位、参考位和参数（手动改过的绑定会被冲掉）。导入时 ComfyUI 没开，比例/分辨率没认出来的话就点这个。"}
                onclick={() => void run(async () => {
                  const saved = await cloneApi.redetect(tpl.id);
                  await reload(true);
                  notice = `已重新检测「${templateDisplayName(saved.name)}」：${controlSlots(saved).length} 个弹窗控件、${referenceCells(saved).length} 个参考位。`;
                })}>重新检测槽位</button>
              <!-- 自动判定看的是产出节点（SaveVideo / VHS_VideoCombine 之类），绝大多数时候是对的；
                   万一用户的工作流末端是个自定义节点，就在这儿改判，不用重导。 -->
              <select class="setting-button clone-tpl-kind-set" aria-label={`「${templateDisplayName(tpl.name)}」的产出类型`}
                title="出图的挂到图片卡，出片的挂到视频卡，出声音的挂到音频卡。自动判定错了就在这儿改。"
                value={templateMediaKind(tpl)} disabled={busy}
                onchange={(e) => void run(async () => {
                  const picked = (e.target as HTMLSelectElement).value;
                  await cloneApi.update(tpl.id, {
                    media_kind: picked === "video" || picked === "audio" ? picked : "image",
                  });
                  await reload(true);
                }, "已改判产出类型：三类卡片各认自己那一族的「当前」工作流。")}>
                <option value="image">{WF_OUTPUT_WORDS.image}</option>
                <option value="video">{WF_OUTPUT_WORDS.video}</option>
                <option value="audio">{WF_OUTPUT_WORDS.audio}</option>
              </select>
              <button class="setting-button" disabled={busy} onclick={() => { renaming = tpl.id; renameValue = templateDisplayName(tpl.name); }}>改名</button>
              <button class="setting-button" disabled={busy} onclick={() => void exportTemplate(tpl)}>导出 JSON</button>
              {#if confirmDelete === tpl.id}
                <button class="setting-button bg-danger text-bg" disabled={busy} onclick={() => void run(async () => { await cloneApi.remove(tpl.id); confirmDelete = null; await reload(true); }, tpl.is_builtin ? "内置模板已删除，启动不会再自动装回来；下面「已隐藏的内置工作流」里可以恢复。已生成的素材不受影响。" : "模板已删除。已生成的图不受影响。")}>确认删除</button>
                <button class="setting-button" onclick={() => (confirmDelete = null)}>取消</button>
              {:else}
                <button class="setting-button setting-button-ghost" disabled={busy} onclick={() => (confirmDelete = tpl.id)}>删除</button>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {/if}
    {#if hidden.length}
      <!-- 删内置工作流以前是单向门：拉黑名单看不见也没有反悔，删错只能进库改。
           v0.2.31 那次「音频少一种模式」就是这个洞，所以这栏既是列表也是解药。 -->
      <p class="settings-hint clone-hidden-title">已隐藏的内置工作流 {hidden.length} 条：删掉之后启动不会再自动装回来，要用的话在这里恢复。</p>
      <ul class="clone-tpl-list">
        {#each hidden as one (one.key)}
          <li class="clone-tpl clone-tpl-hidden">
            <div class="clone-tpl-main">
              <span class="clone-tpl-name" title={one.name}>{templateDisplayName(one.name)}</span>
              <span class="clone-tpl-kind" class:is-video={one.media_kind === "video"}
                class:is-audio={one.media_kind === "audio"}>{hiddenKindWord(one.media_kind)}</span>
            </div>
            <div class="clone-tpl-actions">
              <button class="setting-button" disabled={busy}
                onclick={() => void run(async () => {
                  await cloneApi.restoreHidden(one.key);
                  await reload(true);
                }, `已恢复「${templateDisplayName(one.name)}」，弹窗里重新能选它了。`)}>恢复</button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </SettingsRow>
</div>

<div class="settings-card">
  <SettingsRow title="导入工作流" description="只接受 API 格式（顶层是节点号 → 节点内容）。ComfyUI 里用「Workflow → Export (API)」导出。要换一条工作流就是再导一次，导完在上面的列表点「设为当前」。" top>
    {#snippet control()}
      <button class="setting-button bg-accent text-bg" disabled={busy} onclick={() => void pickWorkflowJson()}>
        {pickedFile ? "换一份工作流 JSON" : "选择工作流 JSON"}
      </button>
    {/snippet}
    {#if pickedFile}
      <p class="clone-picked">已选：<b title={pickedFile}>{basenameOnly(pickedFile)}</b>
        <span class="clone-picked-note">读完先在下面确认槽位，确认后才落库。</span></p>
    {:else}
      <p class="settings-hint">点「选择工作流 JSON」挑一份 ComfyUI 导出的 .json，读完先给你确认哪些槽位进弹窗。</p>
    {/if}
  </SettingsRow>
  <!-- 浏览器 dev 没有原生文件框（isTauri() 为 false）时那颗「选择工作流 JSON」就点它。
       display:none 不进版面，真机上永远走原生框，所以桌面上没有第三条导入路。
       它挂在卡片自己身上而不是 SettingsRow 的正文里：那颗 change 事件是 Svelte 委托到
       组件根元素上的，塞进子组件的 snippet 里就脱了委托链（测试里点了没反应就是这个坑）。 -->
  <input bind:this={fileEl} class="clone-file" type="file" accept=".json" aria-label="工作流 JSON 文件"
    onchange={(e) => void onWorkflowFile(e)} />

  {#if pending}
    <div class="clone-confirm" bind:this={confirmEl}>
      <div class="clone-confirm-head">
        <div>
          <span class="clone-confirm-title">确认槽位</span>
          <span class="settings-hint">勾上的才会出现在弹窗里。参考位数量由加载器节点决定：LoadImage＝图片位、LoadAudio＝音频位、VHS_LoadVideo＝视频位，工作流里没接那一台就没有那一族。</span>
        </div>
        <input class="setting-control" type="text" aria-label="模板名称" bind:value={pendingName} />
        <button class="setting-button bg-accent text-bg" disabled={busy} onclick={() => void savePending()}>保存模板</button>
        <!-- 取消导入连「已选」一起清掉：留着那行会谎报还有一份读到一半的工作流，
             而确认面板已经不在了。 -->
        <button class="setting-button setting-button-ghost"
          onclick={() => { pending = null; pickedFile = ""; }}>取消导入</button>
      </div>
      {#if pending.inspect.warnings.length}
        <ul class="clone-warnings" role="status">
          {#each pending.inspect.warnings as warning, i (i)}
            <li>{warning}</li>
          {/each}
        </ul>
      {/if}
      <div class="clone-confirm-meta">
        <span class="clone-count">勾选 {pickedCount} / {slotTotal}</span>
        {#if showFilter}
          <input class="setting-control clone-filter" type="search" placeholder="按名称或节点号过滤"
            aria-label="过滤槽位" bind:value={filter} />
        {/if}
      </div>
      <!-- 槽位区自己封顶滚，「确认槽位」那一行留在滚动盒外面。这里没用 sticky：
           设置页真正滚的是 .settings-content，而 .settings-card 是 overflow:hidden，
           sticky 在这种祖先里静默失效，头部一滚就没。 -->
      <div class="clone-slot-scroll">
        {#each shownGroups as group (group.label)}
          <section class="clone-group">
            <div class="clone-group-head">
              <button class="clone-group-toggle" type="button" aria-expanded={!collapsed[group.label]}
                title={collapsed[group.label] ? "展开这一组" : "收起这一组"}
                onclick={() => (collapsed = { ...collapsed, [group.label]: !collapsed[group.label] })}>
                <Icon name={collapsed[group.label] ? "chevron-right" : "chevron-down"} size={12} />
                <span class="clone-group-label">{group.label}</span>
                <span class="clone-group-count">{groupPicked(group)} / {group.items.length}</span>
              </button>
              <button class="setting-button setting-button-ghost clone-group-all" type="button"
                title={allPicked(group) ? `取消这一组的 ${group.items.length} 个槽位` : `勾上这一组的 ${group.items.length} 个槽位`}
                onclick={() => setGroupAll(group, !allPicked(group))}>{allPicked(group) ? "全不选" : "全选"}</button>
            </div>
            {#if !collapsed[group.label]}
              <div class="clone-slot-grid">
                {#each group.shown as slot (slotKey(slot))}
                  <label class="clone-slot" class:is-on={picked[slotKey(slot)] ?? false}>
                    <input type="checkbox" checked={picked[slotKey(slot)] ?? false}
                      onchange={(e) => (picked = { ...picked, [slotKey(slot)]: (e.target as HTMLInputElement).checked })} />
                    <span class="clone-slot-body">
                      <!-- 显示名洗过（剥 emoji、同组撞名编号）；title 留原文，认节点时要用 -->
                      <span class="clone-slot-name" title={slot.label || slotKey(slot)}>
                        {slotNames[slotKey(slot)] || slotKey(slot)}
                      </span>
                      <code>{slotKey(slot)}</code>
                    </span>
                  </label>
                {/each}
              </div>
            {/if}
          </section>
        {/each}
        {#if !shownGroups.length}
          <p class="settings-hint">没有名字或节点号对上「{filter}」的槽位。勾着的槽位不受过滤影响，清空过滤框就都回来了。</p>
        {/if}
      </div>
      <p class="settings-hint">内置提示词：{pending.inspect.default_prompt ? pending.inspect.default_prompt.slice(0, 80) : "（没有）"}</p>
    </div>
  {/if}

  <div class="settings-card">
    <SettingsRow title="释放显存" description="ComfyUI 跑完默认不清：模型连同中间结果一直占着显存（实测空转也占十几个 G），整机被挤到共享显存里就是「越用越卡」。点一下让它把模型和显存交还给系统。代价是下一条要重新加载模型——实测首步 3.4 秒变 6 秒、整条多几秒，连着跑的时候别点。" top>
      {#snippet control()}
        <button class="setting-button" disabled={freeingVram} onclick={() => void releaseVram()}>
          {freeingVram ? "释放中…" : "释放显存"}
        </button>
      {/snippet}
      {#if vramNotice}<p class="settings-hint" role="status">{vramNotice}</p>{/if}
    </SettingsRow>
  </div>

  {#if error}<p class="settings-hint text-danger" role="alert">{error}</p>{/if}
  {#if notice}<p class="settings-hint" role="status">{notice}</p>{/if}
</div>

<style>
  .clone-load { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; color: #a1a1aa; font-size: var(--fs-sm); }
  .clone-tpl-list { display: flex; flex-direction: column; gap: var(--sp-2); margin: 0; padding: 0; list-style: none; }
  .clone-tpl { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border: 1px solid #2c2c31; border-radius: var(--r-1); background: #1d1d21; }
  .clone-tpl.is-active { border-color: rgb(242 78 78 / 60%); }
  .clone-tpl-main { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--sp-2); min-width: 0; }
  .clone-tpl-name { font-weight: 600; color: #ececed; }
  .clone-hidden-title { margin: var(--sp-4) 0 var(--sp-2); }
  .clone-tpl-hidden { background: #17171a; }
  .clone-tpl-hidden .clone-tpl-name { font-weight: 500; color: #a1a1aa; }
  .clone-tpl-tag { padding: 1px var(--sp-2); border-radius: var(--r-pill); background: rgb(242 78 78 / 18%); color: #ff8f8f; font-size: var(--fs-2xs); }
  .clone-tpl-tag-builtin { background: rgb(59 130 246 / 16%); color: #93c5fd; }
  .clone-tpl-kind { padding: 1px var(--sp-2); border-radius: var(--r-pill); background: rgb(59 130 246 / 16%); color: #93c5fd; font-size: var(--fs-2xs); }
  .clone-tpl-kind.is-video { background: rgb(245 158 11 / 16%); color: #fbbf24; }
  .clone-tpl-kind.is-audio { background: rgb(139 92 246 / 16%); color: #c4b5fd; }
  .clone-tpl-kind-set { padding: var(--sp-05) var(--sp-2); font-size: var(--fs-xs); }
  .clone-tpl-actions { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
  .clone-picked { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--sp-1); margin: 0; font-size: var(--fs-sm); color: var(--text-1); }
  .clone-picked b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40ch; }
  .clone-picked-note { font-size: var(--fs-xs); color: var(--text-3); }
  .clone-file { display: none; }
  .clone-confirm-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .clone-count { color: var(--text-2); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
  .clone-filter { flex: 1 1 200px; min-width: 180px; }
  /* 槽位区自己封顶滚，滚到头把滚动交回整页：这里不许写锁滚动的属性，
     指针停在这块里滚到底、整页却再也滚不动，是设置页最难退的一种卡。 */
  .clone-slot-scroll { display: flex; flex-direction: column; gap: var(--sp-4); max-height: 420px; overflow-y: auto; }
  .clone-group { display: flex; flex-direction: column; gap: var(--sp-2); }
  .clone-group-head { display: flex; align-items: center; gap: var(--sp-2); }
  /* 组头是一行标签加一颗 caret，不是卡片按钮：交互底色交给 .fill-interactions，这里只定形状。 */
  .clone-group-toggle { display: flex; align-items: center; gap: var(--sp-1); min-height: var(--ctl-sm); padding: 0 var(--sp-1); border: 0; border-radius: var(--r-1); background: transparent; color: var(--text-2); }
  .clone-group-label { font-size: var(--fs-xs); font-weight: 600; letter-spacing: var(--track-label); }
  /* 计数挂 tabular-nums：展开收起时数字跳位比数字本身更碍眼。窄体不给这里用。 */
  .clone-group-count { color: var(--text-2); font-size: var(--fs-2xs); font-variant-numeric: tabular-nums; }
  /* 一格一条 chip，宽度自己排：H3 那 9 格参考图竖成一列时，确认一次要滚三屏。
     chip 的内距与圆角是 .fill-interactions 给的（特异度更高），这里不重复写。 */
  .clone-slot-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: var(--sp-2); }
  /* min-height 是命中区地板（WCAG 2.5.8 要 24px）：两行 chip 实际高约 52px，
     写出来是防止以后为省地方把它压小。内距和圆角仍旧由 .fill-interactions 给。 */
  .clone-slot { align-items: center; min-width: 0; min-height: var(--ctl-sm); color: var(--text-1); font-size: var(--fs-sm); border: 1px solid transparent; }
  .clone-slot-body { display: flex; flex-direction: column; gap: var(--sp-05); min-width: 0; }
  .clone-slot-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 节点号是「哪个节点」的凭据，等宽栈才看得清 582 与 543 的差别；副行用 text-2：
     hover 时全局把这格底色刷成 --ink-3，text-3 压在上面只有 4.3:1。 */
  .clone-slot code { color: var(--text-2); font-size: var(--fs-2xs); font-family: var(--font-mono); }
  .clone-slot.is-on { border-color: var(--accent); }
  /* 槽位确认这块不用 SettingsRow：它的 control snippet 和正文里的 {#each} 撞在一起会渲染崩，
     而且这一屏本来就是一张密集的清单表，左右分栏反而放不下。
     横内距得自己带：.settings-card 只管边框和圆角，内边距全写在 .setting-row 自己身上，
     所以直接挂在卡片上的这一块不写 padding 就一路顶到边框（2026-11-18 苏醒：左右都没跟上面的文字对齐）。
     --sp-5 不是新挑的数，就是 .setting-row 和 UpdatePanel 的 .update-confirm 用的那一档。
     分隔线仍跟 .setting-row + .setting-row 一样通宽（border 画在 padding 外面，不受影响）；
     margin-top 一并去掉——行与行之间的分隔线从来不额外留白，上面那行自己的 16px 下内距就是间距。 */
  .clone-confirm { display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-4) var(--sp-5); border-top: 1px solid var(--line-soft); }
  .clone-confirm-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .clone-confirm-head > div { display: flex; flex-direction: column; gap: var(--sp-05); margin-right: auto; }
  .clone-confirm-title { font-size: var(--fs-sm); font-weight: 500; color: #e6e6ea; }
  /* 面板已经缩进一档，这里再 padding-left 就是缩两档；preflight 清掉了 ul 的 list-style，
     本来也没有项目符号要让位。 */
  .clone-warnings { margin: var(--sp-2) 0 0; color: #ffc36b; font-size: var(--fs-xs); }
</style>
