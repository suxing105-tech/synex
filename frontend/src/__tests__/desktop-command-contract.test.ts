import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 前端 ↔ 原生外壳的命令名对账（0.2.67 外观功能收尾补的闸）。
 *
 * 为什么要这道闸：vitest 里 `window.__TAURI__` 是假的（`__TAURI_INTERNALS__.invoke` 也是），
 * 名字写错、Rust 那边改了名，前端只会走进 `catch` 静默退回默认值 —— 屏幕不会报错，
 * 测试也不会红，用户看到的是「跟随系统没反应」「选字体点了没窗口」。这类脱节只有拿
 * 两边的源文件对账才抓得住：JS 这一侧扫命令名字面量，Rust 那一侧读 generate_handler 名单。
 *
 * 顺带说清一个坑：安装包里的 exe 拿二进制扫是扫不出来的 —— 命令名在 MSVC 的串池里被
 * 前缀折叠过，`F:\闪寻空间` 那份一直在用的正式版里连 `select_workflow_json` 都扫不到，
 * 所以别拿「二进制里搜不到」当「没注册」的证据，判据只有源文件这一份。
 */

/** Rust 那边 `updateAction` 这类转发：名字在 JS 侧是变量，字面量在调用点上，得一起认。 */
const PASS_THROUGH = ["invoke", "updateAction"];

function collectInvoked(): Map<string, string> {
  const found = new Map<string, string>();
  const pattern = new RegExp(
    `\\b(?:${PASS_THROUGH.join("|")})\\s*(?:<[^()]*>)?\\s*\\(\\s*["'\`]([a-z0-9_]+)["'\`]`,
    "g",
  );
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__") continue;
        walk(full);
        continue;
      }
      if (!/\.(ts|svelte)$/.test(entry.name)) continue;
      const text = readFileSync(full, "utf8");
      pattern.lastIndex = 0;
      let hit: RegExpExecArray | null;
      while ((hit = pattern.exec(text))) {
        if (!found.has(hit[1])) found.set(hit[1], full.replace(/\\/g, "/"));
      }
    }
  };
  walk("src");
  return found;
}

/** lib.rs 里 `invoke_handler(tauri::generate_handler![ ... ])` 那一串 `模块::命令名,`。 */
function registeredCommands(): Set<string> {
  const lib = readFileSync(join("src-tauri", "src", "lib.rs"), "utf8");
  const start = lib.indexOf("generate_handler![");
  expect(start, "src-tauri/src/lib.rs 里找不到 generate_handler! 名单").toBeGreaterThan(-1);
  const block = lib.slice(start, lib.indexOf("])", start));
  return new Set([...block.matchAll(/([a-z0-9_]+)::([a-z0-9_]+)\s*,/g)].map((m) => m[2]));
}

describe("前端叫的原生命令与 Rust 注册的名单", () => {
  const invoked = collectInvoked();
  const registered = registeredCommands();

  it("扫描器不许静默空转：两边都得真的读到东西", () => {
    // 名单只剩个位数就说明读取方式脱了（改了文件名、改了宏写法），此时「全对」是假的
    expect(invoked.size, "前端只扫到 " + invoked.size + " 颗命令名，扫描口径大概率脱了").toBeGreaterThan(10);
    expect(registered.size).toBeGreaterThan(10);
  });

  it("前端叫出去的每一颗都在 Rust 名单里（拼错名字在测试里永远不会响）", () => {
    const stray = [...invoked.keys()]
      .filter((name) => !registered.has(name))
      .map((name) => `${name} <- ${invoked.get(name)}`);
    expect(stray, "前端调了没注册的命令，真机上当场 reject 被 catch 吞掉:\n" + stray.join("\n")).toEqual([]);
  });

  it("Rust 注册的每一颗前端都叫得到（挂了没人用的命令 = 两端已经脱节）", () => {
    const dead = [...registered].filter((name) => !invoked.has(name));
    expect(dead, "这些命令注册了却没人叫，要么改名脱节要么该删:\n" + dead.join("\n")).toEqual([]);
  });

  it("外观功能的三颗原生通道都在名单里", () => {
    // 少一颗的后果各不同，都不报错：探测不到就停在缓存那一身（跟随系统失效）、
    // 推不出去就标题栏/任务栏不跟着翻面、选不了文件就是「选界面字体」点了没反应。
    for (const name of ["system_color_scheme", "set_native_appearance", "select_font_file"]) {
      expect(registered.has(name), `Rust 没注册 ${name}`).toBe(true);
      expect(invoked.has(name), `前端没人叫 ${name}`).toBe(true);
    }
    // 外观那两颗必须留在 system-scheme.ts 里：挪进组件就有了第二个入口，
    // 首帧那颗运行期脚本反而可能落不到它们。
    expect(invoked.get("system_color_scheme")).toMatch(/lib\/system-scheme\.ts$/);
    expect(invoked.get("set_native_appearance")).toMatch(/lib\/system-scheme\.ts$/);
  });

  it("Rust 侧函数名与注册模块对得上（改名只改一边就是空气）", () => {
    const lib = readFileSync(join("src-tauri", "src", "lib.rs"), "utf8");
    const block = lib.slice(lib.indexOf("generate_handler!["));
    const pairs = [...block.matchAll(/^\s*([a-z0-9_]+)::([a-z0-9_]+),/gm)].map((m) => ({
      module: m[1],
      name: m[2],
    }));
    expect(pairs.length).toBeGreaterThan(10);
    for (const { module, name } of pairs) {
      const file = join("src-tauri", "src", `${module}.rs`);
      let text = "";
      try {
        text = readFileSync(file, "utf8");
      } catch {
        // 允许 module 是子目录写法（现状没有）；真的读不到时下面那条断言会点名它
        expect(statSync(join("src-tauri", "src", module)).isDirectory(), `读不到 ${file}`).toBe(true);
        text = readFileSync(join("src-tauri", "src", module, "mod.rs"), "utf8");
      }
      expect(
        new RegExp(`fn\\s+${name}\\s*\\(`).test(text),
        `${module}.rs 里没有 fn ${name}()，但 lib.rs 注册了它`,
      ).toBe(true);
    }
  });
});