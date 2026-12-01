"""再次创作：模板解析与槽位检测。

这里不读用户机器上的真实工作流，样例是从 F:/常用/Qwen-image-2.1多图编辑.json 抄出来的
最小同构体：540 是孤立的 CR Prompt Text、582 才是真正进采样的文本编码，543 是唯一的
LoadImage，13 是比例/百万像素，553 是随机种子。真实导入的验收在真机上跑。
"""
from __future__ import annotations

import json

import pytest

from app import clone_templates as ct


def sample_nodes() -> dict:
    return {
        "13": {
            "class_type": "ResolutionSelector",
            "inputs": {"aspect_ratio": "9:16 (Portrait Widescreen)", "megapixels": 2.2},
            "_meta": {"title": "分辨率选择"},
        },
        "472": {"class_type": "EmptyLatentImage", "inputs": {"width": ["13", 0], "height": ["13", 1], "batch_size": 1}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen.safetensors", "type": "flux"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_vae.safetensors"}},
        "540": {"class_type": "CR Prompt Text", "inputs": {"prompt": "孤立节点里的同一份提示词"}, "_meta": {"title": "CR Prompt Text"}},
        "543": {"class_type": "LoadImage", "inputs": {"image": "高清_00036_.png"}, "_meta": {"title": "加载图像"}},
        "553": {"class_type": "RandomNoise", "inputs": {"noise_seed": 922131566643457}},
        "582": {
            "class_type": "TextEncodeQwenImage21",
            "inputs": {"prompt": "一份完整的中文提示词", "negative_prompt": "模糊、低画质", "clip": ["2", 0]},
            "_meta": {"title": "文本编码 Qwen Image 2.1"},
        },
        "558": {"class_type": "SamplerCustom", "inputs": {"noise": ["553", 0], "conditioning": ["582", 0], "latent_image": ["472", 0]}},
        "601": {"class_type": "VAEDecode", "inputs": {"samples": ["558", 0], "vae": ["3", 0]}},
        "600": {"class_type": "SaveImage", "inputs": {"images": ["601", 0], "filename_prefix": "Qwen"}},
    }


def info_new() -> dict:
    """ComfyUI 0.42 的形状：["COMBO", {"options": [...], "default": ...}]。"""
    return {
        "ResolutionSelector": {"input": {"required": {
            "aspect_ratio": ["COMBO", {"options": ["1:1 (Square)", "9:16 (Portrait Widescreen)", "16:9 (Landscape)"], "default": "1:1 (Square)"}],
            "megapixels": ["FLOAT", {"default": 1.5, "min": 0.1, "max": 4.0, "step": 0.1}],
        }}},
        "EmptyLatentImage": {"input": {"required": {
            "width": ["INT", {"default": 1024, "min": 16, "max": 8192, "step": 8}],
            "height": ["INT", {"default": 1024, "min": 16, "max": 8192, "step": 8}],
            "batch_size": ["INT", {"default": 1, "min": 1, "max": 64}],
        }}},
        "SaveImage": {"input": {"required": {"filename_prefix": ["COMBO", {"contentOptions": ["Qwen", "Default"]}]}}},
    }


def info_old() -> dict:
    """老形状：下拉是 [[...], {default}]，数值是 [默认值, {min,max,step}]。"""
    return {
        "ResolutionSelector": {"input": {"required": {
            "aspect_ratio": [["1:1 (Square)", "9:16 (Portrait Widescreen)"], {"default": "1:1 (Square)"}],
            "megapixels": [1.5, {"default": 1.5, "min": 0.1, "max": 4.0, "step": 0.1}],
        }}},
    }


# ---------- parse_workflow ----------


def test_api_format_accepted_as_dict_and_text():
    nodes = ct.parse_workflow(sample_nodes())
    assert nodes["582"]["class_type"] == "TextEncodeQwenImage21"
    again = ct.parse_workflow(json.dumps(sample_nodes(), ensure_ascii=False))
    assert again == nodes


def test_ui_format_is_rejected_with_export_hint():
    with pytest.raises(ValueError) as exc:
        ct.parse_workflow({"nodes": [{"id": 1}], "links": []})
    assert "API 格式" in str(exc.value)


def test_empty_and_garbage_rejected():
    for bad in ({}, "", [], "not json", {"abc": 1}, {"1": {"inputs": {}}}):
        with pytest.raises(ValueError):
            ct.parse_workflow(bad)


# ---------- 提示词槽 ----------


def test_prompt_slots_hit_isolated_node_together_with_encoder():
    slots = ct.detect_slots(sample_nodes())["slots"]
    prompts = [(s["node"], s["input"]) for s in slots if s["kind"] == "prompt"]
    # 540（孤立 CR Prompt Text）必须一起写：只写 582 会让用户在 ComfyUI 里看到两份不一样的文本
    assert prompts == [("540", "prompt"), ("582", "prompt")]


def test_negative_prompt_never_becomes_a_prompt_slot():
    detected = ct.detect_slots(sample_nodes())
    assert all("negative" not in s["input"].lower() for s in detected["slots"])
    assert all("negative" not in c["input"].lower() for c in detected["candidates"])


def test_linked_text_input_is_not_offered_as_prompt():
    nodes = sample_nodes()
    nodes["582"]["inputs"]["prompt"] = ["540", 0]  # 文本由上游节点喂
    prompts = [s for s in ct.detect_slots(nodes)["slots"] if s["kind"] == "prompt"]
    assert [s["node"] for s in prompts] == ["540"]


def test_empty_prompt_string_is_skipped():
    nodes = sample_nodes()
    nodes["540"]["inputs"]["prompt"] = "   "
    prompts = [s for s in ct.detect_slots(nodes)["slots"] if s["kind"] == "prompt"]
    assert [s["node"] for s in prompts] == ["582"]


# ---------- 参考槽 ----------


def test_image_slot_uses_node_title():
    slots = [s for s in ct.detect_slots(sample_nodes())["slots"] if s["kind"] == "image"]
    assert [(s["node"], s["label"]) for s in slots] == [("543", "加载图像")]


def test_two_load_image_nodes_give_two_slots():
    nodes = sample_nodes()
    nodes["544"] = {"class_type": "LoadImage", "inputs": {"image": "b.png"}}
    slots = [s for s in ct.detect_slots(nodes)["slots"] if s["kind"] == "image"]
    assert [(s["node"], s["label"]) for s in slots] == [("543", "加载图像"), ("544", "图片2")]


def test_load_image_driven_by_upstream_is_warned_not_slotted():
    nodes = sample_nodes()
    nodes["543"]["inputs"]["image"] = ["700", 0]
    detected = ct.detect_slots(nodes)
    assert not [s for s in detected["slots"] if s["kind"] == "image"]
    assert any("543" in w for w in detected["warnings"])


# ---------- 控件 ----------


def test_controls_detected_from_both_object_info_shapes():
    for info in (info_new(), info_old()):
        detected = ct.detect_slots(sample_nodes(), info)
        controls = [s for s in detected["slots"] if s["kind"] in ("select", "number")]
        assert [c["input"] for c in controls] == ["aspect_ratio", "megapixels"], info
        assert controls[0]["options"][:2] == ["1:1 (Square)", "9:16 (Portrait Widescreen)"]
        assert controls[0]["value"] == "9:16 (Portrait Widescreen)"  # 工作流里的现值优先于 default
        assert controls[1]["kind"] == "number" and controls[1]["value"] == 2.2


