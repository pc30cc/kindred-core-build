/**
 * Every CSV this product writes is data to a spreadsheet: a text that starts
 * like a formula stays text, numbers and plain phone numbers stay as they are,
 * and the file says it is UTF-8 (BOM), so Persian and Turkish read right.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fa from '@/i18n/locales/fa';
import type { Contact } from '@/types/models';
import type { OperatorActivityStats } from '@/lib/operator-activity-api';
import { makeFakeSupabase } from '../ai-agent/helpers/engineFixtures.js';

let fakeSb: ReturnType<typeof makeFakeSupabase>;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));

const { exportContactsToCSV, parseCSV } = await import('@/features/contacts/utils');
const { contactColumn } = await import('@/features/contacts/importFile');
const { exportSummaryCsv, exportDetailedCsv, exportOperatorCsv } = await import('@/lib/operator-activity-export');
const { exportRegressionBatchCsv } = await import('../../../server/services/ai-agent/regressionRunner.js');
const { contactsCsv } = await import('../../../server/services/billing/locks/exportWorker.js');
const { csvCell, csvFile, csvText } = await import('../../../shared/csv');

/** The panel's words, as the page's `t` gives them. */
const words = (messages: unknown) => (key: string) =>
  String(key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], messages) ?? key);

const BOM = '\uFEFF';
const FORMULA = '=SUM(B2,"x")';
const FORMULA_CELL = `"'=SUM(B2,""x"")"`;

const contact = (fields: Partial<Contact>) => ({
  id: 'c1', workspace_id: 'w', name: null, email: null, phone: null, tags: [], metadata: {}, created_at: '2026-01-01', updated_at: '2026-01-02', ...fields,
}) as unknown as Contact;

