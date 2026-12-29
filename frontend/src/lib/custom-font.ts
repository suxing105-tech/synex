/**
 * 自定义界面字体：把后端存着的那份文件挂进浏览器的字体栈（0.2.67 外观）。
 *
 * 为什么不用 @font-face 写死在 app.css 里：那份文件是用户自己挑的，地址要等到
 * 读回他的配置才知道。FontFace 构造器就是为这种「运行期才知道的一套字」准备的，
 * 而且它加载失败会 reject，比 @font-face 静默不回声好收拾。
 *
 * 为什么走后端地址而不是把字节读进内存再 new FontFace(buffer)：字节几 MB 起步，
 * 从磁盘搬到 WebView 再搬回字体栈，中间那份拷贝没人需要；而后端那个地址的 id 就是
 * 内容哈希，可以挂 immutable 缓存，第二次启动直接命中 HTTP 缓存，一个字节都不用重传。
 *
 * 全站只允许同时挂一份：family 名固定是 CUSTOM_FONT_FAMILY，换字体必须先撤旧的。
 * 两份同名 family 同时在册时，浏览器按加入顺序挑，用户换完字体看到的还是上一套——
 * 这种「设置里换了、屏幕上没换」的错最难自己发现，所以这里不给他并存的机会。
 */
import { appearanceApi } from "./api";
import { CUSTOM_FONT_FAMILY, type CustomFontRef } from "./appearance";

let current: { id: string; face: FontFace } | null = null;

/** 当前在册的那一份的 id，没挂就是 null。给测试和设置页看状态用。 */
export function loadedFontId(): string | null {
  return current?.id ?? null;
}

/** 把挂着的那一份从字体栈里撤掉。撤不干净（环境不支持）也当撤了：调用方要的是「不再用它」。 */
export function dropCustomFont(): void {
  const held = current;
  current = null;
  if (!held) return;
  try {
    document.fonts?.delete(held.face);
  } catch {
    /* 撤销失败没有可恢复的动作，而且调用方紧接着就不引它了 */
  }
}

/**
 * 让这一份字体生效。已经在册就直接返回，不重复挂（重画一次界面不该重下一份字体）。
 *
 * 加载失败一定 reject，并且当场把挂上去的那半份撤干净：留着一条永远加载不出来的
 * FontFace，等于让 <html> 上的 --font-custom 指着一个不存在的 family，
 * 屏幕上悄悄退回默认栈、设置页却还写着「已启用 xxx」。调用方（appearance-runtime）
 * 收到 reject 后会把配置里的字体撤掉，让屏幕和设置页重新说同一句话。
 */
export async function ensureCustomFont(ref: CustomFontRef): Promise<void> {
  if (current?.id === ref.id) return;
  dropCustomFont();
  if (typeof FontFace === "undefined" || !document.fonts) {
    throw new Error("当前环境不支持加载本地字体");
  }
  const face = new FontFace(CUSTOM_FONT_FAMILY, `url("${appearanceApi.fontUrl(ref.id)}")`);
  document.fonts.add(face);
  current = { id: ref.id, face };
  try {
    await face.load();
  } catch (error) {
    // 只撤自己这一份。等的时候用户可能已经换成了另一份：那时 current 是新的那份，
    // 无条件 drop 会把刚挂好的它一起撤走 —— 屏幕上没有、设置页还写着已启用，
    // 正是这个模块存在的理由被自己推翻。比 id 才撤。
    if (current?.id === ref.id) dropCustomFont();
    throw error;
  }
}