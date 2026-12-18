/**
 * 设置面板：标题条右上的齿轮 → 在标题条**下方内嵌**弹出（不开独立窗口），里头是笔记正文字号、
 * 行高比与笔记区底色。
 *
 * 两条口径：
 * - 字号与行高比**一起**决定行高（`ROW_H` = 字号 × 行高比，缺省在 `features/settings/lineHeight.ts`）
 *   —— 所以镜像与 textarea 必须**同字号**，否则折行位置不同、手柄会系统性错位。这里照 `09` 的护栏
 *   口径再核对一次「镜像总高 ≈ textarea 内容高」；行高与两者的关系各有用例盯着，且都不断言绝对值。
 * - 六个偏好（字号 / 行高比 / 前景颜色 / 背景颜色 / 开机自启 / 全局热键 F9）都存在 WebView 的
 *   localStorage（与置顶同源），「颜色搭配推荐」不算偏好：它只是**批量写前景与背景**，当前选中项是算出来的。
 *   同一 worker 的其它 spec 共用这份
 *   profile，所以用例结束**必须复位**，否则会污染 09/10 的几何断言。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  LINE_BLUE,
  LINE_RED,
  backupPath,
  caretTo,
  editor as panelEditor,
  expectPersistedLines,
  panelRoot,
  rowHeight,
  seedLines,
  test,
} from "./e2e-helpers";
import { e2eLog } from "./e2e-logger";

const DEFAULT_SIZE = "14px";

/// 够长到会折行：字号一变折行位置就跟着变，正是"两边必须同源"的考验
const NOTE = [
  "短行",
  "这一行足够长，会在右边界折成好几行，用来验证字号变化后折行位置仍然与镜像一致——两边只要差一点，手柄就会系统性错位",
  "",
];

/**
 * 页内按 WCAG 相对亮度算「某元素的前景色 vs 整窗背景」的对比度（1:1 ~ 21:1）。
 *
 * 为什么要现算而不是比颜色字符串：判据是"看不看得见"，那就得算对比度 —— 浅色搭配下写死的
 * 近白色对浅底只有 1.1:1（白字白底），换个颜色值照样可能不够；算式写在这里，两条用例共用。
 */
async function contrastWithShell(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const shell = document.querySelector('[role="application"]');
    if (!el || !shell) return -1;
    // page.evaluate 的回调在浏览器里执行，拿不到模块作用域 —— helper 必须留在回调内
    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const luminance = (color: string) => {
      const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? [])
        .slice(0, 3)
        .map((value) => Number(value) / 255)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const fg = luminance(getComputedStyle(el).color);
    const bg = luminance(getComputedStyle(shell).backgroundColor);
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  }, selector);
}

const gear = (page: Page) => page.getByRole("button", { name: "设置" });
const panel = (page: Page) => page.getByRole("dialog", { name: "设置" });
const slider = (page: Page) => page.getByLabel("笔记字体大小");
const editor = (page: Page) => page.getByRole("textbox", { name: "笔记内容" });
const mirror = (page: Page) => page.locator("[data-mirror]");

/// 次级面板默认收起：展开并直接输入一段可辨识的内容（改 DOM 即改前端那份事实源）。
/// 保持展开 —— 收起后 textarea 消失，导入后的断言就读不到它了；展开态由 `afterEach`
/// 连偏好一起清掉（否则会跨轮次污染后面的用例）。
async function seedSecondary(page: Page, text: string): Promise<void> {
  // 次级面板只能点主栏右缘的圆把手打开（`Alt+S` 已改给星标）
  await page.getByRole("button", { name: "次级面板", exact: true }).click();
  const secondary = panelEditor(page, "secondary");
  await expect(secondary).toBeVisible();
  await secondary.fill(text);
}

