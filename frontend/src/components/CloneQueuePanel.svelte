<script lang="ts">
  /**
   * 右侧工作台的队列区块。
   *
   * 按「现在要不要看着它 / 要不要动手 / 东西去哪了」回答三个问题：
   *   1. 现在这一条跑到哪一步——读全局 cloneJob（WS 的 clone_progress 与 jobs/current 都汇到它）；
   *   2. 有没有一条云端任务钱花了、产物还没回来——GET /api/clone/cloud/pending，只在这一页露着时取；
   *   3. 这一轮跑出来的批次去哪了——读 cloneHistory，最近三批常显，更早产出按需展开。
   *
   * 三条都是一个真源读一遍：不自己数进度、不自己拼缩略图地址、不另开一条状态通路。
   *
   * 后端同一时刻只允许一条任务在跑（clone_jobs.CloneBusy 就是这条规矩），所以这一页不画「假的排队中」：
   * 多提交几次不会轮着跑，后一次直接被 409 拒掉，列一张等待表是在骗人。
   * 唯一的例外是下面那截「放大排队中」——那是 lib/upscale.ts 真在逐条提交的队，
   * 上一条结束才推下一条，等待的那几条看得见、也能撤下来。
   */
  import { backendUrl } from "../lib/backend-url";
  import { refreshFeed } from "../lib/stores";
  import { pushToast } from "../lib/toast";
  import { footerTimeLabel } from "../lib/media-format";
  import {
    applyCloneProgress,
    cloneApi,
    cloneGoneOutputs,
    cloneHistory,
    cloneJob,
    cloneOutputsOf,
    cloneStatusLabel,
    cloudApi,
    coinsLabel,
    elapsedCostLabel,
    formatElapsed,
    probeCloneOutputGone,
    stateLabel,
  } from "../lib/clone";
  import type { CloneHistoryEntry, CloneOutput, CloudPendingTask } from "../lib/clone";
  import { UPSCALE_MODE_LABELS, dropUpscaleTask, upscaleQueue, upscaleRunning } from "../lib/upscale";
  import Icon from "./Icon.svelte";

  interface Props {
    /** 这一页露不露着。云端待取回那份只在露着的时候取，不打开就不发请求。 */
    active?: boolean;
  }
  let { active = true }: Props = $props();

  const job = $derived($cloneJob);
  /** 放大那条队：正在跑的一条 + 还没开跑的几条。真源在 lib/upscale.ts，这里只读不数。 */
  const upscaleNow = $derived($upscaleRunning);
  const outputs = $derived(cloneOutputsOf(job));
  const engineLabel = $derived(job.engine === "cloud" ? "云端 · " + (job.provider || "API") : "本机 · ComfyUI");
  /**
   * 跑完的不再占上面那一格：同一件事在「本次运行」里已经有一条，两处都写会让人以为还有活没完。
   * 留在上面的只有需要动手的——跑挂了的那条，和云端那种「按了停止但钱已经付了、产物还能取回」。
   */
  const attention = $derived(
    job.active && !job.running && (job.state === "error" || (job.state === "cancelled" && job.recoverable)),
  );

  /** 四条阶段名，短到能在三百来像素宽的面板里排成一排；某一条在云端叫什么由 stateLabel 那行说。 */
  const STAGES = [
    { key: "uploading", label: "上传" },
    { key: "queued", label: "提交" },
    { key: "running", label: "生成" },
    { key: "downloading", label: "取回" },
  ];
  const stageAt = $derived(STAGES.findIndex((s) => s.key === job.state));

  /**
   * 「跑了多久」那一格自己往前走。
   *
   * 后端的 elapsed 只在状态切换那一刻推一次，中间不推，照它显示就是数字挂在那儿不动
   * （2026-11-23 苏醒圈着那格的「0秒」：「生成状态，我希望这个耗时也动起来」）。弹窗里那条
   * 「已等」秒表早就为同一个问题存在，这里照同一做法：本地起表，起点用后端给的 elapsed 校准，
   * 后端每推一次就以它重新对齐——本地走表只是补中间那几秒，不冒充真实进度。
   */
  let tickedSeconds = $state<number | null>(null);
  /** 秒表第一步还没走出来时先照后端那句：挂载到首帧之间别闪一个 0秒出来。 */
  const elapsedSeconds = $derived(tickedSeconds ?? job.elapsed);
  $effect(() => {
    if (!job.running) {
      tickedSeconds = null;
      return;
    }
    const anchorAt = Date.now() - Math.max(0, job.elapsed || 0) * 1000;
    const stepWait = () => {
      tickedSeconds = Math.max(0, Math.floor((Date.now() - anchorAt) / 1000));
    };
    stepWait();
    const timer = window.setInterval(stepWait, 1000);
    return () => window.clearInterval(timer);
  });

  let pending = $state<CloudPendingTask[]>([]);
  let refetching = $state<number | null>(null);

  const counterFor = (kind: string) => (kind === "video" || kind === "audio" ? "条" : "张");
  const thumbOf = (o: CloneOutput) => (o.thumbnail_url ? backendUrl(o.thumbnail_url) : "");
  const costOf = (coins: number | null) => (coins === null ? "" : " · 花 " + coinsLabel(coins));

  /**
   * 这一批现在还看得见的那几张。
   *
   * 2026-11-23 苏醒：「生成之后我再删掉图，显示这个不太美观」→ 定的是那一格直接不显示。
   * 但收格子的条件不是「缩略图读不到」（那可能是海报还没生成、或后端刚重启那一下），
   * 是 /presence 说过这一张真不在了——口径写在 clone.ts 的 probeCloneOutputGone 里。
   * 张数那句不动：那一批确实出过一张，只是产物后来删了，这一行还在替它记耗时。
   */
  const goneIds = $derived($cloneGoneOutputs);
  const shownOf = (entry: CloneHistoryEntry) => entry.outputs.filter((o) => !goneIds.has(o.id));

  /**
   * 这一批里有几张确实没了 → 在第二行时间后面缀一句小字「已删除」。
   *
   * 2026-11-23 苏醒第二轮：「我不想删除之后直接跳成[空态]，而是希望直接这里显示小字已删除」。
   * 就借这一行本来就有的小字档（--fs-2xs / --text-3），不新挑字号也不新挑颜色：
   * 品牌红文字全站只登记了右边「耗时」那一处，这里跟着它走会把那格唯一的强调冲淡。
   * 算的还是 shownOf 那把尺子——只有 /presence 说过真没了才算，画面读不到不算。
   */
  const goneMarkOf = (entry: CloneHistoryEntry) =>
    entry.outputs.length > shownOf(entry).length ? " · 已删除" : "";

  /**
   * 缩略图读不到：先换成站里那颗空位（浏览器那颗裂图是它自己画的，全站就这一处会冒出来），
   * 同时去问一次还在不在。真不在 → 整格跟着 goneIds 收掉；还在 → 留着这颗空位，仍然可点。
   */
  let thumbFailed = $state<Set<number>>(new Set());
  async function onThumbError(o: CloneOutput) {
    thumbFailed = new Set([...thumbFailed, o.id]);
    await probeCloneOutputGone(o.id);
  }

  // 每次这一页被翻开取一次：effect 只读 active，切走再切回来正好一趟，不轮询。
  $effect(() => {
    if (!active) return;
    let alive = true;
    cloudApi
      .pending()
      .then((r) => {
        if (alive) pending = r.items ?? [];
      })
      .catch(() => {
        if (alive) pending = [];
      });
    return () => {
      alive = false;
    };
  });

  /** 停止等待：本机就是不再等了；云端那句由 cloneStatusLabel 说清楚——钱已经付了，产物还能取。 */
  async function cancel() {
    try {
      applyCloneProgress(await cloneApi.cancelJob());
    } catch (e) {
      pushToast("取消失败：" + ((e as Error).message || String(e)));
    }
  }

  /**
   * 云端「取回结果」：只重新查一次那条任务，绝不重新提交——重新提交就是二次扣费
   * （这条规矩在 CloneModal 的取回里已经立过，这里只补一句：取回来的东西得让图库重拉一次，
   * 不然新图已经落库了，中间那栏还空着，用户会以为白跑一趟）。
   */
  async function refetch(rowId: number) {
    refetching = rowId;
    try {
      const back = await cloudApi.refetch(rowId);
      pending = pending.filter((x) => x.id !== rowId);
      await refreshFeed({ keepScroll: true });
      pushToast("取回来了 · 已收进图库 " + back.count + " 份", { kind: "success" });
    } catch (e) {
      pushToast("取回失败：" + ((e as Error).message || String(e)), { kind: "error" });
    } finally {
      refetching = null;
    }
  }

  /** 点产出缩略图 = 回图库看那一张，手势与详情栏的缩略图一致。音频没有对应弹层，所以不给按钮。 */
  function openOutput(o: CloneOutput) {
    if (o.kind === "video") {
      window.dispatchEvent(new CustomEvent("open-video-player", { detail: { id: o.id } }));
      return;
    }
    window.dispatchEvent(new CustomEvent("open-lightbox", { detail: { id: o.id } }));
  }
