"""角色资产预设：再次创作弹窗那颗「角色资产」背后的一篮子常驻提示词。

一颗钮只认一份文件的时代过去了（2026-12-28 苏醒：「右键点击角色资产按钮，可以修改添加，
管理预设提示词」）。同一个人物有好几种设定图（三宫格设定、单人半身、纯背面），换一种就要
开记事本改一次文件，太慢，也没法一次点出另一种。这里把它做成库里的若干条预设：
左键点那颗钮填「默认」那一条，右键在菜单里挑另一条，挑中的顺带成为默认——
和旁边那颗技能钮同一个规矩，别让两棵挨着的按钮有两套手感。

为什么存库、不摊成数据目录里的一堆 txt：
- 增、删、改名要在界面里当场生效。存库只有一处真源；摊成文件就得同时管「文件名就是名字、
  重名、非法字符、编码、被人在文件管理器里删掉」这五件事，换来的好处只有「能用记事本改」——
  那一头由「从文件导入」给，导入一次生效一次，不会出现「他改了文件、界面里还是老那一句」
  那种最难查的错位。
- 同项目里最像的邻居就是 prompt_skills：一张内容表 + 一行默认值设置表。照着它写，
  后来人不必把同一个判断再做一遍。

正文一律存 LF。记事本写出来的文件是 CRLF，浏览器的输入框会把贴进来的换行归一成 LF：
两头不一致时，「这段已经在框里就别再接第二遍」那道去重会认不出来，连点两下就接出两坨长文。
所以换行只在后端归一一次，前端不许再各归一遍。
"""
from __future__ import annotations

import base64
import logging
import re
from pathlib import Path

from fastapi import HTTPException

from . import character_asset, db
from .skill_packages import read_text_bytes

logger = logging.getLogger(__name__)

MAX_NAME = 40
# 一份人物设定的正常体量是一两千字。这一条只管「大到不像一段提示词」，不管模型读得完：
# 真超长到装不下，出图那一次会当场报错，比在编辑框里少半篇好查（口径同 prompt_skills）。
MAX_TEXT = 200_000

# 「从文件导入」接哪些扩展名。前端 accept 写的是同一串（lib/character-presets.ts
# 的 PRESET_IMPORT_ACCEPT），加一档要两处一起改。
IMPORT_SUFFIXES = (".txt", ".md", ".markdown")
# 一份设定文件的保险丝：直接沿用 character_asset 那个数，两处在防同一件事
# （挑错了文件——日志、整本书），没必要各写一个值。
MAX_IMPORT_BYTES = character_asset.MAX_ASSET_BYTES
# 文件名收拾干净之后什么都不剩时起的名（不可能有内容叫「.txt」，但死按钮比兜底名难查）
IMPORT_FALLBACK_NAME = "导入的预设"

SCHEMA = """
CREATE TABLE IF NOT EXISTS character_presets (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, text TEXT NOT NULL,
 ratio TEXT NOT NULL DEFAULT '4:3',
 sort INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual',
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS character_preset_settings (
 id INTEGER PRIMARY KEY CHECK(id=1),
 default_preset INTEGER REFERENCES character_presets(id) ON DELETE SET NULL,
 seeded INTEGER NOT NULL DEFAULT 0
);
"""


def initialize(conn) -> None:
    conn.executescript(SCHEMA)
    conn.execute("INSERT OR IGNORE INTO character_preset_settings(id) VALUES(1)")
    # seeded 这一列是后加的：新库建表时就有，老库补一次。老库按「还没替他导过」算，
    # 于是升级完第一次打开能看到自己那份文件——比让他从头新建一条预设强。
    columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(character_preset_settings)").fetchall()
    }
    if "seeded" not in columns:
        conn.execute(
            "ALTER TABLE character_preset_settings ADD COLUMN seeded INTEGER NOT NULL DEFAULT 0"
        )
    # ratio 这一列也是后加的（2026-12-28 苏醒：「新增一个绑定尺寸比例的按钮，按钮下拉可以选
    # 不同比例绑定」）：比例从「这颗钮写死 4:3」变成「一条预设绑一档」。
    # 默认给 4:3 而不是留空——0.2.62 起挑一条预设就是切 4:3，老库里那几条升上来得保持原样，
    # 加一个字段不许悄悄把已有那几条改成「不绑比例」。
    preset_columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(character_presets)").fetchall()
    }
    if "ratio" not in preset_columns:
        conn.execute(
            "ALTER TABLE character_presets ADD COLUMN ratio TEXT NOT NULL DEFAULT '4:3'"
        )