def test_at_most_two_auto_controls_and_rest_fall_to_candidates():
    info = info_new()
    info["KSampler"] = {"input": {"required": {
        "steps": ["INT", {"default": 20, "min": 1, "max": 100}],
        "cfg": ["FLOAT", {"default": 7.0, "min": 0.0, "max": 30.0, "step": 0.5}],
    }}}
    nodes = sample_nodes()
    nodes["700"] = {"class_type": "KSampler", "inputs": {"steps": 30, "cfg": 3.5}}
    detected = ct.detect_slots(nodes, info)
    assert [s["input"] for s in detected["slots"] if s["kind"] in ("select", "number")] == ["aspect_ratio", "megapixels"]
    assert {c["input"] for c in detected["candidates"]} >= {"steps", "cfg", "batch_size"}


def test_combo_without_options_is_dropped_not_rendered():
    info = {"ResolutionSelector": {"input": {"required": {"aspect_ratio": ["COMBO", {}], "megapixels": ["FLOAT", {"default": 1.5}]}}}}
    controls = [s for s in ct.detect_slots(sample_nodes(), info)["slots"] if s["kind"] in ("select", "number")]
    assert [c["input"] for c in controls] == ["megapixels"]


def test_megapixels_slot_carries_the_alignment_multiple():
    """弹窗算「这一趟会出多大一张图」要吃三个数：比例、百万像素、对齐步长。
    前两个是槽位本身，第三个是同一台节点上的 advanced 输入，必须跟着槽位走。"""
    nodes = sample_nodes()
    nodes["13"]["inputs"]["multiple"] = 32
    numbers = [s for s in ct.detect_slots(nodes, info_new())["slots"] if s["kind"] == "number"]
    assert [(s["input"], s.get("multiple")) for s in numbers] == [("megapixels", 32)]

    # 节点没有这个输入（老版本那台节点、或换了一台算尺寸的）就不带这个键，前端按 8 兜底
    plain = [s for s in ct.detect_slots(sample_nodes(), info_new())["slots"] if s["kind"] == "number"]
    assert "multiple" not in plain[0]

    # 值不是个字面量数字（被上游连走、或者写了怪东西）也不带：宁缺毋滥，猜出来的步长会把尺寸报错
    for junk in (["472", 0], "32", True, 0, None):
        dirty = sample_nodes()
        dirty["13"]["inputs"]["multiple"] = junk
        got = [s for s in ct.detect_slots(dirty, info_new())["slots"] if s["kind"] == "number"][0]
        assert "multiple" not in got, junk

    # 只有百万像素那颗沾这个键：multiple 是那台节点算尺寸专用的语义
    others = ct.detect_slots(nodes, info_new())["candidates"]
    assert all("multiple" not in c for c in others)


def test_no_object_info_still_finds_prompt_and_image_slots():
    detected = ct.detect_slots(sample_nodes(), None)
    assert {s["kind"] for s in detected["slots"]} == {"prompt", "image"}
    assert detected["candidates"] == []


@pytest.mark.parametrize("raw,want", [
    (["COMBO", {"options": ["a", "b"], "default": "b"}], "combo"),
    ([["a", "b"], {"default": "a"}], "combo"),
    (["INT", {"default": 5, "min": 1, "max": 9}], "int"),
    ([5, {"default": 5, "min": 1, "max": 9}], "int"),
    ([1.5, {"default": 1.5}], "float"),
    (["COMBO", {"contentOptions": ["x"]}], "combo"),
    (["STRING", {}], "other"),
    ([], "other"),
    ("nonsense", "other"),
])
def test_widget_spec_normalises_both_shapes(raw, want):
    assert ct.widget_spec(raw)["kind"] == want


def test_widget_spec_is_imported_from_client():
    # 两种 object_info 形状的兼容只有 ComfyUI 客户端一处实现，模板层必须复用它
    from app import comfyui_client
    assert ct.widget_spec is comfyui_client.widget_spec


# ---------- normalize_slots ----------


def test_normalize_slots_rejects_bogus_bindings():
    nodes = sample_nodes()
    for bad in (
        [{"kind": "prompt", "node": "999", "input": "prompt"}],       # 节点不存在
        [{"kind": "prompt", "node": "582", "input": "nope"}],          # 输入不存在
        [{"kind": "number", "node": "472", "input": "width"}],         # width 由 13 连过来 → 不是字面量
        [{"kind": "mystery", "node": "582", "input": "prompt"}],       # 未知类型
        [{"kind": "prompt", "node": "540", "input": "prompt"},
         {"kind": "select", "node": "13", "input": "aspect_ratio"}],   # select 没带选项
    ):
        with pytest.raises(ValueError):
            ct.normalize_slots(bad, nodes)


def test_normalize_slots_needs_something_to_write_into():
    """槽位表里既没有文字位也没有参考素材位 → 这份工作流交不进任何东西，拒。

    只有一格参考位的那一条是合法的：一键放大那类「加载器 → 超分/重绘 → 保存」的工作流
    本来就没有文字位，硬要它绑一个提示词槽才是把人往错的地方指。
    """
    with pytest.raises(ValueError) as exc:
        ct.normalize_slots([{"kind": "select", "node": "13", "input": "aspect_ratio",
                             "options": ["1:1", "16:9"]}], sample_nodes())
    assert "提示词" in str(exc.value) and "参考素材位" in str(exc.value)
    assert [s["kind"] for s in
            ct.normalize_slots([{"kind": "image", "node": "543", "input": "image"}],
                               sample_nodes())] == ["image"]


def test_normalize_slots_keeps_labels_and_dedupes():
    slots = ct.normalize_slots([
        {"kind": "prompt", "node": "582", "input": "prompt", "label": "完整提示词"},
        {"kind": "prompt", "node": "582", "input": "prompt", "label": "重复的"},
        {"kind": "number", "node": "13", "input": "megapixels", "value": 2.2, "min": 0.1, "max": 4},
    ], sample_nodes())
    assert [(s["kind"], s["label"]) for s in slots] == [("prompt", "完整提示词"), ("number", "megapixels")]
    assert slots[1]["value"] == 2.2 and slots[1]["max"] == 4


def test_normalize_slots_keeps_the_alignment_multiple():
    """存库这一趟也得把它带过去：丢了前端退回 8，32 对齐的工作流会报成 8 对齐的尺寸。"""
    kept = ct.normalize_slots([
        {"kind": "prompt", "node": "582", "input": "prompt"},
        {"kind": "number", "node": "13", "input": "megapixels", "value": 2.2, "multiple": 32},
    ], sample_nodes())
    assert kept[1]["multiple"] == 32

    def only_multiple(extra: dict) -> dict:
        item = {"kind": "number", "node": "13", "input": "megapixels", "value": 2.2}
        item.update(extra)
        return ct.normalize_slots([{"kind": "prompt", "node": "582", "input": "prompt"}, item],
                                  sample_nodes())[1]

    # 根本不是个数、或者压根不是那台节点给得出口的区间：丢掉让前端退回 8，别把怪值存进库
    for bad in ({"multiple": "32"}, {"multiple": True}, {"multiple": 0},
                {"multiple": -8}, {"multiple": 99999}):
        assert "multiple" not in only_multiple(bad), bad


