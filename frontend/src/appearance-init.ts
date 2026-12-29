/**
 * 首帧的入口：index.html 里排在 main.ts 之前的那颗外链 module 脚本。
 *
 * 它只有一行 import —— 全部逻辑在 lib/appearance-runtime.ts。单独开这一个文件是因为
 * Vite 会按 index.html 里的 module 脚本各出一个入口 chunk：这行 import 决定了这个 chunk
 * 的依赖只有「颜色纯算 + 一次 Tauri 探测」，不含 svelte。真身跑进 main 那个大 chunk 的话,
 * 颜色就要等整个 bundle 解析完才写得上，亮色主题每次开机都先闪一屏深色。
 */
import "./lib/appearance-runtime";
