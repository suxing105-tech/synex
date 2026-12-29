import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import CloneModal from '../components/CloneModal.svelte';
import { ICON_PATHS } from '../lib/icons';
import { comfyuiApi, imagesApi } from '../lib/api';
import { EMPTY_CLONE_JOB, applyCloneProgress, cloneJob, cloneOpen } from '../lib/clone';
import { comfyuiStatus } from '../lib/stores';
import { clearToasts, toasts } from '../lib/toast';
import { resetPromptSkills } from '../lib/prompt-skills';
import { resetCharacterPresets } from '../lib/character-presets';

const TPL = {
  id: 1, name: 'Qwen 多图编辑', is_active: true, default_prompt: '工作流里写的那句',
  created_at: '', updated_at: '', node_count: 4, prompt_count: 2, reference_count: 1, control_count: 2,
  slots: [
    { kind: 'prompt', node: '582', input: 'prompt', label: '完整提示词' },
    { kind: 'image', node: '543', input: 'image', label: '人物参考' },
    { kind: 'select', node: '13', input: 'aspect_ratio', label: '比例', options: ['1:1', '16:9'], value: '1:1' },
    { kind: 'number', node: '13', input: 'megapixels', label: '百万像素', value: 1.4, min: 0.5, max: 4, step: 0.1 },
  ],
};
/** 生成方式不再是看得见的标签（小字删掉了），只剩参考图这一组的可访问名。 */
const modeNode = (label: string) => document.querySelector(`[aria-label="参考图（${label}）"]`);

const SOURCE = { id: 7, item_type: 'media', kind: 'image', filename: 'source.png', path: 'D:/source.png', original_url: '/api/images/7/file', width: 800, height: 600 } as any;

const http = vi.fn();
// vi.mock 的工厂会被提升，取不到上面声明的 TPL / http，所以路由表挂到 globalThis 由用例现填。
vi.mock('../lib/api', () => ({
  itemsApi: { list: vi.fn(async () => ({ items: [], total: 0, counts: { image: 0, video: 0, audio: 0, text: 0 } })) },
  imagesApi: {
    list: vi.fn(async () => ({ items: [], total: 0 })),
    import: vi.fn(async () => ({ saved: [], skipped: [] })),
    // 真机从资源管理器拖进来的是磁盘路径，入库走这一条（见 native-drop / importPaths）
    copyFiles: vi.fn(async () => ({ saved: [], skipped: [] })),
  },
  comfyuiApi: { status: vi.fn(async () => ({ running: true, enabled: true, url: 'http://127.0.0.1:8188' })) },
  http: (path: string, init?: RequestInit) => (globalThis as any).__http(path, init),
}));
(globalThis as any).__http = http;

function routes(map: Record<string, unknown>) {
  http.mockImplementation(async (path: string, init?: RequestInit) => {
    const key = Object.keys(map).find((k) => path.startsWith(k));
    if (!key) throw new Error(`未预演的接口：${path}`);
    const value = map[key];
    return typeof value === 'function' ? (value as (i?: RequestInit) => unknown)(init) : value;
  });
}

const NO_SOURCES = { references: [], template_id: null, source_image_id: null, dropped: 0 };

const baseRoutes = () => ({
  '/api/clone/templates': { items: [TPL] },
  '/api/clone/sources/7': NO_SOURCES,
  '/api/clone/jobs/current': EMPTY_CLONE_JOB,
  '/api/images/7/reverse-prompts': { items: [] },
  '/api/images/7': { id: 7, filename: 'source.png', positive_prompt: '' },
  // 开弹窗现在会读一次云端可用性：不预演它，每条用例都会甩一个「未预演的接口」异常。
  // 默认按「还没填云端 Key」回，要用云端的用例在自己的路由表里覆盖这一条。
  '/api/clone/cloud/status': {
    cloud_max_single_coins: 0, cloud_max_daily_coins: 0,
    availability: { available: false, reason: '还没有可用的云端账号' },
    accounts: [], presets: [], pending: [], seeded: true,
    spend: { today_coins: 0, month: '2026-11', counts: {}, month_coins: 0, recent: [] },
  },
});

/** 打开弹窗并等模板落地：模板没读回来之前，提示词框、参考位、生成按钮整块都不渲染。 */
async function ready(over: Record<string, unknown> = {}) {
  const screen = render(CloneModal, { open: true, image: SOURCE, onClose: () => {}, ...over });
  await screen.findByLabelText('提示词');
  return screen;
}

afterEach(() => {
  cleanup();
  http.mockReset();
  // 试听那几条用 spyOn 顶掉了 play/pause，不收干净会漏给后面的用例
  vi.restoreAllMocks();
  // 拉高手柄那档存的是 localStorage，不清的话拖高那一轮的用例会污染「空着只有两行」那条
  localStorage.removeItem('suxing.clonePromptH');
  clearToasts();
  // 技能清单是模块级快照，不清的话前一条用例拉的默认值会漏给后一条
  resetPromptSkills();
  // 角色资产预设同样是模块级快照，口径同上
  resetCharacterPresets();
  cloneJob.set(EMPTY_CLONE_JOB);
  comfyuiStatus.set({ running: true, enabled: true, url: 'http://127.0.0.1:8188', checked_at: 0 });
});

it('后端带回来的参考格清单是 snake_case：悬停标题不能是「undefined｜文件名」', async () => {
  // 真实接口发的是 slot_label（见 GET /api/clone/templates），这份预演就照它写。
  const wire = {
    ...TPL,
    media_kind: 'video',
    soundtracks: 0,
    reference_cells: [
      { key: '188.image', kind: 'image', ordinal: 1, label: '图片1', name: '', slot_label: '加载图像', tag: '<Picture 1>' },
      { key: '185.video', kind: 'video', ordinal: 1, label: '视频1', name: '', slot_label: 'Load Video (Upload)', tag: '<Video 1>' },
    ],
  };
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [wire] } });
  const screen = await ready();
  expect(screen.getByTitle(/^加载图像｜source\.png$/)).toBeTruthy();
  // 空着的视频位不占格子（合并行只画已填的 + 末尾一颗不绑族的「+ 参考」）
  expect(screen.queryByText('视频1')).toBeNull();
  expect(screen.getByRole('button', { name: '添加参考素材' })).toBeTruthy();
  expect(screen.container.querySelector('[title^="undefined"]')).toBeNull();
});

it('参考位显示成「图片N」并带节点标题，提示词先留空但一键能填回工作流内置那句', async () => {
  routes(baseRoutes());
  const screen = await ready();
  expect(screen.getByText('图片1')).toBeTruthy();
  expect(screen.getByTitle(/^人物参考｜/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '替换图片1' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '移除图片1' })).toBeTruthy();
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('');
  await fireEvent.click(screen.getByRole('button', { name: '载入工作流内置提示词' }));
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('工作流里写的那句');
});

it('提示词预填：图片自带的 ComfyUI 提示词优先', async () => {
  routes({ ...baseRoutes(), '/api/images/7': { id: 7, positive_prompt: '图里带的' } });
  const screen = await ready();
  await tick();
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('图里带的');
});

it('图片没带提示词时用最新一条中文反推提示词', async () => {
  routes({ ...baseRoutes(), '/api/images/7/reverse-prompts': { items: [{ prompt_zh: '' }, { prompt_zh: '反推出来的画面' }] } });
  const screen = await ready();
  await tick();
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('反推出来的画面');
});

it('比例与百万像素收进参数面板：默认值在面板里点得中，选完写回同一批槽位键', async () => {
  routes(baseRoutes());
  const screen = await ready();
  expect(screen.queryByRole('dialog', { name: /^(画面参数|音频参数)$/ })).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  expect(await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ })).toBeTruthy();
  // 当前值以 aria-pressed 标出来，不再是一个看不出选了的 select
  expect(screen.getByRole('button', { name: '1:1' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: '1.4MP' }).getAttribute('aria-pressed')).toBe('true');
  const box = screen.getByRole('button', { name: '16:9' }).querySelector('.cm-ratio-box') as HTMLElement;
  expect(parseFloat(box.style.width)).toBeGreaterThan(parseFloat(box.style.height));
  await fireEvent.click(screen.getByRole('button', { name: '16:9' }));
  // 档位那一排里已经有 0.5 / 1.5 这种带小数的，整数就得写成 2.0，
  // 一排两种写法读着像单位不一样（提交出去的数仍是 2，看下面那条）
  await fireEvent.click(screen.getByRole('button', { name: '2.0MP' }));
  expect((screen.getByLabelText('百万像素') as HTMLInputElement).value).toBe('2');
  // 底部那颗 pill 就是当前选择的汇总
  expect(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }).textContent).toContain('16:9 / 2MP');
});

it('MiniMax 音频参数用音频标题和中文选项，切换时保留可提交的音色值', async () => {
  const audioTemplate = {
    ...TPL,
    id: 9,
    name: 'MiniMax 音频API',
    media_kind: 'audio',
    engine: 'cloud',
    is_cloud: true,
    provider: 'minimax',
    model: 'minimax-audio',
    slots: [
      { kind: 'prompt', node: 'model', input: 'prompt', label: '完整提示词' },
      { kind: 'select', node: 'model', input: 'voice_id', label: '系统音色',
        options: ['female-tianmei', 'male-qn-qingse'],
        option_labels: { 'female-tianmei': '女声·甜美', 'male-qn-qingse': '男声·青涩' },
        value: 'female-tianmei' },
      { kind: 'select', node: 'model', input: 'emotion', label: '情绪',
        options: ['neutral', 'happy'], option_labels: { neutral: '中性', happy: '开心' }, value: 'neutral' },
    ],
  };
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [audioTemplate] } });
  const screen = await ready({ image: { ...SOURCE, kind: 'audio' } });

  const pill = screen.getByRole('button', { name: '音频参数' });
  expect(pill.textContent).toContain('设置音频参数');
  await fireEvent.click(pill);
  const dialog = await screen.findByRole('dialog', { name: '音频参数' });
  expect(dialog).toBeTruthy();
  expect(screen.getByRole('button', { name: '女声·甜美' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '中性' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'female-tianmei' })).toBeNull();

  const maleVoice = screen.getByRole('button', { name: '男声·青涩' });
  await fireEvent.click(maleVoice);
  expect(maleVoice.getAttribute('aria-pressed')).toBe('true');
});

it('Esc 只收起参数面板，不会把整个再次创作弹窗关掉', async () => {
  routes(baseRoutes());
  const onClose = vi.fn();
  const screen = await ready({ onClose });
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: /^(画面参数|音频参数)$/ })).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText('提示词')).toBeTruthy();
});

it('参考图能关掉，那个位置变成「+ 参考」，从图库挑一张又能接着生成', async () => {
  const PICKED = { id: 88, filename: 'ref.png', path: 'D:/ref.png', kind: 'image', original_url: '/api/images/88/file', thumbnail_url: '/api/images/88/file', width: 400, height: 900 } as any;
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED], total: 1 });
  routes(baseRoutes());
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '写点什么' } });
  await fireEvent.click(screen.getByRole('button', { name: '移除图片1' }));
  expect(screen.queryByRole('button', { name: '移除图片1' })).toBeNull();
  // 参考位没放满就不许生成，而不是提交后让后端报错
  expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(true);
  await fireEvent.click(screen.getByRole('button', { name: '添加图片1参考图' }));
  const picker = await screen.findByRole('dialog', { name: '选一张参考图' });
  await fireEvent.click(await screen.findByRole('button', { name: 'ref.png' }));
  expect(picker).toBeTruthy();
  expect(screen.getByTitle(/^人物参考｜ref\.png$/)).toBeTruthy();
  const generate = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
  await vi.waitFor(() => expect(generate.disabled).toBe(false));
});

it('来源说当初喂了两张：参考位仍旧只摆被点的这一张', async () => {
  // 2026-11-29 苏醒（照图）：「左边和参考图1，永远显示当前缩略图这张图，不要带原本的生图信息」。
  // 这两张当初喂进去的图不再自动占位，要多图是用户自己点「+ 参考」。
  const REF = (id: number, name: string) => ({ id, filename: name, path: `D:/${name}`, kind: 'image', original_url: `/api/images/${id}/file`, thumbnail_url: `/api/images/${id}/file`, width: 400, height: 900 });
  const two = { ...TPL, reference_count: 2, slots: [...TPL.slots, { kind: 'image', node: '564', input: 'image', label: '背景参考' }] };
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [two] },
    '/api/clone/sources/7': {
      references: [REF(40, '猫.png'), REF(471, '帽子.png')],
      template_id: 3, source_image_id: null, dropped: 0, origin: 'file',
    },
  });
  const screen = await ready();
  expect(screen.getByTitle(/^人物参考｜source\.png$/)).toBeTruthy();
  expect(screen.queryByTitle(/^人物参考｜猫\.png$/)).toBeNull();
  expect(screen.queryByTitle(/^背景参考｜帽子\.png$/)).toBeNull();
  expect(screen.queryByRole('button', { name: '替换图片2' })).toBeNull();   // 第二格还空着
  expect(modeNode('单图编辑')).toBeTruthy();
  expect(screen.getByRole('button', { name: '添加图片2参考图' })).toBeTruthy();
});

it('来源没记下参考图时也不再解释一句：参考位本来就是被点的这一张', async () => {
  const PICKED = { id: 88, filename: 'ref.png', path: 'D:/ref.png', kind: 'image', original_url: '/api/images/88/file', thumbnail_url: '/api/images/88/file', width: 400, height: 900 } as any;
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED], total: 1 });
  routes({
    ...baseRoutes(),
    '/api/clone/sources/7': { references: [], template_id: null, source_image_id: null, dropped: 0, origin: 'unrecorded' },
  });
  const screen = await ready();
  const note = () => screen.container.querySelector('.cm-composer')!.getAttribute('title') ?? '';
  // 那句「没找到当初用的参考图，先放了它自己当参考」跟着来源摆位一起撤了：
  // 参考位不再去找当初那几张，没打算用它们，就没必要为它们解释
  expect(screen.getByTitle(/^人物参考｜source\.png$/)).toBeTruthy();
  expect(note()).not.toContain('先放了它自己当参考');
  expect(note()).not.toContain('当初');
  await fireEvent.click(screen.getByRole('button', { name: '替换图片1' }));
  await fireEvent.click(await screen.findByRole('button', { name: 'ref.png' }));
  await vi.waitFor(() => expect(screen.getByTitle(/^人物参考｜ref\.png$/)).toBeTruthy());
  expect(note()).not.toContain('先放了它自己当参考');
});

it('普通导入的图片不解释来源：没带 workflow 就不该冒出一句「当初没记下参考图」', async () => {
  routes(baseRoutes());
  const screen = await ready();
  expect(screen.container.querySelector('.cm-composer')!.getAttribute('title')).not.toContain('先放了它自己当参考');
  expect(screen.container.querySelector('.cm-composer')!.getAttribute('title')).not.toContain('已经不在图库里了');
});

it('还没有模板时不是一句空提示，而是直接把人带去设置导入', async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [] } });
  const onOpenSettings = vi.fn();
  const screen = render(CloneModal, { open: true, image: SOURCE, onClose: () => {}, onOpenSettings });
  await screen.findByText(/还没有工作流/);
  await fireEvent.click(screen.getByRole('button', { name: '去设置里看说明' }));
  expect(onOpenSettings).toHaveBeenCalledWith('再次创作');
});

it('ComfyUI 真没在跑时顶上有一条说得清的提示，点「重新探测」就换掉', async () => {
  routes(baseRoutes());
  // 开弹窗会自己补测一次，所以这里得让「确实没跑」这件事是真的，横幅才不是一闪而过
  let alive = false;
  const status = comfyuiApi.status as ReturnType<typeof vi.fn>;
  status.mockImplementation(async () => ({ running: alive, enabled: true, url: 'http://127.0.0.1:8188' }));
  comfyuiStatus.set({ running: false, enabled: true, url: 'http://127.0.0.1:8188', checked_at: 0 });
  const screen = await ready();
  expect(screen.getByText(/连不上 ComfyUI/)).toBeTruthy();
  alive = true;
  await fireEvent.click(screen.getByRole('button', { name: '重新探测' }));
  await vi.waitFor(() => expect(get(comfyuiStatus).running).toBe(true));
  expect(screen.queryByText(/连不上 ComfyUI/)).toBeNull();
  // 还原默认预演，别把这个 mock 留给后面的用例
  status.mockImplementation(async () => ({ running: true, enabled: true, url: 'http://127.0.0.1:8188' }));
});

it('提示词为空不许生成；提交的是模板声明过的槽位键', async () => {
  let submitted: Record<string, unknown> | null = null;
  routes({
    ...baseRoutes(),
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  const generate = screen.getByRole('button', { name: '生成' });
  expect((generate as HTMLButtonElement).disabled).toBe(true);
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '换一张同款的画面' } });
  await fireEvent.click(generate);
  await tick();
  expect(submitted).toMatchObject({
    template_id: 1,
    prompt: '换一张同款的画面',
    references: [{ slot: '543.image', image_id: 7 }],
    controls: { '13.aspect_ratio': '1:1', '13.megapixels': 1.4 },
    source_image_id: 7,
  });
});

it('生成中按钮变成状态并给出取消；弹窗重开还接得上同一个任务', async () => {
  const running = { active: true, job_id: 'j1', state: 'running', running: true, template_id: 1, image_ids: [] };
  routes({ ...baseRoutes(), '/api/clone/jobs/current': running });
  // 弹窗一开就先接住后端正在跑的任务，所以这里的初始态本身就是「生成中」
  const screen = await ready();
  expect(screen.getByRole('button', { name: '取消' })).toBeTruthy();
  // 按钮不消失，只是变成进度本身：用户随时知道现在卡在哪一步
  expect(screen.getByRole('button', { name: '生成中…' }).getAttribute('disabled')).not.toBeNull();
  cleanup();
  // 关掉再开：任务在后端内存里跑着，弹窗重建不该让它看起来被丢了
  const again = await ready();
  await again.findByRole('button', { name: '取消' });
});

it('生成完成后在弹窗里给出这次出的图，点它跳到图库里那张', async () => {
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const onOpenImage = vi.fn();
  const screen = await ready({ onOpenImage });
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '写点什么' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  applyCloneProgress({ active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [41] });
  await tick();
  const hero = await screen.findByRole('button', { name: '在图库中打开刚生成的第 41 张' });
  // 顶上那一格吃的是 1024 那张预览，不是小缩略图那档 256
  expect((hero.querySelector('img') as HTMLImageElement).getAttribute('src')).toContain('/api/images/41/file?max=1024');
  await fireEvent.click(hero);
  // 带上 kind：图片进「原图 vs 产出图」对比，视频要进播放器，父组件靠这个分派
  expect(onOpenImage).toHaveBeenCalledWith(41, 'image');
});

it('后端那句中文错误原样显示，不糊成一句生成失败', async () => {
  routes({ ...baseRoutes(), '/api/clone/generate': () => { throw Object.assign(new Error('409'), { detail: '已有任务在生成，先等它跑完' }); } });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '随便写点什么' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  expect(await screen.findByText('已有任务在生成，先等它跑完')).toBeTruthy();
});

/** 工作流原生支持 16 张参考图（下游那个节点是 autogrow 输入组），只连了一台 LoadImage。 */
const TPL_MULTI = {
  ...TPL, id: 2, name: '多图编辑 16 位',
  slots: [
    { kind: 'prompt', node: '582', input: 'prompt', label: '完整提示词' },
    { kind: 'image', node: '543', input: 'image', label: '人物参考', grow: { node: '582', group: 'images', names: ['image_2', 'image_3'] } },
  ],
};
const PICKED_REF = { id: 88, filename: 'ref.png', path: 'D:/ref.png', kind: 'image', original_url: '/api/images/88/file', thumbnail_url: '/api/images/88/file', width: 400, height: 900 } as any;

it('工作流能吃多张图时说清最多吃几张，默认一张＝单图编辑', async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [TPL_MULTI] } });
  const screen = await ready();
  expect(screen.getByText('图片1')).toBeTruthy();
  expect(modeNode('单图编辑')).toBeTruthy();
  // 「最多吃几张」不再是段落小字，收在 + 参考的悬停提示里
  expect(screen.getByRole('button', { name: '添加图片2参考图' }).getAttribute('title')).toContain('最多吃 3 张');
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '写点什么' } });
  await vi.waitFor(() => expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(false));
});

it('续位填了就以 node.input::image_N 的键交回后端，真槽位那张还在', async () => {
  let submitted: { references: { slot: string; image_id: number }[] } | null = null;
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED_REF], total: 1 });
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [TPL_MULTI] },
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '写点什么' } });
  await fireEvent.click(screen.getByRole('button', { name: '添加图片2参考图' }));
  await screen.findByRole('dialog', { name: '选一张参考图' });
  await fireEvent.click(await screen.findByRole('button', { name: 'ref.png' }));
  await vi.waitFor(() => expect(screen.getByTitle(/^人物参考｜ref\.png$/)).toBeTruthy());
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await vi.waitFor(() => expect(submitted).toBeTruthy());
  expect(submitted!.references).toEqual([{ slot: '543.image', image_id: 7 }, { slot: '543.image::image_2', image_id: 88 }]);
});

it('底部那颗「工作流」按钮里能切到另一份工作流，参考位跟着重填', async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [TPL, TPL_MULTI] } });
  const screen = await ready();
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
  expect(screen.queryByRole('menuitemradio')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await screen.findByRole('menu', { name: '工作流' });
  await fireEvent.click(screen.getByRole('menuitemradio', { name: /多图编辑 16 位/ }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('多图编辑 16 位'));
  // 换工作流 = 换一套槽位：回到「被点的那张图填第一位 + 两个空续位」，菜单也收起来
  expect(screen.getByRole('button', { name: '替换图片1' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '添加图片2参考图' })).toBeTruthy();
  expect(screen.queryByRole('menu', { name: '工作流' })).toBeNull();
});

it('弹窗里直接加载本地工作流 JSON：解析槽位、落库、立刻切到新模板', async () => {
  const WF = { '582': { class_type: 'TextEncodeQwenImage21', inputs: { prompt: '新工作流里的那句' } } };
  const created = { ...TPL, id: 9, name: '新的工作流', slots: [{ kind: 'prompt', node: '582', input: 'prompt', label: '完整提示词' }] };
  const inspected: Record<string, unknown>[] = [];
  routes({
    // 路由表按插入顺序取第一个 startsWith，更具体的键必须排在 /api/clone/templates 前面
    '/api/clone/templates/inspect': (init?: RequestInit) => {
      inspected.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { slots: created.slots, candidates: [], nodes: [], default_prompt: '新工作流里的那句', warnings: [], suggested_name: '新的工作流' };
    },
    '/api/clone/jobs/current': EMPTY_CLONE_JOB,
    '/api/clone/templates': (init?: RequestInit) => (init?.method === 'POST' ? created : { items: [TPL, created] }),
    '/api/images/7/reverse-prompts': { items: [] },
    '/api/images/7': { id: 7, filename: 'source.png', positive_prompt: '' },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  const input = (await screen.findByLabelText('选择本地工作流 JSON')) as HTMLInputElement;
  const file = new File([JSON.stringify(WF)], '我的多图.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => JSON.stringify(WF) });
  await fireEvent.change(input, { target: { files: [file] } });
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('新的工作流'));
  expect(inspected[0].workflow).toEqual(WF);
  // 底部那颗按钮也跟着换名，用户随时知道自己在用哪一份
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('新的工作流');
});

it('选了个不是 JSON 的文件，说清楚原因而不是默默什么都不发生', async () => {
  routes(baseRoutes());
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  const input = (await screen.findByLabelText('选择本地工作流 JSON')) as HTMLInputElement;
  const file = new File(['{ 不是 json'], '坏了.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => '{ 不是 json' });
  await fireEvent.change(input, { target: { files: [file] } });
  expect(await screen.findByText(/不是合法的 JSON/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
});

it('参考是一排缩略图：格子不叠、装不下整排换行', async () => {
  // 2026-11-10 苏醒照旧图：「改回类似之前的这种版式」——参考从「左栏斜压的一摞」改回横排。
  // 老约束没变：素材那一块不许把提示词框顶出弹窗，只是换个方向守：装不下整排自己换行。
  const source = readFileSync("src/components/CloneModal.svelte", "utf8");
  expect(source).toMatch(/\.cm-input-row \{[^}]*flex-direction:\s*column/);
  expect(source).toMatch(/\.cm-ref-stack \{[^}]*flex-wrap:\s*wrap/);
  // 叠放那套整个撤了：负 margin 的露出量、按张数算的两个数、悬停摊开量，一个都不许留
  expect(source).not.toMatch(/\.cm-ref-stack \.cm-ref-cell \{[^}]*margin-top:/);
  expect(source).not.toContain('--step');
  expect(source).not.toContain('refStep');
  expect(source).not.toContain('refSpread');
  // --z 仍旧顺着给：鼠标抬起那格要压过邻格，「+ 参考」在最上面
  expect(source).toMatch(/style="--z: \{i \+ 1\}"/);
  expect(source).toMatch(/style="--z: \{stackCount \+ 1\}"/);
});

it('这一排会动：指到谁谁抬起来摆正、其余压暗，关动效的人那一排是静止的', async () => {
  const source = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 指到的那格抬起来摆正并提到最前面（60 > 行内 --z），否则又被旁边那格盖回去
  const lift = /.cm-ref-stack \.cm-ref-cell:hover[\s\S]{0,160}?\}/.exec(source)?.[0] ?? '';
  expect(lift).toContain(':focus-within');
  expect(lift).toMatch(/z-index:\s*60/);
  expect(lift).toMatch(/rotate\(0deg\)/);
  expect(lift).toMatch(/translate\(6px, -3px\)/);
  // 指到谁，其余**照片**压暗；空格子与末尾那颗「+」不跟着退场（淡格压暗后等于没了）
  const dim = /.cm-ref-stack:hover \.cm-ref-cell:not\(:hover\)[^{]*\{/.exec(source)?.[0] ?? '';
  expect(dim).toContain('.cm-tile.media-chip');
  // 横排之后每格不再歪着摆：编号要落在格子下面，格子一歪一排编号就读不齐
  expect(source).not.toMatch(/\.cm-ref-cell:nth-child\((odd|even)\) \{ transform: rotate/);
  // 不写 prefers-reduced-motion 的动效等于强迫所有人看：关动效时这一排静止，编号照旧
  expect(source).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\n\s*\.cm-ref-cell \{ transition:\s*none;/);
});

it('只有一份参考时也摆两格：照片 + 一整格「+ 参考」，可访问名不缩水', async () => {
  // 2026-11-10 改回横排：只有一份参考时不再把「+」缩成压在照片角上的小圆钮（那是竖摞没地方摆
  // 第二格时的省法）。横排之后第二格就是它自己的位置，和旧图一致。
  const two = { ...TPL, reference_count: 2, slots: [...TPL.slots, { kind: 'image', node: '564', input: 'image', label: '背景参考' }] };
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [two] } });
  const screen = await ready();
  const stack = screen.container.querySelector('.cm-ref-stack') as HTMLElement;
  expect(stack.querySelectorAll('.cm-ref-cell')).toHaveLength(2);
  expect(screen.getByRole('button', { name: '添加图片2参考图' })).toBeTruthy();
  expect(screen.getByRole('group', { name: '图片2' })).toBeTruthy();
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 那一格是整格 84px，不再是压在角上的 32px 圆钮
  expect(css).toMatch(/\.cm-tile\.cm-ref-add \{[^}]*width:\s*84px[^}]*height:\s*84px/);
  expect(css).not.toContain('is-pair');
});

/** 后端说三档都跑得通的工作流：生成方式不再是开关，而是参考图数量的函数。 */
const TPL_MODES = { ...TPL_MULTI, id: 3, name: '三档工作流', modes: ['text', 'single', 'multi'] };

it('没有「生成方式」开关了：默认一张参考图就是单图编辑，方式只在可访问名里报一下', async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [TPL_MODES] } });
  const screen = await ready();
  expect(screen.queryByRole('group', { name: '生成方式' })).toBeNull();
  expect(screen.queryByRole('radio', { name: /文生图|单图编辑|多图编辑/ })).toBeNull();
  // 被点的那张图默认落在图片1 → 现在就是单图编辑，而且还能继续加
  expect(modeNode('单图编辑')).toBeTruthy();
  expect(screen.getByRole('button', { name: '替换图片1' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '添加图片2参考图' })).toBeTruthy();
});

it('关掉唯一的参考图就是切到文生图：只填提示词就能生成，且一张参考位都不交回后端', async () => {
  let submitted: any = null;
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [TPL_MODES] },
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  expect(modeNode('单图编辑')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: '移除图片1' }));
  await vi.waitFor(() => expect(modeNode('文生图')).toBeTruthy());
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一座雪山' } });
  await vi.waitFor(() => expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(false));
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await vi.waitFor(() => expect(submitted).toBeTruthy());
  expect(submitted).toMatchObject({ prompt: '一座雪山', references: [] });
  expect('mode' in submitted).toBe(false);
});

it('参考条永远只有一颗「+ 参考」，加一张就往后挪一格', async () => {
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED_REF], total: 1 });
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [TPL_MULTI] } });
  const screen = await ready();
  expect(screen.getByRole('button', { name: '添加图片2参考图' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '添加图片3参考图' })).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: '添加图片2参考图' }));
  await screen.findByRole('dialog', { name: '选一张参考图' });
  await fireEvent.click(await screen.findByRole('button', { name: 'ref.png' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '替换图片2' })).toBeTruthy());
  expect(screen.getByRole('button', { name: '添加图片3参考图' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '添加图片4参考图' })).toBeNull();
});

it('生成中那颗主按钮本身就是进度：换了状态文案也挂着动效类', async () => {
  const running = { active: true, job_id: 'j9', state: 'running', running: true, template_id: 1, image_ids: [] };
  routes({ ...baseRoutes(), '/api/clone/jobs/current': running });
  const screen = await ready();
  const go = screen.getByRole('button', { name: '生成中…' });
  expect(go.classList.contains('cm-go')).toBe(true);
  expect(go.classList.contains('is-busy')).toBe(true);
  expect(screen.getByRole('button', { name: '取消' })).toBeTruthy();
});

it('这一层开着才把键盘交给它：cloneOpen 与 open 同进同出，卸载也清干净', async () => {
  // 这一层现在只盖中间那一列，网格没被 inert 挡着——键盘归谁全靠这条状态说话（Feed 认它让位）。
  routes(baseRoutes());
  const screen = await ready();
  expect(get(cloneOpen)).toBe(true);
  screen.rerender({ open: false });
  await tick();
  expect(get(cloneOpen)).toBe(false);
  await ready();
  expect(get(cloneOpen)).toBe(true);
  // 还开着就被整棵树换掉：不能把「让位」留在背景上
  cleanup();
  expect(get(cloneOpen)).toBe(false);
});

it('弹层余量实测写进 --cm-pop-wf-room：封顶量的是这一列，不是视口', async () => {
  // happy-dom 不排版，rect 全是 0，正好验到兜底那一档：结果必须还是 240px 起，不能是负数
  routes(baseRoutes());
  const screen = await ready();
  const panel = screen.container.querySelector('.cm-panel') as HTMLElement;
  const room = panel.style.getPropertyValue('--cm-pop-wf-room');
  expect(/^-?\d+px$/.test(room), room).toBe(true);
  expect(Number.parseInt(room, 10)).toBeGreaterThanOrEqual(240);
  // --cm-pop-max 那把尺撤了：那份余量两侧各量一份、哪边宽算哪边（口径见 lib/clone-pop-anchor
  // 与下面那条用例），与「画面参数」那颗用的是同一条尺（见 --cm-pop-left 那条用例）
  expect(panel.style.getPropertyValue('--cm-pop-max')).toBe('');
  cleanup();
});

it('那颗胶囊落到行首时，云端那一屏改往右边长：452 的两栏回来，不再切右列的字', async () => {
  // 2026-11-26 苏醒照图：窗口一小，云端那一屏右列整列模型名没了、「已实测」剩「已实」。
  // 量出来的一档：面板 291..948（657 宽，已收回上下结构），那颗胶囊落在行首 460..581，
  // 左边只剩 265、右边有 463。旧算式只认左边 ⇒ 452 被压成 265。
  routes({
    ...baseRoutes(),
    '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG] },
  });
  const screen = await ready();
  const panel = screen.container.querySelector('.cm-panel') as HTMLElement;
  const pill = screen.getByRole('button', { name: '工作流' });
  const wrap = pill.closest('.cm-pop-wrap') as HTMLElement;
  putRect(panel, 291, 948);
  putRect(wrap, 460, 581);
  await fireEvent.click(pill);
  await tick();
  expect(panel.style.getPropertyValue('--cm-pop-wf-room'), '右边那份余量 463').toBe('463px');
  await fireEvent.click(screen.getByRole('button', { name: /^云端API服务/ }));
  const pop = screen.container.querySelector('.cm-pop-wf') as HTMLElement;
  expect(pop.classList.contains('is-api')).toBe(true);
  // 贴胶囊左沿往右长（CSS 见 .cm-pop-wf.is-api.is-room-right）
  expect(pop.classList.contains('is-room-right')).toBe(true);
  // 452 的设计宽放得下，两栏照旧，不上下叠
  expect(pop.classList.contains('is-one-col')).toBe(false);
  // 再窄一档（538 的窗口：面板 42..496，那颗仍在行首）：右边只剩 341，两栏放不下 → 上下叠。
  // 关掉再开：这一层是 {#if} 画的，重开之后手上那个节点已经换过一颗，得重新取。
  await fireEvent.click(pill);
  putRect(panel, 42, 496);
  putRect(wrap, 130, 250);
  await fireEvent.click(pill);
  await tick();
  expect(panel.style.getPropertyValue('--cm-pop-wf-room')).toBe('341px');
  const again = screen.container.querySelector('.cm-pop-wf') as HTMLElement;
  expect(again === pop, '重开之后是另一颗节点').toBe(false);
  expect(again.classList.contains('is-room-right')).toBe(true);
  expect(again.classList.contains('is-one-col'), '341 给不出两栏下限 360').toBe(true);
  cleanup();
});

