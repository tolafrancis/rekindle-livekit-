import { supabase } from '@rekindle/supabase';

// Phase 6 (6b) — MINISTRY (tenant) billing, now the "Ministry Partner" regional
// subscription flow. Distinct from the individual-user subscriptions the existing
// stripe-subscription/paystack functions handle: this subscribes a whole ministry
// to a plan, writing ministry_subscriptions (which the entitlements resolver
// reads). Provider-agnostic — the ministry-checkout edge function creates a
// Stripe Checkout Session, a Paystack subscription transaction, or returns a
// hosted PayPal billing link; the webhook upserts ministry_subscriptions on
// Stripe/Paystack payment success (PayPal is manually confirmed for now — see
// ministry-checkout's PayPal branch).
//
// Pricing/plan IDs are admin-configurable in the `ministry_partner_plans` table
// (Settings -> Payment Configuration -> Ministry Partner Plans) rather than
// hardcoded here, so changing a price or payment link needs no deploy.

export type BillingProvider = 'stripe' | 'paystack' | 'paypal';
export type BillingCycle = 'monthly' | 'annual';

export interface MinistryPartnerPlan {
  id: string;
  slug: string;
  name: string;
  minMembers: number;
  maxMembers: number | null; // null = unbounded (e.g. "500+")
  ngnPriceMonthly: number;
  ngnPriceAnnual: number;
  usdPriceMonthly: number;
  usdPriceAnnual: number;
  paystackPlanCode: string | null;
  stripePriceIdMonthly: string | null;
  stripePriceIdAnnual: string | null;
  paypalBillingLinkMonthly: string | null;
  paypalBillingLinkAnnual: string | null;
  storageGb: number;
  meetingHoursIncluded: number | null; // null = unlimited
  broadcastHoursIncluded: number | null; // null = unlimited
  memberOverageBlockSize: number | null;
  memberOveragePriceUsd: number | null;
  giftAidAddonPriceUsd: number | null;
  /** Billing-page participant cap (100/150/300/500 etc.) — a marketing
   *  number covering BOTH Meetings and Webinars, not the technical
   *  enforcement cap (that's the flat MEETING_PARTICIPANT_CAP in
   *  livekit-token/index.ts, same for every tier). Repurposes the
   *  webinar_audience_cap column (2026-09-21). null = not shown. */
  participantCap: number | null;
  /** Webinar attendees who watch live over WebRTC (the rest of
   *  participantCap get the stream). ministry_partner_plans.webinar_live_seats
   *  (0440). null = not set. */
  liveSeats: number | null;
  /** Meeting participant cap for this plan (meeting_participant_cap, the
   *  number livekit-token enforces). 2026-12-16: Starter 150, Growth+ 300. */
  meetingCap: number | null;
  /** Launch offer (0417) intro monthly price; null = no intro price. */
  introUsdPriceMonthly: number | null;
  introNgnPriceMonthly: number | null;
  /** The intro price is only charged once its provider object exists. */
  hasStripeIntro: boolean;
  hasPaystackIntro: boolean;
  features: string[];
  isActive: boolean;
  displayOrder: number;
  /** 'meetings' = a ReKindle Meetings plan (0450), sold only to meetings-only
   *  workspaces; 'ministry' = the full ministry plans. */
  planFamily: PlanFamily;
}

export type PlanFamily = 'ministry' | 'meetings';

