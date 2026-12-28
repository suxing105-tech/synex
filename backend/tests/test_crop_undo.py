"""crop-undo 这条退路：裁之前留的那份原件要真能捞回来，而且只能捞刚刚那一刀。

裁切会真的丢像素，所以「原地写回」这一条必须有退路（AGENTS.md §5：用户素材是不可逆资产）。
但退路的形状定过：备份进**数据目录**，不进用户的素材目录（库里不该凭空长出影子文件）；
只留最近 20 份；撤销只认刚刚那一次点名的那份，用完即删——它是一次性退路，不是版本库。
下面每条都在钉这几句里的一件。
"""
from __future__ import annotations

import pytest

from app import repository
from app.config import crop_undo_dir, previews_dir
from app.db import get_pool, init_pool
from app.indexer import Indexer

from .test_api import client  # noqa: F401
from .test_rotate_image import _comfy_png

FIRST = {"x": 2, "y": 2, "w": 30, "h": 16}
SECOND = {"x": 0, "y": 0, "w": 20, "h": 10}


def _one(tmp_dir, name="a.png", size=(40, 20)):
    """索引一张图并返回 (id, 路径, 裁之前的完整字节)。"""
    init_pool()
    path = _comfy_png(tmp_dir / name, size=size)
    return Indexer()._process_path_sync(path)["id"], path, path.read_bytes()


def test_backup_lands_in_the_data_dir_and_the_asset_folder_stays_clean(tmp_path, tmp_data_dir):
    """备份在 crop-undo 里，用户那个素材目录一个副本都不许多出来。"""
    image_id, path, origin = _one(tmp_path)

    result = repository.crop_image(image_id, FIRST)

    backup = crop_undo_dir() / result["backup"]
    assert backup.exists(), "裁完没留备份，撤销就是句空话"
    assert backup.read_bytes() == origin, "备份该是裁之前那份，一个字都不差"
    assert path.read_bytes() != origin, "磁盘上现在该是裁过的那份"
    # tmp_data_dir 把数据目录也指在这，crop-undo/ previews/ db.sqlite* 本来就该出现；
    # 这条要钉的只是「不许多出一份图片副本」。
    stray = [p.name for p in tmp_path.iterdir() if p.suffix.lower() == ".png" and p != path]
    assert stray == [], f"素材目录里不许多出影子副本：{stray}"


def test_undo_restores_the_exact_original_bytes(tmp_path, tmp_data_dir):
    """撤销之后磁盘上的字节要逐字节等于裁之前——这是这条退路唯一的硬指标。"""
    image_id, path, origin = _one(tmp_path)

    result = repository.crop_image(image_id, FIRST)
    assert path.stat().st_size != len(origin)

    back = repository.restore_crop(image_id, result["backup"])

    assert path.read_bytes() == origin
    assert back["image"]["width"] == 40 and back["image"]["height"] == 20
    row = get_pool().main().execute("SELECT width, height, size_bytes FROM images WHERE id = ?", (image_id,)).fetchone()
    assert (row["width"], row["height"]) == (40, 20)
    assert row["size_bytes"] == len(origin), "还原后索引里的尺寸也得跟回原文件"


def test_undo_purges_the_previews_made_from_the_crop(tmp_path, tmp_data_dir):
    """还原写完盘要清预览：那是按内容摘要命名的缓存，不清就永远停在裁过的那一版。"""
    from app.thumbnails import generate_preview

    image_id, path, _ = _one(tmp_path, size=(900, 600))
    result = repository.crop_image(image_id, {"x": 10, "y": 10, "w": 600, "h": 400})
    stale = generate_preview(path, image_id, 512)

    repository.restore_crop(image_id, result["backup"])

    assert not stale.exists()
    assert list(previews_dir().glob(f"{image_id}_max*.webp")) == []


