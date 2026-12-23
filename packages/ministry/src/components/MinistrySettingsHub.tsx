import React, { useState, useEffect, lazy, Suspense } from 'react';
import { useViewHistory } from '@rekindle/features/hooks/useViewHistory';
import { Card, CardContent, CardHeader, CardTitle } from '@rekindle/ui/card';
import { Button } from '@rekindle/ui/button';
import { Input } from '@rekindle/ui/input';
import { Textarea } from '@rekindle/ui/textarea';
import { Label } from '@rekindle/ui/label';
import { Switch } from '@rekindle/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@rekindle/ui/select';
import { supabase } from '@rekindle/supabase';
import { toast } from '@rekindle/ui/use-toast';
import { COUNTRY_OPTIONS, detectUkFromText, isUkCountryCode } from '../giftAid';
import { useLanguage } from '@rekindle/features/LanguageContext';
import { buildJoinUrl } from '@rekindle/features/qrCode';
import {
  Settings, Palette, Shield, Loader2, Save, Link as LinkIcon, Image, Upload
} from 'lucide-react';

// Section Components
import { MinistryOverviewDashboard } from './MinistryOverviewDashboard';
import { MinistryMemberMenuSettings } from './MinistryMemberMenuSettings';
import { MinistryNewPeople } from './MinistryNewPeople';
import { normalizeSettingsSection, SECTIONS, toolsForSection, type SettingsSectionId } from './ministrySettingsSections';
import { isMeetingsWorkspace } from './meetingsWorkspace';
import { SwitchToMeetingsOnlyCard } from './SwitchToMeetingsOnlyCard';

// Each settings section's managers are their own chunks, fetched when that
// section is opened. They used to all ship in one ~490 KB file that had to
// download before the Settings tab could show anything. Overview (the
// default section) stays in this file so the tab's first view needs no
// extra round trip.
const MinistryRegistrationSettings = lazy(() => import('./MinistryRegistrationSettings').then((m) => ({ default: m.MinistryRegistrationSettings })));
const MinistryMembersManager = lazy(() => import('./MinistryMembersManager').then((m) => ({ default: m.MinistryMembersManager })));
const MinistrySmallGroupsManager = lazy(() => import('./MinistrySmallGroupsManager').then((m) => ({ default: m.MinistrySmallGroupsManager })));
const MinistryVolunteerTeamsManager = lazy(() => import('./MinistryVolunteerTeamsManager').then((m) => ({ default: m.MinistryVolunteerTeamsManager })));
const MinistryBirthdayWishes = lazy(() => import('./MinistryBirthdayWishes').then((m) => ({ default: m.MinistryBirthdayWishes })));
const MinistryDevotionalsManager = lazy(() => import('./MinistryDevotionalsManager').then((m) => ({ default: m.MinistryDevotionalsManager })));
const MinistryPrayerLibraryManager = lazy(() => import('./MinistryPrayerLibraryManager').then((m) => ({ default: m.MinistryPrayerLibraryManager })));
const MinistryVideoMessagesManager = lazy(() => import('./MinistryVideoMessagesManager').then((m) => ({ default: m.MinistryVideoMessagesManager })));
const MinistryRulesManager = lazy(() => import('./MinistryRulesManager').then((m) => ({ default: m.MinistryRulesManager })));
const MinistryAnnouncementsManager = lazy(() => import('./MinistryAnnouncementsManager').then((m) => ({ default: m.MinistryAnnouncementsManager })));
const MinistryTestimoniesManager = lazy(() => import('./MinistryTestimoniesManager').then((m) => ({ default: m.MinistryTestimoniesManager })));
const MinistryPrayerRequestsManager = lazy(() => import('./MinistryPrayerRequestsManager').then((m) => ({ default: m.MinistryPrayerRequestsManager })));
const MinistryDonationsManager = lazy(() => import('./MinistryDonationsManager').then((m) => ({ default: m.MinistryDonationsManager })));
const MinistryEventsManager = lazy(() => import('./MinistryEventsManager').then((m) => ({ default: m.MinistryEventsManager })));
const EvangelismInbox = lazy(() => import('./EvangelismInbox').then((m) => ({ default: m.EvangelismInbox })));
const MinistryWhatsAppHub = lazy(() => import('./MinistryWhatsAppHub').then((m) => ({ default: m.MinistryWhatsAppHub })));
const MinistryPaymentSettings = lazy(() => import('./MinistryPaymentSettings').then((m) => ({ default: m.MinistryPaymentSettings })));
const MinistryGiftAidSettings = lazy(() => import('./MinistryGiftAidSettings').then((m) => ({ default: m.MinistryGiftAidSettings })));
const CustomDomainSettings = lazy(() => import('./CustomDomainSettings'));
const MinistryRegistrations = lazy(() => import('./MinistryRegistrations'));
const BillingSettings = lazy(() => import('./BillingSettings'));

