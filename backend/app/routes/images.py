"""/api/images 路由：feed / detail / 删除 / 标签 / 收藏。"""
from __future__ import annotations

import logging
import asyncio
import os
import re
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile

from .. import image_ops, repository
from ..config import inbox_dir
from ..folder_storage import move_image, move_images, target_directory

log = logging.getLogger(__name__)
from ..db import get_pool
from ..indexer import get_indexer
from ..events import get_bus
from ..models import (
    ImageDetail,
    ImportResponse,
    ImportResultItem,
    ImportSkippedItem,
)

router = APIRouter(prefix="/api/images", tags=["images"])

# 扩展名 → Content-Type。Windows 上 mimetypes 是查注册表的：机器上没注册过 .webp（干净系统、
# CI runner）时 Starlette 只能给 application/octet-stream，本机因为装过浏览器所以永远猜得对，
# 这一条就只在别人的机器上红。和 videos.py、audio.py 同一口径：自己带表，不问宿主。
# 表里没有的（音频走 /api/audio、视频走 /api/videos，这条路理论上只会碰到 IMAGE_EXTS）仍回退
# 到 mimetypes，行为与改动前一致。
_IMAGE_MIME = {
    ".gif": "image/gif",
    ".jpeg": "image/jpeg",
    ".jfif": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}


