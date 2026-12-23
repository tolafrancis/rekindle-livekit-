// Supabase Edge Function: ministry-billing-webhook
// =====================================================================
// Activates/updates Ministry Partner subscriptions on payment events. Register
// this as a SECOND webhook endpoint (alongside the existing user
// stripe-webhook/paystack-webhook) in both providers; it only acts on events
// whose metadata carries a ministry_id.
//
// Stripe:   checkout.session.completed, customer.subscription.updated,
//           customer.subscription.deleted, invoice.payment_failed
// Paystack: subscription.create, charge.success, invoice.payment_failed,
//           subscription.disable
// -> upsert ministry_subscriptions (plan_type, status, provider ids, period
//    end, member_limit/features from ministry_partner_plans) which the
//    entitlements resolver reads.
//
// PayPal has no webhook here in this phase — see ministry-checkout, which
// inserts a 'pending_paypal_confirmation' row for manual admin activation.
//
// Secrets: STRIPE_WEBHOOK_SECRET (this endpoint's signing secret), PAYSTACK_SECRET_KEY.
// verify_jwt must be OFF for this function (providers don't send a Supabase JWT).
// =====================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import * as Sentry from 'npm:@sentry/deno@^10';

Sentry.init({ dsn: Deno.env.get('SENTRY_DSN'), defaultIntegrations: false, tracesSampleRate: 0 });
Sentry.setTag('function', 'ministry-billing-webhook');

const enc = new TextEncoder();

async function hmacHex(algo: 'SHA-256' | 'SHA-512', key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: algo }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function admin() {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
}

