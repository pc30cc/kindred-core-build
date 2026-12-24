/**
 * A searchable IANA time zone picker: every zone the browser knows, each by
 * its name in the reader's language, its id (two zones may share a name) and
 * its offset (src/lib/timeZones.ts), the browser's own and the common ones first. The phone field's country picker
 * (src/components/phone/PhoneNumberField.tsx) is the same shape.
 */
import { useMemo, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Check, ChevronDown, Globe2, Search } from 'lucide-react';
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { PopoverContent } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { SUGGESTED_TIME_ZONES, browserTimeZone, filterTimeZones, timeZoneEntries, type TimeZoneEntry } from '@/lib/timeZones';

export interface TimeZoneSelectLabels {
  search: string;
  noResults: string;
  suggested: string;
  all: string;
}

export interface TimeZoneSelectProps {
  value: string;
  onChange: (zone: string) => void;
  /** The language zone names are shown in. */
  locale: string;
  labels: TimeZoneSelectLabels;
  disabled?: boolean;
  id?: string;
}

export function TimeZoneSelect({ value, onChange, locale, labels, disabled, id }: TimeZoneSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // The option Enter picks: the first match of what is typed, until the arrow
  // keys (or the pointer) move it. '' leaves the choice to cmdk (the first one).
  const [highlighted, setHighlighted] = useState('');
  // Naming every zone takes a moment: done when the list opens, not with the page.
  const entries = useMemo(() => (open ? timeZoneEntries(locale) : []), [locale, open]);
  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);
  // A stored zone the browser does not list (an old alias) is still shown.
  const selected = useMemo(() => timeZoneEntries(locale, [value || 'UTC'])[0], [locale, value]);
  const visible = useMemo(() => filterTimeZones(entries, query), [entries, query]);
  const suggested = useMemo(
    () => (query ? [] : [...new Set([browserTimeZone(), ...SUGGESTED_TIME_ZONES])]
      .map((z) => (z ? byId.get(z) : undefined)).filter((e): e is TimeZoneEntry => Boolean(e))),
    [byId, query],
  );

  const search = (text: string) => {
    const first = text ? filterTimeZones(entries, text)[0] : undefined;
    setQuery(text);
    setHighlighted(first ? `a-${first.id}` : '');
  };

  const choose = (zone: string) => {
    onChange(zone);
    setOpen(false);
    setQuery('');
  };

  const nameOf = (entry: TimeZoneEntry) => (
    <>
      {entry.name}
      {entry.name !== entry.id && <span className="ms-1.5 text-xs text-muted-foreground" dir="ltr">{entry.id}</span>}
    </>
  );

  const renderItem = (entry: TimeZoneEntry, keyPrefix: string) => (
    <CommandItem
      key={`${keyPrefix}-${entry.id}`}
      value={`${keyPrefix}-${entry.id}`}
      onSelect={() => choose(entry.id)}
      className="gap-2.5 py-2"
      data-testid={`timezone-option-${entry.id}`}
    >
      <span className="flex-1 truncate">{nameOf(entry)}</span>
      <span className="font-mono text-xs text-muted-foreground" dir="ltr">{entry.offset}</span>
      <Check className={cn('h-4 w-4 text-primary', entry.id === selected.id ? 'opacity-100' : 'opacity-0')} />
    </CommandItem>
  );

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(o) => { setOpen(o); search(''); }}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          title={selected.id}
          data-testid="timezone-trigger"
          className="flex h-10 w-full items-center gap-2 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Globe2 className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="flex-1 truncate text-start">{nameOf(selected)}</span>
          <span className="font-mono text-xs text-muted-foreground" dir="ltr">{selected.offset}</span>
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="min-w-[20rem] max-w-[calc(100vw-2rem)] p-0"
        style={{ width: 'var(--radix-popper-anchor-width)' }}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <Command shouldFilter={false} value={highlighted} onValueChange={setHighlighted} className="rounded-xl">
          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder={labels.search}
              data-testid="timezone-search"
              className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <CommandList className="max-h-72">
            <CommandEmpty>{labels.noResults}</CommandEmpty>
            {suggested.length > 0 && (
              <CommandGroup heading={labels.suggested}>{suggested.map((e) => renderItem(e, 's'))}</CommandGroup>
            )}
            {visible.length > 0 && (
              <CommandGroup heading={query ? undefined : labels.all}>{visible.map((e) => renderItem(e, 'a'))}</CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </PopoverPrimitive.Root>
  );
}
