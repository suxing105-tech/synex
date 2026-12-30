<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { revealLocation } from '../lib/reveal';
  import { subscribeFileDrop } from '../lib/native-drop';
  import { pushToast } from "../lib/toast";
  import { backendUrl } from "../lib/backend-url";
  import { associateTextPaths, folders, folderId, selectFolder, stats, query, tag, scope, switchContent, appBooting } from "../lib/stores";
  import { isTextFilePath } from "../lib/text-reading";
  import { countBreakdown, countFor, formatCount } from "../lib/counts";
  import type { FolderCounts, Scope } from "../lib/types";
  import Icon from "./Icon.svelte";
  import type { FolderNode } from "../lib/types";
  import { foldersApi } from "../lib/api";
  import { addSourceDirectory, directoryBaseName } from "../lib/source-import";
  import { refreshFolders, refreshFeed, refreshStats } from "../lib/stores";

  let sidebarRegion: HTMLDivElement;
  let externalHover = $state(0);
  let importingFolders = $state(false);
  onMount(() => subscribeFileDrop(() => sidebarRegion, count => externalHover = count, async paths => {
    // 文本文件走「关联本地文本」：编辑要写回原文件，不能复制进图库目录。
    const textPaths = paths.filter(isTextFilePath);
    if (textPaths.length) { associateTextPaths.set(textPaths); return; }
    if (importingFolders) return;
    importingFolders = true;
    try {
      const result = await foldersApi.importDirectories(paths);
      await refreshFolders();
      if (result.copied.length) {
        selectFolder(result.copied[0].id);
        await Promise.all([refreshFeed(), refreshStats()]);
        pushToast(`已复制 ${result.copied.length} 个文件夹到我的文件夹（保留原文件）`);
      }
      for (const failure of [...result.failed, ...result.warnings]) {
        pushToast(`${failure.path}：${failure.reason}`, { kind: 'error' });
      }
    } catch (error) {
      pushToast(`文件夹导入失败：${error instanceof Error ? error.message : error}`, { kind: 'error' });
      await Promise.allSettled([refreshFolders(), refreshFeed(), refreshStats()]);
    } finally { importingFolders = false; }
  }));

  let { oncollapse = () => {} }: { oncollapse?: () => void } = $props();

  let addingSource = $state(false);
  let menuFor = $state<number | null>(null);
  let blankMenu = $state(false);
  let menuPos = $state<{ x: number; y: number }>({ x: 0, y: 0 });
  let renameFor = $state<number | null>(null);
  let renameValue = $state("");
  let newFolderFor = $state<{ parent: number | null } | null>(null);
  let newFolderName = $state("");

  function findNode(nodes: FolderNode[], id: number): FolderNode | null {
    for (const n of nodes) {
      if (n.id === id) return n;
      const f = findNode(n.children, id);
      if (f) return f;
    }
    return null;
  }

  let collapsed = $state<Set<number>>(new Set());
  let clickTimer: ReturnType<typeof setTimeout> | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let pressed: { folder: FolderNode; x: number; y: number } | null = null;
  let dragging = $state<FolderNode | null>(null);
  let drop = $state<{ id: number | null; position: "before" | "after" | "inside" | "root" } | null>(null);
  let suppressClick = false;
  let saving = $state(false);

  // 箭头只管展开/收起，名字只管进文件夹（2026-12-30 苏醒：点文件夹名字不许展开）。
  // 这两件事以前挤在同一次点击里：进一个目录必然顺手把它的子树翻一面，侧栏跟着抖，
  // 「只想换个目录看看」都做不到。拆成两个入口，各自只做一件事。
  function pickFolder(f: FolderNode) {
    // 走 selectFolder：进了文件夹就把类型轴交给工具栏菜单，菜单才不会整条消失
    selectFolder(f.id);
  }

  function toggleFolder(f: FolderNode) {
    const next = new Set(collapsed);
    if (next.has(f.id)) next.delete(f.id);
    else next.add(f.id);
    collapsed = next;
  }

  function clickFolder(f: FolderNode, e: MouseEvent) {
    e.stopPropagation();
    if (suppressClick) { suppressClick = false; return; }
    clearTimeout(clickTimer);
    if (e.detail > 1) return;
    clickTimer = setTimeout(() => pickFolder(f), 280);
  }

  function doubleClickFolder(f: FolderNode, e: MouseEvent) {
    e.stopPropagation();
    clearTimeout(clickTimer);
    cancelDrag();
    startRename(f.id, f.name);
  }

  function pressFolder(f: FolderNode, e: PointerEvent) {
    if (e.button !== 0 || saving || (e.target as HTMLElement).closest('button, input')) return;
    cancelDrag();
    suppressClick = false;
    pressed = { folder: f, x: e.clientX, y: e.clientY };
    holdTimer = setTimeout(() => {
      clearTimeout(clickTimer);
      dragging = f;
      suppressClick = true;
      menuFor = null;
    }, 450);
  }

  function pointerMove(e: PointerEvent) {
    if (!pressed) return;
    if (!dragging) {
      if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 8) cancelDrag();
      return;
    }
    e.preventDefault();
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const row = hit?.closest<HTMLElement>('[data-folder-id]');
    const target = row ? findNode($folders, Number(row.dataset.folderId)) : null;
    drop = null;
    if (row && target && target.id !== dragging.id && !findNode(dragging.children, target.id)
        && !!target.is_system === !!dragging.is_system) {
      const rect = row.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / rect.height;
      drop = { id: target.id, position: ratio < .25 ? "before" : ratio >= .75 ? "after" : "inside" };
    }
    const root = hit?.closest<HTMLElement>('[data-folder-root]');
    if (root && (root.dataset.folderRoot === 'system') === !!dragging.is_system) drop = { id: null, position: 'root' };
    const scroller = row?.closest('.folder-scroll');
    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      if (e.clientY < rect.top + 32) scroller.scrollTop -= 12;
      if (e.clientY > rect.bottom - 32) scroller.scrollTop += 12;
    }
  }

  function cancelDrag() {
    clearTimeout(holdTimer);
    pressed = null;
    dragging = null;
    drop = null;
  }

  async function releaseFolder() {
    const source = dragging;
    const target = drop;
    cancelDrag();
    if (!source || !target) return;
    saving = true;
    try {
      await foldersApi.reorder(source.id, target.id, target.position);
      if (target.position === "inside" && target.id !== null) { const next = new Set(collapsed); next.delete(target.id); collapsed = next; }
      await refreshFolders();
    } catch (error) {
      pushToast(`移动失败：${error instanceof Error ? error.message : error}`, { kind: "error" });
    } finally { saving = false; }
  }

  onDestroy(() => { clearTimeout(clickTimer); cancelDrag(); });

  function openMenu(id: number, e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    clearTimeout(clickTimer);
    cancelDrag();
    blankMenu = false;
    if (e.type !== "contextmenu" && menuFor === id) { menuFor = null; return; }
    menuFor = id;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.type === "contextmenu" ? e.clientX : rect.right;
    const y = e.type === "contextmenu" ? e.clientY : rect.bottom;
    menuPos = { x: Math.max(8, Math.min(x, window.innerWidth - 208)),
      y: Math.max(8, Math.min(y, window.innerHeight - 260)) };
  }

  function openBlankMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    clearTimeout(clickTimer);
    cancelDrag();
    menuFor = null;
    blankMenu = true;
    menuPos = {
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 208)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 120)),
    };
  }

  function focusRename(input: HTMLInputElement) {
    void tick().then(() => { if (input.isConnected) { input.focus(); input.select(); } });
  }

  function startRename(id: number, name: string) {
    if (saving) return;
    clearTimeout(clickTimer);
    cancelDrag();
    renameFor = id;
    renameValue = name;
    menuFor = null;
  }

  async function submitRename() {
    if (renameFor === null || saving) return;
    const id = renameFor;
    const name = renameValue.trim();
    if (!name) { pushToast("请输入文件夹名称", { kind: "error" }); return; }
    saving = true;
    try {
      await foldersApi.rename(id, name);
      if (renameFor === id) { renameFor = null; renameValue = ""; }
      await refreshFolders();
    } catch (error) {
      pushToast(`改名失败：${error instanceof Error ? error.message : error}`, { kind: "error" });
    } finally { saving = false; }
  }

  async function move(id: number, direction: "up" | "down") {
    await foldersApi.move(id, direction);
    menuFor = null;
    await refreshFolders();
  }

  async function remove(id: number) {
    const node = findNode($folders, id);
    const msg = `确定要将文件夹「${node?.name}」及其中的所有文件、子文件夹移入回收站吗？\n\n可从系统回收站恢复。\n\n${node?.path || ''}`;
    if (!confirm(msg)) return;
    const containsSelected = (item: FolderNode): boolean => item.id === $folderId || item.children.some(containsSelected);
    const removingSelected = node ? containsSelected(node) : false;
    try {
      await foldersApi.remove(id);
      menuFor = null;
      if (removingSelected) folderId.set(null);
      await refreshFolders();
      await Promise.all([refreshFeed(), refreshStats()]);
    } catch (error) {
      pushToast(`删除失败：${error instanceof Error ? error.message : error}`, { kind: 'error' });
    }
  }

  async function archive(id: number) {
    const node = findNode($folders, id);
    if (!node) return;
    const msg = `归档「${node.name}」？\n\n图库不再显示这个目录和它里面的 ${node.total} 项素材；磁盘上的文件夹与文件都留在原地，标签也留着。\n\n想找回：设置 → 通用 → 已归档目录 → 恢复。\n\n${node.path || ''}`;
    if (!confirm(msg)) return;
    const containsSelected = (item: FolderNode): boolean => item.id === $folderId || item.children.some(containsSelected);
    const hidingSelected = containsSelected(node);
    try {
      const result = await foldersApi.archive(id);
      menuFor = null;
      if (hidingSelected) folderId.set(null);
      await refreshFolders();
      await Promise.all([refreshFeed(), refreshStats()]);
      pushToast(`已归档「${node.name}」· 文件还在磁盘上`, {
        ttl: ARCHIVE_NOTICE_TTL,
        placement: "center",
        icon: "archive",
        actions: [
          { label: "查看", onClick: () => window.dispatchEvent(new Event("open-archived-settings")) },
          { label: "撤销", primary: true, onClick: () => void undoArchive(node.id, node.name) },
        ],
      });
    } catch (error) {
      pushToast(`归档失败：${error instanceof Error ? error.message : error}`, { kind: 'error' });
    }
  }

  /**
   * 归档的反馈只在底部浮 3 秒（查看 = 跳设置的已归档目录，撤销 = 原地恢复）。
   * 侧栏不再常驻一行说明：那行字平时是噪音，出事时又不够醒目。
   */
  const ARCHIVE_NOTICE_TTL = 3000;

  async function undoArchive(id: number, name: string) {
    try {
      await foldersApi.restore(id);
      await refreshFolders();
      await Promise.all([refreshFeed(), refreshStats()]);
      pushToast(`已恢复「${name}」`);
    } catch (error) {
      pushToast(`恢复失败：${error instanceof Error ? error.message : error}`, { kind: "error" });
    }
  }

  async function revealSystemFolder(id: number, path?: string | null) {
    menuFor = null;
    try {
      const via = await revealLocation(path, false, async () => {
        const response = await fetch(backendUrl(`/api/folders/${id}/reveal`), { method: "POST" });
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          throw new Error(result.detail || "打开文件夹失败");
        }
      });
      if (via === "backend") pushToast("已请求打开所在文件夹");
    } catch (error) {
      pushToast(`无法打开所在位置：${error instanceof Error ? error.message : error}`, { kind: "error" });
    }
  }

  function startNew(parent: number | null) {
    menuFor = null;
    blankMenu = false;
    newFolderFor = { parent };
    newFolderName = "新建文件夹";
    if (parent !== null) { const next = new Set(collapsed); next.delete(parent); collapsed = next; }
  }

  async function submitNewFolder() {
    if (!newFolderFor || saving) return;
    const name = newFolderName.trim();
    if (!name) { newFolderFor = null; return; }
    saving = true;
    try {
      const result = await foldersApi.create(name, newFolderFor.parent);
      newFolderFor = null;
      newFolderName = "";
      await refreshFolders();
      selectFolder(result.id);
    } catch (error) {
      pushToast(`创建失败：${error instanceof Error ? error.message : error}`, { kind: "error" });
    } finally { saving = false; }
  }

  // 「+ 添加来源目录」：登记一个本地文件夹并开始监听，原文件留在原地不动。
  // 走的是和首次引导同一个入口（后端把目录接进正在跑的监听器，再扫一遍）。
  async function addSource() {
    if (addingSource) return;
    addingSource = true;
    try {
      const path = await addSourceDirectory();
      if (path) pushToast(`开始监听「${directoryBaseName(path)}」— 来源目录只登记位置，不移动原文件`);
    } catch (error) {
      pushToast(`添加来源目录失败：${error instanceof Error ? error.message : String(error)}`, { kind: "error" });
    } finally { addingSource = false; }
  }

  function closeAll() { menuFor = null; blankMenu = false; }

  // 把 folder 树按 is_system 拆成两份：user / system。
  // 注意：后端 folder_tree() 已经按 parent_id 嵌套好了；这里只是按根节点过滤。
  let userFolders = $derived($folders.filter((f) => !f.is_system));
  let systemFolders = $derived($folders.filter((f) => !!f.is_system));

  // 系统区五行：一行 = 一个 scope。数字只有一个，口径写在分组标题右侧，明细在 hover 里。
  // keys 只用于悬停提示：口径键本身在 lib/content-shortcuts.ts 里硬编码。
  const SYSTEM_ROWS: { scope: Scope; label: string; keys: string[]; icon: string }[] = [
    { scope: "all", label: "所有素材", keys: ["0", "Q"], icon: "home" },
    { scope: "image", label: "全部图片", keys: ["I"], icon: "image" },
    { scope: "video", label: "所有视频", keys: ["V"], icon: "video" },
    { scope: "audio", label: "全部音频", keys: ["A"], icon: "music" },
    { scope: "text", label: "全部文本", keys: ["T"], icon: "text" },
  ];

  let libraryCounts = $derived<FolderCounts>({
    image: $stats.total_images,
    video: $stats.total_videos,
    audio: $stats.total_audio,
    text: $stats.total_texts,
  });

  let systemRows = $derived(
    SYSTEM_ROWS.map((row) => ({
      ...row,
      count: countFor(libraryCounts, row.scope),
      detail: countBreakdown(libraryCounts),
    })),
  );

  function isActiveScope(next: Scope): boolean {
    return $scope === next && $folderId === null;
  }
