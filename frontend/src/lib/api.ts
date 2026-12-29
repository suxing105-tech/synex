import { backendUrl } from "./backend-url";
import type { MoveResult } from "./move-result";
import type { CropRect } from "./crop-rect";
import type {
  ArchivedFolder,
  ComfyuiConfigUpdate,
  ComfyuiScanResult,
  ComfyuiStatus,
  ConfigOut,
  FeedQuery,
  FeedResponse,
  HealthPayload,
  FolderNode,
  ItemFeedQuery,
  ItemsResponse,
  ImageDetail,
  ImageSummary,
  ImportResponse,
  OpenWorkflowResult,
  ScanProgress,
  Stats,
  TagInfo,
} from "./types";

export interface AppearanceFont {
  id: string;
  label: string;
  /** 后端按文件头认出来的格式名（"TrueType" / "WOFF2" …），不是用户写的那个后缀。 */
  format: string;
  /** 字节数，字符串是为了不让它在中途被当数字四舍五入。 */
  size: string;
  url: string;
}
export async function http<T>(path: string, init?: RequestInit): Promise<T> {
  // FormData 时让浏览器自动设置 multipart 边界，绝不能手动覆盖 Content-Type。
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const headers = isFormData
    ? { ...(init?.headers || {}) }
    : { "Content-Type": "application/json", ...(init?.headers || {}) };
  const res = await fetch(backendUrl(path), {
    ...init,
    headers,
  });
  if (!res.ok) {
    let body = "";
    try {
      body = (await res.text()).slice(0, 240);
    } catch {
      /* ignore */
    }
    const url = (init && (init as any).method) ? `${(init as any).method} ${path}` : path;
    let detail: string | undefined;
    try { const parsed = JSON.parse(body); if (typeof parsed.detail === "string") detail = parsed.detail; } catch { /* 非 JSON 错误保留在诊断信息中 */ }
    throw Object.assign(new Error(`${url} → ${res.status}${body ? `: ${body}` : ""}`), { detail });
  }
  if (res.headers.get("content-type")?.includes("text/html")) {
    throw new Error("接口返回了网页，未连接到图库后端。请更新桌面版后重试。");
  }
  return res.json() as Promise<T>;
}

