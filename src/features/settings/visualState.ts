/**
 * 全量备份的可见视觉信息：读取当前状态 + 应用导入的外观。
 *
 * 纯解析 / 校验在 `visualBackup.ts`（那边可以在 node 单测里直接跑，不碰 DOM）；
 * 这里负责碰各偏好模块与行标记 store。
 */
import {
  backgroundAlpha,
  backgroundColor,
  setBackgroundAlpha,
  setBackgroundColor,
} from "./background";
import { fontSize, setFontSize } from "./fontSize";
import { foregroundColor, setForegroundColor } from "./foreground";
import { lineHeightRatio, setLineHeightRatio } from "./lineHeight";
import { setShowLineColors, showLineColors } from "./lineColorsVisible";
import { useLineMarks } from "./lineMarks";
import { VISUAL_STATE_VERSION, type AppearanceState, type VisualState } from "./visualBackup";

/// 读当前视觉状态；星标 / 行颜色按导出的行数归一化（空面板就是空数组）
export function collectVisualState(mainLineCount: number, secondaryLineCount: number): VisualState {
  const main = useLineMarks("main").padded(mainLineCount);
  const secondary = useLineMarks("secondary").padded(secondaryLineCount);
  return {
    v: VISUAL_STATE_VERSION,
    marks: {
      main: { colors: main.colors, stars: main.stars },
      secondary: { colors: secondary.colors, stars: secondary.stars },
    },
    appearance: {
      fontSize: fontSize.value,
      lineHeight: lineHeightRatio.value,
      foreground: foregroundColor.value,
      background: backgroundColor.value,
      backgroundAlpha: backgroundAlpha.value,
      showLineColors: showLineColors.value,
    },
  };
}

/// 应用导入的外观（只走各模块现成的 setter：规范化 / 落 localStorage / 写 CSS 变量都在那里）
export function applyAppearance(appearance: AppearanceState): void {
  setFontSize(appearance.fontSize);
  setLineHeightRatio(appearance.lineHeight);
  setForegroundColor(appearance.foreground);
  setBackgroundColor(appearance.background);
  setBackgroundAlpha(appearance.backgroundAlpha);
  setShowLineColors(appearance.showLineColors);
}
