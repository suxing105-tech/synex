<!--
  预设提示词的管理弹窗：左边挑一条，右边改它。挂在「预设提示词」那颗钮的下拉菜单末尾。

  为什么不做成设置页里的一个分组：入口和那颗钮是同一件事——人是在「刚选好参考图、想换个
  设定说法」的那一刻想到要改预设的。绕回设置页再翻一组，大概率就没人改了（同技能弹窗）。

  正文为什么不在这里替他预填一段示例：那是会被他忘记改掉的废话，而它下一次会跟着那颗钮
  一起进提示词框。所以「新建」开的是一个还没落库的草稿，他不点「建这一条」库里就没有它。

  底部那一行为什么是「左边绑比例、右边写库」（2026-12-28 苏醒：「把删除和保存放在右边，
  左边新增一个绑定尺寸比例的按钮」）：左边那颗挑的是这条预设的另一个属性，和名字、正文
  是同一层的东西；右边三颗才是「对这一条做点什么」。两组分开，手就知道自己在改设置还是在存盘。
-->
<script lang="ts">
  import { modalFocus } from "../lib/modal-focus";
  import { errorMessage } from "../lib/reverse-prompts";
  import { pushToast } from "../lib/toast";
  import Icon from "./Icon.svelte";
  import {
    PRESET_IMPORT_ACCEPT,
    characterPresetDefaultId,
    characterPresetFilePath,
    characterPresets,
    characterPresetsApi,
    choosePresetAsDefault,
    loadCharacterPresets,
    presetFileError,
    presetFilePayload,
    presetNameError,
    presetRatioLabel,
    presetRatioOf,
    presetSizeLabel,
    presetTextError,
    presetToInsert,
    PRESET_NAME_MAX,
    PRESET_RATIO_CHOICES,
    PRESET_RATIO_FALLBACK,
    PRESET_RATIO_NONE,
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
  /** 这一条绑的出图比例，空串＝不绑定。跟着左边挑的那条走，草稿则从 4:3 起。 */
  let ratioValue = $state(PRESET_RATIO_FALLBACK);
  let ratioMenu = $state(false);
  let bindEl: HTMLDivElement = $state()!;
  let busy = $state(false);
  /** 「从文件导入」那颗后面挂着的隐藏文件框：外观归那颗钮，这个只负责开系统对话框。 */
  let fileEl = $state<HTMLInputElement | null>(null);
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
  const ratioLabel = $derived(presetRatioLabel(ratioValue));
  const ratioHint = $derived(
    "挑「" + (selected?.name ?? "这一条") + "」时，把出图比例切到哪一档。\n"
      + "选到这份工作流没有的那一档就什么都不动；不绑定则一直用你自己在参数里挑的那一档。",
  );
  const blockingHint = $derived(nameHint || textHint);

  function fill(preset: CharacterPreset | null) {
    name = preset?.name ?? "";
    text = preset?.text ?? "";
    ratioValue = presetRatioOf(preset);
    ratioMenu = false;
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
    // 新建的那条从 4:3 起：与后端表里的 DEFAULT 同一个数，两边不各挑一个
    ratioValue = PRESET_RATIO_FALLBACK;
    ratioMenu = false;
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
        const created = await characterPresetsApi.create({ name: label, text, ratio: ratioValue });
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

  /**
   * 换绑定的那一档。已经落库的那一条当场就存——这是一次选择，不是半句话，
   * 和「设为默认」同一个手感；还没落库的草稿只改本地，跟着「建这一条」一起交。
   *
   * 存完不 fill(saved)：那会把他在名字格子里刚打的字冲掉。这一格改的是 ratio，
   * 只把清单里那一行的 ratio 换掉就够了。
   */
  async function bindRatio(ratio: string) {
    const preset = selected;
    const before = ratioValue;
    ratioValue = ratio;
    ratioMenu = false;
    if (!preset || before === ratio) return;
    const label = preset.name;
    const ok = await run(async () => {
      const saved = await characterPresetsApi.update(preset.id, { ratio });
      characterPresets.update((list) => list.map((item) => (item.id === saved.id ? saved : item)));
    }, () => "「" + label + "」" + (ratio ? "出图比例绑定为 " + ratio : "不再绑定出图比例"));
    if (!ok) ratioValue = before;
  }

  /** 开合下拉。stopPropagation 是给「点外面就关」那颗监听用的，不然刚开就被同一次点击关掉。 */
  function toggleRatioMenu(event: MouseEvent) {
    event.stopPropagation();
    ratioMenu = !ratioMenu;
  }

  // 开着的时候点哪儿都收起来；点按钮自己那一颗由上面那句管，不在这里抢。
  $effect(() => {
    if (!ratioMenu) return;
    const onDown = (event: MouseEvent) => {
      if (bindEl?.contains(event.target as Node)) return;
      ratioMenu = false;
    };
    window.addEventListener("click", onDown, true);
    return () => window.removeEventListener("click", onDown, true);
  });

  /** Esc 只收这一层，并且挡住它：不挡住的话，外面再次创作弹窗那句会连着把整屏一起关掉。 */
  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !ratioMenu) return;
    e.preventDefault();
    e.stopPropagation();
    ratioMenu = false;
  }

  /** 上下键在档位之间走：Tab 已经被 modalFocus 锁在这一屏里，菜单里再加一圈不用另写监听。 */
  function onRatioKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button")];
    const at = items.indexOf(e.target as HTMLButtonElement);
    if (at < 0) return;
    e.preventDefault();
    items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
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

  /** 点开系统文件框。忙的时候不许再开一屏：上一趟还没交完，第二下的结果会插在中间。 */
  function pickFiles() {
    if (busy) return;
    void fileEl?.click();
  }

  /**
   * 他挑的那几份 txt / md → 一条一条导进来（2026-12-28 苏醒：「从文件导入，能直接可以在
   * 本地找 txt 文件或者 md 文件吗」）。一次挑几份就导几份——F 盘那一叠设定文件是一次挑完
   * 还是分五次点，差的是他五次的手。
   *
   * 一份坏了不中断剩下的：五份里第三份是空文件，那是一句「第三份没内容」，不该把后面两份
   * 也扣住。只报第一个问题，第五句同样的错叠在一行里读不成话。
   */
  async function onPick(event: Event) {
    const input = event.target as HTMLInputElement;
    // 先清框：同一份文件连着挑两次，值没变就不会再触发 change，第二下看着像没反应
    const files = [...(input.files ?? [])];
    input.value = "";
    if (!files.length || busy) return;
    busy = true;
    error = "";
    const names: string[] = [];
    let failed = "";
    for (const file of files) {
      const bad = presetFileError(file.name);
      if (bad) {
        failed = failed || file.name + "：" + bad;
        continue;
      }
      try {
        const res = await characterPresetsApi.importPicked(await presetFilePayload(file));
        characterPresets.update((list) => [...list, res.imported]);
        drafting = false;
        selectedId = res.imported.id;
        fill(res.imported);
        names.push(res.imported.name);
      } catch (e) {
        failed = failed || file.name + "：" + errorMessage(e);
      }
    }
    busy = false;
    if (names.length) {
      pushToast("已导入" + names.map((label) => "「" + label + "」").join(""), { kind: "success" });
    }
    // 错话挂在弹窗里那一行，不挤进小条：小条几秒就走，而他得知道是哪一份没导进来
    error = failed;
  }
