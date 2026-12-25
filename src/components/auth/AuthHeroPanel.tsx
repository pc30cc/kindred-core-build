import { MessageSquare, Phone, Sparkles, BarChart3, Zap, Bot, MicOff, Camera, Video, PhoneOff } from 'lucide-react';
import { LoopVideo } from '@/components/site/LoopVideo';
import callerWoman from '@/assets/caller-woman.jpg';
import callerWomanIntl from '@/assets/caller-woman-respok.jpg';
import operatorMan from '@/assets/operator-man.jpg';
import { useTranslation } from '@/i18n';
import { useInternationalMode } from '@/lib/internationalMode';
import { siApple, siAndroid, siMacos, siPwa, siWoocommerce, siWordpress, siTelegram, siWhatsapp, siInstagram } from 'simple-icons';
import { ShoppingCart, Server } from 'lucide-react';

const PLUGINS = [
  { label: 'WordPress', fa: 'وردپرس', path: siWordpress.path, color: `#${siWordpress.hex}` },
  { label: 'WooCommerce', fa: 'ووکامرس', path: siWoocommerce.path, color: `#${siWoocommerce.hex}` },
  { label: 'OpenCart', fa: 'اپن‌کارت', Icon: ShoppingCart, color: '#23A1D1' },
  { label: 'WHMCS', fa: 'WHMCS', Icon: Server, color: '#4B8C2C' },
  { label: 'Telegram', fa: 'تلگرام', path: siTelegram.path, color: `#${siTelegram.hex}` },
  { label: 'WhatsApp', fa: 'واتس‌اپ', path: siWhatsapp.path, color: `#${siWhatsapp.hex}` },
  { label: 'Instagram', fa: 'اینستاگرام', path: siInstagram.path, color: `#${siInstagram.hex}` },
];

const WINDOWS_PATH = 'M0 3.449 9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801';

const PLATFORMS = [
  { label: 'iOS', fa: 'آی‌اواس', path: siApple.path, color: '#000000' },
  { label: 'Android', fa: 'اندروید', path: siAndroid.path, color: `#${siAndroid.hex}` },
  { label: 'Windows', fa: 'ویندوز', path: WINDOWS_PATH, color: '#0078D4' },
  { label: 'macOS', fa: 'مک‌اواس', path: siMacos.path, color: '#000000' },
  { label: 'PWA', fa: 'وب‌اپ', path: siPwa.path, color: `#${siPwa.hex}` },
];

interface Props {
  title: string;
  subtitle: string;
  className?: string;
}

const CHIPS = [
  { icon: MessageSquare, label: 'Live Chat', tr: 'Canlı Sohbet', fa: 'چت زنده' },
  { icon: Bot, label: 'AI Agent', tr: 'AI Asistanı', fa: 'دستیار هوشمند' },
  { icon: Phone, label: 'Call Center', tr: 'Çağrı Merkezi', fa: 'مرکز تماس' },
  { icon: BarChart3, label: 'Analytics', tr: 'Analitik', fa: 'تحلیل و آمار' },
  { icon: Zap, label: 'Automation', tr: 'Otomasyon', fa: 'خودکارسازی' },
  { icon: Sparkles, label: 'Smart Inbox', tr: 'Akıllı Gelen Kutusu', fa: 'صندوق هوشمند' },
];


