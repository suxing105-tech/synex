<!--
  反推指令库的管理弹窗：左边挑一条，右边改它。

  为什么单独一屏而不是塞回设置页那张卡片：设置页里以前只有一个 textarea，改的是「唯一那套
  说法」；现在有四套内置外加自己加的，一屏一栏摆不下，而且人是在反推面板上点胶囊时想到
  「这套说法不对」的——入口就该在那排胶囊旁边的「更多」里（同预设提示词那颗钮的口径）。

  「新建」开的是一个还没落库的草稿：他不点「建这一条」，库里就没有它。替他预填一段示例正文
  是没用的——那是会被忘记改掉的废话，下一次会跟着胶囊一起进模型。

  内置那四颗为什么只能改不能删：面板上那排胶囊的锚就是它们，缺位的代价比「少一条不用的」大。
  所以删除只对自建的开放，内置给的是「恢复默认」——改坏了能一键回到出厂那句。
-->
<script lang="ts">
  import { modalFocus } from "../lib/modal-focus";
  import { errorMessage } from "../lib/reverse-prompts";
  import { pushToast } from "../lib/toast";
  import Icon from "./Icon.svelte";
  import {
    INSTRUCTION_NAME_MAX, INSTRUCTION_NOTE_MAX, INSTRUCTION_TEXT_MAX,
    builtinInstructions, customInstructions, instructionNameError, instructionNoteError, instructionTextError,
    loadReverseInstructions, rememberInstruction, reverseInstructionDefaultId, reverseInstructionApi, reverseInstructions,
    type ReverseInstruction,
  } from "../lib/reverse-instructions";

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();

  let selectedId = $state<number | null>(null);
  /** 非 null 表示右边这一格是还没落库的草稿。 */
  let drafting = $state(false);
  let name = $state("");
  let note = $state("");
  let text = $state("");
  let busy = $state(false);
  let error = $state("");
  let confirmDelete = $state(false);

  const items = $derived($reverseInstructions);
  const builtins = $derived(builtinInstructions(items));
  const customs = $derived(customInstructions(items));
  const selected = $derived(items.find(item => item.id === selectedId) ?? null);
  const isDefault = $derived(selected !== null && selected.id === $reverseInstructionDefaultId);
  const blockingHint = $derived(
    instructionNameError(name, items.filter(item => item.id !== selectedId).map(item => item.name))
    || instructionNoteError(note) || instructionTextError(text),
  );
  const saveLabel = $derived(drafting ? "建这一条" : "保存修改");
  /**
   * 把一颗钮禁掉却不说是为什么，等于让人自己猜。所以「为什么按不动」要和点了以后看到的错话
   * 走同一行。空白的草稿刚打开时不算错——那时候人还没开始动手，不该一进来就吃一行红字。
   */
  const hintLine = $derived(error || (name || text ? blockingHint : ""));

  function fill(item: ReverseInstruction | null) {
    name = item?.name ?? "";
    note = item?.note ?? "";
    text = item?.instruction ?? "";
    error = "";
    confirmDelete = false;
  }

  // 打开就拉一次最新清单（弹窗里改完东西，面板那排胶囊读的是同一个 store，跟着变）。
  // 编辑格落在「面板上次用的那一条」上：他一进来就该看见自己正在用的是哪套说法。
  $effect(() => {
    if (!open) return;
    void loadReverseInstructions(true)
      .then((list) => {
        const picked = list.find(item => item.is_default) ?? list[0] ?? null;
        selectedId = picked?.id ?? null;
        drafting = false;
        fill(picked);
      })
      .catch(e => { error = errorMessage(e); });
  });

  function pick(item: ReverseInstruction) {
    drafting = false;
    selectedId = item.id;
    fill(item);
  }

  function startDraft() {
    drafting = true;
    selectedId = null;
    name = ""; note = ""; text = "";
    error = ""; confirmDelete = false;
  }

  /** 所有写库走这一个口：错一律落回弹窗内联那一行（后端 detail 本来就是能给人看的中文）。 */
  async function run(what: () => Promise<unknown>, done: string) {
    if (busy) return false;
    busy = true;
    error = "";
    try {
      await what();
      pushToast(done, { kind: "success" });
      return true;
    } catch (e) {
      error = errorMessage(e);
      return false;
    } finally {
      busy = false;
    }
  }

  async function save() {
    if (blockingHint) { error = blockingHint; return; }
    const label = name.trim();
    if (drafting) {
      await run(async () => {
        const created = await reverseInstructionApi.create({ name: label, note: note.trim(), instruction: text.trim() });
        reverseInstructions.update(list => [...list, created]);
        drafting = false;
        selectedId = created.id;
        fill(created);
      }, "已建好「" + label + "」，在「更多」里能挑到它");
      return;
    }
    const item = selected;
    if (!item) return;
    await run(async () => {
      const saved = await reverseInstructionApi.update(item.id, { name: label, note: note.trim(), instruction: text.trim() });
      reverseInstructions.update(list => list.map(row => (row.id === saved.id ? saved : row)));
      fill(saved);
    }, "已保存「" + label + "」");
  }

  /** 恢复默认只对内置开放：改坏了回到出厂那句，名字和说明一起回来。 */
  async function restore() {
    const item = selected;
    if (!item?.is_builtin) return;
    const label = item.name;
    await run(async () => {
      const back = await reverseInstructionApi.restoreDefault(item.id);
      reverseInstructions.update(list => list.map(row => (row.id === back.id ? back : row)));
      fill(back);
    }, "已把「" + label + "」恢复成出厂的那套");
  }

  async function setAsDefault() {
    const item = selected;
    if (!item || isDefault) return;
    await run(async () => {
      await rememberInstruction(item.id);
      reverseInstructions.update(list => list.map(row => ({ ...row, is_default: row.id === item.id })));
    }, "「" + item.name + "」现在是反推面板上亮着的那一颗");
  }

  /** 删是两步：第一下只把按钮变成「确认删除」。自己写的指令删了就没了，不该一次点没。 */
  async function remove() {
    const item = selected;
    if (!item || item.is_builtin) return;
    if (!confirmDelete) { confirmDelete = true; return; }
    const label = item.name;
    await run(async () => {
      const result = await reverseInstructionApi.remove(item.id);
      // 后端在删掉「上次用的那条」时把落点交给了图片还原，这边跟着回读一次，不自己猜
      const list = await loadReverseInstructions(true);
      const next = list.find(row => row.id === result.default_id) ?? list[0] ?? null;
      reverseInstructionDefaultId.set(next?.id ?? null);
      selectedId = next?.id ?? null;
      drafting = false;
      fill(next);
    }, "已删除「" + label + "」");
  }

  function onKey(e: KeyboardEvent) {
    if (open && e.key === "Escape") onClose();
  }