</script>

<div class="queue space-y-3">
  {#if job.running}
    <section class="queue-card" aria-label="正在生成的任务">
      <div class="queue-head">
        <span class="queue-engine"><Icon name={job.engine === "cloud" ? "cloud" : "comfyui"} size={12} />{engineLabel}</span>
        <span class="queue-elapsed" title="从提交这一刻算起">{formatElapsed(elapsedSeconds)}</span>
      </div>
      <p class="queue-state">{stateLabel(job)}</p>
      <div class="queue-stages" role="list">
        {#each STAGES as stage, i}
          <span class="queue-stage" class:is-on={i === stageAt} class:is-done={stageAt > i} role="listitem">{stage.label}</span>
        {/each}
      </div>
      <div class="queue-bar" aria-hidden="true"><span class="queue-bar-run"></span></div>
      {#if job.message}<p class="queue-msg">{job.message}</p>{/if}
      {#if outputs.length}
        <div class="queue-outs">
          {#each outputs.slice(0, 8) as o}
            {#if thumbOf(o)}
              <img src={thumbOf(o)} alt={o.filename} loading="lazy" class="queue-out" />
            {:else}
              <span class="queue-out queue-out-empty"><Icon name="image" size={14} /></span>
            {/if}
          {/each}
        </div>
      {/if}
      <button type="button" class="queue-cancel" onclick={cancel}><Icon name="x" size={12} />停止等待</button>
    </section>
  {:else if attention}
    <section class="queue-card is-bad" aria-label="上一条需要你处理的生成">
      <p class="queue-state">{cloneStatusLabel(job) || "上一条生成没有跑完"}</p>
      {#if job.error}<p class="queue-msg">{job.error}</p>{/if}
      {#if job.recoverable && job.task_row_id}
        <button type="button" class="queue-btn" onclick={() => void refetch(job.task_row_id as number)}>
          <Icon name="download" size={12} />取回结果
        </button>
      {/if}
    </section>
  {/if}

  {#if upscaleNow || $upscaleQueue.length}
    <!-- 一键放大是唯一一条真队列：一次选二十张也会一条一条跑，所以这里必须让人看见还剩几条。
         排队中的能撤下；正在跑的那一条要停，用上面那格里的「取消」（同一个任务，不在这里重复一颗按钮）。 -->
    <section class="queue-block">
      <h4 class="queue-label">放大排队中</h4>
      {#if upscaleNow}
        <div class="queue-row">
          <div class="queue-row-main">
            <span class="queue-row-title">{UPSCALE_MODE_LABELS[upscaleNow.mode]} · {upscaleNow.filename}</span>
            <span class="queue-row-sub">正在跑</span>
          </div>
        </div>
      {/if}
      {#each $upscaleQueue as task, pos (task.uid)}
        <div class="queue-row">
          <div class="queue-row-main">
            <span class="queue-row-title">{UPSCALE_MODE_LABELS[task.mode]} · {task.filename}</span>
            <span class="queue-row-sub">前面还有 {pos} 条</span>
          </div>
          <button type="button" class="queue-btn" onclick={() => dropUpscaleTask(task.uid)}>移出队列</button>
        </div>
      {/each}
    </section>
  {/if}

  {#if pending.length}
    <!-- 钱已经花了、产物还挂在会过期的链接上：这个入口必须一直在，别等链接过期才发现没地方点 -->
    <section class="queue-block">
      <h4 class="queue-label">云端待取回</h4>
      {#each pending as task}
        <div class="queue-row">
          <div class="queue-row-main">
            <span class="queue-row-title">{task.state_label || task.state} · {task.model || task.capability}</span>
            <span class="queue-row-sub">{task.cost_coins === null ? "花费未实测" : "已花 " + coinsLabel(task.cost_coins)}</span>
          </div>
          <button type="button" class="queue-btn" disabled={refetching === task.id} onclick={() => void refetch(task.id)}>
            <Icon name="download" size={12} />{refetching === task.id ? "取回中…" : "取回结果"}
          </button>
        </div>
      {/each}
    </section>
  {/if}

  <section class="queue-block">
    <h4 class="queue-label">本次运行</h4>
    {#if $cloneHistory.length}
      {#each $cloneHistory.slice(0, 3) as entry}
        {@const cost = elapsedCostLabel(entry.elapsedSec)}
        {@const shown = shownOf(entry)}
        <div class="queue-row">
          {#if shown.length}
          <div class="queue-thumbs">
            {#each shown.slice(0, 4) as o}
              {#if o.kind === "image" || o.kind === "video"}
                <button
                  type="button"
                  class="queue-out-btn"
                  title={o.filename || "看这一张"}
                  aria-label={"看 " + (o.filename || "这一张") + " 产出"}
                  onclick={() => openOutput(o)}
                >
                  {#if thumbOf(o) && !thumbFailed.has(o.id)}
                    <img src={thumbOf(o)} alt="" loading="lazy" class="queue-out" onerror={() => void onThumbError(o)} />
                  {:else}
                    <Icon name={o.kind === "video" ? "video" : "image"} size={14} />
                  {/if}
                </button>
              {:else}
                <span class="queue-out-btn is-plain" title={o.filename || "音频产出"}><Icon name="music" size={14} /></span>
              {/if}
            {/each}
          </div>
          {/if}
          <div class="queue-row-main">
            <span class="queue-row-title">{entry.outputs.length} {counterFor(entry.mediaKind)} · {entry.engine === "cloud" ? "云端" : "本机"}</span>
            <span class="queue-row-sub">{footerTimeLabel(entry.at / 1000)}{costOf(entry.costCoins)}{goneMarkOf(entry)}</span>
          </div>
          {#if cost}<span class="queue-row-cost">{cost}</span>{/if}
        </div>
      {/each}
      {#if $cloneHistory.length > 3}
        <details class="queue-older">
          <summary>更早的产出（{$cloneHistory.length - 3} 批）</summary>
          {#each $cloneHistory.slice(3) as entry}
            {@const cost = elapsedCostLabel(entry.elapsedSec)}
            {@const shown = shownOf(entry)}
            <div class="queue-row">
              {#if shown.length}
              <div class="queue-thumbs">
                {#each shown.slice(0, 4) as o}
                  {#if o.kind === "image" || o.kind === "video"}
                    <button
                      type="button"
                      class="queue-out-btn"
                      title={o.filename || "看这一张"}
                      aria-label={"看 " + (o.filename || "这一张") + " 产出"}
                      onclick={() => openOutput(o)}
                    >
                      {#if thumbOf(o) && !thumbFailed.has(o.id)}<img src={thumbOf(o)} alt="" loading="lazy" class="queue-out" onerror={() => void onThumbError(o)} />
                      {:else}<Icon name={o.kind === "video" ? "video" : "image"} size={14} />{/if}
                    </button>
                  {:else}
                    <span class="queue-out-btn is-plain" title={o.filename || "音频产出"}><Icon name="music" size={14} /></span>
                  {/if}
                {/each}
              </div>
              {/if}
              <div class="queue-row-main">
                <span class="queue-row-title">{entry.outputs.length} {counterFor(entry.mediaKind)} · {entry.engine === "cloud" ? "云端" : "本机"}</span>
                <span class="queue-row-sub">{footerTimeLabel(entry.at / 1000)}{costOf(entry.costCoins)}{goneMarkOf(entry)}</span>
              </div>
              {#if cost}<span class="queue-row-cost">{cost}</span>{/if}
            </div>
          {/each}
        </details>
      {/if}
    {:else if !job.running && !attention && !pending.length}
      <div class="queue-empty">
        <Icon name="wand" size={20} />
        <p>这一轮还没跑过生成</p>
        <p class="queue-hint">在卡片右下角点「再次创作」跑一批，进度和跑完的批次都会留在这里。</p>
      </div>
    {/if}
  </section>
</div>

<style>
  .queue { padding: 0; }
  .queue-older { border-top: 1px solid var(--line); padding-top: var(--sp-2); }
  .queue-older > summary { min-height: 28px; display: flex; align-items: center; cursor: pointer; color: var(--text-3); font-size: var(--fs-2xs); list-style: none; }
  .queue-older > summary::-webkit-details-marker { display: none; }
  .queue-older > summary::before { content: ""; width: 5px; height: 5px; margin-right: var(--sp-2); border-right: 1px solid currentColor; border-bottom: 1px solid currentColor; transform: rotate(-45deg); }
  .queue-older[open] > summary::before { transform: rotate(45deg); }
  .queue-card {
    border: 1px solid var(--line);
    border-radius: var(--r-2);
    background: var(--ink-2);
    padding: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .queue-card.is-bad {
    border-color: rgb(var(--danger-rgb) / 45%);
    background: rgb(var(--danger-rgb) / 8%);
  }
  .queue-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
  .queue-engine {
    display: inline-flex; align-items: center; gap: var(--sp-1);
    font-size: var(--fs-2xs); color: var(--text-2);
    padding: var(--sp-05) var(--sp-2); border-radius: var(--r-pill);
    background: var(--raise-1);
  }
  .queue-elapsed { font-size: var(--fs-2xs); color: var(--text-3); font-variant-numeric: tabular-nums; }
  .queue-state { font-size: var(--fs-sm); color: var(--text-1); }
  .queue-msg { font-size: var(--fs-xs); color: var(--text-2); line-height: var(--lh-ui); word-break: break-word; }
  .queue-stages { display: flex; gap: var(--sp-1); }
  .queue-stage {
    flex: 1; text-align: center; padding: 3px 0;
    font-size: var(--fs-2xs); border-radius: var(--r-1);
    background: var(--raise-1); color: var(--text-3);
  }
  .queue-stage.is-done { background: var(--raise-2); color: var(--text-2); }
  .queue-stage.is-on { background: var(--accent); color: var(--accent-ink); font-weight: 600; }
  /* 后端没有百分比（ComfyUI 那边拿不到稳定的进度号），所以这条是不定长的走带动条，
     不画假百分比：画成 40% 那种，跑十分钟不动就会以为卡死。 */
  .queue-bar { position: relative; height: 3px; border-radius: var(--r-pill); background: var(--raise-1); overflow: hidden; }
  .queue-bar-run {
    position: absolute; inset: 0 auto 0 0; width: 38%;
    border-radius: var(--r-pill); background: var(--accent);
    animation: queue-run 1.5s ease-in-out infinite;
  }
  @keyframes queue-run {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(262%); }
  }
  @media (prefers-reduced-motion: reduce) {
    .queue-bar-run { animation: none; width: 100%; opacity: 0.6; }
  }
  .queue-outs, .queue-thumbs { display: flex; gap: var(--sp-1); flex-wrap: wrap; }
  .queue-out {
    width: 34px; height: 34px; object-fit: cover; display: block;
    border-radius: var(--r-1); background: var(--ink-0);
  }
  .queue-out-empty { display: flex; align-items: center; justify-content: center; color: var(--text-3); }
  .queue-out-btn {
    width: 34px; height: 34px; padding: 0; border: 0; border-radius: var(--r-1);
    background: var(--ink-0); color: var(--text-3); overflow: hidden; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }
  /* 详情栏的规矩：hover 只改底色，不加描边 */
  .queue-out-btn:hover { background: var(--ink-4); color: var(--text-1); }
  .queue-out-btn.is-plain { cursor: default; }
  .queue-out-btn.is-plain:hover { background: var(--ink-0); color: var(--text-3); }
  .queue-cancel, .queue-btn {
    align-self: flex-start;
    display: inline-flex; align-items: center; gap: var(--sp-1);
    height: var(--ctl-sm); padding: 0 var(--sp-2);
    border: 1px solid var(--line); border-radius: var(--r-1);
    background: transparent; color: var(--text-2);
    font-size: var(--fs-xs); cursor: pointer;
  }
  .queue-cancel:hover, .queue-btn:hover { background: var(--ink-3); color: var(--text-1); }
  .queue-btn:disabled { opacity: 0.5; cursor: default; }
  .queue-block { display: flex; flex-direction: column; gap: var(--sp-2); }
  .queue-label { font-size: var(--fs-2xs); letter-spacing: var(--track-badge); color: var(--text-3); text-transform: uppercase; }
  .queue-row {
    display: flex; align-items: center; gap: var(--sp-2);
    padding: var(--sp-2); border: 1px solid var(--line-soft); border-radius: var(--r-2);
    background: var(--ink-2);
  }
  .queue-row-main { display: flex; flex-direction: column; gap: var(--sp-05); min-width: 0; flex: 1; }
  .queue-row-title { font-size: var(--fs-xs); color: var(--text-1); }
  .queue-row-sub { font-size: var(--fs-2xs); color: var(--text-3); }
  /* 这一批跑了多久：右侧那一格读的是数，所以等宽数字。
     颜色按 2026-11-17 苏醒第二轮批注走品牌色（「耗时：34S 文字用品牌色」）：这一格要跳出来
     回答的是「这批快不快」，全站唯一一处品牌红文字，落点是登记过的——不是「看着淡就换个亮点的灰」。
     --accent 压在 .queue-row 的 --ink-2 底上是 4.78:1，够正文 4.5:1 的线（同一算法钉在
     __tests__/target-size-contrast.test.ts；换到 --ink-3 底上只剩 4.17，那一层不许用）。 */
  .queue-row-cost {
    flex: none; font-size: var(--fs-2xs); color: var(--accent-text);
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .queue-empty {
    display: flex; flex-direction: column; align-items: center; gap: var(--sp-2);
    padding: var(--sp-5) var(--sp-3); text-align: center; color: var(--text-3);
    border: 1px dashed var(--line); border-radius: var(--r-2);
    font-size: var(--fs-xs);
  }
  .queue-hint { font-size: var(--fs-2xs); line-height: var(--lh-read); color: var(--text-3); }
</style>
