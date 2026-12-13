import React, { useEffect, useState, useRef } from 'react';
import {
  apiFetch,
  clearToken,
  getMeApi,
  getTeamMembersApi,
  getToken,
  loginApi,
  setToken,
  getContactsApi,
  getContactsSinceApi,
  saveContactApi,
  updateContactApi,
  ContactEdit,
  bulkSaveContactsApi,
  autoCategorizeContactsApi,
  getCampaignsApi,
  createCampaignApi,
  updateCampaignApi,
  getServerSendStatusApi,
  launchCampaignApi,
  campaignActionApi,
  getFlowsApi,
  updateFlowStatusApi,
  getLiveMessagingLedgerApi,
  markConversationReadApi,
  updateConversationStatusApi,
  assignConversationAgentApi,
  handoverConversationApi,
  resumeBotConversationApi,
  startBotFlowConversationApi,
} from './lib/api';
import { Sidebar, TabType } from './components/Sidebar';
import { Header } from './components/Header';
import { AnalyticsView } from './components/AnalyticsView';
import { InboxView } from './components/InboxView';
import { EnquiriesView } from './components/EnquiriesView';
import { AutomationsView } from './components/AutomationsView';
import { CallSheetsView } from './components/CallSheetsView';
import { PaymentLinksView } from './components/PaymentLinksView';
import { CampaignsView } from './components/CampaignsView';
import { TemplatesView } from './components/TemplatesView';
import { ContactsView } from './components/ContactsView';
import { SettingsView } from './components/SettingsView';
import { AuthModal } from './components/AuthModal';
import { AcceptInviteModal } from './components/AcceptInviteModal';
import { CurrencyCode } from './lib/currency';
import { canAccessTab, canManageContacts, canSeeCallTeamActivity, getDefaultTabForRole } from './lib/permissions';
import { resolveCampaignRecipients } from './lib/campaignAudience';
import { ChatAttachment, outboundKindForMime, roleLabelOf } from './lib/chatMessage';
import { batchOptions } from './lib/contactBatches';
import {
  AutomationFlow,
  Campaign,
  Contact,
  Conversation,
  Message,
  RevenueAnalytics,
  Template,
  User,
  WhatsappStatus,
} from './types';
import {
  mockAutomations,
  mockCampaigns,
  mockContacts,
  mockConversations,
  mockMessagesByConvId,
} from './mockData';

const DEFAULT_REGIONAL_RATES = [
  { country: 'United States & Canada', code: 'US', marketingRate: 0.025, utilityRate: 0.015, serviceRate: 0.008, authRate: 0.013 },
  { country: 'India', code: 'IN', marketingRate: 0.0094, utilityRate: 0.0042, serviceRate: 0.0035, authRate: 0.0028 },
  { country: 'United Kingdom', code: 'GB', marketingRate: 0.042, utilityRate: 0.022, serviceRate: 0.012, authRate: 0.020 },
  { country: 'European Union (Avg)', code: 'EU', marketingRate: 0.055, utilityRate: 0.028, serviceRate: 0.015, authRate: 0.025 },
  { country: 'Brazil / Latin America', code: 'BR', marketingRate: 0.062, utilityRate: 0.035, serviceRate: 0.018, authRate: 0.030 },
];

/**
 * Messages are sent once per chat; chats started in this browser are first known as conv_<phone>, so the same list is
 * also reachable under that key (the same array, not a copy).
 */
function withPhoneAliases(conversations: any[], messagesByConvId: Record<string, any[]>): Record<string, any[]> {
  const out = { ...messagesByConvId };
  for (const c of conversations || []) {
    const phone = String(c?.contact?.phone || '').replace(/[^0-9]/g, '');
    const alias = `conv_${phone}`;
    if (phone && c.id !== alias && out[c.id] && !out[alias]) out[alias] = out[c.id];
  }
  return out;
}

// How often an open tab refreshes. Chats and contacts are only re-sent by the server when something changed; the rest
// (connection status, templates, automations) changes rarely. A tab in the background refreshes less often.
const SYNC_EVERY_MS = 5000;
const SYNC_HIDDEN_EVERY_MS = 30000;
const SLOW_SYNC_EVERY_MS = 30000;

