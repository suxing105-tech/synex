<!--
  预设提示词的管理弹窗：左边挑一条，右边改它。挂在「预设提示词」那颗钮的下拉菜单末尾。

  为什么不做成设置页里的一个分组：入口和那颗钮是同一件事——人是在「刚选好参考图、想换个
  设定说法」的那一刻想到要改预设的。绕回设置页再翻一组，大概率就没人改了（同技能弹窗）。

  正文为什么不在这里替他预填一段示例：那是会被他忘记改掉的废话，而它下一次会跟着那颗钮
  一起进提示词框。所以「新建」开的是一个还没落库的草稿，他不点「建这一条」库里就没有它。
-->
<script lang="ts">
  import { modalFocus } from "../lib/modal-focus";
  import { errorMessage } from "../lib/reverse-prompts";
  import { pushToast } from "../lib/toast";
  import Icon from "./Icon.svelte";
  import {
    characterPresetDefaultId,
    characterPresetFilePath,
    characterPresets,
    characterPresetsApi,
    choosePresetAsDefault,
    loadCharacterPresets,
    presetNameError,
    presetSizeLabel,
    presetTextError,
    presetToInsert,
    PRESET_NAME_MAX,
    type CharacterPreset,
  } from "../lib/character-presets";

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();

  let selectedId = $state<number | null>(null);
  /** 草稿：非 null 表示右边这一格还没落库（新建）。「取消」就丢掉，库里从来没有过它。 */
  let drafting = $state(false);
  let name = $state("");
  let text = $state("");
  let busy = $state(false);
  let error = $state("");
  let confirmDelete = $state(false);

  const items = $derived($characterPresets);
  const selected = $derived(items.find((item) => item.id === selectedId) ?? null);
  const canSave = $derived(Boolean(drafting || selected) && !busy);
  const saveLabel = $derived(drafting ? "建这一条" : "保存修改");
  const nameHint = $derived(
    presetNameError(
      name,
      items.filter((item) => item.id !== selectedId).map((item) => item.name),
    ),
  );
  const textHint = $derived(presetTextError(text));
  const blockingHint = $derived(nameHint || textHint);

  function fill(preset: CharacterPreset | null) {
    name = preset?.name ?? "";
    text = preset?.text ?? "";
    error = "";
    confirmDelete = false;
  }

  // 打开弹窗：拉一次清单，把编辑格落到「默认那一条」上——他一进来就该看见默认的是哪条。
  // 「默认丢了退清单第一条」这条口径的真源在 presetToInsert（后端删掉默认那条时也是这么交的），
  // 这儿不另写一遍，免得两处对同一条规矩说法不同。
  $effect(() => {
    if (!open) return;
    void loadCharacterPresets()
      .then(() => {
        const picked = presetToInsert($characterPresets, $characterPresetDefaultId);
        selectedId = picked?.id ?? null;
        drafting = false;
        fill(picked);
      })
      .catch((err) => {
        error = errorMessage(err);
      });
  });

  function pick(preset: CharacterPreset) {
    drafting = false;
    selectedId = preset.id;
    fill(preset);
  }

  function startDraft() {
    drafting = true;
    selectedId = null;
    name = "";
    text = "";
    error = "";
    confirmDelete = false;
  }

  /** 所有写库动作走这一个口：错一律落回弹窗内联那一行（后端 detail 本来就是能给人看的中文）。
   *  done 是一句已经算好的话，也可以是一个到小条要弹出来了才算的函数——正文得等结果回来。 */
  async function run(what: () => Promise<unknown>, done: string | (() => string)) {
    if (busy) return false;
    busy = true;
    error = "";
    try {
      await what();
      pushToast(typeof done === "function" ? done() : done, { kind: "success" });
      return true;
    } catch (e) {
      error = errorMessage(e);
      return false;
    } finally {
      busy = false;
    }
  }

  async function save() {
    if (blockingHint) {
      error = blockingHint;
      return;
    }
    const label = name.trim();
    if (drafting) {
      await run(async () => {
        const created = await characterPresetsApi.create({ name: label, text });
        characterPresets.update((list) => [...list, created]);
        drafting = false;
        selectedId = created.id;
        fill(created);
      }, "已建好「" + label + "」");
      return;
    }
    const preset = selected;
    if (!preset) return;
    await run(async () => {
      const saved = await characterPresetsApi.update(preset.id, { name: label, text });
      characterPresets.update((list) => list.map((item) => (item.id === saved.id ? saved : item)));
      fill(saved);
    }, "已保存「" + label + "」");
  }

  async function markDefault() {
    const preset = selected;
    if (!preset) return;
    const label = preset.name;
    await run(async () => {
      await choosePresetAsDefault(preset.id);
    }, "「" + label + "」现在是那颗钮菜单里亮着的那一条");
  }

  /** 删是两步：第一下只把按钮变成「确认删除」。自己写的预设删了就没了，不该一次点没。 */
  async function remove() {
    const preset = selected;
    if (!preset) return;
    if (!confirmDelete) {
      confirmDelete = true;
      return;
    }
    const label = preset.name;
    await run(async () => {
      await characterPresetsApi.remove(preset.id);
      const rest = $characterPresets.filter((item) => item.id !== preset.id);
      characterPresets.set(rest);
      // 后端在删掉默认那条时把默认交给了剩下的第一条，这边跟着回读一次，别自己猜
      const list = await loadCharacterPresets(true);
      const next = list.items.find((item) => item.id === list.default_id) ?? null;
      selectedId = next?.id ?? null;
      drafting = false;
      fill(next);
    }, "已删除「" + label + "」");
  }

  async function importFile() {
    // 名字要等请求回来才有：把「已导入「+名字+」」直接写在 run 的传参上，等于在发请求
    // 之前就去读那个还没到的返回值——ReferenceError 一抛，这颗钮按下去半点反应都没有。
    let label = "";
    await run(async () => {
      const res = await characterPresetsApi.importFile();
      characterPresets.update((list) => [...list, res.imported]);
      drafting = false;
      selectedId = res.imported.id;
      fill(res.imported);
      label = res.imported.name;
    }, () => "已导入「" + label + "」");
  }
