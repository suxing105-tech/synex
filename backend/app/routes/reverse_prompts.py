"""Reverse prompt endpoints; all external requests originate from the backend."""
from __future__ import annotations

import base64
import io
import threading

from fastapi import APIRouter, HTTPException, Query
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from starlette.responses import JSONResponse
from pydantic import BaseModel, Field, SecretStr, ConfigDict
from PIL import Image, ImageDraw
from starlette.concurrency import run_in_threadpool

from .. import db, providers, reverse_instructions as instructions
from .. import reverse_prompts as service

class SafeValidationRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def safe_handler(request):
            try:
                return await handler(request)
            except RequestValidationError:
                # Pydantic's default errors can echo an entire body, including api_key.
                return JSONResponse({"detail": "配置或请求参数无效，请检查必填项、超时范围与文本长度"}, status_code=422)
        return safe_handler


router = APIRouter(prefix="/api", tags=["reverse-prompts"], route_class=SafeValidationRoute)
_busy: set[int] = set()
_busy_lock = threading.Lock()


class ModelInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    base_url: str | None = Field(default=None, min_length=1, max_length=2048)
    # 存 Key 不需要先挑模型，所以这里可以有名字里没有 model 的配置：空串＝还没选。
    # 真发请求前一律过 service.with_model()，那里会把「还没选」说成一句人话。
    model: str = Field(default="", max_length=200)
    timeout: int | None = Field(default=None, ge=10, le=600)
    provider: str | None = Field(default=None, max_length=100)
    api_key: SecretStr | None = None
    # RunningHub 的第二把（工作流·消费级）。只有那一家有，且落到云端账号那行，不落 model_configs。
    workflow_api_key: SecretStr | None = None


class ModelPatch(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    base_url: str | None = Field(default=None, min_length=1, max_length=2048)
    model: str | None = Field(default=None, min_length=1, max_length=200)
    timeout: int | None = Field(default=None, ge=10, le=600)
    provider: str | None = Field(default=None, max_length=100)
    api_key: SecretStr | None = None
    workflow_api_key: SecretStr | None = None


class ModelTest(ModelInput):
    config_id: int | None = None


def config_values(payload):
    values = payload.model_dump(exclude_none=True)
    if payload.api_key is not None:
        key = payload.api_key.get_secret_value().strip()
        if any(ord(c) < 32 or ord(c) > 126 for c in key):
            raise HTTPException(422, "API Key 包含无效字符")
        values["api_key"] = key
    if payload.workflow_api_key is not None:
        key = payload.workflow_api_key.get_secret_value().strip()
        if any(ord(c) < 32 or ord(c) > 126 for c in key):
            raise HTTPException(422, "工作流 API Key 包含无效字符")
        values["workflow_api_key"] = key
    return values


class SettingsInput(BaseModel):
    """两条偏好都是「面板上次用的是哪一颗」。没出现的字段一个字不动：

    反推面板每点一次指令胶囊就要写一次 default_instruction_id，要是这里照旧整行覆写，
    顺手就把默认服务商顶成空了——那种「我只选了个指令，默认模型怎么没了」最难查。
    """
    default_model_id: int | None = None
    default_instruction_id: int | None = None


class GenerateInput(BaseModel):
    model_config_id: int | None = None
    # 模型不再写死在配置里，所以请求可以指定用哪一个；不带就退回配置记住的那一个。
    model: str | None = Field(default=None, max_length=200)
    # 用哪条反推指令。不带＝用面板上次记住的那条（和上面 model 同一口径）。
    instruction_id: int | None = None


class InstructionInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=instructions.MAX_NAME)
    note: str = Field(default="", max_length=instructions.MAX_NOTE)
    instruction: str = Field(min_length=1, max_length=instructions.MAX_INSTRUCTION)


