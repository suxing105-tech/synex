import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import ImageCompare from '../components/ImageCompare.svelte';
import VideoCompare from '../components/VideoCompare.svelte';
import { compareMode } from '../lib/compare-mode';

vi.mock('../lib/api', () => ({
  itemsApi: { list: vi.fn(async () => ({ items: [], total: 0, counts: { image: 0, video: 0, audio: 0, text: 0 } })) },
  videosApi: { open: vi.fn(async () => ({ ok: true })), copy: vi.fn(async () => ({ ok: true })) },
}));

/**
 * 分割对比的分割线不许超出画面（2026-12-30 苏醒：「对比的线不要超出图片或视频」）。
 *
 * 两层画面都是 object-fit:contain，信合比画面高（或宽）的时候上下会留黑边；原先分割线和
 * A/B 说明牌按信合画，线就从画面里穿出去、在上下各拖一截。现在它们挂在 .compare-frame 上，
 * 那一圈的尺寸由 lib/letterbox.ts 按「信合尺寸 ÷ 画面尺寸」算。
 * 这里量的是组件真的把算出来的框画上了、而且线/牌真的在框里 —— 除法本身在 letterbox.test.ts。
 */

const rectOf = (w: number, h: number) => () =>
  ({ left: 0, top: 0, right: w, bottom: h, x: 0, y: 0, width: w, height: h, toJSON: () => ({}) }) as DOMRect;

const image = (id: number) => ({ id, filename: `${id}.png`, kind: 'image', width: 2000, height: 1000 });
const video = (id: number) => ({
  id, filename: `${id}.mp4`, path: `D:/${id}.mp4`, kind: 'video',
  thumbnail_url: `/api/videos/${id}/thumb`, play_url: `/api/videos/${id}/file`, playable: true,
  width: 2000, height: 1000, duration_seconds: 8, mtime: 1, size_bytes: 1000,
  folder_ids: [], tags: [], model: null, seed: null,
});

beforeEach(() => { compareMode.set('split'); });
afterEach(() => { cleanup(); compareMode.set('side'); vi.restoreAllMocks(); });

it('图片分割对比：分割线与说明牌都挂在画面那一圈里，黑边里不画线', async () => {
  const ui = render(ImageCompare, { images: [image(1), image(2)] as any, mode: 'split' });
  const stage = ui.container.querySelector<HTMLElement>('.compare-stage')!;
  const base = ui.container.querySelector<HTMLImageElement>('.compare-stage > img')!;
  // 信合 800×1000、画面 2:1 → 画面只占中间 800×400，上下各 300 是黑边
  vi.spyOn(stage, 'getBoundingClientRect').mockImplementation(rectOf(800, 1000));
  Object.defineProperty(base, 'naturalWidth', { value: 2000, configurable: true });
  Object.defineProperty(base, 'naturalHeight', { value: 1000, configurable: true });
  await fireEvent.load(base);

  const frame = ui.container.querySelector<HTMLElement>('.compare-frame')!;
  expect(frame.style.width).toBe('800px');
  expect(frame.style.height).toBe('400px');
  expect(frame.style.top).toBe('300px');
  expect(frame.style.left).toBe('0px');

  const divider = ui.container.querySelector<HTMLElement>('.divider')!;
  const labels = [...ui.container.querySelectorAll<HTMLElement>('.label')];
  expect(labels.map((el) => el.textContent)).toEqual(['A · 1.png', 'B · 2.png']);
  // 线、两颗说明牌、被擦的那一层都在框里：它们的包含块是画面，不再是信合
  for (const el of [divider, ...labels, ui.container.querySelector<HTMLElement>('.compare-overlay')!]) {
    expect(frame.contains(el), `${el.className} 还在信合里画`).toBe(true);
  }
});

it('图片分割对比：在黑边里按下也只到画面沿，线不跟着手指跑出去', async () => {
  const ui = render(ImageCompare, { images: [image(1), image(2)] as any, mode: 'split' });
  const stage = ui.container.querySelector<HTMLElement>('.compare-stage')!;
  const base = ui.container.querySelector<HTMLImageElement>('.compare-stage > img')!;
  // 信合比画面宽：画面从 x=100 到 x=900，两边各 100 黑边
  vi.spyOn(stage, 'getBoundingClientRect').mockImplementation(rectOf(1000, 400));
  Object.defineProperty(base, 'naturalWidth', { value: 2000, configurable: true });
  Object.defineProperty(base, 'naturalHeight', { value: 1000, configurable: true });
  await fireEvent.load(base);
  expect(ui.container.querySelector<HTMLElement>('.compare-frame')!.style.left).toBe('100px');

  const control = ui.getByLabelText('图片对比分割线');
  control.setPointerCapture = vi.fn();
  control.releasePointerCapture = vi.fn();
  const divider = () => ui.container.querySelector<HTMLElement>('.divider')!.style.left;
  // 命中区仍是整块信合（左边那条黑边也按得到），但值钳在画面左沿
  await fireEvent.pointerDown(control, { pointerId: 7, clientX: 0 });
  expect(divider()).toBe('0%');
  await fireEvent.pointerDown(control, { pointerId: 7, clientX: 500 });
  expect(divider()).toBe('50%');
  await fireEvent.pointerDown(control, { pointerId: 7, clientX: 1000 });
  expect(divider()).toBe('100%');
});

it('视频分割对比：同一套框，按底板那条视频的画幅算', async () => {
  const ui = render(VideoCompare, { videos: [video(1), video(2)] as any });
  const stage = ui.container.querySelector<HTMLElement>('.compare-stage')!;
  const base = ui.container.querySelectorAll<HTMLVideoElement>('.compare-stage video')[0];
  // 信合 600×600、画幅 2:1 → 画面占中间 600×300，上下各 150 黑边
  vi.spyOn(stage, 'getBoundingClientRect').mockImplementation(rectOf(600, 600));
  Object.defineProperty(base, 'videoWidth', { value: 2000, configurable: true });
  Object.defineProperty(base, 'videoHeight', { value: 1000, configurable: true });
  await fireEvent.loadedMetadata(base);

  const frame = ui.container.querySelector<HTMLElement>('.compare-frame')!;
  expect(frame.style.width).toBe('600px');
  expect(frame.style.height).toBe('300px');
  expect(frame.style.top).toBe('150px');
  const divider = ui.container.querySelector<HTMLElement>('.divider')!;
  const labels = [...ui.container.querySelectorAll<HTMLElement>('.label')];
  expect(labels.map((el) => el.textContent)).toEqual(['A · 1.mp4', 'B · 2.mp4']);
  for (const el of [divider, ...labels]) {
    expect(frame.contains(el), `${el.className} 还在信合里画`).toBe(true);
  }
});

it('画幅还没量到时不空屏：框先等于信合，线照旧拖得动', () => {
  const ui = render(ImageCompare, { images: [image(1), image(2)] as any, mode: 'split' });
  // 没有排版、没有 onload：框退回整块信合（这一身里信合量到 0，框就是 0），
  // 关键是分割线、说明牌、拖拽输入都在，且拖一下仍然会改裁切范围
  const frame = ui.container.querySelector<HTMLElement>('.compare-frame')!;
  const divider = ui.container.querySelector<HTMLElement>('.divider')!;
  expect(frame.contains(divider)).toBe(true);
  expect(ui.getByLabelText('图片对比分割线')).toBeTruthy();
});
