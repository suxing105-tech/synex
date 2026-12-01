/**
 * 扁平图标 inner-SVG 路径集合。
 *
 * 为什么不直接写在 Icon.svelte 里：方便纯函数测试 + 跨组件复用。
 * 约定：
 *   - 24×24 viewBox；stroke-width=2；stroke-linecap=round；stroke-linejoin=round
 *   - fill=none；stroke=currentColor（在 Icon.svelte 的 <svg> 上设）
 *   - 每个 key 对应一段完整的 inner SVG（不含 <svg> 包裹），可直接 v-html 或 {@html} 注入。
 */

export const ICON_PATHS: Record<string, string> = {
  // 图库缩略图：矩形 + 圆点 + 山形折线
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/>' +
    '<circle cx="9" cy="9" r="2"/>' +
    '<path d="m21 15-5-5L5 21"/>',

  // 遮罩：画框里圈出来的一块地方（再次创作大图左上角那颗、编辑层标题）
  mask:
    '<rect x="3" y="3" width="18" height="18" rx="2"/>' +
    '<path d="M9.6 16.6c-2.5 0-4.1-1.6-4.1-3.7 0-2.4 2-3.4 3.4-5.1C10.1 6.2 11 5 12.6 5c2.4 0 4 2 4 4.4 0 3.6-3.2 4.1-4.5 5.9-.7 1-1.4 1.3-2.5 1.3z"/>',

  // 外补画板：外圈是画板、里面那块是原图，两道短横是说往左右两头补（大图左上角那颗）
  outpaint:
    '<rect x="2.5" y="4.5" width="19" height="15" rx="2"/>' +
    '<rect x="7.5" y="8.5" width="9" height="7" rx="1"/>' +
    '<path d="M4.6 12h2M17.4 12h2"/>',

  // 五角星
  star:
    '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',

  // 云：云端 API 那三条在「本地工作流」清单里用它，与本机的 JSON 区分开
  cloud: '<path d="M17.5 19a4.5 4.5 0 0 0 .42-8.98 7 7 0 0 0-13.6 1.9A3.5 3.5 0 0 0 6 19h11.5z"/>',

  // 时钟
  clock:
    '<circle cx="12" cy="12" r="10"/>' +
    '<polyline points="12 6 12 12 16 14"/>',

  // 视频：播放器矩形 + 播放三角
  video:
    '<rect x="3" y="5" width="18" height="14" rx="2"/>' +
    '<path d="m10 9 5 3-5 3z"/>',

  // 魔法棒：载入工作流内置的提示词模板（45° 一棍 + 两颗四角星）
  wand:
    '<line x1="4" y1="20" x2="14.5" y2="9.5"/>' +
    '<path d="M17 3.5l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5L13.5 7l2.5-1z"/>' +
    '<path d="M6.5 3l.7 1.8 1.8.7-1.8.7L6.5 8l-.7-1.8L4 5.5l1.8-.7z"/>',

  // 四角星闪光：提示词框右下角那颗「按技能优化」。和 wand（载入工作流内置模板）刻意分开——
  // 那颗是「把模板里的句子搬进来」，这颗是「叫模型把手上这句重写一遍」，两件事不能共用一张脸。
  sparkle:
    '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>' +
    '<path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',

  // 回头箭头：提示词被技能改写之后，旁边那颗「换回上一版」。刻意不用转圈的刷新脸——
  // 那颗在本项目里是「重新生成/重新检测」，和「退回我刚才那句」不是一件事。
  undo:
    '<path d="M9 14 4 9l5-5"/>' +
    '<path d="M4 9h10.5A5.5 5.5 0 0 1 20 14.5 5.5 5.5 0 0 1 14.5 20H11"/>',

  // 中英互译：提示词框右下角那颗「翻成另一种语言」。左边一撇是「文」的抽象，右边那个 A 是另一种语言，
  // 和 undo（回上一版）、sparkle（按技能重写）都不是一张脸——这三颗挨着放，混了就点错事。
  translate:
    '<path d="m5 8 6 6"/>' +
    '<path d="m4 14 6-6 2-3"/>' +
    '<path d="M2 5h12"/>' +
    '<path d="M7 2h1"/>' +
    '<path d="m22 22-5-10-5 10"/>' +
    '<path d="M14 18h6"/>',

  // 文本类型标记：小尺寸侧栏与筛选 chip 使用清晰的 T 字母
  text:
    '<path d="M5 5h14M12 5v14"/>',

  // 文件夹
  folder:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',

  // 加号
  plus:
    '<line x1="12" y1="5" x2="12" y2="19"/>' +
    '<line x1="5" y1="12" x2="19" y2="12"/>',

  // 垂直三点菜单
  "more-vertical":
    '<circle cx="12" cy="5" r="1"/>' +
    '<circle cx="12" cy="12" r="1"/>' +
    '<circle cx="12" cy="19" r="1"/>',

  // 向左箭头
  "arrow-left":
    '<line x1="19" y1="12" x2="5" y2="12"/>' +
    '<polyline points="12 19 5 12 12 5"/>',

  // 圆形加斜线：表示"无 / 取消"
  "circle-slash":
    '<circle cx="12" cy="12" r="10"/>' +
    '<line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',

  // 心（线）
  heart:
    '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',

  // 音符（音频素材）
  music:
    '<path d="M9 18V5l12-2v13"/>' +
    '<circle cx="6" cy="18" r="3"/>' +
    '<circle cx="18" cy="16" r="3"/>',

  // 叠层（「所有素材」= 四类混在一起）
  layers:
    '<polygon points="12 2 21 7 12 12 3 7 12 2"/>' +
    '<polyline points="3 12 12 17 21 12"/>' +
    '<polyline points="3 17 12 22 21 17"/>',

  play: '<polygon points="6 3 20 12 6 21 6 3" fill="currentColor" stroke="none"/>',

  pause:
    '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>' +
    '<rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>',

  // 波形（音频占位）
  wave:
    '<line x1="4" y1="10" x2="4" y2="14"/>' +
    '<line x1="8" y1="6" x2="8" y2="18"/>' +
    '<line x1="12" y1="3" x2="12" y2="21"/>' +
    '<line x1="16" y1="7" x2="16" y2="17"/>' +
    '<line x1="20" y1="10" x2="20" y2="14"/>',

  // 复制
  copy:
    '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>' +
    '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',

  // 外部链接（在新窗口打开）
  "external-link":
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>' +
    '<polyline points="15 3 21 3 21 9"/>' +
    '<line x1="10" y1="14" x2="21" y2="3"/>',

  // 标签
  tag:
    '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/>' +
    '<line x1="7" y1="7" x2="7.01" y2="7"/>',

  // 下载
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>' +
    '<polyline points="7 10 12 15 17 10"/>' +
    '<line x1="12" y1="15" x2="12" y2="3"/>',

  // 右箭头（展开/详情）
  "chevron-right":
    '<polyline points="9 18 15 12 9 6"/>',

  // 左箭头（换看上一份产出）：与右箭头镜像，成对出现才对得齐
  "chevron-left":
    '<polyline points="15 18 9 12 15 6"/>',

  // 下箭头（展开）
  "chevron-down":
    '<polyline points="6 9 12 15 18 9"/>',

  // 上箭头（收起）
  "chevron-up":
    '<polyline points="18 15 12 9 6 15"/>',

  // 代码 <>
  code:
    '<polyline points="16 18 22 12 16 6"/>' +
    '<polyline points="8 6 2 12 8 18"/>',

  // 井号（seed 标识）
  hash:
    '<line x1="4" y1="9" x2="20" y2="9"/>' +
    '<line x1="4" y1="15" x2="20" y2="15"/>' +
    '<line x1="10" y1="3" x2="8" y2="21"/>' +
    '<line x1="16" y1="3" x2="14" y2="21"/>',

  // 关闭 ×
  x:
    '<line x1="18" y1="6" x2="6" y2="18"/>' +
    '<line x1="6" y1="6" x2="18" y2="18"/>',

  // 侧栏文件夹：轮廓 + 15% 填充 + 盖板线，比纯线框更实（对标 Codex 侧栏）
  "folder-solid":
    '<path fill="currentColor" fill-opacity=".15" d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.09a2 2 0 0 1 1.42.59l.88.88a1 1 0 0 0 .7.29H18.5A2.5 2.5 0 0 1 21 9.25v8.25A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z"/>' +
    '<path stroke-opacity=".45" d="M3 10.5h18"/>',

  // 房子（「所有素材」= 回到图库主页，四类混在一起的入口）
  home:
    '<path d="m3 9.5 9-7 9 7V20a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>' +
    '<path d="M9 22v-8h6v8"/>',

  // 归档箱（目录归档：只从图库收起，磁盘不动）
  archive:
    '<polyline points="21 8 21 21 3 21 3 8"/>' +
    '<rect x="2" y="3" width="20" height="5" rx="1"/>' +
    '<line x1="10" y1="12" x2="14" y2="12"/>',

  // 放大：镜筒里一个加号。和 search 刻意画得不一样——那颗是空镜片的「找」，
  // 这颗镜片里塞了个加号，说的是「把这张变大」，卡片右下角与右键菜单用它。
  upscale:
    '<circle cx="10.5" cy="10.5" r="6.5"/>' +
    '<path d="m20 20-4.6-4.6"/>' +
    '<path d="M10.5 7.7v5.6M7.7 10.5h5.6"/>',

  // 再次创作：后层画面 + 前层画面 + 前层里的一粒火花（= 用同一套配方再抽一张）
  clone:
    '<rect x="9" y="9" width="12" height="12" rx="2"/>' +
    '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' +
    '<path d="m15 12 .8 1.7 1.7.8-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8z"/>',

  // 适应窗口：四角取景框 + 里面的画面（图片 / 视频预览层顶栏共用）
  "fit-screen":
    '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9"/>' +
    '<path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9"/>' +
    '<path d="M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15"/>' +
    '<path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>' +
    '<rect x="8.5" y="8.5" width="7" height="7" rx="1"/>',

  // 原始像素（100%）：放大镜 + 中间一个加号
  "actual-size":
    '<circle cx="11" cy="11" r="7"/>' +
    '<line x1="20" y1="20" x2="16.2" y2="16.2"/>' +
    '<line x1="11" y1="8.5" x2="11" y2="13.5"/>' +
    '<line x1="8.5" y1="11" x2="13.5" y2="11"/>',

  // 预览顶栏「旋转 90°」：左 = 逆时针、右 = 顺时针。
  // Feather rotate-ccw / rotate-cw 按 0.85 向圆心内收，和这套图标的留白一致。
  "rotate-left":
    '<polyline points="2.65 5.2 2.65 10.3 7.75 10.3"/>' +
    '<path d="M4.79 14.55a7.65 7.65 0 1 0 1.81-7.96L2.65 10.3"/>',

  "rotate-right":
    '<polyline points="21.35 5.2 21.35 10.3 16.25 10.3"/>' +
    '<path d="M19.21 14.55a7.65 7.65 0 1 1-1.81-7.96L21.35 10.3"/>',

  // 再次创作：参考图缩略图上的「换一张」圆按钮
  swap:
    '<path d="M21 12a9 9 0 0 0-9-9c-2.4 0-4.6 1-6.2 2.6L3 8"/>' +
    '<path d="M3 3v5h5"/>' +
    '<path d="M3 12a9 9 0 0 0 9 9c2.4 0 4.6-1 6.2-2.6L21 16"/>' +
    '<path d="M21 21v-5h-5"/>',

  // 设置页左栏那一组：形状原来写在 SettingsModal.svelte 的 navIcons 表里，
  // 由组件自己拼 <svg>/<path> —— 那是全站唯一一处「图标路径不在图标库里」。
  // 搬进来之后设置页也只走 <Icon>。
  "nav-general": '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/>' +'<path d="M16 4v4M10 10v4M18 16v4"/>',
  "nav-archived": '<path d="M3 7h18v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z"/>' +'<path d="M2 4h20v3H2Z"/>' +'<path d="M10 11h4"/>',
  "nav-shortcuts": '<path d="M3 6h18v12H3z"/>' +'<path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8"/>',
  "nav-model-api": '<path d="M12 3l1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7Z"/>' +'<path d="M18 15l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8Z"/>',
  "nav-reverse": '<path d="M4 5h16v10H9l-5 5V5Z"/>' +'<path d="M8 9h8M8 12h5"/>',
  "nav-comfyui": '<path d="M9 2v6M15 2v6"/>' +'<path d="M6 8h12v3a6 6 0 0 1-12 0V8Z"/>' +'<path d="M12 17v5"/>',
  "nav-clone": '<path d="M8 3h9a3 3 0 0 1 3 3v9"/>' +'<path d="M6 8h9a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Z"/>',
  "nav-media": '<path d="M3 5h18v14H3z"/>' +'<path d="M7 5v14M17 5v14M3 12h18"/>',
  "nav-update": '<path d="M12 3v11"/>' +'<path d="m8 10 4 4 4-4"/>' +'<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  "nav-about": '<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z"/>' +'<path d="M12 11v5M12 8h.01"/>',

  // 勾（「创作类型」菜单里现在这一族那一行）
  check: '<polyline points="20 6 9 17 4 12"/>',

  // 放大镜：搜索框三处（主搜索 / 设置页搜索 / 选文件夹弹窗）原来是三份手写的圆 + 斜杠，
  // 半径一个 7 一个 8、斜杠一个用 line 一个用 path，12px 下粗细肉眼可辨
  search:
    '<circle cx="11" cy="11" r="7"/>' +
    '<path d="m21 21-4.3-4.3"/>',

  // 品牌六边形：左栏底部「设置」那颗（也是 logo 的形状）
  brand:
    '<path d="m12 2 9 5v10l-9 5-9-5V7z"/>' +
    '<circle cx="12" cy="12" r="4"/>',

  // 左右栏展开/收起：同一条规矩 —— 竖线画在栏的那一侧，箭头朝栏=收起、离栏=展开。
  // 收进图标库之前，这四个形状散在 App / CollapsedSidebar / FolderTree 里各画一遍。
  "panel-left-collapse":
    '<rect x="3" y="4" width="18" height="16" rx="3"/>' +
    '<path d="M9 4v16m7-11-3 3 3 3"/>',
  "panel-left-expand":
    '<rect x="3" y="4" width="18" height="16" rx="3"/>' +
    '<path d="M9 4v16m4-11 3 3-3 3"/>',
  "panel-right-collapse":
    '<rect x="3" y="4" width="18" height="16" rx="3"/>' +
    '<path d="M15 4v16m-7-11 3 3-3 3"/>',
  "panel-right-expand":
    '<rect x="3" y="4" width="18" height="16" rx="3"/>' +
    '<path d="M15 4v16m-4-11-3 3 3 3"/>',

  // 窗口三键：原来画在 16 的格子里（和全站 24 的格子混着用），现在统一到 24
  "window-minimize": '<path d="M5 12h14"/>',
  "window-maximize": '<rect x="5" y="5" width="14" height="14" rx="1"/>',
  "window-restore":
    '<path d="M8 8V5h11v11h-3"/>' +
    '<rect x="5" y="8" width="11" height="11" rx="1"/>',
  // 关闭 = 已有的 x，不再另起一个名字

  // comfyui 走 PNG 真 logo（品牌识别强），见 Icon.svelte 的 special case；
  // PNG 在 frontend/public/comfyui-logo.png，由 vite 静态托管。
};

