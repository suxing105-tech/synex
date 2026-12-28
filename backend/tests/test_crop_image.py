"""预览里那颗「裁剪」按钮的后端半边：真裁、真写回、元数据一个字节都不许掉。

最怕的和旋转是同一件事，但更狠：旋转是全像素保留，裁切会把框外的像素**真的丢掉**。
所以这里除了把 PNG 的 tEXt/iTXt 逐字节比回去，还钉三条裁切特有的口径——
① 框的坐标按「用户看到的画面」说话（带 orientation 的 JPG 尤其要验，否则手机竖图的框会裁歪）；
② 任何拒绝（越界、太小、整图、格式不认）都必须一个字节都没动、也没留下备份；
③ 裁完必须留下一份能逐字节还原的原件（撤销那条路在 test_crop_undo.py）。
"""
from __future__ import annotations

import os
import struct

import pytest
from PIL import Image

from app import image_ops, repository
from app.db import get_pool, init_pool
from app.indexer import Indexer
from app.parser import _read_png_chunks

# 素材构造与 client 都沿用旋转那份：同一批真实形态，两边口径不许各说各话
from .test_api import client  # noqa: F401
from .test_rotate_image import ICC, _comfy_png, _marker, _rows

BOX = {"x": 4, "y": 3, "w": 20, "h": 12}
"""40×20 的测试图上取的一块：不是整图，也不贴着边，裁错方向立刻看得出来。"""


def _pixels(path):
    with Image.open(path) as im:
        return im.convert("RGB").tobytes(), im.size


def _crop(image_id, box=None):
    return repository.crop_image(image_id, dict(BOX) if box is None else box)


def test_crop_writes_dims_and_keeps_every_text_chunk(tmp_data_dir):
    """裁一块：磁盘与索引按新宽高对齐，prompt/workflow 那些 chunk 逐字节原样。"""
    init_pool()
    path = _comfy_png(tmp_data_dir / "a.png")
    image_id = Indexer()._process_path_sync(path)["id"]
    before_chunks = dict(_read_png_chunks(path))

    result = _crop(image_id)

    with Image.open(path) as cut:
        assert cut.size == (BOX["w"], BOX["h"])
        assert cut.info.get("icc_profile") == ICC, "iCCP 丢了颜色会整体偏色"
    assert dict(_read_png_chunks(path)) == before_chunks, "文本 chunk 必须逐字节原样"
    assert result["image"]["width"] == BOX["w"] and result["image"]["height"] == BOX["h"]
    row = get_pool().main().execute("SELECT * FROM images WHERE id = ?", (image_id,)).fetchone()
    assert (row["width"], row["height"]) == (BOX["w"], BOX["h"])
    assert row["size_bytes"] == path.stat().st_size
    assert row["mtime"] == pytest.approx(path.stat().st_mtime)
    assert len(_rows()) == 1, "裁切不许多出一行索引"


def test_crop_keeps_exactly_the_box_you_drew(tmp_data_dir):
    """坐标口径：x/y 是画面左上角往右往下，留下的像素必须和你框的那块一模一样。"""
    init_pool()
    path = _comfy_png(tmp_data_dir / "box.png", size=(40, 20))
    image_id = Indexer()._process_path_sync(path)["id"]
    with Image.open(path) as origin:
        expect = origin.convert("RGB").crop((4, 3, 24, 15)).tobytes()

    _crop(image_id)

    got, _ = _pixels(path)
    assert got == expect


def test_crop_rejects_whole_image_and_writes_nothing(tmp_data_dir):
    """框就是整张图 → 停手。原样存一遍对 PNG 是白写，对 JPEG 是白掉一次画质。"""
    init_pool()
    path = _comfy_png(tmp_data_dir / "whole.png")
    image_id = Indexer()._process_path_sync(path)["id"]
    before = path.read_bytes()

    with pytest.raises(image_ops.ImageOpDecodeFailed):
        _crop(image_id, {"x": 0, "y": 0, "w": 40, "h": 20})

    assert path.read_bytes() == before
    from app.config import crop_undo_dir

    assert list(crop_undo_dir().iterdir()) == [], "没写盘就不该留下一份备份"


@pytest.mark.parametrize(
    "box",
    [
        {"x": 30, "y": 3, "w": 20, "h": 12},   # 右边越界
        {"x": 4, "y": 12, "w": 20, "h": 12},   # 下边越界
        {"x": -1, "y": 0, "w": 20, "h": 12},   # 起点是负的
        {"x": 4, "y": 3, "w": 4, "h": 12},     # 宽低于 CROP_MIN_EDGE
        {"x": 4, "y": 3, "w": 20, "h": 0},     # 高是 0
        {"x": 4.5, "y": 3, "w": 20, "h": 12},  # 半像素
        {"x": 4, "y": 3, "w": 20},             # 少一个数
        {"x": "4", "y": 3, "w": 20, "h": 12},  # 字符串
        None,                                  # 压根没给
    ],
)
def test_crop_rejects_bad_boxes_without_touching_the_file(tmp_data_dir, box):
    """矩形不合格一律 422 那一类错，而且原文件一个字节都不动。"""
    init_pool()
    path = _comfy_png(tmp_data_dir / f"bad{abs(hash(str(box))) % 9999}.png")
    image_id = Indexer()._process_path_sync(path)["id"]
    before = path.read_bytes()

    with pytest.raises(image_ops.ImageOpDecodeFailed):
        repository.crop_image(image_id, box)

    assert path.read_bytes() == before