it("「画面参数」那层贴右往左长：两栏那一档它是最右那颗，贴左会被面板切掉", async () => {
  // 2026-11-10 苏醒照图：「这个弹出菜单会被吃掉一些看不见」。1731x1443 实测贴左时长 1065..1393，
  // 面板内容右沿只有 1339 —— 右边那 54px（比例第 4 列、分辨率最后一档、自定义输入框）被 .cm-panel
  // 的 overflow 整条切掉，顺带顶出 32px 横向滚动条。这一排现在的位置是本轮「改回左右结构」换的。
  const src = readFileSync("src/components/CloneModal.svelte", "utf8");
  const blk = (sel: string) => {
    const at = src.indexOf(sel);
    expect(at, sel).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf("}", at));
  };
  const params = blk(".cm-pop.cm-pop-params {");
  expect(params).toMatch(/left:\s*auto/);
  expect(params).toMatch(/right:\s*0/);
  expect(params).toMatch(/width:\s*min\(328px,\s*var\(--cm-pop-left/);
  // 锚点只换这一颗：另两颗仍在行首往右长（工作流那颗的锚点断言在上面那条里）
  expect(blk(".cm-pop-kind {")).toMatch(/left:\s*0/);
  // 窄窗口那条给裸 .cm-pop 的 78vw 封顶不再管这一颗：锚点换了，封顶只认实测的左余量
  const narrow = src.slice(src.indexOf("@media (max-width: 900px)"));
  expect(narrow).toMatch(/\.cm-pop\s*\{[^}]*width:\s*min\(328px,\s*78vw/);
  expect(narrow).not.toMatch(/\.cm-pop-params[^{]*\{[^}]*78vw/);

  // 左余量由 JS 与 --cm-pop-wf-room 同一把尺量：happy-dom 量不到（rect 全是 0）也得从 240 起，不能是负数
  routes(baseRoutes());
  const screen = await ready();
  const panel = screen.container.querySelector(".cm-panel") as HTMLElement;
  const left = panel.style.getPropertyValue("--cm-pop-left");
  expect(/^-?\d+px$/.test(left), left).toBe(true);
  expect(Number.parseInt(left, 10)).toBeGreaterThanOrEqual(240);
  await fireEvent.click(screen.getByRole("button", { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole("dialog", { name: /^(画面参数|音频参数)$/ });
  expect(pop.className).toContain("cm-pop-params");
  cleanup();
});
it('这一层收进缩略图那一列：纯色底 + 一整块模块底，不再整屏虚化', () => {
  // 2026-11-04 苏醒：「再次创作和放大功能一样，收进缩略图区域，不要模糊背景了，和放大一样的纯色背景」
  const src = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const blk = (sel: string) => {
    const at = src.indexOf(sel);
    expect(at, sel).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf('}', at));
  };
  const backdrop = blk('.cm-backdrop {');
  // 这一整块（下面 .cm-dock / .cm-mention-hl / 音色格那几条同口径）钉的是档位不是值：
  // 外观功能之后同一档在浅色身是另一支色，钉死 hex 就等于要求浅色身也长一张深色的脸。
  expect(backdrop).toMatch(/position:\s*absolute/); // fixed = 盖住整窗；absolute 的盒子是 <main>
  expect(backdrop).toMatch(/background:\s*var\(--ink-0\)/); // 与 Lightbox 的 bg-bg 同一档：整列那一层底，两身各自那一支
  expect(backdrop).not.toMatch(/backdrop-filter/);
  const panel = blk('.cm-panel {');
  expect(panel).toMatch(/max-height:\s*100%/); // 量这一列的高度，不再拿整窗 90vh 去量
  // 2026-11-10 第三轮（苏醒：「左右结构放在一个模块背景上，不要看起来像 2 截」）：这一层自己就是那块
  // 模块底。整个弹窗只许它带面——输入区那层的画撤干净，否则卡中卡，左右照样读成两截。
  expect(panel).toMatch(/background:\s*var\(--ink-1\)/); // 模块底那一档，浅色身它是近白不是 #131316
  expect(panel).toMatch(/border:\s*1px solid/);
  expect(panel).toMatch(/border-radius:\s*var\(--r-3\)/);
  // 纯色底上没有东西可糊，虚化留着只是白交一层合成
  expect(panel).not.toMatch(/backdrop-filter/);
  const composer = blk('.cm-composer {');
  expect(composer).not.toMatch(/background|border(-radius)?:|box-shadow/);
  // 聚焦那盏灯跟着那层面走：亮在模块上，不亮在里面那层只剩布局的盒子上
  expect(src).toMatch(/\.cm-panel:focus-within \{/);
  expect(src).not.toMatch(/\.cm-composer:focus-within \{/);
  // 撤的是外框，不是几何：钉住的坞 bottom:-20px 量的就是这里的下内边距
  expect(panel).toMatch(/overflow:\s*auto;\s*padding:\s*var\(--sp-5\) var\(--sp-6\)/);
  // 两侧栏还在外面可点：aria-modal 是句假话，撤；role=dialog 必须留着，全局快捷键判重认它
  const panelTag = /<div class="cm-panel"[^>]*>/.exec(src)?.[0] ?? '';
  expect(panelTag).not.toContain('aria-modal');
  expect(panelTag).toContain('role="dialog"');
  expect(panelTag).toContain('aria-label="再次创作"');
  // 最宽那颗弹层（云端两栏）的封顶从视口改成量这一列
  const api = blk('.cm-pop-wf.is-api {');
  expect(api).toMatch(/width:\s*min\(452px,\s*var\(--cm-pop-wf-room/);
  // 锚点翻成贴右往左长（2026-11-11 苏醒照图：右列模型名被截成「即梦 Seedr…」）：这颗胶囊在底部
  // 那一排的中间，贴左往右长只有 389px 可用，两列谁都吃不饱
  expect(api).toMatch(/left:\s*auto/);
  expect(api).toMatch(/right:\s*0/);
  expect(api).not.toMatch(/100vw/);
  // 「虚化时藏侧栏骨架」那一套整条撤了：栏没被盖住，凭什么藏
  expect(readFileSync('src/App.svelte', 'utf8')).not.toContain('overlay-muted');
  expect(readFileSync('src/lib/stores.ts', 'utf8')).not.toContain('overlayMuted');
});

it('生成中的按钮还是那颗 CTA：压暗的渐变 + 扫光 + 转圈，不是灰掉的禁用键', () => {
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const busy = css.slice(css.indexOf('.cm-go.is-busy {'));
  expect(busy).toMatch(/background:\s*linear-gradient/);
  // 字色钉的是那颗 token，不是 #fff：app.css 早就定了 --accent-ink
  // 「红底上的字，永远用墨底不用白字」。深色身下它正好是白，浅色身下是墨 ——
  // 断言「busy 与常态声明同一个 color」比钉住 #fff 更强：既保证生成中不换色，
  // 也保证浅色身上不会出现读不出来的白字。
  const decl = (selector: string) => {
    const line = css.split("\n").find((l) => l.startsWith("  " + selector));
    if (!line) throw new Error("找不到规则 " + selector);
    return line.match(/(?:^|[;\s])color:\s*([^;]+);/)?.[1]?.trim();
  };
  expect(decl(".cm-go {")).toBe("var(--accent-ink)");
  expect(decl(".cm-go.is-busy {")).toBe("var(--accent-ink)");
  expect(css).toMatch(/\.cm-go\.is-busy \.cm-go-shine\s*\{[^}]*animation:/);
});

it('缓存说 ComfyUI 没在跑时，开弹窗自己补测一次，并且不盯着状态反复重跑', async () => {
  comfyuiStatus.set({ running: false, enabled: true, url: 'http://127.0.0.1:8188', checked_at: 0 });
  routes(baseRoutes());
  const screen = await ready();
  await vi.waitFor(() => expect(get(comfyuiStatus).running).toBe(true));
  expect(screen.queryByText(/连不上 ComfyUI/)).toBeNull();
  const afterOpen = (comfyuiApi.status as ReturnType<typeof vi.fn>).mock.calls.length;
  // 状态变了不许把这条 effect 再点着：否则每次轮询都会把提示词冲回预填值
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '自己写的提示词' } });
  comfyuiStatus.set({ running: true, enabled: true, url: 'http://127.0.0.1:8188', checked_at: 1 });
  await tick();
  await tick();
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('自己写的提示词');
  expect((comfyuiApi.status as ReturnType<typeof vi.fn>).mock.calls.length).toBe(afterOpen);
});

it('生成中不显示状态行：按钮就是进度，提示词下面不再重复「生成中…（N 秒）」', async () => {
  const running = {
    active: true, job_id: 'j1', state: 'running', running: true, template_id: 1, image_ids: [],
    message: '上传参考图…', elapsed: 12,
  };
  routes({ ...baseRoutes(), '/api/clone/jobs/current': running });
  const screen = await ready();
  const foot = document.querySelector('.cm-foot');
  expect(foot).toBeTruthy();
  // 状态文案一旦进了 .cm-foot，就会把取消 / 生成挤到第二行（苏醒在真机上指出的错位）
  expect(foot!.querySelector('.cm-status')).toBeNull();
  // 整行也不要：按钮已经在转、文案写着「生成中…」，下面再摆一句是纯重复（苏醒 Round 12 截图点名）
  expect(document.querySelector('.cm-foot-note.cm-status')).toBeNull();
  expect(document.querySelector('.cm-foot-note')).toBeNull();
  // 文案撤成圆形品牌钮之后，「不跟着后端逐句进度抖」这件事落在可访问名上：
  // 名字只有两态（生成 / 生成中…），后端那句「上传参考图…」一个字都不许进来。
  const go = screen.getByRole('button', { name: '生成中…' });
  expect(go.getAttribute('aria-label')).toBe('生成中…');
  expect(go.textContent?.trim()).toBe('');
  // 工作流那颗胶囊留在原地：一藏，这一排就空出一块，还看不出正在用哪一份出图（苏醒 Round 13 点名）
  const pill = screen.getByRole('button', { name: '工作流' }) as HTMLButtonElement;
  expect(pill.closest('.cm-hidden')).toBeNull();
  expect(pill.disabled).toBe(true);
  expect(pill.getAttribute('title')).toContain('生成中');
  // 生成中这颗点不开，箭头就收掉：既不说假话，也给名字让出宽度
  expect(pill.classList.contains('is-busy')).toBe(true);
  // 取消退成安静胶囊，别和生成挤成一坨
  expect(screen.getByRole('button', { name: '取消' }).className).toContain('cm-btn-quiet');
});

it('定宽优先：名字长短不许决定这一排的几何，取消和生成更不许被压', () => {
  // happy-dom 不跑布局，只能把让位公式锁在源码里：右边那组不参与压缩、还画在胶囊之上，
  // 左边每一格 min-width:0 可被压缩，实在放不下时整排换行 —— 让位的永远是胶囊，不是按钮。
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  expect(css).toMatch(/\.cm-foot\s*\{[^}]*flex-wrap:\s*wrap/);

  // flex-basis 定死，不许回到 auto：auto 的基准＝内容宽度，工作流名字一长整排就换行，
  // 「生成」跟着掉到第二行——苏醒这轮指的错位就是这么来的。定死之后换行只跟容器宽度有关。
  expect(css).toMatch(/\.cm-foot-left\s*\{[^}]*flex:\s*1 1 240px/);
  expect(css).not.toMatch(/\.cm-foot-left\s*\{[^}]*flex:\s*1 1 auto/);
  // 工作流那一格跟着名字收缩，不再摊薄成整行宽；整排的基准宽度仍由上面那 240px 定死，
  // 所以名字再长也只是在胶囊里截断，不会把「生成」顶到第二行。
  expect(css).toMatch(/\.cm-foot-left > \.cm-fill\s*\{[^}]*flex:\s*0 1 auto/);
  expect(css).toMatch(/\.cm-fill \.cm-pill\s*\{[^}]*width:\s*auto/);
  // 胶囊只包到名字那么宽（Round 26「工作流按钮右边空太多」）；整排靠左，与上面正文同一左边线
  // （Round 28：靠右 packing 时参数胶囊前面空出一截，读着像漏了一块）。
  expect(css).toMatch(/\.cm-fill \.cm-pill\s*\{[^}]*max-width:\s*100%/);
  expect(css).toMatch(/\.cm-foot-left\s*\{[^}]*justify-content:\s*flex-start/);
  // 弹层锚点跟着胶囊在这一排里的位置走：竖排（上下结构）之后这颗恒在行首，
  // 所以宽窄窗口一律贴左往右长。横排时代它贴着右栏右边缘，才有 right:0 那条——
  // 谁再把锚点翻回 right:0，1478×902 实测会顶穿面板左边界。
  expect(css).toMatch(/\.cm-pop-wf\s*\{[^}]*left:\s*0/);
  expect(css).toMatch(/\.cm-pop-wf\s*\{[^}]*right:\s*auto/);
  expect(css).not.toMatch(/\.cm-pop-wf\s*\{[^}]*right:\s*0/);
  const at = css.indexOf('@media (max-width: 900px)');
  expect(at).toBeGreaterThan(0);
  expect(css.slice(at)).not.toMatch(/\.cm-pop-wf\s*\{[^}]*right:\s*0/);
  expect(css).toMatch(/\.cm-actions\s*\{[^}]*flex:\s*none/);
  expect(css).toMatch(/\.cm-actions\s*\{[^}]*z-index:\s*6/);
  expect(css).toMatch(/\.cm-pop-wrap\s*\{[^}]*min-width:\s*0/);
  expect(css).toMatch(/\.cm-pill\s*\{[^}]*flex:\s*0 1 auto;[^}]*min-width:\s*0/);
  expect(css).toMatch(/\.cm-pill-text\s*\{[^}]*min-width:\s*0[^}]*text-overflow:\s*ellipsis/);
  expect(css).toMatch(/\.cm-chevron\s*\{[^}]*flex:\s*none/);
  // 生成中收箭头只收画面：位置留着，胶囊宽度不随状态抖
  expect(css).toMatch(/\.cm-pill\.is-busy \.cm-chevron\s*\{[^}]*visibility:\s*hidden/);
  // 静止时也提前占好「取消」那一格：按下生成不该把左边挤得重排一次
  expect(css).toMatch(/\.cm-cancel-slot\s*\{[^}]*visibility:\s*hidden/);
  expect(css).toMatch(/class="cm-btn cm-btn-quiet cm-cancel-slot" aria-hidden="true"/);
  // 胶囊自己不能再写 flex:none —— 那正是长名字把「取消」顶穿的原因（苏醒 Round 15 截图）
  expect(css).not.toMatch(/\.cm-pill\s*\{[^}]*flex:\s*none/);
});

it('左右两栏 + 卡内上下两块：展示图在左、参考在上、话在下，操作那一坞钉在卡底', async () => {
  // 2026-11-04 苏醒：像即梦那个 composer——先看素材，再写提示词，最后一排挑来源/参数并按生成。
  // 2026-11-10 苏醒：「改回左右结构…改回类似之前的这种版式」——外层展示图在左、输入卡在右，
  // 卡内回到参考在上、话在下（照他给的那张旧图），两块各带一行小标题。
  // happy-dom 不跑布局，所以这里压的是「谁在谁前面、谁包住谁」；钉住那条的 CSS 由下面那条守卫看着。
  routes(baseRoutes());
  const screen = await ready();
  const all = Array.from(screen.container.querySelectorAll('*'));
  const at = ['.cm-hero', '.cm-ref-stack', '.cm-textarea', '.cm-dock'].map((sel) => {
    const el = screen.container.querySelector(sel);
    expect(el, sel).toBeTruthy();
    return all.indexOf(el as Element);
  });
  expect(at).toEqual([...at].sort((a, b) => a - b));
  const stack = screen.container.querySelector('.cm-ref-stack') as HTMLElement;
  const row = stack.parentElement as HTMLElement;
  expect(row.classList.contains('cm-input-row')).toBe(true);
  // 两块各带一行小标题，顺序＝参考、提示词（2026-11-10 照旧图放回来）
  const titles = Array.from(row.querySelectorAll('.cm-block-title')).map((el) => el.textContent);
  expect(titles).toEqual(['替换或上传参考', '完整提示词']);
  const col = (screen.container.querySelector('textarea.cm-textarea') as HTMLElement).closest('.cm-prompt-col') as HTMLElement;
  expect(col.parentElement).toBe(row);
  expect(Array.from(row.children).indexOf(stack)).toBeLessThan(Array.from(row.children).indexOf(col));
  // 操作行、状态与价格说明一起装进坞：钉住的是整坞，不是只有按钮那一行
  const dock = screen.container.querySelector('.cm-dock') as HTMLElement;
  expect(dock.querySelector('.cm-foot')).toBeTruthy();
  expect(dock.querySelector('[aria-label="工作流"]')).toBeTruthy();
  expect(dock.querySelector('[aria-label="画面参数"]')).toBeTruthy();
  // 坞必须是它那一格的最后一块：sticky bottom:0 靠这一点才不会被内容顶上去
  expect(dock.parentElement?.lastElementChild).toBe(dock);
});

it('左右两栏：展示图归左栏、输入卡归右栏、弹窗放宽，卡底那条仍 sticky 在可视区下沿', () => {
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // nth 是第几次出现：.cm-hero 有基类和窄窗口两条，别把窄窗口那条当成基类改了
  const rule = (sel: string, nth = 0) => {
    let from = -1;
    for (let k = 0; k <= nth; k++) {
      from = css.indexOf(sel, from + 1);
      expect(from, sel).toBeGreaterThan(-1);
    }
    return css.slice(from, css.indexOf('}', from));
  };
  // 2026-11-10 苏醒：「改回左右结构」，并按旧图把上限回到旧版那个 1080（820 是竖排那一版的行宽需求）
  expect(rule('.cm-panel {')).toMatch(/width:\s*min\(1080px, 100%\)/);
  const body = rule('.cm-body {');
  expect(body).toMatch(/display:\s*grid/);
  // 切法照旧版：左列 1fr 吃剩余、右列定宽。旧图那张展示图大，就是因为右列定宽、剩余全归图
  expect(body).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) minmax\(340px, 524px\)/);
  // 只有左边那一列必须能缩到 0；右列那条 340px 下限留着没关系——两栏只在面板 ≥980 时出现（见 is-stacked），
  // 那一档内容宽 ≥936，340+22 怎么都装得下，顶不出面板横向滚动条
  expect(body.match(/minmax\(\d+px/g)?.length ?? 0).toBe(1);
  // 两栏都从顶上开始（2026-11-10 照旧图）：左图顶到弹窗上沿一路长到底、右列从上往下排。
  // 中间那一版居中，两格都在半空飘着、上下各空一大片，看着像弹窗没装满。
  expect(body).toMatch(/align-items:\s*start/);
  // 中间那一列装不下两栏时收回上下结构：判宽的是面板自己，不是窗口
  expect(css).toMatch(/\.cm-body\.is-stacked \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  expect(css).toMatch(/<div class="cm-body" class:is-stacked=\{stacked\}>/);
  // 展示图由高度定大小：宽图不摊满整栏，竖图不冲出弹窗。数不在这条上，只许读那一个来源
  expect(rule('.cm-hero {')).toMatch(/max-height:\s*var\(--cm-hero-h\)/);
  const dock = rule('.cm-dock {');
  expect(dock).toMatch(/position:\s*sticky/);
  // 钉住时这条的下边界要压在弹窗可视区的下沿上。Chrome 量 sticky 偏移用的是滚动容器的
  // content box，而弹窗那 20px 下内边距是可视的（滚动内容画得进去）——bottom 写 0 就露出
  // 20px，长提示词从这条下面露出来（538x682 实测）。所以 bottom 必须吃掉那 20px。
  expect(dock).toMatch(/bottom:\s*-20px/);
  // 左右负 margin 只吃**卡片**的内边距（12px）：这一排住在卡里，不再横到弹窗整宽。
  // -22px 是这条还挂在框外、要横到弹窗整宽那个时代的数，回来一次就露一次「框里挂了块板」。
  expect(dock).toMatch(/margin:\s*var\(--sp-05\) calc\(var\(--sp-3\) \* -1\) 0/);
  expect(dock).not.toMatch(/margin:[^;]*-22px/);
  // 卡自己的下内边距必须是 0：留着的这几 px 会留在钉住的条下面，字从缝里露出来。
  expect(rule(".cm-composer {")).toMatch(/padding:\s*var\(--sp-3\) var\(--sp-3\) 0/);
  // 卡不能 overflow:hidden（工作流弹层要往卡外冒），下圆角只能这条自己带：模块圆角 --r-3 减 1px 边框。
  expect(dock).toMatch(/border-radius:\s*0 0 calc\(var\(--r-3\) - 1px\) calc\(var\(--r-3\) - 1px\)/);
  // 这条不再自己画框：上面加一条分隔线就把「一次输入」劈成两块（苏醒要的是一个圆角矩形）。
  expect(dock).not.toMatch(/border-top/);
  // 不透明底：滚动时提示词从这条底下过去，不许透出字来
  expect(dock).toMatch(/background:/);
  // 上沿那 14px 渐隐：滚上来的字在这里淡掉，而不是被这条的上沿切一刀
  const fade = /\.cm-dock::before\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
  expect(fade).toMatch(/top:\s*-14px/);
  expect(fade).toMatch(/pointer-events:\s*none/);
  // 渐隐收进的那个色必须和这条同一个，不然钉住时上沿会横着一道接缝
  expect(fade).toMatch(/var\(--ink-1\) 100%/);
  // 「创作类型」那层与「工作流」那层同宽：窄一档的话，正在用的那行末尾多个勾，
  // 行末那串数撤了之后，这层按内容收宽：还钉着 268 的话右半页全是空白（2026-11-10 苏醒照图）
  expect(rule(".cm-pop-kind {")).toMatch(/width:\s*max-content/);
  expect(css).not.toMatch(/\.cm-pop-kind\s*\{[^}]*width:\s*(268px|min\(268px)/);
});

it('composer 那张卡：素材、话、按钮共用一张卡，两块各带一行小标题，卡里不摆灰字小注', async () => {
  // 2026-11-04 苏醒：「把参考做进框里做交互」——素材、话、按钮是同一次表达，共用一张卡。
  // 卡里那两行小标题 11-04 撤过一轮，2026-11-10 照旧图放回来：上下排之后每块上面没名字就不成组。
  const source = readFileSync('src/components/CloneModal.svelte', 'utf8');
  routes(baseRoutes());
  const screen = await ready();
  const card = screen.container.querySelector('.cm-composer');
  expect(card, '.cm-composer').toBeTruthy();
  expect(card!.querySelector('.cm-ref-stack')).toBeTruthy();
  expect(card!.querySelector('textarea.cm-textarea')).toBeTruthy();
  expect(card!.querySelector('.cm-block-title')?.textContent).toBe('替换或上传参考');
  // 提示词那一格的标题用工作流给的槽位名（这条模板的槽位就叫「完整提示词」）
  expect(source).toMatch(/<p class="cm-block-title">\{promptBlockTitle \|\| "完整提示词"\}<\/p>/);
  expect(card!.textContent).toContain('完整提示词');
  // 但灰字小注不回来（2026-11-04：「这种小字提示也删掉」）：说明一律不占版面
  expect(card!.querySelectorAll('.cm-note')).toHaveLength(0);
});

it('提示词框下面不摆灰字小注：来源那句挂到框的悬停提示上', async () => {
  // 2026-11-04 苏醒（圈掉「完整提示词 · 已带上这张图自己的提示词」）：「这种小字提示也删掉」
  routes({
    ...baseRoutes(),
    // 只用图片自带那句：工作流没有内置提示词，那一排的载入图标不该出现，来源才轮得到图片自带
    '/api/clone/templates': { items: [{ ...TPL, default_prompt: '' }] },
    '/api/images/7': { id: 7, filename: 'source.png', positive_prompt: '图里自带的那句' },
  });
  const screen = await ready();
  const card = screen.container.querySelector('.cm-composer')!;
  expect(card.querySelector('.cm-field-foot'), '提示词框下面不该再有那一行').toBeNull();
  expect(card.querySelectorAll('.cm-note').length, 'composer 卡里不该有灰字小注').toBe(0);
  const box = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  expect(box.getAttribute('title')).toBe('已带上这张图自己的提示词');
});

it('载入模板收成提示词框右下角那颗裸图标（优化那颗左侧）：用得上才出现，点一下填进提示词框', async () => {
  // 2026-11-04 苏醒（圈掉「填入工作流内置提示词」那颗文字按钮）：「做成半透明图标，鼠标滑过展示，
  // 功能变成加载提示词模板，放在矩形圆框右上角」
  routes(baseRoutes());
  const screen = await ready();
  const wand = screen.getByRole('button', { name: '载入工作流内置提示词' }) as HTMLButtonElement;
  expect(wand.textContent?.trim()).toBe('');
  expect(wand.querySelector('svg'), '图标本身要画出来').toBeTruthy();
  await fireEvent.click(wand);
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('工作流里写的那句');
  // 填上之后没有下一级模板可填了就该收掉，别留一颗点了没反应的钮
  expect(screen.queryByRole('button', { name: '载入工作流内置提示词' })).toBeNull();
  // 工作流没有内置提示词 → 根本不摆这颗
  cleanup();
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [{ ...TPL, default_prompt: '' }] } });
  const s2 = await ready();
  expect(s2.queryByRole('button', { name: '载入工作流内置提示词' })).toBeNull();
  // 2026-11-12 苏醒：这颗不再挂卡右上角那圈圆框里，挪进提示词框右下角那一排，落在优化那颗左边，同样不画框
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const tools = css.slice(css.indexOf('.cm-prompt-tools {'), css.indexOf('.cm-prompt-tools > button {'));
  expect(tools).toMatch(/position:\s*absolute/);
  expect(tools).toMatch(/right:\s*24px;\s*bottom:\s*4px/);
  // 2026-11-12 苏醒「图标不要圆框描边」+ 撤销那颗进来：那张脸不再一颗写一份，
  // 挂在容器的直接子 button 上——三颗同款，谁也别想单独跑偏。
  const rule = css.slice(css.indexOf('.cm-prompt-tools > button {'), css.indexOf('.cm-prompt-tools > button:hover'));
  expect(rule).toMatch(/width:\s*24px;\s*height:\s*24px/);
  expect(rule).toMatch(/border: 0; background: none;/);
  expect(rule).not.toMatch(/position:|border-radius|backdrop-filter|1px solid/);
  expect(css).toMatch(/\.cm-prompt-tools > button:hover, \.cm-prompt-tools > button:focus-visible \{ opacity: 1; color: var\(--accent-strong\); \}/);
  // 一条 flex 行，DOM 顺序就是左右顺序：载入在左、撤销、翻译、优化在右
  // （翻译那颗必须永远紧贴优化那颗左边——2026-11-18 苏醒点名要的位置）
  const toolsAt = css.indexOf('class="cm-prompt-tools"');
  const wandAt = css.indexOf('class="cm-wand"');
  const undoAt = css.indexOf('class="cm-undo"');
  const translateAt = css.indexOf('class="cm-translate"');
  const skillAt = css.indexOf('class="cm-skill"');
  expect(toolsAt).toBeGreaterThan(0);
  expect(wandAt).toBeGreaterThan(toolsAt);
  expect(undoAt).toBeGreaterThan(wandAt);
  expect(translateAt).toBeGreaterThan(undoAt);
  expect(skillAt).toBeGreaterThan(translateAt);
  // 层级：压过镜像层 0 和输入框 1，仍让 mention 弹层盖在上面
  const zt = Number((tools.match(/z-index:\s*(\d+)/) ?? [0, '0'])[1]);
  const zm = Number((css.slice(css.indexOf('.cm-mention {')).match(/z-index:\s*(\d+)/) ?? [0, '0'])[1]);
  expect(zt).toBeGreaterThan(1);
  expect(zm).toBeGreaterThan(zt);
});

it('版面里一条小字提示都不剩：丢参考、混族、不吃参考全收进悬停提示', async () => {
  // 2026-11-04 苏醒（圈掉「这张图当初还用了 1 张参考图，已经不在图库里了」）：「这种小字提示也删掉」
  // 2026-11-29 这句连悬停提示也不给了：参考位不再照来源摆，那几张本来就不打算用
  routes({
    ...baseRoutes(),
    '/api/clone/sources/7': { references: [], template_id: null, source_image_id: null, dropped: 1, origin: "db" },
  });
  const screen = await ready();
  const card = screen.container.querySelector('.cm-composer')!;
  expect(card.querySelectorAll('.cm-note').length).toBe(0);
  expect(card.querySelector('.cm-composer-note')).toBeNull();
  expect(screen.container.textContent ?? '').not.toContain('已经不在图库里了');
  expect(card.getAttribute('title') ?? '').not.toContain('当初还用了');
});

it('菜单、提示词、参考收进同一个圆角框：卡底那条是卡的一部分，状态行跟它钉在一起', async () => {
  // 2026-11-04 苏醒（照图一）：「把菜单、提示词、参考都和图一一样收进一个圆角矩形框里」。
  // 框外再摆一条深色的坞，等于把一次输入拆成两件事。happy-dom 不跑布局，这里压的是
  // 「谁包住谁、谁在最后」；贴边用的 bottom / margin 由上面那条 CSS 守卫看着。
  routes({
    ...baseRoutes(),
    '/api/clone/cloud/status': cloudOn(),
    '/api/clone/generate': {
      active: true, job_id: 'j1', state: 'error', running: false, message: '生成失败',
      error: '云端那边等到超时了', engine: 'cloud', media_kind: 'image',
      recoverable: true, task_row_id: 77, task_id: 'task-77', image_ids: [], outputs: [],
    },
    '/api/clone/cloud/tasks/77/refetch': {
      task_id: 77, image_ids: [88], count: 1, cost_coins: 12,
      outputs: [{ id: 88, kind: 'image', filename: 'a.png', thumbnail_url: '/api/images/88/file?max=256' }],
    },
  });
  const screen = await ready();
  const card = screen.container.querySelector('.cm-composer') as HTMLElement;
  expect(card, '.cm-composer').toBeTruthy();
  // 框只有这一个：卡外不许再挂着第二条操作排
  expect(screen.container.querySelectorAll('.cm-dock')).toHaveLength(1);
  const dock = screen.container.querySelector('.cm-dock') as HTMLElement;
  expect(dock.closest('.cm-composer')).toBe(card);
  // 参考、话、三颗胶囊、生成全在这一张卡里
  expect(card.querySelector('.cm-ref-stack')).toBeTruthy();
  expect(card.querySelector('textarea.cm-textarea')).toBeTruthy();
  expect(card.querySelector('[aria-label="画面参数"]')).toBeTruthy();
  expect(dock.querySelector('[aria-label="创作类型"]')).toBeTruthy();
  expect(dock.querySelector('.cm-go')).toBeTruthy();
  // 钉住这条必须是卡的最后一块，否则内容会从它下面冒出来，sticky 就成了假话
  expect(card.lastElementChild).toBe(dock);
  // 报错与「取回结果」跟着这条一起钉着：说的是这一次生成，要滚动才看见等于没说
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '把这套视觉搬过来' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  const retry = await screen.findByRole('button', { name: '取回结果' });
  expect(retry.closest('.cm-dock')).toBeTruthy();
  const err = screen.container.querySelector('.cm-foot-note.cm-error') as HTMLElement;
  expect(err && err.closest('.cm-dock')).toBeTruthy();
  await fireEvent.click(retry);
  // 卡底那一排「本次产出」撤了（2026-11-04 苏醒照图：「生成后，直接展示新的生成内容」）：跑完的
  // 东西在左栏那一格里，卡里只剩输入——钉住那条仍然是卡的最后一块，sticky 不成其为假话
  const hero = await screen.findByRole('button', { name: '在图库中打开刚生成的第 88 张' });
  expect(hero.closest('.cm-left')).toBeTruthy();
  expect(screen.container.querySelector('.cm-results')).toBeNull();
  expect(card.lastElementChild).toBe(dock);
});

it('输入区按内容长高：空着只有两行，不再写死一格 224px', async () => {
  routes(baseRoutes());
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  // 量 auto 之前必须收成一行，否则 auto 量到的是 rows 撑出来的高度，永远缩不回去
  expect(ta.getAttribute('rows')).toBe('1');
  // 无头环境没有真实排版（scrollHeight=0）→ 正好落在下限，这条同时证明 autosize 真的在跑
  await vi.waitFor(() => expect(ta.style.height).toBe('46px'));
  expect(ta.style.overflowY).toBe('hidden');
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  expect(css).toMatch(/\.cm-textarea\s*\{[^}]*min-height:\s*46px/);
  expect(css).not.toMatch(/\.cm-textarea\s*\{[^}]*height:\s*clamp\(/);
  // 原生拉伸手柄必须关着：它改的是 textarea 自己的 height，一打字就被 autosizePrompt 冲回去。
  // 要拉高走下面那条用例验的那颗手柄——它改的是 promptUserH 那档地板。
  expect(css).toMatch(/\.cm-composer \.cm-textarea\s*\{[^}]*resize:\s*none/);
});

it('提示词框右下角那颗手柄：拖到哪就是哪，打字不改它，双击退回跟着内容长', async () => {
  routes(baseRoutes());
  localStorage.removeItem('suxing.clonePromptH');
  let screen = await ready();
  let ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  const gripOf = (s: typeof screen) => s.container.querySelector('.cm-prompt-grip') as HTMLElement;
  const h = (el: HTMLElement) => Number(el.style.height.replace('px', ''));
  let grip = gripOf(screen);
  await vi.waitFor(() => expect(h(ta)).toBe(46));
  // 报给读屏的是一个数值，不是「一颗按钮」：静止时它说自己是自动高度
  expect(grip.getAttribute('role')).toBe('slider');
  expect(grip.getAttribute('aria-valuetext')).toBe('自动高度');

  // 自动档先立个基线：内容比上限长时停在按视口算的那条线上，多的自己滚
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 620 });
  const cap = Math.max(120, Math.min(Math.round(window.innerHeight * 0.34), 280));
  await fireEvent.input(ta, { target: { value: '把光影写细一点'.repeat(40) } });
  await vi.waitFor(() => expect(h(ta)).toBe(cap));
  expect(ta.style.overflowY).toBe('auto');

  // 往上拖 60：真的缩 60。做成「地板」的话这一拖会被自动上限当场顶回去，手感是闷的
  await fireEvent.pointerDown(grip, { button: 0, pointerId: 1, clientY: 300 });
  expect(grip.classList.contains('is-live')).toBe(true);
  await fireEvent.pointerMove(window, { pointerId: 1, clientY: 240 });
  expect(h(ta)).toBe(cap - 60);
  await fireEvent.pointerUp(window, { pointerId: 1, clientY: 240 });
  expect(grip.classList.contains('is-live')).toBe(false);
  expect(grip.getAttribute('aria-valuetext')).toBe(`已固定 ${cap - 60}px`);
  expect(localStorage.getItem('suxing.clonePromptH')).toBe(String(cap - 60));

  // 拖完接着打字：autosize 又跑了一轮，那一档不许被打回原形
  await fireEvent.input(ta, { target: { value: '把光影写细一点'.repeat(60) } });
  await vi.waitFor(() => expect(h(ta)).toBe(cap - 60));

  // 键盘那条路：向下键 +24
  await fireEvent.keyDown(grip, { key: 'ArrowDown' });
  await vi.waitFor(() => expect(h(ta)).toBe(cap - 60 + 24));

  // 重开弹窗（新实例）仍是他拖的那一档：不记住的话每轮都得重拖
  cleanup();
  screen = await ready();
  ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  grip = gripOf(screen);
  await vi.waitFor(() => expect(h(ta)).toBe(cap - 60 + 24));

  // 双击退回「跟着内容长」，存储里那一档一起清掉（新实例没再喂 scrollHeight，回到下限两行）
  await fireEvent.dblClick(grip);
  await vi.waitFor(() => expect(h(ta)).toBe(46));
  expect(localStorage.getItem('suxing.clonePromptH')).toBeNull();
});

it('编号摆在格子下面；空的绑定位不再重复写一遍「参考」', async () => {
  // 得挑一条有两个图片位的模板，否则第一个位被成图自己填上以后没有空格子，藏字那条就没得压
  const two = { ...TPL, reference_count: 2, slots: [...TPL.slots, { kind: 'image', node: '564', input: 'image', label: '背景参考' }] };
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [two] } });
  const screen = await ready();
  const cap = screen.getByText('图片1') as HTMLElement;
  expect(cap.parentElement?.classList.contains('cm-ref-cell')).toBe(true);
  // 空格子靠下面那行编号说「图片2」，格子里那行「参考」是重复的；藏字之后可访问名必须还在
  expect(screen.getByRole('button', { name: '添加图片2参考图' })).toBeTruthy();
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 横排之后照片不再互相压着，编号回到格子下面（2026-11-10）：不再绝对定位压在图上
  expect(css).toMatch(/\.cm-ref-caption\s*\{[^}]*display:\s*block/);
  expect(css).toMatch(/\.cm-ref-caption\s*\{[^}]*margin-top:/);
  expect(css).not.toMatch(/\.cm-ref-caption\s*\{[^}]*position:\s*absolute/);
  expect(css).toMatch(/\.cm-ref-cell \.cm-tile-add span\s*\{[^}]*display:\s*none/);
});

it('悬停放大的那一张按素材自己的比例摆：不是一条黑边裱一张小图', async () => {
  routes(baseRoutes());
  const screen = await ready();
  const img = screen.container.querySelector('.cm-ref-cell .cm-tile-pick img') as HTMLImageElement;
  expect(img).toBeTruthy();
  Object.defineProperty(img, 'naturalWidth', { value: 600, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: 1200, configurable: true });
  await fireEvent.mouseEnter(img.closest('.cm-ref-cell') as Element);
  const zoom = screen.container.querySelector('.cm-ref-zoom') as HTMLElement;
  expect(zoom).toBeTruthy();
  const w = parseFloat(zoom.style.width);
  const h = parseFloat(zoom.style.height);
  expect(h).toBeGreaterThan(0);
  expect(Math.abs(w / h - 0.5)).toBeLessThan(0.01);
  expect(zoom.querySelector('.cm-ref-zoom-cap')).toBeTruthy();
  await fireEvent.mouseLeave(img.closest('.cm-ref-cell') as Element);
  expect(screen.container.querySelector('.cm-ref-zoom')).toBeNull();
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 不接点击：否则鼠标一移过去就把格子的离开事件吃掉、放大图赖着不走
  expect(css).toMatch(/\.cm-ref-zoom\s*\{[^}]*pointer-events:\s*none/);
  expect(css).toMatch(/\.cm-ref-zoom-img\s*\{[^}]*object-fit:\s*cover/);
});

it('钉住那条坞不许透字；窗口一矮先给预览图砍一档', () => {
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const at = css.indexOf('.cm-dock {');
  const dock = css.slice(at, css.indexOf('}', at));
  // 0.98/0.9 那版实测会透出底下那行字压在按钮上，所以只许实心色
  expect(dock).toMatch(/background:\s*var\(--ink-\d\)/);
  expect(dock).not.toMatch(/background:[^;]*rgba?\(/);
  // 这条住在模块里，底色必须就是模块那支 #131316：亮一档暗一档都会读成外挂的一块板（同色 = 看不见这块板，
  // 只在滚动时压住从它底下过去的字）。旧值 #0b0b0c 是当年 composer 那张卡下沿的合成色，那层画已经撤了。
  expect(dock).toMatch(/background:\s*var\(--ink-1\)/);
  // 又矮又窄时按矮处理：矮那一档必须写在窄那一档之后
  const shortAt = css.indexOf('@media (max-height: 720px)');
  expect(shortAt).toBeGreaterThan(css.indexOf('@media (max-width: 900px)'));
  // 矮窗口这一档也只换那一个来源的值。1478x562 实测过旧写法的问题——
  // hero 17vh(79) / stage max(154,19vh)(154) 差 75px，点「生成」那一下输入卡往下坠一截。
  // 矮这一档只换竖排那个值：两栏那条特异性高一级、本来就不受它影响（它自己带 240px 的地板）
  expect(css.slice(shortAt)).toMatch(/\.cm-body \{ --cm-hero-h: max\(154px, 19vh\); \}/);
  expect(css.slice(shortAt)).not.toContain('.cm-body:not(.is-stacked)');
  expect(css.slice(shortAt)).not.toMatch(/\.cm-hero\s*\{[^}]*max-height/);
});

it('窄窗口那一屏不再照视口写死 268：宽度、锚点、叠不叠都只认面板实测余量', () => {
  // 538px 实测过「照视口写死」的两种坏：452 顶穿面板边界（197..639 > 面板右 518），
  // 退回 268 那一档又给不出两栏开销、右列照样切字。窗口宽不等于面板宽——侧栏与详情栏
  // 都开着时窗口 1304 而面板只有 657，判对象就错在这一格。三条都搬进实测余量那一档。
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const at = css.indexOf('@media (max-width: 900px)');
  const narrow = css.slice(at, css.indexOf('@media (max-height: 720px)'));
  expect(at).toBeGreaterThan(0);
  // 窄窗口那一档不再碰云端这一屏：它连面板有多宽都不知道
  expect(narrow).not.toMatch(/\.cm-pop-wf\.is-api|\.cm-api/);
  // 设计宽还是 452，只是改由实测余量封顶；锚点两侧各量一份（见上面那条用例）
  const api = css.slice(css.indexOf('.cm-pop-wf.is-api {'), css.indexOf('.cm-pop-wf.is-api.is-room-right'));
  expect(api).toMatch(/width:\s*min\(452px,\s*var\(--cm-pop-wf-room/);
  expect(api).not.toMatch(/268px|78vw/);
  expect(css).toMatch(/\.cm-pop-wf\.is-api\.is-room-right\s*\{[^}]*left:\s*0;\s*right:\s*auto/);
  // 上下叠挂在实测那一档上：叠了就撤竖分隔、撤那格空标签，不然横线头上挂一截竖线
  expect(css).toMatch(/\.cm-pop-wf\.is-api\.is-one-col \.cm-api\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  expect(css).toMatch(/\.cm-pop-wf\.is-api\.is-one-col \.cm-api-side\s*\{[^}]*border-right:\s*0/);
});
it('云端那一屏两列同一行：标签行左右各一格，服务商那颗与第一行模型同一条中线', () => {
  // 1920x1080 实测过没对齐的样子：那句「服务商」只把左列顶下去 18.75（15.75 字高 + 2 上边距 + 3 行距），
  // 右列的模型清单还贴在弹层顶上，两颗的中线差 23.1px。修法是标签行在网格里左右各占一格（右格空的），
  // 两列的清单一起落到第二行；行高由标签自己撑，不写死数字。这里钉的是结构，浏览器量的数值见提交说明。
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const head = css.slice(css.indexOf('<div class="cm-api">'), css.indexOf('<div class="cm-api-side">'));
  expect(head).toMatch(/<p class="cm-api-cap">服务商<\/p>\s*<span class="cm-api-cap cm-api-cap-void" aria-hidden="true"><\/span>/);
  // 标签与清单之间还是那 3px（左列自己的 gap 从此只管服务商与服务商之间），列距 10 不变
  expect(css).toMatch(/\.cm-api\s*\{[^}]*gap: 3px var\(--sp-3\)/);
  // 标签的左内边距 = 服务商行图标的左内边距（原来 6/8 差 2px，墨迹左沿 731 对不上 733）
  expect(css).toMatch(/\.cm-api-cap\s*\{[^}]*padding: 0 var\(--sp-2\)/);
  // 同一行高才有同一条中线：那颗走 --ctl-md 32（26 的图标 + 上下各 3），模型行走 .cm-wf 那套 8px 之外自己收 7
  expect(css).toMatch(/\.cm-api-vendor\s*\{[^}]*min-height: var\(--ctl-md\)[^}]*padding: 3px var\(--sp-2\)/);
  expect(css).toMatch(/\.cm-wf\.cm-api-model\s*\{[^}]*align-items: flex-start[^}]*padding-top: var\(--sp-2\)[^}]*padding-bottom: var\(--sp-2\)/);
  // 裸 .cm-api-model 那条会被后面的 .cm-wf 整个盖掉（同特异性、它在后），别再写回去
  expect(css).not.toMatch(/^\s*\.cm-api-model\s*\{/m);
  // 叠成一列时没有右列要对齐，空的那一格必须撤掉（判据跟着实测余量，不跟着视口）
  expect(css).toMatch(/\.cm-pop-wf\.is-api\.is-one-col \.cm-api-cap-void\s*\{\s*display:\s*none/);
});

it('静止时先占好「取消」那一格：按下生成，左边那一排不重排', async () => {
  routes(baseRoutes());
  const screen = await ready();
  // 占位是隐形 span，不是第二颗按钮：静止时 a11y 树里压根没有「取消」
  const slot = document.querySelector('.cm-cancel-slot');
  expect(slot?.textContent?.trim()).toBe('取消');
  expect(slot?.getAttribute('aria-hidden')).toBe('true');
  expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
  // 生成中：占位换成真按钮，同一格位置、同一格宽度
  applyCloneProgress({ active: true, job_id: 'j1', state: 'running', running: true, template_id: 1, image_ids: [] });
  await tick();
  expect(screen.getByRole('button', { name: '取消' })).toBeTruthy();
  expect(document.querySelector('.cm-cancel-slot')).toBeNull();
});

it('跑完之后状态行才回来：已取消要有交代，不能一声不吭', async () => {
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '写点什么' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  applyCloneProgress({ active: true, job_id: 'j1', state: 'cancelled', running: false, template_id: 1, image_ids: [] });
  await tick();
  const note = document.querySelector('.cm-foot-note.cm-status');
  expect(note?.textContent).toContain('已取消');
});

it('生成是一颗圆形品牌钮（苏醒点名的形状），取消那颗仍是胶囊', () => {
  const source = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const rule = (sel: string) => source.slice(source.indexOf(sel), source.indexOf('}', source.indexOf(sel)));
  expect(rule('.cm-btn {')).toContain('border-radius: var(--r-pill)');
  const go = rule('.cm-go {');
  expect(go).toMatch(/border-radius:\s*var\(--r-circle\)/);
  expect(go).toMatch(/width:\s*40px;\s*height:\s*40px/);
  // 圆里没有文字，就不许再留着撑宽度的 min-width / 左右内边距——那颗必须是个正圆
  expect(go).not.toMatch(/min-width/);
  expect(go).toMatch(/padding:\s*0;/);
});

/** 参考位多于一个：图片1 默认挂着被点击的图，图片2 空着，正好测「再挂一张」。 */
const TWO_SLOTS = {
  ...TPL,
  slots: [
    { kind: "prompt", node: "582", input: "prompt", label: "完整提示词" },
    { kind: "image", node: "543", input: "image", label: "人物参考" },
    { kind: "image", node: "564", input: "image", label: "背景参考" },
  ],
};
const PICKED = {
  id: 21, item_type: "media", kind: "image", filename: "bg.png", path: "D:/bg.png",
  original_url: "/api/images/21/file", thumbnail_url: "/api/images/21/file", width: 512, height: 512,
} as any;

const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>(".cm-mention-item")];

it("提示词里打 @ 弹出「引用素材」，点一条把 @图片1 插回正文", async () => {
  routes(baseRoutes());
  const screen = await ready();
  const box = screen.getByLabelText("提示词") as HTMLTextAreaElement;
  await fireEvent.input(box, { target: { value: "把 @" } });
  await tick();
  const menu = document.querySelector(".cm-mention");
  expect(menu).toBeTruthy();
  expect(menu!.textContent).toContain("引用素材");
  expect(menu!.textContent).toContain("图片1");
  expect(menu!.textContent).toContain("source");
  await fireEvent.click(menuItems()[0]);
  await tick();
  expect(box.value).toBe("把 @图片1 ");
  expect(document.querySelector(".cm-mention")).toBeNull();
});

it("@ 后面接着打可以过滤：@图2 只剩「再挂一张」，挑完图自动写回 @图片2", async () => {
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED], total: 1 });
  routes({ ...baseRoutes(), "/api/clone/templates": { items: [TWO_SLOTS] } });
  const screen = await ready();
  const box = screen.getByLabelText("提示词") as HTMLTextAreaElement;
  await fireEvent.input(box, { target: { value: "@图2" } });
  await tick();
  const items = menuItems();
  expect(items).toHaveLength(1);
  expect(items[0].className).toContain("cm-mention-add");
  await fireEvent.click(items[0]);
  await fireEvent.click(await screen.findByRole("button", { name: "bg.png" }));
  await tick();
  expect(box.value).toBe("@图片2 ");
  expect(document.querySelector(".cm-mention")).toBeNull();
});

