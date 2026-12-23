#!/usr/bin/env node
// f9-inbox / rf9-inbox: writes both editions' index.html and stage.css from one timeline,
// so WebYar's and RESPOK's stories keep the same choreography.
// The idea: messages from every channel rain in as notifications and pile up while a counter
// counts the apps an operator would have to keep open; the operator panel's Inbox frames the
// pile and every card snaps into one list; the counter's line turns into "apps you no longer
// need to open"; the operator answers a Telegram and an Instagram chat from the same composer,
// each reply leaving on its own channel; then the series' lockup and its final hold.
// Usage: node f9-inbox/build.cjs   (then render with f9-inbox/render.cjs)
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const SIL = 'M12 3a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zm0 10.75c-4.6 0-8 2.3-8 5.25 0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2 0-2.95-3.4-5.25-8-5.25z'; // shared/avatarGlyphs.ts

// ---- timeline (story seconds) ----
const D = 21.6, E = 17.2, POSTER = 6.7;
const FALL = 0.62;
const arrive = [-0.55, 0.45, 1.0, 1.55, 2.1];
const pile = [ // arrival order (bottom of the pile first); slot = row in the list (0 = top)
  { slot: 4, px: 10, pr: -2 }, { slot: 3, px: -14, pr: 2.5 }, { slot: 2, px: 16, pr: -3 },
  { slot: 1, px: -8, pr: 1.5 }, { slot: 0, px: 12, pr: -2.2 },
];
const ROW0 = 636, ROWH = 186, CLIP = 400;
const T = { winIn: 4.05, snap: 4.5, flip: 5.5, curIn: 6.85, clickA: 7.75, aIn: 7.85, typeA: 8.7, typeAd: 1.5, sendA: 10.85,
  backA: 11.9, clickB: 12.8, bIn: 12.9, typeB: 13.55, typeBd: 1.5, sendB: 15.4, curOut: 16.0, sceneOut: 16.6 };

const ED = {
  fa: {
    dir: 'f9-inbox', lang: 'fa', rtl: true, title: 'وب‌یار',
    ch: { widget: ['ویجت گفتگو', '#0B8A78'], tg: ['تلگرام', 'hsl(200 90% 40%)'], wa: ['واتساپ', '#16A34A'], ig: ['اینستاگرام', 'hsl(330 75% 45%)'], bale: ['بله', 'hsl(150 60% 30%)'] },
    cards: [
      ['tg', 'علی', 'سلام، سفارشم کی می‌رسه؟', '۱۰:۴۱'],
      ['widget', 'مهسا', 'این مدل سایز ۳۸ هم داره؟', '۱۰:۴۳'],
      ['wa', 'رضا', 'فاکتور رو برام می‌فرستید؟', '۱۰:۴۴'],
      ['ig', 'کیان', 'ارسال به شیراز هم دارید؟', '۱۰:۴۶'],
      ['bale', 'مریم', 'امروز تا چه ساعتی بازید؟', '۱۰:۴۷'],
    ],
    ticks: [0, 2, 3, 4], digits: ['۱', '۲', '۳', '۴'], one: '۱',
    countA: 'برنامه‌ی جدا برای جواب دادن', countB: 'برنامه که دیگر لازم نیست باز کنید',
    inbox: 'صندوق ورودی', scope: 'همه گفتگوها', tabs: ['همه', 'باز', 'حل‌شده'], open: 'باز',
    placeholder: 'پیام بنویسید…', today: 'امروز', send: 'ارسال', you: 'شما: ',
    a: { card: 0, reply: 'سلام، سفارش شما فردا به دستتان می‌رسد.', sent: 'از طریق تلگرام ارسال شد', time: '۱۰:۴۸' },
    b: { card: 3, reply: 'بله، به همه‌ی شهرها ارسال داریم.', sent: 'از طریق اینستاگرام ارسال شد', time: '۱۰:۴۹' },
    tagline: 'پشتیبانی آنلاین مشتریان، <b class="accent">همه در یک پنل</b>',
    titleLine: 'صندوق یکپارچه، <b class="accent">همه‌ی پیام‌ها در یک جا</b>',
    storyClass: 'story theme-light bg-light bg-grid grain', css: ['../kit/kit.css'],
  },
  en: {
    dir: 'rf9-inbox', lang: 'en', rtl: false, title: 'RESPOK',
    ch: { widget: ['Chat widget', '#16142B'], tg: ['Telegram', 'hsl(200 90% 40%)'], wa: ['WhatsApp', '#16A34A'], ig: ['Instagram', 'hsl(330 75% 45%)'] },
    cards: [
      ['tg', 'Leo', 'Hi, when will my order arrive?', '10:41 AM'],
      ['widget', 'Emma', 'Do you have this in size 8?', '10:43 AM'],
      ['wa', 'Noah', 'Could you send the invoice?', '10:44 AM'],
      ['ig', 'Kai', 'Do you ship to Leeds?', '10:46 AM'],
      ['wa', 'Ava', 'Are you open late today?', '10:47 AM'],
    ],
    ticks: [0, 2, 3], digits: ['1', '2', '3'], one: '1',
    countA: 'separate apps to answer in', countB: 'apps you no longer need to open',
    inbox: 'Inbox', scope: 'All conversations', tabs: ['All', 'Open', 'Resolved'], open: 'Open',
    placeholder: 'Type a message…', today: 'Today', send: 'Send', you: 'You: ',
    a: { card: 0, reply: 'Hi Leo, your order arrives tomorrow.', sent: 'Sent via Telegram', time: '10:48 AM' },
    b: { card: 3, reply: 'Yes, we ship to every city in the UK.', sent: 'Sent via Instagram', time: '10:49 AM' },
    tagline: 'Online customer support, <b class="accent">all in one place</b>',
    titleLine: 'One inbox, <b class="accent">every channel in one place</b>',
    storyClass: 'story theme-light bg-light bg-grid grain theme-respok', css: ['../kit/kit.css', '../kit/respok.css'],
  },
};

