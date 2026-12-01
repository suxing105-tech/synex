"""一键放大随包的四条工作流：图片、视频各一条无损（RTX 超分）、一条重绘（模型补细节）。

它们和别的再次创作工作流不一样：没有提示词，素材进去、成品出来，只服务卡片上那颗「放大」，
不进再次创作那份清单。这个文件守四件事——随包里这四条齐不齐、参考位指得准不准、装进库
之后抢不抢「当前」，以及真跑起来时上传的文件名落的是那台加载器（而不是别的地方）。

全程不连真机 ComfyUI：生成链路照旧被 httpx.MockTransport 截住。
"""
from __future__ import annotations

import asyncio
import importlib
import json
from pathlib import Path

import httpx
import pytest

from app import clone_bundled, clone_jobs, clone_templates as ct
from app.comfyui_client import ComfyUIClient
from app.indexer import Indexer

from .conftest import make_png
from .test_clone_generate import FAKE_URL, FakeComfy

IMAGE_LOSSLESS = "seekx-upscale-image-lossless"
IMAGE_REDRAW = "seekx-upscale-image-redraw"
VIDEO_LOSSLESS = "seekx-upscale-video-lossless"
VIDEO_REDRAW = "seekx-upscale-video-redraw"
UPSCALE_KEYS = [IMAGE_LOSSLESS, IMAGE_REDRAW, VIDEO_LOSSLESS, VIDEO_REDRAW]


def entries() -> dict[str, dict]:
    return {str(e["key"]): e for e in clone_bundled.entries()}


# ---------- 随包资源本身 ----------


def test_the_four_upscale_workflows_ship():
    by_key = entries()
    assert set(UPSCALE_KEYS) <= set(by_key), "放大那四条少了一条，卡片上的菜单会点开一条空的"
    assert {by_key[k]["label"] for k in UPSCALE_KEYS} == {
        "图片无损放大", "图片细节放大", "视频无损放大", "视频细节放大"}
    # 2026-12-01 苏醒改的口：重绘→细节。旧名留在包里，老库那两条下次启动顺势改口，不换记录
    assert by_key[IMAGE_REDRAW]["legacy_labels"] == ["图片重绘放大"]
    assert by_key[VIDEO_REDRAW]["legacy_labels"] == ["视频重绘放大"]
    assert {by_key[k]["media_kind"] for k in UPSCALE_KEYS} == {"image", "video"}
    # no_prompt 是它们和别的随包条目唯一的结构差别：没有文字位，也就没话可写
    assert all(by_key[k].get("no_prompt") is True for k in UPSCALE_KEYS)
    assert all(by_key[k].get("notes") and by_key[k].get("source") for k in UPSCALE_KEYS)


def test_each_one_points_at_its_own_loader():
    """参考位只有一格，指的就是那份素材本身；键名是「节点.输入」，前端照它提交。"""
    by_key = entries()
    want = {IMAGE_LOSSLESS: ("image", "3.image"), IMAGE_REDRAW: ("image", "12.image"),
            VIDEO_LOSSLESS: ("video", "2.video"), VIDEO_REDRAW: ("video", "1.file")}
    for key, (kind, cell) in want.items():
        slots = by_key[key]["slots"]
        assert len(slots) == 1, f"{key} 只该有一格参考位，多了就不是「把自己交进去」了"
        assert (slots[0]["kind"], f"{slots[0]['node']}.{slots[0]['input']}") == (kind, cell), key


def test_its_output_lands_in_its_own_folder():
    """产物前缀四条各不相同：四类放大结果在 ComfyUI 的 output 里分四个抽屉，不互相盖。"""
    by_key = entries()
    want = {IMAGE_LOSSLESS: ("4", "SeekX_Upscale"), IMAGE_REDRAW: ("45", "SeekX_Upscale_HD"),
            VIDEO_LOSSLESS: ("3", "SeekX_Upscale/video_rtx"),
            VIDEO_REDRAW: ("106", "SeekX_Upscale/video_relay")}
    for key, (node, prefix) in want.items():
        assert by_key[key]["workflow"][node]["inputs"]["filename_prefix"] == prefix, key