def public(row) -> dict:
    return {
        "id": int(row["id"]),
        "name": str(row["name"]),
        "text": str(row["text"]),
        "ratio": str(row["ratio"]),
        "source": str(row["source"]),
        "sort": int(row["sort"]),
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


def clean_name(value) -> str:
    name = str(value or "").strip()
    if not name:
        raise HTTPException(422, "预设名字不能为空")
    if len(name) > MAX_NAME:
        raise HTTPException(422, "预设名字最长 " + str(MAX_NAME) + " 个字")
    return name


# 绑定的出图比例只认「宽:高」这一种写法。清单由前端给（lib/character-presets.ts 那几档），
# 这里不替「4x3」「4：3」做翻译：多认一种写法就多一处和前端各说一遍的地方。
RATIO_PATTERN = re.compile(r"^(\d{1,3})\s*:\s*(\d{1,3})$")


def clean_ratio(value) -> str:
    """这一条预设绑的出图比例。空串＝不绑定（挑这条时根本不碰比例那一格）。

    不在这里判「哪些比例算合理」：能出哪些比例是所选工作流说了算——填的时候只在它给过的档里
    找（前端 ratioOptionFor），没有那一档就静默不动，绝不替工作流发明一档。所以绑一个它没有的
    比例不是错，不该在这儿拦。
    """
    text = str(value if value is not None else "").strip()
    if not text:
        return ""
    matched = RATIO_PATTERN.match(text)
    if not matched or not int(matched.group(1)) or not int(matched.group(2)):
        raise HTTPException(422, "绑定的出图比例要写成「宽:高」，比如 4:3；不要绑定就留空")
    return matched.group(1) + ":" + matched.group(2)


def clean_text(value) -> str:
    text = character_asset.normalize_newlines(value).strip()
    if not text:
        raise HTTPException(422, "预设正文不能为空")
    if len(text) > MAX_TEXT:
        raise HTTPException(422, "预设正文最长 " + str(MAX_TEXT) + " 字，太长的一段话不该常驻在这儿")
    return text


def _needs_seed(conn) -> bool:
    """这一趟要不要替他试一次文件导入。

    只认「成功导进来过」这一次：清单空着就再试，会把人删掉的那条又长回来——他删就是
    不想看见它（同 cloud.templates.seed_once 那条口径）。反过来，第一次插上盘时文件还没
    备好（盘没插、还在同步）不该把他永久锁在空清单上，所以失败的试一次不留记号。
    """
    row = conn.execute("SELECT seeded FROM character_preset_settings WHERE id=1").fetchone()
    if row is not None and int(row["seeded"] or 0) == 1:
        return False
    return conn.execute("SELECT COUNT(*) FROM character_presets").fetchone()[0] == 0


def _mark_seeded(conn) -> None:
    conn.execute("UPDATE character_preset_settings SET seeded=1 WHERE id=1")


def default_id(conn) -> int | None:
    row = conn.execute("SELECT default_preset FROM character_preset_settings WHERE id=1").fetchone()
    value = row["default_preset"] if row is not None else None
    return int(value) if value is not None else None


def get_preset(preset_id: int) -> dict:
    row = db.get_pool().main().execute(
        "SELECT * FROM character_presets WHERE id=?", (preset_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(404, "这条预设不存在，可能刚被删掉")
    return public(row)


def rows() -> list[dict]:
    found = db.get_pool().main().execute(
        "SELECT * FROM character_presets ORDER BY sort, id"
    ).fetchall()
    return [public(row) for row in found]


def file_path() -> str:
    """「从文件导入」认的那一份文件——就是 character_asset 里登记的那个路径。"""
    return str(character_asset.asset_path())


def list_payload() -> dict:
    """清单 + 现在哪一条是默认。

    清单为空时顺手把 F 盘那份人物设定导成第一条：他是先有那份文件、后有这个功能的，
    升级完第一次点就该看见自己写的那段话，而不是一个空列表。导不成不算错——
    盘没插、文件删了都属正常，让他从管理弹窗里自己建。
    """
    conn = db.get_pool().main()
    if _needs_seed(conn):
        try:
            _import_file(conn, None)
        except (HTTPException, character_asset.CharacterAssetError, OSError) as exc:
            logger.info("角色资产预设：第一次没能在 %s 读到可导入的文案（%s）", file_path(), exc)
    return {"items": rows(), "default_id": default_id(conn), "file_path": file_path()}


def _taken(conn, name: str, except_id: int | None = None) -> bool:
    mark = " AND id<>?" if except_id is not None else ""
    args = (name, except_id) if except_id is not None else (name,)
    return conn.execute(
        "SELECT id FROM character_presets WHERE name=?" + mark, args
    ).fetchone() is not None


def _free_name(conn, stem: str) -> str:
    """导入用的名字：文件起的名撞上了就顺到「（2）（3）」，不覆盖人写过的那一条。"""
    if not _taken(conn, stem):
        return stem
    index = 2
    while _taken(conn, f"{stem}（{index}）"):
        index += 1
    return f"{stem}（{index}）"


def save(values: dict, preset_id: int | None = None) -> dict:
    """建或改一条预设。只动 values 里出现过的字段——改名不该把正文一起冲掉。"""
    conn = db.get_pool().main()
    if preset_id is not None:
        get_preset(preset_id)
    columns: dict = {}
    if "name" in values:
        columns["name"] = clean_name(values["name"])
    if "text" in values:
        columns["text"] = clean_text(values["text"])
    if "ratio" in values:
        columns["ratio"] = clean_ratio(values["ratio"])
    if "name" in columns and _taken(conn, columns["name"], preset_id):
        # 清单和右键菜单都靠名字认条目，两条同名等于让人猜点的是哪一条。
        # 这里不自动加后缀：他刚打的那几个字被我们改掉，比让他换个名字更难查。
        raise HTTPException(409, "已经有这样一条预设了，换一个名字")

    if preset_id is None:
        # 新建必须名字和正文都有：缺一颗就是按下去没反应的死按钮。
        columns["name"] = clean_name(values.get("name"))
        columns["text"] = clean_text(values.get("text"))
        sort = conn.execute("SELECT COALESCE(MAX(sort),0)+10 FROM character_presets").fetchone()[0]
        with db.transaction() as tx:
            keys = list(columns)
            created = tx.execute(
                "INSERT INTO character_presets(" + ",".join(keys) + ",sort) VALUES("
                + ",".join(["?"] * len(keys)) + ",?)",
                (*columns.values(), sort),
            ).lastrowid
        # 第一条默认就是它：左键那颗钮不能点下去发现没有默认可填。
        if default_id(conn) is None:
            set_default(int(created))
        return get_preset(int(created))

    if columns:
        assignment = ",".join(key + "=?" for key in columns)
        with db.transaction() as tx:
            tx.execute(
                "UPDATE character_presets SET " + assignment + ","
                "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",
                (*columns.values(), preset_id),
            )
    return get_preset(preset_id)


def remove(preset_id: int) -> dict:
    conn = db.get_pool().main()
    get_preset(preset_id)
    was_default = default_id(conn) == preset_id
    with db.transaction() as tx:
        tx.execute("DELETE FROM character_presets WHERE id=?", (preset_id,))
    if was_default:
        # 默认那条被删了不能留下一个空的默认：跟着清单第一条走。
        # 外键的 SET NULL 会把它清空，那样左键那颗钮就变成「没有可填的预设」，
        # 而他刚删的只是清单里的一条，不该顺手把主入口弄哑。
        remaining = conn.execute("SELECT id FROM character_presets ORDER BY sort, id").fetchone()
        _write_default(conn, int(remaining["id"]) if remaining is not None else None)
    return {"deleted": preset_id}


def _write_default(conn, preset_id: int | None) -> None:
    conn.execute("UPDATE character_preset_settings SET default_preset=? WHERE id=1", (preset_id,))


def set_default(preset_id: int | None) -> dict:
    """把「左键那颗钮填哪一条」定下来。给 null = 明确不要默认（清单空时才可能）。"""
    conn = db.get_pool().main()
    if preset_id is not None:
        get_preset(preset_id)
        _write_default(conn, preset_id)
    else:
        remaining = conn.execute("SELECT id FROM character_presets ORDER BY sort, id").fetchone()
        _write_default(conn, int(remaining["id"]) if remaining is not None else None)
    return {"default_id": default_id(conn)}


def _insert_imported(conn, name: str, body: str) -> dict:
    """把「从文件导进来的一条」落库：source='file'、排在最后、清单空时它就是默认。

    两条导入的路（登记的那份 / 他刚挑的那份）共用这一颗，免得其中一条悄悄少了 seeded
    记号或默认值。长度上限在这儿过 clean_text，两条路因此共用同一套说法。
    """
    sort = conn.execute("SELECT COALESCE(MAX(sort),0)+10 FROM character_presets").fetchone()[0]
    with db.transaction() as tx:
        created = tx.execute(
            "INSERT INTO character_presets(name,text,sort,source) VALUES(?,?,?,'file')",
            (name, clean_text(body), sort),
        ).lastrowid
    _mark_seeded(conn)
    if default_id(conn) is None:
        set_default(int(created))
    return get_preset(int(created))


def _import_file(conn, path: str | Path | None) -> dict:
    """读那份 txt 成一条预设。名字取文件名，正文走 character_asset 那一套编码试探。

    名字撞了就顺到「（2）（3）」：文件起的名不是他此刻亲手打的名字，
    覆盖掉他写过的那一条才是坏事。第一条默认就是它（走 set_default 那一句）。
    """
    target, text = character_asset.load_character_asset(path)
    stem = (Path(target.name).stem.strip() or "角色资产")[:MAX_NAME]
    return _insert_imported(conn, _free_name(conn, stem), text)


def import_default_file() -> dict:
    """重新导入登记在案的那份文件。路径不接前端给的：那等于开一个读本机任意文件的口子。

    管理弹窗那颗钮已经不直接读这一份了（2026-12-28 苏醒：「从文件导入，能不能直接在本地找
    txt 或 md 文件」→ 走 import_picked_file）。这条还留着是因为第一次启动的播种走的就是
    同一颗 _import_file，接口和它一起留，别让「登记的那份文件」这件事只剩一半说法。
    """
    conn = db.get_pool().main()
    try:
        item = _import_file(conn, None)
    except HTTPException:
        raise
    except character_asset.CharacterAssetError as exc:
        raise HTTPException(404, str(exc)) from exc
    except OSError as exc:
        raise HTTPException(404, f"读不到角色资产文件：{file_path()}（{exc.strerror or exc}）") from exc
    return {"imported": item, "path": file_path()}


def import_stem(value) -> str:
    """从他挑的那个文件名里起预设名：只认最后一段，扩展名不在名单里就顶回去。

    目录一概不信（那份文件在哪个盘跟我们无关，名字里带着路径也只取尾巴）。扩展名要在门口
    拦一刀：文件选择框里「所有文件」那一档挡不住挑错文件的手。
    """
    raw = str(value or "").replace("\\", "/").split("/")[-1].strip()
    if Path(raw).suffix.lower() not in IMPORT_SUFFIXES:
        raise HTTPException(422, "只能导入 .txt 或 .md 文件")
    return Path(raw).stem.strip() or IMPORT_FALLBACK_NAME


def import_body(data) -> str:
    """把界面读上来的 base64 解成正文。编码试探沿用 read_text_bytes 那三试。

    为什么不让前端 file.text() 直接给一句字符串：记事本存的 .txt 可能是 GBK，而那一句
    只认 UTF-8，一句下去就是一堆问号。utf-8-sig / gbk / big5 那三试在技能包那边早就有
    测试钉着，这儿复用，不再造第二套（口径同 character_asset 的 docstring）。
    """
    packed = str(data or "").strip()
    if packed.startswith("data:"):
        # 有人是从 data URL 上撕下来的，前缀先去掉再说
        packed = packed.split(",", 1)[-1]
    try:
        raw = base64.b64decode(packed, validate=True)
    except ValueError as exc:
        raise HTTPException(422, "文件内容没读对，重新挑一次文件") from exc
    if not raw:
        raise HTTPException(422, "这份文件是空的")
    if len(raw) > MAX_IMPORT_BYTES:
        raise HTTPException(
            422, f"这份文件太大（{len(raw) // 1024} KB），不像是一段能填进提示词的设定"
        )
    body = character_asset.normalize_newlines(read_text_bytes(raw)).strip()
    if not body:
        raise HTTPException(422, "这份文件里没有文字")
    return body


def import_picked_file(filename, data) -> dict:
    """他在文件选择框里挑的那份 txt/md → 一条新预设。

    和 import_default_file 的分别只在「内容从哪儿来」：那一条读我们自己登记的路径，这一条
    收界面读上来的字节。这里不收路径——那等于开一个读本机任意文件的口子（口径同 import-file
    的注释），而文件选择框里他挑了哪一份，只有界面知道。
    """
    conn = db.get_pool().main()
    stem = import_stem(filename)[:MAX_NAME]
    item = _insert_imported(conn, _free_name(conn, stem), import_body(data))
    return {"imported": item, "name": item["name"]}