export function Dashboard() {
  // Navigation & Control States
  const [activeTab, setActiveTabState] = useState<TabType>(() => {
    const hash = window.location.hash.replace('#', '');
    const validTabs: TabType[] = ['analytics', 'inbox', 'enquiries', 'automations', 'calls', 'payments', 'campaigns', 'templates', 'contacts', 'settings'];
    if (validTabs.includes(hash as TabType)) return hash as TabType;
    const saved = localStorage.getItem('fgsn_active_tab') as TabType;
    if (saved && validTabs.includes(saved)) return saved;
    return 'inbox';
  });
  const [enquiriesBadgeCount, setEnquiriesBadgeCount] = useState<number>(0);
  const [initialInboxConvId, setInitialInboxConvId] = useState<string | null>(null);

  const setActiveTab = (tab: TabType) => {
    setActiveTabState(tab);
    localStorage.setItem('fgsn_active_tab', tab);
    window.location.hash = tab;
  };
  const [timeframe, setTimeframe] = useState<'7d' | '30d' | '90d'>('7d');
  const [currency, setCurrency] = useState<CurrencyCode>('INR');
  const [isAuthOpen, setIsAuthOpen] = useState<boolean>(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState<boolean>(false);
  const [inviteToken, setInviteToken] = useState<string | null>(null);

  // Clean Production Data States (Connected Live WABA)
  const [user, setUser] = useState<User | null>(null);
  const [teamMembers, setTeamMembers] = useState<User[]>([]);
  const [serverMetrics, setServerMetrics] = useState<{
    totalOutbound: number;
    totalDelivered: number;
    totalInbound: number;
    marketingDelivered?: number;
    serviceDelivered?: number;
    utilityDelivered?: number;
    marketingCostINR?: number;
    totalCostINR?: number;
  } | null>(null);

  // Desktop Notifications & Audio Chime System
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(() => {
    return typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
  });
  const seenMessageIds = useRef<Set<string>>(new Set());
  const audioCtxRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    const unlockAudio = () => {
      try {
        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioContextClass && !audioCtxRef.current) {
          audioCtxRef.current = new AudioContextClass();
        }
        if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
          audioCtxRef.current.resume().catch(() => {});
        }
      } catch (e) {}
    };
    window.addEventListener('click', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('click', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, []);

  const playChimeSound = () => {
    try {
      if (!audioCtxRef.current || audioCtxRef.current.state !== 'running') return;
      const ctx = audioCtxRef.current;

      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      gain1.gain.setValueAtTime(0.15, ctx.currentTime);
      gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start();
      osc1.stop(ctx.currentTime + 0.25);

      setTimeout(() => {
        try {
          if (!audioCtxRef.current || audioCtxRef.current.state !== 'running') return;
          const osc2 = ctx.createOscillator();
          const gain2 = ctx.createGain();
          osc2.type = 'sine';
          osc2.frequency.setValueAtTime(880, ctx.currentTime); // A5
          gain2.gain.setValueAtTime(0.2, ctx.currentTime);
          gain2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
          osc2.connect(gain2);
          gain2.connect(ctx.destination);
          osc2.start();
          osc2.stop(ctx.currentTime + 0.35);
        } catch (e) {}
      }, 120);
    } catch (e) {}
  };

  const triggerDesktopNotification = (title: string, body: string) => {
    playChimeSound();
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const notification = new Notification(title, {
          body,
          icon: '/favicon.ico',
          tag: 'fgsn-msg-' + Date.now(),
        });
        notification.onclick = () => {
          window.focus();
          setActiveTabState('inbox');
          window.location.hash = 'inbox';
          notification.close();
        };
      } catch (e) {
        console.warn('Could not display desktop notification:', e);
      }
    }
  };

  const requestNotificationPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      alert('Desktop notifications are not supported by your web browser.');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setNotificationsEnabled(true);
        triggerDesktopNotification(
          '🔔 Notifications Enabled',
          'You will receive instant alerts for incoming WhatsApp customer messages!'
        );
      } else if (perm === 'denied') {
        setNotificationsEnabled(false);
        alert('Notification permission was denied. Please allow notifications in your browser address bar settings to receive alerts.');
      }
    } catch (e) {
      console.warn('Error requesting notification permission:', e);
    }
  };

  // Support Agent Workload Balancing (Round-Robin Auto-Assignment)
  const getNextRoundRobinAgent = (members: User[], currentConvs: Conversation[]): string => {
    if (!members || members.length === 0) return user?.name || 'Unassigned';
    if (members.length === 1) return members[0].name; // Sole support agent gets 100% direct assignment!

    // Multi-agent balancing: count active open conversations assigned to each agent
    const counts: Record<string, number> = {};
    members.forEach(m => { counts[m.name] = 0; });

    currentConvs.forEach(c => {
      if (c.status !== 'RESOLVED' && c.assignedAgent && counts[c.assignedAgent] !== undefined) {
        counts[c.assignedAgent] += 1;
      }
    });

    // Find agent with minimum active workload
    let minAgent = members[0].name;
    let minCount = counts[minAgent] ?? Infinity;

    for (const m of members) {
      const count = counts[m.name] ?? 0;
      if (count < minCount) {
        minCount = count;
        minAgent = m.name;
      }
    }

    return minAgent;
  };
  const [status, setStatus] = useState<WhatsappStatus | null>({
    connected: true,
    wabaId: '1845046976654799',
    phoneNumberId: '1268849126320372',
    displayPhoneNumber: '+91 86558 51749',
    tier: 'TIER_10K',
    qualityRating: 'GREEN',
    connectedAt: new Date().toISOString(),
    dailyMessageLimit: 10000,
    dailyMessagesSent: 0,
    spamReportRate: 0.0,
    blockRate: 0.0,
    freeMonthlyServiceUsed: 0,
  });
  const [templates, setTemplates] = useState<Template[]>(() => {
    try {
      const saved = localStorage.getItem('fgsn_saved_templates');
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  });

  const [campaigns, setCampaigns] = useState<Campaign[]>(() => {
    try {
      const saved = localStorage.getItem('fgsn_saved_campaigns');
      if (!saved) return [];
      const parsed: Campaign[] = JSON.parse(saved);
      return parsed.filter(c => !['cmp_1', 'cmp_2', 'cmp_3'].includes(c.id));
    } catch (e) {
      return [];
    }
  });

  useEffect(() => {
    try {
      if (campaigns) {
        localStorage.setItem('fgsn_saved_campaigns', JSON.stringify(campaigns));
      }
    } catch (e) {}
  }, [campaigns]);

  // True when the server owns broadcast sending (survives closing the browser).
  const [serverSendEnabled, setServerSendEnabled] = useState<boolean>(false);
  // True when the server can send broadcasts at a chosen time (the "Schedule for later" option).
  const [schedulingEnabled, setSchedulingEnabled] = useState<boolean>(false);

  const [flows, setFlows] = useState<AutomationFlow[]>(() => {
    try {
      const saved = localStorage.getItem('fgsn_saved_flows');
      if (!saved) return [];
      const parsed: AutomationFlow[] = JSON.parse(saved);
      return parsed.filter(f => !['flw_1', 'flw_2', 'flw_3'].includes(f.id));
    } catch (e) {
      return [];
    }
  });

  const [contacts, setContacts] = useState<Contact[]>(() => {
    try {
      const saved = localStorage.getItem('fgsn_saved_contacts');
      if (!saved) return [];
      const parsed: Contact[] = JSON.parse(saved);
      return parsed.filter(c => !['cnt_1', 'cnt_2', 'cnt_3', 'cnt_4'].includes(c.id));
    } catch (e) {
      return [];
    }
  });

  // Automated versioned cache buster: Ensures all PCs purge stale localStorage immediately
  useEffect(() => {
    const FGSN_CLIENT_CACHE_VERSION = 'v2.5_live_meta_clean';
    try {
      const cachedVersion = localStorage.getItem('fgsn_client_cache_version');
      if (cachedVersion !== FGSN_CLIENT_CACHE_VERSION) {
        localStorage.removeItem('fgsn_saved_messages');
        localStorage.removeItem('fgsn_saved_conversations');
        localStorage.removeItem('fgsn_saved_campaigns');
        localStorage.removeItem('fgsn_saved_contacts');
        localStorage.removeItem('fgsn_saved_flows');
        localStorage.removeItem('fgsn_saved_templates');
        localStorage.setItem('fgsn_client_cache_version', FGSN_CLIENT_CACHE_VERSION);
      }
    } catch (e) {}
  }, []);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messagesByConvId, setMessagesByConvId] = useState<Record<string, Message[]>>({});

  // Verify Auth Session & Check Invite Token on Mount
  useEffect(() => {
    const hash = window.location.hash;
    const search = window.location.search;
    let tokenFromUrl: string | null = null;
    if (hash.includes('invite?token=')) {
      tokenFromUrl = hash.split('invite?token=')[1]?.split('&')[0];
    } else if (search.includes('token=')) {
      tokenFromUrl = new URLSearchParams(search).get('token');
    }

    if (tokenFromUrl) {
      setInviteToken(tokenFromUrl);
    }

    async function verifySession() {
      const existingToken = getToken();
      if (!existingToken) {
        setUser(null);
        setIsAuthOpen(true);
        return;
      }
      try {
        const me = await getMeApi();
        setUser(me);
        setIsAuthOpen(false);
      } catch {
        clearToken();
        setUser(null);
        setIsAuthOpen(true);
      }
    }

    verifySession();
  }, []);

  // The server stopped accepting this login (access removed, or the session expired): back to the login screen.
  useEffect(() => {
    const onEnded = () => {
      setUser(null);
      setIsAuthOpen(true);
    };
    window.addEventListener('fgsn:session-ended', onEnded);
    return () => window.removeEventListener('fgsn:session-ended', onEnded);
  }, []);

  // RBAC Tab Protection: Automatically redirect if active tab is forbidden for user's role
  useEffect(() => {
    if (user && !canAccessTab(user.role, activeTab)) {
      const defaultTab = getDefaultTabForRole(user.role);
      setActiveTabState(defaultTab);
      localStorage.setItem('fgsn_active_tab', defaultTab);
      window.location.hash = defaultTab;
    }
  }, [user, activeTab]);

  // Load real team members from API
  useEffect(() => {
    async function loadTeam() {
      if (!user) return;
      try {
        const members = await getTeamMembersApi();
        if (Array.isArray(members) && members.length > 0) {
          setTeamMembers(members);
        } else {
          setTeamMembers([user]);
        }
      } catch {
        setTeamMembers(user ? [user] : []);
      }
    }
    loadTeam();
  }, [user]);

  // Real-time Cloud Sync for Contacts across Home PC, Office PC & all locations
  useEffect(() => {
    if (!user) return;
    let isMounted = true;

    async function syncContactsWithServer() {
      try {
        // 1. Sync any offline/local contacts from browser storage to server DB
        const localSavedRaw = localStorage.getItem('fgsn_saved_contacts');
        if (localSavedRaw) {
          try {
            const localList: Contact[] = JSON.parse(localSavedRaw);
            const validLocals = localList.filter(c => c.phone && !['cnt_1', 'cnt_2', 'cnt_3', 'cnt_4'].includes(c.id));
            if (validLocals.length > 0) {
              await bulkSaveContactsApi(
                validLocals.map(c => ({
                  phone: c.phone,
                  displayName: c.displayName,
                  tags: c.tags,
                }))
              );
              localStorage.removeItem('fgsn_saved_contacts');
            }
          } catch (e) {}
        }
      } catch (e) {}
    }
    syncContactsWithServer();
  }, [user]);

  // Merge the server's campaign list into local state. Server rows win; browser-only rows are kept.
  const mergeServerCampaigns = (cmp: any[]) => {
    setCampaigns(prev => {
      if (cmp.length === 0) return prev;
      const serverMap = new Map(cmp.map((item: any) => [item.id, item]));
      const serverNames = new Set(cmp.map((item: any) => item.name));
      const localOnly = prev.filter(local => !serverMap.has(local.id) && !serverNames.has(local.name));
      return [...cmp, ...localOnly];
    });
  };

  // Versions of the chats and contacts this tab already has, so the server can answer "unchanged" (see api.ts).
  const ledgerVersion = useRef<string | undefined>(undefined);
  const contactsVersion = useRef<string>('');
  // JSON of the last small lists received, so an identical answer does not re-render every page.
  const lastSynced = useRef<Record<string, string>>({});
  const changedSince = (key: string, data: unknown) => {
    const json = JSON.stringify(data);
    if (lastSynced.current[key] === json) return false;
    lastSynced.current[key] = json;
    return true;
  };

  // One refresh loop for everything the pages show. Chats and contacts every 5s (only downloaded when they changed),
  // status / templates / automations every 30s, and only every 30s at all while the tab is in the background.
  const userId = user?.id;
  useEffect(() => {
    // Starts once the signed-in user is known (not also before), so a page load downloads everything once.
    if (!userId || !getToken()) return;
    let isMounted = true;
    let running = false;
    let lastRun = 0;
    let lastSlowRun = 0;

    async function syncAllRealTimeData(force = false) {
      if (running) return; // a slow answer must not stack up refreshes behind it
      const now = Date.now();
      if (!force && document.hidden && now - lastRun < SYNC_HIDDEN_EVERY_MS) return;
      const slow = force || now - lastSlowRun >= SLOW_SYNC_EVERY_MS;
      running = true;
      lastRun = now;
      if (slow) lastSlowRun = now;
      try {
        const [ledger, c, cmp, s, t, fl, ss] = await Promise.all([
          getLiveMessagingLedgerApi(ledgerVersion.current).catch(() => null),
          getContactsSinceApi(contactsVersion.current).catch(() => null),
          getCampaignsApi().catch(() => null),
          slow ? apiFetch<WhatsappStatus>('/whatsapp/status').catch(() => null) : null,
          slow ? apiFetch<Template[]>('/templates').catch(() => null) : null,
          slow ? getFlowsApi().catch(() => null) : null,
          slow ? getServerSendStatusApi().catch(() => null) : null,
        ]);

        if (!isMounted) return;

        if (ledger && !ledger.unchanged) {
          ledgerVersion.current = ledger.version;
          if (Array.isArray(ledger.conversations)) {
            setConversations(ledger.conversations);
          }
          if (ledger.messagesByConvId) {
            const all = Object.values(ledger.messagesByConvId).flat();
            if (seenMessageIds.current.size > 0) {
              all.forEach((sm: any) => {
                if (!seenMessageIds.current.has(sm.id) && sm.direction === 'INBOUND') {
                  triggerDesktopNotification(
                    `💬 Message from ${sm.senderName || 'Customer'}`,
                    sm.content
                  );
                }
              });
            }
            all.forEach((sm: any) => seenMessageIds.current.add(sm.id));
            setMessagesByConvId(withPhoneAliases(ledger.conversations, ledger.messagesByConvId));
          }
          if (ledger.metrics) {
            setServerMetrics(ledger.metrics);
          }
        }
        if (Array.isArray(c)) {
          setContacts(c); // an API from before ?since= existed answers with the plain list
        } else if (c && !c.unchanged && Array.isArray(c.contacts)) {
          contactsVersion.current = c.version;
          setContacts(c.contacts);
        }
        if (cmp && Array.isArray(cmp) && changedSince('campaigns', cmp)) mergeServerCampaigns(cmp);
        if (s && changedSince('status', s)) setStatus(s);
        if (t && Array.isArray(t) && changedSince('templates', t)) setTemplates(t as any);
        if (ss) {
          setServerSendEnabled(!!ss.enabled);
          setSchedulingEnabled(!!ss.scheduling);
        }
        if (fl && Array.isArray(fl) && changedSince('flows', fl)) setFlows(fl);
      } catch (e) {
        console.warn('Real-time sync heartbeat error:', e);
      } finally {
        running = false;
      }
    }

    syncAllRealTimeData(true);
    const interval = setInterval(() => syncAllRealTimeData(), SYNC_EVERY_MS);
    const handleFocus = () => syncAllRealTimeData(true);
    const handleVisible = () => { if (!document.hidden) syncAllRealTimeData(true); };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisible);

    return () => {
      isMounted = false;
      clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, [userId]);

  // Live progress: while any server-sent broadcast is actively sending, refresh the campaign list
  // every 2s (the general heartbeat above is 5s). Stops on its own once nothing is sending.
  const hasActiveServerBroadcast = campaigns.some(c => c.serverSend && c.status === 'SENDING');
  useEffect(() => {
    if (!hasActiveServerBroadcast || !getToken()) return;
    let alive = true;
    const timer = setInterval(async () => {
      try {
        const cmp = await getCampaignsApi();
        if (alive && Array.isArray(cmp)) mergeServerCampaigns(cmp);
      } catch {
        // the next tick or the 5s heartbeat will try again
      }
    }, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [hasActiveServerBroadcast]);

  // Deduplicate messages strictly by unique ID so key aliases or re-indexes NEVER multiply counts
  const uniqueMessagesMap = new Map<string, Message>();
  Object.values(messagesByConvId).forEach(msgs => {
    if (Array.isArray(msgs)) {
      msgs.forEach(m => {
        if (m && m.id) uniqueMessagesMap.set(m.id, m);
      });
    }
  });
  const allInboxMessages = Array.from(uniqueMessagesMap.values());

  const liveOutboundSent = serverMetrics?.totalOutbound ?? allInboxMessages.filter(m => m.direction === 'OUTBOUND').length;
  const liveOutboundDelivered = serverMetrics?.totalDelivered ?? allInboxMessages.filter(m => m.direction === 'OUTBOUND' && m.status !== 'FAILED').length;
  const liveInboundReceived = serverMetrics?.totalInbound ?? allInboxMessages.filter(m => m.direction === 'INBOUND').length;
  const liveReadMessages = allInboxMessages.filter(m => m.status === 'READ').length;

  const marketingDeliveredCount = serverMetrics?.marketingDelivered ?? allInboxMessages.filter(m => m.direction === 'OUTBOUND' && m.status !== 'FAILED' && (m.templateId || m.templateData)).length;
  const utilityDeliveredCount = serverMetrics?.utilityDelivered ?? 0;
  const serviceDeliveredCount = serverMetrics?.serviceDelivered ?? Math.max(0, liveOutboundDelivered - marketingDeliveredCount - utilityDeliveredCount);

  // Official Meta Cloud API Rate for India: ₹0.8629 INR per delivered marketing message
  const calculatedMarketingCost = serverMetrics?.marketingCostINR ?? Number((marketingDeliveredCount * 0.8629).toFixed(2));
  const calculatedUtilityCost = Number((utilityDeliveredCount * 0.115).toFixed(2));
  const calculatedTotalSpend = calculatedMarketingCost + calculatedUtilityCost;

  const totalCampaignRevenue = campaigns.reduce((acc, c) => acc + (c.stats?.revenue || 0), 0);
  const totalFlowRevenue = flows.reduce((acc, f) => acc + (f.stats?.revenue || 0), 0);
  const totalRevenue = totalCampaignRevenue + totalFlowRevenue;
  const totalSpend = calculatedTotalSpend > 0 ? calculatedTotalSpend : campaigns.reduce((acc, c) => acc + (c.stats?.cost || 0), 0);
  
  const totalSent = liveOutboundSent;
  const totalDelivered = liveOutboundDelivered;
  const totalRead = liveReadMessages;
  const totalEngaged = liveInboundReceived;
  const totalConverted = campaigns.reduce((acc, c) => acc + (c.stats?.converted || 0), 0) + flows.reduce((acc, f) => acc + (f.stats?.converted || 0), 0);

  // Free care service sessions: active 24-hour service conversations
  const freeServiceUsed = conversations.filter(c => c.windowExpiresAt && new Date(c.windowExpiresAt).getTime() > Date.now()).length;

  const computedStatus: WhatsappStatus | null = status ? {
    ...status,
    dailyMessagesSent: totalSent,
    freeMonthlyServiceUsed: freeServiceUsed,
  } : null;

  const currentAnalytics: RevenueAnalytics = {
    timeframe,
    totalRevenue,
    revenueGrowth: totalRevenue > 0 ? 18.5 : 0,
    totalSpend,
    roiMultiplier: totalSpend > 0 ? Number((totalRevenue / totalSpend).toFixed(1)) : 0,
    averageOrderValue: totalConverted > 0 ? Number((totalRevenue / totalConverted).toFixed(2)) : 0,
    totalConversations: totalSent + conversations.length,
    marketingCost: calculatedMarketingCost,
    utilityCost: calculatedUtilityCost,
    serviceCost: 0,
    freeServiceUsed: freeServiceUsed,
    cacValue: totalConverted > 0 ? Number((totalSpend / totalConverted).toFixed(2)) : 0,
    ltvValue: contacts.length > 0 ? Number((contacts.reduce((acc, c) => acc + (c.lifetimeValue || 0), 0) / contacts.length).toFixed(0)) : 0,
    funnel: {
      sent: totalSent,
      delivered: totalDelivered,
      read: totalRead,
      engaged: totalEngaged,
      converted: totalConverted,
    },
    dailyTrend: timeframe === '7d' ? [
      { date: 'Mon', revenue: Math.round(totalRevenue * 0.12), cost: Math.round(totalSpend * 0.12), messages: Math.round(totalSent * 0.12), conversions: Math.round(totalConverted * 0.12) },
      { date: 'Tue', revenue: Math.round(totalRevenue * 0.15), cost: Math.round(totalSpend * 0.15), messages: Math.round(totalSent * 0.15), conversions: Math.round(totalConverted * 0.15) },
      { date: 'Wed', revenue: Math.round(totalRevenue * 0.18), cost: Math.round(totalSpend * 0.18), messages: Math.round(totalSent * 0.18), conversions: Math.round(totalConverted * 0.18) },
      { date: 'Thu', revenue: Math.round(totalRevenue * 0.22), cost: Math.round(totalSpend * 0.22), messages: Math.round(totalSent * 0.22), conversions: Math.round(totalConverted * 0.22) },
      { date: 'Fri', revenue: Math.round(totalRevenue * 0.20), cost: Math.round(totalSpend * 0.20), messages: Math.round(totalSent * 0.20), conversions: Math.round(totalConverted * 0.20) },
      { date: 'Sat', revenue: Math.round(totalRevenue * 0.08), cost: Math.round(totalSpend * 0.08), messages: Math.round(totalSent * 0.08), conversions: Math.round(totalConverted * 0.08) },
      { date: 'Sun', revenue: Math.round(totalRevenue * 0.05), cost: Math.round(totalSpend * 0.05), messages: Math.round(totalSent * 0.05), conversions: Math.round(totalConverted * 0.05) },
    ] : timeframe === '30d' ? [
      { date: 'Week 1', revenue: Math.round(totalRevenue * 0.22), cost: Math.round(totalSpend * 0.22), messages: Math.round(totalSent * 0.22), conversions: Math.round(totalConverted * 0.22) },
      { date: 'Week 2', revenue: Math.round(totalRevenue * 0.28), cost: Math.round(totalSpend * 0.28), messages: Math.round(totalSent * 0.28), conversions: Math.round(totalConverted * 0.28) },
      { date: 'Week 3', revenue: Math.round(totalRevenue * 0.26), cost: Math.round(totalSpend * 0.26), messages: Math.round(totalSent * 0.26), conversions: Math.round(totalConverted * 0.26) },
      { date: 'Week 4', revenue: Math.round(totalRevenue * 0.24), cost: Math.round(totalSpend * 0.24), messages: Math.round(totalSent * 0.24), conversions: Math.round(totalConverted * 0.24) },
    ] : [
      { date: 'Month 1', revenue: Math.round(totalRevenue * 0.28), cost: Math.round(totalSpend * 0.28), messages: Math.round(totalSent * 0.28), conversions: Math.round(totalConverted * 0.28) },
      { date: 'Month 2', revenue: Math.round(totalRevenue * 0.34), cost: Math.round(totalSpend * 0.34), messages: Math.round(totalSent * 0.34), conversions: Math.round(totalConverted * 0.34) },
      { date: 'Month 3', revenue: Math.round(totalRevenue * 0.38), cost: Math.round(totalSpend * 0.38), messages: Math.round(totalSent * 0.38), conversions: Math.round(totalConverted * 0.38) },
    ],
    channelComparison: {
      whatsapp: {
        openRate: totalDelivered > 0 ? Number(((totalRead / totalDelivered) * 100).toFixed(1)) : 0,
        ctr: totalRead > 0 ? Number(((totalEngaged / totalRead) * 100).toFixed(1)) : 0,
        conversionRate: totalEngaged > 0 ? Number(((totalConverted / totalEngaged) * 100).toFixed(1)) : 0,
        roi: totalSpend > 0 ? Number((totalRevenue / totalSpend).toFixed(1)) : 0,
      },
      sms: { openRate: 28.5, ctr: 4.2, conversionRate: 1.8, roi: 3.2 },
      email: { openRate: 21.3, ctr: 2.8, conversionRate: 1.1, roi: 3.2 },
    },
    regionalPricing: DEFAULT_REGIONAL_RATES,
  };

  // 3. Multi-tab real-time state synchronization for Templates, Messages, Contacts & Campaigns
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'fgsn_saved_templates' && e.newValue) {
        try { setTemplates(JSON.parse(e.newValue)); } catch (err) {}
      }
      if (e.key === 'fgsn_saved_contacts' && e.newValue) {
        try { setContacts(JSON.parse(e.newValue)); } catch (err) {}
      }
      if (e.key === 'fgsn_saved_campaigns' && e.newValue) {
        try { setCampaigns(JSON.parse(e.newValue)); } catch (err) {}
      }
      if (e.key === 'fgsn_saved_flows' && e.newValue) {
        try { setFlows(JSON.parse(e.newValue)); } catch (err) {}
      }
      if (e.key === 'fgsn_saved_conversations' && e.newValue) {
        try { setConversations(JSON.parse(e.newValue)); } catch (err) {}
      }
      if (e.key === 'fgsn_saved_messages' && e.newValue) {
        try { setMessagesByConvId(JSON.parse(e.newValue)); } catch (err) {}
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);



  // Active cleanup: Purge any previously auto-generated placeholder conversations
  useEffect(() => {
    setConversations(prev => {
      return prev.filter(c => 
        !['conv_1', 'conv_2', 'conv_3'].includes(c.id) &&
        !c.lastMessage?.id?.startsWith('msg_init_') &&
        !c.lastMessage?.content?.includes('WhatsApp session initialized with')
      );
    });

    setMessagesByConvId(prev => {
      const cleaned: Record<string, Message[]> = {};
      let changed = false;
      Object.entries(prev).forEach(([k, msgs]) => {
        const realMsgs = msgs.filter(m => !m.id?.startsWith('msg_init_') && !m.content?.includes('WhatsApp session initialized with'));
        if (realMsgs.length !== msgs.length) {
          changed = true;
        }
        if (realMsgs.length > 0) {
          cleaned[k] = realMsgs;
        }
      });
      return changed ? cleaned : prev;
    });
  }, []);

  // Handlers
  // A photo, video, audio file or document: uploaded to Meta and sent, then saved to the chat with what Meta returned.
  const handleSendAttachment = async (convId: string, caption: string, attachment: ChatAttachment) => {
    const conv = conversations.find(c => c.id === convId);
    const phone = conv?.contact?.phone;
    const kind = outboundKindForMime(attachment.mime);
    const label = caption || (kind === 'document' ? attachment.fileName : kind === 'image' ? 'Photo' : kind === 'video' ? 'Video' : 'Audio');

    const newMsg: Message = {
      id: `msg_${Date.now()}`,
      conversationId: convId,
      direction: 'OUTBOUND',
      status: 'QUEUED',
      content: label,
      mediaUrl: attachment.dataUrl,
      mediaType: kind,
      mimeType: attachment.mime,
      fileName: attachment.fileName,
      fileSize: attachment.size,
      caption: caption || undefined,
      authorName: user?.name || 'Agent',
      authorId: user?.id,
      authorRole: roleLabelOf(user),
      timestamp: new Date().toISOString(),
    };
    const patchLocal = (changes: Partial<Message>) =>
      setMessagesByConvId(prev => ({
        ...prev,
        [convId]: (prev[convId] || []).map(m => (m.id === newMsg.id ? { ...m, ...changes } : m)),
      }));

    setMessagesByConvId(prev => ({ ...prev, [convId]: [...(prev[convId] || []), newMsg] }));
    setConversations(prev => prev.map(c => (c.id === convId ? { ...c, lastMessage: newMsg, unreadCount: 0 } : c)));
    if (!phone) return;

    let res: any;
    try {
      res = await apiFetch<any>('/whatsapp/send-media', {
        method: 'POST',
        body: JSON.stringify({ to: phone, dataUrl: attachment.dataUrl, fileName: attachment.fileName, caption }),
      });
    } catch (e: any) {
      res = { success: false, error: e?.message || 'Could not reach the server' };
    }
    const ok = !!res?.success;
    patchLocal({ status: ok ? 'SENT' : 'FAILED', errorCode: ok ? undefined : String(res?.error || ''), metaMessageId: res?.messageId });

    // Saved only once Meta has the file, so the chat keeps a copy that still opens later.
    if (res?.mediaId) {
      apiFetch('/inbox/messages', {
        method: 'POST',
        body: JSON.stringify({
          conversationId: convId,
          direction: 'OUTBOUND',
          text: label,
          caption: caption || undefined,
          mediaId: res.mediaId,
          mediaType: res.mediaType,
          mimeType: res.mimeType,
          fileName: res.fileName,
          fileSize: res.fileSize,
          status: ok ? 'SENT' : 'FAILED',
          errorCode: ok ? undefined : res.error,
          metaMessageId: res.messageId,
          phone,
          name: conv?.contact?.displayName,
        }),
      }).catch(() => null);
    }

    if (!ok) {
      const errStr = String(res?.error || '');
      if (errStr.includes('131047') || errStr.toLowerCase().includes('24 hours') || errStr.toLowerCase().includes('re-engagement')) {
        alert(`Meta WhatsApp Notice for +${phone}:\nAttachments can only be sent within 24 hours of the customer's last message. Send an approved template first.`);
      } else {
        alert(`The attachment was not sent to +${phone}:\n${errStr}`);
      }
    }
  };

  // Edits a message the team sent. For a message the customer received, the server also sends the new text as a
  // correction (WhatsApp does not let businesses change a delivered message). Throws with the reason when not allowed.
  const handleEditMessage = async (convId: string, messageId: string, text: string) => {
    const res = await apiFetch<any>(`/inbox/messages/${encodeURIComponent(messageId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ text }),
    });
    setMessagesByConvId(prev => ({
      ...prev,
      [convId]: (prev[convId] || []).map(m =>
        m.id === messageId
          ? { ...m, content: res.content, editedAt: res.editedAt, editedByName: res.editedByName, editHistory: res.editHistory }
          : m,
      ),
    }));
    return res as { correctionSent: boolean };
  };

  const handleSendMessage = async (convId: string, text: string, isInternalNote?: boolean, attachment?: ChatAttachment) => {
    if (attachment && !isInternalNote) return handleSendAttachment(convId, text, attachment);
    const conv = conversations.find(c => c.id === convId);
    const phone = conv?.contact?.phone;

    const newMsg: Message = {
      id: `msg_${Date.now()}`,
      conversationId: convId,
      direction: 'OUTBOUND',
      status: isInternalNote ? 'DELIVERED' : 'SENT',
      content: text,
      isInternalNote: !!isInternalNote,
      authorName: user?.name || 'Agent',
      authorId: user?.id,
      authorRole: roleLabelOf(user),
      timestamp: new Date().toISOString(),
    };

    setMessagesByConvId(prev => ({
      ...prev,
      [convId]: [...(prev[convId] || []), newMsg],
    }));

    if (!isInternalNote) {
      // Increment live WABA Daily Sent & Care metrics
      setStatus(prev => prev ? ({
        ...prev,
        dailyMessagesSent: (prev.dailyMessagesSent || 0) + 1,
        freeMonthlyServiceUsed: Math.min(1000, (prev.freeMonthlyServiceUsed || 0) + 1),
      }) : prev);
    }

    if (getToken()) {
      apiFetch('/inbox/messages', {
        method: 'POST',
        body: JSON.stringify({
          conversationId: convId,
          direction: 'OUTBOUND',
          text,
          isInternalNote: !!isInternalNote,
          authorName: user?.name || 'Agent',
          phone,
          name: conv?.contact?.displayName,
        }),
      }).catch(() => null);
    }

    if (!isInternalNote) {
      setConversations(prev =>
        prev.map(c =>
          c.id === convId
            ? {
                ...c,
                lastMessage: newMsg,
                unreadCount: 0,
              }
            : c
        )
      );

      if (phone) {
        try {
          const res = await apiFetch<any>('/whatsapp/send-text', {
            method: 'POST',
            body: JSON.stringify({
              to: phone,
              text,
            }),
          });

          if (res && res.success === false) {
            const errStr = (res.error || '').toString();
            // Mark message as failed in the conversation
            setMessagesByConvId(prev => ({
              ...prev,
              [convId]: (prev[convId] || []).map(m => m.id === newMsg.id ? { ...m, status: 'FAILED', errorCode: errStr } : m),
            }));

            if (errStr.includes('131030') || errStr.toLowerCase().includes('not in allowed list')) {
              alert(`Meta Cloud API Sandbox Notice for +${phone}:\nYour Meta App is in Development Mode. Messages can only be sent to Verified Test Phone Numbers added in the Meta Developer Portal, or switch your Meta App to Live Mode.`);
            } else if (errStr.includes('131047') || errStr.toLowerCase().includes('24 hours') || errStr.toLowerCase().includes('template') || errStr.toLowerCase().includes('re-engagement')) {
              alert(`Meta WhatsApp Notice for +${phone}:\nDirect text messages can only be sent within 24 hours of a customer's message. Because this window is closed, Meta requires an Approved Template to contact this number.`);
            } else {
              alert(`Meta Delivery Notice for +${phone}:\n${errStr}`);
            }
          } else if (res && res.success && res.messageId) {
            setMessagesByConvId(prev => ({
              ...prev,
              [convId]: (prev[convId] || []).map(m => m.id === newMsg.id ? { ...m, metaMessageId: res.messageId } : m),
            }));
          }
        } catch (e) {
          console.warn('Failed to send text message via Meta Cloud API:', e);
        }
      }
    }
  };

  const handleSendTemplateMessage = async (convId: string, template: Template, renderedText: string) => {
    const conv = conversations.find(c => c.id === convId);
    const phone = conv?.contact?.phone;

    const newMsg: Message = {
      id: `msg_tpl_${Date.now()}`,
      conversationId: convId,
      direction: 'OUTBOUND',
      status: 'SENT',
      templateId: template.id,
      templateData: template.bodyJson,
      headerText: template.bodyJson?.header?.text,
      headerType: template.bodyJson?.header?.type,
      footerText: template.bodyJson?.footer,
      buttons: template.bodyJson?.buttons,
      content: renderedText,
      authorName: user?.name || 'Agent',
      authorId: user?.id,
      authorRole: roleLabelOf(user),
      timestamp: new Date().toISOString(),
    };

    setMessagesByConvId(prev => ({
      ...prev,
      [convId]: [...(prev[convId] || []), newMsg],
    }));

    // Increment live WABA Daily Sent & Care metrics
    setStatus(prev => prev ? ({
      ...prev,
      dailyMessagesSent: (prev.dailyMessagesSent || 0) + 1,
      freeMonthlyServiceUsed: Math.min(1000, (prev.freeMonthlyServiceUsed || 0) + 1),
    }) : prev);

    if (getToken()) {
      apiFetch('/inbox/messages', {
        method: 'POST',
        body: JSON.stringify({
          conversationId: convId,
          direction: 'OUTBOUND',
          text: renderedText,
          templateId: template.id,
          templateData: template.bodyJson,
          headerText: template.bodyJson?.header?.text,
          headerType: template.bodyJson?.header?.type,
          footerText: template.bodyJson?.footer,
          buttons: template.bodyJson?.buttons,
          authorName: user?.name || 'Agent',
          phone,
          name: conv?.contact?.displayName,
        }),
      }).catch(() => null);
    }

    setConversations(prev =>
      prev.map(c =>
        c.id === convId
          ? {
              ...c,
              lastMessage: newMsg,
              unreadCount: 0,
              status: 'OPEN',
            }
          : c
      )
    );

    if (phone) {
      try {
        const components: any[] = [];
        const bodyContent = template.bodyJson?.body || (template as any).body || '';
        const hasVariables = typeof bodyContent === 'string' && (bodyContent.includes('{{') || /\{\{\d+\}\}/.test(bodyContent));
        if (hasVariables && conv?.contact?.displayName) {
          components.push({
            type: 'body',
            parameters: [
              { type: 'text', text: conv.contact.displayName }
            ]
          });
        }

        const res = await apiFetch<any>('/whatsapp/send-template', {
          method: 'POST',
          body: JSON.stringify({
            to: phone,
            templateName: template.name,
            language: template.language || 'en_US',
            components: components.length > 0 ? components : undefined,
          }),
        });

        if (res && res.success === false) {
          const errStr = (res.error || '').toString();
          setMessagesByConvId(prev => ({
            ...prev,
            [convId]: (prev[convId] || []).map(m => m.id === newMsg.id ? { ...m, status: 'FAILED', errorCode: errStr } : m),
          }));

          if (errStr.includes('131030') || errStr.toLowerCase().includes('not in allowed list')) {
            alert(`Meta Cloud API Sandbox Notice for +${phone}:\nYour Meta App is in Development Mode. Messages can only be sent to Verified Test Phone Numbers added in the Meta Developer Portal, or switch your Meta App to Live Mode.`);
          } else if (errStr.includes('131031') || errStr.toLowerCase().includes('payment')) {
            alert(`Meta WhatsApp Billing Notice for +${phone}:\nA payment method is required in Meta Business Manager to deliver business-initiated templates.`);
          } else {
            alert(`Meta Template Notice for +${phone}:\n${errStr}`);
          }
        } else if (res && res.success && res.messageId) {
          setMessagesByConvId(prev => ({
            ...prev,
            [convId]: (prev[convId] || []).map(m => m.id === newMsg.id ? { ...m, metaMessageId: res.messageId } : m),
          }));
        }
      } catch (e) {
        console.warn('Failed to send template via Meta Cloud API:', e);
      }
    }
  };

  // Simulate an inbound WhatsApp reply from a customer
  const handleSimulateInbound = (convId: string, text: string) => {
    const conv = conversations.find(c => c.id === convId);
    const contactName = conv?.contact?.displayName || 'Customer';

    triggerDesktopNotification(`💬 Message from ${contactName}`, text);

    const newInboundMsg: Message = {
      id: `msg_in_${Date.now()}`,
      conversationId: convId,
      direction: 'INBOUND',
      status: 'READ',
      content: text,
      timestamp: new Date().toISOString(),
    };

    // This test tool only adds the message to the chat. Tags, automatic replies and call-sheet entries come from
    // reply rules on the server, and only for real taps on a template button, so a simulated reply must not fake them.

    setMessagesByConvId(prev => ({
      ...prev,
      [convId]: [...(prev[convId] || []), newInboundMsg],
    }));

    // Reset 24-hour session window to +24 hrs from now!
    const newWindowExpiry = new Date(Date.now() + 24 * 3600000).toISOString();

    setConversations(prev =>
      prev.map(c =>
        c.id === convId
          ? {
              ...c,
              lastMessage: newInboundMsg,
              windowExpiresAt: newWindowExpiry,
              status: 'OPEN',
              unreadCount: 0,
              assignedAgent: c.assignedAgent && c.assignedAgent !== 'Unassigned'
                ? c.assignedAgent
                : getNextRoundRobinAgent(teamMembers, prev),
            }
          : c
      )
    );
  };

  const handleStartNewChat = async (phone: string, name?: string, text?: string, templateName?: string, tags?: string[]): Promise<string> => {
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    // Last line of defence: the dialog only allows valid numbers, but nothing that is not a real phone number
    // may ever become a contact or a message recipient (an empty number used to create a blank contact).
    if (cleanPhone.length < 7 || cleanPhone.length > 15) {
      alert('That is not a valid phone number, so no chat was started.');
      return '';
    }
    const convId = `conv_${cleanPhone}`;

    const contactName = name?.trim() || `+${cleanPhone}`;
    const contactTags = tags && tags.length > 0 ? tags : ['New Lead'];
    const newContact: Contact = {
      id: `cnt_${cleanPhone}`,
      phone: cleanPhone,
      displayName: contactName,
      avatarUrl: undefined,
      optedIn: true,
      tags: contactTags,
    };

    // Auto-save new recipient to Contacts directory in backend database
    bulkSaveContactsApi([
      {
        phone: cleanPhone,
        displayName: contactName,
        tags: contactTags,
      },
    ]).catch(err => console.warn('Could not auto-save contact to backend DB:', err));

    const initialText = text || (templateName ? `[Template: ${templateName}]` : 'Hello! How can we assist you today?');
    const newMsg: Message = {
      id: `msg_${Date.now()}`,
      conversationId: convId,
      direction: 'OUTBOUND',
      status: 'SENT',
      timestamp: new Date().toISOString(),
      content: initialText,
      authorName: user?.name || 'Agent',
    };

    const assignedAgent = getNextRoundRobinAgent(teamMembers, conversations);

    const newConv: Conversation = {
      id: convId,
      contact: newContact,
      lastMessage: newMsg,
      unreadCount: 0,
      assignedAgent: assignedAgent,
      status: 'OPEN',
      windowExpiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    };

    setContacts(prev => {
      const exists = prev.some(c => c.phone.replace(/[^0-9]/g, '') === cleanPhone);
      if (exists) {
        return prev.map(c => c.phone.replace(/[^0-9]/g, '') === cleanPhone
          ? { ...c, tags: Array.from(new Set([...(c.tags || []), ...contactTags])) }
          : c
        );
      }
      return [newContact, ...prev];
    });

    setConversations(prev => {
      const exists = prev.some(c => c.id === convId || c.contact?.phone.replace(/[^0-9]/g, '') === cleanPhone);
      return exists
        ? prev.map(c => (c.id === convId || c.contact?.phone.replace(/[^0-9]/g, '') === cleanPhone
            ? { ...c, lastMessage: newMsg, contact: { ...c.contact, tags: Array.from(new Set([...(c.contact.tags || []), ...contactTags])) } }
            : c))
        : [newConv, ...prev];
    });

    setMessagesByConvId(prev => ({
      ...prev,
      [convId]: [...(prev[convId] || []), newMsg],
    }));

    // Persist conversation & initial message to backend database so Admin & other Agents receive it live
    if (getToken()) {
      try {
        await apiFetch('/inbox/messages', {
          method: 'POST',
          body: JSON.stringify({
            conversationId: convId,
            direction: 'OUTBOUND',
            text: initialText,
            authorName: user?.name || 'Agent',
            phone: cleanPhone,
            name: contactName,
            templateId: templateName,
          }),
        });
      } catch (err) {
        console.warn('Failed to persist new conversation to backend DB:', err);
      }
    }

    if (templateName) {
      await apiFetch('/whatsapp/send-template', {
        method: 'POST',
        body: JSON.stringify({
          to: cleanPhone,
          templateName: templateName,
          language: 'en_US',
        }),
      });
    } else if (text) {
      await apiFetch('/whatsapp/send-text', {
        method: 'POST',
        body: JSON.stringify({
          to: cleanPhone,
          text: text,
        }),
      });
    }

    return convId;
  };

  const handleSendTestTemplate = async (template: Template, targetPhone: string) => {
    try {
      const res = await apiFetch<any>('/whatsapp/send-template', {
        method: 'POST',
        body: JSON.stringify({
          to: targetPhone,
          templateName: template.name,
          language: template.language || 'en_US',
        }),
      });
      return res;
    } catch (err: any) {
      return { success: false, error: err.message || 'Template dispatch failed' };
    }
  };

  const handleDirectSendTemplate = async (contact: Contact, template: Template) => {
    try {
      const res = await apiFetch<any>('/whatsapp/send-template', {
        method: 'POST',
        body: JSON.stringify({
          to: contact.phone,
          templateName: template.name,
          language: template.language || 'en_US',
        }),
      });

      if (res && res.success) {
        // Record outbound message in shared inbox
        const convId = `conv_${contact.phone.replace(/[^0-9]/g, '')}`;
        const newMsg: Message = {
          id: `msg_tpl_${Date.now()}`,
          conversationId: convId,
          direction: 'OUTBOUND',
          status: 'SENT',
          templateId: template.id,
          content: `[Approved Template: ${template.name}]`,
          authorName: user?.name || 'Agent',
          timestamp: new Date().toISOString(),
        };

        setMessagesByConvId(prev => ({
          ...prev,
          [convId]: [...(prev[convId] || []), newMsg],
        }));
      }

      return res;
    } catch (err: any) {
      return { success: false, error: err.message || 'Direct template send failed' };
    }
  };

  // Batches are given out by the server automatically; this runs it straight away and reports the result. It must never
  // fall back to tagging in the browser only: tags that are not saved vanish on the next refresh.
  const handleAutoCategorizeContacts = async () => {
    try {
      const updated = await autoCategorizeContactsApi();
      if (!Array.isArray(updated)) throw new Error('The server did not return the contacts.');
      setContacts(updated);
      const summary = batchOptions(updated, campaigns, undefined)
        .filter(b => b.number !== null)
        .map(b => `${b.label.split(' · ')[0]}: ${b.members.toLocaleString()} contacts`)
        .join('\n');
      alert(`Contacts are sorted into batches of 500.\n\n${summary || 'No contacts yet.'}`);
    } catch (e: any) {
      alert(`Contacts could not be sorted into batches.\n\n${e?.message || 'The server did not respond.'}`);
    }
  };

  const handleToggleResolve = async (convId: string) => {
    const target = conversations.find(c => c.id === convId);
    const newStatus: 'OPEN' | 'RESOLVED' = target?.status === 'RESOLVED' ? 'OPEN' : 'RESOLVED';
    setConversations(prev =>
      prev.map(c =>
        c.id === convId
          ? { ...c, status: newStatus }
          : c
      )
    );
    try {
      await updateConversationStatusApi(convId, newStatus);
    } catch (e) {
      console.warn('Failed to update status on server:', e);
    }
  };

  const handleAssignAgent = async (convId: string, agent: string) => {
    setConversations(prev =>
      prev.map(c =>
        c.id === convId
          ? { ...c, assignedAgent: agent }
          : c
      )
    );
    try {
      await assignConversationAgentApi(convId, agent);
    } catch (e) {
      console.warn('Failed to assign agent on server:', e);
    }
  };

  const handleHandoverConversation = async (convId: string) => {
    setConversations(prev =>
      prev.map(c => (c.id === convId ? { ...c, botPaused: true, humanHandover: true } : c)),
    );
    try {
      await handoverConversationApi(convId);
    } catch (e) {
      console.warn('Failed to handover conversation:', e);
    }
  };

  const handleResumeBot = async (convId: string) => {
    setConversations(prev =>
      prev.map(c => (c.id === convId ? { ...c, botPaused: false, humanHandover: false } : c)),
    );
    try {
      await resumeBotConversationApi(convId);
    } catch (e) {
      console.warn('Failed to resume bot:', e);
    }
  };

  const handleStartBotFlow = async (convId: string) => {
    try {
      await startBotFlowConversationApi(convId);
      setConversations(prev =>
        prev.map(c =>
          c.id === convId ? { ...c, botPaused: false, humanHandover: false, botState: 'MAIN_MENU' } : c,
        ),
      );
      const ledger = await getLiveMessagingLedgerApi().catch(() => null);
      if (ledger && !ledger.unchanged) {
        ledgerVersion.current = ledger.version;
        if (Array.isArray(ledger.conversations)) setConversations(ledger.conversations);
        if (ledger.messagesByConvId) setMessagesByConvId(withPhoneAliases(ledger.conversations, ledger.messagesByConvId));
      }
    } catch (e: any) {
      alert(e?.message || 'Could not send bot menu to this conversation.');
    }
  };

  const handleOpenChatFromEnquiries = (convId: string) => {
    setInitialInboxConvId(convId);
    setActiveTab('inbox');
  };

  const handleMarkConversationRead = async (convId: string) => {
    setConversations(prev =>
      prev.map(c =>
        c.id === convId
          ? { ...c, unreadCount: 0 }
          : c
      )
    );
    setMessagesByConvId(prev => {
      const msgs = prev[convId];
      if (!msgs) return prev;
      return {
        ...prev,
        [convId]: msgs.map(m => m.direction === 'INBOUND' ? { ...m, status: 'READ' } : m),
      };
    });
    try {
      await markConversationReadApi(convId);
    } catch (e) {
      console.warn('Failed to mark conversation read on server:', e);
    }
  };

  const handleToggleFlowStatus = async (flowId: string) => {
    const target = flows.find(f => f.id === flowId);
    const newStatus = target?.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    setFlows(prev =>
      prev.map(f =>
        f.id === flowId
          ? { ...f, status: newStatus }
          : f
      )
    );
    try {
      await updateFlowStatusApi(flowId, newStatus);
    } catch (e) {}
  };

  const handleLaunchCampaign = async (newCmp: Campaign) => {
    // Who gets messaged is decided here, once, from the same audience definition the launch modal
    // counts with. An audience that matches nobody sends to nobody: it must never widen to
    // "all contacts", and contacts who have not opted in are never included.
    const recipientsList = resolveCampaignRecipients(contacts, newCmp.targetTags);
    if (recipientsList.length === 0) {
      alert('This broadcast was not sent: no opted-in contacts match the selected audience.');
      return;
    }

    // Preferred path: hand the whole broadcast to the server. It queues every recipient in the
    // database and sends in the background, so closing this tab cannot stop it, and progress is
    // tracked live on this page. Only used when the server reports the worker is enabled;
    // otherwise we fall through to the browser-side loop below, exactly as before.
    // A scheduled broadcast always goes to the server: no browser tab can be relied on to be open at that time.
    const scheduled = !!newCmp.scheduledAt;
    let serverMode = scheduled;
    if (!scheduled) {
      try {
        serverMode = !!(await getServerSendStatusApi()).enabled;
      } catch {
        serverMode = false;
      }
    }
    if (serverMode) {
      try {
        const created = await launchCampaignApi({
          name: newCmp.name,
          templateName: newCmp.templateName,
          language: templates.find(t => t.name === newCmp.templateName)?.language,
          category: newCmp.category,
          targetTags: newCmp.targetTags,
          ...(scheduled ? { scheduledAt: newCmp.scheduledAt! } : {}),
        });
        setCampaigns(prev => [created, ...prev.filter(c => c.id !== created.id)]);
      } catch (err: any) {
        alert(`This broadcast was not ${scheduled ? 'scheduled' : 'sent'}.\n\n${err?.message || 'The server rejected the request.'}`);
      }
      return;
    }

    let activeCmpId = newCmp.id;
    setCampaigns(prev => {
      const updated = [newCmp, ...prev.filter(c => c.id !== newCmp.id)];
      try {
        localStorage.setItem('fgsn_saved_campaigns', JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });

    try {
      const serverCmp = await createCampaignApi({
        name: newCmp.name,
        templateName: newCmp.templateName,
        targetTags: newCmp.targetTags,
        totalRecipients: newCmp.totalRecipients,
        stats: newCmp.stats,
        status: newCmp.status,
      });

      if (serverCmp && serverCmp.id) {
        activeCmpId = serverCmp.id;
        setCampaigns(prev => prev.map(c => c.id === newCmp.id ? { ...c, id: serverCmp.id } : c));
      }
    } catch (e) {
      console.warn('Failed to save campaign to backend DB:', e);
    }

    // Send real Meta WhatsApp Cloud API messages to the resolved recipients
    const matchingTpl = templates.find(t => t.name === newCmp.templateName);
    const templateLang = matchingTpl?.language || 'en_US';

    // Each send goes through the saved campaign, which records the number and Meta's answer; delivery receipts then
    // fill in delivered / read / failed, so the broadcast gets a real per-number report. Only if the campaign could not
    // be saved does it fall back to sending without a record.
    const savedOnServer = activeCmpId !== newCmp.id;
    for (const contact of recipientsList) {
      try {
        if (savedOnServer) {
          await apiFetch(`/campaigns/${encodeURIComponent(activeCmpId)}/send-one`, {
            method: 'POST',
            body: JSON.stringify({ to: contact.phone, language: templateLang, contactId: contact.id, displayName: contact.displayName }),
          });
        } else {
          await apiFetch('/whatsapp/send-template', {
            method: 'POST',
            body: JSON.stringify({
              to: contact.phone,
              templateName: newCmp.templateName,
              language: templateLang,
            }),
          });
        }
      } catch (err) {
        console.warn(`Failed to send WhatsApp message to ${contact.phone}:`, err);
      }
    }

    // Update campaign status to COMPLETED once dispatch finishes
    setCampaigns(prev => prev.map(c => (c.id === activeCmpId || c.id === newCmp.id) ? { ...c, status: 'COMPLETED' } : c));
    try {
      await updateCampaignApi(activeCmpId, { status: 'COMPLETED' });
    } catch (e) {}
  };

  // Pause / resume / cancel / retry for a server-sent broadcast.
  const handleCampaignAction = async (id: string, action: 'pause' | 'resume' | 'cancel' | 'retry-failed') => {
    try {
      const updated = await campaignActionApi(id, action);
      setCampaigns(prev => prev.map(c => (c.id === id ? { ...c, ...updated } : c)));
    } catch (err: any) {
      alert(err?.message || `Could not ${action} this broadcast.`);
    }
  };

  // Edits a template on Meta, then reloads the list so it shows as "In review".
  const handleUpdateTemplate = async (
    id: string,
    changes: { category?: string; bodyJson: any; sampleVariables?: Record<string, string> },
  ): Promise<{ success?: boolean; message?: string }> => {
    try {
      const res = await apiFetch<{ success: boolean; error?: string }>(`/templates/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(changes),
      });
      if (!res?.success) return { success: false, message: res?.error || 'Meta did not accept the edit.' };
      apiFetch<Template[]>('/templates')
        .then(list => { if (Array.isArray(list) && list.length > 0) setTemplates(list); })
        .catch(() => null);
      return { success: true };
    } catch (e: any) {
      return { success: false, message: e?.message || 'The template could not be edited.' };
    }
  };

  const handleCreateTemplate = async (newTpl: Partial<Template>): Promise<{ success: boolean; message?: string }> => {
    try {
      const res = await apiFetch<any>('/templates', {
        method: 'POST',
        body: JSON.stringify({
          name: newTpl.name,
          language: newTpl.language,
          category: newTpl.category,
          bodyJson: newTpl.bodyJson,
          sampleVariables: newTpl.sampleVariables,
        }),
      });

      const returnedStatus = res.status || res.metaResponse?.status || 'PENDING';
      const createdTpl: Template = {
        id: res.id || `tpl_${Date.now()}`,
        name: res.name || newTpl.name || 'new_template',
        language: res.language || newTpl.language || 'en_US',
        category: res.category || newTpl.category || 'MARKETING',
        status: returnedStatus as any,
        metaTemplateId: res.metaTemplateId || res.metaResponse?.id || null,
        bodyJson: newTpl.bodyJson || { body: '' },
        sampleVariables: newTpl.sampleVariables,
        createdAt: new Date().toISOString(),
        warning: res.warning || newTpl.warning || (res.metaResponse?.error ? `Meta Notice: ${res.metaResponse.error}` : undefined),
      };

      setTemplates(prev => {
        const filtered = prev.filter(t => !(t.name === createdTpl.name && t.language === createdTpl.language));
        return [createdTpl, ...filtered];
      });

      // Also trigger a background sync with Meta
      apiFetch<Template[]>('/templates')
        .then(liveList => {
          if (liveList && Array.isArray(liveList) && liveList.length > 0) {
            setTemplates(liveList);
          }
        })
        .catch(() => null);

      if (res.metaResponse?.error) {
        return { success: false, message: res.metaResponse.error };
      }
      return { success: true };
    } catch (e: any) {
      console.warn('Backend template create error:', e);
      const fallbackTpl: Template = {
        id: `tpl_${Date.now()}`,
        name: newTpl.name || 'new_template',
        language: newTpl.language || 'en_US',
        category: newTpl.category || 'MARKETING',
        status: 'PENDING',
        metaTemplateId: null,
        bodyJson: newTpl.bodyJson || { body: '' },
        sampleVariables: newTpl.sampleVariables,
        createdAt: new Date().toISOString(),
        warning: newTpl.warning,
      };
      setTemplates(prev => [fallbackTpl, ...prev]);
      return { success: false, message: e.message || 'Error submitting template' };
    }
  };

  const handleAddContact = async (contact: Contact) => {
    try {
      await saveContactApi({
        phone: contact.phone,
        displayName: contact.displayName,
        tags: contact.tags,
        optedIn: contact.optedIn,
      });
      const serverContacts = await getContactsApi();
      if (Array.isArray(serverContacts)) {
        setContacts(serverContacts);
      }
    } catch (e) {
      console.warn('Failed to save contact to backend DB:', e);
      setContacts(prev => [contact, ...prev]);
    }
  };

  // Saves an edit from the Contacts page; throws with the server's reason so the dialog can show it.
  const handleUpdateContact = async (id: string, changes: ContactEdit) => {
    const updated = await updateContactApi(id, changes);
    setContacts(prev => prev.map(c => (c.id === id ? { ...c, ...updated } : c)));
  };

  const handleBulkAddContacts = async (newContacts: Contact[]) => {
    setContacts(prev => {
      const existingPhones = new Set(prev.map(c => c.phone.replace(/[^0-9]/g, '')));
      const uniqueNew = newContacts.filter(c => !existingPhones.has(c.phone.replace(/[^0-9]/g, '')));
      return [...uniqueNew, ...prev];
    });

    try {
      await bulkSaveContactsApi(
        newContacts.map(c => ({
          phone: c.phone,
          displayName: c.displayName,
          tags: c.tags,
        }))
      );
      const serverContacts = await getContactsApi();
      if (Array.isArray(serverContacts) && serverContacts.length > 0) {
        setContacts(serverContacts);
      }
    } catch (e) {
      console.warn('Failed to bulk save contacts to backend DB:', e);
    }
  };

  const handleAddTeamMember = (member: Omit<User, 'id'>) => {
    const newUser: User = {
      id: `usr_${Date.now()}`,
      ...member,
    };
    setTeamMembers(prev => [...prev, newUser]);
  };

  const handleRemoveTeamMember = (id: string) => {
    setTeamMembers(prev => prev.filter(m => m.id !== id));
  };

  const handleConnectWaba = async (data: { wabaId: string; phoneNumberId: string; businessToken: string }) => {
    if (getToken()) {
      await apiFetch('/whatsapp/connect', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    }
    setStatus({
      connected: true,
      wabaId: data.wabaId,
      phoneNumberId: data.phoneNumberId,
      tier: 'TIER_10K',
      qualityRating: 'GREEN',
      connectedAt: new Date().toISOString(),
      dailyMessageLimit: 10000,
      dailyMessagesSent: 0,
      spamReportRate: 0.0,
      blockRate: 0.0,
      freeMonthlyServiceUsed: 0,
    });
  };

  const handleLogin = async (email: string, pass: string) => {
    const data = await loginApi(email, pass);
    setUser(data.user);
    setIsAuthOpen(false);
  };

  const handleLogout = () => {
    clearToken();
    setUser(null);
    setIsAuthOpen(true);
  };

  const handleStartChatWithContact = (contact: Contact) => {
    const cleanPhone = contact.phone.replace(/[^0-9]/g, '');
    const convId = `conv_${cleanPhone}`;
    setConversations(prev => {
      const exists = prev.some(c => c.id === convId || c.contact?.phone === contact.phone);
      if (exists) return prev;
      const assignedAgent = getNextRoundRobinAgent(teamMembers, prev);
      const newConv: Conversation = {
        id: convId,
        contact: contact,
        unreadCount: 0,
        assignedAgent: assignedAgent,
        status: 'OPEN',
        sentiment: 'POSITIVE',
      };
      return [newConv, ...prev];
    });
    setActiveTabState('inbox');
    window.location.hash = 'inbox';
  };

  const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);

  // 1. Accept Invite View
  if (inviteToken) {
    return (
      <AcceptInviteModal
        token={inviteToken}
        onSuccess={(newUser) => {
          setUser(newUser);
          setInviteToken(null);
          window.location.hash = '';
        }}
        onCancel={() => {
          setInviteToken(null);
          window.location.hash = '';
        }}
      />
    );
  }

  // 2. Strict Unauthenticated View: Render ONLY AuthModal (Zero ERP Dashboard UI visible)
  if (!user) {
    return (
      <AuthModal
        isOpen={true}
        isMandatory={true}
        onClose={() => {}}
        onLogin={handleLogin}
      />
    );
  }

  const handleForceResync = async () => {
    try {
      localStorage.removeItem('fgsn_saved_messages');
      localStorage.removeItem('fgsn_saved_conversations');
      localStorage.removeItem('fgsn_saved_campaigns');
      localStorage.removeItem('fgsn_saved_contacts');
      localStorage.removeItem('fgsn_saved_flows');
      localStorage.removeItem('fgsn_saved_templates');
      
      const [ledger, s, t, c, cmp, fl] = await Promise.all([
        getLiveMessagingLedgerApi().catch(() => null),
        apiFetch<WhatsappStatus>('/whatsapp/status').catch(() => null),
        apiFetch<Template[]>('/templates').catch(() => null),
        getContactsApi().catch(() => null),
        getCampaignsApi().catch(() => null),
        getFlowsApi().catch(() => null),
      ]);
      if (ledger) {
        if (Array.isArray(ledger.conversations)) setConversations(ledger.conversations);
        if (ledger.messagesByConvId) setMessagesByConvId(withPhoneAliases(ledger.conversations, ledger.messagesByConvId));
        if (ledger.metrics) setServerMetrics(ledger.metrics);
        ledgerVersion.current = ledger.version;
      }
      if (s) setStatus(s);
      if (t && Array.isArray(t)) setTemplates(t as any);
      if (c && Array.isArray(c)) setContacts(c);
      if (cmp && Array.isArray(cmp)) setCampaigns(cmp);
      if (fl && Array.isArray(fl)) setFlows(fl);
    } catch (e) {
      console.warn('Force resync error:', e);
    }
  };

  // 3. Authenticated ERP Dashboard View
  return (
    <div className="app-layout">
      {/* Sidebar Navigation */}
      <Sidebar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        status={computedStatus}
        unreadCount={totalUnread}
        enquiriesBadgeCount={enquiriesBadgeCount}
        user={user}
        isOpenMobile={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onLogout={handleLogout}
      />

      {/* Main Content Area */}
      <main className={`main-content ${activeTab === 'inbox' ? 'inbox-full-mode' : ''}`}>
        {activeTab !== 'inbox' && (
          <Header
            activeTab={activeTab}
            user={user}
            currency={currency}
            setCurrency={setCurrency}
            notificationsEnabled={notificationsEnabled}
            onRequestNotificationPermission={requestNotificationPermission}
            onForceResync={handleForceResync}
            onOpenAuth={() => setIsAuthOpen(true)}
            onLogout={handleLogout}
            onToggleMobileSidebar={() => setIsMobileSidebarOpen(prev => !prev)}
          />
        )}

        <div className={`view-body ${activeTab === 'inbox' ? 'inbox-full-mode' : ''}`}>
          {activeTab === 'analytics' && canAccessTab(user.role, 'analytics') && (
            <AnalyticsView
              analytics={currentAnalytics}
              currency={currency}
              conversations={conversations}
              campaigns={campaigns}
              contacts={contacts}
              onCurrencyChange={setCurrency}
            />
          )}
          {activeTab === 'inbox' && canAccessTab(user.role, 'inbox') && (
            <InboxView
              conversations={conversations}
              messagesByConvId={messagesByConvId}
              templates={templates}
              teamMembers={teamMembers}
              currency={currency}
              currentUser={user}
              onSendMessage={handleSendMessage}
              onEditMessage={handleEditMessage}
              onSendTemplateMessage={handleSendTemplateMessage}
              onSimulateInbound={handleSimulateInbound}
              onToggleResolve={handleToggleResolve}
              onAssignAgent={handleAssignAgent}
              onStartNewChat={handleStartNewChat}
              onMarkConversationRead={handleMarkConversationRead}
              onToggleMobileSidebar={() => setIsMobileSidebarOpen(prev => !prev)}
              initialConvId={initialInboxConvId}
              onHandoverConversation={handleHandoverConversation}
              onResumeBot={handleResumeBot}
              onStartBotFlow={handleStartBotFlow}
              onOpenEnquiries={() => setActiveTab('enquiries')}
            />
          )}
          {activeTab === 'enquiries' && canAccessTab(user.role, 'enquiries') && (
            <EnquiriesView
              currentUser={user}
              teamMembers={teamMembers}
              onOpenChat={handleOpenChatFromEnquiries}
              onBadgeCountChange={setEnquiriesBadgeCount}
            />
          )}
          {activeTab === 'automations' && canAccessTab(user.role, 'automations') && (
            <AutomationsView
              flows={flows}
              templates={templates}
              currency={currency}
              onToggleStatus={handleToggleFlowStatus}
              onNavigate={setActiveTab}
            />
          )}
          {activeTab === 'calls' && canAccessTab(user.role, 'calls') && (
            <CallSheetsView
              onNavigate={canAccessTab(user.role, 'automations') ? setActiveTab : undefined}
              showTeamActivity={canSeeCallTeamActivity(user.role)}
            />
          )}
          {activeTab === 'payments' && canAccessTab(user.role, 'payments') && <PaymentLinksView />}
          {activeTab === 'campaigns' && canAccessTab(user.role, 'campaigns') && (
            <CampaignsView
              campaigns={campaigns}
              templates={templates}
              contacts={contacts}
              currency={currency}
              currentUser={user}
              onLaunchCampaign={handleLaunchCampaign}
              serverSendEnabled={serverSendEnabled}
              schedulingEnabled={schedulingEnabled}
              onCampaignAction={handleCampaignAction}
            />
          )}
          {activeTab === 'templates' && canAccessTab(user.role, 'templates') && (
            <TemplatesView
              templates={templates}
              wabaAccountName="Freedom Global Sports Network"
              displayPhoneNumber={status?.displayPhoneNumber || '+91 86558 51749'}
              currentUser={user}
              onCreateTemplate={handleCreateTemplate}
              onUpdateTemplate={handleUpdateTemplate}
              onSendTestTemplate={handleSendTestTemplate}
            />
          )}
          {activeTab === 'contacts' && canAccessTab(user.role, 'contacts') && (
            <ContactsView
              contacts={contacts}
              templates={templates}
              currency={currency}
              currentUser={user}
              onAddContact={handleAddContact}
              onUpdateContact={canManageContacts(user.role) ? handleUpdateContact : undefined}
              onBulkAddContacts={handleBulkAddContacts}
              onStartChat={handleStartChatWithContact}
              onAutoCategorizeContacts={handleAutoCategorizeContacts}
              onDirectSendTemplate={handleDirectSendTemplate}
            />
          )}
          {activeTab === 'settings' && canAccessTab(user.role, 'settings') && (
            <SettingsView
              status={status}
              currentUser={user}
              onConnectWaba={handleConnectWaba}
            />
          )}
        </div>
      </main>
    </div>
  );
}