def test_the_multiplier_is_frozen_at_two_x():
    """倍数固定 2×，界面上没有旋钮，所以这个数必须由随包文件自己钉住。"""
    by_key = entries()
    rtx = by_key[IMAGE_LOSSLESS]["workflow"]["1"]["inputs"]
    assert rtx["resize_type"] == "scale by multiplier" and rtx["resize_type.scale"] == 2
    assert rtx["quality"] == "ULTRA"
    rtx_video = by_key[VIDEO_LOSSLESS]["workflow"]["6"]["inputs"]
    assert rtx_video["resize_type"] == "scale by multiplier" and rtx_video["resize_type.scale"] == 2
    # 图片重绘：先 lanczos 放大 2 倍再进模型
    pre = by_key[IMAGE_REDRAW]["workflow"]["36"]["inputs"]
    assert pre["resize_type.multiplier"] == 2 and pre["scale_method"] == "lanczos"
    # 视频重绘的 2× 不在参数上，在模型上（x2 那颗）——顺带钉住它别被换成 x4
    assert "x2" in by_key[VIDEO_REDRAW]["workflow"]["4"]["inputs"]["unet_name"]


def test_the_redraw_image_drops_the_comparer_preview():
    """原工作流里那台 rgthree 对比预览要删掉：它只是预览，还多背一个第三方依赖。

    ComfyUI 会执行图里所有输出节点，留着它，点一次重绘会多写两张临时对比图，
    而且没装 rgthree 的机器会当场报「未知节点」。
    """
    nodes = entries()[IMAGE_REDRAW]["workflow"]
    assert not [n for n in nodes.values() if "comparer" in str(n.get("class_type", "")).lower()]
    assert "49" not in nodes
    # 摘掉一台节点之后不许留下断线：任何一条连线都不许指向已经不存在的节点
    for node in nodes.values():
        for value in node["inputs"].values():
            if isinstance(value, list):
                assert str(value[0]) in nodes, "有节点还连着已被删掉的输出"
    assert {str(n["class_type"]) for n in nodes.values()} >= {
        "SeedVR2Preprocess", "SeedVR2Conditioning", "SeedVR2PostProcessing", "KSampler", "SaveImage"}


def test_only_the_upscale_batch_ships_without_a_prompt_slot():
    """no_prompt 是这四条的专利：其余随包条目仍然必须带提示词槽，别把那道闸一起放宽了。"""
    for entry in clone_bundled.entries():
        has_prompt = any(s.get("kind") == "prompt" for s in entry["slots"])
        if entry["key"] in UPSCALE_KEYS:
            assert not has_prompt and entry["no_prompt"] is True
        else:
            assert has_prompt or entry.get("no_prompt") is not True, entry["key"]


def test_prepare_still_refuses_a_promptless_entry_that_did_not_ask_for_it():
    """随包文件自己点名 no_prompt 才放行；忘了点名就是打包出错，要吵。"""
    entry = entries()[IMAGE_LOSSLESS]
    nodes, slots = clone_bundled._prepare(entry)
    assert [s["kind"] for s in slots] == ["image"] and "3" in nodes
    unmarked = {k: v for k, v in entry.items() if k != "no_prompt"}
    with pytest.raises(ValueError, match="没有提示词槽位"):
        clone_bundled._prepare(unmarked)


# ---------- 装进库 ----------


@pytest.fixture
def seeded(tmp_path: Path, monkeypatch):
    """开箱装随包工作流的空库（conftest 默认关着，测内置的用例自己打开）。"""
    monkeypatch.setenv("SUXING_GALLERY_DATA_DIR", str(tmp_path))
    from app import config, db

    importlib.reload(config)
    importlib.reload(db)
    monkeypatch.setenv("SUXING_SEED_BUNDLED_TEMPLATES", "1")
    pool = db.init_pool()
    pool.initialize()
    return pool


def _row(pool, key):
    return pool.main().execute(
        "SELECT * FROM clone_templates WHERE bundled_key=?", (key,)).fetchone()


def test_they_seed_into_the_library_without_stealing_the_current_workflow(seeded):
    """四条都进得来，但一条都不许当「当前」：再次创作默认的仍是原来那几条。"""
    rows = {r["bundled_key"]: r for r in seeded.main().execute(
        "SELECT * FROM clone_templates WHERE bundled_key LIKE 'seekx-upscale-%'")}
    assert set(rows) == set(UPSCALE_KEYS)
    assert all(not r["is_active"] for r in rows.values()), "放大那几条不该顶掉再次创作的当前"
    for kind in ("image", "video"):
        active = seeded.main().execute(
            "SELECT bundled_key FROM clone_templates WHERE media_kind=? AND is_active=1",
            (kind,)).fetchall()
        assert active and not any(str(a["bundled_key"] or "").startswith("seekx-upscale-")
                                 for a in active), kind