class InstructionPatch(BaseModel):
    """改一条指令：没出现的字段一个字不动（和改服务商配置同一口径）。"""
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str | None = Field(default=None, min_length=1, max_length=instructions.MAX_NAME)
    note: str | None = Field(default=None, max_length=instructions.MAX_NOTE)
    instruction: str | None = Field(default=None, min_length=1, max_length=instructions.MAX_INSTRUCTION)


class EditInput(BaseModel):
    parent_id: int
    prompt_zh: str = Field(min_length=1, max_length=50000)
    prompt_en: str = Field(min_length=1, max_length=50000)


@router.get("/model-configs")
def list_configs():
    rows = db.get_pool().main().execute("SELECT * FROM model_configs ORDER BY id").fetchall()
    return [service.public_config(row) for row in rows]


@router.get("/model-providers")
def list_provider_presets():
    """服务商清单顺带说清「共用那把 Key 存了没有」。

    为什么在这儿算：RunningHub 那把 Key 的家不在 model_configs 里，界面想知道有没有，
    只有这一条路。与其让人为一个布尔再打一次云端状态接口，不如这里顺手带回——
    带回的是布尔，永远不是 Key 本身。
    """
    presets = providers.list_presets()
    for item in presets:
        if item.get("credential_scope") == "cloud":
            item["shared_has_key"] = bool(service.cloud_key())
            # 第二把（工作流）是可选的，界面要能分开说「模型那把有了、工作流那把还缺」
            item["shared_has_workflow_key"] = bool(service.cloud_workflow_key())
    return presets


@router.get("/model-providers/{provider_id}/models")
async def list_provider_models(provider_id: str):
    """清单由服务商自己报，代码里不抄一份会过期的表。失败说人话，界面留手填这条路。"""
    return await service.list_models(provider_id)


@router.get("/model-configs/{config_id}/models")
async def list_config_models(config_id: int):
    """这条配置能用哪些模型：预设照注册表/现拉，自定义打它自己的 /models。

    反推面板那两列（先选服务商、再挑模型）就靠它，所以自定义服务也必须有这条路——
    它的地址和 Key 都长在自己身上，注册表里查不到。
    """
    return await service.list_config_models(config_id)


class KeyCheckInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    provider: str | None = Field(default=None, max_length=100)
    base_url: str | None = Field(default=None, max_length=2048)
    api_key: SecretStr | None = None
    config_id: int | None = None


@router.post("/model-configs/check-key")
async def check_key(payload: KeyCheckInput):
    """这把 Key 能不能用，问它自己的模型清单就知道——不用先挑模型，也不产生模型调用费用。

    这一条替掉了设置页原来的「测试图片识别」：那一颗按钮要模型才能按，可 Key 与模型
    已经分家了，设置页只管 Key。清单能读回来＝地址对、Key 对、这家真在服务。
    """
    existing = service.get_config(payload.config_id) if payload.config_id is not None else None
    # 缺的一律不塞键：resolve_draft 用 setdefault 补预设地址，键在但值是 None 会把它让过去
    wanted = {"provider": payload.provider or (existing or {}).get("provider"),
              "base_url": payload.base_url or (existing or {}).get("base_url")}
    values = service.resolve_draft({k: v for k, v in wanted.items() if v})
    typed = payload.api_key.get_secret_value().strip() if payload.api_key is not None else ""
    if typed:
        key = typed
    elif service.shares_cloud_key(values.get("provider")):
        key = service.cloud_key()
    elif existing:
        key = service.key_for(existing)
    else:
        key = ""
    out = await service.fetch_models(values["base_url"], key)
    return {"ok": True, "count": len(out["models"]), "models": [m["id"] for m in out["models"][:8]],
            "source": out["source"]}


@router.post("/model-configs")
def create_config(payload: ModelInput):
    return service.save_config(config_values(payload))


@router.patch("/model-configs/{config_id}")
def update_config(config_id: int, payload: ModelPatch):
    return service.save_config(config_values(payload), config_id)


@router.delete("/model-configs/{config_id}/key")
def clear_config_key(config_id: int):
    """即时拿掉这条配置自带的 Key：不碰其他字段，也不用先把表单填全。"""
    return service.clear_config_key(config_id)


