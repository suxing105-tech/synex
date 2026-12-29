<script lang="ts">
  import { foldersApi, scanApi, settingsApi, comfyuiApi, healthApi } from "../lib/api";
import Icon from "./Icon.svelte";
  import { describeMediaTools } from "../lib/media-tools";
  import { comfyuiStatus, refreshScanProgress, scanProgress } from "../lib/stores";
  import { updateStatus } from "../lib/updates";
  import type { ArchivedFolder, ConfigOut } from "../lib/types";
  import { refreshFeed, refreshFolders, refreshStats } from "../lib/stores";
  import ShortcutSettings from "./ShortcutSettings.svelte";
  import ModelApiSettings from "./ModelApiSettings.svelte";
  import ReversePromptSettings from "./ReversePromptSettings.svelte";
  import CloneTemplates from "./CloneTemplates.svelte";
  import UpdatePanel from "./UpdatePanel.svelte";
  import AppearanceSettings from "./AppearanceSettings.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import { cardTitleMode, setCardTitleMode } from "../lib/card-title";
  import { isTypingTarget, modalFocus } from "../lib/modal-focus";
  import wechatContact from "../assets/about/wechat-contact.png";
  import rewardQr from "../assets/about/reward-qr.png";
  import { pushToast } from "../lib/toast";
  import { onMount, tick, untrack } from "svelte";

  interface Props {
    open: boolean;
    tab?: string;
    onOpenOnboarding?: () => void;
  }
  let { open = $bindable(), tab = $bindable("通用"), onOpenOnboarding }: Props = $props();

  // 左目录的数据：分组 → 条目。id 对应正文里的 #settings-<id>，keywords 只服务目录里的搜索框。
  interface NavItem { id: string; label: string; keywords: string; }
  const navGroups: { label: string; items: NavItem[] }[] = [
    { label: "界面", items: [
      { id: "appearance", label: "外观", keywords: "颜色 深色 浅色 亮色 主题 模式 跟随系统 高对比 对比度 强调色 背景 前景 字体 字库 自定义字体 恢复默认 界面 外观设置 白底 黑底 夜间" },
    ] },
    { label: "素材库", items: [
      { id: "general", label: "通用", keywords: "导入 目录 监听 watch live 自动 收录 文件夹 图片 视频 音频 文本 卡片 提示词 文件名 瀑布流 页脚" },
      { id: "archived", label: "已归档目录", keywords: "归档 恢复 收起 隐藏 来源目录 移除" },
    ] },
    { label: "操作", items: [
      { id: "shortcuts", label: "快捷键", keywords: "按键 键盘 组合键 沉浸 全屏 搜索 侧栏 灯箱 对比 所有素材" },
    ] },
    { label: "AI 与集成", items: [
      { id: "model-api", label: "模型API配置", keywords: "api key 服务商 视觉模型 密钥 清除 key 检查 超时 云端 runninghub minimax 收费 扣费 花费 余额 出图 出片 配音 图片api 视频api 音频api 取回 一把走天下 测试连接 模型服务api" },
      { id: "reverse", label: "反推指令", keywords: "反推 指令 默认服务商 选模型 图片反推 视频反推 seedance h3 视频提示词 帧数 单元时长 分镜 恢复默认 中英文" },
      { id: "comfyui", label: "ComfyUI", keywords: "工作流 服务地址 端口 连接 探测 节点" },
      { id: "clone", label: "再次创作", keywords: "工作流 模板 提示词 参考图 生成 再次创作 一键同款 同款 重做 ComfyUI 出图" },
    ] },
    { label: "应用", items: [
      { id: "media", label: "媒体组件", keywords: "ffmpeg ffprobe 封面 波形 内置 检测 版本" },
      { id: "update", label: "软件更新", keywords: "版本 升级 检查 下载 安装 自动更新 便携 安装包" },
      { id: "about", label: "关于", keywords: "闪寻空间 seek-x 版本 引导 新手 反馈 字体 内置字体 字形 寒蝉德黑体 seekx sans 授权 许可 ofl 开源" },
    ] },
  ];
  const navItems: NavItem[] = navGroups.flatMap((group) => group.items);
  // 目录字形：只用 path 描述，省得为每个条目再引一套图标组件。
  /**
   * 左栏每一项用哪个图标。形状本身在 lib/icons.ts（2026-11-11 图标统一那轮搬过去的），
   * 这里只剩「哪一节能看到哪个图标」这一层映射 —— 组件不再自己拼 svg。
   */
  const navIcons: Record<string, string> = {
    appearance: "nav-appearance",
    general: "nav-general",
    archived: "nav-archived",
    shortcuts: "nav-shortcuts",
    "model-api": "nav-model-api",
    reverse: "nav-reverse",
    comfyui: "nav-comfyui",
    clone: "nav-clone",
    media: "nav-media",
    update: "nav-update",
    about: "nav-about",
  };

  // 后台答话之前正文用的是这个空壳：cfg 始终是个完整对象，开关才能直接 bind；
  // cfgReady 才表示「真的读回来了」，未就绪时监听那一栏显示读取状态。
  const emptyConfig: ConfigOut = { watch_dirs: [], theme: "dark", live_enabled: true, scan_workers: 4 };
  let cfg = $state<ConfigOut>(emptyConfig);
  let cfgReady = $state(false);
  let saving = $state<boolean>(false);
  let newDir = $state<string>("");
  let configError = $state(false);
  let scroller = $state<HTMLDivElement | null>(null);
  let filter = $state("");
  // 「关于」里的两张码：微信联系方式与赞赏收款码，点开看大图。
  let qr = $state<"wechat" | "reward" | null>(null);
  const qrImage = $derived(qr === "reward" ? rewardQr : wechatContact);
  const qrLabel = $derived(qr === "reward" ? "微信收款码" : "微信二维码");
  $effect(() => {
    if (!qr) return;
    // 捕获阶段先吃掉 Esc，否则关掉大图的同时把整个设置页也关了。
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      qr = null;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // Esc 关设置页（2026-11-11 苏醒点名要修：以前只能点左上角那颗返回，键盘党卡在页里）。
  //
  // 为什么挂在 window 而不是 dialog 元素上：从侧栏 ⚙ 打开设置后，焦点还留在那颗按钮上，
  // 它不在这个 dialog 的子树里，挂在 dialog 上的监听收不到这一枪。
  // 为什么走冒泡而不是捕获：快捷键那一栏录制按键时，录制按钮自己的 keydown 会
  // preventDefault + stopPropagation（ShortcutSettings.capture），捕获阶段抢在它前面
  // 会把「Esc 取消录制」吃掉，变成整页关掉。
  // 两条让路：二维码大图开着时归它自己收（上面那条捕获监听）；焦点在输入框里时归输入框。
  $effect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || qr) return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      open = false;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const searchTokens = $derived(filter.trim().toLowerCase().split(/\s+/).filter(Boolean));
  function shown(id: string) {
    const item = navItems.find((entry) => entry.id === id);
    if (!item || searchTokens.length === 0) return true;
    const haystack = `${item.label} ${item.keywords}`.toLowerCase();
    return searchTokens.every((token) => haystack.includes(token));
  }
  const visibleGroups = $derived(
    navGroups
      .map((group) => ({ ...group, items: group.items.filter((item) => shown(item.id)) }))
      .filter((group) => group.items.length > 0),
  );
  const activeId = $derived(navItems.find((item) => item.label === tab)?.id ?? "general");

  async function loadConfig() {
    configError = false;
    try { cfg = await settingsApi.get(); cfgReady = true; } catch { configError = true; }
  }

  function goToSection(label: string) {
    const item = navItems.find((entry) => entry.label === label);
    const id = item?.id ?? "general";
    const section = scroller?.querySelector<HTMLElement>(`#settings-${id}`);
    if (!scroller || !section) return;
    tab = label;
    scroller.scrollTo({ top: section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 28, behavior: "instant" });
  }

  function syncSection() {
    if (!scroller) return;
    const top = scroller.getBoundingClientRect().top + 64;
    let current = navItems[0].label;
    for (const section of navItems) {
      const element = scroller.querySelector(`#settings-${section.id}`);
      if (element && element.getBoundingClientRect().top <= top) current = section.label;
    }
    const lastVisible = navItems.filter((item) => shown(item.id)).at(-1);
    if (scroller.scrollHeight > scroller.clientHeight && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2 && lastVisible) current = lastVisible.label;
    tab = current;
  }

  $effect(() => {
    if (open) {
      const initialTab = untrack(() => tab);
      void tick().then(() => { if (open) goToSection(initialTab); });
    }
  });

  // 搜索时正文只剩命中的分组：回到顶部，选中项也跟着落到第一个命中，否则目录会「亮着一个看不见的页」。
  $effect(() => {
    if (!filter.trim()) return;
    const first = navItems.find((item) => shown(item.id));
    void tick().then(() => {
      scroller?.scrollTo({ top: 0, behavior: "instant" });
      if (first) tab = first.label;
    });
  });

  // 已归档目录：只在图库里收起来的目录，素材和标签都还在库里，随时可恢复。
  let archivedFolders = $state<ArchivedFolder[]>([]);
  let restoringId = $state<number | null>(null);

  async function loadArchived() {
    try { archivedFolders = await foldersApi.archived(); } catch { archivedFolders = []; }
  }

  async function restoreArchived(entry: ArchivedFolder) {
    restoringId = entry.id;
    try {
      await foldersApi.restore(entry.id);
      await Promise.all([loadArchived(), refreshFolders(), refreshFeed(), refreshStats()]);
      pushToast(`已恢复「${entry.name}」`);
    } catch (error) {
      pushToast(`恢复失败：${error instanceof Error ? error.message : error}`, { kind: "error" });
    } finally { restoringId = null; }
  }

  $effect(() => { if (open) void loadArchived(); });

  onMount(async () => {
    await loadConfig();
  });

  $effect(() => {
    if (open && !cfgReady) {
      void loadConfig();
    }
  });

  let comfyuiUrlInput = $state<string>("http://127.0.0.1:8188");
  /** 已经写进 config.json 的那条地址。区分「输入框里的草稿」和「真正生效的地址」全靠它。 */
  let savedComfyuiUrl = $state<string>("http://127.0.0.1:8188");
  $effect(() => { if (open) untrack(() => void refreshComfyui()); });
  let comfyuiEnabledLocal = $state<boolean>(true);
  let probing = $state<boolean>(false);
  let comfyuiStatusLocal = $state<{ running: boolean; url: string; reason: string } | null>(null);
  let scanning = $state<boolean>(false);
  let applyingComfyuiUrl = $state<string>("");
  let comfyuiCandidates = $state<{ url: string; version: string }[]>([]);
  let comfyuiScanNotice = $state<string>("");

  /**
   * 探测一次 ComfyUI。输入框和已保存的不一致时，探的是输入框里那一条：
   * 「改动后要重新探测再保存」只有在这种前提下才成立。以前点一下探测就把
   * 用户刚敲的地址打回旧值，换机器时永远试不出正确端口。
   * 草稿地址探出来的结果不回写 store——顶栏和再次创作弹窗说的必须是真正生效的地址。
   */
  async function refreshComfyui() {
    const draft = comfyuiUrlInput.trim();
    const isDraft = draft !== "" && draft !== savedComfyuiUrl;
    probing = true;
    try {
      const s = await comfyuiApi.status(isDraft ? draft : undefined);
      comfyuiStatusLocal = { running: s.running, url: s.url, reason: s.reason ?? "" };
      comfyuiEnabledLocal = s.enabled;
      if (!isDraft) {
        comfyuiUrlInput = s.url;
        savedComfyuiUrl = s.url;
        comfyuiStatus.set(s);
      }
    } catch {
      comfyuiStatusLocal = { running: false, url: draft || savedComfyuiUrl, reason: "" };
    } finally {
      probing = false;
    }
  }

  /** 扫本机 loopback，把真正在跑的 ComfyUI 列出来：换机器、忘端口、只绑 IPv6 都靠它。 */
  async function scanComfyui() {
    scanning = true;
    comfyuiScanNotice = "";
    try {
      const r = await comfyuiApi.scan();
      comfyuiCandidates = r.candidates ?? [];
      comfyuiStatusLocal = { running: r.running, url: r.current, reason: r.reason ?? "" };
      comfyuiScanNotice = comfyuiCandidates.length
        ? "下面这些是本机真正在跑的 ComfyUI，点「用这个」直接换过去。"
        : r.running
          ? "现在这条地址已经连上了，不用换。"
          : `本机没找到在跑的 ComfyUI（${r.reason || "原因未知"}）。先把 ComfyUI 启动起来再扫一次。`;
    } catch {
      comfyuiScanNotice = "扫描没跑成，重启闪寻空间后再试一次。";
    } finally {
      scanning = false;
    }
  }

  /** 采用扫到的地址：保存 + 当场重探一次，不让用户填完还得再点一遍保存。 */
  async function useComfyuiCandidate(url: string) {
    applyingComfyuiUrl = url;
    try {
      const s = await comfyuiApi.updateConfig({ url, enabled: comfyuiEnabledLocal });
      comfyuiUrlInput = s.url;
      savedComfyuiUrl = s.url;
      comfyuiStatusLocal = { running: s.running, url: s.url, reason: s.reason ?? "" };
      comfyuiStatus.set(s);
      comfyuiCandidates = [];
      comfyuiScanNotice = s.running
        ? `已改用 ${s.url}，连上了。`
        : `已改用 ${s.url}，还是连不上：${s.reason || "原因未知"}`;
    } catch {
      comfyuiScanNotice = "换地址没成功，也可以直接在上面的服务地址里手填。";
    } finally {
      applyingComfyuiUrl = "";
    }
  }

  // ffmpeg/ffprobe 缺失只会让封面、波形、视频提示词静默变空，用户完全看不出来，
  // 所以「媒体组件」常驻一条状态（后端 /api/health 顺带报来源和版本）。
  let mediaTools = $state(describeMediaTools(null));
  let mediaProbing = $state<boolean>(false);
  $effect(() => { if (open) void refreshMediaTools(); });

  async function refreshMediaTools() {
    mediaProbing = true;
    try {
      const health = await healthApi.get();
      mediaTools = describeMediaTools(health.media_tools ?? null);
    } catch {
      mediaTools = { ok: false, text: "图库后台未响应", hint: "重启闪寻空间后再重新检测。" };
    } finally {
      mediaProbing = false;
    }
  }

  async function saveComfyui() {
    try {
      const s = await comfyuiApi.updateConfig({
        url: comfyuiUrlInput,
        enabled: comfyuiEnabledLocal,
      });
      comfyuiStatusLocal = { running: s.running, url: s.url, reason: s.reason ?? "" };
      comfyuiUrlInput = s.url;
      savedComfyuiUrl = s.url;
      comfyuiStatus.set(s);
      comfyuiCandidates = [];
      comfyuiScanNotice = "";
    } catch (e) {
      pushToast("ComfyUI 设置保存失败", { kind: "error" });
    }
  }

  async function save() {
    saving = true;
    try {
      // 注意：feed 现在直接用原图 + ?max=1024 预览，thumb 系统不再需要 UI 配置；
      // 后端 thumb_size / thumb_quality 字段保留但只在 API 层面维护，不会再有 UI 入口。
      cfg = await settingsApi.update({
        watch_dirs: cfg.watch_dirs,
        live_enabled: cfg.live_enabled,
      });
      pushToast("通用设置已保存", { kind: "success" });
    } catch {
      pushToast("通用设置保存失败", { kind: "error" });
    } finally {
      saving = false;
    }
  }

  function addDir() {
    if (!newDir.trim()) return;
    if (!cfg.watch_dirs.includes(newDir.trim())) {
      cfg = { ...cfg, watch_dirs: [...cfg.watch_dirs, newDir.trim()] };
    }
    newDir = "";
  }

  function removeDir(d: string) {
    cfg = { ...cfg, watch_dirs: cfg.watch_dirs.filter((x) => x !== d) };
  }

  // 一次只允许一条扫描在跑（后端 409 兜着），所以禁用和文案都跟着那颗全局进度。
  function rescanLabel(running: boolean) {
    return running ? "扫描中…" : "重新扫描";
  }

  // 手动补一次：自动补扫约一分钟一轮，用户刚出完图不想等。
  // 进度不用这里管——顶部 ScanProgressBar 本来就在轮询 /api/scan/progress。
  async function rescanDir(d: string) {
    try {
      await scanApi.start(d);
      await refreshScanProgress();
      pushToast("正在重新扫描这个目录，找回来的图会自动出现。");
    } catch (e) {
      pushToast(`重新扫描没跑成：${(e as Error).message}`, { kind: "error" });
    }
  }
</script>

{#if open}
  <!-- tabindex + modalFocus：这句 aria-modal 以前是假话——设置打开后焦点还留在侧栏那颗 ⚙ 上，
       按 Tab 走进的是背后的搜索框和类型 chips。现在打开即聚焦、Tab 锁在页内、关掉还给触发它的那颗按钮。 -->
  <div class="fixed inset-0 z-[60] bg-bg" role="dialog" aria-modal="true" aria-label="设置" data-settings-dialog tabindex="-1" use:modalFocus>
    <div class="settings-shell w-full h-full">
      <aside class="settings-rail">
        <div class="settings-rail-head">
          <button class="settings-return" aria-label="返回图库" title="返回图库" onclick={() => (open = false)}>
            <Icon name="arrow-left" size={20} />
          </button>
          <h2>设置</h2>
        </div>
        <div class="settings-search">
          <Icon name="search" size={14} />
          <input type="search" aria-label="搜索设置" placeholder="搜索设置" autocomplete="off" bind:value={filter} />
          {#if filter}
            <button class="settings-search-clear" aria-label="清除搜索" onclick={() => (filter = "")}>
              <Icon name="x" size={14} />
            </button>
          {/if}
        </div>
        <nav class="settings-nav fill-interactions" aria-label="设置分类">
          {#if visibleGroups.length === 0}
            <p class="settings-nav-empty">没有匹配的设置</p>
          {/if}
          {#each visibleGroups as group}
            <p class="settings-nav-group">{group.label}</p>
            {#each group.items as section}
              <button class="settings-nav-item" aria-current={activeId === section.id ? "location" : undefined} aria-controls={`settings-${section.id}`} onclick={() => goToSection(section.label)}>
                <Icon name={navIcons[section.id] ?? ""} size={14} />
                <span>{section.label}</span>
              </button>
            {/each}
          {/each}
        </nav>
      </aside>
      <div class="settings-content min-w-0 overflow-y-auto" bind:this={scroller} onscroll={syncSection}>
        <div class="settings-page fill-interactions">
          {#if shown("appearance")}
            <section id="settings-appearance" class="settings-section" aria-labelledby="settings-appearance-title">
              <h3 id="settings-appearance-title">外观</h3>
              <p class="section-description">深浅色、主题颜色与界面字体。改完立刻生效，不需要保存，也不用重启。</p>
              <AppearanceSettings />
            </section>
          {/if}

          {#if shown("general")}
            <section id="settings-general" class="settings-section" aria-labelledby="settings-general-title">
              <h3 id="settings-general-title">通用</h3>
              <p class="section-description">导入素材，管理监听目录与自动收录。</p>

              {#if onOpenOnboarding}
                <h4 class="settings-group-label">导入</h4>
                <div class="settings-card">
                  <SettingsRow title="从本地文件夹导入" description="选一个文件夹，把里面的图片和视频导入图库；文件留在原处，不搬动。">
                    {#snippet control()}
                      <button class="setting-button" onclick={onOpenOnboarding}>导入目录</button>
                    {/snippet}
                  </SettingsRow>
                </div>
              {/if}

              <h4 class="settings-group-label">监听</h4>
              <div class="settings-card">
                {#if cfgReady}
                  <div class="settings-card-body">
                    <SettingsRow title="自动收录新文件" description="开着时，监听目录里新出现的文件会自动进图库，不用手动导入。">
                      {#snippet control()}
                        <label class="settings-switch"><input type="checkbox" aria-label="自动收录监听目录中的新文件" bind:checked={cfg.live_enabled} /><span class="switch-track"></span></label>
                      {/snippet}
                    </SettingsRow>
                    <SettingsRow title="监听目录" description="图库只读这些目录，不移动、不改名；删掉一行只是不再监听，磁盘文件不动。" top>
                      {#snippet control()}
                        <span>{cfg.watch_dirs.length} 个目录</span>
                      {/snippet}
                      {#snippet children()}
                        <div>
                          {#each cfg.watch_dirs as d}
                            <div class="settings-subrow">
                              <span class="settings-subpath" title={d}>{d}</span>
                              <button class="setting-button setting-button-ghost" disabled={$scanProgress.running} aria-label={`重新扫描监听目录 ${d}`} onclick={() => void rescanDir(d)}>{rescanLabel($scanProgress.running)}</button>
                              <button class="setting-button setting-button-ghost" aria-label={`移除监听目录 ${d}`} onclick={() => removeDir(d)}>移除</button>
                            </div>
                          {/each}
                          {#if cfg.watch_dirs.length === 0}<p class="settings-subempty">尚未添加监听目录</p>{/if}
                        </div>
                        <div class="settings-addrow">
                          <input type="text" aria-label="新增监听目录" bind:value={newDir} placeholder="输入本地目录路径…" onkeydown={(e) => { if (e.key === 'Enter') addDir(); }} />
                          <button class="setting-button" disabled={!newDir.trim()} onclick={addDir}>添加目录</button>
                        </div>
                      {/snippet}
                    </SettingsRow>
                    <div class="settings-card-footer">
                      <span class="settings-hint">监听目录与自动收录一起保存</span>
                      <button class="setting-button bg-accent text-bg" disabled={saving} onclick={save}>{saving ? "保存中…" : "保存通用设置"}</button>
                    </div>
                  </div>
                {:else}
                  <div class="settings-load-state" role="status">
                    <p>{configError ? "暂时无法读取监听设置，请确认图库后台已启动。" : "正在读取监听设置…"}</p>
                    {#if configError}<button class="setting-button" onclick={loadConfig}>重新加载</button>{/if}
                  </div>
                {/if}
              </div>

              <h4 class="settings-group-label">卡片</h4>
              <div class="settings-card">
                <SettingsRow title="第一行显示" description="默认文件名：瀑布流里认的还是那张文件本身，扩展名也一眼分得清 .png 和 .psd。切到提示词则显示这张提示词开头那一句，想按「这是什么」扫图时用；没提示词的照样显示文件名。提示词全文在详情栏和灯箱里。">
                  {#snippet control()}
                    <div class="settings-seg" role="group" aria-label="卡片第一行显示内容">
                      <button type="button" aria-pressed={$cardTitleMode === "filename"} onclick={() => setCardTitleMode("filename")}>文件名</button>
                      <button type="button" aria-pressed={$cardTitleMode === "prompt"} onclick={() => setCardTitleMode("prompt")}>提示词</button>
                    </div>
                  {/snippet}
                </SettingsRow>
              </div>
            </section>
          {/if}

          {#if shown("archived")}
            <section id="settings-archived" class="settings-section" aria-labelledby="settings-archived-title">
              <h3 id="settings-archived-title">已归档目录</h3>
              <p class="section-description">在目录右键点「归档」的目录。图库不再显示它们，但磁盘上的文件夹与文件都没动，恢复后素材原样回来。</p>
              <div class="settings-card">
                {#each archivedFolders as entry (entry.id)}
                  <SettingsRow title={entry.name} description={`${entry.path || entry.name} · 藏起 ${entry.media + entry.texts} 项`}>
                    {#snippet control()}
                      <button class="setting-button" aria-label={`恢复目录 ${entry.name}`} disabled={restoringId === entry.id}
                        onclick={() => void restoreArchived(entry)}>{restoringId === entry.id ? "恢复中…" : "恢复"}</button>
                    {/snippet}
                  </SettingsRow>
                {/each}
                {#if archivedFolders.length === 0}
                  <SettingsRow title="没有已归档的目录" description="想收起某个目录：在左侧目录上点右键 → 归档。它只是不再出现在图库里，文件还在磁盘上。" />
                {/if}
              </div>
            </section>
          {/if}

          {#if shown("shortcuts")}
            <section id="settings-shortcuts" class="settings-section" aria-labelledby="settings-shortcuts-title">
              <h3 id="settings-shortcuts-title">快捷键</h3>
              <p class="section-description">按你的使用习惯调整常用操作。</p>
              <ShortcutSettings />
            </section>
          {/if}

          {#if shown("model-api")}
            <section id="settings-model-api" class="settings-section" aria-labelledby="settings-model-api-title">
              <h3 id="settings-model-api-title">模型API配置</h3>
              <p class="section-description">一家服务商一把 Key：图片、视频、语音与再次创作的云端生成都走它。</p>
              <ModelApiSettings />
            </section>
          {/if}

          {#if shown("reverse")}
            <section id="settings-reverse" class="settings-section" aria-labelledby="settings-reverse-title">
              <h3 id="settings-reverse-title">反推指令</h3>
              <p class="section-description">图片与视频反推各说什么话、默认用哪个模型，都在这一页改。</p>
              <ReversePromptSettings />
            </section>
          {/if}

          {#if shown("comfyui")}
            <section id="settings-comfyui" class="settings-section" aria-labelledby="settings-comfyui-title">
              <h3 id="settings-comfyui-title">ComfyUI</h3>
              <p class="section-description">连接本地 ComfyUI，从图库打开图片或视频中的工作流。</p>
              <div class="settings-card">
                <SettingsRow title="服务地址" description="本地 ComfyUI 的访问地址，改动后要重新探测再保存。">
                  {#snippet control()}
                    <input type="text" aria-label="ComfyUI 服务地址" bind:value={comfyuiUrlInput} placeholder="http://127.0.0.1:8188" />
                    <button class="setting-button" disabled={probing} onclick={refreshComfyui}>{probing ? "探测中…" : "重新探测"}</button>
                  {/snippet}
                </SettingsRow>
                <SettingsRow title="连接状态" description="连不上也能看图，只是打不开工作流与再次创作。">
                  {#snippet control()}
                    <span class="status-dot" class:bg-success={comfyuiStatusLocal?.running} class:bg-danger={comfyuiStatusLocal && !comfyuiStatusLocal.running} class:bg-muted={!comfyuiStatusLocal}></span>
                    <span role="status">{comfyuiStatusLocal?.running ? "已连接 ComfyUI" : probing ? "正在探测服务…" : "未连接 ComfyUI"}</span>
                  {/snippet}
                </SettingsRow>
                {#if !comfyuiStatusLocal?.running && comfyuiStatusLocal?.reason}
                  <p class="comfyui-notice" role="status">{comfyuiStatusLocal.reason}。</p>
                {/if}
                <SettingsRow title="在本机找 ComfyUI" description="换机器、换了端口、或只记得「它开着」时用这个。只扫本机 127.0.0.1 与 ::1，不碰局域网。">
                  {#snippet control()}
                    <button class="setting-button" disabled={scanning} onclick={() => void scanComfyui()}>{scanning ? "扫描中…" : "扫描本机 ComfyUI"}</button>
                  {/snippet}
                </SettingsRow>
                {#if comfyuiCandidates.length}
                  <ul class="comfyui-found">
                    {#each comfyuiCandidates as item (item.url)}
                      <li>
                        <span class="comfyui-found-url">{item.url}</span>
                        <span class="comfyui-found-version">ComfyUI {item.version}</span>
                        <button class="setting-button" aria-label={`改用 ${item.url}`} disabled={applyingComfyuiUrl !== ""} onclick={() => void useComfyuiCandidate(item.url)}>
                          {applyingComfyuiUrl === item.url ? "切换中…" : "用这个"}
                        </button>
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if comfyuiScanNotice}
                  <p class="comfyui-notice" role="status">{comfyuiScanNotice}</p>
                {/if}
                <SettingsRow title="工作流集成" description="ComfyUI 运行时，带有工作流的图片或视频会显示打开按钮。">
                  {#snippet control()}
                    <label class="settings-switch"><input type="checkbox" aria-label="启用工作流一键打开" bind:checked={comfyuiEnabledLocal} /><span class="switch-track"></span></label>
                  {/snippet}
                </SettingsRow>
                <div class="settings-card-footer">
                  <span class="settings-hint">地址与开关一起保存</span>
                  <button class="setting-button bg-accent text-bg" onclick={saveComfyui}>保存 ComfyUI 设置</button>
                </div>
              </div>
            </section>
          {/if}

          {#if shown("clone")}
            <section id="settings-clone" class="settings-section" aria-labelledby="settings-clone-title">
              <h3 id="settings-clone-title">再次创作</h3>
              <p class="section-description">换一份工作流，图片卡上的「再次创作」立刻跟着换；出图就地存回 ComfyUI 的输出目录，图库直接认领那一张，不另建文件夹。</p>
              <CloneTemplates />
            </section>
          {/if}

          {#if shown("media")}
            <section id="settings-media" class="settings-section" aria-labelledby="settings-media-title">
              <h3 id="settings-media-title">媒体组件</h3>
              <p class="section-description">视频封面、音频波形与视频提示词读取由内置的 ffmpeg / ffprobe 完成。</p>
              <div class="settings-card">
                <SettingsRow title="ffmpeg / ffprobe" description={`缺了它们不会报错，只会让封面、波形和视频提示词静默变空。当前：${mediaTools.text}`} top>
                  {#snippet control()}
                    <span class="status-dot" class:bg-success={mediaTools.ok} class:bg-danger={!mediaTools.ok}></span>
                    <span role="status">{mediaProbing ? "正在检测…" : mediaTools.ok ? "组件正常" : "组件缺失"}</span>
                    <button class="setting-button" disabled={mediaProbing} onclick={refreshMediaTools}>{mediaProbing ? "检测中…" : "重新检测"}</button>
                  {/snippet}
                  {#if mediaTools.hint}
                    {#snippet children()}
                      <p class="settings-hint">{mediaTools.hint}</p>
                    {/snippet}
                  {/if}
                </SettingsRow>
              </div>
            </section>
          {/if}

          {#if shown("update")}
            <section id="settings-update" class="settings-section" aria-labelledby="settings-update-title">
              <h3 id="settings-update-title">软件更新</h3>
              <p class="section-description">检查新版本由你决定何时下载与安装。</p>
              <UpdatePanel />
            </section>
          {/if}

          {#if shown("about")}
            <section id="settings-about" class="settings-section" aria-labelledby="settings-about-title">
              <h3 id="settings-about-title">关于</h3>
              <p class="section-description">闪寻空间 · Seek-X</p>
              <div class="settings-card">
                <SettingsRow title="闪寻空间" description="本地素材图库：图片、视频、音频、文本在同一套目录与标签里翻看、搜索、对比。">
                  {#snippet control()}
                    <span class="setting-row-mono">{$updateStatus ? `v${$updateStatus.current_version}` : "网页版"}</span>
                  {/snippet}
                </SettingsRow>
                <SettingsRow title="内置字体" description="界面与正文用字是寒蝉德黑体（ChillDINGothic，ChillType 出品）的子集化改名版，只保留界面与常用中文需要的字形。原字体按 SIL OFL 1.1 授权分发，授权原文随安装包一起分发在安装目录的 resources/OFL-SeekX-Sans.txt。" top>
                  {#snippet control()}
                    <span class="setting-row-mono">SeekX Sans · OFL 1.1</span>
                  {/snippet}
                </SettingsRow>
                <SettingsRow title="开发者" description="苏醒。有问题、想要新功能，或者只是想说一句好用，都可以直接找我。" top>
                  {#snippet children()}
                    <div class="about-contacts">
                      <button class="about-qr" onclick={() => (qr = "wechat")}>
                        <img src={wechatContact} alt="微信二维码：扫码添加开发者苏醒" width="408" height="408" />
                        <span>联系开发者</span>
                      </button>
                      <button class="about-qr" onclick={() => (qr = "reward")}>
                        <img src={rewardQr} alt="微信收款码：请开发者喝一杯" width="408" height="408" />
                        <span>赞赏支持</span>
                      </button>
                      <p class="settings-hint">左边加微信，右边请我喝杯咖啡。都是自愿，用着开心最重要。</p>
                    </div>
                  {/snippet}
                </SettingsRow>
                {#if onOpenOnboarding}
                  <SettingsRow title="新手引导" description="重新走一遍导入目录、监听与对比的用法。">
                    {#snippet control()}
                      <button class="setting-button" onclick={onOpenOnboarding}>打开引导</button>
                    {/snippet}
                  </SettingsRow>
                {/if}
              </div>
            </section>
          {/if}

          {#if visibleGroups.length === 0}
            <p class="settings-empty" role="status">没有匹配「{filter}」的设置，换个词试试。</p>
          {/if}
        </div>
      </div>
    </div>
    {#if qr}
      <div class="about-zoom" role="dialog" aria-modal="true" aria-label={qrLabel} tabindex="-1" use:modalFocus onclick={() => (qr = null)}
        onkeydown={(e) => { if (e.key === "Enter" || e.key === " ") qr = null; }}>
        <figure class="about-zoom-figure">
          <img src={qrImage} alt={qrLabel} />
          <figcaption>{qr === "reward" ? "赞赏支持：扫码请开发者喝一杯" : "联系方式：扫码添加苏醒的微信"}</figcaption>
        </figure>
        <button class="setting-button" onclick={() => (qr = null)}>关闭</button>
      </div>
    {/if}
  </div>
{/if}

<style>
  .settings-shell { display: grid; grid-template-columns: 264px minmax(0, 1fr); overflow: hidden; color: var(--text-1); background: var(--ink-0); }
  .settings-rail { display: flex; flex-direction: column; min-height: 0; padding: var(--sp-5) var(--sp-3) var(--sp-4); background: var(--ink-1); border-right: 1px solid var(--line-soft); }
  .settings-rail-head { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-05) var(--sp-1) var(--sp-4); }
  .settings-rail-head h2 { font-size: var(--fs-md); font-weight: 600; }
  .settings-return { display: flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: var(--r-1); color: var(--text-2); }
  .settings-search { position: relative; display: flex; align-items: center; margin: 0 var(--sp-1) var(--sp-3); }
  .settings-search > :global(svg) { position: absolute; left: 11px; color: var(--text-3); pointer-events: none; }
  .settings-search input { width: 100%; height: 34px; padding: 0 var(--sp-8) 0 var(--sp-8); font-size: var(--fs-sm); color: var(--text-1); background: var(--ink-0); border: 1px solid var(--line-soft); border-radius: var(--r-1); }
  .settings-search input::placeholder { color: var(--text-3); }
  .settings-search input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
  .settings-search input:focus { border-color: var(--line-strong); background: var(--ink-2); outline: none; }
  .settings-search-clear { position: absolute; right: 5px; display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: var(--r-1); color: var(--text-3); }
  .settings-nav { display: flex; flex-direction: column; gap: var(--sp-05); min-height: 0; overflow-y: auto; }
  .settings-nav-group { margin: var(--sp-4) 0 var(--sp-1); padding: 0 var(--sp-3); font-size: var(--fs-2xs); letter-spacing: var(--track-badge); color: var(--text-3); }
  .settings-nav-group:first-child { margin-top: var(--sp-05); }
  .settings-nav-item { display: flex; align-items: center; gap: var(--sp-3); width: 100%; padding: var(--sp-2) var(--sp-3); border-radius: var(--r-1); text-align: left; font-size: var(--fs-sm); line-height: var(--lh-label); color: var(--text-2); }
  .settings-nav-item :global(svg) { flex-shrink: 0; opacity: .7; }
  .settings-nav-item:hover { color: var(--text-1); }
  .settings-nav-item[aria-current="location"] { color: var(--text-1); background: var(--ink-3); }
  .settings-nav-item[aria-current="location"] :global(svg) { color: var(--accent-text); opacity: 1; }
  .settings-nav-empty { padding: var(--sp-3); font-size: var(--fs-sm); color: var(--text-3); }
  .settings-nav-item:focus-visible { outline: none; background: var(--ink-4); text-decoration: underline; text-underline-offset: 4px; }
  .settings-content { min-height: 0; background: var(--ink-0); overscroll-behavior: contain; scrollbar-gutter: stable; }
  /* 内容宽度跟着窗口长：窄时贴满，宽时最多加到 1440px 再居中留白，左右内边距按视口同步缩放。
     以前固定 820px，窗口最大化后两侧各空 700px 以上，看起来像页面坏了一半。 */
  .settings-page { width: min(100%, 1440px); padding: 40px clamp(var(--sp-6), 4.4vw, 84px) 120px; margin: 0 auto; }
  .settings-section { padding-bottom: var(--sp-8); margin-bottom: var(--sp-8); border-bottom: 1px solid var(--line-soft); scroll-margin-top: 28px; }
  .settings-section:last-child { padding-bottom: 0; margin-bottom: 0; border-bottom: 0; }
  .settings-section h3 { margin-bottom: var(--sp-2); font-size: var(--fs-lg); font-weight: 700; }
  .section-description { margin-bottom: var(--sp-6); max-width: 88ch; font-size: var(--fs-sm); line-height: var(--lh-read); color: var(--text-3); }
  .settings-load-state { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-5) var(--sp-5); font-size: var(--fs-sm); color: var(--text-2); flex-wrap: wrap; }
  .about-contacts { display: flex; align-items: flex-start; flex-wrap: wrap; gap: var(--sp-4); }
  /* 缩略图也要能直接扫出来，所以给到 168px；点开还有大图。 */
  .about-qr { display: flex; flex-direction: column; align-items: center; gap: var(--sp-2); width: 190px; padding: var(--sp-3); border-radius: var(--r-2); background: var(--ink-0); font-size: var(--fs-xs); line-height: var(--lh-ui); color: var(--text-2); }
  .about-qr img { width: 168px; height: auto; border-radius: var(--r-1); background: var(--text-1); }
  .about-contacts .settings-hint { flex: 1 1 220px; }
  .about-zoom { position: fixed; inset: 0; z-index: 5; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-4); padding: var(--sp-8); background: rgb(var(--ink-rgb-0) / 0.88); }
  .about-zoom-figure { display: flex; flex-direction: column; align-items: center; gap: var(--sp-4); margin: 0; }
  .about-zoom img { max-width: min(90vw, 440px); max-height: 62%; border-radius: var(--r-2); background: var(--text-1); }
  .about-zoom figcaption { font-size: var(--fs-sm); color: var(--text-2); }
  /* 这两块是直接挂在 .settings-card 上的（不是 SettingsRow 的正文），卡片不给内边距，
     不写 --sp-5 就贴着边框，和上下行的文字差出一整档。 */
  .comfyui-found { display: flex; flex-direction: column; gap: var(--sp-2); margin: var(--sp-3) 0 0; padding: 0 var(--sp-5); list-style: none; }
  .comfyui-found li { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3); border-radius: var(--r-2); background: var(--ink-0); font-size: var(--fs-sm); }
  .comfyui-found-url { flex: 1 1 auto; font-family: var(--font-mono); color: var(--text-1); }
  .comfyui-found-version { font-size: var(--fs-xs); color: var(--text-3); }
  .comfyui-notice { margin: var(--sp-3) 0 0; padding: 0 var(--sp-5); font-size: var(--fs-xs); line-height: var(--lh-read); color: var(--text-2); }
  @media (max-width: 1180px) {
    .settings-shell { grid-template-columns: 228px minmax(0, 1fr); }
  }
  @media (max-width: 860px) {
    .settings-shell { grid-template-columns: 196px minmax(0, 1fr); }
  }
  @media (max-width: 640px) {
    .settings-shell { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    .settings-rail { padding: var(--sp-3) var(--sp-3) var(--sp-2); border-right: 0; border-bottom: 1px solid var(--line-soft); }
    .settings-nav { flex-direction: row; overflow-x: auto; }
    .settings-nav-item { flex-shrink: 0; }
    .settings-nav-group { display: none; }
  }
</style>