def test_a_seeded_upscale_row_looks_like_a_promptless_one(seeded):
    row = _row(seeded, VIDEO_REDRAW)
    tpl = ct.public(row)
    assert tpl["prompt_count"] == 0 and tpl["reference_count"] == 1
    assert tpl["is_builtin"] is True and tpl["media_kind"] == "video"
    assert [c["key"] for c in tpl["reference_cells"]] == ["1.file"]
    assert [c["kind"] for c in tpl["reference_cells"]] == ["video"]
    # 只有「交一份素材」这一档真用得上；离线判断还会乐观地给出「text」（参考链摘得掉），
    # 那一条对放大没意义——前端永远带着被点的那份素材来。
    assert "single" in tpl["modes"]


def test_seed_survives_a_second_start(seeded):
    clone_bundled.seed(seeded.main())
    assert len([r for r in seeded.main().execute(
        "SELECT 1 FROM clone_templates WHERE bundled_key LIKE 'seekx-upscale-%'")]) == 4


def test_the_redraw_rows_get_renamed_this_version_too(seeded):
    """上一版安装包叫「图片/视频重绘放大」：这一版改口成「细节放大」，老库跟着改。

    苏醒 2026-12-01 点名统一称呼。机制与再次创作那几轮改名同一个——旧名留在
    legacy_labels 里，seed 才认得出库里那条就是自己；换的只有名字，
    记录、「当前」、已出的成品都不动，也不会多装一条同工作流的新名字。
    """
    conn = seeded.main()
    before = {key: _row(seeded, key) for key in (IMAGE_REDRAW, VIDEO_REDRAW)}
    for key, old in ((IMAGE_REDRAW, "图片重绘放大"), (VIDEO_REDRAW, "视频重绘放大")):
        conn.execute("UPDATE clone_templates SET name=? WHERE id=?", (old, int(before[key]["id"])))
    result = clone_bundled.seed(conn)
    assert sorted(result["renamed"]) == sorted([IMAGE_REDRAW, VIDEO_REDRAW])
    assert not result["inserted"], "认不出旧名就会多装一条同工作流的，库里凭空多两条"
    for key, label in ((IMAGE_REDRAW, "图片细节放大"), (VIDEO_REDRAW, "视频细节放大")):
        after = _row(seeded, key)
        assert after["name"] == label
        assert int(after["id"]) == int(before[key]["id"]), "改名不该换一条记录"
        assert int(after["is_active"]) == int(before[key]["is_active"]), "改名不该动「当前」"


# ---------- comfy-core 的 LoadVideo ----------


def test_comfy_core_loadvideo_counts_as_a_video_loader():
    assert ct.reference_kind_for("LoadVideo") == "video"
    # 它的输入叫 file（不是 video），靠「唯一的字符串输入」认出来
    node = {"class_type": "LoadVideo", "inputs": {"file": "旧片子.mp4"}}
    assert ct.reference_input_key(node, "video") == "file"
    # 别把 VHS 那台带歪：它的输入叫 video，而且还多一个 format 也是字符串
    vhs = {"class_type": "VHS_LoadVideo", "inputs": {"video": "a.mp4", "format": "AnimateDiff"}}
    assert ct.reference_kind_for("VHS_LoadVideo") == "video"
    assert ct.reference_input_key(vhs, "video") == "video"


def test_detect_slots_now_finds_the_loader_in_the_redraw_video_workflow():
    detected = ct.detect_slots(entries()[VIDEO_REDRAW]["workflow"])
    cells = ct.reference_cells(detected["slots"])
    assert [(c["kind"], c["key"]) for c in cells if c["kind"] == "video"] == [("video", "1.file")]


# ---------- 没有提示词也能生成 ----------


@pytest.fixture
def source_picture(tmp_path: Path, init_db) -> int:
    return int(Indexer()._process_path_sync(make_png(tmp_path / "原图.png", width=8, height=8))["id"])


def test_empty_prompt_is_legal_for_a_workflow_with_no_text_slot(seeded, source_picture):
    template, mode = clone_jobs.plan_request(
        template_id=_row(seeded, IMAGE_LOSSLESS)["id"],
        references=[{"slot": "3.image", "image_id": source_picture}],
        controls=None, prompt="")
    assert mode == "single"
    assert not [s for s in template["slots"] if s["kind"] == "prompt"]