@router.get("")
def list_images(
    folder_id: int | None = None,
    q: str | None = None,
    tag: str | None = None,
    model: str | None = None,
    kind: str | None = None,
    # 取值集合与 /api/items 的 sort 逐字符一致：前端一个 store 同时喂两条路
    sort: str = Query(default="mtime_desc", pattern="^(mtime_desc|name_asc)$"),
    limit: int = Query(default=500, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
):
    items, total = repository.feed(
        folder_id=folder_id,
        q=q,
        tag=tag,
        model=model,
        kind=kind,
        sort=sort,
        limit=limit,
        offset=offset,
    )
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@router.get("/{image_id}")
def get_image(image_id: int) -> ImageDetail:
    row = repository.image_detail(image_id)
    if not row:
        raise HTTPException(404, "图片不存在")
    return row


@router.get("/{image_id}/file")
def get_original(
    image_id: int,
    request: Request,
    max: int | None = Query(default=None, ge=64, le=4096),
    fit: Literal["psd-portrait"] | None = None,
):
    """返回原图字节流（Lightbox / Feed 预览用）。

    参数：
    - max: 可选，缩放后最长边（像素）。None/缺省 = 原图。
      例如 max=1024 把图缩到最长边 1024 像素再返回（WebP 编码，落盘缓存到 previews/）。
      feed 用 ?max=1024 拿 ~200KB 预览代替 2-5MB 原图。

    缓存策略：预览按原文件内容摘要隔离；浏览器每次用内容 ETag 校验。
    不按时间新旧判断内容一致，防止导入保留旧时间的文件时错用历史预览。
    """
    import email.utils
    import mimetypes
    from pathlib import Path
    from fastapi.responses import FileResponse, Response
    from ..db import get_pool

    row = get_pool().main().execute(
        "SELECT path, filename, mtime, kind FROM images WHERE id = ?", (image_id,)
    ).fetchone()
    if not row:
        raise HTTPException(404, "图片不存在")
    p = Path(row["path"])
    if not p.exists():
        raise HTTPException(404, "原文件不存在")
    if (row["kind"] or "image") == "audio" and (max is not None or fit is not None):
        raise HTTPException(400, "音频不支持图片预览，请用 /api/audio 的波形与文件接口")
    mtime = float(row["mtime"] or 0.0)
    stat = p.stat()

    # PSD 无法由浏览器直接显示；即使未指定 max，也返回完整分辨率的合成图。
    is_psd = p.suffix.lower() == ".psd"
    if fit is not None and (not is_psd or max is None):
        raise HTTPException(400, "该预览裁切仅适用于带 max 参数的 PSD 请求")
    if max is not None or is_psd:
        from ..thumbnails import generate_preview
        preview_path = generate_preview(
            p,
            image_id,
            max,
            crop_aspect=(9, 16) if fit == "psd-portrait" else None,
        )
        if preview_path is None:
            if is_psd:
                raise HTTPException(422, "PSD 合成预览生成失败，请确认文件完整且受支持")
            raise HTTPException(500, "预览生成失败")
        preview_stat = preview_path.stat()
        serve_path = preview_path
        fname_stem = Path(row["filename"]).stem
        serve_filename = f"{fname_stem}_{'max' + str(max) if max is not None else 'preview'}.webp"
        etag = f'"{int(mtime)}-{stat.st_size}-max{max}-{preview_stat.st_size}"'
        last_modified_dt = email.utils.formatdate(preview_stat.st_mtime, usegmt=True)
    else:
        serve_path = p
        serve_filename = row["filename"]
        etag = f'"{int(mtime)}-{stat.st_size}"'
        last_modified_dt = email.utils.formatdate(mtime, usegmt=True)

    # Only a byte-level validator can distinguish replacements with preserved timestamps.
    import hashlib
    with serve_path.open("rb") as content:
        digest = hashlib.file_digest(content, "sha256").hexdigest()
    etag = f'"{digest}-max{max}"'
    if_none_match = request.headers.get("if-none-match")
    if if_none_match == etag:
        return Response(
            status_code=304,
            headers={
                "ETag": etag,
                "Last-Modified": last_modified_dt,
                "Cache-Control": "private, no-cache",
            },
        )

    return FileResponse(
        serve_path,
        filename=serve_filename,
        # 预览永远是一只 WebP，原图按扩展名点名；两种都优先走 _IMAGE_MIME，不问宿主注册表
        media_type=_IMAGE_MIME.get(Path(serve_filename).suffix.lower())
        or mimetypes.guess_type(serve_filename)[0],
        headers={
            "ETag": etag,
            "Last-Modified": last_modified_dt,
            "Cache-Control": "private, no-cache",
        },
    )


@router.post("/{image_id}/open-photoshop")
def open_in_photoshop(image_id: int):
    """用已安装的 Adobe Photoshop 打开原始 PSD 文件。"""
    import platform
    import subprocess

    row = get_pool().main().execute(
        "SELECT path FROM images WHERE id = ?", (image_id,)
    ).fetchone()
    if not row:
        raise HTTPException(404, "图片不存在")
    path = Path(row["path"])
    if path.suffix.lower() != ".psd":
        raise HTTPException(400, "此操作仅支持 PSD 文件")
    if not path.is_file():
        raise HTTPException(404, "PSD 原文件不存在")
    if platform.system() != "Windows":
        raise HTTPException(501, "在 Photoshop 中打开目前仅支持 Windows")

    from ..photoshop import find_photoshop_executable

    executable = find_photoshop_executable()
    if executable is None:
        raise HTTPException(503, "未找到 Adobe Photoshop，请确认已安装后重试")
    try:
        subprocess.Popen(
            [str(executable), str(path.resolve())],
            cwd=str(path.parent),
            close_fds=True,
        )
    except OSError as error:
        log.warning("Photoshop launch failed for %s: %s", path, error)
        raise HTTPException(500, "启动 Adobe Photoshop 失败") from error
    return {"ok": True, "id": image_id, "path": str(path), "method": "photoshop"}


@router.delete("/{image_id}")
def delete_image(image_id: int, remove_file: bool = True, purge: bool = False):
    """删图片/视频的索引行，并按参数决定磁盘原件怎么走。三种语义别混：

    - remove_file=True + purge=False（默认，右键「移入回收站」）：
        原件进系统回收站，再删 DB 行、thumb、previews、视频参考帧
    - remove_file=True + purge=True：永久删原件。API 层的显式 opt-in，界面上没有这个按钮
    - remove_file=False（「仅从图库移除」）：原文件不动，只删 DB 行 + 清缓存

    404 → 图片不存在
    400 → 回收站不可用或搬不动（网络路径、可移动盘、被占用……）。此刻文件与索引都在
          原处，用户看得见也能重试；绝不为了「报删除成功」退化成永久删除。
    500 → purge=True 时永久删原件遇到 OSError
    """
    if not remove_file:
        conn = get_pool().main()
        row = conn.execute("SELECT id FROM images WHERE id = ?", (image_id,)).fetchone()
        if not row:
            raise HTTPException(404, "图片不存在")
        cleaned = 0
        from ..config import previews_dir
        pd = previews_dir()
        if pd.exists():
            for f in pd.glob(f"{image_id}_max*.webp"):
                try:
                    f.unlink()
                    cleaned += 1
                except OSError:
                    pass
        from ..video_prompts import purge_video_frame_files
        cleaned += purge_video_frame_files(image_id)
        conn.execute("DELETE FROM images WHERE id = ?", (image_id,))
        return {"ok": True, "id": image_id, "removed_file": False, "cleaned_previews": cleaned}

    try:
        result = repository.delete_image_files(image_id, purge=purge)
    except repository.RenameError as e:
        if str(e) == "not_found":
            raise HTTPException(404, "图片不存在")
        raise HTTPException(500, str(e))
    except ValueError as e:
        # app.recycle 的守卫：不是 Windows、网络路径、非固定磁盘
        raise HTTPException(400, f"移入回收站失败：{e}") from e
    except OSError as e:
        # COM 每一步都查 HRESULT；走到这里说明没搬成，同样不是永久删除
        if purge:
            raise HTTPException(500, f"删除文件失败: {e}") from e
        raise HTTPException(400, f"移入回收站失败：{e}") from e
    return {"ok": True, **result}


@router.post("/{image_id}/tags")
def update_tags(image_id: int, payload: dict):
    tags = payload.get("tags", []) or []
    if not repository.image_detail(image_id):
        raise HTTPException(404, "图片不存在")
    cleaned = repository.set_tags(image_id, tags)
    return {"id": image_id, "tags": cleaned}


@router.post("/{image_id}/folder")
def update_folder(image_id: int, payload: dict):
    """把图片/视频移动到目标文件夹：真实移动磁盘文件 + 同步索引与归属。

    返回 moved/renamed/kept：moved=false 表示只改了归类（外部监听目录里的文件
    不会被应用搬走，或文件本来就在目标目录）。
    """
    folder_id = payload.get("folder_id")
    if folder_id is not None and (not isinstance(folder_id, int) or isinstance(folder_id, bool)):
        raise HTTPException(400, "folder_id 必须为 int 或 null")
    if not repository.image_detail(image_id):
        raise HTTPException(404, "图片不存在")
    if folder_id is not None:
        # 校验文件夹存在
        conn = get_pool().main()
        exists = conn.execute("SELECT id FROM folders WHERE id = ?", (folder_id,)).fetchone()
        if not exists:
            raise HTTPException(404, "文件夹不存在")
    try:
        result = move_image(image_id, folder_id)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    moved = result["moved"][0] if result["moved"] else None
    return {
        "id": image_id,
        "folder_id": folder_id,
        "moved": bool(moved),
        "renamed": bool(moved and moved["renamed"]),
        "path": moved["path"] if moved else None,
        "kept": bool(result["kept"])
    }


@router.post("/bulk-assign-folder")
def bulk_update_folder(payload: dict):
    """把多张图批量移动到指定 user folder（替换式）。

    body: ``{"image_ids": [int, ...], "folder_id": int | null}``

    - folder_id=null：把图从所有 user folder 移出（保留 system folder 自动挂的归属）；
      文件本来就在应用自己的目录里时搬回收件箱，外部监听目录里的文件保持原位
    - folder_id=int：必须存在且 is_system=0，文件真实搬进该夹的磁盘目录
    - 单个文件失败（被占用等）进 failed，不影响同批其它文件
    """
    image_ids = payload.get("image_ids") or []
    if not isinstance(image_ids, list) or not image_ids:
        raise HTTPException(400, "image_ids 必须为非空数组")
    cleaned_ids: list[int] = []
    for x in image_ids:
        if isinstance(x, int) and not isinstance(x, bool):
            cleaned_ids.append(x)
    if not cleaned_ids:
        raise HTTPException(400, "image_ids 没有合法的 int 元素")
    folder_id = payload.get("folder_id")
    if folder_id is not None and (not isinstance(folder_id, int) or isinstance(folder_id, bool)):
        raise HTTPException(400, "folder_id 必须为 int 或 null")
    try:
        result = move_images(cleaned_ids, folder_id)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {
        "ids": result["ids"],
        "folder_id": folder_id,
        "moved": result["moved"],
        "kept": result["kept"],
        "failed": result["failed"]
    }


@router.patch("/{image_id}/filename")
def rename_image(image_id: int, payload: dict):
    """重命名图片文件 + 更新索引。

    body: { "filename": "<新文件名>" }
    成功 → 200 + 更新后的 ImageSummary
    404 → 图片不存在或原文件已被移走
    400 → 文件名非法
    409 → 同目录已有同名文件
    """
    new_filename = payload.get("filename") if isinstance(payload, dict) else None
    try:
        updated = repository.rename_image(image_id, new_filename or "")
    except repository.RenameError as e:
        msg = str(e)
        if msg == "not_found":
            raise HTTPException(404, "图片不存在")
        if msg == "目标文件已存在":
            raise HTTPException(409, msg)
        raise HTTPException(400, msg)
    return updated


def _edit_http(msg: str) -> tuple[int, str]:
    """原地编辑（旋转 / 裁切 / 撤销裁切）的校验错 → 状态码 + 能直接显示的中文。"""
    if msg == "not_found":
        return 404, "图片不存在"
    if msg in ("原文件不存在", "没有可撤销的裁切"):
        return 404, msg
    if msg.startswith("只有图片可以"):
        return 415, msg
    return 400, msg


def _image_op_http(e: image_ops.ImageOpError) -> HTTPException:
    """image_ops 那四类失败的口径：409 被占用 / 415 格式不认 / 500 落盘失败 / 422 其余读不出。"""
    if isinstance(e, image_ops.ImageOpBusy):
        return HTTPException(409, str(e))
    if isinstance(e, image_ops.ImageOpUnsupported):
        return HTTPException(415, str(e))
    if isinstance(e, image_ops.ImageOpWriteFailed):
        return HTTPException(500, str(e))
    return HTTPException(422, str(e))


@router.post("/{image_id}/rotate")
def rotate_image(image_id: int, payload: dict):
    """把图片真的转 90° 存回原文件（left = 逆时针，right = 顺时针）。

    body: { "direction": "left" | "right" }
    成功 → 200 + 更新后的 ImageSummary（宽高已互换）
    400 direction 非法 / 404 图片不存在或原文件已被移走 / 409 文件被别的程序占用
    415 该格式不支持旋转（PSD、动画 PNG、非图片）/ 422 读不出来或保存失败（含超大图）
    500 落盘失败

    写成同步 def 是故意的：FastAPI 把同步路由丢线程池，31MB 的 PNG 实测约 0.8s，
    用 async def 会把事件循环堵住（预览和 WS 一起卡）。
    """
    direction = payload.get("direction") if isinstance(payload, dict) else None
    try:
        updated = repository.rotate_image(
            image_id, direction if isinstance(direction, str) else ""
        )
    except repository.EditError as e:
        raise HTTPException(*_edit_http(str(e)))
    except image_ops.ImageOpError as e:
        raise _image_op_http(e)
    return updated


@router.post("/{image_id}/crop")
def crop_image(image_id: int, payload: dict):
    """按框裁一块下来存回原文件。像素是新的，ComfyUI 的 prompt / workflow 那些元数据照旧搬走。

    body: { "x": int, "y": int, "w": int, "h": int }
    这四个数说的是**用户看到的那一版画面**上的整数像素（已按 EXIF 摆正，和预览里 <img>
    显示的是同一版）。后端读文件时会再摆正一次，所以手机拍的竖图不会把横着的框裁歪。
    成功 → 200 + {"image": 更新后的 ImageSummary, "backup": 裁之前那份原件的文件名}
    400 参数不对 / 404 图片不存在或原件被移走 / 409 文件被别的程序占用
    415 该格式不支持裁切（PSD、动画 PNG、非图片）/ 422 框越界或太小、整图、读不出、存不回
    500 落盘失败
    """
    try:
        result = repository.crop_image(
            image_id, payload if isinstance(payload, dict) else None
        )
    except repository.EditError as e:
        raise HTTPException(*_edit_http(str(e)))
    except image_ops.ImageOpError as e:
        raise _image_op_http(e)
    return result


@router.post("/{image_id}/crop/undo")
def undo_image_crop(image_id: int, payload: dict):
    """撤销刚才那一次裁切：把 crop-undo 里那份原件原样写回去（不重编码）。

    body: { "backup": 裁切接口还给你的名字 }
    名字对不上这张图最新的那一份就 400 停手——撤销必须是「刚刚那一刀」，不能顺手把
    更早的某次裁切也吞了。没有备份 → 404。成功 → 200，形状和裁切接口一样。
    """
    backup = payload.get("backup") if isinstance(payload, dict) else None
    try:
        result = repository.restore_crop(
            image_id, backup if isinstance(backup, str) else ""
        )
    except repository.EditError as e:
        raise HTTPException(*_edit_http(str(e)))
    except image_ops.ImageOpError as e:
        raise _image_op_http(e)
    return result


@router.post("/{image_id}/copy-file")
def copy_image_file_clipboard(image_id: int):
    """把素材原文件放进系统剪贴板，可直接粘贴进资源管理器。

    音频走这条：浏览器剪贴板写不出「一个音频文件」，必须落回原生文件组。
    图片 / 视频仍各自保留自己的位图复制与文件复制入口，这里只是补齐音频缺口。
    """
    from ..clipboard_routes import copy_row_file_to_clipboard

    path_str = repository.image_reveal_path(image_id)
    if not path_str:
        raise HTTPException(404, "图片或文件不存在")
    return copy_row_file_to_clipboard(image_id, path_str, "素材")


@router.post("/{image_id}/reveal")
def reveal_image(image_id: int):
    """在操作系统默认文件管理器里打开图片所在位置。

    多策略兜底（按顺序尝试）：
    - Windows: explorer /select,path → explorer.exe 父目录 → os.startfile 父目录
    - macOS:   open -R path → open 父目录
    - 其它:    xdg-open 父目录

    即便所有策略失败（headless 容器无 GUI），只要 path 存在就返回 200，
    前端通过 method 字段知道是否真启动了 Shell，避免无意义的 500。
    """
    import logging
    import platform
    import subprocess
    from pathlib import Path

    path_str = repository.image_reveal_path(image_id)
    if not path_str:
        raise HTTPException(404, "图片或文件不存在")
    p = Path(path_str)
    parent = p.parent
    system = platform.system().lower()
    log = logging.getLogger(__name__)

    chosen = ""

    def try_exec(name, fn):
        nonlocal chosen
        if chosen:
            return True
        try:
            fn()
            chosen = name
            return True
        except (OSError, FileNotFoundError, ValueError) as e:
            log.debug("reveal fallback %s failed: %s", name, e)
            return False

    if system == "windows":
        from ..windows_reveal import reveal_file
        try_exec("shell-select", lambda: reveal_file(p))
        if not chosen:
            try_exec("explorer-dir", lambda: subprocess.Popen(
                ["explorer.exe", str(parent)], close_fds=True,
            ))
        if not chosen and hasattr(os, "startfile"):
            try_exec("startfile-dir", lambda: os.startfile(str(parent)))
    elif system == "darwin":
        try_exec("open-R", lambda: subprocess.Popen(["open", "-R", str(p)]))
        if not chosen:
            try_exec("open-dir", lambda: subprocess.Popen(["open", str(parent)]))
    else:
        try_exec("xdg-open-dir", lambda: subprocess.Popen(["xdg-open", str(parent)]))

    return {
        "ok": True,
        "id": image_id,
        "path": str(p),
        "method": chosen or "noop",
        "platform": system,
    }


from ..parser import AUDIO_EXTS, SUPPORTED_EXTS, VIDEO_EXTS
_ALLOWED_EXTS = SUPPORTED_EXTS
_MAX_IMAGE_BYTES = 100 * 1024 * 1024  # 100 MB 图片单文件上限
_MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB 视频单文件上限
# 音频单独一档，和 file_transfer.copy_files 的拖目录上限对齐：
# 24bit/96kHz 的 FLAC 母带动辄 100-500MB，落到 100MB 的图片上限会被判 too_large。
_MAX_AUDIO_BYTES = 200 * 1024 * 1024  # 200 MB 音频单文件上限
_FILENAME_BAD = re.compile(r"[\\/\x00-\x1f\x7f]+")
_FILENAME_TRAILING_DOTS = re.compile(r"^[.]+|[.]+$")


def _sanitize_filename(raw: str) -> str:
    """把用户拖入的文件名清洗成安全的目标名。

    - 去掉所有路径分隔符（含 Windows 反斜杠 + 正斜杠）和控制字符；
    - 去掉首尾点（避免 ".png" / "..png" 这类容易出问题的名）；
    - 空名 / 全清洗掉 → 返回 None，由调用方换成默认名。
    """
    if not raw:
        return None
    # 取 basename：手动剥路径部分
    name = raw.replace("\\", "/").rsplit("/", 1)[-1]
    cleaned = _FILENAME_BAD.sub("_", name).strip().strip(".")
    cleaned = _FILENAME_TRAILING_DOTS.sub("", cleaned)
    return cleaned or None


def _ensure_unique(target_dir: Path, filename: str) -> Path:
    """同名追加 _1 _2 直到不冲突。"""
    target = target_dir / filename
    if not target.exists():
        return target
    stem = target.stem
    ext = target.suffix
    i = 1
    while True:
        cand = target_dir / f"{stem}_{i}{ext}"
        if not cand.exists():
            return cand
        i += 1
        if i > 9999:  # 防止极端情况死循环
            raise HTTPException(500, "收件箱内同名文件过多")


@router.post("/import")
def import_images(
    files: list[UploadFile] = File(..., description="拖入的图片文件"),
    folder_id: int | None = Form(default=None, description="目标虚拟文件夹 id；None = 不分配文件夹"),
):
    """把拖入的文件保存到 data/inbox/ 并立即入库；可选自动归到指定文件夹。

    - 仅接收 indexer 的 SUPPORTED_EXTS（图片 + 视频），其它进 skipped 列表。
    - 文件名冲突自动追加 _1 _2...
    - 直接调用 Indexer._process_path_sync 索引，不走 watchdog（inbox 不在 watch_dirs）。
    - folder_id 校验存在；不存在 → 400。
    """
    if not files:
        raise HTTPException(400, "files 不能为空")

    # 校验 folder_id（如有）
    if folder_id is not None:
        from ..db import get_pool

        row = (
            get_pool()
            .main()
            .execute("SELECT id FROM folders WHERE id = ?", (folder_id,))
            .fetchone()
        )
        if not row:
            raise HTTPException(400, f"文件夹 {folder_id} 不存在")

    try:
        inbox = target_directory(folder_id)
    except (ValueError, OSError) as error:
        raise HTTPException(400, str(error)) from error
    indexer = get_indexer()
    saved: list[ImportResultItem] = []
    skipped: list[ImportSkippedItem] = []

    for f in files:
        original_name = f.filename or ""
        ext = Path(original_name).suffix.lower()
        if ext not in _ALLOWED_EXTS:
            skipped.append(
                ImportSkippedItem(filename=original_name, reason="unsupported_format")
            )
            continue

        safe_name = _sanitize_filename(original_name)
        if not safe_name:
            safe_name = f"image{ext}"

        try:
            target = _ensure_unique(inbox, safe_name)
        except HTTPException:
            skipped.append(
                ImportSkippedItem(filename=original_name, reason="name_collision_exhausted")
            )
            continue

        try:
            content = f.file.read()
            max_bytes = (
                _MAX_VIDEO_BYTES if ext in VIDEO_EXTS
                else _MAX_AUDIO_BYTES if ext in AUDIO_EXTS
                else _MAX_IMAGE_BYTES
            )
            if len(content) > max_bytes:
                skipped.append(
                    ImportSkippedItem(filename=original_name, reason="too_large")
                )
                continue
            target.write_bytes(content)
        except OSError as e:
            log.warning("write failed: %s (%s)", target, e)
            skipped.append(
                ImportSkippedItem(filename=original_name, reason="write_failed")
            )
            continue

        payload = indexer._process_path_sync(target)
        if not payload:
            skipped.append(
                ImportSkippedItem(filename=target.name, reason="indexed_failed")
            )
            continue

        image_id = payload["id"]
        if folder_id is not None:
            repository.assign_folder(image_id, folder_id)

        # 回给前端的这一条必须是 feed 口径（thumbnail_url / original_url 都在里面）：
        # 「再次创作」拿它直接画参考位，只给 id / filename / path 就是一张坏图。
        summary = repository.image_summary(image_id)
        if summary is None:
            # 刚写进去的行读不到 = 库里根本没有这一条，回一份画不出图的空壳
            # 不如照实说没入库（前端那句是「索引失败」）。
            skipped.append(
                ImportSkippedItem(filename=target.name, reason="indexed_failed")
            )
            continue

        # 拖入的图入库后必须像 watchdog 一样广播 image_indexed，
        # 否则前端 WS 不会刷新 feed，缩略图要等手动刷新才出现。
        # 走 indexer 自带的 emit 路径：与 watchdog `_flush_pending` 同源，
        # 复用 lifespan 启动时挂上的主 asyncio 循环。
        if not indexer.emit_event_sync(payload):
            # 没有可用的运行中循环（单元测试 / 同步脚本）→ 直接同步 publish 兜底。
            try:
                asyncio.run(get_bus().publish(payload))
            except RuntimeError:
                pass

        saved.append(ImportResultItem(**summary))

    return ImportResponse(
        saved=saved,
        skipped=skipped,
        folder_id=folder_id,
        inbox_dir=str(inbox),
    )


@router.post("/copy-files")
@router.post("/move-files", include_in_schema=False)
def copy_dropped_files(payload: dict):
    from ..file_transfer import copy_files
    paths = payload.get('paths')
    if not isinstance(paths, list) or not paths or len(paths) > 2000 or any(not isinstance(p, str) or not Path(p).is_absolute() for p in paths):
        raise HTTPException(400, '请提供有效的本地图片路径')
    folder_id = payload.get('folder_id')
    if folder_id is not None and (not isinstance(folder_id, int) or isinstance(folder_id, bool)):
        raise HTTPException(400, '文件夹无效')
    try:
        return copy_files(paths, folder_id)
    except (ValueError, OSError) as error:
        raise HTTPException(400, str(error)) from error


@router.get("/{image_id}/presence")
def image_presence(image_id: int):
    row = repository.image_detail(image_id)
    if not row:
        return {"exists": False}
    try:
        Path(row['path']).stat()
    except FileNotFoundError:
        payload = get_indexer()._process_path_sync(Path(row['path']), remove=True)
        if payload:
            get_indexer().emit_event_sync(payload)
        return {"exists": False}
    except OSError:
        return {"exists": True}
    return {"exists": True}
