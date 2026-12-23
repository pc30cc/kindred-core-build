// f11-apps: static set-up only. The lockup's rules (lockup.css, from f7-help) carry the
// rebuild's own delays; here every animation inside .endset is pushed by R, so the
// rebuild starts at R story seconds. kit/render.cjs then seeks every animation per frame.
(function () {
  const R = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--R')) * 1000;
  const set = document.querySelector('.endset');
  for (const a of document.getAnimations()) {
    const el = a.effect && a.effect.target;
    if (!el || el === set || !set.contains(el)) continue;
    const t = a.effect.getTiming();
    a.effect.updateTiming({ delay: (t.delay || 0) + R });
  }
})();
