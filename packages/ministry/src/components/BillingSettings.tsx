import { useEffect, useState, type ReactNode } from 'react';
import { supabase } from '@rekindle/supabase';
import { useCurrentMinistry } from '@rekindle/features/CurrentMinistryContext';
import { useMinistryBranding } from '@rekindle/features/ministryBranding';
import { useMinistryEntitlements } from '@rekindle/features/useMinistryEntitlements';
import { detectRegion, COUNTRY_OPTIONS } from '@rekindle/features/regionDetection';
import {
  fetchMinistryPartnerPlans,
  resolvePlanPricing,
  startMinistryCheckout,
  openMinistryBillingPortal,
  fetchAddonCatalog,
  fetchMinistryAddons,
  fetchMinistryRecordingStatus,
  purchaseAddon,
  hasLargeAudience,
  hasLargeMeetings,
  largeAudienceCap,
  LARGE_AUDIENCE_LIMITS,
  BASE_MEETING_CAP,
  fetchLaunchOfferStatus,
  resolveIntroPrice,
  fetchMinistryIntroState,
  switchToAnnual,
  type LaunchOfferStatus,
  type MinistryIntroState,
  type MinistryPartnerPlan,
  type MinistryAddonCatalogItem,
  type MinistryAddon,
  type MinistryRecordingStatus,
  type BillingProvider,
  type BillingCycle,
} from '@rekindle/features/ministryBilling';
import { Button } from '@rekindle/ui/button';
import { Badge } from '@rekindle/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@rekindle/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@rekindle/ui/select';
import { MemberLimitMeter } from './MemberLimitMeter';
import { toast } from '@rekindle/ui/use-toast';
import { SwitchToMeetingsOnlyCard } from './SwitchToMeetingsOnlyCard';
import { setWorkspaceType } from './meetingsWorkspace';

// Ministry Partner subscription flow. Region-routed: Nigeria pays via Paystack
// (NGN, real recurring subscription), everywhere else via Stripe (USD, real
// recurring subscription) or PayPal (hosted billing link — no live webhook yet,
// an admin confirms manually after checking PayPal). Pricing/plan IDs come
// entirely from ministry_partner_plans (admin-configurable, no code changes
// needed to adjust prices or payment links).

const money = (amount: number, currency: string) =>
  currency === 'NGN' ? `₦${amount.toLocaleString()}` : `$${amount.toLocaleString()}`;

// Billing-page participant cap display — "+" for the two upper tiers whose
// cap is meant to read as open-ended (Ministry Partner "300+", Ministry Plus
// "500+"), plain for the two lower ones (Starter "100", Growth "150"). A
// simple threshold rather than a per-slug list, so it stays correct if the
// underlying numbers move later without a code change.
const formatParticipantCap = (cap: number) => cap.toLocaleString();

const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

// Recording retention is a storage_pack perk — everyone else stays on the
// sweep's fixed 7/30-day defaults (see recordingRetention.ts). 'never' maps
// to a null recording_retention_days column, matching what a storage_pack
// ministry already got implicitly before this setting existed.
const RETENTION_OPTIONS: { value: string; label: string; days: number | null }[] = [
  { value: 'never', label: 'Never delete', days: null },
  { value: '30', label: '30 days', days: 30 },
  { value: '60', label: '60 days', days: 60 },
  { value: '90', label: '90 days', days: 90 },
  { value: '180', label: '180 days', days: 180 },
];

export default function BillingSettings({ ministryId }: { ministryId?: string } = {}) {
  const { currentMinistryId: ctxMinistryId, ministries, refresh: refreshMinistries } = useCurrentMinistry();
  const currentMinistryId = ministryId || ctxMinistryId;
  // ReKindle Meetings workspace (signed up at /meetings): sells only the
  // meetings plans (plan_family 'meetings', 0450) and hides webinar,
  // member and Large Meetings offers that don't apply to it.
  const isMeetingsWorkspace = ministries.find((m) => m.id === currentMinistryId)?.workspaceType === 'meetings';
  const { name: ministryName } = useMinistryBranding();
  const { entitlements, loading: entitlementsLoading } = useMinistryEntitlements();

  const [plans, setPlans] = useState<MinistryPartnerPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [country, setCountry] = useState('US');
  const [step, setStep] = useState<'select' | 'confirm'>('select');
  const [selectedPlan, setSelectedPlan] = useState<MinistryPartnerPlan | null>(null);
  const [provider, setProvider] = useState<BillingProvider>('stripe');
  const [busy, setBusy] = useState(false);

  const [addonCatalog, setAddonCatalog] = useState<MinistryAddonCatalogItem[]>([]);
  const [myAddons, setMyAddons] = useState<MinistryAddon[]>([]);
  const [recordingStatus, setRecordingStatus] = useState<MinistryRecordingStatus | null>(null);
  const [buyingAddonId, setBuyingAddonId] = useState<string | null>(null);

  const [launchOffer, setLaunchOffer] = useState<LaunchOfferStatus | null>(null);
  const [introState, setIntroState] = useState<MinistryIntroState | null>(null);

  // undefined = not loaded yet; null = "never delete"; number = custom days.
  const [retentionDays, setRetentionDays] = useState<number | null | undefined>(undefined);
  const [savingRetention, setSavingRetention] = useState(false);

  useEffect(() => {
    (async () => {
      const [{ plans: fetchedPlans }, region] = await Promise.all([
        fetchMinistryPartnerPlans(isMeetingsWorkspace ? 'meetings' : 'ministry'),
        detectRegion(),
      ]);
      setPlans(fetchedPlans);
      setCountry(region.countryCode);
      setPlansLoading(false);
    })();
  }, [isMeetingsWorkspace]);

  const [switchingApp, setSwitchingApp] = useState(false);
  const turnOnFullApp = async () => {
    if (!currentMinistryId) return;
    setSwitchingApp(true);
    const res = await setWorkspaceType(currentMinistryId, 'ministry');
    setSwitchingApp(false);
    if (res.error) return toast({ title: 'Could not turn on the full app', description: res.error, variant: 'destructive' });
    toast({ title: 'Full ministry app turned on', description: 'Your meetings and recordings are all still here.' });
    await refreshMinistries();
    // Reload so every screen (nav, settings, plans) picks up the full app.
    window.location.assign('/');
  };

  useEffect(() => {
    fetchLaunchOfferStatus().then(setLaunchOffer);
  }, []);

  useEffect(() => {
    if (!currentMinistryId) return;
    fetchMinistryIntroState(currentMinistryId).then(setIntroState);
  }, [currentMinistryId]);

  useEffect(() => {
    (async () => {
      const { items } = await fetchAddonCatalog();
      setAddonCatalog(items);
    })();
  }, []);

  useEffect(() => {
    if (!currentMinistryId) return;
    (async () => {
      const { addons } = await fetchMinistryAddons(currentMinistryId);
      setMyAddons(addons);
    })();
    fetchMinistryRecordingStatus(currentMinistryId).then(setRecordingStatus);
  }, [currentMinistryId]);

  useEffect(() => {
    if (!currentMinistryId) return;
    (async () => {
      const { data } = await supabase
        .from('ministry_groups')
        .select('recording_retention_days')
        .eq('id', currentMinistryId)
        .maybeSingle();
      setRetentionDays((data as { recording_retention_days: number | null } | null)?.recording_retention_days ?? null);
    })();
  }, [currentMinistryId]);

  const saveRetention = async (value: string) => {
    if (!currentMinistryId) return;
    const days = value === 'never' ? null : Number(value);
    setSavingRetention(true);
    const { error } = await supabase
      .from('ministry_groups')
      .update({ recording_retention_days: days, recording_retention_updated_at: new Date().toISOString() })
      .eq('id', currentMinistryId);
    setSavingRetention(false);
    if (error) {
      return toast({ title: 'Could not update retention setting', description: error.message, variant: 'destructive' });
    }
    setRetentionDays(days);
    toast({ title: 'Recording retention updated' });
  };

  const buyAddon = async (item: MinistryAddonCatalogItem) => {
    if (!currentMinistryId) return;
    setBuyingAddonId(item.id);
    const res = await purchaseAddon({
      ministryId: currentMinistryId,
      catalogId: item.id,
      // An add-on is billed by the provider the ministry's plan is on.
      provider: country === 'NG' && introState?.paymentProvider !== 'stripe' ? 'paystack' : 'stripe',
      country,
    });
    setBuyingAddonId(null);
    if (res.error) {
      return toast({ title: 'Could not purchase add-on', description: res.error, variant: 'destructive' });
    }
    if (res.url) {
      window.location.href = res.url;
      return;
    }
    toast({ title: 'Add-on purchased', description: item.label });
    const { addons } = await fetchMinistryAddons(currentMinistryId);
    setMyAddons(addons);
    fetchMinistryRecordingStatus(currentMinistryId).then(setRecordingStatus);
  };

  const currentSlug = entitlements.tierSlug;
  const isPaid = currentSlug !== 'free';
  const isNigeria = country === 'NG';
  // Plan cards show Naira for Nigeria only where the plan can be paid via
  // Paystack; otherwise the USD (Stripe) price.
  const cardCountry = (plan: MinistryPartnerPlan) => (isNigeria && !plan.paystackPlanCode ? 'US' : country);
  const hasStoragePack = myAddons.some((a) => a.addonType === 'storage_pack');
  const currentPlan = plans.find((p) => p.slug === currentSlug) ?? null;
  // Audience limits (0440, 0445): the same numbers livekit-token enforces.
  // Meetings: the plan's meeting_participant_cap (Starter 150, Growth+ 300),
  // raised to 300 by Large Meetings or a webinar add-on. Webinars: the plan's
  // audience, raised to the webinar add-on's size (500 or 1,000).
  const largeAudience = hasLargeAudience(myAddons);
  const planMeetingCap = (plan: MinistryPartnerPlan | null) => plan?.meetingCap ?? BASE_MEETING_CAP;
  const effectiveParticipantCap = largeAudience
    ? Math.max(largeAudienceCap(myAddons), currentPlan?.participantCap ?? 0)
    : currentPlan?.participantCap ?? null;
  const effectiveMeetingCap = hasLargeMeetings(myAddons)
    ? Math.max(LARGE_AUDIENCE_LIMITS.meetingCap, planMeetingCap(currentPlan))
    : planMeetingCap(currentPlan);

  // Large Meetings sits inside the plan cards that need it (Starter); the
  // webinar add-ons get their own card right under the plan grid. The
  // generic Add-ons card lists the rest.
  const isAudienceAddon = (t: string) => t === 'large_meetings' || t === 'large_audience';
  // Hide webinar add-ons no bigger than the current plan already includes.
  const webinarAddons = addonCatalog
    .filter((i) => i.addonType === 'large_audience')
    .filter((i) => !isPaid || (i.unitParticipants ?? 0) > (currentPlan?.participantCap ?? 0))
    .sort((a, b) => (a.unitParticipants ?? 0) - (b.unitParticipants ?? 0));
  const otherAddons = addonCatalog
    .filter((i) => !isAudienceAddon(i.addonType))
    .filter((i) => !isMeetingsWorkspace || i.addonType === 'recording_hours' || i.addonType === 'storage_pack');
  // Meetings plans already set their own meeting size (Meetings Pro is 300).
  const largeMeetingsItem = isMeetingsWorkspace ? null : addonCatalog.find((i) => i.addonType === 'large_meetings') ?? null;
  const webinarSize = (item: { unitParticipants: number | null }) => item.unitParticipants ?? LARGE_AUDIENCE_LIMITS.audienceCap;
  const ownsAddon = (item: MinistryAddonCatalogItem) => myAddons.some((a) =>
    a.addonType === item.addonType && (item.addonType !== 'large_audience' || webinarSize(a) === webinarSize(item)));
  const addonPrice = (item: MinistryAddonCatalogItem) =>
    money(isNigeria && item.priceNgn != null ? item.priceNgn : item.priceUsd, isNigeria && item.priceNgn != null ? 'NGN' : 'USD');
  // "Starter $12 + Large Meetings $7 = $19/mo". Always monthly, in the
  // plan's currency (Naira only when the plan and add-on both have it).
  const cheapestPlan = [...plans]
    .sort((a, b) => resolvePlanPricing(a, 'US', 'monthly').amount - resolvePlanPricing(b, 'US', 'monthly').amount)[0] ?? null;
  const bundleFor = (item: MinistryAddonCatalogItem, basePlan: MinistryPartnerPlan | null, name: string) => {
    if (!basePlan) return null;
    const base = resolvePlanPricing(basePlan, cardCountry(basePlan), 'monthly');
    const addon = base.currency === 'NGN' && item.priceNgn != null ? item.priceNgn : item.priceUsd;
    const currency = base.currency === 'NGN' && item.priceNgn == null ? 'USD' : base.currency;
    const planAmount = currency === base.currency ? base.amount : resolvePlanPricing(basePlan, 'US', 'monthly').amount;
    return `${basePlan.name} ${money(planAmount, currency)} + ${name} ${money(addon, currency)} = ${money(planAmount + addon, currency)}/mo`;
  };
  // Webinar bundles are priced against the ministry's current plan, or the
  // cheapest plan when it has none yet.
  const webinarBundleBase = (isPaid ? currentPlan : null) ?? cheapestPlan;

  // Launch offer: shown to ministries without a paid plan on monthly
  // billing. ministry-checkout makes the final eligibility check.
  const introFor = (plan: MinistryPartnerPlan, priceCountry: string = cardCountry(plan)) =>
    launchOffer?.isOpen && !isPaid && cycle === 'monthly' ? resolveIntroPrice(plan, priceCountry) : null;
  const introMonths = launchOffer?.introMonths ?? 3;
  const inIntro = !!introState?.introOfferApplied && !!introState.introEndsAt && new Date(introState.introEndsAt) > new Date();
  const canSwitchAnnual = isPaid && introState?.paymentProvider === 'stripe'
    && introState.billingCycle !== 'annual' && introState.billingCycle !== 'yearly';

  const onSwitchAnnual = async () => {
    if (!currentMinistryId) return;
    setBusy(true);
    const res = await switchToAnnual(currentMinistryId);
    setBusy(false);
    if (res.error || !res.success) {
      return toast({ title: 'Could not switch to annual', description: res.error ?? '—', variant: 'destructive' });
    }
    toast({
      title: 'Switched to annual billing',
      description: res.priceLockedUntil ? `Your price is locked until ${formatDate(res.priceLockedUntil)}.` : undefined,
    });
    fetchMinistryIntroState(currentMinistryId).then(setIntroState);
  };

  const selectPlan = (plan: MinistryPartnerPlan) => {
    setSelectedPlan(plan);
    setProvider(isNigeria ? (plan.paystackPlanCode ? 'paystack' : 'stripe') : plan.stripePriceIdMonthly || !plan.paypalBillingLinkMonthly ? 'stripe' : 'paypal');
    setStep('confirm');
  };

  const onCountryChange = (code: string) => {
    setCountry(code);
    if (selectedPlan) setProvider(code === 'NG' && selectedPlan.paystackPlanCode ? 'paystack' : 'stripe');
  };

  const confirmAndPay = async () => {
    if (!currentMinistryId || !selectedPlan) return;
    setBusy(true);
    const res = await startMinistryCheckout({
      ministryId: currentMinistryId, plan: selectedPlan.slug, provider, cycle, country,
    });
    setBusy(false);
    if (res.error || !res.url) {
      return toast({ title: 'Could not start checkout', description: res.error ?? 'No checkout URL', variant: 'destructive' });
    }
    window.location.href = res.url;
  };

  const manage = async () => {
    if (!currentMinistryId) return;
    setBusy(true);
    const res = await openMinistryBillingPortal(currentMinistryId);
    setBusy(false);
    if (res.error || !res.url) {
      return toast({ title: 'Could not open billing portal', description: res.error ?? '—', variant: 'destructive' });
    }
    window.location.href = res.url;
  };

  if (plansLoading || entitlementsLoading) {
    return <div className="mx-auto max-w-4xl p-6 text-sm text-muted-foreground">Loading plans…</div>;
  }

  // ── Confirmation step ────────────────────────────────────────────────
  if (step === 'confirm' && selectedPlan) {
    // Paystack charges in Naira; Stripe and PayPal charge in USD, including
    // for Nigeria.
    const priceCountry = provider === 'paystack' ? 'NG' : isNigeria ? 'US' : country;
    const { currency, amount } = resolvePlanPricing(selectedPlan, priceCountry, cycle);
    const intro = provider === 'paypal' ? null : introFor(selectedPlan, priceCountry);
    const availableProviders: BillingProvider[] = isNigeria
      ? (selectedPlan.paystackPlanCode ? ['paystack', 'stripe'] : ['stripe'])
      : (['stripe', 'paypal'] as BillingProvider[]).filter((p) =>
          p === 'stripe' ? true : !!(cycle === 'annual' ? selectedPlan.paypalBillingLinkAnnual : selectedPlan.paypalBillingLinkMonthly)
        );

    return (
      <div className="mx-auto max-w-lg p-6 space-y-6">
        <h1 className="text-2xl font-semibold">Confirm your subscription</h1>
        <Card>
          <CardContent className="pt-6 space-y-4 text-sm">
            <Row label="Ministry" value={ministryName ?? '—'} />
            <Row
              label="Country"
              value={
                <Select value={country} onValueChange={onCountryChange}>
                  <SelectTrigger className="h-8 w-44"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {COUNTRY_OPTIONS.map((c) => <SelectItem key={c.code} value={c.code}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              }
            />
            <Row label="Currency" value={currency} />
            <Row
              label="Payment provider"
              value={
                availableProviders.length > 1 ? (
                  <Select value={provider} onValueChange={(v) => setProvider(v as BillingProvider)}>
                    <SelectTrigger className="h-8 w-36"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {availableProviders.map((p) => (
                        <SelectItem key={p} value={p}>{p === 'stripe' ? 'Stripe (card)' : p === 'paypal' ? 'PayPal' : 'Paystack'}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  provider === 'paystack' ? 'Paystack' : provider === 'paypal' ? 'PayPal' : 'Stripe (card)'
                )
              }
            />
            <Row label="Plan" value={selectedPlan.name} />
            <Row
              label="Billing"
              value={intro != null
                ? `${money(intro, currency)} / month for ${introMonths} months, then ${money(amount, currency)} / month`
                : `${money(amount, currency)} / ${cycle === 'annual' ? 'year' : 'month'}`}
            />
          </CardContent>
        </Card>
        {intro != null && (
          <p className="text-xs text-muted-foreground">
            Launch offer for new ministries: your card is charged the launch price for the first {introMonths} months,
            then the normal price each month after that. We'll remind you 7 days before the price changes, and you can
            cancel any time.
          </p>
        )}
        {provider === 'paypal' && (
          <p className="text-xs text-muted-foreground">
            You'll complete payment on PayPal. Your subscription is marked pending until our team confirms the
            payment — this is usually quick, but access won't be immediate the way Stripe/Paystack are.
          </p>
        )}
        <div className="flex gap-3">
          <Button variant="outline" onClick={() => setStep('select')} disabled={busy}>Back</Button>
          <Button className="flex-1" onClick={confirmAndPay} disabled={busy}>
            {busy ? 'Redirecting…' : `Confirm & Pay ${money(intro ?? amount, currency)}`}
          </Button>
        </div>
      </div>
    );
  }

  // ── Tier selection step ──────────────────────────────────────────────
  return (
    <div className="mx-auto max-w-4xl p-6 space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{isMeetingsWorkspace ? 'ReKindle Meetings' : 'Ministry Partner'}</h1>
        {isPaid && <Badge>{entitlements.tierName} · {entitlements.status}</Badge>}
        {isPaid && (
          <Button variant="outline" size="sm" className="ml-auto" onClick={manage} disabled={busy}>
            {busy ? 'Opening…' : 'Manage billing'}
          </Button>
        )}
      </div>

      {!isMeetingsWorkspace && <MemberLimitMeter ministryId={currentMinistryId} variant="card" />}

      <div className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">Billing</span>
        <div className="inline-flex rounded-md border p-0.5">
          {(['monthly', 'annual'] as BillingCycle[]).map((c) => (
            <button
              key={c}
              onClick={() => setCycle(c)}
              className={`px-3 py-1 rounded capitalize ${cycle === c ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}
            >
              {c}{c === 'annual' ? ' (2 months free)' : ''}
            </button>
          ))}
        </div>
        <span className="text-muted-foreground ml-4">Pricing for</span>
        <Select value={country} onValueChange={onCountryChange}>
          <SelectTrigger className="h-8 w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            {COUNTRY_OPTIONS.map((c) => <SelectItem key={c.code} value={c.code}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {launchOffer?.isOpen && !isPaid && (
        <Card className="border-amber-300 bg-amber-50/70 dark:bg-amber-950/20">
          <CardContent className="pt-6 text-sm space-y-1">
            <p className="font-semibold">Founding Ministry offer: your first {introMonths} months at a launch price</p>
            <p className="text-muted-foreground">
              Open to the first ministries to join, on monthly billing{launchOffer.placesLeft > 0 ? `. ${launchOffer.placesLeft} places left` : ''}.
              {cycle === 'annual' && ' Switch the toggle to monthly to see launch prices.'}
            </p>
          </CardContent>
        </Card>
      )}

      {isPaid && (inIntro || introState?.priceLockedUntil || canSwitchAnnual) && (
        <Card>
          <CardContent className="pt-6 text-sm flex flex-wrap items-center gap-3">
            <div className="space-y-1">
              {inIntro && currentPlan && (
                <p>
                  You're on the launch price until <span className="font-medium">{formatDate(introState!.introEndsAt!)}</span>,
                  then {money(resolvePlanPricing(currentPlan, country, 'monthly').amount, resolvePlanPricing(currentPlan, country, 'monthly').currency)} a month.
                </p>
              )}
              {introState?.priceLockedUntil && (
                <p>Your price is locked until <span className="font-medium">{formatDate(introState.priceLockedUntil)}</span>.</p>
              )}
              {canSwitchAnnual && (
                <p className="text-muted-foreground">
                  Annual billing gives you 2 months free{inIntro ? ' and locks your price for 12 months' : ''}.
                </p>
              )}
            </div>
            {canSwitchAnnual && (
              <Button size="sm" className="ml-auto" onClick={onSwitchAnnual} disabled={busy}>
                {busy ? 'Switching…' : 'Switch to annual'}
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* Free plan info — not a purchasable row in ministry_partner_plans (that
          table is for paid plans only, priced/selected via checkout), so this
          is a static card rather than DB-driven like the plans grid below. */}
      {!isPaid && (
        <Card className="border-purple-200 bg-purple-50/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              Free Plan <Badge variant="outline">Current</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm text-muted-foreground">
              <li>• Free Ministry Meetings — 5 hours/month, as many meetings as you like, up to 10 participants, 60 minutes each</li>
              <li>• No credit card required</li>
              {!isMeetingsWorkspace && <li>• Join live channels, devotionals, prayer library, and more</li>}
            </ul>
          </CardContent>
        </Card>
      )}

      <div className={`grid gap-4 md:grid-cols-2 ${isMeetingsWorkspace ? "" : "lg:grid-cols-4"}`}>
        {plans.map((plan) => {
          const { currency, amount } = resolvePlanPricing(plan, cardCountry(plan), cycle);
          const isCurrent = plan.slug === currentSlug;
          const intro = introFor(plan);
          // A smaller church can pick any plan for its features, so show the
          // ceiling rather than a range.
          const memberRange = plan.planFamily === 'meetings'
            ? 'Video meetings only'
            : plan.maxMembers ? `Up to ${plan.maxMembers.toLocaleString()} members` : `${plan.minMembers}+ members`;
          return (
            <Card key={plan.slug} className={isCurrent ? 'border-primary' : undefined}>
              <CardHeader>
                <CardTitle className="flex items-center justify-between">
                  {plan.name}
                  {isCurrent && <Badge>Current</Badge>}
                </CardTitle>
                <p className="text-sm text-muted-foreground">{memberRange}</p>
                {intro != null ? (
                  <div>
                    <div className="text-2xl font-semibold">
                      {money(intro, currency)}
                      <span className="text-sm font-normal text-muted-foreground">/mo</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      for {introMonths} months, then {money(amount, currency)}/mo
                    </p>
                  </div>
                ) : (
                  <div className="text-2xl font-semibold">
                    {money(amount, currency)}
                    <span className="text-sm font-normal text-muted-foreground">/{cycle === 'annual' ? 'yr' : 'mo'}</span>
                  </div>
                )}
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5 text-xs">
                  <Badge variant="outline" className="font-normal">
                    Meetings: up to {planMeetingCap(plan).toLocaleString()} people
                  </Badge>
                  {plan.participantCap != null && (
                    <Badge variant="outline" className="font-normal">
                      Webinars: {formatParticipantCap(plan.participantCap)} attendees
                    </Badge>
                  )}
                </div>
                {largeMeetingsItem && planMeetingCap(plan) < LARGE_AUDIENCE_LIMITS.meetingCap && (
                  <div className="space-y-2 rounded-md border border-purple-200 bg-purple-50/60 p-3 text-xs">
                    <p className="text-sm font-medium">Add-on: {LARGE_AUDIENCE_LIMITS.meetingCap}-person meetings</p>
                    <p className="font-semibold text-purple-700">{bundleFor(largeMeetingsItem, plan, 'Large Meetings')}</p>
                    {ownsAddon(largeMeetingsItem) ? (
                      <Badge variant="secondary">Active</Badge>
                    ) : isCurrent ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        disabled={buyingAddonId === largeMeetingsItem.id}
                        onClick={() => buyAddon(largeMeetingsItem)}
                      >
                        {buyingAddonId === largeMeetingsItem.id ? 'Adding…' : `Add Large Meetings (+${addonPrice(largeMeetingsItem)}/mo)`}
                      </Button>
                    ) : (
                      <p className="text-muted-foreground">Choose {plan.name} below, then add it here.</p>
                    )}
                  </div>
                )}
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {plan.features.map((f) => <li key={f}>• {f}</li>)}
                </ul>
                <Button className="w-full" variant={isCurrent ? 'outline' : 'default'} disabled={isCurrent} onClick={() => selectPlan(plan)}>
                  {isCurrent ? 'Current plan' : isPaid ? 'Switch' : 'Select'}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>
      {isMeetingsWorkspace && (
        <Card>
          <CardContent className="pt-6 text-sm flex flex-wrap items-center gap-3">
            <div className="space-y-1">
              <p className="font-medium">Need more than meetings?</p>
              <p className="text-muted-foreground">
                Turn on the full ministry app for a live channel, webinars, devotionals, prayer and members.
                Your meetings and recordings stay where they are, and you can pick a ministry plan afterwards.
              </p>
            </div>
            <Button size="sm" variant="outline" className="ml-auto" onClick={turnOnFullApp} disabled={switchingApp}>
              {switchingApp ? 'Turning on…' : 'Turn on the full ministry app'}
            </Button>
          </CardContent>
        </Card>
      )}
      {!isMeetingsWorkspace && currentMinistryId && <SwitchToMeetingsOnlyCard ministryId={currentMinistryId} onPaidPlan={isPaid} />}
      {!isMeetingsWorkspace && webinarAddons.length > 0 && (
        <Card id="bigger-webinars" className="border-purple-200 bg-purple-50/40">
          <CardHeader>
            <CardTitle className="text-base">Need bigger webinars?</CardTitle>
            <p className="text-sm text-muted-foreground">
              Add one to any paid plan, billed monthly with your subscription. Each also gives you {LARGE_AUDIENCE_LIMITS.meetingCap}-person meetings.
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              {webinarAddons.map((item) => {
                const name = `Webinars ${webinarSize(item).toLocaleString()}`;
                return (
                  <div key={item.id} className="flex items-center justify-between gap-3 rounded-md border bg-background p-3">
                    <div>
                      <p className="text-sm font-medium">Webinars of {webinarSize(item).toLocaleString()} plus {LARGE_AUDIENCE_LIMITS.meetingCap}-person meetings</p>
                      <p className="text-xs text-muted-foreground">+{addonPrice(item)}/mo</p>
                      {bundleFor(item, webinarBundleBase, name) && (
                        <p className="text-sm font-semibold text-purple-700">{bundleFor(item, webinarBundleBase, name)}</p>
                      )}
                    </div>
                    {ownsAddon(item) ? (
                      <Badge variant="secondary">Active</Badge>
                    ) : (
                      <Button
                        size="sm"
                        disabled={!isPaid || buyingAddonId === item.id}
                        title={!isPaid ? 'Subscribe to a paid plan first' : undefined}
                        onClick={() => buyAddon(item)}
                      >
                        {buyingAddonId === item.id ? 'Adding…' : 'Add'}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
            {!isPaid && (
              <p className="text-xs text-muted-foreground">
                To set this up: choose a plan above and pay by card, then come back here and tap Add.
              </p>
            )}
          </CardContent>
        </Card>
      )}
      <p className="text-xs text-muted-foreground">
        Nigeria can pay in Naira via Paystack or in USD by card via Stripe; everywhere else pays in USD via Stripe or PayPal. Your plan activates
        automatically after payment (PayPal is confirmed manually — see note at checkout).
      </p>

      {addonCatalog.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Add-ons</CardTitle>
            <p className="text-sm text-muted-foreground">
              Extra storage, members, or Live Translation hours on top of your plan. Billed monthly alongside your subscription.
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            {/* Shown on any plan now (2026-09-14, per the user — this card used
                to be hidden entirely on the free plan, which was also hiding
                Live Translation's own pricing from anyone who hadn't already
                subscribed). Buying still requires a paid plan underneath
                (purchaseAddon attaches to an EXISTING Stripe/Paystack
                subscription — see ministry-checkout's purchase-addon action),
                so the Buy buttons below are disabled with an explanation
                rather than left to fail on click. */}
            {!isPaid && (
              <p className="text-xs text-muted-foreground rounded-md border border-dashed px-3 py-2">
                Subscribe to a paid plan above to purchase add-ons — pricing below is visible either way.
              </p>
            )}
            {isPaid && effectiveParticipantCap != null && (
              <p className="text-xs text-muted-foreground rounded-md border border-dashed px-3 py-2">
                Your audience: <span className="font-medium text-foreground">webinars {formatParticipantCap(effectiveParticipantCap)} attendees, meetings up to {effectiveMeetingCap}</span>
                {largeAudience ? ', with Large Webinars.' : hasLargeMeetings(myAddons) ? ', with Large Meetings.' : '.'}
              </p>
            )}
            {isPaid && recordingStatus && (
              <p className="text-xs text-muted-foreground rounded-md border border-dashed px-3 py-2">
                Meeting recording this month: <span className="font-medium text-foreground">
                  {recordingStatus.hoursUsed.toLocaleString(undefined, { maximumFractionDigits: 1 })} of {(recordingStatus.hoursIncluded + recordingStatus.hoursAddon).toLocaleString()} hours used
                </span>
                {recordingStatus.hoursAddon > 0 ? ` (includes +${recordingStatus.hoursAddon} add-on hours)` : ''}
                {hasStoragePack ? '.' : recordingStatus.retentionDays == null ? ', kept until you delete them.' : `, kept ${recordingStatus.retentionDays} days.`}
              </p>
            )}
            {myAddons.length > 0 && (
              <ul className="space-y-1 text-sm">
                {myAddons.map((a) => (
                  <li key={a.id} className="flex items-center justify-between rounded-md border px-3 py-2">
                    <span>
                      {a.addonType === 'storage_pack' ? `+${a.unitGb} GB storage`
                        : a.addonType === 'member_block' ? `+${a.unitMembers} members`
                        : a.addonType === 'participant_block' ? `+${a.unitParticipants} participants`
                        : a.addonType === 'large_meetings' ? `Large Meetings: meetings up to ${LARGE_AUDIENCE_LIMITS.meetingCap}`
                        : a.addonType === 'large_audience' ? `Webinars up to ${webinarSize(a).toLocaleString()}, meetings ${LARGE_AUDIENCE_LIMITS.meetingCap}`
                        : a.addonType === 'live_translation' ? `Live Translation, voice + captions, ${a.unitHours}h/month`
                        : a.addonType === 'recording_hours' ? `+${a.unitHours ?? 10} recording hours / month`
                        : 'Gift Aid & HMRC submission'}
                    </span>
                    <Badge variant="secondary">Active — {money(isNigeria && a.priceNgn != null ? a.priceNgn : a.priceUsd, isNigeria && a.priceNgn != null ? 'NGN' : 'USD')}/mo</Badge>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {otherAddons.map((item) => (
                <div key={item.id} className="flex items-center justify-between rounded-md border p-3">
                  <div>
                    <p className="text-sm font-medium">{item.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {money(isNigeria && item.priceNgn != null ? item.priceNgn : item.priceUsd, isNigeria && item.priceNgn != null ? 'NGN' : 'USD')}/mo
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!isPaid || buyingAddonId === item.id}
                    title={!isPaid ? 'Subscribe to a paid plan first' : undefined}
                    onClick={() => buyAddon(item)}
                  >
                    {buyingAddonId === item.id ? 'Buying…' : 'Buy'}
                  </Button>
                </div>
              ))}
            </div>
            {addonCatalog.some((i) => i.addonType === 'live_translation') && (
              <p className="text-xs text-muted-foreground">
                Live Translation hours are counted per language: a 1-hour service translated into 2 languages uses 2 hours.
              </p>
            )}
            {country !== 'NG' && (
              <p className="text-xs text-muted-foreground">
                Add-ons are charged to the card on file for your plan (Stripe) — subscribe with a card first if you haven't.
              </p>
            )}

            {hasStoragePack && (
              <div className="flex items-center justify-between gap-4 rounded-md border px-3 py-2">
                <div>
                  <p className="text-sm font-medium">Recording retention</p>
                  <p className="text-xs text-muted-foreground">
                    How long meeting/broadcast recordings and video messages are kept before automatic deletion.
                  </p>
                </div>
                <Select
                  value={retentionDays === undefined ? undefined : retentionDays === null ? 'never' : String(retentionDays)}
                  onValueChange={saveRetention}
                  disabled={savingRetention || retentionDays === undefined}
                >
                  <SelectTrigger className="h-8 w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {RETENTION_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  );
}