it("@ 菜单里上下键移动选中，回车是选中而不是换行", async () => {
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED], total: 1 });
  routes({ ...baseRoutes(), "/api/clone/templates": { items: [TWO_SLOTS] } });
  const screen = await ready();
  const box = screen.getByLabelText("提示词") as HTMLTextAreaElement;
  await fireEvent.input(box, { target: { value: "@" } });
  await tick();
  expect(menuItems().map((el) => el.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  await fireEvent.keyDown(box, { key: "ArrowDown" });
  await tick();
  expect(menuItems().map((el) => el.getAttribute("aria-selected"))).toEqual(["false", "true"]);
  await fireEvent.keyDown(box, { key: "Enter" });
  expect(box.value).toBe("@");
  await fireEvent.click(await screen.findByRole("button", { name: "bg.png" }));
  await tick();
  expect(box.value).toBe("@图片2 ");
});

it("菜单开着时按 Esc 只收菜单，不把整层弹窗一起关掉", async () => {
  routes(baseRoutes());
  const close = vi.fn();
  const screen = render(CloneModal, { open: true, image: SOURCE, onClose: close });
  await screen.findByLabelText("提示词");
  const box = screen.getByLabelText("提示词") as HTMLTextAreaElement;
  await fireEvent.input(box, { target: { value: "@" } });
  await tick();
  expect(document.querySelector(".cm-mention")).toBeTruthy();
  await fireEvent.keyDown(box, { key: "Escape" });
  await tick();
  expect(document.querySelector(".cm-mention")).toBeNull();
  expect(close).not.toHaveBeenCalled();
});

it("工作流没有参考位时打 @ 不弹菜单（文生图工作流不该看到参考图）", async () => {
  routes({ ...baseRoutes(), "/api/clone/templates": { items: [{ ...TPL, slots: [TPL.slots[0], ...TPL.slots.slice(2)] }] } });
  const screen = await ready();
  const box = screen.getByLabelText("提示词") as HTMLTextAreaElement;
  await fireEvent.input(box, { target: { value: "@" } });
  await tick();
  expect(document.querySelector(".cm-mention")).toBeNull();
});

it("生成按钮静止时不挂那颗圆点，文案居中（真机上圆点把「生成」顶偏了）", () => {
  const source = readFileSync("src/components/CloneModal.svelte", "utf8");
  expect(source).toMatch(/\.cm-go:not\(\.is-busy\) \.cm-go-dot\s*\{\s*display: none;/);
  expect(/\.cm-go \{[^}]*justify-content: center/.test(source)).toBe(true);
});

it("圆形那颗用的是品牌字标，名字挂在 aria-label 与悬浮提示上", () => {
  const source = readFileSync("src/components/CloneModal.svelte", "utf8");
  const at = source.indexOf(".cm-go-mark {");
  const mark = source.slice(at, source.indexOf("}", at));
  // 字标走 /logo.png 的透明通道当 mask（与启动页、标题栏同一份资产），不另画一份矢量
  expect(mark).toMatch(/mask:\s*url\(\/logo\.png\)/);
  expect(mark).toMatch(/-webkit-mask:\s*url\(\/logo\.png\)/);
  expect(mark).toMatch(/background:\s*currentColor/);
  // 圆里没字：读屏与鼠标用户拿到的名字必须跟着状态走
  expect(source).toMatch(/aria-label=\{busy \? "生成中…" : "生成"\}/);
  expect(source).toMatch(/title=\{busy \? "生成中…" : "生成"\}/);
  // 圆里同一时刻只许一个东西：转圈时字标让位
  expect(source).toMatch(/\.cm-go\.is-busy \.cm-go-mark\s*\{\s*visibility:\s*hidden/);
});

it("底下那排胶囊不再画圆角矩形框：静止透明，只在悬浮与展开时给一层淡底", () => {
  // 2026-11-04 苏醒照图：「这几个按钮的圆角矩形框也不要。简洁大气」
  const css = readFileSync("src/components/CloneModal.svelte", "utf8");
  // 只认行首那条裸选择器：.cm-fill .cm-pill 也在前面排着，indexOf 会先撞上它
  const at = /\n\s*\.cm-pill \{/.exec(css)!.index;
  const pill = css.slice(at, css.indexOf("}", at));
  expect(pill).toMatch(/background:\s*transparent/);
  expect(pill).toMatch(/border:\s*0/);
  // 但反馈不能一起撤干净：悬浮与展开各有一层淡底，否则点得动的东西看起来是死的
  expect(css).toMatch(/\.cm-pill:hover:not\(:disabled\)\s*\{[^}]*background:/);
  const onAt = css.indexOf(".cm-pill-kind.is-on {");
  const on = css.slice(onAt, css.indexOf("}", onAt));
  expect(on).toMatch(/background:/);
  expect(on).not.toMatch(/border-color/); // 静止没边，展开时凭空长一圈边就是闪烁
});

it("引用标签按品牌色高亮：textarea 涂透明，字画在背后的遮罩上", async () => {
  routes(baseRoutes());
  const screen = await ready();
  const box = screen.getByLabelText("提示词") as HTMLTextAreaElement;
  await fireEvent.input(box, { target: { value: "人物外貌参考 @图片1，一镜到底" } });
  await tick();
  const bg = document.querySelector(".cm-prompt-bg");
  expect(bg).toBeTruthy();
  // 遮罩必须逐字镜像输入框，否则滚动 / 折行会飘
  expect(bg!.textContent).toBe("人物外貌参考 @图片1，一镜到底");
  const hl = bg!.querySelector(".cm-mention-hl");
  expect(hl?.textContent).toBe("@图片1");
  // happy-dom 不注入 Svelte 的 scoped <style>，样式只能读源码断言
  const source = readFileSync("src/components/CloneModal.svelte", "utf8");
  const mirror = /\.cm-textarea-mirror\s*\{[^}]*\}/.exec(source)?.[0] ?? "";
  expect(mirror).toMatch(/color: transparent/);
  expect(mirror).toMatch(/caret-color: var\(--accent-text\)/);
  // 透明字只许挂在带镜像层的主框上，不能挂回 .cm-textarea 本体
  const base = [...source.matchAll(/\.cm-textarea\s*\{[^}]*\}/g)].map((m) => m[0]).join("\n");
  expect(base).not.toMatch(/color:\s*transparent/);
  // placeholder 那档灰必须够 4.5:1。原来写死 #62626a（压在面板底上只有 3.0:1），
  // 2026-11-11 无障碍那轮收进 --text-3；这条钉的是「引 token」，不是某个具体灰值。
  expect(/\.cm-textarea::placeholder\s*\{[^}]*color: var\(--text-3\)/.test(source)).toBe(true);
});

it("高亮样式不许动盒模型（padding / border / font-weight 都会让高亮和光标错位）", () => {
  const source = readFileSync("src/components/CloneModal.svelte", "utf8");
  const rule = /\.cm-mention-hl\s*\{[^}]*\}/.exec(source)?.[0] ?? "";
  expect(rule).toContain("color: var(--accent-text)");
  expect(rule).not.toMatch(/(^|[;{\s])padding/);
  expect(rule).not.toMatch(/(^|[;{\s])border(?!-radius|-color|-width)/);
  expect(rule).not.toMatch(/font-weight/);
  // 遮罩和输入框共用同一条排版规则，这是对齐的前提
  expect(source).toMatch(/\.cm-prompt-bg,\s*\.cm-textarea\s*\{[^}]*white-space: pre-wrap/);
});

/** 弹层里的第二条工作流：删除按钮的目标，正好不是当前那条。 */
const OTHER_WF = { ...TPL, id: 2, name: "单图编辑", is_active: false };
const deleteCalls = () => http.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE").map(([path]) => path);

it("点 X 直接删掉那条工作流，不再多问一遍「确认删除」", async () => {
  let left = [TPL, OTHER_WF];
  routes({
    // 具体键要排在 /api/clone/templates 前面，否则 DELETE 会被列表路由吃掉
    "/api/clone/templates/2": () => {
      left = [TPL];
      return { ok: true, deleted: 2 };
    },
    ...baseRoutes(),
    "/api/clone/templates": () => ({ items: left }),
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole("button", { name: "工作流" }));
  await screen.findByRole("menu", { name: "工作流" });
  expect(screen.getByRole("button", { name: "删除工作流 Qwen 多图编辑" })).toBeTruthy();
  await fireEvent.click(screen.getByRole("button", { name: "删除工作流 单图编辑" }));
  await vi.waitFor(() => expect(deleteCalls()).toEqual(["/api/clone/templates/2"]));
  // 确认态整条链路没了：既不出现「确认删除」，也没有「取消」可点
  expect(screen.queryByRole("button", { name: "确认删除" })).toBeNull();
  expect(screen.queryByRole("button", { name: "取消" })).toBeNull();
  // 删的是剩下那条，当前这条不动
  expect(screen.getByRole("menuitemradio", { name: /Qwen 多图编辑/ }).getAttribute("aria-checked")).toBe("true");
  // 弹层不收起：清工作流是连着清好几条的事，收起等于逼人多点一次
  expect(screen.getByRole("menu", { name: "工作流" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "删除工作流 单图编辑" })).toBeNull();
});

it("删掉当前这条后自动切到剩下那份，弹层保持打开，能接着删下一条", async () => {
  let left = [TPL, OTHER_WF];
  routes({
    "/api/clone/templates/1": () => {
      left = [OTHER_WF];
      return { ok: true, deleted: 1 };
    },
    ...baseRoutes(),
    "/api/clone/templates": () => ({ items: left }),
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole("button", { name: "工作流" }));
  await fireEvent.click(await screen.findByRole("button", { name: "删除工作流 Qwen 多图编辑" }));
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "工作流" }).textContent).toContain("单图编辑"));
  expect(deleteCalls()).toEqual(["/api/clone/templates/1"]);
  // 底部那颗已经换成剩下那条，弹层却没关，下一条的 X 就地可用
  expect(screen.getByRole("menu", { name: "工作流" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "删除工作流 Qwen 多图编辑" })).toBeNull();
  // 换模板 = 换一套槽位：参考位按新模板重摆，被点的那张图回到图片1
  expect((screen.getByRole("button", { name: "替换图片1" }) as HTMLButtonElement).disabled).toBe(false);
});

it("最后一条删光后弹层收起，回到「还没有工作流」空态", async () => {
  let left = [TPL];
  routes({
    "/api/clone/templates/1": () => {
      left = [];
      return { ok: true, deleted: 1 };
    },
    ...baseRoutes(),
    "/api/clone/templates": () => ({ items: left }),
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole("button", { name: "工作流" }));
  await fireEvent.click(await screen.findByRole("button", { name: "删除工作流 Qwen 多图编辑" }));
  await vi.waitFor(() => expect(screen.getByText(/还没有工作流/)).toBeTruthy());
  // 空态里那颗 pill 已经不在页面上，弹层必须跟着收干净，别留个开着的 wfOpen
  expect(screen.queryByRole("menu", { name: "工作流" })).toBeNull();
  expect(screen.queryByRole("button", { name: "工作流" })).toBeNull();
});

it("删除请求在飞的时候连点只发一次 DELETE", async () => {
  let release: () => void = () => {};
  let left = [TPL, OTHER_WF];
  routes({
    "/api/clone/templates/2": () =>
      new Promise<{ ok: boolean; deleted: number }>((resolve) => {
        left = [TPL];
        release = () => resolve({ ok: true, deleted: 2 });
      }),
    ...baseRoutes(),
    "/api/clone/templates": () => ({ items: left }),
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole("button", { name: "工作流" }));
  const del = await screen.findByRole("button", { name: "删除工作流 单图编辑" });
  await fireEvent.click(del);
  await fireEvent.click(del);
  await fireEvent.click(del);
  expect(deleteCalls()).toEqual(["/api/clone/templates/2"]);
  release();
  await vi.waitFor(() => expect(screen.queryByRole("button", { name: "删除工作流 单图编辑" })).toBeNull());
});

it("X 平时不抢视觉，悬停或键盘聚焦才露出来；名字和 X 在同一个悬停亮面里", async () => {
  routes({ ...baseRoutes(), "/api/clone/templates": { items: [TPL, OTHER_WF] } });
  const screen = await ready();
  const pill = screen.getByRole("button", { name: "工作流" });
  await fireEvent.click(pill);
  await fireEvent.click(pill);
  await fireEvent.click(pill);
  await screen.findByRole("menu", { name: "工作流" });
  expect(screen.getByRole("button", { name: "删除工作流 单图编辑" })).toBeTruthy();
  // happy-dom 不注入 scoped <style>，样式只能读源码
  const source = readFileSync("src/components/CloneModal.svelte", "utf8");
  const rule = /\.cm-wf-del\s*\{[\s\S]*?\n  \}/.exec(source)?.[0] ?? "";
  expect(rule).toContain("opacity: 0");
  expect(rule).toContain("visibility: hidden");
  expect(source).toMatch(/\.cm-wf-row:hover \.cm-wf-del, \.cm-wf-del:focus-visible \{ opacity: 1; visibility: visible; \}/);
  // button 不能嵌 button：删除靠行容器，不是塞进那条 radio 里
  expect(source).toMatch(/<div class="cm-wf-row">\s*\n\s*<button class="cm-wf"/);
  // 亮面画在行上、名字自己不再画底：分成两块底就是原来「X 和名字分开」的观感来源
  // 行悬停那层底钉 token 不钉值：白 7% 是深色身那一档，浅色身得翻成半透明的黑才看得见
  expect(source).toMatch(/\.cm-wf-row:hover \{ background: var\(--raise-2\); \}/);
  expect(source).toMatch(/\.cm-wf-row > \.cm-wf:hover:not\(:disabled\) \{ background: transparent; \}/);
  // 两步确认整套拿掉，连状态和样式都不许留在文件里
  for (const gone of ["cm-wf-ask", "cm-wf-yes", "cm-wf-no", "wfDelete"]) {
    expect(source).not.toContain(gone);
  }
});

it("删除是一颗 X 图标而不是红字：中性灰，悬停只提亮，不碰品牌色", async () => {
  routes({ ...baseRoutes(), "/api/clone/templates": { items: [TPL, OTHER_WF] } });
  const screen = await ready();
  await fireEvent.click(screen.getByRole("button", { name: "工作流" }));
  const del = await screen.findByRole("button", { name: "删除工作流 单图编辑" });
  expect(del.querySelector("svg")).toBeTruthy();
  expect(del.textContent?.trim()).toBe("");

  const source = readFileSync("src/components/CloneModal.svelte", "utf8");
  const rule = /\.cm-wf-del\s*\{[\s\S]*?\n  \}/.exec(source)?.[0] ?? "";
  const hover = /\.cm-wf-del:hover:not\(:disabled\)\s*\{[^}]*\}/.exec(source)?.[0] ?? "";
  for (const brand of ["#f87171", "#f24e4e", "#ff6a4d"]) {
    expect(rule).not.toContain(brand);
    expect(hover).not.toContain(brand);
  }
  // 两样都钉 token：#fafafa 与白 10% 都是深色身那一档，浅色身下悬停等于没反馈
  expect(hover).toMatch(/color: var\(--text-1\)/);
  expect(hover).toMatch(/background: var\(--raise-3\)/);
});

/* ── 点开再次创作出的成图：参考位与左边大图摆的都是这张成图自己 ────────────
   2026-11-29 苏醒（照图）：「缩略图点击再次创作，进入页面之后，左边和参考图1永远显示
   当前缩略图这张图，不要带原本的生图信息」。以前这里照 clone_sources 把当初那几张参考图
   摆回去，遮罩那条工作流最明显——左边大图跟着参考位走，点开一张局部重绘的成图，看到的
   是它当初吃进去的底图。下面几条钉的是新口径，别再改回去。 */

const REF_A = { id: 11, item_type: 'media', kind: 'image', filename: '甲.png', path: 'D:/甲.png', original_url: '/api/images/11/file', thumbnail_url: '/api/images/11/file?max=256', width: 512, height: 512 } as any;
const REF_B = { id: 12, item_type: 'media', kind: 'image', filename: '乙.png', path: 'D:/乙.png', original_url: '/api/images/12/file', thumbnail_url: '/api/images/12/file?max=256', width: 512, height: 512 } as any;
const sourcesOf = (refs: any[], dropped = 0) => ({ references: refs, template_id: 1, source_image_id: 7, dropped, origin: "db" });

it('当初用了两张参考：参考位只摆被点的这一张，第二格等用户自己补', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [TPL_MULTI] },
    '/api/clone/sources/7': sourcesOf([REF_A, REF_B]),
  });
  const screen = await ready();
  await vi.waitFor(() => expect(modeNode('单图编辑')).toBeTruthy());
  expect(screen.getByTitle(/^人物参考｜source\.png$/)).toBeTruthy();
  expect(screen.queryByTitle(/^人物参考｜甲\.png$/)).toBeNull();
  expect(screen.queryByTitle(/^背景参考｜乙\.png$/)).toBeNull();
  expect(screen.queryByRole('button', { name: '替换图片2' })).toBeNull();   // 第二格确实没被填上
  // 空格子照旧摆在那儿：要多图点一下就是，不必先找回什么「当初」
  expect(screen.getByRole('button', { name: '添加图片2参考图' })).toBeTruthy();
});

it('带着来源记录点生成：交回去的参考位就是被点的这一张', async () => {
  let submitted: { references: { slot: string; image_id: number }[]; source_image_id: number } | null = null;
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [TPL_MULTI] },
    '/api/clone/sources/7': sourcesOf([REF_A, REF_B]),
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  await vi.waitFor(() => expect(modeNode('单图编辑')).toBeTruthy());
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '换一张同款的画面' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await vi.waitFor(() => expect(submitted).toBeTruthy());
  // 上一趟那两张不跟着提交：它们不在参考位里，交上去等于背着两张没人看见的图出片
  expect(submitted!.references).toEqual([{ slot: '543.image', image_id: 7 }]);
  expect(submitted!.source_image_id).toBe(7);
});

it('来源说当初还有张图已经不在了：这句不再提，参考位本来就不摆它', async () => {
  routes({ ...baseRoutes(), '/api/clone/sources/7': sourcesOf([REF_A], 1) });
  const screen = await ready();
  expect(screen.getByTitle(/^人物参考｜source\.png$/)).toBeTruthy();
  const card = screen.container.querySelector('.cm-composer')!;
  expect(card.getAttribute('title') ?? '').not.toContain('还用了 1 张参考图');
});

it('没有来源记录（在 ComfyUI 里手动出的图）：摆法和有成图记录时一模一样', async () => {
  routes(baseRoutes());
  const screen = await ready();
  await tick();
  expect(screen.getByTitle(/^人物参考｜source\.png$/)).toBeTruthy();
  expect(modeNode('单图编辑')).toBeTruthy();
});

it('来源读失败也照常开弹窗：参考位还是被点的这一张', async () => {
  routes({ ...baseRoutes(), '/api/clone/sources/7': () => { throw new Error('500'); } });
  const screen = await ready();
  await vi.waitFor(() => expect(screen.getByTitle(/^人物参考｜source\.png$/)).toBeTruthy());
  expect(screen.queryByText(/还用了/)).toBeNull();
});

/* ── 工作流名字：本地导入那份的文件后缀不是名字的一部分 ───────────────── */

it('工作流名字不显示 .json 后缀：胶囊、切换列表、删除按钮一起', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/templates': {
      items: [{ ...TPL, name: '视频创作者-1024 x 576_参考生视频_.json' },
              { ...TPL, id: 2, name: '单图编辑.JSON' }],
    },
  });
  const screen = await ready();
  const pill = screen.getByRole('button', { name: '工作流' });
  expect(pill.textContent).toContain('视频创作者-1024 x 576_参考生视频_');
  expect(pill.textContent).not.toMatch(/\.json/i);
  await fireEvent.click(pill);
  await screen.findByRole('menu', { name: '工作流' });
  expect(screen.getByRole('menuitemradio', { name: /单图编辑/ }).textContent).not.toMatch(/\.json/i);
  expect(screen.getByRole('button', { name: '删除工作流 单图编辑' })).toBeTruthy();
});

it('本地导入时就把后缀摘掉，并且不和已有那条重名', async () => {
  const created: Record<string, unknown> = { id: 9, name: '', slots: TPL.slots, is_active: true, default_prompt: '', created_at: '', updated_at: '', node_count: 4, prompt_count: 1, reference_count: 1, control_count: 0 };
  const names: string[] = [];
  routes({
    '/api/clone/templates/inspect': () => ({ slots: TPL.slots, candidates: [], nodes: [], default_prompt: '', warnings: [], suggested_name: '' }),
    '/api/clone/jobs/current': EMPTY_CLONE_JOB,
    '/api/clone/sources/7': NO_SOURCES,
    '/api/clone/templates': (init?: RequestInit) => {
      if (init?.method !== 'POST') return { items: [{ ...TPL, name: '我的多图.json' }, created] };
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      names.push(body.name);
      Object.assign(created, { name: body.name });
      return created;
    },
    '/api/images/7/reverse-prompts': { items: [] },
    '/api/images/7': { id: 7, filename: 'source.png', positive_prompt: '' },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  const input = (await screen.findByLabelText('选择本地工作流 JSON')) as HTMLInputElement;
  const raw = JSON.stringify({ '1': { class_type: 'KSampler' } });
  const file = new File([raw], '我的多图.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => raw });
  await fireEvent.change(input, { target: { files: [file] } });
  // 库里躺着的「我的多图.json」显示出来就是「我的多图」，新导入这条得让位加序号
  await vi.waitFor(() => expect(names).toEqual(['我的多图 (2)']));
});

it('胶囊定宽时长名字会被截断，全名必须另有落点：顶栏大字 + 两处悬浮提示', async () => {
  const long = { ...TPL, name: 'Qwen-image-2.1多图编辑.json' };
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [long] } });
  const screen = await ready();
  const pill = screen.getByRole('button', { name: '工作流' }) as HTMLButtonElement;
  // 胶囊宽度是定死的（.cm-fill），名字长在这儿只能截断——所以全名不许只活在胶囊里。落点有三处
  // （2026-11-10 顶栏那行大字照旧图放回来）：顶栏这一行 + 胶囊自己的悬浮提示 +「切换工作流」
  // 清单里那一行，节点数与参数数只在后者报。
  expect(pill.getAttribute('title')).toBe('Qwen-image-2.1多图编辑');
  expect(document.querySelector('.cm-title')?.textContent).toBe('Qwen-image-2.1多图编辑');
  await fireEvent.click(pill);
  const row = await screen.findByRole('menuitemradio', { name: /Qwen-image-2\.1多图编辑/ });
  expect(row.getAttribute('title')).toContain('Qwen-image-2.1多图编辑 · ');
  expect(row.getAttribute('title')).toContain('4 个节点');
});

/* ── 视频再次创作（H3 参考生视频）────────────────────────────────────── */

/** 真机那份 H3 参考生视频的形状：三族参考位 + 比例 + 时长，产出是片子。名字末尾的空格照抄导出文件。 */
const H3 = {
  ...TPL, id: 9, name: 'H3参考视频 ', media_kind: 'video', soundtracks: 0,
  modes: ['text', 'single', 'multi'], node_count: 14, control_count: 2,
  slots: [
    { kind: 'prompt', node: '265', input: 'value', label: '完整提示词' },
    { kind: 'image', node: '188', input: 'image', label: '参考图片', grow: { node: '136', group: 'ref_images', names: ['ref_image_1'], type: 'IMAGE' } },
    { kind: 'audio', node: '182', input: 'audio', label: '参考音频' },
    { kind: 'video', node: '185', input: 'video', label: '参考视频' },
    { kind: 'select', node: '228', input: 'aspect_ratio', label: '比例', options: ['16:9', '9:16'], value: '16:9' },
    { kind: 'number', node: '227', input: 'value', label: '视频时长（秒）', value: 8, min: 1, max: 60, unit: '秒', presets: [5, 8, 10, 12, 15] },
  ],
};

/**
 * 真机那份 H3 的开关形状：一台 Lora 管理器 = 戏种（整组开关）+ 武打速度（其中一颗的强度）。
 * 摆在模块层，是因为下面两件事都要它：面板画不画那颗滑块、优化请求带不带这一档。
 */
const H3_DRAMA = {
  ...H3, control_count: 2,
  slots: [
    { kind: 'prompt', node: '404', input: 'value', label: '完整提示词' },
    { kind: 'image', node: '188', input: 'image', label: '参考图片',
      grow: { node: '136', group: 'ref_images', names: ['ref_image_1'], type: 'IMAGE' } },
    { kind: 'video', node: '185', input: 'video', label: '参考视频' },
    { kind: 'select', node: '252', input: 'aspect_ratio', label: '比例', options: ['16:9', '9:16'], value: '16:9' },
    { kind: 'select', node: '407', input: 'loras', label: '戏种', options: ['文戏', '武戏'], value: '文戏',
      lora_group: ['MinimaxH3/H3_Combat_V2', 'MinimaxH3/H3_speed_slider_1.1'], lora_on: '武戏' },
    { kind: 'number', node: '407', input: 'loras', label: '武打速度', lora: 'MinimaxH3/H3_speed_slider_1.1',
      min: 1, max: 6, step: 1, value: 3, unit: '档', slider: true,
      show_when: { input: '407.loras#@', equals: '武戏' } },
  ],
};
/** v3 的形状：戏种（整组开关）之外多一颗点名画成拨动开关的低显存模式，分辨率换成十档。 */
const H3_INT8 = {
  ...H3_DRAMA, id: 19, name: "闪寻视频生成 H3 INT8", control_count: 4,
  slots: [
    ...H3_DRAMA.slots,
    { kind: 'number', node: '252', input: 'megapixels', label: '分辨率', value: 0.9,
      min: 0.1, max: 16, step: 0.1,
      presets: [0.6, 0.7, 0.8, 0.9, 0.98, 1.0, 1.2, 1.5, 1.8, 2.0] },
    { kind: 'select', node: '401', input: 'chunks', label: '低显存模式',
      options: ['关', '开'], value: '关', mode_only: true, ui: 'toggle' },
  ],
};

const openParams = async (screen: any) => {
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  return screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
};

it('低显存模式画成设置页那枚开关：名字在左、开关在右；戏种那两档照旧是两颗按钮', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3_INT8] } });
  const screen = await ready({ image: VIDEO_CARD });
  const pop = await openParams(screen);
  const row = pop.querySelector('.cm-switch-row') as HTMLElement;
  expect(row?.textContent).toContain('低显存模式');
  const input = row.querySelector('.settings-switch input') as HTMLInputElement;
  expect(input).toBeTruthy();
  // 与设置页「自动收录新文件」同一颗控件、同一种语义：一个复选框 + 一根轨道
  expect(input.type).toBe('checkbox');
  expect(input.getAttribute('aria-label')).toBe('低显存模式');
  expect(input.checked).toBe(false);   // 默认档是「关」
  expect(row.querySelectorAll('button').length).toBe(0);   // 开关那一行不再多出两颗按钮
  const grids = [...pop.querySelectorAll('.cm-ratio-grid')];
  expect(grids.some((g: Element) => g.textContent?.includes('低显存模式'))).toBe(false);
  // 戏种也是两档，但那是两个有名字的选项，不许被顺手画成开关
  const drama = grids.find((g: Element) => g.textContent?.includes('文戏')) as Element;
  expect([...drama.querySelectorAll('.cm-ratio-label')].map((b: Element) => b.textContent?.trim())).toEqual(['文戏', '武戏']);
  // 那颗开关也不许挤进胶囊摘要：它改的是这台机器跑得快不快，不是这趟出什么片
  expect(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }).textContent).not.toContain('低显存');
});

it('戏种那两格各带一个图形：文戏一把折扇、武戏两条交叉的枪，不再是一颗孤零零的圆点', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3_INT8] } });
  const screen = await ready({ image: VIDEO_CARD });
  const pop = await openParams(screen);
  const drama = [...pop.querySelectorAll('.cm-ratio-grid')].find(
    (g: Element) => g.textContent?.includes('文戏')) as Element;
  const cells = [...drama.querySelectorAll('.cm-ratio')] as HTMLElement[];
  expect(cells.length).toBe(2);
  // 两格都画出了图形，那颗 fallback 圆点退场（认不出的选项照旧是圆点，另有两条用例钉着）
  expect(drama.querySelectorAll('.cm-ratio-glyph svg').length).toBe(2);
  expect(drama.querySelectorAll('.cm-ratio-flat').length).toBe(0);
  // 图形只是给眼睛认档的：名字、按钮、可点性一个字都不少
  expect([...drama.querySelectorAll('.cm-ratio-label')].map((b: Element) => b.textContent?.trim())).toEqual(['文戏', '武戏']);
  expect(drama.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  // 脸位与音色那几张脸同一个 40px，图标本身按 36 那档画（尺寸只许取档位）
  const svg = cells[0].querySelector('.cm-ratio-glyph svg') as Element;
  expect(svg.getAttribute('width')).toBe('36');
  expect(svg.getAttribute('height')).toBe('36');
  // 那 40px 脸位必须挂在一个真元素上。第一版把类写在 <Icon class> 上，Svelte 不认为那是使用，
  // 整条 .cm-ratio-glyph 编译时被删掉——包里的样式表里根本没有这条，测试全绿、界面上静默失效。
  // 上面那条 .cm-ratio-glyph svg 已经能挡住「类退回 svg 自己身上」，这里再钉一下元素种类。
  expect(svg.parentElement?.tagName, '脸位挪到组件标签上就会被编译掉').toBe('SPAN');
  // 36 是展示档，描边按 iconStroke 那把尺子收细到 1.5（2 放大到 36px 是 3 个物理像素，太粗）
  expect(svg.getAttribute('stroke-width')).toBe('1.5');
  // 形状是从 lib/icons.ts 取的，不是在这组件里手画一遍
  expect(svg.innerHTML).toContain(ICON_PATHS['drama-civil'].slice(0, 30));
  expect(cells[1].querySelector('.cm-ratio-glyph svg')?.innerHTML).toContain(ICON_PATHS['drama-martial'].slice(0, 30));
});


it('拨一下开关，提交里 401.chunks 那一档写的是「开」', async () => {
  let sent: any = null;
  routes({
    ...videoRoutes(),
    '/api/clone/templates': { items: [H3_INT8] },
    '/api/clone/generate': (init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j3', state: 'queued', running: true };
    },
  });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一句话' } });
  const pop = await openParams(screen);
  const input = pop.querySelector('.cm-switch-row input') as HTMLInputElement;
  await fireEvent.click(input);
  expect(input.checked).toBe(true);
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await vi.waitFor(() => expect(sent).toBeTruthy());
  expect(sent.controls?.['401.chunks']).toBe('开');
});

it('分辨率那十档照 H3 那张表来：0.98 这种值没人能从步长里猜出来', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3_INT8] } });
  const screen = await ready({ image: VIDEO_CARD });
  const pop = await openParams(screen);
  const seg = pop.querySelector('[aria-label="分辨率档位"]') as HTMLElement;
  expect([...seg.querySelectorAll('button')].map((b: Element) => b.textContent?.trim())).toEqual([
    '0.6', '0.7', '0.8', '0.9', '0.98', '1.0', '1.2', '1.5', '1.8', '2.0',
  ]);
  // 同一排只许一种写法：0.9 旁边不能冒出个不带小数点的 1（JS 把 1.0 存成 1，直接印就露馅）
  expect([...seg.querySelectorAll('button')].every((b: Element) => /^\d+\.\d$|^0\.98$/.test(String(b.textContent?.trim())))).toBe(true);
  expect([...seg.querySelectorAll('button')].filter((b: Element) => b.getAttribute('aria-pressed') === 'true')
    .map((b: Element) => b.textContent?.trim())).toEqual(['0.9']);
  // 0.98 点得中：它是表里真实存在的一格，不是被步长抹平的 1.0
  const p98 = [...seg.querySelectorAll('button')].find((b: Element) => b.textContent?.trim() === '0.98') as HTMLButtonElement;
  await fireEvent.click(p98);
  expect((screen.getByLabelText('分辨率') as HTMLInputElement).value).toBe('0.98');
});
const VIDEO_CARD = {
  id: 31, item_type: 'media', kind: 'video', filename: 'shot.mp4', path: 'D:/shot.mp4',
  original_url: null, thumbnail_url: '/api/videos/31/thumb', play_url: '/api/videos/31/file',
  playable: true, width: 1280, height: 720,
} as any;
const AUDIO = {
  id: 22, item_type: 'media', kind: 'audio', filename: 'bgm.mp3', path: 'D:/bgm.mp3',
  original_url: '/api/audio/22/file', thumbnail_url: '/api/audio/22/waveform', play_url: '/api/audio/22/file',
} as any;

const videoRoutes = () => ({
  ...baseRoutes(),
  '/api/clone/sources/31': NO_SOURCES,
  '/api/images/31/reverse-prompts': { items: [] },
  '/api/images/31': { id: 31, filename: 'shot.mp4', positive_prompt: '' },
});

it('视频卡点开默认吃出片那条工作流；这一族没有就退回库里现有的', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [TPL, { ...H3, is_active: false }] } });
  const screen = await ready({ image: VIDEO_CARD });
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('H3参考视频');
  cleanup();
  // 库里只导过图片工作流：视频卡也要开得出弹窗，别给一片空白
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [TPL] } });
  const again = await ready({ image: VIDEO_CARD });
  expect(again.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
});

it('三族参考合成一摞：已填的按 图片→视频→音频 排，末尾只有一颗「+ 参考」', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const screen = await ready({ image: VIDEO_CARD });
  // 一摞，不是一族一摞：参考就是一个列表，加素材不必先判断「这算哪一块」
  expect(document.querySelectorAll('.cm-ref-stack')).toHaveLength(1);
  expect(screen.getByRole('group', { name: '参考素材（图生视频）' })).toBeTruthy();
  expect(screen.getByTitle(/^参考视频｜shot\.mp4$/)).toBeTruthy();
  // 空格子不再替每一族各摆一颗：整行末尾就这一颗，而且它不绑族
  expect(document.querySelectorAll('.cm-ref-add')).toHaveLength(1);
  expect(screen.getByRole('button', { name: '添加参考素材' }).getAttribute('title'))
    .toContain('最多吃 2 张图片 / 1 条视频 / 1 段音频');
  expect(screen.queryByRole('button', { name: '添加图片1参考图' })).toBeNull();
  expect(screen.queryByRole('button', { name: '添加音频1' })).toBeNull();
  // 移除之后一份素材都不放——「文生视频」这个档位照样点得动
  await fireEvent.click(screen.getByRole('button', { name: '移除视频1' }));
  await tick();
  expect(document.querySelector('[aria-label="参考素材（文生视频）"]')).toBeTruthy();
});

it('图片工作流仍只有一摞参考位，分组名一个字没改', async () => {
  routes(baseRoutes());
  await ready();
  expect(document.querySelectorAll('.cm-ref-stack')).toHaveLength(1);
  expect(modeNode('单图编辑')).toBeTruthy();
});

it('「+ 参考」不绑族：选择器出族 tab，挑到哪一族落哪一族的第一个空位', async () => {
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED, AUDIO], total: 2 });
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.click(screen.getByRole('button', { name: '添加参考素材' }));
  // 视频位已经被被点的片子占了，tab 只给还有空位的两族，顺序仍按展示序（图片 → 音频）
  const dialog = await screen.findByRole('dialog', { name: '从图库选一张图片' });
  expect([...dialog.querySelectorAll('.mp-tab')].map((el) => el.textContent?.trim())).toEqual(['图片', '音频']);
  expect(imagesApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'image' }));
  // 切族＝换一批素材：重新按族读一次，标题与量词跟着换
  await fireEvent.click(screen.getByRole('button', { name: '音频' }));
  await vi.waitFor(() => expect(imagesApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'audio' })));
  expect(dialog.getAttribute('aria-label')).toBe('从图库选一段音频');
  await fireEvent.click(screen.getByRole('button', { name: 'bgm.mp3' }));
  await vi.waitFor(() => expect(screen.getByTitle(/^参考音频｜bgm\.mp3$/)).toBeTruthy());
  const tile = screen.getByTitle(/^参考音频｜bgm\.mp3$/);
  expect(tile.className).toContain('cm-tile-audio');
  expect(tile.querySelector('img')?.getAttribute('src')).toContain('/api/audio/22/waveform');
  // 合并行的编号顺序＝H3 摆参考的顺序：图片 → 视频 → 音频
  expect([...document.querySelectorAll('.cm-ref-caption')].map((el) => el.textContent)).toEqual(['视频1', '音频1']);
});

