<script lang="ts">
  import Icon from './Icon.svelte';
  import { folderId, scope, switchContent } from '../lib/stores';
  import type { Scope } from '../lib/types';

  let { onexpand }: { onexpand: () => void } = $props();

  // 键位写进悬停提示：Q 与 0 都回「所有素材」，其余沿用多年的单键。
  const entries: { scope: Scope; label: string; keys: string[]; icon: string }[] = [
    { scope: 'all', label: '所有素材', keys: ['0', 'Q'], icon: 'home' },
    { scope: 'image', label: '全部图片', keys: ['I'], icon: 'image' },
    { scope: 'video', label: '所有视频', keys: ['V'], icon: 'video' },
    { scope: 'audio', label: '全部音频', keys: ['A'], icon: 'music' },
    { scope: 'text', label: '全部文本', keys: ['T'], icon: 'text' },
  ];

  function active(next: Scope) {
    return $scope === next && $folderId === null;
  }
</script>

<nav class="collapsed-nav" aria-label="内容导航">
  <button class="expand" title="展开左侧栏" aria-label="展开左侧栏" onclick={onexpand}>
    <Icon name="panel-left-expand" size={20} />
  </button>
  {#each entries as entry (entry.scope)}
    <button
      class:active={active(entry.scope)}
      title={`${entry.label} (${entry.keys.join(' / ')})`}
      aria-label={entry.label}
      aria-keyshortcuts={entry.keys.map((k) => k.toLowerCase()).join(' ')}
      aria-current={active(entry.scope) ? 'page' : undefined}
      onclick={() => switchContent(entry.scope, true)}
    >
      <Icon name={entry.icon} size={20} />
    </button>
  {/each}
</nav>

<style>
  .collapsed-nav { display: flex; flex-direction: column; align-items: center; gap: var(--sp-1); padding-top: var(--sp-2); }
  /* 底框只认 --rail-btn：和同一列底部的「设置 / 更新」同尺寸（App.svelte 那侧引同一个变量）。 */
  button { width: var(--rail-btn); height: var(--rail-btn); display: flex; align-items: center; justify-content: center; border: 0; border-radius: var(--r-1); background: transparent; color: var(--text-3); cursor: pointer; }
  button:hover, button:focus-visible { color: var(--text-1); background: var(--ink-3); }
  button.active { color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.13); }
  button:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
</style>