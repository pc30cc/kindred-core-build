/**
 * What the platform's own settings accept: an address is an https one, a
 * colour is `#RRGGBB`, a tile address can be drawn; a value stored before the
 * rule stays until it is edited, and a page still draws with one.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedFieldProblems, platformFieldProblem, tileAddressProblem } from '../../../shared/platformFields';
import { refusalText, refusedFieldsText } from '@/lib/refusedFields';
import { resolveWidgetUrls } from '@/lib/widgetEmbed';
import { normalizeBaseUrl } from '../../../server/services/widget/public';
import en from '@/i18n/locales/en';
import type { WidgetPlatformSettings } from '@/hooks/useWidgetPlatformSettings';

vi.mock('@/hooks/useWorkspace', () => ({ useWorkspaces: () => ({ data: [] }) }));

const { DeploymentUrlsSection } = await import('@/components/admin/widget/DeploymentUrlsSection');
const { I18nProvider } = await import('@/i18n');

afterEach(cleanup);

describe('the rules', () => {
  it.each([
    ['widget_loader_base_url', 'https://app.example.com', null],
    ['widget_loader_base_url', ' https://app.example.com/base ', null],
    ['widget_loader_base_url', 'http://localhost:8080', null],
    ['widget_loader_base_url', '', null],
    ['widget_loader_base_url', 'javascript:x', 'https_address'],
    ['help_center_base_url', 'help.example', 'https_address'],
    ['help_center_base_url', 'http://help.example.com', 'https_address'],
    ['app_base_url', 'https://someone@app.example.com', 'https_address'],
    ['primary_domain', 'example.com', null],
    ['primary_domain', 'https://example.com', 'domain'],
    ['primary_color', '#3b82f6', null],
    ['primary_color', 'blueish', 'color'],
    ['powered_by_url', 'http://example.com', null],
    ['embed_header_comment', 'anything', null],
  ])('%s: %s', (field, value, code) => {
    expect(platformFieldProblem(field, value)).toBe(code);
  });

  it('a tile address has its three numbers and an https host, or is the panel\'s own', () => {
    expect(tileAddressProblem('https://{s}.t.example/{z}/{x}/{-y}{r}.png')).toBeNull();
    expect(tileAddressProblem('/tiles/{z}/{x}/{y}.png')).toBeNull();
    expect(tileAddressProblem('')).toBeNull();
    expect(tileAddressProblem('not a url')).toBe('tile_address');
    expect(tileAddressProblem('https://t.example/{z}/{x}.png')).toBe('tile_address');
    expect(tileAddressProblem('https://t.example/{z}/{x}/{y}.png?k={key}')).toBe('tile_placeholder');
  });

  it('a value left as it is stored is not refused, an edited one is', () => {
    const stored = { primary_color: 'blueish', app_base_url: null };
    expect(changedFieldProblems({ primary_color: 'blueish', app_base_url: '' }, stored)).toEqual([]);
    expect(changedFieldProblems({ primary_color: 'reddish' }, stored)).toEqual([{ field: 'primary_color', code: 'color' }]);
  });
});

describe('an address stored before the rule', () => {
  it('counts as none: the snippet and the widget use the next one', () => {
    const urls = resolveWidgetUrls({ widget_loader_base_url: 'javascript:x', widget_asset_base_url: 'https://cdn.example.com', widget_public_base_url: null, widget_api_base_url: 'nothing' });
    expect(urls.loaderUrl).toBe('https://cdn.example.com/widget/loader.js');
    expect(urls.apiMissing).toBe(true);
    expect(urls.hasMissing).toBe(true);
    expect(normalizeBaseUrl('javascript:x')).toBeNull();
    expect(normalizeBaseUrl('https://cdn.example.com/a/')).toBe('https://cdn.example.com/a');
  });
});

describe('the words', () => {
  const t = (key: string, params?: Record<string, string | number>) => {
    const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], en) as string;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name]));
  };

  it('name the field and what is asked of it; a code nobody knows is still a sentence', () => {
    const refusal = { body: { error: 'Invalid settings', fields: [{ field: 'display.height_px', code: 'too_small', limit: 240 }, { field: 'x', code: 'new_code' }] } };
    expect(refusedFieldsText(refusal, t, { height_px: 'Map height' })).toBe('Map height: The smallest value accepted is 240.\nThis value is not accepted.');
    expect(refusedFieldsText(new Error('HTTP 500'), t)).toBeNull();
  });

  it('a code or the checker\'s JSON is never printed, a sentence is', () => {
    expect(refusalText(new Error('too_many_test_requests'), t, 'F')).toBe(en.adminPages.refusedFields.tooManyTests);
    expect(refusalText(new Error('invalid_sms_config'), t, 'F')).toBe('F');
    expect(refusalText(new Error('[{ "validation": "email" }]'), t, 'F')).toBe('F');
    expect(refusalText(new Error('The key was refused.'), t, 'F')).toBe('The key was refused.');
  });

  it('the widget addresses say it at the field, and nothing is saved', () => {
    localStorage.setItem('app-locale-choice', 'en');
    const onSave = vi.fn();
    const settings = { id: 'w', widget_loader_base_url: 'old value', widget_asset_base_url: null, widget_public_base_url: null, widget_api_base_url: null } as WidgetPlatformSettings;
    render(<I18nProvider><DeploymentUrlsSection settings={settings} onSave={onSave} /></I18nProvider>);
    expect(screen.queryByRole('alert')).toBeNull();
    const field = document.getElementById('widget_asset_base_url') as HTMLInputElement;
    const [save, saveBelow] = screen.getAllByRole('button', { name: en.admin.widgetSettingsPage.urls.save });
    fireEvent.change(field, { target: { value: 'javascript:x' } });
    expect(screen.getByRole('alert')).toHaveTextContent(en.adminPages.refusedFields.problems.https_address);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    expect(saveBelow).toBeDisabled();
    fireEvent.change(field, { target: { value: 'https://cdn.example.com' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ widget_loader_base_url: 'old value', widget_asset_base_url: 'https://cdn.example.com' }));
  });
});