</script>

<svelte:window onclick={closeAll} onpointermove={pointerMove} onpointerup={releaseFolder}
  onpointercancel={cancelDrag} onblur={cancelDrag}
  onkeydown={(e) => { if (e.key === 'Escape') { renameFor = null; newFolderFor = null; cancelDrag(); closeAll(); } }} />

<div class="px-3 pt-3 pb-2 flex items-center justify-between">
  <h3 class="folder-title">文件夹</h3>
  <button class="collapse-sidebar" onclick={oncollapse} title="收起左侧栏" aria-label="收起左侧栏">
    <Icon name="panel-left-collapse" size={20} />
  </button>
</div>
<div bind:this={sidebarRegion} class:external-hover={externalHover > 0} class="folder-scroll flex-1 overflow-y-auto px-2 pb-3" role="presentation" oncontextmenu={openBlankMenu}>
  {#if externalHover || importingFolders}
    <div class="external-drop-status" role="status">{externalHover > 0 && importingFolders ? '正在复制文件夹及全部内容…' : '松开后复制到我的文件夹（保留原文件）；文本文件将关联原文件'}</div>
  {/if}
  <div class="folder-group-bar">
    <span class="folder-group">系统</span>
  </div>
  {#each systemRows as row (row.scope)}
    <div
      class="folder-item"
      class:active={isActiveScope(row.scope)}
      role="button"
      tabindex="0"
      title={`${row.label} (${row.keys.join(' / ')})`}
      aria-keyshortcuts={row.keys.map((k) => k.toLowerCase()).join(' ')}
      onclick={() => switchContent(row.scope, true)}
      onkeydown={(e) => { if (e.key === "Enter") switchContent(row.scope, true); }}
    >
      <span class="caret-spacer"></span>
      <span class="icon"><Icon name={row.icon} size={14} /></span>
      <span class="label">{row.label}</span>
      <!-- 启动期计数还没回来，显示 0 是假话：压成等待条，尺寸位置都不动 -->
      <span class="count" class:zero={row.count === 0} class:pending={$appBooting} title={row.detail}>{formatCount(row.count)}</span>
    </div>
  {/each}


  <div
    class="folder-group-bar folder-group-rule"
    data-folder-root="system"
    class:root-drop={drop?.position === "root" && !!dragging?.is_system}
  >
    <span class="folder-group">来源目录</span>
    <button
      class="group-add"
      class:quiet={addingSource}
      disabled={addingSource}
      title="添加来源目录：只登记位置并开始监听，不复制也不移动原文件"
      aria-label="添加来源目录"
      onclick={(e) => { e.stopPropagation(); void addSource(); }}
    >
      <Icon name="plus" size={14} />
    </button>
  </div>
  {#if $appBooting}
    <div class="tree-skeleton" role="status" aria-label="目录正在载入">
      {#each { length: 3 } as _, i (i)}<span class="ts-row" style="--i: {i};"></span>{/each}
    </div>
  {:else if systemFolders.length === 0 && !addingSource}
    <div class="text-xs text-muted px-3 pb-2 leading-read">还没有来源目录。点这里右边的 + 选一个文件夹，图库只读取并监听它，原文件留在原地。</div>
  {/if}
  {#each systemFolders as f (f.id)}
    {@render systemFolderItem(f, 0)}
  {/each}

  <div
    class="folder-group-bar folder-group-rule"
    data-folder-root="user"
    class:root-drop={drop?.position === "root" && !dragging?.is_system}
  >
    <span class="folder-group">我的文件夹</span>
    <button
      class="group-add"
      onclick={(e) => {
        e.stopPropagation();
        startNew(null);
      }}
      title="新建文件夹"
      aria-label="新建文件夹"
    >
      <Icon name="plus" size={14} />
    </button>
  </div>


  {#if newFolderFor?.parent === null}{@render newFolderInput(0)}{/if}
  {#if !$appBooting && userFolders.length === 0 && !newFolderFor}
    <div class="text-xs text-muted px-3 py-2">还没有文件夹</div>
  {/if}

  {#each userFolders as f (f.id)}
    {@render userFolderItem(f, 0)}
  {/each}
</div>

{#if blankMenu}
  <div
    class="folder-menu fixed bg-surface-2 border border-border rounded-card py-1 min-w-[160px] z-40 text-sm shadow-xl"
    style="left: {menuPos.x}px; top: {menuPos.y}px;"
    role="menu" tabindex="-1"
    oncontextmenu={(e) => e.preventDefault()}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => { if (e.key === "Escape") closeAll(); }}
  >
    <button role="menuitem" class="block w-full text-left px-3 py-2 hover:bg-surface-3"
      onclick={() => startNew(null)}>新建文件夹</button>
  </div>
{:else if menuFor !== null}
  {@const menuNode = findNode($folders, menuFor)}
  <div
    class="folder-menu fixed bg-surface-2 border border-border rounded-card py-1 min-w-[160px] z-40 text-sm shadow-xl"
    style="left: {menuPos.x}px; top: {menuPos.y}px;"
    role="menu" tabindex="-1"
    oncontextmenu={(e) => e.preventDefault()}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => { if (e.key === "Escape") closeAll(); }}
  >
    <button role="menuitem"
      class="block w-full text-left px-3 py-1 hover:bg-surface-3"
      onclick={() => menuFor !== null && startNew(menuFor)}
    >
      新建文件夹
    </button>
    <button
      class="block w-full text-left px-3 py-1 hover:bg-surface-3"
      onclick={() => {
        const node = findNode($folders, menuFor!);
        if (node) startRename(menuFor!, node.name);
      }}
    >
      重命名
    </button>
    <button
      class="block w-full text-left px-3 py-1 hover:bg-surface-3"
      onclick={() => menuFor !== null && move(menuFor, 'up')}
    >
      上移
    </button>
    <button
      class="block w-full text-left px-3 py-1 hover:bg-surface-3"
      onclick={() => menuFor !== null && move(menuFor, 'down')}
    >
      下移
    </button>
    <button role="menuitem" class="block w-full text-left px-3 py-1 hover:bg-surface-3 disabled:opacity-40"
      disabled={!menuNode?.path} title={menuNode?.path || '此文件夹是图库分类，没有对应的磁盘位置'}
      onclick={() => menuFor !== null && revealSystemFolder(menuFor, menuNode?.path)}>所在文件夹位置</button>
    {#if !menuNode?.path}
      <div class="px-3 pb-1 text-muted text-2xs">图库分类，无磁盘位置</div>
    {/if}
    <div class="border-t border-border my-1"></div>
    <button role="menuitem" class="block w-full text-left px-3 py-1 hover:bg-surface-3"
      title="只在图库里收起来，磁盘上的文件夹和文件都不动；恢复在设置 → 通用 → 已归档目录"
      onclick={() => menuFor !== null && archive(menuFor)}
    >
      归档
    </button>
    {#if menuNode?.path && !menuNode?.is_system}
      <button role="menuitem" class="block w-full text-left px-3 py-1 hover:bg-danger/30 text-danger"
        title="把真实文件夹移入系统回收站（我的文件夹住在图库数据目录里，所以可以连磁盘一起删）"
        onclick={() => menuFor !== null && remove(menuFor)}
      >
        删除文件夹（移入回收站）
      </button>
    {/if}
  </div>
{/if}

{#snippet userFolderItem(folder: FolderNode, depth: number)}
  {@render folderItem(folder, depth)}
{/snippet}

{#snippet systemFolderItem(folder: FolderNode, depth: number)}
  {@render folderItem(folder, depth)}
{/snippet}

{#snippet folderItem(folder: FolderNode, depth: number)}
  <div
    class="folder-item {folder.is_system ? 'system' : ''} {$folderId === folder.id ? 'active' : ''}"
    class:dragging={dragging?.id === folder.id}
    class:drop-inside={drop?.id === folder.id && drop.position === "inside"}
    class:drop-before={drop?.id === folder.id && drop.position === 'before'}
    class:drop-after={drop?.id === folder.id && drop.position === 'after'}
    data-folder-id={folder.id}
    style="margin-left: {depth * 12}px"
    role="button" tabindex="0"
    aria-label={folder.name}
    onclick={(e) => clickFolder(folder, e)}
    ondblclick={(e) => doubleClickFolder(folder, e)}
    onpointerdown={(e) => pressFolder(folder, e)}
    oncontextmenu={(e) => openMenu(folder.id, e)}
    onkeydown={(e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFolder(folder); }
      if (e.key === 'F2') { e.preventDefault(); startRename(folder.id, folder.name); }
    }}
  >
    {#if folder.children.length}
      <!-- 箭头是一颗独立按钮（PickerFolderTree 同一口径）：只翻展开状态，不进文件夹。
           两颗按钮并列，点箭头不许被外层行读成一次选中或一次改名双击，click/dblclick 都到此为止。
           pointerdown 不拦：pressFolder 见 closest('button, input') 直接放行，长按拖动不会在箭头上起手。 -->
      <button class="folder-caret"
        aria-label={collapsed.has(folder.id) ? `展开 ${folder.name}` : `收起 ${folder.name}`}
        aria-expanded={!collapsed.has(folder.id)}
        title={collapsed.has(folder.id) ? "展开子文件夹" : "收起子文件夹"}
        onclick={(e) => { e.stopPropagation(); toggleFolder(folder); }}
        ondblclick={(e) => e.stopPropagation()}>
        <Icon name={collapsed.has(folder.id) ? 'chevron-right' : 'chevron-down'} size={12} />
      </button>
    {:else}
      <span class="folder-caret-spacer"></span>
    {/if}
    <span class="icon"><Icon name="folder-solid" size={14} /></span>
    {#if renameFor === folder.id}
      <input class="folder-name-input" aria-label="文件夹名称" bind:value={renameValue}
        maxlength={64} readonly={saving} use:focusRename
        title={folder.is_system ? '修改图库显示名称；Enter 保存，Esc 取消' : 'Enter 保存，Esc 取消'}
        onclick={(e) => e.stopPropagation()} ondblclick={(e) => e.stopPropagation()}
        onpointerdown={(e) => e.stopPropagation()} oncontextmenu={(e) => e.stopPropagation()}
        onblur={() => submitRename()}
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void submitRename(); }
          if (e.key === 'Escape') { e.preventDefault(); renameFor = null; }
        }} />
    {:else}
      <span class="label" title={folder.path ?? folder.name}>{folder.name}</span>
    {/if}
    <span class="count" class:zero={countFor(folder, $scope) === 0} title={countBreakdown(folder)}>{formatCount(countFor(folder, $scope))}</span>
    <button class="menu-btn" onclick={(e) => openMenu(folder.id, e)}
      ondblclick={(e) => e.stopPropagation()} aria-label="文件夹操作">
      <Icon name="more-vertical" size={14} />
    </button>
  </div>
  {#if !collapsed.has(folder.id)}
    <div class="folder-children">
    {#if newFolderFor?.parent === folder.id}{@render newFolderInput(depth + 1)}{/if}
    {#each folder.children as child (child.id)}
      {@render folderItem(child, depth + 1)}
    {/each}
    </div>
  {/if}
{/snippet}

{#snippet newFolderInput(depth: number)}
  <div class="folder-item" style="margin-left: {depth * 12}px" onclick={(e) => e.stopPropagation()} role="presentation">
    <span class="folder-caret"></span><Icon name="folder-solid" size={14} />
    <input class="folder-name-input" aria-label="新建文件夹名称" bind:value={newFolderName}
      maxlength={64} readonly={saving} use:focusRename onblur={submitNewFolder}
      onkeydown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void submitNewFolder(); }
        if (e.key === 'Escape') { e.preventDefault(); newFolderFor = null; }
      }} />
  </div>
{/snippet}

{#if dragging}
  <div class="drag-hint" role="status">正在移动「{dragging.name}」· 中部移入 · 边缘排序 · 分区标题移回根层级</div>
{/if}

<style>
  .external-hover { background: rgb(var(--accent-rgb) / 0.08); }
  .external-drop-status { position: sticky; top: 0; z-index: 2; padding: var(--sp-3) var(--sp-2); background: var(--ink-4); color: var(--text-1); font-size: var(--fs-xs); border-radius: var(--r-1); }
  :global(.folder-item.drop-inside), .root-drop { background: rgb(var(--accent-rgb) / 0.2); outline: 1px solid var(--accent); }
  :global(.folder-item) {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    /* 上下内边距 6→4：那一行里最高的子元素是 .menu-btn 24 高的命中区（WCAG 2.5.8），
       24 + 4×2 = 32，行高正好还是原来那把尺子上的 --ctl-md 32；不改这里会被撑成 36 */
    padding: var(--sp-1) var(--sp-3);
    margin-bottom: var(--sp-05);
    min-height: 32px;
    transition: background 120ms, color 120ms;
    border-radius: var(--r-1);
    cursor: pointer;
    font-size: var(--fs-sm);
    color: var(--text-1);
    position: relative;
    user-select: none;
  }
  :global(.folder-item:hover) {
    background: var(--ink-3);
  }
  :global(.folder-item.active) {
    background: rgb(var(--accent-rgb) / 0.1);
    color: var(--accent-text);
  }
  :global(.folder-item.active::before) {
    content: "";
    position: absolute;
    left: 0;
    top: 4px;
    bottom: 4px;
    width: 2px;
    background: var(--accent);
    border-radius: var(--r-0);
  }
  :global(.folder-item .icon) {
    width: 16px;
    height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--fs-sm);
    color: var(--text-2);
    flex-shrink: 0;
  }
  /* 描边不再在这一层单独调：小尺寸那一档（≤16 → 1.75）现在由 lib/icons.ts 的
     iconStroke 统一给，密度和当初定的 1.7 基本一样，但只剩一处真源。 */
  :global(.folder-item .label) {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 计数 pill：宽度固定才能一眼看出是「一列数字」，长文件夹名该截断还是截断 */
  :global(.folder-item .count) {
    flex-shrink: 0;
    min-width: 2.5em;
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-size: var(--fs-2xs);
    padding: 1px var(--sp-2);
    border-radius: var(--r-1);
    background: var(--raise-1);
    color: var(--text-3);
  }
  :global(.folder-item .count.zero) {
    opacity: .4;
  }
  :global(.folder-item.active .count) {
    color: var(--accent-text);
    background: rgb(var(--accent-rgb) / 0.12);
  }
  :global(.folder-item .menu-btn) {
    opacity: 0;
    background: transparent;
    border: none;
    color: var(--text-3);
    cursor: pointer;
    padding: 1px var(--sp-2);
    border-radius: var(--r-0);
    font-size: var(--fs-sm);
    /* 无障碍：命中区 24 高（WCAG 2.5.8）。上面 .folder-item 的上下内边距已经从 6 收到 4，
       所以这 24 把行钉回 32；实测 20 行全部 32，没有因为无障碍把侧栏拉疏 */
    min-height: 24px;
    display: inline-flex;
    align-items: center;
  }
  :global(.folder-item:hover .menu-btn),
  :global(.folder-item:focus-within .menu-btn) {
    opacity: 1;
  }
  :global(.folder-item .menu-btn:hover) {
    background: var(--ink-4);
    color: var(--text-1);
  }
  /* 系统行没有展开箭头，占位仍要留出 12px，否则图标比文件夹行列偏左 */
  :global(.caret-spacer) {
    display: inline-block;
    flex-shrink: 0;
    width: 12px;
  }
  /* system folder：略微区分（文字色偏暗；hover/active 用主色） */
  :global(.folder-item.system) {
    color: var(--text-2);
  }
  :global(.folder-item.system .icon) {
    color: var(--text-2);
  }
  :global(.folder-item.system:hover) {
    background: var(--ink-3);
    color: var(--text-1);
  }
  :global(.folder-item.system.active) {
    color: var(--accent-text);
  }
  /* 三个分组标题（系统 / 来源目录 / 我的文件夹）= 侧栏骨架，比素材行更抢眼 */
  /* 启动期骨架：三条错开的等待条 + 计数等待态 */
  .tree-skeleton { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-1) var(--sp-3) var(--sp-3); }
  .ts-row {
    display: block; height: 12px; border-radius: var(--r-0); background: var(--ink-2);
    animation: ts-in 260ms ease-out both;
    animation-delay: calc(var(--i) * 45ms);
  }
  .ts-row:nth-child(2) { width: 76%; }
  .ts-row:nth-child(3) { width: 54%; }
  @keyframes ts-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  /* 计数还没回来时不要显示一个假的 0：压成等待条，位置和尺寸都不动 */
  .count.pending {
    color: transparent; background: var(--ink-3); border-radius: var(--r-0);
    box-shadow: 2px 0 0 var(--line-soft), -2px 0 0 var(--line-soft);
  }
  @media (prefers-reduced-motion: reduce) {
    .ts-row { animation: none; opacity: 1; transform: none; }
  }

  .folder-group-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: var(--sp-4) var(--sp-3) var(--sp-2);
    border-radius: var(--r-1);
  }
  .folder-group {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text-1);
  }
  /* 第二条起的分组加一条极淡分隔线，滚动时也能看出分段 */
  .folder-group-rule { margin-top: var(--sp-2); border-top: 1px solid var(--raise-2); }
  .group-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: var(--r-1);
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
  }
  .group-add:hover, .group-add:focus-visible { background: var(--raise-2); color: var(--text-1); }
  .group-add:disabled, .group-add.quiet { opacity: .45; cursor: default; }
  /* 「系统」右边那行口径小字（计数 · 全部素材）删掉了（2026-11-15 苏醒）：
     分组头右半边是空的，视觉上一条无意义的说明；每一行数字 hover 有 title 明细，
     工具栏那一行也已经写明当前口径。 */
  .folder-title {
    font-size: var(--fs-xs);
    font-weight: 500;
    letter-spacing: var(--track-label);
    color: var(--text-3);
  }
  /* 展开箭头是一颗按钮，不是一截装饰。版面占位仍是那 12px：没有子项的行用 .folder-caret-spacer
     顶同一个宽度，系统行的 .caret-spacer 也是 12px，三处一起才让文件夹图标成一列（MEMORY 3069e09）。
     命中区按 WCAG 2.5.8 要到 24×24，靠左右各 8px 内衬 + 等量负外边距借出来——负边距正好把借的宽度
     还给行的 12px 内边距和 8px gap，所以箭头一像素没挪，行高也还是 32（24 + 4×2）。 */
  .folder-caret {
    width: 12px;
    min-height: 24px;
    box-sizing: content-box;
    padding: 0 var(--sp-2);
    margin: 0 calc(var(--sp-2) * -1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border: 0;
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
    border-radius: var(--r-0);
  }
  .folder-caret:hover { color: var(--text-1); }
  .folder-caret-spacer { width: 12px; flex-shrink: 0; }
  :global(.folder-item:focus-visible) { outline: none; background: var(--raise-2); }
  :global(.folder-item.dragging) { opacity: .45; cursor: grabbing; }
  :global(.folder-item.drop-before) { box-shadow: 0 -2px var(--accent); }
  :global(.folder-item.drop-after) { box-shadow: 0 2px var(--accent); }
  .drag-hint { position: fixed; bottom: 24px; left: 20px; z-index: 80; pointer-events: none; padding: var(--sp-3) var(--sp-4); border-radius: var(--r-2); background: var(--ink-4); color: var(--text-1); font-size: var(--fs-xs); box-shadow: 0 6px 24px var(--shade-1); }
  .collapse-sidebar { border: 0; background: transparent; color: var(--text-3); padding: var(--sp-1); cursor: pointer; outline: none; box-shadow: none; }
  .collapse-sidebar:hover, .collapse-sidebar:focus-visible { color: var(--text-1); background: transparent; border: 0; outline: none; box-shadow: none; }
  .folder-name-input { flex: 1; min-width: 0; width: 0; padding: var(--sp-05) var(--sp-2); border: 1px solid var(--line-strong); border-radius: var(--r-1); background: var(--ink-1); color: var(--text-1); font: inherit; outline: none; user-select: text; }
  .folder-name-input:focus { border-color: var(--accent); }
</style>