describe('a cell', () => {
  it.each(['=1+1', '+1+1', '-1+1', '@SUM(A1)', '\t=1', '\r=1', ' =1+1', '\n=1', '＝1+1'])('%j is written as text', (value) => {
    expect(csvCell(value).replace(/^"/, '')).toMatch(/^'/);
  });

  it('numbers, plain phone numbers and ordinary text stay as they are', () => {
    expect([-5, 0.5, true, null, undefined, '+989120000000', 'علی', '2026-01-01', 'a-b'].map(csvCell))
      .toEqual(['-5', '0.5', 'true', '', '', '+989120000000', 'علی', '2026-01-01', 'a-b']);
  });

  it('a separator, a quote, a line break or outer spaces are quoted', () => {
    expect(['a,b', 'a;b', 'a"b', 'a\nb', 'a\rb', ' a'].map(csvCell)).toEqual(['"a,b"', '"a;b"', '"a""b"', '"a\nb"', '"a\rb"', '" a"']);
  });

  it('rows end with CRLF and a file starts with the BOM', () => {
    expect(csvText([['a', 1], [], ['b']])).toBe('a,1\r\n\r\nb');
    expect(csvFile([['a']])).toBe(`${BOM}a`);
  });
});

describe('the contacts export', () => {
  it('writes a visitor\'s name, tag and company as text, with a BOM', () => {
    const csv = exportContactsToCSV([contact({ name: FORMULA, phone: '+989120000000', tags: ['@a', 'b'], metadata: { company: '-x' }, notes: '=1+1' })]);
    expect(csv.startsWith(`${BOM}name,email,phone,tags,company,notes,created_at,updated_at\r\n`)).toBe(true);
    expect(csv.split('\r\n')[1]).toBe(`${FORMULA_CELL},,+989120000000,'@a|b,'-x,'=1+1,2026-01-01,2026-01-02`);
  });

  it('the import reads an exported file back as it was', () => {
    const phone = '+98 912 000 0000';
    const parsed = parseCSV(exportContactsToCSV([contact({ name: FORMULA, phone })]).slice(1));
    expect(parsed.rows[0].slice(0, 3)).toEqual([FORMULA, '', phone]);
    const noted = parseCSV(exportContactsToCSV([contact({ notes: 'called twice,\nsays "later"' })]).slice(1));
    const notes = noted.headers.findIndex((h) => contactColumn(h) === 'notes');
    expect(noted.rows[0][notes]).toBe('called twice,\nsays "later"');
    // An apostrophe that is part of the text stays.
    expect(parseCSV("name\n'Abd al-Rahman").rows[0]).toEqual(["'Abd al-Rahman"]);
  });
});

describe('the locked data export', () => {
  it('writes its contacts by the same rule', () => {
    const csv = contactsCsv([{ id: 'a', name: FORMULA, phone: '+989120000000', tags: ['x', 'y'] }]);
    expect(csv).toContain(`\r\na,${FORMULA_CELL},,+989120000000,"x; y",,,,\r\n`);
  });
});

describe('the operator activity export', () => {
  let files: string[];
  beforeEach(() => {
    files = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        const reader = new FileReader();
        reader.onload = () => files.push(new TextDecoder('utf-8', { ignoreBOM: true }).decode(reader.result as ArrayBuffer));
        reader.readAsArrayBuffer(blob);
        return 'blob:x';
      },
      revokeObjectURL: () => undefined,
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('writes a member\'s name as text in all three files, numbers as numbers', async () => {
    const operator = {
      user_id: 'u1', role: 'agent', profile: { full_name: FORMULA, email: 'a@x.test' }, current_state: 'online', current_reason: null,
      online_minutes: 90, present_minutes: 90, active_days: 1, avg_minutes_per_active_day: 90, replies_sent: 5,
      conversations_assigned: 3, conversations_resolved: 2, conversations_auto_closed: 0, last_seen: null, daily: { '2026-10-20': 90 },
    };
    const data = { since: '2026-10-01', days: 7, online_time_tracked: true, operators: [operator] } as unknown as OperatorActivityStats;
    const t = words(fa);
    exportSummaryCsv(data, t);
    exportDetailedCsv(data, t);
    exportOperatorCsv(data.operators[0], data, t);
    await vi.waitFor(() => expect(files).toHaveLength(3));
    for (const file of files) {
      expect(file.startsWith(BOM)).toBe(true);
      expect(file.startsWith(BOM + BOM)).toBe(false);
      expect(file).toContain(`${FORMULA_CELL},a@x.test,اپراتور,آنلاین,,90,1.50,90,1,90,5,3,2,0,`);
      expect(file).not.toMatch(/(^|[\r\n,"])=/);
      // Every heading is the panel's language.
      expect(file.replaceAll(FORMULA_CELL, '').replaceAll('a@x.test', '').match(/[A-Za-z_]{2,}/g)).toBeNull();
    }
  });
});

describe('the regression batch export', () => {
  it('writes test names and source titles as text, with a BOM; storage links stay out', async () => {
    fakeSb = makeFakeSupabase({
      ai_agent_regression_batches: [{ id: 'batch-0001', workspace_id: 'w', created_at: '2026-01-01' }],
      ai_agent_test_runs: [{
        regression_batch_id: 'batch-0001', test_case_id: 'case-1', status: 'passed', actual_status: 'answered', confidence: -0.5,
        failure_reasons: [], created_at: '2026-01-01', test_case: { name: FORMULA, expected_behavior: 'answer' },
        selected_sources: [{ source_type: 'website', title: '@page' }, { source_type: 'website', title: 'https://x.test/storage/v1/object/a' }],
      }],
    });
    const out = await exportRegressionBatchCsv({} as never, 'batch-0001');
    expect(out!.csv.startsWith(`${BOM}test_case_id,test_name,`)).toBe(true);
    expect(out!.csv.split('\r\n')[1]).toBe(`case-1,${FORMULA_CELL},passed,answer,answered,-0.5,,website,'@page|[redacted],2026-01-01`);
  });
});
