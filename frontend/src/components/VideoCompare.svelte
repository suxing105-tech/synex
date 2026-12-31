<script lang="ts">
  import { onMount } from "svelte";
  import { backendUrl } from "../lib/backend-url";
  import { compareMode, registerCompareToggle } from "../lib/compare-mode";
  import { containFrame, splitWithinFrame } from "../lib/letterbox";
  import type { ImageSummary } from "../lib/types";

  interface Props {
    videos: ImageSummary[];
  }
  let { videos }: Props = $props();

  const a = $derived(videos[0]);
  const b = $derived(videos[1]);

  // 视图模式与图片共用同一份偏好（默认左右）：两种素材在中间栏是同一层同一套手势。
  const mode = $derived($compareMode);
  // 本组件只在对比开着时挂载，所以这里的 S 一定是在换对比方式。
  onMount(() => registerCompareToggle(() => true));

  // 分割视图：分割线位置 + 同步播放
  let split = $state(50);
  let stage = $state<HTMLDivElement>();
  let root = $state<HTMLDivElement>();
  let pointer: number | null = null;
  let aEl = $state<HTMLVideoElement>();
  let bEl = $state<HTMLVideoElement>();
  let aSideEl = $state<HTMLVideoElement>();
  let bSideEl = $state<HTMLVideoElement>();
  let playing = $state(false);
  let currentTime = $state(0);
  let duration = $state(0);

  // 同步播放（右键菜单开关）：开启后 B 跟随 A 的播放/暂停/进度
  let synced = $state(true);
  let menu = $state<{ x: number; y: number } | null>(null);

  // 信合与画面各量各的：两层都是 object-fit:contain，信合比画面宽或高就留黑边，
  // 分割线和说明牌只许画在画面那一圈里（算法在 lib/letterbox.ts，与图片对比共用一份）。
  let stageSize = $state({ w: 0, h: 0 });
  let mediaSize = $state({ w: 0, h: 0 });
  const frame = $derived(containFrame(stageSize, mediaSize));

  function sync() {
    const rect = stage?.getBoundingClientRect();
    if (rect?.width) stageSize = { w: rect.width, h: rect.height };
    // 底板是 B，框就按 B 的画幅算；元数据没来时按「框＝信合」画，不挡着先看画面。
    if (bEl?.videoWidth) mediaSize = { w: bEl.videoWidth, h: bEl.videoHeight };
  }

  // 对比开着的时候窗口被拉大拉小都得重算，所以信合尺寸靠 ResizeObserver 跟着量。
  // 单测环境（happy-dom）没有 RO、也没有排版，量到 0 就是旧画法，不影响别的断言。
  $effect(() => {
    if (!stage) return;
    sync();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(sync);
    ro.observe(stage);
    return () => ro.disconnect();
  });

  function update(e: PointerEvent) {
    const rect = stage!.getBoundingClientRect();
    if (rect.width) split = splitWithinFrame(frame, e.clientX - rect.left);
  }

  function clampTime(t: number): number {
    return Number.isFinite(t) && t > 0 ? t : 0;
  }

  // 以 A 为基准，把 B 的时间拉到 A，避免双视频漂移
  function onTimeA() {
    if (!aEl) return;
    if (synced && bEl && Math.abs(aEl.currentTime - bEl.currentTime) > 0.35) {
      bEl.currentTime = aEl.currentTime;
    }
    currentTime = aEl.currentTime;
    duration = clampTime(aEl.duration) || clampTime(bEl?.duration || 0);
  }

  function onPlayState() {
    playing = !!aEl && !aEl.paused;
    if (synced && bEl) {
      if (playing) bEl.play().catch(() => {});
      else bEl.pause();
    }
  }

  function togglePlay() {
    if (!aEl) return;
    if (aEl.paused) { void aEl.play(); if (synced && bEl) void bEl.play(); }
    else { aEl.pause(); if (synced && bEl) bEl.pause(); }
  }

  function onSeek(e: Event) {
    const t = Number((e.currentTarget as HTMLInputElement).value);
    currentTime = t;
    if (aEl) aEl.currentTime = t;
    if (synced && bEl) bEl.currentTime = t;
  }

  // 并排模式：A 控制 B（仅在同步开启时）
  function sideOnTime() {
    if (!synced || !aSideEl || !bSideEl) return;
    if (Math.abs(aSideEl.currentTime - bSideEl.currentTime) > 0.35) bSideEl.currentTime = aSideEl.currentTime;
  }
  function sideOnPlay() {
    if (!synced || !bSideEl || !aSideEl) return;
    if (!aSideEl.paused) bSideEl.play().catch(() => {});
  }
  function sideOnPause() {
    if (!synced || !bSideEl) return;
    bSideEl.pause();
  }
  function sideOnSeeked() {
    if (!synced || !bSideEl || !aSideEl) return;
    bSideEl.currentTime = aSideEl.currentTime;
  }

  // 当前模式下的两路视频：A 是基准，B 跟随
  function pair(): [HTMLVideoElement | undefined, HTMLVideoElement | undefined] {
    return mode === "split" ? [aEl, bEl] : [aSideEl, bSideEl];
  }

  function safePlay(el?: HTMLVideoElement) {
    try {
      void el?.play()?.catch?.(() => {});
    } catch {
      /* 自动播放被拦或宿主不支持时忽略：用户会再点一次 */
    }
  }

  // 同步播放：把 B 重新拉到 A 的进度，然后两个一起放 —— 跑歪了以后一键拉回来
  function syncPlay() {
    const [A, B] = pair();
    menu = null;
    synced = true;
    if (!A || !B) return;
    B.currentTime = A.currentTime;
    safePlay(A);
    safePlay(B);
  }

  // 同步停止：两个都停下（不追进度，位置留着）
  function syncStop() {
    const [A, B] = pair();
    menu = null;
    try { A?.pause(); B?.pause(); } catch { /* 已停就没什么可做 */ }
  }

  // 右键菜单：同步播放 / 同步停止 / 是否保持同步
  function openMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const x = Math.max(4, Math.min(e.clientX - rect.left, rect.width - 150));
    const y = Math.max(4, Math.min(e.clientY - rect.top, rect.height - 150));
    menu = { x, y };
  }
  function closeMenu() {
    menu = null;
  }
  function toggleSync() {
    synced = !synced;
    menu = null;
    const A = mode === "split" ? aEl : aSideEl;
    const B = mode === "split" ? bEl : bSideEl;
    if (synced && A && B) {
      B.currentTime = A.currentTime;
      if (!A.paused) B.play().catch(() => {});
      else B.pause();
    }
  }

  function fmt(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    return `${m}:${(s % 60).toString().padStart(2, "0")}`;
  }
