<script lang="ts">
  import { updateStatus, updateError, oneClickUpdating, installLatestUpdate, isUpdateBusy, downloadPercent } from "../lib/updates";
import Icon from "./Icon.svelte";
  import { pushToast } from "../lib/toast";

  const status = $derived($updateStatus);
  const busy = $derived($oneClickUpdating || isUpdateBusy(status?.phase ?? ""));
  const percent = $derived(downloadPercent(status?.downloaded ?? 0, status?.total ?? null));
  const visible = $derived(!!status?.version && !["idle", "latest"].includes(status.phase));
  // 后台自动检查不该弹出进度卡片，只有用户点了更新、或真的在下/装包时才显示。
  const cardVisible = $derived($oneClickUpdating || ["downloading", "installing"].includes(status?.phase ?? ""));
  const unsupported = $derived(!!status && !status.installable);
  // 有新版本就高亮：这一颗平时跟设置按钮同色（text-muted），有更新时它是侧栏里唯一发亮的东西。
  const highlighted = $derived(visible);
  const tooltip = $derived(unsupported ? "请使用完整安装包更新" : "有可用更新");
  const entryLabel = $derived(unsupported ? "请使用完整安装包更新" :
    status?.phase === "downloading" ? `正在下载更新${percent === null ? "" : ` ${percent}%`}` :
    status?.phase === "installing" ? "正在安装更新" : `有可用更新 v${status?.version}`);
  const cardTitle = $derived(status?.phase === "downloading" ? "正在下载更新" :
    status?.phase === "installing" ? "正在安装更新" : "正在准备更新");
  const cardState = $derived(status?.phase === "downloading" ? (percent === null ? "正在下载…" : `正在下载 ${percent}%`) :
    status?.phase === "installing" ? "正在安装…" : "正在准备…");

  async function update() {
    await installLatestUpdate();
    if ($updateError) pushToast($updateError, { kind: "error" });
  }
</script>

{#if visible}
  <span class="sidebar-update-wrap relative inline-flex shrink-0">
    <button class="sidebar-update w-10 h-10 flex items-center justify-center rounded-ctl text-muted shrink-0 disabled:opacity-50"
      class:is-active={highlighted}
      aria-label={entryLabel} aria-busy={busy}
      disabled={busy || unsupported || !status?.configured} onclick={update}>
      <Icon name="download" size={20} />
    </button>
    {#if !busy}
      <span class="update-tooltip" aria-hidden="true">{tooltip}</span>
    {/if}
  </span>
{/if}

{#if cardVisible}
  <!-- 下载与安装期间整屏糊掉、弹窗居中：和「再次创作」同一套背景虚化，侧栏也在糊掉的那一层里。
       这段过程没有可撤销的动作（装完就重启），所以底不做出声、也不给关闭按钮。 -->
  <div class="update-scrim">
    <div class="update-modal" role="status" aria-live="polite">
      <p class="update-card-kicker">闪寻空间 · 软件更新</p>
      <h4 class="update-card-title">{cardTitle}</h4>
      <p class="update-card-note">正在更新到 v{status?.version ?? ""}。安装完成后，闪寻空间 将重新启动。</p>
      <div class="update-card-row">
        <div class="update-progress-track" role="progressbar" aria-label={cardTitle}
          aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent ?? undefined}>
          <div class="update-progress-fill" class:indeterminate={percent === null}
            style:width={percent === null ? undefined : `${percent}%`}></div>
        </div>
        <span class="update-progress-state">{cardState}</span>
      </div>
    </div>
  </div>
{/if}

<style>
  /* 侧栏入口与设置按钮同款 (w-10 h-10 text-muted)，悬停出深色 tooltip；配色沿用应用现有深色主题。 */
  .sidebar-update-wrap:hover .update-tooltip,
  .sidebar-update-wrap:focus-within .update-tooltip {
    opacity: 1;
    transform: none;
  }

  /* 按钮禁用时（便携版不能自更新）让指针穿透到外层，hover 仍能出 tooltip。 */
  .sidebar-update:disabled {
    pointer-events: none;
  }

  .update-tooltip {
    position: absolute;
    left: calc(100% + 8px);
    bottom: 6px;
    z-index: 70;
    padding: var(--sp-2) var(--sp-3);
    border-radius: var(--r-2);
    border: 1px solid var(--line);
    background: var(--ink-0);
    color: var(--text-1);
    font-size: var(--fs-xs);
    line-height: var(--lh-none);
    white-space: nowrap;
    box-shadow: 0 8px 24px rgb(0 0 0 / 45%);
    opacity: 0;
    transform: translateY(2px);
    transition: opacity 0.12s ease, transform 0.12s ease;
    pointer-events: none;
  }

  /* 有新版本 / 正在装：图标染成品牌色并铺一层底色，侧栏里一眼看到它。
     两条类的选择器比工具类 .text-muted 重，颜色压得住。 */
  .sidebar-update.is-active {
    color: var(--accent-text);
    background: rgb(var(--accent-rgb) / 0.14);
    box-shadow: inset 0 0 0 1px rgb(var(--accent-rgb) / 0.28);
  }

  .sidebar-update.is-active:hover {
    color: var(--accent-strong);
    background: rgb(var(--accent-rgb) / 0.2);
  }

  /* 下载/安装中的弹窗：居中，背后整屏虚化。这档 22px blur 是它自己的——2026-11-04 起
     再次创作改成中间那一列里的纯色内嵌层，别再拿它当虚化参照。
     遮罩 inset:0 且盖住侧栏——这段时间用户要看的只有这一件事。 */
  .update-scrim {
    position: fixed;
    inset: 0;
    z-index: 95;
    padding: var(--sp-5);
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.55);
    -webkit-backdrop-filter: blur(22px) saturate(112%);
    backdrop-filter: blur(22px) saturate(112%);
  }

  .update-modal {
    width: min(420px, 100%);
    padding: var(--sp-5) var(--sp-6) var(--sp-6);
    border-radius: var(--r-3);
    border: 1px solid rgb(255 255 255 / 8%);
    background: rgba(19, 19, 22, 0.88);
    -webkit-backdrop-filter: blur(36px);
    backdrop-filter: blur(36px);
    box-shadow: 0 32px 90px rgba(0, 0, 0, 0.62);
  }

  .update-card-kicker {
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-xs);
    color: var(--text-3);
  }

  .update-card-title {
    font-size: var(--fs-md);
    font-weight: 600;
    line-height: var(--lh-label);
    color: var(--text-1);
  }

  .update-card-note {
    margin-top: var(--sp-05);
    font-size: var(--fs-xs);
    line-height: var(--lh-ui);
    color: var(--text-3);
  }

  .update-card-row {
    margin-top: var(--sp-3);
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }

  .update-progress-track {
    position: relative;
    flex: 1 1 auto;
    height: 6px;
    border-radius: var(--r-pill);
    background: var(--ink-4);
    overflow: hidden;
  }

  .update-progress-fill {
    height: 100%;
    min-width: 6%;
    border-radius: var(--r-pill);
    background: var(--accent);
    transition: width 0.2s ease;
  }

  .update-progress-fill.indeterminate {
    width: 34%;
    animation: update-indeterminate 1.15s ease-in-out infinite;
  }

  @keyframes update-indeterminate {
    0% { margin-left: -34%; }
    100% { margin-left: 100%; }
  }

  .update-progress-state {
    flex: 0 0 auto;
    font-size: var(--fs-xs);
    line-height: var(--lh-none);
    color: var(--text-3);
    white-space: nowrap;
  }
</style>
