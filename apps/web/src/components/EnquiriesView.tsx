import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BotFlowConfig,
  BotSimulateResponse,
  EnquiryCategory,
  Message,
  User,
  WhatsappAutomationConfig,
  WhatsappAutomationLog,
  WhatsappLead,
  WhatsappLeadHistoryEntry,
  WhatsappLeadReports,
  WhatsappLeadStatus,
} from '../types';
import {
  getAutomationConfigApi,
  getAutomationLogsApi,
  getWhatsappLeadDetailApi,
  getWhatsappLeadReportsApi,
  getWhatsappLeadsApi,
  handoverConversationApi,
  replyToWhatsappLeadApi,
  resumeBotConversationApi,
  simulateBotApi,
  updateAutomationConfigApi,
  updateWhatsappLeadApi,
} from '../lib/api';
import { canAssignEnquiries, canManageBotConfig, canSeeEnquiryReports } from '../lib/permissions';
import { csvCell, csvText, downloadCsv } from '../lib/csv';

interface EnquiriesViewProps {
  currentUser: User | null;
  teamMembers: User[];
  onOpenChat?: (conversationId: string) => void;
  initialSubTab?: 'leads' | 'reports' | 'bot';
  onBadgeCountChange?: (count: number) => void;
}

const LEAD_STATUS_ORDER: WhatsappLeadStatus[] = [
  'NEW',
  'ASSIGNED',
  'CONTACTED',
  'IN_DISCUSSION',
  'FOLLOW_UP_REQUIRED',
  'CONVERTED',
  'CLOSED_NOT_INTERESTED',
  'UNRESPONSIVE',
];

const LEAD_STATUS_LABEL: Record<WhatsappLeadStatus, string> = {
  NEW: 'New',
  ASSIGNED: 'Assigned',
  CONTACTED: 'Contacted',
  IN_DISCUSSION: 'In Discussion',
  FOLLOW_UP_REQUIRED: 'Follow-up Required',
  CONVERTED: 'Converted',
  CLOSED_NOT_INTERESTED: 'Closed – Not Interested',
  UNRESPONSIVE: 'Unresponsive',
};

const LEAD_STATUS_TONE: Record<WhatsappLeadStatus, 'done' | 'live' | 'idle' | 'fail'> = {
  NEW: 'live',
  ASSIGNED: 'live',
  CONTACTED: 'done',
  IN_DISCUSSION: 'done',
  FOLLOW_UP_REQUIRED: 'live',
  CONVERTED: 'done',
  CLOSED_NOT_INTERESTED: 'idle',
  UNRESPONSIVE: 'fail',
};

const CATEGORY_LABEL: Record<EnquiryCategory, string> = {
  BROADCASTING: 'Broadcasting',
  COURSES: 'Media Courses',
  GENERAL: 'General Enquiry',
};

const EVENT_TYPE_OPTIONS = [
  'Cricket',
  'Football',
  'Basketball',
  'Volleyball',
  'Kabaddi',
  'Badminton',
  'Other sporting events',
];

const WEEKDAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' },
];

const fmtDateTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

const toDateTimeLocalValue = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const EnquiriesView: React.FC<EnquiriesViewProps> = ({
  currentUser,
  teamMembers,
  onOpenChat,
  initialSubTab = 'leads',
  onBadgeCountChange,
}) => {
  const showReports = canSeeEnquiryReports(currentUser?.role);
  const canAssign = canAssignEnquiries(currentUser?.role);
  const canEditBot = canManageBotConfig(currentUser?.role);

  const [subTab, setSubTab] = useState<'leads' | 'reports' | 'bot'>(initialSubTab);

  // ---- Enquiries list & filters
  const [leads, setLeads] = useState<WhatsappLead[]>([]);
  const [summary, setSummary] = useState({
    total: 0,
    newCount: 0,
    followUpsPending: 0,
    convertedCount: 0,
    humanHandoverCount: 0,
    byCategory: { BROADCASTING: 0, COURSES: 0, GENERAL: 0 } as Record<EnquiryCategory, number>,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [assignedFilter, setAssignedFilter] = useState<string>('ALL');
  const [eventTypeFilter, setEventTypeFilter] = useState<string>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [onlyFollowUps, setOnlyFollowUps] = useState(false);
  const [onlyHandover, setOnlyHandover] = useState(false);

  // ---- Selected Lead Detail Drawer
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailLead, setDetailLead] = useState<(WhatsappLead & { history: WhatsappLeadHistoryEntry[] }) | null>(null);
  const [detailMessages, setDetailMessages] = useState<Message[]>([]);
  const [editStatus, setEditStatus] = useState<WhatsappLeadStatus>('NEW');
  const [editDept, setEditDept] = useState('');
  const [editAssignee, setEditAssignee] = useState('');
  const [editFollowUp, setEditFollowUp] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingLead, setSavingLead] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [detailNotice, setDetailNotice] = useState<string | null>(null);

  // ---- Reports
  const [reportDays, setReportDays] = useState<number | 'all'>(30);
  const [reports, setReports] = useState<WhatsappLeadReports | null>(null);
  const [reportsLoading, setReportsLoading] = useState(false);

  // ---- Bot Settings & Simulator
  const [botConfig, setBotConfig] = useState<WhatsappAutomationConfig | null>(null);
  const [configSection, setConfigSection] = useState<'general' | 'menu' | 'broadcast' | 'courses' | 'support'>('general');
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState<string | null>(null);
  const [logs, setLogs] = useState<WhatsappAutomationLog[]>([]);

  const [simPhone, setSimPhone] = useState('919999900001');
  const [simInput, setSimInput] = useState('');
  const [simBusy, setSimBusy] = useState(false);
  const [simState, setSimState] = useState('IDLE');
  const [simTranscript, setSimTranscript] = useState<
    Array<{
      sender: 'CUSTOMER' | 'BOT';
      text: string;
      headerText?: string;
      buttons?: Array<{ id: string; title: string }>;
      rows?: Array<{ id: string; title: string; description?: string }>;
      leadCode?: string;
    }>
  >([]);

  const loadLeads = useCallback(async () => {
    try {
      const res = await getWhatsappLeadsApi({
        category: catFilter,
        status: statusFilter,
        department: deptFilter,
        assignedToId: assignedFilter,
        eventType: eventTypeFilter,
        search: search.trim() || undefined,
        from: dateFrom || undefined,
        to: dateTo || undefined,
        followUpPending: onlyFollowUps ? 'true' : undefined,
        humanHandover: onlyHandover ? 'true' : undefined,
      });
      setLeads(res.items || []);
      if (res.summary) {
        setSummary(res.summary);
        onBadgeCountChange?.(res.summary.newCount + res.summary.humanHandoverCount);
      }
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Could not load WhatsApp enquiries.');
    } finally {
      setLoading(false);
    }
  }, [
    catFilter,
    statusFilter,
    deptFilter,
    assignedFilter,
    eventTypeFilter,
    search,
    dateFrom,
    dateTo,
    onlyFollowUps,
    onlyHandover,
    onBadgeCountChange,
  ]);

  useEffect(() => {
    loadLeads();
  }, [loadLeads]);

  useEffect(() => {
    const timer = setInterval(loadLeads, 15000);
    return () => clearInterval(timer);
  }, [loadLeads]);

  const loadLeadDetail = useCallback(async (id: string) => {
    setSelectedLeadId(id);
    setDetailLoading(true);
    setDetailNotice(null);
    try {
      const res = await getWhatsappLeadDetailApi(id);
      setDetailLead(res.lead);
      setDetailMessages(res.messages || []);
      setEditStatus(res.lead.status);
      setEditDept(res.lead.department);
      setEditAssignee(res.lead.assignedToId || '');
      setEditFollowUp(toDateTimeLocalValue(res.lead.followUpAt));
      setEditNotes(res.lead.internalNotes || '');
    } catch (e: any) {
      setDetailNotice(e?.message || 'Could not load enquiry details.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const loadReports = useCallback(async () => {
    if (!showReports) return;
    setReportsLoading(true);
    try {
      setReports(await getWhatsappLeadReportsApi(reportDays));
    } catch {
      // ignore
    } finally {
      setReportsLoading(false);
    }
  }, [reportDays, showReports]);

  const loadBotTab = useCallback(async () => {
    if (!canEditBot) return;
    try {
      const [cfg, lgs] = await Promise.all([getAutomationConfigApi(), getAutomationLogsApi(50)]);
      setBotConfig(cfg);
      setLogs(lgs || []);
    } catch {
      // ignore
    }
  }, [canEditBot]);

  useEffect(() => {
    if (subTab === 'reports') loadReports();
    if (subTab === 'bot') loadBotTab();
  }, [subTab, loadReports, loadBotTab]);

  const handleSaveLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailLead) return;
    setSavingLead(true);
    setDetailNotice(null);
    try {
      await updateWhatsappLeadApi(detailLead.id, {
        status: editStatus,
        department: editDept,
        ...(canAssign ? { assignedToId: editAssignee || null } : {}),
        followUpAt: editFollowUp ? new Date(editFollowUp).toISOString() : null,
        internalNotes: editNotes,
      });
      await Promise.all([loadLeadDetail(detailLead.id), loadLeads()]);
      setDetailNotice('Lead updated successfully.');
    } catch (err: any) {
      setDetailNotice(err?.message || 'Could not update lead.');
    } finally {
      setSavingLead(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailLead || !replyText.trim()) return;
    setSendingReply(true);
    setDetailNotice(null);
    try {
      const res = await replyToWhatsappLeadApi(detailLead.id, replyText.trim());
      setReplyText('');
      if (!res.success && res.error) {
        setDetailNotice(`Message saved, Meta reported: ${res.error}`);
      } else {
        setDetailNotice('WhatsApp reply sent and automation paused for this chat.');
      }
      await Promise.all([loadLeadDetail(detailLead.id), loadLeads()]);
    } catch (err: any) {
      setDetailNotice(err?.message || 'Could not send reply.');
    } finally {
      setSendingReply(false);
    }
  };

  const handleToggleHandover = async (pause: boolean) => {
    if (!detailLead) return;
    try {
      if (pause) {
        await handoverConversationApi(detailLead.conversationId, { department: detailLead.department });
        setDetailNotice('Bot paused and marked as Human Support Required.');
      } else {
        await resumeBotConversationApi(detailLead.conversationId);
        setDetailNotice('Automation resumed for this customer.');
      }
      await Promise.all([loadLeadDetail(detailLead.id), loadLeads()]);
    } catch (err: any) {
      setDetailNotice(err?.message || 'Could not update handover state.');
    }
  };

  const exportCsv = () => {
    if (leads.length === 0) return;
    downloadCsv(
      `fgsn_whatsapp_enquiries_${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Lead ID',
        'Date',
        'Customer Name',
        'WhatsApp Number',
        'Email',
        'Organisation',
        'Category',
        'Department',
        'Event Type',
        'Event Name',
        'Location',
        'Event Date',
        'Services Required',
        'Course Interest',
        'Course Assistance',
        'Query',
        'Assigned To',
        'Status',
        'Follow-up At',
        'Internal Notes',
      ],
      leads.map(l => [
        csvCell(l.leadCode),
        csvCell(new Date(l.createdAt).toLocaleString('en-IN')),
        csvText(l.customerName || l.contact?.displayName || ''),
        csvCell(l.phone),
        csvText(l.email || ''),
        csvText(l.organization || ''),
        csvCell(CATEGORY_LABEL[l.category]),
        csvText(l.department),
        csvText(l.eventType || ''),
        csvText(l.eventName || ''),
        csvText(l.location || ''),
        csvText(l.eventDate || ''),
        csvText((l.servicesRequired || []).join('; ')),
        csvText(l.courseInterest || ''),
        csvText(l.courseAssistance || ''),
        csvText(l.queryText || ''),
        csvText(l.assignedToName || 'Unassigned'),
        csvCell(LEAD_STATUS_LABEL[l.status]),
        csvCell(l.followUpAt ? new Date(l.followUpAt).toLocaleString('en-IN') : ''),
        csvText(l.internalNotes || ''),
      ]),
    );
  };

  const updateFlowField = <K extends keyof BotFlowConfig>(key: K, val: BotFlowConfig[K]) => {
    setBotConfig(prev => {
      if (!prev) return prev;
      const base = prev.flowConfig || prev.defaultFlowConfig;
      if (!base) return prev;
      return {
        ...prev,
        flowConfig: { ...base, [key]: val },
      };
    });
  };

  const handleResetFlowTexts = async () => {
    if (!window.confirm('Reset all welcome texts, menu options, prompts, and support messages back to the default FGSN script? (Your Course/MasterClass URLs and Support Hours stay untouched.)')) return;
    setSavingConfig(true);
    setConfigMsg(null);
    try {
      const updated = await updateAutomationConfigApi({ resetFlowConfig: true });
      setBotConfig(updated);
      setConfigMsg('All bot texts & options reset to default FGSN configuration.');
    } catch (err: any) {
      setConfigMsg(err?.message || 'Could not reset texts.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botConfig) return;
    setSavingConfig(true);
    setConfigMsg(null);
    try {
      const updated = await updateAutomationConfigApi({
        botEnabled: botConfig.botEnabled,
        courseUrl: botConfig.courseUrl,
        masterClassUrl: botConfig.masterClassUrl,
        broadcastingDept: botConfig.broadcastingDept,
        coursesDept: botConfig.coursesDept,
        generalDept: botConfig.generalDept,
        supportTimezone: botConfig.supportTimezone,
        supportStartTime: botConfig.supportStartTime,
        supportEndTime: botConfig.supportEndTime,
        supportWorkingDays: botConfig.supportWorkingDays,
        flowConfig: botConfig.flowConfig,
      });
      setBotConfig(updated);
      setConfigMsg('FGSN WhatsApp automation configuration & messages saved.');
    } catch (err: any) {
      setConfigMsg(err?.message || 'Could not save configuration.');
    } finally {
      setSavingConfig(false);
    }
  };

  const runSimulation = async (opts: { text?: string; interactiveId?: string; interactiveTitle?: string; reset?: boolean }) => {
    setSimBusy(true);
    try {
      if (opts.reset) {
        await simulateBotApi({ phone: simPhone, reset: true });
        setSimTranscript([]);
        setSimState('IDLE');
        return;
      }
      const userLabel = opts.interactiveTitle || opts.text || 'Hi';
      setSimTranscript(prev => [...prev, { sender: 'CUSTOMER', text: userLabel }]);
      const res: BotSimulateResponse = await simulateBotApi({
        phone: simPhone,
        text: opts.text,
        interactiveId: opts.interactiveId,
        interactiveTitle: opts.interactiveTitle,
      });
      setSimState(res.stateAfter);
      const botEntries = (res.outbound || []).map((m, idx) => ({
        sender: 'BOT' as const,
        text: m.kind === 'text' ? m.text : m.bodyText,
        headerText: m.kind !== 'text' ? m.headerText : undefined,
        buttons: m.kind === 'buttons' ? m.buttons : undefined,
        rows: m.kind === 'list' ? m.rows : undefined,
        leadCode: idx === res.outbound.length - 1 ? res.leadCode : undefined,
      }));
      setSimTranscript(prev => [...prev, ...botEntries]);
      if (res.leadCode) loadLeads();
      loadBotTab();
    } catch (err: any) {
      setSimTranscript(prev => [...prev, { sender: 'BOT', text: `Error: ${err?.message || 'Simulation failed'}` }]);
    } finally {
      setSimBusy(false);
    }
  };

  const requirementSummary = (l: WhatsappLead) => {
    if (l.category === 'BROADCASTING') {
      return [l.eventType, l.eventName, l.location].filter(Boolean).join(' · ') || 'Broadcasting enquiry';
    }
    if (l.category === 'COURSES') {
      return [l.courseInterest, l.courseAssistance].filter(Boolean).join(' · ') || 'FGSN Learn enquiry';
    }
    return l.queryText?.slice(0, 80) || 'General enquiry';
  };

  const departmentsList = useMemo(() => {
    const base = ['Broadcasting Team', 'FGSN Learn Team', 'General Support'];
    for (const l of leads) {
      if (l.department && !base.includes(l.department)) base.push(l.department);
    }
    return base;
  }, [leads]);

  const resetFilters = () => {
    setSearch('');
    setCatFilter('ALL');
    setStatusFilter('ALL');
    setDeptFilter('ALL');
    setAssignedFilter('ALL');
    setEventTypeFilter('ALL');
    setDateFrom('');
    setDateTo('');
    setOnlyFollowUps(false);
    setOnlyHandover(false);
  };

  return (
    <div className="wa-bc-page wa-enq-page">
      {/* Top Toolbar + Sub-tabs */}
      <div className="wa-bc-toolbar wa-cs-toolbar">
        <p className="wa-bc-lede">
          Every enquiry captured by your 24/7 FGSN WhatsApp assistant — Broadcasting &amp; Media Production, FGSN Learn Courses &amp; Master Classes, General Support, and live human handovers.
        </p>
        <div className="wa-an-range" role="tablist" aria-label="WhatsApp Enquiries sections">
          <button type="button" role="tab" aria-selected={subTab === 'leads'} className={subTab === 'leads' ? 'is-active' : ''} onClick={() => setSubTab('leads')}>
            Enquiries ({summary.total})
          </button>
          {showReports && (
            <button type="button" role="tab" aria-selected={subTab === 'reports'} className={subTab === 'reports' ? 'is-active' : ''} onClick={() => setSubTab('reports')}>
              Reports
            </button>
          )}
          {canEditBot && (
            <button type="button" role="tab" aria-selected={subTab === 'bot'} className={subTab === 'bot' ? 'is-active' : ''} onClick={() => setSubTab('bot')}>
              Bot Settings &amp; Simulator
            </button>
          )}
        </div>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: ENQUIRIES LIST & LEAD MANAGEMENT                             */}
      {/* =================================================================== */}
      {subTab === 'leads' && (
        <>
          {/* Overview KPIs */}
          <div className="wa-bc-kpis">
            <div className="wa-bc-kpi">
              <div className="wa-bc-kpi-icon tone-teal">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              </div>
              <div className="wa-bc-kpi-body">
                <span className="wa-bc-kpi-label">Total enquiries</span>
                <div className="wa-bc-kpi-value">{summary.total}</div>
                <span className="wa-bc-kpi-foot">Broadcasting {summary.byCategory.BROADCASTING || 0} · Courses {summary.byCategory.COURSES || 0} · General {summary.byCategory.GENERAL || 0}</span>
              </div>
            </div>

            <div className="wa-bc-kpi">
              <div className="wa-bc-kpi-icon tone-amber">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
              </div>
              <div className="wa-bc-kpi-body">
                <span className="wa-bc-kpi-label">New enquiries</span>
                <div className="wa-bc-kpi-value">{summary.newCount}</div>
                <span className="wa-bc-kpi-foot">{summary.humanHandoverCount} awaiting human support</span>
              </div>
            </div>

            <div className="wa-bc-kpi">
              <div className="wa-bc-kpi-icon tone-slate">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
              </div>
              <div className="wa-bc-kpi-body">
                <span className="wa-bc-kpi-label">Follow-ups pending</span>
                <div className="wa-bc-kpi-value">{summary.followUpsPending}</div>
                <span className="wa-bc-kpi-foot">Scheduled or marked for follow-up</span>
              </div>
            </div>

            <div className="wa-bc-kpi">
              <div className="wa-bc-kpi-icon tone-green">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="20 6 9 17 4 12"/></svg>
              </div>
              <div className="wa-bc-kpi-body">
                <span className="wa-bc-kpi-label">Converted leads</span>
                <div className="wa-bc-kpi-value is-brand">{summary.convertedCount}</div>
                <span className="wa-bc-kpi-foot">
                  {summary.total > 0 ? `${((summary.convertedCount / summary.total) * 100).toFixed(1)}% conversion rate` : 'No enquiries yet'}
                </span>
              </div>
            </div>
          </div>

          {/* Quick Category Pills + Filters Card */}
          <div className="wa-bc-card">
            <div className="wa-bc-card-head" style={{ flexWrap: 'wrap', gap: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  className={`wa-enq-pill ${catFilter === 'ALL' && !onlyHandover && !onlyFollowUps ? 'is-active' : ''}`}
                  onClick={resetFilters}
                >
                  All ({summary.total})
                </button>
                <button
                  type="button"
                  className={`wa-enq-pill ${catFilter === 'BROADCASTING' ? 'is-active' : ''}`}
                  onClick={() => setCatFilter(catFilter === 'BROADCASTING' ? 'ALL' : 'BROADCASTING')}
                >
                  Broadcasting ({summary.byCategory.BROADCASTING || 0})
                </button>
                <button
                  type="button"
                  className={`wa-enq-pill ${catFilter === 'COURSES' ? 'is-active' : ''}`}
                  onClick={() => setCatFilter(catFilter === 'COURSES' ? 'ALL' : 'COURSES')}
                >
                  Media Courses ({summary.byCategory.COURSES || 0})
                </button>
                <button
                  type="button"
                  className={`wa-enq-pill ${catFilter === 'GENERAL' ? 'is-active' : ''}`}
                  onClick={() => setCatFilter(catFilter === 'GENERAL' ? 'ALL' : 'GENERAL')}
                >
                  General ({summary.byCategory.GENERAL || 0})
                </button>
                <button
                  type="button"
                  className={`wa-enq-pill ${onlyHandover ? 'is-active' : ''}`}
                  onClick={() => setOnlyHandover(v => !v)}
                >
                  Human Support ({summary.humanHandoverCount})
                </button>
                <button
                  type="button"
                  className={`wa-enq-pill ${onlyFollowUps ? 'is-active' : ''}`}
                  onClick={() => setOnlyFollowUps(v => !v)}
                >
                  Pending Follow-ups ({summary.followUpsPending})
                </button>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="wa-bc-act" onClick={loadLeads}>
                  Refresh
                </button>
                <button type="button" className="wa-bc-primary" onClick={exportCsv} disabled={leads.length === 0}>
                  Download CSV
                </button>
              </div>
            </div>

            {/* Filter Inputs */}
            <div className="wa-enq-filters">
              <input
                type="search"
                className="wa-enq-input"
                placeholder="Search name, phone, Lead ID, event, query..."
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              <select className="wa-enq-select" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="ALL">All Statuses</option>
                {LEAD_STATUS_ORDER.map(st => (
                  <option key={st} value={st}>
                    {LEAD_STATUS_LABEL[st]}
                  </option>
                ))}
              </select>
              <select className="wa-enq-select" value={deptFilter} onChange={e => setDeptFilter(e.target.value)}>
                <option value="ALL">All Departments</option>
                {departmentsList.map(d => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <select className="wa-enq-select" value={assignedFilter} onChange={e => setAssignedFilter(e.target.value)}>
                <option value="ALL">All Employees</option>
                <option value="UNASSIGNED">Unassigned</option>
                {teamMembers.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <select className="wa-enq-select" value={eventTypeFilter} onChange={e => setEventTypeFilter(e.target.value)}>
                <option value="ALL">All Event Types</option>
                {EVENT_TYPE_OPTIONS.map(ev => (
                  <option key={ev} value={ev}>
                    {ev}
                  </option>
                ))}
              </select>
              <input type="date" className="wa-enq-input" title="From date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
              <input type="date" className="wa-enq-input" title="To date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
            </div>

            {error && (
              <div className="wa-rr-notice is-error" style={{ margin: '12px 20px' }}>
                {error}
              </div>
            )}

            {/* Table */}
            <div style={{ overflowX: 'auto' }}>
              <table className="wa-bc-table">
                <thead>
                  <tr>
                    <th>Lead ID</th>
                    <th>Date</th>
                    <th>Customer</th>
                    <th>WhatsApp</th>
                    <th>Category</th>
                    <th>Requirement</th>
                    <th>Assigned To</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && (
                    <tr>
                      <td colSpan={9} style={{ textAlign: 'center', padding: 28, color: '#667781' }}>
                        Loading WhatsApp enquiries...
                      </td>
                    </tr>
                  )}
                  {!loading && leads.length === 0 && (
                    <tr>
                      <td colSpan={9} style={{ textAlign: 'center', padding: 28, color: '#667781' }}>
                        No WhatsApp enquiries match these filters yet. Incoming WhatsApp messages will automatically create enquiries here.
                      </td>
                    </tr>
                  )}
                  {!loading &&
                    leads.map(lead => (
                      <tr key={lead.id} onClick={() => loadLeadDetail(lead.id)} style={{ cursor: 'pointer' }}>
                        <td>
                          <div className="wa-bc-name">{lead.leadCode}</div>
                          {lead.humanHandover && (
                            <span className="wa-bc-tag" style={{ background: '#fff4d6', color: '#a86400', marginTop: 4 }}>
                              Human Support
                            </span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 12.5, color: '#54656f' }}>
                          {fmtDateTime(lead.createdAt)}
                        </td>
                        <td>
                          <div className="wa-bc-name">
                            {lead.customerName || lead.contact?.displayName || `+${lead.phone}`}
                          </div>
                          {lead.organization && (
                            <div style={{ fontSize: 12, color: '#667781' }}>{lead.organization}</div>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 13 }}>+{lead.phone}</td>
                        <td>
                          <span className="wa-bc-tag">{CATEGORY_LABEL[lead.category]}</span>
                          <div style={{ fontSize: 11.5, color: '#667781', marginTop: 3 }}>{lead.department}</div>
                        </td>
                        <td style={{ maxWidth: 260 }}>
                          <div style={{ fontSize: 13, color: '#111b21' }}>{requirementSummary(lead)}</div>
                          {lead.followUpAt && (
                            <div style={{ fontSize: 11.5, color: '#a86400', marginTop: 2 }}>
                              Follow-up: {fmtDateTime(lead.followUpAt)}
                            </div>
                          )}
                        </td>
                        <td>
                          <span style={{ fontSize: 13, color: lead.assignedToName ? '#111b21' : '#8696a0' }}>
                            {lead.assignedToName || 'Unassigned'}
                          </span>
                        </td>
                        <td>
                          <span className={`wa-bc-status tone-${LEAD_STATUS_TONE[lead.status]}`}>
                            <span className="wa-bc-status-dot" />
                            {LEAD_STATUS_LABEL[lead.status]}
                          </span>
                        </td>
                        <td onClick={e => e.stopPropagation()} style={{ whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button type="button" className="wa-bc-act" onClick={() => loadLeadDetail(lead.id)}>
                              View
                            </button>
                            {onOpenChat && (
                              <button
                                type="button"
                                className="wa-bc-act"
                                onClick={() => onOpenChat(lead.conversationId)}
                                title="Open conversation in Chats"
                              >
                                Chat
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* =================================================================== */}
      {/* TAB 2: REPORTS & ANALYTICS                                          */}
      {/* =================================================================== */}
      {subTab === 'reports' && showReports && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="wa-bc-card" style={{ padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h3 className="wa-bc-card-title" style={{ margin: 0 }}>FGSN WhatsApp Lead Performance</h3>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: '#667781' }}>
                Enquiry volume, department conversion, employee performance, and response speed.
              </p>
            </div>
            <div className="wa-an-range">
              {([
                { d: 7, l: '7 days' },
                { d: 30, l: '30 days' },
                { d: 90, l: '90 days' },
                { d: 'all', l: 'All time' },
              ] as const).map(opt => (
                <button
                  key={String(opt.d)}
                  type="button"
                  className={reportDays === opt.d ? 'is-active' : ''}
                  onClick={() => setReportDays(opt.d)}
                >
                  {opt.l}
                </button>
              ))}
            </div>
          </div>

          {reportsLoading && !reports && (
            <div className="wa-bc-card" style={{ padding: 28, textAlign: 'center', color: '#667781' }}>
              Calculating reports...
            </div>
          )}

          {reports && (
            <>
              <div className="wa-bc-kpis">
                <div className="wa-bc-kpi">
                  <div className="wa-bc-kpi-body">
                    <span className="wa-bc-kpi-label">Incoming enquiries</span>
                    <div className="wa-bc-kpi-value">{reports.total}</div>
                    <span className="wa-bc-kpi-foot">
                      Broadcasting {reports.byCategory.BROADCASTING} · Courses {reports.byCategory.COURSES} · General {reports.byCategory.GENERAL}
                    </span>
                  </div>
                </div>
                <div className="wa-bc-kpi">
                  <div className="wa-bc-kpi-body">
                    <span className="wa-bc-kpi-label">Overall conversion</span>
                    <div className="wa-bc-kpi-value is-brand">{reports.conversionRate}%</div>
                    <span className="wa-bc-kpi-foot">
                      Broadcasting {reports.broadcastingConversionRate}% · Courses {reports.coursesConversionRate}%
                    </span>
                  </div>
                </div>
                <div className="wa-bc-kpi">
                  <div className="wa-bc-kpi-body">
                    <span className="wa-bc-kpi-label">Avg first-response time</span>
                    <div className="wa-bc-kpi-value">
                      {reports.avgFirstResponseMinutes !== null ? `${reports.avgFirstResponseMinutes} min` : '—'}
                    </div>
                    <span className="wa-bc-kpi-foot">
                      {reports.pendingFollowUps} pending follow-ups ({reports.overdueFollowUps} overdue)
                    </span>
                  </div>
                </div>
                <div className="wa-bc-kpi">
                  <div className="wa-bc-kpi-body">
                    <span className="wa-bc-kpi-label">Human support &amp; unresponsive</span>
                    <div className="wa-bc-kpi-value">{reports.humanSupportRequests}</div>
                    <span className="wa-bc-kpi-foot">{reports.unresponsiveCount} marked unresponsive</span>
                  </div>
                </div>
              </div>

              <div className="wa-enq-grid-2">
                <div className="wa-bc-card">
                  <div className="wa-bc-card-head">
                    <h3 className="wa-bc-card-title">Employee Assignment &amp; Conversions</h3>
                  </div>
                  <table className="wa-bc-table">
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th>Assigned</th>
                        <th>In Progress</th>
                        <th>Follow-up</th>
                        <th>Converted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reports.employees.length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', color: '#667781', padding: 20 }}>
                            No enquiries assigned to employees in this period yet.
                          </td>
                        </tr>
                      ) : (
                        reports.employees.map(emp => (
                          <tr key={emp.id}>
                            <td><div className="wa-bc-name">{emp.name}</div></td>
                            <td>{emp.assigned}</td>
                            <td>{emp.inProgress}</td>
                            <td>{emp.pendingFollowUp}</td>
                            <td><strong>{emp.converted}</strong></td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="wa-bc-card">
                  <div className="wa-bc-card-head">
                    <h3 className="wa-bc-card-title">Status Pipeline &amp; Interests</h3>
                  </div>
                  <div style={{ padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {LEAD_STATUS_ORDER.map(st => (
                        <span key={st} className={`wa-bc-status tone-${LEAD_STATUS_TONE[st]}`}>
                          {LEAD_STATUS_LABEL[st]}: <strong>{reports.byStatus[st] || 0}</strong>
                        </span>
                      ))}
                    </div>
                    {reports.eventTypes.length > 0 && (
                      <div>
                        <strong style={{ fontSize: 12.5, color: '#54656f' }}>Broadcasting Event Types</strong>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                          {reports.eventTypes.map(et => (
                            <span key={et.name} className="wa-bc-tag">
                              {et.name}: {et.count}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {reports.courseInterests.length > 0 && (
                      <div>
                        <strong style={{ fontSize: 12.5, color: '#54656f' }}>Course Registration Interests</strong>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                          {reports.courseInterests.map(ci => (
                            <span key={ci.name} className="wa-bc-tag">
                              {ci.name}: {ci.count}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: BOT SETTINGS & FLOW SIMULATOR                                */}
      {/* =================================================================== */}
      {subTab === 'bot' && canEditBot && (
        <div className="wa-enq-grid-2">
          {/* Config Form */}
          <form className="wa-bc-card" onSubmit={handleSaveConfig} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 className="wa-bc-card-title" style={{ margin: 0 }}>FGSN WhatsApp Bot Configuration</h3>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#667781' }}>
                  Update course links, support hours, and department routing live.
                </p>
              </div>
              {botConfig && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={botConfig.botEnabled}
                    onChange={e => setBotConfig({ ...botConfig, botEnabled: e.target.checked })}
                  />
                  Bot Active (24/7)
                </label>
              )}
            </div>

            {botConfig && (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, borderBottom: '1px solid #eef0f2', paddingBottom: 10 }}>
                  {([
                    { id: 'general', label: 'Links & Hours' },
                    { id: 'menu', label: 'Welcome & Menu' },
                    { id: 'broadcast', label: 'Broadcasting Options' },
                    { id: 'courses', label: 'Courses & Links Msg' },
                    { id: 'support', label: 'General & Human' },
                  ] as const).map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      className={`wa-enq-pill ${configSection === tab.id ? 'is-active' : ''}`}
                      onClick={() => setConfigSection(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {configSection === 'general' && (
                  <>
                    <label className="wa-enq-field">
                      <span>Professional Media Courses URL (FGSN Learn)</span>
                      <input
                        type="url"
                        className="wa-enq-input"
                        placeholder="https://... (Leave blank while pending)"
                        value={botConfig.courseUrl}
                        onChange={e => setBotConfig({ ...botConfig, courseUrl: e.target.value })}
                      />
                    </label>

                    <label className="wa-enq-field">
                      <span>Master Classes Registration URL</span>
                      <input
                        type="url"
                        className="wa-enq-input"
                        placeholder="https://... (Leave blank while pending)"
                        value={botConfig.masterClassUrl}
                        onChange={e => setBotConfig({ ...botConfig, masterClassUrl: e.target.value })}
                      />
                    </label>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                      <label className="wa-enq-field">
                        <span>Broadcasting Dept</span>
                        <input
                          type="text"
                          className="wa-enq-input"
                          value={botConfig.broadcastingDept}
                          onChange={e => setBotConfig({ ...botConfig, broadcastingDept: e.target.value })}
                        />
                      </label>
                      <label className="wa-enq-field">
                        <span>Courses Dept</span>
                        <input
                          type="text"
                          className="wa-enq-input"
                          value={botConfig.coursesDept}
                          onChange={e => setBotConfig({ ...botConfig, coursesDept: e.target.value })}
                        />
                      </label>
                      <label className="wa-enq-field">
                        <span>General Dept</span>
                        <input
                          type="text"
                          className="wa-enq-input"
                          value={botConfig.generalDept}
                          onChange={e => setBotConfig({ ...botConfig, generalDept: e.target.value })}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                      <label className="wa-enq-field">
                        <span>Support Timezone</span>
                        <input
                          type="text"
                          className="wa-enq-input"
                          value={botConfig.supportTimezone}
                          onChange={e => setBotConfig({ ...botConfig, supportTimezone: e.target.value })}
                        />
                      </label>
                      <label className="wa-enq-field">
                        <span>Start Time</span>
                        <input
                          type="time"
                          className="wa-enq-input"
                          value={botConfig.supportStartTime}
                          onChange={e => setBotConfig({ ...botConfig, supportStartTime: e.target.value })}
                        />
                      </label>
                      <label className="wa-enq-field">
                        <span>End Time</span>
                        <input
                          type="time"
                          className="wa-enq-input"
                          value={botConfig.supportEndTime}
                          onChange={e => setBotConfig({ ...botConfig, supportEndTime: e.target.value })}
                        />
                      </label>
                    </div>

                    <div>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: '#54656f' }}>Support Working Days</span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 6 }}>
                        {WEEKDAYS.map(w => {
                          const checked = botConfig.supportWorkingDays.includes(w.day);
                          return (
                            <label key={w.day} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => {
                                  const next = e.target.checked
                                    ? [...botConfig.supportWorkingDays, w.day]
                                    : botConfig.supportWorkingDays.filter(d => d !== w.day);
                                  setBotConfig({ ...botConfig, supportWorkingDays: next });
                                }}
                              />
                              {w.label}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {configSection === 'menu' && botConfig.flowConfig && (
                  <>
                    <label className="wa-enq-field">
                      <span>Welcome Header (max 60 chars)</span>
                      <input
                        type="text"
                        maxLength={60}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.welcomeHeader}
                        onChange={e => updateFlowField('welcomeHeader', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Welcome &amp; Main Menu Message</span>
                      <textarea
                        rows={7}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.welcomeMessage}
                        onChange={e => updateFlowField('welcomeMessage', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Return to Main Menu Message</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.returnMenuMessage}
                        onChange={e => updateFlowField('returnMenuMessage', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>WhatsApp List Button Label (max 20 chars)</span>
                      <input
                        type="text"
                        maxLength={20}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.menuButtonLabel}
                        onChange={e => updateFlowField('menuButtonLabel', e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#54656f' }}>
                        Main Menu Interactive List Options (Title max 24 chars, Description max 72 chars)
                      </span>
                      {botConfig.flowConfig.menuOptions.map((opt, idx) => (
                        <div key={opt.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: 8 }}>
                          <input
                            type="text"
                            maxLength={24}
                            className="wa-enq-input"
                            value={opt.title}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.menuOptions];
                              next[idx] = { ...next[idx], title: e.target.value };
                              updateFlowField('menuOptions', next);
                            }}
                          />
                          <input
                            type="text"
                            maxLength={72}
                            className="wa-enq-input"
                            value={opt.description}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.menuOptions];
                              next[idx] = { ...next[idx], description: e.target.value };
                              updateFlowField('menuOptions', next);
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {configSection === 'broadcast' && botConfig.flowConfig && (
                  <>
                    <label className="wa-enq-field">
                      <span>Step 1 – Event Type Prompt</span>
                      <textarea
                        rows={3}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.broadcastEventPrompt}
                        onChange={e => updateFlowField('broadcastEventPrompt', e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: '#54656f' }}>
                          Sporting Event Options (up to 10, max 24 chars)
                        </span>
                        {botConfig.flowConfig.eventTypes.length < 10 && (
                          <button
                            type="button"
                            className="wa-bc-act"
                            onClick={() =>
                              updateFlowField('eventTypes', [
                                ...botConfig.flowConfig!.eventTypes,
                                { id: `EVT_${Date.now()}`, title: 'New Sport' },
                              ])
                            }
                          >
                            + Add Sport
                          </button>
                        )}
                      </div>
                      {botConfig.flowConfig.eventTypes.map((ev, idx) => (
                        <div key={ev.id} style={{ display: 'flex', gap: 6 }}>
                          <input
                            type="text"
                            maxLength={24}
                            className="wa-enq-input"
                            value={ev.title}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.eventTypes];
                              next[idx] = { ...next[idx], title: e.target.value };
                              updateFlowField('eventTypes', next);
                            }}
                          />
                          {botConfig.flowConfig!.eventTypes.length > 1 && (
                            <button
                              type="button"
                              className="wa-bc-act"
                              onClick={() =>
                                updateFlowField(
                                  'eventTypes',
                                  botConfig.flowConfig!.eventTypes.filter((_, i) => i !== idx),
                                )
                              }
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                    <label className="wa-enq-field">
                      <span>Step 2 – Event Details Prompt</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.broadcastDetailsPrompt}
                        onChange={e => updateFlowField('broadcastDetailsPrompt', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Step 3 – Services Prompt</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.broadcastServicesPrompt}
                        onChange={e => updateFlowField('broadcastServicesPrompt', e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: '#54656f' }}>
                          Broadcasting Services List (Short Title max 24 chars, Full Name)
                        </span>
                        {botConfig.flowConfig.broadcastServices.length < 10 && (
                          <button
                            type="button"
                            className="wa-bc-act"
                            onClick={() =>
                              updateFlowField('broadcastServices', [
                                ...botConfig.flowConfig!.broadcastServices,
                                { id: `SVC_${Date.now()}`, title: 'New Service', fullTitle: 'New Broadcasting Service' },
                              ])
                            }
                          >
                            + Add Service
                          </button>
                        )}
                      </div>
                      {botConfig.flowConfig.broadcastServices.map((sv, idx) => (
                        <div key={sv.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr auto', gap: 6 }}>
                          <input
                            type="text"
                            maxLength={24}
                            className="wa-enq-input"
                            value={sv.title}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.broadcastServices];
                              next[idx] = { ...next[idx], title: e.target.value };
                              updateFlowField('broadcastServices', next);
                            }}
                          />
                          <input
                            type="text"
                            maxLength={72}
                            className="wa-enq-input"
                            value={sv.fullTitle}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.broadcastServices];
                              next[idx] = { ...next[idx], fullTitle: e.target.value };
                              updateFlowField('broadcastServices', next);
                            }}
                          />
                          {botConfig.flowConfig!.broadcastServices.length > 1 && (
                            <button
                              type="button"
                              className="wa-bc-act"
                              onClick={() =>
                                updateFlowField(
                                  'broadcastServices',
                                  botConfig.flowConfig!.broadcastServices.filter((_, i) => i !== idx),
                                )
                              }
                            >
                              ×
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                    <label className="wa-enq-field">
                      <span>Step 4 – Contact Information Prompt</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.broadcastContactPrompt}
                        onChange={e => updateFlowField('broadcastContactPrompt', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Step 5 – Confirmation Message (supports {'{DEPARTMENT}'})</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.broadcastConfirmMessage}
                        onChange={e => updateFlowField('broadcastConfirmMessage', e.target.value)}
                      />
                    </label>
                  </>
                )}

                {configSection === 'courses' && botConfig.flowConfig && (
                  <>
                    <label className="wa-enq-field">
                      <span>Step 1 – Course Interest Prompt</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.courseInterestPrompt}
                        onChange={e => updateFlowField('courseInterestPrompt', e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                      {botConfig.flowConfig.courseInterestButtons.map((b, idx) => (
                        <label key={b.id} className="wa-enq-field">
                          <span>Button {idx + 1} (max 20)</span>
                          <input
                            type="text"
                            maxLength={20}
                            className="wa-enq-input"
                            value={b.title}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.courseInterestButtons];
                              next[idx] = { ...next[idx], title: e.target.value };
                              updateFlowField('courseInterestButtons', next);
                            }}
                          />
                        </label>
                      ))}
                    </div>
                    <label className="wa-enq-field">
                      <span>Step 2 – Links Intro Text</span>
                      <textarea
                        rows={2}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.courseLinksIntro}
                        onChange={e => updateFlowField('courseLinksIntro', e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <label className="wa-enq-field">
                        <span>Courses Section Title</span>
                        <input
                          type="text"
                          className="wa-enq-input"
                          value={botConfig.flowConfig.courseTitle}
                          onChange={e => updateFlowField('courseTitle', e.target.value)}
                        />
                      </label>
                      <label className="wa-enq-field">
                        <span>Master Classes Section Title</span>
                        <input
                          type="text"
                          className="wa-enq-input"
                          value={botConfig.flowConfig.masterClassTitle}
                          onChange={e => updateFlowField('masterClassTitle', e.target.value)}
                        />
                      </label>
                      <label className="wa-enq-field">
                        <span>Courses Description</span>
                        <textarea
                          rows={2}
                          className="wa-enq-input"
                          value={botConfig.flowConfig.courseDescription}
                          onChange={e => updateFlowField('courseDescription', e.target.value)}
                        />
                      </label>
                      <label className="wa-enq-field">
                        <span>Master Classes Description</span>
                        <textarea
                          rows={2}
                          className="wa-enq-input"
                          value={botConfig.flowConfig.masterClassDescription}
                          onChange={e => updateFlowField('masterClassDescription', e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="wa-enq-field">
                      <span>Step 3 – Follow-up Assistance Prompt</span>
                      <input
                        type="text"
                        className="wa-enq-input"
                        value={botConfig.flowConfig.courseAssistancePrompt}
                        onChange={e => updateFlowField('courseAssistancePrompt', e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#54656f' }}>Assistance List Options</span>
                      {botConfig.flowConfig.courseAssistOptions.map((o, idx) => (
                        <div key={o.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: 8 }}>
                          <input
                            type="text"
                            maxLength={24}
                            className="wa-enq-input"
                            value={o.title}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.courseAssistOptions];
                              next[idx] = { ...next[idx], title: e.target.value };
                              updateFlowField('courseAssistOptions', next);
                            }}
                          />
                          <input
                            type="text"
                            maxLength={72}
                            className="wa-enq-input"
                            value={o.description}
                            onChange={e => {
                              const next = [...botConfig.flowConfig!.courseAssistOptions];
                              next[idx] = { ...next[idx], description: e.target.value };
                              updateFlowField('courseAssistOptions', next);
                            }}
                          />
                        </div>
                      ))}
                    </div>
                    <label className="wa-enq-field">
                      <span>Step 4 – Course Lead Capture Prompt</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.courseCapturePrompt}
                        onChange={e => updateFlowField('courseCapturePrompt', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Course Enquiry Confirmation (supports {'{DEPARTMENT}'})</span>
                      <textarea
                        rows={3}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.courseConfirmMessage}
                        onChange={e => updateFlowField('courseConfirmMessage', e.target.value)}
                      />
                    </label>
                  </>
                )}

                {configSection === 'support' && botConfig.flowConfig && (
                  <>
                    <label className="wa-enq-field">
                      <span>General Enquiry Prompt</span>
                      <textarea
                        rows={3}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.generalEnquiryPrompt}
                        onChange={e => updateFlowField('generalEnquiryPrompt', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>General Enquiry Confirmation</span>
                      <textarea
                        rows={3}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.generalConfirmMessage}
                        onChange={e => updateFlowField('generalConfirmMessage', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Human Support Message (supports {'{DEPARTMENT}'})</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.humanSupportMessage}
                        onChange={e => updateFlowField('humanSupportMessage', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Outside Support Hours Message (supports {'{DEPARTMENT}'})</span>
                      <textarea
                        rows={4}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.outsideHoursMessage}
                        onChange={e => updateFlowField('outsideHoursMessage', e.target.value)}
                      />
                    </label>
                    <label className="wa-enq-field">
                      <span>Invalid Response Fallback Message</span>
                      <textarea
                        rows={3}
                        className="wa-enq-input"
                        value={botConfig.flowConfig.invalidResponseMessage}
                        onChange={e => updateFlowField('invalidResponseMessage', e.target.value)}
                      />
                    </label>
                  </>
                )}

                {configMsg && <div className="wa-rr-notice">{configMsg}</div>}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    className="wa-bc-act"
                    disabled={savingConfig}
                    onClick={handleResetFlowTexts}
                  >
                    Reset Texts to Default
                  </button>
                  <button type="submit" className="wa-bc-primary" disabled={savingConfig}>
                    {savingConfig ? 'Saving...' : 'Save All Changes'}
                  </button>
                </div>
              </>
            )}
          </form>

          {/* Interactive Flow Simulator */}
          <div className="wa-bc-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h3 className="wa-bc-card-title" style={{ margin: 0 }}>Interactive Bot Flow Simulator</h3>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#667781' }}>
                  Test the full WhatsApp state machine without sending real Meta messages.
                </p>
              </div>
              <span className="wa-bc-tag">State: {simState}</span>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="text"
                className="wa-enq-input"
                style={{ maxWidth: 180 }}
                value={simPhone}
                onChange={e => setSimPhone(e.target.value)}
                placeholder="Test phone"
              />
              <button
                type="button"
                className="wa-bc-primary"
                disabled={simBusy}
                onClick={() => runSimulation({ text: 'Hi' })}
              >
                Send "Hi"
              </button>
              <button
                type="button"
                className="wa-bc-act"
                disabled={simBusy}
                onClick={() => runSimulation({ reset: true })}
              >
                Reset Session
              </button>
            </div>

            <div className="wa-enq-sim-box">
              {simTranscript.length === 0 ? (
                <div style={{ color: '#667781', fontSize: 13, textAlign: 'center', padding: 24 }}>
                  Click <strong>Send "Hi"</strong> above to start a test conversation.
                </div>
              ) : (
                simTranscript.map((msg, i) => (
                  <div key={i} className={`wa-enq-sim-msg ${msg.sender === 'CUSTOMER' ? 'is-user' : 'is-bot'}`}>
                    {msg.headerText && <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 4 }}>{msg.headerText}</div>}
                    <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{msg.text}</div>
                    {msg.leadCode && (
                      <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 700, color: '#008069' }}>
                        Created Lead: {msg.leadCode}
                      </div>
                    )}
                    {msg.buttons && msg.buttons.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                        {msg.buttons.map(b => (
                          <button
                            key={b.id}
                            type="button"
                            className="wa-bc-act"
                            disabled={simBusy}
                            onClick={() => runSimulation({ interactiveId: b.id, interactiveTitle: b.title })}
                          >
                            {b.title}
                          </button>
                        ))}
                      </div>
                    )}
                    {msg.rows && msg.rows.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
                        {msg.rows.map(r => (
                          <button
                            key={r.id}
                            type="button"
                            className="wa-bc-act"
                            style={{ textAlign: 'left', justifyContent: 'flex-start' }}
                            disabled={simBusy}
                            onClick={() => runSimulation({ interactiveId: r.id, interactiveTitle: r.title })}
                          >
                            <strong>{r.title}</strong>
                            {r.description ? ` — ${r.description}` : ''}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              style={{ display: 'flex', gap: 8 }}
              onSubmit={e => {
                e.preventDefault();
                if (!simInput.trim() || simBusy) return;
                const val = simInput.trim();
                setSimInput('');
                runSimulation({ text: val });
              }}
            >
              <input
                type="text"
                className="wa-enq-input"
                placeholder="Type a reply (e.g. event details, 1, 2, MENU, HUMAN, BACK)..."
                value={simInput}
                onChange={e => setSimInput(e.target.value)}
              />
              <button type="submit" className="wa-bc-primary" disabled={simBusy || !simInput.trim()}>
                Send
              </button>
            </form>
          </div>

          {/* Automation Logs */}
          <div className="wa-bc-card" style={{ gridColumn: '1 / -1' }}>
            <div className="wa-bc-card-head">
              <h3 className="wa-bc-card-title">Recent Automation Execution Logs</h3>
              <button type="button" className="wa-bc-act" onClick={loadBotTab}>
                Refresh Logs
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="wa-bc-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Phone</th>
                    <th>Event</th>
                    <th>State Transition</th>
                    <th>Error / Details</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: 20, color: '#667781' }}>
                        No automation events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    logs.map(log => (
                      <tr key={log.id}>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{fmtDateTime(log.createdAt)}</td>
                        <td>{log.phone ? `+${log.phone}` : '—'}</td>
                        <td><span className="wa-bc-tag">{log.eventType}</span></td>
                        <td style={{ fontSize: 12.5 }}>
                          {log.stateBefore || '—'} → <strong>{log.stateAfter || '—'}</strong>
                        </td>
                        <td style={{ fontSize: 12.5, color: log.errorMessage ? '#b3261e' : '#54656f' }}>
                          {log.errorMessage || (log.detailsJson ? JSON.stringify(log.detailsJson) : '—')}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* LEAD DETAIL MODAL / DRAWER                                          */}
      {/* =================================================================== */}
      {selectedLeadId && (
        <div
          className="wa-enq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setSelectedLeadId(null)}
        >
          <div className="wa-enq-modal" onClick={e => e.stopPropagation()}>
            <div className="wa-enq-modal-head">
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <h3 style={{ margin: 0 }}>
                    {detailLead ? `${detailLead.leadCode} — ${detailLead.customerName || `+${detailLead.phone}`}` : 'Loading Enquiry...'}
                  </h3>
                  {detailLead && (
                    <span className={`wa-bc-status tone-${LEAD_STATUS_TONE[detailLead.status]}`}>
                      <span className="wa-bc-status-dot" />
                      {LEAD_STATUS_LABEL[detailLead.status]}
                    </span>
                  )}
                  {detailLead?.humanHandover && (
                    <span className="wa-bc-status tone-live">Human Support Required</span>
                  )}
                  {detailLead?.outsideSupportHours && (
                    <span className="wa-bc-status tone-idle">Outside Hours</span>
                  )}
                </div>
                {detailLead && (
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: '#667781' }}>
                    +{detailLead.phone} · {CATEGORY_LABEL[detailLead.category]} · {detailLead.department} · Created {fmtDateTime(detailLead.createdAt)}
                  </p>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {detailLead && (
                  <>
                    <a
                      href={`https://wa.me/${detailLead.phone.replace(/[^0-9]/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                      className="wa-bc-act"
                      style={{ textDecoration: 'none' }}
                    >
                      wa.me
                    </a>
                    {onOpenChat && (
                      <button
                        type="button"
                        className="wa-bc-act"
                        onClick={() => {
                          setSelectedLeadId(null);
                          onOpenChat(detailLead.conversationId);
                        }}
                      >
                        Open in Chats
                      </button>
                    )}
                    {detailLead.conversation?.botPaused ? (
                      <button type="button" className="wa-bc-act" onClick={() => handleToggleHandover(false)}>
                        Resume Bot
                      </button>
                    ) : (
                      <button type="button" className="wa-bc-act" onClick={() => handleToggleHandover(true)}>
                        Take Over (Pause Bot)
                      </button>
                    )}
                  </>
                )}
                <button type="button" className="wa-bc-act" onClick={() => setSelectedLeadId(null)}>
                  Close
                </button>
              </div>
            </div>

            {detailLoading || !detailLead ? (
              <div style={{ padding: 32, textAlign: 'center', color: '#667781' }}>Loading enquiry details...</div>
            ) : (
              <div className="wa-enq-modal-body">
                {/* Left Column: Customer Info, Structured Answers & Management Form */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="wa-enq-panel">
                    <h4>Customer &amp; Enquiry Details</h4>
                    <div className="wa-enq-kv">
                      <div><span>Customer Name</span><strong>{detailLead.customerName || '—'}</strong></div>
                      <div><span>WhatsApp</span><strong>+{detailLead.phone}</strong></div>
                      <div><span>Preferred Phone</span><strong>{detailLead.preferredPhone || '—'}</strong></div>
                      <div><span>Email</span><strong>{detailLead.email || '—'}</strong></div>
                      <div><span>Organisation</span><strong>{detailLead.organization || '—'}</strong></div>
                      <div><span>Designation / Occupation</span><strong>{detailLead.designation || detailLead.occupation || '—'}</strong></div>
                    </div>

                    {detailLead.category === 'BROADCASTING' && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #eef0f2' }}>
                        <strong style={{ fontSize: 12.5, color: '#008069' }}>Broadcasting Requirements</strong>
                        <div className="wa-enq-kv" style={{ marginTop: 8 }}>
                          <div><span>Sport / Event Type</span><strong>{detailLead.eventType || '—'}</strong></div>
                          <div><span>Event Name</span><strong>{detailLead.eventName || '—'}</strong></div>
                          <div><span>Location</span><strong>{detailLead.location || '—'}</strong></div>
                          <div><span>Expected Date</span><strong>{detailLead.eventDate || '—'}</strong></div>
                          <div><span>Matches / Days</span><strong>{detailLead.eventDays || '—'}</strong></div>
                          <div><span>Audience Size</span><strong>{detailLead.audienceSize || '—'}</strong></div>
                        </div>
                        {detailLead.servicesRequired && detailLead.servicesRequired.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                            {detailLead.servicesRequired.map((s, i) => (
                              <span key={i} className="wa-bc-tag">{s}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {detailLead.category === 'COURSES' && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #eef0f2' }}>
                        <strong style={{ fontSize: 12.5, color: '#008069' }}>FGSN Learn Details</strong>
                        <div className="wa-enq-kv" style={{ marginTop: 8 }}>
                          <div><span>Course Interest</span><strong>{detailLead.courseInterest || '—'}</strong></div>
                          <div><span>Assistance</span><strong>{detailLead.courseAssistance || '—'}</strong></div>
                          <div><span>Area of Interest</span><strong>{detailLead.areaOfInterest || '—'}</strong></div>
                        </div>
                      </div>
                    )}

                    {detailLead.queryText && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #eef0f2' }}>
                        <strong style={{ fontSize: 12.5, color: '#54656f' }}>Submitted Query / Message</strong>
                        <p style={{ margin: '6px 0 0', fontSize: 13, whiteSpace: 'pre-wrap' }}>{detailLead.queryText}</p>
                      </div>
                    )}
                  </div>

                  {/* Management Form */}
                  <form className="wa-enq-panel" onSubmit={handleSaveLead}>
                    <h4>Lead Status &amp; Assignment</h4>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 8 }}>
                      <label className="wa-enq-field">
                        <span>Status</span>
                        <select className="wa-enq-select" value={editStatus} onChange={e => setEditStatus(e.target.value as WhatsappLeadStatus)}>
                          {LEAD_STATUS_ORDER.map(st => (
                            <option key={st} value={st}>{LEAD_STATUS_LABEL[st]}</option>
                          ))}
                        </select>
                      </label>
                      <label className="wa-enq-field">
                        <span>Department</span>
                        <select
                          className="wa-enq-select"
                          value={editDept}
                          disabled={!canAssign}
                          onChange={e => setEditDept(e.target.value)}
                        >
                          {departmentsList.map(d => (
                            <option key={d} value={d}>{d}</option>
                          ))}
                        </select>
                      </label>
                      <label className="wa-enq-field">
                        <span>Assigned Employee</span>
                        <select
                          className="wa-enq-select"
                          value={editAssignee}
                          disabled={!canAssign}
                          onChange={e => setEditAssignee(e.target.value)}
                        >
                          <option value="">Unassigned</option>
                          {teamMembers.map(m => (
                            <option key={m.id} value={m.id}>
                              {m.name}{m.department ? ` (${m.department})` : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="wa-enq-field">
                        <span>Follow-up Date &amp; Time</span>
                        <input
                          type="datetime-local"
                          className="wa-enq-input"
                          value={editFollowUp}
                          onChange={e => setEditFollowUp(e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="wa-enq-field" style={{ marginTop: 10 }}>
                      <span>Internal Team Notes</span>
                      <textarea
                        className="wa-enq-input"
                        rows={3}
                        placeholder="Add call notes, pricing discussed, next steps..."
                        value={editNotes}
                        onChange={e => setEditNotes(e.target.value)}
                      />
                    </label>
                    {detailNotice && <div className="wa-rr-notice" style={{ marginTop: 10 }}>{detailNotice}</div>}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
                      <button type="submit" className="wa-bc-primary" disabled={savingLead}>
                        {savingLead ? 'Saving...' : 'Save Lead Changes'}
                      </button>
                    </div>
                  </form>

                  {/* Audit History */}
                  <div className="wa-enq-panel">
                    <h4>Lead Status History</h4>
                    {(!detailLead.history || detailLead.history.length === 0) ? (
                      <p style={{ fontSize: 13, color: '#667781', margin: '8px 0 0' }}>No history entries yet.</p>
                    ) : (
                      <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {detailLead.history.map(h => (
                          <li key={h.id} style={{ fontSize: 12.5, borderLeft: '2px solid #00a884', paddingLeft: 10 }}>
                            <div>
                              <strong>{h.byName}</strong> · <span style={{ color: '#667781' }}>{fmtDateTime(h.createdAt)}</span>
                            </div>
                            <div style={{ color: '#111b21' }}>{h.note || h.action}</div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Right Column: Complete WhatsApp Conversation History + Direct Reply */}
                <div className="wa-enq-panel" style={{ display: 'flex', flexDirection: 'column', minHeight: 420 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <h4 style={{ margin: 0 }}>WhatsApp Conversation History</h4>
                    <span className="wa-bc-tag">
                      Bot: {detailLead.conversation?.botPaused ? 'Paused (Human)' : detailLead.conversation?.botState || 'ACTIVE'}
                    </span>
                  </div>

                  <div className="wa-enq-sim-box" style={{ flex: 1, maxHeight: 420 }}>
                    {detailMessages.length === 0 ? (
                      <p style={{ color: '#667781', fontSize: 13, textAlign: 'center' }}>No messages yet.</p>
                    ) : (
                      detailMessages.map(m => (
                        <div
                          key={m.id}
                          className={`wa-enq-sim-msg ${m.direction === 'INBOUND' ? 'is-user' : 'is-bot'}`}
                        >
                          <div style={{ fontSize: 11, fontWeight: 600, color: '#54656f', marginBottom: 2 }}>
                            {m.direction === 'INBOUND'
                              ? (detailLead.customerName || `+${detailLead.phone}`)
                              : `${m.authorName || 'FGSN Team'}${m.authorRole ? ` · ${m.authorRole}` : ''}`}
                          </div>
                          <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{m.content}</div>
                          <div style={{ fontSize: 10.5, color: '#8696a0', marginTop: 4, textAlign: 'right' }}>
                            {fmtDateTime(m.timestamp)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <form onSubmit={handleSendReply} style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <input
                      type="text"
                      className="wa-enq-input"
                      placeholder="Reply directly on WhatsApp (pauses bot)..."
                      value={replyText}
                      onChange={e => setReplyText(e.target.value)}
                    />
                    <button type="submit" className="wa-bc-primary" disabled={sendingReply || !replyText.trim()}>
                      {sendingReply ? 'Sending...' : 'Send Reply'}
                    </button>
                  </form>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