</script>

<svelte:window onclick={closeMenu} />

<div class="video-compare" bind:this={root} oncontextmenu={openMenu}>
  {#if mode === "split"}
    <div class="compare-stage" bind:this={stage}>
      <video
        bind:this={bEl}
        src={backendUrl(b.play_url!)}
        autoplay
        playsinline
        muted
        class="base-video"
        onloadedmetadata={sync}
        ontimeupdate={onTimeA}
      ></video>
      <!-- 画面实际落位那一圈：分割线、A/B 说明牌都挂在它身上，线到画面上下沿就停，
           不再往信合的黑边里各拖一截。拖拽仍旧由整块透明的 .compare-control 接。 -->
      <div class="compare-frame" style:left={`${frame.left}px`} style:top={`${frame.top}px`}
        style:width={`${frame.width}px`} style:height={`${frame.height}px`}>
        <div class="compare-overlay" style:clip-path={`inset(0 0 0 ${split}%)`}>
          <video
            bind:this={aEl}
            src={backendUrl(a.play_url!)}
            autoplay
            playsinline
            class="base-video"
            ontimeupdate={onTimeA}
            onplay={onPlayState}
            onpause={onPlayState}
          ></video>
        </div>
        <span class="label left">A · {a.filename}</span>
        <span class="label right">B · {b.filename}</span>
        <div class="divider" style:left={`${split}%`}><span>‹ ›</span></div>
      </div>
      <input
        class="compare-control"
        type="range"
        min="0"
        max="100"
        step="0.1"
        bind:value={split}
        aria-label="视频对比分割线"
        onpointerdown={(e) => { pointer = e.pointerId; e.currentTarget.setPointerCapture?.(e.pointerId); update(e); e.preventDefault(); }}
        onpointermove={(e) => { if (pointer === e.pointerId) update(e); }}
        onpointerup={(e) => { if (pointer === e.pointerId) { pointer = null; e.currentTarget.releasePointerCapture?.(e.pointerId); } }}
        onpointercancel={() => { pointer = null; }}
      />
      <div class="compare-bar">
        <button type="button" class="bar-btn" onclick={togglePlay} aria-label={playing ? "暂停" : "播放"}>
          {playing ? "⏸" : "▶"}
        </button>
        <input type="range" class="seek" min="0" max={duration || 0} step="0.1" value={currentTime} oninput={onSeek} aria-label="进度" />
        <span class="time">{fmt(currentTime)} / {fmt(duration)}</span>
        <span class="sync-badge" class:off={!synced}>{synced ? "同步播放" : "已取消同步"}</span>
      </div>
    </div>
  {:else}
    <div class="side-stage">
      <div class="side-panel">
        <video
          bind:this={aSideEl}
          src={backendUrl(a.play_url!)}
          controls
          autoplay
          playsinline
          class="side-video"
          ontimeupdate={sideOnTime}
          onplay={sideOnPlay}
          onpause={sideOnPause}
          onseeked={sideOnSeeked}
        ></video>
        <div class="side-label">A · {a.filename}</div>
      </div>
      <div class="side-panel">
        <video bind:this={bSideEl} src={backendUrl(b.play_url!)} controls autoplay playsinline class="side-video"></video>
        <div class="side-label">B · {b.filename}</div>
      </div>
    </div>
  {/if}

  {#if menu}
    <div class="ctx-menu" style:left={`${menu.x}px`} style:top={`${menu.y}px`} role="menu" onclick={(e) => e.stopPropagation()}>
      <button type="button" role="menuitem" class="ctx-item" onclick={syncPlay}>同步播放</button>
      <button type="button" role="menuitem" class="ctx-item" onclick={syncStop}>同步停止</button>
      <div class="ctx-sep"></div>
      <button type="button" role="menuitem" class="ctx-item" onclick={toggleSync}>
        {synced ? "取消同步" : "开启同步"}
      </button>
      <p class="ctx-hint">{synced ? "B 跟着 A 走" : "两个视频各自播放"}</p>
    </div>
  {/if}
</div>

<style>
  .video-compare { position: relative; width: 100%; height: 100%; display: flex; flex-direction: column; gap: var(--sp-2); }
  .compare-stage { position: relative; flex: 1; min-height: 0; overflow: hidden; background: #000; border-radius: var(--r-2); }
  .base-video { width: 100%; height: 100%; object-fit: contain; display: block; }
  .compare-frame { position: absolute; pointer-events: none; }
  .compare-overlay { position: absolute; inset: 0; background: #000; }
  .label { position: absolute; top: 10px; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: var(--sp-1) var(--sp-2); border-radius: var(--r-1); background: var(--shade-2); color: #eee; font-size: var(--fs-2xs); z-index: 3; }
  .left { left: 10px; } .right { right: 10px; }
  .divider { position: absolute; top: 0; bottom: 0; width: 1px; background: rgb(var(--accent-rgb) / 0.75); pointer-events: none; z-index: 4; }
  .divider span { position: absolute; top: 50%; transform: translate(-50%, -50%); border-radius: var(--r-pill); padding: var(--sp-2); white-space: nowrap; background: var(--shade-2); border: 1px solid #aaa; color: white; }
  .compare-control { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: ew-resize; touch-action: none; z-index: 5; }
  .compare-bar { display: flex; align-items: center; gap: var(--sp-3); padding: 0 var(--sp-3); }
  .bar-btn { width: 34px; height: 34px; border-radius: var(--r-circle); background: var(--raise-3); color: var(--text-1); display: flex; align-items: center; justify-content: center; }
  .bar-btn:hover { background: var(--raise-4); }
  .seek { flex: 1; accent-color: var(--accent); }
  .time { color: var(--text-2); font-size: var(--fs-xs); font-family: var(--font-condensed); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sync-badge { font-size: var(--fs-2xs); color: var(--success-text); background: rgb(var(--success-rgb) / 0.15); border: 1px solid rgb(var(--success-rgb) / 0.33); border-radius: var(--r-pill); padding: var(--sp-05) var(--sp-2); white-space: nowrap; }
  .sync-badge.off { color: var(--text-2); background: var(--raise-2); border-color: var(--raise-3); }
  .side-stage { flex: 1; min-height: 0; display: flex; gap: var(--sp-3); }
  .side-panel { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: var(--sp-2); }
  .side-video { width: 100%; flex: 1; min-height: 0; object-fit: contain; background: #000; border-radius: var(--r-2); }
  .side-label { color: var(--text-2); font-size: var(--fs-2xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; }
  .ctx-menu { position: absolute; z-index: 20; min-width: 128px; padding: var(--sp-1); background: var(--ink-3); border: 1px solid var(--line-strong); border-radius: var(--r-2); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); }
  .ctx-item { display: block; width: 100%; text-align: left; padding: var(--sp-2) var(--sp-3); border-radius: var(--r-1); font-size: var(--fs-sm); color: var(--text-1); background: transparent; }
  .ctx-item:hover { background: var(--accent); color: var(--accent-ink); }
  .ctx-sep { height: 1px; margin: var(--sp-1) var(--sp-05); background: var(--line-strong); }
  .ctx-hint { margin: 0; padding: var(--sp-1) var(--sp-3) var(--sp-05); font-size: var(--fs-2xs); color: var(--text-3); }
</style>
