import { useState, useRef } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Upload, FileText, ChevronRight, ChevronLeft, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import { typedTags } from '@/lib/typedTags';
import { contactSaveError, parseCSV, CONTACT_FIELDS } from './utils';
import { contactColumn, readCsvFile } from './importFile';
import { useBulkCreateContacts } from '@/hooks/useContacts';
import { refusedContactField, type ContactRowField } from '../../../shared/contactRow';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | undefined;
}

type Step = 'upload' | 'map' | 'preview' | 'done';

const STEPS: Array<{ key: Step; label: TranslationKey }> = [
  { key: 'upload', label: 'contacts.importWizard.stepUpload' },
  { key: 'map', label: 'contacts.importWizard.stepMap' },
  { key: 'preview', label: 'contacts.importWizard.stepPreview' },
  { key: 'done', label: 'contacts.importWizard.stepDone' },
];

type TextField = 'name' | 'email' | 'phone' | 'notes';
type ImportedContact = Partial<Record<TextField, string>> & { tags?: string[]; metadata: Record<string, string> };

/** The word of the column a refused row is told about. */
const FIELD_LABELS: Record<ContactRowField, TranslationKey> = {
  name: 'contacts.colName', email: 'contacts.email', phone: 'contacts.phone', tags: 'contacts.tags', notes: 'contacts.notes',
};
/** Between the tags of a cell: what a person types there, and the export's `|`. */
const TAG_CELL = /[|,\u060C;\u061B\n]/;
/** Rows a list of the preview shows. */
const SHOWN_ROWS = 50;