def test_empty_prompt_is_still_refused_when_the_workflow_can_take_text(seeded, source_picture):
    """放宽的只有「压根没有文字位」那一种。有文字位又不肯写的，照旧拦。"""
    tpl = ct.create_template("带文字位的假工作流", {
        "10": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": "旧提示词"}},
        "11": {"class_type": "LoadImage", "inputs": {"image": "旧图.png"}},
        "13": {"class_type": "SaveImage", "inputs": {"images": ["11", 0]}},
    }, [{"kind": "prompt", "node": "10", "input": "value", "label": "完整提示词"},
        {"kind": "image", "node": "11", "input": "image", "label": "加载图像"}])
    with pytest.raises(ValueError, match="写一句提示词"):
        clone_jobs.plan_request(template_id=tpl["id"],
                                references=[{"slot": "11.image", "image_id": source_picture}],
                                controls=None, prompt="   ")


# ---------- 生成链路（假 ComfyUI） ----------


@pytest.fixture
def fake_upscale(tmp_path: Path, monkeypatch):
    watch = tmp_path / "comfyui_output"
    watch.mkdir()
    (tmp_path / "config.json").write_text(
        json.dumps({"watch_dirs": [str(watch)], "comfyui_url": FAKE_URL, "comfyui_enabled": True}),
        encoding="utf-8")
    comfy = FakeComfy()
    comfy.outputs = {}
    comfy.watch = watch
    transport = httpx.MockTransport(comfy.handler)
    real = ComfyUIClient

    def make(url, **kwargs):
        kwargs["transport"] = transport
        return real(url, **kwargs)

    monkeypatch.setattr(clone_jobs, "ComfyUIClient", make)
    monkeypatch.setattr(clone_jobs, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr(clone_jobs, "POLL_TIMEOUT", 2.0)
    clone_jobs.reset_for_tests()
    yield comfy
    task = clone_jobs._task
    if task and not task.done():
        task.cancel()
    clone_jobs.reset_for_tests()


def import_bundled(key: str) -> dict:
    """走一遍普通导入那条路：随包文件坏在这里也一样会响。"""
    entry = entries()[key]
    return ct.create_template(entry["label"], entry["workflow"], entry["slots"],
                              media_kind=entry["media_kind"])


async def finish() -> dict:
    await asyncio.wait_for(clone_jobs._task, 10)
    return clone_jobs.public_state()


async def test_image_lossless_run_uploads_the_picture_into_load_image(
        fake_upscale, source_picture, init_db):
    """空提示词提交得出去，而且上传的那张图落的是 3 号 LoadImage——不是随手挑的一台节点。"""
    make_png(fake_upscale.watch / "SeekX_Upscale_00001_.png", width=16, height=16)
    fake_upscale.outputs = {"4": {"images": [
        {"filename": "SeekX_Upscale_00001_.png", "subfolder": "", "type": "output"}]}}
    tpl = import_bundled(IMAGE_LOSSLESS)
    await clone_jobs.start(template_id=tpl["id"], prompt="",
                           references=[{"slot": "3.image", "image_id": source_picture}],
                           controls=None, source_image_id=source_picture)
    state = await finish()
    assert state["state"] == "done", state["error"]
    assert [o["filename"] for o in state["outputs"]] == ["SeekX_Upscale_00001_.png"]
    name = fake_upscale.uploads[0]
    assert fake_upscale.prompts[0]["prompt"]["3"]["inputs"]["image"].endswith(name)
    # 放大这件事不该往采样器里塞提示词：这份工作流本来就没有文字位
    assert "540" not in fake_upscale.prompts[0]["prompt"]


async def test_video_redraw_run_uploads_the_clip_into_load_video(
        fake_upscale, tmp_path, init_db):
    """视频重绘吃的是 comfy-core 的 LoadVideo.file；产物从 videos 里认回来。"""
    clip = tmp_path / "input" / "原片.mp4"
    clip.parent.mkdir(parents=True, exist_ok=True)
    clip.write_bytes(b"\x00" * 48)
    clip_id = int(Indexer()._process_path_sync(clip)["id"])
    (fake_upscale.watch / "video_relay_00001_.mp4").write_bytes(b"\x00" * 64)
    fake_upscale.outputs = {"106": {"videos": [
        {"filename": "video_relay_00001_.mp4", "subfolder": "", "type": "output"}]}}
    tpl = import_bundled(VIDEO_REDRAW)
    await clone_jobs.start(template_id=tpl["id"], prompt="",
                           references=[{"slot": "1.file", "image_id": clip_id}],
                           controls=None, source_image_id=clip_id)
    state = await finish()
    assert state["state"] == "done", state["error"]
    assert state["media_kind"] == "video"
    assert [o["kind"] for o in state["outputs"]] == ["video"]
    assert fake_upscale.prompts[0]["prompt"]["1"]["inputs"]["file"].endswith(
        fake_upscale.uploads[0])
