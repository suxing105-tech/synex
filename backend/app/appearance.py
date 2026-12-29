"""外观 —— 用户自己挑的界面字体文件存在哪儿、怎么认。

界面本身不读这里：字体是前端用 FontFace 挂上去的。后端只负责两件事，
而这两件事都不适合放在浏览器里做：

1. 把用户挑的那份文件收进数据目录。界面刷新、换 WebView、重装都不必再回去
   问用户「那份字体在哪」——浏览器的 localStorage 只存得下一个 id，存不了路径，
   更不该把用户本机路径当运行期依赖（文件被移走就是永久白屏一次）。
2. 认文件。用户从文件框里能选出任何后缀，而这份内容会直接进 WebView 的字体栈。
   所以认的是文件头的魔数而不是扩展名：扩展名是可以随便改的，魔数不能。

字体文件不可变：内容一样 → id 一样 → 不重复存。换字体就是换 id，
旧那份留在原地直到用户点「恢复内置」时被删（见 delete_font）。
"""
from __future__ import annotations

import hashlib
import re
from pathlib import Path

from . import config


MAX_FONT_BYTES = 20 * 1024 * 1024

#: 文件头 4 个字节 → (扩展名, 中文名)。这里的名单就是前端 <input type=file> 的筛子，
#: 两边不一致时用户在原生框里选得中、后端却说不要，那才叫难看的失败。
SIGNATURES: dict[bytes, tuple[str, str]] = {
    b"\x00\x01\x00\x00": ("ttf", "TrueType"),
    b"OTTO": ("otf", "OpenType (CFF)"),
    b"true": ("ttf", "TrueType (Mac)"),
    b"wOFF": ("woff", "WOFF"),
    b"wOF2": ("woff2", "WOFF2"),
}

#: 认得出但不给用：Chromium 的 FontFace 不认 TrueType 集合，收下来就是界面静默不变。
REJECTED: dict[bytes, str] = {
    b"ttcf": "这是 TrueType 集合（.ttc，一个字库里装了好几套字），界面加载不了。请选单个的 .ttf / .otf / .woff / .woff2。",
}

EXTENSION_MIME = {
    "ttf": "font/ttf",
    "otf": "font/otf",
    "woff": "font/woff",
    "woff2": "font/woff2",
}

ID_RE = re.compile(r"^[0-9a-f]{16}$")


class FontError(ValueError):
    """一句话能说给用户听的失败原因。路由层原样转成 400，不再套一层。"""


def detect_format(head: bytes) -> tuple[str, str]:
    """按文件头认格式，返回 (扩展名, 中文名)。认不出或明确不收的抛 FontError。"""
    for magic, reject in REJECTED.items():
        if head.startswith(magic):
            raise FontError(reject)
    for magic, (ext, label) in SIGNATURES.items():
        if head.startswith(magic):
            return ext, label
    raise FontError("这不像一份字体文件（文件头对不上 ttf / otf / woff / woff2）。")


def font_id(payload: bytes) -> str:
    return hashlib.sha1(payload).hexdigest()[:16]


def mime_for(ext: str) -> str:
    return EXTENSION_MIME.get(ext, "application/octet-stream")


def _label_from_path(path: Path) -> str:
    """给用户看的名字：原文件名去掉后缀。字体真名在文件里，读它得解析 name 表，
    为一个显示用的字符串引一份字体解析库不值，而且用户认的就是他自己挑的那个文件名。"""
    stem = path.stem.strip()
    return stem[:64] or "未命名字体"


def install_font(source: str | Path) -> dict[str, str]:
    """把用户挑的那份字体收进数据目录，返回 {id, label, format, size}。

    同一份内容再挑一次不会多存一份（id 就是内容哈希），所以「挑错了又挑回来」
    这种来回不留垃圾。
    """
    # 先看原始字符串，再构造 Path：Path("") 是 "."，一个「没选文件」的
    # 空值会被后面那句报成「找不到这份文件：.」，用户看了一头雾水。
    raw = str(source).strip()
    if not raw:
        raise FontError("没有选文件。")
    path = Path(raw).expanduser()
    try:
        if not path.is_file():
            raise FontError(f"找不到这份文件：{path}")
    except OSError as exc:  # 路径太长、盘已拔出、网络驱动器断了
        raise FontError(f"打不开这份文件：{exc}") from exc

    size = path.stat().st_size
    if size == 0:
        raise FontError("这份文件是空的。")
    if size > MAX_FONT_BYTES:
        raise FontError(f"字体文件超过 {MAX_FONT_BYTES // (1024 * 1024)} MB，界面加载它会明显拖慢启动。")

    with path.open("rb") as handle:
        head = handle.read(16)
    ext, label_format = detect_format(head)

    payload = path.read_bytes()
    if len(payload) > MAX_FONT_BYTES:  # stat 之后文件被换掉了，按实际读到的再说一次
        raise FontError(f"字体文件超过 {MAX_FONT_BYTES // (1024 * 1024)} MB，界面加载它会明显拖慢启动。")

    identifier = font_id(payload)
    root = config.appearance_font_dir().resolve()
    target = (root / f"{identifier}.{ext}").resolve()
    # id 是自己算的十六进制，正常不可能越界；这一步是给「以后有人改 id 的算法」留的闸
    if target.parent != root:
        raise FontError("字体文件名不合法。")
    try:
        # xb 而不是 wb：两个请求同时收同一份字体时，后到的那个不该把先写好的覆盖一遍。
        with target.open("xb") as handle:
            handle.write(payload)
    except FileExistsError:
        pass  # 已经在册，内容一样（id 就是内容哈希），没有要补的东西

    return {
        "id": identifier,
        "label": _label_from_path(path),
        "format": label_format,
        "size": str(size),
        "url": f"/api/appearance/font/{identifier}",
    }


def _find(identifier: str) -> Path | None:
    if not ID_RE.match(identifier):
        return None
    root = config.appearance_font_dir()
    for ext in EXTENSION_MIME:
        candidate = root / f"{identifier}.{ext}"
        if candidate.is_file():
            return candidate
    return None


def load_font(identifier: str) -> tuple[Path, str]:
    """按 id 取文件，顺带给 MIME。找不到抛 FontError（路由转 404）。"""
    found = _find(identifier)
    if found is None:
        raise FontError("这份字体已经不在了，重新选一次就行。")
    return found, mime_for(found.suffix.lstrip(".").lower())


def delete_font(identifier: str) -> bool:
    """用户恢复内置字体时把他挑的那份删掉：留着没人引用，就是一堆躺在数据目录里的几十 MB。

    只按 id 删单个文件，不做目录级清理——字体是用户的东西，
    任何「顺手清一下老文件」的判断都可能删掉他正在用的那一份。
    """
    found = _find(identifier)
    if found is None:
        return False
    found.unlink(missing_ok=True)
    return True


__all__ = [
    "FontError",
    "MAX_FONT_BYTES",
    "delete_font",
    "detect_format",
    "font_id",
    "install_font",
    "load_font",
    "mime_for",
]
