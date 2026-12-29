"""外观字体：收文件、认文件、按 id 发回界面。

这一块的判断全在我们自己这一侧（用户挑的东西长什么样都可能），所以断言的重点不是
「能不能跑通」，而是「不该收的东西有没有被挡住、挡的时候说的是什么话」。
字体内容只验文件头，不解析字体表——所以用例造的是带正确文件头的假字体，
测的是这道闸本身，不是某个字体能不能渲染。
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import appearance as store
from app.routes.appearance import router

HEADS = {
    "ttf": b"\x00\x01\x00\x00",
    "otf": b"OTTO",
    "woff": b"wOFF",
    "woff2": b"wOF2",
}


def font_bytes(fmt: str = "ttf", tag: bytes = b"seekx") -> bytes:
    return HEADS[fmt] + b"\x00" * 48 + tag


def write_font(tmp_path, name: str, payload: bytes):
    path = tmp_path / name
    path.write_bytes(payload)
    return path


def stored_names() -> list[str]:
    from app import config

    return sorted(p.name for p in config.appearance_font_dir().iterdir())


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        yield client


class TestAccept:
    @pytest.mark.parametrize("fmt", sorted(HEADS))
    def test_each_real_format_is_accepted_with_its_detected_name(self, tmp_data_dir, fmt):
        path = write_font(tmp_data_dir, f"我的字体.{fmt}", font_bytes(fmt))
        info = store.install_font(path)
        assert info["id"] and len(info["id"]) == 16
        assert info["label"] == "我的字体"
        assert info["format"] == store.SIGNATURES[HEADS[fmt]][1]
        assert info["url"] == f"/api/appearance/font/{info['id']}"
        assert stored_names() == [f"{info['id']}.{fmt}"]

    def test_same_bytes_stored_once(self, tmp_data_dir):
        path = write_font(tmp_data_dir, "a.ttf", font_bytes("ttf"))
        first = store.install_font(path)
        # 换了文件名不算换内容：id 是内容哈希，落盘只会有一份
        renamed = write_font(tmp_data_dir, "改了名字.ttf", font_bytes("ttf"))
        second = store.install_font(renamed)
        assert first["id"] == second["id"]
        assert second["label"] == "改了名字"
        assert len(stored_names()) == 1

    def test_a_target_that_is_already_there_is_never_rewritten(self, tmp_data_dir):
        """目标文件已经在那儿时（两个请求同时收同一份字体就会这样），认它、不动它。

        落盘用的是 xb：存在就抛 FileExistsError。这条测的是撞上之后的收场——
        既不该报成 500，也不该图省事开 wb 把先写好的那份覆盖一遍。
        这里用一份内容不同的占位文件当「先写好的那份」，一旦有人改回 wb，
        占位内容会被冲掉，这条当场红。
        """
        from app import config

        path = write_font(tmp_data_dir, "a.ttf", font_bytes("ttf"))
        identifier = store.font_id(path.read_bytes())
        target = config.appearance_font_dir() / f"{identifier}.ttf"
        target.write_bytes(b"already-on-disk")

        info = store.install_font(path)

        assert info["id"] == identifier
        assert target.read_bytes() == b"already-on-disk"
        assert len(stored_names()) == 1

    def test_different_bytes_stored_separately(self, tmp_data_dir):
        store.install_font(write_font(tmp_data_dir, "a.ttf", font_bytes("ttf", b"one")))
        store.install_font(write_font(tmp_data_dir, "b.otf", font_bytes("otf", b"two")))
        assert len(stored_names()) == 2

    def test_accepts_path_object_and_string(self, tmp_data_dir):
        path = write_font(tmp_data_dir, "a.ttf", font_bytes("ttf"))
        assert store.install_font(path)["id"] == store.install_font(str(path))["id"]

    def test_blank_stem_falls_back_to_a_visible_name(self, tmp_data_dir):
        path = write_font(tmp_data_dir, "   .ttf", font_bytes("ttf"))
        assert store.install_font(path)["label"] == "未命名字体"


class TestReject:
    def test_unmatched_magic_is_never_treated_as_a_font(self, tmp_data_dir):
        for name, payload in [
            ("照片.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 40),
            ("压缩包.zip", b"PK\x03\x04" + b"\x00" * 40),
            ("文本.txt", "这只是一段中文文本".encode("utf-8")),
            ("空文件.ttf", b""),
        ]:
            path = write_font(tmp_data_dir, name, payload)
            with pytest.raises(store.FontError) as caught:
                store.install_font(path)
            assert payload or "空" in str(caught.value)
            assert str(caught.value), "拒收必须留下一句能给人看的话"
        assert stored_names() == []

    def test_ttc_collection_is_rejected_with_a_way_out(self, tmp_data_dir):
        path = write_font(tmp_data_dir, "华文集合.ttc", b"ttcf\x00\x01\x00\x00" + b"\x00" * 40)
        with pytest.raises(store.FontError) as caught:
            store.install_font(path)
        assert "集合" in str(caught.value) and ".ttf" in str(caught.value)

    def test_empty_and_missing_paths_say_different_things(self, tmp_data_dir):
        with pytest.raises(store.FontError) as empty:
            store.install_font("   ")
        assert empty.value.args[0] == "没有选文件。"
        with pytest.raises(store.FontError) as missing:
            store.install_font(tmp_data_dir / "根本不在这里.ttf")
        assert "找不到" in str(missing.value)

    def test_a_directory_is_not_a_file(self, tmp_data_dir):
        with pytest.raises(store.FontError):
            store.install_font(tmp_data_dir)

    def test_oversized_font_is_rejected(self, tmp_data_dir, monkeypatch):
        monkeypatch.setattr(store, "MAX_FONT_BYTES", 64)
        path = write_font(tmp_data_dir, "太大.ttf", font_bytes("ttf") + b"\x00" * 128)
        with pytest.raises(store.FontError) as caught:
            store.install_font(path)
        assert "MB" in str(caught.value)

    def test_limit_measures_the_bytes_actually_read(self, tmp_data_dir, monkeypatch):
        """stat 之后文件被换大的那一种：不能因为已经过了第一道就写进来。"""
        monkeypatch.setattr(store, "MAX_FONT_BYTES", 64)
        path = write_font(tmp_data_dir, "会变大.ttf", font_bytes("ttf"))
        real_read = path.read_bytes

        def growing() -> bytes:
            return real_read() + b"\x00" * 200

        monkeypatch.setattr(type(path), "read_bytes", lambda self: growing() if self == path else real_read())
        with pytest.raises(store.FontError):
            store.install_font(path)


class TestLoadAndDelete:
    def test_load_returns_the_same_bytes_and_a_mime(self, tmp_data_dir):
        info = store.install_font(write_font(tmp_data_dir, "a.woff2", font_bytes("woff2")))
        path, mime = store.load_font(info["id"])
        assert path.read_bytes() == font_bytes("woff2")
        assert mime == "font/woff2"

    @pytest.mark.parametrize("bad", ["", "g" * 16, "../db", "a" * 15, "a" * 17, "A" * 16])
    def test_malformed_id_never_touches_the_disk(self, tmp_data_dir, bad):
        with pytest.raises(store.FontError):
            store.load_font(bad)

    def test_vanished_file_sends_a_sentence_not_a_traceback(self, tmp_data_dir):
        info = store.install_font(write_font(tmp_data_dir, "a.ttf", font_bytes("ttf")))
        store.delete_font(info["id"])
        with pytest.raises(store.FontError) as caught:
            store.load_font(info["id"])
        assert "重新选一次" in str(caught.value)

    def test_delete_removes_exactly_one_file(self, tmp_data_dir):
        keep = store.install_font(write_font(tmp_data_dir, "keep.ttf", font_bytes("ttf", b"k")))
        gone = store.install_font(write_font(tmp_data_dir, "gone.otf", font_bytes("otf", b"g")))
        assert store.delete_font(gone["id"]) is True
        assert stored_names() == [f"{keep['id']}.ttf"]
        assert store.delete_font(gone["id"]) is False

    def test_delete_with_malformed_id_removes_nothing(self, tmp_data_dir):
        store.install_font(write_font(tmp_data_dir, "a.ttf", font_bytes("ttf")))
        assert store.delete_font("../../db") is False
        assert len(stored_names()) == 1


class TestHttp:
    def test_installed_font_comes_back_with_immutable_caching(self, client, tmp_data_dir):
        path = write_font(tmp_data_dir, "界面.ttf", font_bytes("ttf"))
        posted = client.post("/api/appearance/font", json={"path": str(path)})
        assert posted.status_code == 200, posted.text
        info = posted.json()
        assert info["label"] == "界面"

        fetched = client.get(info["url"])
        assert fetched.status_code == 200
        assert fetched.content == font_bytes("ttf")
        assert fetched.headers["content-type"] == "font/ttf"
        # id 是内容哈希，所以可以放心挂 immutable；漏掉它每次冷启动都要重传几 MB
        assert "immutable" in fetched.headers["cache-control"]

    def test_surrounding_whitespace_is_not_content(self, client, tmp_data_dir):
        path = write_font(tmp_data_dir, "界面.otf", font_bytes("otf"))
        posted = client.post("/api/appearance/font", json={"path": f"  {path}  "})
        assert posted.status_code == 200, posted.text

    def test_bad_file_returns_400_with_the_humansentence(self, client, tmp_data_dir):
        path = write_font(tmp_data_dir, "假字体.ttf", b"not a font at all")
        posted = client.post("/api/appearance/font", json={"path": str(path)})
        assert posted.status_code == 400
        assert "字体文件" in posted.json()["detail"]

    def test_blank_path_is_a_validation_failure(self, client):
        assert client.post("/api/appearance/font", json={"path": "   "}).status_code == 422

    def test_missing_font_is_404(self, client, tmp_data_dir):
        assert client.get("/api/appearance/font/" + "0" * 16).status_code == 404

    def test_deleted_font_is_gone_from_the_api(self, client, tmp_data_dir):
        path = write_font(tmp_data_dir, "临时.ttf", font_bytes("ttf"))
        info = client.post("/api/appearance/font", json={"path": str(path)}).json()
        assert client.delete(f"/api/appearance/font/{info['id']}").json() == {"ok": True, "removed": True}
        assert client.get(info["url"]).status_code == 404
        assert client.delete(f"/api/appearance/font/{info['id']}").json() == {"ok": True, "removed": False}