async function upsert(sub: {
  ministryId: string; plan?: string; cycle?: string; status: string; country?: string;
  provider: 'stripe' | 'paystack';
  stripeSubId?: string; stripeCustId?: string;
  paystackSubCode?: string; paystackCustCode?: string;
  periodEnd?: string | null; amount?: number | null;
}) {
  const db = admin();

  // NOTE: ministry_partner_plans.features is a display array of marketing copy
  // ("Under 100 members", ...) — do NOT write it into ministry_subscriptions.features,
  // which ministryEntitlements.ts reads as a BOOLEAN capability-flag override object.
  // All Ministry Partner tiers include live channels/broadcast per the landing page, so
  // grant those unconditionally here rather than gating them by plan rank.
  let memberLimit: number | null = null;
  let storageLimitMb: number | null = null;
  let meetingHoursLimit: number | null = null;
  let broadcastHoursLimit: number | null = null;
  // ReKindle Meetings plans (0450) carry capability flags that must land on
  // ministry_subscriptions.features, or the -1 limits below would switch on
  // the live channel and webinars. null = a ministry plan (no flags).
  let planCapabilities: Record<string, boolean> | null = null;
  if (sub.plan) {
    const { data: planRow } = await db
      .from('ministry_partner_plans')
      .select('*')
      .eq('slug', sub.plan).maybeSingle();
    if (planRow) {
      const p = planRow as {
        max_members: number | null; storage_gb: number | null;
        meeting_hours_included: number | null; broadcast_hours_included: number | null;
      };
      memberLimit = p.max_members ?? -1;
      storageLimitMb = p.storage_gb != null ? p.storage_gb * 1024 : null;
      meetingHoursLimit = p.meeting_hours_included ?? null; // null = unlimited
      broadcastHoursLimit = p.broadcast_hours_included ?? null;
      const caps = (planRow as { capabilities?: unknown }).capabilities;
      planCapabilities = caps && typeof caps === 'object' ? caps as Record<string, boolean> : null;
    }
  }

  const { data: existing } = await db
    .from('ministry_subscriptions').select('id, plan_type, features')
    .eq('ministry_id', sub.ministryId).order('created_at', { ascending: false }).limit(1).maybeSingle();

  // features: a meetings plan writes its flags over whatever was there; a
  // ministry plan replacing a meetings plan clears those flags again (so an
  // upgrade really unlocks the channel/webinars), and otherwise any
  // admin-set override is left alone.
  const wasMeetingsPlan = ['meetings', 'meetings_pro'].includes((existing as { plan_type?: string } | null)?.plan_type ?? '');
  let featuresUpdate: Record<string, unknown> | undefined;
  if (sub.plan && planCapabilities) {
    featuresUpdate = { ...((existing as { features?: Record<string, unknown> } | null)?.features ?? {}), ...planCapabilities };
  } else if (sub.plan && wasMeetingsPlan) {
    featuresUpdate = {};
  }

  const row: Record<string, unknown> = {
    ministry_id: sub.ministryId,
    ...(sub.plan ? { plan_type: sub.plan } : {}),
    status: sub.status,
    ...(sub.cycle ? { billing_cycle: sub.cycle } : {}),
    ...(memberLimit !== null ? { member_limit: memberLimit } : {}),
    // Every Ministry Partner tier includes live channels/broadcast per the landing
    // page — grant unconditionally rather than gating by plan rank.
    ...(sub.plan ? { broadcast_limit: -1, video_minutes_limit: -1 } : {}),
    ...(sub.plan ? { storage_limit_mb: storageLimitMb, meeting_hours_limit: meetingHoursLimit, broadcast_hours_limit: broadcastHoursLimit } : {}),
    ...(sub.plan === 'ministry_plus' ? { white_label_enabled: true, priority_support: true } : {}),
    ...(featuresUpdate !== undefined ? { features: featuresUpdate } : {}),
    ...(sub.country ? { country: sub.country } : {}),
    payment_provider: sub.provider,
    ...(sub.periodEnd !== undefined ? { current_period_end: sub.periodEnd } : {}),
    ...(sub.amount != null ? { amount_cents: sub.amount } : {}),
    currency: sub.provider === 'paystack' ? 'ngn' : 'usd',
    ...(sub.stripeSubId ? { stripe_subscription_id: sub.stripeSubId } : {}),
    ...(sub.stripeCustId ? { stripe_customer_id: sub.stripeCustId } : {}),
    ...(sub.paystackSubCode ? { paystack_subscription_code: sub.paystackSubCode } : {}),
    ...(sub.paystackCustCode ? { paystack_customer_code: sub.paystackCustCode } : {}),
    updated_at: new Date().toISOString(),
  };

  // A failed write here means a paying ministry silently never gets its
  // entitlements (see 0270 — this exact class of bug already happened once
  // from a stale plan_type CHECK constraint) — always check and log it.
  const { error: writeError } = existing?.id
    ? await db.from('ministry_subscriptions').update(row).eq('id', existing.id)
    : await db.from('ministry_subscriptions').insert(row);
  if (writeError) {
    console.error('[ministry-billing-webhook] ministry_subscriptions write failed:', writeError, { ministryId: sub.ministryId, plan: sub.plan });
    Sentry.captureMessage(`ministry-billing-webhook: ministry_subscriptions write failed for ${sub.ministryId} — ${writeError.message}`, 'error');
  }

  // Reflect lifecycle on the tenant (subscriptionEnforcement/UI read this).
  await db.from('ministry_groups').update({ subscription_status: sub.status }).eq('id', sub.ministryId);
}

// Launch offer (0417): record the redemption once and start the intro
// period. Safe to call more than once for the same ministry (Stripe and
// Paystack each send more than one event for a new subscription).
async function recordIntro(i: {
  ministryId: string; plan: string; provider: 'stripe' | 'paystack'; redeemedBy?: string | null;
  paystackAuthCode?: string | null;
}) {
  const db = admin();
  const { error: redErr } = await db.from('ministry_launch_offer_redemptions').upsert({
    ministry_id: i.ministryId, plan: i.plan, provider: i.provider, redeemed_by: i.redeemedBy ?? null,
  }, { onConflict: 'ministry_id', ignoreDuplicates: true });
  if (redErr) console.error('[ministry-billing-webhook] launch offer redemption write failed:', redErr);

  const { data: offer } = await db.from('ministry_launch_offer').select('intro_months').maybeSingle();
  const months = (offer as { intro_months?: number } | null)?.intro_months ?? 3;
  const { data: sub } = await db
    .from('ministry_subscriptions').select('id, intro_ends_at')
    .eq('ministry_id', i.ministryId).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!sub) return;
  const s = sub as { id: string; intro_ends_at: string | null };
  const ends = new Date();
  ends.setMonth(ends.getMonth() + months);
  const { error } = await db.from('ministry_subscriptions').update({
    intro_offer_applied: true,
    ...(s.intro_ends_at ? {} : { intro_ends_at: ends.toISOString() }),
    ...(i.paystackAuthCode ? { paystack_authorization_code: i.paystackAuthCode } : {}),
  }).eq('id', s.id);
  if (error) {
    console.error('[ministry-billing-webhook] intro fields write failed:', error, { ministryId: i.ministryId });
    Sentry.captureMessage(`ministry-billing-webhook: intro fields write failed for ${i.ministryId} — ${error.message}`, 'error');
  }
}

// Paystack events for a subscription the rollover created (no checkout
// metadata) are matched to the ministry by subscription code.
async function ministryForPaystackSub(code: string | undefined): Promise<string | null> {
  if (!code) return null;
  const { data } = await admin()
    .from('ministry_subscriptions').select('ministry_id').eq('paystack_subscription_code', code).maybeSingle();
  return (data as { ministry_id: string } | null)?.ministry_id ?? null;
}

// Paystack add-on purchases (ministry-checkout's purchase-addon action) are
// their own separate Paystack subscription per purchase — distinguished from
// a base-plan event by metadata.addon, and upserted into ministry_addons
// instead of ministry_subscriptions.
async function upsertAddon(a: {
  ministryId: string; addonType: string; unitGb: number | null; unitMembers: number | null; unitHours: number | null;
  unitParticipants: number | null; priceUsd: number; paystackSubCode?: string;
}) {
  const db = admin();
  await db.from('ministry_addons').insert({
    ministry_id: a.ministryId,
    addon_type: a.addonType,
    quantity: 1,
    unit_gb: a.unitGb,
    unit_members: a.unitMembers,
    unit_hours: a.unitHours,
    unit_participants: a.unitParticipants,
    price_usd: a.priceUsd,
    status: 'active',
    paystack_subscription_code: a.paystackSubCode ?? null,
  });
}