def test_normalize_slots_takes_the_multiple_from_the_workflow():
    """节点里那个数才是真会跑的数：作者那份（内置槽位文件、换 JSON 时一起传上来的旧槽位）只是备胎。

    内置那几份槽位是「对齐步长」这个键还没加的时候检测出来的，正文里明写着 32 而槽位空着。
    守作者那份就永远报 8 对齐的尺寸，所以这里必须先问节点。
    """
    nodes = sample_nodes()
    nodes["13"]["inputs"]["multiple"] = 32

    def mega(item: dict) -> dict:
        base = {"kind": "number", "node": "13", "input": "megapixels", "value": 1.1}
        base.update(item)
        return ct.normalize_slots([{"kind": "prompt", "node": "582", "input": "prompt"}, base],
                                  nodes)[1]

    assert mega({})["multiple"] == 32            # 槽位空着：照正文补
    assert mega({"multiple": 8})["multiple"] == 32  # 槽位是旧值：仍以正文为准
    # 节点压根没这个输入才轮到备胎（上面那条 keeps 用例走的就是这条路）
    nodes["13"]["inputs"].pop("multiple")
    assert mega({"multiple": 32})["multiple"] == 32
    assert "multiple" not in mega({})


# ---------- build_workflow ----------


def slots_for_build() -> list[dict]:
    return ct.detect_slots(sample_nodes(), info_new())["slots"]


def test_build_workflow_writes_prompt_into_every_prompt_slot():
    workflow, titles = ct.build_workflow(sample_nodes(), slots_for_build(), prompt="新的提示词")
    assert workflow["582"]["inputs"]["prompt"] == "新的提示词"
    assert workflow["540"]["inputs"]["prompt"] == "新的提示词"
    assert workflow["582"]["inputs"]["negative_prompt"] == "模糊、低画质"
    assert titles["582"] == "文本编码 Qwen Image 2.1"


def test_build_workflow_keeps_original_when_prompt_is_none():
    workflow, _ = ct.build_workflow(sample_nodes(), slots_for_build(), prompt=None)
    assert workflow["582"]["inputs"]["prompt"] == "一份完整的中文提示词"


def test_build_workflow_injects_reference_and_controls():
    workflow, _ = ct.build_workflow(
        sample_nodes(), slots_for_build(),
        references={"543.image": "seekx_ref_1_ab12cd34.png"},
        controls={"13.aspect_ratio": "1:1 (Square)", "13.megapixels": 1.0},
    )
    assert workflow["543"]["inputs"]["image"] == "seekx_ref_1_ab12cd34.png"
    assert workflow["13"]["inputs"]["aspect_ratio"] == "1:1 (Square)"
    assert workflow["13"]["inputs"]["megapixels"] == 1.0


def test_build_workflow_rejects_unknown_slots_and_bad_values():
    nodes = sample_nodes()
    for kwargs in (
        {"references": {"999.image": "x.png"}},
        {"controls": {"543.image": "nope"}},
        {"controls": {"13.aspect_ratio": "7:11 (Nonsense)"}},
        {"controls": {"13.megapixels": "lots"}},
        {"controls": {"13.megapixels": 99}},
    ):
        with pytest.raises(ValueError):
            ct.build_workflow(nodes, slots_for_build(), **kwargs)


def test_build_workflow_does_not_mutate_the_stored_workflow():
    nodes = sample_nodes()
    ct.build_workflow(nodes, slots_for_build(), prompt="改了也不影响原表", references={"543.image": "x.png"})
    assert nodes["582"]["inputs"]["prompt"] == "一份完整的中文提示词"
    assert nodes["543"]["inputs"]["image"] == "高清_00036_.png"


def test_seeds_randomised_on_every_build():
    nodes = sample_nodes()
    first, _ = ct.build_workflow(nodes, slots_for_build())
    second, _ = ct.build_workflow(nodes, slots_for_build())
    assert first["553"]["inputs"]["noise_seed"] != second["553"]["inputs"]["noise_seed"]
    assert isinstance(first["553"]["inputs"]["noise_seed"], int)
    assert nodes["553"]["inputs"]["noise_seed"] == 922131566643457


# ---------- 模板表 ----------


def test_first_template_becomes_active_and_name_is_unique(init_db):
    first = ct.create_template("多图编辑", sample_nodes())
    assert first["is_active"] == 1
    assert first["default_prompt"] == "一份完整的中文提示词"
    second = ct.create_template("另一套", sample_nodes())
    assert second["is_active"] == 0
    with pytest.raises(ct.DuplicateNameError):
        ct.create_template("多图编辑", sample_nodes())


def test_is_active_is_exclusive_across_the_table(init_db):
    a = ct.create_template("A", sample_nodes())
    b = ct.create_template("B", sample_nodes())
    ct.set_active(b["id"])
    states = {t["id"]: t["is_active"] for t in ct.list_templates()}
    assert states == {a["id"]: 0, b["id"]: 1}


def test_deleting_active_template_falls_back_to_the_oldest(init_db):
    a = ct.create_template("A", sample_nodes())
    b = ct.create_template("B", sample_nodes())
    ct.set_active(b["id"])
    ct.delete_template(b["id"])
    assert [t for t in ct.list_templates() if t["is_active"]][0]["id"] == a["id"]


def test_naming_rules(init_db):
    with pytest.raises(ValueError):
        ct.create_template("   ", sample_nodes())
    with pytest.raises(ValueError):
        ct.create_template("名字" * 30, sample_nodes())
    with pytest.raises(ValueError):
        ct.create_template("UI 格式", {"nodes": []})


def test_replacing_workflow_redetects_slots_instead_of_reusing_stale_bindings(init_db):
    row = ct.create_template("多图编辑", sample_nodes())
    stale = [{"kind": "prompt", "node": "582", "input": "text", "label": "完整提示词"}]
    # 先塞一条只在旧工作流里成立的槽位，替换后必须按新工作流重新检测
    ct.update_template(row["id"], {"slots": [{"kind": "prompt", "node": "582", "input": "prompt", "label": "完整提示词"}]})
    nodes = sample_nodes()
    nodes.pop("540")
    updated = ct.update_template(row["id"], {"workflow": nodes})
    assert [s["node"] for s in updated["slots"] if s["kind"] == "prompt"] == ["582"]
    with pytest.raises(ValueError):
        ct.update_template(row["id"], {"workflow": {"nodes": []}})


def test_rename_and_missing_row(init_db):
    row = ct.create_template("A", sample_nodes())
    other = ct.create_template("B", sample_nodes())
    assert ct.update_template(row["id"], {"name": "改过了"})["name"] == "改过了"
    with pytest.raises(ct.DuplicateNameError):
        ct.update_template(row["id"], {"name": "B"})
    assert ct.update_template(row["id"], {"is_active": True})["is_active"] == 1
    with pytest.raises(KeyError):
        ct.get_row(other["id"] + 999)


def test_public_rows_hide_workflow_body_but_keep_counts(init_db):
    row = ct.create_template("多图编辑", sample_nodes())
    listed = ct.list_templates()[0]
    assert "workflow" not in listed
    assert listed["node_count"] == len(sample_nodes())
    assert listed["reference_count"] == 1
    assert listed["prompt_count"] == 2
    # 导入时没给 object_info（ComfyUI 可能没开）→ 认不出控件，但提示词与参考位照样能用
    assert listed["control_count"] == 0
    assert json.loads(ct.workflow_json(row["id"]))["543"]["class_type"] == "LoadImage"


