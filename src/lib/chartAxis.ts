/** What Recharts keeps between a value axis' labels and the plot (its tick size and margin), and a little air. */
const LABEL_GAP = 12;
/** A digit's width beside its font size, on the wide side for the panel's fonts. */
const DIGIT_WIDTH = 0.65;

/**
 * The width a chart's value axis needs for whole numbers up to its data's top,
 * so the scale is never cut (the chart's own left margin stays 0). The axis
 * ends on a round number above the top, which may have a digit more.
 */
export function valueAxisWidth(values: readonly unknown[], fontSize: number): number {
  const top = Math.max(0, ...values.map(Number).filter(Number.isFinite));
  const digits = String(Math.ceil(Math.max(top * 1.5, 10))).length;
  return Math.ceil(digits * fontSize * DIGIT_WIDTH) + LABEL_GAP;
}
