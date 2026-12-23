// The stage.css of f9-inbox and rf9-inbox (written by build.cjs). Every delay is a story second.
module.exports = (e, { D, E, T, CLIP }) => {
  const fa = e.lang === 'fa';
  const C = fa
    ? { ink: '#12141F', sub: '#4A5568', mute: '#7A8594', hair: '#E2EAE8', paper: '#F3F7F6', brand: '#0B8A78', brand2: '#0B7D6C',
        bubble: 'linear-gradient(140deg, #14B395, #0B8A78 60%, #0B7D6C)', badge: '#0B8A78', glow: 'rgba(11,125,108,.14)', ring: 'rgba(22,199,168,.55)',
        disc: 'linear-gradient(140deg, #14B395, #0B8A78 60%, #0B7D6C)', discSh: '0 8px 18px rgba(11,125,108,.28)', rip: 'rgba(22,199,168,.85)', ripBg: 'rgba(22,199,168,.12)' }
    : { ink: '#16142B', sub: '#5E5C75', mute: '#8B89A0', hair: '#E4E3EC', paper: '#F5F5F8', brand: '#16142B', brand2: '#16142B',
        bubble: '#16142B', badge: '#D3361A', glow: 'rgba(22,20,43,.12)', ring: 'rgba(255,90,60,.6)',
        disc: '#16142B', discSh: '0 8px 18px rgba(22,20,43,.28)', rip: 'rgba(255,90,60,.85)', ripBg: 'rgba(255,90,60,.12)' };
  const s = (x) => `${Math.round(x * 1000) / 1000}s`;
  const at = (x) => s(E + x);
  const start = fa ? 'right' : 'left', endSide = fa ? 'left' : 'right';

  const lockFa = `
.logo { position: absolute; left: 0; right: 0; margin: 0 auto; top: 690px; width: 600px; z-index: 3; }
.logo svg { display: block; width: 100%; height: auto; overflow: visible; }
.halo { position: absolute; left: -45%; width: 190%; aspect-ratio: 1; top: 50%; margin-top: -95%; border-radius: 50%; pointer-events: none; z-index: -1;
  background: radial-gradient(closest-side, rgba(45,222,191,.26), rgba(22,199,168,.10) 45%, rgba(11,125,108,.03) 70%, transparent);
  animation: haloInB 1.1s var(--ease-out) ${at(0)} both, haloRestB 1.1s ease-in-out ${at(1.2)} forwards, haloBreath 2.6s ease-in-out ${at(2.3)} infinite alternate; }
:where(.logo svg *) { transform-box: view-box; transform-origin: 0 0; }
.mk { animation: mkMoveB .8s var(--ease-out) ${at(0.1)} both, mkFade .4s ease-out ${at(0)} both; }
@keyframes mkMoveB { from { transform: translate(-589.87px, 6.37px) scale(1.9); } to { transform: translate(0,0) scale(1); } }
.mk-line { fill: none; opacity: 0; }
.logo .mk-ring { fill: none; stroke: #2DDEBF; stroke-width: 2; transform-box: fill-box; transform-origin: 50% 50%; animation: ringOnceB 1.2s var(--ease-out) ${at(0)} both; }
@keyframes ringOnceB { 0% { opacity: 0; transform: scale(.85); } 15% { opacity: .8; } 100% { opacity: 0; transform: scale(2.3); } }
.mk-sweep { animation: shineB .75s cubic-bezier(.45,0,.25,1) ${at(0.1)} both; }
@keyframes shineB { from { transform: translateX(0) skewX(-18deg); } to { transform: translateX(-180px) skewX(-18deg); } }
.gl { animation: wordOutB 1s cubic-bezier(.22,1,.36,1) both; }
.gl.g-r { animation-delay: ${at(0.4)}; } .gl.g-ya { animation-delay: ${at(0.425)}; } .gl.g-b { animation-delay: ${at(0.45)}; }
@keyframes wordOutB { from { transform: translateX(395px); opacity: .4; } 35% { opacity: 1; } to { transform: translateX(0); opacity: 1; } }
.logo .wd-dot { transform-box: fill-box; transform-origin: 50% 50%; animation: dotInB .45s var(--ease-spring) both; }
.logo .wd-dot.d3 { animation-delay: ${at(0.92)}; } .logo .wd-dot.d2 { animation-delay: ${at(1)}; } .logo .wd-dot.d1 { animation-delay: ${at(1.08)}; }
@keyframes dotInB { from { opacity: 0; transform: translateY(-14px) scale(.2); } to { opacity: 1; transform: none; } }
.desc { color: #2A3140; }
.title { color: #12141F; }`;
  const lockEn = `
.logo { position: absolute; left: 0; right: 0; margin: 0 auto; top: 723px; width: 720px; z-index: 3; }
.logo svg { display: block; width: 100%; height: auto; overflow: visible; }
.halo { position: absolute; left: -35%; width: 170%; aspect-ratio: 1; top: 50%; margin-top: -85%; border-radius: 50%; pointer-events: none; z-index: -1;
  background: radial-gradient(closest-side, rgba(255,90,60,.16), rgba(255,90,60,.06) 45%, rgba(48,44,89,.03) 70%, transparent);
  animation: haloInB 1.1s var(--ease-out) ${at(0)} both, haloRestB 1.1s ease-in-out ${at(1.2)} forwards, haloBreath 2.6s ease-in-out ${at(2.3)} infinite alternate; }
:where(.logo svg *) { transform-box: view-box; transform-origin: 0 0; }
.mk { animation: mkMoveB .8s var(--ease-out) ${at(0.1)} both, mkFade .4s ease-out ${at(0)} both; }
@keyframes mkMoveB { from { transform: translate(219.62px, -45px) scale(1.9); } to { transform: translate(0,0) scale(1); } }
.logo .mk-q { transform-box: fill-box; transform-origin: 0% 100%; animation: popQ .55s var(--ease-spring) ${at(0.05)} both; }
@keyframes popQ { from { opacity: 0; transform: scale(.4); } 40% { opacity: 1; } to { opacity: 1; transform: none; } }
.logo .mk-a { transform-box: fill-box; transform-origin: 100% 0%; animation: slideA .5s cubic-bezier(.3,1.4,.5,1) ${at(0.35)} both; }
@keyframes slideA { 0% { opacity: 0; transform: translateX(34px); } 60% { opacity: 1; } 100% { opacity: 1; transform: none; } }
.logo .mk-ring { fill: none; stroke: #FF5A3C; stroke-width: 2; transform-box: fill-box; transform-origin: 50% 50%; animation: ringOnceB 1.2s var(--ease-out) ${at(0)} both; }
@keyframes ringOnceB { 0% { opacity: 0; transform: scale(.85); } 15% { opacity: .7; } 100% { opacity: 0; transform: scale(2.1); } }
.logo .wd { animation: wordOutB 1s cubic-bezier(.22,1,.36,1) ${at(0.4)} both; }
@keyframes wordOutB { from { transform: translateX(-600px); opacity: 0; } 30% { opacity: 1; } to { transform: translateX(0); opacity: 1; } }
.desc { color: #3D3B55; letter-spacing: -.005em; }
.title { color: #16142B; letter-spacing: -.005em; }`;

  return `/* ${e.dir}: written by f9-inbox/build.cjs (stage-css.cjs); edit there. */
${fa ? '' : '.story { direction: ltr; }'}
html, body { background: #fff; }
.orb { position: absolute; border-radius: 50%; pointer-events: none; z-index: 0; }
.orb.o1 { width: 980px; height: 980px; left: 420px; top: -260px; background: radial-gradient(closest-side, ${fa ? 'rgba(45,222,191,.20)' : 'rgba(255,90,60,.10)'}, transparent); animation: drift1 ${D}s ease-in-out both; }
.orb.o2 { width: 1040px; height: 1040px; left: -480px; top: 1120px; background: radial-gradient(closest-side, ${fa ? 'rgba(11,138,120,.14)' : 'rgba(48,44,89,.10)'}, transparent); animation: drift2 ${D}s ease-in-out both; }
@keyframes drift1 { from { transform: translate(0,0); } to { transform: translate(-160px, 140px); } }
@keyframes drift2 { from { transform: translate(0,0); } to { transform: translate(140px, -110px); } }

/* ---------- the scene (the rain, the inbox, the replies), gone before the lockup ---------- */
.scene { position: absolute; inset: 0; z-index: 2; animation: sceneOut .55s cubic-bezier(.55,0,.75,.2) ${s(T.sceneOut)} forwards; }
@keyframes sceneOut { to { opacity: 0; transform: translateY(30px) scale(.97); } }

/* the counter: the apps an operator keeps open, then the apps they no longer need */
.counter { position: absolute; top: 268px; left: 72px; right: 72px; display: flex; justify-content: center; align-items: center; gap: 22px; color: ${C.ink};
  animation: cntIn .3s var(--ease-out) -.3s both; }
@keyframes cntIn { from { opacity: 0; transform: translateY(-20px) scale(.9); } to { opacity: 1; transform: none; } }
.counter .num { position: relative; display: grid; place-items: center; width: 112px; height: 112px; border-radius: 34px; background: #fff;
  box-shadow: 0 14px 34px ${C.glow}, 0 0 0 1.5px ${C.hair}; flex: none; }
.counter .num .n { grid-area: 1 / 1; font-size: 70px; line-height: 1; font-weight: 800; color: ${C.brand}; ${fa ? '' : 'font-variant-numeric: tabular-nums;'}
  animation: numIn .38s var(--ease-spring) var(--t) both, numOut .14s ease-in var(--u) forwards; }
@keyframes numIn { from { opacity: 0; transform: translateY(26px) scale(.7); } to { opacity: 1; transform: none; } }
@keyframes numOut { to { opacity: 0; transform: translateY(-24px) scale(.8); } }
.counter .num::after { content: ''; position: absolute; inset: -2px; border-radius: 36px; border: 3px solid ${C.ring}; opacity: 0;
  animation: tickRing .9s var(--ease-out) ${s(T.flip + 0.1)} both; }
@keyframes tickRing { 0% { opacity: .9; transform: scale(1); } 100% { opacity: 0; transform: scale(1.45); } }
.counter .ok { position: absolute; ${endSide}: -12px; bottom: -12px; width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center;
  background: ${C.disc}; color: #fff; box-shadow: 0 0 0 4px #fff, 0 6px 14px ${C.glow}; animation: okIn .5s var(--ease-spring) ${s(T.flip + 0.15)} both; }
.counter .ok svg { width: 26px; height: 26px; }
@keyframes okIn { from { opacity: 0; transform: scale(.2) rotate(-40deg); } to { opacity: 1; transform: none; } }
.counter .lab { display: grid; font-size: 38px; line-height: 52px; font-weight: 700; white-space: nowrap; }
.counter .lab > span { grid-area: 1 / 1; }
.counter .la { animation: labOut .25s ease-in ${s(T.flip)} forwards; }
.counter .lb { animation: labIn .45s var(--ease-out) ${s(T.flip + 0.15)} both; }
@keyframes labOut { to { opacity: 0; transform: translateY(-18px); } }
@keyframes labIn { from { opacity: 0; transform: translateY(18px); } to { opacity: 1; transform: none; } }

/* the operator panel's Inbox: it frames the pile, then the cards snap into its list */
.win { position: absolute; left: 72px; width: 936px; top: 420px; height: 1140px; border-radius: 40px; background: #fff;
  box-shadow: 0 40px 90px ${C.glow}, 0 0 0 1.5px ${C.hair}; animation: winIn .65s var(--ease-out) ${s(T.winIn)} both; }
@keyframes winIn { from { opacity: 0; transform: scale(1.04); } to { opacity: 1; transform: none; } }
.wh { height: 110px; display: flex; align-items: center; gap: 18px; padding: 0 34px; border-bottom: 1.5px solid ${C.hair}; color: ${C.ink}; }
.wh b { font-size: 40px; font-weight: 700; }
.wh .scope { margin-inline-start: auto; font-size: 28px; font-weight: 500; color: ${C.sub}; background: ${C.paper}; border-radius: 99px; padding: 8px 22px; }
.disc { flex: none; display: grid; place-items: center; width: 56px; height: 56px; border-radius: 50%; background: ${C.disc}; box-shadow: ${C.discSh}; }
.disc svg { width: 28px; height: 28px; }
.disc.sm { width: 50px; height: 50px; box-shadow: none; } .disc.sm svg { width: 26px; height: 26px; }
.tabs { height: 100px; display: flex; align-items: center; gap: 12px; padding: 0 30px; }
.tabs span { font-size: 30px; font-weight: 500; color: ${C.sub}; padding: 8px 24px; border-radius: 99px; }
.tabs span.on { color: #fff; background: ${C.brand}; font-weight: 700; }

.clip { position: absolute; left: 0; right: 0; top: ${CLIP}px; height: ${1680 - CLIP}px; overflow: hidden; }
.card { position: absolute; left: 92px; width: 896px; height: 172px; display: flex; align-items: center; gap: 24px; padding: 0 28px;
  background: #fff; border-radius: 26px; color: ${C.ink}; box-shadow: 0 22px 50px ${C.glow}, 0 0 0 1.5px ${C.hair};
  transform: translate(var(--px), var(--sy));
  animation: fall ${0.62}s var(--a) both, snap .75s var(--ease-spring) var(--k) forwards, flat .5s ease-out var(--k) forwards; }
@keyframes fall {
  0% { transform: translate(var(--px), var(--sy)) rotate(calc(var(--pr) * -2)); animation-timing-function: cubic-bezier(.5,0,.85,.45); }
  72% { transform: translate(var(--px), calc(var(--py) + 8px)) rotate(var(--pr)); animation-timing-function: ease-out; }
  86% { transform: translate(var(--px), calc(var(--py) - 10px)) rotate(var(--pr)); animation-timing-function: ease-in; }
  100% { transform: translate(var(--px), var(--py)) rotate(var(--pr)); } }
@keyframes snap { from { transform: translate(var(--px), var(--py)) rotate(var(--pr)); } to { transform: none; } }
@keyframes flat { to { box-shadow: 0 2px 6px rgba(0,0,0,.03), 0 0 0 1.5px ${C.hair}; } }
.av { flex: none; width: 96px; height: 96px; border-radius: 50%; display: grid; place-items: center; background: ${C.paper}; box-shadow: inset 0 0 0 1.5px ${C.hair}; }
.av svg { width: 56px; height: 56px; fill: ${fa ? '#9AA6B2' : '#A9A7BC'}; }
.av.sm { width: 76px; height: 76px; } .av.sm svg { width: 46px; height: 46px; }
.mid { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.l1 { display: flex; align-items: center; gap: 14px; }
.nm { font-size: 38px; font-weight: 700; }
.chip { display: inline-flex; align-items: center; gap: 9px; font-size: 27px; font-weight: 700; color: var(--c); padding: 4px 16px 6px;
  border-radius: 99px; background: color-mix(in srgb, var(--c) 10%, #fff); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--c) 24%, #fff); white-space: nowrap; }
.chip i { width: 13px; height: 13px; border-radius: 50%; background: var(--c); }
.pv { display: grid; font-size: 33px; font-weight: 500; color: ${C.sub}; }
.pv > span { grid-area: 1 / 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pv .p1 { opacity: 0; animation: pvIn .01s linear ${s(T.sendA + 0.2)} forwards; }
.pv .p2 { opacity: 0; animation: pvIn .01s linear ${s(T.sendB + 0.2)} forwards; }
.ca .pv .p0 { animation: pvOut .01s linear ${s(T.sendA + 0.2)} forwards; }
.cb .pv .p0 { animation: pvOut .01s linear ${s(T.sendB + 0.2)} forwards; }
@keyframes pvIn { to { opacity: 1; } } @keyframes pvOut { to { opacity: 0; } }
.end { flex: none; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.tm { font-size: 27px; font-weight: 500; color: ${C.mute}; white-space: nowrap; }
.badge { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: ${C.badge}; color: #fff; font-size: 26px; font-weight: 700; }
.ca .badge { animation: pvOut .2s ease-out ${s(T.aIn + 0.3)} forwards; }
.cb .badge { animation: pvOut .2s ease-out ${s(T.bIn + 0.3)} forwards; }

/* one conversation, opened over the list: a wipe from the start side, no movement */
.thread { position: absolute; left: 72px; width: 936px; top: 530px; height: 1030px; z-index: 3; background: #fff; border-radius: 0 0 40px 40px;
  display: flex; flex-direction: column; color: ${C.ink}; border-top: 1.5px solid ${C.hair};
  opacity: 0; animation: thIn .01s steps(1) var(--in) forwards, thOut .01s steps(1) var(--out) forwards; }
@keyframes thIn { to { opacity: 1; } }
@keyframes thOut { from { opacity: 1; } to { opacity: 0; } }
.th { height: 120px; flex: none; display: flex; align-items: center; gap: 18px; padding: 0 28px; border-bottom: 1.5px solid ${C.hair}; }
.back { width: 48px; height: 48px; display: grid; place-items: center; color: ${C.sub}; }
.back svg { width: 34px; height: 34px; }
.who { display: flex; align-items: center; gap: 14px; } .who b { font-size: 40px; }
.st { margin-inline-start: auto; font-size: 27px; font-weight: 700; color: ${C.brand}; background: color-mix(in srgb, ${C.brand} 10%, #fff); padding: 6px 18px; border-radius: 99px; }
.msgs { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; gap: 34px; padding: 40px 36px 50px; background: ${C.paper}; }
.msg { max-width: 720px; display: flex; flex-direction: column; gap: 10px; }
.msg p { font-size: 38px; line-height: 1.5; font-weight: 500; padding: 24px 34px; border-radius: 34px; }
.msg.v { align-self: flex-start; } .msg.v p { background: #fff; box-shadow: 0 0 0 1.5px ${C.hair}; border-start-start-radius: 10px; }
.msg.o { align-self: flex-end; align-items: flex-end; } .msg.o p { background: ${C.bubble}; color: #fff; border-start-end-radius: 10px; }
.mt { font-size: 26px; color: ${C.mute}; display: flex; gap: 16px; align-items: center; padding: 0 8px; }
.dl { display: inline-flex; align-items: center; gap: 8px; color: ${C.brand}; font-weight: 700; opacity: 0; animation: dlIn .4s var(--ease-out) calc(var(--sd) + .45s) forwards; }
.dl svg { width: 30px; height: 30px; }
@keyframes dlIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
.msg.o { transform-origin: ${endSide} bottom; animation: bubIn .5s var(--ease-spring) calc(var(--sd) + .1s) both; }
@keyframes bubIn { from { opacity: 0; transform: translateY(30px) scale(.85); } to { opacity: 1; transform: none; } }
.composer { flex: none; height: 140px; display: flex; align-items: center; gap: 16px; padding: 0 26px 10px; }
.field { flex: 1; height: 90px; border-radius: 45px; background: ${C.paper}; box-shadow: inset 0 0 0 1.5px ${C.hair}; display: grid; align-items: center; padding: 0 30px; overflow: hidden; }
.field > span { grid-area: 1 / 1; font-size: 33px; font-weight: 500; white-space: nowrap; justify-self: start; }
.ph { color: ${C.mute}; animation: pvOut .01s linear var(--ty) forwards, pvIn .01s linear calc(var(--sd) + .08s) forwards; }
.typed { color: ${C.ink}; clip-path: inset(0 ${fa ? '0 0 100%' : '100% 0 0'});
  animation: type var(--td) steps(var(--n)) var(--ty) forwards, pvOut .01s linear calc(var(--sd) + .08s) forwards; }
@keyframes type { to { clip-path: inset(0 0 0 0); } }
.sendb { flex: none; height: 90px; display: flex; align-items: center; gap: 10px; padding: 0 30px; border-radius: 45px; background: ${C.brand}; color: #fff; font-size: 32px; font-weight: 700; }
.sendb svg { width: 30px; height: 30px; }

/* the drawn mouse cursor (screenshots never show the OS cursor) and its click ripples */
.cur { position: absolute; left: 0; top: 0; z-index: 9; width: 30px; height: 44px; }
.cur .fade { width: 100%; height: 100%; }
.cur .arrow { display: block; width: 42px; height: 62px; transform-origin: 4px 3px; filter: drop-shadow(0 4px 8px rgba(0,0,0,.18)); }
@keyframes curFade { from { opacity: 0; } to { opacity: 1; } }
@keyframes curOut { to { opacity: 0; } }
@keyframes press { 0% { transform: scale(1); } 25% { transform: scale(.84); } 100% { transform: scale(1); } }
.rip { position: absolute; z-index: 8; width: 110px; height: 110px; margin: -55px 0 0 -55px; border-radius: 50%; border: 4px solid ${C.rip}; background: ${C.ripBg};
  opacity: 0; animation: rip .55s var(--ease-out) var(--t) both; }
@keyframes rip { 0% { opacity: 0; transform: scale(.2); } 2% { opacity: 1; transform: scale(.22); } 100% { opacity: 0; transform: scale(1.1); } }

/* ---------- the lockup and the final hold (SERIES-FIX §1, §2), built from ${E} s ---------- */
.logo, .desc, .title { visibility: hidden; animation: show .01s steps(1) ${at(0)} forwards; }
@keyframes show { to { visibility: visible; } }
${fa ? lockFa : lockEn}
@keyframes haloInB { from { opacity: 0; transform: scale(.3); } to { opacity: 1; transform: scale(1); } }
@keyframes haloRestB { from { opacity: 1; } to { opacity: .6; } }
@keyframes haloBreath { from { opacity: .6; transform: scale(1); } to { opacity: .78; transform: scale(1.04); } }
@keyframes mkFade { from { opacity: 0; } to { opacity: 1; } }
.desc { position: absolute; left: 72px; right: 72px; top: 968px; text-align: center; z-index: 3; white-space: nowrap; font-size: 46px; line-height: 1.5; font-weight: 500;
  animation: show .01s steps(1) ${at(0)} forwards, riseB .9s var(--ease-out) ${at(1.0)} both; }
.desc b { font-weight: 700; }
.title { position: absolute; left: 0; right: 0; margin: 0 auto; top: 1062px; z-index: 3; width: max-content; display: flex; align-items: center; gap: 16px; white-space: nowrap;
  font-size: 46px; line-height: 66px; font-weight: 700; animation: show .01s steps(1) ${at(0)} forwards, riseB .85s var(--ease-out) ${at(1.25)} both; }
.title .tt { display: block; }
.title .disc svg { animation: flipB .7s var(--ease-spring) ${at(1.5)} both; }
@keyframes riseB { from { opacity: 0; transform: translateY(60px); } to { opacity: 1; transform: none; } }
@keyframes flipB { from { transform: rotateY(90deg) scale(.6); } to { transform: none; } }

.day { align-self: center; margin-bottom: auto; font-size: 26px; font-weight: 700; color: ${C.mute}; background: #fff; padding: 6px 22px; border-radius: 99px; box-shadow: 0 0 0 1.5px ${C.hair}; }
/* the flip: the box fills with the brand colour and the number turns white */
.counter .num { animation: numFill .4s var(--ease-out) ${s(T.flip)} forwards, numPop .5s var(--ease-spring) ${s(T.flip)}; }
@keyframes numFill { to { background: ${C.brand}; } }
@keyframes numPop { 0% { transform: scale(1); } 40% { transform: scale(1.14); } 100% { transform: scale(1); } }
.counter .num .n:last-of-type { animation: numIn .38s var(--ease-spring) var(--t) both, numWhite .4s ease-out ${s(T.flip)} forwards; }
@keyframes numWhite { to { color: #fff; } }
.counter .lb { color: ${C.brand}; }
`;
};