def test_default_prompt_prefers_the_effective_text_node():
    # 540 是孤立的文本块、582 才连进采样器：给用户看的那一条必须是生效的那一条
    nodes = sample_nodes()
    slots = ct.detect_slots(nodes)["slots"]
    assert ct.default_prompt_for(nodes, slots) == "一份完整的中文提示词"
    nodes["558"]["inputs"].pop("conditioning")
    assert ct.default_prompt_for(nodes, slots) == "孤立节点里的同一份提示词"


def test_default_prompt_is_empty_when_no_text_slot(init_db):
    assert ct.default_prompt_for(sample_nodes(), []) == ""


def test_node_overview_lists_every_literal_input(init_db):
    overview = {n["node"]: n for n in ct.node_overview(sample_nodes())}
    assert overview["582"]["title"] == "文本编码 Qwen Image 2.1"
    kinds = {i["input"]: i["kind"] for i in overview["582"]["inputs"]}
    assert kinds["prompt"] == "text" and kinds["clip"] == "link"
    literal = {i["input"]: i["literal"] for i in overview["472"]["inputs"]}
    assert literal["width"] is False and literal["batch_size"] is True


# ---------- 多图参考：工作流原生支持 autogrow 图组 ----------


def nodes_multi() -> dict:
    """把 543 连进 582 的 images.image_1——真实那份工作流就是这么只连了一张。"""
    nodes = sample_nodes()
    nodes["582"]["inputs"]["images.image_1"] = ["543", 0]
    return nodes


def info_autogrow() -> dict:
    info = info_new()
    # 与 ComfyUI 0.43 真机回包同构：格名在 names 里，每格的类型在 template.input.required
    info["TextEncodeQwenImage21"] = {"input": {"required": {
        "prompt": ["STRING", {"multiline": True}],
        "negative_prompt": ["STRING", {"multiline": True}],
        "clip": ["CLIP", {}],
        "images": ["COMFY_AUTOGROW_V3", {"template": {
            "input": {"required": {"image": ["IMAGE", {}]}},
            "names": [f"image_{i}" for i in range(1, 17)],
            "min": 0,
        }}],
    }}}
    return info


def test_autogrow_group_gives_free_reference_cells():
    nodes = nodes_multi()
    detected = ct.detect_slots(nodes, info_autogrow())
    slot = next(s for s in detected["slots"] if s["kind"] == "image")
    assert slot["grow"] == {"node": "582", "group": "images", "type": "IMAGE",
                            "names": [f"image_{i}" for i in range(2, 17)]}
    # 生成方式 = 参考图数量，所以没有「必填参考位」这回事了；扩位和真槽位一样可提交
    required, allowed = ct.reference_slot_keys(detected["slots"])
    assert required == []
    assert ct.grow_key(slot, "image_2") in allowed
    assert "582.prompt" not in allowed
    # 画面顺序：真槽位在前、扩位在后，弹窗编号和后端接线靠同一个顺序
    assert ct.reference_cell_keys(detected["slots"])[:2] == ["543.image", ct.grow_key(slot, "image_2")]


def test_stored_reference_order_is_corrected_when_reading(init_db):
    """库里那条老模板的参考位是按节点号存的（400 在 401 前），接线却是 401 先进第 1 格。

    读出来就得照接线排好，两处都得排：弹窗的编号、@ 引用走 public()，
    「同一族要从第 1 格连着放」的校验走 get_template()。漏一处，用户照弹窗填完、
    后端说他跳格；或者反过来，弹窗里的「图片1」根本不是模型看到的 <Picture 1>。
    """
    nodes = nodes_multi()
    nodes.pop("543")
    nodes["582"]["inputs"].pop("images.image_1")
    nodes["400"] = {"class_type": "LoadImage", "inputs": {"image": "second.png"}}
    nodes["401"] = {"class_type": "LoadImage", "inputs": {"image": "first.png"}}
    nodes["582"]["inputs"]["images.image_1"] = ["401", 0]
    nodes["582"]["inputs"]["images.image_2"] = ["400", 0]
    authored = [{"kind": "image", "node": "400", "input": "image", "label": "加载图像"},
                {"kind": "image", "node": "401", "input": "image", "label": "加载图像"},
                {"kind": "prompt", "node": "582", "input": "prompt", "label": ct.PRIMARY_PROMPT_LABEL}]
    tpl = ct.create_template("老模板", nodes, authored)

    stored = json.loads(ct._conn().execute(
        "SELECT slots FROM clone_templates WHERE id=?", (tpl["id"],)).fetchone()[0])
    assert [s["node"] for s in stored if s["kind"] == "image"] == ["400", "401"]   # 库里存的是错的
    assert [c["key"] for c in ct.public(ct.get_row(tpl["id"]))["reference_cells"]] == [
        "401.image", "400.image"]
    assert [s["node"] for s in ct.get_template(tpl["id"])["slots"] if s["kind"] == "image"] == [
        "401", "400"]


def test_partially_wired_reference_family_keeps_its_order():
    """一族里有一台根本没接进素材组（局部编辑那张底图是走 VAEEncode 进模型的），
    接线就说不清这一族谁排前面。这时照导入时的顺序留着，别硬排——
    局部编辑的「图片1 = 底图」就是这么留对的，排错了等于把用户的模板改坏。"""
    nodes = nodes_multi()
    nodes["400"] = {"class_type": "LoadImage", "inputs": {"image": "base.png"},
                    "_meta": {"title": "底图"}}
    nodes["590"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["400", 0]}}
    slots = ct.detect_slots(nodes, info_autogrow())["slots"]
    assert [s["node"] for s in slots if s["kind"] == "image"] == ["400", "543"]


def test_flat_cell_names_are_not_read_as_wiring():
    """第三方节点常把参考位平铺成 image_01…05：没有组名就核对不了这是哪一族的组，
    硬认会把音轨、把别的组数成参考格。这种工作流照导入顺序留着。"""
    nodes = nodes_multi()
    nodes["400"] = {"class_type": "LoadImage", "inputs": {"image": "style.png"}}
    nodes["582"]["inputs"]["image_02"] = ["400", 0]      # 平铺写法：582 的组是 images.image_1
    slots = ct.detect_slots(nodes, info_autogrow())["slots"]
    assert [s["node"] for s in slots if s["kind"] == "image"] == ["400", "543"]


def test_reference_slots_are_reordered_to_match_the_wiring():
    """接线说得一清二楚时才重排：两张图倒着接，编号就得跟着倒过来。"""
    nodes = nodes_multi()
    nodes.pop("543")
    nodes["582"]["inputs"].pop("images.image_1")
    nodes["400"] = {"class_type": "LoadImage", "inputs": {"image": "second.png"}}
    nodes["401"] = {"class_type": "LoadImage", "inputs": {"image": "first.png"}}
    nodes["582"]["inputs"]["images.image_1"] = ["401", 0]
    nodes["582"]["inputs"]["images.image_2"] = ["400", 0]
    slots = ct.detect_slots(nodes, info_autogrow())["slots"]
    assert [s["node"] for s in slots if s["kind"] == "image"] == ["401", "400"]
    assert ct.reference_cell_keys(slots)[:2] == ["401.image", "400.image"]


def test_autogrow_without_object_info_gives_no_cells():
    """没开 ComfyUI 时不能瞎猜能扩几张——猜错就是提交一份跑不通的工作流。"""
    detected = ct.detect_slots(nodes_multi(), None)
    assert "grow" not in next(s for s in detected["slots"] if s["kind"] == "image")


