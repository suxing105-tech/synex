"""再次创作路由：工作流模板管理 + 生成任务。

和反推提示词同一原则：外部请求只从 sidecar 出发，前端只认这套 REST 加上
clone_progress 事件。ComfyUI 的地址与开关沿用已有的 comfyui_url / comfyui_enabled。
"""
from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from .. import character_presets, clone_bundled, clone_jobs, clone_sources, clone_templates
from ..cloud import accounts as cloud_accounts
from ..cloud import client as cloud_client
from ..cloud import engine as cloud_engine
from ..cloud import spec as cloud_spec
from ..cloud import tasks as cloud_tasks
from ..cloud import templates as cloud_template_rows
from ..comfyui_client import ComfyUIClient
from ..config import load_config, save_config

router = APIRouter(prefix="/api/clone", tags=["clone"])
log = logging.getLogger("suxing_gallery.clone")

OBJECT_INFO_TIMEOUT = 6.0


class InspectInput(BaseModel):
    workflow: Any | None = None
    path: str | None = None


class TemplateInput(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    workflow: Any | None = None
    path: str | None = None
    slots: list[dict] | None = None
    # 出片还是出图：导入时自动判，判错了设置页能改。它决定「当前工作流」给哪一类卡片当默认。
    media_kind: str | None = None


class TemplatePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    workflow: Any | None = None
    slots: list[dict] | None = None
    is_active: bool | None = None
    media_kind: str | None = None


class ReferenceInput(BaseModel):
    slot: str = Field(min_length=1, max_length=80)
    image_id: int


class GenerateInput(BaseModel):
    template_id: int
    # 长度下限放到 0：局部重绘那一族把「提示词留空」当成一个正经模式（留空＝移除）。
    # 空提示词到底让不让过由 clone_jobs.plan_request 按槽位的 allow_empty 判，
    # 那里才知道是哪份工作流在说话。
    prompt: str = Field(min_length=0, max_length=50000)
    # 主提示词之外的文字位（键 = 「节点.输入」）。音色克隆那类工作流要两段文字：
    # 台词进 prompt，参考音频里的原话进这里，不然原话会被台词冲掉，音色就不像了。
    slot_prompts: dict[str, str] = Field(default_factory=dict)
    references: list[ReferenceInput] = Field(default_factory=list)
    controls: dict[str, Any] = Field(default_factory=dict)
    source_image_id: int | None = None
    # 画好的遮罩：键 = 参考位（"193.image"），值 = PNG 的 base64（可带 data: 前缀）。
    # 只跟着这一次请求走，后端合成进上传给 ComfyUI 的那张图，不落任何持久文件。
    masks: dict[str, str] = Field(default_factory=dict)


# ---------- helpers ----------


def _read_json_file(path: str) -> str:
    target = Path(path)
    if target.suffix.lower() != ".json":
        raise HTTPException(422, "只能导入 .json 工作流文件。")
    try:
        data = target.read_bytes()
    except OSError as exc:
        raise HTTPException(404, f"读不到这个文件：{exc.strerror or exc}") from exc
    # Windows「另存为」常见 GBK：先按 UTF-8（含 BOM）读，读不通再退回 GBK。
    for encoding in ("utf-8-sig", "utf-8", "gbk"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise HTTPException(422, "这个 JSON 的编码读不了，请用 UTF-8 重新导出一份。")


def _nodes_from_payload(workflow: Any, path: str | None) -> dict:
    raw = workflow if workflow is not None else (_read_json_file(path) if path else None)
    if raw is None:
        raise HTTPException(422, "把这份工作流本身或一个 .json 文件路径传进来。")
    try:
        return clone_templates.parse_workflow(raw)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# 控件槽（比例下拉、分辨率数值）的选项和上下限只存在于 ComfyUI 的 object_info 里。
# 拿不到就不检测成 0 个然后当无事发生——用户只会以为这份工作流没有比例可挑。
NO_OBJECT_INFO_HINT = (
    "没能读到 ComfyUI 的节点信息（{reason}），所以比例、分辨率这类参数没能识别出来。"
    "可以先导入，等 ComfyUI 开着的时候在这份工作流上点「重新检测槽位」补回来。"
)


async def _object_info(nodes: dict) -> tuple[dict, str]:
    """导入时抓一次 object_info，把比例/分辨率的下拉选项缓存进模板。

    返回 (节点信息, 失败原因)。失败原因一定要带出来：提示词槽和参考位不依赖它，
    照样能认出来，只有控件槽会静默消失，不说的话没人知道少了什么、为什么少。
    """
    cfg = load_config()
    if not cfg.comfyui_enabled:
        return {}, "设置里 ComfyUI 是关闭状态"
    classes = [str(node.get("class_type") or "") for node in nodes.values() if isinstance(node, dict)]
    client = ComfyUIClient(cfg.comfyui_url, timeout=OBJECT_INFO_TIMEOUT)
    try:
        # 先探一次再逐个读节点定义：object_info 内部对单个类的失败是静默跳过的，
        # 不先探就分不清「ComfyUI 根本没开」和「开了但读不到这些节点」，提示也就只能含糊。
        if not await client.probe():
            return {}, f"ComfyUI 没在 {cfg.comfyui_url} 运行"
        info = await client.object_info([c for c in classes if c])
    except Exception as exc:  # noqa: BLE001 - 连不上是常态，只把原因翻成人话，别把导入炸掉
        log.info("object_info 读取失败: %s", exc)
        return {}, f"连不上 {cfg.comfyui_url}"
    finally:
        await client.aclose()
    if not info:
        return {}, f"{cfg.comfyui_url} 里读不到这份工作流用到的节点定义"
    return info, ""


def _suggested_name(path: str | None) -> str:
    if not path:
        return ""
    # 去首尾空格：ComfyUI 导出过「H3参考视频 .json」这种带空格的文件名，
    # 直接拿 stem 会建议一个尾巴上挂着空格的模板名，看着像没输完。
    return Path(path).stem.strip()[:40]


# ---------- 模板 ----------


@router.get("/templates")
def list_templates() -> dict:
    # MiniMax 三类快捷方式只在用户已配置该服务商时加入，RunningHub 快捷方式不变。
    if cloud_engine.minimax_config():
        cloud_template_rows.ensure_minimax_templates()
    return {"items": clone_templates.list_templates()}


@router.get("/templates/hidden")
def list_hidden_bundled_templates() -> dict:
    """被用户删掉的随包工作流。设置页列出来，附一颗恢复按钮。"""
    return {"items": clone_bundled.hidden_templates()}


@router.post("/templates/inspect")
async def inspect_template(payload: InspectInput) -> dict:
    """导入预览：返回检测到的槽位、可选控件候选、节点清单与建议名字。

    设置页拿这个结果给用户确认（提示词槽勾选、控件取舍），确认后才落库。
    """
    nodes = _nodes_from_payload(payload.workflow, payload.path)
    info, reason = await _object_info(nodes)
    detected = clone_templates.detect_slots(nodes, info or None)
    warnings = list(detected.get("warnings") or [])
    has_controls = _has_controls(detected.get("slots"))
    if reason and not has_controls:
        warnings.append(NO_OBJECT_INFO_HINT.format(reason=reason))
    warnings += clone_templates.family_warnings(detected)
    return {**detected, "warnings": warnings, "suggested_name": _suggested_name(payload.path)}


def _has_controls(slots: list[dict] | None) -> bool:
    return any(str(s.get("kind")) in ("select", "number") for s in slots or [])


@router.post("/templates", status_code=201)
async def create_template(payload: TemplateInput) -> dict:
    nodes = _nodes_from_payload(payload.workflow, payload.path)
    slots = payload.slots
    warning = ""
    if slots is None:
        # 正常导入是「inspect 预检 → 前端把确认过的槽位传回来」。没带槽位等于绕过预检直接建模板
        # （命令行、脚本、以后的自动化都会这么干），这时也得去要一次 object_info：
        # 否则比例、分辨率这类控件会静默丢掉，弹窗里永远少那颗「画面参数」——真机就少过一次。
        info, reason = await _object_info(nodes)
        detected = clone_templates.detect_slots(nodes, info or None)
        slots = detected.get("slots") or []
        if reason and not _has_controls(slots):
            warning = NO_OBJECT_INFO_HINT.format(reason=reason)
    try:
        row = clone_templates.create_template(payload.name, nodes, slots, payload.media_kind)
    except clone_templates.DuplicateNameError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {**row, "warning": warning} if warning else row


@router.get("/templates/{template_id}/workflow")
def download_workflow(template_id: int) -> Response:
    try:
        raw = clone_templates.workflow_json(template_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    return Response(content=raw, media_type="application/json")


@router.patch("/templates/{template_id}")
async def patch_template(template_id: int, payload: TemplatePatch) -> dict:
    patch = payload.model_dump(exclude_none=True)
    warning = ""
    if payload.workflow is not None:
        # 就地替换工作流：先按 API 格式校验，错误信息比"槽位找不到"好懂得多。
        nodes = _nodes_from_payload(payload.workflow, None)
        patch["workflow"] = nodes
        if payload.slots is None:
            # 换 JSON 会连带重算槽位，而控件的选项上下限、素材组的格数上限只存在于 object_info 里。
            # 不取就会静默退化成「只认这份 JSON 里已经连好的那几格」：比例、分辨率整族消失，
            # 9 格图片缩回 2 格，用户只会以为这份工作流变笨了。和建模板同一套处理。
            info, reason = await _object_info(nodes)
            slots = clone_templates.detect_slots(nodes, info or None)["slots"] or []
            patch["slots"] = slots
            if reason and not _has_controls(slots):
                warning = NO_OBJECT_INFO_HINT.format(reason=reason)
    try:
        row = clone_templates.update_template(template_id, patch)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    except clone_templates.DuplicateNameError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {**row, "warning": warning} if warning else row


@router.delete("/templates/{template_id}")
def delete_template(template_id: int) -> dict:
    try:
        clone_templates.delete_template(template_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"ok": True, "deleted": template_id}


@router.post("/templates/hidden/{key}/restore")
def restore_hidden_bundled_template(key: str) -> dict:
    """恢复一条被删掉的随包工作流。

    404 = 这条根本不在隐藏名单里；409 = 名字被别条占着（模板名有唯一索引），
    得先改名。两种都得说人话，不然用户只会以为按钮坏了。
    """
    try:
        restored = clone_bundled.restore(key)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    except clone_bundled.RestoreBlocked as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"ok": True, **restored}


@router.post("/templates/{template_id}/redetect")
async def redetect_template(template_id: int) -> dict:
    """按存着的工作流重新检测一遍槽位。

    存在的理由就是上面那条：导入那一刻 ComfyUI 没开，比例/分辨率就没了；
    现在它开着，不必重新导一次工作流也能把参数补回来。
    随包那几条不给点：它们的槽位是调好才进包的（空提示词是移除、哪些格子能画遮罩、
    一颗旋钮管两条分支），这些检测认不出来，点一次就把调好的那套冲掉了。
    要按自己的工作流改，就先导出 JSON、改完再导入一份属于自己的。
    """
    try:
        template = clone_templates.get_template(template_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    if str(template.get("bundled_key") or ""):
        raise HTTPException(
            409, "随包工作流的参数是调好才进包的，重新检测会把它们冲掉。"
                 "要按自己的工作流改，先导出这份的 JSON，改完再导入一份属于自己的。")
    nodes = template["nodes"]
    info, reason = await _object_info(nodes)
    if not info:
        raise HTTPException(409, f"还是没能读到 ComfyUI 的节点信息（{reason}），把它打开以后再点一次。")
    try:
        return clone_templates.redetect_slots(template_id, info)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/templates/{template_id}/nodes")
def template_nodes(template_id: int) -> dict:
    """设置页"手动绑定任意 node.input"用的节点清单。"""
    try:
        template = clone_templates.get_template(template_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"nodes": clone_templates.node_overview(template["nodes"])}


@router.get("/sources/{image_id}")
def image_sources(image_id: int) -> dict:
    """这张图当初喂了哪几张参考图。没记过就返回空列表，弹窗退回老行为。"""
    return clone_sources.lookup(image_id)


# ---------- 角色资产预设 ----------


class PresetInput(BaseModel):
    """名字和正文的空与长都不在这里设卡。

    两处各设一遍一定对不齐，而先撞上的会是 pydantic 那条英文列表——界面拿到的是
    「String should have at most 40 characters」这种没法照着修的话。上限与说法只在
    character_presets.clean_name / clean_text 一处，那里回的是能照着改的一句中文。
    """

    name: str = ""
    text: str = ""
    # 不绑定时交空串。这一条的默认值和表里的 DEFAULT 同一个数，
    # 老前端不交这个字段时结果与不写这一列完全一样。
    ratio: str = "4:3"


class PresetPatch(BaseModel):
    """改一条预设：没出现的字段一个字不动（所以只换绑定比例不会碰到正文）。"""

    name: str | None = None
    text: str | None = None
    ratio: str | None = None


class PresetDefaultInput(BaseModel):
    preset_id: int | None = None


class PresetPickInput(BaseModel):
    """他从文件选择框里挑的那一份：name 是文件名，data 是文件内容的 base64。

    这里不收路径。上限与说法都不在 pydantic 设（口径同 PresetInput），交给
    character_presets.import_stem / import_body 说人话。
    """

    name: str = ""
    data: str = ""


@router.get("/character-presets")
def read_character_presets() -> dict:
    """预设清单 + 现在哪一条是默认 + 「从文件导入」认的那份文件路径。"""
    return character_presets.list_payload()


@router.post("/character-presets")
def create_character_preset(payload: PresetInput) -> dict:
    return character_presets.save(payload.model_dump())


@router.put("/character-presets/default")
def set_character_preset_default(payload: PresetDefaultInput) -> dict:
    """左键那颗「角色资产」下次填哪一条。"""
    return character_presets.set_default(payload.preset_id)


@router.post("/character-presets/import-file")
def import_character_preset_file() -> dict:
    """把登记的那份 txt 重新导成一条预设。

    管理弹窗那颗「从文件导入」现在走下面那条 /import-text（他自己在文件框里挑一份），
    这一条留给「登记的那份文件」这件事本身——第一次启动的播种用的就是它。路径不接前端给的：
    那等于开一个「读本机任意文件」的口子（口径同上一版那条 /character-asset）。导进来是一条
    新预设，不动库里原有的那几条。
    """
    return character_presets.import_default_file()


@router.post("/character-presets/import-text")
def import_character_preset_text(payload: PresetPickInput) -> dict:
    """把挑中的那份 txt/md 导成一条预设。

    内容是界面读好交上来的字节（base64），后端不开「按路径读文件」这个口子；编码怎么试、
    名字怎么起、多大算不像一段提示词，全在 character_presets 那一侧。
    """
    return character_presets.import_picked_file(payload.name, payload.data)


@router.patch("/character-presets/{preset_id}")
def update_character_preset(preset_id: int, payload: PresetPatch) -> dict:
    return character_presets.save(payload.model_dump(exclude_unset=True), preset_id)


@router.delete("/character-presets/{preset_id}")
def delete_character_preset(preset_id: int) -> dict:
    return character_presets.remove(preset_id)


# ---------- 生成 ----------


@router.post("/generate", status_code=202)
async def generate(payload: GenerateInput) -> dict:
    references = [ref.model_dump() for ref in payload.references]
    # 生成方式是参考图数量的函数，不在请求里；槽位校验在 clone_jobs.start 里做
    # （换个调用方也绕不过），这里只管翻成 HTTP 语义。
    try:
        return await clone_jobs.start(
            template_id=payload.template_id,
            prompt=payload.prompt,
            slot_prompts=payload.slot_prompts,
            references=references,
            controls=payload.controls,
            source_image_id=payload.source_image_id,
            masks=payload.masks,
        )
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    except (clone_jobs.CloneBusy, clone_jobs.CloneUnavailable) as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/jobs/current")
def current_job() -> dict:
    """前端重开弹窗/刷新后接管进度：任务状态在内存里，不在库里。"""
    return clone_jobs.public_state()


@router.post("/jobs/current/cancel")
async def cancel_job() -> dict:
    return await clone_jobs.cancel()

# ---------- 云端生成（RunningHub 收费模型 API） ----------
#
# 这一段的口径与 ComfyUI 那段一致：外部请求只从 sidecar 出发，前端只认这套 REST。
# 要紧的三条：key 只写不读（任何接口都读不回来）、花钱之前先看设置里的上限、
# 产物一时取不回来的任务永远留着一条「取回结果」的路。


class CloudAccountInput(BaseModel):
    provider: str | None = None
    name: str | None = Field(default=None, max_length=64)
    base_url: str | None = None
    proxy_mode: str | None = None
    enabled: bool | None = None
    # 只写不读：字段出现就覆盖，空串 = 清掉。任何接口都不会把它回出去。
    # 两把 Key 两个字段，各自独立：改一把绝不动另一把。
    api_key: str | None = None
    workflow_api_key: str | None = None


class CloudSettingsInput(BaseModel):
    cloud_max_single_coins: float | None = Field(default=None, ge=0, le=1000000)
    cloud_max_daily_coins: float | None = Field(default=None, ge=0, le=1000000)


class CloudEstimateInput(BaseModel):
    template_id: int
    prompt: str = Field(default="", max_length=50000)
    controls: dict[str, Any] = Field(default_factory=dict)


def _cloud_settings() -> dict:
    cfg = load_config()
    return {
        "cloud_max_single_coins": float(cfg.cloud_max_single_coins or 0),
        "cloud_max_daily_coins": float(cfg.cloud_max_daily_coins or 0),
    }


def _cloud_mode(template: dict) -> str:
    """价格预估按哪一档问：云端这时还没有参考图的 URL 可数。

    预估只为说个大概。取这一族支持的最宽一档（参考最多的那种），因为参考越多越贵，
    报低了比报高了更气人。真到生成时档位由参考素材数量决定，那是另一回事。
    """
    modes = clone_templates.modes_of(template)
    for wanted in ("multi", "single", "text"):
        if wanted in modes:
            return wanted
    return modes[0] if modes else "single"


@router.get("/cloud/presets")
def cloud_presets() -> dict:
    """三族云端模型的声明：弹窗的参数与服务商卡片都吃这一份，不各写一遍。"""
    return {"provider": cloud_spec.PROVIDER, "provider_label": cloud_spec.PROVIDER_LABEL,
            "base_url": cloud_spec.BASE_URL, "items": cloud_spec.describe_all()}


@router.get("/cloud/status")
def cloud_status() -> dict:
    """弹窗那一眼：能不能用、差哪一步、账号、花费闸、待取回。"""
    return {**_cloud_settings(), "availability": cloud_engine.availability(),
            "vendors": cloud_engine.vendor_availability(),
            "accounts": cloud_accounts.list_accounts(),
            "presets": cloud_spec.describe_all(),
            "spend": cloud_spend_payload(),
            "pending": cloud_engine.pending_tasks(),
            "seeded": cloud_template_rows.is_seeded()}


@router.get("/cloud/settings")
def cloud_get_settings() -> dict:
    return _cloud_settings()


@router.put("/cloud/settings")
def cloud_put_settings(payload: CloudSettingsInput) -> dict:
    """云端花费上限。走这里而不是全局设置接口：不动 ConfigOut 那份契约。"""
    cfg = load_config()
    patch = payload.model_dump(exclude_none=True)
    if patch:
        cfg.update(**patch)
        save_config(cfg)
    return _cloud_settings()


@router.get("/cloud/accounts")
def cloud_list_accounts() -> dict:
    return {"items": cloud_accounts.list_accounts(),
            "provider_label": cloud_spec.PROVIDER_LABEL}


@router.post("/cloud/accounts", status_code=201)
def cloud_create_account(payload: CloudAccountInput) -> dict:
    try:
        return cloud_accounts.save_account(payload.model_dump(exclude_none=True))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.patch("/cloud/accounts/{account_id}")
def cloud_patch_account(account_id: int, payload: CloudAccountInput) -> dict:
    try:
        return cloud_accounts.save_account(payload.model_dump(exclude_none=True), account_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.delete("/cloud/accounts/{account_id}")
def cloud_delete_account(account_id: int) -> dict:
    try:
        return {"ok": True, "deleted": cloud_accounts.delete_account(account_id)}
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/cloud/accounts/{account_id}/test")
async def cloud_test_account(account_id: int) -> dict:
    """测连通与鉴权：拿一次余额。失败也带 reason_code 回去，界面上要说清差哪一步。"""
    try:
        row = cloud_accounts.get_row(account_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    return await cloud_engine.test_account(row)


@router.post("/cloud/estimate")
async def cloud_estimate(payload: CloudEstimateInput) -> dict:
    """点「生成」之前先问一次价。拿不到就是拿不到，绝不显示自己乘出来的假数。"""
    try:
        template = clone_templates.get_template(payload.template_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    if clone_templates.engine_of(template) != "cloud":
        raise HTTPException(400, "这条配方跑在本机，没有云端价格可估。")
    mode = _cloud_mode(template)
    quote = await cloud_engine.estimate(template, mode=mode, prompt=payload.prompt,
                                        controls=payload.controls)
    return {"coins": (quote or {}).get("coins"), "raw": (quote or {}).get("raw"), "mode": mode}


@router.get("/cloud/spend")
def cloud_spend_payload() -> dict:
    """本月流水与今天用掉多少 RH币。没有实测余额差的条目算 0——宁可少报，不编数。"""
    month = time.strftime("%Y-%m")
    spend = cloud_tasks.spend_month(month)
    return {"today_coins": cloud_tasks.spend_today_coins(),
            "month": spend["month"], "counts": spend["counts"], "month_coins": spend["coins"],
            "recent": [{k: row.get(k) for k in
                        ("id", "capability", "model", "state", "state_label", "cost_coins",
                         "estimated_coins", "remote_task_id", "error", "created_at")}
                       for row in cloud_tasks.recent(20)]}


@router.get("/cloud/pending")
def cloud_pending() -> dict:
    """还没拿到产物的云端任务。钱已经花了的那些，界面必须一直有个地方能点。"""
    return {"items": cloud_engine.pending_tasks()}


@router.post("/cloud/tasks/{task_id}/refetch")
async def cloud_refetch(task_id: int) -> dict:
    """重新取回产物：只重新查一次云端任务，不重新生成、不二次扣费。"""
    try:
        return await clone_jobs.refetch(task_id)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except (cloud_client.RunningHubError, cloud_engine.CloudUnavailable) as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/cloud/templates/sync")
def cloud_sync_templates() -> dict:
    """恢复那三条云端 API 快捷方式（删掉了想再要回来）。账号与 Key 一个都不动。"""
    try:
        return {"ok": True, **cloud_template_rows.sync()}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