it('时长是滑块：3–15 秒拖到几秒就是几秒，数字框与胶囊跟着同步', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  expect(pop.textContent).toContain('视频时长（秒）');
  const slider = screen.getByLabelText('视频时长（秒）滑块') as HTMLInputElement;
  // 区间 3–15 秒（苏醒点名）；工作流自己给的 min/max 只收紧不放宽
  expect([slider.min, slider.max, slider.step]).toEqual(['3', '15', '1']);
  expect(slider.value).toBe('8');
  slider.value = '12';
  await fireEvent.input(slider);
  await tick();
  expect((screen.getByLabelText('视频时长（秒）') as HTMLInputElement).value).toBe('12');
  expect(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }).textContent).toContain('16:9 / 12秒');
  // 档位按钮不再管时长：整段区间滑块都能到，摆五颗反而像只有这五档
  expect(pop.querySelector('[aria-label="视频时长（秒）档位"]')).toBeNull();
});

it('视频工作流里 @ 出来的是 H3 原生标签 <Picture 1>，遮罩把它当引用高亮', async () => {
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [PICKED], total: 1 });
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.click(screen.getByRole('button', { name: '添加参考素材' }));
  await fireEvent.click(await screen.findByRole('button', { name: 'bg.png' }));
  await tick();
  const box = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(box, { target: { value: '让 @' } });
  await tick();
  // 菜单只列挂上参考位的素材：音频位还空着，所以出现的是图片1与视频1
  expect(document.querySelector('.cm-mention')?.textContent).toContain('视频1');
  // 末尾那颗「再去挂一份」指向第一个空格：这儿图片位还有空，所以仍是「一张参考图」
  expect(document.querySelector('.cm-mention-add')?.textContent).toContain('从图库再挂一张参考图');
  await fireEvent.click(menuItems()[0]);
  await tick();
  expect(box.value).toBe('让 <Picture 1> ');
  expect(document.querySelector('.cm-prompt-bg .cm-mention-hl')?.textContent).toBe('<Picture 1>');
});

it('出片之后的产出按 kind 取缩略图，点它是「第 N 条」并把 kind 交回父组件', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] }, '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const onOpenImage = vi.fn();
  const screen = await ready({ image: VIDEO_CARD, onOpenImage });
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一镜到底' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  applyCloneProgress({
    active: true, job_id: 'j1', state: 'done', running: false, template_id: 9, media_kind: 'video',
    outputs: [{ id: 41, kind: 'video', filename: 'out.mp4', thumbnail_url: '/api/videos/41/thumb' }],
  });
  await tick();
  expect(screen.getByText('已生成 1 条')).toBeTruthy();
  const hero = await screen.findByRole('button', { name: '在图库中打开刚生成的第 41 条' });
  // 视频的海报帧不是 /api/images/{id}/file，前端硬拼必然拼错
  expect(hero.querySelector('img')?.getAttribute('src')).toContain('/api/videos/41/thumb');
  expect(hero.querySelector('.cm-hero-out-play')).toBeTruthy();
  await fireEvent.click(hero);
  expect(onOpenImage).toHaveBeenCalledWith(41, 'video');
});

it('先选创作类型：图片卡这一屏只列图片族，视频那条要切了类型才露脸', async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [TPL, H3] } });
  const screen = await ready();
  // 那颗报的是这一屏真正在产出的族，不是又一个会跟实际跑偏的开关
  expect(screen.getByRole('button', { name: '创作类型' }).textContent).toContain('图片生成');
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await screen.findByRole('menu', { name: '工作流' });
  expect([...document.querySelectorAll('.cm-wf-kind')].map((el) => el.textContent)).toEqual(['图片']);
  // 徽标钉在名字前面：挂在名字后面时它会随名字长短左右漂移，两行的名字对不齐
  const rows = [...document.querySelectorAll('.cm-wf-row > .cm-wf')];
  expect(rows).toHaveLength(1);
  for (const row of rows) {
    const kids = [...row.children];
    expect(kids[0]?.className).toContain('cm-wf-kind');
    expect(kids[1]?.className).toContain('cm-wf-name');
  }
  // 换类型 = 换这一族：清单跟着换，挂上的工作流也落到这一族库里标的那条
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /视频生成/ }));
  await vi.waitFor(() => expect(
    screen.getByRole('button', { name: '工作流' }).textContent).toContain('H3'),
  );
  expect(screen.getByRole('button', { name: '创作类型' }).textContent).toContain('视频生成');
});

it('往已经填好的音频位拖一张图片：说清是哪一格要音频，不默默吞掉', async () => {
  // 「已经填好」这一格现在是拖进去的（2026-11-29 起参考位不再照来源记录摆，来源那条预演填不进格子）
  (imagesApi.import as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({
    saved: [{ ...IMPORTED(22, 'bgm.mp3'), kind: 'audio', thumbnail_url: '/api/audio/22/waveform?w=840&h=360' }],
    skipped: [],
  });
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.drop(screen.getByRole('button', { name: '添加参考素材' }), {
    dataTransfer: { files: [new File(['x'], 'bgm.mp3', { type: 'audio/mpeg' })] },
  });
  await vi.waitFor(() => expect(screen.getByRole('group', { name: '音频1' })).toBeTruthy());
  const cell = screen.getByRole('group', { name: '音频1' });
  const file = new File(['x'], 'picture.png', { type: 'image/png' });
  await fireEvent.drop(cell, { dataTransfer: { files: [file] } });
  await tick();
  expect(await screen.findByRole('status')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('音频1要的是音频');
  // 只有把 bgm 填进去那一次入库：这张 png 在入库前就被族挡下来了
  expect(imagesApi.import).toHaveBeenCalledTimes(1);
});


/* ── 参考区合并成一行 + 视频可播（苏醒 2026-10-29 三条要求）────────────── */

it('视频卡左侧是能播的播放器：再次创作要抄的是片子里的节奏，不是一张首帧', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  await ready({ image: VIDEO_CARD });
  const player = document.querySelector('video.cm-hero') as HTMLVideoElement;
  expect(player.getAttribute('src')).toContain('/api/videos/31/file');
  expect(player.getAttribute('poster')).toContain('/api/videos/31/thumb');
  expect(player.hasAttribute('controls')).toBe(true);
  cleanup();
  // 图片卡仍是 <img>：给视频准备的播放器不该冒出来
  routes(baseRoutes());
  await ready();
  expect(document.querySelector('video.cm-hero')).toBeNull();
  expect(document.querySelector('img.cm-hero')).toBeTruthy();
});

it('放不出来的容器（playable=false）退回海报帧，不给一个点了没反应的播放器', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  await ready({ image: { ...VIDEO_CARD, playable: false } });
  expect(document.querySelector('video.cm-hero')).toBeNull();
  expect(document.querySelector('img.cm-hero')).toBeTruthy();
});

it('拖文件到「+ 参考」上：不指定格子也按文件自己的族落位', async () => {
  (imagesApi.import as ReturnType<typeof vi.fn>).mockResolvedValue({
    // 入库回包 = feed 的那一条（波形图就是音频的 thumbnail_url），照真机口径预演
    saved: [{ ...IMPORTED(22, 'bgm.mp3'), kind: 'audio', thumbnail_url: '/api/audio/22/waveform?w=840&h=360' }],
    skipped: [],
  });
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.drop(screen.getByRole('button', { name: '添加参考素材' }), {
    dataTransfer: { files: [new File(['x'], 'bgm.mp3', { type: 'audio/mpeg' })] },
  });
  await vi.waitFor(() => expect(screen.getByTitle(/^参考音频｜bgm\.mp3$/)).toBeTruthy());
  // 那一格得有画面：入库回包只给 id / filename / path 时这里是张坏图（2026-11-26 报的坏）
  const tile = screen.getByTitle(/^参考音频｜bgm\.mp3$/) as HTMLElement;
  expect((tile.querySelector('.cm-tile-img') as HTMLImageElement).getAttribute('src'))
    .toBe('/api/audio/22/waveform?w=840&h=360');
});

it('往已经放满的那一族再拖一份：说清是哪一族满了，不默默吞掉', async () => {
  // afterEach 不清 imagesApi 的调用记录，不清零就会拿到上一条用例留下那次调用
  // 音频那一格先自己拖进去填满（参考位不再照来源记录摆，见 2026-11-29 那条）
  (imagesApi.import as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({
    saved: [{ ...IMPORTED(22, 'bgm.mp3'), kind: 'audio', thumbnail_url: '/api/audio/22/waveform?w=840&h=360' }],
    skipped: [],
  });
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.drop(screen.getByRole('button', { name: '添加参考素材' }), {
    dataTransfer: { files: [new File(['x'], 'bgm.mp3', { type: 'audio/mpeg' })] },
  });
  await vi.waitFor(() => expect(screen.getByTitle(/^参考音频｜bgm\.mp3$/)).toBeTruthy());
  (imagesApi.import as ReturnType<typeof vi.fn>).mockClear();
  const add = screen.getByRole('button', { name: '添加参考素材' });
  // tab 只剩还有空位的那一族：音频唯一一格已经满了，图片族还有空
  await fireEvent.drop(add, { dataTransfer: { files: [new File(['x'], 'song.mp3', { type: 'audio/mpeg' })] } });
  await tick();
  expect(await screen.findByRole('status')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('音频参考位已经放满了');
  expect(imagesApi.import).not.toHaveBeenCalled();
});

/* ── 真机原生拖放：从资源管理器把文件扔到某一格参考缩略图上 ─────────────────
   DOM 的 ondrop 只在浏览器 dev 里有效；Tauri 主窗口没关原生 drag-drop handler，
   资源管理器拖进来的文件根本不会进 DOM，路径只在 tauri://drag-drop 的 payload 里。
   所以下面这三条顶掉 __TAURI__.event.listen，照真机的顺序发事件。 */

/**
 * 顶掉 __TAURI__.event.listen，拿到那四条 tauri://drag-* 回调。必须在 ready() 之前调用：
 * 订阅发生在弹窗挂载那一次 $effect 里，而 isTauri() 认的就是这个全局对象。
 */
function tauriDrop() {
  const callbacks: Record<string, (e: { payload: unknown }) => void> = {};
  (window as any).__TAURI__ = {
    event: {
      listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
        callbacks[name] = cb;
        return () => {};
      }),
    },
  };
  return { emit(name: string, payload: unknown) { callbacks[name]?.({ payload }); } };
}

/** happy-dom 不排版：给某个盒子手工钉一个矩形，用来问「指针现在落在哪一格」。 */
function putRect(el: HTMLElement, left: number, right: number) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    left, right, top: 0, bottom: 100, width: right - left, height: 100,
  } as DOMRect);
}

const NATIVE_PNG = 'D:/素材/dragged.png';

/**
 * 入库回来的那一条长什么样：后端回的是 feed 口径（repository.image_summary 那份），
 * thumbnail_url / original_url 都在里面。用例照这份预演，别只写三个字段——
 * 只写三个字段的话，「参考格画不出缩略图」这类坏就测不出来。
 */
const IMPORTED = (id: number, filename: string) => ({
  id, filename, path: 'SeekX-Data/inbox/' + filename, kind: 'image',
  original_url: '/api/images/' + id + '/file?v=1',
  thumbnail_url: '/api/images/' + id + '/file?max=1024&v=1',
  play_url: null, playable: null, width: 8, height: 8, duration_seconds: null,
  video_codec: null, audio_codec: null, fps: null, mtime: 1, size_bytes: 120,
  folder_ids: [], tags: [], model: null, seed: null, new: false, has_workflow: false,
});

it('真机拖放：扔到已经填上的参考缩略图上 = 换掉它（走 copyFiles，原文件不动）', async () => {
  const drop = tauriDrop();
  // afterEach 不清 imagesApi 的调用记录，不清零会拿到上一条用例留下的那次调用
  (imagesApi.copyFiles as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({
    saved: [IMPORTED(88, 'dragged.png')], skipped: [],
  });
  routes(baseRoutes());
  const screen = await ready();
  const stack = screen.container.querySelector('.cm-ref-stack') as HTMLElement;
  const cell = screen.getByRole('group', { name: '图片1' });
  putRect(stack, 0, 400);
  putRect(cell, 0, 90);
  drop.emit('tauri://drag-over', { paths: [NATIVE_PNG], position: { x: 40, y: 50 } });
  await tick();
  // 真机的原生拖放不会给页面任何落点提示，这一圈描边是唯一的反馈
  expect(cell.className).toContain('is-drop-target');
  drop.emit('tauri://drag-drop', { paths: [NATIVE_PNG], position: { x: 40, y: 50 } });
  await vi.waitFor(() => expect(imagesApi.copyFiles).toHaveBeenCalledWith([NATIVE_PNG], null));
  await vi.waitFor(() => expect(screen.getByTitle(/^人物参考｜dragged\.png$/)).toBeTruthy());
  // 这一格得有画面，而且要带 sidecar 那个端口：真机上 /api/... 这种相对地址在
  // Tauri 的页面里出不了图（2026-11-26 苏醒报的坏就是这一格是张坏图）
  expect((cell.querySelector('.cm-tile-img') as HTMLImageElement).getAttribute('src'))
    .toBe('http://127.0.0.1:8765/api/images/88/file?max=1024&v=1');
  expect(cell.className).not.toContain('is-drop-target');
  // 落点是在 drop 那一刻用的（见 native-drop 的顺序）：改成「先清记录再回调」就点不出这一格，
  // 图片族那一格又是满的，结果会退化成报错而不是换掉它
  expect(screen.container.querySelector('.cm-error')).toBeNull();
  delete (window as any).__TAURI__;
});

it('真机拖放：扔的族和那一格要的不是一族，说清是哪一格，根本不入库', async () => {
  const drop = tauriDrop();
  (imagesApi.copyFiles as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({ saved: [], skipped: [] });
  routes(baseRoutes());
  const screen = await ready();
  putRect(screen.container.querySelector('.cm-ref-stack') as HTMLElement, 0, 400);
  putRect(screen.getByRole('group', { name: '图片1' }), 0, 90);
  drop.emit('tauri://drag-drop', { paths: ['D:/素材/song.mp3'], position: { x: 40, y: 50 } });
  expect(await screen.findByRole('status')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('图片1要的是图片');
  expect(imagesApi.copyFiles).not.toHaveBeenCalled();
  delete (window as any).__TAURI__;
});

it('真机拖放：扔在参考区但没指着具体格子，按文件自己的族找第一个空位', async () => {
  const drop = tauriDrop();
  (imagesApi.copyFiles as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({
    saved: [IMPORTED(89, 'loose.png')], skipped: [],
  });
  routes(baseRoutes());
  const screen = await ready();
  // 先腾出格子，才谈得上「自己找第一个空位」
  await fireEvent.click(screen.getByRole('button', { name: '移除图片1' }));
  putRect(screen.container.querySelector('.cm-ref-stack') as HTMLElement, 0, 400);
  putRect(screen.getByRole('group', { name: '图片1' }), 0, 90);
  // x=300 在整排里、在那一格外面
  drop.emit('tauri://drag-drop', { paths: ['D:/loose.png'], position: { x: 300, y: 50 } });
  await vi.waitFor(() => expect(imagesApi.copyFiles).toHaveBeenCalledWith(['D:/loose.png'], null));
  await vi.waitFor(() => expect(screen.getByTitle(/^人物参考｜loose\.png$/)).toBeTruthy());
  delete (window as any).__TAURI__;
});

/* ── 音频再次创作（Qwen3 音色克隆）────────────────────────────────────── */

/** 真机那条音色克隆的形状：两个提示词位（要说的话 + 参考音频的原话）+ 一台 LoadAudio + 语言下拉。 */
const TTS = {
  ...TPL, id: 12, name: '闪寻音频克隆', media_kind: 'audio', modes: ['single', 'multi'],
  prompt_count: 2, reference_count: 1, control_count: 1,
  slots: [
    { kind: 'prompt', node: '45', input: 'ref_text', label: '参考音频的文本', value: '参考音频里说的原话' },
    { kind: 'prompt', node: '45', input: 'text', label: '完整提示词', value: '你好，我是一条声音样本。' },
    { kind: 'audio', node: '44', input: 'audio', label: '加载音频' },
    { kind: 'select', node: '45', input: 'language', label: '语言', options: ['Auto', 'Chinese'], value: 'Auto' },
  ],
};

const audioRoutes = () => ({
  ...baseRoutes(),
  '/api/clone/sources/22': NO_SOURCES,
  '/api/images/22/reverse-prompts': { items: [] },
  '/api/images/22': { id: 22, filename: 'bgm.mp3', positive_prompt: '' },
});

it('音频卡点开默认吃出声音那条；这一族没有就退回库里现有的', async () => {
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [TPL, { ...TTS, is_active: false }] } });
  const screen = await ready({ image: AUDIO });
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('闪寻音频克隆');
  cleanup();
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [TPL] } });
  const again = await ready({ image: AUDIO });
  expect(again.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
});

it('音频卡的左边是波形加一条播放器：写词的时候能就地听这段音色', async () => {
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [TTS] } });
  const screen = await ready({ image: AUDIO });
  const wave = screen.container.querySelector('img.cm-hero-wave') as HTMLImageElement;
  expect(wave).toBeTruthy();
  expect(wave.getAttribute('src')).toContain('/api/audio/22/waveform');
  const player = screen.container.querySelector('audio.cm-hero-audio') as HTMLAudioElement;
  expect(player).toBeTruthy();
  expect(player.getAttribute('controls')).not.toBeNull();
  expect(player.getAttribute('src')).toContain('/api/audio/22/file');
});

it('音频工作流的参考那一摞只有一格「音频1」，被点的那段自己站在里面', async () => {
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [TTS] } });
  const screen = await ready({ image: AUDIO });
  expect(document.querySelectorAll('.cm-ref-stack')).toHaveLength(1);
  expect(document.querySelector('[aria-label="参考音频（参考音色克隆）"]')).toBeTruthy();
  expect(screen.getByTitle(/｜bgm\.mp3$/)).toBeTruthy();
  // 量词与称呼都跟着族走，不冒出「这张图」
  expect(screen.queryByText(/这张图/)).toBeNull();
});

it('清单里只剩一族，所以族徽从「分得清」降级成「报到」：这一屏的行全是这一族', async () => {
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [{ ...TPL, is_active: true }, { ...TTS, is_active: true }] } });
  const screen = await ready({ image: AUDIO });
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  const options = await screen.findAllByRole('menuitemradio');
  // 音频卡 → 这一屏只有出声音的那条。以前这里并列着图片和音频，靠族徽分家；
  // 现在族徽仍然留着（同一族里将来可能既有本机配方也有云端模型），但它不再是唯一的防线。
  expect(options.map((el) => el.querySelector('.cm-wf-kind')?.textContent)).toEqual(['音频']);
  expect(options[0].querySelector('.cm-wf-kind')?.classList.contains('cm-wf-kind-audio')).toBe(true);
  // 图片那条要切了类型才看得见
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /图片生成/ }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑'));
});

it('产出是音频时那一格挂播放角标，点它就地播而不是进图片对比', async () => {
  routes({
    ...audioRoutes(),
    '/api/clone/templates': { items: [TTS] },
    '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true },
  });
  const onOpen = vi.fn();
  const screen = await ready({ image: AUDIO, onOpenImage: onOpen });
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '换一段台词' } });
  const go = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
  await vi.waitFor(() => expect(go.disabled).toBe(false));
  await fireEvent.click(go);
  applyCloneProgress({
    active: true, job_id: 'j1', state: 'done', running: false, template_id: 12, media_kind: 'audio',
    outputs: [{ id: 88, kind: 'audio', filename: '闪寻音频克隆_00001.flac', thumbnail_url: '/api/audio/88/waveform', width: 840, height: 360 }],
  });
  await tick();
  // 音频那一行不报尺寸：库里那两列存的是波形画布尺寸（840×360），照搬过去报成「这段音频 840×360」是骗人的
  expect(document.querySelector('.cm-hero-dims')).toBeNull();
  const hero = screen.getByRole('button', { name: '在图库中打开刚生成的第 88 条' });
  expect(hero.querySelector('img')?.getAttribute('src')).toContain('/api/audio/88/waveform');
  // 产出是音频：那一格挂着播放角标，点下去交给父组件就地播，不是进图片对比
  expect(hero.querySelector('.cm-hero-out-play')).toBeTruthy();
  await fireEvent.click(hero);
  expect(onOpen).toHaveBeenCalledWith(88, 'audio');
});

it('音色克隆的台词与原话分两格：附框预填工作流里那句原话', async () => {
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [TTS] } });
  const screen = await ready({ image: AUDIO });
  const sub = await screen.findByLabelText('参考音频的文本');
  expect((sub as HTMLTextAreaElement).value).toBe('参考音频里说的原话');
  // 主框还是台词，不能被原话顶掉；出声音的工作流也不该问「要生成什么画面」
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('');
  expect(screen.getByLabelText('提示词').getAttribute('placeholder')).toContain('念');
  // 那句「填错了音色会跑偏」不再摆成一行灰字，挂在这个框的悬停提示上（2026-11-04 苏醒：小字提示删掉）
  expect((screen.getByLabelText('参考音频的文本') as HTMLTextAreaElement).getAttribute('title')).toContain('音色会明显跑偏');
});

it('改附框不碰台词，提交时两段各交各的', async () => {
  let sent: any = null;
  routes({
    ...audioRoutes(),
    '/api/clone/templates': { items: [TTS] },
    '/api/clone/generate': (init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j9', state: 'queued', running: true };
    },
  });
  const screen = await ready({ image: AUDIO });
  const sub = await screen.findByLabelText('参考音频的文本');
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '换一段台词' } });
  await fireEvent.input(sub, { target: { value: '原话其实说的是这句' } });
  const go = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
  await vi.waitFor(() => expect(go.disabled).toBe(false));
  await fireEvent.click(go);
  expect(sent.prompt).toBe('换一段台词');
  expect(sent.slot_prompts).toEqual({ '45.ref_text': '原话其实说的是这句' });
});

it('只有一格文字位的工作流不摆附框，请求体也不多出 slot_prompts', async () => {
  let sent: any = null;
  routes({
    ...baseRoutes(),
    '/api/clone/generate': (init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j8', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  expect(document.querySelectorAll('textarea.cm-textarea-sub')).toHaveLength(0);
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一句话' } });
  const go = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
  await vi.waitFor(() => expect(go.disabled).toBe(false));
  await fireEvent.click(go);
  expect(sent.slot_prompts).toBeUndefined();
});

it('附框没有镜像层，文字色不能继承主框的 transparent', () => {
  const source = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const rule = /^\s*\.cm-textarea-sub\s*\{[^}]*\}/m.exec(source)?.[0] ?? '';
  expect(rule).toContain('color: var(--text-1)');
  expect(rule).toContain('background: var(--ink-0)');
  expect(rule).not.toMatch(/color:\s*transparent/);
  // 附框搬进卡里之后，卡里那句「框一律透明」先按 .cm-textarea 抓到它，聚焦态权重还更高一档：
  // 不点名 .cm-textarea-sub（含 :focus），台词和原话就糊成同一片，一焦点框整个消失。
  const scoped = /\.cm-composer \.cm-textarea-sub[\s\S]{0,120}?\}/.exec(source)?.[0] ?? '';
  expect(scoped).toContain('.cm-composer .cm-textarea-sub:focus');
  expect(scoped).toContain('background: var(--ink-0)');
  // 附框不带镜像类，靠自身颜色可见
  expect(source).toContain('class="cm-textarea cm-textarea-sub"');
  expect(source).toContain('class="cm-textarea cm-textarea-mirror"');
});

it('音频带不走提示词：台词与原话从来源记录里回到各自的框', async () => {
  routes({
    ...audioRoutes(),
    '/api/clone/templates': { items: [TTS] },
    '/api/clone/sources/22': {
      references: [{ ...AUDIO, slot: '44.audio' }],
      template_id: 12, source_image_id: 22, dropped: 0, origin: 'db',
      prompt: '当初要念的那句',
      slot_prompts: { '45.ref_text': '当初样本里的原话' },
    },
  });
  const screen = await ready({ image: AUDIO });
  await vi.waitFor(() => expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('当初要念的那句'));
  expect((screen.getByLabelText('参考音频的文本') as HTMLTextAreaElement).value).toBe('当初样本里的原话');
  // 说清这句是从哪来的：不是「这张图自带的」，也不是「工作流里内置的」
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).getAttribute('title')).toBe('已带上当初生成时用的提示词');
});

it('来源那句还在路上，用户先打了字：迟到那句不许盖掉用户敲的', async () => {
  let release: (value: unknown) => void = () => {};
  const pending = new Promise((resolve) => { release = resolve; });
  routes({
    ...audioRoutes(),
    '/api/clone/templates': { items: [TTS] },
    '/api/clone/sources/22': () => pending,
  });
  const screen = await ready({ image: AUDIO });
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '我自己打的那句' } });
  release({
    references: [], template_id: 12, source_image_id: 22, dropped: 0, origin: 'db',
    prompt: '当初要念的那句', slot_prompts: { '45.ref_text': '当初样本里的原话' },
  });
  await tick();
  await vi.waitFor(() => expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('我自己打的那句'));
});

it('换成别的工作流：当初那句原话不跟着搬过去（搬了后端要 400）', async () => {
  let sent: any = null;
  routes({
    ...audioRoutes(),
    '/api/clone/templates': { items: [TTS, { ...TPL, id: 13, name: '图片编辑', media_kind: 'image', is_active: false }] },
    '/api/clone/sources/22': {
      references: [], template_id: 12, source_image_id: 22, dropped: 0, origin: 'db',
      prompt: '当初要念的那句', slot_prompts: { '45.ref_text': '当初样本里的原话' },
    },
    '/api/clone/generate': (init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j7', state: 'queued', running: true };
    },
  });
  const screen = await ready({ image: AUDIO });
  await vi.waitFor(() => expect((screen.getByLabelText('参考音频的文本') as HTMLTextAreaElement).value).toBe('当初样本里的原话'));
  // 跨族切换现在只有这一个入口：底部那颗「创作类型」
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /图片生成/ }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('图片编辑'));
  // 图片工作流只有一个文字位：附框整个消失，请求体里也不许留着 45.ref_text
  expect(document.querySelectorAll('textarea.cm-textarea-sub')).toHaveLength(0);
  const go = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
  await vi.waitFor(() => expect(go.disabled).toBe(false));
  await fireEvent.click(go);
  expect(sent.prompt).toBe('当初要念的那句');
  expect(sent.slot_prompts).toBeUndefined();
});

it('整块缩略图就是「换一份」的入口，不再要求点中悬停才亮的那颗小圆钮', async () => {
  // 真机反馈：整格缩略图只有一枚 30px 的圆钮接得住点击，点画面别处毫无反应，
  // 用户读到的结论是「参考音频换不了」。热区该是整块缩略图，圆钮只留个提示作用。
  routes(baseRoutes());
  const screen = await ready();
  const pick = screen.getByRole('button', { name: '替换图片1' });
  expect(pick.querySelector('.cm-tile-img')).toBeTruthy();
  // 圆钮降级成提示：它不再自己接点击，否则会把整块按钮的点击吃掉
  expect(pick.querySelector('.cm-tile-swap')?.tagName).toBe('SPAN');
  // 移除仍是单独一颗，点它不会顺手打开选择器
  expect(screen.getByRole('button', { name: '移除图片1' })).toBeTruthy();
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  expect(css).toMatch(/\.cm-tile-pick\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0[^}]*cursor:\s*pointer/);
  expect(css).toMatch(/\.cm-tile-swap\s*\{[^}]*pointer-events:\s*none/);
  await fireEvent.click(pick);
  expect(await screen.findByRole('dialog', { name: '选一张参考图' })).toBeTruthy();
});

it('语种这类选项在面板上念中文，交回后端的仍是工作流里的原值', async () => {
  const langTpl = {
    ...TPL,
    control_count: 1,
    slots: [
      { kind: 'prompt', node: '582', input: 'prompt', label: '完整提示词' },
      { kind: 'select', node: '45', input: 'language', label: '语言', options: ['Auto', 'Chinese', 'Portuguese'], value: 'Auto' },
    ],
  };
  let submitted: Record<string, unknown> | null = null;
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [langTpl] },
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  const pill = screen.getByRole('button', { name: /^(画面参数|音频参数)$/ });
  expect(pill.textContent).toContain('自动');
  await fireEvent.click(pill);
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  expect([...pop.querySelectorAll('.cm-ratio-label')].map((el) => el.textContent)).toEqual(['自动', '中文', '葡萄牙文']);
  // 可访问名与 title 保留工作流原值：界面说中文，不该把选项本来的名字弄丢
  const chinese = screen.getByRole('button', { name: 'Chinese' });
  expect(chinese.getAttribute('title')).toBe('Chinese');
  await fireEvent.click(chinese);
  expect(pill.textContent).toContain('中文');
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '换一句台词' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await tick();
  expect(submitted).toMatchObject({ controls: { '45.language': 'Chinese' } });
});


// ---------- 音频的三种出声方式：一排模式按钮 ----------

const AUDIO_CARD = {
  id: 7, item_type: 'media', kind: 'audio', filename: '参考音色.flac', path: 'D:/a.flac',
  original_url: '/api/images/7/file', thumbnail_url: '/api/audio/7/waveform',
} as any;

const audioTpl = (over: Record<string, unknown>) => ({
  created_at: '', updated_at: '', node_count: 3, prompt_count: 1, reference_count: 0, control_count: 1,
  default_prompt: '', is_active: false, media_kind: 'audio', ...over,
});
const A_CLONE = audioTpl({
  id: 11, name: '闪寻参考音色', is_active: true, prompt_count: 2, reference_count: 1,
  slots: [
    { kind: 'prompt', node: '45', input: 'ref_text', label: '参考音频的文本' },
    { kind: 'prompt', node: '45', input: 'text', label: '完整提示词' },
    { kind: 'audio', node: '44', input: 'audio', label: '加载音频' },
    { kind: 'select', node: '45', input: 'language', label: '语言', options: ['Auto', 'Chinese'], value: 'Auto' },
  ],
  reference_cells: [{ key: '44.audio', kind: 'audio', ordinal: 1, label: '音频1', slot_label: '加载音频', tag: '<Audio 1>' }],
});
const A_DESIGN = audioTpl({
  id: 12, name: '闪寻音色描述',
  slots: [
    { kind: 'prompt', node: '38', input: 'text', label: '完整提示词' },
    { kind: 'prompt', node: '38', input: 'instruct', label: '音色描述', value: '年轻女性，温柔' },
    { kind: 'select', node: '38', input: 'language', label: '语言', options: ['Auto', 'Chinese'], value: 'Auto' },
  ],
  reference_cells: [],
});
const A_CUSTOM = audioTpl({
  id: 13, name: '闪寻指定音色',
  slots: [
    { kind: 'prompt', node: '37', input: 'text', label: '完整提示词' },
    { kind: 'prompt', node: '37', input: 'instruct', label: '语气与风格', value: '' },
    { kind: 'select', node: '37', input: 'speaker', label: '音色', options: ['Vivian', 'Uncle_Fu'], value: 'Vivian' },
    { kind: 'select', node: '37', input: 'language', label: '语言', options: ['Auto', 'Chinese'], value: 'Auto' },
  ],
  reference_cells: [],
});
const modeRoutes = () => ({ ...baseRoutes(), '/api/clone/templates': { items: [TPL, A_CLONE, A_DESIGN, A_CUSTOM] } });

it('音频弹窗顶上那排模式按钮：三种出声方式各一颗，当前那颗亮着', async () => {
  routes(modeRoutes());
  const screen = await ready({ image: AUDIO_CARD });
  const group = await screen.findByRole('radiogroup', { name: '音频模式' });
  const buttons = [...group.querySelectorAll('button')];
  // 按钮上的字说的是「怎么出声」，不是「哪份 JSON」：品牌前缀在三颗按钮里是重复信息
  expect(buttons.map((b) => b.textContent)).toEqual(['参考音色', '音色描述', '指定音色']);
  expect(buttons.map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  // 参考音色要吃一段参考音频，所以参考区还在
  expect(screen.getByRole('group', { name: /^参考音频/ })).toBeTruthy();
});

it('点「音色描述」换到那条工作流：参考那一整块消失、附框换成音色描述、台词原样留着', async () => {
  routes(modeRoutes());
  const screen = await ready({ image: AUDIO_CARD });
  const group = await screen.findByRole('radiogroup', { name: '音频模式' });
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '这句台词三种方式都要用' } });
  await fireEvent.click(group.querySelectorAll('button')[1]);
  await tick();
  // 这份工作流一个参考位都没有：空参考区 + 一颗点了不会出东西的「+ 参考」比不摆更糟
  expect(screen.queryByRole('group', { name: /参考/ })).toBeNull();
  expect(screen.container.querySelector('.cm-composer')!.getAttribute('title')).toContain('这一种不用参考音频');
  const box = (await screen.findByLabelText('音色描述')) as HTMLTextAreaElement;
  expect(box.value).toBe('年轻女性，温柔');
  expect(box.getAttribute('placeholder')).toContain('必填');
  // 换出声方式不是重开弹窗：用户刚敲的台词不许被冲掉
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('这句台词三种方式都要用');
  // 换过去之后当前那颗跟着挪
  const buttons = [...(await screen.findByRole('radiogroup', { name: '音频模式' })).querySelectorAll('button')];
  expect(buttons.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
});

it('指定音色那条：参数面板里挑音色，选项读着不像代码名，交回后端的仍是原值', async () => {
  let submitted: Record<string, unknown> | null = null;
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [A_CUSTOM] },
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready({ image: AUDIO_CARD });
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  expect([...pop.querySelectorAll('.cm-pop-title')].map((el) => el.textContent)).toEqual(['音色', '语言']);
  const fu = screen.getByRole('button', { name: 'Uncle_Fu' });
  expect(fu.textContent).toContain('Uncle Fu');
  await fireEvent.click(fu);
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '换个音色念一句' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await tick();
  expect(submitted).toMatchObject({ controls: { '37.speaker': 'Uncle_Fu' } });
  // 两种附框都是空的，就不该往 slot_prompts 里塞空字符串
  expect(JSON.stringify(submitted ?? {})).not.toContain('slot_prompts');
});

it('图片工作流挂图片卡时不摆这排按钮，哪怕库里躺着三条音频工作流', async () => {
  routes(modeRoutes());
  const screen = await ready();
  expect(screen.queryByRole('radiogroup', { name: '音频模式' })).toBeNull();
  // 音频族只有一条时也不摆：一颗按钮的开关不是模式选择
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [A_CLONE] } });
  cleanup();
  const again = await ready({ image: AUDIO_CARD });
  expect(again.queryByRole('radiogroup', { name: '音频模式' })).toBeNull();
  expect(again.getByRole('group', { name: /^参考音频/ })).toBeTruthy();
});


// ---------- 「切换工作流」清单：音频那三条收成一条「闪寻音频生成」 ----------

it("清单里音频只占一行「闪寻音频生成」：三种出声方式由弹窗顶上那排按钮负责", async () => {
  routes(modeRoutes());
  const screen = await ready({ image: AUDIO_CARD });
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await screen.findByRole('menu', { name: '工作流' });
  const rows = [...document.querySelectorAll('.cm-wf-row > .cm-wf')];
  // 音频卡这一屏只有音频族：三条出声方式折成一行，不是三行流水账
  expect(rows.map((r) => r.querySelector('.cm-wf-name')?.textContent)).toEqual(['闪寻音频生成']);
  // 正在用参考音色 ⇒ 这一行就是「当前」
  expect(rows[0].querySelector('.cm-wf-tag')?.textContent).toBe('当前');
  expect(rows[0].getAttribute('aria-checked')).toBe('true');
  // 折叠行不给删除按钮（背后是三条工作流，删哪条不该由这颗 X 决定）
  expect(document.querySelectorAll('.cm-wf-row > .cm-wf-del')).toHaveLength(0);
  expect(rows[0].getAttribute('title')).toContain('三种出声方式在弹窗顶上切换');
  expect(rows[0].getAttribute('title')).toContain('参考音色 / 音色描述 / 指定音色');
  // 切回图片族才看得见本机那条和它的删除 X
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /图片生成/ }));
  await vi.waitFor(() => expect(
    screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑'),
  );
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await vi.waitFor(() => expect([...document.querySelectorAll('.cm-wf-row > .cm-wf-del')]).toHaveLength(1));
  expect(document.querySelector('.cm-wf-del')?.getAttribute('aria-label')).toBe('删除工作流 Qwen 多图编辑');
});

it("已经在出声音时再点「闪寻音频生成」：只收起弹层，不把人从当前那种模式踢回默认", async () => {
  routes(modeRoutes());
  const screen = await ready({ image: AUDIO_CARD });
  const group = await screen.findByRole('radiogroup', { name: '音频模式' });
  // 清单里 is_active 的是 A_CLONE，音频族顺序是 参考音色 / 指定音色 / 音色描述
  await fireEvent.click(group.querySelectorAll('button')[1]);
  await tick();
  expect(await screen.findByLabelText('音色描述')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  const rows = await screen.findAllByRole('menuitemradio');
  await fireEvent.click(rows[rows.length - 1]);
  await tick();
  // 还是那条「音色描述」：点族名不是「回到第一种」
  expect(screen.queryByRole('menu', { name: '工作流' })).toBeNull();
  expect(await screen.findByLabelText('音色描述')).toBeTruthy();
  const again = await screen.findByRole('radiogroup', { name: '音频模式' });
  expect([...again.querySelectorAll('button')].map((b) => b.getAttribute('aria-checked'))).toEqual([
    'false', 'true', 'false',
  ]);
});

it("从图片卡切到「音频生成」：换到音频族库里标的那条，不是随便挑一条", async () => {
  routes(modeRoutes());
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /音频生成/ }));
  await tick();
  // modeRoutes 里 is_active 的是 A_CLONE——音频族里唯一吃参考音频的那条
  expect(screen.getByRole('group', { name: /^参考音频/ })).toBeTruthy();
  const group = await screen.findByRole('radiogroup', { name: '音频模式' });
  expect([...group.querySelectorAll('button')].map((b) => b.getAttribute('aria-checked'))).toEqual([
    'true', 'false', 'false',
  ]);
});

it("只有一条音频工作流时不折叠：那时候顶上根本没有模式按钮，藏名字就是让人认错工作流", async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [TPL, A_CLONE] } });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /音频生成/ }));
  await vi.waitFor(() => expect(
    screen.getByRole('button', { name: '工作流' }).textContent).toContain('闪寻参考音色'),
  );
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  const rows = await screen.findAllByRole('menuitemradio');
  // 这一族只有一条 → 按名字摆出来，不折成「闪寻音频生成」那种族名
  expect(rows.map((r) => r.querySelector('.cm-wf-name')?.textContent)).toEqual(['闪寻参考音色']);
});

/* 跨族/同族换卡时工作流该跟谁。弹窗常驻在 Feed 里，关掉不销毁组件，templateId 会一路带下去。 */
const AUDIO_CARD2 = { ...AUDIO_CARD, id: 9, filename: '另一段.flac' };

