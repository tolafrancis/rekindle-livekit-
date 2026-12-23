import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  BookOpen, CalendarClock, Captions, ClipboardList, Link2, Mic, ShieldCheck, Sparkles, Video,
} from 'lucide-react';
import { usePageMeta } from '@rekindle/features/usePageMeta';
import { useAuth } from '@rekindle/features/AuthContext';
import { fetchMinistryPartnerPlans, type MinistryPartnerPlan } from '@rekindle/features/ministryBilling';
import { setMeetingsSignup } from './CreateMeetingsSpace';

// /meetings on rekindlebc.com (2026-12-23): ReKindle Meetings on its own.
// Public, so search engines can index it. "Start free" remembers the choice
// (CreateMeetingsSpace's SIGNUP_PRODUCT_KEY) and opens sign-up; once signed
// in, the visitor names a meeting space and lands on Meetings with nothing
// else from the ministry app.

const FEATURES: Array<{ icon: React.ElementType; title: string; body: string }> = [
  { icon: BookOpen, title: 'Bible verses on screen', body: 'Live Scripture spots a verse as it is quoted and shows it to everyone in the meeting, screen shares included.' },
  { icon: Captions, title: 'Live captions', body: 'Captions for everyone in the meeting, with live translation into other languages when you need it.' },
  { icon: Link2, title: 'One link that always works', body: 'Weekly prayer meeting? Set it to repeat and share one link. The host can start any time, and everyone else waits until they do.' },
  { icon: Sparkles, title: 'Recordings and AI notes', body: 'Record the meeting and get a written summary with the main points, prayer requests and follow-ups.' },
  { icon: ClipboardList, title: 'Attendance reports', body: 'See who joined, when they left and how long they stayed. Download it as CSV or PDF.' },
  { icon: ShieldCheck, title: 'Waiting room and host controls', body: 'Let people in, mute, spotlight, raise hands and share co-host duties with other leaders.' },
  { icon: Video, title: 'Nothing to install', body: 'People join from a link in their browser, or from the ReKindle app. Guests don\'t need an account.' },
  { icon: Mic, title: 'Made for prayer and study', body: 'Speaker and gallery views, a screen-share pop-out for the presenter, and reminders before every meeting.' },
];

// Shown until the plans load, and if they can't (same numbers as 0450).
const FALLBACK_PLANS = [
  { name: 'Meetings', price: 12, people: 100, hours: 40, extras: ['10 recording hours a month, kept 30 days', 'AI meeting notes', 'Live Scripture and captions'] },
  { name: 'Meetings Pro', price: 19, people: 300, hours: 60, extras: ['20 recording hours a month, kept 90 days', 'AI meeting notes', '10 hours of live captions a month'] },
];

const FAQ: Array<[string, string]> = [
  ['Is it really free to start?', 'Yes. The free plan has meetings of up to 10 people, 60 minutes each, 5 hours a month. No card needed. Upgrade when your group grows.'],
  ['Is the price per host?', 'No. One plan covers your whole group, so any of your leaders can host.'],
  ['Do people need an account to join?', 'No. Anyone with the link can join as a guest from their browser.'],
  ['Can we get the rest of ReKindle later?', 'Yes. One button turns on the full ministry app (live channel, webinars, devotionals, prayer and members). Your meetings and recordings stay where they are.'],
];

