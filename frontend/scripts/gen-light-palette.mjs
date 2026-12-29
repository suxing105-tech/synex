/**
 * 生成 app.css 里那段静态浅色调色板：node scripts/gen-light-palette.mjs [--check]
 *
 * 为什么要生成而不是手写：浅色那 40 多个值全部是 lib/appearance.ts 的派生公式算出来的
 * （墨阶混合、文本档位的对比度回退、亮色下海拔换成压黑）。手抄一份进 CSS，
 * 下次动公式就是两边脱节 —— 而且是静默脱节：运行期内联变量会盖住 CSS，
 * 只有「JS 还没来得及写」那一帧才露出旧值。
 *
 * 改了预设种子或派生公式 → 重跑这个脚本；design-tokens.test.ts 会拿派生结果
 * 和 CSS 里这一段对账，不一致直接红。
 *
 * --check：只报告不一致，不写文件（CI/门禁想单独查的时候用）。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..", "src");
const appCssPath = join(srcRoot, "app.css");
const BEGIN = "/* APPEARANCE-LIGHT-PALETTE:BEGIN */";
const END = "/* APPEARANCE-LIGHT-PALETTE:END */";

const tsSource = readFileSync(join(srcRoot, "lib", "appearance.ts"), "utf8");
const js = ts.transpileModule(tsSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const appearance = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));

const tokens = appearance.deriveTokens(appearance.defaultLightSeeds, "light", false);
const lines = Object.entries(tokens).map(([name, value]) => "  " + name + ": " + value + ";");
const block = [
  BEGIN,
  "  /* 这一段是生成物：种子取 lib/appearance.ts 的默认预设（浅色那一身），其余全部由派生公式算出来。",
  "     改公式或改预设种子后重跑 node scripts/gen-light-palette.mjs，别在这儿手改。",
  "     它的用处是「脚本还没跑起来」那一帧的底色：正常情况下内联变量会盖住它。 */",
  ...lines,
  END,
].join("\n");

const css = readFileSync(appCssPath, "utf8");
const from = css.indexOf(BEGIN);
const to = css.indexOf(END);
if (from < 0 || to < 0) {
  console.error("app.css 里找不到 APPEARANCE-LIGHT-PALETTE 的起止标记，先把手工那一段贴进去。");
  process.exit(1);
}
const current = css.slice(from, to + END.length);
if (current === block) {
  console.log("app.css 的浅色调色板与派生结果一致（" + lines.length + " 条）");
} else if (process.argv.includes("--check")) {
  console.error("app.css 的浅色调色板已经落后于 lib/appearance.ts，请重跑 gen-light-palette.mjs");
  process.exit(1);
} else {
  writeFileSync(appCssPath, css.slice(0, from) + block + css.slice(to + END.length), "utf8");
  console.log("已重写 app.css 的浅色调色板（" + lines.length + " 条）");
}
