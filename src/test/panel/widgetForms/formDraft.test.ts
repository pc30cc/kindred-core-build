/** The rules of the form editor (src/features/widgetForms/formDraft.ts), which are the server's own (shared/widgetForms.ts). */
import { describe, expect, it } from 'vitest';
import { draftProblems, draftPublicForm, moved, newField, newOption } from '@/features/widgetForms/formDraft';
import { FORM_FIELD_TYPES, cleanFormDocument, fieldAllowedIn, type FormDocument, type FormField } from '../../../../shared/widgetForms';

const text = (id: string, label = 'City', patch: Partial<FormField> = {}): FormField => ({ id, type: 'short_text', label, state: 'optional', ...patch });
const doc = (...fields: FormField[]): FormDocument => ({ title: '', intro: '', fields });

describe('a form being edited', () => {
  it('names every wrong field at once, each with its place', () => {
    const problems = draftProblems(doc(
      text('f0aaaaaaaa', ''),
      text('f0bbbbbbbb', 'Your card number'),
      { ...newField('radio', []), id: 'f0cccccccc', label: 'Colour' },
    ), 'chat');
    expect(problems).toEqual([
      expect.objectContaining({ field: 'f0aaaaaaaa', problem: 'label_required', at: 'label' }),
      expect.objectContaining({ field: 'f0bbbbbbbb', problem: 'sensitive_field' }),
      expect.objectContaining({ field: 'f0cccccccc', at: 'options.0' }),
    ]);
  });

  it('says what is wrong between fields and with the whole form', () => {
    const both = [text('f0aaaaaaaa', 'Mail', { type: 'email', saveTo: 'email' }), text('f0bbbbbbbb', 'Second mail', { type: 'email', saveTo: 'email' })];
    expect(draftProblems(doc(...both), 'offline')).toEqual([expect.objectContaining({ problem: 'duplicate_save_target', field: 'f0bbbbbbbb' })]);
    expect(draftProblems(doc(), 'chat').map((p) => p.problem)).toEqual(['no_fields']);
    expect(draftProblems(doc(text('f0aaaaaaaa', 'City', { state: 'hidden' })), 'chat').map((p) => p.problem)).toEqual(['no_fields']);
    expect(draftProblems(doc(), 'prechat')).toEqual([]);
  });

  it('a new field of every kind is one the server takes once it has its words', () => {
    for (const type of FORM_FIELD_TYPES) {
      const field = newField(type, [], 'Question');
      const filled = { ...field, options: field.options?.map((o, i) => ({ ...o, label: `Choice ${i + 1}` })) };
      if (!field.options) delete filled.options;
      const placement = fieldAllowedIn(type, 'prechat') ? 'prechat' : 'chat';
      expect(cleanFormDocument(doc(filled), placement), type).toMatchObject({ ok: true });
      expect(field.state).toBe('optional');
    }
  });

  it('only the first email of a form is saved as the contact’s, and ids never repeat', () => {
    const first = newField('email', []);
    const second = newField('email', [first]);
    expect(first.saveTo).toBe('email');
    expect(second.saveTo).toBeUndefined();
    expect(second.id).not.toBe(first.id);
    const option = newOption([]);
    expect(newOption([option]).id).not.toBe(option.id);
  });

  it('moves one, and shows visitors only what is finished and asked', () => {
    expect(moved(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    const team = newField('department', [], 'Team');
    const draft = doc(text('f0aaaaaaaa', ''), text('f0bbbbbbbb', 'City'), text('f0cccccccc', 'Later', { state: 'hidden' }), team);
    const labels = (departments: { id: string; label: string }[]) => draftPublicForm('x', draft, 'chat', { attachments: false, departments }).fields.map((f) => f.label);
    expect(labels([])).toEqual(['City']);
    expect(labels([{ id: 'd1', label: 'Sales' }, { id: 'd2', label: 'Help' }])).toEqual(['City', 'Team']);
  });
});