export function ContactImportWizard({ open, onOpenChange, workspaceId }: Props) {
  const { t, dir, locale } = useTranslation();
  const [step, setStep] = useState<Step>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  // What a file that is not Unicode was read as.
  const [encoding, setEncoding] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<{ inserted: number; duplicates: number; skipped: number; refused: number; failed: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bulkCreate = useBulkCreateContacts(workspaceId);

  const reset = () => {
    setStep('upload');
    setFile(null);
    setHeaders([]);
    setRows([]);
    setMapping({});
    setEncoding(null);
    setResult(null);
  };

  const handleClose = (val: boolean) => {
    if (!val) reset();
    onOpenChange(val);
  };

  const autoMap = (hdrs: string[]) => {
    const m: Record<string, string> = {};
    hdrs.forEach((h) => {
      m[h] = contactColumn(h) ?? '__skip__';
    });
    return m;
  };

  const handleFile = async (f: File) => {
    setFile(f);
    const read = await readCsvFile(f, locale).catch(() => ({ text: '', encoding: null }));
    const parsed = parseCSV(read.text);
    if (!parsed.headers.length) {
      toast({ title: t('contacts.importWizard.emptyFile'), description: t('contacts.importWizard.emptyFileDesc'), variant: 'destructive' });
      return;
    }
    setHeaders(parsed.headers);
    setRows(parsed.rows);
    setMapping(autoMap(parsed.headers));
    setEncoding(read.encoding);
    setStep('map');
  };

  const buildContacts = () => {
    const contacts: ImportedContact[] = [];
    // Rows the server would refuse: left out and named, the rest goes in.
    const refused: Array<{ row: ImportedContact; field: ContactRowField }> = [];
    let skipped = 0;
    rows.forEach((row) => {
      const c: ImportedContact = { metadata: {} };
      headers.forEach((h, i) => {
        const target = mapping[h];
        const val = (row[i] ?? '').trim();
        if (!target || target === '__skip__' || !val) return;
        if (target === 'tags') {
          c.tags = typedTags(val, TAG_CELL);
        } else if (target === 'company') {
          c.metadata = { ...c.metadata, company: val };
        } else {
          c[target as TextField] = val;
        }
      });
      if (!c.name && !c.email && !c.phone) {
        skipped++;
        return;
      }
      const field = refusedContactField(c);
      if (field) refused.push({ row: c, field });
      else contacts.push(c);
    });
    return { contacts, refused, skipped };
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      const { contacts, refused, skipped } = buildContacts();
      const res = await bulkCreate.mutateAsync(contacts);
      setResult({ inserted: res.inserted, duplicates: res.duplicates, skipped, refused: refused.length, failed: res.failed });
      setStep('done');
      if (res.failed > 0) {
        toast({ title: t('contacts.importWizard.partial', { count: res.failed }), description: contactSaveError(res.error, t), variant: 'destructive' });
      }
    } catch (e) {
      toast({ title: t('contacts.importFailed'), description: contactSaveError(e, t), variant: 'destructive' });
    } finally {
      setImporting(false);
    }
  };

  const stepIndex = STEPS.findIndex((s) => s.key === step);
  const previewBuild = step === 'preview' ? buildContacts() : null;
  // A contact is a name, an e-mail or a phone: without one of them no row goes in.
  const identified = headers.some((h) => ['name', 'email', 'phone'].includes(mapping[h]));
  const whyOff = step === 'map' && !identified ? t('contacts.importWizard.chooseColumns')
    : previewBuild && !previewBuild.contacts.length ? t('contacts.importWizard.nothingToImport') : null;
  const readAs = encoding && (
    <p data-latin-digits="" className="flex items-start gap-1.5 rounded-md border border-warning/30 bg-warning/5 p-2.5 text-xs text-foreground">
      <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
      {t('contacts.importWizard.readAs', { encoding })}
    </p>
  );

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-2xl" dir={dir}>
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle>{t('contacts.importWizard.title')}</DialogTitle>
          <DialogDescription>{t('contacts.importWizard.description')}</DialogDescription>
        </DialogHeader>

        {/* Steps indicator */}
        <div className="flex items-center gap-2 py-2">
          {STEPS.map((s, i) => (
            <div key={s.key} className="flex items-center gap-2 flex-1">
              <div className={cn(
                'w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold border-2 shrink-0',
                step === s.key ? 'bg-primary text-primary-foreground border-primary' :
                  stepIndex > i ? 'bg-success/20 text-success border-success/40' :
                  'bg-muted text-muted-foreground border-border',
              )}>
                {stepIndex > i ? <CheckCircle2 className="w-3.5 h-3.5" /> : i + 1}
              </div>
              <span className={cn(
                'text-xs font-medium',
                // A phone has room for the name of the current step only.
                step === s.key ? 'text-foreground' : 'sr-only text-muted-foreground sm:not-sr-only',
              )}>{t(s.label)}</span>
              {i < 3 && <div className="flex-1 h-px bg-border" />}
            </div>
          ))}
        </div>

        {step === 'upload' && (
          <div
            className="border-2 border-dashed border-border rounded-lg p-10 text-center hover:border-primary/50 transition-colors cursor-pointer"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files[0];
              if (f) handleFile(f);
            }}
          >
            <Upload className="w-12 h-12 mx-auto text-muted-foreground/40 mb-3" />
            <p className="text-sm font-semibold text-foreground">{t('contacts.importWizard.drop')}</p>
            <p className="text-xs text-muted-foreground mt-1">{t('contacts.importWizard.browse')}</p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                // The same file, corrected, can be picked again.
                e.target.value = '';
                if (f) handleFile(f);
              }}
            />
            <p className="text-[11px] text-muted-foreground mt-4">
              {t('contacts.importWizard.supported')}{' '}
              <span className="text-foreground">
                {CONTACT_FIELDS.map((f) => t(f.key === 'tags' ? 'contacts.tags' : f.label)).join(dir === 'rtl' ? '، ' : ', ')}
              </span>
            </p>
          </div>
        )}

        {step === 'map' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground bg-secondary/50 p-2.5 rounded-md">
              <FileText className="w-4 h-4" />
              <span className="truncate flex-1" dir="auto">{file?.name}</span>
              <span className="text-xs">{t('contacts.importWizard.rows', { count: rows.length })}</span>
            </div>
            {readAs}
            <ScrollArea className="max-h-[300px] pe-3">
              <div className="space-y-2">
                {headers.map((h) => (
                  <div key={h} className="grid grid-cols-2 gap-3 items-center">
                    <Label className="text-sm truncate text-start" dir="auto">{h}</Label>
                    <Select value={mapping[h] || '__skip__'} onValueChange={(v) => setMapping((p) => ({ ...p, [h]: v }))}>
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__skip__">{t('contacts.importWizard.skipColumn')}</SelectItem>
                        {CONTACT_FIELDS.map((f) => (
                          <SelectItem key={f.key} value={f.key}>{t(f.label)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </ScrollArea>
          </div>
        )}

        {step === 'preview' && previewBuild && (
          <div className="min-w-0 space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{t('contacts.importWizard.ready')}</span>
              <div className="flex gap-3">
                <span className="font-semibold text-success">{t('contacts.importWizard.valid', { count: previewBuild.contacts.length })}</span>
                {previewBuild.skipped > 0 && (
                  <span className="font-semibold text-warning">{t('contacts.importWizard.skipped', { count: previewBuild.skipped })}</span>
                )}
                {previewBuild.refused.length > 0 && (
                  <span className="font-semibold text-destructive">{t('contacts.importWizard.refused', { count: previewBuild.refused.length })}</span>
                )}
              </div>
            </div>
            {readAs}
            {previewBuild.refused.length > 0 && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs">
                <p className="flex items-start gap-1.5 text-foreground">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-destructive" />
                  {t('contacts.importWizard.refusedHint')}
                </p>
                <ul className="mt-1.5 max-h-28 overflow-y-auto space-y-1">
                  {previewBuild.refused.slice(0, SHOWN_ROWS).map(({ row, field }, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="truncate text-muted-foreground" dir="auto">
                        {[row.name, row.email, row.phone].filter(Boolean).join(' · ')}
                      </span>
                      <span className="shrink-0 ms-auto font-medium text-destructive">{t('contacts.importWizard.refusedField', { field: t(FIELD_LABELS[field]) })}</span>
                    </li>
                  ))}
                </ul>
                {previewBuild.refused.length > SHOWN_ROWS && (
                  <p className="mt-1.5 text-center text-muted-foreground">
                    {t('contacts.importWizard.moreRows', { count: previewBuild.refused.length - SHOWN_ROWS })}
                  </p>
                )}
              </div>
            )}
            <div className="max-h-[300px] overflow-auto border border-border rounded-md">
              <table className="w-full text-xs">
                <thead className="bg-secondary/50 sticky top-0">
                  <tr>
                    <th className="text-start p-2 font-semibold">{t('contacts.name')}</th>
                    <th className="text-start p-2 font-semibold">{t('contacts.email')}</th>
                    <th className="text-start p-2 font-semibold">{t('contacts.phone')}</th>
                    <th className="text-start p-2 font-semibold">{t('contacts.tags')}</th>
                  </tr>
                </thead>
                <tbody>
                  {previewBuild.contacts.slice(0, SHOWN_ROWS).map((c, i) => (
                    <tr key={i} className="border-t border-border">
                      <td className="p-2">{c.name || '—'}</td>
                      <td className="p-2 text-muted-foreground" data-latin-digits="">{c.email || '—'}</td>
                      <td className="p-2 text-muted-foreground" data-latin-digits="">{c.phone || '—'}</td>
                      <td className="p-2 text-muted-foreground">{(c.tags ?? []).join(', ') || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {previewBuild.contacts.length > SHOWN_ROWS && (
                <p className="p-2 text-xs text-center text-muted-foreground">
                  {t('contacts.importWizard.moreRows', { count: previewBuild.contacts.length - SHOWN_ROWS })}
                </p>
              )}
            </div>
          </div>
        )}

        {step === 'done' && result && (
          <div className="text-center py-8">
            <div className="w-16 h-16 rounded-full bg-success/15 flex items-center justify-center mx-auto mb-3">
              <CheckCircle2 className="w-8 h-8 text-success" />
            </div>
            <p className="text-base font-semibold text-foreground">{t('contacts.importDoneTitle')}</p>
            <p className="text-sm font-medium text-success mt-1">
              {t('contacts.importDoneCount', { count: String(result.inserted) })}
            </p>
            {result.duplicates > 0 && (
              <p className="text-sm text-muted-foreground mt-1">
                {t('contacts.importDoneDuplicates', { count: String(result.duplicates) })}
              </p>
            )}
            {result.skipped > 0 && (
              <p className="text-sm text-muted-foreground mt-1">
                {t('contacts.importDoneBlank', { count: String(result.skipped) })}
              </p>
            )}
            {result.refused > 0 && (
              <p className="text-sm text-muted-foreground mt-1">
                {t('contacts.importWizard.doneRefused', { count: result.refused })}
              </p>
            )}
            {result.failed > 0 && (
              <p className="text-sm font-medium text-destructive mt-1">
                {t('contacts.importWizard.partial', { count: result.failed })}
              </p>
            )}
          </div>
        )}

        {whyOff && <p id="import-why-off" role="status" className="text-xs text-muted-foreground text-end">{whyOff}</p>}
        <div className="flex justify-between pt-2">
          {step !== 'upload' && step !== 'done' && (
            <Button variant="outline" onClick={() => setStep(step === 'preview' ? 'map' : 'upload')}>
              <ChevronLeft className="w-4 h-4 me-1 rtl:rotate-180" />{t('contacts.back')}
            </Button>
          )}
          <div className="flex-1" />
          {step === 'map' && (
            <Button onClick={() => setStep('preview')} disabled={!identified} aria-describedby={whyOff ? 'import-why-off' : undefined}>
              {t('contacts.importWizard.stepPreview')} <ChevronRight className="w-4 h-4 ms-1 rtl:rotate-180" />
            </Button>
          )}
          {step === 'preview' && (
            <Button onClick={handleImport} disabled={importing || !previewBuild?.contacts.length} aria-describedby={whyOff ? 'import-why-off' : undefined}>
              {importing ? <><Loader2 className="w-4 h-4 me-1.5 animate-spin" />{t('contacts.importWizard.importing')}</> : t('contacts.importWizard.importCount', { count: previewBuild?.contacts.length ?? 0 })}
            </Button>
          )}
          {step === 'done' && (
            <Button onClick={() => handleClose(false)}>{t('contacts.importWizard.close')}</Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
