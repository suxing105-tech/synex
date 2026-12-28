"""角色资产：用户在本地长期维护的那一份人物设定文案。

「再次创作」的图片生成弹窗上有一颗「角色资产」，点一下把这份文件读进提示词框——
同一个人物反复出图时，那段「保持一致性」的设定不用每次手粘。

三条口径：
- 文件在用户自己盘上、由他自己改，所以每次点都重新读盘。不缓存、不往库里存副本，
  否则他改完文案发现界面里还是老那一句，只会以为功能坏了。
- 读文本走 skill_packages.read_text_bytes：记事本存的 .txt 可能是 UTF-8 带 BOM、
  也可能是 GBK，那边已经按 utf-8-sig / gbk / big5 依次试过一遍，这里不再造一套。
- 换行在出口处一律折成 LF。记事本写出来的是 CRLF，而浏览器的输入框会把贴进去的换行归一成
  LF：两头不一致时，「这段已经在框里就别再接第二遍」那道去重认不出来，连点两下接出两坨长文。
- 读不出来要说清是哪份文件读不了。按钮点下去没反应，比报错难查得多。
"""
from __future__ import annotations

from pathlib import Path

from .skill_packages import read_text_bytes

# 苏醒 2026-12-28 指定的那一份人物参考设定。换文件改这一行（要重新出包才生效）。
DEFAULT_CHARACTER_ASSET_PATH = r"F:\常用\人物参考图（正面）.txt"

# 保险丝，不是功能：这份文案是人手写来贴进提示词框的，读到几 MB 一定是挑错了文件
# （日志、整本书），那种内容甩进输入框只会把弹窗卡住。
MAX_ASSET_BYTES = 2_000_000


def normalize_newlines(value: str) -> str:
    """CRLF / 老 Mac 的 CR 一律折成 LF。全站只有这一处归一换行，别处不许各防一遍。"""
    return str(value or "").replace("\r\n", "\n").replace("\r", "\n")


class CharacterAssetError(Exception):
    """没有可用的角色资产。这句话直接给人看，路由原样转成 4xx，不做二次包装。"""


def asset_path(path: str | Path | None = None) -> Path:
    """这一次要读哪份文件：没指定就是那份默认的人物设定。"""
    return Path(str(path or DEFAULT_CHARACTER_ASSET_PATH)).expanduser()


def load_character_asset(path: str | Path | None = None) -> tuple[Path, str]:
    """读出角色资产正文，返回（文件、正文）。读不出来抛 CharacterAssetError。

    首尾空白去掉、段内换行原样留着：记事本里最后按的那几个回车不该占掉提示词框的空行，
    而段落是这份文案自己的结构，一个字都不该动。
    """
    target = asset_path(path)
    try:
        exists = target.exists()
    except OSError as exc:
        raise CharacterAssetError(f"角色资产的路径读不了：{target}（{exc.strerror or exc}）") from exc
    if not exists:
        raise CharacterAssetError(f"找不到角色资产文件：{target}")
    if not target.is_file():
        raise CharacterAssetError(f"角色资产得是一个文本文件，这个不是：{target}")
    try:
        blob = target.read_bytes()
    except OSError as exc:
        raise CharacterAssetError(f"读不到角色资产文件：{target}（{exc.strerror or exc}）") from exc
    if len(blob) > MAX_ASSET_BYTES:
        raise CharacterAssetError(
            f"角色资产文件太大了（{len(blob) // 1024} KB），不像是能填进提示词的一段话：{target}"
        )
    text = normalize_newlines(read_text_bytes(blob)).strip()
    if not text:
        raise CharacterAssetError(f"角色资产文件是空的：{target}")
    return target, text