it("音频卡用完再点图片卡：工作流要回到图片族，不能把出声音那条带过去", async () => {
  routes(modeRoutes());
  const screen = await ready({ image: AUDIO_CARD });
  expect(screen.getByRole('group', { name: /^参考音频/ })).toBeTruthy();

  screen.rerender({ image: SOURCE });
  // 模板重挑要等一次接口回来，中间那一瞬音频模式按钮已经没了、工作流那颗还没回来
  await vi.waitFor(() => expect(
    screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑'),
  );
  expect(screen.queryByRole('radiogroup', { name: '音频模式' })).toBeNull();
  expect(screen.getByRole('group', { name: /^参考图/ })).toBeTruthy();
});

it("同族换卡：还留着用户挑的那种出声方式，不每次开弹窗都跳回库里标的那条", async () => {
  routes({
    ...modeRoutes(),
    '/api/clone/sources/9': NO_SOURCES,
    '/api/images/9/reverse-prompts': { items: [] },
    '/api/images/9': { id: 9, filename: '另一段.flac', positive_prompt: '' },
  });
  const screen = await ready({ image: AUDIO_CARD });
  const group = await screen.findByRole('radiogroup', { name: '音频模式' });
  await fireEvent.click(group.querySelectorAll('button')[1]);
  await vi.waitFor(() => expect(screen.queryByLabelText('音色描述')).toBeTruthy());

  screen.rerender({ image: AUDIO_CARD2 });
  await vi.waitFor(() => expect(screen.getAllByRole('radiogroup', { name: '音频模式' }).length).toBe(1));
  expect(screen.queryByLabelText('音色描述')).toBeTruthy();
  const again = screen.getByRole('radiogroup', { name: '音频模式' });
  expect([...again.querySelectorAll('button')].map((b) => b.getAttribute('aria-checked'))).toEqual([
    'false', 'true', 'false',
  ]);
});

it("三种出声方式底下那颗都写「闪寻音频生成」：与切换清单那一行同一个叫法，全名进悬浮提示", async () => {
  routes(modeRoutes());
  const screen = await ready({ image: AUDIO_CARD });
  const pill = () => screen.getByRole('button', { name: '工作流' });
  expect(pill().textContent?.trim()).toBe('闪寻音频生成');
  // 底部那颗报的是这一族的叫法，具体哪一条写在顶栏那行大字里（2026-11-10 放回来的那两行）
  expect(document.querySelector('.cm-title')?.textContent).toBe('闪寻参考音色');
  // 悬浮提示里也报到，设置页里也各占一行
  expect(pill().getAttribute('title')).toContain('闪寻参考音色');

  const group = await screen.findByRole('radiogroup', { name: '音频模式' });
  await fireEvent.click(group.querySelectorAll('button')[1]);
  await vi.waitFor(() => expect(pill().getAttribute('title')).toContain('音色描述'));
  expect(pill().textContent?.trim()).toBe('闪寻音频生成');
  expect(document.querySelector('.cm-title')?.textContent).toBe('闪寻音色描述');
});

it("图片工作流不该被折名：底部那颗仍是这份工作流自己的名字，悬浮提示不多余一句", async () => {
  routes(modeRoutes());
  const screen = await ready();
  const pill = screen.getByRole('button', { name: '工作流' });
  expect(pill.textContent?.trim()).toBe('Qwen 多图编辑');
  expect(pill.getAttribute('title')).toBe('Qwen 多图编辑');
});

const A_CUSTOM9 = audioTpl({
  id: 14, name: '闪寻指定音色',
  slots: [
    { kind: 'prompt', node: '37', input: 'text', label: '完整提示词' },
    { kind: 'select', node: '37', input: 'speaker', label: '音色',
      options: ['Vivian', 'Serena', 'Uncle_Fu', 'Dylan', 'Eric', 'Ryan', 'Aiden', 'Ono_Anna', 'Sohee'], value: 'Vivian' },
    { kind: 'select', node: '37', input: 'language', label: '语言', options: ['Auto', 'Chinese'], value: 'Auto' },
  ],
  reference_cells: [],
});

it('指定音色那一格是九张脸：认得出的选项摆头像，语言格照旧是小圆点', async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [A_CUSTOM9] } });
  const screen = await ready({ image: AUDIO_CARD });
  // 选中谁，底部那颗胶囊就带上谁的脸——不用点开面板也知道现在用的是哪个音色
  const pillFace = screen.container.querySelector('.cm-pill-face') as HTMLImageElement | null;
  expect(pillFace?.getAttribute('src')).toBe('/voices/vivian.webp');
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  const grids = [...pop.querySelectorAll('.cm-ratio-grid')];
  const faces = [...grids[0].querySelectorAll('img.cm-ratio-face')];
  expect(faces.map((img) => img.getAttribute('src'))).toEqual([
    '/voices/vivian.webp', '/voices/serena.webp', '/voices/uncle-fu.webp',
    '/voices/dylan.webp', '/voices/eric.webp', '/voices/ryan.webp',
    '/voices/aiden.webp', '/voices/ono-anna.webp', '/voices/sohee.webp',
  ]);
  // 脸是装饰，名字才是可读的那一份：alt 必须空，字必须还在
  expect(faces.every((img) => img.getAttribute('alt') === '')).toBe(true);
  expect([...grids[0].querySelectorAll('.cm-ratio-label')].map((el) => el.textContent)).toEqual([
    'Vivian', 'Serena', 'Uncle Fu', 'Dylan', 'Eric', 'Ryan', 'Aiden', 'Ono Anna', 'Sohee',
  ]);
  // 语种那一格没有脸，仍然走那颗小圆点
  expect(grids[1].querySelectorAll('img.cm-ratio-face').length).toBe(0);
  expect(grids[1].querySelectorAll('.cm-ratio-flat').length).toBe(2);
  // 点到第三个人：胶囊上的脸跟着换
  await fireEvent.click(screen.getByRole('button', { name: 'Uncle_Fu' }));
  await tick();
  expect((screen.container.querySelector('.cm-pill-face') as HTMLImageElement).getAttribute('src')).toBe('/voices/uncle-fu.webp');
});

it('模型自带的其它音色（用户自己练的）不许乱配脸，仍走小圆点', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/templates': {
      items: [audioTpl({
        id: 15, name: '闪寻指定音色',
        slots: [{ kind: 'select', node: '37', input: 'speaker', label: '音色', options: ['my_voice'], value: 'my_voice' }],
        reference_cells: [],
      })],
    },
  });
  const screen = await ready({ image: AUDIO_CARD });
  expect(screen.container.querySelector('.cm-pill-face')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  expect(pop.querySelectorAll('img.cm-ratio-face').length).toBe(0);
  expect(pop.querySelectorAll('.cm-ratio-flat').length).toBe(1);
});

// ---------- 点人物就试听那一段音色 ----------

/**
 * 盯住某一条 <audio>。不顶 HTMLMediaElement.prototype：弹窗里有两条（左边卡片自己那条 +
 * 试听这条），数原型会把「让路的那次暂停」算到试听头上，测出来的是个说不清的数。
 */
function watch(el: HTMLAudioElement) {
  return {
    play: vi.spyOn(el, 'play').mockImplementation(() => Promise.resolve()),
    pause: vi.spyOn(el, 'pause').mockImplementation(() => {}),
  };
}

/** 打开底部那颗胶囊上面的参数面板。 */
async function openPop(screen: Awaited<ReturnType<typeof ready>>) {
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  return screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
}

const sampleOf = (screen: Awaited<ReturnType<typeof ready>>) =>
  screen.container.querySelector('audio.cm-voice-sample') as HTMLAudioElement;
const heroOf = (screen: Awaited<ReturnType<typeof ready>>) =>
  screen.container.querySelector('audio.cm-hero-audio') as HTMLAudioElement;
const voiceCell = (screen: Awaited<ReturnType<typeof ready>>, name: string) =>
  screen.getByRole('button', { name }) as HTMLElement;
const nineVoices = () =>
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [A_CUSTOM9] } });

it('点一个音色：选中他、马上播他那一段，头像右上角挂上三条跳动的窄条', async () => {
  nineVoices();
  const screen = await ready({ image: AUDIO_CARD });
  const pop = await openPop(screen);
  const grids = [...pop.querySelectorAll('.cm-ratio-grid')];
  // 九个音色格全都算「音色格」，语种那一格不算（它照旧用灰底当选中）
  expect([...grids[0].querySelectorAll('.cm-ratio.is-voice')]).toHaveLength(9);
  expect(grids[1].querySelectorAll('.cm-ratio.is-voice')).toHaveLength(0);

  const cell = voiceCell(screen, 'Eric');
  expect(cell.querySelector('.cm-voice-eq')).toBeNull(); // 没在放的时候不许先亮窄条
  expect(sampleOf(screen).getAttribute('src')).toBeNull();

  const sample = watch(sampleOf(screen));
  const hero = watch(heroOf(screen));
  await fireEvent.click(cell);
  await tick();
  expect(sampleOf(screen).src).toContain('/voices/eric.flac');
  expect(sample.play).toHaveBeenCalledTimes(1);
  expect(sample.pause).not.toHaveBeenCalled();
  // 左边那张音频卡正在放的话得让路：同一时刻只准一个声音在响
  expect(hero.pause).toHaveBeenCalledTimes(1);
  expect(cell.classList.contains('is-hearing')).toBe(true);
  expect(cell.classList.contains('is-on')).toBe(true); // 选中照旧跟着点走，只是不铺底色
  expect(cell.querySelectorAll('.cm-voice-eq i')).toHaveLength(3);
  // 悬浮提示说清这一笔点下去会发生什么；语种那格没有样本，标题还是选项原值
  expect(cell.getAttribute('title')).toBe('试听并选用：Eric');
  expect(voiceCell(screen, 'Chinese').getAttribute('title')).toBe('Chinese');
});

it('同一个人再点一下就是停下：窄条收掉，暂停落到试听那条上', async () => {
  nineVoices();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  const cell = voiceCell(screen, 'Eric');
  const sample = watch(sampleOf(screen));
  await fireEvent.click(cell);
  await tick();
  await fireEvent.click(cell);
  await tick();
  expect(sample.play).toHaveBeenCalledTimes(1);
  expect(sample.pause).toHaveBeenCalledTimes(1);
  expect(cell.classList.contains('is-hearing')).toBe(false);
  expect(cell.querySelector('.cm-voice-eq')).toBeNull();
  // 停下不等于取消选中：他还是这次要用的音色
  expect(cell.classList.contains('is-on')).toBe(true);
});

it('换人听就换源：窄条只挂在正在放的那一位头上', async () => {
  nineVoices();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  const sample = watch(sampleOf(screen));
  const eric = voiceCell(screen, 'Eric');
  const ryan = voiceCell(screen, 'Ryan');
  await fireEvent.click(eric);
  await tick();
  await fireEvent.click(ryan);
  await tick();
  expect(sampleOf(screen).src).toContain('/voices/ryan.flac');
  expect(sample.play).toHaveBeenCalledTimes(2);
  expect(eric.classList.contains('is-hearing')).toBe(false);
  expect(eric.querySelector('.cm-voice-eq')).toBeNull();
  expect(ryan.classList.contains('is-hearing')).toBe(true);
});

it('收起参数面板必须停音：重开面板不许还有人挂着在放', async () => {
  nineVoices();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  const sample = watch(sampleOf(screen));
  await fireEvent.click(voiceCell(screen, 'Eric'));
  await tick();
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  await tick();
  expect(sample.pause).toHaveBeenCalledTimes(1);
  const pop = await openPop(screen);
  expect(pop.querySelector('.cm-ratio.is-hearing')).toBeNull();
  expect(screen.container.querySelectorAll('.cm-voice-eq')).toHaveLength(0);
});

it('卡片自己那段开始放的时候试听先让路：一屏只准一个声音', async () => {
  nineVoices();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  const cell = voiceCell(screen, 'Eric');
  const sample = watch(sampleOf(screen));
  await fireEvent.click(cell);
  await tick();
  await fireEvent.play(heroOf(screen));
  await tick();
  expect(sample.pause).toHaveBeenCalledTimes(1);
  expect(cell.classList.contains('is-hearing')).toBe(false);
});

it('试听途中去改语种：声音不许被掐掉——听的是人，不是语种', async () => {
  nineVoices();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  const cell = voiceCell(screen, 'Eric');
  const sample = watch(sampleOf(screen));
  await fireEvent.click(cell);
  await tick();
  await fireEvent.click(voiceCell(screen, 'Chinese'));
  await tick();
  expect(sample.pause).not.toHaveBeenCalled();
  expect(sample.play).toHaveBeenCalledTimes(1);
  expect(cell.classList.contains('is-hearing')).toBe(true);
  expect(voiceCell(screen, 'Chinese').classList.contains('is-on')).toBe(true);
});

it('模型里的其它音色没有样本：只选中，不出声，也不许挂窄条', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/templates': {
      items: [audioTpl({
        id: 16, name: '闪寻指定音色',
        slots: [{
          kind: 'select', node: '37', input: 'speaker', label: '音色',
          options: ['Vivian', 'my_voice'], value: 'Vivian',
        }],
        reference_cells: [],
      })],
    },
  });
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  const sample = watch(sampleOf(screen));
  await fireEvent.click(voiceCell(screen, 'Vivian'));
  await tick();
  expect(sample.play).toHaveBeenCalledTimes(1);
  await fireEvent.click(voiceCell(screen, 'my_voice'));
  await tick();
  // 换到没有样本的那一格：先把上一段停下，再保持安静，src 也不许乱指
  expect(sample.pause).toHaveBeenCalledTimes(1);
  expect(sample.play).toHaveBeenCalledTimes(1);
  expect(sampleOf(screen).src).toContain('/voices/vivian.flac');
  expect(voiceCell(screen, 'my_voice').classList.contains('is-hearing')).toBe(false);
});

it('音色格不许拿底色当指示：悬停、选中、试听三态都 transparent，名字才是品牌色', () => {
  const raw = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const css = raw.slice(raw.indexOf('<style>')); // 判样式要看 style 块，整份源码里有同名类名
  expect(css).toMatch(/\.cm-ratio\.is-voice,\s*\.cm-ratio\.is-voice:hover,\s*\.cm-ratio\.is-voice\.is-on\s*\{\s*background:\s*transparent;\s*\}/);
  expect(css).toMatch(/\.cm-ratio\.is-voice\.is-on \.cm-ratio-label,\s*\.cm-ratio\.is-hearing \.cm-ratio-label\s*\{\s*color:\s*var\(--accent-text\);/);
  expect(css).toMatch(/\.cm-ratio-face-wrap \{ position: relative/);
  // 右上角那三条是裸条：贴在头像右上角，但没有圆圈底（用户给的参考图就是三根裸条）
  const eq = /\.cm-voice-eq \{[^}]*\}/.exec(css)?.[0] ?? "";
  expect(eq).toContain("position: absolute");
  expect(eq).not.toMatch(/border-radius:\s*50%|width:\s*\d+px|background:\s*#1|box-shadow/);
  const bar = /\.cm-voice-eq i \{[^}]*\}/.exec(css)?.[0] ?? "";
  expect(bar).toMatch(/background:\s*var\(--accent\)/);
  expect(bar).toMatch(/border-radius:\s*var\(--r-pill\)/);
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.cm-voice-eq i \{ animation: none;/);
});

// ---------- 选了人，语种跟着换成他的母语 ----------

/** 语种那一格有没有被选中：aria-pressed 是唯一口径，显示出来的是中文。 */
const pressed = (screen: Awaited<ReturnType<typeof ready>>, name: string) =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed');

/** 语言选项齐全的九人工作流：官方表里的母语全都点得到。 */
const A_NINE_LANG = audioTpl({
  id: 17, name: '闪寻指定音色',
  slots: [
    { kind: 'prompt', node: '37', input: 'text', label: '完整提示词' },
    {
      kind: 'select', node: '37', input: 'speaker', label: '音色',
      options: ['Vivian', 'Serena', 'Uncle_Fu', 'Dylan', 'Eric', 'Ryan', 'Aiden', 'Ono_Anna', 'Sohee', 'my_voice'],
      value: 'Vivian',
    },
    {
      kind: 'select', node: '37', input: 'language', label: '语言',
      options: ['Auto', 'Chinese', 'English', 'Japanese', 'Korean'], value: 'Auto',
    },
  ],
  reference_cells: [],
});
const nineLang = () => routes({ ...baseRoutes(), '/api/clone/templates': { items: [A_NINE_LANG] } });

it('点 Ryan 就把语种换成英文：官方表里他 native 就是 English', async () => {
  nineLang();
  const screen = await ready({ image: AUDIO_CARD });
  const pill = screen.getByRole('button', { name: /^(画面参数|音频参数)$/ });
  await openPop(screen);
  watch(sampleOf(screen));
  // 载入时已经落在默认那位（Vivian）的母语上，不再是工作流自带那份「自动」
  expect(pressed(screen, 'Chinese')).toBe('true');
  expect(pressed(screen, 'Auto')).toBe('false');
  await fireEvent.click(voiceCell(screen, 'Ryan'));
  await tick();
  expect(pressed(screen, 'Auto')).toBe('false');
  expect(pressed(screen, 'English')).toBe('true');
  // 胶囊上那行字跟着变，不点开面板也知道这次要说什么语种
  expect(pill.textContent).toContain('Ryan / 英文');
});

it('母语跟着人走：Sohee 韩文、Ono_Anna 日文、Uncle Fu 中文', async () => {
  nineLang();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  watch(sampleOf(screen));
  for (const [who, lang] of [['Sohee', 'Korean'], ['Ono_Anna', 'Japanese'], ['Uncle_Fu', 'Chinese']] as const) {
    await fireEvent.click(voiceCell(screen, who));
    await tick();
    expect(pressed(screen, lang), who).toBe('true');
  }
});

it('语种那一格没有英文就不动：宁可留在中文，也不发明一个工作流不认的值', async () => {
  nineVoices(); // 这份工作流的语言只有 Auto / Chinese
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  watch(sampleOf(screen));
  expect(pressed(screen, 'Chinese')).toBe('true'); // 开局是 Vivian 的母语
  await fireEvent.click(voiceCell(screen, 'Ryan'));
  await tick();
  expect(pressed(screen, 'Chinese')).toBe('true'); // 换人到 Ryan：这一格没英文，原样不动
  expect(pressed(screen, 'Auto')).toBe('false'); // 也没被悄悄退回「自动」
  // 这一格里根本没有「英文」这一项，不是没找到语种格（语种格找没找到上一条已钉死）
  expect(screen.queryByRole('button', { name: 'English' })).toBeNull();
});

it('手动改过语种之后，再点同一个人不许刷回去：那是用户自己挑的', async () => {
  nineLang();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  watch(sampleOf(screen));
  const ryan = voiceCell(screen, 'Ryan');
  await fireEvent.click(ryan);
  await tick();
  expect(pressed(screen, 'English')).toBe('true');
  await fireEvent.click(voiceCell(screen, 'Auto'));
  await tick();
  await fireEvent.click(ryan); // 同一个人再点一下是停/放试听，不是重选
  await tick();
  expect(pressed(screen, 'Auto')).toBe('true');
  expect(pressed(screen, 'English')).toBe('false');
});

it('模型里的其它音色（自己练的）没有母语可对：语种保持不动', async () => {
  nineLang();
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  watch(sampleOf(screen));
  await fireEvent.click(voiceCell(screen, 'Ryan'));
  await tick();
  expect(pressed(screen, 'English')).toBe('true');
  await fireEvent.click(voiceCell(screen, 'my_voice'));
  await tick();
  expect(pressed(screen, 'English')).toBe('true'); // 不猜、也不回滚成自动
  expect(pressed(screen, 'Auto')).toBe('false');
});

// ---------- 载入工作流那一刻就把语种对上母语 ----------

/** 随包那条「指定音色」的形状，只把默认音色换成 Ryan：打开就该是他的母语。 */
const loadRyanWith = (languageOptions: string[], speaker = 'Ryan') =>
  routes({
    ...baseRoutes(),
    '/api/clone/templates': {
      items: [audioTpl({
        id: 18, name: '闪寻指定音色·默认Ryan',
        slots: [
          { kind: 'prompt', node: '37', input: 'text', label: '完整提示词' },
          { kind: 'select', node: '37', input: 'speaker', label: '音色', options: ['Vivian', 'Ryan', 'Sohee', 'my_voice'], value: speaker },
          { kind: 'select', node: '37', input: 'language', label: '语言', options: languageOptions, value: 'Auto' },
        ],
        reference_cells: [],
      })],
    },
  });

it('载入默认就是 Ryan 的工作流：语种已经是英文，不用先点一下人', async () => {
  loadRyanWith(['Auto', 'Chinese', 'English', 'Korean']);
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  expect(pressed(screen, 'English')).toBe('true');
  expect(pressed(screen, 'Auto')).toBe('false');
  // 胶囊那行字跟着母语走，不点开面板也知道这次说什么语种
  expect(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }).textContent).toContain('Ryan / 英文');
});

it('载入时语种格里没有英文就不动：还是工作流自带那份自动', async () => {
  loadRyanWith(['Auto', 'Chinese']);
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  expect(pressed(screen, 'Auto')).toBe('true');
});

it('载入的工作流默认是自己练的音色：语种保持自动，不猜', async () => {
  loadRyanWith(['Auto', 'Chinese', 'English'], 'my_voice');
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  expect(pressed(screen, 'Auto')).toBe('true');
});

it('载入已经对齐了母语，之后手动改回自动，再点同一个人不许刷回去', async () => {
  loadRyanWith(['Auto', 'Chinese', 'English', 'Korean']);
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  expect(pressed(screen, 'English')).toBe('true');
  await fireEvent.click(voiceCell(screen, 'Auto'));
  await tick();
  const sample = watch(sampleOf(screen));
  await fireEvent.click(voiceCell(screen, 'Ryan')); // 同一个人再点一下是停/放试听，不是重选
  await tick();
  expect(pressed(screen, 'Auto')).toBe('true');
  expect(sample.play).toHaveBeenCalledTimes(1);
});

it('换到另一条工作流：语种按那条自己的默认音色重算，不留上一条的英文', async () => {
  // 两条都是音频工作流，会折成「闪寻音频生成」一族，切换走弹窗顶上那排出声方式按钮。
  const plan = (id: number, name: string, value: string) => audioTpl({
    id, name,
    slots: [
      { kind: 'select', node: '37', input: 'speaker', label: '音色', options: ['Vivian', 'Ryan'], value },
      { kind: 'select', node: '37', input: 'language', label: '语言', options: ['Auto', 'Chinese', 'English'], value: 'Auto' },
    ],
    reference_cells: [],
  });
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [plan(18, '甲号试听', 'Ryan'), plan(19, '乙号试听', 'Vivian')] } });
  const screen = await ready({ image: AUDIO_CARD });
  await openPop(screen);
  expect(pressed(screen, 'English')).toBe('true');
  const group = await screen.findByRole('radiogroup', { name: '音频模式' });
  await fireEvent.click(group.querySelectorAll('button')[1]); // 换成乙号试听（默认 Vivian）
  await tick();
  const after = await screen.findByRole('radiogroup', { name: '音频模式' });
  expect([...after.querySelectorAll('button')].map((b) => b.getAttribute('aria-checked'))).toEqual(["false", "true"]);
  await openPop(screen);
  expect(pressed(screen, 'Chinese')).toBe('true');
  expect(pressed(screen, 'English')).toBe('false');
});

/* ── 云端那三条 API ───────────────────────────────────────────────────
   这一族是要扣 RH币的，所以规矩和本机工作流不一样：没人认领时不许当默认、不许悄悄折起来、
   没实测过的必须写明、价格取不到就宁可不写。用例钉的是这些规矩，不是样式。 */

const CLOUD_IMG = {
  id: 91, name: '图片API', is_active: false, media_kind: 'image',
  engine: 'cloud', is_cloud: true, provider: 'runninghub', model: 'image',
  created_at: '', updated_at: '', node_count: 0, prompt_count: 1, reference_count: 1, control_count: 0,
  default_prompt: '',
  slots: [{ kind: 'prompt', node: 'model', input: 'prompt', label: '完整提示词' }],
  reference_cells: [
    { key: 'model.imageUrls#1', kind: 'image', ordinal: 1, label: '图1', name: '', slot_label: '参考图', tag: '图1' },
  ],
  cloud: { model_label: 'Seedream v5', provider_label: 'RunningHub', verified: false, notes: [], ref_limits: { image: 4 } },
};

const cloudOn = (over: Record<string, unknown> = {}) => ({
  cloud_max_single_coins: 0, cloud_max_daily_coins: 0,
  availability: { available: true, reason: '' },
  accounts: [], presets: [], pending: [], seeded: true,
  spend: { today_coins: 0, month: '2026-11', counts: {}, month_coins: 0, recent: [] },
  ...over,
});

it('云端那条要扣钱：没有「当前」时开弹窗仍走本机那条，不替用户把钱花了', async () => {
  // 库里云端那条排在前面也白搭——默认走它等于「用户什么也没点就产生了费用」
  routes({ ...baseRoutes(), '/api/clone/cloud/status': cloudOn(), '/api/clone/templates': { items: [CLOUD_IMG, TPL] } });
  const screen = await ready();
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
});

it('底部那一排的顺序就是决策顺序：先定出什么，再定用谁，最后定它怎么出', async () => {
  // 参数是这份工作流自己的参数——先设完参数再换工作流，参数就得重来；
  // 工作流是这一族里的某一份——所以族必须在它左边（2026-11-04 苏醒）。
  routes(baseRoutes());
  const screen = await ready();
  const pills = [...screen.container.querySelectorAll('.cm-foot-left .cm-pill')] as HTMLElement[];
  expect(pills.map((x) => x.getAttribute('aria-label'))).toEqual(['创作类型', '工作流', '画面参数']);
  // 生成和取消仍钉在这一排最右，不参与压缩（上面那条「定宽优先」压的是几何，这里压的是左右次序）
  const actions = screen.container.querySelector('.cm-actions') as HTMLElement;
  expect(pills[1].compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('用户在设置页把云端那条设成「当前」之后，弹窗就开在它上面', async () => {
  // 「不拿云端当默认」不等于「不许用户选云端」：is_active 是他自己点的，照它开。
  const cloudActive = { ...CLOUD_IMG, is_active: true };
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [cloudActive, TPL] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  const screen = await ready();
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Seedream v5');
});

it('挂在云端 API 时顶上不再报「连不上 ComfyUI」；换回本机工作流那句必须回来', async () => {
  // 2026-11-25 苏醒圈着顶上那条横幅提的：选的是 MiniMax 图片API，出图根本不经过本机 ComfyUI，
  // 顶上却照样拍一句「连不上 ComfyUI」加一颗「重新探测」，等于让人先去开一台用不上的机器。
  // 本机那侧的横幅由上面「重新探测」那条看着，所以这里两头都要钉：云端不报 ≠ 从此不报。
  const cloudActive = { ...CLOUD_IMG, is_active: true };
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [cloudActive, TPL] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  // 开弹窗自己会补测一次，所以得让「本机真没在跑」一直是真的，横幅不是闪一下就没了
  let alive = false;
  const status = comfyuiApi.status as ReturnType<typeof vi.fn>;
  status.mockImplementation(async () => ({ running: alive, enabled: true, url: 'http://127.0.0.1:8188' }));
  comfyuiStatus.set({ running: false, enabled: true, url: 'http://127.0.0.1:8188', checked_at: 0 });
  const screen = await ready();
  // 前置条件先钉住：真的挂在云端那一条上，且 ComfyUI 真的报的是没在跑
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Seedream v5');
  expect(get(comfyuiStatus).running).toBe(false);
  expect(screen.queryByText(/连不上 ComfyUI/)).toBeNull();
  expect(screen.queryByRole('button', { name: '重新探测' })).toBeNull();
  // 换回本机那条，横幅必须回来
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: '本地工作流' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /Qwen 多图/ }));
  await vi.waitFor(() => expect(screen.getByText(/连不上 ComfyUI/)).toBeTruthy());
  // 还原默认预演，别把这个 mock 漏给后面的用例
  status.mockImplementation(async () => ({ running: true, enabled: true, url: 'http://127.0.0.1:8188' }));
});

it('API 那一屏两列级联：左列一家服务商一行，右列摆它报的模型；差 Key 时灰掉并说出差哪一步', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/cloud/status': cloudOn({ availability: { available: false, reason: '还没填 RunningHub 的 API Key' } }),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG] },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await tick();
  // 两屏各摆各的（苏醒要的）：本机这一屏不该出现要扣 RH币的那一条
  expect(screen.getByRole('button', { name: '本地工作流' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByRole('menuitemradio', { name: /Seedream v5/ })).toBeNull();
  // 两屏各画各的，不许同时挂在 DOM 里（{:else if} 挂错块时实测过会两块一起出来）
  expect(screen.container.querySelector('.cm-api')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: /^云端API服务/ }));
  // 左列一行一家，只报「是哪一家」（2026-11-11 苏醒：「左边显示服务商即可，小字删除」）：
  // 能干什么 / 怎么扣费那两行挪进悬浮提示，画面不再摆；指针停在那一家仍报 aria-current
  const vendor = screen.container.querySelector('.cm-api-vendor') as HTMLElement;
  expect(vendor.textContent).toContain('RunningHub');
  expect(vendor.textContent).not.toContain('出图');
  expect(vendor.textContent).not.toContain('RH币');
  expect(vendor.getAttribute('title')).toContain('出图 · 按 RH币扣费');
  expect(vendor.getAttribute('aria-current')).toBe('true');
  // 右列：那一行叫模型名，不叫「图片API」。差 Key 是整条云端路的事，所以灰掉的是行、说的是「需配置」。
  // 换到 API 屏之后，本机那一屏那一列必须整块撤掉，不是藏起来
  expect(screen.container.querySelector('.cm-pop-list')).toBeNull();
  const row = (await screen.findByRole('menuitemradio', { name: /Seedream v5/ })) as HTMLButtonElement;
  expect(row.textContent).toContain('待实测');
  expect(row.textContent).toContain('需配置');
  expect(row.disabled).toBe(true);
  expect(row.getAttribute('title')).toContain('还没填 RunningHub 的 API Key');
  // 左下角那一格「现在挂的是哪一条」被苏醒圈掉了：右列那一条自己挂着「当前」，
  // 底部那颗胶囊也一直在报同一个名字，140px 的窄列里再挤一份只会截成「即梦 …」。
  expect(screen.container.querySelector('.cm-api-cur')).toBeNull();
  // 本机那一行也不跟着跑到 API 屏上
  expect(screen.queryByRole('menuitemradio', { name: /Qwen 多图编辑/ })).toBeNull();
});

it('两屏切着换工作流：API 屏点云端那条就换过去，回本机屏点回原来那条', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /Seedream v5/ }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Seedream v5'));
  // 现在挂在云端：再开弹层该直接开在 API 屏，不用人再点一次
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await tick();
  expect(screen.getByRole('button', { name: /^云端API服务/ }).getAttribute('aria-pressed')).toBe('true');
  await fireEvent.click(screen.getByRole('button', { name: '本地工作流' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /Qwen 多图编辑/ }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑'));
});

/** 另一家出片模型：verified=true，用来钉「已实测」这一态。 */
const CLOUD_VIDEO = {
  id: 92, name: '视频API', is_active: false, media_kind: 'video',
  engine: 'cloud', is_cloud: true, provider: 'runninghub', model: 'video',
  created_at: '', updated_at: '', node_count: 0, prompt_count: 1, reference_count: 1, control_count: 0,
  default_prompt: '',
  slots: [{ kind: 'prompt', node: 'model', input: 'prompt', label: '完整提示词' }],
  cloud: { model_label: 'Seedance 2.0', provider_label: 'RunningHub', verified: true, notes: [] },
};
/** 第二家服务商：级联左列不能把服务商写死成只有 RunningHub。 */
const CLOUD_OTHER = {
  id: 93, name: '图片API·别家', is_active: false, media_kind: 'image',
  engine: 'cloud', is_cloud: true, provider: 'grsai', model: 'grs-image',
  created_at: '', updated_at: '', node_count: 0, prompt_count: 1, reference_count: 0, control_count: 0,
  default_prompt: '',
  slots: [{ kind: 'prompt', node: 'model', input: 'prompt', label: '完整提示词' }],
  cloud: { model_label: '别家出图 1.0', provider_label: 'GRSAI', verified: false, notes: [] },
};

const modelRows = (screen: any) =>
  screen.getAllByRole('menuitemradio').map((row: HTMLElement) => row.textContent ?? '').join('|');

it('左列一家服务商一行：点另一家只换右列那份模型清单，不把两家的模型摊在一起', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG, CLOUD_VIDEO, CLOUD_OTHER] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  const vendors = screen.container.querySelectorAll('.cm-api-vendor');
  expect([...vendors].map((v) => (v as HTMLElement).textContent)).toEqual(
    expect.arrayContaining([expect.stringContaining('RunningHub'), expect.stringContaining('GRSAI')]),
  );
  expect(vendors[0].getAttribute('aria-current')).toBe('true');
  expect(vendors[1].getAttribute('aria-current')).toBe('false');
  await vi.waitFor(() => expect(modelRows(screen)).toContain('Seedream v5'));
  // 视频模型不摊在这一列：先定了族，右列只摆这一族能出的（2026-11-04 苏醒）
  expect(modelRows(screen)).not.toContain('Seedance 2.0');
  expect(modelRows(screen)).not.toContain('别家出图');
  await fireEvent.click(vendors[1]);
  await tick();
  expect(modelRows(screen)).toContain('别家出图 1.0');
  expect(modelRows(screen)).not.toContain('Seedream v5');
  expect(screen.container.querySelectorAll('.cm-api-vendor')[1].getAttribute('aria-current')).toBe('true');
  // 换看的这一家不等于换用哪一条：没点模型之前，挂着的还是原来那条
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
});

/** MiniMax 那一家：它的 Key 家在「模型API配置」那条上，与 RunningHub 那把各清各的。 */
const CLOUD_MINIMAX = {
  id: 94, name: 'MiniMax 图片API', is_active: false, media_kind: 'image',
  engine: 'cloud', is_cloud: true, provider: 'minimax', model: 'minimax-image',
  created_at: '', updated_at: '', node_count: 0, prompt_count: 1, reference_count: 1, control_count: 0,
  default_prompt: '',
  slots: [{ kind: 'prompt', node: 'model', input: 'prompt', label: '完整提示词' }],
  cloud: { model_label: 'MiniMax H3 Image', provider_label: 'MiniMax', verified: false, notes: [] },
};

it('Key 已清除的那一家从云端那一屏消失，末尾也不再报名字', async () => {
  // 2026-11-16 苏醒：「如果配置的是图像，视频，音频的 API key，删除后，再次创作处也不显示这家厂商」。
  // 两把 Key 家在不同表里，availability() 那一句说不出「这一家还能不能用」，得按家报。
  // 2026-11-17 苏醒把末尾那行说明也一起圈掉了：「任何厂商删掉了就删掉了，不要显示」。
  // 他自己去清的那把 Key 就是不用这一家了，这边再报一次名字等于把做完的事退回来问一遍。
  const onOpenSettings = vi.fn();
  routes({
    ...baseRoutes(),
    '/api/clone/cloud/status': cloudOn({
      vendors: [
        { provider: 'runninghub', label: 'RunningHub', available: true, reason: '' },
        { provider: 'minimax', label: 'MiniMax', available: false, reason: 'MiniMax 的 API Key 已清除' },
      ],
    }),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG, CLOUD_MINIMAX] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  const screen = await ready({ onOpenSettings });
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  await vi.waitFor(() => expect(screen.container.querySelectorAll('.cm-api-vendor').length).toBe(1));
  const labels = [...screen.container.querySelectorAll('.cm-api-vendor')]
    .map((v) => (v as HTMLElement).textContent ?? '');
  expect(labels.some((t) => t.includes('MiniMax'))).toBe(false);
  expect(labels.some((t) => t.includes('RunningHub'))).toBe(true);
  // tab 上那个数只数现在真摆得出来的行，藏掉的那一家不该还算数
  expect(screen.getByRole('button', { name: /^云端API服务/ }).textContent).toContain('1');
  // 整屏不许再出现被藏起来的那一家的名字，也不许有任何一句「已清除」
  const pop = (screen.container.querySelector('.cm-pop-wf') as HTMLElement).textContent ?? '';
  expect(pop).not.toContain('MiniMax');
  expect(pop).not.toContain('已清除');
  expect(screen.queryByRole('menuitem', { name: /去设置重新保存/ })).toBeNull();
  expect(onOpenSettings).not.toHaveBeenCalled();
  // 这一屏还摆得出模型，所以那条整屏空态的「去设置填 Key」也不该冒出来
  expect(screen.queryByText(/去设置填云端模型的 API Key/)).toBeNull();
});

it('两家都清了 Key 时整屏落到空态那一行，不再摆两家点不动的厂商', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/cloud/status': cloudOn({
      availability: { available: false, reason: '还没有可用的云端账号' },
      vendors: [
        { provider: 'runninghub', label: 'RunningHub', available: false, reason: '已清除' },
        { provider: 'minimax', label: 'MiniMax', available: false, reason: '已清除' },
      ],
    }),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG, CLOUD_MINIMAX] },
  });
  const screen = await ready({ onOpenSettings: vi.fn() });
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  expect(screen.container.querySelector('.cm-api')).toBeNull();
  expect(screen.container.querySelectorAll('.cm-api-vendor').length).toBe(0);
  expect(await screen.findByRole('menuitem', { name: /去设置填云端模型的 API Key/ })).toBeTruthy();
});

it('后端没报按家那份 Key 状态时一家都不藏：藏错一家是切掉一条能用的路', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG, CLOUD_MINIMAX] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  await vi.waitFor(() => expect(screen.container.querySelectorAll('.cm-api-vendor').length).toBe(2));
  expect(screen.queryByText(/的 Key 已清除/)).toBeNull();
});

it('行末三态说实话：没验过的挂「待实测」，后端明说验过的挂「已实测」，Key 齐了不再喊「需配置」', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG, CLOUD_VIDEO] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  const rows = await screen.findAllByRole('menuitemradio');
  const text = rows.map((row: HTMLElement) => row.textContent ?? '');
  expect(text.some((t) => /Seedream v5.*待实测/.test(t))).toBe(true);
  expect(text.every((t) => !t.includes('需配置'))).toBe(true);
  // 这一屏整屏都是云端，再挂一枚「云端」是重复四个字，不省也占位
  expect(text.every((t) => !t.includes('云端'))).toBe(true);

  // 「已实测」那条是视频模型：切到视频生成才看得见，不用把三族摊在同一屏里找
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /视频生成/ }));
  await vi.waitFor(() => expect(
    screen.getByRole('button', { name: '工作流' }).textContent).toContain('Seedance 2.0'),
  );
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  const videoRows = (await screen.findAllByRole('menuitemradio')).map((row: HTMLElement) => row.textContent ?? '');
  expect(videoRows.some((t) => /Seedance 2\.0.*已实测/.test(t))).toBe(true);
  expect(videoRows.every((t) => !t.includes('Seedream'))).toBe(true);
});

