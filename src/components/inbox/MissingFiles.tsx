/**
 * The files of a customer's message that did not come (refused, or not to be
 * had from the messenger), each as a card in the bubble: its name, or its kind
 * when the messenger gave none, and why, so the operator can ask for it
 * another way. There is nothing to open or download.
 */
import { FileX } from 'lucide-react';
import { missingFileLine, missingFileName, type MissingFile } from '../../../shared/channels/missingFile';

export function MissingFiles({ files, t, locale, dir }: {
  files: readonly MissingFile[] | null | undefined;
  t: (key: string) => string;
  locale: string;
  dir: 'ltr' | 'rtl';
}) {
  if (!files?.length) return null;
  return (
    <div className="flex flex-col gap-1.5 mb-1">
      {files.map((file, i) => (
        <div
          key={i}
          dir={dir}
          data-inbox="missing-file"
          data-reason={file.reason}
          className="flex w-full max-w-[280px] items-center gap-2.5 rounded-lg border border-dashed border-border bg-background/60 px-2.5 py-2"
        >
          <div className="w-8 h-8 rounded-md bg-secondary flex items-center justify-center shrink-0 text-muted-foreground">
            <FileX className="w-4 h-4" aria-hidden />
          </div>
          <div className="flex-1 min-w-0">
            <div dir={file.name ? 'auto' : undefined} data-latin-digits={file.name ? '' : undefined} className="text-[12px] font-medium text-foreground truncate" title={file.name ?? undefined}>
              {missingFileName(file, t)}
            </div>
            <div className="text-[11px] leading-snug text-muted-foreground">{missingFileLine(file, t, locale)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
