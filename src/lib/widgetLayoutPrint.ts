/**
 * The print of the widgets' layout this build of the panel was made with
 * (vite.config.ts, scripts/build/widgetLayoutPrint.mjs); null where there is
 * no build (a unit test). For shared/visitorLanguageReview.ts fitState.
 */
declare global {
  var __WIDGET_LAYOUT_PRINT__: string | undefined;
}

export const WIDGET_LAYOUT_PRINT: string | null = globalThis.__WIDGET_LAYOUT_PRINT__ || null;
