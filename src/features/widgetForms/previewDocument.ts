/**
 * The document of ModulePreview's frame: the widget's own files (the
 * template's stylesheet, runtime-form.*) around one node, as Core mounts it. What it draws comes by message, so typing
 * in the editor never reloads the frame. A guided flow (`module: 'flow'`)
 * brings runtime-flow.* too, and what is pressed in it goes back by message:
 * the panel answers with the next state.
 *
 * A visitor's files come by their hashed names from the widget's manifest,
 * exactly as WidgetLivePreview asks for them.
 */
import type { FormPlacement } from '../../../shared/widgetForms';

export const PREVIEW_SOURCE = 'gs-module-preview';

/** What the frame says: it can draw; it drew (and how high it is); the module drew nothing or did not load. */
export type PreviewState = 'ready' | 'drawn' | 'missing';

export interface PreviewLook {
  templateId: string;
  /** The workspace's colour, or its kit's. */
  accent: string;
  locale: string;
  /** The BCP 47 tag of its numbers and dates. */
  intl: string;
  dir: 'ltr' | 'rtl';
  /** Where a form stands: in a thread (`chat`), or in the form around it. */
  placement?: FormPlacement;
  /** Whose part of the widget it is; a form's unless said. */
  module?: 'form' | 'flow';
}

const literal = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
const attribute = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Runs in the frame, after LOOK and SOURCE. A text, not a function: a build may rewrite a function's insides. */
const FRAME_SCRIPT = String.raw`
  var host = document.getElementById('host');
  var instance = null, fault = false;
  function none() {}
  function say(state) {
    parent.postMessage({ source: SOURCE, state: state, height: Math.ceil(document.body.getBoundingClientRect().height) }, '*');
  }
  // A guided flow: its module stays, and is told each new state as Core tells it.
  var form = null, told = '';
  function tell(what) { parent.postMessage(Object.assign({ source: SOURCE, state: 'drawn', height: Math.ceil(document.body.getBoundingClientRect().height) }, what), '*'); }
  function stepForm(place, block, given) {
    var mod = window.__gs_mod_form;
    var typed = form && form.values ? form.values() : {};
    if (form && form.destroy) form.destroy();
    place.textContent = '';
    form = mod && mod.create && mod.create({
      form: block.form, words: given.formWords, actions: { submit: given.formWords.send }, file: { maxMb: 10, accept: '' },
      locale: LOOK.locale, intl: LOOK.intl, dir: LOOK.dir, values: typed,
      has: function () { return { email: false, phone: false }; },
      onChange: none, onCancel: none,
      onSubmit: function () { tell({ act: { do: 'form' } }); },
      onUpload: function (file, done) { done(null, '00000000-0000-4000-8000-000000000000'); return none; }
    }) || null;
    if (form) place.appendChild(form.node);
  }
  function drawFlow(given) {
    var mod = window.__gs_mod_flow;
    var words = JSON.stringify([given.words, given.formWords, given.ticket]);
    try {
      if (instance && told === words) instance.set({ state: given.state });
      else {
        host.textContent = '';
        told = words;
        instance = (!fault && mod && mod.create && mod.create({
          state: given.state, words: given.words, ticket: given.ticket, locale: LOOK.locale, dir: LOOK.dir,
          onAct: function (act) { tell({ act: act }); },
          onArticle: function () { tell({ article: true }); },
          onTicket: function () { tell({ act: { do: 'ticket' } }); },
          onForm: function (place, block) { stepForm(place, block, given); }
        })) || null;
        if (instance) host.appendChild(instance.node);
      }
    } catch (_) { instance = null; host.textContent = ''; }
    say(instance ? 'drawn' : 'missing');
  }
  function draw(given) {
    if (LOOK.module === 'flow') return drawFlow(given);
    var mod = window.__gs_mod_form;
    var typed = instance && instance.values ? instance.values() : {};
    if (instance && instance.destroy) instance.destroy();
    host.textContent = '';
    instance = null;
    // Nothing is sent: what was pressed is ready to be pressed again.
    function again() { setTimeout(function () { draw(given); }, 0); }
    var options = Object.assign({}, given, {
      locale: LOOK.locale, intl: LOOK.intl, dir: LOOK.dir,
      // What was tried out stays while the form is being edited.
      values: typed,
      has: function () { return { email: false, phone: false }; },
      onChange: none, onSubmit: again, onCancel: again,
      onUpload: function (file, done) { done(null, '00000000-0000-4000-8000-000000000000'); return none; }
    });
    try { instance = (!fault && mod && mod.create && mod.create(options)) || null; } catch (_) { instance = null; }
    if (instance) host.appendChild(instance.node);
    say(instance ? 'drawn' : 'missing');
  }
  function start(manifest) {
    var registry = window.__gs_presentation_registry;
    var template = registry && registry.resolve(LOOK.templateId) || {};
    var waiting = 1;
    function loaded() { waiting -= 1; if (!waiting) say('ready'); }
    function add(tag, asset, needed) {
      if (!asset) return;
      var el = document.createElement(tag);
      var url = '/widget/' + (manifest && manifest[asset] || asset);
      waiting += 1;
      el.onload = loaded;
      el.onerror = function () { fault = fault || !!needed; loaded(); };
      if (tag === 'link') { el.rel = 'stylesheet'; el.href = url; } else el.src = url;
      document.head.appendChild(el);
    }
    add('link', 'runtime.css');
    add('link', template.fonts);
    add('link', template.style);
    add('link', template.skin);
    add('link', 'runtime-form.css');
    add('script', 'runtime-form.js', LOOK.module !== 'flow');
    if (LOOK.module === 'flow') { add('link', 'runtime-flow.css'); add('script', 'runtime-flow.js', true); }
    loaded();
  }
  window.addEventListener('message', function (e) {
    if (e.source === parent && e.data && e.data.source === SOURCE && e.data.draw) draw(e.data.draw);
  });
  if (window.ResizeObserver) new ResizeObserver(function () { if (instance) say('drawn'); }).observe(host);
  fetch('/widget/widget-manifest.json', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(start);
`;

export function previewDocument(look: PreviewLook): string {
  const { locale, dir } = look;
  // The panel's place and size are the template's; here it only lends its look.
  const stage = `<div class="shell no-anim"><div class="panel visible${dir === 'rtl' ? ' panel-rtl' : ''}" dir="${dir}"><div class="wy-view"><div id="host" ${look.module === 'flow' ? 'data-gs-flow' : `data-gs-form="${look.placement ?? 'chat'}"`}></div></div></div></div>`;
  return `<!doctype html>
<html lang="${attribute(locale)}" dir="${dir}">
<head>
<meta charset="utf-8">
<script src="/widget/presentation-registry.js"></script>
</head>
<body>
<style>
  body{margin:0;background:#fff;}
  .shell{--gs-primary:${attribute(look.accent)};--gs-fab-size:56px;}
  .shell{position:static!important;width:auto!important;height:auto!important;}
  .panel,.wy-view{position:static!important;inset:auto!important;display:block!important;width:auto!important;height:auto!important;min-width:0!important;max-width:none!important;max-height:none!important;margin:0!important;transform:none!important;opacity:1!important;visibility:visible!important;overflow:visible!important;border:0!important;border-radius:0!important;box-shadow:none!important;background:#fff!important;}
  .wy-view{padding:16px!important;box-sizing:border-box;}
</style>
${stage}
<script>(function (LOOK, SOURCE) {${FRAME_SCRIPT}})(${literal(look)}, ${literal(PREVIEW_SOURCE)});</script>
</body>
</html>`;
}
