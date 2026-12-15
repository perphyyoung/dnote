/**
 * 应用内快捷键：Ctrl+D 删除当前行、Alt+↑/↓ 上下移动当前行。
 *
 * 键位与边界见 `design.md` 快捷键节。这里钉四件事：改文本、落盘、**光标落点**，
 * 以及最后一条 —— **Ctrl+Z 能把这一笔撤回**。最后那条是「走 `document.execCommand`
 * 保住浏览器原生撤销栈」这条实现路线的判据：哪天实现退回直接改 value，它立刻会红。
 */
import { expect } from "@playwright/test";
import {
  caretPosition,
  caretTo,
  editorText,
  expectPersistedLines,
  seedLines,
  selection,
  test,
} from "./e2e-helpers";
import { e2eLog } from "./e2e-logger";

const LINES = ["第一行", "第二行", "第三行"];

test.describe("编辑器快捷键", () => {
  // 同文件的用例共用一个实例与数据目录，每个用例先把数据复位到已知的三行
  test.beforeEach(async ({ app, page }) => {
    await seedLines(app, page, LINES);
  });

  test("Ctrl+D 删除光标所在行，光标落到顶上来的那一行行首", async ({ page, app }) => {
    await caretTo(page, 1, 2); // 光标在第二行中间
    await page.keyboard.press("Control+d");

    const text = await editorText(page);
    e2eLog.info("[shortcut] Ctrl+D 之后", text);

    expect(text).toBe("第一行\n第三行");
    expect(await caretPosition(page)).toBe(4); // "第一行\n" 之后 = 第三行行首
    await expectPersistedLines(app.dataDir, ["第一行", "第三行"]);
  });

  test("Ctrl+D 在末行：删掉它并把光标收到上一行行尾", async ({ page, app }) => {
    await caretTo(page, 2, 1);
    await page.keyboard.press("Control+d");

    expect(await editorText(page)).toBe("第一行\n第二行");
    expect(await caretPosition(page)).toBe(7); // "第一行\n第二行" 的末尾
    await expectPersistedLines(app.dataDir, ["第一行", "第二行"]);
  });

  test("整篇只剩一行时 Ctrl+D 退化为清空", async ({ page, app }) => {
    await seedLines(app, page, ["只有这一行"]);
    await caretTo(page, 0, 2);
    await page.keyboard.press("Control+d");

    expect(await editorText(page)).toBe("");
    await expectPersistedLines(app.dataDir, [""]);
  });

  test("Alt+↓ / Alt+↑ 各换一行，光标跟着这一行走且列不变", async ({ page, app }) => {
    await caretTo(page, 0, 2); // 第一行第 2 列
    await page.keyboard.press("Alt+ArrowDown");

    const moved = await editorText(page);
    e2eLog.info("[shortcut] Alt+↓ 之后", moved);

    expect(moved).toBe("第二行\n第一行\n第三行");
    expect(await caretPosition(page)).toBe(6); // "第二行\n" 之后 + 2 列
    await expectPersistedLines(app.dataDir, ["第二行", "第一行", "第三行"]);

    await page.keyboard.press("Alt+ArrowUp");
    expect(await editorText(page)).toBe(LINES.join("\n"));
    expect(await caretPosition(page)).toBe(2); // 回到第一行第 2 列
  });

  test("首行 Alt+↑ / 末行 Alt+↓ 都不动", async ({ page }) => {
    await caretTo(page, 0, 1);
    await page.keyboard.press("Alt+ArrowUp");
    expect(await editorText(page)).toBe(LINES.join("\n"));

    await caretTo(page, 2, 1);
    await page.keyboard.press("Alt+ArrowDown");
    expect(await editorText(page)).toBe(LINES.join("\n"));
  });

  test("Alt+S 翻转光标行的星标：不改文本，多余修饰符不命中", async ({ page }) => {
    await caretTo(page, 1, 0);
    const star = page.locator('[data-line-star="1"]');

    await page.keyboard.press("Alt+s");
    await expect(star).toHaveCount(1);
    expect(await editorText(page)).toBe(LINES.join("\n"));

    await page.keyboard.press("Alt+s");
    await expect(star).toHaveCount(0);

    // 严格修饰符：多按 Ctrl / Shift 都不该星标（`!ctrlKey` 同时挡住 AltGr+S）
    for (const key of ["Control+Alt+s", "Shift+Alt+s"]) {
      await page.keyboard.press(key);
      await expect(star, `${key} 不该星标`).toHaveCount(0);
    }
  });

  test("多了修饰符不命中：Ctrl+Alt+D / Ctrl+Shift+D 不删行，Ctrl+Alt+↓ 不移行", async ({
    page,
    app,
  }) => {
    // 键位是 `Ctrl+D` 与 `Alt+↑/↓` —— 多按任何修饰符都不该命中（严格修饰符，见 design.md 快捷键节）。
    // 那个 `!e.altKey` 同时挡住 `AltGr+D`：Windows 下 AltGr 上报 ctrl+alt，德语等布局里那是在打字符。
    await caretTo(page, 1, 2);
    for (const key of ["Control+Alt+d", "Control+Shift+d"]) {
      await page.keyboard.press(key);
      expect(await editorText(page), `${key} 不该删行`).toBe(LINES.join("\n"));
    }

    await caretTo(page, 0, 1);
    await page.keyboard.press("Alt+Control+ArrowDown");
    expect(await editorText(page)).toBe(LINES.join("\n"));

    // 文本没动过，磁盘也不该动（等过防抖落盘的那一段再看）
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expectPersistedLines(app.dataDir, LINES);
  });

  test("Ctrl+Z 撤销删行，既恢复文本也不把整篇选中", async ({ page, app }) => {
    await caretTo(page, 1, 2); // 编辑前光标在第 2 行第 2 列
    await page.keyboard.press("Control+d");
    expect(await editorText(page)).toBe("第一行\n第三行");

    await page.keyboard.press("Control+z");
    expect(await editorText(page)).toBe(LINES.join("\n"));
    // 撤销会连「编辑前的选区」一起恢复，而我们的替换是「全选 + 插入」——
    // 所以必须在撤销后把选区收成光标，并放回编辑前的位置（否则用户看到整篇被选中）
    expect(await selection(page)).toEqual({ start: 6, end: 6 });
    await expectPersistedLines(app.dataDir, LINES);
  });

  test("Ctrl+Y 重做同样不会带出全选", async ({ page }) => {
    await caretTo(page, 1, 0);
    await page.keyboard.press("Control+d");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+y");

    expect(await editorText(page)).toBe("第一行\n第三行");
    const { start, end } = await selection(page);
    expect(end - start).toBe(0);
  });

  test("选中两行时 Ctrl+D 删掉整个选区，光标落到块首位置", async ({ page, app }) => {
    await seedLines(app, page, [...LINES, "第四行"]);
    await caretTo(page, 1, 0);
    await page.keyboard.press("Shift+ArrowDown"); // 到第三行行首
    await page.keyboard.press("Shift+End"); // 选中第二、三行

    await page.keyboard.press("Control+d");
    expect(await editorText(page)).toBe("第一行\n第四行");
    expect(await caretPosition(page)).toBe(4); // 顶上来的那一行（第四行）行首
    await expectPersistedLines(app.dataDir, ["第一行", "第四行"]);
  });

  test("选区终点落在行首时，那一行不算被选中", async ({ page, app }) => {
    // `caretTo(1, 0)` + `Shift+↓` 停在第三行行首：浏览器选区是 `[from, to)`，只该动第二行
    await caretTo(page, 1, 0);
    await page.keyboard.press("Shift+ArrowDown");

    await page.keyboard.press("Control+d");
    expect(await editorText(page)).toBe("第一行\n第三行");
    expect(await caretPosition(page)).toBe(4);
    await expectPersistedLines(app.dataDir, ["第一行", "第三行"]);
  });

  test("全选后 Ctrl+D 清空整篇，且能 Ctrl+Z 撤回、不带出整篇选中", async ({ page, app }) => {
    await caretTo(page, 0, 0); // 先聚焦编辑器：`Control+a` 要有焦点才选中 textarea 的整篇
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+d");
    expect(await editorText(page)).toBe("");
    await expectPersistedLines(app.dataDir, [""]);

    await page.keyboard.press("Control+z");
    expect(await editorText(page)).toBe(LINES.join("\n"));
    const undone = await selection(page);
    expect(undone.end - undone.start).toBe(0); // 撤销后收成光标，而不是又把整篇选中
    await expectPersistedLines(app.dataDir, LINES);
  });

  test("选中多行时 Alt+↓ 整块移动，选区跟着走（因此能连按）", async ({ page, app }) => {
    await seedLines(app, page, [...LINES, "第四行"]);
    await caretTo(page, 0, 0);
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+End"); // 选中第一、二行
    expect(await selection(page)).toEqual({ start: 0, end: 7 });

    await page.keyboard.press("Alt+ArrowDown");
    expect(await editorText(page)).toBe("第三行\n第一行\n第二行\n第四行");
    expect(await selection(page)).toEqual({ start: 4, end: 11 }); // 选区跟着块平移一行

    // 连按第二次：动的还是这一块（选区没丢 —— 这是"能连按"的判据）
    await page.keyboard.press("Alt+ArrowDown");
    expect(await editorText(page)).toBe("第三行\n第四行\n第一行\n第二行");
    expect(await selection(page)).toEqual({ start: 8, end: 15 });
    await expectPersistedLines(app.dataDir, ["第三行", "第四行", "第一行", "第二行"]);
  });

  test("块顶到首行 / 底到末行时多行移动不动", async ({ page, app }) => {
    const FOUR = [...LINES, "第四行"];
    await seedLines(app, page, FOUR);

    await caretTo(page, 0, 0);
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+End"); // 选中第一、二行
    await page.keyboard.press("Alt+ArrowUp"); // 块已在首行 → 不动
    expect(await editorText(page)).toBe(FOUR.join("\n"));

    await caretTo(page, 2, 0);
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+End"); // 选中第三、四行
    await page.keyboard.press("Alt+ArrowDown"); // 块已在末行 → 不动
    expect(await editorText(page)).toBe(FOUR.join("\n"));
    await expectPersistedLines(app.dataDir, FOUR);
  });
});
