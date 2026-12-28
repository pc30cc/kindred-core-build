import { Bot, Building2, ClipboardList, CircleCheck, Headset, ListChecks, MessageSquareText, RectangleHorizontal, Ticket, type LucideIcon } from 'lucide-react';
import type { FlowStepType } from '../../../shared/widgetFlows';

export const STEP_ICONS: Readonly<Record<FlowStepType, LucideIcon>> = {
  message: MessageSquareText, choices: ListChecks, cards: RectangleHorizontal, form: ClipboardList, department: Building2, ai: Bot, ticket: Ticket, handoff: Headset, finish: CircleCheck,
};
