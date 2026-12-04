import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { useViewHistory } from '@rekindle/features/hooks/useViewHistory';
import { Card, CardContent } from '@rekindle/ui/card';
import { Button } from '@rekindle/ui/button';
import { Input } from '@rekindle/ui/input';
import { Textarea } from '@rekindle/ui/textarea';
import { Badge } from '@rekindle/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@rekindle/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@rekindle/ui/dialog';
import { Label } from '@rekindle/ui/label';
import { COUNTRY_OPTIONS } from '../giftAid';
import { Switch } from '@rekindle/ui/switch';
import { supabase } from '@rekindle/supabase';
import { toast } from '@rekindle/ui/use-toast';
import { useAuth } from '@rekindle/features/AuthContext';
import { useLanguage } from '@rekindle/features/LanguageContext';
import { isMinistryDiscoverEnabled } from '@rekindle/features/platformSettings';
import {
  Plus, Users, Crown, Shield,
  Loader2, ChevronRight, Building2,
  Heart, Upload, Image as ImageIcon,
  Sparkles, ScrollText, HelpCircle, Compass, Link2, Search, MapPin
} from 'lucide-react';
// The ministry workspace (meetings, live, recordings, management …) is only
// needed once a ministry is entered, so it's its own chunk rather than being
// downloaded — along with the video stack it pulls in — just to show the list.
const MinistrySpace = lazy(() => import('./MinistrySpace'));
import { peekDeepLink, consumeDeepLink } from '@rekindle/features/deepLink';

interface Ministry {
  id: string;
  name: string;
  description: string;
  category: string;
  location: string;
  banner_url: string;
  logo_url: string;
  welcome_message: string;
  member_count: number;
  invite_code: string;
  is_public: boolean;
  join_method: string;
  theme_color: string;
  owner_id: string;
  leader_id: string;
  is_active: boolean;
  settings: any;
  created_at: string;
  approval_status?: string;
}

interface MembershipInfo {
  ministry_id: string;
  role: string;
  subscription_level: number;
  is_leader: boolean;
  joined_at: string;
}

const MINISTRY_CATEGORIES = [
  'General', 'Youth', 'Women', 'Men', 'Children', 'Worship',
  'Prayer', 'Outreach', 'Missions', 'Education', 'Family', 'Singles'
];

// A gentle verse of encouragement in the welcome hero — rotates daily.
const WELCOME_VERSES = [
  '"For where two or three gather in my name, there am I with them." — Matthew 18:20',
  '"And let us consider how we may spur one another on toward love and good deeds." — Hebrews 10:24',
  '"How good and pleasant it is when God\'s people live together in unity!" — Psalm 133:1',
  '"Carry each other\'s burdens, and in this way you will fulfill the law of Christ." — Galatians 6:2',
  '"Therefore encourage one another and build each other up." — 1 Thessalonians 5:11',
];

const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const MINISTRY_DOMAIN = (import.meta as any).env?.VITE_MINISTRY_DOMAIN || 'rekindlebc.com';
const RESERVED_HANDLES = new Set([
  'app', 'www', 'api', 'admin', 'dashboard', 'portal', 'auth', 'login', 'signup',
  'mail', 'email', 'smtp', 'ftp', 'cdn', 'assets', 'static', 'status', 'help',
  'support', 'docs', 'blog', 'ministry', 'ministries', 'staging', 'dev', 'test',
  'rekindle', 'rekindlebc', 'join', 'kiosk', 'settings', 'billing',
]);

type ViewMode = 'my-ministries' | 'ministry-space';

// Public discovery rows come from the ministry_directory view (migration 0154):
// a public-safe projection of public + active ministries. Only columns that
// view already exposes for discovery are read here.
interface DirectoryMinistry {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  location: string | null;
  logo_url: string | null;
  banner_url: string | null;
  theme_color: string | null;
  member_count: number | null;
  slug: string | null;
  join_method: string | null;
}

/**
 * Turn what a member pastes (a shared join link, the in-app deep link, a
 * ministry's {slug}.domain web address, or just its join-link address) into
 * the existing /join/:slug route that MinistryJoinLanding handles. Query
 * params on a shared link (code, v, group, devotional) are carried through
 * unchanged so the join flow validates them exactly as it would for a QR scan.
 */
