import type { Focus, Guidance } from "./types";

export type MaskBounds = Omit<Focus, "context">;
type Size = Pick<Focus, "width" | "height">;

export function inpaintMode(guidance: Guidance): NonNullable<Guidance["inpaintMode"]> {
  return guidance.inpaintMode ?? (guidance.focus ? "manual" : "auto");
}

export function automaticFocus(bounds: MaskBounds | null, canvas: Size, requestedContext: number): {
  focus?: Focus;
  warning?: string;
} {
  if (!bounds) return {};
  const context = Math.max(32, Math.min(96, Math.round(requestedContext)));
  const x = bounds.x - context;
  const y = bounds.y - context;
  const width = bounds.width + context * 2;
  const height = bounds.height + context * 2;
  if (x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height) {
    return { warning: "无法聚焦重绘：蒙版太靠近图边，留不出所选上下文" };
  }
  if (width * height > 589824) {
    return { warning: "无法聚焦重绘：涂抹范围太广或太分散，超过聚焦面积上限" };
  }
  return { focus: { x, y, width, height, context } };
}

export function fullInpaintSize({ width, height }: Size): Size {
  const scale = Math.min(1, 2048 / width, 2048 / height, Math.sqrt(3145728 / (width * height)));
  const aligned = (side: number) => Math.max(64, Math.floor(side * scale / 64) * 64);
  return { width: aligned(width), height: aligned(height) };
}
