import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// 首帧预挂载壳：窗口亮起到 Svelte 挂载之间那段「只有标题栏的空窗口」由它补。
//
// 三条必须钉住的约束：
// 1) 不能有内联脚本 —— CSP 是 script-src 'self'，写了就是静默失效（壳永远留在页面上），
//    所以移除动作在 bundle 里的 main.ts 做。
// 2) 底色在交接的三处同值（预挂载壳 / SplashOverlay / tauri 窗口 backgroundColor），
//    不同色就在交接那一帧闪一下。0.2.67 起这处要有两身：浅色主题的窗口不再从深色起，
//    壳有自己那一身渐变，而启动页走 token —— 三处拿 app.css 的墨阶对账，见下面那条用例。
// 3) 移除必须发生在 mount() 之后：mount 是同步的，同帧交接才不留空白。

const html = readFileSync(resolve("index.html"), "utf8");
const main = readFileSync(resolve("src/main.ts"), "utf8");
const overlay = readFileSync(resolve("src/components/SplashOverlay.svelte"), "utf8");
const conf = JSON.parse(readFileSync(resolve("src-tauri/tauri.conf.json"), "utf8"));

describe("首帧预挂载壳", () => {
  it("index.html 提供 #boot-shell，且只有外链脚本", () => {
    expect(html).toContain('id="boot-shell"');
    expect(html).toContain("<style>");
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/);
    expect(html).toMatch(/<script type="module" src="\/src\/main\.ts"><\/script>/);
    // 两个入口，一个都不许多：多一个外链脚本就多一次阻塞首帧的请求
    expect(html.match(/<script type="module"/g)).toHaveLength(2);
  });

  it("外观脚本排在 main.ts 之前，且也是外链", () => {
    // 顺序就是这条功能的成败：晚一步写 <html>，亮色主题就先闪一屏深色。
    const init = html.indexOf('<script type="module" src="/src/appearance-init.ts"></script>');
    const main = html.indexOf('<script type="module" src="/src/main.ts"></script>');
    expect(init, "index.html 里没有 appearance-init 这颗外链脚本").toBeGreaterThan(0);
    expect(init, "外观脚本必须在 main.ts 之前").toBeLessThan(main);
  });

  it("亮色主题有自己那一身预挂载壳", () => {
    // 首帧那一段比 app.css 先生效，:root 的 token 还读不到，只能写死字面值 ——
    // 这条断言是这段字面值唯一的入口，多写一处（比如给别的元素配亮色）就该被看见。
    const light = html.match(/:root\[data-theme="light"\] #boot-shell \{[\s\S]*?\}/);
    expect(light, "找不到亮色那一身的 #boot-shell 样式").toBeTruthy();
    expect(light![0]).toContain("#ffffff");
    expect(html.match(/:root\[data-theme="light"\] #boot-shell/g)).toHaveLength(1);
  });

  it("壳在 #app 之外，不会被 Svelte 挂载吃掉", () => {
    expect(html.indexOf('id="app"')).toBeLessThan(html.indexOf('id="boot-shell"'));
  });

  it("底色三停在两身各自同值，交接不闪色", () => {
    // 真源是 app.css 的墨阶：启动页整条渐变走 token，而壳比 app.css 先生效、只能写字面值。
    // 所以拿 token 去对壳的字面值 —— 改任意一头（换 token 值 / 改壳的字面值 / 换启动页的档位）都会在这儿红。
    const appCss = readFileSync(resolve("src/app.css"), "utf8");
    const root = appCss.slice(appCss.indexOf(":root {"), appCss.indexOf("\nhtml,"));
    const atLight = root.search(/\[data-theme=["']?light/);
    const seg = (from: number, to: number) => root.slice(from, to);
    const STOPS = ["--ink-2", "--ink-1", "--ink-0"];
    const stops = (body: string) =>
      STOPS.map((n) => {
        // 不用 new RegExp 拼：字符串里的 \s 要再逃一层，上一版就是这么把它逃成了字面 s，正则当场失配
        const line = body.split("\n").find((s) => s.trim().startsWith(n + ":"));
        const m = line ? /:\s*(#[0-9a-fA-F]{6})/.exec(line) : undefined;
        return m ? m[1] : "<缺>";
      });
    const d = stops(seg(0, atLight));
    const l = stops(seg(atLight, root.length));
    expect(d.every((h) => /^#[0-9a-f]{6}$/.test(h)), "app.css 深色身没读到那三停墨阶: " + d.join(",")).toBe(true);
    expect(l.every((h) => /^#[0-9a-f]{6}$/.test(h)), "app.css 浅色身没读到那三停墨阶: " + l.join(",")).toBe(true);
    // 窗口是按出厂底色建的，主题要等 appearance.rs 起来才刷，所以它对齐的是深色身最外停
    expect(conf.app.windows[0].backgroundColor).toBe(d[2]);
    const shellBlock = html.match(/#boot-shell \{[\s\S]*?\}/);
    expect(shellBlock, "找不到 #boot-shell 样式块").toBeTruthy();
    expect(d.map((h) => h + " 0%"), "深色身的壳最外停不是 ink-0").toContain(d[0] + " 0%");
    for (const [i, h] of d.entries())
      expect(shellBlock![0], `深色身的壳第 ${i + 1} 停应当是 ${h}（app.css 的 ${STOPS[i]}）`).toContain(h);
    const light = html.match(/:root\[data-theme="light"\] #boot-shell \{[\s\S]*?\}/);
    expect(light, "找不到亮色那一身的 #boot-shell 样式").toBeTruthy();
    for (const [i, h] of l.entries())
      expect(light![0], `浅色身的壳第 ${i + 1} 停应当是 ${h}（app.css 的 ${STOPS[i]}）`).toContain(h);
    // 启动页挂载时 app.css 已经在了，它必须引 token —— 写字面值就等于又造一份会漂移的真源
    const overlayBlock = overlay.match(/\.splash-overlay \{[\s\S]*?\}/);
    expect(overlayBlock, "找不到 .splash-overlay 样式块").toBeTruthy();
    const grad = overlayBlock![0].match(/radial-gradient\(ellipse[^;]*;/);
    expect(grad, "启动页没有那条底色渐变").toBeTruthy();
    expect(grad![0]).toContain("var(--ink-2) 0%");
    expect(grad![0]).toContain("var(--ink-1) 42%");
    expect(grad![0]).toContain("var(--ink-0) 78%");
    expect(grad![0], "启动页底色又写回字面值了").not.toMatch(/#[0-9a-fA-F]{6}/);
  });

  it("壳只铺底色：字标与地标线都归启动页，交接那一帧不重演点亮", () => {
    const shell = html.match(/<div id="boot-shell"[\s\S]*?<\/style>/);
    expect(shell, "找不到 #boot-shell 块").toBeTruthy();
    expect(shell![0], "壳里摆静止 logo 会先亮再消失，再被启动页重新点亮一次").not.toContain("logo.png");
    expect(shell![0], "同理：静止地标线也一样会被启动页重演").not.toMatch(/boot-rule/);
  });

  it("启动页容器不做整层淡入：淡入等于把底下的真实界面透出来闪一下", () => {
    const overlayBlock = overlay.match(/\.splash-overlay \{[\s\S]*?\}/);
    expect(overlayBlock, "找不到 .splash-overlay 样式块").toBeTruthy();
    expect(overlayBlock![0]).not.toMatch(/animation:/);
    expect(overlay).not.toMatch(/@keyframes splash-fade-in/);
    // 收场那条淡出是另一回事：它演的是「遮罩撤走」，底下已经是铺好的界面
    expect(overlay).toMatch(/\.is-leaving \{[\s\S]{0,120}animation: splash-fade-out/);
  });

  it("main.ts 在 mount(App) 之后同步移除壳", () => {
    expect(main).toMatch(/mount\(\s*App\s*,[\s\S]*?getElementById\("boot-shell"\)\?\.remove\(\)/);
  });
});