</script>

{#if open}
  <div class="cp-scrim" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="cp" role="dialog" aria-modal="true" aria-label="预设提示词" tabindex="-1" use:modalFocus
      onkeydown={onKey}>
      <header class="cp-head">
        <div class="cp-heading">
          <h2>预设提示词</h2>
          <p class="cp-sub">点那颗钮开一屏清单，挑一条整句填进提示词框，钮上跟着写下挑中的那一条的名字；清单里亮着的那一条，就是这里打了「默认」标记的那一条。</p>
        </div>
        <button class="cp-x" aria-label="关闭" onclick={onClose}><Icon name="x" size={16} /></button>
      </header>

      <div class="cp-body">
        <div class="cp-side">
          <div class="cp-side-actions">
            <button class="cp-btn is-lead" disabled={busy} onclick={startDraft}><Icon name="plus" size={12} />新建预设</button>
            <button class="cp-btn" disabled={busy} title="挑本机任意 txt / md，导成一条新预设（可以一次挑几份）"
              onclick={pickFiles}><Icon name="folder" size={12} />从文件导入</button>
            <input bind:this={fileEl} class="cp-file" type="file" accept={PRESET_IMPORT_ACCEPT} multiple
              aria-label="选择要导入的 txt 或 md 文件" onchange={(e) => void onPick(e)} />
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
              <p class="cp-hint">还没有预设。新建一条，或者从本机挑一份 txt / md 导进来。</p>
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
              <!-- 左边这颗：挑这条预设时把出图比例切到哪一档（2026-12-28 苏醒：「新增一个绑定
                   尺寸比例的按钮，按钮下拉可以选不同比例绑定」）。下拉往上长——这颗在整屏最底下，
                   往下开就出屏了。 -->
              <div class="cp-bind" bind:this={bindEl}>
                <button class="cp-btn" disabled={busy} aria-haspopup="menu" aria-expanded={ratioMenu}
                  title={ratioHint} onclick={toggleRatioMenu}>{ratioLabel}<Icon name="chevron-down" size={12} /></button>
                {#if ratioMenu}
                  <div class="cp-pop" role="menu" tabindex="-1" aria-label="绑定出图比例" onkeydown={onRatioKey}>
                    {#each PRESET_RATIO_CHOICES as choice (choice)}
                      <button class="cp-pop-item" class:is-on={ratioValue === choice} role="menuitem"
                        aria-current={ratioValue === choice} onclick={() => void bindRatio(choice)}>{choice}</button>
                    {/each}
                    <div class="cp-pop-sep" role="separator"></div>
                    <button class="cp-pop-item" class:is-on={ratioValue === PRESET_RATIO_NONE} role="menuitem"
                      aria-current={ratioValue === PRESET_RATIO_NONE}
                      onclick={() => void bindRatio(PRESET_RATIO_NONE)}>不绑定比例</button>
                  </div>
                {/if}
              </div>
              <div class="cp-actions-main">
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
            </div>

            <p class="cp-foot">
              导入是新增一条，不盖掉已有的；挑中的那份只有名字和正文会进库，路径不交。
              {#if $characterPresetFilePath}
                清单上打了「导入」的那条来自：{$characterPresetFilePath}。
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
  /* 抬起面上的第二行小字走 text-2：chip 自己那层抬起（raise-2）已经把地面抬高，text-3 压上去掉到 4.3。 */
  .cp-tag {
    padding: 1px var(--sp-2); border-radius: var(--r-pill); background: var(--raise-2);
    color: var(--text-2); font-size: var(--fs-2xs); font-style: normal; line-height: var(--lh-label);
  }
  .cp-tag.is-default { background: rgb(var(--accent-rgb) / 16%); color: var(--accent-text); }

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

  .cp-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  /* 右边那组靠 margin-left:auto 收过去，而不是给整行加 space-between：窄屏换行时两组各自成排，
     中间不会裂开一道空档。 */
  .cp-file { display: none; }
  .cp-actions-main { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--sp-2); margin-left: auto; }
  .cp-bind { position: relative; }
  /* 浮层用 absolute 不用 fixed：外面那层遮罩带 backdrop-filter，fixed 的后代以它为包含块，
     坐标会整体偏掉一个标题栏的高度。这一格往上没有 overflow:hidden 的祖先，贴着自己长就行。 */
  .cp-pop {
    position: absolute; bottom: calc(100% + var(--sp-1)); left: 0; z-index: 3; min-width: 116px;
    display: flex; flex-direction: column; gap: var(--sp-05); padding: var(--sp-1);
    border: 1px solid var(--line-strong); border-radius: var(--r-2); background: var(--ink-1);
    box-shadow: 0 12px 28px var(--shade-2);
  }
  .cp-pop-item {
    padding: var(--sp-1) var(--sp-2); border: 0; border-radius: var(--r-1); background: transparent;
    color: var(--text-2); font-family: var(--font-sans); font-size: var(--fs-xs);
    line-height: var(--lh-label); font-variant-numeric: tabular-nums; text-align: left; cursor: pointer;
  }
  .cp-pop-item:hover, .cp-pop-item:focus-visible { background: var(--raise-2); color: var(--text-1); outline: none; }
  /* 当前那一档只把字点亮，不画勾（同 ContextMenu 里那条口径）。 */
  .cp-pop-item.is-on { color: var(--accent-text); font-weight: 600; }
  .cp-pop-sep { border-top: 1px solid var(--line); margin: var(--sp-05); }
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
    color: var(--accent-text);
  }
  .cp-btn.is-danger { color: var(--danger-text); }

  .cp-error { margin: 0; color: var(--danger-text); font-size: var(--fs-xs); line-height: var(--lh-ui); }
  .cp-hint { margin: 0; color: var(--text-3); font-size: var(--fs-xs); line-height: var(--lh-ui); }
  .cp-foot { margin: 0; color: var(--text-3); font-size: var(--fs-2xs); line-height: var(--lh-ui); word-break: break-all; }
</style>

