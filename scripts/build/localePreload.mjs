/**
 * The inline script that preloads the one locale file the first screen needs
 * (vite.config.ts bootHints puts it in index.html). It picks the language as
 * getStoredLocale() in src/i18n/index.tsx does (they are compared in
 * src/test/perf/localePreload.test.ts):
 *   - the language picked in a switcher, else the one the page was last
 *     shown in;
 *   - else English in the native apps;
 *   - else the platform's default as this browser last saw it. The
 *     International edition falls back to English, never to the deployment
 *     file's Persian (the RESPOK build is only ever that edition); the
 *     Iranian one, and an edition not known yet, to /runtime-config.js.
 *
 * @param {Record<string, string>} locales locale id -> its built file
 * @param {string} brand the build brand (scripts/build/brand.mjs)
 */
export function localePreloadScript(locales, brand) {
  const siteDefault = brand === 'respok'
    ? "d=g('wy-default-locale');d=ok[d]?d:'en';"
    : "e=g('wy-edition');d=g('wy-default-locale');" +
      "if(e!=='iran'&&e!=='international')e=g('platform-region-mode')==='iran'?'iran':g('wy-site-mode')==='multi_language'?'international':'';" +
      "if(e==='international')d=ok[d]?d:'en';" +
      "else if(e!=='iran'||!ok[d])d=(window.__APP_RUNTIME_CONFIG__||{}).defaultLocale;";
  return "(function(){try{var m=" + JSON.stringify(locales) + ",ok={en:1,fa:1,tr:1},d,e," +
    "g=function(k){try{return localStorage.getItem(k)}catch(x){return null}}," +
    "l=g('app-locale-choice')||g('app-locale');" +
    "if(!ok[l]){var c=window.Capacitor,n=!!(c&&(c.isNativePlatform?c.isNativePlatform():c.isNative));" +
    siteDefault + "l=n?'en':(ok[d]?d:'en')}" +
    "if(m[l]){var k=document.createElement('link');k.rel='modulepreload';k.href=m[l];k.crossOrigin='';document.head.appendChild(k)}" +
    "}catch(e){}})();";
}
