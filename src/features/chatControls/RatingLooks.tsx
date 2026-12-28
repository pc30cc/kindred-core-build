/** The look of the rating as four drawn choices: the template's own, stars, faces, numbers. */
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Angry, Check, Frown, Laugh, Meh, Smile, Star } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { toPersianDigits } from '@/lib/persian-digits';
import { cn } from '@/lib/utils';
import { RATING_STYLES, type RatingStyle } from '../../../shared/widgetControls';

const FACES = [Angry, Frown, Meh, Smile, Laugh];
/** Each is drawn as it stands once a visitor has chosen the fourth of the five. */
const CHOSEN = 4;

function Drawn({ look }: { look: Exclude<RatingStyle, 'auto'> }) {
  const { locale } = useTranslation();
  return (
    <span className="flex items-center gap-0.5" aria-hidden data-rating-drawn={look}>
      {[1, 2, 3, 4, 5].map((n) => {
        const on = n === CHOSEN;
        if (look === 'stars') return <Star key={n} className={cn('h-4 w-4', n <= CHOSEN ? 'fill-warning text-warning' : 'text-muted-foreground/50')} />;
        if (look === 'faces') {
          const Face = FACES[n - 1];
          return <Face key={n} className={cn('h-4 w-4', on ? 'text-primary' : 'text-muted-foreground/60')} />;
        }
        return (
          <span key={n} className={cn('flex h-4 w-4 items-center justify-center rounded text-[10px] font-medium', on ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
            {locale === 'fa' ? toPersianDigits(String(n)) : n}
          </span>
        );
      })}
    </span>
  );
}

export function RatingLooks({ labelledBy, describedBy, value, own, planned, onChange }: {
  labelledBy: string;
  /** Of the line under the choices, when there is one. */
  describedBy: string | undefined;
  value: RatingStyle;
  /** How the worn template shows a rating by itself. */
  own: Exclude<RatingStyle, 'auto'>;
  /** Without the plan the only way is back to the template's own. */
  planned: boolean;
  onChange: (look: RatingStyle) => void;
}) {
  const { t } = useTranslation();
  return (
    <RadioGroupPrimitive.Root
      aria-labelledby={labelledBy} aria-describedby={describedBy} value={value} onValueChange={(look) => onChange(look as RatingStyle)}
      className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-rating-looks
    >
      {RATING_STYLES.map((look) => (
        <RadioGroupPrimitive.Item
          key={look} value={look} disabled={!planned && look !== 'auto'} data-rating-style={look}
          className={cn(
            'relative flex flex-col items-center justify-between gap-2 rounded-xl border bg-background px-2 pb-2.5 pt-6 text-center transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
            'disabled:cursor-not-allowed disabled:opacity-60',
            value === look ? 'border-foreground ring-1 ring-foreground' : 'border-border/70 hover:border-foreground/25',
          )}
        >
          {value === look && (
            <span className="absolute start-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-foreground text-background">
              <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden />
            </span>
          )}
          <Drawn look={look === 'auto' ? own : look} />
          <span className="text-xs font-medium leading-tight">{t(`chatControls.rating.looks.${look}`)}</span>
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}