@router.delete("/model-providers/{provider_id}/key")
def clear_provider_key(provider_id: str, kind: str = Query("model", pattern="^(model|workflow)$")):
    """拿掉共用那把 Key（或工作流那把），从它真正的家：云端账号那一行。

    这一条存在的理由：「清除」不能等「保存模型」。以前那颗复选框要人先勾再保存，
    可这一格永远是空的（Key 存在库里，界面从来不读回来），留空只能表示「不换」。
    """
    return service.clear_shared_key(provider_id, kind)


@router.delete("/model-configs/{config_id}")
def delete_config(config_id: int):
    service.get_config(config_id)
    db.get_pool().main().execute("DELETE FROM model_configs WHERE id=?", (config_id,))
    service._session_keys.pop(service.credential_scope(config_id), None)
    return {"ok": True}


@router.post("/model-configs/test")
async def test_config(payload: ModelTest):
    values = config_values(payload)
    config_id = values.pop("config_id", None)
    existing = service.get_config(config_id) if config_id is not None else None
    key = values.pop("api_key", None)
    if key is None:
        key = service.key_for(existing) if existing else ""
    image = Image.new("RGB", (128, 128), "white")
    ImageDraw.Draw(image).rectangle((32, 32, 96, 96), fill="red")
    output = io.BytesIO()
    image.save(output, "PNG")
    url = "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()
    values = service.resolve_draft(values)
    text = await service.request_model(values, key, url, "请准确描述图片中心的形状和颜色。")
    return {"ok": True, "message": "接口已返回图片描述，请核对是否识别为白底红色方形。", "text": text}


@router.get("/reverse-prompt-settings")
def get_settings():
    return service.settings()


@router.put("/reverse-prompt-settings")
def update_settings(payload: SettingsInput):
    fields = payload.model_fields_set
    if "default_model_id" in fields:
        if payload.default_model_id is not None:
            service.get_config(payload.default_model_id)
        db.get_pool().main().execute("UPDATE reverse_prompt_settings SET default_model_id=? WHERE id=1",
                                     (payload.default_model_id,))
    if "default_instruction_id" in fields:
        instructions.set_default(payload.default_instruction_id)
    return service.settings()


@router.get("/reverse-prompt-instructions")
def list_instructions():
    """清单一次带回内置的出厂文案：管理弹窗那颗「恢复默认」不该再打第二次接口。"""
    return instructions.list_items()


@router.post("/reverse-prompt-instructions")
def create_instruction(payload: InstructionInput):
    return instructions.save_item({"name": payload.name, "note": payload.note, "instruction": payload.instruction})


@router.patch("/reverse-prompt-instructions/{instruction_id}")
def update_instruction(instruction_id: int, payload: InstructionPatch):
    return instructions.save_item(payload.model_dump(exclude_none=True), instruction_id)


@router.delete("/reverse-prompt-instructions/{instruction_id}")
def delete_instruction(instruction_id: int):
    return instructions.delete_item(instruction_id)


@router.post("/reverse-prompt-instructions/{instruction_id}/restore-default")
def restore_instruction(instruction_id: int):
    return instructions.restore_default(instruction_id)