/** Light aurora showcase panel for auth screens — same language as the WebYar landing hero. */
export function AuthHeroPanel({ title, subtitle, className }: Props) {
  const { t, locale } = useTranslation();
  const isFa = locale === 'fa';
  // The International edition shows its own caller in the phone: the same
  // AI-generated woman and room as the Iranian edition's clip, without a
  // headscarf (generated with Lovable, like caller-woman.mp4).
  const international = useInternationalMode();
  return (
    <div className={`relative hidden overflow-hidden border-s border-border/60 bg-secondary/40 text-foreground lg:flex ${className ?? ''}`}>
      {/* Aurora backdrop */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="animate-aurora absolute -top-40 start-[10%] h-[520px] w-[520px] rounded-full bg-primary/20 blur-[110px]" />
        <div className="animate-aurora absolute top-24 end-[5%] h-[460px] w-[460px] rounded-full bg-brand-sky/20 blur-[110px]" style={{ animationDelay: '-6s' }} />
        <div className="animate-aurora absolute -bottom-40 start-1/3 h-[340px] w-[340px] rounded-full bg-brand-violet/15 blur-[100px]" style={{ animationDelay: '-12s' }} />
        <div className="bg-grid absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black_35%,transparent_80%)]" />
      </div>

      <div className="relative z-10 flex w-full flex-col items-center justify-center p-12 text-center">
        <h2 className="max-w-md text-3xl font-extrabold leading-tight tracking-tight text-foreground xl:text-4xl">
          {title}
        </h2>
        <p className="mt-4 max-w-md text-base leading-relaxed text-muted-foreground">{subtitle}</p>

        {/* Product preview: phone video call + native apps */}
        <div className="relative mt-10 flex items-center justify-center">
          <div className="relative aspect-[9/19.5] w-[230px] rounded-[44px] border border-border bg-background p-[9px] shadow-glow ring-1 ring-foreground/10">
            <div className="relative h-full w-full overflow-hidden rounded-[36px] bg-secondary">
              <div className="absolute top-2 left-1/2 z-20 h-[20px] w-[72px] -translate-x-1/2 rounded-full bg-background" />
              <LoopVideo
                // A new source needs a new <video>: the edition can become known after the first paint.
                key={international ? 'intl' : 'iran'}
                src={international ? '/auth-media/caller-woman-respok.mp4' : '/auth-media/caller-woman.mp4'}
                poster={international ? callerWomanIntl : callerWoman}
                title={t('teamCall.callVideo')}
                className="absolute inset-0 h-full w-full object-cover object-top"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-background/40 via-transparent to-background/70" />
              <div className="relative flex flex-col items-center pt-9 text-center">
                <div className="h-2 w-20 rounded-full bg-foreground/40" />
                <div dir="ltr" className="mt-1.5 text-[10px] text-foreground/80">02:14</div>
              </div>
              <div className="absolute bottom-20 end-3 h-20 w-14 overflow-hidden rounded-xl border-2 border-foreground/30 shadow-lg">
                <LoopVideo src="/auth-media/operator-man.mp4" poster={operatorMan} title={t('inbox.operator')} className="h-full w-full object-cover" />
              </div>
              <div className="absolute inset-x-0 bottom-6 flex justify-center gap-2.5">
                {[MicOff, Camera, Video].map((I, i) => (
                  <span key={i} className="glass flex h-10 w-10 items-center justify-center rounded-full">
                    <I className="h-4 w-4 text-foreground" />
                  </span>
                ))}
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-destructive">
                  <PhoneOff className="h-4 w-4 text-destructive-foreground" />
                </span>
              </div>
            </div>
          </div>

          {/* Native app badges */}
          <div className="absolute -start-20 top-4 flex flex-col gap-3">
            {PLATFORMS.map((p, i) => (
              <div key={p.label} className="glass flex items-center gap-2 rounded-2xl px-3 py-2 shadow-sm" style={{ transform: `translateX(${i % 2 ? -12 : 0}px)` }}>
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-background">
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill={p.color} aria-hidden><path d={p.path} /></svg>
                </span>
                <span className="text-xs font-semibold text-foreground">{isFa ? p.fa : p.label}</span>
              </div>
            ))}
          </div>
        </div>


        <div dir="ltr" className="relative mt-10 w-full max-w-lg overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_15%,black_85%,transparent)]">
          <div className="animate-marquee flex w-max gap-2 pe-2">
            {[...CHIPS, ...CHIPS].map(({ icon: Icon, label, tr, fa }, i) => (
              <span key={i} className="glass inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-foreground/80">
                <Icon className="h-3.5 w-3.5 text-primary" />
                {isFa ? fa : locale === 'tr' ? tr : label}
              </span>
            ))}
          </div>
        </div>

        <div className="mt-4 flex max-w-lg flex-wrap items-center justify-center gap-1.5">
          {PLUGINS.map((p) => (
            <span key={p.label} className="glass inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium text-muted-foreground">
              {p.Icon ? (
                <p.Icon className="h-3 w-3" style={{ color: p.color }} />
              ) : (
                <svg viewBox="0 0 24 24" className="h-3 w-3" fill={p.color} aria-hidden><path d={p.path} /></svg>
              )}
              {isFa ? p.fa : p.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