const s = (x) => `${Math.round(x * 1000) / 1000}s`;
const sil = (cls = 'av') => `<span class="${cls}"><svg viewBox="0 0 24 24"><path d="${SIL}"/></svg></span>`;
const chip = (e, k) => `<span class="chip" style="--c:${e.ch[k][1]}"><i></i>${e.ch[k][0]}</span>`;
const check = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l4.6 4.6L19.5 6.8"/></svg>';
const sendIcon = (rtl) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="transform:scaleX(${rtl ? -1 : 1})"><path d="M4 12l16-8-6 16-2.5-6.5z"/><path d="M11.5 13.5L20 4"/></svg>`;
const inboxIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 13.5h4.8l1.9 2.8h3.6l1.9-2.8h4.8"/><path d="M6.2 5.5h11.6l2.7 8v5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-5z"/></svg>';
const backIcon = (rtl) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="transform:scaleX(${rtl ? -1 : 1})"><path d="M15 5l-7 7 7 7"/></svg>`;

function build(e) {
  const cards = pile.map((p, i) => {
    const [k, name, msg, time] = e.cards[i];
    const top = ROW0 + p.slot * ROWH;
    const py = (1370 - i * 112) - top;
    const sy = 80 - top;
    const isA = i === e.a.card;
    const preview = isA
      ? `<span class="pv"><span class="p0">${msg}</span><span class="p1">${e.you}${e.a.reply}</span></span>`
      : i === e.b.card ? `<span class="pv"><span class="p0">${msg}</span><span class="p2">${e.you}${e.b.reply}</span></span>`
      : `<span class="pv"><span>${msg}</span></span>`;
    return `<div class="card${isA ? ' ca' : ''}${i === e.b.card ? ' cb' : ''}" style="top:${top - CLIP}px;--px:${p.px}px;--py:${py}px;--sy:${sy}px;--pr:${p.pr}deg;--a:${s(arrive[i])};--k:${s(T.snap + p.slot * 0.06)}">
      ${sil()}<span class="mid"><span class="l1"><b class="nm">${name}</b>${chip(e, k)}</span>${preview}</span>
      <span class="end"><span class="tm">${time}</span><span class="badge">${e.one}</span></span></div>`;
  }).join('\n    ');

  const tickAt = e.ticks.map((ci, j) => j === 0 ? -0.4 : arrive[ci] + FALL * 0.72);
  const nums = e.digits.map((d, j) => `<b class="n" style="--t:${s(tickAt[j])};--u:${s(tickAt[j + 1] || 99)}">${d}</b>`).join('');
  const thread = (x, cls, t0, tType, dType, tSend, tOut) => {
    const [k, name, msg, time] = e.cards[x.card];
    const n = [...x.reply].length;
    return `<div class="thread ${cls}" style="--in:${s(t0)};--out:${s(tOut)};--ty:${s(tType)};--td:${s(dType)};--n:${n};--sd:${s(tSend)}">
    <div class="th"><span class="back">${backIcon(e.rtl)}</span>${sil('av sm')}<span class="who"><b>${name}</b>${chip(e, k)}</span><span class="st">${e.open}</span></div>
    <div class="msgs"><span class="day">${e.today}</span>
      <div class="msg v"><p>${msg}</p><span class="mt">${time}</span></div>
      <div class="msg o"><p>${x.reply}</p><span class="mt">${x.time}<span class="dl">${check}${x.sent}</span></span></div>
    </div>
    <div class="composer"><span class="field"><span class="ph">${e.placeholder}</span><span class="typed">${x.reply}</span></span><span class="sendb">${sendIcon(e.rtl)}${e.send}</span></div>
  </div>`;
  };
  const tOutA = T.backA + 0.05;
  const sendX = e.rtl ? 178 : 902, backX = e.rtl ? 952 : 128;
  const P = [[800, 1700], [560, 1462], [sendX, 1486], [backX, 590], [600, 905], [sendX, 1486]];
  const segs = [[0, 1, T.curIn + 0.05, 0.7], [1, 2, 10.15, 0.6], [2, 3, 11.2, 0.6], [3, 4, 12.1, 0.6], [4, 2, 14.8, 0.5]];
  const clicks = [[P[1], T.clickA], [P[2], T.sendA], [P[3], T.backA], [P[4], T.clickB], [P[2], T.sendB]];
  const curAnim = [`curFade .25s ease-out ${s(T.curIn)} both`, `curOut .3s ease-in ${s(T.curOut)} forwards`].join(', ');
  const moveCss = segs.map(([a, b, t, d], j) => `@keyframes mv${j} { from { transform: translate(${P[a][0]}px, ${P[a][1]}px); } to { transform: translate(${P[b][0]}px, ${P[b][1]}px); } }`).join('\n');
  const moveAnim = segs.map(([a, b, t, d], j) => `mv${j} ${d}s cubic-bezier(.45,0,.2,1) ${s(t)} ${j === 0 ? 'both' : 'forwards'}`).join(', ');
  const ripples = clicks.map(([p, t]) => `<i class="rip" style="left:${p[0]}px;top:${p[1]}px;--t:${s(t)}"></i>`).join('');
  const pressAnim = clicks.map(([, t]) => `press .3s ease-out ${s(t)}`).join(', ');
  const logo = fs.readFileSync(path.join(ROOT, e.dir, 'logo.html'), 'utf8');

  const html = `<!doctype html>
<html lang="${e.lang}" dir="${e.rtl ? 'rtl' : 'ltr'}" data-duration="${D}" data-poster="${POSTER}">
<head>
<meta charset="utf-8">
<title>${e.title}</title>
${e.css.map((c) => `<link rel="stylesheet" href="${c}">`).join('\n')}
<link rel="stylesheet" href="stage.css">
<style>
${moveCss}
.cur { animation: ${moveAnim}; }
.cur .arrow { animation: ${pressAnim}; }
.cur .fade { animation: ${curAnim}; }
</style>
</head>
<body>
<!-- ${e.dir}: generated by f9-inbox/build.cjs; edit there. The unified inbox, drawn as the operator
     panel's Inbox (src/pages/app/InboxPage.tsx, src/components/inbox/ChannelBadge.tsx). -->
<div class="${e.storyClass}">
  <i class="orb o1"></i><i class="orb o2"></i>
  <div class="scene">
    <div class="counter"><span class="num">${nums}<span class="ok">${check}</span></span><span class="lab"><span class="la">${e.countA}</span><span class="lb">${e.countB}</span></span></div>
    <div class="win">
      <div class="wh"><span class="disc sm">${inboxIcon}</span><b>${e.inbox}</b><span class="scope">${e.scope}</span></div>
      <div class="tabs">${e.tabs.map((t, j) => `<span class="${j === 0 ? 'on' : ''}">${t}</span>`).join('')}</div>
    </div>
    <div class="clip">
    ${cards}
    </div>
    ${thread(e.a, 'ta', T.aIn, T.typeA, T.typeAd, T.sendA, tOutA)}
    ${thread(e.b, 'tb', T.bIn, T.typeB, T.typeBd, T.sendB, 99)}
    ${ripples}
    <div class="cur"><div class="fade"><svg class="arrow" viewBox="0 0 30 44"><path d="M3.2 2.6 L3.2 33.2 L10.4 26.4 L15.1 37.9 Q15.6 39 16.7 38.6 L20 37.2 Q21.1 36.7 20.6 35.6 L15.9 24.5 L25.6 24.5 Z" fill="#12141F" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/></svg></div></div>
  </div>

${logo}
  <p class="desc">${e.tagline}</p>
  <p class="title"><span class="disc">${inboxIcon}</span><span class="tt">${e.titleLine}</span></p>
</div>
</body>
</html>
`;
  fs.writeFileSync(path.join(ROOT, e.dir, 'index.html'), html);
  fs.writeFileSync(path.join(ROOT, e.dir, 'stage.css'), require('./stage-css.cjs')(e, { D, E, T, CLIP }));
}

for (const e of Object.values(ED)) build(e);
console.log(JSON.stringify({ D, E, POSTER, T }));
module.exports = { D, E, T };
