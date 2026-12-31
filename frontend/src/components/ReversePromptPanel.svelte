<script lang="ts">
  import { onMount } from "svelte";
  import { autoPickModel, modelConfigs, promptModelConfigs, usableConfigId, reverseSettings, reverseJobs, refreshReverseConfig, reverseApi, generateReverse, errorMessage } from "../lib/reverse-prompts";
  import type { ReverseRecord } from "../lib/reverse-prompts";
  import { copyText, dateTimeLabel } from "../lib/ws";
  import { pushToast } from "../lib/toast";
  import ContextMenu, { type ContextMenuItem } from "./ContextMenu.svelte";
  import ModelPicker from "./ModelPicker.svelte";
  import ReverseInstructionModal from "./ReverseInstructionModal.svelte";
  import Icon from "./Icon.svelte";
  // errorMessage 的真源只有 reverse-prompts 那一处：指令这边复用同一支错话，不另起一份。
  import {
    builtinInstructions, customInstructions, loadReverseInstructions,
    rememberInstruction, resolveInstruction, reverseInstructionDefaultId, reverseInstructions, shortInstructionName,
  } from "../lib/reverse-instructions";
  let { imageId }: { imageId: number } = $props();
  let modelId = $state<number | null>(null);   // 哪一家（一条配置 = 一家的地址与 Key）
  let modelName = $state("");                  // 这一家当前用哪个模型；空串＝还没挑
  let records = $state<ReverseRecord[]>([]);
  let total = $state(0);
  let loading = $state(false);
  let error = $state("");
  let selectedVersion = $state<number | null>(null);
  let outputLanguage = $state<"zh" | "en">("zh");
  let historyOpen = $state(false);
  let editing = $state(false);
  let editZh = $state(""); let editEn = $state("");
  let saving = $state(false);
  let serverRunning = $state(false);
  let instructionError = $state("");
  let moreMenu = $state(false);
  let moreMenuAt = $state<{ x: number; y: number; right?: number }>({ x: 0, y: 0 });
  let moreBtnEl: HTMLButtonElement | null = $state(null);
  let manageOpen = $state(false);
  /** 删除要二次确认：confirmId 记着"哪一条已经点过一次删除"。 */
  let confirmId = $state<number | null>(null);
  let removing = $state<number | null>(null);
  let loadSequence = 0;
  const job = $derived($reverseJobs[imageId]);
  const running = $derived(job?.running || serverRunning);
  const current = $derived(records.find(r => r.id === selectedVersion) || records[0]);
  // 正文当前展示哪种语言，单语复制就复制哪一种（展示英文时复制出来得是英文，不能永远是中文那条）。
  const shownPrompt = $derived(current ? (outputLanguage === "zh" ? current.prompt_zh : current.prompt_en) : "");
  const shownCopyLabel = $derived(outputLanguage === "zh" ? "复制中文提示词" : "复制英文提示词");
  const textConfigs = $derived(promptModelConfigs($modelConfigs));
  // 落点只认还攥着 Key 的几家：这家的 Key 被清掉就自动换到别家（2026-11-16 苏醒：
  // 「删除了，自动回落到别家」——别让人对着一家点不动的厂商反复按开始反推）。
  // 他自己挑的那一家只要还能用就不动：那是他挑的，不该被全局默认顶掉。
  $effect(() => {
    const chosen = textConfigs.find(m => m.id === modelId);
    if (modelId !== null && chosen?.has_api_key) return;
    const next = usableConfigId(textConfigs, $reverseSettings?.default_model_id);
    if (next === modelId) return;
    const fellBack = modelId !== null && next !== null;
    modelId = next;
    if (fellBack) {
      pushToast("刚才那家的 API Key 已清除，反推模型换成「" + (textConfigs.find(m => m.id === next)?.name ?? "") + "」", { kind: "info" });
    }
  });
  // 模型跟着这条配置走：它记住哪个就用哪个；没记住就空着，让人先挑，绝不拿空串去发请求。
  $effect(() => {
    modelName = textConfigs.find(m => m.id === modelId)?.model ?? "";
  });
  // 模型不用人挑：这一家没记住模型，就拿它自己报回来的清单认一个（认的规则在后端 fetch_models）。
  // 认完顺手记回配置，视频那一侧读同一份；每家只试一次，清单拉不到就留提示，不反复敲它。
  let autoTried = $state<number | null>(null);
  $effect(() => {
    const id = modelId;
    if (!id || modelName || autoTried === id) return;
    if (!textConfigs.some(m => m.id === id)) return;
    autoTried = id;
    void autoPickModel(id)
      .then((picked) => { if (picked && modelId === id) modelName = picked; })
      .catch((e) => { if (modelId === id) error = errorMessage(e); });
  });
  const instructionList = $derived($reverseInstructions);
  const builtinPills = $derived(builtinInstructions(instructionList));
  const customPills = $derived(customInstructions(instructionList));
  /**
   * 这一次用哪条＝全局那根指针落在清单上的那一条，面板不另存一份「我选了谁」。
   * 它是全局偏好、不是这张图的属性：切图片、重开程序都跟着上次那颗走（苏醒要的是
   * 「随时换一套反推思路」，不是「每换一张图都要重新挑一遍」）。两处各存一份的话就会
   * 出现「在管理弹窗里换了在用那颗，这一排胶囊还亮着旧的」那种两套话。
   * 落点口径和后端 resolve() 一致：指针那条 → 图片还原 → 清单第一条。
   */
  const chosenInstruction = $derived(resolveInstruction(instructionList, $reverseInstructionDefaultId));
  const instructionId = $derived(chosenInstruction?.id ?? null);
  /**
   * 最后那颗「更多」收成三个点、不带字（2026-12-31 苏醒：做成三个点，别把这一排顶成两排——
   * 它是低频入口，不该和每天点好几次的四颗内置胶囊抢同一行的宽度）。
   * 正在用的是自建那一条时，名字改由 title 说清楚，胶囊本身亮红＝这一版是自建指令跑的。
   */
  const chosenCustomName = $derived(chosenInstruction && !chosenInstruction.is_builtin ? chosenInstruction.name : "");
  const moreTitle = $derived(chosenCustomName
    ? "正在用的是自建指令「" + chosenCustomName + "」，点开可以换一条或管理这些指令"
    : "自己建的反推指令收在这里，底下可以新建、改和删");
  /** 菜单＝自建的几条 + 「管理反推指令…」。一条自建都没有时，菜单里也还剩管理那颗。 */
  const moreItems = $derived<ContextMenuItem[]>([
    ...customPills.map(item => ({
      label: item.name, active: item.id === instructionId, hint: item.note || undefined,
      onClick: () => void chooseInstruction(item.id),
    })),
    ...(customPills.length ? [{ kind: "sep" as const }] : []),
    { label: "管理反推指令…", onClick: () => { manageOpen = true; } },
  ]);
  // 指针指在一条已经不存在的指令上（比如在弹窗里把正在用的那条删了）：落到真的存在的那条，
  // 并顺手把指针写回去——不写回去，下一张图又从头回落一次，同一句提醒要敲人两遍。
  $effect(() => {
    const list = instructionList;
    if (!list.length) return;
    const remembered = $reverseInstructionDefaultId;
    const picked = resolveInstruction(list, remembered);
    if (!picked || picked.id === remembered) return;
    void rememberInstruction(picked.id).catch(e => { instructionError = errorMessage(e); });
    // 指针原本就是空的（第一次用、或老库刚升级上来没选过）不算「你那条被删了」，不用敲人。
    if (remembered === null) return;
    pushToast("刚才那条反推指令已经不在清单里了，换成「" + picked.name + "」", { kind: "info" });
  });
  /**
   * 点一颗胶囊：先把那根指针挪过去（点下去就得看见），再写库。
   * 写库失败只把错话摆出来，不把选择弹回去——那一颗亮着是他刚点出来的事实。
   */
  async function chooseInstruction(id: number) {
    if (id === instructionId) return;
    reverseInstructionDefaultId.set(id);
    try { await rememberInstruction(id); } catch (e) { instructionError = errorMessage(e); }
  }
  /** 下拉挂在按钮下沿；再点一下就收起（那颗 stopPropagation 挡住了 ContextMenu 的「点外面就关」）。 */
  function openMoreMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (moreMenu) { moreMenu = false; return; }
    const box = moreBtnEl?.getBoundingClientRect();
    moreMenuAt = box
      ? { x: box.left, y: box.bottom + 4, right: box.right }
      : { x: event.clientX, y: event.clientY };
    moreMenu = true;
  }
  $effect(() => {
    const id = imageId;
    records = []; total = 0; editing = false; selectedVersion = null; historyOpen = false; serverRunning = false;
    confirmId = null; removing = null;
    void loadHistory(id);
  });
  $effect(() => {
    const result = job?.result;
    if (result && result.image_id === imageId) { void loadHistory(imageId); }
  });
  $effect(() => {
    if (serverRunning) {
      const id = imageId;
      const interval = setInterval(() => { void loadHistory(id); }, 2000);
      return () => clearInterval(interval);
    }
  });
  onMount(() => {
    refreshReverseConfig().catch(e => error = errorMessage(e));
    // 指令清单是全局 store：弹窗那边改过名字、删过一条，这边跟着变，不各存一份
    void loadReverseInstructions().catch(e => instructionError = errorMessage(e));
  });
  async function loadHistory(id: number, more = false) {
    const sequence = ++loadSequence;
    loading = true;
    try {
      const result = await reverseApi.history(id, more ? records.length : 0);
      if (imageId !== id || sequence !== loadSequence) return;
      records = more ? [...records, ...result.items] : result.items;
      total = result.total; serverRunning = result.running;
    } catch (e) { if (imageId === id && sequence === loadSequence) error = errorMessage(e); }
    finally { if (imageId === id && sequence === loadSequence) loading = false; }
  }
  async function copy(text: string) {
    const ok = await copyText(text); pushToast(ok ? "提示词已复制" : "复制失败", { kind: ok ? "success" : "error" });
  }
  async function removeVersion(record: ReverseRecord) {
    if (confirmId !== record.id) { confirmId = record.id; return; }
    const id = imageId;
    removing = record.id; error = "";
    try {
      await reverseApi.remove(id, record.id);
      if (imageId !== id) return;
      if (selectedVersion === record.id) selectedVersion = null;  // 回到最新版
      confirmId = null;
      await loadHistory(id);
    } catch (e) { if (imageId === id) error = errorMessage(e); }
    finally { removing = null; }
  }
  async function saveEdit() {
    if (!current) return;
    const id = imageId; const parent = current.id;
    saving = true; error = "";
    try {
      const record = await reverseApi.edit(id, parent, editZh, editEn);
      if (imageId !== id) return;
      editing = false; selectedVersion = record.id; await loadHistory(id);
    } catch (e) { if (imageId === id) error = errorMessage(e); }
    finally { saving = false; }
  }