</script>

{#if open}
  <div class="cp-scrim" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="cp" role="dialog" aria-modal="true" aria-label="预设提示词" tabindex="-1" use:modalFocus>
      <header class="cp-head">
        <div class="cp-heading">
          <h2>预设提示词</h2>
          <p class="cp-sub">点「预设提示词」会开一屏清单，挑一条整句填进提示词框；清单里亮着的那一条，就是这里打了「默认」标记的那一条。</p>
        </div>
        <button class="cp-x" aria-label="关闭" onclick={onClose}><Icon name="x" size={16} /></button>
      </header>

      <div class="cp-body">
        <div class="cp-side">
          <div class="cp-side-actions">
            <button class="cp-btn is-lead" disabled={busy} onclick={startDraft}><Icon name="plus" size={12} />新建预设</button>
            <button class="cp-btn" disabled={busy || !$characterPresetFilePath} title={$characterPresetFilePath || "后端还没说该导入哪份文件"}
              onclick={() => void importFile()}><Icon name="folder" size={12} />从文件导入</button>
          </div>
          <div class="cp-list" role="listbox" aria-label="预设清单">
            {#each items as item (item.id)}
              <button class="cp-item" class:is-on={!drafting && item.id === selectedId} role="option"
                aria-selected={!drafting && item.id === selectedId} onclick={() => pick(item)}>
                <span class="cp-item-name">{item.name}</span>
                <span class="cp-tags">
                  {#if $characterPresetDefaultId === item.id}<i class="cp-tag is-default">默认</i>{/if}
                  <i class="cp-tag">{presetSizeLabel(item.text)}</i>
                  {#if item.source === "file"}<i class="cp-tag">导入</i>{/if}
                </span>
              </button>
            {:else}
              <p class="cp-hint">还没有预设。新建一条，或者从原来那份 txt 导进来。</p>
            {/each}
          </div>
        </div>

        <div class="cp-edit">
          {#if drafting || selected}
            <label class="cp-field">
              <span class="cp-label">名字</span>
              <input class="cp-input" maxlength={PRESET_NAME_MAX} bind:value={name} aria-label="预设名字"
                placeholder="比如「三宫格设定」" />
            </label>

            <label class="cp-field cp-field-grow">
              <span class="cp-label">
                提示词正文
                <span class="cp-count">{presetSizeLabel(text)}</span>
              </span>
              <textarea class="cp-text" rows="12" bind:value={text} aria-label="预设正文"
                placeholder="点「预设提示词」挑中时，原样填进提示词框的那段话"></textarea>
            </label>

            <div class="cp-actions">
              <button class="cp-btn is-lead" disabled={!canSave || Boolean(blockingHint)} title={blockingHint || saveLabel}
                onclick={() => void save()}>{saveLabel}</button>
              {#if selected && $characterPresetDefaultId !== selected.id}
                <button class="cp-btn" disabled={busy} onclick={() => void markDefault()}>设为默认</button>
              {/if}
              {#if selected}
                <button class="cp-btn is-danger" disabled={busy} onclick={() => void remove()}>
                  {confirmDelete ? "确认删除" : "删除这条"}
                </button>
              {/if}
              {#if drafting}
                <button class="cp-btn" disabled={busy} onclick={() => {
                  drafting = false;
                  selectedId = $characterPresetDefaultId ?? items[0]?.id ?? null;
                  fill(items.find((item) => item.id === selectedId) ?? null);
                }}>取消</button>
              {/if}
            </div>

            <p class="cp-foot">
              {#if $characterPresetFilePath}
                「从文件导入」读的是这份：{$characterPresetFilePath}。导入是新增一条，不盖掉已有的。
              {:else}
                后端还没配上要导入的文件；在这里新建一条也一样能用。
              {/if}
            </p>
          {:else}
            <p class="cp-hint">左边挑一条来改，或者按「新建预设」写一条。</p>
          {/if}
          <!-- 错话不许只挂在「有东西可选」那一格里：清单没拉回来时 selected 正好是空的，
               而那恰恰是最该把这句原话给人看的时刻。 -->
          {#if error}<p class="cp-error" role="alert">{error}</p>{/if}
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .cp-scrim {
    position: fixed; inset: var(--desktop-titlebar-height, 0px) 0 0; z-index: 96;
    display: flex; align-items: center; justify-content: center; padding: var(--sp-6);
    background: var(--shade-2);
    -webkit-backdrop-filter: blur(20px) saturate(110%); backdrop-filter: blur(20px) saturate(110%);
  }
  .cp {
    display: flex; flex-direction: column; gap: var(--sp-3); width: 820px; max-width: 96vw; max-height: 92vh;
    padding: var(--sp-4); border: 1px solid var(--line-strong); border-radius: var(--r-3);
    background: var(--ink-1); color: var(--text-1); box-shadow: 0 22px 90px var(--shade-2);
    font-size: var(--fs-sm); line-height: var(--lh-ui);
  }
  .cp-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-3); }
  .cp-heading { display: flex; flex-direction: column; gap: var(--sp-1); min-width: 0; }
  .cp-head h2 { margin: 0; font-size: var(--fs-md); font-weight: 600; line-height: var(--lh-label); }
  .cp-sub { margin: 0; color: var(--text-3); font-size: var(--fs-xs); line-height: var(--lh-ui); }
  .cp-x {
    display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; flex: none;
    padding: 0; border: 1px solid var(--line); border-radius: var(--r-1); background: transparent;
    color: var(--text-2); cursor: pointer;
  }
  .cp-x:hover { background: var(--ink-4); color: var(--text-1); }

  .cp-body { display: flex; gap: var(--sp-3); min-height: 0; flex: 1; }
  .cp-side { display: flex; flex-direction: column; gap: var(--sp-2); flex: none; width: 216px; }
  .cp-side-actions { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
  .cp-side-actions .cp-btn { flex: 1 1 calc(50% - var(--sp-1)); justify-content: center; }
  .cp-list {
    display: flex; flex-direction: column; gap: var(--sp-05); flex: 1; min-height: 160px; overflow-y: auto;
    padding: var(--sp-1); border: 1px solid var(--line); border-radius: var(--r-2); background: var(--ink-2);
  }
  .cp-item {
    display: flex; flex-direction: column; gap: var(--sp-1); align-items: flex-start; width: 100%;
    padding: var(--sp-2); border: 0; border-radius: var(--r-1); background: transparent;
    color: var(--text-2); text-align: left; cursor: pointer;
  }
  .cp-item:hover { background: var(--raise-1); color: var(--text-1); }
  .cp-item.is-on { background: var(--ink-3); color: var(--text-1); }
  .cp-item-name { font-size: var(--fs-sm); line-height: var(--lh-label); }
  .cp-tags { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
  .cp-tag {
    padding: 1px var(--sp-2); border-radius: var(--r-pill); background: var(--raise-2);
    color: var(--text-3); font-size: var(--fs-2xs); font-style: normal; line-height: var(--lh-label);
  }
  .cp-tag.is-default { background: rgb(var(--accent-rgb) / 16%); color: var(--accent-strong); }

  .cp-edit {
    display: flex; flex: 1; flex-direction: column; gap: var(--sp-2); min-width: 0; min-height: 0;
    padding: var(--sp-3); border: 1px solid var(--line); border-radius: var(--r-2); background: var(--ink-2);
  }
  .cp-field { display: flex; flex-direction: column; gap: var(--sp-1); min-height: 0; }
  .cp-field-grow { flex: 1; }
  .cp-label { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-2); color: var(--text-2); font-size: var(--fs-xs); line-height: var(--lh-label); }
  .cp-count { color: var(--text-3); font-size: var(--fs-2xs); font-variant-numeric: tabular-nums; }
  .cp-input, .cp-text {
    width: 100%; padding: var(--sp-2); border: 1px solid var(--line); border-radius: var(--r-1);
    background: var(--ink-1); color: var(--text-1);
    font-family: var(--font-sans); font-size: var(--fs-sm); line-height: var(--lh-read);
  }
  .cp-input { min-height: var(--ctl-md); }
  .cp-text { flex: 1; min-height: 200px; resize: none; overflow-y: auto; }
  .cp-input:focus-visible, .cp-text:focus-visible { outline: 1px solid var(--accent-strong); outline-offset: 1px; }

  .cp-actions { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
  .cp-btn {
    display: inline-flex; align-items: center; gap: var(--sp-1); min-height: var(--ctl-sm);
    padding: var(--sp-1) var(--sp-3); border: 1px solid var(--line); border-radius: var(--r-1);
    background: var(--ink-3); color: var(--text-2);
    font-family: var(--font-sans); font-size: var(--fs-xs); line-height: var(--lh-label); font-weight: 500;
    cursor: pointer;
  }
  .cp-btn:hover:not(:disabled) { background: var(--raise-2); color: var(--text-1); }
  .cp-btn:disabled { opacity: .5; cursor: default; }
  /* 「建这一条 / 保存修改」是这一屏唯一的关键动作：走品牌色实心，长相同弹窗里那几颗主按钮。 */
  .cp-btn.is-lead {
    border-color: rgb(var(--accent-rgb) / 45%); background: rgb(var(--accent-rgb) / 18%);
    color: var(--accent-strong);
  }
  .cp-btn.is-danger { color: var(--danger); }

  .cp-error { margin: 0; color: var(--danger); font-size: var(--fs-xs); line-height: var(--lh-ui); }
  .cp-hint { margin: 0; color: var(--text-3); font-size: var(--fs-xs); line-height: var(--lh-ui); }
  .cp-foot { margin: 0; color: var(--text-3); font-size: var(--fs-2xs); line-height: var(--lh-ui); word-break: break-all; }
</style>

