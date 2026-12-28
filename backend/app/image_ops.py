"""图片原地编辑：旋转 90°、按框裁一块，之后元数据原样搬运。

为什么不能「就一句 Pillow」：实测 Pillow 12.3 存 PNG 时不会把原文件的
tEXt / iTXt / zTXt 写回去（im.info 里看得见 prompt / workflow，save 之后整条
chunk 没了），顺手还丢掉 pHYs / cHRM。而在这个项目里那些 chunk 就是用户的
ComfyUI 工作流和提示词 —— 「点一下旋转按钮把工作流清掉」比不转更糟。
所以这里只把像素交给 Pillow，元数据按 chunk 整段字节从原文件搬回新文件。

JPEG 同理但做不到逐字节：旋转必须重编码。Pillow 认得的（EXIF / ICC / DPI /
注释 / 量化表 / 色度采样 / 是否 progressive）显式传回去；Pillow 不认的
APP13(Photoshop IRB) 与 APP1(XMP) 用 extra 原样搬。已知不搬 APP14 Adobe
（新文件按 JFIF APP0 表述，色度转换仍走标准 YCbCr）。
"""
from __future__ import annotations

import io
import os
import struct
from pathlib import Path

ROTATE_DIRECTIONS = ("left", "right")
"""left = 逆时针 90°，right = 顺时针 90°（以用户看到的画面为基准）。"""

SUPPORTED_EDIT_EXTS = {".png", ".webp", ".jpg", ".jpeg"}
"""PSD 不在里面：写不回 PSD，只能拒绝，不能偷偷把它变成 PNG。"""

CROP_MIN_EDGE = 8
"""裁出来最短一边至少这么多像素。再小就是手滑拖出一个点：既不是任何人想要的图，
下游 ComfyUI 那几条工作流也吃不下，所以宁可在这里停手，别写进库再让人猜哪坏了。"""


class ImageOpError(Exception):
    """旋转失败基类；HTTP 层按子类映射状态码。"""


class ImageOpUnsupported(ImageOpError):
    """这个文件转不了（→ 415）。"""


class ImageOpDecodeFailed(ImageOpError):
    """读不出来 / 编码失败 / 图太大（→ 422）。"""


class ImageOpBusy(ImageOpError):
    """文件或目录正被别的程序占用（→ 409）。"""


class ImageOpWriteFailed(ImageOpError):
    """落盘失败（→ 500）。"""


# ---------- PNG：chunk 整段搬运 ----------

_PNG_SIG = b"\x89PNG\r\n\x1a\n"

# 原样搬走的 ancillary chunk。项目实际库里出现过的是 tEXt(prompt/workflow/
# Software/CreationTime)、iTXt(XMP)、iCCP、pHYs、cHRM；其余按 PNG 规范补全。
# 白名单外的杂项 chunk 跟随 Pillow 的输出（宁可少带，不带错的）。
_PNG_KEEP = frozenset(
    {
        b"tEXt", b"iTXt", b"zTXt", b"eXIf", b"iCCP", b"pHYs", b"cHRM", b"gAMA",
        b"sRGB", b"bKGD", b"sBIT", b"tRNS", b"hIST", b"sPLT", b"oFFs", b"pCAL", b"sTER",
    }
)
# APNG：只重编码第一帧会把动画变成静帧、帧描述(fcTL)还对不上新尺寸，直接拒绝。
_PNG_REJECT = frozenset({b"acTL", b"fcTL"})


def _png_chunks(data: bytes) -> list[tuple[bytes, bytes]]:
    """返回 [(chunk 类型, 含长度与 CRC 的整段字节)]，顺序即文件里的顺序。"""
    if not data.startswith(_PNG_SIG):
        raise ImageOpDecodeFailed("不是有效的 PNG 文件")
    out: list[tuple[bytes, bytes]] = []
    i = len(_PNG_SIG)
    while i + 8 <= len(data):
        length = struct.unpack(">I", data[i : i + 4])[0]
        ctype = data[i + 4 : i + 8]
        end = i + 12 + length
        if end > len(data):
            raise ImageOpDecodeFailed("PNG 文件被截断")
        out.append((ctype, data[i:end]))
        if ctype == b"IEND":
            break
        i = end
    if not out or out[0][0] != b"IHDR":
        raise ImageOpDecodeFailed("PNG 缺少 IHDR")
    return out


def _png_keep_chunks(data: bytes, drop_exif: bool) -> bytes:
    chunks = _png_chunks(data)
    for ctype, _raw in chunks:
        if ctype in _PNG_REJECT:
            raise ImageOpUnsupported("动画 PNG（APNG）不支持旋转")
    keep = bytearray()
    for ctype, raw in chunks:
        if ctype not in _PNG_KEEP:
            continue
        # 带 orientation 的 PNG 少见但存在：像素已经按朝向转过，再把原来那条
        # eXIf 搬回去就是二次旋转，所以这条整段丢掉（其余 chunk 不受影响）。
        if ctype == b"eXIf" and drop_exif:
            continue
        keep += raw
    return bytes(keep)