def test_load_image_not_wired_into_a_growable_group_gets_no_cells():
    detected = ct.detect_slots(sample_nodes(), info_autogrow())
    assert "grow" not in next(s for s in detected["slots"] if s["kind"] == "image")


def test_normalize_slots_keeps_grow_only_when_the_target_node_exists():
    nodes = nodes_multi()
    kept = ct.normalize_slots([{
        "kind": "image", "node": "543", "input": "image", "label": "加载图像",
        "grow": {"node": "582", "group": "images", "names": ["image_2", "image_3"]},
    }, {"kind": "prompt", "node": "582", "input": "prompt", "label": "提示词"}], nodes)
    assert next(s for s in kept if s["kind"] == "image")["grow"]["names"] == ["image_2", "image_3"]

    dropped = ct.normalize_slots([{
        "kind": "image", "node": "543", "input": "image", "label": "加载图像",
        "grow": {"node": "9999", "group": "images", "names": ["image_2"]},
    }, {"kind": "prompt", "node": "582", "input": "prompt", "label": "提示词"}], nodes)
    assert "grow" not in next(s for s in dropped if s["kind"] == "image")


def test_grown_reference_clones_load_image_and_wires_the_empty_cell():
    nodes = nodes_multi()
    slots = ct.detect_slots(nodes, info_autogrow())["slots"]
    image_slot = next(s for s in slots if s["kind"] == "image")
    workflow, _ = ct.build_workflow(
        nodes, slots,
        references={"543.image": "a.png", ct.grow_key(image_slot, "image_2"): "b.png"},
        randomize_seed=False,
    )
    clones = [nid for nid, node in workflow.items() if node.get("class_type") == "LoadImage"]
    assert len(clones) == 2
    clone_id = next(nid for nid in clones if nid != "543")
    assert workflow["543"]["inputs"]["image"] == "a.png"
    assert workflow[clone_id]["inputs"]["image"] == "b.png"
    assert "image_2" in workflow[clone_id]["_meta"]["title"]
    assert workflow["582"]["inputs"]["images.image_1"] == ["543", 0]     # 原有连线不动
    assert workflow["582"]["inputs"]["images.image_2"] == [clone_id, 0]  # 连线类型跟着原写法


def test_grown_reference_link_type_follows_int_style_workflow():
    nodes = nodes_multi()
    nodes["582"]["inputs"]["images.image_1"] = [543, 0]
    slots = ct.detect_slots(nodes, info_autogrow())["slots"]
    image_slot = next(s for s in slots if s["kind"] == "image")
    workflow, _ = ct.build_workflow(nodes, slots, references={ct.grow_key(image_slot, "image_3"): "c.png"},
                                    randomize_seed=False)
    clone_id = next(nid for nid, node in workflow.items()
                    if node.get("class_type") == "LoadImage" and nid != "543")
    assert workflow["582"]["inputs"]["images.image_3"] == [int(clone_id), 0]


def test_growing_the_same_cell_twice_is_refused():
    """同名格子重复提交会克隆两台接同一格，ComfyUI 里表现为后一张悄悄顶掉前一张。"""
    nodes = nodes_multi()
    slots = ct.detect_slots(nodes, info_autogrow())["slots"]
    image_slot = next(s for s in slots if s["kind"] == "image")
    with pytest.raises(ValueError, match="空着的参考位"):
        ct.build_workflow(nodes, slots, references={ct.grow_key(image_slot, "image_99"): "x.png"},
                          randomize_seed=False)


def test_split_reference_key_separates_real_slot_from_grown_cell():
    assert ct.split_reference_key("543.image") == ("543.image", None)
    assert ct.split_reference_key("543.image::image_2") == ("543.image", "image_2")


# ---------- 遮罩位：谁接走 MASK，谁能画遮罩 ----------

def mask_nodes() -> dict:
    """局部重绘那一族的最小同构体。

    9 是加载图像 孤海（IMAGE / MASK / 文件名），它的 MASK 被 12 接走；
    10 是一台普通的 LoadImage，MASK 没人接。13 与 14 是两条分支各自的裁剪恢复，
    各自带一份遮罩扩展／羽化——弹窗里只该有一颗旋钮，两份一起改。
    """
    return {
        "9": {"class_type": "LoadImageGoohai",
              "inputs": {"image": "旧图.png", "保留透明通道": False},
              "_meta": {"title": "加载图像 孤海"}},
        "10": {"class_type": "LoadImage", "inputs": {"image": "另一张.png"},
               "_meta": {"title": "加载图像"}},
        "20": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": ""},
               "_meta": {"title": "留空是移除"}},
        "12": {"class_type": "GH_MaskCropV2",
               "inputs": {"图像": ["9", 0], "遮罩": ["9", 1], "遮罩填充": True}},
        "13": {"class_type": "GH_CropRestore",
               "inputs": {"接缝": ["12", 0], "遮罩扩展百分比": 4, "遮罩羽化百分比": 5}},
        "14": {"class_type": "GH_CropRestore",
               "inputs": {"接缝": ["12", 0], "遮罩扩展百分比": 4, "遮罩羽化百分比": 5}},
        "30": {"class_type": "SaveImage", "inputs": {"images": ["13", 0],
                                                     "filename_prefix": "SeekX"}},
    }


def mask_slots() -> list[dict]:
    return [
        {"kind": "prompt", "node": "20", "input": "value",
         "label": ct.PRIMARY_PROMPT_LABEL, "allow_empty": True,
         "empty_hint": "留空＝移除"},
        {"kind": "image", "node": "9", "input": "image", "label": "图片1", "mask": "alpha"},
        {"kind": "image", "node": "10", "input": "image", "label": "图片2"},
        {"kind": "number", "node": "13", "input": "遮罩扩展百分比", "label": "遮罩扩张 %",
         "value": 4, "min": 0, "max": 30, "step": 1,
         "sync_to": [["14", "遮罩扩展百分比"]]},
    ]


def test_only_the_loader_whose_mask_is_wired_gets_a_brush():
    """检测只看一件事：这台加载器交回的 MASK（第 1 个输出）有没有被下游接走。

    接了就画得动，没接画了也白画——所以不给笔刷，而不是给了笔刷再解释为什么没变化。
    """
    slots = ct.detect_slots(mask_nodes())["slots"]
    by_node = {s["node"]: s for s in slots if s["kind"] == "image"}
    assert by_node["9"].get("mask") == "alpha"
    assert "mask" not in by_node["10"]


def test_redetect_keeps_the_mask_flag():
    """「重新检测槽位」会整体替换槽位：检测认得遮罩，内置那条才不会一键退化成不能画。"""
    nodes = mask_nodes()
    slots = ct.normalize_slots(ct.detect_slots(nodes)["slots"], nodes)
    assert next(s for s in slots if s["node"] == "9").get("mask") == "alpha"


def test_normalize_keeps_the_mask_and_empty_prompt_contract():
    slots = ct.normalize_slots(mask_slots(), mask_nodes())
    by_key = {ct.slot_key(s): s for s in slots}
    assert by_key["9.image"]["mask"] == "alpha"
    assert "mask" not in by_key["10.image"]
    assert by_key["20.value"]["allow_empty"] is True
    assert by_key["20.value"]["empty_hint"] == "留空＝移除"
    assert by_key["13.遮罩扩展百分比"]["sync_to"] == [["14", "遮罩扩展百分比"]]