</script>

<svelte:window onkeydown={onKey} />

{#if open}
  <div class="ri-scrim" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="ri" role="dialog" aria-modal="true" aria-label="反推指令库" tabindex="-1" use:modalFocus>
      <header class="ri-head">
        <div class="ri-heading">
          <h2>反推指令库</h2>
          <p class="ri-sub">反推面板上那一排胶囊就是这里的内容：内置四套各管一件事，自己建的收在「更多」里。亮着的那一颗，就是下次点「开始反推」会用到的那一套。</p>
        </div>
        <button class="ri-x" aria-label="关闭" onclick={onClose}><Icon name="x" size={16} /></button>
      </header>

      <div class="ri-body">
        <div class="ri-side">
          <button class="ri-btn is-lead" disabled={busy} onclick={startDraft}><Icon name="plus" size={12} />新建指令</button>
          <div class="ri-list" role="listbox" aria-label="指令清单">
            {#if builtins.length}
              <p class="ri-group">内置</p>
              {#each builtins as item (item.id)}
                <button class="ri-item" class:is-on={!drafting && item.id === selectedId} role="option"
                  aria-selected={!drafting && item.id === selectedId} onclick={() => pick(item)}>
                  <span class="ri-item-name">{item.name}</span>
                  {#if item.id === $reverseInstructionDefaultId}<i class="ri-tag is-default">在用</i>{/if}
                  {#if item.name !== item.default_name}<i class="ri-tag">已改</i>{/if}
                </button>
              {/each}
            {/if}
            {#if customs.length}
              <p class="ri-group">我建的</p>
              {#each customs as item (item.id)}
                <button class="ri-item" class:is-on={!drafting && item.id === selectedId} role="option"
                  aria-selected={!drafting && item.id === selectedId} onclick={() => pick(item)}>
                  <span class="ri-item-name">{item.name}</span>
                  {#if item.id === $reverseInstructionDefaultId}<i class="ri-tag is-default">在用</i>{/if}
                </button>
              {/each}
            {/if}
            {#if !items.length}
              <p class="ri-hint">一条指令都没有。新建一条，或到设置里恢复出厂那四套。</p>
            {/if}
          </div>
        </div>

        <div class="ri-edit">
          {#if selected || drafting}
            <div class="ri-field">
              <span class="ri-label"><span>名字</span><span class="ri-count">{name.length} / {INSTRUCTION_NAME_MAX}</span></span>
              <input class="ri-input" aria-label="指令名字" bind:value={name} placeholder="例如：只要风格" />
            </div>
            <div class="ri-field">
              <span class="ri-label"><span>说明（悬停在胶囊上时看得见）</span><span class="ri-count">{note.length} / {INSTRUCTION_NOTE_MAX}</span></span>
              <input class="ri-input" aria-label="指令说明" bind:value={note} placeholder="一句话讲清这套是用来干什么的" />
            </div>
            <div class="ri-field ri-field-grow">
              <span class="ri-label">
                <span>指令正文（发给模型的那段话）</span>
                <span class="ri-count">{text.length} / {INSTRUCTION_TEXT_MAX}</span>
              </span>
              <textarea class="ri-text" aria-label="指令正文" spellcheck="false" bind:value={text}
                placeholder="要它写什么、不要它写什么，都在这儿说清。中英双语的输出格式程序会统一要求，不用写在这里。"></textarea>
            </div>
            {#if selected?.is_builtin && text !== (selected.default_instruction ?? "")}
              <p class="ri-hint">这套是内置的，你现在改的是它的话；点「恢复出厂」可以回到出厂那句。</p>
            {/if}
          {:else}
            <p class="ri-hint">左边挑一条，或点「新建指令」。</p>
          {/if}
        </div>
      </div>

      {#if hintLine}<p class="ri-error" role="alert">{hintLine}</p>{/if}

      <div class="ri-actions">
        {#if selected?.is_builtin}
          <button class="ri-btn" disabled={busy || text === (selected.default_instruction ?? "") && note === selected.default_note && name === selected.default_name}
            onclick={() => void restore()}>恢复出厂</button>
        {:else if selected}
          <button class="ri-btn is-danger" disabled={busy} onclick={() => void remove()}>
            {confirmDelete ? "确认删除这条" : "删除这条"}
          </button>
        {/if}
        {#if selected && !isDefault}
          <button class="ri-btn" disabled={busy} onclick={() => void setAsDefault()}>设为在用</button>
        {/if}
        <div class="ri-actions-main">
          <button class="ri-btn" disabled={busy} onclick={onClose}>关闭</button>
          <button class="ri-btn is-lead" disabled={busy || !!(drafting || selected) === false || Boolean(blockingHint)}
            onclick={() => void save()}>{saveLabel}</button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .ri-scrim {
    position: fixed; inset: var(--desktop-titlebar-height, 0px) 0 0; z-index: 96;
    display: flex; align-items: center; justify-content: center; padding: var(--sp-6);
    background: var(--shade-2);
    -webkit-backdrop-filter: blur(20px) saturate(110%); backdrop-filter: blur(20px) saturate(110%);
  }
  .ri {
    display: flex; flex-direction: column; gap: var(--sp-3); width: 760px; max-width: 96vw; max-height: 92vh;
    padding: var(--sp-4); border: 1px solid var(--line-strong); border-radius: var(--r-3);
    background: var(--ink-1); color: var(--text-1); box-shadow: 0 22px 90px var(--shade-2);
    font-size: var(--fs-sm); line-height: var(--lh-ui);
  }
  .ri-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-3); }
  .ri-heading { display: flex; flex-direction: column; gap: var(--sp-1); min-width: 0; }
  .ri-head h2 { margin: 0; font-size: var(--fs-md); font-weight: 600; line-height: var(--lh-label); }
  .ri-sub { margin: 0; color: var(--text-3); font-size: var(--fs-xs); line-height: var(--lh-ui); }
  .ri-x {
    display: inline-flex; align-items: center; justify-content: center; width: var(--sp-7); height: var(--sp-7); flex: none;
    padding: 0; border: 1px solid var(--line); border-radius: var(--r-1); background: transparent;
    color: var(--text-2); cursor: pointer;
  }
  .ri-x:hover { background: var(--ink-4); color: var(--text-1); }

  .ri-body { display: flex; gap: var(--sp-3); min-height: 0; flex: 1; }
  .ri-side { display: flex; flex-direction: column; gap: var(--sp-2); flex: none; width: 188px; }
  .ri-list {
    display: flex; flex-direction: column; gap: var(--sp-05); flex: 1; min-height: 200px; overflow-y: auto;
    padding: var(--sp-1); border: 1px solid var(--line); border-radius: var(--r-2); background: var(--ink-2);
  }
  .ri-group {
    margin: var(--sp-1) var(--sp-1) 0; color: var(--text-3); font-size: var(--fs-2xs);
    letter-spacing: var(--track-label); line-height: var(--lh-label);
  }
  .ri-item {
    display: flex; align-items: center; gap: var(--sp-1); width: 100%;
    padding: var(--sp-2); border: 0; border-radius: var(--r-1); background: transparent;
    color: var(--text-2); text-align: left; cursor: pointer;
    font-family: var(--font-sans); font-size: var(--fs-sm); line-height: var(--lh-label);
  }
  .ri-item:hover { background: var(--raise-1); color: var(--text-1); }
  .ri-item.is-on { background: var(--ink-3); color: var(--text-1); font-weight: 600; }
  .ri-item-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 抬起面（raise-2）上的小字走 text-2，理由同 .cp-tag。 */
  .ri-tag {
    flex: none; padding: 1px var(--sp-1); border-radius: var(--r-pill); background: var(--raise-2);
    color: var(--text-2); font-size: var(--fs-2xs); font-style: normal; line-height: var(--lh-label);
  }
  .ri-tag.is-default { background: rgb(var(--accent-rgb) / 16%); color: var(--accent-text); }

  .ri-edit {
    display: flex; flex: 1; flex-direction: column; gap: var(--sp-2); min-width: 0; min-height: 0;
    padding: var(--sp-3); border: 1px solid var(--line); border-radius: var(--r-2); background: var(--ink-2);
  }
  .ri-field { display: flex; flex-direction: column; gap: var(--sp-1); min-height: 0; }
  .ri-field-grow { flex: 1; }
  .ri-label { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-2); color: var(--text-2); font-size: var(--fs-xs); line-height: var(--lh-label); }
  .ri-count { color: var(--text-3); font-size: var(--fs-2xs); font-variant-numeric: tabular-nums; }
  .ri-input, .ri-text {
    width: 100%; padding: var(--sp-2); border: 1px solid var(--line); border-radius: var(--r-1);
    background: var(--ink-1); color: var(--text-1);
    font-family: var(--font-sans); font-size: var(--fs-sm); line-height: var(--lh-read);
  }
  .ri-input { min-height: var(--ctl-md); }
  .ri-text { flex: 1; min-height: 200px; resize: none; overflow-y: auto; }
  .ri-input:focus-visible, .ri-text:focus-visible { outline: 1px solid var(--accent-strong); outline-offset: 1px; }
  /* 正文那一格只把行距放到读得动的档。颜色不再单压一档：这一格是人在亲手写的东西，
     用正文本色最诚实，压灰那套是给「读别人的长段摘录」用的（设置页那几个 textarea），
     而且裸色值是 design-tokens 那颗棘轮在拦的——要灰就引 token，别新挑一个数。 */
  .ri-text { line-height: var(--lh-prose); }

  .ri-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  /* 右边那组靠 margin-left:auto 收过去，而不是给整行加 space-between：窄屏换行时两组各自成排。 */
  .ri-actions-main { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--sp-2); margin-left: auto; }
  .ri-btn {
    display: inline-flex; align-items: center; gap: var(--sp-1); min-height: var(--ctl-sm);
    padding: var(--sp-1) var(--sp-3); border: 1px solid var(--line); border-radius: var(--r-1);
    background: var(--ink-3); color: var(--text-2);
    font-family: var(--font-sans); font-size: var(--fs-xs); line-height: var(--lh-label); font-weight: 500;
    cursor: pointer;
  }
  .ri-btn:hover:not(:disabled) { background: var(--raise-2); color: var(--text-1); }
  .ri-btn:disabled { opacity: .5; cursor: default; }
  /* 「建这一条 / 保存修改」是这一屏唯一的关键动作：走品牌色实心（同预设提示词那屏）。 */
  .ri-btn.is-lead {
    border-color: rgb(var(--accent-rgb) / 45%); background: rgb(var(--accent-rgb) / 18%);
    color: var(--accent-text);
  }
  .ri-btn.is-danger { color: var(--danger-text); }
  .ri-hint { margin: 0; color: var(--text-3); font-size: var(--fs-xs); line-height: var(--lh-ui); }
  .ri-error { margin: 0; color: var(--danger-text); font-size: var(--fs-xs); line-height: var(--lh-ui); }
</style>