def _png_with_chunks(new_data: bytes, keep: bytes) -> bytes:
    """新文件的 IHDR/PLTE + 原文件的 ancillary chunk + 新文件的 IDAT/IEND。

    搬来的 chunk 一律插在首个 IDAT 之前：这一个位置同时满足 tRNS 必须在
    PLTE 之后、IDAT 之前，以及 bKGD 必须在 PLTE 之后。Pillow 自己生成的
    ancillary（iCCP 等）整批丢掉，避免和搬来的那一份重复。
    """
    chunks = _png_chunks(new_data)
    out = bytearray(_PNG_SIG)
    middle = bytearray()
    tail = bytearray()
    for ctype, raw in chunks:
        if ctype in (b"IHDR", b"PLTE"):
            out += raw
        elif ctype in (b"IDAT", b"IEND"):
            tail += raw
        # 其余是 Pillow 重新生成的 ancillary：丢弃，统一用 keep 那一份
    if not tail:
        raise ImageOpDecodeFailed("旋转结果缺少图像数据")
    out += keep + tail
    return bytes(out)


def _save_png(image, data: bytes, drop_exif: bool) -> bytes:
    keep = _png_keep_chunks(data, drop_exif)
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return _png_with_chunks(buf.getvalue(), keep)


# ---------- JPEG：段级搬运 + 编码参数回传 ----------

_XMP_NS = b"http://ns.adobe.com/xap/1.0/\x00"
_SOF_MARKERS = (0xC0, 0xC1, 0xC2, 0xC3)


def _jpeg_segments(data: bytes) -> list[tuple[int, bytes]]:
    """返回 [(marker, 含 marker 与长度的整段)]，走到 SOS 为止。"""
    if not data.startswith(b"\xff\xd8"):
        raise ImageOpDecodeFailed("不是有效的 JPEG 文件")
    out: list[tuple[int, bytes]] = []
    i = 2
    while i + 4 <= len(data):
        if data[i] != 0xFF:
            break
        marker = data[i + 1]
        if marker == 0xDA:  # SOS：后面是压缩流，别再按段走
            break
        length = struct.unpack(">H", data[i + 2 : i + 4])[0]
        end = i + 2 + length
        if end > len(data):
            raise ImageOpDecodeFailed("JPEG 文件被截断")
        out.append((marker, data[i:end]))
        i = end
    return out


def _jpeg_extra(data: bytes) -> bytes:
    """Pillow 不会自己写、但整段搬走就完事的：APP13(Photoshop IRB) 与 APP1(XMP)。"""
    keep = bytearray()
    for marker, raw in _jpeg_segments(data):
        if marker == 0xED:
            keep += raw
        elif marker == 0xE1 and raw[4 : 4 + len(_XMP_NS)] == _XMP_NS:
            keep += raw
    return bytes(keep)


def _jpeg_subsampling(data: bytes) -> int | None:
    """从 SOFn 的采样因子读出色度采样：4:4:4 → 0、4:2:0 → 2、其余 → 1。

    Pillow 存 JPEG 默认按 4:2:0，不显式传就等于把原来 4:4:4 的图偷偷改掉细节
    （实测一张 413KB 的图会掉到 208KB）。读不出来返回 None，交给 Pillow 决定。
    """
    for marker, raw in _jpeg_segments(data):
        if marker not in _SOF_MARKERS:
            continue
        # raw 前 4 字节是 FF + marker + 长度，所以 ncomp 在 9、第 k 个分量
        # 的采样因子在 11 + 3k（前一个是分量 ID，后一个是量化表号）
        ncomp = raw[9] if len(raw) > 9 else 0
        if ncomp <= 0:
            return None
        if ncomp == 1:
            return 0  # 灰度没有色度采样
        factors = [raw[11 + 3 * k] for k in range(ncomp) if len(raw) > 11 + 3 * k]
        if not factors:
            return None
        if all(f == 0x11 for f in factors):
            return 0
        if factors[0] == 0x22:
            return 2
        return 1
    return None