const SectionFallback = () => (
  <div className="flex items-center justify-center py-12">
    <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
  </div>
);

interface Ministry {
  id: string;
  name: string;
  slug?: string;
  invite_code?: string;
  qr_code_version?: number;
  description: string;
  category: string;
  location: string;
  country_code?: string;
  theme_color: string;
  logo_url: string;
  banner_url: string;
  welcome_message: string;
  is_public: boolean;
  join_method: string;
  social_links: any;
  brand_colors: any;
  white_label_domain: string;
  settings: any;
}

// Section and tool ids live in their own small module so MinistrySpace can
// use them without pulling this lazily loaded file into its own chunk.
export { normalizeSettingsSection, SECTIONS, SECTION_TOOLS, toolsForSection } from './ministrySettingsSections';
export type { SettingsSectionId } from './ministrySettingsSections';

interface MinistrySettingsHubProps {
  ministry: Ministry;
  onUpdate: () => void;
  initialSection?: SettingsSectionId;
  activeSection?: SettingsSectionId;
  onNavigateSection?: (section: SettingsSectionId, opts?: { replace?: boolean }) => void;
  /** The open tool inside the section (see SECTION_TOOLS). */
  activeTool?: string;
  onNavigateTool?: (tool: string, opts?: { replace?: boolean }) => void;
}