def test_normalize_only_accepts_the_alpha_mask_and_a_real_empty_flag():
    """认错了比不认更糟：遮罩投递方式只认 alpha，空提示词只认真 True。"""
    raw = [
        {"kind": "prompt", "node": "20", "input": "value", "label": "提示词",
         "allow_empty": "yes", "empty_hint": "  "},
        {"kind": "image", "node": "9", "input": "image", "label": "图片1", "mask": "rgb"},
        {"kind": "image", "node": "10", "input": "image", "label": "图片2", "mask": True},
    ]
    slots = ct.normalize_slots(raw, mask_nodes())
    by_key = {ct.slot_key(s): s for s in slots}
    assert "mask" not in by_key["9.image"] and "mask" not in by_key["10.image"]
    assert "allow_empty" not in by_key["20.value"]
    assert "empty_hint" not in by_key["20.value"]


def test_normalize_truncates_a_runaway_empty_hint():
    raw = [{"kind": "prompt", "node": "20", "input": "value", "label": "提示词",
            "allow_empty": True, "empty_hint": "长" * 500},
           {"kind": "image", "node": "9", "input": "image", "label": "图片1"}]
    slot = ct.normalize_slots(raw, mask_nodes())[0]
    assert len(slot["empty_hint"]) == 200


def test_normalize_drops_sync_targets_that_do_not_exist():
    """目标节点被用户删了 / 键名写错 / 指向自己：静默丢掉那颗同步，别把整条模板判死。"""
    raw = [{"kind": "prompt", "node": "20", "input": "value", "label": "提示词"},
           {"kind": "number", "node": "13", "input": "遮罩扩展百分比", "label": "扩张",
            "value": 4,
            "sync_to": [["99", "遮罩扩展百分比"], ["14", "不存在的键"],
                        ["13", "遮罩羽化百分比"], "不是一对"]}]
    slot = ct.normalize_slots(raw, mask_nodes())[1]
    assert "sync_to" not in slot


def test_one_knob_writes_every_copy_of_the_parameter():
    """弹窗里拧一次，两条分支的那份都要跟着变，否则走移除分支时数就凭空退回默认。"""
    nodes = mask_nodes()
    workflow, _ = ct.build_workflow(
        nodes, mask_slots(), prompt="把背景换成雪地",
        references={"9.image": "seekx_ref_1_abcd1234.png", "10.image": "x.png"},
        controls={"13.遮罩扩展百分比": 18}, randomize_seed=False)
    assert workflow["13"]["inputs"]["遮罩扩展百分比"] == 18
    assert workflow["14"]["inputs"]["遮罩扩展百分比"] == 18
    # 没让改的那颗不动：sync_to 只管同一颗旋钮管到的那份
    assert workflow["13"]["inputs"]["遮罩羽化百分比"] == 5


def test_an_empty_prompt_reaches_the_node_as_empty():
    """留空＝移除是这份工作流的一个模式，注进去就得是空串，不是被谁悄悄填上别的。"""
    nodes = mask_nodes()
    workflow, _ = ct.build_workflow(
        nodes, mask_slots(), prompt="",
        references={"9.image": "a.png", "10.image": "b.png"}, randomize_seed=False)
    assert workflow["20"]["inputs"]["value"] == ""


# ---------- Lora 管理器：戏种开关与武打速度 ----------
# 一台 Lora 管理器挂两颗控件：整组开关（文戏／武戏）和其中一颗 lora 的强度。
# 它们的值都不是某个 node.input 的字面量，而是 loras 清单里的条目，
# 所以「撞键」「写错字段」「认错 lora」这三类错都只在我们这一侧会发生。
# 节点图与槽位两份样本在 conftest（提交给 ComfyUI 的那条链路也共用它）。

from .conftest import LORA_COMBAT, LORA_SPEED, lora_keys, lora_nodes, lora_slots


def loras_of(nodes: dict) -> list[dict]:
    return ct.lora_slot_entries(nodes, {"node": "407", "input": "loras"})


def test_the_lora_name_in_a_key_is_trimmed_the_same_way_on_both_sides():
    """键里那段 lora 名两端算法必须一致：前端算出键、后端按同一口径比，差一点就是「不是这份工作流声明的控件」。"""
    assert ct.lora_short_name("MinimaxH3/H3_speed_slider_1.1") == "H3_speed_slider_1.1"
    assert ct.lora_short_name(r"MinimaxH3\子目录\H3_speed_slider_1.1") == "H3_speed_slider_1.1"
    assert ct.lora_short_name("") == ""


def test_the_two_lora_controls_do_not_share_a_key():
    """同一个 node.input 上的两颗粒键必须分开：撞了就是一根悄悄盖掉另一根。"""
    nodes = lora_nodes()
    slots = ct.normalize_slots(lora_slots(), nodes)
    keys = [ct.slot_key(s) for s in slots]
    assert len(keys) == len(set(keys)), keys
    group, speed = lora_keys()
    assert group == "407.loras#@"
    # 单颗那根带 lora 名的最后一段：日志里一眼看得出是哪一颗
    assert speed == "407.loras#H3_speed_slider_1.1"
    # 普通槽位一个字节都不许变：:: 与 . 的口径已经有好几处在依赖它
    assert ct.slot_key({"node": "261", "input": "steps"}) == "261.steps"


def test_combat_switches_the_loras_on_and_adds_the_extra_steps():
    nodes, slots = lora_nodes(), ct.normalize_slots(lora_slots(), lora_nodes())
    group, speed = lora_keys()
    wf, _ = ct.build_workflow(nodes, slots, prompt="打一套", randomize_seed=False,
                              controls={group: "武戏", speed: 3})
    assert all(e["active"] is True for e in loras_of(wf))
    assert wf["261"]["inputs"]["steps"] == 12, "武戏动作快，多两步才收得干净"
    assert wf["404"]["inputs"]["value"] == "打一套"


def test_quiet_drama_turns_every_lora_off_and_gives_the_node_back():
    """文戏要的是这台节点变直通：点名的几颗一颗都不进模型，步数也退回 10。"""
    nodes, slots = lora_nodes(), ct.normalize_slots(lora_slots(), lora_nodes())
    group, speed = lora_keys()
    wf, _ = ct.build_workflow(nodes, slots, prompt="静一点", randomize_seed=False,
                              controls={group: "文戏", speed: 5})
    assert [e["active"] for e in loras_of(wf)] == [False, False]
    assert wf["261"]["inputs"]["steps"] == 10
    # 关着的 lora 不写强度：运行时根本跳过它，留着原作者那份数更好核对
    assert [e["strength"] for e in loras_of(wf)] == ["0.65", "3.00"]


def test_the_speed_writes_both_strength_fields():
    """clipStrength 缺省才回落到 strength，而清单里两份都写着数：只改一份就是半新半旧。"""
    nodes, slots = lora_nodes(), ct.normalize_slots(lora_slots(), lora_nodes())
    group, speed = lora_keys()
    wf, _ = ct.build_workflow(nodes, slots, prompt="打", randomize_seed=False,
                              controls={group: "武戏", speed: 6})
    target = [e for e in loras_of(wf) if e["name"] == LORA_SPEED][0]
    other = [e for e in loras_of(wf) if e["name"] == LORA_COMBAT][0]
    assert (target["strength"], target["clipStrength"]) == ("6.00", "6.00")
    assert (other["strength"], other["clipStrength"]) == ("0.65", "0.65"), "别碰没点名的那颗"