const MeetingsLandingPage: React.FC = () => {
  usePageMeta({
    title: 'ReKindle Meetings: video meetings for churches and prayer groups',
    description: 'Video meetings for prayer lines, Bible studies and small groups, with Bible verses on screen, live captions, recurring links, recordings and AI notes. Start free.',
  });
  const { user } = useAuth();
  const navigate = useNavigate();
  const [plans, setPlans] = useState<MinistryPartnerPlan[]>([]);
  useEffect(() => {
    fetchMinistryPartnerPlans('meetings').then(({ plans: p }) => setPlans(p));
  }, []);

  const start = () => {
    setMeetingsSignup(true);
    if (user) navigate('/');
    else navigate('/auth', { state: { mode: 'signup' } });
  };
  const startButton = (label: string, className: string) => (
    <button type="button" onClick={start} className={className}>{label}</button>
  );

  const cards = plans.length
    ? plans.map((p) => ({
      name: p.name,
      price: p.usdPriceMonthly,
      people: p.meetingCap ?? 0,
      hours: p.meetingHoursIncluded ?? 0,
      extras: p.features.filter((f) => !/^Meetings of up to|meeting hours/i.test(f)),
    }))
    : FALLBACK_PLANS;

  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  };

  return (
    <div className="min-h-screen bg-white text-gray-900">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <header className="border-b">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
          <Link to="/" className="text-xl font-bold" style={{ fontFamily: 'Cormorant Garamond, serif' }}>
            Re<span className="text-purple-600">Kindle</span> Meetings
          </Link>
          <nav className="flex items-center gap-4 text-sm font-medium">
            {!user && <Link to="/auth" className="text-gray-600 hover:text-gray-900">Sign in</Link>}
            {startButton('Start free', 'rounded-full bg-purple-600 px-4 py-1.5 text-white hover:bg-purple-700')}
          </nav>
        </div>
      </header>

      <main>
        <section className="bg-gradient-to-b from-purple-50 to-white">
          <div className="mx-auto max-w-3xl px-4 py-16 text-center sm:px-6">
            <p className="text-sm font-semibold uppercase tracking-wide text-purple-700">ReKindle Meetings</p>
            <h1 className="mt-3 text-4xl font-bold leading-tight sm:text-5xl">Video meetings made for prayer and Bible study</h1>
            <p className="mt-4 text-lg leading-relaxed text-gray-600">
              For prayer lines, Bible studies, small groups and leadership calls. Bible verses appear on screen as they're quoted,
              captions follow every speaker, and your weekly meeting keeps one link.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              {startButton('Start free', 'rounded-full bg-purple-600 px-6 py-3 font-semibold text-white hover:bg-purple-700')}
              <a href="#pricing" className="rounded-full border border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50">See pricing</a>
            </div>
            <p className="mt-3 text-sm text-gray-500">No card needed. Only need meetings? That's all you'll see.</p>
          </div>
        </section>

        <section className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
          <h2 className="text-center text-3xl font-bold">Everything a church meeting needs</h2>
          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-2xl border p-5">
                <Icon className="h-6 w-6 text-purple-600" aria-hidden />
                <h3 className="mt-3 text-lg font-semibold">{title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-gray-600">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="pricing" className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
          <h2 className="text-center text-3xl font-bold">Simple pricing, one price for your whole group</h2>
          <p className="mt-2 text-center text-gray-600">Not per host. Cancel any time.</p>
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            <div className="rounded-2xl border p-6">
              <h3 className="text-lg font-semibold">Free</h3>
              <p className="mt-2 text-3xl font-bold">$0</p>
              <ul className="mt-4 space-y-1.5 text-sm text-gray-600">
                <li>• Meetings of up to 10 people</li>
                <li>• 60 minutes each, 5 hours a month</li>
                <li>• Recurring links, Live Scripture</li>
                <li>• 2 AI meeting notes a month</li>
              </ul>
              {startButton('Start free', 'mt-6 w-full rounded-full border border-purple-600 px-4 py-2 font-semibold text-purple-700 hover:bg-purple-50')}
            </div>
            {cards.map((c, i) => (
              <div key={c.name} className={`rounded-2xl border p-6 ${i === 0 ? 'border-purple-600 ring-1 ring-purple-600' : ''}`}>
                <h3 className="text-lg font-semibold">{c.name}</h3>
                <p className="mt-2 text-3xl font-bold">${c.price}<span className="text-base font-normal text-gray-500">/month</span></p>
                <ul className="mt-4 space-y-1.5 text-sm text-gray-600">
                  <li>• Meetings of up to {c.people.toLocaleString()} people</li>
                  <li>• {c.hours} meeting hours a month</li>
                  {c.extras.map((e) => <li key={e}>• {e}</li>)}
                </ul>
                {startButton(`Start with ${c.name}`, 'mt-6 w-full rounded-full bg-purple-600 px-4 py-2 font-semibold text-white hover:bg-purple-700')}
              </div>
            ))}
          </div>
          <p className="mt-4 text-center text-xs text-gray-500">
            You start on Free and choose a plan from Plan &amp; billing whenever you're ready.
          </p>
        </section>

        <section className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
          <h2 className="text-3xl font-bold">Up and running in a minute</h2>
          <ol className="mt-6 space-y-4">
            {[
              ['Sign up', 'With email, Google or Apple.'],
              ['Name your meeting space', 'The name people see when they join, for example "Grace Prayer Line".'],
              ['Share your link', 'Schedule a meeting, set it to repeat, and send the link to your group.'],
            ].map(([title, body], i) => (
              <li key={title} className="flex gap-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-purple-600 font-semibold text-white">{i + 1}</span>
                <div><h3 className="font-semibold">{title}</h3><p className="text-gray-600">{body}</p></div>
              </li>
            ))}
          </ol>
        </section>

        <section className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
          <h2 className="text-3xl font-bold">Questions</h2>
          <dl className="mt-6 divide-y">
            {FAQ.map(([q, a]) => (
              <div key={q} className="py-4">
                <dt className="font-semibold">{q}</dt>
                <dd className="mt-1 text-gray-600">{a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mx-auto max-w-3xl px-4 pb-16 sm:px-6">
          <div className="rounded-2xl bg-gradient-to-br from-purple-700 to-purple-900 p-8 text-center text-white">
            <CalendarClock className="mx-auto h-8 w-8 text-purple-200" aria-hidden />
            <h2 className="mt-2 text-2xl font-bold">Host your next prayer meeting on ReKindle</h2>
            <p className="mt-2 text-purple-100">Start free. Upgrade when your group grows.</p>
            {startButton('Start free', 'mt-6 inline-block rounded-full bg-white px-6 py-3 font-semibold text-purple-800 hover:bg-purple-50')}
          </div>
        </section>
      </main>

      <footer className="border-t py-8 text-center text-sm text-gray-500">
        <Link to="/" className="hover:underline">Home</Link>
        <span className="mx-2" aria-hidden>·</span>
        <Link to="/for-churches" className="hover:underline">For churches</Link>
        <span className="mx-2" aria-hidden>·</span>
        <Link to="/privacy" className="hover:underline">Privacy</Link>
        <span className="mx-2" aria-hidden>·</span>
        <Link to="/terms" className="hover:underline">Terms</Link>
      </footer>
    </div>
  );
};

export default MeetingsLandingPage;