def _save_jpeg(source, image, data: bytes, exif_bytes: bytes | None) -> bytes:
    kw: dict = {"optimize": True, "extra": _jpeg_extra(data)}
    # 量化表原样传回去 = 尽量维持原来的压缩强度（quality="keep" 要求存的还是
    # JpegImageFile 本身，transpose 出来的新图不满足，只能显式给 qtables）
    qtables = getattr(source, "quantization", None)
    if qtables:
        kw["qtables"] = qtables
    subsampling = _jpeg_subsampling(data)
    if subsampling is not None:
        kw["subsampling"] = subsampling
    if source.info.get("progressive"):
        kw["progressive"] = True
    for key in ("icc_profile", "dpi", "comment"):
        value = image.info.get(key)
        if value is None:
            value = source.info.get(key)
        if value is not None:
            kw[key] = value
    if exif_bytes:
        kw["exif"] = exif_bytes
    buf = io.BytesIO()
    image.save(buf, format="JPEG", **kw)
    return buf.getvalue()


def _save_webp(image, exif_bytes: bytes | None) -> bytes:
    kw: dict = {"quality": 100, "method": 6}
    if exif_bytes:
        kw["exif"] = exif_bytes
    for key in ("icc_profile", "xmp"):
        value = image.info.get(key)
        if value:
            kw[key] = value
    buf = io.BytesIO()
    image.save(buf, format="WEBP", **kw)
    return buf.getvalue()


# ---------- 入口 ----------

def _prepare_edit(path: Path, op_word: str) -> tuple[bytes, str, object, object, int]:
    """读原文件并按 EXIF 摆正，返回 (原文件字节, 扩展名, 原图, 摆正后的图, orientation)。

    「先摆正」是这一层的地基：预览里用户看到的是浏览器按 EXIF 转好的画面，旋转的角度和
    裁切的框都以那个画面说话。exif_transpose 会顺手把 orientation 标记清掉，所以存回去
    时不会二次旋转（用例 test_exif_orientation_is_baked_once_not_twice 钉着）。
    """
    ext = path.suffix.lower()
    if ext == ".psd":
        raise ImageOpUnsupported(f"PSD 无法写回，不支持{op_word}")
    if ext not in SUPPORTED_EDIT_EXTS:
        raise ImageOpUnsupported(f"{ext or '该'}格式不支持{op_word}")
    try:
        from PIL import Image, ImageOps
    except ImportError as e:  # pragma: no cover - sidecar 里一定带 Pillow
        raise ImageOpDecodeFailed(f"缺少 Pillow，无法{op_word}图片") from e
    try:
        data = path.read_bytes()
    except PermissionError as e:
        raise ImageOpBusy(f"原文件正被其它程序占用，请先关闭再{op_word}（{path.name}）") from e
    except OSError as e:
        raise ImageOpWriteFailed(f"读取原文件失败：{e.strerror or e}") from e
    try:
        source = Image.open(io.BytesIO(data))
        source.load()
    except Exception as e:
        # 解压炸弹（超大图）也由 Pillow 在这里主动拒绝，别当成损坏文件
        raise ImageOpDecodeFailed(f"图片读不出来或过大，未{op_word}（{type(e).__name__}: {e}）") from e
    try:
        orientation = int(source.getexif().get(274) or 1)
    except Exception:
        orientation = 1
    oriented = ImageOps.exif_transpose(source) if orientation not in (0, 1) else source
    return data, ext, source, oriented, orientation


def _save_oriented(
    ext: str, image, data: bytes, source, oriented, orientation: int, op_word: str
) -> bytes:
    """把已经处理好的画面按原格式存回去：像素是新的，元数据整段从原文件搬过来。"""
    exif_bytes = oriented.info.get("exif") or source.info.get("exif")
    try:
        if ext == ".png":
            return _save_png(image, data, drop_exif=orientation not in (0, 1))
        if ext == ".webp":
            return _save_webp(image, exif_bytes)
        return _save_jpeg(source, image, data, exif_bytes)
    except ImageOpError:
        raise
    except MemoryError as e:
        raise ImageOpDecodeFailed(f"图片太大，内存不够，未{op_word}") from e
    except Exception as e:
        raise ImageOpDecodeFailed(f"{op_word}后保存失败：{type(e).__name__}: {e}") from e


def rotated_bytes(path: Path, direction: str) -> bytes:
    """把图片转 90°，返回新文件字节。只读原文件，不碰磁盘。"""
    if direction not in ROTATE_DIRECTIONS:
        raise ImageOpUnsupported("旋转方向只支持 left / right")
    data, ext, source, oriented, orientation = _prepare_edit(path, "旋转")
    from PIL import Image

    # Pillow 的 ROTATE_90 是逆时针，这里按「用户看着画面往哪边转」来命名。
    op = Image.Transpose.ROTATE_90 if direction == "left" else Image.Transpose.ROTATE_270
    return _save_oriented(
        ext, oriented.transpose(op), data, source, oriented, orientation, "旋转"
    )