function mapPlanRow(row: Record<string, unknown>): MinistryPartnerPlan {
  return {
    id: row.id as string,
    slug: row.slug as string,
    name: row.name as string,
    minMembers: row.min_members as number,
    maxMembers: (row.max_members as number | null) ?? null,
    ngnPriceMonthly: Number(row.ngn_price_monthly),
    ngnPriceAnnual: Number(row.ngn_price_annual),
    usdPriceMonthly: Number(row.usd_price_monthly),
    usdPriceAnnual: Number(row.usd_price_annual),
    paystackPlanCode: (row.paystack_plan_code as string | null) ?? null,
    stripePriceIdMonthly: (row.stripe_price_id_monthly as string | null) ?? null,
    stripePriceIdAnnual: (row.stripe_price_id_annual as string | null) ?? null,
    paypalBillingLinkMonthly: (row.paypal_billing_link_monthly as string | null) ?? null,
    paypalBillingLinkAnnual: (row.paypal_billing_link_annual as string | null) ?? null,
    storageGb: Number(row.storage_gb ?? 0),
    meetingHoursIncluded: (row.meeting_hours_included as number | null) ?? null,
    broadcastHoursIncluded: (row.broadcast_hours_included as number | null) ?? null,
    memberOverageBlockSize: (row.member_overage_block_size as number | null) ?? null,
    memberOveragePriceUsd: row.member_overage_price_usd != null ? Number(row.member_overage_price_usd) : null,
    giftAidAddonPriceUsd: row.gift_aid_addon_price_usd != null ? Number(row.gift_aid_addon_price_usd) : null,
    participantCap: row.webinar_audience_cap != null ? Number(row.webinar_audience_cap) : null,
    liveSeats: row.webinar_live_seats != null ? Number(row.webinar_live_seats) : null,
    meetingCap: row.meeting_participant_cap != null ? Number(row.meeting_participant_cap) : null,
    introUsdPriceMonthly: row.intro_usd_price_monthly != null ? Number(row.intro_usd_price_monthly) : null,
    introNgnPriceMonthly: row.intro_ngn_price_monthly != null ? Number(row.intro_ngn_price_monthly) : null,
    hasStripeIntro: !!row.stripe_intro_coupon_id,
    hasPaystackIntro: !!row.paystack_intro_plan_code,
    features: Array.isArray(row.features) ? (row.features as string[]) : [],
    isActive: Boolean(row.is_active),
    displayOrder: Number(row.display_order ?? 0),
    planFamily: row.plan_family === 'meetings' ? 'meetings' : 'ministry',
  };
}

/** Active plans of one family (default: the ministry plans), in display
 *  order. Public read (no auth required). */
export async function fetchMinistryPartnerPlans(
  family: PlanFamily = 'ministry',
): Promise<{ plans: MinistryPartnerPlan[]; error?: string }> {
  const { data, error } = await supabase
    .from('ministry_partner_plans')
    .select('*')
    .eq('is_active', true)
    .order('display_order', { ascending: true });
  if (error) return { plans: [], error: error.message };
  // Filtered here rather than in the query so this keeps working before
  // 0450 adds plan_family (a missing column reads as 'ministry').
  return { plans: (data ?? []).map(mapPlanRow).filter((p) => p.planFamily === family) };
}

/** Resolve the display/charge amount + currency for a plan given a country + cycle. */
export function resolvePlanPricing(plan: MinistryPartnerPlan, countryCode: string, cycle: BillingCycle) {
  const isNigeria = countryCode === 'NG';
  const currency = isNigeria ? 'NGN' : 'USD';
  const amount = isNigeria
    ? (cycle === 'annual' ? plan.ngnPriceAnnual : plan.ngnPriceMonthly)
    : (cycle === 'annual' ? plan.usdPriceAnnual : plan.usdPriceMonthly);
  const suggestedProvider: BillingProvider = isNigeria ? 'paystack' : 'stripe';
  return { currency, amount, suggestedProvider };
}

// ── Launch offer (0417) ────────────────────────────────────────────────

export interface LaunchOfferStatus {
  isOpen: boolean;
  placesLeft: number;
  introMonths: number;
  endsAt: string | null;
}

/** Whether the launch offer is open and how many places are left. Public read. */
export async function fetchLaunchOfferStatus(): Promise<LaunchOfferStatus | null> {
  const { data, error } = await supabase.rpc('get_launch_offer_status');
  const row = (Array.isArray(data) ? data[0] : data) as
    | { is_open: boolean; places_left: number; intro_months: number; ends_at: string | null }
    | undefined;
  if (error || !row) return null;
  return { isOpen: !!row.is_open, placesLeft: row.places_left, introMonths: row.intro_months, endsAt: row.ends_at };
}