def test_crop_purges_stale_previews_and_leaves_no_temp_file(tmp_data_dir):
    """预览按内容摘要命名，裁完旧那份作废要清掉；临时文件不许留在用户目录里。"""
    from app.config import previews_dir
    from app.thumbnails import generate_preview

    init_pool()
    path = _comfy_png(tmp_data_dir / "prev.png", size=(900, 600))
    image_id = Indexer()._process_path_sync(path)["id"]
    stale = generate_preview(path, image_id, 512)
    assert stale.name.startswith(f"{image_id}_max512")

    repository.crop_image(image_id, {"x": 10, "y": 10, "w": 600, "h": 400})

    assert not stale.exists()
    assert list(previews_dir().glob(f"{image_id}_max*.webp")) == []
    assert [p.name for p in tmp_data_dir.iterdir() if "seekx-" in p.name] == []


def test_watcher_report_after_crop_reuses_the_same_row(tmp_data_dir):
    """裁切自己抑制 watchdog；就算它还是上报了同一张图，也认得是那一行。"""
    init_pool()
    indexer = Indexer()
    path = _comfy_png(tmp_data_dir / "again.png")
    image_id = indexer._process_path_sync(path)["id"]

    _crop(image_id)
    payload = indexer._process_path_sync(path)

    assert payload["id"] == image_id
    assert len(_rows()) == 1


def test_crop_jpeg_keeps_exif_icc_dpi_sampling_and_photoshop_segment(tmp_data_dir):
    """JPG 必须重编码，但量化表 / 色度采样 / ICC / DPI / progressive / APP13 都得留住。"""
    init_pool()
    ex = Image.Exif()
    ex[270] = "a cat, masterpiece\nSteps: 20"
    path = tmp_data_dir / "p.jpg"
    _marker((60, 40)).save(
        path, quality=92, exif=ex.tobytes(), icc_profile=ICC, dpi=(300, 300),
        subsampling=0, progressive=True,
    )
    irb = b"Photoshop 3.0\x00" + b"8BIM" + b"\x00" * 8
    raw = path.read_bytes()
    path.write_bytes(raw[:2] + b"\xff\xed" + struct.pack(">H", 2 + len(irb)) + irb + raw[2:])

    image_id = Indexer()._process_path_sync(path)["id"]
    exif_before = Image.open(path).info.get("exif")

    repository.crop_image(image_id, {"x": 5, "y": 4, "w": 40, "h": 24})

    out = path.read_bytes()
    with Image.open(path) as im:
        assert im.size == (40, 24)
        assert im.info.get("icc_profile") == ICC
        assert tuple(round(v) for v in im.info.get("dpi", (0, 0))) == (300, 300)
        assert bool(im.info.get("progressive")), "原图是 progressive，裁完不该变回 baseline"
        assert im.info.get("exif") == exif_before, "EXIF 必须整段原样搬回去"
        got = Image.Exif(); got.load(im.info.get("exif"))
        assert got.get(270) == "a cat, masterpiece\nSteps: 20"
    assert b"Photoshop 3.0" in out, "APP13(Photoshop IRB) 丢了等于抹掉版权信息"
    assert image_ops._jpeg_subsampling(out) == 0, "4:4:4 裁成 4:2:0 会偷偷糊掉细节"


def test_crop_bakes_exif_orientation_once(tmp_data_dir):
    """orientation=6 的横存竖看：框按看到的那一版说话，朝向标记裁完必须清掉。"""
    init_pool()
    ex = Image.Exif(); ex[274] = 6
    path = tmp_data_dir / "o6.jpg"
    _marker((60, 40)).save(path, quality=92, exif=ex.tobytes())
    image_id = Indexer()._process_path_sync(path)["id"]
    # 看到的样子是 40×60（竖的），框取左上 10×10 → 存的像素里那对应的是左侧一条
    with Image.open(path) as probe:
        from PIL import ImageOps

        shown = ImageOps.exif_transpose(probe)
        expect = shown.convert("RGB").crop((0, 0, 10, 10)).tobytes()

    repository.crop_image(image_id, {"x": 0, "y": 0, "w": 10, "h": 10})

    got, size = _pixels(path)
    assert size == (10, 10), "裁完就是框那么大，朝向已经烙进像素"
    assert got == expect, "留下的必须是**摆正后**那个方向的左上角"
    with Image.open(path) as im:
        got_ex = Image.Exif(); got_ex.load(im.info.get("exif", b"Exif\x00\x00"))
        assert got_ex.get(274) in (None, 1), "朝向标记留着，浏览器会再转一次"
    row = get_pool().main().execute("SELECT width, height FROM images WHERE id = ?", (image_id,)).fetchone()
    assert (row["width"], row["height"]) == (10, 10)


