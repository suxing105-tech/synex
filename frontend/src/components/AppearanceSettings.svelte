<script lang="ts">
  /**
   * 设置 · 外观（0.2.67）。
   *
   * 这个组件只做两件事：把当前配置画成可点的控件，以及把人点的东西交给
   * lib/appearance-runtime 那一颗唯一的写入口。它自己不算颜色、不写 <html>、
   * 也不存 localStorage —— 那些都在 appearance.ts / appearance-runtime.ts 里，
   * 两边各算一套的话，设置页显示的数和屏幕上画的数迟早会分家。
   *
   * 一颗控件都不许写字面色值：预览卡的颜色是从 themePresets 的种子读出来的，
   * 所以「预设长什么样」和「选上之后长什么样」天然是同一个来源。
   */
  import {
    defaultAppearance,
    normalizeHexColor,
    parseHexColor,
    themePresets,
    type AppearanceConfig,
    type ColorMode,
    type PaletteName,
    type PaletteSeeds,
    withFont,
    type ThemePreset,
    type CustomFontRef,
  } from "../lib/appearance";
  import { appearanceApi, type AppearanceFont } from "../lib/api";
  import { appearanceConfig, onAppearanceChange, resolvedMode, setAppearance } from "../lib/appearance-runtime";
  import { ensureCustomFont } from "../lib/custom-font";
  import { selectFontFilePath } from "../lib/tauri";
  import { pushToast } from "../lib/toast";
  import SettingsRow from "./SettingsRow.svelte";

  let config = $state<AppearanceConfig>(appearanceConfig());
  /** 现在真正生效的那一身。跟随系统时它由系统决定，这里只是把它读出来给人看。 */
  let mode = $state<PaletteName>(resolvedMode());

  $effect(() => onAppearanceChange((next, resolved) => {
    config = next;
    mode = resolved;
  }));

  const seeds = $derived(config.palettes[mode]);
  const preset = $derived(themePresets.find((entry) => entry.id === config.preset) ?? themePresets[0]);

  const modeCards: { value: ColorMode; label: string; note: string }[] = [
    { value: "system", label: "跟随系统", note: "跟着 Windows 的深色/浅色走" },
    { value: "dark", label: "深色", note: "始终是深色" },
    { value: "light", label: "浅色", note: "始终是浅色" },
  ];

  /**
   * 三个种子色各占一行。写成带类型的常量而不是模板里的数组字面量：
   * 字面量会把 key 推成 string，往下 seeds[row.key] 一路 any，
   * 于是「拼错一个键名」这种错既过不了检查也过不了测试。
   */
  const seedRows: { key: keyof PaletteSeeds; title: string; note: string }[] = [
    { key: "accent", title: "强调色", note: "选中描边、正在用的那一颗、进度与关键操作。文字用的那一档会自动往前景靠，保证读得清。" },
    { key: "bg", title: "背景色", note: "画布那一档，面板、卡片、描边都从它往上派生。" },
    { key: "fg", title: "前景色", note: "正文那一档，次要文字与分隔线从它往下派生。" },
  ];

  function samePalettes(a: Record<PaletteName, PaletteSeeds>, b: Record<PaletteName, PaletteSeeds>) {
    return (["dark", "light"] as PaletteName[]).every(
      (key) => a[key].bg === b[key].bg && a[key].fg === b[key].fg && a[key].accent === b[key].accent,
    );
  }
  /** 这一套预设的种子还是原厂那三份吗。不是就标一句「已修改」，否则人以为换回去就是原样。 */
  const modified = $derived(!samePalettes(config.palettes, preset.palettes));

  function commit(next: Partial<AppearanceConfig>) {
    setAppearance({ ...config, ...next });
  }

  function pickMode(value: ColorMode) {
    commit({ mode: value });
  }

  function pickPreset(entry: ThemePreset) {
    commit({ preset: entry.id, palettes: structuredClone(entry.palettes) });
  }

  function setSeed(key: keyof PaletteSeeds, hex: string) {
    commit({ palettes: { ...config.palettes, [mode]: { ...seeds, [key]: hex } } });
  }

  function resetSeed(key: keyof PaletteSeeds) {
    setSeed(key, preset.palettes[mode][key]);
  }

  /* ---------- 十六进制输入框：草稿与生效值分开 ---------- */

  const seedKeys = ["bg", "fg", "accent"] as const;
  /** 三个框各自的草稿。只有读得出颜色才写进配置，边打字边改画面会让人看不清自己在改什么。 */
  // svelte-ignore state_referenced_locally —— 这里只要初始值：下面那条 $effect 会一直把草稿对齐到配置，
  // 首帧先按当前生效的那一身显示，不至于先空一帧再跳成数值。
  const drafts = $state<Record<keyof PaletteSeeds, string>>({
    bg: seeds.bg,
    fg: seeds.fg,
    accent: seeds.accent,
  });
  /** 配置从别处变了（换预设、重置、另一身被改）就把草稿重新对齐，否则框里显示的是上一套的数。
   *
   * 但草稿自己已经读得出同一个色时不动它：打到 #123 时配置里已经是 #112233 了，
   * 无条件对齐会把框里改成长值，人想接着往下打四五六就打在长值后面。
   * 写入后条件不再成立，这一圈就收住，不会来回打架。 */
  $effect(() => {
    for (const key of seedKeys) {
      if (normalizeHexColor(drafts[key]) === seeds[key]) continue;
      drafts[key] = seeds[key];
    }
  });
  const badSeed = $state<Record<keyof PaletteSeeds, boolean>>({ bg: false, fg: false, accent: false });

  function onHexInput(key: keyof PaletteSeeds, raw: string) {
    drafts[key] = raw;
    const hex = raw.trim();
    if (!parseHexColor(hex)) {
      badSeed[key] = hex.length >= 4;
      return;
    }
    badSeed[key] = false;
    const full = normalizeHexColor(hex);
    if (full !== seeds[key]) setSeed(key, full);
  }

  /* ---------- 本地字体 ---------- */

  let busy = $state(false);
  let fontError = $state("");

  async function chooseFont() {
    if (busy) return;
    busy = true;
    fontError = "";
    const previous = config.font;
    try {
      const path = await selectFontFilePath();
      if (!path) return; // 取消：什么都没发生
      const installed: AppearanceFont = await appearanceApi.installFont(path);
      // 先确认这份字体真的能挂上，再把它写进配置。反过来做的话，
      // 一次加载失败会留下「设置页说已启用、屏幕上还是随包字体」这种最难自查的状态。
      const ref = { id: installed.id, label: installed.label };
      await ensureCustomFont(ref);
      setAppearance(withFont(config, ref));
      if (previous && previous.id !== ref.id) await appearanceApi.deleteFont(previous.id).catch(() => undefined);
      pushToast(`界面字体已换成「${installed.label}」（${installed.format}）`);
    } catch (error) {
      fontError = fontMessage(error);
      pushToast(fontError, { kind: "error", ttl: 5000 });
    } finally {
      busy = false;
    }
  }

  async function clearFont() {
    const gone = config.font;
    if (!gone || busy) return;
    busy = true;
    fontError = "";
    try {
      setAppearance(withFont(config, null));
      // 删文件是收尾，不是前提：删失败只会在数据目录里多留一份没人引用的字体，
      // 而「恢复内置」这个动作本身已经生效了，不该为它报错。
      await appearanceApi.deleteFont(gone.id).catch(() => undefined);
      pushToast(`已恢复随包字体，「${gone.label}」的文件也一并删掉了`);
    } finally {
      busy = false;
    }
  }

  function resetAll() {
    const gone = config.font;
    commit(structuredClone(defaultAppearance));
    fontError = "";
    for (const key of seedKeys) badSeed[key] = false;
    // 配置一清，那串 id 就再没人引用了；文件留在原地，用户和界面都没有能删它的地方。
    if (gone) void appearanceApi.deleteFont(gone.id).catch(() => undefined);
    pushToast("外观已恢复默认：跟随系统、默认深色预设、随包字体");
  }

  function fontMessage(error: unknown): string {
    // 后端那句人话（.ttc 不支持、超过 20MB、文件头对不上）优先，它比这边的兜底准。
    const detail = (error as { detail?: unknown } | null)?.detail;
    if (typeof detail === "string" && detail.trim()) return detail.trim();
    if (error instanceof Error && error.message.trim()) return error.message;
    return "这份字体没能启用，请换一个 .ttf / .otf / .woff / .woff2 再试。";
  }

  /** 预览卡里那一小块的底色：从这身自己的两个种子算出来，不另挑颜色。 */
  const faceOf = (entry: ThemePreset, which: PaletteName) => entry.palettes[which];
