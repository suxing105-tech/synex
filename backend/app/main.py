"""FastAPI 应用入口。

启动序列：
1. 初始化 SQLite / FTS5。
2. 启动 watchdog 监听。
3. 挂载前端构建产物（``../frontend/dist``，如存在）+ 缩略图静态目录。
4. 注册路由。

WebSocket ``/ws/events`` 推送：图片入库 / 删除 / 缩略图就绪 / 扫描进度。
"""
from __future__ import annotations

import asyncio
import logging
import os
import sqlite3
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import media_tools
from .config import data_dir, load_config, save_config
from .db import get_pool, init_pool
from .events import get_bus
from .indexer import get_indexer
from .routes import appearance as appearance_route
from .routes import audio as audio_route
from .routes import clone as clone_route
from .routes import comfyui as comfyui_route
from .routes import folders as folders_route
from .routes import images as images_route
from .routes import items as items_route
from .routes import settings as settings_route
from .routes import tags as tags_route
from .routes import prompt_skills as prompt_skills_route
from .routes import reverse_prompts as reverse_prompts_route
from .routes import video_prompts as video_prompts_route
from .routes import videos as videos_route
from .routes import texts as texts_route

log = logging.getLogger("suxing_gallery")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)

# 切换到 cwd 便于相对路径一致
os.chdir(Path(__file__).resolve().parent.parent)

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIST = BASE_DIR.parent / "frontend" / "dist"


def _schedule_emit(coro_factory: Callable[[dict], Any], payload: dict) -> None:
    """从 watchdog 线程切到 asyncio 循环。"""
    try:
        loop = asyncio.get_event_loop()
        if loop.is_running():
            asyncio.run_coroutine_threadsafe(coro_factory(payload), loop)
    except RuntimeError:
        pass


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_pool()
    pool = get_pool()
    # 启动日志：打印 sqlite 版本与 FTS5 状态
    try:
        conn = pool.main()
        v = conn.execute("SELECT sqlite_version() AS v").fetchone()["v"]
        fts_rows = conn.execute("PRAGMA compile_options").fetchall()
        has_fts5 = any(
            "FTS5" in (r[0] if isinstance(r, sqlite3.Row) else r[0])
            for r in fts_rows
        )
        log.info("sqlite %s · FTS5=%s · db=%s", v, has_fts5, pool.path)
    except Exception as e:  # noqa: BLE001
        log.warning("startup diag failed: %s", e)

    cfg = load_config()

    # 媒体工具（ffmpeg/ffprobe）来自安装包还是 PATH，缺了要能在日志里一眼看到。
    # 版本探测要开子进程，放线程里跑，不挡启动。
    try:
        await asyncio.to_thread(media_tools.warm)
        media_tools.log_status()
    except Exception as e:  # noqa: BLE001 - 诊断失败不该挡启动
        log.warning("media tools probe failed: %s", e)
    # 把已索引但未挂 system folder 的图按 watch_dirs 子目录挂上。
    # 这是一次性历史回填；之后由 indexer 自动维护。
    try:
        from pathlib import Path as _P
        from . import repository as _repo
        added = _repo.backfill_system_folders([_P(d) for d in cfg.watch_dirs])
        if added:
            log.info("backfilled %d images into system folders", added)
    except Exception as e:  # noqa: BLE001
        log.warning("backfill_system_folders failed: %s", e)
    if not cfg.watch_dirs:
        sample = data_dir() / "sample_images"
        sample.mkdir(parents=True, exist_ok=True)
        cfg.watch_dirs = [str(sample)]
        save_config(cfg)

    # 老库里视频的 ComfyUI 工作流是从容器元数据里补读出来的：一个文件一次 ffprobe，
    # 大库可能要几十秒，所以放后台任务，不挡启动；跑完发一次 image_indexed
    # 让前端把 has_workflow（缩略图上的 ComfyUI 按钮开关）刷出来。
    async def backfill_video_metadata_task() -> None:
        try:
            from . import repository as _repo
            updated = await asyncio.to_thread(_repo.backfill_video_metadata)
            if updated:
                log.info("backfilled ComfyUI metadata for %d videos", updated)
                await bus.publish({"type": "image_indexed", "id": 0})
        except Exception:  # noqa: BLE001
            log.exception("backfill_video_metadata failed")

    indexer = get_indexer()
    bus = get_bus()

    def _on_event(payload: dict) -> None:
        # 把 watchdog 线程的事件安全地切到 asyncio 循环
        try:
            loop = asyncio.get_running_loop()
            asyncio.run_coroutine_threadsafe(bus.publish(payload), loop)
        except RuntimeError:
            pass

    indexer.on_event = _on_event
    await indexer.start_watching(asyncio.get_running_loop())
    log.info("watching dirs: %s", cfg.watch_dirs)
    async def reconcile_loop():
        # 每 2 秒查一次反方向（库里有、盘上没了 → 删行）；顺带每 30 轮（约 1 分钟）
        # 补扫一次正方向（盘上有、库里没有 → 收进来）。后半件以前全项目没人做，
        # watchdog 事件一丢，新图就永久看不见（2026-11-24 少了 106 张）。
        sweep_every = 30
        tick = 0
        while True:
            try:
                await asyncio.to_thread(indexer.reconcile_missing)
                from . import texts
                if await asyncio.to_thread(texts.reconcile):
                    await bus.publish({'type': 'texts_changed'})
                tick += 1
                if tick >= sweep_every:
                    tick = 0
                    await asyncio.to_thread(indexer.sweep_new_files)
                # 监听健康闸：watchdog 的 emitter 会自己退出线程而 Observer 不报错，
                # 那条来源目录就此静默失联。每轮探一次，掉了就重建（Indexer.repair_watcher）。
                await asyncio.to_thread(indexer.repair_watcher)
            except Exception:
                log.exception("reconcile missing images failed")
            await asyncio.sleep(2)

    await asyncio.to_thread(indexer.reconcile_missing)
    # 开机先补一次：上次关软件之前生成的图，重开就该立刻看见，不用等一分钟。
    await asyncio.to_thread(indexer.sweep_new_files)
    reconcile_task = asyncio.create_task(reconcile_loop())
    video_meta_task = asyncio.create_task(backfill_video_metadata_task())

    async def resume_cloud_once():
        """启动时清点云端任务：能取回的立刻取回，还在跑的标成「待取回」。

        一条片子在云端要跑十分钟，用户中途关掉应用是很正常的事，而产物挂在会过期的
        签名链接上。不清点就是钱花了、东西没了、没人知道。
        """
        try:
            from . import clone_jobs
            result = await clone_jobs.resume_cloud_tasks()
            if result.get("recovered") or result.get("waiting"):
                log.info("cloud tasks resumed: %s", result)
                await bus.publish({"type": "cloud_tasks", **result})
        except Exception:  # noqa: BLE001 - 清点失败不该拖住启动
            log.exception("云端任务清点失败")

    cloud_task = asyncio.create_task(resume_cloud_once())
    try:
        yield
    finally:
        cloud_task.cancel()
        reconcile_task.cancel()
        video_meta_task.cancel()
        from contextlib import suppress
        with suppress(asyncio.CancelledError):
            await reconcile_task
        with suppress(asyncio.CancelledError):
            await video_meta_task
        with suppress(asyncio.CancelledError):
            await cloud_task
        indexer.shutdown()