def test_the_two_controls_work_in_any_submission_order():
    """强度只能写给活着的那几颗，所以顺序必须由代码定死，不能吃 JSON 的键序。"""
    nodes, slots = lora_nodes(), ct.normalize_slots(lora_slots(), lora_nodes())
    group, speed = lora_keys()
    a, _ = ct.build_workflow(nodes, slots, prompt="打", randomize_seed=False,
                             controls={group: "武戏", speed: 5})
    b, _ = ct.build_workflow(nodes, slots, prompt="打", randomize_seed=False,
                             controls={speed: 5, group: "武戏"})
    assert a["407"]["inputs"]["loras"] == b["407"]["inputs"]["loras"]
    assert a["261"]["inputs"]["steps"] == b["261"]["inputs"]["steps"] == 12


def test_the_switch_never_writes_its_text_into_the_lora_list():
    """「武戏」这两个字是给我们看的，写进 loras 输入里 ComfyUI 当场读不出来。"""
    nodes, slots = lora_nodes(), ct.normalize_slots(lora_slots(), lora_nodes())
    group, speed = lora_keys()
    wf, _ = ct.build_workflow(nodes, slots, prompt="打", randomize_seed=False,
                              controls={group: "武戏", speed: 4})
    assert isinstance(wf["407"]["inputs"]["loras"], dict)
    assert wf["407"]["inputs"]["text"] == lora_nodes()["407"]["inputs"]["text"]


def test_the_speed_respects_its_own_range():
    nodes, slots = lora_nodes(), ct.normalize_slots(lora_slots(), lora_nodes())
    group, speed = lora_keys()
    with pytest.raises(ValueError, match="武打速度"):
        ct.build_workflow(nodes, slots, prompt="打", controls={group: "武戏", speed: 9})


def test_a_slot_naming_a_lora_that_is_not_in_the_workflow_is_refused():
    """绑了一颗图里没有的 lora：导入这一刻就要吵，别留到生成时甩一句英文报错。"""
    slots = ct.normalize_slots(lora_slots(), lora_nodes())
    for slot in slots:
        if slot.get("lora"):
            slot["lora"] = "MinimaxH3/不存在的lora"
    with pytest.raises(ValueError, match="不存在的lora"):
        ct.normalize_slots(slots, lora_nodes())
    group = [{"kind": "prompt", "node": "404", "input": "value", "label": "完整提示词"},
             {"kind": "select", "node": "407", "input": "loras", "label": "戏种",
              "options": ["文戏", "武戏"], "value": "文戏",
              "lora_group": ["MinimaxH3/H3_Fight_Flow_V1"], "lora_on": "武戏"}]
    with pytest.raises(ValueError, match="H3_Fight_Flow_V1"):
        ct.normalize_slots(group, lora_nodes())


def test_the_combat_switch_must_say_which_option_means_on():
    bad = [{"kind": "prompt", "node": "404", "input": "value", "label": "完整提示词"},
           {"kind": "select", "node": "407", "input": "loras", "label": "戏种",
            "options": ["文戏", "武戏"], "value": "文戏",
            "lora_group": [LORA_COMBAT], "lora_on": "打戏"}]
    with pytest.raises(ValueError, match="哪一档"):
        ct.normalize_slots(bad, lora_nodes())


def test_an_option_write_must_point_at_a_real_input():
    bad = [{"kind": "prompt", "node": "404", "input": "value", "label": "完整提示词"},
           {"kind": "select", "node": "407", "input": "loras", "label": "戏种",
            "options": ["文戏", "武戏"], "value": "文戏", "lora_group": [LORA_COMBAT],
            "lora_on": "武戏",
            "option_writes": {"武戏": [{"node": "999", "input": "steps", "value": 12}]}}]
    with pytest.raises(ValueError, match="999"):
        ct.normalize_slots(bad, lora_nodes())


def test_the_speed_only_shows_up_under_the_option_it_names():
    """show_when 指另一颗控件的完整键：一台节点上两颗控件只有整颗键分得开。"""
    slots = ct.normalize_slots(lora_slots(), lora_nodes())
    speed = next(s for s in slots if s.get("lora"))
    assert speed["show_when"] == {"input": "407.loras#@", "equals": "武戏"}
    assert speed["slider"] is True and (speed["min"], speed["max"]) == (1, 6)


def test_a_show_when_pointing_at_nothing_is_dropped_not_obeyed():
    """认不出的条件宁可当作没有：凭空藏掉一颗控件比多显示一颗更糟。"""
    slots = [dict(s) for s in ct.normalize_slots(lora_slots(), lora_nodes())]
    speed = next(s for s in slots if s.get("lora"))
    speed["show_when"] = {"input": "407.loras#不存在的", "equals": "武戏"}
    again = ct.normalize_slots(slots, lora_nodes())
    assert "show_when" not in next(s for s in again if s.get("lora"))


def test_the_lora_managers_own_prompt_text_is_not_a_prompt_box():
    """节点自带那段 <lora:...> 文字运行时会被丢掉，认成提示词框就是凭空多一个假框。"""
    detected = ct.detect_slots(lora_nodes())["slots"]
    prompts = [s for s in detected if s.get("kind") == "prompt"]
    assert [(s["node"], s["input"]) for s in prompts] == [("404", "value")]


def test_redetect_keeps_the_lora_controls_it_cannot_see():
    """重新检测永远认不出 lora 控件；照检测结果的键来一遍就会把它们整个抹掉。"""
    authored = ct.normalize_slots(lora_slots(), lora_nodes())
    detected = ct.detect_slots(lora_nodes())["slots"]
    assert not [s for s in detected if s.get("lora") or s.get("lora_group")]
    kept = ct.keep_authored_contract(authored, detected)
    assert [s.get("label") for s in kept if s.get("lora") or s.get("lora_group")] == ["戏种", "武打速度"]
    group = next(s for s in kept if s.get("lora_group"))
    assert group["option_writes"]["武戏"] == [{"node": "261", "input": "steps", "value": 12}]


def test_redetect_does_not_duplicate_a_control_detection_already_found():
    """检测认得出的那颗不许被作者那份顶出第二份。"""
    authored = ct.normalize_slots(lora_slots(), lora_nodes())
    detected = ct.detect_slots(lora_nodes())["slots"]
    kept = ct.keep_authored_contract(authored, detected)
    assert [ct.slot_key(s) for s in kept].count("404.value") == 1



# ---------- 「只换档、不填值」的开关：一颗下拉切换一条支路 ----------


