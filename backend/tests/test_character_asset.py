"""角色资产：那份本地人物设定文案的读法——它现在是「预设」的导入来源。

0.2.61 起那颗「角色资产」读的是库里的预设（见 test_character_presets.py），这份文件
只剩下两个去处：升级后第一次替他建第一条预设、以及管理弹窗上那颗「从文件重新导入」。
所以这里只测读文件这一件事：编码、空文件、路径报得清不清楚。测试一律指向 tmp_path 里
的临时文件，绝不读真机那一份（他会改，改了就红，那是假红）。
"""
from __future__ import annotations

from pathlib import Path

import pytest

from app import character_asset
from app.character_asset import (
    DEFAULT_CHARACTER_ASSET_PATH,
    CharacterAssetError,
    asset_path,
    load_character_asset,
)

ASSET_TEXT = "以输入的参考图为唯一人物身份与造型依据。\n\n【人物一致性】\n\n严格保持脸型。"
ASSET_NAME = "人物参考图（正面）.txt"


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


def test_a_notepad_file_comes_out_with_lf_only(tmp_path: Path):
    """记事本写的是 CRLF，出口必须折成 LF。

    这不是整洁问题：浏览器的输入框会把贴进去的换行归一成 LF，两边不一致时
    「这段已经在框里就别再接第二遍」那道去重认不出来，连点两下就接出两坨长文。
    """
    target = _write(tmp_path, "第一格：正面。\r\n第二格：全身。\r\n".encode("utf-8"))
    assert load_character_asset(target)[1] == "第一格：正面。\n第二格：全身。"


def test_the_asset_still_comes_off_the_disk_on_every_read(tmp_path: Path):
    """不缓存：他在记事本里改完文案，下一次导入就该拿到新那一份。"""
    target = _write(tmp_path, "第一版".encode("utf-8"))
    assert load_character_asset(target)[1] == "第一版"
    target.write_text("第二版", encoding="utf-8")
    assert load_character_asset(target)[1] == "第二版"