def test_psd_and_animated_png_refused_for_crop(tmp_data_dir):
    """写不回去的格式在裁切这儿同样直接拒绝，不能偷偷把 PSD 变成 PNG。"""
    init_pool()
    psd = tmp_data_dir / "layered.psd"
    psd.write_bytes(b"8BPS\x00\x01" + b"\x00" * 20)
    with pytest.raises(image_ops.ImageOpUnsupported):
        image_ops.cropped_bytes(psd, BOX)

    import zlib

    def chunk(ctype: bytes, data: bytes) -> bytes:
        body = ctype + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    still = _comfy_png(tmp_data_dir / "still.png")
    apng = tmp_data_dir / "anim.png"
    raw = still.read_bytes()
    cut = 8 + 25
    apng.write_bytes(raw[:cut] + chunk(b"acTL", struct.pack(">II", 3, 0)) + raw[cut:])
    with pytest.raises(image_ops.ImageOpUnsupported):
        image_ops.cropped_bytes(apng, BOX)


def test_crop_rejects_non_image_rows(tmp_data_dir):
    """不是图片那一行、或者行根本不存在：动手之前就停下，文件保持原样。"""
    init_pool()
    path = _comfy_png(tmp_data_dir / "kind.png")
    image_id = Indexer()._process_path_sync(path)["id"]
    before = path.read_bytes()

    with pytest.raises(repository.EditError):
        repository.crop_image(424242, BOX)
    get_pool().main().execute("UPDATE images SET kind = 'video' WHERE id = ?", (image_id,))
    with pytest.raises(repository.EditError):
        repository.crop_image(image_id, BOX)

    assert path.read_bytes() == before


def test_crop_busy_file_maps_to_busy_and_leaves_the_file_intact(tmp_data_dir, monkeypatch):
    """文件被 Photoshop 占着：报错并原样留着，不写半个文件、不留临时文件、也不留备份。"""
    path = _comfy_png(tmp_data_dir / "busy.png")
    before = path.read_bytes()
    real_os = os

    class BlockedReplace:
        def getpid(self):
            return real_os.getpid()

        def replace(self, *_a, **_kw):
            raise PermissionError(13, "being used by another process")

        def __getattr__(self, name):
            return getattr(real_os, name)

    monkeypatch.setattr(image_ops, "os", BlockedReplace())
    with pytest.raises(image_ops.ImageOpBusy):
        image_ops.crop_image_file(path, BOX)

    assert path.read_bytes() == before
    assert [p.name for p in tmp_data_dir.iterdir() if "seekx-" in p.name] == []


def test_api_crop_contract(client, tmp_path):  # noqa: F811 - client 是 .test_api 的夹具，pytest 按参数名注入
    """接口口径：200 回 {image, backup}；参数坏 400/422；未知 id 404；PSD 415。"""
    path = _comfy_png(tmp_path / "api.png")
    image_id = Indexer()._process_path_sync(path)["id"]

    r = client.post(f"/api/images/{image_id}/crop", json=BOX)
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["image"]["width"], body["image"]["height"]) == (BOX["w"], BOX["h"])
    assert body["backup"].startswith(f"{image_id}-")
    assert body["image"]["original_url"] and "max=1024" in body["image"]["original_url"]

    r = client.post(f"/api/images/{image_id}/crop", json={"x": 0, "y": 0, "w": 40, "h": 20})
    assert r.status_code == 422, "整图那种「裁了个寂寞」不能当成功返回"
    r = client.post(f"/api/images/{image_id}/crop", json={"x": 30, "y": 0, "w": 20, "h": 12})
    assert r.status_code == 422
    r = client.post(f"/api/images/{image_id}/crop", json={})
    assert r.status_code == 422
    r = client.post("/api/images/424242/crop", json=BOX)
    assert r.status_code == 404

    psd = tmp_path / "layer.psd"
    psd.write_bytes(b"8BPS\x00\x01" + b"\x00" * 20)
    psd_id = Indexer()._process_path_sync(psd)["id"]
    r = client.post(f"/api/images/{psd_id}/crop", json=BOX)
    assert r.status_code == 415

    gone = _comfy_png(tmp_path / "gone.png")
    gone_id = Indexer()._process_path_sync(gone)["id"]
    gone.unlink()
    r = client.post(f"/api/images/{gone_id}/crop", json=BOX)
    assert r.status_code == 404