</script>

<section class="fill-interactions reverse-panel space-y-2" aria-label="反推提示词">
  <!-- 分区只靠标题字重和留白，不再铺一块底色、也不再往里缩一格（2026-11-15 苏醒：不用底色区分，内容要对齐）。
       头部那颗「中英双语」删了：正文上面就有「中文 / EN」两颗切换，同一件事在同一块里说两遍。 -->
  <h4 class="section-title is-card">反推提示词</h4>
  {#if !textConfigs.length}
    <button onclick={() => window.dispatchEvent(new CustomEvent("open-model-settings"))}>配置模型</button>
  {:else}
    <div class="flex items-center gap-2">
      <ModelPicker value={modelId} model={modelName} label="反推模型" disabled={running}
        onpick={(configId, picked) => { modelId = configId; modelName = picked; }} />
      <button class="generate-reverse" disabled={running || !modelId || !modelName || editing || !instructionId}
        onclick={() => { error = ""; selectedVersion = null; if (modelId && modelName) void generateReverse(imageId, modelId, modelName, instructionId); }}>
        {running ? "正在反推…" : current ? "重新反推" : "开始反推"}
      </button>
    </div>
    <!-- 反推方式：内置那四套摆成胶囊一点就用，自己建的收进「更多」。
         做成一排而不是一层下拉，是因为四选一每天要点很多次，两次点击的账要算。 -->
    <div class="instruction-pick" role="group" aria-label="反推指令">
      {#each builtinPills as item (item.id)}
        <button class="mode-pill" aria-pressed={item.id === instructionId} title={item.note || item.name}
          disabled={running || editing} onclick={() => void chooseInstruction(item.id)}>{shortInstructionName(item.name)}</button>
      {/each}
      <!-- 三点菜单不带字，五颗摆在一排；三点本身就是「这儿有菜单」，原来那颗 chevron-down 撤了。
           这颗只点菜单不选指令，aria-pressed 报的是「在用的这条是自建的吗」。 -->
      <button class="mode-pill mode-pill--more" bind:this={moreBtnEl} aria-haspopup="menu" aria-expanded={moreMenu}
        aria-pressed={Boolean(chosenCustomName)}
        aria-label="更多反推指令" title={moreTitle}
        disabled={running || editing} onclick={openMoreMenu}>
        <Icon name="more-vertical" size={14} />
      </button>
    </div>
    {#if instructionError}<p class="text-xs text-danger" role="alert">{instructionError}</p>{/if}
    {#if !modelName}
      <p class="text-2xs text-amber-400">没认出这家的语言模型：打开上面的下拉能看到原因，或到设置里检查这把 Key。</p>
    {/if}
  {/if}
  {#if error || job?.error}<p class="text-xs text-danger" role="alert">{error || job?.error}</p>{/if}
  {#if current}
    {#if current.image_changed}<p class="text-xs text-amber-400">图片内容已变化或文件不可用，此版本对应此前图片。</p>{/if}
    <!-- 溯源那一行删了（2026-12-28 苏醒：这句不用展现）。删它不丢信息：在用哪一条这件事由上面那排
         胶囊的选中态说一次就够；要翻某一版是谁跑的，展开「历史版本」，每行都写着「时间 · 用哪条指令 ·
         模型生成还是手动编辑」，升级前那批没记下的还是老实写「未记指令」，不编名字。 -->
    {#if editing}
      <label class="text-xs">中文<textarea aria-label="编辑中文提示词" rows="6" bind:value={editZh}></textarea></label>
      <label class="text-xs">English<textarea aria-label="编辑英文提示词" rows="6" bind:value={editEn}></textarea></label>
      <div class="flex gap-2"><button disabled={saving || !editZh.trim() || !editEn.trim()} onclick={saveEdit}>保存为新版本</button><button disabled={saving} onclick={() => editing = false}>取消编辑</button></div>
    {:else}
      <div class="space-y-2">
      {#if current.status === "complete"}
        <div class="flex items-center gap-2 flex-wrap">
          <button class="language-label" class:language-active={outputLanguage === "zh"} aria-pressed={outputLanguage === "zh"} onclick={() => outputLanguage = "zh"}>中文</button>
          <button class="language-label" class:language-active={outputLanguage === "en"} aria-pressed={outputLanguage === "en"} onclick={() => outputLanguage = "en"}>EN</button>
          <button class="icon-button ml-auto" aria-label={shownCopyLabel} title={shownCopyLabel} onclick={() => copy(shownPrompt)}><Icon name="copy" size={12} /></button>
          <button class="icon-button" aria-label="复制双语提示词" title="复制双语提示词" onclick={() => copy(`中文\n${current.prompt_zh}\n\nEnglish\n${current.prompt_en}`)}><Icon name="copy" size={12} /><span>双语</span></button>
        </div>
        <div class="reverse-prompt-content">
          {#if outputLanguage === "zh"}
            <div aria-label="中文反推提示词" class="prompt-copy text-xs leading-prose whitespace-pre-wrap break-words">{current.prompt_zh}</div>
          {:else}
            <div aria-label="English reverse prompt" class="prompt-copy text-xs leading-prose whitespace-pre-wrap break-words">{current.prompt_en}</div>
          {/if}
        </div>
      {:else}
        <p class="text-xs text-amber-400">返回内容未符合双语格式，可复制原文或编辑整理。</p>
        <div class="prompt-copy text-xs whitespace-pre-wrap break-words">{current.raw_text}</div>
        <div class="flex items-center gap-2"><button onclick={() => copy(current.raw_text)}>复制原文</button></div>
      {/if}
      <div class="flex gap-2 justify-end">
        <button disabled={running} onclick={() => { editZh = current.prompt_zh; editEn = current.prompt_en; editing = true; }}>编辑</button><button onclick={() => historyOpen = !historyOpen}>历史版本（{total}）</button>
      </div>
      </div>
    {/if}
    {#if historyOpen && !editing}
      <div class="space-y-1 max-h-48 overflow-auto" aria-label="历史版本">
        {#each records as record}
          <div class="flex items-center gap-1">
            <button class="version-item block min-w-0 flex-1 text-left truncate" aria-current={current.id === record.id ? "true" : undefined}
              onclick={() => selectedVersion = record.id}>
              {dateTimeLabel(record.created_at)} · {record.instruction_name || "未记指令"} · {record.source === "edited" ? "手动编辑" : "模型生成"}
            </button>
            {#if confirmId === record.id}
              <span class="text-2xs text-amber-400 whitespace-nowrap">删除这版？</span>
              <button class="danger" aria-label="确认删除这一版" disabled={removing !== null} onclick={() => removeVersion(record)}>确认删除</button>
              <button onclick={() => confirmId = null}>取消</button>
            {:else}
              <button title="删除这一版提示词" aria-label={`删除版本 ${record.id}`} disabled={removing !== null}
                onclick={() => removeVersion(record)}>删除</button>
            {/if}
          </div>
        {/each}
        {#if records.length < total}<button disabled={loading} onclick={() => loadHistory(imageId, true)}>加载更多</button>{/if}
      </div>
    {/if}
  {:else if loading}<p class="text-xs text-muted">正在读取历史…</p>
  {:else}<p class="text-xs text-muted">尚无反推记录，生成后会自动保存。</p>{/if}

  <ContextMenu bind:open={moreMenu} x={moreMenuAt.x} y={moreMenuAt.y} right={moreMenuAt.right} items={moreItems} compact />
  <ReverseInstructionModal open={manageOpen} onClose={() => manageOpen = false} />
</section>

<style>
  button { font-size: var(--fs-2xs); padding: var(--sp-1) var(--sp-2); border: 1px solid var(--line-strong); border-radius: var(--r-1); background: var(--ink-2); }
  .reverse-panel button.generate-reverse {
    background-color: var(--accent);
    color: var(--accent-ink);
    border-color: var(--accent);
    font-weight: 600;
  }
  .reverse-panel button.generate-reverse:enabled:hover,
  .reverse-panel button.generate-reverse:enabled:focus-visible { background-color: var(--accent-strong); border-color: var(--accent-strong); color:var(--accent-ink); }
  /* 两颗语种：未选中的压一档控件底（--ink-3，与面板底差一级），选中的整颗品牌红 + 墨字。
     先前未选中是 transparent，两颗一样灰，看不出「现在读的是哪一版」。
     对比度：--text-2 压在 --ink-3 上 5.3:1，--accent-ink 压在 --accent 上 5.5:1，都在正文地板之上。 */
  .language-label { color:var(--text-2); font-size:var(--fs-2xs); padding:var(--sp-1) var(--sp-2); min-width:34px; text-align:center; border-color:transparent; background:var(--ink-3); }
  .language-label:enabled:hover { background:var(--ink-4); color:var(--text-1); }
  .language-label.language-active { color:var(--accent-ink); background:var(--accent); }
  .language-label.language-active:enabled:hover,
  .language-label.language-active:enabled:focus-visible { background:var(--accent-strong); color:var(--accent-ink); }
  /* 反推方式那排胶囊：和上面两颗语种是同一套长相——未选中压一档控件底（--ink-3），
     在用那一颗整颗品牌红。五颗（四颗内置 + 最后那颗三点）摆成一排是苏醒明确要的（2026-12-31：
     「不要变成2排」），所以这一排的横向账要算得出来，不能靠「看着够宽」：右栏最窄 320（App.svelte
     的 DETAIL_MIN）减滚动条留位 8、正文左右各 12（class 侧 p-3）、分区左右各 2，剩 284；四颗内置各
     4 字 × 11（--fs-2xs，CJK 全角＝1em）加左右各一档 --sp-1 加 1px 描边 = 54，四段 --sp-1 间距 = 16，
     三点那颗 24，一共 256，富余 28。左右内边距取 --sp-1 而不是语种那档 --sp-2 就是这笔账买来的：
     换成 --sp-2 要 288，比可用的多 4px，正是上一版掉成两排的原因。算术钉在
     reverse-instructions.test.ts 那条「摆得下一排」的用例上——改字号、改内边距、改右栏最小宽都会
     撞它。名字被人在管理弹窗里改长的内置（最长截到 8 字加省略号）确实摆不下，那种才换行。 */
  .instruction-pick { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-1); }
  .instruction-pick button.mode-pill { display:inline-flex; align-items:center; gap:var(--sp-05); padding-inline:var(--sp-1); color:var(--text-2); background:var(--ink-3); border-color:transparent; }
  /* 三点那颗：横向内边距跟着上面那档 --sp-1，加 14 的图标正好 24px 命中区（WCAG 2.5.8 的地板），
     flex:none 让它在窄面板里不被压扁——被压扁先掉的就是那颗点的命中区。 */
  .instruction-pick button.mode-pill--more { flex:none; }
  .instruction-pick button.mode-pill:enabled:hover,
  .instruction-pick button.mode-pill:enabled:focus-visible { background:var(--ink-4); color:var(--text-1); }
  /* 选中态要在本文件里自己写一遍，不能只写 aria-pressed 属性、把上色交给全局那条
     .fill-interactions button[aria-pressed="true"]：Svelte 给本文件的规则逐段加哈希类，编译出来是
     .instruction-pick.svelte-x button.mode-pill:where(.svelte-x)，特异度 (0,3,1)，稳压全局那条 (0,2,1)。
     上一版就是这么写的，结果三颗胶囊永远铺着未选中的 --ink-3，选中那一颗根本不亮——属性设对了、
     样式表里却没有人赢，这类「设了状态没上色」的坑不看编译出的 CSS 看不见（2026-12-28 苏醒：选中哪个哪个高亮）。
     hover / focus 两条同理要跟着重写一遍：不写，鼠标一移上去选中色立刻被未选中态的 hover 顶掉。
     红底上的字走 --accent-ink，与上面语种那颗同一档。 */
  .instruction-pick button.mode-pill[aria-pressed="true"] { background:var(--accent); color:var(--accent-ink); }
  .instruction-pick button.mode-pill[aria-pressed="true"]:enabled:hover,
  .instruction-pick button.mode-pill[aria-pressed="true"]:enabled:focus-visible { background:var(--accent-strong); color:var(--accent-ink); }
  .icon-button { display:inline-flex; align-items:center; gap:var(--sp-1); }
  .icon-button span { font-size:var(--fs-2xs); }
  .reverse-prompt-content { min-width:0; }
  /* 350px 起手 + 纵向可拖高是 2026-11-14 定的（长提示词要一眼读完），留着。
     去掉的是底色，描边要回来（2026-11-15 苏醒：这个提示词框还是需要描边的）——
     这是一块能滚动、能拖高、能双击复制的正文区，不给边界人就不知道它是一块区域。
     分区靠描边，不靠第二层底色。 */
  .prompt-copy { height:350px; min-height:56px; max-height:40vh; overflow:auto; resize:vertical; padding:var(--sp-2); border:1px solid var(--line); border-radius:var(--r-1); color:var(--text-1); text-align:justify; text-justify:inter-ideograph; }
  button:disabled { opacity: .5; cursor: default; }
  /* 删除是不可逆的，按钮与二次确认都要压成红色，别和"选择版本"混在一起 */
  button.danger { color: var(--danger-text); border-color: rgb(var(--danger-rgb) / 45%); background: rgb(var(--danger-rgb) / 8%); }
  /* 历史版本这一列只是"当前在看哪一版"，不该靠底色喊：全局 .fill-interactions button[aria-pressed="true"]
     会把选中项整颗刷成品牌红底黑字，所以选中态改走 aria-current，底色保持普通按钮底，
     只用字重区分、不描边不铺色（2026-11-15 苏醒：统一不要描边，白字即可）。 */
  .reverse-panel button.version-item,
  .reverse-panel button.version-item[aria-current="true"] {
    border-color: transparent;
    color: var(--text-1);
  }
  .reverse-panel button.version-item[aria-current="true"] { font-weight: 600; }
  textarea { display: block; width: 100%; margin-top: var(--sp-2); padding: var(--sp-2); font-size: var(--fs-xs); color: var(--text-1); background: var(--ink-1); border: 1px solid var(--line-strong); border-radius: var(--r-1); }
</style>