export const MinistrySettingsHub: React.FC<MinistrySettingsHubProps> = ({
  ministry,
  onUpdate,
  initialSection = 'overview',
  activeSection: propActiveSection,
  onNavigateSection,
  activeTool: propActiveTool,
  onNavigateTool,
}) => {
  const { t } = useLanguage();
  const [activeSection, setActiveSection] = useViewHistory<SettingsSectionId>(
    `ministry-settings-section-${ministry.id}`,
    initialSection
  );
  // ReKindle Meetings workspace: only Profile and Plan & billing exist.
  const meetingsOnly = isMeetingsWorkspace(ministry.settings);
  const requestedSection = normalizeSettingsSection(propActiveSection || activeSection);
  const currentSection: SettingsSectionId = meetingsOnly && requestedSection !== 'profile' && requestedSection !== 'finance'
    ? 'profile'
    : requestedSection;
  // When the parent owns the view (MinistrySpace), only its history entry is
  // pushed; pushing ours too made Back take two presses per change.
  const setCurrentSection = (sec: SettingsSectionId, opts?: { replace?: boolean }) => {
    if (onNavigateSection) onNavigateSection(sec, opts);
    else setActiveSection(sec, opts);
  };

  const [ownTool, setOwnTool] = useViewHistory<string>(`ministry-settings-tool-${ministry.id}`, '');
  const tools = toolsForSection(currentSection, ministry.country_code, meetingsOnly);
  const requestedTool = propActiveTool ?? ownTool;
  const currentTool = tools.some((tool) => tool.id === requestedTool) ? requestedTool : (tools[0]?.id ?? '');
  const setCurrentTool = (tool: string, opts?: { replace?: boolean }) => {
    if (onNavigateTool) onNavigateTool(tool, opts);
    else setOwnTool(tool, opts);
  };
  /** Open a section on a given tool, as one Back step. */
  const openTool = (sec: SettingsSectionId, tool: string) => {
    if (sec !== currentSection) {
      setCurrentSection(sec);
      setCurrentTool(tool, { replace: true });
    } else {
      setCurrentTool(tool);
    }
  };

  // ── General Profile & Branding Form State ──
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [formData, setFormData] = useState({
    name: ministry.name || '',
    description: ministry.description || '',
    location: ministry.location || '',
    country_code: ministry.country_code || '',
    theme_color: ministry.theme_color || '#7c3aed',
    logo_url: ministry.logo_url || '',
    banner_url: ministry.banner_url || '',
    welcome_message: ministry.welcome_message || '',
    is_public: ministry.is_public ?? true,
    social_links: ministry.social_links || {
      website: '',
      facebook: '',
      instagram: '',
      twitter: '',
      youtube: ''
    },
    brand_colors: ministry.brand_colors || {
      primary: '#7c3aed',
      secondary: '#4f46e5',
      accent: '#f59e0b'
    },
    settings: ministry.settings || {
      allow_broadcasts: true,
      public_join: true,
      require_approval: false,
      enable_donations: true,
      enable_events: true
    }
  });

  const uploadMinistryImage = async (
    file: File,
    bucket: 'channel-logos' | 'channel-featured'
  ): Promise<string> => {
    const fileExt = file.name.split('.').pop();
    const fileName = `ministry-${ministry.id}-${Date.now()}.${fileExt}`;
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
      toast({ title: t('ministrySettingsHub', 'logoUploaded', 'Logo uploaded') });
    } catch (err: any) {
      toast({ title: t('ministrySettingsHub', 'uploadFailed', 'Upload failed'), description: err.message, variant: 'destructive' });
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
      toast({ title: t('ministrySettingsHub', 'bannerUploaded', 'Banner uploaded') });
    } catch (err: any) {
      toast({ title: t('ministrySettingsHub', 'uploadFailed', 'Upload failed'), description: err.message, variant: 'destructive' });
    } finally {
      setUploadingBanner(false);
    }
  };

  const handleSaveGeneral = async () => {
    setSavingGeneral(true);
    try {
      const { data: savedRows, error } = await supabase
        .from('ministry_groups')
        .update({
          name: formData.name,
          description: formData.description,
          location: formData.location,
          country_code: formData.country_code || null,
          theme_color: formData.theme_color,
          logo_url: formData.logo_url,
          banner_url: formData.banner_url,
          welcome_message: formData.welcome_message,
          is_public: formData.is_public,
          social_links: formData.social_links,
          brand_colors: formData.brand_colors,
          // The member menu is saved from its own tool; keep the stored
          // choice rather than this form's copy, which may predate it.
          settings: { ...formData.settings, member_menu: (ministry.settings as any)?.member_menu },
          updated_at: new Date().toISOString()
        })
        .eq('id', ministry.id)
        .select('id');

      if (error) throw error;
      // RLS turns a blocked update into zero rows with no error; say so
      // instead of claiming it saved and then showing the old values.
      if (!savedRows?.length) {
        throw new Error(t('ministrySettingsHub', 'noPermission', "You don't have permission to edit this ministry's profile. Ask the ministry owner to make the change."));
      }
      toast({ title: t('ministrySettingsHub', 'settingsSaved', 'General settings saved') });
      onUpdate();
    } catch (err: any) {
      toast({ title: t('ministrySettingsHub', 'saveFailed', 'Save failed'), description: err.message, variant: 'destructive' });
    } finally {
      setSavingGeneral(false);
    }
  };

  const colorOptions = ['#7c3aed', '#2563eb', '#059669', '#dc2626', '#ea580c', '#0891b2', '#7c2d12', '#1e3a8a'];

  return (
    <div className="space-y-6">
      {/* Main Content Area */}
      <main className="space-y-6">
        {tools.length > 1 && (
          <div
            role="group"
            aria-label={t('ministrySettingsHub', 'toolsIn', 'Tools in {section}').replace('{section}', SECTIONS.find((sec) => sec.id === currentSection)?.label ?? '')}
            className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1"
          >
            {tools.map((tool) => {
              const selected = tool.id === currentTool;
              return (
                <button
                  key={tool.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setCurrentTool(tool.id)}
                  className={`shrink-0 min-h-[40px] px-4 rounded-full border text-sm font-medium transition-colors ${
                    selected
                      ? 'bg-purple-600 border-purple-600 text-white'
                      : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {t('ministrySettingsHub', `tool_${tool.id}`, tool.label)}
                </button>
              );
            })}
          </div>
        )}
        <Suspense fallback={<SectionFallback />}>
        {/* Section 1: Overview */}
        {currentSection === 'overview' && (
          <MinistryOverviewDashboard
            ministryId={ministry.id}
            onNavigate={(navTarget) => {
              const navMap: Record<string, [SettingsSectionId, string]> = {
                devotionals: ['content', 'devotionals'],
                'prayer-library': ['content', 'prayer-library'],
                events: ['events', 'events'],
                'prayer-requests': ['messages', 'prayer-requests'],
                announcements: ['content', 'announcements'],
                testimonies: ['content', 'testimonies'],
                donations: ['finance', 'donations'],
                members: ['members', 'members'],
                'small-groups': ['members', 'small-groups'],
                volunteers: ['members', 'volunteer-teams'],
                'video-messages': ['content', 'video-messages'],
                registrations: ['members', 'registrations'],
                whatsapp: ['messages', 'whatsapp'],
                inbox: ['messages', 'evangelism-inbox'],
                birthdays: ['profile', 'birthdays'],
                rules: ['content', 'rules'],
                settings: ['profile', 'profile'],
              };
              const target = navMap[navTarget];
              if (target) openTool(target[0], target[1]);
            }}
          />
        )}

        {/* Ministry profile › Profile & branding */}
        {currentSection === 'profile' && currentTool === 'profile' && (
          <div className="space-y-6">
            {/* Profile Settings */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Settings className="h-5 w-5 text-purple-600" />
                  {t('ministrySettingsHub', 'ministryProfile', 'Ministry Profile')}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>{t('ministrySettingsHub', 'ministryName', 'Ministry Name')}</Label>
                    <Input
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label>{t('ministrySettingsHub', 'location', 'Location')}</Label>
                    <Input
                      value={formData.location}
                      onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                      placeholder={t('ministrySettingsHub', 'cityCountryPlaceholder', 'City, Country')}
                    />
                  </div>
                </div>

                <div>
                  <Label>{t('ministrySettingsHub', 'ministrySlug', 'Ministry Slug')}</Label>
                  {/* Read-only here on purpose — the editable slug (with live-availability
                      checking, collision handling and its own Save button) lives in the
                      Registration & Join Link tool, under Members. A second
                      independent editable copy here — each with its own local state and
                      its own Save button — previously let an edit made in one field get
                      silently discarded if the OTHER section's Save button was clicked
                      instead (real bug, hit in testing: edited here, saved down there,
                      this field reverted). One editable field, one Save button — this one
                      just links to it (Members › Join link & QR). */}
                  <div className="flex items-center gap-2">
                    <Input value={ministry.slug || ''} readOnly disabled className="bg-gray-50" />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => openTool('members', 'join-link')}
                    >
                      {t('ministrySettingsHub', 'changeSlug', 'Change')}
                    </Button>
                  </div>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('ministrySettingsHub', 'ministrySlugHelp', 'Used in your ministry\'s join link and QR code. Edit it in Members › Join link & QR. Changing it updates the join link everywhere; old links using the previous address will stop working.')}
                  </p>
                  {ministry.slug && (
                    <p className="text-xs text-gray-400 mt-1 break-all">
                      {buildJoinUrl(ministry.slug, ministry.invite_code || '', ministry.qr_code_version || 1)}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>{t('ministrySettingsHub', 'country', 'Country')}</Label>
                    <Select
                      value={formData.country_code || undefined}
                      onValueChange={(value) => setFormData({ ...formData, country_code: value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={t('ministrySettingsHub', 'selectCountry', 'Select country')} />
                      </SelectTrigger>
                      <SelectContent>
                        {COUNTRY_OPTIONS.map((c) => (
                          <SelectItem key={c.code} value={c.code}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {isUkCountryCode(formData.country_code) ? (
                      <p className="text-xs text-purple-600 mt-1">
                        {t('ministrySettingsHub', 'ukGiftAidEnabled', 'UK ministry — Gift Aid features can be enabled.')}
                      </p>
                    ) : !formData.country_code && detectUkFromText(formData.location) ? (
                      <p className="text-xs text-amber-600 mt-1">
                        {t('ministrySettingsHub', 'ukGiftAidHint', 'This location looks like the UK. Select “United Kingdom” to enable Gift Aid.')}
                      </p>
                    ) : (
                      <p className="text-xs text-gray-500 mt-1">
                        {t('ministrySettingsHub', 'countryRegionHint', 'Used for region-specific features (e.g. UK Gift Aid).')}
                      </p>
                    )}
                  </div>
                </div>

                <div>
                  <Label>{t('ministrySettingsHub', 'description', 'Description')}</Label>
                  <Textarea
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                    rows={3}
                  />
                </div>

                <div>
                  <Label>{t('ministrySettingsHub', 'welcomeMessage', 'Welcome Message')}</Label>
                  <Textarea
                    value={formData.welcome_message}
                    onChange={(e) => setFormData({ ...formData, welcome_message: e.target.value })}
                    placeholder={t('ministrySettingsHub', 'welcomeMessagePlaceholder', 'Message shown to new members...')}
                    rows={2}
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>{t('ministrySettingsHub', 'logo', 'Logo')}</Label>
                    <div className="flex items-center gap-3 mt-1">
                      {formData.logo_url ? (
                        <img src={formData.logo_url} alt="Logo preview" className="w-12 h-12 rounded-lg object-cover border flex-shrink-0" />
                      ) : (
                        <div className="w-12 h-12 rounded-lg border flex items-center justify-center bg-gray-50 flex-shrink-0">
                          <Image className="h-4 w-4 text-gray-300" />
                        </div>
                      )}
                      <div className="flex-1 space-y-2">
                        <Input
                          value={formData.logo_url}
                          onChange={(e) => setFormData({ ...formData, logo_url: e.target.value })}
                          placeholder="https://..."
                        />
                        <label className="inline-flex items-center gap-2 text-xs font-medium text-purple-600 cursor-pointer hover:text-purple-700">
                          {uploadingLogo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                          {uploadingLogo ? t('ministrySettingsHub', 'uploading', 'Uploading…') : t('ministrySettingsHub', 'uploadFile', 'Upload file')}
                          <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} disabled={uploadingLogo} />
                        </label>
                      </div>
                    </div>
                  </div>
                  <div>
                    <Label>{t('ministrySettingsHub', 'banner', 'Banner')}</Label>
                    <div className="mt-1 space-y-2">
                      {formData.banner_url ? (
                        <img src={formData.banner_url} alt="Banner preview" className="w-full h-20 rounded-lg object-cover border" />
                      ) : (
                        <div className="w-full h-20 rounded-lg border flex items-center justify-center bg-gray-50">
                          <Image className="h-5 w-5 text-gray-300" />
                        </div>
                      )}
                      <Input
                        value={formData.banner_url}
                        onChange={(e) => setFormData({ ...formData, banner_url: e.target.value })}
                        placeholder="https://..."
                      />
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-purple-600 cursor-pointer hover:text-purple-700">
                        {uploadingBanner ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                        {uploadingBanner ? t('ministrySettingsHub', 'uploading', 'Uploading…') : t('ministrySettingsHub', 'uploadFile', 'Upload file')}
                        <input type="file" accept="image/*" className="hidden" onChange={handleBannerUpload} disabled={uploadingBanner} />
                      </label>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Branding */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Palette className="h-5 w-5 text-purple-600" />
                  {t('ministrySettingsHub', 'brandingColors', 'Branding & Colors')}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label>{t('ministrySettingsHub', 'themeColor', 'Theme Color')}</Label>
                  <div className="flex gap-2 mt-2">
                    {colorOptions.map(color => (
                      <button
                        key={color}
                        className={`w-10 h-10 rounded-full border-2 transition-all ${
                          formData.theme_color === color ? 'border-gray-900 scale-110' : 'border-transparent'
                        }`}
                        style={{ backgroundColor: color }}
                        onClick={() => setFormData({ ...formData, theme_color: color })}
                      />
                    ))}
                    <Input
                      type="color"
                      value={formData.theme_color}
                      onChange={(e) => setFormData({ ...formData, theme_color: e.target.value })}
                      className="w-10 h-10 p-1 cursor-pointer"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <Label>{t('ministrySettingsHub', 'primaryColor', 'Primary Color')}</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.brand_colors.primary}
                        onChange={(e) => setFormData({
                          ...formData,
                          brand_colors: { ...formData.brand_colors, primary: e.target.value }
                        })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.brand_colors.primary}
                        onChange={(e) => setFormData({
                          ...formData,
                          brand_colors: { ...formData.brand_colors, primary: e.target.value }
                        })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div>
                    <Label>{t('ministrySettingsHub', 'secondaryColor', 'Secondary Color')}</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.brand_colors.secondary}
                        onChange={(e) => setFormData({
                          ...formData,
                          brand_colors: { ...formData.brand_colors, secondary: e.target.value }
                        })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.brand_colors.secondary}
                        onChange={(e) => setFormData({
                          ...formData,
                          brand_colors: { ...formData.brand_colors, secondary: e.target.value }
                        })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div>
                    <Label>{t('ministrySettingsHub', 'accentColor', 'Accent Color')}</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.brand_colors.accent}
                        onChange={(e) => setFormData({
                          ...formData,
                          brand_colors: { ...formData.brand_colors, accent: e.target.value }
                        })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.brand_colors.accent}
                        onChange={(e) => setFormData({
                          ...formData,
                          brand_colors: { ...formData.brand_colors, accent: e.target.value }
                        })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <Label>{t('ministrySettingsHub', 'customDomain', 'Custom Domain (White Label)')}</Label>
                  {/* This used to be a free-text input that wrote white_label_domain
                      directly — no validation, no Cloudflare provisioning, nothing
                      reading it back except its own placeholder text ("Contact support
                      to configure custom domains"). The REAL custom-domain flow
                      (provision -> DNS records -> verify -> live) is the Custom domain
                      card below, which reads/writes this same column through Cloudflare.
                      Two editors on one column produced exactly the bad state you'd
                      expect: a live ministry had white_label_domain silently set to its
                      own rekindlebc.com subdomain — not a real custom domain — with no
                      Cloudflare hostname ever provisioned for it. One editor now. */}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentTool('custom-domain')}
                  >
                    {t('ministrySettingsHub', 'manageCustomDomainTool', 'Manage custom domain')}
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Social Links */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <LinkIcon className="h-5 w-5 text-purple-600" />
                  {t('ministrySettingsHub', 'socialLinks', 'Social Links')}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>{t('ministrySettingsHub', 'website', 'Website')}</Label>
                    <Input
                      value={formData.social_links.website || ''}
                      onChange={(e) => setFormData({
                        ...formData,
                        social_links: { ...formData.social_links, website: e.target.value }
                      })}
                      placeholder="https://..."
                    />
                  </div>
                  <div>
                    <Label>Facebook</Label>
                    <Input
                      value={formData.social_links.facebook || ''}
                      onChange={(e) => setFormData({
                        ...formData,
                        social_links: { ...formData.social_links, facebook: e.target.value }
                      })}
                      placeholder="https://facebook.com/..."
                    />
                  </div>
                  <div>
                    <Label>Instagram</Label>
                    <Input
                      value={formData.social_links.instagram || ''}
                      onChange={(e) => setFormData({
                        ...formData,
                        social_links: { ...formData.social_links, instagram: e.target.value }
                      })}
                      placeholder="https://instagram.com/..."
                    />
                  </div>
                  <div>
                    <Label>Twitter/X</Label>
                    <Input
                      value={formData.social_links.twitter || ''}
                      onChange={(e) => setFormData({
                        ...formData,
                        social_links: { ...formData.social_links, twitter: e.target.value }
                      })}
                      placeholder="https://twitter.com/..."
                    />
                  </div>
                  <div>
                    <Label>YouTube</Label>
                    <Input
                      value={formData.social_links.youtube || ''}
                      onChange={(e) => setFormData({
                        ...formData,
                        social_links: { ...formData.social_links, youtube: e.target.value }
                      })}
                      placeholder="https://youtube.com/..."
                    />
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Privacy & Access */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Shield className="h-5 w-5 text-purple-600" />
                  {t('ministrySettingsHub', 'privacyAccess', 'Privacy & Access')}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                  <div>
                    <Label>{t('ministrySettingsHub', 'publicMinistry', 'Public Ministry')}</Label>
                    <p className="text-xs text-gray-500">{t('ministrySettingsHub', 'publicMinistryHint', 'Anyone can discover this ministry')}</p>
                  </div>
                  <Switch
                    checked={formData.is_public}
                    onCheckedChange={(v) => setFormData({ ...formData, is_public: v })}
                  />
                </div>

                <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                  <div>
                    <Label>{t('ministrySettingsHub', 'allowOpenJoining', 'Allow Open Joining')}</Label>
                    <p className="text-xs text-gray-500">{t('ministrySettingsHub', 'allowOpenJoiningHint', 'Members can join without approval')}</p>
                  </div>
                  <Switch
                    checked={formData.settings.public_join}
                    onCheckedChange={(v) => setFormData({
                      ...formData,
                      settings: { ...formData.settings, public_join: v }
                    })}
                  />
                </div>

                <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                  <div>
                    <Label>{t('ministrySettingsHub', 'requireApproval', 'Require Approval')}</Label>
                    <p className="text-xs text-gray-500">{t('ministrySettingsHub', 'requireApprovalHint', 'New members need admin approval')}</p>
                  </div>
                  <Switch
                    checked={formData.settings.require_approval}
                    onCheckedChange={(v) => setFormData({
                      ...formData,
                      settings: { ...formData.settings, require_approval: v }
                    })}
                  />
                </div>

                <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                  <div>
                    <Label>{t('ministrySettingsHub', 'enableDonations', 'Enable Donations')}</Label>
                    <p className="text-xs text-gray-500">{t('ministrySettingsHub', 'enableDonationsHint', 'Allow members to donate')}</p>
                  </div>
                  <Switch
                    checked={formData.settings.enable_donations}
                    onCheckedChange={(v) => setFormData({
                      ...formData,
                      settings: { ...formData.settings, enable_donations: v }
                    })}
                  />
                </div>

                <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                  <div>
                    <Label>{t('ministrySettingsHub', 'enableEvents', 'Enable Events')}</Label>
                    <p className="text-xs text-gray-500">{t('ministrySettingsHub', 'enableEventsHint', 'Show events section')}</p>
                  </div>
                  <Switch
                    checked={formData.settings.enable_events}
                    onCheckedChange={(v) => setFormData({
                      ...formData,
                      settings: { ...formData.settings, enable_events: v }
                    })}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Save Button for General Settings */}
            <div className="flex justify-end">
              <Button onClick={handleSaveGeneral} disabled={savingGeneral} size="lg">
                {savingGeneral ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                {t('ministrySettingsHub', 'saveGeneralSettings', 'Save General Settings')}
              </Button>
            </div>

          </div>
        )}
        {currentSection === 'profile' && currentTool === 'member-menu' && (
          <MinistryMemberMenuSettings ministry={ministry} onUpdate={onUpdate} />
        )}
        {currentSection === 'profile' && currentTool === 'custom-domain' && (
          <CustomDomainSettings ministryId={ministry.id} />
        )}
        {currentSection === 'profile' && currentTool === 'meetings-only' && !meetingsOnly && (
          <SwitchToMeetingsOnlyCard ministryId={ministry.id} />
        )}
        {currentSection === 'profile' && currentTool === 'birthdays' && (
          <MinistryBirthdayWishes ministryId={ministry.id} ministryName={ministry.name} />
        )}

        {/* Members */}
        {currentSection === 'members' && currentTool === 'members' && <MinistryMembersManager ministryId={ministry.id} />}
        {currentSection === 'members' && currentTool === 'new-people' && <MinistryNewPeople ministryId={ministry.id} />}
        {currentSection === 'members' && currentTool === 'registrations' && (
          <MinistryRegistrations ministryId={ministry.id} ministryName={ministry.name} />
        )}
        {currentSection === 'members' && currentTool === 'join-link' && (
          <MinistryRegistrationSettings ministry={ministry} onUpdate={onUpdate} />
        )}
        {currentSection === 'members' && currentTool === 'small-groups' && <MinistrySmallGroupsManager ministryId={ministry.id} />}
        {currentSection === 'members' && currentTool === 'volunteer-teams' && <MinistryVolunteerTeamsManager ministryId={ministry.id} />}

        {/* Events */}
        {currentSection === 'events' && <MinistryEventsManager ministryId={ministry.id} />}

        {/* Content */}
        {currentSection === 'content' && currentTool === 'devotionals' && <MinistryDevotionalsManager ministryId={ministry.id} />}
        {currentSection === 'content' && currentTool === 'prayer-library' && <MinistryPrayerLibraryManager ministryId={ministry.id} />}
        {currentSection === 'content' && currentTool === 'video-messages' && (
          <MinistryVideoMessagesManager ministryId={ministry.id} ministryName={ministry.name} />
        )}
        {currentSection === 'content' && currentTool === 'announcements' && <MinistryAnnouncementsManager ministryId={ministry.id} />}
        {currentSection === 'content' && currentTool === 'testimonies' && <MinistryTestimoniesManager ministryId={ministry.id} />}
        {currentSection === 'content' && currentTool === 'rules' && <MinistryRulesManager ministryId={ministry.id} />}

        {/* Messages */}
        {currentSection === 'messages' && currentTool === 'prayer-requests' && <MinistryPrayerRequestsManager ministryId={ministry.id} />}
        {currentSection === 'messages' && currentTool === 'evangelism-inbox' && (
          <EvangelismInbox
            ministryId={ministry.id}
            ministryName={ministry.name}
            isLeader={true}
            // Wait for the channels dialog to close and release its scroll lock.
            onOpenWhatsApp={() => setTimeout(() => setCurrentTool('whatsapp'), 300)}
          />
        )}
        {currentSection === 'messages' && currentTool === 'whatsapp' && (
          <MinistryWhatsAppHub ministryId={ministry.id} ministryName={ministry.name} />
        )}

        {/* Finance */}
        {currentSection === 'finance' && currentTool === 'donations' && (
          <MinistryDonationsManager ministryId={ministry.id} ministryName={ministry.name} themeColor={ministry.theme_color} isLeader={true} />
        )}
        {currentSection === 'finance' && currentTool === 'payment-gateways' && <MinistryPaymentSettings ministryId={ministry.id} />}
        {currentSection === 'finance' && currentTool === 'gift-aid-settings' && (
          <MinistryGiftAidSettings ministryId={ministry.id} countryCode={ministry.country_code} />
        )}
        {currentSection === 'finance' && currentTool === 'billing' && <BillingSettings ministryId={ministry.id} />}
        </Suspense>
      </main>
    </div>
  );
};
export default MinistrySettingsHub;