it('换创作类型，云端那一屏跟着换族；这一族本机没配方时说得下去', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG, CLOUD_VIDEO] },
    '/api/clone/cloud/estimate': { coins: 3, mode: 'image' },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  await vi.waitFor(() => expect(modelRows(screen)).toContain('Seedream v5'));
  expect(modelRows(screen)).not.toContain('Seedance 2.0');
  // tab 上那个数是这一族的条数，不是全部云端的——写着 2 却只摆 1 行比不写更糟
  expect(screen.getByRole('button', { name: /^云端API服务/ }).textContent).toContain('1');

  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  await fireEvent.click(await screen.findByRole('menuitemradio', { name: /视频生成/ }));
  await vi.waitFor(() => expect(
    screen.getByRole('button', { name: '工作流' }).textContent).toContain('Seedance 2.0'),
  );
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  // 挂上的是云端那条，弹层因此开在云端屏——本机这一屏得点回去看
  await fireEvent.click(await screen.findByRole('button', { name: /^本地工作流/ }));
  // 这一族本机没配方：说一句并把出路留在屏上，不摆一块让人以为坏了的空白
  expect(await screen.findByText(/这一族还没有本机工作流/)).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: /加载本地工作流 JSON/ })).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: /^云端API服务/ }));
  await vi.waitFor(() => expect(modelRows(screen)).toContain('Seedance 2.0'));
  expect(modelRows(screen)).not.toContain('Seedream');
});

it('某一族一条都没铺：行末那串数撤了但理由仍在，点它也不把人切进一份空清单', async () => {
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [TPL] } });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '创作类型' }));
  const video = await screen.findByRole('menuitemradio', { name: /视频生成/ });
  // 2026-11-10 苏醒照图圈掉行末那串「本机 N 份 / 云端 N 条」：一行只剩族名一个视觉单元，
  // 三行读下来先是「选哪一族」，不再是三串数。
  expect(video.textContent?.trim()).toBe('视频生成');
  expect(video.querySelector('.cm-kind-count')).toBeNull();
  // 数没消失，只是不再占版面：悬停这一行照样报「还没铺路」和出路
  expect(video.getAttribute('title')).toContain('还没铺路');
  expect(video.getAttribute('title')).toContain('先加载一份这一族的工作流 JSON');
  expect(video.getAttribute('aria-checked')).toBe('false');
  await fireEvent.click(video);
  await tick();
  // 没切走：挂着的还是图片那条，理由写在弹窗下面那句里
  expect(screen.getByRole('button', { name: '创作类型' }).textContent).toContain('图片生成');
  expect(await screen.findByText(/视频生成这一族还没铺路/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
});

it('API 那一屏一条都没装：空态那一行本身就是「设置 · 模型API配置」的入口', async () => {
  // 2026-11-16 苏醒改了 2026-11-04 那一版：光留一句「去设置里填」不算出路，
  // 读的人还得自己关掉这层、摸进设置、再翻到那一页。这一行现在点得动。
  const onOpenSettings = vi.fn();
  routes({ ...baseRoutes(), '/api/clone/cloud/status': cloudOn() });
  const screen = await ready({ onOpenSettings });
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  const row = await screen.findByRole('menuitem', { name: /去设置填云端模型的 API Key/ });
  await fireEvent.click(row);
  expect(onOpenSettings).toHaveBeenCalledWith('模型API配置');
  // 本机那一屏的行仍只属于本机那一屏，云端空态不混摆两屏的东西
  expect(screen.queryByRole('menuitem', { name: /加载本地工作流 JSON/ })).toBeNull();
});

it('没挂 onOpenSettings 时退回一句说明，不摆一颗点了没反应的行', async () => {
  routes({ ...baseRoutes(), '/api/clone/cloud/status': cloudOn() });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  await fireEvent.click(await screen.findByRole('button', { name: /^云端API服务/ }));
  expect(await screen.findByText(/云端这一屏还空着/)).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: /API Key/ })).toBeNull();
});

it('两屏的名字报的是里面装的东西：本地工作流 / 云端API服务', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [TPL, CLOUD_IMG] },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '工作流' }));
  const tabs = screen.container.querySelectorAll('.cm-pop-tab');
  expect(tabs.length).toBe(2);
  expect(tabs[0].textContent?.trim()).toBe('本地工作流');
  // 云端那颗后面还挂着条数，所以只看开头
  expect((tabs[1].textContent ?? '').trim().startsWith('云端API服务')).toBe(true);
  // 旧名「切换工作流」是句动词，读不出这一屏装的是本机的还是云端的，不许以任何形式留着
  expect(screen.container.textContent ?? '').not.toContain('切换工作流');
});

it('音频卡点开一条只吃图的云端 API：不把音频硬塞进「图1」，并说清为什么没放', async () => {
  routes({ ...baseRoutes(), '/api/clone/cloud/status': cloudOn(), '/api/clone/templates': { items: [CLOUD_IMG] } });
  const screen = await ready({ image: AUDIO_CARD });
  expect(screen.container.querySelector('.cm-composer')!.getAttribute('title')).toContain('不吃音频参考');
  // 没放进去 = 那一格根本没有素材，不该出现「替换图1」
  expect(screen.queryByRole('button', { name: '替换图1' })).toBeNull();
});

it('云端跑挂了但产物还取得回来：给一颗「取回结果」，点它只重查任务、不重新生成', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/cloud/status': cloudOn(),
    '/api/clone/generate': {
      active: true, job_id: 'j1', state: 'error', running: false, message: '生成失败',
      error: '云端那边等到超时了', engine: 'cloud', media_kind: 'image',
      recoverable: true, task_row_id: 77, task_id: 'task-77', image_ids: [], outputs: [],
    },
    '/api/clone/cloud/tasks/77/refetch': {
      task_id: 77, image_ids: [88], count: 1, cost_coins: 12,
      outputs: [{ id: 88, kind: 'image', filename: 'a.png', thumbnail_url: '/api/images/88/file?max=256' }],
    },
  });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '把这套视觉搬过来' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await fireEvent.click(await screen.findByRole('button', { name: '取回结果' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '在图库中打开刚生成的第 88 张' })).toBeTruthy());
  expect(http.mock.calls.some(([path]) => String(path) === '/api/clone/cloud/tasks/77/refetch')).toBe(true);
  // 取回绝不重新提交：那是在同一件事上扣第二次钱
  expect(http.mock.calls.filter(([path]) => String(path) === '/api/clone/generate')).toHaveLength(1);
});

it('云端这一条的价只报官方预估给的数，取不到就说没取到', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [CLOUD_IMG] },
    '/api/clone/cloud/estimate': { coins: 12, mode: 'image' },
  });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '出一张竖版' } });
  expect(screen.queryByText(/云端出一次预计/)).toBeNull();  // 问价在防抖里，不该抢跑
  await new Promise((resolve) => setTimeout(resolve, 560));
  expect((await screen.findByText(/云端出一次预计/)).textContent).toContain('12 RH币');
});

it('官方预估没回数时宁可不说价：只说没取到，不出现任何金额', async () => {
  routes({
    ...baseRoutes(), '/api/clone/cloud/status': cloudOn(),
    '/api/clone/templates': { items: [CLOUD_IMG] },
    '/api/clone/cloud/estimate': { coins: null, mode: 'image' },
  });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '出一张竖版' } });
  await new Promise((resolve) => setTimeout(resolve, 560));
  const line = await screen.findByText(/价格没取到/);
  expect(line.textContent).not.toMatch(/RH币/);
});

it('本机工作流不问云端价：一次 /cloud/estimate 都不发', async () => {
  routes(baseRoutes());
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '本机这条不用问价' } });
  await new Promise((resolve) => setTimeout(resolve, 560));
  expect(http.mock.calls.some(([path]) => String(path) === '/api/clone/cloud/estimate')).toBe(false);
  expect(screen.queryByText(/云端出一次预计/)).toBeNull();
});


it('那一摞是后挂的压在前挂的上头，加载参考那颗压在全摞最上面', async () => {
  // 苏醒 2026-11-04：图片1 压在最底下，图片2 压住它，依次类推，「加载参考」那一格在最上面。
  // 叠放靠的是负 margin（摆放顺序一个字没动），压叠关系全在行内那道 --z 上，所以这里量的就是 --z。
  const ref = (id: number, name: string) => ({
    id, filename: name, path: `D:/${name}`, kind: 'image',
    original_url: `/api/images/${id}/file`, thumbnail_url: `/api/images/${id}/file`, width: 400, height: 900,
  });
  const three = {
    ...TPL, reference_count: 3,
    slots: [...TPL.slots,
      { kind: 'image', node: '564', input: 'image', label: '背景参考' },
      { kind: 'image', node: '565', input: 'image', label: '构图参考' }],
  };
  // 图片1 = 被点的这张卡，图片2、图片3 从选择器里点进来（参考位不再照来源记录摆）
  (imagesApi.list as ReturnType<typeof vi.fn>).mockResolvedValue({
    items: [ref(40, '猫.png'), ref(471, '帽子.png')], total: 2,
  });
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [three] } });
  const screen = await ready();
  for (const [add, name, filled] of [
    ['添加图片2参考图', '猫.png', '替换图片2'],
    ['添加图片3参考图', '帽子.png', '替换图片3'],
  ] as const) {
    await fireEvent.click(screen.getByRole('button', { name: add }));
    await screen.findByRole('dialog', { name: '选一张参考图' });
    await fireEvent.click(await screen.findByRole('button', { name }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: filled })).toBeTruthy());
  }
  const stackEl = screen.container.querySelector('.cm-ref-stack') as HTMLElement;
  const cells = [...stackEl.querySelectorAll('.cm-ref-cell')] as HTMLElement[];
  expect(cells.map((el) => el.getAttribute('aria-label'))).toEqual(['图片1', '图片2', '图片3']);
  const zs = cells.map((el) => Number(el.style.getPropertyValue('--z')));
  expect(zs).toEqual([1, 2, 3]);      // 越靠后越大 → 后挂的那张压在前面那张上头，图片1 在最底下
  expect(Math.max(...zs)).toBe(3);    // 最后一格是下一个要动的地方，它露得最完整

  // 多族那一摞：末尾那颗不绑族的「+ 参考」比所有格子都高，它是全摞的最上面一张
  cleanup();
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  const mixed = await ready({ image: VIDEO_CARD });
  const anyAdd = mixed.container.querySelector('.cm-ref-add') as HTMLElement;
  const cellZs = [...mixed.container.querySelectorAll('.cm-ref-cell')]
    .map((el) => Number((el as HTMLElement).style.getPropertyValue('--z')));
  expect(Number(anyAdd.style.getPropertyValue('--z'))).toBeGreaterThan(Math.max(...cellZs));

  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 那颗自己得吃 --z：不写的话它是 z-index:auto，正 z 的格子全压它上头
  expect(css).toMatch(/\.cm-tile\.cm-ref-add\s*\{[^}]*z-index:\s*var\(--z/);
  // 但整摞必须关在自己的层里（z-index:0）：格子是 1..n，卡底条与它上面的弹层只有 3——
  // 不关掉的话「+ 参考」那颗压在全摞最上面，正好糊在展开的菜单左半截上，菜单行首的字看不见（2026-11-04 实拍）
  expect(css).toMatch(/\.cm-ref-stack\s*\{[\s\S]*?position:\s*relative;\s*z-index:\s*0;/);
  expect(css).toMatch(/\.cm-dock\s*\{[\s\S]*?position:\s*sticky;[^}]*z-index:\s*3;/);   // 卡底条那层在摞之上
  // 压在最上面的那一格不能是半透的，否则下面那张照片会透上来，空位看着像已经放了东西
  const tiles = [...css.matchAll(/\.cm-tile-add\s*\{[^}]*\}/g)].map((m) => m[0]);
  expect(tiles.some((r) => /background:\s*var\(--ink-2\)/.test(r))).toBe(true);
  expect(tiles[tiles.length - 1]).not.toMatch(/background:/);
});

/* ── 顶部那一格：生成中是等待台，跑完直接给新东西（2026-11-04 苏醒照图）────── */

it('顶栏那行大字与图下那行文件名都在：大字说哪条工作流、图下说哪一份文件', async () => {
  // 2026-11-10 照旧图放回来的顶栏小字「再次创作」又撤了（2026-11-11 苏醒：「再次创作四字删除，
  // 标题合理上移」）：那四个字只在可访问名和入口菜单上留着，顶栏这一行只回答「我在用哪一条」。
  routes(baseRoutes());
  const screen = await ready();
  expect(document.querySelector('.cm-kicker')).toBeNull();
  expect(document.querySelector('.cm-title')?.textContent).toBe('Qwen 多图编辑');
  expect(document.querySelector('.cm-hero-name')?.textContent).toBe('source.png');
  // 字放回来不顶掉可访问名：dialog 与关闭那颗都还知道自己是什么
  expect(screen.getByRole('dialog', { name: '再次创作' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '关闭再次创作' })).toBeTruthy();
  // 底部那颗胶囊照旧报同一份工作流（点它才是换一条）
  expect(screen.getByRole('button', { name: '工作流' }).textContent).toContain('Qwen 多图编辑');
});

it('文件名右边那一排读数：眼前这一份的真实账 + 「这么点下去会出多大」', async () => {
  // 2026-11-12 苏醒照图：文件名右边那块空着，选完比例和分辨率看不见将要出的尺寸。
  // 2026-11-17 又一轮批注：「缩略图点击再次创作进来，这里也要有尺寸信息」——同一格还要报
  // 眼前这一份自己的实测尺寸。两个数是两件事，于是拆成两颗：不带图标那颗是这一格摆着的
  // 那一份（真数，从库里来），带魔杖那颗是点下去会出的那一张（公式与 ComfyUI 那台
  // ResolutionSelector 同一份，见 lib/clone.ts 的 targetPixelSize，纯函数那头的用例已按真机档位钉死）。
  routes(baseRoutes());
  const screen = await ready();
  // 只算肉眼看得到的那截：给读屏的一句在 .sr-only 里，界面上按定稿就只有数字，没有「尺寸：」这类前缀
  const shown = (sel: string) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const lead = el.querySelector('.sr-only')?.textContent ?? '';
    // 两个实参都得给：replace 少给第二个，会拿字符串 "undefined" 去顶替匹配到的那截字
    return (el.textContent ?? '').replace(lead, '').trim();
  };
  // 还没跑：这一格摆的就是那张 800×600 的卡，报的是它自己那几列实测值
  expect(shown('.cm-hero-dims')).toBe('800×600');
  expect(shown('.cm-hero-dims--planned')).toBe('1208×1208');
  // 文件名那一格仍旧只是文件名：一次出几份、跳回图库认的就是它，不许被这一排掺进去
  expect(document.querySelector('.cm-hero-name')?.textContent).toBe('source.png');
  expect(document.querySelector('.cm-hero-meta')).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: '画面参数' }));
  await fireEvent.click(screen.getByRole('button', { name: '16:9' }));
  await tick();
  // 计划值跟着选择走；眼前这一份的尺寸不跟——它是已经落盘的那张图，不是预览
  expect(shown('.cm-hero-dims--planned')).toBe('1616×912');
  expect(shown('.cm-hero-dims')).toBe('800×600');
  expect(shown('.cm-pop-size')).toBe('1616×912');
  // 分辨率那一颗也照样牵着计划值走
  await fireEvent.click(screen.getByRole('button', { name: '2.0MP' }));
  await tick();
  expect(shown('.cm-hero-dims--planned')).toBe('1928×1088');
  expect(shown('.cm-pop-size')).toBe('1928×1088');

  // 配方里没有百万像素那颗（局部重绘那条出图尺寸跟原图走）：「将生成」那颗不排，不报一个猜的数。
  // 但眼前这一份的真实尺寸照报——那是卡里就有的实测值，不是猜的。
  cleanup();
  const blind = { ...TPL, slots: TPL.slots.filter((slot) => slot.input !== 'megapixels') };
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [blind] } });
  const bare = await ready();
  expect(bare.container.querySelector('.cm-hero-dims--planned')).toBeNull();
  expect(shown('.cm-hero-dims')).toBe('800×600');

  // 挑的档位刚好和眼前这张一样大：不并排两个一样的数，只留真实尺寸那一颗
  cleanup();
  routes(baseRoutes());
  await ready({ image: { ...SOURCE, width: 1208, height: 1208 } });
  expect(shown('.cm-hero-dims')).toBe('1208×1208');
  expect(document.querySelector('.cm-hero-dims--planned')).toBeNull();

  // 尺度护栏：这一排读数不许再往七档外挑字号，挤的时候只许挤文件名（省略号长在它身上）
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const rules: [string, string][] = [
    ['.cm-hero-dims', /\.cm-hero-dims {([^}]*)}/.exec(css)?.[1] ?? ''],
    ['.cm-pop-size', /\.cm-pop-size {([^}]*)}/.exec(css)?.[1] ?? ''],
  ];
  for (const [name, rule] of rules) {
    expect(rule, name + ' 找不到样式').not.toBe('');
    expect(/font-size:\s*\d+(?:\.\d+)?px/.exec(rule)?.[0] ?? '', name + ' 又写了裸 px 字号').toBe('');
  }
  expect(css).toMatch(/\.cm-hero-meta \.cm-hero-name { flex: 0 1 auto; min-width: 0; }/);
  expect(css).toMatch(/\.cm-hero-dims { flex: none/);
  expect(css).toMatch(/\.cm-body\.is-stacked \.cm-hero-meta { flex: none; }/);
  // 「将生成」那颗不另挑数值：字号、行高、字族全从 .cm-hero-dims 来，自己只加图标与间隙。
  // 整行改 center 也只为这一颗里的图标能跟数字对齐（三颗同字号同行高，center 与 baseline 等价）
  expect(css).toMatch(/\.cm-hero-meta { display: flex; align-items: center;/);
  expect(css).toMatch(/\.cm-hero-dims--planned { display: inline-flex; align-items: center; gap: var\(--sp-05\); }/);
});

it('点进来还没跑也报这一份的账：视频给「时长 · 尺寸」，音频只给时长', async () => {
  // 2026-11-17 苏醒：「再次创作进来，图片、视频下面也要显示尺寸信息，视频增加一个时长信息」。
  // 三个数吃的都是卡里那几列（width / height / duration_seconds），不是提交时挑的档位：
  // 人站在一张已经存在的片子前面问的是它多大、多长，不是下一趟会出多大。
  const shown = () => {
    const el = document.querySelector('.cm-hero-dims');
    if (!el) return null;
    const lead = el.querySelector('.sr-only')?.textContent ?? '';
    return (el.textContent ?? '').replace(lead, '').trim();
  };
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3] } });
  cleanup();
  await ready({ image: { ...VIDEO_CARD, duration_seconds: 12.4 } });
  expect(shown()).toBe('0:12 · 1280×720');
  // H3 那条没有百万像素那颗：算不出「将生成」就不报，不拿一个猜的数并在旁边
  expect(document.querySelector('.cm-hero-dims--planned')).toBeNull();

  // 音频：库里那两列存的是波形画布尺寸（840×360），报成这段音频的尺寸是假话，只许报时长
  cleanup();
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [TPL] } });
  await ready({ image: { ...AUDIO, width: 840, height: 360, duration_seconds: 5 } });
  expect(shown()).toBe('0:05');
});

it('计划值只在「还没出片」时报：生成中是等待台，跑完这一行改吃真实宽高', async () => {
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const screen = await ready();
  expect(document.querySelector('.cm-hero-dims--planned')).toBeTruthy();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '出一张' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await tick();
  expect(document.querySelector('.cm-hero-dims')).toBeNull();
  applyCloneProgress({
    active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [],
    outputs: [{ id: 41, kind: 'image', filename: 'a.png', thumbnail_url: '/api/images/41/file?max=256' }],
  });
  await tick();
  // 出片之后计划值让位：这一格摆的已经是真图，报的只能是真图那一套账。
  // 这条产出后端没带宽高（老后端 / 库里认不出），所以宁可整行不排，也不把 1208×1208 留下来冒充实测值。
  expect(document.querySelector('.cm-hero-name')?.textContent).toBe('a.png');
  expect(document.querySelector('.cm-hero-dims')).toBeNull();
});

it('跑完把真实宽高报在文件名右边：后端给多少报多少，音频不报', async () => {
  // 2026-11-17 苏醒圈住文件名右侧那一格：「图片生成完毕，这里也要有图片尺寸信息」。
  // 数不是前端拍的：后端 _output_summary 从库里回读落盘那一份的实测宽高，
  // 和挑的档位无关（节点还要按倍数取整，计划值冒充实测值就是假话）。
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '出一张' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await tick();
  // 界面上只许有数字：给读屏的那句在 .sr-only 里，不带「尺寸：」这类前缀
  const shown = (sel: string) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const lead = el.querySelector('.sr-only')?.textContent ?? '';
    return (el.textContent ?? '').replace(lead, '').trim();
  };

  applyCloneProgress({
    active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [],
    outputs: [{ id: 41, kind: 'image', filename: 'a.png', thumbnail_url: '/api/images/41/file?max=256', width: 1536, height: 1088 }],
  });
  await tick();
  expect(shown('.cm-hero-dims')).toBe('1536×1088');
  // 就得并在文件名同一行（同一格 cm-hero-meta），不是另起一行
  const dims = document.querySelector('.cm-hero-dims');
  expect(dims?.parentElement?.className).toContain('cm-hero-meta');
  expect(dims?.parentElement?.querySelector('.cm-hero-name')?.textContent).toBe('a.png');

  // 多份产出时跟着正在看的那一份走：翻到第二份，尺寸得跟着换
  applyCloneProgress({
    active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [],
    outputs: [
      { id: 41, kind: 'image', filename: 'a.png', thumbnail_url: '/api/images/41/file?max=256', width: 1536, height: 1088 },
      { id: 42, kind: 'image', filename: 'b.png', thumbnail_url: '/api/images/42/file?max=256', width: 1024, height: 1024 },
    ],
  });
  await tick();
  expect(shown('.cm-hero-dims')).toBe('1536×1088');
  await fireEvent.click(screen.getByRole('button', { name: '看下一份产出' }));
  await tick();
  expect(document.querySelector('.cm-hero-name')?.textContent).toBe('b.png');
  expect(shown('.cm-hero-dims')).toBe('1024×1024');

  // 音频那一份不报尺寸，单独钉在「音色克隆出片」那条用例里：这个弹窗只认自己提交过的
  // job_id，在这里换一条 j2 推进去本来就不会被接（那是对的，不是缺陷）。
});

it('生成中那一格是等待台：台阶条、已等多久、虚化的底图，不再摆一张静止的旧图', async () => {
  routes({
    ...baseRoutes(),
    '/api/clone/jobs/current': {
      active: true, job_id: 'j1', state: 'running', running: true, template_id: 1,
      image_ids: [], message: '模型正在出图', elapsed: 41,
    },
  });
  const screen = await ready();
  const stage = screen.container.querySelector('.cm-stage') as HTMLElement;
  expect(stage).toBeTruthy();
  expect(stage.getAttribute('data-stage')).toBe('running');
  // 那一句话是后端自己那句，本机与云端说的不是一回事，前端不另拼一套
  expect(stage.querySelector('.cm-stage-line')?.textContent).toBe('模型正在出图');
  const steps = [...stage.querySelectorAll('.cm-stage-step')];
  expect(steps.map((el) => el.textContent)).toEqual(['上传素材', '提交配方', '正在生成', '收进图库']);
  expect(steps[2].className).toContain('is-now');
  expect(steps[0].className).toContain('is-past');
  expect(steps[3].className).not.toMatch(/is-now|is-past/);
  // 秒表从后端给的 elapsed 起算再自己走：照抄那个数会停在 41 不动，那正是「以为卡死了」的成因
  await vi.waitFor(() => expect(stage.querySelector('.cm-stage-clock')?.textContent).toMatch(/已等 4[12] 秒/));
  // 台阶条只承诺走到哪一档：ComfyUI 不给整条工作流的剩余时间，就不编一条会自己爬的假百分比
  expect((stage.querySelector('.cm-stage-bar > span') as HTMLElement).getAttribute('style')).toContain('width: 76%');
  // 底图还是被点的这一份，虚化着当背景：纯装饰，读屏不该念它
  const ghost = stage.querySelector('img.cm-stage-ghost') as HTMLImageElement;
  expect(ghost.getAttribute('aria-hidden')).toBe('true');
  // 会探出框外的三层（底图 inset 负 6%、扫光）收进帧里，裁切在帧上（2026-11-11）；
  // 状态卡不坐进帧里——矮窗 + 竖比例时比例框比卡还窄，跟着裁就把「生成中」削掉一半
  const frame = stage.querySelector('.cm-stage-frame') as HTMLElement;
  expect(frame.querySelector('img.cm-stage-ghost')).toBeTruthy();
  expect(frame.querySelector('.cm-stage-beam')).toBeTruthy();
  expect(frame.querySelector('.cm-stage-card')).toBeNull();
  expect(ghost.getAttribute('src')).toContain('/api/images/7/file');
  // 同一时间这一格只有一件事：等待台在，就不该同时摆着「刚出的新产出」
  expect(screen.container.querySelectorAll('.cm-stage')).toHaveLength(1);
  expect(screen.container.querySelector('.cm-hero-out')).toBeNull();
  // 这一条故意不问「底下那张旧素材图被摘了没有」：happy-dom 不会把坐在 {:else} 里的嵌套 {#if}
  // 那一份从树上摘掉，旧图会留在 .cm-left 里。真 Chrome 里量过三种写法（摊平、包一层元素、
  // 原地嵌套），换分支都是干净的（outputs/hero-stage-v1/probe-leak.mjs）——在这里断言「旧图必须
  // 消失」等于把测试环境的 bug 写成产品的规格，改错的是产品还是测试从此就分不清了。
});

it('生成中那一格跟着所选比例出形状：16:9 不等成竖板，认不出比例才走写死那一档', async () => {
  // 2026-11-11 苏醒：「明明我选了 16:9 的比例，但是左边的展示却是 9:16 的展示，明显不合理」。
  // 等待台以前写死 min(100%, 620px) × --cm-hero-h，1080 那一档就是一块竖板——跟选了什么都没关系。
  const job = {
    ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'running', running: true,
    template_id: 1, image_ids: [], message: '模型正在出图', elapsed: 3,
  };
  routes({ ...baseRoutes(), '/api/clone/jobs/current': job });
  const screen = await ready();
  const stage = () => screen.container.querySelector('.cm-stage') as HTMLElement;
  const arOf = (el: HTMLElement) => {
    const style = el.getAttribute('style') ?? '';
    return [/--cm-stage-ar-w: (\d+)/.exec(style)?.[1], /--cm-stage-ar-h: (\d+)/.exec(style)?.[1]];
  };
  // 默认那颗是 1:1：这一格就该是方的。既不跟着被点的素材（800×600）走，也不再是那块写死的竖板
  expect(stage().className).toContain('is-ratio');
  expect(arOf(stage())).toEqual(['1', '1']);
  // 换到 16:9：不用等跑完，形状当场变横（提交时交出去的那颗比例就是这一格的形状，同一个来源）
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  await fireEvent.click(screen.getByRole('button', { name: '16:9' }));
  await tick();
  expect(arOf(stage())).toEqual(['16', '9']);

  // 配方里没有认得出宽高的参数（只剩百万像素那种数字）：不加 class，仍旧走写死那一档。
  // 那是「不知道要出什么形状」，不拿一个猜的形状冒充答案。
  cleanup();
  const blind = { ...TPL, slots: TPL.slots.filter((slot) => slot.input !== 'aspect_ratio') };
  routes({ ...baseRoutes(), '/api/clone/templates': { items: [blind] }, '/api/clone/jobs/current': job });
  const bare = await ready();
  const bareStage = bare.container.querySelector('.cm-stage') as HTMLElement;
  expect(bareStage).toBeTruthy();
  expect(bareStage.className).not.toContain('is-ratio');
  expect(bareStage.getAttribute('style')).toBeFalsy();

  // 样式那一头：天花板仍只有 --cm-hero-h 一个来源，这条不新增任何尺寸字面量，
  // 也不多写一条 max-height: var(--cm-hero-h)——读这个变量的地方有测试在数（clone-canvas.test.ts）
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const fit = /\.cm-stage\.is-ratio \{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(fit).toMatch(/width: 100%; height: auto;/);
  expect(fit).toMatch(/max-width: calc\(var\(--cm-hero-h\) \* var\(--cm-stage-ar-w, 1\) \/ var\(--cm-stage-ar-h, 1\)\)/);
  expect(fit).toMatch(/aspect-ratio: var\(--cm-stage-ar-w, 1\) \/ var\(--cm-stage-ar-h, 1\);/);
  expect(fit).not.toMatch(/max-height/);
  expect(fit).not.toMatch(/\d+(px|vh|vw|rem)\b/);
  // 裁切只许在帧上：格自己 overflow:hidden 会把探出来的状态卡削掉一半（矮窗 + 竖比例实测过）
  const stageRule = /\.cm-stage \{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(stageRule).not.toMatch(/overflow:/);
  expect(css).toMatch(/\.cm-stage-frame \{ position: absolute; inset: 0; overflow: hidden; border-radius: inherit; \}/);
  expect(css).toMatch(/\.cm-stage-card \{[^}]*flex: none/);
});

it('一次出两份时顶上那一格翻着看：1 / 2、看下一份、再点绕回第一份', async () => {
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '出两张' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  applyCloneProgress({
    active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [],
    outputs: [
      { id: 41, kind: 'image', filename: 'a.png', thumbnail_url: '/api/images/41/file?max=256' },
      { id: 42, kind: 'image', filename: 'b.png', thumbnail_url: '/api/images/42/file?max=256' },
    ],
  });
  await tick();
  const count = () => screen.container.querySelector('.cm-hero-count')?.textContent;
  const src = () => (screen.container.querySelector('img.cm-hero-new') as HTMLImageElement).getAttribute('src') ?? '';
  expect(count()).toBe('1 / 2');
  expect(src()).toContain('/api/images/41/file?max=1024');
  await fireEvent.click(screen.getByRole('button', { name: '看下一份产出' }));
  expect(count()).toBe('2 / 2');
  expect(src()).toContain('/api/images/42/file?max=1024');
  expect(screen.getByRole('button', { name: '在图库中打开刚生成的第 42 张' })).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: '看下一份产出' }));
  expect(count()).toBe('1 / 2');
  await fireEvent.click(screen.getByRole('button', { name: '看上一份产出' }));
  expect(count()).toBe('2 / 2');
  // 一份产出时不摆这排箭头：只有一个可看的东西，翻页是噪音
  expect(screen.queryByRole('button', { name: '看上一份产出' })).toBeTruthy();
  cleanup();
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const one = await ready();
  await fireEvent.input(one.getByLabelText('提示词'), { target: { value: '出一张' } });
  await fireEvent.click(one.getByRole('button', { name: '生成' }));
  applyCloneProgress({ active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [41] });
  await tick();
  expect(one.container.querySelector('.cm-hero-pager')).toBeNull();
});

it('跑完时人若滚在下面，自动把展示那一格滚回视野；本来就在顶上的不动', async () => {
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const screen = await ready();
  const panel = screen.container.querySelector('.cm-panel') as HTMLElement;
  const scrollTo = vi.fn();
  // happy-dom 的 scrollTop 不是真布局量出来的，只能自己钉一个读数：钉 300 = 人滚到了卡底
  Object.defineProperty(panel, 'scrollTo', { value: scrollTo, configurable: true });
  Object.defineProperty(panel, 'scrollTop', { configurable: true, get: () => 300 });
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '写点什么' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  applyCloneProgress({ active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [41] });
  await vi.waitFor(() => expect(screen.getByRole('button', { name: '在图库中打开刚生成的第 41 张' })).toBeTruthy());
  await vi.waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' }));
  cleanup();
  // 已经滚在顶上就别抢滚动条：那一下会把人正在敲的字挪走
  routes({ ...baseRoutes(), '/api/clone/generate': { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true } });
  const top = await ready();
  const panel2 = top.container.querySelector('.cm-panel') as HTMLElement;
  const still = vi.fn();
  Object.defineProperty(panel2, 'scrollTo', { value: still, configurable: true });
  Object.defineProperty(panel2, 'scrollTop', { configurable: true, get: () => 0 });
  await fireEvent.input(top.getByLabelText('提示词'), { target: { value: '写点什么' } });
  await fireEvent.click(top.getByRole('button', { name: '生成' }));
  applyCloneProgress({ active: true, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [42] });
  await vi.waitFor(() => expect(top.getByRole('button', { name: '在图库中打开刚生成的第 42 张' })).toBeTruthy());
  await tick();
  expect(still).not.toHaveBeenCalled();
});

it('两栏还是竖列看面板自己的宽度：980 以下收进 is-stacked，量不到就不收', async () => {
  // 窗口宽不等于中间那一列宽——侧栏折展、详情栏开关改的都是这一列，所以这道判断只能量面板。
  const src = readFileSync('src/components/CloneModal.svelte', 'utf8');
  const line = src.match(/if \(box\.width\) stacked = box\.width < (\d+);/);
  expect(line, "两栏那道判断不在量面板宽度的那个 $effect 里").toBeTruthy();
  // 980 是从两栏都还够用反推的：右列定宽上限 524（底部那排三颗胶囊 + 生成那颗要 518）+ 缝 22 +
  // 展示图那列至少 390。1440x900（面板 792）实拍过踩这以下的样子：那颗名字被压成「闪寻图片生…」。
  // 2026-11-16 三族改口成「闪寻××生成」，工作流那颗胶囊多两个字（13px 汉字 ×2 = 26）→ 门槛跟着抬到 1006。
  expect(Number(line![1])).toBe(1006);
  // 量不到就别写：happy-dom 里 rect 全是 0，写一次就把整份单测摁成竖列
  routes(baseRoutes());
  const screen = await ready();
  const body = screen.container.querySelector('.cm-body') as HTMLElement;
  expect(body.classList.contains('is-stacked')).toBe(false);
  cleanup();
});

it('竖排那一档不靠挑一个 vh：整列锁进面板可视区，展示图先让、打字框后让', () => {
  // 2026-11-11 实测：把 --cm-hero-h 从 46vh 压到 32vh 只省 112px，1440x900 竖排 + 竖构图 + 一千字提示词
  // 那一档还是 809 > 可视 732，钉住那条 sticky 仍压着打字框 65px（框 758..1031、可视下沿 754）。
  // 一个数除不干净，所以不挑数，改成让高：面板变 flex 列 → .cm-body 拿到确定高度 →
  // 第一行吃剩余（地板 120），第二行 auto 先给够输入卡；让完还装不下才轮到打字框让（promptFitH）。
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 只有竖排那一档换 display：两栏那条判据不挂 .is-stacked，本文件不碰它
  expect(css).toMatch(/<div class="cm-panel" class:is-grabbing=\{promptGripping\} class:is-stacked=\{stacked\}/);
  expect(css).toMatch(/\.cm-panel\.is-stacked \{ display: flex; flex-direction: column; \}/);
  const stacked = (css.match(/\.cm-body\.is-stacked \{[^}]*\}/g) ?? []).join("\n");
  expect(stacked).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);   // 收回单列这条还在
  expect(stacked).toMatch(/flex:\s*1 1 auto/);
  expect(stacked).toMatch(/min-height:\s*0/);
  expect(stacked).toMatch(/grid-template-rows:\s*minmax\(120px, 1fr\) auto/);
  // 那个地板 120 全文件只许出现这一次：漂出第二个数，两处就会各让各的
  expect(css.match(/minmax\(120px, 1fr\)/g)?.length).toBe(1);
  // 图是替换元素、等待台带 fixed height：不写 min-height:0 就顶着内容高不让缩，压不动等于白写
  expect(css).toMatch(/\.cm-body\.is-stacked \.cm-left \{ min-height: 0; \}/);
  expect(css).toMatch(/\.cm-body\.is-stacked \.cm-hero, \.cm-body\.is-stacked \.cm-stage \{ min-height: 0; \}/);
  // 图外面套了一层壳的那两格反过来——不参与让高。2026-11-26 苏醒报的坏：窗口一小，那格的大图就压在输入卡上
  // （输入卡那层不带底，图透在字后面，看着像两屏叠在一起）。压扁对这两格不是让个位置、是砍功能：
  // 四个角上的入口和那层红色范围都 absolute 挂在壳上，而壳的宽度是收缩到 fit 算的，永远等于整行宽，不跟着画缩放。
  // 试过把壳做成 flex 列让画跟着缩（探针：画压到 219×94、压字确实没了，可壳还是 822 宽——
  // 左上那颗跑到画面外 294px、红范围横向拉伸对不上画面）；min-content 直接塌 0，fit-content、grid 饱和在行宽，
  // CSS 里没有一种宽度写法能让装着大图的自动宽度盒等于画缩放后的宽。所以这两格不动画的大小，改让第一行按内容排：
  // 行轨道拿住画的高，溢出交给面板滚动，让位顺序交给 promptFitH 与 sticky 那两层现成的。
  // 探针（面板 822 行宽）：画 822×352 保持尺寸、角标与红范围紧贴画面（hug 8）、压字 -50（不重叠）；
  // 裸图那一格一字未动，仍跟着压扁到 219×94。:has() 那条比上面两条更具体，赢在特异性、与书写顺序无关。
  expect(css).toMatch(/\.cm-body\.is-stacked:has\(\.cm-mask-hero, \.cm-hero-out\) \{ grid-template-rows: auto auto; \}/);
  expect(css).toMatch(/\.cm-body\.is-stacked:has\(\.cm-mask-hero, \.cm-hero-out\) \.cm-left \{ min-height: auto; \}/);
  // 让高名单就这两格：以后 .cm-left 里再长出第三种壳，把它的 class 一起加进 :has() 里那一串
  expect(css.match(/:has\(\.cm-mask-hero, \.cm-hero-out\)/g)?.length).toBe(2);
  // 两栏那一档的天花板没动（本轮没改任何 --cm-hero-h 的数）
  expect(css).toMatch(/\.cm-body:not\(\.is-stacked\) \{ --cm-hero-h: min\(74vh, 1080px\); \}/);
  // 第二层让位：图让到地板还不够，才从「没拖过」那一档里扣
  const fit = /function promptFitH[\s\S]*?\n {2}\}/.exec(css)?.[0] ?? "";
  expect(fit).toContain("panel.scrollHeight");
  expect(fit).toMatch(/if \(taH <= 0 \|\| rest <= 0\) return h;/);        // 量不到就原样交回，别把单测摁塌
  expect(fit).toMatch(/return Math\.max\(PROMPT_MIN_H, left\);/);          // 让到底板为止，不塌成 0
  expect(css).toMatch(/if \(!userSet\) \{\s*const allow = promptFitH\(el, h\);/);
  // 人自己拖出来的那一档不参与让位：拖到哪就是哪，装不下就照旧滚动（那是人自己选的）
  expect(css).toMatch(/let h = promptUserH === null[\s\S]{0,220}?const userSet = promptUserH !== null;/);
});

it('展示图确实放大了，等待台的动效也有降级：CSS 三条钉住', () => {
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 这一格的高度只有一个来源：基类 46vh/480（竖排那一版量出来的），两栏那一档回到旧版那条 74vh。
  // 展示图与等待台只许读它——同一格轮流占，各自写一个数就会在换状态时把输入卡顶来顶去。
  expect(css).toMatch(/\.cm-body \{ --cm-hero-h: min\(46vh, 480px\)/);
  expect(css).toMatch(/\.cm-body:not\(\.is-stacked\) \{ --cm-hero-h: min\(74vh, 1080px\); \}/);
  expect(css).toMatch(/\.cm-hero \{[^}]*max-height: var\(--cm-hero-h\)/);
  expect(css).toMatch(/\.cm-stage \{[^}]*height: var\(--cm-hero-h\)/);
  // 窄窗口那一档只换竖排那个值：两栏那条特异性高一级，本来就不受它影响；而窄窗口本来也到不了
  // 980 那道门槛（面板最多 vw-84），走的就是竖排这一档。
  const narrow = css.match(/@media \(max-width: 900px\) \{[\s\S]*?\n  \}/);
  expect(narrow).toBeTruthy();
  expect(narrow![0]).toMatch(/\.cm-body \{ --cm-hero-h: min\([^)]*\); \}/);
  // 那一档整个 media 里只许出现一次那一个来源，且只挂在竖排那条基类上
  expect(narrow![0].match(/--cm-hero-h/g)?.length).toBe(1);
  // 台阶之间是缓动缝过去的，不是瞬间跳格
  expect(css).toMatch(/\.cm-stage-bar > span \{[^}]*transition: width 900ms/);
  // 关动效的人：台阶、那句话、秒表一条不少，呼吸/扫光/跳动/入场全停
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n  \}/);
  expect(reduced).toBeTruthy();
  expect(reduced![0]).toContain('.cm-stage-ghost');
  expect(reduced![0]).toMatch(/animation: none/);
});