test.describe("设置面板", () => {
  test.beforeEach(async ({ app, page }) => {
    await seedLines(app, page, NOTE);
  });

  // 同一 worker 的其它 spec 共用这份 WebView profile：偏好留在里面会污染 09/10 的几何与颜色断言，
  // 所以清 localStorage **并重载**。为什么不能只手改 CSS 变量：各偏好模块的 ref 只在模块加载时
  // 读一次，手改变量等于让"模块里的值"与"DOM 上的值"对不上 —— 之后再设回同一个值会被幂等判断
  // 吃掉（`setForegroundColor` 之类发现"没变"直接 return），测试里就出现"选了却没生效"的假象。
  test.afterEach(async ({ page }) => {
    await page.evaluate(() => {
      for (const key of [
        "dnote:font-size",
        "dnote:background-color",
        "dnote:background-alpha",
        "dnote:foreground-color",
        "dnote:line-height",
        "dnote:show-line-colors",
        "dnote:line-colors:main",
        "dnote:line-stars:main",
        "dnote:line-colors:secondary",
        "dnote:line-stars:secondary",
        "dnote:autostart",
        "dnote:always-on-top",
        // 次级面板这三个：备份用例要展开它才能断言两块面板，展开态（与两个宽度）留在
        // WebView profile 里会跨轮次污染别的用例（界面上多出一个 textarea → strict mode 必红）
        "dnote:secondary-panel",
        "dnote:secondary-panel-width",
        "dnote:main-panel-width",
      ]) {
        localStorage.removeItem(key);
      }
    });
    await page.reload(); // 重载后各模块按"没有偏好"重新初始化，变量与 ref 一起回默认
  });

  test("齿轮打开面板；点正文区 / Esc / 再点齿轮都能收起", async ({ page }) => {
    await expect(panel(page)).toHaveCount(0);

    await gear(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(gear(page)).toHaveAttribute("aria-expanded", "true");

    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);

    await gear(page).click();
    await expect(panel(page)).toBeVisible();
    // 标题条以下任意处 = 遮罩 → 收起（位置相对应用外壳，32px 高的标题条之下）
    await page.getByRole("application").click({ position: { x: 20, y: 60 } });
    await expect(panel(page)).toHaveCount(0);

    await gear(page).click();
    await expect(panel(page)).toBeVisible();
    await gear(page).click();
    await expect(panel(page)).toHaveCount(0);
  });

  test("改字号：正文与镜像同字号、折行仍一致，重载后记住", async ({ page }) => {
    await expect(editor(page)).toHaveCSS("font-size", DEFAULT_SIZE);

    await gear(page).click();
    await slider(page).fill("18");
    await expect(editor(page)).toHaveCSS("font-size", "18px");
    await expect(mirror(page)).toHaveCSS("font-size", "18px");

    // 折行仍要一致：字号是折行的输入之一，两边只差一点手柄就会错位
    const [mirrorH, areaH] = await Promise.all([
      mirror(page).evaluate((el) => el.scrollHeight),
      editor(page).evaluate((el) => (el as HTMLTextAreaElement).scrollHeight),
    ]);
    e2eLog.info("[settings] 18px 下镜像总高与 textarea 内容高", mirrorH, areaH);
    expect(Math.abs(mirrorH - areaH)).toBeLessThanOrEqual(1);

    await page.reload();
    await expect(editor(page)).toHaveCSS("font-size", "18px");
  });

  test("改底色：即时生效、重载后记住、可重置", async ({ page }) => {
    const shell = page.getByRole("application");
    await expect(shell).toHaveCSS("background-color", "rgb(15, 23, 42)"); // #0f172a

    await gear(page).click();
    await page.getByLabel("背景颜色").fill("#123456");
    // 即时生效：不重载就已经变了（原生取色器弹窗点不动，所以直接设值 + 触发 input）
    await expect(shell).toHaveCSS("background-color", "rgb(18, 52, 86)");

    await page.reload();
    await expect(shell).toHaveCSS("background-color", "rgb(18, 52, 86)"); // localStorage 记住了

    await gear(page).click();
    await page.getByRole("button", { name: "重置背景颜色" }).click();
    await expect(shell).toHaveCSS("background-color", "rgb(15, 23, 42)");
    await expect(page.getByRole("button", { name: "重置背景颜色" })).toHaveCount(0); // 已回默认 → 按钮收起

    // 背景透明度：整窗背景的 alpha（1 = 不透明）。0.6 时计算值就该带 alpha
    const alphaSlider = page.getByLabel("背景透明度", { exact: true });
    await alphaSlider.fill("0.6");
    await expect(shell).toHaveCSS("background-color", "rgba(15, 23, 42, 0.6)");

    await page.reload();
    await expect(shell).toHaveCSS("background-color", "rgba(15, 23, 42, 0.6)"); // localStorage 记住了

    await gear(page).click();
    await page.getByLabel("背景透明度", { exact: true }).fill("1");
    await expect(shell).toHaveCSS("background-color", "rgb(15, 23, 42)"); // 1 时不带 alpha
  });

  test("改前景：正文与镜像同源、左槽标记跟随、重载后记住、可重置", async ({ page, app }) => {
    // 长行要真折起来，才有续行箭头可比 —— "标记跟不跟前景"正是浅色搭配最容易翻车的地方
    await seedLines(app, page, ["基准行", "折行判定要用实测几何，".repeat(12), ""]);

    const editorColor = () => editor(page).evaluate((el) => getComputedStyle(el).color);
    const mirrorColor = () => mirror(page).evaluate((el) => getComputedStyle(el).color);

    expect(await editorColor()).toBe("rgb(148, 163, 184)"); // #94a3b8（默认「柔灰」的前景）
    expect(await mirrorColor()).toBe(await editorColor()); // 两边必须同源

    await gear(page).click();
    await page.getByLabel("前景颜色", { exact: true }).fill("#cbd5e1");
    // 即时生效：不重载就已经变了（原生取色器弹窗点不动，所以直接设值 + 触发 input）
    expect(await editorColor()).toBe("rgb(203, 213, 225)");
    expect(await mirrorColor()).toBe("rgb(203, 213, 225)");
    // 左槽的续行箭头与正文同色：它要是写死 slate-200，浅色搭配下会直接看不见
    await expect(page.locator("[data-continuation-arrow]").first()).toHaveCSS(
      "color",
      "rgb(203, 213, 225)",
    );

    await page.reload();
    expect(await editorColor()).toBe("rgb(203, 213, 225)"); // localStorage 记住了

    await gear(page).click();
    await page.getByRole("button", { name: "重置前景颜色" }).click();
    expect(await editorColor()).toBe("rgb(148, 163, 184)");
    await expect(page.getByRole("button", { name: "重置前景颜色" })).toHaveCount(0); // 已回默认 → 收起
  });

  test("颜色搭配推荐：下拉选一档同时改前景与背景，偏离后回到「自定义」，重载后记住", async ({
    page,
  }) => {
    const shell = page.getByRole("application");
    const editorColor = () => editor(page).evaluate((el) => getComputedStyle(el).color);
    const picker = page.getByLabel("颜色搭配推荐");

    await gear(page).click();
    await expect(picker).toHaveValue("柔灰"); // 默认那档就是当前值（下拉第一档 = 默认配色）

    // 每档用**它自己那套颜色**渲染（名字 + 字色 / 底色）
    const mung = page.locator('option[value="豆沙绿"]');
    await expect(mung).toHaveCSS("color", "rgb(43, 58, 47)"); // #2b3a2f
    await expect(mung).toHaveCSS("background-color", "rgb(199, 237, 204)"); // #c7edcc

    // 三个颜色项的顺序：搭配在最上面（下拉向下展开时下面留的空间最多）
    const rowOf = async (label: string) => {
      const box = await page.getByText(label, { exact: true }).boundingBox();
      if (!box) throw new Error(`取不到「${label}」的位置`);
      return box;
    };
    const [rowTheme, rowForeground, rowBackground, rowAlpha] = await Promise.all([
      rowOf("颜色搭配推荐"),
      rowOf("前景颜色"),
      rowOf("背景颜色"),
      rowOf("背景透明度"),
    ]);
    expect(rowTheme.y).toBeLessThan(rowForeground.y); // 搭配是组首
    expect(rowForeground.y).toBeLessThan(rowBackground.y);
    expect(rowBackground.y).toBeLessThan(rowAlpha.y); // 透明度紧接背景颜色

    // 触发器：文字与 ▾ 同中线（靠那个**显式** `<button>` 上的 flex 对齐）
    const trigger = page.locator("select.theme-select > button");
    await expect(trigger).toHaveCSS("display", "flex");
    await expect(trigger).toHaveCSS("align-items", "center");

    // 触发器落在面板上半部：向上让位，下面留出下拉空间
    const panelBox = await panel(page).boundingBox();
    const triggerBox = await picker.boundingBox();
    if (!panelBox || !triggerBox) throw new Error("取不到面板或触发器的位置");
    expect(triggerBox.y).toBeLessThan(panelBox.y + panelBox.height / 2);

    // 展开弹层（收起时选项量不到），核对"整行色块、四周无缝"
    await picker.click();
    await expect(mung).toHaveCSS("border-radius", "0px");
    await expect(mung).toHaveCSS("display", "flex");
    await expect(mung).toHaveCSS("align-items", "center");
    await expect(mung).toHaveCSS("min-height", "22px"); // 与面板其它行一致
    await expect(mung).toHaveCSS("padding-left", "8px");
    const [first, second] = await Promise.all([
      page.locator('option[value="柔灰"]').boundingBox(),
      page.locator('option[value="墨蓝"]').boundingBox(),
    ]);
    if (!first || !second) throw new Error("取不到选项的位置（弹层没展开？）");
    expect(Math.abs(first.y + first.height - second.y)).toBeLessThanOrEqual(1); // 行与行紧挨

    // 20 档都要翻得到：弹层能滚到底（加 `overflow` 类属性会吞掉滚动条）。
    // 末档滚进视野后必须落在窗口内 —— 滚不动它就还在窗口下方。
    const last = page.locator('option[value="樱粉"]');
    await last.scrollIntoViewIfNeeded();
    const lastBox = await last.boundingBox();
    if (!lastBox) throw new Error("取不到末档的位置");
    const innerHeight = await page.evaluate(() => window.innerHeight);
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(innerHeight + 1);

    // hover 只加描边：该档底与字不变（经典 <select> 守不住这条：平台弹层会被系统高亮盖掉颜色）
    await mung.hover();
    await expect(mung).toHaveCSS("color", "rgb(43, 58, 47)");
    await expect(mung).toHaveCSS("background-color", "rgb(199, 237, 204)");

    // hover = 实时预览：笔记区直接换成那一档（上面刚 hover 过），且**不落盘**
    await expect(shell).toHaveCSS("background-color", "rgb(199, 237, 204)"); // #c7edcc
    expect(await editorColor()).toBe("rgb(43, 58, 47)");
    expect(await page.evaluate(() => localStorage.getItem("dnote:background-color"))).toBeNull();

    // 指针移出控件 → 回到已提交的那两个颜色（预览只存在于 hover 期间）
    await page.mouse.move(20, 400);
    await expect(shell).toHaveCSS("background-color", "rgb(15, 23, 42)"); // #0f172a 默认
    expect(await editorColor()).toBe("rgb(148, 163, 184)"); // 默认「柔灰」前景

    // `Esc` 只收弹层，不该把整个设置面板也关掉
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeVisible();

    await picker.selectOption("豆沙绿");
    // 一个动作写两个偏好：前景与背景同时变
    expect(await editorColor()).toBe("rgb(43, 58, 47)");
    await expect(shell).toHaveCSS("background-color", "rgb(199, 237, 204)");
    await expect(picker).toHaveValue("豆沙绿");

    // 只改背景 → 不再等于任何一档 → 选中项回到「自定义」，前景没被动过
    // `exact`：默认是子串匹配，会把旁边的「重置背景颜色」也匹配上（strict mode 会直接报冲突）
    await page.getByLabel("背景颜色", { exact: true }).fill("#123456");
    await expect(picker).toHaveValue("");
    await expect(page.locator('option[value=""]')).toHaveText("自定义");
    expect(await editorColor()).toBe("rgb(43, 58, 47)");

    // 重载后两个颜色都还在：存下来的是**两个颜色偏好**，不是"当前搭配"
    await page.reload();
    await expect(shell).toHaveCSS("background-color", "rgb(18, 52, 86)");
    expect(await editorColor()).toBe("rgb(43, 58, 47)");
    await gear(page).click();
    await expect(picker).toHaveValue("");
  });

  test("浅色搭配下左槽标记仍看得见：续行箭头与底色的对比度 ≥ 3:1", async ({ page, app }) => {
    await seedLines(app, page, ["基准行", "折行判定要用实测几何，".repeat(12), ""]);

    await gear(page).click();
    await page.getByLabel("颜色搭配推荐").selectOption("冷白");

    // 箭头若还写死 slate-200，在这套浅色搭配下会变成"白字白底"（≈1.1:1），这条立刻红
    const ratio = await contrastWithShell(page, "[data-continuation-arrow]");
    e2eLog.info("[contrast]", JSON.stringify({ arrow: ratio }));
    expect(ratio).toBeGreaterThanOrEqual(3);
  });

  test("浅色搭配下标题条图标仍看得见：图钉跟随前景、与底色对比度 ≥ 3:1", async ({ page }) => {
    const pin = page.getByRole("button", { name: "置顶" });
    const editorColor = () => editor(page).evaluate((el) => getComputedStyle(el).color);

    await gear(page).click();
    await page.getByLabel("颜色搭配推荐").selectOption("冷白");

    // 标题条没有自己的底色（整窗都是笔记底色），所以浅色搭配下它也变浅了：
    // 图钉（置顶中）以前是写死的 slate-200 —— 白字浅底，≈1.1:1
    // 标题条按钮带 `transition`：换配色后颜色是**渐变的**，直接读会拿到上一档的中间色
    //（正文没有过渡，所以"图钉 != 正文"这种假象必须先等它落定）。`toHaveCSS` 会重试，正好当这个等待。
    // 这一条同时钉住的是"跟随前景"，而不只是"碰巧够亮"。
    await expect(pin).toHaveCSS("color", await editorColor());

    const ratio = await contrastWithShell(page, 'button[aria-label="置顶"]');
    e2eLog.info("[contrast]", JSON.stringify({ pin: ratio }));
    expect(ratio).toBeGreaterThanOrEqual(3);

    // 两个状态仍分得开：未置顶那档弱一档（弱化色）
    await pin.click();
    // 指针要**挪开**：未激活态带 `hover:text-[var(--note-fg)]`，指针停在按钮上时它会被顶成前景色，
    // 两个状态就分不出来了（第一版就是这么假红的）
    await page.mouse.move(20, 200);
    await expect
      .poll(async () => pin.evaluate((el) => getComputedStyle(el).color))
      .not.toBe(await editorColor());
    await pin.click(); // 还原置顶：别把状态留给后面的用例
    await expect(pin).toHaveAttribute("aria-pressed", "true");
  });

  // 这里只验「偏好 → 界面」这条链路：e2e 跑的是 dev 构建 + 无人值守，后端**不写注册表**
  //（见 `commands/autostart.rs`），所以机器状态不会被测试改到，判据也因此是确定的。
  test("开机自启：默认开，关掉后记住，再打开也记住", async ({ page }) => {
    const toggle = () => page.getByRole("switch", { name: "开机自启" });

    await gear(page).click();
    await expect(toggle()).toHaveAttribute("aria-checked", "true"); // 缺省 = 开

    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(await page.evaluate(() => localStorage.getItem("dnote:autostart"))).toBe("0");

    await page.reload();
    await gear(page).click();
    await expect(toggle()).toHaveAttribute("aria-checked", "false");

    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("dnote:autostart"))).toBe("1");
  });

  test("行高跟随字号按比例变化", async ({ page }) => {
    const atDefault = await rowHeight(page);

    await gear(page).click();
    await slider(page).fill("20");
    const atLarge = await rowHeight(page);

    // 不写死比例（那是 `NoteEditor.vue` 的调节点，谁都可以改）：只要求"跟着字号走、且近似成正比"，
    // 取整带来的误差留 5% 余量。
    expect(atLarge).toBeGreaterThan(atDefault);
    expect(Math.abs(atLarge / atDefault - 20 / 14)).toBeLessThan(0.05);
  });

  test("改行高比后：续行箭头仍逐个落在真实续行上（不出现幽灵箭头）", async ({ page, app }) => {
    // 现象：行高比一改，`boxes`（镜像行盒缓存）还是**旧行高**下测的，而 `rowSpan` 已经用**新行高** ——
    // 拿旧盒高除新行高会凭空算出折行，于是每个逻辑行都长出一个 `↳`，一串假换行符挂在正文下面。
    //
    // 判据不钉任何数字：**现场重测一次镜像**（绕开 app 那份缓存）算出每个逻辑行占几个视觉行、
    // 每个续行该落在哪，再与实际渲染的箭头逐一比对 —— 少一个、多一个、错位都红。
    // 夹具换成**真的会折行**的长行：否则等号两边都是空集，用例等于白过。
    await seedLines(app, page, ["基准行", "折行判定要用实测几何，".repeat(12), ""]);

    /// 读一次当前几何，返回「应有的箭头位置（相对镜像）」与「实际箭头位置（相对镜像）」
    const arrowPositions = async () => {
      const mirrorTop = await mirror(page).evaluate((el) => el.getBoundingClientRect().top);
      const boxes = await mirror(page).evaluate((el) => {
        const base = el.getBoundingClientRect().top;
        return Array.from(el.children, (child) => {
          const rect = child.getBoundingClientRect();
          return { top: rect.top - base, height: rect.height };
        });
      });
      // 第一个夹具行不折行 → 它的行盒高就是当前行高
      const rowH = boxes[0].height;
      const expected = boxes.flatMap((b) => {
        const rows = Math.max(1, Math.round(b.height / rowH));
        return Array.from({ length: rows - 1 }, (_, k) => b.top + (k + 1) * rowH);
      });
      // 箭头在**视口坐标**里，行盒是**相对镜像**的 —— 用同一个 base 换算，否则会差一个「镜像上沿」
      const actual = await page
        .locator("[data-continuation-arrow]")
        .evaluateAll(
          (els, base) => els.map((el) => el.getBoundingClientRect().top - base),
          mirrorTop,
        );
      return { rowH, expected, actual };
    };

    await gear(page).click();
    // 两个方向都试：压到最小（旧盒 > 新行高，会算出假折行）与放到最大（旧盒 < 新行高）
    for (const ratio of ["1", "2"]) {
      await page.getByLabel("笔记行高比").fill(ratio);
      const { rowH, expected, actual } = await arrowPositions();
      e2eLog.info("[arrow]", JSON.stringify({ ratio, rowH, expected, actual }));
      expect(expected.length).toBeGreaterThan(0); // 前提：长行确实折了，这条才有意义
      expect(actual.length).toBe(expected.length);
      actual.forEach((top, i) => expect(Math.abs(top - expected[i])).toBeLessThanOrEqual(1));
    }
  });

  test("行高比：拖滑块即时改变行高，与字号同构（无重置），重载后记住", async ({ page }) => {
    const atDefault = await rowHeight(page);

    await gear(page).click();
    const ratioSlider = page.getByLabel("笔记行高比");
    await ratioSlider.fill("2");
    expect(await rowHeight(page)).toBeGreaterThan(atDefault); // 即时生效

    // 与「字体大小」同构：这一行**没有**「重置」按钮（同组控件做法一致，见 design.md「设置面板」）
    await expect(page.getByRole("button", { name: "重置行高比" })).toHaveCount(0);

    // 偏好落盘：重载后停在同一个行高上。断的是「行高没变」而不是某个绝对值 ——
    // 缺省行高比是代码里的调节点，钉死数字会让人改比例时先红一遍。
    await ratioSlider.fill("1.2");
    const before = await rowHeight(page);
    await page.reload();
    await gear(page).click();
    await expect(page.getByLabel("笔记行高比")).toHaveValue("1.2");
    expect(await rowHeight(page)).toBe(before);
  });

  // ── 全量备份（导出 / 导入 zip：笔记 + 可见视觉信息）────────────────────────
  // e2e 点不到原生文件对话框：`launchApp` 注入了 `DNOTE_BACKUP_PATH`（实例数据目录里的一个 zip），
  // 导出写它、导入读它 —— 于是这两条覆盖的是「打包 → 解包 → 二次确认 → 落地」整条链路。

  test("全量备份：导出 → 改乱笔记与视觉 → 导入（确认）后全部还原", async ({ app, page }) => {
    const zip = backupPath(app);
    fs.rmSync(zip, { force: true }); // 同 worker 同序号复用目录：先清掉上一轮残留
    const mainText = NOTE.join("\n");
    const secondaryText = "次级面板的内容";
    await seedSecondary(page, secondaryText);

    // 预置星标 + 行颜色（两块面板各一份）
    await caretTo(page, 0, 0);
    await page.getByRole("button", { name: "星标当前行", exact: true }).click();
    await page.getByRole("button", { name: "红", exact: true }).click();
    await caretTo(page, 0, 0, "secondary");
    await page.getByRole("button", { name: "星标当前行", exact: true }).click();
    await page.getByRole("button", { name: "蓝", exact: true }).click();

    // 预置可见视觉偏好：字号 / 行高 / 前景 / 背景 / 透明度
    await gear(page).click();
    await slider(page).fill("18");
    await page.getByLabel("笔记行高比").fill("1.8");
    await page.getByLabel("前景颜色", { exact: true }).fill("#cbd5e1");
    await page.getByLabel("背景颜色", { exact: true }).fill("#123456");
    await page.getByLabel("背景透明度", { exact: true }).fill("0.6");

    // 导出：真的落盘一个 zip，状态行报出**绝对路径**（只给文件名没法定位）
    await page.getByRole("button", { name: "导出全量备份" }).click();
    await expect(panel(page).getByText(`已导出到 ${zip}`)).toBeVisible();
    expect(fs.existsSync(zip), "导出应真的落盘").toBe(true);
    expect(fs.statSync(zip).size, "导出的 zip 不该是空文件").toBeGreaterThan(0);

    // 改乱两块面板（先收起面板，贴近真实操作）
    await page.keyboard.press("Escape");
    await panelEditor(page).fill("被改乱的主面板");
    await panelEditor(page, "secondary").fill("被改乱的次级面板");
    await expectPersistedLines(app.dataDir, ["被改乱的主面板"]);
    await expectPersistedLines(app.dataDir, ["被改乱的次级面板"], "secondary");

    // 再把视觉状态改乱，并重载让各偏好模块从 localStorage 重新初始化
    await page.evaluate(() => {
      localStorage.setItem("dnote:font-size", "10");
      localStorage.setItem("dnote:line-height", "1");
      localStorage.setItem("dnote:foreground-color", "#000000");
      localStorage.setItem("dnote:background-color", "#abcdef");
      localStorage.setItem("dnote:background-alpha", "1");
      localStorage.setItem("dnote:show-line-colors", "0");
      localStorage.setItem("dnote:line-colors:main", JSON.stringify(["#16a34a"]));
      localStorage.setItem("dnote:line-stars:main", JSON.stringify([false]));
      localStorage.setItem("dnote:line-colors:secondary", JSON.stringify([]));
      localStorage.setItem("dnote:line-stars:secondary", JSON.stringify([false]));
    });
    await page.reload();
    await expect(panelEditor(page)).toHaveCSS("font-size", "10px");
    await expect(page.getByRole("application")).toHaveCSS("background-color", "rgb(171, 205, 239)");
    await expect(page.getByRole("button", { name: "行颜色显示", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(panelRoot(page, "main").locator('[data-line-color-underline="0"]')).toHaveCount(0);

    // 导入 → 取消：一个字节都不该动
    await gear(page).click();
    const confirm = page.getByRole("alertdialog", { name: "导入确认" });
    await page.getByRole("button", { name: "导入全量备份" }).click();
    await expect(confirm, "导入前必须二次确认").toBeVisible();

    // 模态必须压住那颗"切换次级面板"的圆把手：它自己 z-40（有意在设置/帮助面板之上），
    // 所以确认框不能只跟面板同档 —— 判据是"点把手中心时命中的是谁"，不认 class、不钉 z 数值
    const handleBox = (await page
      .getByRole("button", { name: "次级面板", exact: true })
      .boundingBox())!;
    const overHandle = await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return el !== null && el.closest('[aria-label="次级面板"]') !== null;
      },
      { x: handleBox.x + handleBox.width / 2, y: handleBox.y + handleBox.height / 2 },
    );
    expect(overHandle, "确认框必须压住切换按钮（按钮 z 低于对话框）").toBe(false);

    await page.getByRole("button", { name: "取消导入" }).click();
    await expect(confirm).toHaveCount(0);
    expect(await panelEditor(page).inputValue()).toBe("被改乱的主面板");
    await expect(panelEditor(page)).toHaveCSS("font-size", "10px");

    // 导入 → 确认：两块面板的笔记与可见视觉信息都还原成导出那一刻
    await page.getByRole("button", { name: "导入全量备份" }).click();
    await expect(confirm).toBeVisible();
    await page.getByRole("button", { name: "确认导入" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(panel(page).getByText("已导入")).toBeVisible();
    expect(await panelEditor(page).inputValue()).toBe(mainText);
    expect(await panelEditor(page, "secondary").inputValue()).toBe(secondaryText);

    await expect(panelEditor(page)).toHaveCSS("font-size", "18px");
    await expect(panelEditor(page)).toHaveCSS("color", "rgb(203, 213, 225)");
    await expect(page.getByRole("application")).toHaveCSS(
      "background-color",
      "rgba(18, 52, 86, 0.6)",
    );
    expect(await rowHeight(page)).toBe(Math.round(18 * 1.8));
    await expect(page.getByRole("button", { name: "行颜色显示", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const mainUnderline = panelRoot(page, "main").locator('[data-line-color-underline="0"]');
    await expect(mainUnderline).toHaveCount(1);
    expect(await mainUnderline.getAttribute("style")).toContain(LINE_RED);
    await expect(panelRoot(page, "main").locator('[data-line-star="0"]')).toHaveCount(1);
    const secondaryUnderline = panelRoot(page, "secondary").locator(
      '[data-line-color-underline="0"]',
    );
    await expect(secondaryUnderline).toHaveCount(1);
    expect(await secondaryUnderline.getAttribute("style")).toContain(LINE_BLUE);
    await expect(panelRoot(page, "secondary").locator('[data-line-star="0"]')).toHaveCount(1);
  });

  test("全量备份：文件不存在 / 不是 zip 时报错，且不动笔记", async ({ app, page }) => {
    const zip = backupPath(app);
    await gear(page).click();
    const trigger = () => page.getByRole("button", { name: "导入全量备份" });

    // 文件不存在
    fs.rmSync(zip, { force: true });
    await trigger().click();
    await expect(panel(page).getByText(/备份文件读写失败/)).toBeVisible();

    // 存在但不是 zip
    fs.writeFileSync(zip, "这不是一个 zip");
    await trigger().click();
    await expect(panel(page).getByText(/不是有效的 zip/)).toBeVisible();

    // 是合法 zip、也装着两个同名 txt，但没有清单：仍必须拒绝
    //（只认 dnote 导出的包 —— 任意两个 txt 无从判断哪份是主、哪份是次级）。
    // 用 PowerShell 现压一个，正好覆盖「用户自己压的包」这条路。
    const bare = path.join(app.dataDir, "bare-notes");
    fs.mkdirSync(bare, { recursive: true });
    fs.writeFileSync(path.join(bare, "dnote.txt"), "甲\n");
    fs.writeFileSync(path.join(bare, "dnote-secondary.txt"), "乙\n");
    execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Compress-Archive -Path "${bare}\\*" -DestinationPath "${zip}" -Force`,
      ],
      { encoding: "utf8" },
    );
    await trigger().click();
    await expect(panel(page).getByText(/不是 dnote 的笔记备份/)).toBeVisible();

    // 三条失败都不该动笔记，也不该弹确认框
    await expect(page.getByRole("alertdialog", { name: "导入确认" })).toHaveCount(0);
    expect(await panelEditor(page).inputValue()).toBe(NOTE.join("\n"));
  });
});
