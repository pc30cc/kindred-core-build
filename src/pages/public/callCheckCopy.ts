/** The call check page's words. Its own file: the page is opened by a link, by people who are not users of the panel. */
import type { CheckRoute } from '@/lib/callCheck';

export type CheckNetwork = 'mci' | 'irancell' | 'rightel' | 'wifi' | 'other';

export interface CallCheckCopy {
  title: string;
  intro: string;
  network: string;
  networks: Record<CheckNetwork, string>;
  start: string;
  again: string;
  running: string;
  routes: Record<CheckRoute, string>;
  waiting: string;
  connecting: string;
  measuring: string;
  worked: string;
  failed: string;
  done: string;
  notSent: string;
  expired: string;
  unavailable: string;
}

const fa: CallCheckCopy = {
  title: 'آزمایش تماس',
  intro: 'این صفحه از گوشی شما یک تماس آزمایشی می‌گیرد و می‌بیند از کدام مسیر وصل می‌شود. دوربین و میکروفون روشن نمی‌شود. حدود پنج دقیقه طول می‌کشد و نزدیک ۵۰ مگابایت اینترنت مصرف می‌کند. فیلترشکن را خاموش کنید و صفحه را باز نگه دارید.',
  network: 'الان با کدام اینترنت وصل هستید؟',
  networks: { mci: 'همراه اول', irancell: 'ایرانسل', rightel: 'رایتل', wifi: 'وای‌فای', other: 'دیگر' },
  start: 'شروع آزمایش',
  again: 'آزمایش دوباره',
  running: 'در حال آزمایش. صفحه را نبندید.',
  routes: { direct: 'مسیر مستقیم', own: 'رلهٔ ما', 'cf-udp': 'رلهٔ خارج، راه اول', 'cf-tls': 'رلهٔ خارج، راه دوم', 'cf-tcp': 'رلهٔ خارج، راه سوم' },
  waiting: 'در نوبت',
  connecting: 'در حال وصل شدن',
  measuring: 'وصل شد، در حال سنجش',
  worked: 'کار کرد',
  failed: 'کار نکرد',
  done: 'تمام شد و نتیجه برای ما فرستاده شد. ممنون.',
  notSent: 'آزمایش تمام شد ولی نتیجه فرستاده نشد. از این صفحه عکس بگیرید و بفرستید.',
  expired: 'این لینک دیگر معتبر نیست. لینک تازه بخواهید.',
  unavailable: 'الان نمی‌شود آزمایش را شروع کرد. اینترنت را بررسی کنید و صفحه را دوباره باز کنید.',
};

const en: CallCheckCopy = {
  title: 'Call check',
  intro: 'This page places a test call from your phone and finds out which path connects. Your camera and microphone stay off. It takes about five minutes and about 50 MB of data. Turn off any VPN and keep the page open.',
  network: 'Which connection are you on now?',
  networks: { mci: 'MCI', irancell: 'Irancell', rightel: 'Rightel', wifi: 'Wi-Fi', other: 'Other' },
  start: 'Start the check',
  again: 'Check again',
  running: 'Checking. Keep this page open.',
  routes: { direct: 'Direct path', own: 'Our relay', 'cf-udp': 'Relay abroad, first way', 'cf-tls': 'Relay abroad, second way', 'cf-tcp': 'Relay abroad, third way' },
  waiting: 'Waiting',
  connecting: 'Connecting',
  measuring: 'Connected, measuring',
  worked: 'Worked',
  failed: 'Did not work',
  done: 'Finished, and the result was sent to us. Thank you.',
  notSent: 'Finished, but the result could not be sent. Take a screenshot of this page and send it.',
  expired: 'This link is no longer valid. Ask for a new one.',
  unavailable: 'The check cannot start now. Check your connection and open the page again.',
};

export function callCheckCopy(locale: string): CallCheckCopy {
  return locale === 'fa' ? fa : en;
}