def branch_nodes() -> dict:
    """H3 那条的最小同构体：SigmaShift 之后可以直连采样器，也可以绕道两颗省显存节点。

    照搬真实接线方向（333 喂 261 与 397 两路），因为「只换档」要写的就是这两路的连线。
    """
    return {
        "404": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": "正文"}},
        "192": {"class_type": "UNETLoader", "inputs": {"unet_name": "h3_int8.safetensors"}},
        "412": {"class_type": "LoraLoaderModelOnly",
                "inputs": {"model": ["192", 0], "lora_name": "a.safetensors", "strength_model": 1.0}},
        "331": {"class_type": "ModelAttentionBackend", "inputs": {"model": ["412", 0]}},
        "332": {"class_type": "BlockSparseAttention", "inputs": {"model": ["331", 0]}},
        "417": {"class_type": "H3Int8Backend", "inputs": {"model": ["332", 0], "mode": "Legacy INT8"}},
        "333": {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": ["417", 0], "shift_video": 12}},
        "401": {"class_type": "MiniMaxChunkFeedForward",
                "inputs": {"model": ["333", 0], "chunks": 2, "seq_threshold": 4096}},
        "403": {"class_type": "MiniMaxLowVRAMAttention", "inputs": {"model": ["401", 0], "head_chunks": 4}},
        "261": {"class_type": "BasicScheduler", "inputs": {"model": ["333", 0], "steps": 10}},
        "397": {"class_type": "SelfLiftH3Sampler", "inputs": {"model": ["333", 0], "seed": 7}},
    }


def branch_slots() -> list:
    return [
        {"kind": "prompt", "node": "404", "input": "value", "label": "完整提示词"},
        {"kind": "select", "node": "401", "input": "chunks", "label": "低显存模式",
         "options": ["关", "开"], "value": "关", "mode_only": True, "ui": "toggle",
         "option_writes": {
             "关": [{"node": "261", "input": "model", "value": ["333", 0]},
                    {"node": "397", "input": "model", "value": ["333", 0]}],
             "开": [{"node": "261", "input": "model", "value": ["403", 0]},
                    {"node": "397", "input": "model", "value": ["403", 0]}]}},
    ]


def test_a_mode_only_switch_moves_the_branch_itself():
    """选档改的是「模型链走不走那两颗节点」，两档都得真的接对。"""
    nodes = branch_nodes()
    slots = ct.normalize_slots(branch_slots(), nodes)
    key = ct.slot_key(next(s for s in slots if s.get("mode_only")))
    off, _ = ct.build_workflow(nodes, slots, prompt="x", controls={key: "关"}, randomize_seed=False)
    on, _ = ct.build_workflow(nodes, slots, prompt="x", controls={key: "开"}, randomize_seed=False)
    assert off["261"]["inputs"]["model"] == ["333", 0]
    assert off["397"]["inputs"]["model"] == ["333", 0]
    assert on["261"]["inputs"]["model"] == ["403", 0]
    assert on["397"]["inputs"]["model"] == ["403", 0], "采样器那一路也要绕过去，漏一路就是半新半旧"


def test_a_mode_only_switch_never_writes_its_own_label_onto_an_input():
    """「关」「开」不是 chunks 的取值：写进去就是一句 ComfyUI 的英文类型错。"""
    nodes = branch_nodes()
    slots = ct.normalize_slots(branch_slots(), nodes)
    key = ct.slot_key(next(s for s in slots if s.get("mode_only")))
    for opt in ("关", "开"):
        wf, _ = ct.build_workflow(nodes, slots, prompt="x", controls={key: opt},
                                  randomize_seed=False)
        assert wf["401"]["inputs"]["chunks"] == 2, opt
        assert wf["401"]["inputs"]["seq_threshold"] == 4096, opt


def test_a_mode_only_switch_must_say_what_every_option_does():
    """有一档没写要改什么 = 选了等于没选，导入这一刻就要吵。"""
    bad = [dict(s) for s in branch_slots()]
    bad[1]["option_writes"].pop("开")
    with pytest.raises(ValueError, match="开"):
        ct.normalize_slots(bad, branch_nodes())


def test_an_option_write_may_rewire_a_link_but_never_invent_one():
    """连线只许换成连线；那颗输入当前不是连线就不认——那是改接线结构，不是换档。

    不认之后这一档就没内容了，「只换档」的完整性检查当场拦下：与其悄悄少改一路
    （采样器绕了、调度器没绕，出片按半新半旧的链跑），不如导入这一刻就吵。
    """
    bad = [dict(s) for s in branch_slots()]
    bad[1]["option_writes"]["开"] = [{"node": "261", "input": "steps", "value": ["403", 0]}]
    with pytest.raises(ValueError, match="开"):
        ct.normalize_slots(bad, branch_nodes())


def test_an_option_write_still_rejects_a_node_that_is_not_there():
    bad = [dict(s) for s in branch_slots()]
    bad[1]["option_writes"]["开"] = [{"node": "999", "input": "model", "value": ["403", 0]}]
    with pytest.raises(ValueError, match="999"):
        ct.normalize_slots(bad, branch_nodes())


def test_redetect_keeps_the_mode_only_switch_and_its_links():
    """重新检测只会把 chunks 认成一颗数字旋钮，开关和它的连线必须原样活着。"""
    nodes = branch_nodes()
    authored = ct.normalize_slots(branch_slots(), nodes)
    detected = ct.detect_slots(nodes)["slots"]
    assert not [s for s in detected if s.get("mode_only")]
    kept = ct.keep_authored_contract(authored, detected)
    toggle = next(s for s in kept if s.get("mode_only"))
    assert toggle["kind"] == "select" and toggle["options"] == ["关", "开"]
    assert toggle["option_writes"]["开"] == [
        {"node": "261", "input": "model", "value": ["403", 0]},
        {"node": "397", "input": "model", "value": ["403", 0]}]

def test_a_toggle_hint_survives_normalize_and_redetect():
    """「画成开关」是作者写的用法，object_info 里没有这颗旋钮可问，只能一路带着走。"""
    nodes = branch_nodes()
    authored = ct.normalize_slots(branch_slots(), nodes)
    assert next(s for s in authored if s.get("mode_only"))["ui"] == "toggle"
    kept = ct.keep_authored_contract(authored, ct.detect_slots(nodes)["slots"])
    assert next(s for s in kept if s.get("mode_only"))["ui"] == "toggle", \
        "重新检测一次就把开关变回两颗大按钮，等于用户的界面被偷偷改过"


def test_a_toggle_switch_must_have_exactly_two_options():
    """三档塞不进一个开关：中间那档没有对应的开关位置，导入这一刻就要吵。"""
    bad = [{"kind": "select", "node": "401", "input": "chunks", "label": "低显存模式",
            "options": ["关", "中", "开"], "value": "关", "ui": "toggle"}]
    with pytest.raises(ValueError, match="两档"):
        ct.normalize_slots(bad, branch_nodes())


def test_an_unflagged_two_option_select_stays_two_buttons():
    """没点名的两颗下拉不许被顺手画成开关——戏种那种两档是有名字的选项，不是开关两头。"""
    plain = [{"kind": "prompt", "node": "404", "input": "value", "label": "完整提示词"},
             {"kind": "select", "node": "412", "input": "lora_name", "label": "风格",
              "options": ["a.safetensors", "b.safetensors"], "value": "a.safetensors"}]
    slots = ct.normalize_slots(plain, branch_nodes())
    assert "ui" not in slots[1]

def test_redetect_keeps_the_authored_preset_ladder():
    """常用档是作者挑的（0.98 这种值不会有人从 min/max/step 里猜出来）。

    检测只给得出上下限和步长，档位不在契约名单里就会被冲掉——用户看到的是
    面板上那排按钮某天一换工作流就悄悄变样，这类「没人改它却自己变了」最难查。
    """
    authored = [{"kind": "number", "node": "252", "input": "megapixels", "label": "分辨率",
                 "value": 0.9, "min": 0.1, "max": 16.0, "step": 0.1,
                 "presets": [0.6, 0.98, 2.0]}]
    detected = [{"kind": "number", "node": "252", "input": "megapixels", "label": "Resolution",
                 "min": 0.1, "max": 16.0, "step": 0.1}]
    kept = ct.keep_authored_contract(authored, detected)
    assert kept[0]["presets"] == [0.6, 0.98, 2.0]
