<script lang="ts">
  import { backendUrl } from '../lib/backend-url';
  import type { ImageSummary } from '../lib/types';
  // 默认与 lib/compare-mode 的默认一致：左右并排看得清两张，分割擦除留给需要逐像素比的时候。
  let { images, mode = "side" }: { images: ImageSummary[]; mode?: "split" | "side" } = $props();
  let split = $state(50);
  let stage = $state<HTMLDivElement>();
  let pointer: number | null = null;
  function update(e: PointerEvent) {
    const rect = stage?.getBoundingClientRect();
    if (rect?.width) split = Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100));
  }
</script>

{#if mode === "split"}
  <div class="compare-stage" bind:this={stage}>
    <img src={backendUrl(`/api/images/${images[1].id}/file?cache=2`)} alt={`B：${images[1].filename}`} draggable="false" />
    <div class="compare-overlay" style:clip-path={`inset(0 ${100 - split}% 0 0)`}>
      <img src={backendUrl(`/api/images/${images[0].id}/file?cache=2`)} alt={`A：${images[0].filename}`} draggable="false" />
    </div>
    <span class="label left">A · {images[0].filename}</span>
    <span class="label right">B · {images[1].filename}</span>
    <div class="divider" style:left={`${split}%`}><span>‹ ›</span></div>
    <input class="compare-control" type="range" min="0" max="100" step="0.1" bind:value={split} aria-label="图片对比分割线"
      onpointerdown={(e) => { pointer = e.pointerId; e.currentTarget.setPointerCapture?.(e.pointerId); update(e); e.preventDefault(); }}
      onpointermove={(e) => { if (pointer === e.pointerId) update(e); }}
      onpointerup={(e) => { if (pointer === e.pointerId) { pointer = null; e.currentTarget.releasePointerCapture?.(e.pointerId); } }}
      onpointercancel={() => pointer = null} />
  </div>
{:else}
  <div class="side-stage">
    {#each [images[0], images[1]] as image, i (image.id)}
      <div class="side-item">
        <img src={backendUrl(`/api/images/${image.id}/file?cache=2`)} alt={`${i === 0 ? "A" : "B"}：${image.filename}`} draggable="false" />
        <span class="label">{i === 0 ? "A" : "B"} · {image.filename}</span>
      </div>
    {/each}
  </div>
{/if}

<style>
  .compare-stage { position: absolute; inset: 16px; overflow: hidden; background: var(--ink-0); }
  img { width: 100%; height: 100%; object-fit: contain; user-select: none; pointer-events: none; }
  .side-stage { position:absolute; inset:16px; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--sp-3); min-height:0; }
  .side-item { position:relative; display:flex; align-items:center; justify-content:center; min-width:0; min-height:0; overflow:hidden; background:var(--ink-0); }
  .side-item img { object-fit:contain; }
  .side-item .label { left:12px; right:auto; }
  .compare-overlay { position: absolute; inset: 0; background: var(--ink-0); }
  /* 底板（.compare-stage 那几处）跟主题走，浅色身就是白卡纸，和相册其余部分一致。
     但压在图片里的这两颗不跟：图片内容未知，说明牌就得两身都暗、字两身都浅，中间那条
     接缝线换成强调色才在白底板和黑图上两头都看得见。登记在 THEME_INVARIANT 的「遮罩上的读出」。 */
  .label { position: absolute; top: 12px; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: var(--sp-1) var(--sp-2); border-radius: var(--r-1); background: var(--shade-2); color: #eee; font-size: var(--fs-2xs); }
  .left { left: 12px; } .right { right: 12px; }
  .divider { position: absolute; top: 0; bottom: 0; width: 1px; background: rgb(var(--accent-rgb) / 0.75); pointer-events: none; }
  .divider span { position: absolute; top: 50%; transform: translate(-50%, -50%); border-radius: var(--r-pill); padding: var(--sp-2); white-space: nowrap; background: var(--shade-2); border: 1px solid #aaa; color: white; }
  .compare-control { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: ew-resize; touch-action: none; }
  .compare-stage:focus-within .divider { background: white; width: 2px; }
</style>
