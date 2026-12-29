<script lang="ts">
  import { tick } from 'svelte';
  export type ContextMenuItem =
    | { kind?: "item"; label: string; danger?: boolean; active?: boolean; onClick?: () => void | Promise<void>; disabled?: boolean; children?: ContextMenuItem[]; hint?: string }
    | { kind: "sep" };
  /**
   * `right` 给的是「面板右沿要贴住的视口横坐标」，给了它就不再看 `x`；
   * `compact` 让面板按内容收宽。这两个是给卡片角标那种两三项的小菜单用的，
   * 其余菜单一个都不传，照旧固定宽、左上角定位。
   */
  let { open = $bindable(), x = 0, y, items, compact = false, right = undefined }:
    { open: boolean; x?: number; y: number; items: ContextMenuItem[]; compact?: boolean; right?: number } = $props();
  let host: HTMLDivElement = $state()!;
  type Panel = { items: ContextMenuItem[]; x: number; y: number; label?: string; right?: number; compact?: boolean };
  let branches = $state<Panel[]>([]);
  let panels = $derived<Panel[]>([{ items, x, y, right, compact }, ...branches]);
  $effect(() => { open; x; y; right; items; branches = []; });
  function close() { open = false; branches = []; }
  function place(node: HTMLElement, panel: Panel) {
    function adjust(p: Panel) {
      const rect = node.getBoundingClientRect();
      if (p.right != null) {
        // 定右沿而不是定左边：窄面板的宽是内容撑出来的，靠 left 定位就得先量宽度，
        // 量到的还是上一帧那一下的值；直接交给浏览器算右沿，对齐卡片右边这件事就不会漂。
        node.style.left = 'auto';
        node.style.right = `${Math.max(4, window.innerWidth - Math.min(p.right, window.innerWidth - 4))}px`;
      } else {
        node.style.right = 'auto';
        node.style.left = `${Math.max(4, Math.min(p.x, window.innerWidth - rect.width - 4))}px`;
      }
      node.style.top = `${Math.max(4, Math.min(p.y, window.innerHeight - rect.height - 4))}px`;
    }
    adjust(panel);
    return { update: adjust };
  }
  function expand(it: ContextMenuItem, level: number, button: HTMLElement) {
    branches = branches.slice(0, level);
    if (it.kind === 'sep' || it.disabled || !it.children?.length) return;
    const rect = button.getBoundingClientRect();
    branches = [...branches, { label: it.label, items: it.children, x: rect.right + 1 + 184 > window.innerWidth ? rect.left - 185 : rect.right + 1, y: rect.top - 4 }];
  }
  async function pick(it: ContextMenuItem, level: number, button: HTMLElement) {
    if (it.kind === 'sep' || it.disabled) return;
    if (!it.onClick) { expand(it, level, button); return; }
    close();
    await it.onClick();
  }
  async function key(e: KeyboardEvent, it: ContextMenuItem, level: number) {
    const button = e.currentTarget as HTMLElement;
    if (e.key === 'ArrowRight' && it.kind !== 'sep' && it.children?.length) {
      e.preventDefault(); expand(it, level, button); await tick();
      host.querySelectorAll<HTMLElement>('[role="menu"]')[level + 1]?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    } else if (e.key === 'ArrowLeft' && level > 0) {
      e.preventDefault(); branches = branches.slice(0, level - 1);
      host.querySelectorAll<HTMLElement>('[role="menu"]')[level - 1]?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const buttons = [...button.parentElement!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      buttons[(buttons.indexOf(button as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    }
  }
</script>
<svelte:window onclick={(e) => { if (open && !host?.contains(e.target as Node)) close(); }} onkeydown={(e) => { if (open && e.key === 'Escape') { e.preventDefault(); close(); } }} onresize={close} />
{#if open}
  <div bind:this={host}>
    {#each panels as panel, level (level)}
      <div class="context-menu" class:context-menu--compact={panel.compact} role="menu" use:place={panel}>
        {#each panel.items as it, i (i)}
          {#if it.kind === 'sep'}<div class="separator" role="separator"></div>
          {:else}
            <button class="ctx-item" class:danger={it.danger} class:active={it.active} disabled={it.disabled} role="menuitem" title={it.hint || it.label}
              aria-haspopup={it.children?.length ? 'menu' : undefined}
              aria-expanded={it.children?.length ? branches[level]?.label === it.label : undefined}
              onpointerenter={(e) => expand(it, level, e.currentTarget)}
              onkeydown={(e) => key(e, it, level)}
              onclick={(e) => pick(it, level, e.currentTarget)}>
              <span>{it.label}</span>{#if it.children?.length}<span aria-hidden="true">›</span>{/if}
            </button>
          {/if}
        {/each}
      </div>
    {/each}
  </div>
{/if}
<style>
  .context-menu { position: fixed; z-index: 100; width: 184px; max-width: calc(100vw - 8px); max-height: calc(100vh - 8px); overflow-y: auto; padding: var(--sp-1); border: 1px solid var(--line-strong); border-radius: var(--r-1); background: var(--ink-2); box-shadow: 0 8px 28px var(--shade-2); font-size: var(--fs-xs); font-family: var(--font-sans); }
  /* 卡片角标那种两三项的小菜单按内容收宽。固定 184 是给动辄七八项的右键菜单对齐用的，
     摊在两行四字的菜单上，右半截全是空白（苏醒 2026-12-01 点名）。挂在它后面的同类选择器才赢得过上面那条。 */
  .context-menu.context-menu--compact { width: max-content; }
  .ctx-item { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); width: 100%; padding: var(--sp-2) var(--sp-2); text-align: left; color: var(--text-1); border: 0; border-radius: var(--r-1); background: transparent; cursor: pointer; }
  .ctx-item span:first-child { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .ctx-item:hover, .ctx-item:focus-visible, .ctx-item[aria-expanded="true"] { background: var(--ink-4); outline: none; }
  .ctx-item:disabled { opacity: .45; cursor: default; }
  /* 当前选中那一条：只把字点亮，不画勾——勾是菜单项前面的噪音，字色已经足够说「是这条」。 */
  .ctx-item.active { color: var(--accent-text); font-weight: 600; }
  .danger { color: var(--danger-text); } .separator { border-top: 1px solid var(--line-strong); margin: var(--sp-1) var(--sp-05); }
</style>