serve(async (req) => {
  try {
    const raw = await req.text();
    const stripeSig = req.headers.get('stripe-signature');
    const paystackSig = req.headers.get('x-paystack-signature');

    // ── Stripe ──────────────────────────────────────────────────────────
    if (stripeSig) {
      const secret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
      if (!secret) return new Response('no secret', { status: 500 });
      const parts = Object.fromEntries(stripeSig.split(',').map((s) => s.split('=')));
      const expected = await hmacHex('SHA-256', secret, `${parts.t}.${raw}`);
      if (expected !== parts.v1) return new Response('bad signature', { status: 400 });

      const event = JSON.parse(raw);
      const obj = event.data?.object ?? {};
      const meta = obj.metadata ?? {};
      const ministryId = meta.ministry_id;
      if (!ministryId) return new Response('ignored (not ministry)', { status: 200 }); // user event

      if (event.type === 'checkout.session.completed') {
        await upsert({
          ministryId, plan: meta.plan, cycle: meta.cycle, country: meta.country, status: 'active', provider: 'stripe',
          stripeSubId: obj.subscription ?? obj.id,
          stripeCustId: obj.customer,
          amount: obj.amount_total ?? null,
        });
        if (meta.intro === 'true') {
          await recordIntro({ ministryId, plan: meta.plan, provider: 'stripe', redeemedBy: meta.redeemed_by });
        }
      } else if (event.type === 'customer.subscription.updated') {
        // Stripe subscription statuses: active, past_due, unpaid, canceled, trialing, incomplete...
        await upsert({
          ministryId, plan: meta.plan, cycle: meta.cycle, country: meta.country,
          status: obj.status ?? 'active', provider: 'stripe',
          stripeSubId: obj.id, stripeCustId: obj.customer,
          periodEnd: obj.current_period_end ? new Date(obj.current_period_end * 1000).toISOString() : null,
        });
      } else if (event.type === 'customer.subscription.deleted') {
        await admin().from('ministry_subscriptions')
          .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
          .eq('ministry_id', ministryId);
        await admin().from('ministry_groups').update({ subscription_status: 'cancelled' }).eq('id', ministryId);
      } else if (event.type === 'invoice.payment_failed') {
        await admin().from('ministry_subscriptions')
          .update({ status: 'past_due', updated_at: new Date().toISOString() })
          .eq('ministry_id', ministryId);
        await admin().from('ministry_groups').update({ subscription_status: 'past_due' }).eq('id', ministryId);
      }
      return new Response('ok', { status: 200 });
    }

    // ── Paystack ────────────────────────────────────────────────────────
    if (paystackSig) {
      const key = Deno.env.get('PAYSTACK_SECRET_KEY');
      if (!key) return new Response('no secret', { status: 500 });
      const expected = await hmacHex('SHA-512', key, raw);
      if (expected !== paystackSig) return new Response('bad signature', { status: 400 });

      const event = JSON.parse(raw);
      const meta = event.data?.metadata ?? {};
      const subCode: string | undefined = event.data?.subscription_code ?? event.data?.subscription?.subscription_code;
      const ministryId = meta.ministry_id ?? await ministryForPaystackSub(subCode);
      if (!ministryId) return new Response('ignored (not ministry)', { status: 200 });
      const isIntro = meta.intro === true || meta.intro === 'true';

      const isAddon = meta.addon === true || meta.addon === 'true';
      if (isAddon) {
        if (event.event === 'subscription.create') {
          await upsertAddon({
            ministryId, addonType: meta.addon_type, unitGb: meta.unit_gb ?? null, unitMembers: meta.unit_members ?? null,
            unitHours: meta.unit_hours ?? null, unitParticipants: meta.unit_participants ?? null,
            priceUsd: Number(meta.price_usd ?? 0), paystackSubCode: event.data?.subscription_code,
          });
        } else if (event.event === 'subscription.disable') {
          // Match the specific add-on subscription being disabled, not just
          // ministry+type — a ministry can hold more than one of the same SKU.
          await admin().from('ministry_addons')
            .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
            .eq('paystack_subscription_code', event.data?.subscription_code ?? '');
        }
        return new Response('ok', { status: 200 });
      }

      if (event.event === 'subscription.create') {
        await upsert({
          ministryId, plan: meta.plan, cycle: meta.cycle, country: meta.country, status: 'active', provider: 'paystack',
          paystackSubCode: event.data?.subscription_code,
          paystackCustCode: event.data?.customer?.customer_code,
        });
        if (isIntro) {
          await recordIntro({
            ministryId, plan: meta.plan, provider: 'paystack', redeemedBy: meta.redeemed_by,
            paystackAuthCode: event.data?.authorization?.authorization_code ?? null,
          });
        }
      } else if (event.event === 'charge.success') {
        await upsert({
          ministryId, plan: meta.plan, cycle: meta.cycle, country: meta.country, status: 'active', provider: 'paystack',
          paystackCustCode: event.data?.customer?.customer_code,
          amount: event.data?.amount ?? null,
        });
        if (isIntro) {
          // The first charge carries the card authorization the rollover
          // needs to start the normal-price subscription later.
          await recordIntro({
            ministryId, plan: meta.plan, provider: 'paystack', redeemedBy: meta.redeemed_by,
            paystackAuthCode: event.data?.authorization?.authorization_code ?? null,
          });
        }
      } else if (event.event === 'invoice.payment_failed') {
        await admin().from('ministry_subscriptions')
          .update({ status: 'past_due', updated_at: new Date().toISOString() })
          .eq('ministry_id', ministryId);
        await admin().from('ministry_groups').update({ subscription_status: 'past_due' }).eq('id', ministryId);
      } else if (event.event === 'subscription.disable') {
        // The rollover disables the intro subscription after starting the
        // normal one; that isn't the ministry cancelling.
        const { data: current } = await admin()
          .from('ministry_subscriptions').select('paystack_subscription_code')
          .eq('ministry_id', ministryId).order('created_at', { ascending: false }).limit(1).maybeSingle();
        const currentCode = (current as { paystack_subscription_code: string | null } | null)?.paystack_subscription_code;
        if (subCode && currentCode && subCode !== currentCode) {
          return new Response('ignored (superseded subscription)', { status: 200 });
        }
        await admin().from('ministry_subscriptions')
          .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
          .eq('ministry_id', ministryId);
        await admin().from('ministry_groups').update({ subscription_status: 'cancelled' }).eq('id', ministryId);
      }
      return new Response('ok', { status: 200 });
    }

    return new Response('no signature', { status: 400 });
  } catch (error) {
    console.error('ministry-billing-webhook error:', error);
    Sentry.captureException(error);
    await Sentry.flush(2000);
    return new Response('error', { status: 500 });
  }
});
