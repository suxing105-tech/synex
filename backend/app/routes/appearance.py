"""外观接口：把用户挑的界面字体收进数据目录，再按 id 发给界面。

三个口子，各自为什么非要有：

- POST 收文件。前端只有 Tauri 文件框给的本机路径，读文件、验内容、落盘都在后端。
- GET 发文件。字体走 HTTP 而不是把字节塞进 localStorage：一份中文字体动辄几 MB，
  WebView 的 localStorage 配额是按字符串算的，塞进去既慢又可能直接写不进去；
  而且内容哈希当 id，就能理直气壮地挂 immutable 缓存，第二次启动一个字节都不用重传。
- DELETE 删文件。用户点「恢复内置」之后那份字体再没人引用，留着就是数据目录里
  几十 MB 的孤儿。

内容判断在 app/appearance.py，这里只做 HTTP 形状：把 FontError 那句原样转成 400，
用户看得懂的那句话不能在这儿被换成「服务器错误」。
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool
from starlette.responses import FileResponse

from .. import appearance as store
from .reverse_prompts import SafeValidationRoute

router = APIRouter(prefix="/api/appearance", tags=["appearance"], route_class=SafeValidationRoute)


class FontInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    path: str = Field(min_length=1, max_length=500)


@router.post("/font")
async def install_font(body: FontInput) -> dict[str, str]:
    try:
        return await run_in_threadpool(store.install_font, body.path)
    except store.FontError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/font/{font_id}")
async def remove_font(font_id: str) -> dict[str, bool]:
    removed = await run_in_threadpool(store.delete_font, font_id)
    return {"ok": True, "removed": removed}


@router.get("/font/{font_id}")
async def fetch_font(font_id: str) -> FileResponse:
    try:
        path, mime = await run_in_threadpool(store.load_font, font_id)
    except store.FontError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FileResponse(
        path,
        media_type=mime,
        # id 是内容哈希：同一串 id 后面的字节永远不会变，所以缓存可以给满。
        # 不给 immutable 的话，每次冷启动都要重传一遍几 MB 的字体，正是首帧最忙的时候。
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )