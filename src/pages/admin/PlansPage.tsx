import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { WorkspaceMark } from '@/components/ui/workspace-mark';
import {
  AdminPageHeader,
  AdminPanel,
  AdminTabsList,
  AdminTabsTrigger,
  ConfirmDialog,
  StatTile,
  StatusPill,
  ToolbarSearch,
  type Tone,
} from '@/components/admin/AdminUi';
import { cn } from '@/lib/utils';
import {
  useAdminPlans,
  useCreatePlan,
  useUpdatePlan,
  useDeletePlan,
  useAdminSubscriptions,
  useAssignPlan,
  useRevokePlan,
  isSubscriptionChanged,
} from '@/hooks/usePlans';
import type { PlanRow, SubscriptionRow } from '@/hooks/usePlans';
import { PRICING_GROUPS, pricingGroupOf, type PricingGroup } from '../../../shared/pricingGroup';
import { adminAssignmentEnd, subscriptionMark, type AssignmentInterval } from '../../../shared/planAssignment';
import { assignExpiresAt, assignmentQuestion, paidPeriodWarnings, planName, runningPeriod, runningPeriodText } from './assignPlanExpiry';
import { useAdminWorkspaces } from '@/hooks/useAdmin';
import { fetchPlatformPublicConfig } from '@/lib/platformPublicConfig';
import {
  useCapabilityCatalog,
  useWorkspaceEffectiveEntitlements,
  useEntitlementDiagnostics,
} from '@/hooks/useEntitlements';
import {
  validatePlanPayload,
  type PlanValidationIssue,
  setWorkspaceModuleOverride,
  setWorkspaceChannelOverride,
  deleteWorkspaceModuleOverride,
  deleteWorkspaceChannelOverride,
  setWorkspaceLimitOverride,
  deleteWorkspaceLimitOverride,
  fetchWorkspaceOverrides,
  groupCapabilities,
  type CapabilityDefinition,
} from '@/lib/entitlements-api';
import {
  Plus,
  Edit2,
  Shield,
  CreditCard,
  Users,
  Loader2,
  CheckCircle2,
  XCircle,
  Crown,
  Globe,
  AlertTriangle,
  Activity,
  SlidersHorizontal,
  Settings2,
  RefreshCw,
  RotateCcw,
  Star,
  ChevronDown,
  ListChecks,
  Search,
  TrendingUp,
  Wallet,
  PowerOff,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { useQuery } from '@tanstack/react-query';
import { useAdminAccount, useSimpleBillingSettings } from '@/lib/adminSimpleBillingApi';
import { AI_PACK_CURRENCIES } from '../../../shared/aiPacks';
import { PLAN_RETENTION_DAYS } from '../../../shared/simpleBillingAdmin';
import { isChannelAllowedInEdition, type Edition } from '../../../shared/edition';
import BillingSettingsPanel from '@/components/admin/BillingSettingsPanel';
import AiPacksPanel from '@/components/admin/AiPacksPanel';
import { useTranslation, type TranslationKey } from '@/i18n';
import { LoadFailed } from '@/components/admin/LoadFailed';
import {
  capabilityLabel,
  capabilityDescription,
  capabilityGroupLabel,
  capabilityUnitLabel,
  capabilityTypeLabel,
} from '@/lib/capability-i18n';
import { VISITOR_WIDGET_PLAN_GROUP } from '../../../shared/visitorWidgetPlanKeys';
import {
  PLAN_PRICE_CURRENCIES,
  formatPlanPrice,
  parsePlanPriceInput,
  planPriceFromDisplay,
  planPriceInputValue,
  planPriceUnitLabel,
} from '@/lib/planPrice';
import { formatDate } from '@/lib/date';
import { AI_ALLOWANCE_LIMIT_KEY, creditLimitUnit, isTomanLimit, isUsdLimit, limitFieldText, limitOverrideValue, limitShowsUnlimited, limitValueText } from '@/lib/aiCreditLimit';
import { useEdition } from '@/hooks/useEdition';
import { changedPart } from '@/lib/changedPart';

// ─── Constants ───
const CURRENCIES = PLAN_PRICE_CURRENCIES;
/** The page's tabs, as `?tab=` names them. */
const PAGE_TABS = ['plans', 'subscriptions', 'assign', 'effective', 'diagnostics', 'billing-settings'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRICE_INTERVALS = ['monthly', 'yearly'] as const;
type PriceInterval = (typeof PRICE_INTERVALS)[number];
/** What the admin typed in each price field, in the unit people read. */
type PriceDrafts = Record<string, Record<PriceInterval, string>>;

/** Price fields seeded from stored amounts (minor units / Rial) as major units / Toman. */
function priceDraftsFrom(prices: PlanFormData['prices']): PriceDrafts {
  return Object.fromEntries(
    CURRENCIES.map((cur) => [
      cur,
      {
        monthly: planPriceInputValue(prices[cur]?.monthly, cur),
        yearly: planPriceInputValue(prices[cur]?.yearly, cur),
      },
    ]),
  );
}
const LOCALE_FLAGS: Record<string, string> = {
  en: '🇬🇧',
  tr: '🇹🇷',
  fa: '🇮🇷',
  de: '🇩🇪',
  fr: '🇫🇷',
  ar: '🇸🇦',
};

interface LocalizedPlan {
  name: string;
  description: string;
}

/** A `billing_plans` row as the Super Admin plan endpoints return it. */
type AdminPlan = PlanRow;

/** A `workspace_subscriptions` row with its plan, as /admin/subscriptions returns it. */
type AdminSubscription = SubscriptionRow;

/** What the assign form sends; `expiresAt` missing: one interval from now. */
interface Assignment {
  workspaceId: string;
  planId: string;
  interval: AssignmentInterval;
  expiresAt?: string;
  /** The subscription the admin was asked about (subscriptionMark); missing when it could not be read. */
  seen?: string;
}
const EMPTY_ASSIGN_FORM = { workspaceId: '', planId: '', interval: 'monthly' as AssignmentInterval, endsOn: '' };

/** The message of a thrown error, if it has one. */
function errorText(e: unknown): string | undefined {
  return e instanceof Error && e.message ? e.message : undefined;
}

/** A status label; a status the translations do not know yet shows as it is. */
function statusLabel(t: (key: TranslationKey) => string, status: string | null | undefined): string {
  if (!status) return t('admin.plans.statuses.none');
  const key = `admin.plans.statuses.${status}` as TranslationKey;
  const label = t(key);
  return label && label !== key ? label : status;
}

/** A capability's name and description in the admin's language (src/lib/capability-i18n.ts). */
const capName = (cap: CapabilityDefinition, locale: string) => capabilityLabel(cap.key, locale, cap.label);
const capText = (cap: CapabilityDefinition, locale: string) => capabilityDescription(cap.key, locale, cap.description);

/**
 * A currency's name in the admin's language with its code, e.g. «دلار آمریکا (USD)».
 * IRR prices are typed and read in Toman, so IRR is named `iranName` (the
 * caller's «ایران (تومان)», admin.simpleBilling.vatFor.IRR), never Rial.
 */
function currencyName(code: string, locale: string, iranName: string): string {
  if (code.toUpperCase() === 'IRR') return iranName;
  try {
    const name = new Intl.DisplayNames([locale], { type: 'currency' }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

/** A language's name in the admin's language, e.g. `en` → «انگلیسی». */
function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) || code;
  } catch {
    return code;
  }
}

interface PlanFormData {
  name: string;
  slug: string;
  description: string;
  is_free: boolean;
  is_active: boolean;
  is_hidden: boolean;
  /** The pricing-page tab (migration 305). */
  pricing_group: PricingGroup;
  /** The «پیشنهادی» / Most popular badge (migration 305). */
  is_popular: boolean;
  sort_order: number;
  trial_days: number;
  default_currency: string;
  prices: Record<string, { monthly: number; yearly: number }>;
  entitlements: Record<string, boolean>;
  limits: Record<string, number>;
  provider_price_ids: Record<string, unknown>;
  localized: Record<string, LocalizedPlan>;
  /** Keys present in DB but not in current registry — preserved verbatim. */
  legacyEntitlements: Record<string, unknown>;
  legacyLimits: Record<string, unknown>;
  /** Days a locked workspace's data is kept, as typed; empty = never deleted (D18). */
  locked_data_retention_days: string;
  /** Monthly AI credit per currency, as typed in the unit people read (Toman / dollars / lira) (D17). */
  ai_allowance: Record<string, string>;
  /** The stored `ai_allowance`, so a currency this edition does not edit is kept as it is. */
  storedAiAllowance: Record<string, number>;
  /**
   * Lock limits (LOCK_LIMIT_KEYS) an existing plan does not name, with the
   * registry default the form shows for them: saved only once changed.
   */
  absentLockLimits: Record<string, number>;
  /** Lock limits the admin edited in this form: saved even when back at the shown default. */
  touchedLockLimits: string[];
}

/**
 * Limits that lock data over them (phase 4, "only explicit limits lock"): a
 * plan that does not name one locks nothing by it. The form shows every
 * limit with its registry default, so saving such a plan unchanged must not
 * write that default (the Trial plan would get max_agents 1 and pause every
 * agent; data_retention_days 30 would lock every older chat).
 */
const LOCK_LIMIT_KEYS = ['max_agents', 'max_contacts', 'max_kb_articles', 'data_retention_days'] as const;

/*
 * AI_ALLOWANCE_LIMIT_KEY (src/lib/aiCreditLimit.ts) is the limit older
 * readers still take the monthly AI credit from. Where the
 * form edits `ai_allowance.IRR` under Pricing (Iran), the limits editor hides
 * it (one value is never edited in two places) and the payload mirrors it;
 * elsewhere the limit stays in the limits editor and `ai_allowance.IRR`
 * follows it.
 */

/**
 * The `ai_allowance` currencies the monthly grant reads
 * (billing_plan_ai_allowance: the override, `ai_allowance.IRR`, then the
 * limit). A USD or TRY value would be stored and shown but never granted, so
 * the form does not offer one.
 */
const GRANTED_AI_ALLOWANCE_CURRENCIES: readonly string[] = ['IRR'];

/** The retention field's value: null when empty (never deleted), NaN when it is not PLAN_RETENTION_DAYS whole days. */
function retentionDaysValue(text: string): number | null {
  if (!text.trim()) return null;
  const n = parsePlanPriceInput(text);
  return n !== null && Number.isInteger(n) && n >= PLAN_RETENTION_DAYS.min && n <= PLAN_RETENTION_DAYS.max ? n : Number.NaN;
}

/** A monthly AI credit field's stored value (Rial / minor units), or null when it is not an amount. */
function aiAllowanceValue(text: string, currency: string): number | null {
  const n = parsePlanPriceInput(text);
  return n === null ? null : planPriceFromDisplay(n, currency);
}

/**
 * The currencies whose monthly AI credit the plan form edits under Pricing:
 * the AI credit currencies of the edition that the monthly grant reads. In
 * the international edition (USD, TRY) none: there the credit is the
 * `included_ai_allowance_irr` limit, edited with the other limits.
 */
function aiAllowanceCurrencies(edition: Edition, fromSettings: readonly string[] | undefined): string[] {
  const list = fromSettings?.length ? fromSettings : AI_PACK_CURRENCIES[edition] ?? ['IRR'];
  return list.filter((cur) => GRANTED_AI_ALLOWANCE_CURRENCIES.includes(cur));
}

/** A 400 from the plan endpoints as validation issues the form lists (its `issues`, whichever shape). */
function serverIssues(e: unknown): PlanValidationIssue[] {
  const body = (e as { body?: { issues?: unknown } } | null)?.body;
  if (!Array.isArray(body?.issues)) return [];
  return body.issues.flatMap((raw): PlanValidationIssue[] => {
    if (!raw || typeof raw !== 'object') return [];
    const i = raw as Record<string, unknown>;
    const key = typeof i.key === 'string' ? i.key : typeof i.path === 'string' ? i.path : '';
    const level = i.level === 'warning' ? 'warning' : 'error';
    const message = typeof i.message === 'string' ? i.message : '';
    // Registry issues carry a known `code`; zod and price issues only a path and a message.
    const code = typeof i.code === 'string' && typeof i.key === 'string' ? (i.code as PlanValidationIssue['code']) : undefined;
    return [{ level, key: key || '—', code, message } as PlanValidationIssue];
  });
}

function usePlatformLocales() {
  return useQuery({
    queryKey: ['platform-settings-locales'],
    queryFn: async () => {
      // A failed read is an error (the query retries it), never "English only".
      const { region } = await fetchPlatformPublicConfig();
      return { locales: (region?.active_locales || ['en']) as string[] };
    },
  });
}

// ─── Registry-aware form helpers ───

function buildFormFromRegistry(
  capabilities: CapabilityDefinition[],
  locales: string[],
  plan?: AdminPlan | null,
  aiCurrencies: readonly string[] = ['IRR'],
): PlanFormData {
  const knownKeys = new Set(capabilities.map((c) => c.key));
  const entitlements: Record<string, boolean> = {};
  const limits: Record<string, number> = {};
  const legacyEntitlements: Record<string, unknown> = {};
  const legacyLimits: Record<string, unknown> = {};

  // Seed from registry defaults (booleans -> entitlements; numerics -> limits).
  // A deprecated limit (ai_credits_per_month) is never seeded: it
  // is not edited, and a plan that still has it keeps it as a legacy key.
  for (const cap of capabilities) {
    if (cap.type === 'limit') {
      if (cap.deprecated) continue;
      limits[cap.key] = typeof cap.defaultValue === 'number' ? cap.defaultValue : 0;
    } else {
      entitlements[cap.key] = typeof cap.defaultValue === 'boolean' ? cap.defaultValue : false;
    }
  }

  // Merge plan values, preserving legacy keys verbatim. Storage is edited in
  // MB (storage_mb).
  const deprecatedLimits = new Set(capabilities.filter((c) => c.type === 'limit' && c.deprecated).map((c) => c.key));
  const planEnt = (plan?.entitlements || {}) as Record<string, unknown>;
  const planLim = (plan?.limits || {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(planEnt)) {
    if (knownKeys.has(k)) entitlements[k] = Boolean(v);
    else legacyEntitlements[k] = v;
  }
  for (const [k, v] of Object.entries(planLim)) {
    if (knownKeys.has(k) && !deprecatedLimits.has(k)) limits[k] = typeof v === 'number' ? v : Number(v) || 0;
    else legacyLimits[k] = v;
  }

  const existingLocalized = (plan?.localized || {}) as Record<string, LocalizedPlan>;
  const storedAiAllowance: Record<string, number> = {};
  for (const [cur, v] of Object.entries(plan?.ai_allowance || {})) {
    if (typeof v === 'number' && Number.isFinite(v)) storedAiAllowance[cur] = v;
  }
  // A plan saved before `ai_allowance` existed has its IRR credit only in the limit.
  const legacyIrr = Number(planLim[AI_ALLOWANCE_LIMIT_KEY]);
  if (storedAiAllowance.IRR === undefined && Number.isFinite(legacyIrr) && legacyIrr > 0) storedAiAllowance.IRR = legacyIrr;
  // The limit field (where the edition edits the credit there) shows what is
  // granted: ai_allowance.IRR. Without this a plan whose limit was never
  // written showed the default 0, and saving it wiped the plan's credit.
  if (typeof storedAiAllowance.IRR === 'number' && knownKeys.has(AI_ALLOWANCE_LIMIT_KEY)) limits[AI_ALLOWANCE_LIMIT_KEY] = storedAiAllowance.IRR;
  // An amount is never negative: a -1 stored before that rule grants nothing, and
  // the plan can still be saved.
  if (Number(limits[AI_ALLOWANCE_LIMIT_KEY]) < 0) limits[AI_ALLOWANCE_LIMIT_KEY] = 0;
  if (storedAiAllowance.IRR < 0) storedAiAllowance.IRR = 0;
  const retention = plan?.locked_data_retention_days;
  return {
    name: plan?.name || '',
    slug: plan?.slug || '',
    description: plan?.description || '',
    is_free: plan?.is_free || false,
    is_active: plan ? plan.is_active !== false : true,
    is_hidden: plan?.is_hidden || false,
    pricing_group: pricingGroupOf(plan?.pricing_group),
    is_popular: plan?.is_popular === true,
    sort_order: plan?.sort_order || 0,
    trial_days: plan?.trial_days || 0,
    default_currency: plan?.default_currency || 'USD',
    prices: {
      ...Object.fromEntries(CURRENCIES.map((c) => [c, { monthly: 0, yearly: 0 }])),
      ...(plan?.prices || {}),
    },
    entitlements,
    limits,
    provider_price_ids: plan?.provider_price_ids || {},
    // The server replaces the whole column: a language the panel does not offer
    // now keeps its stored texts by going back with the others.
    localized: {
      ...existingLocalized,
      ...Object.fromEntries(locales.map((l) => [l, existingLocalized[l] || { name: '', description: '' }])),
    },
    legacyEntitlements,
    legacyLimits,
    locked_data_retention_days: typeof retention === 'number' && retention > 0 ? String(retention) : '',
    ai_allowance: Object.fromEntries(aiCurrencies.map((cur) => [cur, planPriceInputValue(storedAiAllowance[cur], cur)])),
    storedAiAllowance,
    absentLockLimits: plan?.id
      ? Object.fromEntries(LOCK_LIMIT_KEYS.filter((k) => knownKeys.has(k) && !(k in planLim)).map((k) => [k, limits[k]]))
      : {},
    touchedLockLimits: [],
  };
}

/**
 * Compose final JSON payload, preserving legacy keys. The monthly AI credit
 * keeps every stored currency and overwrites the edited ones. When IRR is
 * edited under Pricing its value is mirrored into the limit older readers use
 * (the server does the same); when it is not (international), the limit is
 * what the admin edits, and `ai_allowance.IRR`, which the grant reads first,
 * takes the limit's value so the two never disagree.
 */
function formToPayload(form: PlanFormData) {
  const aiAllowance: Record<string, number> = { ...form.storedAiAllowance };
  for (const [cur, text] of Object.entries(form.ai_allowance)) {
    const value = aiAllowanceValue(text, cur);
    if (value !== null) aiAllowance[cur] = value;
  }
  const limits: Record<string, unknown> = { ...form.legacyLimits, ...form.limits };
  const limitValue = form.limits[AI_ALLOWANCE_LIMIT_KEY];
  if (!('IRR' in form.ai_allowance) && typeof limitValue === 'number' && Number.isFinite(limitValue)) {
    aiAllowance.IRR = limitValue;
  }
  if (typeof aiAllowance.IRR === 'number') {
    limits[AI_ALLOWANCE_LIMIT_KEY] = aiAllowance.IRR;
    // One monthly AI credit: the legacy count is never saved beside it.
    delete limits.ai_credits_per_month;
  }
  // A lock limit the plan did not name stays unnamed unless the admin edited
  // it (typing the default itself makes it explicit, so it locks).
  for (const [key, shown] of Object.entries(form.absentLockLimits)) {
    if (!form.touchedLockLimits.includes(key) && limits[key] === shown) delete limits[key];
  }
  const retention = retentionDaysValue(form.locked_data_retention_days);
  return {
    name: form.name,
    slug: form.slug,
    description: form.description,
    is_free: form.is_free,
    is_active: form.is_active,
    is_hidden: form.is_hidden,
    pricing_group: form.pricing_group,
    is_popular: form.is_popular,
    sort_order: form.sort_order,
    trial_days: form.trial_days,
    default_currency: form.default_currency,
    prices: form.prices,
    entitlements: { ...form.legacyEntitlements, ...form.entitlements },
    limits,
    provider_price_ids: form.provider_price_ids,
    localized: form.localized,
    locked_data_retention_days: retention !== null && Number.isNaN(retention) ? null : retention,
    ai_allowance: aiAllowance,
  };
}

// ─── Plan Form Dialog (registry-driven) ───
function PlanFormDialog({
  plan,
  onClose,
  locales,
  capabilities,
  onOpenBillingSettings,
}: {
  plan?: AdminPlan | null;
  onClose: () => void;
  locales: string[];
  capabilities: CapabilityDefinition[];
  /** Leaves the form for Plans → Billing settings (where VAT is set). */
  onOpenBillingSettings?: () => void;
}) {
  const { t, locale } = useTranslation();
  // The Rial (Toman) price card exists in the Iranian edition only; a stored
  // IRR price is kept untouched (never shown or edited) elsewhere.
  const edition = useEdition();
  const shownCurrencies = CURRENCIES.filter((cur) => edition.allowsCurrency(cur));
  // VAT is per currency in Billing settings (D16): shown here read-only.
  const { data: billingSettings } = useSimpleBillingSettings();
  const aiCurrencies = aiAllowanceCurrencies(edition.edition, billingSettings?.ai_currencies);
  const aiEditsIrr = aiCurrencies.includes('IRR');
  const [form, setForm] = useState<PlanFormData>(() =>
    buildFormFromRegistry(capabilities, locales, plan, aiAllowanceCurrencies(edition.edition, undefined)),
  );
  /** The plan as the form was opened with it: a save sends what differs from it. */
  const [opened] = useState(() => formToPayload(form));
  const [priceDrafts, setPriceDrafts] = useState<PriceDrafts>(() => priceDraftsFrom(form.prices));
  /** What the admin typed in each limit field, until the form closes. */
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  // The limits as they opened: a credit put back to the text it had keeps its stored amount.
  const [storedLimits] = useState(form.limits);
  const credit = useAiCreditRate(AI_ALLOWANCE_LIMIT_KEY in limitDrafts);
  const [activeSection, setActiveSection] = useState('general');
  const [issues, setIssues] = useState<PlanValidationIssue[]>([]);
  const createPlan = useCreatePlan();
  const updatePlan = useUpdatePlan();
  const isEdit = !!plan?.id;
  // From the click to the end of the save: the check before it takes time too.
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const isPending = submitting || createPlan.isPending || updatePlan.isPending;

  // Partition capabilities by type. Deprecated / non-plan-configurable keys
  // (e.g. the legacy `remove_powered_by` inverse) never render a toggle —
  // the canonical key is the only thing a plan can set.
  const byType = useMemo(() => {
    const editable = capabilities.filter((c) => !c.deprecated && c.planConfigurable !== false);
    return {
      module: editable.filter((c) => c.type === 'module').sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
      channel: editable.filter((c) => c.type === 'channel').sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
      feature: editable.filter((c) => c.type === 'feature'),
      // Where the monthly AI credit is edited under Pricing (ai_allowance.IRR), never here too.
      limit: editable.filter((c) => c.type === 'limit' && (c.key !== AI_ALLOWANCE_LIMIT_KEY || !aiEditsIrr)),
    };
  }, [capabilities, aiEditsIrr]);

  // The visitor-widget work's switches have a section of their own.
  const widgetWork = useMemo(() => byType.feature.filter((cap) => cap.group === VISITOR_WIDGET_PLAN_GROUP), [byType.feature]);
  const otherFeatures = useMemo(() => byType.feature.filter((cap) => cap.group !== VISITOR_WIDGET_PLAN_GROUP), [byType.feature]);
  const featuresByGroup = useMemo(() => groupCapabilities(otherFeatures), [otherFeatures]);
  const limitsByGroup = useMemo(() => groupCapabilities(byType.limit), [byType.limit]);

  async function handleSubmit() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await submitPlan();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function submitPlan() {
    if (!form.name || !form.slug) {
      toast.error(t('admin.plans.validation.nameSlugRequired'));
      return;
    }
    const badPrice = CURRENCIES.some((cur) =>
      PRICE_INTERVALS.some((iv) => parsePlanPriceInput(priceDrafts[cur]?.[iv] ?? '') === null),
    );
    if (badPrice) {
      setActiveSection('pricing');
      toast.error(t('admin.plans.validation.invalidPrice'));
      return;
    }
    const badLimit = byType.limit.find((cap) => cap.key in limitDrafts && typedLimitValue(cap.key, limitDrafts[cap.key], edition.isIran, credit.usdRate) === null);
    if (badLimit) {
      setActiveSection('limits');
      toast.error(t(badLimit.key === AI_ALLOWANCE_LIMIT_KEY ? 'admin.plans.form.creditNotUnlimited' : 'admin.plans.console.invalidLimit'));
      return;
    }
    if (Object.entries(form.ai_allowance).some(([cur, text]) => aiAllowanceValue(text, cur) === null)) {
      setActiveSection('pricing');
      toast.error(t('admin.plans.form.priceInvalid'));
      return;
    }
    if (Number.isNaN(retentionDaysValue(form.locked_data_retention_days) as number)) {
      setActiveSection('general');
      toast.error(t('admin.billingLocks.planRetention.invalid'));
      return;
    }
    const payload = formToPayload(form);
    // Soft validation
    try {
      const v = await validatePlanPayload({ entitlements: payload.entitlements, limits: payload.limits });
      setIssues(v.issues);
      const errs = v.issues.filter((i) => i.level === 'error');
      if (errs.length) {
        toast.error(t('admin.plans.validation.errors', { count: errs.length }));
        return;
      }
      const warns = v.issues.filter((i) => i.level === 'warning');
      if (warns.length) {
        toast.warning(t('admin.plans.validation.unknownKeys', { count: warns.length }), {
          description: warns.map((w) => w.key).join('، '),
        });
      }
    } catch (e) {
      // Validation endpoint failure is non-fatal
      console.warn('Validation skipped:', errorText(e));
    }
    try {
      if (isEdit) {
        // Only what was changed here is saved, over the plan as it is stored
        // by then: a price another admin set meanwhile stays.
        await updatePlan.mutateAsync({
          planId: plan.id,
          ...payload,
          changesOver: (stored: AdminPlan | null) => changedPart(
            opened,
            payload,
            stored ? formToPayload(buildFormFromRegistry(capabilities, locales, stored, Object.keys(form.ai_allowance))) : opened,
          ),
        });
        toast.success(t('admin.plans.messages.updated'));
      } else {
        await createPlan.mutateAsync(payload);
        toast.success(t('admin.plans.messages.created'));
      }
      onClose();
    } catch (e) {
      // A 400 names what is wrong (unknown key, price, retention…): list it under the form.
      const fromServer = serverIssues(e);
      if (fromServer.length) setIssues(fromServer);
      if ((e as { body?: { error?: string } })?.body?.error === 'INVALID_PRICE') {
        setActiveSection('pricing');
        toast.error(t('admin.plans.validation.invalidPrice'));
        return;
      }
      if ((e as { body?: { error?: string } })?.body?.error === 'slug_taken') {
        setActiveSection('general');
        toast.error(t('admin.plans.validation.slugTaken'));
        return;
      }
      toast.error(errorText(e) ?? t('admin.plans.messages.actionFailed'));
    }
  }

  function setBool(key: string, val: boolean) {
    setForm((f) => ({ ...f, entitlements: { ...f.entitlements, [key]: val } }));
  }
  /** Keeps the typed text and stores its value in minor units / Rial. */
  function setPrice(cur: string, interval: PriceInterval, text: string) {
    setPriceDrafts((d) => ({ ...d, [cur]: { ...d[cur], [interval]: text } }));
    const value = parsePlanPriceInput(text);
    if (value === null) return;
    setForm((f) => ({
      ...f,
      prices: { ...f.prices, [cur]: { ...f.prices[cur], [interval]: planPriceFromDisplay(value, cur) } },
    }));
  }
  /** Keeps the typed text; text that is no limit (a lone "-") leaves the stored value as it was. */
  function setLimit(key: string, text: string) {
    setLimitDrafts((d) => ({ ...d, [key]: text }));
    const typed = typedLimitValue(key, text, edition.isIran, credit.usdRate);
    if (typed === null) return;
    const val = text === limitFieldText(key, storedLimits[key] ?? 0, edition.isIran, credit.usdRate) ? storedLimits[key] ?? 0 : typed;
    setForm((f) => ({
      ...f,
      limits: { ...f.limits, [key]: val },
      touchedLockLimits: key in f.absentLockLimits && !f.touchedLockLimits.includes(key)
        ? [...f.touchedLockLimits, key]
        : f.touchedLockLimits,
    }));
  }
  function updateLocalized(locale: string, field: string, value: string) {
    setForm((f) => ({ ...f, localized: { ...f.localized, [locale]: { ...f.localized[locale], [field]: value } } }));
  }

  // A stored channel this edition does not offer (Bale outside Iran) stays
  // in the saved payload (formToPayload) but is never named in the editor.
  const shownLegacyEntitlements = Object.entries(form.legacyEntitlements)
    .filter(([k]) => isChannelAllowedInEdition(k, edition.edition));
  const hasLegacy = shownLegacyEntitlements.length + Object.keys(form.legacyLimits).length > 0;
  const retentionInvalid = Number.isNaN(retentionDaysValue(form.locked_data_retention_days) as number);
  const aiAllowanceText = (cur: string) => form.ai_allowance[cur] ?? planPriceInputValue(form.storedAiAllowance[cur], cur);
  const vatCurrencies = shownCurrencies.filter((cur) => billingSettings?.vat_currencies?.includes(cur));
  const vatPercent = (cur: string): number | null => {
    const v = billingSettings?.vat_percent?.[cur];
    return typeof v === 'number' ? v : null;
  };

  const sections = [
    { id: 'general', label: t('admin.plans.form.sections.general') },
    { id: 'modules', label: t('admin.plans.form.sections.modules', { count: byType.module.length }) },
    { id: 'channels', label: t('admin.plans.form.sections.channels', { count: byType.channel.length }) },
    { id: 'features', label: t('admin.plans.form.sections.features', { count: otherFeatures.length }) },
    ...(widgetWork.length ? [{ id: VISITOR_WIDGET_PLAN_GROUP, label: capabilityGroupLabel(VISITOR_WIDGET_PLAN_GROUP, locale) }] : []),
    { id: 'limits', label: t('admin.plans.form.sections.limits', { count: byType.limit.length }) },
    { id: 'pricing', label: t('admin.plans.form.sections.pricing') },
    { id: 'locales', label: t('admin.plans.form.sections.translations') },
    ...(hasLegacy ? [{ id: 'legacy', label: t('admin.plans.form.sections.legacy') }] : []),
  ];

  const renderBoolList = (caps: CapabilityDefinition[]) => (
    <div className="grid grid-cols-1 gap-1">
      {caps.map((cap) => {
        const enabled = !!form.entitlements[cap.key];
        return (
          <div
            key={cap.key}
            className={`flex items-start justify-between gap-3 px-3 py-2.5 rounded-lg border transition-colors ${enabled ? 'border-primary/30 bg-primary/5' : 'border-transparent bg-muted/30 hover:bg-muted/50'}`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`text-sm font-medium ${enabled ? 'text-foreground' : 'text-muted-foreground'}`}>
                  {capName(cap, locale)}
                </span>
                <Badge variant="outline" className="text-[10px] font-mono">
                  {cap.key}
                </Badge>
                {!cap.workspaceOverridable && (
                  <Badge variant="secondary" className="text-[9px]">
                    {t('admin.plans.badges.noOverride')}
                  </Badge>
                )}
                {cap.internalOnly && (
                  <Badge variant="secondary" className="text-[9px]">
                    {t('admin.plans.badges.internal')}
                  </Badge>
                )}
              </div>
              {capText(cap, locale) && <p className="text-[11px] text-muted-foreground mt-0.5">{capText(cap, locale)}</p>}
            </div>
            <Switch checked={enabled} onCheckedChange={(v) => setBool(cap.key, v)} aria-label={capName(cap, locale)} />
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="flex flex-col md:flex-row flex-1 min-h-0 overflow-hidden">
      {/* Sidebar nav */}
      <aside className="md:w-56 shrink-0 border-b md:border-b-0 md:border-e border-border bg-muted/30 p-2 md:p-3 overflow-x-auto md:overflow-y-auto">
        <nav className="flex md:flex-col gap-1">
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setActiveSection(s.id)}
              className={`text-start text-xs px-3 py-2 rounded-md whitespace-nowrap md:whitespace-normal transition-colors ${
                activeSection === s.id
                  ? 'bg-primary text-primary-foreground font-medium shadow-sm'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              {s.label}
            </button>
          ))}
        </nav>
      </aside>

      {/* Body + footer */}
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex-1 overflow-y-auto p-5 space-y-4 min-h-0">
          {activeSection === 'general' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>{t('admin.plans.form.planName')}</Label>
                  <Input
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Pro"
                  />
                </div>
                <div>
                  <Label>{t('admin.plans.form.slug')}</Label>
                  <Input
                    value={form.slug}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') }))
                    }
                    placeholder="pro"
                    disabled={isEdit}
                  />
                </div>
              </div>
              <div>
                <Label>{t('admin.plans.form.description')}</Label>
                <Textarea
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  rows={2}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>{t('admin.plans.form.sortOrder')}</Label>
                  <Input
                    type="number"
                    value={form.sort_order}
                    onChange={(e) => setForm((f) => ({ ...f, sort_order: parseInt(e.target.value) || 0 }))}
                  />
                </div>
                <div>
                  <Label>{t('admin.plans.form.trialDays')}</Label>
                  <Input
                    type="number"
                    value={form.trial_days}
                    onChange={(e) => setForm((f) => ({ ...f, trial_days: parseInt(e.target.value) || 0 }))}
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="plan-pricing-group">{t('admin.plans.pricingGroup.label')}</Label>
                  <Select
                    value={form.pricing_group}
                    onValueChange={(v) => setForm((f) => ({ ...f, pricing_group: pricingGroupOf(v) }))}
                  >
                    <SelectTrigger id="plan-pricing-group" data-testid="plan-pricing-group">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PRICING_GROUPS.map((group) => (
                        <SelectItem key={group} value={group}>
                          {t(`admin.plans.pricingGroup.${group}` as TranslationKey)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[10px] text-muted-foreground">{t('admin.plans.pricingGroup.hint')}</p>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 pt-6">
                    <Switch
                      id="plan-is-popular"
                      checked={form.is_popular}
                      onCheckedChange={(v) => setForm((f) => ({ ...f, is_popular: v }))}
                      data-testid="plan-is-popular"
                    />
                    <Label htmlFor="plan-is-popular">{t('admin.plans.popular.label')}</Label>
                  </div>
                  <p className="text-[10px] text-muted-foreground">{t('admin.plans.popular.hint')}</p>
                </div>
              </div>
              <div className="space-y-1 sm:max-w-[50%]">
                <Label htmlFor="plan-retention-days">{t('admin.billingLocks.planRetention.label')}</Label>
                <Input
                  id="plan-retention-days"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  placeholder={t('admin.billingLocks.planRetention.never')}
                  value={form.locked_data_retention_days}
                  aria-invalid={retentionInvalid || undefined}
                  onChange={(e) => setForm((f) => ({ ...f, locked_data_retention_days: e.target.value }))}
                  data-testid="plan-locked-retention"
                />
                <p className={`text-[10px] ${retentionInvalid ? 'text-destructive' : 'text-muted-foreground'}`}>
                  {t('admin.simpleBilling.plans.retentionHint')}
                </p>
                <p className="text-[10px] text-muted-foreground">{t('admin.billingLocks.planRetention.hint')}</p>
              </div>
              <Separator />
              <div className="flex gap-6">
                <div className="flex items-center gap-2">
                  <Switch checked={form.is_free} onCheckedChange={(v) => setForm((f) => ({ ...f, is_free: v }))} />
                  <Label>{t('admin.plans.form.freePlan')}</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Switch checked={form.is_active} onCheckedChange={(v) => setForm((f) => ({ ...f, is_active: v }))} />
                  <Label>{t('admin.plans.active')}</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Switch checked={form.is_hidden} onCheckedChange={(v) => setForm((f) => ({ ...f, is_hidden: v }))} />
                  <Label>{t('admin.plans.form.hidden')}</Label>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'modules' && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{t('admin.plans.form.modulesHint')}</p>
              {renderBoolList(byType.module)}
            </div>
          )}

          {activeSection === 'channels' && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{t('admin.plans.form.channelsHint')}</p>
              {renderBoolList(byType.channel)}
            </div>
          )}

          {activeSection === 'features' && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">{t('admin.plans.form.featuresHint')}</p>
              {Object.entries(featuresByGroup).map(([group, caps]) => (
                <div key={group} className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{capabilityGroupLabel(group, locale)}</p>
                  {renderBoolList(caps)}
                </div>
              ))}
            </div>
          )}

          {activeSection === VISITOR_WIDGET_PLAN_GROUP && (
            <div className="space-y-3" data-plan-section={VISITOR_WIDGET_PLAN_GROUP}>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">{capabilityGroupLabel(VISITOR_WIDGET_PLAN_GROUP, locale)}</h3>
                <p className="text-xs text-muted-foreground">{t('admin.plans.form.widgetWorkHint')}</p>
              </div>
              {renderBoolList(widgetWork)}
            </div>
          )}

          {activeSection === 'limits' && (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                {t('admin.plans.form.limitsHintBefore')} <code className="bg-muted px-1 rounded">-1</code>{' '}
                {t('admin.plans.form.limitsHintAfter')}
              </p>
              {Object.entries(limitsByGroup).map(([group, caps]) => (
                <div key={group} className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{capabilityGroupLabel(group, locale)}</p>
                  <div className="grid grid-cols-2 gap-3">
                    {caps.map((cap) => {
                      const creditUnit = creditLimitUnit(cap.key, edition.isIran, credit.usdRate, locale);
                      const unit = creditUnit ?? (cap.unit && capabilityUnitLabel(cap.unit, locale));
                      return (
                      <div key={cap.key} className="space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Label className="text-xs">{capName(cap, locale)}</Label>
                          {unit && (
                            <Badge variant="outline" className="text-[9px] font-normal">
                              {unit}
                            </Badge>
                          )}
                        </div>
                        <LimitInput
                          limitKey={cap.key}
                          label={creditUnit ? `${capName(cap, locale)} (${creditUnit})` : capName(cap, locale)}
                          isIran={edition.isIran}
                          usdRate={credit.usdRate}
                          disabled={creditUnit !== null && credit.loading}
                          value={form.limits[cap.key] ?? 0}
                          draft={limitDrafts[cap.key]}
                          onChange={(text) => setLimit(cap.key, text)}
                        />
                        {capText(cap, locale) && <p className="text-[10px] text-muted-foreground">{capText(cap, locale)}</p>}
                        {cap.key === AI_ALLOWANCE_LIMIT_KEY && <p className="text-[10px] text-muted-foreground">{t('admin.plans.form.creditNotUnlimited')} {credit.note}</p>}
                      </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeSection === 'pricing' && (
            <div className="space-y-3">
              {/* The Iranian hints name Toman and per-locale gateways; elsewhere neutral wording. */}
              <p className="text-xs text-muted-foreground">
                {t(edition.isIran ? 'admin.plans.form.pricingHint' : 'admin.plans.form.pricingHintIntl')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(edition.isIran ? 'admin.plans.form.priceUnitHint' : 'admin.plans.form.priceUnitHintIntl')}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {shownCurrencies.map((cur) => {
                  const unit = planPriceUnitLabel(cur, locale);
                  return (
                    <Card key={cur} className="bg-muted/20 border-border">
                      <CardContent className="pt-3 pb-3 space-y-2">
                        <p className="text-xs font-bold text-foreground">{currencyName(cur, locale, t('admin.simpleBilling.vatFor.IRR'))}</p>
                        <div className="grid grid-cols-2 gap-2">
                          {PRICE_INTERVALS.map((iv) => {
                            const id = `plan-price-${cur}-${iv}`;
                            const text = priceDrafts[cur]?.[iv] ?? '';
                            const invalid = parsePlanPriceInput(text) === null;
                            return (
                              <div key={iv} className="space-y-1">
                                <Label htmlFor={id} className="text-[11px]">
                                  {t(iv === 'monthly' ? 'admin.plans.monthly' : 'admin.plans.yearly')} ({unit})
                                </Label>
                                <div className="relative" dir="ltr">
                                  <Input
                                    id={id}
                                    type="text"
                                    inputMode={cur === 'IRR' ? 'numeric' : 'decimal'}
                                    dir="ltr"
                                    className={cur === 'IRR' ? 'pe-14' : 'ps-7'}
                                    aria-invalid={invalid || undefined}
                                    value={text}
                                    onChange={(e) => setPrice(cur, iv, e.target.value)}
                                  />
                                  <span
                                    className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-xs text-muted-foreground ${
                                      cur === 'IRR' ? 'end-3' : 'start-3'
                                    }`}
                                    aria-hidden
                                  >
                                    {unit}
                                  </span>
                                </div>
                                <p
                                  className={`text-[10px] ${invalid ? 'text-destructive' : 'text-muted-foreground'}`}
                                  data-testid={`${id}-preview`}
                                >
                                  {invalid ? t('admin.plans.form.priceInvalid') : formatPlanPrice(form.prices[cur]?.[iv], cur, locale)}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>

              {vatCurrencies.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs" data-testid="plan-vat-line">
                  {vatCurrencies.map((cur) => (
                    <span key={cur} className="text-muted-foreground">
                      <span className="font-medium text-foreground">{currencyName(cur, locale, t('admin.simpleBilling.vatFor.IRR'))}:</span>{' '}
                      {vatPercent(cur) === null
                        ? t('admin.simpleBilling.plans.vatNone')
                        : t('admin.simpleBilling.plans.vatFromSettings', { percent: vatPercent(cur)!.toLocaleString(locale) })}
                    </span>
                  ))}
                  {onOpenBillingSettings && (
                    <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onOpenBillingSettings}>
                      {t('admin.simpleBilling.plans.editVat')}
                    </Button>
                  )}
                </div>
              )}

              {aiCurrencies.length > 0 && <Separator />}
              {aiCurrencies.length > 0 && <div className="space-y-2">
                <p className="text-xs font-bold text-foreground">{t('admin.simpleBilling.plans.aiAllowance')}</p>
                <p className="text-xs text-muted-foreground">{t('admin.simpleBilling.plans.aiAllowanceHint')}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {aiCurrencies.map((cur) => {
                    const id = `plan-ai-allowance-${cur}`;
                    const unit = planPriceUnitLabel(cur, locale);
                    const text = aiAllowanceText(cur);
                    const value = aiAllowanceValue(text, cur);
                    return (
                      <div key={cur} className="space-y-1">
                        <Label htmlFor={id} className="text-[11px]">
                          {/* «ایران (تومان)» already names its unit. */}
                          {cur === 'IRR' ? currencyName(cur, locale, t('admin.simpleBilling.vatFor.IRR')) : `${currencyName(cur, locale, '')} (${unit})`}
                        </Label>
                        <Input
                          id={id}
                          type="text"
                          inputMode={cur === 'IRR' ? 'numeric' : 'decimal'}
                          dir="ltr"
                          aria-invalid={value === null || undefined}
                          value={text}
                          onChange={(e) => setForm((f) => ({ ...f, ai_allowance: { ...f.ai_allowance, [cur]: e.target.value } }))}
                        />
                        <p className={`text-[10px] ${value === null ? 'text-destructive' : 'text-muted-foreground'}`} data-testid={`${id}-preview`}>
                          {value === null ? t('admin.plans.form.priceInvalid') : formatPlanPrice(value, cur, locale)}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>}
            </div>
          )}

          {activeSection === 'locales' && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{t('admin.plans.form.translationsHint')}</p>
              {locales.map((loc) => (
                <Card key={loc} className="bg-muted/20 border-border">
                  <CardContent className="pt-3 pb-3 space-y-2">
                    <p className="text-xs font-bold text-foreground">
                      {LOCALE_FLAGS[loc]} {languageName(loc, locale)}
                    </p>
                    <Input
                      value={form.localized[loc]?.name || ''}
                      onChange={(e) => updateLocalized(loc, 'name', e.target.value)}
                      placeholder={t('admin.plans.form.localizedName', { locale: languageName(loc, locale) })}
                      dir={loc === 'fa' || loc === 'ar' ? 'rtl' : 'ltr'}
                    />
                    <Textarea
                      value={form.localized[loc]?.description || ''}
                      onChange={(e) => updateLocalized(loc, 'description', e.target.value)}
                      placeholder={t('admin.plans.form.localizedDescription', { locale: languageName(loc, locale) })}
                      rows={2}
                      dir={loc === 'fa' || loc === 'ar' ? 'rtl' : 'ltr'}
                    />
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {activeSection === 'legacy' && hasLegacy && (
            <div className="space-y-3">
              <div className="flex items-start gap-2 p-3 rounded-lg border border-amber-500/30 bg-amber-500/5">
                <AlertTriangle className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                <div className="text-xs text-muted-foreground">{t('admin.plans.form.legacyHint')}</div>
              </div>
              {shownLegacyEntitlements.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">
                    {t('admin.plans.form.legacyEntitlements')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {shownLegacyEntitlements.map(([k, v]) => (
                      <Badge key={k} variant="outline" className="text-[11px] font-mono">
                        {k} = {String(v)}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              {Object.keys(form.legacyLimits).length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">
                    {t('admin.plans.form.legacyLimits')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(form.legacyLimits).map(([k, v]) => (
                      <Badge key={k} variant="outline" className="text-[11px] font-mono">
                        {k} = {String(v)}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {issues.length > 0 && (
            <div className="space-y-1 border-t border-border pt-3">
              <p className="text-[11px] font-semibold text-muted-foreground">
                {t('admin.plans.validation.title')}
              </p>
              {issues.map((i, idx) => (
                <div
                  key={idx}
                  className={`text-[11px] flex items-start gap-1.5 ${i.level === 'error' ? 'text-destructive' : 'text-amber-500'}`}
                >
                  {i.level === 'error' ? (
                    <XCircle className="w-3 h-3 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-3 h-3 mt-0.5" />
                  )}
                  <span>
                    <code className="font-mono">{i.key}</code> — {i.code ? t(`admin.plans.validation.issues.${i.code}` as TranslationKey) : i.message}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-border px-5 py-3 bg-background flex items-center justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            {t('admin.plans.cancel')}
          </Button>
          <Button onClick={handleSubmit} disabled={isPending}>
            {isPending && <Loader2 className="w-4 h-4 animate-spin me-2" />}
            {isEdit ? t('admin.plans.form.updatePlan') : t('admin.plans.form.createPlan')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A limit typed in the plan form: limitOverrideValue, with an empty field read as 0. */
function typedLimitValue(limitKey: string, text: string, isIran: boolean, usdRate: number | null): number | null {
  return text.trim() === '' ? 0 : limitOverrideValue(limitKey, text, isIran, usdRate);
}

/**
 * How the monthly AI credit (stored in Rial) is read here: in the International
 * edition in US dollars at the published rate, with the sentence that says so
 * beside the field; without a rate in Rial, said too. While a field is being
 * edited (`editing`) the rate it was typed at stays, so what was typed never
 * changes its meaning.
 */
function useAiCreditRate(editing = false): { usdRate: number | null; loading: boolean; note: string } {
  const { t, locale } = useTranslation();
  const { isIran } = useEdition();
  const { data, isError } = useSimpleBillingSettings();
  const published = isIran ? null : data?.ai_usd_rate ?? null;
  const [held, setHeld] = useState(published);
  if (!editing && (held?.rate !== published?.rate || held?.since !== published?.since)) setHeld(published);
  const rate = editing ? held : published;
  if (isIran) return { usdRate: null, loading: false, note: '' };
  // Without the settings the rate is not known, which is not "no rate": the field waits.
  const note = !data ? (isError ? t('admin.simpleBilling.common.loadFailed') : '') : rate
    ? t('admin.plans.form.creditUsd', { date: rate.since ? formatDate(rate.since, undefined, locale) : '—' })
    : t('admin.plans.form.creditNoRate');
  return { usdRate: rate?.rate ?? null, loading: !data, note };
}

/**
 * A limit in the plan form: a whole number, or -1 for unlimited (never the
 * monthly AI credit, an amount). That credit is stored in Rial and typed in
 * Toman in the Iranian edition (÷10 shown, ×10 saved, so 15 Rial reads 1.5), in
 * dollars at the published rate (`usdRate`) in the other. It
 * is a text field, because a number field reports a half typed "-1" as empty;
 * the text stays as typed, and what is no limit is marked invalid and is not
 * saved.
 */
function LimitInput({
  limitKey,
  label,
  isIran,
  usdRate,
  disabled,
  value,
  draft,
  onChange,
}: {
  limitKey: string;
  label: string;
  isIran: boolean;
  usdRate: number | null;
  disabled: boolean;
  value: number;
  /** The text typed so far; undefined until the field is edited. */
  draft: string | undefined;
  onChange: (text: string) => void;
}) {
  const invalid = draft !== undefined && typedLimitValue(limitKey, draft, isIran, usdRate) === null;
  return (
    <Input
      type="text"
      inputMode={isTomanLimit(limitKey, isIran) || isUsdLimit(limitKey, isIran, usdRate) ? 'decimal' : undefined}
      disabled={disabled}
      dir="ltr"
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={draft ?? limitFieldText(limitKey, value, isIran, usdRate)}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * Picks one workspace of all: the list holds the newest 50, so what is typed
 * searches on the server (name, slug, owner's email). The picked workspace
 * stays in the list while a search leaves it out.
 */
function WorkspacePicker({
  value,
  onChange,
  fallbackLabel,
}: {
  value: string;
  onChange: (id: string) => void;
  /** The name of a workspace picked from outside (a link) and not listed. */
  fallbackLabel?: string;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const { data, isError, refetch } = useAdminWorkspaces(50, 0, useDeferredValue(search.trim()));
  const workspaces = data ?? [];
  const labelOf = (w: { name: string; slug: string }) => `${w.name} (${w.slug})`;
  const [picked, setPicked] = useState<{ id: string; label: string } | null>(null);
  const pick = (id: string) => {
    const w = workspaces.find((x) => x.id === id);
    if (w) setPicked({ id, label: labelOf(w) });
    onChange(id);
  };
  const listed = !value || workspaces.some((w) => w.id === value);
  return (
    <div className="space-y-1.5">
      <Label>{t('admin.plans.workspace')}</Label>
      <Input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t('admin.workspacesPage.search')}
        aria-label={t('admin.workspacesPage.search')}
      />
      <Select value={value} onValueChange={pick}>
        <SelectTrigger>
          <SelectValue placeholder={t('admin.plans.selectWorkspace')} />
        </SelectTrigger>
        <SelectContent>
          {!listed && (
            <SelectItem value={value}>{(picked?.id === value && picked.label) || fallbackLabel || value}</SelectItem>
          )}
          {workspaces.map((w) => (
            <SelectItem key={w.id} value={w.id}>
              {labelOf(w)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {isError && !data && <LoadFailed onRetry={() => void refetch()} />}
      {data && workspaces.length === 0 && (
        <p className="text-xs text-muted-foreground">{t('admin.workspacesPage.empty')}</p>
      )}
    </div>
  );
}

// ─── Effective Console & Overrides ───
function WorkspaceConsole({ capabilities }: { capabilities: CapabilityDefinition[] }) {
  const { t, locale } = useTranslation();
  const { isIran } = useEdition();
  const [workspaceId, setWorkspaceId] = useState<string>('');
  const { data, loading, error, reload } = useWorkspaceEffectiveEntitlements(workspaceId || null);
  const [busy, setBusy] = useState<string | null>(null);
  const [moduleOvIds, setModuleOvIds] = useState<Record<string, string>>({});
  const [channelOvIds, setChannelOvIds] = useState<Record<string, string>>({});
  const [limitOvIds, setLimitOvIds] = useState<Record<string, { id: string; value: number }>>({});
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  const credit = useAiCreditRate(!!limitDrafts[AI_ALLOWANCE_LIMIT_KEY]);

  const clearOverrideIds = () => {
    setModuleOvIds({});
    setChannelOvIds({});
    setLimitOvIds({});
  };

  // What was typed and which overrides exist belong to one workspace.
  useEffect(() => {
    clearOverrideIds();
    setLimitDrafts({});
  }, [workspaceId]);

  // Load override IDs (needed for DELETE) whenever workspace or effective data changes.
  useEffect(() => {
    let cancelled = false;
    if (!workspaceId) return;
    fetchWorkspaceOverrides(workspaceId)
      .then((res) => {
        if (cancelled) return;
        setModuleOvIds(Object.fromEntries((res.modules || []).map((o) => [o.module_key!, o.id])));
        setChannelOvIds(Object.fromEntries((res.channels || []).map((o) => [o.channel_key!, o.id])));
        setLimitOvIds(
          Object.fromEntries(
            (res.limits || []).map((o) => [o.limit_key!, { id: o.id, value: Number(o.limit_value ?? 0) }]),
          ),
        );
      })
      .catch(() => {
        if (cancelled) return;
        // Unknown ids: no Clear button, and the reason said.
        clearOverrideIds();
        toast.error(t('admin.plans.console.overridesLoadFailed'));
      });
    return () => {
      cancelled = true;
    };
    // `t` only words the error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, data]);

  const moduleCaps = capabilities.filter((c) => c.type === 'module');
  const channelCaps = capabilities.filter((c) => c.type === 'channel');
  const featureCaps = capabilities.filter((c) => c.type === 'feature');
  const limitCaps = capabilities.filter((c) => c.type === 'limit' && !c.deprecated);

  async function toggleOverride(kind: 'module' | 'channel', key: string, current: boolean) {
    if (!workspaceId) return;
    setBusy(`${kind}:${key}`);
    try {
      if (kind === 'module') {
        await setWorkspaceModuleOverride({
          workspaceId,
          moduleKey: key,
          enabled: !current,
          adminNotes: 'Toggled from admin console',
        });
      } else {
        await setWorkspaceChannelOverride({
          workspaceId,
          channelKey: key,
          enabled: !current,
          adminNotes: 'Toggled from admin console',
        });
      }
      toast.success(t('admin.plans.console.overrideApplied'));
      reload();
    } catch (e) {
      toast.error(errorText(e) || t('admin.plans.console.overrideFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function clearOverride(kind: 'module' | 'channel', key: string) {
    if (!workspaceId) return;
    const id = kind === 'module' ? moduleOvIds[key] : channelOvIds[key];
    if (!id) {
      toast.error(t('admin.plans.console.overrideIdMissing'));
      return;
    }
    if (!window.confirm(t('admin.plans.console.confirmClear'))) return;
    setBusy(`clear:${kind}:${key}`);
    try {
      if (kind === 'module') await deleteWorkspaceModuleOverride(id);
      else await deleteWorkspaceChannelOverride(id);
      toast.success(t('admin.plans.console.overrideCleared'));
      reload();
    } catch (e) {
      toast.error(errorText(e) || t('admin.plans.console.clearFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function applyLimitOverride(key: string, raw: string) {
    if (!workspaceId) return;
    const trimmed = (raw ?? '').trim();
    if (trimmed === '') {
      toast.error(t('admin.plans.console.enterLimit'));
      return;
    }
    const n = limitOverrideValue(key, trimmed, isIran, credit.usdRate);
    if (n === null) {
      toast.error(t(key === AI_ALLOWANCE_LIMIT_KEY ? 'admin.plans.form.creditNotUnlimited' : 'admin.plans.console.invalidLimit'));
      return;
    }
    setBusy(`limit:${key}`);
    try {
      await setWorkspaceLimitOverride({
        workspaceId,
        limitKey: key,
        limitValue: n,
        adminNotes: 'Set from admin console',
      });
      toast.success(t('admin.plans.console.limitApplied'));
      setLimitDrafts((d) => {
        const { [key]: _drop, ...rest } = d;
        return rest;
      });
      reload();
    } catch (e) {
      toast.error(errorText(e) || t('admin.plans.console.overrideFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function clearLimitOverride(key: string) {
    if (!workspaceId) return;
    const entry = limitOvIds[key];
    if (!entry) {
      toast.error(t('admin.plans.console.overrideIdMissing'));
      return;
    }
    if (!window.confirm(t('admin.plans.console.confirmClear'))) return;
    setBusy(`clear:limit:${key}`);
    try {
      await deleteWorkspaceLimitOverride(entry.id);
      toast.success(t('admin.plans.console.limitCleared'));
      setLimitDrafts((d) => {
        const { [key]: _drop, ...rest } = d;
        return rest;
      });
      reload();
    } catch (e) {
      toast.error(errorText(e) || t('admin.plans.console.clearFailed'));
    } finally {
      setBusy(null);
    }
  }

  const sourceBadge = (source: string) => {
    const cls =
      source === 'override'
        ? 'bg-amber-500/15 text-amber-600 border-amber-500/30'
        : source === 'plan'
          ? 'bg-primary/10 text-primary border-primary/20'
          : 'bg-muted text-muted-foreground border-transparent';
    return (
      <Badge variant="outline" className={`text-[9px] ${cls}`}>
        {t(`admin.plans.sources.${source}` as TranslationKey)}
      </Badge>
    );
  };

  const renderBoolBlock = (
    title: string,
    caps: CapabilityDefinition[],
    bucket: Record<string, { value: boolean; source: string; note?: string | null }> | undefined,
    kind?: 'module' | 'channel',
  ) => (
    <div className="space-y-1.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <div className="grid grid-cols-1 gap-1">
        {caps.map((cap) => {
          const eff = bucket?.[cap.key];
          const value = !!eff?.value;
          const canOverride = kind && cap.workspaceOverridable;
          const isOverride = eff?.source === 'override';
          const rowCls = isOverride
            ? 'border-amber-500/30 bg-amber-500/5'
            : 'border-transparent bg-muted/30 hover:border-border';
          return (
            <div
              key={cap.key}
              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-md border ${rowCls}`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  {value ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-primary" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-muted-foreground opacity-50" />
                  )}
                  <span className="text-sm">{capName(cap, locale)}</span>
                  <Badge variant="outline" className="text-[9px] font-mono">
                    {cap.key}
                  </Badge>
                  {eff && sourceBadge(eff.source)}
                  {isOverride && (
                    <span className="text-[10px] text-amber-600">
                      {value ? t('admin.plans.console.forcedOn') : t('admin.plans.console.forcedOff')}
                    </span>
                  )}
                  {!cap.workspaceOverridable && (
                    <Badge variant="secondary" className="text-[9px]">
                      {t('admin.plans.badges.locked')}
                    </Badge>
                  )}
                </div>
                {/* What forcing it changes, where the name alone promises more. */}
                {canOverride && capText(cap, locale) && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">{capText(cap, locale)}</p>
                )}
                {eff?.note && (
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    {t('admin.plans.console.note')}: {eff.note}
                  </p>
                )}
              </div>
              {canOverride && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-[11px] h-7"
                    disabled={busy === `${kind}:${cap.key}`}
                    onClick={() => toggleOverride(kind!, cap.key, value)}
                    title={
                      value
                        ? t('admin.plans.console.forceOffTitle')
                        : t('admin.plans.console.forceOnTitle')
                    }
                  >
                    {busy === `${kind}:${cap.key}` ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : value ? (
                      t('admin.plans.console.forceOff')
                    ) : (
                      t('admin.plans.console.forceOn')
                    )}
                  </Button>
                  {isOverride && (kind === 'module' ? moduleOvIds[cap.key] : channelOvIds[cap.key]) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-[11px] h-7 text-amber-600 hover:text-amber-700 hover:bg-amber-500/10"
                      disabled={busy === `clear:${kind}:${cap.key}`}
                      onClick={() => clearOverride(kind!, cap.key)}
                      title={t('admin.plans.console.clearTitle')}
                    >
                      {busy === `clear:${kind}:${cap.key}` ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <>
                          <RotateCcw className="w-3 h-3 me-1" /> {t('admin.plans.console.clear')}
                        </>
                      )}
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <Card className="bg-card border-border">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Activity className="w-4 h-4" /> {t('admin.plans.console.title')}
        </CardTitle>
        <CardDescription>{t('admin.plans.console.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex gap-2 items-end flex-wrap">
          <div className="w-full sm:w-auto sm:min-w-[280px]">
            <WorkspacePicker value={workspaceId} onChange={setWorkspaceId} />
          </div>
          <Button variant="outline" size="sm" disabled={!workspaceId || loading} onClick={reload}>
            <RefreshCw className={`w-3.5 h-3.5 me-1.5 ${loading ? 'animate-spin' : ''}`} />{' '}
            {t('admin.plans.reload')}
          </Button>
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}
        {!workspaceId && <p className="text-xs text-muted-foreground">{t('admin.plans.console.selectHint')}</p>}

        {data && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3 text-xs">
              <div className="px-3 py-2 rounded-lg bg-muted/40">
                <span className="text-muted-foreground">{t('admin.plans.plan')}:</span>{' '}
                <span className="font-medium text-foreground">{planName(data.plan, locale)}</span>
                {data.plan?.slug && (
                  <Badge variant="outline" className="ml-1.5 text-[10px] font-mono">
                    {data.plan.slug}
                  </Badge>
                )}
              </div>
              <div className="px-3 py-2 rounded-lg bg-muted/40">
                <span className="text-muted-foreground">{t('admin.plans.subscription')}:</span>{' '}
                <span className="font-medium text-foreground">
                  {data.subscription?.status
                    ? statusLabel(t, data.subscription.status)
                    : t('admin.plans.statuses.none')}
                </span>
              </div>
              {data.subscription?.current_period_end && (
                <div className="px-3 py-2 rounded-lg bg-muted/40">
                  <span className="text-muted-foreground">{t('admin.plans.console.renews')}:</span>{' '}
                  <span className="font-medium text-foreground">
                    {new Date(data.subscription.current_period_end).toLocaleDateString(locale)}
                  </span>
                </div>
              )}
            </div>

            <Separator />
            {renderBoolBlock(t('admin.plans.modules'), moduleCaps, data.modules, 'module')}
            {renderBoolBlock(t('admin.plans.channels'), channelCaps, data.channels, 'channel')}
            {renderBoolBlock(t('admin.plans.features'), featureCaps, data.features)}

            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t('admin.plans.limits')}
              </p>
              <p className="text-[10px] text-muted-foreground">
                {t('admin.plans.console.limitHintBefore')} <code className="bg-muted px-1 rounded">-1</code>{' '}
                {t('admin.plans.console.limitHintAfter')}
              </p>
              <div className="grid grid-cols-1 gap-1.5">
                {limitCaps.map((cap) => {
                  const eff = data.limits?.[cap.key];
                  const val = eff?.value;
                  const creditUnit = creditLimitUnit(cap.key, isIran, credit.usdRate, locale);
                  /** Taken with decimals: Toman or dollars. */
                  const moneyField = isTomanLimit(cap.key, isIran) || isUsdLimit(cap.key, isIran, credit.usdRate);
                  const display =
                    limitShowsUnlimited(cap.key, val)
                      ? t('admin.plans.unlimited')
                      : val == null
                        ? '—'
                        : limitValueText(cap.key, Number(val), locale, isIran, credit.usdRate);
                  /** The override field shows (and takes) the AI credit in Toman, or in dollars. */
                  const fieldText = (v: number) => limitFieldText(cap.key, v, isIran, credit.usdRate);
                  const isOverride = eff?.source === 'override';
                  const ov = limitOvIds[cap.key];
                  const draft = limitDrafts[cap.key] ?? '';
                  const canOverride = cap.workspaceOverridable;
                  const rowCls = isOverride
                    ? 'border-amber-500/30 bg-amber-500/5'
                    : 'border-transparent bg-muted/30 hover:border-border';
                  return (
                    <div
                      key={cap.key}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-md border ${rowCls}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs text-foreground">{capName(cap, locale)}</span>
                          <Badge variant="outline" className="text-[9px] font-mono">
                            {cap.key}
                          </Badge>
                          {eff && sourceBadge(eff.source)}
                          {isOverride && (
                            <span className="text-[10px] text-amber-600">
                              {t('admin.plans.console.overrideActive')}
                            </span>
                          )}
                          {!canOverride && (
                            <Badge variant="secondary" className="text-[9px]">
                              {t('admin.plans.badges.locked')}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[10px] text-muted-foreground mt-0.5">
                          {t('admin.plans.console.effective')}:{' '}
                          <span className="font-mono text-foreground" data-testid={`console-limit-${cap.key}`}>{display}</span>
                          {cap.unit && !creditUnit ? ` ${capabilityUnitLabel(cap.unit, locale)}` : ''}
                        </div>
                        {canOverride && cap.key === AI_ALLOWANCE_LIMIT_KEY && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">{t('admin.plans.form.creditNotUnlimited')} {credit.note}</p>
                        )}
                        {eff?.note && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {t('admin.plans.console.note')}: {eff.note}
                          </p>
                        )}
                      </div>
                      {canOverride && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Input
                            type={moneyField ? 'text' : 'number'}
                            inputMode={moneyField ? 'decimal' : undefined}
                            dir={moneyField ? 'ltr' : undefined}
                            step={moneyField ? undefined : 1}
                            disabled={creditUnit !== null && credit.loading}
                            min={moneyField ? undefined : cap.key === AI_ALLOWANCE_LIMIT_KEY ? 0 : -1}
                            aria-label={creditUnit ? `${capName(cap, locale)} (${creditUnit})` : undefined}
                            className="h-7 w-24 text-xs font-mono"
                            placeholder={ov ? fieldText(ov.value) : typeof val === 'number' ? fieldText(val) : ''}
                            value={draft}
                            onChange={(e) => setLimitDrafts((d) => ({ ...d, [cap.key]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') applyLimitOverride(cap.key, draft);
                            }}
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-[11px] h-7"
                            disabled={busy === `limit:${cap.key}` || draft.trim() === ''}
                            onClick={() => applyLimitOverride(cap.key, draft)}
                            title={t('admin.plans.console.setLimitTitle')}
                          >
                            {busy === `limit:${cap.key}` ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : ov ? (
                              t('admin.plans.update')
                            ) : (
                              t('admin.plans.set')
                            )}
                          </Button>
                          {isOverride && ov && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-[11px] h-7 text-amber-600 hover:text-amber-700 hover:bg-amber-500/10"
                              disabled={busy === `clear:limit:${cap.key}`}
                              onClick={() => clearLimitOverride(cap.key)}
                              title={t('admin.plans.console.clearTitle')}
                            >
                              {busy === `clear:limit:${cap.key}` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <>
                                  <RotateCcw className="w-3 h-3 me-1" /> {t('admin.plans.console.clear')}
                                </>
                              )}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {data.usage && Object.keys(data.usage).length > 0 && (
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                  {t('admin.plans.console.usageSnapshot')}
                </p>
                <ScrollArea className="max-h-40">
                  <pre className="text-[11px] text-muted-foreground bg-muted/30 rounded p-2">
                    {JSON.stringify(data.usage, null, 2)}
                  </pre>
                </ScrollArea>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Diagnostics ───
function DiagnosticsPanel() {
  const { t, locale } = useTranslation();
  const { data, loading, error, reload } = useEntitlementDiagnostics();
  return (
    <Card className="bg-card border-border">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Settings2 className="w-4 h-4" /> {t('admin.plans.diagnostics.title')}
            </CardTitle>
            <CardDescription>{t('admin.plans.diagnostics.description')}</CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={reload} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 me-1.5 ${loading ? 'animate-spin' : ''}`} />{' '}
            {t('admin.plans.reload')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <p className="text-xs text-destructive">{error}</p>}
        {!data && loading && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
        {data && (
          <>
            <div className="flex gap-3 flex-wrap text-xs">
              <div className="px-3 py-2 rounded-lg bg-muted/40">
                <span className="text-muted-foreground">{t('admin.plans.diagnostics.registry')}:</span>{' '}
                <span className="font-medium text-foreground">{data.registrySize}</span>
              </div>
              <div className="px-3 py-2 rounded-lg bg-muted/40">
                <span className="text-muted-foreground">{t('admin.plans.diagnostics.plansChecked')}:</span>{' '}
                <span className="font-medium text-foreground">{data.plansChecked}</span>
              </div>
              <div className="px-3 py-2 rounded-lg bg-muted/40">
                <span className="text-muted-foreground">{t('admin.plans.diagnostics.unknownKeys')}:</span>{' '}
                <span className="font-medium text-foreground">{data.unknownKeysInDb.length}</span>
              </div>
              <div className="px-3 py-2 rounded-lg bg-muted/40">
                <span className="text-muted-foreground">{t('admin.plans.diagnostics.missingKeys')}:</span>{' '}
                <span className="font-medium text-foreground">{data.registryKeysMissingEverywhere.length}</span>
              </div>
              <div className="px-3 py-2 rounded-lg bg-muted/40">
                <span className="text-muted-foreground">{t('admin.plans.diagnostics.invalidLimits')}:</span>{' '}
                <span className="font-medium text-foreground">{data.invalidLimitValues.length}</span>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                {t('admin.plans.diagnostics.unknownTitle')}
              </p>
              {data.unknownKeysInDb.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('admin.plans.diagnostics.noUnknown')}</p>
              ) : (
                <div className="space-y-1">
                  {data.unknownKeysInDb.map((u, i) => (
                    <div key={i} className="text-xs flex items-center gap-2">
                      <AlertTriangle className="w-3 h-3 text-amber-500" />
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {u.planSlug}
                      </Badge>
                      <span className="font-mono">{u.key}</span>
                      <Badge variant="secondary" className="text-[9px]">
                        {u.bucket}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                {t('admin.plans.diagnostics.unusedTitle')}
              </p>
              {data.registryKeysMissingEverywhere.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('admin.plans.diagnostics.allUsed')}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data.registryKeysMissingEverywhere.map((k) => (
                    <Badge key={k} variant="outline" className="text-[10px] font-mono">
                      {k}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {data.invalidLimitValues.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                  {t('admin.plans.diagnostics.invalidTitle')}
                </p>
                <div className="space-y-1">
                  {data.invalidLimitValues.map((v, i) => (
                    <div key={i} className="text-xs flex items-center gap-2 text-destructive">
                      <XCircle className="w-3 h-3" />
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {v.planSlug}
                      </Badge>
                      <span className="font-mono">{v.key}</span>
                      <span>= {String(v.value)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Main Page ───
// ─── Plan cards ───

/** The limits a plan card shows among its figures, when the plan sets them. */
const HEADLINE_LIMITS = ['max_agents', 'max_conversations', 'storage_mb'] as const;
/** Units a plan card does not repeat after a limit: its name already says them («گفتگو در ماه»). */
const UNITS_IN_NAME = new Set(['count', 'per_month', 'per_day', 'boolean']);
/** The switch types of a plan, in the order its card lists them, with their headings. */
const CAPABILITY_TYPES = [
  { type: 'module', heading: 'admin.plans.modules' },
  { type: 'channel', heading: 'admin.plans.channels' },
  { type: 'feature', heading: 'admin.plans.features' },
] as const;

/** A subscription status's colour in the list. */
function subscriptionTone(status: string | null | undefined): Tone {
  switch (status) {
    case 'active':
      return 'success';
    case 'trialing':
      return 'info';
    case 'past_due':
    case 'pending':
    case 'paused':
      return 'warning';
    case 'canceled':
    case 'cancelled':
    case 'expired':
    case 'inactive':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** One figure of a plan card: what it is and its value. */
function CardFigure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg border bg-muted/30 px-3 py-2">
      <div className="line-clamp-2 text-[11px] leading-snug text-muted-foreground" title={label}>{label}</div>
      <div className="mt-0.5 truncate text-sm font-semibold tabular-nums text-foreground">{value}</div>
    </div>
  );
}

/**
 * One plan: its name, badges and actions, its prices, its main figures
 * (subscriptions, capabilities, the headline limits, the AI credit) and,
 * folded, every capability and limit it sets.
 */
function PlanCard({
  plan, caps, capByKey, limitDefs, shownCurrencies, aiCardCurrencies, subscriptions, editDialog,
  onTogglePopular, popularBusy, onDeactivate, deactivateBusy,
}: {
  plan: AdminPlan;
  caps: CapabilityDefinition[];
  capByKey: Map<string, CapabilityDefinition>;
  limitDefs: CapabilityDefinition[];
  shownCurrencies: readonly string[];
  aiCardCurrencies: string[];
  subscriptions: number;
  /** The edit dialog, whose trigger is the card's icon-only edit button. */
  editDialog: React.ReactNode;
  onTogglePopular: () => void;
  popularBusy: boolean;
  onDeactivate: () => void;
  deactivateBusy: boolean;
}) {
  const { t, locale } = useTranslation();
  const { isIran } = useEdition();
  const { usdRate } = useAiCreditRate();
  const [open, setOpen] = useState(false);
  const name = planName(plan, locale);
  const localized = (plan.localized || {}) as Record<string, LocalizedPlan>;
  const entitlements = (plan.entitlements || {}) as Record<string, boolean>;
  const limits = (plan.limits || {}) as Record<string, number>;

  const enabled = CAPABILITY_TYPES.map(({ type, heading }) => ({
    type,
    heading,
    caps: caps.filter((c) => c.type === type && entitlements[c.key]),
  }));
  const totalBool = caps.filter((c) => c.type === 'module' || c.type === 'channel' || c.type === 'feature').length;
  const enabledTotal = enabled.reduce((n, g) => n + g.caps.length, 0);
  const legacyCount = [...new Set([...Object.keys(entitlements), ...Object.keys(limits)])].filter((k) => !capByKey.has(k)).length;

  /** A limit as people read it: ∞ as Unlimited, the AI credit as money, a unit after other amounts (not one its name says). */
  const limitText = (cap: CapabilityDefinition, raw: unknown): string => {
    if (raw == null) return '—';
    const value = Number(raw);
    if (limitShowsUnlimited(cap.key, value)) return t('admin.plans.unlimited');
    const text = limitValueText(cap.key, value, locale, isIran, usdRate);
    return cap.unit && !UNITS_IN_NAME.has(cap.unit) && cap.key !== AI_ALLOWANCE_LIMIT_KEY ? `${text} ${capabilityUnitLabel(cap.unit, locale)}` : text;
  };

  // The monthly AI credit the grant reads (IRR) replaces the limit's row when
  // set; the card names it as the limit does (the plan form's field has its own label).
  const aiLabel = capabilityLabel(AI_ALLOWANCE_LIMIT_KEY, locale, capByKey.get(AI_ALLOWANCE_LIMIT_KEY)?.label);
  const aiCredit = aiCardCurrencies.flatMap((cur) => {
    const v = plan.ai_allowance?.[cur];
    return typeof v === 'number' && v > 0 ? [{ key: `ai-${cur}`, label: aiLabel, value: formatPlanPrice(v, cur, locale) }] : [];
  });
  const hideAiLimit = aiCardCurrencies.includes('IRR') && (plan.ai_allowance?.IRR ?? 0) > 0;
  const shownLimits = limitDefs.filter((cap) => (cap.key !== AI_ALLOWANCE_LIMIT_KEY || !hideAiLimit) && limits[cap.key] !== undefined);
  const limitByKey = new Map(shownLimits.map((cap) => [cap.key, cap]));

  const figures: Array<{ key: string; label: string; value: string }> = [
    { key: 'subscriptions', label: t('admin.plans.overview.onPlan'), value: subscriptions.toLocaleString(locale) },
    { key: 'capabilities', label: t('admin.plans.overview.capabilities'), value: `${enabledTotal.toLocaleString(locale)}/${totalBool.toLocaleString(locale)}` },
  ];
  for (const key of HEADLINE_LIMITS) {
    const cap = limitByKey.get(key);
    if (cap) figures.push({ key, label: capName(cap, locale), value: limitText(cap, limits[key]) });
  }
  figures.push(...aiCredit);
  const aiLimit = limitByKey.get(AI_ALLOWANCE_LIMIT_KEY);
  if (!aiCredit.length && aiLimit && Number(limits[AI_ALLOWANCE_LIMIT_KEY]) > 0) {
    figures.push({ key: 'ai-limit', label: capName(aiLimit, locale), value: limitText(aiLimit, limits[AI_ALLOWANCE_LIMIT_KEY]) });
  }
  if (typeof plan.locked_data_retention_days === 'number' && plan.locked_data_retention_days > 0) {
    figures.push({ key: 'retention', label: t('admin.simpleBilling.plans.retentionDays'), value: plan.locked_data_retention_days.toLocaleString(locale) });
  }

  const prices = shownCurrencies.flatMap((cur) => {
    const p = plan.prices?.[cur];
    return p && (p.monthly || p.yearly) ? [{ cur, p }] : [];
  });

  const limitGroups = new Map<string, CapabilityDefinition[]>();
  for (const cap of shownLimits) limitGroups.set(cap.group, [...(limitGroups.get(cap.group) ?? []), cap]);
  const names = Object.entries(localized).filter(([, d]) => d?.name);

  return (
    <Card
      className={cn(
        'flex min-w-0 flex-col overflow-hidden shadow-sm transition-shadow hover:shadow-md',
        !plan.is_active && 'opacity-60',
        plan.is_popular === true && 'border-amber-400/60',
      )}
    >
      <div className="flex items-start gap-3 p-4 pb-3 sm:p-5 sm:pb-3">
        <div
          className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
            plan.is_free ? 'bg-muted text-muted-foreground' : 'bg-gradient-to-br from-primary to-primary/70 text-primary-foreground shadow-sm shadow-primary/30',
          )}
        >
          <Crown className="h-5 w-5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 truncate text-lg font-semibold leading-tight text-foreground">{name}</h3>
            <Badge variant="outline" className="font-mono text-[10px] font-normal" dir="ltr">
              {plan.slug}
            </Badge>
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{plan.description || t('admin.plans.noDescription')}</p>
        </div>
        <div className="-me-1.5 -mt-1 flex shrink-0 items-center">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-pressed={plan.is_popular === true}
            aria-label={`${t('admin.plans.popular.label')}: ${name}`}
            title={t(plan.is_popular === true ? 'admin.plans.popular.unmark' : 'admin.plans.popular.mark')}
            onClick={onTogglePopular}
            disabled={popularBusy}
            data-testid={`plan-popular-toggle-${plan.slug}`}
          >
            <Star
              className={cn('h-4 w-4', plan.is_popular === true ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground')}
              aria-hidden
            />
          </Button>
          {editDialog}
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-destructive"
            aria-label={`${t('admin.plans.overview.deactivate')}: ${name}`}
            title={t('admin.plans.overview.deactivate')}
            onClick={onDeactivate}
            disabled={deactivateBusy || !plan.is_active}
          >
            <PowerOff className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-4 sm:px-5">
        <StatusPill tone={plan.is_active ? 'success' : 'danger'}>
          {plan.is_active ? t('admin.plans.active') : t('admin.plans.inactive')}
        </StatusPill>
        <Badge
          variant="outline"
          className="h-6 rounded-full text-[11px] font-normal"
          title={t('admin.plans.pricingGroup.label')}
          data-testid={`plan-group-${plan.slug}`}
        >
          {t(`admin.plans.pricingGroup.${pricingGroupOf(plan.pricing_group)}` as TranslationKey)}
        </Badge>
        {plan.trial_days > 0 && (
          <Badge variant="outline" className="h-6 rounded-full text-[11px] font-normal">
            {t('admin.plans.trialDays', { count: plan.trial_days })}
          </Badge>
        )}
        {plan.is_hidden && (
          <Badge variant="outline" className="h-6 rounded-full border-purple-500/40 text-[11px] font-normal text-purple-600 dark:text-purple-400">
            {t('admin.plans.hidden')}
          </Badge>
        )}
        {plan.is_popular === true && (
          <Badge variant="outline" className="h-6 gap-1 rounded-full border-amber-500/40 bg-amber-500/10 text-[11px] font-medium text-amber-700 dark:text-amber-400">
            <Star className="h-3 w-3 fill-current" aria-hidden />
            {t('admin.plans.popular.on')}
          </Badge>
        )}
        {legacyCount > 0 && (
          <Badge variant="outline" className="h-6 rounded-full border-amber-500/40 text-[11px] font-normal text-amber-600 dark:text-amber-400">
            {t('admin.plans.legacyCount', { count: legacyCount })}
          </Badge>
        )}
      </div>

      <div className="grid gap-2 px-4 pt-4 sm:grid-cols-2 sm:px-5">
        {plan.is_free ? (
          <div className="rounded-xl border bg-muted/30 px-3.5 py-3">
            <div className="text-xl font-bold tracking-tight text-foreground">{t('admin.plans.free')}</div>
          </div>
        ) : prices.length === 0 ? (
          <div className="rounded-xl border border-dashed px-3.5 py-3 text-sm text-muted-foreground sm:col-span-2">
            {t('admin.plans.overview.noPrice')}
          </div>
        ) : (
          prices.map(({ cur, p }) => (
            <div key={cur} className="min-w-0 rounded-xl border bg-muted/30 px-3.5 py-3">
              <div className="truncate text-[11px] font-medium text-muted-foreground">
                {currencyName(cur, locale, t('admin.simpleBilling.vatFor.IRR'))}
              </div>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1">
                <span className="text-xl font-bold tabular-nums tracking-tight text-foreground">{formatPlanPrice(p.monthly, cur, locale)}</span>
                <span className="text-xs text-muted-foreground">/{t('admin.plans.monthShort')}</span>
              </div>
              {p.yearly > 0 && (
                <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                  {formatPlanPrice(p.yearly, cur, locale)}/{t('admin.plans.yearShort')}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 px-4 pt-2 sm:grid-cols-3 sm:px-5">
        {figures.map((f) => (
          <CardFigure key={f.key} label={f.label} value={f.value} />
        ))}
      </div>

      <Collapsible open={open} onOpenChange={setOpen} className="mt-4">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 border-t px-4 py-3 text-start text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground sm:px-5"
          >
            <span className="flex items-center gap-2">
              <ListChecks className="h-4 w-4" aria-hidden />
              {t(open ? 'admin.plans.overview.hideDetails' : 'admin.plans.overview.details')}
            </span>
            <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} aria-hidden />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-5 border-t bg-muted/20 px-4 py-4 sm:px-5">
          <p className="text-xs font-medium text-muted-foreground">
            {t('admin.plans.capabilitySummary', {
              enabled: enabledTotal,
              total: totalBool,
              modules: enabled[0].caps.length,
              channels: enabled[1].caps.length,
              features: enabled[2].caps.length,
            })}
          </p>
          {enabled.map((group) =>
            group.caps.length > 0 ? (
              <section key={group.type} className="space-y-2">
                <h4 className="text-xs font-semibold text-foreground">
                  {t(group.heading)} · {group.caps.length.toLocaleString(locale)}
                </h4>
                <div className="flex flex-wrap gap-1.5">
                  {group.caps.map((c) => (
                    <Badge key={c.key} variant="outline" className="gap-1 border-primary/20 bg-primary/5 text-[11px] font-normal text-primary">
                      <CheckCircle2 className="h-3 w-3" aria-hidden />
                      {capName(c, locale)}
                    </Badge>
                  ))}
                </div>
              </section>
            ) : null,
          )}
          <section className="space-y-2">
            <h4 className="text-xs font-semibold text-foreground">{t('admin.plans.limits')}</h4>
            {limitGroups.size === 0 ? (
              <p className="text-xs text-muted-foreground">{t('admin.plans.overview.noLimits')}</p>
            ) : (
              <div className="space-y-2.5">
                {[...limitGroups].map(([group, list]) => (
                  <div key={group} className="overflow-hidden rounded-lg border bg-card">
                    <div className="border-b bg-muted/40 px-3 py-1.5 text-[11px] font-semibold text-muted-foreground">
                      {capabilityGroupLabel(group, locale)}
                    </div>
                    <dl className="divide-y">
                      {list.map((cap) => (
                        <div key={cap.key} className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs">
                          <dt className="min-w-0 text-muted-foreground">{capName(cap, locale)}</dt>
                          <dd className="shrink-0 font-medium tabular-nums text-foreground">{limitText(cap, limits[cap.key])}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            )}
          </section>
          {names.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-semibold text-foreground">{t('admin.plans.overview.names')}</h4>
              <div className="flex flex-wrap gap-1.5">
                {names.map(([loc, d]) => (
                  <Badge key={loc} variant="outline" className="gap-1 text-[11px] font-normal">
                    <Globe className="h-3 w-3" aria-hidden />
                    {LOCALE_FLAGS[loc] || loc} {d.name}
                  </Badge>
                ))}
              </div>
            </section>
          )}
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

export default function AdminPlansPage() {
  const { t, locale } = useTranslation();
  // The Rial (Toman) price is shown and edited in the Iranian edition only.
  const edition = useEdition();
  const shownCurrencies = CURRENCIES.filter((cur) => edition.allowsCurrency(cur));
  const { data: plans, isLoading, isError: plansFailed, refetch: readPlans } = useAdminPlans();
  const { data: subscriptions, isError: subscriptionsFailed, refetch: readSubscriptions } = useAdminSubscriptions();
  const { data: workspaces } = useAdminWorkspaces();
  const { data: platformConfig } = usePlatformLocales();
  const deletePlan = useDeletePlan();
  const updatePlan = useUpdatePlan();
  const assignPlan = useAssignPlan();
  const revokePlan = useRevokePlan();

  // Registry-driven capability catalog
  const { capabilities, loading: catLoading, error: catError } = useCapabilityCatalog();
  // A channel this edition does not offer (Bale outside Iran) is neither
  // shown nor offered in the plan editor, the plan cards or the workspace
  // console, even when the server could not tell its edition and listed
  // everything. A plan that still has it keeps it as a legacy key.
  const caps = useMemo(
    () => (capabilities || []).filter((c) => c.type !== 'channel' || isChannelAllowedInEdition(c.key, edition.edition)),
    [capabilities, edition.edition],
  );

  const locales = platformConfig?.locales || ['en'];

  const [editPlan, setEditPlan] = useState<AdminPlan | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  /** The action waiting for the admin's confirmation: a plan to deactivate, a subscription to revoke, or an assignment over a running period. */
  const [pending, setPending] = useState<
    | { kind: 'deactivate'; plan: AdminPlan }
    | { kind: 'revoke'; sub: AdminSubscription; changed?: boolean }
    | { kind: 'assign'; assignment: Assignment; question: string; warnings: string[] }
    | null
  >(null);
  // What the dialog shows: the last action, kept while it animates closed (pending is cleared at once).
  const [shownPending, setShownPending] = useState(pending);
  if (pending && pending !== shownPending) setShownPending(pending);
  const [subQuery, setSubQuery] = useState('');
  const [subStatus, setSubStatus] = useState('all');

  // Deep links: ?tab=<tab> opens a tab; ?tab=assign&workspace=<uuid> preselects
  // the workspace (Finance → account detail links here). An unknown tab or a
  // malformed id is ignored.
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab = rawTab && (PAGE_TABS as readonly string[]).includes(rawTab) ? rawTab : 'plans';
  const rawWorkspace = searchParams.get('workspace');
  const linkedWorkspaceId = rawWorkspace && UUID_RE.test(rawWorkspace) ? rawWorkspace : '';
  const setTab = (next: string) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'plans') params.delete('tab');
    else params.set('tab', next);
    if (next !== 'assign') params.delete('workspace');
    setSearchParams(params, { replace: true });
  };
  const [assignForm, setAssignForm] = useState({ ...EMPTY_ASSIGN_FORM, workspaceId: linkedWorkspaceId });
  useEffect(() => {
    if (linkedWorkspaceId) setAssignForm((f) => ({ ...f, workspaceId: linkedWorkspaceId }));
  }, [linkedWorkspaceId]);
  // The linked workspace may be outside the first page of workspaces: its name comes from its billing account.
  const linkedListed = !linkedWorkspaceId || (workspaces || []).some((w) => w.id === linkedWorkspaceId);
  const { data: linkedAccount } = useAdminAccount(linkedListed ? null : linkedWorkspaceId);
  const linkedWorkspace = (workspaces || []).find((w) => w.id === linkedWorkspaceId) ?? linkedAccount?.workspace;
  const openBillingSettings = () => {
    setEditPlan(null);
    setShowCreate(false);
    setTab('billing-settings');
  };

  // Derived per-card view, registry-aware
  const limitDefs = useMemo(() => caps.filter((c) => c.type === 'limit' && !c.deprecated), [caps]);
  const aiCardCurrencies = aiAllowanceCurrencies(edition.edition, undefined);
  const capByKey = useMemo(() => new Map(caps.map((c) => [c.key, c])), [caps]);

  // Subscriptions: per plan, the figures above the tabs, and the list's search.
  const planList = useMemo(() => (plans || []) as AdminPlan[], [plans]);
  const subList = useMemo(() => (subscriptions || []) as AdminSubscription[], [subscriptions]);
  const planById = useMemo(() => new Map(planList.map((p) => [p.id, p])), [planList]);
  const listedWorkspaces = useMemo(() => new Map((workspaces || []).map((w) => [w.id, w])), [workspaces]);
  const subsByPlan = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sub of subList) if (sub.plan_id) counts.set(sub.plan_id, (counts.get(sub.plan_id) ?? 0) + 1);
    return counts;
  }, [subList]);
  const subWorkspace = (sub: AdminSubscription) => {
    const listed = listedWorkspaces.get(sub.workspace_id);
    return {
      name: sub.workspace?.name || listed?.name || null,
      slug: sub.workspace?.slug || listed?.slug || null,
      logoUrl: sub.workspace?.logo_url ?? null,
    };
  };
  const subPlanName = (sub: AdminSubscription) => {
    const plan = sub.plan_id ? planById.get(sub.plan_id) : undefined;
    return plan ? planName(plan, locale) : sub.billing_plans?.name || (sub.plan_id ? `${sub.plan_id.slice(0, 8)}…` : '—');
  };
  const subStatuses = useMemo(() => {
    const statuses = new Set(subList.map((s) => s.status || 'none'));
    // The chosen status stays offered, and shown, after its last subscription leaves the list.
    if (subStatus !== 'all') statuses.add(subStatus);
    return [...statuses];
  }, [subList, subStatus]);
  const shownSubs = useMemo(() => {
    const q = subQuery.trim().toLowerCase();
    return subList.filter((sub) => {
      if (subStatus !== 'all' && (sub.status || 'none') !== subStatus) return false;
      if (!q) return true;
      const ws = subWorkspace(sub);
      const plan = sub.plan_id ? planById.get(sub.plan_id) : undefined;
      return [ws.name, ws.slug, sub.workspace_id, plan ? planName(plan, locale) : null, plan?.name, plan?.slug, sub.billing_plans?.name]
        .some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
    });
    // subWorkspace reads listedWorkspaces, which is in the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subList, subQuery, subStatus, listedWorkspaces, planById, locale]);

  if (isLoading || catLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (catError) {
    return (
      <Card className="border-destructive/30 bg-destructive/5">
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" /> {t('admin.plans.registryLoadFailed')}: {catError}
        </CardContent>
      </Card>
    );
  }

  /** The card's star: the plan's «پیشنهادی» / Most popular badge, saved at once. */
  async function handleTogglePopular(plan: AdminPlan) {
    const next = plan.is_popular !== true;
    try {
      await updatePlan.mutateAsync({ planId: plan.id, is_popular: next });
      toast.success(t(next ? 'admin.plans.popular.marked' : 'admin.plans.popular.unmarked'));
    } catch (e) {
      toast.error(errorText(e) ?? t('admin.plans.messages.actionFailed'));
    }
  }

  async function handleDelete(planId: string) {
    try {
      await deletePlan.mutateAsync(planId);
      toast.success(t('admin.plans.messages.deactivated'));
    } catch (e) {
      toast.error(errorText(e) ?? t('admin.plans.messages.actionFailed'));
    }
  }

  // The assign form: the period it would replace, and the one it would open.
  const dateText = (d: Date) => d.toLocaleDateString(locale);
  const isOnFree = (sub: AdminSubscription | undefined) => Boolean(sub?.plan_id && planById.get(sub.plan_id)?.is_free);
  const subOf = (rows: AdminSubscription[] | undefined, workspaceId: string) => rows?.find((sub) => sub.workspace_id === workspaceId);
  /** What runs in a workspace, in the words the form and its question use. */
  const runningIn = (sub: AdminSubscription | undefined) => {
    const runningIsFree = isOnFree(sub);
    return { running: runningPeriod(sub, runningIsFree), runningIsFree, runningPlan: sub ? subPlanName(sub) : '' };
  };
  const shownRunning = runningIn(subOf(subList, assignForm.workspaceId));
  const runningText = runningPeriodText(t, locale, shownRunning.running, shownRunning.runningPlan);
  const chosenEnd = assignExpiresAt(assignForm.endsOn, null);
  const newEnd = chosenEnd ? new Date(chosenEnd) : adminAssignmentEnd(new Date(), assignForm.interval);
  const newEndPassed = !(newEnd.getTime() > Date.now());

  /** Asks first when the assignment would cut a running period, or replace one the customer paid for. */
  function handleAssign() {
    if (!assignForm.workspaceId || !assignForm.planId || newEndPassed) return;
    askAssign({
      workspaceId: assignForm.workspaceId,
      planId: assignForm.planId,
      interval: assignForm.interval,
      expiresAt: chosenEnd,
    }, subscriptions, false);
  }

  /** The assignment as judged against `rows` (undefined: they could not be read); `changed`: another plan runs than the one shown before. */
  function askAssign(asked: Assignment, rows: AdminSubscription[] | undefined, changed: boolean) {
    const sub = subOf(rows, asked.workspaceId);
    const assignment = { ...asked, seen: rows ? subscriptionMark(sub) : undefined };
    const ask = assignmentQuestion(t, locale, {
      known: rows !== undefined, changed, ...runningIn(sub),
      newPlan: planName(planById.get(assignment.planId), locale),
      newEnd: assignment.expiresAt ? new Date(assignment.expiresAt) : adminAssignmentEnd(new Date(), assignment.interval),
    });
    if (!ask) return void runAssign(assignment);
    setPending({ kind: 'assign', assignment, ...ask });
  }

  /** The list as it is now, or undefined when it cannot be read. */
  async function freshSubscriptions(): Promise<AdminSubscription[] | undefined> {
    const read = await readSubscriptions();
    return read.isSuccess ? read.data : undefined;
  }

  async function runAssign(assignment: Assignment) {
    try {
      await assignPlan.mutateAsync(assignment);
      toast.success(t('admin.plans.messages.assigned'));
      setAssignForm(EMPTY_ASSIGN_FORM);
      if (linkedWorkspaceId) {
        const params = new URLSearchParams(searchParams);
        params.delete('workspace');
        setSearchParams(params, { replace: true });
      }
    } catch (e) {
      if (isSubscriptionChanged(e)) return askAssign(assignment, await freshSubscriptions(), true);
      toast.error(errorText(e) ?? t('admin.plans.messages.actionFailed'));
    }
  }

  async function handleRevoke(sub: AdminSubscription) {
    try {
      await revokePlan.mutateAsync({ workspaceId: sub.workspace_id, seen: subscriptionMark(sub) });
      toast.success(t('admin.plans.messages.revoked'));
    } catch (e) {
      if (isSubscriptionChanged(e)) {
        const now = subOf(await freshSubscriptions(), sub.workspace_id);
        if (now) return setPending({ kind: 'revoke', sub: now, changed: true });
        toast.error(t('admin.plans.assign.changed'));
        return;
      }
      toast.error(errorText(e) ?? t('admin.plans.messages.actionFailed'));
    }
  }

  function confirmPending() {
    const action = pending;
    setPending(null);
    if (action?.kind === 'deactivate') void handleDelete(action.plan.id);
    if (action?.kind === 'revoke') void handleRevoke(action.sub);
    if (action?.kind === 'assign') void runAssign(action.assignment);
  }

  const confirmShown = pending ?? shownPending;
  const confirmTitles = {
    deactivate: t('admin.plans.confirmDeactivate'),
    revoke: t('admin.plans.confirmRevoke'),
    assign: t('admin.plans.assign.confirmTitle'),
  };
  const activePlans = planList.filter((p) => p.is_active).length;
  const hiddenPlans = planList.filter((p) => p.is_hidden).length;
  const paidPlans = planList.filter((p) => !p.is_free).length;
  const trialing = subList.filter((s) => s.status === 'trialing').length;
  const pastDue = subList.filter((s) => s.status === 'past_due').length;
  const top = [...subsByPlan].sort((a, b) => b[1] - a[1])[0];
  const topPlan = top ? planById.get(top[0]) : undefined;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Crown}
        title={t('admin.plans.title')}
        description={t('admin.plans.overview.subtitle')}
        actions={
          <Dialog open={showCreate} onOpenChange={setShowCreate}>
            <DialogTrigger asChild>
              <Button className="w-full sm:w-auto">
                <Plus className="w-4 h-4 me-2" /> {t('admin.plans.createPlan')}
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-5xl w-[95vw] p-0 gap-0 max-h-[90vh] flex flex-col overflow-hidden">
              <DialogHeader className="px-5 py-4 border-b border-border shrink-0">
                <DialogTitle>{t('admin.plans.createNewPlan')}</DialogTitle>
              </DialogHeader>
              <PlanFormDialog
                onClose={() => setShowCreate(false)}
                locales={locales}
                capabilities={caps}
                onOpenBillingSettings={openBillingSettings}
              />
            </DialogContent>
          </Dialog>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={Crown}
          tone="info"
          label={t('admin.plans.overview.plans')}
          value={plans ? planList.length.toLocaleString(locale) : '—'}
          hint={plans && t('admin.plans.overview.plansHint', { active: activePlans, hidden: hiddenPlans })}
        />
        <StatTile
          icon={Wallet}
          tone="success"
          label={t('admin.plans.overview.paid')}
          value={plans ? paidPlans.toLocaleString(locale) : '—'}
          hint={plans && t('admin.plans.overview.paidHint', { count: planList.length - paidPlans })}
        />
        <StatTile
          icon={Users}
          tone="violet"
          label={t('admin.plans.overview.subscriptions')}
          value={subscriptions ? subList.length.toLocaleString(locale) : '—'}
          hint={subscriptions && t('admin.plans.overview.subscriptionsHint', { trialing, pastDue })}
        />
        <StatTile
          icon={TrendingUp}
          tone="sky"
          label={t('admin.plans.overview.top')}
          value={topPlan ? planName(topPlan, locale) : '—'}
          hint={top ? t('admin.plans.overview.topHint', { count: top[1] }) : undefined}
        />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="plans">
            <CreditCard className="h-4 w-4" aria-hidden />
            {t('admin.plans.tabs.plans', { count: plans ? planList.length : '—' })}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="subscriptions">
            <Users className="h-4 w-4" aria-hidden />
            {t('admin.plans.tabs.subscriptions', { count: subscriptions ? subList.length : '—' })}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="assign">
            <Shield className="h-4 w-4" aria-hidden />
            {t('admin.plans.tabs.assign')}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="effective">
            <Activity className="h-4 w-4" aria-hidden />
            {t('admin.plans.tabs.console')}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="diagnostics">
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            {t('admin.plans.tabs.diagnostics')}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="billing-settings">
            <Settings2 className="h-4 w-4" aria-hidden />
            {t('admin.simpleBilling.tab')}
          </AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="billing-settings" className="space-y-4">
          <BillingSettingsPanel />
          <AiPacksPanel />
        </TabsContent>

        {/* ─── Plans Tab (registry-aware cards) ─── */}
        <TabsContent value="plans" className="space-y-4">
          {plansFailed && !plans ? <LoadFailed onRetry={() => void readPlans()} /> : planList.length === 0 ? (
            <Card className="border-dashed shadow-none">
              <CardContent className="py-16 text-center text-muted-foreground">
                <CreditCard className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <p className="text-lg font-medium">{t('admin.plans.empty')}</p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid items-start gap-4 xl:grid-cols-2">
              {planList.map((plan) => (
                <PlanCard
                  key={plan.id}
                  plan={plan}
                  caps={caps}
                  capByKey={capByKey}
                  limitDefs={limitDefs}
                  shownCurrencies={shownCurrencies}
                  aiCardCurrencies={aiCardCurrencies}
                  subscriptions={subsByPlan.get(plan.id) ?? 0}
                  onTogglePopular={() => void handleTogglePopular(plan)}
                  popularBusy={updatePlan.isPending}
                  onDeactivate={() => setPending({ kind: 'deactivate', plan })}
                  deactivateBusy={deletePlan.isPending}
                  editDialog={
                    <Dialog open={editPlan?.id === plan.id} onOpenChange={(v) => !v && setEditPlan(null)}>
                      <DialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-foreground"
                          aria-label={`${t('admin.plans.editPlan')}: ${planName(plan, locale)}`}
                          onClick={() => setEditPlan(plan)}
                        >
                          <Edit2 className="h-4 w-4" aria-hidden />
                        </Button>
                      </DialogTrigger>
                      <DialogContent className="max-w-5xl w-[95vw] p-0 gap-0 max-h-[90vh] flex flex-col overflow-hidden">
                        <DialogHeader className="px-5 py-4 border-b border-border shrink-0">
                          <DialogTitle>
                            {t('admin.plans.editPlan')}: {planName(plan, locale)}
                          </DialogTitle>
                        </DialogHeader>
                        <PlanFormDialog
                          plan={plan}
                          onClose={() => setEditPlan(null)}
                          locales={locales}
                          capabilities={caps}
                          onOpenBillingSettings={openBillingSettings}
                        />
                      </DialogContent>
                    </Dialog>
                  }
                />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="subscriptions">
          <AdminPanel
            icon={Users}
            tone="violet"
            title={t('admin.plans.overview.subscriptions')}
            description={t('admin.plans.overview.count', { count: subscriptions ? shownSubs.length : '—' })}
            flush
          >
            <div className="flex flex-col gap-2 border-b bg-muted/20 p-3 sm:flex-row sm:items-center sm:p-4">
              <ToolbarSearch
                icon={Search}
                value={subQuery}
                onChange={(e) => setSubQuery(e.target.value)}
                placeholder={t('admin.plans.overview.search')}
                aria-label={t('admin.plans.overview.search')}
              />
              <Select value={subStatus} onValueChange={setSubStatus}>
                <SelectTrigger className="w-full sm:w-48" aria-label={t('admin.plans.status')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('admin.plans.overview.allStatuses')}</SelectItem>
                  {subStatuses.map((status) => (
                    <SelectItem key={status} value={status}>
                      {statusLabel(t, status === 'none' ? null : status)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {!subscriptions ? (
              subscriptionsFailed
                ? <div className="p-4"><LoadFailed onRetry={() => void readSubscriptions()} /></div>
                : <Loader2 className="mx-auto my-14 h-6 w-6 animate-spin text-muted-foreground" />
            ) : shownSubs.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-14 text-center text-sm text-muted-foreground">
                <Users className="h-8 w-8 opacity-30" aria-hidden />
                {subList.length === 0 ? t('admin.plans.noSubscriptions') : t('admin.plans.overview.noMatch')}
              </div>
            ) : (
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead>{t('admin.plans.workspace')}</TableHead>
                    <TableHead>{t('admin.plans.plan')}</TableHead>
                    <TableHead>{t('admin.plans.status')}</TableHead>
                    <TableHead>{t('admin.plans.provider')}</TableHead>
                    <TableHead>{t('admin.plans.periodEnd')}</TableHead>
                    <TableHead className="text-end">{t('admin.plans.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shownSubs.map((sub) => {
                    const ws = subWorkspace(sub);
                    return (
                      <TableRow key={sub.id}>
                        <TableCell data-primary="">
                          <div className="flex min-w-0 items-center gap-3">
                            <WorkspaceMark
                              logoUrl={ws.logoUrl}
                              className="h-9 w-9 shrink-0 rounded-xl bg-primary/10 text-primary"
                              imageClassName="h-full w-full rounded-xl object-cover"
                              glyphClassName="h-4 w-4"
                            />
                            <div className="min-w-0">
                              <Link
                                to={`/admin/workspaces?id=${encodeURIComponent(sub.workspace_id)}`}
                                className="block truncate font-medium text-foreground hover:underline"
                              >
                                {ws.name || `${sub.workspace_id.slice(0, 8)}…`}
                              </Link>
                              {ws.slug && (
                                <div className="truncate text-xs text-muted-foreground" dir="ltr" data-latin-digits="">
                                  {ws.slug}
                                </div>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell data-label={t('admin.plans.plan')} className="font-medium">
                          {subPlanName(sub)}
                        </TableCell>
                        <TableCell data-label={t('admin.plans.status')}>
                          <StatusPill tone={subscriptionTone(sub.status)}>{statusLabel(t, sub.status)}</StatusPill>
                        </TableCell>
                        <TableCell data-label={t('admin.plans.provider')} className="text-muted-foreground">
                          {sub.provider_name ? (
                            <span className="font-mono text-xs" dir="ltr">
                              {sub.provider_name}
                            </span>
                          ) : (
                            '—'
                          )}
                        </TableCell>
                        <TableCell data-label={t('admin.plans.periodEnd')} className="text-sm text-muted-foreground">
                          {sub.current_period_end ? new Date(sub.current_period_end).toLocaleDateString(locale) : '—'}
                        </TableCell>
                        <TableCell className="text-end">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setPending({ kind: 'revoke', sub })}
                            disabled={revokePlan.isPending}
                            className="text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            {t('admin.plans.revoke')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </AdminPanel>
        </TabsContent>

        <TabsContent value="assign">
          <AdminPanel icon={Shield} title={t('admin.plans.assign.title')} description={t('admin.plans.assign.description')}>
            <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
              <div className="min-w-0 space-y-1.5">
                <WorkspacePicker
                  value={assignForm.workspaceId}
                  onChange={(v) => setAssignForm((f) => ({ ...f, workspaceId: v }))}
                  fallbackLabel={linkedWorkspaceId === assignForm.workspaceId && linkedWorkspace ? `${linkedWorkspace.name} (${linkedWorkspace.slug})` : undefined}
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label>{t('admin.plans.plan')}</Label>
                <Select value={assignForm.planId} onValueChange={(v) => setAssignForm((f) => ({ ...f, planId: v }))}>
                  <SelectTrigger>
                    <SelectValue placeholder={t('admin.plans.selectPlan')} />
                  </SelectTrigger>
                  <SelectContent>
                    {planList
                      .filter((p) => p.is_active)
                      .map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {planName(p, locale)}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="assign-interval">{t('admin.plans.assign.interval')}</Label>
                <Select
                  value={assignForm.interval}
                  onValueChange={(v) => setAssignForm((f) => ({ ...f, interval: v as AssignmentInterval }))}
                >
                  <SelectTrigger id="assign-interval">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="monthly">{t('admin.plans.monthly')}</SelectItem>
                    <SelectItem value="yearly">{t('admin.plans.yearly')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="assign-ends-on">{t('admin.plans.assign.endsOn')}</Label>
                <Input
                  id="assign-ends-on"
                  type="date"
                  dir="ltr"
                  value={assignForm.endsOn}
                  onChange={(e) => setAssignForm((f) => ({ ...f, endsOn: e.target.value }))}
                />
              </div>
              <div className="min-w-0 space-y-1 text-xs text-muted-foreground">
                {assignForm.workspaceId && (subscriptions
                  ? <p>{runningText}</p>
                  : subscriptionsFailed && <p className="text-destructive">{t('admin.plans.assign.unknown')}</p>)}
                {newEndPassed
                  ? <p className="text-destructive">{t('admin.plans.assign.endPassed')}</p>
                  : <p>{t('admin.plans.assign.newEnd', { end: dateText(newEnd) })}</p>}
              </div>
              <Button
                className="w-full sm:w-auto sm:justify-self-end"
                onClick={handleAssign}
                disabled={!assignForm.workspaceId || !assignForm.planId || newEndPassed || assignPlan.isPending}
              >
                {assignPlan.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin me-2" />
                ) : (
                  <Users className="w-4 h-4 me-2" />
                )}
                {t('admin.plans.assign.button')}
              </Button>
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="effective">
          <WorkspaceConsole capabilities={caps} />
        </TabsContent>

        <TabsContent value="diagnostics">
          <DiagnosticsPanel />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(v) => !v && setPending(null)}
        title={confirmTitles[confirmShown?.kind ?? 'deactivate']}
        description={
          confirmShown?.kind === 'revoke'
            ? `${subWorkspace(confirmShown.sub).name || confirmShown.sub.workspace_id} · ${subPlanName(confirmShown.sub)}`
            : confirmShown?.kind === 'deactivate'
              ? planName(confirmShown.plan, locale)
              : confirmShown?.kind === 'assign'
                ? confirmShown.question
                : ''
        }
        warnings={
          confirmShown?.kind === 'assign'
            ? confirmShown.warnings
            : confirmShown?.kind === 'revoke'
              ? [
                ...(confirmShown.changed ? [t('admin.plans.assign.changed')] : []),
                ...paidPeriodWarnings(t, runningPeriod(confirmShown.sub, isOnFree(confirmShown.sub))),
              ]
              : []
        }
        destructive
        onConfirm={confirmPending}
      />
    </div>
  );
}
