"""角色资产预设：那颗「角色资产」背后的一篮子常驻提示词，能在界面里增删改。

口径分两层：服务层管「什么算一条合法的预设、删掉默认那条之后默认归谁、什么时候替他
从文件导第一条」，路由层只管把请求翻成 200 / 4xx。测试一律指向 tmp_path 里的临时文件
和 tmp 数据目录，绝不读真机那一份 F 盘文案（他会改，改了就红，那是假红）。
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app import character_asset, character_presets
from app.db import init_pool
from app.main import app

ASSET_TEXT = "以输入的参考图为唯一人物身份与造型依据。\n\n【人物一致性】\n\n严格保持脸型。"
ASSET_NAME = "人物参考图（正面）.txt"


@pytest.fixture
def preset_client(tmp_path, monkeypatch: pytest.MonkeyPatch):
    """一个不碰真库的 TestClient：数据目录挪进 tmp_path，口径同 test_character_asset。

    默认那份文件指向一个不存在的路径：绝大多数用例不该看见替他导入的那一条，
    要测导入的自己把路径指过去。
    """
    monkeypatch.setenv("SUXING_GALLERY_DATA_DIR", str(tmp_path))
    import importlib

    from app import config, db

    importlib.reload(config)
    importlib.reload(db)
    init_pool()
    monkeypatch.setattr(
        character_asset, "DEFAULT_CHARACTER_ASSET_PATH", str(tmp_path / "没有这份文件.txt")
    )
    with TestClient(app) as c:
        yield c


def _asset_file(tmp_path, text: str = ASSET_TEXT, name: str = ASSET_NAME):
    """一份记事本风格的文件：CRLF 写盘，路径由调用方指过去。"""
    target = tmp_path / name
    target.write_bytes(text.replace("\n", "\r\n").encode())
    return target


def _point_at(monkeypatch: pytest.MonkeyPatch, target) -> None:
    monkeypatch.setattr(character_asset, "DEFAULT_CHARACTER_ASSET_PATH", str(target))


# ---------- 第一次打开：替他导第一条 ----------


def test_first_open_imports_the_file_he_already_has(preset_client, tmp_path, monkeypatch):
    """他是先有那份 txt、后有这个功能的：升级完第一次点就该看见自己写的那段话。"""
    _point_at(monkeypatch, _asset_file(tmp_path))
    body = preset_client.get("/api/clone/character-presets").json()
    assert [item["name"] for item in body["items"]] == ["人物参考图（正面）"]
    # 正文里的换行必须是 LF：浏览器输入框会把换行归一成 LF，两边不一致时
    # 「这段已经在框里就别再接第二遍」那道去重认不出来，连点两下接出两坨长文。
    assert body["items"][0]["text"] == ASSET_TEXT
    assert "\r" not in body["items"][0]["text"]
    # 第一条自动就是默认：左键那颗钮不该点下去发现没默认可填
    assert body["default_id"] == body["items"][0]["id"]
    # 那份文件的路径要报给界面：按钮上得写清「导入的是哪一份」
    assert body["file_path"].endswith(ASSET_NAME)


def test_a_missing_file_does_not_block_the_list(preset_client):
    """盘没插、文件被删：清单空着就行，不该把整颗按钮顶成错误。"""
    body = preset_client.get("/api/clone/character-presets").json()
    assert body["items"] == []
    assert body["default_id"] is None


def test_the_deleted_import_does_not_grow_back(preset_client, tmp_path, monkeypatch):
    """他删掉替他导的那条 = 不想要它。下一次打开不许又长回来。"""
    _point_at(monkeypatch, _asset_file(tmp_path))
    first = preset_client.get("/api/clone/character-presets").json()["items"][0]
    assert preset_client.delete(f"/api/clone/character-presets/{first['id']}").status_code == 200
    assert preset_client.get("/api/clone/character-presets").json()["items"] == []


def test_the_import_is_retried_until_it_actually_worked_once(preset_client, tmp_path, monkeypatch):
    """第一次试的时候文件还没备好（盘没插、还在同步），不该把他永久锁在空清单上。"""
    assert preset_client.get("/api/clone/character-presets").json()["items"] == []
    _point_at(monkeypatch, _asset_file(tmp_path))
    assert len(preset_client.get("/api/clone/character-presets").json()["items"]) == 1


# ---------- 建与改 ----------


def test_created_preset_is_lf_and_is_the_default_when_it_is_the_first(preset_client):
    res = preset_client.post(
        "/api/clone/character-presets",
        json={"name": "三宫格设定", "text": "第一格：正面脸部特写。\r\n\r\n第二格：全身。"},
    )
    assert res.status_code == 200
    item = res.json()
    assert item["text"] == "第一格：正面脸部特写。\n\n第二格：全身。"
    assert item["source"] == "manual"
    assert preset_client.get("/api/clone/character-presets").json()["default_id"] == item["id"]


def test_the_second_preset_does_not_steal_the_default(preset_client):
    """建一条新的不该改「左键那颗钮填哪一条」——他没让你动默认。"""
    first = preset_client.post("/api/clone/character-presets", json={"name": "甲", "text": "甲的正文"}).json()
    preset_client.post("/api/clone/character-presets", json={"name": "乙", "text": "乙的正文"})
    assert preset_client.get("/api/clone/character-presets").json()["default_id"] == first["id"]


@pytest.mark.parametrize(
    ("name", "text", "needle"),
    [
        pytest.param("", "正文", "名字不能为空", id="空名字"),
        pytest.param("   ", "正文", "名字不能为空", id="只有空格的名字"),
        pytest.param("甲", "", "正文不能为空", id="空正文"),
        pytest.param("甲", "  \r\n ", "正文不能为空", id="只有空白的正文"),
        pytest.param("很长" * 40, "正文", "最长 40 个字", id="名字超长"),
        pytest.param("甲", "长" * 200_001, "最长 200000 字", id="正文超长"),
    ],
)
def test_a_preset_has_a_name_and_a_body(preset_client, name, text, needle):
    res = preset_client.post("/api/clone/character-presets", json={"name": name, "text": text})
    assert res.status_code == 422
    # 报错要说得出是哪一项、上限是多少：只会回「校验失败」的那句人没法自己修
    assert needle in res.json()["detail"]


def test_a_missing_field_is_still_rejected(preset_client):
    """缺字段是我们自己写错请求，不是他会做的事：只断 422，不认领 pydantic 那句英文。"""
    assert preset_client.post("/api/clone/character-presets", json={"name": "甲"}).status_code == 422


def test_two_presets_cannot_share_a_name(preset_client):
    """清单和右键菜单都靠名字认条目：两条同名等于让人猜点的是哪一条。"""
    assert preset_client.post(
        "/api/clone/character-presets", json={"name": "三宫格", "text": "一"}
    ).status_code == 200
    res = preset_client.post("/api/clone/character-presets", json={"name": "三宫格", "text": "二"})
    assert res.status_code == 409
    assert "换一个名字" in res.json()["detail"]


def test_renaming_onto_another_is_refused_but_keeping_your_own_name_is_fine(preset_client):
    first = preset_client.post("/api/clone/character-presets", json={"name": "甲", "text": "一"}).json()
    preset_client.post("/api/clone/character-presets", json={"name": "乙", "text": "二"})
    clash = preset_client.patch(f"/api/clone/character-presets/{first['id']}", json={"name": "乙"})
    assert clash.status_code == 409
    # 保存按钮点第二下（名字没改、只改了正文）不该被同名那条拦住
    same = preset_client.patch(
        f"/api/clone/character-presets/{first['id']}", json={"name": "甲", "text": "一，改过"}
    )
    assert same.status_code == 200
    assert same.json()["text"] == "一，改过"


def test_patch_only_touches_the_fields_it_sent(preset_client):
    """改名字不该把正文冲掉，反过来也一样——编辑框里只动了名字时保存的就是那一个字段。"""
    item = preset_client.post(
        "/api/clone/character-presets", json={"name": "三宫格", "text": "原来的正文"}
    ).json()
    renamed = preset_client.patch(f"/api/clone/character-presets/{item['id']}", json={"name": "三宫格设定"})
    assert renamed.json()["name"] == "三宫格设定"
    assert renamed.json()["text"] == "原来的正文"


def test_an_unknown_preset_is_a_404_saying_it_may_have_been_deleted(preset_client):
    assert preset_client.patch("/api/clone/character-presets/9999", json={"name": "甲"}).status_code == 404
    assert preset_client.delete("/api/clone/character-presets/9999").status_code == 404
    assert preset_client.put(
        "/api/clone/character-presets/default", json={"preset_id": 9999}
    ).status_code == 404


# ---------- 默认那一条 ----------


def test_picking_a_preset_from_the_menu_moves_the_default(preset_client):
    """口径同旁边那颗技能钮：右键挑了哪条，左键下次就填哪条。"""
    first = preset_client.post("/api/clone/character-presets", json={"name": "甲", "text": "一"}).json()
    second = preset_client.post("/api/clone/character-presets", json={"name": "乙", "text": "二"}).json()
    assert preset_client.put(
        "/api/clone/character-presets/default", json={"preset_id": second["id"]}
    ).json() == {"default_id": second["id"]}
    assert preset_client.put(
        "/api/clone/character-presets/default", json={"preset_id": first["id"]}
    ).json() == {"default_id": first["id"]}


def test_deleting_the_default_hands_it_to_the_first_remaining(preset_client):
    """删掉默认那条不该把主入口弄哑：跟着清单第一条走，而不是留一个空的默认。"""
    first = preset_client.post("/api/clone/character-presets", json={"name": "甲", "text": "一"}).json()
    second = preset_client.post("/api/clone/character-presets", json={"name": "乙", "text": "二"}).json()
    preset_client.put("/api/clone/character-presets/default", json={"preset_id": second["id"]})
    assert preset_client.delete(f"/api/clone/character-presets/{second['id']}").status_code == 200
    assert preset_client.get("/api/clone/character-presets").json()["default_id"] == first["id"]


def test_deleting_the_last_preset_leaves_no_dangling_default(preset_client):
    item = preset_client.post("/api/clone/character-presets", json={"name": "甲", "text": "一"}).json()
    preset_client.delete(f"/api/clone/character-presets/{item['id']}")
    body = preset_client.get("/api/clone/character-presets").json()
    assert body["items"] == [] and body["default_id"] is None


def test_clearing_the_default_falls_back_to_the_first_preset(preset_client):
    """给 null 不是「清空默认」：清空后左键那颗钮就没东西可填了，退一步拿清单第一条。"""
    first = preset_client.post("/api/clone/character-presets", json={"name": "甲", "text": "一"}).json()
    preset_client.post("/api/clone/character-presets", json={"name": "乙", "text": "二"})
    assert preset_client.put(
        "/api/clone/character-presets/default", json={"preset_id": None}
    ).json() == {"default_id": first["id"]}


# ---------- 从文件重新导入 ----------


def test_import_makes_a_new_preset_named_after_the_file(preset_client, tmp_path, monkeypatch):
    _point_at(monkeypatch, _asset_file(tmp_path, "第一版正文"))
    res = preset_client.post("/api/clone/character-presets/import-file")
    assert res.status_code == 200
    assert res.json()["imported"]["name"] == "人物参考图（正面）"
    assert res.json()["imported"]["source"] == "file"
    assert res.json()["imported"]["text"] == "第一版正文"
    assert res.json()["path"].endswith(ASSET_NAME)


def test_importing_twice_does_not_overwrite_the_first(preset_client, tmp_path, monkeypatch):
    """他在记事本里改完又导一次：那是一份新预设，不是把他改过的某一条盖掉。"""
    target = _asset_file(tmp_path, "第一版正文")
    _point_at(monkeypatch, target)
    first = preset_client.post("/api/clone/character-presets/import-file").json()["imported"]
    target.write_bytes("第二版正文".encode())
    second = preset_client.post("/api/clone/character-presets/import-file").json()["imported"]
    assert (first["text"], second["text"]) == ("第一版正文", "第二版正文")
    assert second["name"] == "人物参考图（正面）（2）"
    names = [item["name"] for item in preset_client.get("/api/clone/character-presets").json()["items"]]
    assert names == ["人物参考图（正面）", "人物参考图（正面）（2）"]


def test_import_says_which_file_it_could_not_read(preset_client, monkeypatch, tmp_path):
    gone = tmp_path / "常用" / ASSET_NAME
    _point_at(monkeypatch, gone)
    res = preset_client.post("/api/clone/character-presets/import-file")
    # 这份文件由后端那个常量决定，路径要在报错里看得见，不然换机器、挪盘全靠猜
    assert res.status_code == 404
    assert "找不到角色资产文件" in res.json()["detail"]
    assert str(gone) in res.json()["detail"]


def test_import_never_takes_a_path_from_the_caller(preset_client):
    """多塞一个 path 字段也得被忽略：那个字段一开口就是「读本机任意文件」的口子。"""
    res = preset_client.post("/api/clone/character-presets/import-file", json={"path": "C:\\windows\\win.ini"})
    assert res.status_code == 404
    assert "win.ini" not in res.json()["detail"]


# ---------- 服务层那几处刻意这么做的地方 ----------


def test_service_rejects_a_blank_body_before_touching_the_database(preset_client):
    """直接打服务层：路由 min_length 拦不住的东西（全是空白）也得被 clean_text 顶住。"""
    with pytest.raises(Exception) as caught:
        character_presets.save({"name": "甲", "text": "\t\n "})
    assert caught.value.status_code == 422
    assert "正文不能为空" in caught.value.detail
    assert character_presets.rows() == []


def test_list_order_is_sort_then_id_and_survives_a_rename(preset_client):
    """清单顺序 = 建他的先后：改名不该把那条抽到别处去。"""
    first = preset_client.post("/api/clone/character-presets", json={"name": "甲", "text": "一"}).json()
    preset_client.post("/api/clone/character-presets", json={"name": "乙", "text": "二"})
    preset_client.patch(f"/api/clone/character-presets/{first['id']}", json={"name": "甲甲甲"})
    assert [item["name"] for item in preset_client.get("/api/clone/character-presets").json()["items"]] == [
        "甲甲甲",
        "乙",
    ]

