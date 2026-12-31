<script lang="ts">
  /**
   * 类型过滤：**单选**，这一屏看哪一类就看它。
   *
   * 出现条件：统一流（scope === 'all'），或者选了任意文件夹（来源目录 / 我的文件夹都算）。
   * 老规矩是只在 scope === 'all' 出现，理由是「同屏不该有两套类型控件」；代价是侧栏
   * 停在「全部图片」时点开自己的文件夹，菜单整条消失，同一个文件夹有时有、有时没有
   * （2026-11-11 苏醒：只要选了文件夹，菜单就得在）。现在文件夹视图一定带菜单，
   * 只有「没选文件夹的纯全库口径」才继续让位给侧栏那五行。
   * 高亮读 activeKind（不是 kindFilter）：混合态下网格由口径决定，菜单得跟着网格走。
   * 再点已选中的那一类不取消：空过滤没有意义。
   * 出现条件写在 stores 的 typeChipsVisible，不写在这里 —— Feed 窄窗口让位也要读同一份。
   */
  import Icon from "./Icon.svelte";
  import { activeKind, feedCounts, selectKind, typeChipsVisible } from "../lib/stores";
  import type { ItemKind } from "../lib/types";

  type Choice = ItemKind | "all";
  const chips: { kind: Choice; label: string; icon: string }[] = [
    { kind: "all", label: "全部", icon: "home" },
    { kind: "image", label: "图片", icon: "image" },
    { kind: "video", label: "视频", icon: "video" },
    { kind: "audio", label: "音频", icon: "music" },
    { kind: "text", label: "文本", icon: "text" },
  ];

  function onCount(kind: Choice): number {
    const counts = $feedCounts;
    if (kind === "all") return counts.image + counts.video + counts.audio + counts.text;
    return counts[kind];
  }

  function titleFor(kind: Choice, label: string): string {
    return kind === "all" ? "显示全部类型" : `只看${label}`;
  }
</script>

{#if $typeChipsVisible}
  <nav class="type-chips" aria-label="素材类型过滤">
    {#each chips as chip (chip.kind)}
      {@const on = $activeKind === chip.kind}
      <button
        class="chip"
        class:on={on}
        type="button"
        aria-pressed={on}
        aria-label={titleFor(chip.kind, chip.label)}
        title={titleFor(chip.kind, chip.label)}
        onclick={() => selectKind(chip.kind)}
      >
        <Icon name={chip.icon} size={12} />
        <span class="label sr-only">{chip.label}</span>
        <span class="n">{onCount(chip.kind).toLocaleString("en-US")}</span>
      </button>
    {/each}
  </nav>
{/if}

<style>
  /* 分段控件（方案 3 · 2026-11-06）：五颗原来是散着的小胶囊，读起来像五个
     各自独立的按钮，看不出「这是同一组里选一个」。收进一条轨道之后，
     单选语义写在形状上，不用靠颜色去猜。
     选中仍然是品牌红的一层薄底 + 一圈同色细描边，跟侧栏当前项同一套语言。
     flex-wrap 必须留着：窄屏时 chips 自己换行，而不是撑破工具栏被详情面板裁掉。 */
  .type-chips {
    display: inline-flex;
    flex-wrap: wrap;
    gap: var(--sp-05);
    min-width: 0;
    padding: var(--sp-05);
    border: 1px solid var(--line);
    border-radius: var(--r-1);
    background: var(--ink-2);
  }
  /* 这一排是读出，不是正文：没选中的那几颗退到 --text-3（压在轨道底 --ink-2 上是 4.9:1，
     正好落在 §3.1 说的那块地板上）。原先常态是 --text-2，图标那半 6.5:1，整排在顶栏里
     和标题一样亮，主次是倒的（2026-12-30 苏醒：「字体再统一暗一点，这样有主次」）。
     选中的那一颗留在 --text-1，暗不下去了：它压在自己那层 14% 红淡底上，浅色身换 --text-2
     门禁量到 4.44:1（按真压在 --ink-2 上算还要低，4.19:1），palette-contrast-pairs 当场点名。
     它是「当前在看哪一类」的读出，也是侧栏当前项同一套语言，再暗就不合格也不成体系；
     要让它也退一档，得先把那颗淡底改薄 —— 那是选中长相的改动，得他点头，本轮没动。 */
  .chip {
    display: inline-flex; align-items: center; gap: var(--sp-1); height: 24px; padding: 0 var(--sp-2);
    border: 0; border-radius: var(--r-0); background: transparent; color: var(--text-3);
    font-size: var(--fs-2xs); cursor: pointer; white-space: nowrap;
    transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
  }
  .chip:hover, .chip:focus-visible { background: var(--raise-2); color: var(--text-1); }
  .chip.on {
    background: rgb(var(--accent-rgb) / 14%);
    color: var(--text-1);
    box-shadow: inset 0 0 0 1px rgb(var(--accent-rgb) / 38%);
  }
  /* 数字不再单独压 opacity：老写法把 --text-2 压到实测 3.9:1（低于 4.5 的正文地板），
     而同一颗里的图标还是 6.5:1 —— 一颗 chip 里两种深浅，谁都不像主导，淡的还不是该淡的那半。
     现在一颗 chip 一个颜色，深浅只从 token 走，不再靠透明度现场搓。 */
  .chip .n { font-variant-numeric: tabular-nums; }
  @media (prefers-reduced-motion: reduce) {
    .chip { transition: none; }
  }
</style>