@router.post("/images/{image_id}/reverse-prompts")
async def generate(image_id: int, payload: GenerateInput):
    with _busy_lock:
        if image_id in _busy:
            raise HTTPException(409, "这张图片正在反推，请等待完成")
        _busy.add(image_id)
    try:
        path = service.image_path(image_id)  # 音频 / 已删除的记录在这里就挡掉
        settings = service.settings()
        config_id = payload.model_config_id or settings["default_model_id"]
        if config_id is None:
            raise HTTPException(400, "请先配置并选择模型")
        config = service.get_config(config_id)
        if "text" not in providers.capabilities_for(config.get("provider")):
            raise HTTPException(422, "该服务商配置仅支持图片、视频或音频生成，不能用于提示词反推。")
        config = service.with_model(config, payload.model)
        key = service.key_for(config)
        # 指令从库里取，取的就是面板上点中的那一颗（没点过＝上次记住的那条）。
        item = instructions.resolve(payload.instruction_id)
        instruction = item["instruction"]
        if key:
            instruction = instruction.replace(key, "[已隐藏密钥]")
        data_url, fingerprint = await run_in_threadpool(service.prepare_image, path)
        text = await service.request_model(config, key, data_url, instruction)
        zh, en, status = service.parse_text(text)
        return service.insert_record(image_id, prompt_zh=zh, prompt_en=en, raw_text=text, status=status,
                                     source="generated", parent_id=None, model_name=config["name"], model=config["model"],
                                     instruction=instruction + service.OUTPUT_RULE, fingerprint=fingerprint,
                                     instruction_id=item["id"], instruction_name=item["name"])
    finally:
        with _busy_lock:
            _busy.discard(image_id)


@router.get("/images/{image_id}/reverse-prompts")
def history(image_id: int, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0)):
    service.image_path(image_id)
    conn = db.get_pool().main()
    rows = conn.execute("SELECT * FROM reverse_prompts WHERE image_id=? ORDER BY id DESC LIMIT ? OFFSET ?",
                        (image_id, limit, offset)).fetchall()
    total = conn.execute("SELECT count(*) FROM reverse_prompts WHERE image_id=?", (image_id,)).fetchone()[0]
    fingerprint = service.current_fingerprint(image_id) if rows else None
    with _busy_lock:
        busy = image_id in _busy
    return {"items": [{**dict(row), "image_changed": fingerprint != row["fingerprint"]} for row in rows],
            "total": total, "limit": limit, "offset": offset, "running": busy}


@router.delete("/images/{image_id}/reverse-prompts/{record_id}")
def delete_record(image_id: int, record_id: int):
    """删除一个历史版本。删的正好是最新版时，面板自动退回次新一版；一条不剩就回到"尚无记录"。

    在这版基础上编辑出来的新版本不会因为删它而消失（parent_id 置空）。
    """
    conn = db.get_pool().main()
    row = conn.execute("SELECT id FROM reverse_prompts WHERE id=? AND image_id=?",
                       (record_id, image_id)).fetchone()
    if row is None:
        raise HTTPException(404, "该版本不存在，或已被删除")
    with _busy_lock:
        if image_id in _busy:
            raise HTTPException(409, "这张图片正在反推，请等待完成再删除")
    with db.transaction() as tx:
        tx.execute("DELETE FROM reverse_prompts WHERE id=?", (record_id,))
        rest = tx.execute("SELECT id FROM reverse_prompts WHERE image_id=? ORDER BY id DESC LIMIT 1",
                          (image_id,)).fetchone()
    return {"deleted": record_id, "current": rest["id"] if rest else None}


@router.post("/images/{image_id}/reverse-prompts/edits")
def edit(image_id: int, payload: EditInput):
    row = db.get_pool().main().execute("SELECT * FROM reverse_prompts WHERE id=? AND image_id=?",
                                      (payload.parent_id, image_id)).fetchone()
    if not row:
        raise HTTPException(404, "原始版本不存在")
    if not payload.prompt_zh.strip() or not payload.prompt_en.strip():
        raise HTTPException(422, "中文和英文提示词均不能为空")
    # 手动编辑只改正文，「这一版是怎么来的」整串照抄父版本：指令名也一样继承，
    # 否则历史列表里会出现一版「不知道哪条指令跑出来的」。
    return service.insert_record(image_id, prompt_zh=payload.prompt_zh.strip(), prompt_en=payload.prompt_en.strip(),
                                 raw_text="", status="complete", source="edited", parent_id=row["id"],
                                 model_name=row["model_name"], model=row["model"], instruction=row["instruction"], fingerprint=row["fingerprint"],
                                 instruction_id=row["instruction_id"], instruction_name=row["instruction_name"])