from .version import VERSION
from .maintenance import WriteGateMiddleware, router as desktop_router

app = FastAPI(title="闪寻空间", version=VERSION, lifespan=lifespan)
app.add_middleware(WriteGateMiddleware)
app.include_router(desktop_router)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5173", "http://localhost:5173",
        "http://tauri.localhost", "https://tauri.localhost", "tauri://localhost",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


app.include_router(comfyui_route.router)
app.include_router(images_route.router)
app.include_router(items_route.router)
app.include_router(audio_route.router)
app.include_router(appearance_route.router)
app.include_router(clone_route.router)
app.include_router(folders_route.router)
app.include_router(tags_route.router)
app.include_router(settings_route.router)
app.include_router(reverse_prompts_route.router)
app.include_router(prompt_skills_route.router)
app.include_router(video_prompts_route.router)
app.include_router(videos_route.router)
app.include_router(texts_route.router)


# ---------- 静态资源 ----------



@app.get("/api/health")
async def health():
    """健康检查顺带报媒体工具状态。

    ffmpeg/ffprobe 缺失只会让「缩略图 + 视频提示词」静默变空，用户看不出原因，
    所以把工具来源和版本一起暴露出来，设置页与排障日志都能直接读到。
    """
    return {"status": "ok", "media_tools": media_tools.status()}


@app.websocket("/ws/events")
async def ws_events(ws: WebSocket):
    await ws.accept()
    queue = await get_bus().subscribe()
    log.info("ws connected: %s", ws.client)
    async def send_events():
        while True:
            payload = await queue.get()
            await ws.send_json(payload)

    async def wait_for_disconnect():
        while True:
            if (await ws.receive())["type"] == "websocket.disconnect":
                return

    tasks = [asyncio.create_task(send_events()), asyncio.create_task(wait_for_disconnect())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except WebSocketDisconnect:
        pass
    except Exception as e:  # noqa: BLE001
        log.warning("ws error: %s", e)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await get_bus().unsubscribe(queue)


# ---------- 前端构建产物（SPA fallback） ----------


_FRONTEND_INDEX: Path | None = None
if FRONTEND_DIST.exists():
    _FRONTEND_INDEX = FRONTEND_DIST / "index.html"
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")

# /logo.png 直返：dev 模式 vite 服 public/*，但 uvicorn 直跑场景（如指 8000 没用 vite）
# 这里把 logo 当成顶层静态资源，避免 SPA fallback 把 .png 当路由吃掉变 index.html。
PUBLIC_DIR = BASE_DIR.parent / "frontend" / "public"


@app.get("/logo.png")
def _serve_logo():
    p = PUBLIC_DIR / "logo.png"
    if not p.exists():
        return JSONResponse({"error": "logo not found"}, status_code=404)
    return FileResponse(p, headers={"Cache-Control": "public, max-age=86400"})


@app.get("/")
async def root():
    if _FRONTEND_INDEX and _FRONTEND_INDEX.exists():
        return FileResponse(_FRONTEND_INDEX)
    return JSONResponse({
        "name": "闪寻空间 API",
        "hint": "前端尚未构建。请在 frontend/ 执行 pnpm build。",
    })


@app.get("/{full_path:path}")
async def spa_fallback(full_path: str):
    if full_path.startswith("api/") or full_path.startswith("ws/"):
        return JSONResponse({"error": "not found"}, status_code=404)
    # 静态资源（frontend/public/*）优先于 SPA fallback
    pub = (PUBLIC_DIR / full_path).resolve()
    try:
        if pub.is_file() and pub.is_relative_to(PUBLIC_DIR.resolve()):
            return FileResponse(pub, headers={"Cache-Control": "public, max-age=86400"})
    except OSError:
        pass
    if _FRONTEND_INDEX and _FRONTEND_INDEX.exists():
        return FileResponse(_FRONTEND_INDEX)
    return JSONResponse({"error": "frontend not built"}, status_code=404)
