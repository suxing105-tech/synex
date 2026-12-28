"""角色资产：再次创作弹窗那颗「角色资产」按钮读的那份本地人物设定文案。

两层各测各的：服务层管「读得出来读不出来、说清楚为什么」，路由层只管把结果和
错误翻成 200 / 404。测试一律指向 tmp_path 里的临时文件，绝不读真机那一份
（他会改，改了就红，那是假红）。
"""
from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import character_asset
from app.character_asset import (
    DEFAULT_CHARACTER_ASSET_PATH,
    CharacterAssetError,
    asset_path,
    load_character_asset,
)
from app.db import init_pool
from app.main import app

ASSET_TEXT = "以输入的参考图为唯一人物身份与造型依据。\n\n【人物一致性】\n\n严格保持脸型。"
ASSET_NAME = "人物参考图（正面）.txt"


@pytest.fixture
def asset_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """一个不碰真库的 TestClient：数据目录挪进 tmp_path，口径同 test_api 那一份。

    自己建一份、不 from .test_api import client：一来那份夹具会先索引一张 PNG，这里用不上；
    二来把夹具名字引进模块再当同名参数用是 ruff 的 F811「同名覆盖」——那条按规则钉了欠债
    上限（test_lint_baseline），基线已经贴着天花板，多三条就红。
    """
    monkeypatch.setenv("SUXING_GALLERY_DATA_DIR", str(tmp_path))
    import importlib

    from app import config, db

    importlib.reload(config)
    importlib.reload(db)
    init_pool()
    with TestClient(app) as c:
        yield c


def _write(tmp_path: Path, blob: bytes, name: str = ASSET_NAME) -> Path:
    target = tmp_path / name
    target.write_bytes(blob)
    return target


def test_default_path_is_the_one_the_user_named():
    """默认那份钉死：换文件是一次明确改动，得让这条红着提醒，不许顺手改掉。"""
    assert DEFAULT_CHARACTER_ASSET_PATH == r"F:\常用\人物参考图（正面）.txt"


def test_asset_path_falls_back_to_the_default():
    assert asset_path(None) == Path(DEFAULT_CHARACTER_ASSET_PATH)
    assert asset_path("") == Path(DEFAULT_CHARACTER_ASSET_PATH)
    assert asset_path("D:\\其他\\设定.txt") == Path("D:\\其他\\设定.txt")


def test_load_returns_text_and_drops_outer_blank_lines(tmp_path: Path):
    target = _write(tmp_path, ("\r\n\r\n" + ASSET_TEXT + "\r\n  \r\n").encode("utf-8"))
    got_path, text = load_character_asset(target)
    assert got_path == target
    # 首尾空白去掉，段内空行一个不动：段落是这份文案自己的结构
    assert text == ASSET_TEXT.replace("\r\n", "\n")


def test_load_reads_the_codecs_notepad_actually_writes(tmp_path: Path):
    # 记事本的三种存盘格式：UTF-8 带 BOM、UTF-8 不带、GBK。读不出来的那一种最坑，
    # 因为按钮点了只会报一句「读不到」，没人想到是编码。
    for codec, label in (("utf-8-sig", "bom"), ("utf-8", "plain"), ("gbk", "gbk")):
        target = _write(tmp_path, ASSET_TEXT.encode(codec), f"asset-{label}.txt")
        assert load_character_asset(target)[1] == ASSET_TEXT, label


@pytest.mark.parametrize(
    "blob, reason",
    [
        (b"", "empty"),
        (b"   \r\n\t \n", "blank"),
        (b"\xef\xbb\xbf\n\n", "bom-only"),
    ],
)
def test_blank_asset_is_refused(tmp_path: Path, blob: bytes, reason: str):
    target = _write(tmp_path, blob, f"blank-{reason}.txt")
    with pytest.raises(CharacterAssetError) as caught:
        load_character_asset(target)
    assert "空的" in str(caught.value)
    assert str(target) in str(caught.value)


def test_missing_file_says_which_path_it_tried(tmp_path: Path):
    # 整条路径都不在盘上才算「找不到」。不能拿默认那份的文件名拼在 tmp_path 后面当假路径：
    # Windows 认里面那个盘符，会把它当成新的根，拼来拼去拼回真机那一份，测试就读了用户的文件。
    gone = tmp_path / "没这个目录" / ASSET_NAME
    with pytest.raises(CharacterAssetError) as caught:
        load_character_asset(gone)
    # 报错必须带上路径：换机器、挪盘、改名这三种情况下，这是唯一能自己查下去的线索
    assert "找不到" in str(caught.value)
    assert str(gone) in str(caught.value)


def test_a_directory_is_not_a_character_asset(tmp_path: Path):
    folder = tmp_path / "常用"
    folder.mkdir()
    with pytest.raises(CharacterAssetError) as caught:
        load_character_asset(folder)
    assert "文本文件" in str(caught.value)


def test_a_whole_book_is_not_a_character_asset(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(character_asset, "MAX_ASSET_BYTES", 32)
    target = _write(tmp_path, ("长" * 40).encode(), "too-big.txt")
    with pytest.raises(CharacterAssetError) as caught:
        load_character_asset(target)
    assert "太大" in str(caught.value)


def test_route_serves_path_and_text(asset_client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    target = _write(tmp_path, ASSET_TEXT.encode())
    monkeypatch.setattr(character_asset, "DEFAULT_CHARACTER_ASSET_PATH", str(target))
    res = asset_client.get("/api/clone/character-asset")
    assert res.status_code == 200
    assert res.json() == {"path": str(target), "text": ASSET_TEXT}


def test_route_serves_the_edited_file_on_the_next_click(asset_client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """不缓存：他在记事本里改完文案，下一次点就该拿到新的那一份。"""
    target = _write(tmp_path, "第一版".encode())
    monkeypatch.setattr(character_asset, "DEFAULT_CHARACTER_ASSET_PATH", str(target))
    assert asset_client.get("/api/clone/character-asset").json()["text"] == "第一版"
    target.write_text("第二版", encoding="utf-8")
    assert asset_client.get("/api/clone/character-asset").json()["text"] == "第二版"


def test_route_turns_a_missing_file_into_a_readable_404(asset_client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    gone = tmp_path / "没这个目录" / ASSET_NAME
    monkeypatch.setattr(character_asset, "DEFAULT_CHARACTER_ASSET_PATH", str(gone))
    res = asset_client.get("/api/clone/character-asset")
    assert res.status_code == 404
    # detail 就是界面小条上那行话，路径必须在里面
    assert res.json()["detail"] == f"找不到角色资产文件：{gone}"