/** The intro price for a plan in the given country, or null when the plan
 *  has none or its provider (Stripe coupon / Paystack intro plan) isn't set up. */
export function resolveIntroPrice(plan: MinistryPartnerPlan, countryCode: string): number | null {
  if (countryCode === 'NG') return plan.hasPaystackIntro ? plan.introNgnPriceMonthly : null;
  return plan.hasStripeIntro ? plan.introUsdPriceMonthly : null;
}

export interface MinistryIntroState {
  introOfferApplied: boolean;
  introEndsAt: string | null;
  priceLockedUntil: string | null;
  billingCycle: string | null;
  paymentProvider: string | null;
}

/** The ministry's current subscription as far as the launch offer goes. */
export async function fetchMinistryIntroState(ministryId: string): Promise<MinistryIntroState | null> {
  const { data } = await supabase
    .from('ministry_subscriptions')
    .select('intro_offer_applied, intro_ends_at, price_locked_until, billing_cycle, payment_provider')
    .eq('ministry_id', ministryId).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const r = data as Record<string, unknown>;
  return {
    introOfferApplied: Boolean(r.intro_offer_applied),
    introEndsAt: (r.intro_ends_at as string | null) ?? null,
    priceLockedUntil: (r.price_locked_until as string | null) ?? null,
    billingCycle: (r.billing_cycle as string | null) ?? null,
    paymentProvider: (r.payment_provider as string | null) ?? null,
  };
}

/** Move a monthly card (Stripe) subscription onto annual billing in place.
 *  During the launch offer's intro period this also locks the price for 12 months. */
export async function switchToAnnual(ministryId: string): Promise<{ success?: boolean; priceLockedUntil?: string | null; error?: string }> {
  const { data, error } = await supabase.functions.invoke('ministry-checkout', {
    body: { action: 'switch-annual', ministryId },
  });
  if (error) return { error: error.message };
  const d = data as { success?: boolean; priceLockedUntil?: string | null; error?: string };
  return d;
}

/**
 * Start checkout for a Ministry Partner plan. Returns a redirect URL to the
 * provider's hosted checkout (Stripe Checkout / Paystack subscription / PayPal
 * billing link). The caller must be a ministry admin (enforced server-side).
 * On success the webhook activates ministry_subscriptions (Stripe/Paystack);
 * PayPal inserts a pending row for manual admin confirmation.
 */
export async function startMinistryCheckout(opts: {
  ministryId: string;
  plan: string;
  provider: BillingProvider;
  cycle?: BillingCycle;
  country: string;
}): Promise<{ url?: string; error?: string }> {
  const { data, error } = await supabase.functions.invoke('ministry-checkout', {
    body: {
      action: 'checkout',
      ministryId: opts.ministryId,
      plan: opts.plan,
      provider: opts.provider,
      cycle: opts.cycle ?? 'monthly',
      country: opts.country,
      returnUrl: typeof window !== 'undefined' ? window.location.origin + '/settings/billing' : undefined,
    },
  });
  if (error) return { error: error.message };
  return { url: (data as { url?: string })?.url };
}

/** Open the provider billing portal (manage/cancel) for the ministry's subscription. */
export async function openMinistryBillingPortal(ministryId: string): Promise<{ url?: string; error?: string }> {
  const { data, error } = await supabase.functions.invoke('ministry-checkout', {
    body: {
      action: 'portal',
      ministryId,
      returnUrl: typeof window !== 'undefined' ? window.location.origin + '/settings/billing' : undefined,
    },
  });
  if (error) return { error: error.message };
  return { url: (data as { url?: string })?.url };
}

// ── Add-ons (storage packs / member blocks / Gift Aid) ─────────────────────
// Purchasable on top of any base plan — see ministry_addon_catalog (0259) /
// ministry_addons (purchased instances) and the purchase-addon action on
// ministry-checkout.

export interface MinistryAddonCatalogItem {
  id: string;
  addonType: 'storage_pack' | 'member_block' | 'gift_aid' | 'live_translation' | 'participant_block' | 'large_audience' | 'large_meetings';
  label: string;
  unitGb: number | null;
  unitMembers: number | null;
  unitHours: number | null;
  /** Extra participants this add-on grants, stacked on top of the plan's
   *  own participantCap (billing-page cap, not the technical one). */
  unitParticipants: number | null;
  priceUsd: number;
  /** Nigeria (Paystack) price — null on older rows that predate this
   *  (2026-09-21); callers should fall back to a USD display in that case. */
  priceNgn: number | null;
}

export interface MinistryAddon {
  id: string;
  addonType: 'storage_pack' | 'member_block' | 'gift_aid' | 'live_translation' | 'participant_block' | 'large_audience' | 'large_meetings';
  quantity: number;
  unitGb: number | null;
  unitMembers: number | null;
  unitHours: number | null;
  unitParticipants: number | null;
  priceUsd: number;
  priceNgn: number | null;
  status: 'active' | 'cancelled';
  purchasedAt: string;
}

function mapCatalogRow(row: Record<string, unknown>): MinistryAddonCatalogItem {
  return {
    id: row.id as string,
    addonType: row.addon_type as MinistryAddonCatalogItem['addonType'],
    label: row.label as string,
    unitGb: (row.unit_gb as number | null) ?? null,
    unitMembers: (row.unit_members as number | null) ?? null,
    unitHours: (row.unit_hours as number | null) ?? null,
    unitParticipants: (row.unit_participants as number | null) ?? null,
    priceUsd: Number(row.price_usd),
    priceNgn: row.price_ngn != null ? Number(row.price_ngn) : null,
  };
}

function mapAddonRow(row: Record<string, unknown>): MinistryAddon {
  return {
    id: row.id as string,
    addonType: row.addon_type as MinistryAddon['addonType'],
    quantity: Number(row.quantity ?? 1),
    unitGb: (row.unit_gb as number | null) ?? null,
    unitMembers: (row.unit_members as number | null) ?? null,
    unitHours: (row.unit_hours as number | null) ?? null,
    unitParticipants: (row.unit_participants as number | null) ?? null,
    priceUsd: Number(row.price_usd),
    priceNgn: row.price_ngn != null ? Number(row.price_ngn) : null,
    status: row.status as MinistryAddon['status'],
    purchasedAt: row.purchased_at as string,
  };
}

/** Sum of active live_translation add-on hours this ministry has bought
 *  this billing cycle (quantity * unitHours across all active rows). Used
 *  for the usage display in MinistryTranslationServiceManager.tsx —
 *  actual enforcement is server-side (ministry_has_active_translation_plan,
 *  migration 0345), this is purely for showing "X of Y hours" to the admin. */
export function totalTranslationHoursPurchased(addons: MinistryAddon[]): number {
  return addons
    .filter((a) => a.addonType === 'live_translation')
    .reduce((sum, a) => sum + a.quantity * (a.unitHours ?? 0), 0);
}

/** Large Audience add-on (0440, 2026-12-11) — same numbers livekit-token
 *  enforces: meetings up to 300, webinars 300 live / 500 total. */
export const LARGE_AUDIENCE_LIMITS = { meetingCap: 300, liveSeats: 100, audienceCap: 500 } as const;
/** Meeting cap on every plan without the add-on (livekit-token default). */
export const BASE_MEETING_CAP = 150;

/** Large Webinars add-on (addon_type 'large_audience', $14). */
export function hasLargeAudience(addons: MinistryAddon[]): boolean {
  return addons.some((a) => a.addonType === 'large_audience');
}

/** Webinar audience from the ministry's Large Webinars add-ons: the row's
 *  unit_participants (500, or 1,000 for the 1,000-attendee add-on, 0445).
 *  0 when it has none. Same rule as livekit-token. */