/** 列出所有支持图标名（用于代码生成 / 测试 / 帮助页）。 */
export const ICON_NAMES = Object.keys(ICON_PATHS);

/**
 * 图标尺寸档位 —— 全站唯一一把尺子（无障碍与视觉统一那轮定的，2026-11-11）。
 *
 * 定档之前 <Icon size> 用了 10/11/12/13/14/15/16/18/20/22/24/34/36/56 共 14 档，
 * 差 1px 的两个尺寸并排摆着只会显得手抖。新图标请从这几档里挑，别再加新档：
 *   12 徽标 / 行内小箭头   14 列表与工具栏主力   16 侧栏
 *   20 大控件、阅读层      24 空态与大按钮        36/56 启动屏与品牌位
 */
export const ICON_SIZES = [12, 14, 16, 20, 24, 36, 56] as const;
export type IconSize = (typeof ICON_SIZES)[number];

/**
 * 描边尺子：小图标（≤16）1.75，大图标（≥20）2。
 *
 * 为什么不是所有尺寸一个值：24 格子里 2 的描边缩到 12px 会糊成一团，
 * 侧栏 2026-11-06 就是这么定到 1.7 的。差别只留两档，且只有 Icon.svelte 读它 ——
 * 组件里再写 stroke-width 就是破坏统一（护栏测试 target-size-contrast 同一批管）。
 */
export function iconStroke(size: number): number {
  return size <= 16 ? 1.75 : 2;
}
