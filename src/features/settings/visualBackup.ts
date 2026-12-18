/**
 * 全量备份里的可见视觉信息（`visual.json`）的纯解析与校验。
 *
 * 为什么和 `visualState.ts` 分开：这里只做数据校验、不碰 localStorage / CSS 变量 / DOM，
 * 单测可以直接在 node 里跑；读写当前状态的副作用都留在 `visualState.ts`。
 * 备份包来自用户文件，色值 / 星标 / 数值一律按当前色板与值域收口，不信任包里的内容。
 */
import type { Panel } from "@/features/notes/useNotes";
import { isLineColor, type LineColor } from "@/features/settings/lineColors";

export const VISUAL_STATE_VERSION = 1;

export interface AppearanceState {
  fontSize: number;
  lineHeight: number;
  foreground: string;
  background: string;
  backgroundAlpha: number;
  showLineColors: boolean;
}

export interface PanelMarksState {
  colors: LineColor[];
  stars: boolean[];
}

export interface VisualState {
  v: typeof VISUAL_STATE_VERSION;
  marks: Record<Panel, PanelMarksState>;
  appearance: AppearanceState;
}

/// 与各偏好模块的缺省 / 值域保持一致（这里不 import 它们：那些模块在加载时会碰 DOM）
const FONT_SIZE_DEFAULT = 14;
const FONT_SIZE_MIN = 10;
const FONT_SIZE_MAX = 20;
const LINE_HEIGHT_DEFAULT = 1.5;
const LINE_HEIGHT_MIN = 1;
const LINE_HEIGHT_MAX = 2;
const BACKGROUND_ALPHA_DEFAULT = 1;
const BACKGROUND_ALPHA_MIN = 0.1;
const BACKGROUND_ALPHA_MAX = 1;
const BACKGROUND_ALPHA_STEP = 0.05;
const FOREGROUND_DEFAULT = "#94a3b8";
const BACKGROUND_DEFAULT = "#0f172a";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/// 按步进取整并夹到值域内；步进用 0.05 / 0.1 时避免浮点尾巴
function clampSnap(value: number, min: number, max: number, step: number): number {
  const snapped = Math.round(value / step) * step;
  const clamped = Math.min(max, Math.max(min, snapped));
  return Math.round(clamped * 100) / 100;
}

function hexOr(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
    ? value.toLowerCase()
    : fallback;
}

function parsePanelMarks(value: unknown, lineCount: number): PanelMarksState {
  const record = asRecord(value) ?? {};
  const rawColors = Array.isArray(record.colors) ? record.colors : [];
  const rawStars = Array.isArray(record.stars) ? record.stars : [];
  const count = Number.isFinite(lineCount) ? Math.max(0, Math.floor(lineCount)) : 0;
  return {
    colors: Array.from({ length: count }, (_, index) => {
      const color = rawColors[index];
      // 非法色值 / 旧版十色 / 缺项一律按无色算（与 `lineMarks.ts` 读取时的清洗同口径）
      return isLineColor(color) ? color : null;
    }),
    stars: Array.from({ length: count }, (_, index) => rawStars[index] === true),
  };
}

function parseAppearance(record: Record<string, unknown>): AppearanceState {
  const fontSize = clampSnap(
    finiteOr(record.fontSize, FONT_SIZE_DEFAULT),
    FONT_SIZE_MIN,
    FONT_SIZE_MAX,
    1,
  );
  const lineHeight = clampSnap(
    finiteOr(record.lineHeight, LINE_HEIGHT_DEFAULT),
    LINE_HEIGHT_MIN,
    LINE_HEIGHT_MAX,
    0.1,
  );
  const backgroundAlpha = clampSnap(
    finiteOr(record.backgroundAlpha, BACKGROUND_ALPHA_DEFAULT),
    BACKGROUND_ALPHA_MIN,
    BACKGROUND_ALPHA_MAX,
    BACKGROUND_ALPHA_STEP,
  );
  return {
    fontSize,
    lineHeight,
    foreground: hexOr(record.foreground, FOREGROUND_DEFAULT),
    background: hexOr(record.background, BACKGROUND_DEFAULT),
    backgroundAlpha,
    showLineColors: typeof record.showLineColors === "boolean" ? record.showLineColors : true,
  };
}

/// 解析 `visual.json`：结构不对直接拒绝（只认本应用导出的包），单字段越界则收口到值域 / 缺省
export function parseVisualState(raw: string, lineCounts: Record<Panel, number>): VisualState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("备份里的视觉信息不是有效 JSON");
  }
  const record = asRecord(parsed);
  if (record === null || record.v !== VISUAL_STATE_VERSION) {
    throw new Error("备份里的视觉信息版本不受支持");
  }
  const marks = asRecord(record.marks);
  const appearance = asRecord(record.appearance);
  if (marks === null || appearance === null) {
    throw new Error("备份里的视觉信息缺少必要字段");
  }
  return {
    v: VISUAL_STATE_VERSION,
    marks: {
      main: parsePanelMarks(marks.main, lineCounts.main),
      secondary: parsePanelMarks(marks.secondary, lineCounts.secondary),
    },
    appearance: parseAppearance(appearance),
  };
}
