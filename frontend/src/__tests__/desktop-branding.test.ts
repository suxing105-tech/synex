import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");
const config = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));

describe("桌面品牌与窗口外壳底色", () => {
  it("桌面窗口使用可定高标题栏，并保留窗口缩放能力", () => {
    const main = config.app.windows.find((w: { label: string }) => w.label === "main");
    // 0.2.67 起不再在配置里写死 theme: "Dark"：外观可以跟随系统，写死就等于
    // 每次都先按深色建窗口、等网页报完才改，亮色那身每次开机闪一下深色。
    // 现在由 src-tauri/src/appearance.rs 在 setup 里按镜像文件设定，配置只留底色兜底。
    expect(main.theme).toBeUndefined();
    // 窗口底色必须等于 app 底色与启动页底色（含 index.html 预挂载壳），
    // 三处不同色就在「窗口亮起 → 启动页画出来」那一帧闪一下。见 boot-shell.test.ts。
    expect(main.backgroundColor).toBe("#0e0e10");
    expect(main.decorations).toBe(false);
    expect(main.resizable).toBe(true);
  });

  it("页面使用用户指定的原始 Logo", () => {
    const logo = readFileSync(resolve(root, "public/logo.png"));
    expect(createHash("sha256").update(logo).digest("hex")).toBe(
      "1d256ba212906831a8a54785168687562475a409ade4365faac8b24e9008d075",
    );
  });

  it("桌面和安装包均使用已生成的有效多尺寸 Windows 图标", () => {
    expect(config.bundle.icon).toContain("icons/icon.ico");
    expect(config.bundle.windows.nsis.installerIcon).toBe("icons/icon.ico");
    const icon = readFileSync(resolve(root, "src-tauri/icons/icon.ico"));
    expect(icon.readUInt16LE(0)).toBe(0);
    expect(icon.readUInt16LE(2)).toBe(1);
    expect(icon.readUInt16LE(4)).toBeGreaterThan(1);
    for (const [file, size] of [["32x32.png", 32], ["128x128.png", 128], ["128x128@2x.png", 256]] as const) {
      const png = readFileSync(resolve(root, "src-tauri/icons", file));
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
    }
  });
});