def _checked_rect(rect) -> tuple[int, int, int, int]:
    """收 (x, y, w, h)：四个整数、起点不为负、宽高都不小于 CROP_MIN_EDGE。"""
    if isinstance(rect, dict):
        raw = tuple(rect.get(k) for k in ("x", "y", "w", "h"))
    elif isinstance(rect, (list, tuple)):
        raw = tuple(rect)
    else:
        raw = ()  # 一个字典都不是（None、字符串……），下面按「四个数都没给」报同一句
    if len(raw) != 4:
        raise ImageOpDecodeFailed("裁切范围要四个数：x / y / 宽 / 高")
    out: list[int] = []
    for value in raw:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ImageOpDecodeFailed("裁切范围只能是整数像素")
        if isinstance(value, float) and not value.is_integer():
            raise ImageOpDecodeFailed("裁切范围只能是整数像素")
        out.append(int(value))
    x, y, w, h = out
    if x < 0 or y < 0:
        raise ImageOpDecodeFailed("裁切范围的起点不能是负数")
    if w < CROP_MIN_EDGE or h < CROP_MIN_EDGE:
        raise ImageOpDecodeFailed(f"裁切范围太小，宽和高至少 {CROP_MIN_EDGE} 像素")
    return x, y, w, h


def cropped_bytes(path: Path, rect) -> bytes:
    """按 rect 裁出一块，返回新文件字节。只读原文件，不碰磁盘。

    rect 的口径和旋转的角度是同一个：**用户看到的那一版画面**上的整数像素（已按 EXIF
    摆正），也就是预览里 <img> 显示出来的那一版。这里再摆正一次，两边才对得上；
    真按存储像素给，一张 orientation=6 的手机照片会把横的框裁到竖的画面上。
    """
    x, y, w, h = _checked_rect(rect)
    data, ext, source, oriented, orientation = _prepare_edit(path, "裁切")
    if x + w > oriented.width or y + h > oriented.height:
        raise ImageOpDecodeFailed(
            f"裁切范围超出原图（{oriented.width}×{oriented.height}），未裁切"
        )
    if (x, y, w, h) == (0, 0, oriented.width, oriented.height):
        # 整张原样存一遍对 PNG 是白写一次，对 JPEG 更是白掉一次画质（重编码必然损一点），
        # 所以停手。界面上那颗按钮在这种情况下本来就是灰的，这条只挡绕过界面直接打接口的。
        raise ImageOpDecodeFailed("框就是整张图，没什么可裁")
    return _save_oriented(
        ext, oriented.crop((x, y, x + w, y + h)), data, source, oriented, orientation, "裁切"
    )


def _atomic_replace(path: Path, data: bytes, op_word: str) -> None:
    """同目录临时文件 + os.replace：失败时原文件一个字节都不动。"""
    tmp = path.with_name(f".{path.stem}.seekx-edit-{os.getpid()}.tmp")
    try:
        tmp.write_bytes(data)
    except PermissionError as e:
        raise ImageOpBusy(f"目录不可写，无法{op_word}（{path.parent}）") from e
    except OSError as e:
        raise ImageOpWriteFailed(f"写入临时文件失败：{e.strerror or e}") from e
    try:
        os.replace(tmp, path)
    except PermissionError as e:
        raise ImageOpBusy(f"文件正被其它程序占用（例如 Photoshop），请先关闭再{op_word}") from e
    except OSError as e:
        raise ImageOpWriteFailed(f"替换原文件失败：{e.strerror or e}") from e
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def rotate_image_file(path: Path, direction: str) -> None:
    """原地旋转一个图片文件（原子替换）。失败抛 ImageOpError 子类。"""
    _atomic_replace(path, rotated_bytes(path, direction), "旋转")


def crop_image_file(path: Path, rect, backup_to: Path | None = None) -> None:
    """原地裁掉一块（原子替换）。失败抛 ImageOpError 子类，原文件保持原样。

    backup_to 给了就先在当前文件那份**还没动**的字节存过去，再替换原文件。
    顺序是定过的：`cropped_bytes` 把校验和编码全跑完才轮到备份与写盘，所以矩形非法、
    格式不支持、图太大这些失败一条备份都不会留下，不会攒出一堆「没裁成的原件」。
    """
    data = cropped_bytes(path, rect)
    if backup_to is not None:
        backup_to.parent.mkdir(parents=True, exist_ok=True)
        backup_to.write_bytes(path.read_bytes())
    _atomic_replace(path, data, "裁切")


def restore_image_file(path: Path, backup: Path) -> None:
    """把备份原样写回原文件（原子替换）。撤销裁切用：不重编码、不再产生新备份。"""
    try:
        data = backup.read_bytes()
    except OSError as e:
        raise ImageOpWriteFailed(f"读备份失败，未撤销（{e.strerror or e}）") from e
    _atomic_replace(path, data, "撤销")