/* ── 提示词优化技能那颗图标（2026-11-11）────────────────────────────────
   两条口径贯穿这一段：技能清单是**懒加载**的——所以 baseRoutes 里故意不给
   /api/prompt-skills，谁在打开弹窗的路上顺手拉它，哪条用例就会被「未预演的接口」顶出来。
   另一个是 routes 按前缀匹配、先匹配的键赢，所以 /api/prompt-skills/1/optimize 必须写在
   /api/prompt-skills 前面，不然优化请求会被清单那份答复接走。 */

const SKILL = (over: Record<string, unknown> = {}) => ({
  id: 1, name: '镜头补全', note: '', kinds: ['image'], instruction: '补上景别与光影',
  language: 'auto', with_refs: true, builtin_key: 'image_default', sort: 0, created_at: '', updated_at: '',
  ...over,
});
const SKILLS = [
  SKILL(),
  SKILL({ id: 2, name: '分镜脚本', kinds: ['video'], builtin_key: 'video_default' }),
  SKILL({ id: 3, name: '电影感', builtin_key: null, with_refs: false }),
];
const skillRoutes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(),
  '/api/prompt-skill-settings': { default_image_skill: 1, default_video_skill: 2 },
  '/api/model-configs': [],
  '/api/reverse-prompt-settings': { default_model_id: null, default_instruction_id: null },
  ...over,
  '/api/prompt-skills': SKILLS,
});
const skillBtn = (screen: any) => screen.container.querySelector('.cm-skill') as HTMLButtonElement;
const undoBtn = (screen: any) => screen.container.querySelector('.cm-undo') as HTMLButtonElement | null;
const actionOf = (label: string) => get(toasts).flatMap((item) => item.actions ?? []).find((item) => item.label === label);

it('提示词右下角那颗优化图标：空提示词点不动，写一句才按得动，打开弹窗不该偷拉技能清单', async () => {
  routes(baseRoutes());
  const screen = await ready();
  expect(skillBtn(screen).disabled).toBe(true);
  // 画了这颗就得给正文留位（长提示词最后一行不许穿到图标底下），留位挂在 wrap 的类上
  expect(screen.container.querySelector('.cm-prompt-wrap')?.className).toContain('has-tools');
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一句手打的提示词' } });
  expect(skillBtn(screen).disabled).toBe(false);
  expect(http.mock.calls.some(([path]) => String(path).startsWith('/api/prompt-skills'))).toBe(false);
});

it('左键用这一族的默认技能重写、写回输入框，撤销退回原文', async () => {
  let sent: any = null;
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': (init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return { prompt: '重写后：中景、柔光', model_name: '智谱', model: 'glm-4v', degraded_refs: null };
    },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '原文一句' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('重写后：中景、柔光'));
  // 参考位默认先放被点的这张成图自己，所以第一次优化就带着它，编号是那一格自己的
  expect(sent).toEqual({
    prompt: '原文一句', kind: 'image', refs: [{ ordinal: 1, image_id: 7 }],
    // 面板上挑的生成档位现在跟着一起进优化请求：这条工作流是比例 + 百万像素
    context: '比例：1:1｜百万像素：1.4MP',
    // 这条模板上没有整组开关那颗控件，戏种只能报「不知道」，后端于是整份带资料
    scene_type: '',
  });
  const undo = actionOf('撤销');
  expect(undo).toBeTruthy();
  undo!.onClick();
  await vi.waitFor(() => expect(ta.value).toBe('原文一句'));
});

it('优化之后右下角多一颗撤销：点一下回手打那句，再点回优化版；没优化过不画它', async () => {
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': { prompt: '重写后：中景、柔光', model_name: '智谱', model: 'glm-4v', degraded_refs: null },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '原文一句' } });
  // 没被改写之前不该有这颗：平白摆一颗点了没反应的图标，不如不摆
  expect(undoBtn(screen)).toBeNull();
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(undoBtn(screen)).not.toBeNull());
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('原文一句');
  // 对调，不是丢弃：再点回优化那一版
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('重写后：中景、柔光');
});

it('连着优化两次，撤销回的还是最早手打那句；中途手改的字也丢不了', async () => {
  let n = 0;
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': () => {
      n += 1;
      return { prompt: `模型第${n}版`, model_name: '智谱', model: 'glm-4v', degraded_refs: null };
    },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '我手打的那句' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('模型第1版'));
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('模型第2版'));
  // 先等这一次优化真的收工（提示词锁松开）再点撤销：锁还按着的时候点撤销本来就不该动，
  // 这条测的是「快照记的是最早手打那句」，不是抢在锁上点一下
  await vi.waitFor(() => expect(undoBtn(screen)?.disabled).toBe(false));
  // 第二次优化不该把快照换成「模型第1版」——他要回的是自己打的那句
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('我手打的那句');
  // 存的那份是点下去那一刻现取的，所以中途手改的字在回程里还在
  await fireEvent.input(ta, { target: { value: '我手打的那句，再补一句' } });
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('模型第2版');
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('我手打的那句，再补一句');
});

it('小条上那颗撤销和框里那颗走同一条路：不会把过期那句甩回来', async () => {
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': { prompt: '重写后', model_name: '智谱', model: 'glm-4v', degraded_refs: null },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '原文' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('重写后'));
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('原文');
  // 闭包里那句 before 早就成了「当前这句」，再按小条那颗该继续对调，而不是原地不动
  actionOf('撤销')!.onClick();
  await vi.waitFor(() => expect(ta.value).toBe('重写后'));
});

it('换卡清掉的只是上一张的状态：撤销记着的那句不跨卡带过去', () => {
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  // 复位那一整块里必须有它，漏了的话换一张卡，框右下角会凭空多一颗撤销
  expect(css).toMatch(/promptTouched = false;\s*promptUndo = null;/);
});

it('参考图只送图片那一族，编号用格子自己的、不按送过去的先后重排', async () => {
  const CLIP = { id: 55, filename: '片子.mp4', path: 'D:/片子.mp4', kind: 'video', original_url: '/api/images/55/file', thumbnail_url: '/api/images/55/file', width: 400, height: 900 };
  // 一格图 + 一格视频：两格的 ordinal 都是 1，只有图片那格该进这次请求
  const wire = {
    ...TPL, media_kind: 'video', soundtracks: 0,
    reference_cells: [
      { key: '188.image', kind: 'image', ordinal: 1, label: '图片1', name: '', slot_label: '加载图像', tag: '<Picture 1>' },
      { key: '185.video', kind: 'video', ordinal: 1, label: '视频1', name: '', slot_label: 'Load Video (Upload)', tag: '<Video 1>' },
    ],
  };
  let sent: any = null;
  routes(skillRoutes({
    '/api/clone/templates': { items: [wire] },
    // 视频那一族的默认技能是 id 2
    '/api/prompt-skills/2/optimize': (init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return { prompt: '按 <Picture 1> 拍成', model_name: '智谱', model: 'glm-4v', degraded_refs: null };
    },
  }));
  // 参考位不再照来源记录摆（2026-11-29）：图片那格就是被点的这张卡（id 7），
  // 视频那格空着，自己拖一份进去——两族并排才有「只送图片那一族」可测
  (imagesApi.import as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({
    saved: [{ ...IMPORTED(55, '片子.mp4'), kind: 'video', play_url: '/api/videos/55/file', playable: true }],
    skipped: [],
  });
  const screen = await ready();
  await fireEvent.drop(screen.getByRole('button', { name: '添加参考素材' }), {
    dataTransfer: { files: [new File(['x'], '片子.mp4', { type: 'video/mp4' })] },
  });
  await vi.waitFor(() => expect(screen.getByRole('group', { name: '视频1' })).toBeTruthy());
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '照 <Picture 1> 拍' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('按 <Picture 1> 拍成'));
  // 只有图片那格进请求，编号还是它自己的 1：接口只认 image_id，把视频那格塞进去会拿错素材
  expect(sent).toEqual({
    prompt: '照 <Picture 1> 拍', kind: 'video', refs: [{ ordinal: 1, image_id: 7 }],
    context: '比例：1:1｜百万像素：1.4MP',
    scene_type: '',  // 同上：这条模板没有戏种开关
  });
});

it('技能勾了不带参考图，就不白搭那几多模态的流量', async () => {
  let sent: any = null;
  routes(skillRoutes({
    '/api/prompt-skill-settings': { default_image_skill: 3, default_video_skill: 2 },
    '/api/prompt-skills/3/optimize': (init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return { prompt: '重写后', model_name: '智谱', model: 'glm-4v', degraded_refs: null };
    },
  }));
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一句' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(sent).toBeTruthy());
  expect(sent.refs).toEqual([]);
});

it('模型把 @图片1 弄丢了就不写回，人要「仍然写入」才落进框里', async () => {
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': { prompt: '重写后一个字都没提参考', model_name: '智谱', model: 'glm-4v', degraded_refs: null },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '照 @图片1 画' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('弄丢了'))).toBe(true));
  expect(ta.value).toBe('照 @图片1 画');
  actionOf('仍然写入')!.onClick();
  await vi.waitFor(() => expect(ta.value).toBe('重写后一个字都没提参考'));
});

it('换写法不算丢：@图片1 被写成 <Picture 1> 照样直接写回，不多问一句', async () => {
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': { prompt: '按 <Picture 1> 的画面来', model_name: '智谱', model: 'glm-4v', degraded_refs: null },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '照 @图片1 画' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('按 <Picture 1> 的画面来'));
  expect(get(toasts).some((item) => item.message.includes('弄丢了'))).toBe(false);
});

it('右键那颗图标：列出这一族的技能、勾在默认那条上，点另一条就把默认值写回去', async () => {
  routes(skillRoutes());
  const screen = await ready();
  await fireEvent.contextMenu(skillBtn(screen));
  const menu = await screen.findByRole('menu');
  const labels = [...menu.querySelectorAll('[role="menuitem"] span:first-child')].map((node) => node.textContent);
  // 只有图片那一族的两条，视频那条不许混进来
  // 顶上那行灰标题按标注删了；当前用的那条不画勾，靠文字高亮认（active）
  expect(labels).toEqual(['镜头补全', '电影感', '技能设置…']);
  expect([...menu.querySelectorAll('[role="menuitem"].active')].map((node) => node.textContent)).toEqual(['镜头补全']);
  await fireEvent.click(screen.getByRole('menuitem', { name: '电影感' }));
  await vi.waitFor(() => expect(
    http.mock.calls.some(([path, init]) => path === '/api/prompt-skill-settings' && (init as RequestInit)?.method === 'PUT'),
  ).toBe(true));
  const put = http.mock.calls.find(([path, init]) => path === '/api/prompt-skill-settings' && (init as RequestInit)?.method === 'PUT');
  expect(JSON.parse(String(put?.[1]?.body))).toEqual({ default_image_skill: 3, default_video_skill: 2 });
});

it('清单还在路上时右键：菜单不许先开半截，等清单回来一次给全', async () => {
  // ContextMenu 有个实测出来的毛病（Svelte 5.57）：菜单开着的时候往 items 里追加条目，新条目
  // 的 DOM 出不来。所以右键必须先拿到清单再画菜单——这条钉的是那个顺序，倒了就只剩两行。
  let settle: (value: unknown) => void = () => {};
  const gate = new Promise((resolve) => { settle = resolve; });
  routes({ ...skillRoutes(), '/api/prompt-skills': () => gate });
  const screen = await ready();
  await fireEvent.contextMenu(skillBtn(screen));
  await tick();
  expect(screen.queryByRole('menu')).toBeNull();
  settle(SKILLS);
  const menu = await screen.findByRole('menu');
  expect([...menu.querySelectorAll('[role="menuitem"] span:first-child')].map((node) => node.textContent))
    .toEqual(['镜头补全', '电影感', '技能设置…']);
});

it('右键菜单里的「技能设置」开的是技能弹窗，脚下一句报的是反推那份模型', async () => {
  routes({
    ...skillRoutes(),
    '/api/model-configs': [
      { id: 3, name: '智谱', base_url: 'https://api.example.com', model: 'glm-4v', timeout: 60, provider: null, has_api_key: true, key_persistence: 'encrypted' },
    ],
    '/api/reverse-prompt-settings': { default_model_id: 3, default_instruction_id: null },
  });
  const screen = await ready();
  await fireEvent.contextMenu(skillBtn(screen));
  await fireEvent.click(await screen.findByRole('menuitem', { name: '技能设置…' }));
  const dialog = await screen.findByRole('dialog', { name: '提示词优化技能' });
  expect(dialog.textContent).toContain('镜头补全');
  expect(dialog.textContent).toContain('智谱 · glm-4v');
});

it('Esc 先收技能弹窗，第二下才收掉再次创作整层', async () => {
  const onClose = vi.fn();
  routes(skillRoutes());
  const screen = await ready({ onClose });
  await fireEvent.contextMenu(skillBtn(screen));
  await fireEvent.click(await screen.findByRole('menuitem', { name: '技能设置…' }));
  await screen.findByRole('dialog', { name: '提示词优化技能' });
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '提示词优化技能' })).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

it('音频工作流不画这颗优化图标：台词重写一遍等于换个人说话', async () => {
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [TTS] } });
  const screen = await ready({ image: AUDIO });
  expect(screen.container.querySelector('.cm-skill')).toBeNull();
  // 那一排还在，只是只剩左边那颗「载入内置提示词」：留位挂在整排上，不挂在具体哪颗上
  const tools = screen.container.querySelector('.cm-prompt-tools');
  expect(tools, '音频那条工作流有内置提示词，载入那颗照旧要出现').not.toBeNull();
  expect(tools?.querySelector('.cm-wand')).not.toBeNull();
  // 中英互译和它是同进同退的：念出来的台词翻成另一种语言，等于换个人说话
  expect(screen.container.querySelector('.cm-translate')).toBeNull();
  expect(screen.container.querySelector('.cm-prompt-wrap')?.className).toContain('has-tools');
});

it('那一排一颗都不画时不留那块位：音频空态高度不被图片族带着涨', async () => {
  routes({ ...audioRoutes(), '/api/clone/templates': { items: [{ ...TTS, default_prompt: '' }] } });
  const screen = await ready({ image: AUDIO });
  expect(screen.container.querySelector('.cm-prompt-tools')).toBeNull();
  expect(screen.container.querySelector('.cm-prompt-wrap')?.className).not.toContain('has-tools');
});

it('模型只回壳、没配模型那类 detail 原样报出来，不另挑一句官话', async () => {
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': () => {
      throw Object.assign(new Error('422'), { detail: '还没配好模型：先在设置的「反推提示词」里加一家服务商并选一个默认模型' });
    },
  }));
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一句' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(
    get(toasts).some((item) => item.message.includes('先在设置的「反推提示词」里')),
  ).toBe(true));
});

it('那颗图标的版面：让开拉高手柄、命中区 24、清单只在点它时才拉', () => {
  const css = readFileSync('src/components/CloneModal.svelte', 'utf8');
  expect(css).toMatch(/\.cm-prompt-grip \{\s*position: absolute; right: 4px; bottom: 4px; z-index: 3;\s*width: 14px; height: 14px/);
  expect(css).toMatch(/\.cm-prompt-tools \{[^}]*right: 24px; bottom: 4px; z-index: 4;[^}]*display: flex/);
  // 三颗共用一条：命中区 24、裸图标（静止/悬停/聚焦都不画框、不铺底、不毛玻璃）
  const base = css.slice(css.indexOf('.cm-prompt-tools > button {'), css.indexOf('.cm-prompt-tools > button:hover'));
  expect(base).toMatch(/width: 24px; height: 24px/);
  expect(base).toMatch(/border: 0; background: none;/);
  expect(base).not.toMatch(/border-radius|backdrop-filter|1px solid/);
  // 键盘也得够得着：半透明那颗在 :focus-visible 下和 hover 一样亮起来
  expect(css).toMatch(/\.cm-prompt-tools > button:hover, \.cm-prompt-tools > button:focus-visible/);
  // 灰掉的那颗滑过去不许亮起来：:disabled 和悬停同权重，靠写在悬停之后压住
  const disabledAt = css.indexOf('.cm-prompt-tools > button:disabled');
  expect(disabledAt).toBeGreaterThan(css.indexOf('.cm-prompt-tools > button:hover'));
  expect(css.slice(disabledAt, disabledAt + 90)).toMatch(/opacity: \.28; cursor: default;/);
  const rowStates = css.slice(disabledAt).match(/\.cm-prompt-tools > button:disabled[^}]*\}|\.cm-prompt-tools > button\.is-busy \{[^}]*\}/g)?.join("") ?? "";
  expect(rowStates).not.toMatch(/border-color|background:|border-radius/);
  // 只有两处会拉清单：点左键、点右键。别混进打开弹窗的那条路
  expect(css.match(/loadPromptSkills\(\)/g)?.length).toBe(2);
  expect(css).toMatch(/\{#if skillKind\}/);
});

/* ── 提示词框那颗中英互译（2026-11-18 苏醒）───────────────────────────────────
   三下点法是他点名要的：翻 → 回原文 → 重新翻。下面钉的就是这三下各发了什么请求、
   翻译期间那把锁怎么落，以及「译文把结构弄丢了就不写回」这道护栏。 */
const translateBtn = (screen: any) => screen.container.querySelector('.cm-translate') as HTMLButtonElement;
const TRANSLATED = {
  text: 'A woman walks into the rain.', source_language: 'zh', target_language: 'en',
  model_name: '魔搭', model: 'deepseek',
};
const translateCalls = () => http.mock.calls.filter(([path]) => String(path) === '/api/translate-prompt');
/** 翻译收工的信号就是那颗不亮进度了：等它比等输入框更靠后，不会抢在 finally 之前点下去 */
const translateIdle = (screen: any) => vi.waitFor(() => expect(translateBtn(screen).getAttribute('aria-busy')).toBe('false'));

it('中英互译那颗紧贴在优化左侧：空提示词点不动，悬停按现在这句的主体语言说方向', async () => {
  routes(skillRoutes());
  const screen = await ready();
  const btn = translateBtn(screen);
  expect(btn.disabled).toBe(true);
  // 一条 flex 行，DOM 顺序就是左右顺序：载入内置、撤销（被改写过才有）、翻译、优化
  expect([...screen.container.querySelectorAll('.cm-prompt-tools > button')]
    .map((el) => el.className.split(' ')[0])).toEqual(['cm-wand', 'cm-translate', 'cm-skill']);
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '一个女人在雨里慢慢往前走' } });
  expect(translateBtn(screen).disabled).toBe(false);
  expect(translateBtn(screen).title).toContain('译成英文');
  // 换成英文正文，方向跟着反过来：不用人先想「我现在要点的是往哪边翻」
  await fireEvent.input(ta, { target: { value: 'A woman walks slowly in the rain' } });
  expect(translateBtn(screen).title).toContain('译成中文');
  // 悬停里那句口径是给「会不会顺手改我写的东西」这个回答的
  expect(translateBtn(screen).title).toContain('照抄');
});

it('第一下翻成英文写回、第二下回原文不再花一次调用、第三下真的一次重新翻', async () => {
  let n = 0;
  routes(skillRoutes({
    '/api/translate-prompt': () => {
      n += 1;
      return { ...TRANSLATED, text: `译文第${n}版` };
    },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '一个女人在雨里走' } });
  await fireEvent.click(translateBtn(screen));
  await translateIdle(screen);
  expect(ta.value).toBe('译文第1版');
  expect(translateCalls().length).toBe(1);
  // 请求体里只有正文：方向、技能、参考图一概不送，翻出来的东西才对得上「不多加其他的内容」
  expect(JSON.parse(String(translateCalls()[0][1]?.body))).toEqual({ text: '一个女人在雨里走' });
  expect(translateBtn(screen).getAttribute('aria-label')).toBe('换回翻译前的原文');
  // 第二下：回原文，一次请求都不该再发
  await fireEvent.click(translateBtn(screen));
  expect(ta.value).toBe('一个女人在雨里走');
  expect(translateCalls().length).toBe(1);
  // 第三下：真翻。读缓存等于把「译文第1版」扣在可能被改过的这句上
  await fireEvent.click(translateBtn(screen));
  await translateIdle(screen);
  expect(ta.value).toBe('译文第2版');
  expect(translateCalls().length).toBe(2);
});

it('翻译中那一句锁住、那颗亮着；再点一下是取消，不发第二次请求', async () => {
  routes(skillRoutes({
    '/api/translate-prompt': (init?: RequestInit) => new Promise((_resolve, reject) => {
      // 照 fetch 的样子来：信号一响就抛 AbortError，界面靠这个名区分「取消」和「失败」
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }),
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '一个女人在雨里走' } });
  await fireEvent.click(translateBtn(screen));
  await vi.waitFor(() => expect(translateBtn(screen).getAttribute('aria-busy')).toBe('true'));
  expect(ta.readOnly).toBe(true);
  expect(promptWrap(screen).className).toContain('is-locked');
  expect(ta.title).toContain('正在翻译');
  // 取消入口自己不能被这把锁按住
  expect(translateBtn(screen).disabled).toBe(false);
  // 优化那颗在翻译期间按不动：同一次不该有两句等着写回这个框
  expect(skillBtn(screen).disabled).toBe(true);
  await fireEvent.click(translateBtn(screen));
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已取消这次翻译'))).toBe(true));
  expect(translateCalls().length).toBe(1);
  expect(ta.value).toBe('一个女人在雨里走');
  expect(ta.readOnly).toBe(false);
  expect(translateBtn(screen).getAttribute('aria-label')).toBe('把提示词译成英文');
});

it('译文把段名弄丢了就不写回，仍然写入才落进框里', async () => {
  routes(skillRoutes({
    '/api/translate-prompt': {
      ...TRANSLATED,
      text: 'subject_definitions:\nSummary 段：\nA woman walks into the rain',
    },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: 'subject_definitions:\nsummary:\n一个女人在雨里走' } });
  await fireEvent.click(translateBtn(screen));
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('弄丢了'))).toBe(true));
  // summary: 是本地工作流往节点里填词的键，译成「Summary 段」那一格就吃不到东西，默认不写
  expect(get(toasts).some((item) => item.message.includes('summary:'))).toBe(true);
  expect(ta.value).toBe('subject_definitions:\nsummary:\n一个女人在雨里走');
  actionOf('仍然写入')!.onClick();
  await vi.waitFor(() => expect(ta.value).toBe('subject_definitions:\nSummary 段：\nA woman walks into the rain'));
  expect(translateBtn(screen).getAttribute('aria-label')).toBe('换回翻译前的原文');
});

it('模型原样退回来时不写回，也不多一颗点了没反应的「换回原文」', async () => {
  routes(skillRoutes({ '/api/translate-prompt': { ...TRANSLATED, text: '一个女人在雨里走' } }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '一个女人在雨里走' } });
  await fireEvent.click(translateBtn(screen));
  await translateIdle(screen);
  expect(ta.value).toBe('一个女人在雨里走');
  expect(get(toasts).some((item) => item.message.includes('一句都没翻'))).toBe(true);
  expect(translateBtn(screen).getAttribute('aria-label')).toBe('把提示词译成英文');
});

it('换回原文时手上这一版交给撤销那颗保管：来回切不丢字', async () => {
  routes(skillRoutes({ '/api/translate-prompt': TRANSLATED }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '一个女人在雨里走' } });
  await fireEvent.click(translateBtn(screen));
  await translateIdle(screen);
  // 译文回来之后先手改一笔，再点回原文：改的那几个字不该在路上掉
  await fireEvent.input(ta, { target: { value: 'A woman walks into the rain, at dusk' } });
  await fireEvent.click(translateBtn(screen));
  expect(ta.value).toBe('一个女人在雨里走');
  // 手上那版被撤销那颗接住了，点一下还能回到改过的译文
  expect(undoBtn(screen)).not.toBeNull();
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('A woman walks into the rain, at dusk');
});

it('按技能重写把译文快照作废：不多一颗「换回原文」，下一颗翻的是重写那句', async () => {
  routes(skillRoutes({
    // 回一句「译:＋送来的正文」，这样能一眼看出第二下翻的到底是哪一句
    '/api/translate-prompt': (init?: RequestInit) => ({
      ...TRANSLATED, text: '译:' + JSON.parse(String(init?.body)).text,
    }),
    '/api/prompt-skills/1/optimize': { prompt: '重写后：中景、柔光', model_name: '智谱', model: 'glm-4v', degraded_refs: null },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '一个女人在雨里走' } });
  await fireEvent.click(translateBtn(screen));
  await translateIdle(screen);
  expect(ta.value).toBe('译:一个女人在雨里走');
  expect(translateBtn(screen).getAttribute('aria-label')).toBe('换回翻译前的原文');
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('重写后：中景、柔光'));
  // 快照要是留着，下一颗「换回原文」会把译文底下那句甩进来，三句搅成一团
  expect(translateBtn(screen).getAttribute('aria-label')).toContain('把提示词译成');
  await fireEvent.click(translateBtn(screen));
  await translateIdle(screen);
  expect(ta.value).toBe('译:重写后：中景、柔光');
  expect(translateCalls().length).toBe(2);
});

it('优化过再翻译：换回原文不许把更早那份手打的顶掉（译文随时能重翻，手打的回不来）', async () => {
  routes(skillRoutes({
    '/api/translate-prompt': TRANSLATED,
    '/api/prompt-skills/1/optimize': { prompt: '重写后：中景、柔光', model_name: '智谱', model: 'glm-4v', degraded_refs: null },
  }));
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '我手打的那句' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('重写后：中景、柔光'));
  await fireEvent.click(translateBtn(screen));
  await translateIdle(screen);
  expect(ta.value).toBe('A woman walks into the rain.');
  await fireEvent.click(translateBtn(screen));
  expect(ta.value).toBe('重写后：中景、柔光');
  // 手上没被改过，就不该把「我手打的那句」挤掉：撤销那颗还要能回到它
  await fireEvent.click(undoBtn(screen)!);
  expect(ta.value).toBe('我手打的那句');
});

it('后端那句「还没配好模型」原样报出来，不另挑一句官话', async () => {
  routes(skillRoutes({
    '/api/translate-prompt': () => {
      throw Object.assign(new Error('422'), { detail: '还没配好模型：先在设置的「反推提示词」里加一家服务商并选一个默认模型' });
    },
  }));
  const screen = await ready();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一句' } });
  await fireEvent.click(translateBtn(screen));
  await vi.waitFor(() => expect(
    get(toasts).some((item) => item.message.includes('先在设置的「反推提示词」里')),
  ).toBe(true));
});

/* ── 遮罩编辑 ──────────────────────────────────────────────────────────────
   带遮罩的工作流（后端按 MASK 输出检测到，槽位上就是 mask: "alpha"）会改掉左栏那张大图：
   摆的是「那一格里的参考图」而不是被点的卡，左上角多一颗入口。下面几条钉的就是这次改动
   真正会碰坏的地方：大图归属、空态、提示词留空变成一个模式、编辑层的键盘边界。 */
const MASK_TPL = {
  ...TPL,
  name: '单图局部重绘',
  slots: [
    {
      kind: 'prompt', node: '582', input: 'prompt', label: '完整提示词',
      allow_empty: true, empty_hint: '提示词留空＝把涂出来的地方去掉，别的地方不动',
    },
    { kind: 'image', node: '543', input: 'image', label: '加载图像', mask: 'alpha' },
  ],
};
const maskRoutes = (over: Record<string, unknown> = {}) => routes({ ...baseRoutes(), '/api/clone/templates': { items: [MASK_TPL] }, ...over });
const heroImg = (screen: any) => screen.container.querySelector('.cm-mask-hero img.cm-hero') as HTMLImageElement | null;
const maskEditor = (screen: any) => screen.queryByRole('dialog', { name: '编辑图片1的遮罩' });

it('能吃遮罩的工作流：大图摆那一格的参考图，左上角给一颗「画遮罩」；普通模板没这颗', async () => {
  maskRoutes();
  const screen = await ready();
  const enter = screen.getByRole('button', { name: /画遮罩/ });
  expect((enter as HTMLButtonElement).disabled).toBe(false);
  // 大图是那一格里的图（默认就是被点的这张），不是另一份
  expect(heroImg(screen)?.getAttribute('src')).toContain('/api/images/7/file');
  cleanup();
  routes(baseRoutes());
  const plain = await ready();
  expect(plain.queryByRole('button', { name: /画遮罩/ })).toBeNull();
  expect(plain.container.querySelector('.cm-mask-hero')).toBeNull();
});

it('有来源记录也不改这一格：大图与「图片1」都是被点的这张卡，不是它当初的底图', async () => {
  // 苏醒 2026-11-29 照的就是这一处：SeekX_MaskEdit_00083 的来源记着它的底图 角色资产_00002，
  // 于是点开这张成图，左边大图和「图片1」摆的都是那张底图，连文件名和尺寸都报的是底图的。
  maskRoutes({
    '/api/clone/sources/7': {
      references: [{ ...REF_A, slot: '543.image' }],
      template_id: 1, source_image_id: 7, dropped: 0, origin: 'db',
    },
  });
  const screen = await ready();
  expect(heroImg(screen)?.getAttribute('src')).toContain('/api/images/7/file');
  expect(heroImg(screen)?.getAttribute('alt')).toBe('source.png');
  expect(screen.getByTitle(/^加载图像｜source\.png$/)).toBeTruthy();
  expect(screen.queryByTitle(/^加载图像｜甲\.png$/)).toBeNull();
  expect(document.querySelector('.cm-hero-name')?.textContent).toBe('source.png');
  // 尺寸跟着这一格摆的那一份报：被点这张是 800×600，来源那张是 512×512
  expect(document.querySelector('.cm-hero-dims')?.textContent ?? '').toContain('800×600');
});

it('那一格还空着：入口点不动，并且说清要先放一张图', async () => {
  maskRoutes();
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: '移除图片1' }));
  const enter = screen.getByRole('button', { name: /画遮罩/ }) as HTMLButtonElement;
  expect(enter.disabled).toBe(true);
  await fireEvent.click(enter);
  expect(maskEditor(screen)).toBeNull();
  expect(screen.getByText(/还空着，先放一张图才能画遮罩/)).toBeTruthy();
});

it('点「画遮罩」打开编辑层：Esc 第一下只退编辑层，再次创作那层还在', async () => {
  maskRoutes();
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: /画遮罩/ }));
  expect(maskEditor(screen)).toBeTruthy();
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(maskEditor(screen)).toBeNull();
  expect(screen.queryByRole('dialog', { name: '再次创作' })).toBeTruthy();
});

it('提示词留空是这条工作流的一个模式：空着也能生成，底下那行说清留空会干什么', async () => {
  let submitted: Record<string, unknown> | null = null;
  maskRoutes({
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  const generate = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
  expect(generate.disabled).toBe(false);
  expect(screen.getByText(/提示词留空＝把涂出来的地方去掉/)).toBeTruthy();
  await fireEvent.click(generate);
  await tick();
  // 一张遮罩都没画就不许凭空多出 masks 键：老请求体保持一字不差
  expect(submitted).toMatchObject({ template_id: 1, prompt: '' });
  expect(submitted && 'masks' in submitted).toBe(false);
  // 没画范围＝整张按提示词走，这跟用户点进来的预期差很远，必须先说一句
  expect(get(toasts).some((item) => item.message.includes('没画遮罩'))).toBe(true);
});

it('提示词一写，那一行从「留空＝移除」换成「局部重绘 · 只改涂出来的地方」', async () => {
  maskRoutes();
  const screen = await ready();
  expect(screen.getByText(/提示词留空＝把涂出来的地方去掉/)).toBeTruthy();
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '把外套换成皮衣' } });
  expect(screen.getByText('局部重绘 · 只改涂出来的地方')).toBeTruthy();
  expect(screen.queryByText(/提示词留空＝/)).toBeNull();
});

it('编辑层是盖住整块弹窗的一层，不是挤在左栏里的一块', () => {
  const src = readFileSync('src/components/MaskEditor.svelte', 'utf8');
  const blk = (sel: string) => {
    const at = src.indexOf(sel);
    expect(at, sel).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf('}', at));
  };
  const me = blk('.me {');
  expect(me).toMatch(/position:\s*absolute/);
  expect(me).toMatch(/inset:\s*0/);
  // 数值本身不在这里钉：它要跟 .cm-dock / .cm-actions 比大小才知道够不够，
  // 那套比较钉在 mask-editor.test.ts 的「遮罩编辑层的层序」里，这里只确认它自己有 z-index。
  expect(/z-index:\s*\d+/.test(me), '.me 不写 z-index 就盖不住弹窗那条 sticky 底栏').toBe(true);
  // 挂在 .cm-backdrop 的孩子位上（.cm-panel 的兄弟）：挂进面板就会被圆角和内边距切出一条缝
  const modal = readFileSync('src/components/CloneModal.svelte', 'utf8');
  expect(modal).toMatch(/<\/div>\s*\{#if maskOpen && maskCell\}/);
  // 叠层不许吃鼠标：画布上的手势归 MaskEditor，参考图那层不该抢
  const tint = (() => {
    const at = modal.indexOf('.cm-mask-tint {');
    return modal.slice(at, modal.indexOf('}', at));
  })();
  expect(tint).toMatch(/pointer-events:\s*none/);
  // 角标不许写裸 hex：色只从 token 走
  const flag = (() => {
    const at = modal.indexOf('.cm-mask-flag {');
    return modal.slice(at, modal.indexOf('}', at));
  })();
  expect(flag).toMatch(/background:\s*var\(--accent\)/);
  expect(flag).not.toMatch(/#[0-9a-fA-F]{3,6}/);
});

/* ── 提示词锁（2026-11-16 苏醒：「提示词在优化状态和生成状态的时候，应该暗下去，不能修改」）────
   两个状态合成一把锁：优化回来会把刚敲的冲掉，生成中改的字和提交出去的那一份不是同一份。
   锁的是那一句提示词本身（readonly + 压暗），不是整块面板——取消这一手必须一直点得动。 */
const promptBox = (screen: any) => screen.getByLabelText('提示词') as HTMLTextAreaElement;
const promptWrap = (screen: any) => screen.container.querySelector('.cm-prompt-wrap') as HTMLElement;
const wandBtn = (screen: any) => screen.container.querySelector('.cm-wand') as HTMLButtonElement;

it('生成中：提示词只读并压暗，那颗载入内置提示词的图标跟着锁住', async () => {
  routes(baseRoutes());
  const screen = await ready();
  // 提示词空着的时候那颗「载入工作流内置提示词」才画得出来，所以这一条不先打字：
  // 先趁没生成确认它点得动，再锁它
  expect(wandBtn(screen)).not.toBeNull();
  expect(wandBtn(screen).disabled).toBe(false);
  expect(promptBox(screen).readOnly).toBe(false);
  expect(promptWrap(screen).className).not.toContain('is-locked');
  applyCloneProgress({ ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'running', running: true, template_id: 1, image_ids: [] });
  await tick();
  expect(promptBox(screen).readOnly).toBe(true);
  expect(promptWrap(screen).className).toContain('is-locked');
  expect(wandBtn(screen).disabled).toBe(true);
  expect(promptBox(screen).title).toContain('正在生成');
  // readonly 而不是 disabled：还要能连上焦、选中、把这一句复制走
  expect(promptBox(screen).disabled).toBe(false);
});

it('生成中那颗技能图标一起禁用：它会改写这一句，不是取消入口', async () => {
  routes(baseRoutes());
  const screen = await ready();
  // 框里已有字、没在生成：这颗点得动
  await fireEvent.input(promptBox(screen), { target: { value: '一句手打的提示词' } });
  expect(skillBtn(screen).disabled).toBe(false);
  applyCloneProgress({ ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'running', running: true, template_id: 1, image_ids: [] });
  await tick();
  expect(skillBtn(screen).disabled).toBe(true);
});

it('生成结束提示词回到可改，锁不会留在框上', async () => {
  routes(baseRoutes());
  const screen = await ready();
  applyCloneProgress({ ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'running', running: true, template_id: 1, image_ids: [] });
  await tick();
  expect(promptBox(screen).readOnly).toBe(true);
  applyCloneProgress({ ...EMPTY_CLONE_JOB, active: false, job_id: 'j1', state: 'done', running: false, template_id: 1, image_ids: [] });
  await tick();
  expect(promptBox(screen).readOnly).toBe(false);
  expect(promptWrap(screen).className).not.toContain('is-locked');
});

it('优化中：提示词只读并压暗，那颗优化图标仍点得动——它是唯一的取消入口', async () => {
  let release: (v: unknown) => void = () => {};
  routes(skillRoutes({
    '/api/prompt-skills/1/optimize': () => new Promise((resolve) => { release = resolve; }),
  }));
  const screen = await ready();
  const ta = promptBox(screen);
  await fireEvent.input(ta, { target: { value: '一句手打的提示词' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.readOnly).toBe(true));
  expect(promptWrap(screen).className).toContain('is-locked');
  expect(ta.title).toContain('正在按技能优化');
  expect(skillBtn(screen).disabled).toBe(false);
  expect(skillBtn(screen).getAttribute('aria-busy')).toBe('true');
  release({ prompt: '重写后：中景、柔光', model_name: '智谱', model: 'glm-4v', degraded_refs: null });
  await vi.waitFor(() => expect(ta.readOnly).toBe(false));
  expect(ta.value).toBe('重写后：中景、柔光');
  expect(promptWrap(screen).className).not.toContain('is-locked');
});

it('遮罩编辑层的工具条全是文字按钮，命中高度走控件档，不靠悬停才现形', () => {
  const src = readFileSync('src/components/MaskEditor.svelte', 'utf8');
  const at = src.indexOf('.me-btn {');
  const btn = src.slice(at, src.indexOf('}', at));
  expect(btn).toMatch(/height:\s*var\(--ctl-sm\)/);
  expect(parseFloat(/min-width:\s*(\d+)px/.exec(btn)?.[1] ?? '0')).toBeGreaterThanOrEqual(24);
  expect(src).toMatch(/画笔/);
  expect(src).toMatch(/橡皮/);
  expect(src).toMatch(/撤销/);
});

// 2026-11-17 苏醒：「闪寻图片生成工作流不能真的自定义宽高吗？」——比例菜单里有这一档，
// 以下板却只有百万像素，那两个像素输入既不在槽位里也没处填，选了就等于提交工作流里那对 32×1024。
const CUSTOM_TPL = {
  ...TPL,
  slots: [
    { kind: 'prompt', node: '582', input: 'prompt', label: '完整提示词' },
    { kind: 'image', node: '543', input: 'image', label: '人物参考' },
    { kind: 'select', node: '584', input: '比例', label: '比例',
      options: ['原始比例', '16:9', '自定义宽高'], value: '原始比例' },
    { kind: 'number', node: '584', input: '百万像素', label: '分辨率', value: 2, min: 0.2, max: 50,
      step: 0.1, multiple: 32, show_when: { input: '比例', not_equals: '自定义宽高' } },
    { kind: 'number', node: '584', input: '自定宽度', label: '宽度', unit: 'px', value: 1024,
      min: 8, max: 10240, step: 1, multiple: 32, show_when: { input: '比例', equals: '自定义宽高' } },
    { kind: 'number', node: '584', input: '自定高度', label: '高度', unit: 'px', value: 1024,
      min: 8, max: 10240, step: 1, multiple: 32, show_when: { input: '比例', equals: '自定义宽高' } },
  ],
};

it('选「自定义宽高」就把宽高两个框换进来、百万像素换出去，填的数真进提交里', async () => {
  let submitted: Record<string, unknown> | null = null;
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [CUSTOM_TPL] },
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  // 没选这一档之前：宽高两个框不该占地方，百万像素在
  expect(screen.queryByLabelText('宽度')).toBeNull();
  expect(within(pop).getByLabelText('分辨率')).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: '自定义宽高' }));
  const width = screen.getByLabelText('宽度') as HTMLInputElement;
  const height = screen.getByLabelText('高度') as HTMLInputElement;
  expect(within(pop).queryByLabelText('分辨率')).toBeNull();
  // 没有档位可点：像素的档因模型而异，后端没点名就不给（那两张通用表会筛出一个「8」）
  expect(pop.querySelector('[aria-label="分辨率档位"]')).toBeNull();

  // 报的是节点真会出的尺寸：1500 按 32 对齐是 1504
  await fireEvent.input(width, { target: { value: '1500' } });
  await fireEvent.input(height, { target: { value: '1080' } });
  // 同一句话在文件名旁边也有一份（hero 那格），所以只在面板这一层里找
  const sizeLine = await within(pop).findByTitle('按当前比例与分辨率，这一趟会出这么大的图');
  expect(sizeLine.textContent).toContain('1504×1088');
  expect(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }).textContent)
    .toContain('自定义宽高 / 1504×1088');

  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '换一套衣服' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await tick();
  expect(submitted).toMatchObject({
    controls: { '584.比例': '自定义宽高', '584.自定宽度': 1500, '584.自定高度': 1080 },
  });
  // 藏起来的百万像素仍然跟着提交，这是故意的：面板留着那份数，用户换回 16:9 时他挑过的
  // 分辨率才还在（隐藏 ≠ 清空）。而节点在这一档本就不看它，写进去不改变出图，
  // 反而让存下来的工作流正文与面板上看到的一致。真正不许的是让它出现在面板上。
  const sent = (submitted ?? {}) as unknown as { controls?: Record<string, unknown> };
  expect(sent.controls?.['584.百万像素']).toBe(2);
});

