/** What is typed or pasted into the forms a messenger is connected with. */
import { useState } from 'react';

/** What is typed into a form, by field: kept by whoever shows the form where it may be drawn anew meanwhile. */
export type Typed = ReturnType<typeof useTyped>;
export const useTyped = () => useState<Record<string, string>>({});

/** The value as the provider wrote it: Latin digits, and none of the spaces or direction marks a copy brings along. */
export function pastedValue(value: string): string {
  return value
    .replace(/[\u200b-\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .trim();
}