def test_undo_consumes_its_backup(tmp_path, tmp_data_dir):
    """备份用掉就没：撤销是一次性的，第二次撤销要报「没有可撤销的裁切」。"""
    image_id, _path, _ = _one(tmp_path)
    result = repository.crop_image(image_id, FIRST)

    repository.restore_crop(image_id, result["backup"])

    assert list(crop_undo_dir().iterdir()) == []
    with pytest.raises(repository.EditError) as e:
        repository.restore_crop(image_id, result["backup"])
    assert "没有可撤销的裁切" in str(e.value)


def test_undo_refuses_a_stale_backup_name(tmp_path, tmp_data_dir):
    """连裁两刀，只能撤销第二刀：拿第一刀那份的名字来撤必须停手。

    不然用户「撤销」掉的是他早就翻页走了的某一刀，看着像好使，实际吞掉了别的东西。
    """
    image_id, path, origin = _one(tmp_path)
    first = repository.crop_image(image_id, FIRST)
    repository.crop_image(image_id, SECOND)
    assert path.read_bytes() != origin

    with pytest.raises(repository.EditError) as e:
        repository.restore_crop(image_id, first["backup"])

    assert "撤销停手" in str(e.value)
    assert path.read_bytes() != origin, "拒绝之后不许已经动过盘"


@pytest.mark.parametrize("name", ["", "..\\db.sqlite", "a/b.png", ".hidden", "3-1.png"])
def test_undo_rejects_foreign_or_pathish_names(tmp_path, tmp_data_dir, name):
    """备份名不是「这张图 + 一个纯文件名」就别动手：这个字段是外部传进来的。"""
    image_id, path, origin = _one(tmp_path)
    repository.crop_image(image_id, FIRST)

    with pytest.raises(repository.EditError):
        repository.restore_crop(image_id, name)

    assert path.read_bytes() != origin, "停手 = 原文件（现在裁过的那份）保持不动"


def test_only_the_newest_backups_survive(tmp_path, tmp_data_dir):
    """全局只留 CROP_BACKUP_KEEP 份，超出部分自动清，不在数据目录里堆影子图库。"""
    kept = []
    for i in range(repository.CROP_BACKUP_KEEP + 3):
        image_id, _path, _ = _one(tmp_path, name=f"many{i}.png", size=(30, 30))
        repository.crop_image(image_id, {"x": 2, "y": 2, "w": 20, "h": 20})
        kept.append(image_id)

    left = [p for p in crop_undo_dir().iterdir() if p.is_file()]
    assert len(left) == repository.CROP_BACKUP_KEEP, "该收口的时候要收口"
    names = {p.name for p in left}
    assert any(n.startswith(f"{kept[-1]}-") for n in names), "最后裁的那一张该还留着"
    assert not any(n.startswith(f"{kept[0]}-") for n in names), "最旧那一份该被清掉"
    assert all(n.split("-")[0].isdigit() for n in names)


def test_api_crop_undo_contract(client, tmp_path, tmp_data_dir):  # noqa: F811 - client 是 .test_api 的夹具，pytest 按参数名注入
    """接口口径：撤销成功回同样的 {image, backup}；没备份 404；名字不对 400。"""
    path = _comfy_png(tmp_path / "api.png")
    image_id = Indexer()._process_path_sync(path)["id"]
    original = path.read_bytes()

    r = client.post(f"/api/images/{image_id}/crop", json=FIRST)
    backup = r.json()["backup"]
    r = client.post(f"/api/images/{image_id}/crop/undo", json={"backup": backup})
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["image"]["width"], body["image"]["height"]) == (40, 20)
    assert path.read_bytes() == original

    r = client.post(f"/api/images/{image_id}/crop/undo", json={"backup": backup})
    assert r.status_code == 404, "已经用掉的备份再撤一次要当「没有可撤销的」"
    r = client.post(f"/api/images/{image_id}/crop/undo", json={"backup": "../etc/passwd"})
    assert r.status_code == 400
    r = client.post(f"/api/images/{image_id}/crop/undo", json={})
    assert r.status_code == 400