it('戏种默认文戏＝不加载 lora：武打速度不出现；切到武戏才出来，量程只认工作流写的 1–6 档', async () => {
  routes({ ...videoRoutes(), '/api/clone/templates': { items: [H3_DRAMA] } });
  const screen = await ready({ image: VIDEO_CARD });
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  const pill = () => screen.getByRole('button', { name: /^(画面参数|音频参数)$/ });
  expect(pop.textContent).toContain('戏种');
  // 文戏：这台 Lora 管理器四颗全灭，那一档根本没有东西可调
  expect(screen.queryByLabelText('武打速度滑块')).toBeNull();
  expect(pill().textContent).toContain('文戏');
  expect(pill().textContent).not.toContain('档');

  await fireEvent.click(within(pop).getByRole('button', { name: '武戏' }));
  const slider = screen.getByLabelText('武打速度滑块') as HTMLInputElement;
  // 量程只吃槽位自己写的 1/6，不像时长那样套一层 3–15 秒的常识
  expect([slider.min, slider.max, slider.step]).toEqual(['1', '6', '1']);
  expect(slider.value).toBe('3');
  slider.value = '5';
  await fireEvent.input(slider);
  await tick();
  expect((screen.getByLabelText('武打速度') as HTMLInputElement).value).toBe('5');
  expect(pop.querySelector('.cm-slide-unit')?.textContent).toBe('档');
  // 点名的滑块不再配档位按钮：整段都拖得到，摆六颗反而像只有这六档
  expect(pop.querySelector('[aria-label="武打速度档位"]')).toBeNull();
  expect(pill().textContent).toContain('武戏 / 5档');

  // 换回文戏：速度当场退场，胶囊也不再报那一档（报出去就是谎报参数）
  await fireEvent.click(within(pop).getByRole('button', { name: '文戏' }));
  expect(screen.queryByLabelText('武打速度滑块')).toBeNull();
  expect(pill().textContent).not.toContain('档');
});

it('优化请求把戏种和武打速度一起送过去：技能正文才知道该写文戏还是武戏', async () => {
  // 「闪寻视频生成H3优化」那条技能写得再细，模型也只看得见这段文字——
  // 面板上挑的戏种不跟着发过去，它就只能文戏武戏各写一半，或者干脆猜。
  const sent: any[] = [];
  routes(skillRoutes({
    ...videoRoutes(),
    '/api/clone/templates': { items: [H3_DRAMA] },
    '/api/prompt-skills/2/optimize': (init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return { prompt: 'REWRITTEN', model_name: '智谱', model: 'glm-4v', degraded_refs: null };
    },
  }));
  const screen = await ready({ image: VIDEO_CARD });
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '两个人在雨里说话' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(sent.length).toBe(1));
  // 文戏：那颗被隐藏的武打速度不许混进去，报了就等于叫模型按武戏写
  expect(sent[0].context).toBe('比例：16:9｜戏种：文戏');
  // 同一件事还得再给一个机器读得懂的字段：面板上那两个字是给人看的标签，
  // 后端要靠它决定这次带不带武戏资料，靠抓字面失手只会悄悄退回整份塞。
  expect(sent[0].scene_type).toBe('drama');

  // 切武戏、拖到 5 档再优化一次：那一档得跟着走，节拍密度全靠它
  await fireEvent.click(screen.getByRole('button', { name: /^(画面参数|音频参数)$/ }));
  const pop = await screen.findByRole('dialog', { name: /^(画面参数|音频参数)$/ });
  await fireEvent.click(within(pop).getByRole('button', { name: '武戏' }));
  const slider = screen.getByLabelText('武打速度滑块') as HTMLInputElement;
  slider.value = '5';
  await fireEvent.input(slider);
  await tick();
  await fireEvent.input(ta, { target: { value: '两个人在雨里打起来' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(sent.length).toBe(2));
  expect(sent[1].context).toBe('比例：16:9｜戏种：武戏｜武打速度：5档');
  expect(sent[1].scene_type).toBe('combat');
});

it('少带了资料，小条上说的是真原因：文戏不带武戏资料，不写「超出参考预算」', async () => {
  // 「丢了要看得见」之外还有半句：理由得是真的。写成预算不够，
  // 人会去压缩提示词，而那三帧武戏资料本来就不该出现在文戏里。
  routes(skillRoutes({
    ...videoRoutes(),
    '/api/clone/templates': { items: [H3_DRAMA] },
    '/api/prompt-skills/2/optimize': {
      prompt: '重写后：中景、两个人在雨里说话',
      model_name: '智谱',
      model: 'glm-4v',
      degraded_refs: null,
      omitted_refs: {
        paths: [
          'references/combat-beats.md',
          'references/combat-impact.md',
          'references/combat-moves.md',
        ],
        reason: '本次是文戏，3 份武戏资料没有带上',
      },
    },
  }));
  const screen = await ready({ image: VIDEO_CARD });
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '两个人在雨里说话' } });
  await fireEvent.click(skillBtn(screen));
  await vi.waitFor(() => expect(ta.value).toBe('重写后：中景、两个人在雨里说话'));
  const said = get(toasts).map((item) => item.message).join('｜');
  expect(said).toContain('本次是文戏，3 份武戏资料没有带上');
  expect(said).not.toContain('预算');
});

/* ── 「最大采样尺寸」那颗滑块 ────────────────────────────────────────────────────────
   2026-11-24 苏醒：「闪寻局部编辑工作流的最大采样尺寸，我想做成滑块的样式，最小1024到
   最大3840，默认2560。滑块样式看图二的。」——就是时长、武打速度已经在用的那一套。
   随包槽位点名要滑块之后，这里钉的是这颗自己的三件事：量程与默认值照点名的数、
   没单位不许补一个「秒」（那条 fallback 是给时长留的）、滑块进来就把档位按钮和
   「自定义」那一行换掉（同一件事不给两个入口）。 */
const SAMPLE_TPL = {
  ...TPL,
  name: '闪寻局部编辑',
  slots: [
    { kind: 'prompt', node: '582', input: 'prompt', label: '完整提示词' },
    { kind: 'image', node: '543', input: 'image', label: '要改的那张' },
    { kind: 'number', node: '288', input: '值', label: '最大采样尺寸',
      min: 1024, max: 3840, step: 128, value: 2560, slider: true },
  ],
};

it('最大采样尺寸画成滑块：1024–3840、默认 2560，拖到最右就是 3840，档位与「自定义」都退场', async () => {
  let submitted: Record<string, unknown> | null = null;
  routes({
    ...baseRoutes(),
    '/api/clone/templates': { items: [SAMPLE_TPL] },
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  const pop = await openParams(screen);
  const slider = screen.getByLabelText('最大采样尺寸滑块') as HTMLInputElement;
  expect([slider.min, slider.max, slider.step]).toEqual(['1024', '3840', '128']);
  expect(slider.value).toBe('2560');
  expect(pop.querySelector('.cm-slide-unit')?.textContent).toBe('');
  expect(pop.querySelector('[aria-label="最大采样尺寸档位"]')).toBeNull();
  expect(within(pop).queryByText(/自定义/)).toBeNull();

  slider.value = '3840';
  await fireEvent.input(slider);
  await tick();
  const num = screen.getByLabelText('最大采样尺寸') as HTMLInputElement;
  expect(num.value).toBe('3840');
  // 数字框是精调用的：敲一个不在 128 网格上的数也认，不强行改回网格
  await fireEvent.input(num, { target: { value: '2500' } });
  await tick();

  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '把绿区域去掉' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await tick();
  const sent = (submitted ?? {}) as unknown as { controls?: Record<string, unknown> };
  expect(sent.controls?.['288.值']).toBe(2500);
});
// ---------- 预设提示词（2026-12-28 苏醒先要的是「增加一个角色资产按钮，点击的时候把这个文件
// 的文字自动输入到完整提示词框中」；同日追加「右键点击角色资产按钮，可以修改添加，管理预设提示词」，
// 一颗钮背后从一份文件变成一篮子预设；同日再改「提示词是追加到提示词框，我需要的是替换」；同日又改
// 「按钮显示改为预设提示词，然后做给下拉菜单，可以选我预设的提示词」——清单里有什么，点一下就该在
// 眼前。这一节只管这颗钮和它的下拉清单，管理弹窗那一屏在 character-preset-modal.test.ts。）------

const ASSET_PATH = "F:\\常用\\人物参考图（正面）.txt";
const PRESET_A = {
  id: 1, name: '三宫格设定', ratio: '4:3', source: 'manual', sort: 10, created_at: '', updated_at: '',
  text: '以输入的参考图为唯一人物身份与造型依据。\n\n【人物一致性】\n\n严格保持脸型。',
};
const PRESET_B = {
  id: 2, name: '纯背面', ratio: '4:3', source: 'file', sort: 20, created_at: '', updated_at: '',
  text: '同一人物，纯背面全身一张，从头顶到双脚完整入镜。',
};
const ASSET_TEXT = PRESET_A.text;
/**
 * 那颗钮。它的名字现在会跟着变成挑中那条预设的名字（苏醒 2026-12-28：「选完之后，预设提示词
 * 这几个字跟着变」），所以「名字＝预设提示词」不再是一个稳定的找法，按它自己的 class 找。
 */
const assetBtn = (screen: any) => {
  const el = screen.container.querySelector('.cm-asset');
  if (!el) throw new Error('这一屏没画出「预设提示词」那颗钮');
  return el as HTMLButtonElement;
};
/** 清单画齐了没：末尾那颗「管理预设…」永远在最后一行，拿它当信号。 */
const assetMenu = async (screen: any) => screen.findByRole('menuitem', { name: '管理预设…' });
/** 这颗钮现在只有一种用法：点开清单，挑一条。 */
const pickPreset = async (screen: any, name: string) => {
  await fireEvent.click(assetBtn(screen));
  await screen.findByRole('menuitem', { name });
  await fireEvent.click(screen.getByRole('menuitem', { name }));
  // 挑一条是异步的：正文写进框、小条报出来，最后才清 busy。等它清了再走下一步——
  // 那颗钮在 busy 期间点下去是直接 return 的（菜单根本不开），不等就等于下一枪打空。
  await vi.waitFor(() => expect(assetBtn(screen).getAttribute('aria-busy')).toBe('false'));
};

/** 预设库的假后端。默认两条、默认是第一条——照 app/character_presets.py 的形状给。 */
let PRESETS: { items: any[]; default_id: number | null; file_path: string };

/**
 * 预设那六个口子归这颗假后端，其余照 baseRoutes 走。
 *
 * 不复用 routes()：它按前缀取第一个命中的键，而 /character-presets、
 * /character-presets/default、/character-presets/7 三条是同一个前缀，方法还不一样，
 * 表匹配不了这件事，只能自己按「方法 + 完整路径」判。
 */
function presetRoutes(over: Record<string, unknown> = {}) {
  PRESETS = {
    items: [PRESET_A, PRESET_B].map((item) => ({ ...item })),
    default_id: PRESET_A.id,
    file_path: ASSET_PATH,
  };
  const base: Record<string, unknown> = { ...baseRoutes(), ...over };
  http.mockImplementation(async (path: string, init?: RequestInit) => {
    const key = (init?.method ?? 'GET') + ' ' + path;
    if (path.startsWith('/api/clone/character-presets')) {
      if (key === 'GET /api/clone/character-presets') {
        return {
          items: PRESETS.items.map((item) => ({ ...item })),
          default_id: PRESETS.default_id,
          file_path: PRESETS.file_path,
        };
      }
      if (key === 'PUT /api/clone/character-presets/default') {
        const want = JSON.parse(String(init?.body)).preset_id;
        if (want !== null && !PRESETS.items.some((item) => item.id === want)) {
          throw Object.assign(new Error('404'), { detail: '这条预设不存在，可能刚被删掉' });
        }
        PRESETS.default_id = want === null ? PRESETS.items[0]?.id ?? null : want;
        return { default_id: PRESETS.default_id };
      }
      throw new Error('这条用例没打算让预设库做这件事：' + key);
    }
    const hit = Object.keys(base).find((k) => path.startsWith(k));
    if (!hit) throw new Error('未预演的接口：' + path);
    const value = base[hit];
    return typeof value === 'function' ? (value as (i?: RequestInit) => unknown)(init) : value;
  });
  return PRESETS;
}

it('「预设提示词」摆在提示词小标题那一行的右端，并且说自己是一颗开清单的钮', async () => {
  presetRoutes();
  const screen = await ready();
  const head = screen.container.querySelector('.cm-prompt-head');
  expect(head?.querySelector('.cm-block-title')?.textContent).toBe('完整提示词');
  // DOM 顺序就是左右顺序（那一行是 space-between）：标题在左、这颗在右
  expect(head?.querySelector('.cm-block-title')?.compareDocumentPosition(head!.querySelector('.cm-asset')!))
    .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  // 它是「点开出个清单」，不是「点一下办一件事」——这层意思要报给读屏，不能只靠那颗箭头图
  const btn = assetBtn(screen);
  expect(btn.getAttribute('aria-haspopup')).toBe('menu');
  expect(btn.getAttribute('aria-expanded')).toBe('false');
});

it('点一下出下拉清单：两条预设各一行、亮的是默认那条，末尾是「管理预设…」', async () => {
  presetRoutes();
  const screen = await ready();
  await fireEvent.click(assetBtn(screen));
  await assetMenu(screen);
  const rows = screen.getAllByRole('menuitem');
  expect(rows.map((row: HTMLElement) => row.textContent?.trim())).toEqual(['三宫格设定', '纯背面', '管理预设…']);
  // 亮着的那行＝打了「默认」标记的那行，两件事不许是两个东西
  expect(rows[0].className).toContain('active');
  expect(rows[1].className).not.toContain('active');
  expect(screen.getAllByRole('separator')).toHaveLength(1);
  expect(assetBtn(screen).getAttribute('aria-expanded')).toBe('true');
});

it('下拉清单贴在那颗钮的下沿、右沿对齐，不跟着鼠标指针跑', async () => {
  presetRoutes();
  const screen = await ready();
  const btn = assetBtn(screen);
  // 量不到位置就等于退回「跟着指针」那一档，所以这里得给一个真盒子；指针故意甩在别处
  const box = { left: 300, right: 430, top: 200, bottom: 226, width: 130, height: 26 };
  btn.getBoundingClientRect = () => box as DOMRect;
  await fireEvent.click(btn, { clientX: 12, clientY: 600 });
  await assetMenu(screen);
  const menu = await screen.findByRole('menu');
  // 右沿贴住按钮右沿：ContextMenu 收到 right 就把 left 放开、改定 right
  expect(menu.style.left).toBe('auto');
  expect(menu.style.right)
    .toBe(Math.max(4, window.innerWidth - Math.min(box.right, window.innerWidth - 4)) + 'px');
  // 顶边在按钮下沿下面 4px（happy-dom 量不到菜单的高度，钳位那一步等于没钳）
  expect(menu.style.top).toBe('230px');
});

it('右键开的是同一屏清单：已经养成按右键的那只手不许扑空', async () => {
  presetRoutes();
  const screen = await ready();
  await fireEvent.contextMenu(assetBtn(screen));
  await assetMenu(screen);
  expect(screen.getAllByRole('menuitem').map((row: HTMLElement) => row.textContent?.trim()))
    .toEqual(['三宫格设定', '纯背面', '管理预设…']);
});

it('清单开着时再点一下那颗钮就收起来：那颗挡住了「点外面就关」，得自己留退路', async () => {
  presetRoutes();
  const screen = await ready();
  await fireEvent.click(assetBtn(screen));
  await assetMenu(screen);
  await fireEvent.click(assetBtn(screen));
  await tick();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(assetBtn(screen).getAttribute('aria-expanded')).toBe('false');
});

it('点开清单先把预设拉回来再画菜单：菜单亮出来时 items 必须已经齐了', async () => {
  presetRoutes();
  const screen = await ready();
  expect(screen.queryByRole('menu')).toBeNull();
  await fireEvent.click(assetBtn(screen));
  await assetMenu(screen);
  // 先拉后开是 Svelte 5.57 那个「菜单开着时往 items 里追加只多出空注释节点」的绕法，
  // 顺序倒了这条就会红：菜单画出来了而清单还没回来。
  const listCalls = http.mock.calls.filter(([path]) => String(path) === '/api/clone/character-presets');
  expect(listCalls).toHaveLength(1);
});

it('清单里挑默认那条：填的是它的正文，小条报名字不报路径，也不再发那次 PUT', async () => {
  presetRoutes();
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  expect(ta.value).toBe('');
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(ta.value).toBe(ASSET_TEXT));
  // 一份文件的时代过去了：现在框里那段来自库里的一条预设，小条要报得出是哪一条
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已填入「三宫格设定」'))).toBe(true));
  expect(get(toasts).some((item) => item.message.includes(ASSET_PATH))).toBe(false);
  expect(get(toasts).some((item) => item.message.includes('已设为默认'))).toBe(false);
  expect(http.mock.calls.some(([path, init]) =>
    String(path) === '/api/clone/character-presets/default' && (init as RequestInit)?.method === 'PUT')).toBe(false);
});

it('挑中不是默认那条：填那条、顺带设为默认，下次打开清单亮的就是它', async () => {
  presetRoutes();
  const screen = await ready();
  await pickPreset(screen, '纯背面');
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await vi.waitFor(() => expect(ta.value).toBe(PRESET_B.text));
  const put = http.mock.calls.find(([path, init]) =>
    String(path) === '/api/clone/character-presets/default' && (init as RequestInit)?.method === 'PUT');
  expect(put).toBeTruthy();
  expect(JSON.parse(String((put?.[1] as RequestInit)?.body))).toEqual({ preset_id: 2 });
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已设为默认'))).toBe(true));
  // 默认跟着走：悬停标题说的就是清单里亮着的那条
  await vi.waitFor(() => expect(assetBtn(screen).title).toContain('默认是「纯背面」'));
});

it('框里已经有话时整句换掉：原来那句不留在框里', async () => {
  presetRoutes();
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '我要一张雨夜的街景' } });
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(ta.value).toBe(ASSET_TEXT));
  expect(ta.value).not.toContain('我要一张雨夜的街景');
  // 苏醒 2026-12-28：「点击角色资产按钮时，提示词是追加到提示词框，我需要的是替换」。
  // 换掉了一句就不许还报「已填入」：小条得把这一下说实了，旁边就是撤销
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已替换成「三宫格设定」'))).toBe(true));
});

it('接在后面那一版留下的残留（手写一句 + 设定）：再挑一下就干净了', async () => {
  presetRoutes();
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '开头一句\n\n' + ASSET_TEXT } });
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(ta.value).toBe(ASSET_TEXT));
});

it('框里本来就是那条设定就不换第二遍，只在小条上说一声', async () => {
  presetRoutes();
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: ASSET_TEXT } });
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已经有「三宫格设定」'))).toBe(true));
  expect(ta.value).toBe(ASSET_TEXT);
});

it('那颗撤销把被换掉的那一句原样退回来', async () => {
  presetRoutes();
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '原来那一句' } });
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(ta.value).toContain('【人物一致性】'));
  // 写回和小条是同一件事的两步：那一格字先长出来、小条后到。等的是那颗撤销，不是那格字
  await vi.waitFor(() => expect(actionOf('撤销')).toBeTruthy());
  actionOf('撤销')!.onClick();
  await vi.waitFor(() => expect(ta.value).toBe('原来那一句'));
});

it('清单读不回来时菜单不画出来、一个字都不动，小条上是后端那句能照着修的原话', async () => {
  presetRoutes();
  const screen = await ready();
  // 把清单那一条换成 404：detail 由 api.http 挂在 err.detail 上（钉在 backend/tests/test_character_presets.py）
  // 先把手上那份实现接住，再在头上一层只换清单那一条
  const wire = http.getMockImplementation()!;
  http.mockImplementation(async (path: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') + ' ' + path === 'GET /api/clone/character-presets') {
      throw Object.assign(new Error('404'), { detail: '角色资产预设读不出来，请检查后端' });
    }
    return wire(path, init);
  });
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.click(assetBtn(screen));
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('角色资产预设读不出来'))).toBe(true));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(ta.value).toBe('');
});

it('一条预设都没有时清单里只有「去建一条」，点它把管理弹窗开起来', async () => {
  presetRoutes();
  PRESETS.items = [];
  PRESETS.default_id = null;
  const screen = await ready();
  await fireEvent.click(assetBtn(screen));
  const row = await screen.findByRole('menuitem', { name: '还没有预设提示词，去建一条' });
  await fireEvent.click(row);
  expect(await screen.findByRole('dialog', { name: '预设提示词' })).toBeTruthy();
  // 框里不该被塞进任何东西：那屏里一条预设都还没有
  expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe('');
});

it('钮上的字跟着变成挑中那条的名字：选完一条就不该还写「预设提示词」', async () => {
  // 苏醒 2026-12-28 原话：「我希望选完之后，预设提示词这几个字跟着变。比如我选了人物三视图，
  // 『预设提示词』5个字会变成『人物三视图』」。之前不管挑了谁这颗都写同一句，挑完得回头翻菜单
  // 才知道刚才用的是哪一条。
  presetRoutes();
  const screen = await ready();
  expect(assetBtn(screen).textContent?.trim()).toBe('预设提示词');
  await pickPreset(screen, '纯背面');
  await vi.waitFor(() => expect(assetBtn(screen).textContent?.trim()).toBe('纯背面'));
  // 换一条也跟着换，不是「只认第一次挑的那条」
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(assetBtn(screen).textContent?.trim()).toBe('三宫格设定'));
  // 撤销退回到手打那句（这里是空框），钮上的字跟着退——认的是框里的字，不用另写一份代码对齐
  actionOf('撤销')!.onClick();
  await vi.waitFor(() => expect((screen.getByLabelText('提示词') as HTMLTextAreaElement).value).toBe(''));
  await tick();
  expect(assetBtn(screen).textContent?.trim()).toBe('预设提示词');
});

it('在框里改过字就不再挂着那条的名字：那句已经不是库里那一条了', async () => {
  // 还挂着名字会让人以为再点一次「替换」是白点，而那一下实际会把他刚改的字整句冲掉。
  presetRoutes();
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await pickPreset(screen, '纯背面');
  await vi.waitFor(() => expect(assetBtn(screen).textContent?.trim()).toBe('纯背面'));
  await fireEvent.input(ta, { target: { value: ta.value + '\n\n再补一句：背景换成纯灰。' } });
  await tick();
  expect(assetBtn(screen).textContent?.trim()).toBe('预设提示词');
});

it('手打的一句、或者框里空着：都写「预设提示词」，不许猜一条', async () => {
  presetRoutes();
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  expect(assetBtn(screen).textContent?.trim()).toBe('预设提示词');
  await fireEvent.input(ta, { target: { value: '我要一张雨夜的街景' } });
  await tick();
  expect(assetBtn(screen).textContent?.trim()).toBe('预设提示词');
});

it('清单已经在手时，框里那段本来就是某条正文也认得出来（没点过那颗钮也算）', async () => {
  // 认的是框里的字，不是「这一轮点过没有」。清单没拉到手之前认不出来是故意的：
  // 不许为了认名字替百分之九十九不点这颗的人多打一条请求（钉在「悬停标题」那条）。
  presetRoutes();
  const screen = await ready();
  await fireEvent.click(assetBtn(screen));
  await assetMenu(screen);
  await fireEvent.keyDown(window, { key: 'Escape' });
  await tick();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: PRESET_B.text } });
  await tick();
  expect(assetBtn(screen).textContent?.trim()).toBe('纯背面');
  // 首尾多几个空行算同一条：填进框里的正是去掉首尾空白的正文
  await fireEvent.input(ta, { target: { value: '\n\n' + PRESET_B.text + '\n' } });
  await tick();
  expect(assetBtn(screen).textContent?.trim()).toBe('纯背面');
});

it('名字写在钮自己的 span 上：样式挂得着，超长也不会把那一行撑破', async () => {
  // AGENTS.md §3.1：给 <Icon> 这类组件套样式，类要挂在自己的 span 上——挂在组件标签上会被
  // css-unused-selector 判成没用到，那条规则编译时静默消失。名字最长 40 字，必须能截断。
  presetRoutes();
  const screen = await ready();
  const name = assetBtn(screen).querySelector('.cm-asset-name');
  expect(name?.tagName).toBe('SPAN');
  expect(name?.textContent).toBe('预设提示词');
  // 箭头在那颗 span 外面：截断的是名字，不是把箭头一起裁掉
  expect(assetBtn(screen).querySelector('svg')).toBeTruthy();
});

it('写着某条名字时，悬停标题第一句说的是「框里现在是这一条」', async () => {
  presetRoutes();
  const screen = await ready();
  await pickPreset(screen, '纯背面');
  await vi.waitFor(() => expect(assetBtn(screen).title).toContain('框里现在是「纯背面」'));
  // 「共几条、默认是哪条」不因为换了措辞就掉：那颗还是得说清清单里有几条
  expect(assetBtn(screen).title).toContain('共 2 条');
  expect(assetBtn(screen).title).toContain('默认是「纯背面」');
});

it('悬停标题：清单没拉到手之前不许报具体条数，拉过之后说清默认是哪一条', async () => {
  presetRoutes();
  const screen = await ready();
  const btn = assetBtn(screen);
  // 这颗按钮是懒加载的：开一次再次创作不该替百分之九十九不点它的人多打一条请求。
  // 那就更不许在还不知道清单的时候编一个数出来。
  expect(http.mock.calls.some(([path]) => String(path) === '/api/clone/character-presets')).toBe(false);
  expect(btn.title).toContain('挑一条预设提示词填进提示词框');
  expect(btn.title).toContain('菜单里可以先建一条');
  expect(btn.title).not.toMatch(/共 \d+ 条/);
  // 拉过一回之后，标题就精确到「默认是哪一条、一共几条」
  await fireEvent.click(btn);
  await assetMenu(screen);
  await vi.waitFor(() => expect(btn.title).toContain('默认是「三宫格设定」'));
  expect(btn.title).toContain('共 2 条');
});

it('生成中那颗是灰的，连清单都不去拉', async () => {
  // 开弹窗会读一次 /api/clone/jobs/current，「正在生成」是从那儿来的，照它预演
  presetRoutes({
    '/api/clone/jobs/current': {
      ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'running', running: true, template_id: 1, image_ids: [],
    },
  });
  const screen = await ready();
  const btn = assetBtn(screen);
  expect(btn.disabled).toBe(true);
  await fireEvent.click(btn);
  expect(http.mock.calls.some(([path]) => String(path).startsWith('/api/clone/character-presets'))).toBe(false);
});

it('只有出图那一族画这颗：视频、音频工作流那句写的是镜头和台词，不塞人物设定', async () => {
  const video = { ...TPL, media_kind: 'video', soundtracks: 0, reference_cells: [] };
  presetRoutes({ '/api/clone/templates': { items: [video] } });
  const screen = await ready();
  expect(screen.container.querySelector('.cm-asset')).toBeNull();
  // 同一份模板换回出图，这颗就回来：画不画只看这一族出什么，不看别的
  presetRoutes();
  const back = await ready();
  expect(back.container.querySelector('.cm-asset')).toBeTruthy();
});

it('清单点「管理预设…」开管理弹窗，编辑器落在默认那条上', async () => {
  presetRoutes();
  const screen = await ready();
  await fireEvent.click(assetBtn(screen));
  await assetMenu(screen);
  await fireEvent.click(screen.getByRole('menuitem', { name: '管理预设…' }));
  const box = await screen.findByRole('dialog', { name: '预设提示词' });
  expect((box.querySelector('[aria-label="预设名字"]') as HTMLInputElement)?.value).toBe('三宫格设定');
  expect(screen.getAllByRole('option')).toHaveLength(2);
});

it('第一下 Esc 只收下拉清单，第二下才关掉再次创作：别让人按错一层就把活丢了', async () => {
  let closed = 0;
  presetRoutes();
  const screen = await ready({ onClose: () => { closed += 1; } });
  await fireEvent.click(assetBtn(screen));
  await assetMenu(screen);
  await fireEvent.keyDown(window, { key: 'Escape' });
  await tick();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(closed).toBe(0);
  await fireEvent.keyDown(window, { key: 'Escape' });
  await vi.waitFor(() => expect(closed).toBe(1));
  expect(screen.getByLabelText('提示词')).toBeTruthy();
});

// ---------- 挑一条顺带切比例（2026-12-28 苏醒先是「点了角色资产，生图比例自动到 4:3」，
// 同日又改成一条预设绑一档：「新增一个绑定尺寸比例的按钮，按钮下拉可以选不同比例绑定」。
// 于是这颗钮只管「切到那条绑的那一档」，4:3 只剩下新预设的默认绑定。）----------

/** 比例那一格照随包那条图片工作流的样子：默认「原始比例」，那串字认不出宽高比。 */
const TPL_RATIO = {
  ...TPL,
  id: 41,
  name: '角色资产比例工作流',
  slots: TPL.slots.map((slot: any) => slot.input === 'aspect_ratio'
    ? { ...slot, options: ['原始比例', '1:1', '3:4', '4:3', '16:9'], value: '原始比例' }
    : slot),
};
/** 同一份模板但默认已经在 4:3 那一档上。 */
const TPL_ON43 = {
  ...TPL_RATIO,
  slots: TPL_RATIO.slots.map((slot: any) => slot.input === 'aspect_ratio' ? { ...slot, value: '4:3' } : slot),
};

/** 那一档在弹层里亮没亮：aria-pressed 就是「当前选中的是这颗」。 */
const pressedOf = (pop: any, label: string) =>
  pop.querySelector('[aria-label="' + label + '"]')?.getAttribute('aria-pressed');
/** 底部胶囊上那行读数：比例切过去以后，这里应当看得见那一档。 */
const pillText = (screen: any) =>
  screen.container.querySelector('.cm-params-pill .cm-pill-text')?.textContent ?? '';

const ratioRoutes = (items: unknown[], over: Record<string, unknown> = {}) =>
  presetRoutes({ '/api/clone/templates': { items }, ...over });

it('挑一条把比例一起切到 4:3：胶囊上看得见、弹层里那一档亮起来、提交的是那一档的原值', async () => {
  let submitted: any = null;
  ratioRoutes([TPL_RATIO], {
    '/api/clone/generate': (init?: RequestInit) => {
      submitted = JSON.parse(String(init?.body));
      return { ...EMPTY_CLONE_JOB, active: true, job_id: 'j1', state: 'queued', running: true };
    },
  });
  const screen = await ready();
  expect(pillText(screen)).toContain('原始比例');
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(pillText(screen)).toContain('4:3'));
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('出图比例切到 4:3'))).toBe(true));
  const pop = await openParams(screen);
  expect(pressedOf(pop, '4:3')).toBe('true');
  expect(pressedOf(pop, '原始比例')).toBe('false');
  // 提交出去的是这份工作流自己给过的那个值，不是界面上显示的那串字
  await fireEvent.input(screen.getByLabelText('提示词'), { target: { value: '一张正面半身像' } });
  await fireEvent.click(screen.getByRole('button', { name: '生成' }));
  await vi.waitFor(() => expect(submitted).toBeTruthy());
  expect(submitted.controls['13.aspect_ratio']).toBe('4:3');
});

it('从清单挑一条也把比例切过去：换一条预设不是只换个说法', async () => {
  ratioRoutes([TPL_RATIO]);
  const screen = await ready();
  await pickPreset(screen, '纯背面');
  await vi.waitFor(() => expect(pillText(screen)).toContain('4:3'));
  await vi.waitFor(() => expect(get(toasts).some(
    (item) => item.message.includes('已填入「纯背面」') && item.message.includes('出图比例切到 4:3'),
  )).toBe(true));
});

it('这份工作流没有 4:3 那一档就不动比例，小条也不提比例——不替它发明一档', async () => {
  presetRoutes();
  const screen = await ready();
  expect(pillText(screen)).toContain('1:1');
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已填入「三宫格设定」'))).toBe(true));
  expect(get(toasts).some((item) => item.message.includes('比例'))).toBe(false);
  expect(pillText(screen)).toContain('1:1');
});

it('那颗撤销把比例一起退回去：一次点击动的两处，一次撤销全收回', async () => {
  ratioRoutes([TPL_RATIO]);
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: '我手打的那句' } });
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(actionOf('撤销')).toBeTruthy());
  expect(pillText(screen)).toContain('4:3');
  actionOf('撤销')!.onClick();
  await vi.waitFor(() => expect(ta.value).toBe('我手打的那句'));
  await vi.waitFor(() => expect(pillText(screen)).toContain('原始比例'));
});

it('那段设定本来就在框里时比例照样切过去，那颗撤销只退比例不动字', async () => {
  ratioRoutes([TPL_RATIO]);
  const screen = await ready();
  const ta = screen.getByLabelText('提示词') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: ASSET_TEXT } });
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(get(toasts).some(
    (item) => item.message.includes('已经有「三宫格设定」') && item.message.includes('出图比例切到 4:3'),
  )).toBe(true));
  await vi.waitFor(() => expect(actionOf('撤销')).toBeTruthy());
  actionOf('撤销')!.onClick();
  await vi.waitFor(() => expect(pillText(screen)).toContain('原始比例'));
  expect(ta.value).toBe(ASSET_TEXT);
});

it('本来就在 4:3 时小条不提比例，那一档也不会被点跑', async () => {
  ratioRoutes([TPL_ON43]);
  const screen = await ready();
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已填入「三宫格设定」'))).toBe(true));
  expect(get(toasts).some((item) => item.message.includes('比例'))).toBe(false);
  expect(pillText(screen)).toContain('4:3');
});

it('那条预设自己绑了别的档：切的是它绑的那一档，小条报的也是那一档', async () => {
  const db = ratioRoutes([TPL_RATIO]);
  db.items[0].ratio = '16:9';
  const screen = await ready();
  expect(pillText(screen)).toContain('原始比例');
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(pillText(screen)).toContain('16:9'));
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('出图比例切到 16:9'))).toBe(true));
  // 小条不许把这一档说成那颗钮自己的 4:3：多少是这条预设说的
  expect(get(toasts).some((item) => item.message.includes('切到 4:3'))).toBe(false);
});

it('两条预设各绑一档，各切各的：换一条预设连档位一起换', async () => {
  const db = ratioRoutes([TPL_RATIO]);
  db.items[1].ratio = '3:4';
  const screen = await ready();
  await pickPreset(screen, '纯背面');
  await vi.waitFor(() => expect(pillText(screen)).toContain('3:4'));
  // 第一次那点要等它办完（那颗在忙时是灰的），不然第二下点在一颗灰钮上，什么都没发生
  await vi.waitFor(() => expect(assetBtn(screen).disabled).toBe(false));
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(pillText(screen)).toContain('4:3'));
});

it('那条预设说不绑比例：比例那一格一个字都不动，小条也不提它', async () => {
  const db = ratioRoutes([TPL_RATIO]);
  db.items[0].ratio = '';
  const screen = await ready();
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(get(toasts).some((item) => item.message.includes('已填入「三宫格设定」'))).toBe(true));
  expect(get(toasts).some((item) => item.message.includes('比例'))).toBe(false);
  // 那一格是他自己在弹层里挑的，一颗说不绑比例的钮不许动它
  expect(pillText(screen)).toContain('原始比例');
  const pop = await openParams(screen);
  expect(pressedOf(pop, '原始比例')).toBe('true');
});

it('服务器没回这一格（旧版本）时还是切 4:3：那是这一格缺席时唯一说得通的老行为', async () => {
  const db = ratioRoutes([TPL_RATIO]);
  delete db.items[0].ratio;
  const screen = await ready();
  await pickPreset(screen, '三宫格设定');
  await vi.waitFor(() => expect(pillText(screen)).toContain('4:3'));
});

it('管理弹窗里的下拉开着时第一下 Esc 只收下拉：不能一按就把两屏一起收走', async () => {
  presetRoutes();
  const screen = await ready();
  await fireEvent.click(assetBtn(screen));
  await assetMenu(screen);
  await fireEvent.click(screen.getByRole('menuitem', { name: '管理预设…' }));
  const dialog = await screen.findByRole('dialog', { name: '预设提示词' });
  await fireEvent.click(screen.getByRole('button', { name: /^尺寸比例/ }));
  await screen.findByRole('menu', { name: '绑定出图比例' });
  // 真按 Esc 时焦点就在这屏里（modalFocus 打开时把焦点收了进来），测试照这个来
  await fireEvent.keyDown(dialog, { key: 'Escape' });
  await tick();
  expect(screen.queryByRole('menu', { name: '绑定出图比例' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '预设提示词' })).toBeTruthy();
  expect(screen.getByLabelText('提示词')).toBeTruthy();
  // 第二下才轮到管理弹窗，第三下才轮到再次创作
  await fireEvent.keyDown(screen.getByRole('dialog', { name: '预设提示词' }), { key: 'Escape' });
  await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: '预设提示词' })).toBeNull());
  expect(screen.getByLabelText('提示词')).toBeTruthy();
});