const parseInviteToJoinPath = (raw: string): string | null => {
  const input = raw.trim();
  if (!input) return null;
  if (/^[a-z0-9-]{3,40}$/i.test(input)) {
    return `/join/${encodeURIComponent(input.toLowerCase())}`;
  }
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }
  const joinMatch = url.pathname.match(/\/join\/([^/?#]+)/);
  if (joinMatch) {
    let slug = joinMatch[1];
    try { slug = decodeURIComponent(slug); } catch { /* keep raw */ }
    if (!slug) return null;
    return `/join/${encodeURIComponent(slug)}${url.search}`;
  }
  const host = url.hostname.toLowerCase();
  const suffix = `.${String(MINISTRY_DOMAIN).toLowerCase()}`;
  if (host.endsWith(suffix)) {
    const sub = host.slice(0, -suffix.length);
    if (sub && !sub.includes('.') && !RESERVED_HANDLES.has(sub)) {
      return `/join/${encodeURIComponent(sub)}${url.search}`;
    }
  }
  return null;
};

interface MinistriesHubProps {
  activeView?: string;
  onActiveViewChange?: (view: string) => void;
  onWorkspaceChange?: (active: boolean) => void;
}

const MinistriesHub: React.FC<MinistriesHubProps> = ({ activeView: controlledActiveView, onActiveViewChange, onWorkspaceChange }) => {
  const { user, profile, isAdmin: authIsAdmin, isPartner, initialized: authInitialized } = useAuth();
  const { t } = useLanguage();
  const navigate = useNavigate();

  const [internalActiveView, setInternalActiveView] = useViewHistory<ViewMode>('ministries-hub', 'my-ministries');
  const activeView = (controlledActiveView as ViewMode) ?? internalActiveView;
  const setActiveView = useCallback((view: ViewMode) => {
    setInternalActiveView(view);
    onActiveViewChange?.(view);
  }, [onActiveViewChange]);

  const [selectedMinistryId, setSelectedMinistryId] = useViewHistory<string>('ministries-hub-selected-ministry', '');
  const [myMinistries, setMyMinistries] = useState<Ministry[]>([]);
  const [memberships, setMemberships] = useState<Record<string, MembershipInfo>>({});
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedMinistry, setSelectedMinistry] = useState<Ministry | null>(null);
  const [creating, setCreating] = useState(false);
  const [directory, setDirectory] = useState<DirectoryMinistry[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directorySearch, setDirectorySearch] = useState('');
  // Platform admins switch Discover on in Platform Settings; off by default.
  const [discoverEnabled, setDiscoverEnabled] = useState(false);
  // Each member then chooses whether to show the list on their own device.
  // Off until they switch it on.
  const showDiscoverKey = user?.id ? `rk:show-public-ministries:${user.id}` : null;
  const [showDiscover, setShowDiscover] = useState(false);
  useEffect(() => {
    if (!showDiscoverKey) return;
    try { setShowDiscover(localStorage.getItem(showDiscoverKey) === '1'); } catch { /* storage blocked */ }
  }, [showDiscoverKey]);
  const toggleShowDiscover = (on: boolean) => {
    setShowDiscover(on);
    if (!on) setDirectorySearch('');
    if (!showDiscoverKey) return;
    try { localStorage.setItem(showDiscoverKey, on ? '1' : '0'); } catch { /* storage blocked */ }
  };
  const [inviteInput, setInviteInput] = useState('');


  const [formData, setFormData] = useState({
    name: '',
    description: '',
    category: 'General',
    location: '',
    country_code: '',
    welcome_message: '',
    logo_url: '',
    banner_url: '',
    is_public: true,
    join_method: 'open',
    theme_color: '#7c3aed',
    slug: ''
  });
  const [slugEdited, setSlugEdited] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);

  useEffect(() => {
    if (!slugEdited) setFormData(prev => ({ ...prev, slug: slugify(prev.name) }));
  }, [formData.name, slugEdited]);

  // Land directly in a specific ministry after a real navigation round-trip
  // (e.g. WebinarJoinPage's "Back home" after a webinar ends) — mirrors
  // MinistrySpace.tsx's ?connect=return pattern. selectedMinistry itself is
  // resolved from myMinistries by the restore effect below once it loads; this
  // just seeds selectedMinistryId/activeView, same as handleEnterMinistry.
  // Leaves any other query params (e.g. `tab`, read by MinistrySpace) in place.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const enterId = params.get('ministry');
    if (enterId) {
      setSelectedMinistryId(enterId, { replace: true });
      setActiveView('ministry-space');
      params.delete('ministry');
      const query = params.toString();
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${query ? `?${query}` : ''}`
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const is_ministry_Leader = isPartner || authIsAdmin;
  const isAdmin = profile?.role === 'admin' || profile?.role === 'super_admin';

  useEffect(() => {
    onWorkspaceChange?.(activeView === 'ministry-space' && !!selectedMinistry);
    return () => onWorkspaceChange?.(false);
  }, [activeView, selectedMinistry, onWorkspaceChange]);

  // Load user's joined & owned ministries
  const loadMyMinistries = useCallback(async () => {
    if (!user?.id) return;

    try {
      // These three lookups are independent, so fetch them together rather
      // than one after another (the Ministries tab used to wait on each round
      // trip in turn before anything could render).
      const [
        { data: memberData, error: memberError },
        { data: activeProfiles, error: activeProfileError },
        { data: ownedData },
      ] = await Promise.all([
        supabase
          .from('ministry_group_members')
          .select('*')
          .eq('user_id', user.id),
        supabase
          .from('ministry_member_profiles')
          .select('ministry_id')
          .eq('user_id', user.id)
          .eq('registration_status', 'active'),
        supabase
          .from('ministry_groups')
          .select('*')
          .or(`owner_id.eq.${user.id},leader_id.eq.${user.id}`),
      ]);

      if (memberError) throw memberError;

      const membershipMap: Record<string, MembershipInfo> = {};
      const membershipIds = new Set<string>();
      (memberData || []).forEach(m => {
        membershipIds.add(String(m.group_id));
        membershipMap[m.group_id] = {
          ministry_id: m.group_id,
          role: m.role,
          subscription_level: m.subscription_level || 1,
          is_leader: m.is_leader || false,
          joined_at: m.joined_at
        };
      });

      if (activeProfileError) throw activeProfileError;

      // Reconcile active registrations that have no ministry_group_members row.
      // memberData above already holds every row for this user, so a missing id
      // really is missing — insert directly (a concurrent duplicate is
      // tolerated) and do all of them in parallel instead of a
      // select-then-insert round-trip pair per ministry.
      const missingIds = Array.from(new Set(
        (activeProfiles || [])
          .map(p => String(p.ministry_id))
          .filter(id => !membershipIds.has(id))
      ));
      await Promise.all(missingIds.map(async (id) => {
        const { error: insertError } = await supabase.from('ministry_group_members').insert({
          ministry_id: id,
          group_id: id,
          user_id: user.id,
          role: 'member',
          is_leader: false,
          joined_at: new Date().toISOString(),
        });
        if (insertError && !/duplicate|already exists|unique/i.test(insertError.message || '')) {
          console.warn('Unable to reconcile active ministry membership:', insertError.message);
        }
      }));
      missingIds.forEach(id => {
        membershipMap[id] = {
          ministry_id: id,
          role: 'member',
          subscription_level: 1,
          is_leader: false,
          joined_at: new Date().toISOString(),
        };
        membershipIds.add(id);
      });

      setMemberships(membershipMap);

      let allMinistries: Ministry[] = [];
      if (membershipIds.size > 0) {
        const { data: ministryData, error: ministryError } = await supabase
          .from('ministry_groups')
          .select('*')
          .in('id', Array.from(membershipIds));

        if (ministryError) throw ministryError;
        allMinistries = ministryData || [];
      }

      if (ownedData) {
        ownedData.forEach(m => {
          if (!allMinistries.find(c => c.id === m.id)) {
            allMinistries.push(m);
            membershipMap[m.id] = {
              ministry_id: m.id,
              role: 'admin',
              subscription_level: 2,
              is_leader: true,
              joined_at: m.created_at
            };
          }
        });
        setMemberships(membershipMap);
      }

      setMyMinistries(allMinistries);
    } catch (err: any) {
      console.error('Error loading my ministries:', err);
    }
  }, [user?.id]);

  useEffect(() => {
    if (!authInitialized) return;
    const loadData = async () => {
      setLoading(true);
      await loadMyMinistries();
      setLoading(false);
    };
    loadData();
  }, [loadMyMinistries, authInitialized]);

  // Public ministries for the "Discover" list. Independent of the member's own
  // list, so it never delays that from rendering; failure just hides Discover.
  useEffect(() => {
    if (!authInitialized || !user?.id) return;
    let active = true;
    (async () => {
      setDirectoryLoading(true);
      try {
        const enabled = await isMinistryDiscoverEnabled();
        if (!active) return;
        setDiscoverEnabled(enabled);
        if (!enabled) {
          setDirectory([]);
          return;
        }
        const { data, error } = await supabase
          .from('ministry_directory')
          .select('id, name, description, category, location, logo_url, banner_url, theme_color, member_count, slug, join_method')
          .order('member_count', { ascending: false })
          .limit(50);
        if (error) throw error;
        if (active) setDirectory((data || []) as DirectoryMinistry[]);
      } catch (err) {
        console.warn('Unable to load ministry directory:', err);
        if (active) setDirectory([]);
      } finally {
        if (active) setDirectoryLoading(false);
      }
    })();
    return () => { active = false; };
  }, [authInitialized, user?.id]);

  const handleInviteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const path = parseInviteToJoinPath(inviteInput);
    if (!path) {
      toast({
        title: t('ministriesHub', 'inviteNotRecognisedTitle', "We couldn't read that invite"),
        description: t('ministriesHub', 'inviteNotRecognisedDesc', 'Paste the full join link your ministry shared, or its web address. Your ministry leader can find it under Registration settings.'),
        variant: 'destructive',
      });
      return;
    }
    navigate(path);
  };

  // Deep links handler
  useEffect(() => {
    if (loading || selectedMinistry) return;
    const dl = peekDeepLink();
    if (!dl?.id) return;

    (async () => {
      try {
        let targetMinistryId: string | null = null;
        if (dl.type === 'ministry-videos') {
          const { data: video } = await supabase.from('ministry_video_messages').select('ministry_id').eq('id', dl.id).maybeSingle();
          targetMinistryId = video?.ministry_id || null;
        } else if (dl.type === 'ministry-devotional') {
          const { data: dev } = await supabase.from('ministry_devotionals').select('ministry_id').eq('id', dl.id).maybeSingle();
          targetMinistryId = dev?.ministry_id || null;
        } else if (dl.type === 'ministry-prayer') {
          const { data: prayer } = await supabase.from('ministry_prayer_requests').select('ministry_id').eq('id', dl.id).maybeSingle();
          targetMinistryId = prayer?.ministry_id || null;
        } else if (dl.type === 'ministry-stream-devotional') {
          // A shared Rekindle devotional joined through this ministry: the
          // join page saved the ministry alongside it.
          targetMinistryId = dl.extra || null;
        } else if (dl.type === 'small-group' || dl.type === 'messages') {
          const { data: sg } = await supabase.from('small_groups').select('ministry_id').eq('id', dl.id).maybeSingle();
          targetMinistryId = sg?.ministry_id || (dl.type === 'small-group' ? dl.extra : null) || null;
        }

        if (!targetMinistryId) return;

        const known = myMinistries.find(m => m.id === targetMinistryId);
        if (known) {
          handleEnterMinistry(known);
          return;
        }
        const { data: ministry } = await supabase.from('ministry_groups').select('*').eq('id', targetMinistryId).maybeSingle();
        if (ministry) {
          handleEnterMinistry(ministry);
          return;
        }
        // Not a member, so the ministry itself isn't readable: send a shared
        // devotional's reader to the ministry's join page, carrying the
        // devotional so it opens once they've joined.
        // Only once per devotional, so someone still waiting on approval
        // isn't sent back to the join page every time they come home.
        if (dl.type === 'ministry-devotional') {
          consumeDeepLink('ministry-devotional');
          const onceKey = `rk_join_redirect_${dl.id}`;
          if (sessionStorage.getItem(onceKey)) return;
          const { data: slug } = await supabase.rpc('get_ministry_join_slug', { mid: targetMinistryId });
          if (typeof slug === 'string' && slug) {
            sessionStorage.setItem(onceKey, '1');
            navigate(`/join/${encodeURIComponent(slug)}?devotional=${encodeURIComponent(dl.id)}`);
          }
        }
      } catch (err) {
        console.error('Error resolving shared link:', err);
      }
    })();
  }, [loading]);

  const uploadMinistryImage = async (
    file: File,
    bucket: 'channel-logos' | 'channel-featured'
  ): Promise<string> => {
    const fileExt = file.name.split('.').pop();
    const fileName = `ministry-${user?.id || 'temp'}-${Date.now()}.${fileExt}`;
    const { error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(fileName, file, { upsert: true });
    if (uploadError) throw uploadError;
    const { data: { publicUrl } } = supabase.storage.from(bucket).getPublicUrl(fileName);
    return publicUrl;
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingLogo(true);
    try {
      const url = await uploadMinistryImage(file, 'channel-logos');
      setFormData(prev => ({ ...prev, logo_url: url }));
      toast({ title: t('ministriesHub', 'logoUploaded', 'Logo uploaded') });
    } catch (err: any) {
      toast({ title: t('ministriesHub', 'uploadFailed', 'Upload failed'), description: err.message, variant: 'destructive' });
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleBannerUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingBanner(true);
    try {
      const url = await uploadMinistryImage(file, 'channel-featured');
      setFormData(prev => ({ ...prev, banner_url: url }));
      toast({ title: t('ministriesHub', 'featuredImageUploaded', 'Featured image uploaded') });
    } catch (err: any) {
      toast({ title: t('ministriesHub', 'uploadFailed', 'Upload failed'), description: err.message, variant: 'destructive' });
    } finally {
      setUploadingBanner(false);
    }
  };

  const handleCreateMinistry = async () => {
    if (!formData.name.trim()) {
      toast({ title: t('ministriesHub', 'error', 'Error'), description: t('ministriesHub', 'ministryNameRequired', 'Ministry name is required'), variant: 'destructive' });
      return;
    }

    const slug = slugify(formData.slug || formData.name);
    if (!/^[a-z0-9-]{3,40}$/.test(slug)) {
      toast({ title: t('ministriesHub', 'error', 'Error'), description: t('ministriesHub', 'handleInvalid', 'Web address must be 3–40 letters, numbers or hyphens.'), variant: 'destructive' });
      return;
    }
    if (RESERVED_HANDLES.has(slug)) {
      toast({ title: t('ministriesHub', 'error', 'Error'), description: t('ministriesHub', 'handleReserved', 'That web address is reserved. Please choose another.'), variant: 'destructive' });
      return;
    }

    setCreating(true);
    try {
      const inviteCode = Math.random().toString(36).substring(2, 10).toUpperCase();

      const { data, error } = await supabase
        .from('ministry_groups')
        .insert({
          name: formData.name.trim(),
          description: formData.description.trim(),
          category: formData.category,
          location: formData.location.trim(),
          country_code: formData.country_code || null,
          welcome_message: formData.welcome_message.trim(),
          logo_url: formData.logo_url.trim() || null,
          banner_url: formData.banner_url.trim() || null,
          is_public: formData.is_public,
          join_method: formData.join_method,
          theme_color: formData.theme_color,
          slug,
          invite_code: inviteCode,
          owner_id: user?.id,
          leader_id: user?.id,
          member_count: 1,
          is_active: true,
          settings: { allow_broadcasts: true, public_join: formData.join_method === 'open' }
        })
        .select()
        .single();

      if (error) throw error;

      await supabase
        .from('ministry_group_members')
        .insert({
          ministry_id: data.id,
          group_id: data.id,
          user_id: user?.id,
          role: 'admin',
          is_leader: true,
          joined_at: new Date().toISOString()
        });

      toast({ title: t('ministriesHub', 'success', 'Success'), description: t('ministriesHub', 'ministryCreated', 'Ministry created successfully!') });
      setShowCreateModal(false);
      setFormData({
        name: '',
        description: '',
        category: 'General',
        location: '',
        country_code: '',
        welcome_message: '',
        logo_url: '',
        banner_url: '',
        is_public: true,
        join_method: 'open',
        theme_color: '#7c3aed',
        slug: ''
      });
      setSlugEdited(false);
      loadMyMinistries();
    } catch (err: any) {
      const taken = /uniq_ministry_groups_slug|duplicate key/i.test(err?.message || '');
      toast({
        title: t('ministriesHub', 'error', 'Error'),
        description: taken ? t('ministriesHub', 'handleTaken', 'That web address is already taken. Please choose another.') : err.message,
        variant: 'destructive',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleEnterMinistry = (ministry: Ministry) => {
    setSelectedMinistry(ministry);
    setActiveView('ministry-space');
    setSelectedMinistryId(ministry.id, { replace: true });
  };

  const handleExitMinistry = () => {
    setSelectedMinistry(null);
    setActiveView('my-ministries');
    setSelectedMinistryId('', { replace: true });
  };

  // MinistrySpace holds `ministry` as a plain prop and has no way to update it
  // itself — a settings save (slug, name, branding, …) writes to the DB fine,
  // but without this the on-screen value never changes until the ministry is
  // exited and re-entered. Refreshes both the active snapshot and its entry
  // in the list so re-entering later shows the same fresh data too.
  const handleMinistryUpdate = useCallback((updated: Record<string, unknown>) => {
    setSelectedMinistry(prev => (prev ? { ...prev, ...updated } as Ministry : prev));
    setMyMinistries(prev => prev.map(m => (m.id === updated.id ? { ...m, ...updated } : m)));
  }, []);

  useEffect(() => {
    if (loading || activeView !== 'ministry-space' || selectedMinistry || !selectedMinistryId) return;
    const found = myMinistries.find(m => m.id === selectedMinistryId);
    if (found) {
      setSelectedMinistry(found);
    } else {
      handleExitMinistry();
    }
  }, [loading, activeView, selectedMinistry, selectedMinistryId, myMinistries]);



  if (activeView === 'ministry-space' && selectedMinistry) {
    const membership = memberships[selectedMinistry.id];
    return (
      <Suspense
        fallback={
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
          </div>
        }
      >
        <MinistrySpace
          ministry={selectedMinistry}
          membership={membership}
          onExit={handleExitMinistry}
          onMinistryUpdate={handleMinistryUpdate}
        />
      </Suspense>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
      </div>
    );
  }

  const firstName = (profile?.full_name || '').trim().split(' ')[0];
  const hour = new Date().getHours();
  const greeting = hour < 12
    ? t('ministriesHub', 'goodMorning', 'Good morning')
    : hour < 18
      ? t('ministriesHub', 'goodAfternoon', 'Good afternoon')
      : t('ministriesHub', 'goodEvening', 'Good evening');
  const welcomeVerse = WELCOME_VERSES[Math.floor(Date.now() / 86_400_000) % WELCOME_VERSES.length];

  // Discover: public ministries the member isn't already in. Invite-only
  // ministries need a code from their leader, so they're left out here.
  const myMinistryIds = new Set(myMinistries.map(m => m.id));
  const searchTerm = directorySearch.trim().toLowerCase();
  const discoverList = directory.filter(m =>
    !!m.slug &&
    !myMinistryIds.has(m.id) &&
    m.join_method !== 'invite' &&
    (!searchTerm || [m.name, m.category, m.location].some(v => (v || '').toLowerCase().includes(searchTerm)))
  );
  const hasDiscoverable = directory.some(m => !!m.slug && !myMinistryIds.has(m.id) && m.join_method !== 'invite');

  return (
    <div className="space-y-6">
      {/* Welcome hero — compact */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-violet-600 via-indigo-600 to-blue-600 p-5 sm:p-7 text-white shadow-lg shadow-indigo-500/20">
        <div className="pointer-events-none absolute -right-24 -top-28 h-64 w-64 rounded-full bg-white/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 -left-20 h-64 w-64 rounded-full bg-fuchsia-400/20 blur-3xl" />
        <div className="relative mx-auto max-w-2xl flex flex-col items-center text-center">
          <p className="text-sm font-medium text-white/80">
            {greeting}{firstName ? `, ${firstName}` : ''} 👋
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight">
            {t('ministriesHub', 'heroTitle', 'Welcome to your faith community')}
          </h1>
          <p className="mt-2 text-white/85">
            {t('ministriesHub', 'heroSubtitle', 'Discover ministries, grow together, and stay connected wherever you are.')}
          </p>

          <div className="mt-4 flex items-start gap-2.5 rounded-2xl bg-white/10 p-3.5 ring-1 ring-white/15 backdrop-blur-sm">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-amber-200" />
            <p className="text-sm italic text-white/90">{welcomeVerse}</p>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            {(is_ministry_Leader || isAdmin) && (
              <Button
                variant="outline"
                className="border-white/40 bg-white/10 text-white hover:bg-white/20 hover:text-white"
                onClick={() => setShowCreateModal(true)}
              >
                <Plus className="h-4 w-4 mr-2" />
                {t('ministriesHub', 'createMinistry', 'Create Ministry')}
              </Button>
            )}
            <Button
              variant="outline"
              className="border-white/40 bg-white/10 text-white hover:bg-white/20 hover:text-white"
              onClick={() => navigate('/guide')}
            >
              <ScrollText className="h-4 w-4 mr-2" />
              {t('ministriesHub', 'rekindleGuide', 'The Rekindle Guide')}
            </Button>
            <Button
              variant="outline"
              className="border-white/40 bg-white/10 text-white hover:bg-white/20 hover:text-white"
              onClick={() => navigate('/faq')}
            >
              <HelpCircle className="h-4 w-4 mr-2" />
              {t('ministriesHub', 'helpFaq', 'Help & FAQ')}
            </Button>
          </div>

          <div className="mt-5 flex flex-wrap justify-center gap-x-6 gap-y-1.5 text-sm text-white/85">
            <span className="flex items-center gap-1.5">
              <Heart className="h-4 w-4" />
              {t('ministriesHub', 'statYourMinistries', '{count} your ministries').replace('{count}', String(myMinistries.length))}
            </span>
          </div>
        </div>
      </div>

      {/* Your Ministries grid */}
      <div className="space-y-4">
        {myMinistries.length === 0 ? (
          <Card className="p-8 text-center">
            <Heart className="h-12 w-12 mx-auto text-gray-400 mb-4" />
            <h3 className="text-lg font-semibold text-gray-700 mb-2">{t('ministriesHub', 'noMinistriesYet', 'No Ministries Yet')}</h3>
            <p className="text-gray-500 mb-4">{t('ministriesHub', 'joinToConnect', 'Join a ministry to connect with a faith community')}</p>
            <p className="text-sm text-gray-500">
              {discoverEnabled
                ? t('ministriesHub', 'findBelowHint', 'Have an invite link? Paste it below, or discover a public ministry.')
                : t('ministriesHub', 'findBelowHintInviteOnly', 'Have an invite link? Paste it below.')}
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {myMinistries.map(ministry => {
              const membership = memberships[ministry.id];
              const color = ministry.theme_color || '#7c3aed';
              return (
                <Card
                  key={ministry.id}
                  className="group overflow-hidden border-gray-200/70 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl cursor-pointer"
                  onClick={() => handleEnterMinistry(ministry)}
                >
                  <div
                    className="relative h-16 overflow-hidden"
                    style={ministry.banner_url
                      ? { backgroundImage: `url(${ministry.banner_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                      : { background: `linear-gradient(135deg, ${color} 0%, ${color}99 100%)` }
                    }
                  >
                    <div className="pointer-events-none absolute -right-6 -top-8 h-24 w-24 rounded-full bg-white/15 blur-2xl" />
                  </div>
                  <CardContent className="p-4 -mt-5 relative">
                    <div className="flex items-start justify-between">
                      <div className="w-12 h-12 rounded-lg bg-white shadow flex items-center justify-center border">
                        {ministry.logo_url ? (
                          <img src={ministry.logo_url} alt={ministry.name} className="w-10 h-10 rounded object-cover" />
                        ) : (
                          <Building2 className="h-6 w-6 text-purple-600" />
                        )}
                      </div>

                      <Badge className={
                        membership?.is_leader ? 'bg-amber-500' :
                        membership?.role === 'admin' ? 'bg-purple-600' :
                        membership?.subscription_level === 2 ? 'bg-blue-600' :
                        'bg-gray-500'
                      }>
                        {membership?.is_leader ? (
                          <><Crown className="h-3 w-3 mr-1" />{t('ministriesHub', 'roleLeader', 'Leader')}</>
                        ) : membership?.role === 'admin' ? (
                          <><Shield className="h-3 w-3 mr-1" />{t('ministriesHub', 'roleAdmin', 'Admin')}</>
                        ) : membership?.subscription_level === 2 ? (
                          t('ministriesHub', 'rolePremium', 'Premium')
                        ) : (
                          t('ministriesHub', 'roleMember', 'Member')
                        )}
                      </Badge>
                    </div>

                    <h3 className="font-bold text-lg mt-3">{ministry.name}</h3>
                    {ministry.description && (
                      <p className="text-sm text-gray-500 line-clamp-2 mt-1">{ministry.description}</p>
                    )}
                    <p className="text-sm text-gray-500 flex items-center gap-1 mt-2">
                      <Users className="h-4 w-4" />
                      {t('ministriesHub', 'membersCount', '{count} members').replace('{count}', String(ministry.member_count || 0))}
                    </p>

                    <Button className="w-full mt-4 bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm transition-transform hover:scale-105 hover:text-white rounded-xl" size="sm">
                      {t('ministriesHub', 'enterMinistry', 'Enter Ministry')}
                      <ChevronRight className="h-4 w-4 ml-2" />
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* Find a ministry: invite link + public directory */}
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Compass className="h-5 w-5 text-purple-600" />
          <h2 className="text-lg font-semibold">{t('ministriesHub', 'findAMinistry', 'Find a ministry')}</h2>
        </div>

        <Card>
          <CardContent className="p-4">
            <form onSubmit={handleInviteSubmit} className="space-y-2">
              <Label htmlFor="ministry-invite-link">{t('ministriesHub', 'inviteLinkLabel', 'Have an invite link?')}</Label>
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <Link2 className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <Input
                    id="ministry-invite-link"
                    value={inviteInput}
                    onChange={(e) => setInviteInput(e.target.value)}
                    placeholder={t('ministriesHub', 'inviteLinkPlaceholder', 'Paste the join link or web address')}
                    className="pl-9"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                </div>
                <Button type="submit" disabled={!inviteInput.trim()}>
                  {t('ministriesHub', 'continueToJoin', 'Continue')}
                  <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              </div>
              <p className="text-xs text-gray-500">
                {t('ministriesHub', 'inviteLinkHelper', 'Use the link or QR code your ministry shared with you.')}
              </p>
            </form>
          </CardContent>
        </Card>

        {discoverEnabled && (directoryLoading || hasDiscoverable) && (
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center justify-between gap-3 sm:justify-start">
                <h3 id="discover-ministries-title" className="font-semibold text-gray-800">{t('ministriesHub', 'discoverTitle', 'Discover public ministries')}</h3>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500">
                    {showDiscover ? t('ministriesHub', 'discoverShown', 'Shown') : t('ministriesHub', 'discoverHidden', 'Hidden')}
                  </span>
                  <Switch
                    checked={showDiscover}
                    onCheckedChange={toggleShowDiscover}
                    aria-labelledby="discover-ministries-title"
                  />
                </div>
              </div>
              {showDiscover && hasDiscoverable && (
                <div className="relative sm:w-64">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <Input
                    value={directorySearch}
                    onChange={(e) => setDirectorySearch(e.target.value)}
                    placeholder={t('ministriesHub', 'discoverSearchPlaceholder', 'Search by name, category or place')}
                    className="pl-9"
                    aria-label={t('ministriesHub', 'discoverSearchPlaceholder', 'Search by name, category or place')}
                  />
                </div>
              )}
            </div>

            {!showDiscover ? (
              <p className="text-sm text-gray-500">{t('ministriesHub', 'discoverOffHint', 'Switch this on to browse public ministries you can join.')}</p>
            ) : directoryLoading ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="h-6 w-6 animate-spin text-purple-600" />
              </div>
            ) : discoverList.length === 0 ? (
              <p className="text-sm text-gray-500">{t('ministriesHub', 'discoverNoMatches', 'No ministries match your search.')}</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {discoverList.map(m => {
                  const color = m.theme_color || '#7c3aed';
                  return (
                    <Card
                      key={m.id}
                      className="group overflow-hidden border-gray-200/70 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg cursor-pointer"
                      onClick={() => navigate(`/join/${encodeURIComponent(m.slug as string)}`)}
                    >
                      <div
                        className="h-10"
                        style={m.banner_url
                          ? { backgroundImage: `url(${m.banner_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                          : { background: `linear-gradient(135deg, ${color} 0%, ${color}99 100%)` }
                        }
                      />
                      <CardContent className="p-4 -mt-4 relative">
                        <div className="w-10 h-10 rounded-lg bg-white shadow flex items-center justify-center border">
                          {m.logo_url ? (
                            <img src={m.logo_url} alt={m.name} className="w-8 h-8 rounded object-cover" />
                          ) : (
                            <Building2 className="h-5 w-5 text-purple-600" />
                          )}
                        </div>
                        <h4 className="font-semibold mt-2">{m.name}</h4>
                        {m.description && (
                          <p className="text-sm text-gray-500 line-clamp-2 mt-1">{m.description}</p>
                        )}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-gray-500">
                          {m.category && <Badge variant="secondary">{m.category}</Badge>}
                          {m.location && (
                            <span className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{m.location}</span>
                          )}
                          <span className="flex items-center gap-1">
                            <Users className="h-3.5 w-3.5" />
                            {t('ministriesHub', 'membersCount', '{count} members').replace('{count}', String(m.member_count || 0))}
                          </span>
                        </div>
                        <Button variant="outline" size="sm" className="w-full mt-3">
                          {t('ministriesHub', 'viewAndJoin', 'View & join')}
                          <ChevronRight className="h-4 w-4 ml-1" />
                        </Button>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Ministry Modal */}
      <Dialog open={showCreateModal} onOpenChange={setShowCreateModal}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-purple-600" />
              {t('ministriesHub', 'createNewMinistry', 'Create New Ministry')}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>{t('ministriesHub', 'ministryNameLabel', 'Ministry Name *')}</Label>
              <Input
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder={t('ministriesHub', 'ministryNamePlaceholder', 'e.g., Grace Community Church')}
              />
            </div>

            <div>
              <Label>{t('ministriesHub', 'webAddressLabel', 'Web Address (White Label)')}</Label>
              <div className="flex items-center gap-2 mt-1">
                <Input
                  value={formData.slug}
                  onChange={(e) => { setSlugEdited(true); setFormData({ ...formData, slug: slugify(e.target.value) }); }}
                  placeholder={t('ministriesHub', 'webAddressPlaceholder', 'grace')}
                  className="flex-1"
                />
                <span className="text-sm text-gray-500 whitespace-nowrap">.{MINISTRY_DOMAIN}</span>
              </div>
              <p className="text-xs text-gray-500 mt-1">
                {t('ministriesHub', 'webAddressHelper', 'Your ministry will live at')}{' '}
                <span className="font-mono text-purple-600">{(formData.slug || slugify(formData.name)) || 'your-church'}.{MINISTRY_DOMAIN}</span>. {t('ministriesHub', 'webAddressHelper2', 'You can connect your own custom domain later.')}
              </p>
            </div>
            <div>
              <Label>{t('ministriesHub', 'descriptionLabel', 'Description')}</Label>
              <Textarea
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                placeholder={t('ministriesHub', 'descriptionPlaceholder', 'Tell people about your ministry...')}
                rows={3}
              />
            </div>

            <div>
              <Label>{t('ministriesHub', 'ministryLogoLabel', 'Ministry Logo')}</Label>
              <div className="flex items-center gap-3 mt-1">
                {formData.logo_url ? (
                  <img src={formData.logo_url} alt={t('ministriesHub', 'logoPreviewAlt', 'Logo preview')} className="w-14 h-14 rounded-lg object-cover border" />
                ) : (
                  <div className="w-14 h-14 rounded-lg border flex items-center justify-center bg-gray-50 flex-shrink-0">
                    <ImageIcon className="h-5 w-5 text-gray-300" />
                  </div>
                )}
                <div className="flex-1 space-y-2">
                  <Input
                    value={formData.logo_url}
                    onChange={(e) => setFormData({ ...formData, logo_url: e.target.value })}
                    placeholder={t('ministriesHub', 'pasteImageUrl', 'Paste image URL…')}
                  />
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-purple-600 cursor-pointer hover:text-purple-700">
                    {uploadingLogo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                    {uploadingLogo ? t('ministriesHub', 'uploading', 'Uploading…') : t('ministriesHub', 'uploadFile', 'Upload file')}
                    <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} disabled={uploadingLogo} />
                  </label>
                </div>
              </div>
            </div>

            <div>
              <Label>{t('ministriesHub', 'featuredImageLabel', 'Featured Image')}</Label>
              <div className="mt-1 space-y-2">
                {formData.banner_url ? (
                  <img src={formData.banner_url} alt={t('ministriesHub', 'featuredPreviewAlt', 'Featured preview')} className="w-full h-28 rounded-lg object-cover border" />
                ) : (
                  <div className="w-full h-28 rounded-lg border flex items-center justify-center bg-gray-50">
                    <ImageIcon className="h-6 w-6 text-gray-300" />
                  </div>
                )}
                <Input
                  value={formData.banner_url}
                  onChange={(e) => setFormData({ ...formData, banner_url: e.target.value })}
                  placeholder={t('ministriesHub', 'pasteImageUrl', 'Paste image URL…')}
                />
                <label className="inline-flex items-center gap-2 text-xs font-medium text-purple-600 cursor-pointer hover:text-purple-700">
                  {uploadingBanner ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  {uploadingBanner ? t('ministriesHub', 'uploading', 'Uploading…') : t('ministriesHub', 'uploadFile', 'Upload file')}
                  <input type="file" accept="image/*" className="hidden" onChange={handleBannerUpload} disabled={uploadingBanner} />
                </label>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>{t('ministriesHub', 'categoryLabel', 'Category')}</Label>
                <Select
                  value={formData.category}
                  onValueChange={(v) => setFormData({ ...formData, category: v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MINISTRY_CATEGORIES.map(cat => (
                      <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t('ministriesHub', 'locationLabel', 'Location')}</Label>
                <Input
                  value={formData.location}
                  onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                  placeholder={t('ministriesHub', 'locationPlaceholder', 'City, Country')}
                />
              </div>
            </div>
            <div>
              <Label>{t('ministriesHub', 'countryLabel', 'Country')}</Label>
              <Select
                value={formData.country_code || undefined}
                onValueChange={(value) => setFormData({ ...formData, country_code: value })}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t('ministriesHub', 'selectCountry', 'Select country')} />
                </SelectTrigger>
                <SelectContent>
                  {COUNTRY_OPTIONS.map((c) => (
                    <SelectItem key={c.code} value={c.code}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-gray-500 mt-1">
                {t('ministriesHub', 'countryHelper', 'Used for region-specific features. Choose United Kingdom to enable Gift Aid.')}
              </p>
            </div>
            <div>
              <Label>{t('ministriesHub', 'welcomeMessageLabel', 'Welcome Message')}</Label>
              <Textarea
                value={formData.welcome_message}
                onChange={(e) => setFormData({ ...formData, welcome_message: e.target.value })}
                placeholder={t('ministriesHub', 'welcomeMessagePlaceholder', 'Welcome message for new members...')}
                rows={2}
              />
            </div>
            <div>
              <Label>{t('ministriesHub', 'themeColorLabel', 'Theme Color')}</Label>
              <div className="flex gap-2 mt-2">
                {['#7c3aed', '#2563eb', '#059669', '#dc2626', '#ea580c', '#0891b2'].map(color => (
                  <button
                    key={color}
                    className={`w-8 h-8 rounded-full border-2 ${formData.theme_color === color ? 'border-gray-900' : 'border-transparent'}`}
                    style={{ backgroundColor: color }}
                    onClick={() => setFormData({ ...formData, theme_color: color })}
                  />
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
              <div>
                <Label>{t('ministriesHub', 'publicMinistryLabel', 'Public Ministry')}</Label>
                <p className="text-xs text-gray-500">{t('ministriesHub', 'anyoneCanDiscover', 'Anyone can discover and join')}</p>
              </div>
              <Switch
                checked={formData.is_public}
                onCheckedChange={(v) => setFormData({ ...formData, is_public: v })}
              />
            </div>
            <div>
              <Label>{t('ministriesHub', 'joinMethodLabel', 'Join Method')}</Label>
              <Select
                value={formData.join_method}
                onValueChange={(v) => setFormData({ ...formData, join_method: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="open">{t('ministriesHub', 'joinMethodOpen', 'Open - Anyone can join')}</SelectItem>
                  <SelectItem value="approval">{t('ministriesHub', 'joinMethodApproval', 'Approval Required')}</SelectItem>
                  <SelectItem value="invite">{t('ministriesHub', 'joinMethodInvite', 'Invite Only')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateModal(false)}>{t('ministriesHub', 'cancel', 'Cancel')}</Button>
            <Button onClick={handleCreateMinistry} disabled={creating}>
              {creating ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              {t('ministriesHub', 'createMinistry', 'Create Ministry')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default MinistriesHub;
