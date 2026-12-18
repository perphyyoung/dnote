//! `visualBackup.ts` 的纯解析校验：结构不对拒绝，单字段越界 / 非法值收口到色板与值域。
import { describe, expect, it } from "vitest";
import { parseVisualState, VISUAL_STATE_VERSION } from "./visualBackup";

const VALID = JSON.stringify({
  v: VISUAL_STATE_VERSION,
  marks: {
    main: { colors: ["#f43f5e", "旧色", null], stars: [true, "true", false] },
    secondary: { colors: ["#2563eb"], stars: [true, false] },
  },
  appearance: {
    fontSize: 18,
    lineHeight: 1.8,
    foreground: "#CBD5E1",
    background: "#123456",
    backgroundAlpha: 0.6,
    showLineColors: false,
  },
});

describe("parseVisualState", () => {
  it("按行数归一化行标记，非法色值 / 非布尔星标都清洗掉", () => {
    const state = parseVisualState(VALID, { main: 4, secondary: 1 });
    expect(state.v).toBe(1);
    expect(state.marks.main.colors).toEqual(["#f43f5e", null, null, null]);
    expect(state.marks.main.stars).toEqual([true, false, false, false]);
    expect(state.marks.secondary).toEqual({ colors: ["#2563eb"], stars: [true] });
    expect(state.appearance).toEqual({
      fontSize: 18,
      lineHeight: 1.8,
      foreground: "#cbd5e1",
      background: "#123456",
      backgroundAlpha: 0.6,
      showLineColors: false,
    });
  });

  it("数值越界夹取值域，非法颜色 / 开关回落缺省", () => {
    const raw = JSON.stringify({
      v: VISUAL_STATE_VERSION,
      marks: { main: {}, secondary: {} },
      appearance: {
        fontSize: 99,
        lineHeight: 0,
        foreground: "red",
        background: "#abc",
        backgroundAlpha: 99,
        showLineColors: "no",
      },
    });
    const state = parseVisualState(raw, { main: 0, secondary: 0 });
    expect(state.appearance).toEqual({
      fontSize: 20,
      lineHeight: 1,
      foreground: "#94a3b8",
      background: "#0f172a",
      backgroundAlpha: 1,
      showLineColors: true,
    });
  });

  it("坏 JSON / 版本过新 / 缺必要字段都直接拒绝", () => {
    const counts = { main: 0, secondary: 0 };
    expect(() => parseVisualState("{", counts)).toThrow(/JSON/);
    expect(() => parseVisualState(JSON.stringify({ v: 2 }), counts)).toThrow(/版本/);
    expect(() =>
      parseVisualState(JSON.stringify({ v: VISUAL_STATE_VERSION, marks: {} }), counts),
    ).toThrow(/必要字段/);
  });
});
