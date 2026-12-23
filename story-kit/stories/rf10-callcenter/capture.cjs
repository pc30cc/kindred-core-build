'use strict';
// rf10-callcenter (RESPOK): the RESPOK edition of f10-callcenter. Same idea, timeline and
// recorder (../f10-callcenter/engine.cjs); RESPOK's widget: edition international, call
// template intl (presentation-default.js over the skin presentation-intl.css), English, LTR.
// node rf10-callcenter/capture.cjs [outdir] [--only 3.2,9] [--check]
const E = require('../f10-callcenter/engine.cjs');
const F = require('../f10-callcenter/capture.cjs');

const OPERATOR = 'Sara Mitchell';

function bootstrap(origin) {
  const b = F.bootstrap(origin);
  delete b.powered_by_logo;
  return {
    ...b,
    edition: 'international', calendar: 'gregorian', time_zone: null,
    platform_brand: { names: { en: 'RESPOK', fa: 'RESPOK', tr: 'RESPOK' } },
    powered_by: { brand: 'RESPOK', brands: { en: 'RESPOK' }, url: 'https://respok.app', logo: `${origin}/brand/intl/respok-thread-horizontal-color.svg` },
    assets: { ...b.assets, presentation_style_url: '/call-widget/presentation-intl.css' },
    config: { ...b.config, display_name: 'Store support', widget_template_id: 'intl', logoDirection: 'thread' },
    i18n: { default_locale: 'en', available_locales: ['en'] },
  };
}

const c = F.config();
E.run({
  ...c,
  name: 'rf10-callcenter', dir: __dirname,
  locale: 'en-US', zone: 'Europe/London',
  bootstrap, operator: OPERATOR, handlers: F.handlers(OPERATOR),
});
