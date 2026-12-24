/** What the contacts import makes of a person's file: its letters, and which column is what. */
import type { Locale } from '@/i18n/config';
import { foldForSearch } from '@/lib/searchText';
import type { CONTACT_FIELDS } from './utils';

/** The letters Excel writes a plain "CSV" file in, on a Windows of that language. */
const LEGACY_ENCODING: Record<Locale, string> = { fa: 'windows-1256', tr: 'windows-1254', en: 'windows-1252' };

/** The file as text; `encoding` names what it was read as when it is not Unicode. */
export async function readCsvFile(file: File, locale: Locale): Promise<{ text: string; encoding: string | null }> {
  const bytes = new Uint8Array(await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  }));
  // Excel's "Unicode Text" starts with a UTF-16 mark; the decoder takes the mark away.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: null };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: null };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: null };
  } catch {
    const encoding = LEGACY_ENCODING[locale];
    const text = new TextDecoder(encoding).decode(bytes);
    // Windows-1256 has no Persian yeh: Excel wrote the Arabic one in its place.
    return { text: locale === 'fa' ? text.replace(/\u064A/g, '\u06CC').replace(/\u0643/g, '\u06A9') : text, encoding };
  }
}

type ContactColumn = (typeof CONTACT_FIELDS)[number]['key'];

/** The headings people and other programs give each column. */
const COLUMN_NAMES: Record<ContactColumn, string[]> = {
  name: [
    'name', 'full name', 'contact', 'contact name', 'customer', 'customer name', 'display name',
    'نام', 'اسم', 'نام کامل', 'نام و نام خانوادگی', 'نام مشتری', 'نام مخاطب', 'مشتری', 'مخاطب',
    'ad', 'isim', 'ad soyad', 'adı soyadı', 'isim soyisim', 'müşteri', 'müşteri adı', 'kişi', 'kişi adı',
  ],
  email: [
    'email', 'email address', 'mail',
    'ایمیل', 'آدرس ایمیل', 'نشانی ایمیل', 'پست الکترونیک', 'پست الکترونیکی', 'رایانامه',
    'eposta', 'eposta adresi', 'elektronik posta',
  ],
  phone: [
    'phone', 'phone number', 'tel', 'telephone', 'mobile', 'mobile number', 'mobile phone', 'cell', 'cell phone',
    'تلفن', 'شماره', 'شماره تلفن', 'تلفن همراه', 'شماره همراه', 'شماره تلفن همراه', 'موبایل', 'شماره موبایل', 'همراه', 'تلفن تماس', 'شماره تماس',
    'telefon', 'telefon no', 'telefon numarası', 'cep', 'cep telefonu', 'cep no', 'gsm',
  ],
  tags: [
    'tags', 'tag', 'segments', 'segment', 'labels', 'label',
    'برچسب', 'برچسب ها', 'تگ', 'تگ ها',
    'etiket', 'etiketler',
  ],
  company: [
    'company', 'company name', 'org', 'organization', 'organisation',
    'شرکت', 'نام شرکت', 'سازمان', 'نام سازمان',
    'şirket', 'şirket adı', 'firma', 'firma adı', 'kurum', 'kuruluş',
  ],
  notes: [
    'notes', 'note', 'comment', 'comments',
    'یادداشت', 'یادداشت ها', 'توضیح', 'توضیحات',
    'not', 'notlar', 'açıklama', 'yorum',
  ],
};

/** A heading as its letters and digits alone: «E-Mail», «شماره‌تلفن:» and «شماره تلفن» read as their names. */
const columnKey = (heading: string) => foldForSearch(heading).replace(/[^\p{L}\p{N}]/gu, '');

const COLUMNS = new Map(
  (Object.entries(COLUMN_NAMES) as Array<[ContactColumn, string[]]>).flatMap(([column, names]) => names.map((name) => [columnKey(name), column] as const)),
);

/** What a column of this heading holds; null when nothing says so. */
export const contactColumn = (heading: string): ContactColumn | null => COLUMNS.get(columnKey(heading)) ?? null;