</script>

<h4 class="settings-group-label">颜色</h4>
<div class="settings-card">
  <SettingsRow
    title="颜色模式"
    description="深色、浅色，或者跟着 Windows 的深浅色设置走。选了跟随系统，之后在系统设置里改，回到这个窗口就会跟上。"
    top
  >
    {#snippet children()}
      <div class="ap-grid" role="radiogroup" aria-label="颜色模式">
        {#each modeCards as card (card.value)}
          {@const preview = faceOf(preset, card.value === "light" ? "light" : "dark")}
          <button
            type="button"
            role="radio"
            class="ap-card"
            aria-checked={config.mode === card.value}
            onclick={() => pickMode(card.value)}
          >
            {#if card.value === "system"}
              <span class="ap-face ap-face-split">
                <span class="ap-half" style="background:{faceOf(preset, 'dark').bg}">
                  <span class="ap-line" style="background:{faceOf(preset, 'dark').fg}"></span>
                  <span class="ap-dot" style="background:{faceOf(preset, 'dark').accent}"></span>
                </span>
                <span class="ap-half" style="background:{faceOf(preset, 'light').bg}">
                  <span class="ap-line" style="background:{faceOf(preset, 'light').fg}"></span>
                  <span class="ap-dot" style="background:{faceOf(preset, 'light').accent}"></span>
                </span>
              </span>
            {:else}
              <span class="ap-face" style="background:{preview.bg}">
                <span class="ap-line" style="background:{preview.fg}"></span>
                <span class="ap-line ap-line-short" style="background:{preview.fg}"></span>
                <span class="ap-dot" style="background:{preview.accent}"></span>
              </span>
            {/if}
            <span class="ap-card-label">{card.label}</span>
            <span class="ap-card-note">{card.note}</span>
          </button>
        {/each}
      </div>
    {/snippet}
  </SettingsRow>

  <SettingsRow title="当前生效" description="跟随系统时这一行显示现在用的是哪一身；下面三个颜色改的就是这一身。">
    {#snippet control()}
      <span>{mode === "light" ? "浅色" : "深色"}</span>
    {/snippet}
  </SettingsRow>

  <SettingsRow title="高对比度" description="拉开边框和分隔线，并把次要文字提到更费眼的档位。屏幕大、光线亮、或者需要投屏给人看的时候开。">
    {#snippet control()}
      <label class="settings-switch">
        <input type="checkbox" aria-label="启用高对比度" checked={config.highContrast} oninput={(e) => commit({ highContrast: e.currentTarget.checked })} />
        <span class="switch-track"></span>
      </label>
    {/snippet}
  </SettingsRow>
</div>

<h4 class="settings-group-label">主题</h4>
<div class="settings-card">
  <SettingsRow title="主题预设" description="一次换整套颜色。选中之后还能再改里面的三个色，改完会标出「已修改」。" top>
    {#snippet children()}
      <div class="ap-grid" role="radiogroup" aria-label="主题预设">
        {#each themePresets as entry (entry.id)}
          {@const preview = faceOf(entry, mode)}
          <button
            type="button"
            role="radio"
            class="ap-card"
            aria-checked={config.preset === entry.id}
            onclick={() => pickPreset(entry)}
          >
            <span class="ap-face" style="background:{preview.bg}">
              <span class="ap-line" style="background:{preview.fg}"></span>
              <span class="ap-line ap-line-short" style="background:{preview.fg}"></span>
              <span class="ap-dot" style="background:{preview.accent}"></span>
            </span>
            <span class="ap-card-label">
              {entry.label}
              {#if config.preset === entry.id && modified}<span class="ap-chip">已修改</span>{/if}
            </span>
            <span class="ap-card-note">{entry.description}</span>
          </button>
        {/each}
      </div>
    {/snippet}
  </SettingsRow>

  {#each seedRows as row (row.key)}
    <SettingsRow title={row.title} description={row.note}>
      {#snippet control()}
        <div class="ap-color">
          <label class="ap-swatch" style="background:{seeds[row.key]}">
            <input
              type="color"
              class="ap-swatch-input"
              aria-label="{row.title}取色器"
              value={normalizeHexColor(seeds[row.key])}
              oninput={(e) => onHexInput(row.key, e.currentTarget.value)}
            />
          </label>
          <input
            type="text"
            class="ap-hex"
            aria-label="{row.title}十六进制值"
            spellcheck="false"
            maxlength={7}
            value={drafts[row.key]}
            aria-invalid={badSeed[row.key]}
            oninput={(e) => onHexInput(row.key, e.currentTarget.value)}
          />
          <button
            type="button"
            class="setting-button setting-button-ghost"
            aria-label="把{row.title}恢复成{preset.label}的原值"
            disabled={seeds[row.key] === preset.palettes[mode][row.key]}
            onclick={() => resetSeed(row.key)}
          >恢复</button>
        </div>
      {/snippet}
    </SettingsRow>
  {/each}
</div>

<h4 class="settings-group-label">界面字体</h4>
<div class="settings-card">
  <SettingsRow
    title="字体"
    description="默认用随包的 SeekX Sans（中英文都排得开）。也可以挑本机的一份字体当界面字体；只存一份文件进数据目录，换主题、重装都不会再问你要路径。"
    top
  >
    {#snippet control()}
      <span class="ap-font-name" title={config.font?.label ?? "随包 SeekX Sans"}>
        {config.font?.label ?? "随包 SeekX Sans"}
      </span>
    {/snippet}
    {#snippet children()}
      <div class="ap-actions">
        <button type="button" class="setting-button" disabled={busy} onclick={() => void chooseFont()}>
          {busy ? "处理中…" : "选择字体文件…"}
        </button>
        {#if config.font}
          <button type="button" class="setting-button setting-button-ghost" disabled={busy} onclick={() => void clearFont()}>
            恢复随包字体
          </button>
        {/if}
      </div>
      {#if fontError}<p class="ap-error" role="status">{fontError}</p>{/if}
      <p class="settings-hint">一份文件通常只有一个字重，加粗和斜体由系统合成；中文如果掉字，换一份覆盖全的字库。</p>
    {/snippet}
  </SettingsRow>
</div>

<h4 class="settings-group-label">重置</h4>
<div class="settings-card">
  <SettingsRow title="恢复默认外观" description="颜色模式回到跟随系统、主题回到默认深色那套、高对比度关掉、界面字体回到随包那一套。图库里的东西和别的设置都不动。">
    {#snippet control()}
      <button type="button" class="setting-button" onclick={resetAll}>恢复默认外观</button>
    {/snippet}
  </SettingsRow>
</div>

<style>
  /* 预览卡那一排：三档 / 四档同宽，宽度按面板走，不写死。 */
  .ap-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: var(--sp-3);
  }

  .ap-card {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding: var(--sp-2);
    text-align: left;
    cursor: pointer;
    background: var(--ink-1);
    border: 1px solid var(--line-soft);
    border-radius: var(--r-1);
    transition: border-color 0.12s ease, box-shadow 0.12s ease;
  }

  .ap-card:hover {
    border-color: var(--line-strong);
  }

  /* 只有选中才描边：和全站卡片「常态无框、只有选中描边」是同一套语言。
     描边用强调色本体而不是 --accent-text，它是图形不是文字（非文本对比度 3:1 就够）。 */
  .ap-card[aria-checked="true"] {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }

  .ap-card:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* 迷你预览：一条正文、一条短正文、一颗强调点。够看出这一身的关系，不去仿整个界面。 */
  .ap-face {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: var(--sp-1);
    height: 52px;
    padding: var(--sp-2);
    border: 1px solid var(--line-soft);
    border-radius: var(--r-2);
    overflow: hidden;
  }

  .ap-face-split {
    flex-direction: row;
    align-items: stretch;
    gap: var(--sp-1);
    padding: 0;
    border: none;
  }

  .ap-half {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--sp-1);
    padding: var(--sp-2);
    border: 1px solid var(--line-soft);
    border-radius: var(--r-2);
    overflow: hidden;
  }

  .ap-line {
    display: block;
    height: 3px;
    width: 60%;
    border-radius: var(--r-0);
    opacity: 0.9;
  }

  .ap-line-short {
    width: 34%;
  }

  .ap-dot {
    width: 10px;
    height: 10px;
    border-radius: var(--r-circle);
    flex: none;
  }

  .ap-card-label {
    font-size: var(--fs-sm);
    font-weight: 500;
    line-height: var(--lh-label);
    color: var(--text-1);
  }

  .ap-card-note {
    font-size: var(--fs-xs);
    line-height: var(--lh-ui);
    color: var(--text-3);
  }

  .ap-chip {
    margin-left: var(--sp-1);
    padding: 0 var(--sp-1);
    font-size: var(--fs-2xs);
    font-weight: 500;
    line-height: var(--lh-none);
    letter-spacing: var(--track-badge);
    color: var(--text-2);
    background: var(--raise-2);
    border-radius: var(--r-0);
  }

  /* 色块 + 十六进制 + 恢复。色块是给人点的，真正接事件的是压在上面的原生取色框。 */
  .ap-color {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }

  .ap-swatch {
    position: relative;
    display: block;
    width: 28px;
    height: 28px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-1);
    flex: none;
  }

  .ap-swatch-input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    border: none;
    opacity: 0;
    cursor: pointer;
  }

  .ap-swatch:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .ap-hex {
    width: 92px;
    padding: var(--sp-1) var(--sp-2);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: var(--lh-ui);
    color: var(--text-1);
    background: var(--ink-2);
    border: 1px solid var(--line);
    border-radius: var(--r-1);
  }

  .ap-hex[aria-invalid="true"] {
    border-color: var(--danger);
  }

  .ap-font-name {
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-sm);
    color: var(--text-1);
  }

  .ap-actions {
    display: flex;
    gap: var(--sp-2);
  }

  .ap-error {
    margin: 0;
    font-size: var(--fs-xs);
    line-height: var(--lh-read);
    color: var(--danger-text);
  }
</style>