function qs(obj: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

// ---------- 图片 ----------


export const imagesApi = {
  copyFiles(paths: string[], folder_id: number | null): Promise<ImportResponse> {
    return http('/api/images/copy-files', { method: 'POST', body: JSON.stringify({ paths, folder_id }) });
  },
  presence(id: number): Promise<{ exists: boolean }> { return http(`/api/images/${id}/presence`); },
  list(query: FeedQuery = {}): Promise<FeedResponse> {
    return http<FeedResponse>(`/api/images${qs(query as Record<string, unknown>)}`);
  },
  detail(id: number): Promise<ImageDetail> {
    return http<ImageDetail>(`/api/images/${id}`);
  },
  setTags(id: number, tags: string[]): Promise<{ id: number; tags: string[] }> {
    return http(`/api/images/${id}/tags`, {
      method: "POST",
      body: JSON.stringify({ tags }),
    });
  },
  /** 真实移动磁盘文件 + 同步归类；moved=false 时只改了归类。 */
  assignFolder(
    id: number,
    folder_id: number | null,
  ): Promise<{
    id: number;
    folder_id: number | null;
    moved: boolean;
    renamed: boolean;
    path: string | null;
    kept: boolean;
  }> {
    return http(`/api/images/${id}/folder`, {
      method: "POST",
      body: JSON.stringify({ folder_id }),
    });
  },

  /** 批量真实移动；单个文件失败进 failed，不影响同批其它文件。 */
  bulkAssignFolder(
    image_ids: number[],
    folder_id: number | null,
  ): Promise<MoveResult> {
    return http(`/api/images/bulk-assign-folder`, {
      method: "POST",
      body: JSON.stringify({ image_ids, folder_id }),
    });
  },
  /**
   * 把一条媒体从图库移除。三种语义，别混（后端 routes/images.py 是同一套口径）：
   * - removeFile=true + purge=false：原件进系统回收站。右键「移入回收站」和 Delete 键走的都是这条。
   * - removeFile=true + purge=true：永久删除。界面上没有这个入口，只给 API 调用方显式 opt-in。
   * - removeFile=false：只删索引，磁盘原文件一个字节都不动。
   */
  remove(
    id: number,
    removeFile = false,
    purge = false,
  ): Promise<{ ok: boolean; removed_file: boolean; recycled: boolean; cleaned_previews: number }> {
    return http(
      `/api/images/${id}?remove_file=${removeFile}&purge=${purge}`,
      { method: "DELETE" },
    );
  },
  rename(id: number, filename: string): Promise<ImageSummary> {
    return http<ImageSummary>(`/api/images/${id}/filename`, {
      method: "PATCH",
      body: JSON.stringify({ filename }),
    });
  },
  /**
   * 把图片真的转 90° 写回原文件：`left` = 逆时针、`right` = 顺时针。
   * PNG 像素无损、ComfyUI 提示词等元数据原样保留；JPG/WebP 重编码。返回更新后的行（宽高已互换）。
   * 失败时 error.detail 是后端给的可直显中文原因（409 文件被占用 / 415 格式不支持 …）。
   */
  rotate(id: number, direction: "left" | "right"): Promise<ImageSummary> {
    return http<ImageSummary>(`/api/images/${id}/rotate`, {
      method: "POST",
      body: JSON.stringify({ direction }),
    });
  },
  /**
   * 裁切结果：更新后的行 + 那份备份的文件名。撤销必须把 backup 原样带回去，
   * 后端只认「这张图最新的那一份」是不是它 —— 它是这次操作的收据，不是路径。
   */
  crop(id: number, rect: CropRect): Promise<{ image: ImageSummary; backup: string }> {
    return http<{ image: ImageSummary; backup: string }>(`/api/images/${id}/crop`, {
      method: "POST",
      body: JSON.stringify(rect),
    });
  },
  /** 撤销刚刚那一次裁切：把 crop-undo 里那份原件原样写回（不重编码）。形状与 crop 一致。 */
  cropUndo(id: number, backup: string): Promise<{ image: ImageSummary; backup: string }> {
    return http<{ image: ImageSummary; backup: string }>(`/api/images/${id}/crop/undo`, {
      method: "POST",
      body: JSON.stringify({ backup }),
    });
  },
  reveal(id: number): Promise<{ ok: boolean; id: number; path: string; method: string }> {
    return http(`/api/images/${id}/reveal`, { method: "POST" });
  },
  /** 把素材原文件放进系统剪贴板（音频的「复制音频」走这条，粘进文件夹就是文件本身）。 */
  copyFile(id: number): Promise<{ ok: boolean; id: number; path: string; method: string }> {
    return http(`/api/images/${id}/copy-file`, { method: "POST" });
  },
  openPhotoshop(id: number): Promise<{ ok: boolean; id: number; path: string; method: string }> {
    return http(`/api/images/${id}/open-photoshop`, { method: "POST" });
  },
  /**
   * 把多个文件拖入当前文件夹。
   * - `folderId` 为 null/undefined → 仅入库收件箱，不分配文件夹；
   * - 否则后端会校验文件夹存在并自动指派。
   * 返回的 saved[] 与 skipped[] 各自带原因，前端用 toast 反馈。
   */
  import(files: File[], folderId: number | null | undefined): Promise<ImportResponse> {
    const fd = new FormData();
    for (const f of files) fd.append("files", f, f.name);
    if (folderId != null) fd.append("folder_id", String(folderId));
    return http<ImportResponse>("/api/images/import", { method: "POST", body: fd });
  },
};

// ---------- 「所有素材」统一流 ----------


export const itemsApi = {
  /** 图片 / 视频 / 音频 / 文本按同一时间轴混排；counts 不含 kinds 过滤。 */
  list(query: ItemFeedQuery = {}): Promise<ItemsResponse> {
    return http<ItemsResponse>(`/api/items${qs(query as Record<string, unknown>)}`);
  },
};

// ---------- 音频 ----------


export const audioApi = {
  /** 应用内播不了的容器（AudioEngine 解码失败）交给系统默认播放器。 */
  open(id: number): Promise<{ ok: boolean; id: number; path: string }> {
    return http(`/api/audio/${id}/open`, { method: "POST" });
  },
};

// ---------- 视频 ----------


export const videosApi = {
  /** 用系统默认播放器打开（App 内无法播放的容器）。 */
  open(id: number): Promise<{ ok: boolean; id: number; path: string }> {
    return http(`/api/videos/${id}/open`, { method: "POST" });
  },
  /** 把视频文件复制到系统剪贴板（可粘贴到资源管理器）。 */
  copy(id: number): Promise<{ ok: boolean; id: number; path: string; method: string }> {
    return http(`/api/videos/${id}/copy`, { method: "POST" });
  },
  /** 截取视频指定时刻作为封面。 */
  setCover(id: number, time: number): Promise<{ ok: boolean; id: number; cover_path: string | null }> {
    return http(`/api/videos/${id}/cover`, { method: "POST", body: JSON.stringify({ time }) });
  },
  /** 恢复默认封面（自动截取）。 */
  resetCover(id: number): Promise<{ ok: boolean; id: number; cover_path: string | null; reset: boolean }> {
    return http(`/api/videos/${id}/cover`, { method: "POST", body: JSON.stringify({ reset: true }) });
  },
  /** 上传自定义图片作为视频封面。 */
  uploadCover(id: number, file: File): Promise<{ ok: boolean; id: number; cover_path: string }> {
    const fd = new FormData();
    fd.append("file", file, file.name);
    return http(`/api/videos/${id}/cover/upload`, { method: "POST", body: fd });
  },
};


// ---------- 文件夹 ----------


export const foldersApi = {
  importDirectories(paths: string[]): Promise<{ copied: { id: number; name: string; path: string }[]; failed: { path: string; reason: string }[]; warnings: { path: string; reason: string }[] }> {
    return http('/api/folders/import-directories', { method: 'POST', body: JSON.stringify({ paths }) });
  },
  reorder(id: number, target_id: number | null, position: "before" | "after" | "inside" | "root"): Promise<{ ok: boolean }> {
    return http(`/api/folders/${id}/reorder`, {
      method: "POST", body: JSON.stringify({ target_id, position }),
    });
  },
  tree(): Promise<FolderNode[]> {
    return http<FolderNode[]>("/api/folders");
  },
  create(name: string, parent_id: number | null = null): Promise<FolderNode> {
    return http("/api/folders", {
      method: "POST",
      body: JSON.stringify({ name, parent_id }),
    });
  },
  rename(id: number, name: string): Promise<FolderNode> {
    return http(`/api/folders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
  },
  move(id: number, direction: "up" | "down"): Promise<{ ok: boolean }> {
    return http(`/api/folders/${id}/move?direction=${direction}`, { method: "POST" });
  },
  remove(id: number): Promise<{ ok: boolean }> {
    return http(`/api/folders/${id}`, { method: "DELETE" });
  },
  // 归档 = 只在图库里收起来，磁盘上的目录和文件一律不动（删除文件夹才是移进回收站）。
  archive(id: number): Promise<{ ok: boolean; archived: boolean; hidden_media: number; hidden_texts: number }> {
    return http(`/api/folders/${id}/archive`, { method: "POST" });
  },
  restore(id: number): Promise<{ ok: boolean; archived: boolean }> {
    return http(`/api/folders/${id}/restore`, { method: "POST" });
  },
  archived(): Promise<ArchivedFolder[]> {
    return http<ArchivedFolder[]>("/api/folders?archived=1");
  },
};

// ---------- 标签 ----------


export const tagsApi = {
  list(): Promise<TagInfo[]> {
    return http<TagInfo[]>("/api/tags");
  },
};

// ---------- 设置 / 扫描 ----------


export const settingsApi = {
  get(): Promise<ConfigOut> {
    return http<ConfigOut>("/api/settings");
  },
  update(patch: Partial<ConfigOut>): Promise<ConfigOut> {
    return http<ConfigOut>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  },
};

export const scanApi = {
  importDirectory(path: string): Promise<{ ok: boolean; path: string }> {
    return http("/api/directories/import", { method: "POST", body: JSON.stringify({ path }) });
  },
  validateDirectory(path: string): Promise<{ path: string }> {
    return http("/api/directories/validate", { method: "POST", body: JSON.stringify({ path }) });
  },
  start(path?: string): Promise<{ ok: boolean; target: string }> {
    return http("/api/scan", {
      method: "POST",
      body: JSON.stringify(path ? { path } : {}),
    });
  },
  progress(): Promise<ScanProgress> {
    return http<ScanProgress>("/api/scan/progress");
  },
};

// ---------- 健康检查（含媒体工具状态）----------

export const healthApi = {
  get(): Promise<HealthPayload> {
    return http<HealthPayload>("/api/health");
  },
};

export const statsApi = {
  get(): Promise<Stats> {
    return http<Stats>("/api/stats");
  },
};



// ---------- ComfyUI 集成 ----------


export const comfyuiApi = {
  /**
   * 探测 ComfyUI。传 url 就探那一条（设置页里「还没保存的草稿地址」），
   * 不传就探配置里生效的那一条。
   */
  status(url?: string): Promise<ComfyuiStatus> {
    const draft = url && url.trim() ? `?draft=${encodeURIComponent(url.trim())}` : "";
    return http<ComfyuiStatus>(`/api/integrations/comfyui/status${draft}`);
  },
  /** 扫本机 loopback，列出真正在跑的 ComfyUI。 */
  scan(): Promise<ComfyuiScanResult> {
    return http<ComfyuiScanResult>("/api/integrations/comfyui/scan");
  },
  updateConfig(patch: ComfyuiConfigUpdate): Promise<ComfyuiStatus> {
    return http<ComfyuiStatus>("/api/integrations/comfyui/config", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  },
  openWorkflow(id: number): Promise<OpenWorkflowResult> {
    return http<OpenWorkflowResult>(
      `/api/integrations/comfyui/open_workflow/${id}`,
      { method: "POST" },
    );
  },
};
export const appearanceApi = {
  /**
   * 把用户挑的那份字体收进数据目录。传的是原生文件框给的本机路径，读文件与验内容在后端。
   * 失败时抛的 Error 上带着后端那句人话（detail），设置页直接显示它——
   * 「.ttc 不支持」这种话只有后端说得准，前端不该自己编一份。
   */
  installFont(path: string): Promise<AppearanceFont> {
    return http<AppearanceFont>("/api/appearance/font", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
  },
  /** 恢复内置字体时把他挑的那份一起删掉，别留成数据目录里没人引用的几十 MB。 */
  deleteFont(id: string): Promise<{ ok: boolean; removed: boolean }> {
    return http<{ ok: boolean; removed: boolean }>(`/api/appearance/font/${id}`, { method: "DELETE" });
  },
  /** 给 FontFace 用的绝对地址。它不走 fetch，所以拿不到 http() 那层 backendUrl 拼接。 */
  fontUrl(id: string): string {
    return backendUrl(`/api/appearance/font/${id}`);
  },
};