export function largeAudienceCap(addons: MinistryAddon[]): number {
  return addons
    .filter((a) => a.addonType === 'large_audience')
    .reduce((max, a) => Math.max(max, a.unitParticipants ?? LARGE_AUDIENCE_LIMITS.audienceCap), 0);
}

/** A ministry's meeting cap: its plan's meeting_participant_cap (Starter 150,
 *  Growth+ 300), raised to 300 by Large Meetings / Large Webinars. Same rule
 *  as livekit-token's audienceLimitsFor. */
export async function fetchMinistryMeetingCap(ministryId: string): Promise<number> {
  const [{ data: sub }, { addons }] = await Promise.all([
    supabase.from('ministry_subscriptions').select('plan_type')
      .eq('ministry_id', ministryId).eq('status', 'active')
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    fetchMinistryAddons(ministryId),
  ]);
  let cap = BASE_MEETING_CAP;
  const slug = (sub as { plan_type?: string } | null)?.plan_type;
  if (slug) {
    const { data: plan } = await supabase.from('ministry_partner_plans')
      .select('meeting_participant_cap').eq('slug', slug).maybeSingle();
    const planCap = (plan as { meeting_participant_cap?: number | null } | null)?.meeting_participant_cap;
    if (planCap) cap = planCap;
  }
  return hasLargeMeetings(addons) ? Math.max(cap, LARGE_AUDIENCE_LIMITS.meetingCap) : cap;
}

/** Meetings up to 300: Large Meetings ($7) or Large Webinars ($14). */
export function hasLargeMeetings(addons: MinistryAddon[]): boolean {
  return addons.some((a) => a.addonType === 'large_meetings' || a.addonType === 'large_audience');
}

/** A ministry's effective webinar audience (plan + Large Audience add-on),
 *  for the "Your plan: X live / Y total" line in the webinar wizard. Same
 *  rules as livekit-token's audienceLimitsFor. */
export async function fetchMinistryAudience(
  ministryId: string,
  planSlug: string,
): Promise<{ liveSeats: number | null; audienceCap: number | null; largeAudience: boolean }> {
  const [{ plans }, { addons }] = await Promise.all([fetchMinistryPartnerPlans(), fetchMinistryAddons(ministryId)]);
  const plan = plans.find((p) => p.slug === planSlug);
  const large = hasLargeAudience(addons);
  let liveSeats = plan?.liveSeats ?? null;
  let audienceCap = plan?.participantCap ?? null;
  if (large) {
    liveSeats = Math.max(LARGE_AUDIENCE_LIMITS.liveSeats, liveSeats ?? 0);
    audienceCap = Math.max(largeAudienceCap(addons), audienceCap ?? 0);
  }
  return { liveSeats, audienceCap, largeAudience: large };
}

/** Sum of active participant_block add-on participants this ministry has
 *  bought (quantity * unitParticipants across all active rows) — add to a
 *  plan's own participantCap for the ministry's effective billing-page cap. */
export function totalParticipantsPurchased(addons: MinistryAddon[]): number {
  return addons
    .filter((a) => a.addonType === 'participant_block')
    .reduce((sum, a) => sum + a.quantity * (a.unitParticipants ?? 0), 0);
}

/** Active, purchasable add-on catalog. Public read (no auth required). */
export async function fetchAddonCatalog(): Promise<{ items: MinistryAddonCatalogItem[]; error?: string }> {
  const { data, error } = await supabase
    .from('ministry_addon_catalog').select('*').eq('is_active', true).order('display_order', { ascending: true });
  if (error) return { items: [], error: error.message };
  return { items: (data ?? []).map(mapCatalogRow) };
}

/** A ministry's currently active purchased add-ons. */
export async function fetchMinistryAddons(ministryId: string): Promise<{ addons: MinistryAddon[]; error?: string }> {
  const { data, error } = await supabase
    .from('ministry_addons').select('*')
    .eq('ministry_id', ministryId).eq('status', 'active').order('purchased_at', { ascending: false });
  if (error) return { addons: [], error: error.message };
  return { addons: (data ?? []).map(mapAddonRow) };
}

