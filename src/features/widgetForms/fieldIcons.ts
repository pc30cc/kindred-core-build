import {
  AlignLeft, Building2, CalendarDays, CheckSquare, CircleDot, FileSignature, ListChecks, ListFilter, Mail, MessageCircle, Paperclip, Phone, Type, type LucideIcon,
} from 'lucide-react';
import type { FormFieldType } from '../../../shared/widgetForms';

export const FIELD_ICONS: Record<FormFieldType, LucideIcon> = {
  short_text: Type, long_text: AlignLeft, email: Mail, phone: Phone, department: Building2, date: CalendarDays, radio: CircleDot,
  dropdown: ListFilter, multi_select: ListChecks, checkbox: CheckSquare, agreement: FileSignature, contact_preference: MessageCircle, attachment: Paperclip,
};