/**
 * A ministry's effective recording-retention override for RecordingRetentionBadge:
 *   - undefined: use the badge's fixed kind default (free tier, 7/30 days).
 *   - null:      kept until deleted (storage pack "Never delete", or Ministry Plus).
 *   - number:    a day count (storage pack setting, or the plan's own days, 0448).
 * Same rules as ministry-retention-sweep's recordingRetention. Broadcast
 * recordings never drop below their 30-day default.
 */
export async function getEffectiveRecordingRetentionDays(
  ministryId: string,
  kind: 'meeting' | 'broadcast' = 'meeting',
): Promise<number | null | undefined> {
  const { addons } = await fetchMinistryAddons(ministryId);
  if (addons.some((a) => a.addonType === 'storage_pack')) {
    const { data } = await supabase
      .from('ministry_groups')
      .select('recording_retention_days')
      .eq('id', ministryId)
      .maybeSingle();
    return (data as { recording_retention_days: number | null } | null)?.recording_retention_days ?? null;
  }
  const { data: sub } = await supabase.from('ministry_subscriptions').select('plan_type')
    .eq('ministry_id', ministryId).eq('status', 'active')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const slug = (sub as { plan_type?: string } | null)?.plan_type;
  if (!slug) return undefined;
  const { data: plan } = await supabase.from('ministry_partner_plans')
    .select('recording_retention_days').eq('slug', slug).maybeSingle();
  if (!plan) return undefined;
  const days = (plan as { recording_retention_days: number | null }).recording_retention_days;
  if (days == null) return null;
  return kind === 'broadcast' ? Math.max(days, 30) : days;
}

/** Meeting recording hours and AI notes for this month (0448). */
export interface MinistryRecordingStatus {
  onPaidPlan: boolean;
  hoursIncluded: number;
  hoursAddon: number;
  hoursUsed: number;
  hoursLeft: number;
  retentionDays: number | null;
  aiNotesUsed: number;
  /** null = unlimited (paid plans). */
  aiNotesLimit: number | null;
}

/** null when it can't be read (e.g. the caller isn't a ministry leader). */
export async function fetchMinistryRecordingStatus(ministryId: string): Promise<MinistryRecordingStatus | null> {
  const { data, error } = await supabase.rpc('get_ministry_recording_status', { p_ministry_id: ministryId });
  const r = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (error || !r) return null;
  return {
    onPaidPlan: !!r.on_paid_plan,
    hoursIncluded: Number(r.recording_hours_included ?? 0),
    hoursAddon: Number(r.recording_hours_addon ?? 0),
    hoursUsed: Number(r.recording_hours_used ?? 0),
    hoursLeft: Number(r.recording_hours_left ?? 0),
    retentionDays: r.recording_retention_days == null ? null : Number(r.recording_retention_days),
    aiNotesUsed: Number(r.ai_notes_used ?? 0),
    aiNotesLimit: r.ai_notes_limit == null ? null : Number(r.ai_notes_limit),
  };
}

/**
 * Buy an add-on. Stripe purchases complete immediately (no url returned —
 * it's added to the ministry's existing subscription synchronously);
 * Paystack returns a hosted authorization url to redirect to, same as the
 * base plan checkout.
 */
export async function purchaseAddon(opts: {
  ministryId: string;
  catalogId: string;
  provider: BillingProvider;
  country: string;
}): Promise<{ success?: boolean; url?: string; error?: string }> {
  const { data, error } = await supabase.functions.invoke('ministry-checkout', {
    body: {
      action: 'purchase-addon',
      ministryId: opts.ministryId,
      catalogId: opts.catalogId,
      provider: opts.provider,
      country: opts.country,
      returnUrl: typeof window !== 'undefined' ? window.location.origin + '/settings/billing' : undefined,
    },
  });
  if (error) return { error: error.message };
  return data as { success?: boolean; url?: string };
}
