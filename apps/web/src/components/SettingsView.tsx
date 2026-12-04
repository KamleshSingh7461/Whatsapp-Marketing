import React, { useEffect, useState } from 'react';
import {
  User,
  Role,
  WhatsappStatus,
  GoogleSheetsBackupLog,
  GoogleSheetsBackupStatus,
  EmailBackupLog,
  EmailBackupStatus,
} from '../types';
import {
  createInviteApi,
  deleteTeamMemberApi,
  getTeamMembersApi,
  getInvitesApi,
  revokeInviteApi,
  PendingInvite,
  getPaymentMethodsApi,
  addPaymentMethodApi,
  setDefaultPaymentMethodApi,
  deletePaymentMethodApi,
  getMetaBillingStatusApi,
  getWebhookStatusApi,
  testWebhookPingApi,
  updateTeamMemberDepartmentApi,
  getGoogleSheetsBackupApi,
  updateGoogleSheetsBackupApi,
  createGoogleBackupSheetApi,
  syncGoogleSheetsNowApi,
  getGoogleSheetsBackupLogsApi,
  getEmailBackupApi,
  updateEmailBackupApi,
  sendEmailBackupNowApi,
  getEmailBackupLogsApi,
} from '../lib/api';

type SettingsTab = 'team' | 'billing' | 'webhook' | 'waba' | 'email-backup' | 'backup';

const Ico: React.FC<{ size?: number; children: React.ReactNode }> = ({ size = 18, children }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: '0 0 auto' }}>
    {children}
  </svg>
);

interface SettingsViewProps {
  status: WhatsappStatus | null;
  currentUser: User | null;
  onConnectWaba: (data: { wabaId: string; phoneNumberId: string; businessToken: string }) => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  status,
  currentUser,
  onConnectWaba,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('team');

  // WABA Form States
  const [wabaId, setWabaId] = useState(status?.wabaId || '1845046976654799');
  const [phoneNumberId, setPhoneNumberId] = useState(status?.phoneNumberId || '1268849126320372');
  const [businessToken, setBusinessToken] = useState('');
  const [savingWaba, setSavingWaba] = useState(false);
  const [wabaMsg, setWabaMsg] = useState<string | null>(null);

  // Team Management States
  const [teamMembers, setTeamMembers] = useState<any[]>([]);
  // Invites never accepted: pending (link works), expired or revoked
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [showOldInvites, setShowOldInvites] = useState(false);
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);
  const [loadingTeam, setLoadingTeam] = useState(false);
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('AGENT');
  const [inviteResult, setInviteResult] = useState<{
    email: string;
    emailSent?: boolean;
    emailMessage?: string;
    inviteLink: string;
  } | null>(null);
  const [inviteLoading, setInviteLoading] = useState(false);

  // Payment Methods & Billing States
  const [paymentMethods, setPaymentMethods] = useState<any[]>([]);
  const [metaBilling, setMetaBilling] = useState<any>(null);
  const [isAddPmOpen, setIsAddPmOpen] = useState(false);
  const [pmType, setPmType] = useState('CREDIT_CARD');
  const [pmName, setPmName] = useState('');
  const [pmProvider, setPmProvider] = useState('VISA');
  const [pmLast4, setPmLast4] = useState('');
  const [pmExpiry, setPmExpiry] = useState('');
  const [pmEmail, setPmEmail] = useState('admin@fgsnlive.com');
  const [savingPm, setSavingPm] = useState(false);

  // Webhook States
  const [webhookInfo, setWebhookInfo] = useState<any>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  // Google Sheets Backup States
  const [backupStatus, setBackupStatus] = useState<GoogleSheetsBackupStatus | null>(null);
  const [backupLogs, setBackupLogs] = useState<GoogleSheetsBackupLog[]>([]);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupSaving, setBackupSaving] = useState(false);
  const [backupCreating, setBackupCreating] = useState(false);
  const [backupSyncing, setBackupSyncing] = useState(false);
  const [backupAlert, setBackupAlert] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [bkEnabled, setBkEnabled] = useState(true);
  const [bkServiceJson, setBkServiceJson] = useState('');
  const [bkSpreadsheetInput, setBkSpreadsheetInput] = useState('');
  const [bkTitle, setBkTitle] = useState('FGSN WhatsApp Contacts Backup');
  const [bkShareEmail, setBkShareEmail] = useState('');
  const [bkFolderId, setBkFolderId] = useState('');
  const [bkTabName, setBkTabName] = useState('Contacts');
  const [bkIncludeLeads, setBkIncludeLeads] = useState(true);
  const [bkSyncTime, setBkSyncTime] = useState('02:00');
  const [bkSyncTimezone, setBkSyncTimezone] = useState('Asia/Kolkata');

  // Email SMTP Backup States
  const [emailStatus, setEmailStatus] = useState<EmailBackupStatus | null>(null);
  const [emailLogs, setEmailLogs] = useState<EmailBackupLog[]>([]);
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailSending, setEmailSending] = useState(false);
  const [emailAlert, setEmailAlert] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [emEnabled, setEmEnabled] = useState(true);
  const [emRecipients, setEmRecipients] = useState('');
  const [emIncludeLeads, setEmIncludeLeads] = useState(true);
  const [emSyncTime, setEmSyncTime] = useState('02:00');
  const [emSyncTimezone, setEmSyncTimezone] = useState('Asia/Kolkata');
  const [emUseCustomSmtp, setEmUseCustomSmtp] = useState(false);
  const [emSmtpHost, setEmSmtpHost] = useState('smtp.gmail.com');
  const [emSmtpPort, setEmSmtpPort] = useState('587');
  const [emSmtpUser, setEmSmtpUser] = useState('');
  const [emSmtpPass, setEmSmtpPass] = useState('');
  const [emSmtpFrom, setEmSmtpFrom] = useState('');

  // Load team members, billing, webhooks, and backup status
  useEffect(() => {
    loadTeam();
    loadBilling();
    loadWebhook();
    if (currentUser?.role === 'ADMIN') {
      loadBackup();
      loadEmailBackup();
    }
  }, []);

  const loadTeam = async () => {
    try {
      setLoadingTeam(true);
      const [members, inviteList] = await Promise.all([getTeamMembersApi(), getInvitesApi().catch(() => [])]);
      setTeamMembers(members);
      setInvites(inviteList);
    } catch {
      // Fallback
    } finally {
      setLoadingTeam(false);
    }
  };

  const loadBilling = async () => {
    try {
      const [pms, meta] = await Promise.all([
        getPaymentMethodsApi(),
        getMetaBillingStatusApi(),
      ]);
      setPaymentMethods(pms);
      setMetaBilling(meta);
    } catch {
      // Ignore
    }
  };

  const loadWebhook = async () => {
    try {
      const info = await getWebhookStatusApi();
      setWebhookInfo(info);
    } catch {
      // Ignore
    }
  };

  const applyBackupStatus = (status: GoogleSheetsBackupStatus) => {
    setBackupStatus(status);
    setBkEnabled(status.enabled);
    setBkSpreadsheetInput(status.spreadsheetUrl || status.spreadsheetId || '');
    setBkTitle(status.spreadsheetTitle || 'FGSN WhatsApp Contacts Backup');
    setBkShareEmail(status.shareWithEmail || '');
    setBkFolderId(status.driveFolderId || '');
    setBkTabName(status.sheetTabName || 'Contacts');
    setBkIncludeLeads(status.includeLeadsTab);
    setBkSyncTime(status.syncTime || '02:00');
    setBkSyncTimezone(status.syncTimezone || 'Asia/Kolkata');
  };

  const applyEmailBackupStatus = (status: EmailBackupStatus) => {
    setEmailStatus(status);
    setEmEnabled(status.enabled);
    setEmRecipients(status.recipients || '');
    setEmIncludeLeads(status.includeLeads);
    setEmSyncTime(status.syncTime || '02:00');
    setEmSyncTimezone(status.syncTimezone || 'Asia/Kolkata');
    setEmUseCustomSmtp(status.useCustomSmtp);
    setEmSmtpHost(status.smtpHost || 'smtp.gmail.com');
    setEmSmtpPort(String(status.smtpPort || 587));
    setEmSmtpUser(status.smtpUser || '');
    setEmSmtpFrom(status.smtpFrom || '');
  };

  const loadEmailBackup = async () => {
    try {
      setEmailLoading(true);
      const [status, logs] = await Promise.all([
        getEmailBackupApi(),
        getEmailBackupLogsApi(15).catch(() => []),
      ]);
      applyEmailBackupStatus(status);
      setEmailLogs(logs);
    } catch {
      // Ignore
    } finally {
      setEmailLoading(false);
    }
  };

  const loadBackup = async () => {
    try {
      setBackupLoading(true);
      const [status, logs] = await Promise.all([
        getGoogleSheetsBackupApi(),
        getGoogleSheetsBackupLogsApi(15).catch(() => []),
      ]);
      applyBackupStatus(status);
      setBackupLogs(logs);
    } catch {
      // Ignore
    } finally {
      setBackupLoading(false);
    }
  };

  // Invite Team Member
  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;

    try {
      setInviteLoading(true);
      const res = await createInviteApi(inviteEmail.trim(), inviteRole);
      const link = `${window.location.origin}/#invite?token=${res.token}`;
      setInviteResult({
        email: inviteEmail.trim(),
        emailSent: res.emailSent,
        emailMessage: res.emailMessage,
        inviteLink: link,
      });
      loadTeam();
    } catch (err: any) {
      alert(err.message || 'Failed to create invite');
    } finally {
      setInviteLoading(false);
    }
  };

  const inviteLinkFor = (token: string) => `${window.location.origin}/#invite?token=${token}`;

  const handleRevokeInvite = async (invite: PendingInvite) => {
    if (!confirm(`Revoke the invite for ${invite.email}? The link they were sent will stop working immediately and can never be used again.`)) return;
    try {
      await revokeInviteApi(invite.id);
      loadTeam();
    } catch (err: any) {
      alert(err.message || 'The invite could not be revoked.');
    }
  };

  const handleCopyInvite = async (invite: PendingInvite) => {
    if (!invite.token) return;
    try {
      await navigator.clipboard.writeText(inviteLinkFor(invite.token));
      setCopiedInviteId(invite.id);
      setTimeout(() => setCopiedInviteId(null), 2000);
    } catch {
      prompt('Copy this invite link:', inviteLinkFor(invite.token));
    }
  };

  const handleRemoveMember = async (id: string) => {
    if (!confirm('Remove this member? They are signed out straight away, cannot sign in again, and any invite link still pending for them stops working.')) return;
    try {
      await deleteTeamMemberApi(id);
      loadTeam();
    } catch (err: any) {
      alert(err.message);
    }
  };

  // Add Payment Method
  const handleAddPaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pmName.trim()) return;

    try {
      setSavingPm(true);
      await addPaymentMethodApi({
        type: pmType,
        name: pmName.trim(),
        provider: pmProvider,
        last4: pmLast4 || undefined,
        expiry: pmExpiry || undefined,
        billingEmail: pmEmail || 'admin@fgsnlive.com',
        isDefault: paymentMethods.length === 0,
      });
      setIsAddPmOpen(false);
      setPmName('');
      setPmLast4('');
      setPmExpiry('');
      loadBilling();
    } catch (err: any) {
      alert(err.message);
    } finally {
      setSavingPm(false);
    }
  };

  const handleSetDefaultPm = async (id: string) => {
    try {
      await setDefaultPaymentMethodApi(id);
      loadBilling();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleDeletePm = async (id: string) => {
    if (!confirm('Remove this payment method?')) return;
    try {
      await deletePaymentMethodApi(id);
      loadBilling();
    } catch (err: any) {
      alert(err.message);
    }
  };

  // Webhook Test Ping
  const handleTestWebhook = async () => {
    try {
      setTestingWebhook(true);
      setTestResult(null);
      const res = await testWebhookPingApi();
      setTestResult(`Success! Verified live ping payload at ${new Date(res.timestamp).toLocaleTimeString()}`);
    } catch (err: any) {
      setTestResult(`Webhook Test Error: ${err.message}`);
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleWabaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wabaId || !phoneNumberId || !businessToken) return;
    setSavingWaba(true);
    try {
      await onConnectWaba({ wabaId, phoneNumberId, businessToken });
      setWabaMsg('Meta Cloud API production credentials updated successfully.');
    } catch (err: any) {
      alert(err.message);
    } finally {
      setSavingWaba(false);
    }
  };

  const handleServiceJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setBkServiceJson(text);
      setBackupAlert({ type: 'success', text: `Loaded credentials file "${file.name}". Click Save Settings or Create New Sheet & Sync.` });
    } catch (err: any) {
      setBackupAlert({ type: 'error', text: err?.message || 'Could not read the selected JSON file.' });
    } finally {
      e.target.value = '';
    }
  };

  const saveBackupFields = async (includeSpreadsheetInput: boolean) => {
    const updated = await updateGoogleSheetsBackupApi({
      enabled: bkEnabled,
      ...(bkServiceJson.trim() ? { serviceAccountJson: bkServiceJson.trim() } : {}),
      ...(includeSpreadsheetInput ? { spreadsheetIdOrUrl: bkSpreadsheetInput.trim() } : {}),
      spreadsheetTitle: bkTitle.trim() || 'FGSN WhatsApp Contacts Backup',
      sheetTabName: bkTabName.trim() || 'Contacts',
      includeLeadsTab: bkIncludeLeads,
      shareWithEmail: bkShareEmail.trim(),
      driveFolderId: bkFolderId.trim(),
      syncTime: bkSyncTime,
      syncTimezone: bkSyncTimezone,
    });
    if (bkServiceJson.trim()) setBkServiceJson('');
    applyBackupStatus(updated);
    return updated;
  };

  const handleSaveBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBackupSaving(true);
    setBackupAlert(null);
    try {
      await saveBackupFields(true);
      setBackupAlert({ type: 'success', text: 'Google Sheets backup settings saved.' });
    } catch (err: any) {
      setBackupAlert({ type: 'error', text: err?.message || 'Failed to save backup settings.' });
    } finally {
      setBackupSaving(false);
    }
  };

  const handleCreateBackupSheet = async () => {
    setBackupCreating(true);
    setBackupAlert(null);
    try {
      await saveBackupFields(false);
      const res = await createGoogleBackupSheetApi({
        title: bkTitle.trim() || undefined,
        shareWithEmail: bkShareEmail.trim() || undefined,
        driveFolderId: bkFolderId.trim() || undefined,
      });
      applyBackupStatus(res.status);
      const logs = await getGoogleSheetsBackupLogsApi(15).catch(() => []);
      setBackupLogs(logs);
      setBackupAlert({ type: 'success', text: res.message });
    } catch (err: any) {
      setBackupAlert({ type: 'error', text: err?.message || 'Could not create Google Sheet.' });
      const logs = await getGoogleSheetsBackupLogsApi(15).catch(() => []);
      setBackupLogs(logs);
    } finally {
      setBackupCreating(false);
    }
  };

  const handleSyncBackupNow = async () => {
    setBackupSyncing(true);
    setBackupAlert(null);
    try {
      await saveBackupFields(true);
      const res = await syncGoogleSheetsNowApi();
      applyBackupStatus(res.status);
      const logs = await getGoogleSheetsBackupLogsApi(15).catch(() => []);
      setBackupLogs(logs);
      setBackupAlert({ type: 'success', text: res.message });
    } catch (err: any) {
      setBackupAlert({ type: 'error', text: err?.message || 'Backup sync failed.' });
      const logs = await getGoogleSheetsBackupLogsApi(15).catch(() => []);
      setBackupLogs(logs);
    } finally {
      setBackupSyncing(false);
    }
  };

  const saveEmailBackupFields = async () => {
    const portNum = Number(emSmtpPort) || 587;
    const updated = await updateEmailBackupApi({
      enabled: emEnabled,
      recipients: emRecipients,
      includeLeads: emIncludeLeads,
      syncTime: emSyncTime,
      syncTimezone: emSyncTimezone,
      useCustomSmtp: emUseCustomSmtp,
      smtpHost: emSmtpHost,
      smtpPort: portNum,
      smtpUser: emSmtpUser,
      ...(emSmtpPass.trim() ? { smtpPass: emSmtpPass.trim() } : {}),
      smtpFrom: emSmtpFrom,
    });
    if (emSmtpPass.trim()) setEmSmtpPass('');
    applyEmailBackupStatus(updated);
    return updated;
  };

  const handleSaveEmailBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailSaving(true);
    setEmailAlert(null);
    try {
      await saveEmailBackupFields();
      setEmailAlert({ type: 'success', text: 'Email SMTP backup settings saved.' });
    } catch (err: any) {
      setEmailAlert({ type: 'error', text: err?.message || 'Failed to save email backup settings.' });
    } finally {
      setEmailSaving(false);
    }
  };

  const handleSendEmailBackupNow = async () => {
    setEmailSending(true);
    setEmailAlert(null);
    try {
      await saveEmailBackupFields();
      const res = await sendEmailBackupNowApi();
      applyEmailBackupStatus(res.status);
      const logs = await getEmailBackupLogsApi(15).catch(() => []);
      setEmailLogs(logs);
      setEmailAlert({ type: 'success', text: res.message });
    } catch (err: any) {
      setEmailAlert({ type: 'error', text: err?.message || 'Could not send backup email.' });
      const logs = await getEmailBackupLogsApi(15).catch(() => []);
      setEmailLogs(logs);
    } finally {
      setEmailSending(false);
    }
  };

  const getRoleBadge = (role: Role) => {
    switch (role) {
      case 'ADMIN':
        return <span className="wa-bc-status tone-admin">Admin</span>;
      case 'MARKETER':
        return <span className="wa-bc-status tone-done">Marketer</span>;
      case 'AGENT':
        return <span className="wa-bc-status tone-live">Support agent</span>;
      default:
        return <span className="wa-bc-status tone-idle">Viewer</span>;
    }
  };

  if (currentUser && currentUser.role !== 'ADMIN') {
    return (
      <div className="wa-bc-page wa-st-page">
        <section className="wa-bc-card wa-st-locked">
          <div className="wa-bc-empty">
            <div className="wa-bc-empty-icon">
              <Ico size={30}>
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </Ico>
            </div>
            <h4>Administrator access required</h4>
            <p>
              Your account ({currentUser.email}) has the <strong>{currentUser.role}</strong> role. WABA credentials, team
              management, payment methods and webhook settings can only be changed by an administrator.
            </p>
            <span className="wa-bc-status tone-live">Current role: {currentUser.role}</span>
          </div>
        </section>
      </div>
    );
  }

  const callbackUrl = webhookInfo?.webhookUrl || 'https://api.erp.fgsnlive.com/api/webhooks/whatsapp';
  const verifyToken = webhookInfo?.verifyToken || 'fgsn_secure_webhook_token_2026';
  const testOk = !!testResult && testResult.startsWith('Success');

  const sections: Array<{ id: SettingsTab; title: string; hint: string; icon: React.ReactNode }> = [
    {
      id: 'team',
      title: 'Team & access',
      hint: 'Invite people and set roles',
      icon: (
        <>
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </>
      ),
    },
    {
      id: 'billing',
      title: 'Payment & billing',
      hint: 'Meta billing and payment methods',
      icon: (
        <>
          <rect x="1" y="4" width="22" height="16" rx="2" />
          <line x1="1" y1="10" x2="23" y2="10" />
        </>
      ),
    },
    {
      id: 'webhook',
      title: 'Webhook',
      hint: 'Live messages and status from Meta',
      icon: (
        <>
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </>
      ),
    },
    {
      id: 'waba',
      title: 'Cloud API credentials',
      hint: 'Connect your WhatsApp number',
      icon: (
        <>
          <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
        </>
      ),
    },
    {
      id: 'email-backup',
      title: 'Email SMTP backup',
      hint: 'Daily CSV backup to inbox',
      icon: (
        <>
          <path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
          <polyline points="22,6 12,13 2,6" />
        </>
      ),
    },
    {
      id: 'backup',
      title: 'Google Sheets backup',
      hint: 'Daily sheet sync (optional)',
      icon: (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="9" y1="21" x2="9" y2="9" />
        </>
      ),
    },
  ];

  return (
    <div className="wa-bc-page wa-st-page">
      <div className="wa-bc-toolbar">
        <p className="wa-bc-lede">
          Manage who can use this workspace, how Meta bills you, and how your WhatsApp number connects.
        </p>
      </div>

      <div className="wa-st-layout">
        {/* Section list */}
        <nav className="wa-st-nav" role="tablist" aria-label="Settings sections">
          {sections.map(s => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={activeTab === s.id}
              className={`wa-st-nav-item${activeTab === s.id ? ' is-active' : ''}`}
              onClick={() => setActiveTab(s.id)}
            >
              <span className="wa-st-nav-icon"><Ico>{s.icon}</Ico></span>
              <span className="wa-st-nav-text">
                <strong>{s.title}</strong>
                <span>{s.hint}</span>
              </span>
            </button>
          ))}
        </nav>

        <div className="wa-st-content" role="tabpanel">
          {/* TEAM & ACCESS */}
          {activeTab === 'team' && (
            <section className="wa-bc-card">
              <div className="wa-bc-card-head wa-an-card-head">
                <div>
                  <h3 className="wa-bc-card-title">Team members</h3>
                  <p className="wa-an-desc">
                    The super admin (<code className="wa-st-code">admin@fgsnlive.com</code>) can invite people to this
                    workspace with an email link.
                  </p>
                </div>
                <button
                  type="button"
                  className="wa-bc-primary"
                  onClick={() => { setIsInviteOpen(true); setInviteResult(null); setInviteEmail(''); }}
                >
                  <Ico size={16}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></Ico>
                  Invite team member
                </button>
              </div>

              {teamMembers.length === 0 ? (
                <p className="wa-st-empty">{loadingTeam ? 'Loading team...' : 'No team members yet.'}</p>
              ) : (
                <ul className="wa-st-list">
                  {teamMembers.map((member) => {
                    const isSelf = currentUser?.id === member.id;
                    return (
                      <li key={member.id} className="wa-st-row">
                        <div className="wa-st-avatar" aria-hidden="true">
                          {member.name ? member.name.split(' ').map((n: string) => n[0]).join('').slice(0, 2) : 'U'}
                        </div>
                        <div className="wa-st-row-main">
                          <div className="wa-st-row-name">
                            <strong>{member.name}</strong>
                            {member.isSuperAdmin && <span className="wa-bc-status tone-admin">Super admin</span>}
                            {isSelf && <span className="wa-st-you">(You)</span>}
                          </div>
                          <div className="wa-st-row-sub">{member.email}</div>
                        </div>
                        <div className="wa-st-row-tags">
                          {getRoleBadge(member.role)}
                          <select
                            className="wa-enq-select"
                            style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                            value={member.department || 'ALL'}
                            onChange={async e => {
                              const dept = e.target.value === 'ALL' ? null : e.target.value;
                              try {
                                await updateTeamMemberDepartmentApi(member.id, dept);
                                await loadTeam();
                              } catch (err: any) {
                                alert(err?.message || 'Could not update department.');
                              }
                            }}
                            title="Assign FGSN department"
                          >
                            <option value="ALL">All Departments</option>
                            <option value="Broadcasting Team">Broadcasting Team</option>
                            <option value="FGSN Learn Team">FGSN Learn Team</option>
                            <option value="General Support">General Support</option>
                          </select>
                          <span className="wa-bc-status tone-done"><span className="wa-bc-status-dot" />Active</span>
                        </div>
                        {!isSelf && !member.isSuperAdmin && (
                          <button type="button" className="wa-st-danger-btn" onClick={() => handleRemoveMember(member.id)}>
                            Remove
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Invites never accepted. A pending link works for 7 days unless it is revoked. */}
              {(() => {
                const pending = invites.filter(i => i.status === 'PENDING');
                const old = invites.filter(i => i.status !== 'PENDING');
                const when = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
                return (
                  <div className="wa-st-invites">
                    <div className="wa-st-invites-head">
                      <h4>Pending invites</h4>
                      <span className="wa-bc-muted">
                        People who were sent a link but have not signed up yet. Revoke a link to make sure it can never be used.
                      </span>
                    </div>
                    {pending.length === 0 ? (
                      <p className="wa-st-empty">No pending invites.</p>
                    ) : (
                      <ul className="wa-st-list">
                        {pending.map(inv => (
                          <li key={inv.id} className="wa-st-row">
                            <div className="wa-st-avatar is-invite" aria-hidden="true">@</div>
                            <div className="wa-st-row-main">
                              <div className="wa-st-row-name"><strong>{inv.email}</strong></div>
                              <div className="wa-st-row-sub">
                                Invited by {inv.invitedByName} on {when(inv.createdAt)} · link works until {when(inv.expiresAt)}
                              </div>
                            </div>
                            <div className="wa-st-row-tags">
                              {getRoleBadge(inv.role as Role)}
                              <span className="wa-bc-status tone-live"><span className="wa-bc-status-dot" />Pending</span>
                            </div>
                            <div className="wa-st-invite-actions">
                              <button type="button" className="wa-bc-act" onClick={() => handleCopyInvite(inv)}>
                                {copiedInviteId === inv.id ? 'Copied' : 'Copy link'}
                              </button>
                              <button type="button" className="wa-st-danger-btn" onClick={() => handleRevokeInvite(inv)}>
                                Revoke
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                    {old.length > 0 && (
                      <>
                        <button type="button" className="wa-st-invites-toggle" onClick={() => setShowOldInvites(v => !v)}>
                          {showOldInvites ? 'Hide' : 'Show'} revoked and expired invites ({old.length})
                        </button>
                        {showOldInvites && (
                          <ul className="wa-st-list is-muted">
                            {old.map(inv => (
                              <li key={inv.id} className="wa-st-row">
                                <div className="wa-st-avatar is-invite" aria-hidden="true">@</div>
                                <div className="wa-st-row-main">
                                  <div className="wa-st-row-name"><strong>{inv.email}</strong></div>
                                  <div className="wa-st-row-sub">
                                    Invited by {inv.invitedByName} on {when(inv.createdAt)} · {inv.status === 'REVOKED' ? 'revoked' : 'expired'} {when(inv.expiresAt)}
                                  </div>
                                </div>
                                <div className="wa-st-row-tags">
                                  {getRoleBadge(inv.role as Role)}
                                  <span className="wa-bc-status tone-idle">{inv.status === 'REVOKED' ? 'Revoked' : 'Expired'}</span>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}
            </section>
          )}

          {/* PAYMENT & BILLING */}
          {activeTab === 'billing' && (
            <>
              <div className="wa-st-hero">
                <div>
                  <span className="wa-st-hero-kicker">Meta WhatsApp Business Account (WABA)</span>
                  <h3 className="wa-st-hero-title">WABA ID: {metaBilling?.wabaId || '1845046976654799'}</h3>
                  <p className="wa-st-hero-meta">
                    Billing account: <strong>Active direct billing</strong>
                    <span className="wa-st-hero-sep" aria-hidden="true">·</span>
                    Messaging tier: <strong>Tier 10K (10,000 per 24h)</strong>
                  </p>
                </div>
                <a
                  href={metaBilling?.billingHubUrl || 'https://business.facebook.com/billing_hub'}
                  target="_blank"
                  rel="noreferrer"
                  className="wa-st-hero-btn"
                >
                  Open Meta billing hub
                  <Ico size={15}>
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </Ico>
                </a>
              </div>

              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Payment methods</h3>
                    <p className="wa-an-desc">Cards, UPI or Meta direct billing used for messaging campaigns.</p>
                  </div>
                  <button type="button" className="wa-bc-primary" onClick={() => setIsAddPmOpen(true)}>
                    <Ico size={16}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></Ico>
                    Add payment method
                  </button>
                </div>

                {paymentMethods.length === 0 ? (
                  <p className="wa-st-empty">No payment methods added yet.</p>
                ) : (
                  <div className="wa-st-pm-grid">
                    {paymentMethods.map((pm) => (
                      <div key={pm.id} className={`wa-st-pm${pm.isDefault ? ' is-default' : ''}`}>
                        {pm.isDefault && <span className="wa-bc-status tone-done wa-st-pm-flag">Primary</span>}
                        <div className="wa-st-pm-type">{pm.provider} ({pm.type})</div>
                        <h4 className="wa-st-pm-name">{pm.name}</h4>
                        {pm.last4 && <div className="wa-st-pm-num">•••• •••• •••• {pm.last4}</div>}
                        <div className="wa-st-pm-mail">Billing email: {pm.billingEmail}</div>
                        <div className="wa-st-pm-actions">
                          {!pm.isDefault && (
                            <button type="button" className="wa-bc-act" onClick={() => handleSetDefaultPm(pm.id)}>Make primary</button>
                          )}
                          <button type="button" className="wa-st-danger-btn" onClick={() => handleDeletePm(pm.id)}>Delete</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {/* WEBHOOK */}
          {activeTab === 'webhook' && (
            <>
              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Webhook connection</h3>
                    <p className="wa-an-desc">
                      Meta sends incoming messages and delivery updates to this address in real time.
                    </p>
                  </div>
                  <button type="button" className="wa-bc-primary" disabled={testingWebhook} onClick={handleTestWebhook}>
                    <Ico size={16}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></Ico>
                    {testingWebhook ? 'Sending test ping...' : 'Test webhook connection'}
                  </button>
                </div>

                {testResult && (
                  <div className={`wa-st-alert ${testOk ? 'is-success' : 'is-error'}`} role="status">
                    {testResult}
                  </div>
                )}

                <dl className="wa-st-kv">
                  <div className="wa-st-kv-row">
                    <dt>Callback URL</dt>
                    <dd><code className="wa-st-code">{callbackUrl}</code></dd>
                  </div>
                  <div className="wa-st-kv-row">
                    <dt>Verify token</dt>
                    <dd><code className="wa-st-code">{verifyToken}</code></dd>
                  </div>
                  <div className="wa-st-kv-row">
                    <dt>Status</dt>
                    <dd><span className="wa-bc-status tone-done"><span className="wa-bc-status-dot" />Verified &amp; active</span></dd>
                  </div>
                  <div className="wa-st-kv-row">
                    <dt>Subscribed fields</dt>
                    <dd>
                      <code className="wa-st-code">messages</code>{' '}
                      <code className="wa-st-code">message_template_status_update</code>
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Set it up in Meta</h3>
                    <p className="wa-an-desc">Only needed the first time, or if you move to a new server address.</p>
                  </div>
                </div>
                <ol className="wa-au-steps wa-st-steps">
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">1</span>
                    <div>
                      <p>Log in to the <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">Meta App Dashboard</a>.</p>
                    </div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">2</span>
                    <div><p>Open <strong>WhatsApp</strong>, then <strong>Configuration</strong>.</p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">3</span>
                    <div><p>In the <strong>Webhook</strong> section, click <strong>Edit</strong>.</p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">4</span>
                    <div><p>Paste the callback URL: <code className="wa-st-code">{callbackUrl}</code></p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">5</span>
                    <div><p>Paste the verify token: <code className="wa-st-code">{verifyToken}</code></p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">6</span>
                    <div><p>Click <strong>Verify and save</strong>.</p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">7</span>
                    <div><p>Under <strong>Webhook fields</strong>, click <strong>Subscribe</strong> next to <code className="wa-st-code">messages</code>.</p></div>
                  </li>
                </ol>
              </section>
            </>
          )}

          {/* CLOUD API CREDENTIALS */}
          {activeTab === 'waba' && (
            <section className="wa-bc-card">
              <div className="wa-bc-card-head wa-an-card-head">
                <div>
                  <h3 className="wa-bc-card-title">Meta Cloud API credentials</h3>
                  <p className="wa-an-desc">
                    These connect your WhatsApp number to this workspace. Find the two IDs in the Meta App Dashboard under
                    WhatsApp, then API Setup.
                  </p>
                </div>
              </div>

              {wabaMsg && <div className="wa-st-alert is-success wa-st-alert-inset" role="status">{wabaMsg}</div>}

              <form onSubmit={handleWabaSubmit} className="wa-st-form">
                <label className="wa-st-field">
                  <span className="wa-st-label">WhatsApp Business Account ID (WABA ID)</span>
                  <input
                    type="text"
                    required
                    value={wabaId}
                    onChange={(e) => setWabaId(e.target.value)}
                    className="wa-st-input"
                  />
                </label>

                <label className="wa-st-field">
                  <span className="wa-st-label">Phone number ID</span>
                  <input
                    type="text"
                    required
                    value={phoneNumberId}
                    onChange={(e) => setPhoneNumberId(e.target.value)}
                    className="wa-st-input"
                  />
                </label>

                <label className="wa-st-field">
                  <span className="wa-st-label">System user permanent access token</span>
                  <input
                    type="password"
                    required
                    autoComplete="new-password"
                    value={businessToken}
                    onChange={(e) => setBusinessToken(e.target.value)}
                    className="wa-st-input"
                  />
                  <span className="wa-st-hint">
                    Use a permanent token from a System User in Meta Business Settings. Temporary tokens expire after 24
                    hours. For security the saved token is never shown here; paste a new one to replace it.
                  </span>
                </label>

                <div className="wa-st-form-actions">
                  <button type="submit" className="wa-bc-primary" disabled={savingWaba}>
                    {savingWaba ? 'Updating credentials...' : 'Save & verify connection'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* EMAIL SMTP DAILY CSV BACKUP */}
          {activeTab === 'email-backup' && (
            <>
              <div className="wa-st-hero">
                <div>
                  <span className="wa-st-hero-kicker">Off-Server Recovery · Daily Email CSV Backup</span>
                  <h3 className="wa-st-hero-title">
                    {emailStatus?.recipients
                      ? `Sending to: ${emailStatus.recipients}`
                      : 'No recipient email configured yet'}
                  </h3>
                  <p className="wa-st-hero-meta">
                    Auto-backup:{' '}
                    <strong>
                      {emailStatus?.enabled
                        ? `Daily at ${emailStatus.syncTime} (${emailStatus.syncTimezone})`
                        : 'Paused'}
                    </strong>
                    <span className="wa-st-hero-sep" aria-hidden="true">·</span>
                    Last emailed:{' '}
                    <strong>
                      {emailStatus?.lastSentAt
                        ? new Date(emailStatus.lastSentAt).toLocaleString()
                        : 'Never'}
                    </strong>
                    {emailStatus?.lastSentAt && (
                      <>
                        <span className="wa-st-hero-sep" aria-hidden="true">·</span>
                        Snapshot:{' '}
                        <strong>
                          {emailStatus.lastSentContacts.toLocaleString('en-IN')} contacts,{' '}
                          {emailStatus.lastSentLeads.toLocaleString('en-IN')} enquiries
                        </strong>
                      </>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  className="wa-st-hero-btn"
                  disabled={emailSaving || emailSending || !emRecipients.trim()}
                  onClick={handleSendEmailBackupNow}
                >
                  {emailSending ? 'Sending...' : 'Send Backup Email Now'}
                </button>
              </div>

              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Daily Email (SMTP) backup configuration</h3>
                    <p className="wa-an-desc">
                      Emails ready-to-import CSV backups of all Contacts (starting with Phone, Display Name, Tags for
                      Bulk Contact Upload) and WhatsApp Enquiries straight to your inbox every day.
                    </p>
                  </div>
                  <span
                    className={`wa-bc-status ${
                      emailStatus?.lastSentStatus === 'FAILED'
                        ? 'tone-fail'
                        : emailStatus?.lastSentStatus === 'SUCCESS'
                          ? 'tone-done'
                          : emailStatus?.readyToSend
                            ? 'tone-live'
                            : 'tone-idle'
                    }`}
                  >
                    <span className="wa-bc-status-dot" />
                    {emailStatus?.lastSentStatus === 'FAILED'
                      ? 'Last send failed'
                      : emailStatus?.lastSentStatus === 'SUCCESS'
                        ? 'Delivered'
                        : emailStatus?.readyToSend
                          ? 'Ready'
                          : 'Setup needed'}
                  </span>
                </div>

                {!emUseCustomSmtp && (
                  <div
                    className={`wa-st-alert ${emailStatus?.envSmtpConfigured ? 'is-success' : 'is-error'} wa-st-alert-inset`}
                    role="status"
                  >
                    {emailStatus?.envSmtpConfigured
                      ? `Server SMTP active (${emailStatus.envSmtpUser} via ${emailStatus.envSmtpHost}:${emailStatus.envSmtpPort}). Enter recipient email(s) below and save.`
                      : 'Server .env SMTP (SMTP_HOST / SMTP_USER / SMTP_PASS) is not configured yet. Turn on Custom SMTP below to enter your SMTP / Gmail App Password here, or configure .env on the server.'}
                  </div>
                )}

                {emailAlert && (
                  <div
                    className={`wa-st-alert ${emailAlert.type === 'success' ? 'is-success' : 'is-error'} wa-st-alert-inset`}
                    role="status"
                  >
                    {emailAlert.text}
                  </div>
                )}

                {!emailAlert && emailStatus?.lastSentStatus === 'FAILED' && emailStatus.lastSentMessage && (
                  <div className="wa-st-alert is-error wa-st-alert-inset" role="status">
                    Last backup email failed: {emailStatus.lastSentMessage}
                  </div>
                )}

                <form onSubmit={handleSaveEmailBackup} className="wa-st-form">
                  <label className="wa-st-field">
                    <span className="wa-st-label">Recipient email address(es)</span>
                    <input
                      type="text"
                      required
                      value={emRecipients}
                      onChange={(e) => setEmRecipients(e.target.value)}
                      placeholder="contact@fgsnlive.com, backup@fgsnlive.com"
                      className="wa-st-input"
                    />
                    <span className="wa-st-hint">
                      Separate multiple email addresses with commas. Every recipient receives the daily CSV backup.
                    </span>
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                    <label className="wa-st-field">
                      <span className="wa-st-label">Daily email time (24h)</span>
                      <input
                        type="time"
                        value={emSyncTime}
                        onChange={(e) => setEmSyncTime(e.target.value)}
                        className="wa-st-input"
                      />
                    </label>

                    <label className="wa-st-field">
                      <span className="wa-st-label">Timezone</span>
                      <select
                        value={emSyncTimezone}
                        onChange={(e) => setEmSyncTimezone(e.target.value)}
                        className="wa-st-input"
                      >
                        {Array.from(
                          new Set(['Asia/Kolkata', 'UTC', 'Asia/Dubai', 'Europe/London', 'America/New_York', emSyncTimezone]),
                        ).map((tz) => (
                          <option key={tz} value={tz}>{tz}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, color: '#111b21', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={emEnabled}
                        onChange={(e) => setEmEnabled(e.target.checked)}
                      />
                      <span>Enable automatic daily email backup at scheduled time</span>
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, color: '#111b21', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={emIncludeLeads}
                        onChange={(e) => setEmIncludeLeads(e.target.checked)}
                      />
                      <span>Also attach WhatsApp Enquiries CSV</span>
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, color: '#111b21', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={emUseCustomSmtp}
                        onChange={(e) => setEmUseCustomSmtp(e.target.checked)}
                      />
                      <span>Use custom SMTP credentials (instead of server .env SMTP)</span>
                    </label>
                  </div>

                  {emUseCustomSmtp && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '14px', border: '1px solid #e9edef', borderRadius: 10, background: '#f8fafc' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
                        <label className="wa-st-field">
                          <span className="wa-st-label">SMTP Host</span>
                          <input
                            type="text"
                            required={emUseCustomSmtp}
                            value={emSmtpHost}
                            onChange={(e) => setEmSmtpHost(e.target.value)}
                            placeholder="smtp.gmail.com"
                            className="wa-st-input"
                          />
                        </label>
                        <label className="wa-st-field">
                          <span className="wa-st-label">Port</span>
                          <input
                            type="number"
                            required={emUseCustomSmtp}
                            value={emSmtpPort}
                            onChange={(e) => setEmSmtpPort(e.target.value)}
                            placeholder="587"
                            className="wa-st-input"
                          />
                        </label>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                        <label className="wa-st-field">
                          <span className="wa-st-label">SMTP Username</span>
                          <input
                            type="text"
                            required={emUseCustomSmtp}
                            value={emSmtpUser}
                            onChange={(e) => setEmSmtpUser(e.target.value)}
                            placeholder="contact@fgsnlive.com"
                            className="wa-st-input"
                          />
                        </label>
                        <label className="wa-st-field">
                          <span className="wa-st-label">SMTP Password / App Password</span>
                          <input
                            type="password"
                            required={emUseCustomSmtp && !emailStatus?.hasCustomSmtpPass}
                            autoComplete="new-password"
                            value={emSmtpPass}
                            onChange={(e) => setEmSmtpPass(e.target.value)}
                            placeholder={
                              emailStatus?.hasCustomSmtpPass
                                ? 'Encrypted password saved (enter new one to change)'
                                : '16-char App Password or SMTP password'
                            }
                            className="wa-st-input"
                          />
                        </label>
                      </div>

                      <label className="wa-st-field">
                        <span className="wa-st-label">From email / sender name (optional)</span>
                        <input
                          type="text"
                          value={emSmtpFrom}
                          onChange={(e) => setEmSmtpFrom(e.target.value)}
                          placeholder="FGSN Enterprise ERP <contact@fgsnlive.com>"
                          className="wa-st-input"
                        />
                        <span className="wa-st-hint">
                          Stored encrypted with ENCRYPTION_KEY. For Google Workspace / Gmail SMTP, use an App Password
                          from Google Account → Security → App passwords.
                        </span>
                      </label>
                    </div>
                  )}

                  <div className="wa-st-form-actions" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <button
                      type="submit"
                      className="wa-bc-primary"
                      disabled={emailSaving || emailSending}
                    >
                      {emailSaving ? 'Saving...' : 'Save Settings'}
                    </button>

                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={emailSaving || emailSending || !emRecipients.trim()}
                      onClick={handleSendEmailBackupNow}
                    >
                      {emailSending ? 'Sending Backup Email...' : 'Send Backup Email Now'}
                    </button>
                  </div>
                </form>
              </section>

              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Recent email backup history</h3>
                    <p className="wa-an-desc">Delivered and attempted email snapshots.</p>
                  </div>
                  <button type="button" className="wa-bc-act" onClick={loadEmailBackup} disabled={emailLoading}>
                    {emailLoading ? 'Refreshing...' : 'Refresh'}
                  </button>
                </div>

                {emailLogs.length === 0 ? (
                  <p className="wa-st-empty">No email backups have run yet.</p>
                ) : (
                  <div className="wa-st-list">
                    {emailLogs.map((log) => (
                      <div key={log.id} className="wa-st-row">
                        <div className="wa-st-row-main">
                          <div className="wa-st-row-name">
                            <strong>{log.trigger === 'SCHEDULED' ? 'Daily auto-backup' : 'Manual backup email'}</strong>
                            <span style={{ fontSize: 12, color: '#667781' }}>
                              {new Date(log.createdAt).toLocaleString()}
                            </span>
                          </div>
                          <div className="wa-st-row-sub">
                            To: {log.recipients} · {log.contactsCount.toLocaleString('en-IN')} contacts ·{' '}
                            {log.leadsCount.toLocaleString('en-IN')} enquiries
                            {log.attachmentBytes > 0 ? ` · ${Math.max(1, Math.round(log.attachmentBytes / 1024))} KB` : ''}
                            {log.durationMs != null ? ` · ${(log.durationMs / 1000).toFixed(1)}s` : ''}
                            {log.message ? ` — ${log.message}` : ''}
                          </div>
                        </div>
                        <div className="wa-st-row-tags">
                          <span className={`wa-bc-status ${log.status === 'SUCCESS' ? 'tone-done' : 'tone-fail'}`}>
                            <span className="wa-bc-status-dot" />
                            {log.status === 'SUCCESS' ? 'Sent' : 'Failed'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {/* GOOGLE SHEETS DAILY BACKUP */}
          {activeTab === 'backup' && (
            <>
              <div className="wa-st-hero">
                <div>
                  <span className="wa-st-hero-kicker">Disaster Recovery · Contacts &amp; Enquiries</span>
                  <h3 className="wa-st-hero-title">
                    {backupStatus?.spreadsheetId
                      ? backupStatus.spreadsheetTitle || 'FGSN WhatsApp Contacts Backup'
                      : 'Google Sheet not linked yet'}
                  </h3>
                  <p className="wa-st-hero-meta">
                    Auto-backup:{' '}
                    <strong>
                      {backupStatus?.enabled
                        ? `Daily at ${backupStatus.syncTime} (${backupStatus.syncTimezone})`
                        : 'Paused'}
                    </strong>
                    <span className="wa-st-hero-sep" aria-hidden="true">·</span>
                    Last sync:{' '}
                    <strong>
                      {backupStatus?.lastSyncAt
                        ? new Date(backupStatus.lastSyncAt).toLocaleString()
                        : 'Never'}
                    </strong>
                    {backupStatus?.lastSyncAt && (
                      <>
                        <span className="wa-st-hero-sep" aria-hidden="true">·</span>
                        Backed up:{' '}
                        <strong>
                          {backupStatus.lastSyncedContacts.toLocaleString('en-IN')} contacts,{' '}
                          {backupStatus.lastSyncedLeads.toLocaleString('en-IN')} enquiries
                        </strong>
                      </>
                    )}
                  </p>
                </div>
                {backupStatus?.spreadsheetUrl && (
                  <a
                    href={backupStatus.spreadsheetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="wa-st-hero-btn"
                  >
                    Open Google Sheet
                    <Ico size={15}>
                      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                      <polyline points="15 3 21 3 21 9" />
                      <line x1="10" y1="14" x2="21" y2="3" />
                    </Ico>
                  </a>
                )}
              </div>

              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Google Sheets backup configuration</h3>
                    <p className="wa-an-desc">
                      Exports all Contacts (starting with Phone, Display Name, Tags to match Bulk Upload CSV) and
                      optionally WhatsApp Enquiries into Google Sheets every day.
                    </p>
                  </div>
                  <span
                    className={`wa-bc-status ${
                      backupStatus?.lastSyncStatus === 'FAILED'
                        ? 'tone-fail'
                        : backupStatus?.lastSyncStatus === 'SUCCESS'
                          ? 'tone-done'
                          : backupStatus?.hasCredentials
                            ? 'tone-live'
                            : 'tone-idle'
                    }`}
                  >
                    <span className="wa-bc-status-dot" />
                    {backupStatus?.lastSyncStatus === 'FAILED'
                      ? 'Last sync failed'
                      : backupStatus?.lastSyncStatus === 'SUCCESS'
                        ? 'Synced'
                        : backupStatus?.hasCredentials
                          ? 'Credentials saved'
                          : 'Setup needed'}
                  </span>
                </div>

                {backupAlert && (
                  <div
                    className={`wa-st-alert ${backupAlert.type === 'success' ? 'is-success' : 'is-error'} wa-st-alert-inset`}
                    role="status"
                  >
                    {backupAlert.text}
                  </div>
                )}

                {!backupAlert && backupStatus?.lastSyncStatus === 'FAILED' && backupStatus.lastSyncMessage && (
                  <div className="wa-st-alert is-error wa-st-alert-inset" role="status">
                    Last scheduled sync failed: {backupStatus.lastSyncMessage}
                  </div>
                )}

                <form onSubmit={handleSaveBackup} className="wa-st-form">
                  <div className="wa-st-field">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                      <span className="wa-st-label">Google Service Account JSON key</span>
                      <label className="wa-bc-act" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="file"
                          accept=".json,application/json"
                          onChange={handleServiceJsonFile}
                          style={{ display: 'none' }}
                        />
                        Upload .json file
                      </label>
                    </div>
                    <textarea
                      value={bkServiceJson}
                      onChange={(e) => setBkServiceJson(e.target.value)}
                      placeholder={
                        backupStatus?.hasCredentials
                          ? 'Encrypted credentials are saved on the server. Paste or upload a new .json key only to replace them.'
                          : 'Paste your Google Service Account JSON key here (or click Upload .json file above)...'
                      }
                      className="wa-st-input"
                      style={{
                        height: 'auto',
                        minHeight: 106,
                        padding: '10px 12px',
                        fontFamily: 'monospace',
                        fontSize: 12,
                        resize: 'vertical',
                      }}
                    />
                    {backupStatus?.serviceAccountEmail ? (
                      <span className="wa-st-hint" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>
                          Service account: <code className="wa-st-code">{backupStatus.serviceAccountEmail}</code>
                        </span>
                        <button
                          type="button"
                          className="wa-bc-act"
                          onClick={() => {
                            navigator.clipboard.writeText(backupStatus.serviceAccountEmail || '');
                            setBackupAlert({ type: 'success', text: 'Service account email copied!' });
                          }}
                        >
                          Copy email
                        </button>
                      </span>
                    ) : (
                      <span className="wa-st-hint">
                        Stored encrypted at rest using ENCRYPTION_KEY and never shown back in the UI.
                      </span>
                    )}
                  </div>

                  <label className="wa-st-field">
                    <span className="wa-st-label">Target Google Sheet URL or Spreadsheet ID</span>
                    <input
                      type="text"
                      value={bkSpreadsheetInput}
                      onChange={(e) => setBkSpreadsheetInput(e.target.value)}
                      placeholder="https://docs.google.com/spreadsheets/d/... or leave empty to auto-create"
                      className="wa-st-input"
                    />
                    <span className="wa-st-hint">
                      Either click <strong>Create New Sheet &amp; Sync</strong> below, or create a blank Google Sheet,
                      share it as <strong>Editor</strong> with your service account email above, and paste its URL here.
                    </span>
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    <label className="wa-st-field">
                      <span className="wa-st-label">New sheet title</span>
                      <input
                        type="text"
                        value={bkTitle}
                        onChange={(e) => setBkTitle(e.target.value)}
                        placeholder="FGSN WhatsApp Contacts Backup"
                        className="wa-st-input"
                      />
                    </label>

                    <label className="wa-st-field">
                      <span className="wa-st-label">Auto-share created sheet with email</span>
                      <input
                        type="email"
                        value={bkShareEmail}
                        onChange={(e) => setBkShareEmail(e.target.value)}
                        placeholder="you@gmail.com (optional)"
                        className="wa-st-input"
                      />
                    </label>
                  </div>

                  <label className="wa-st-field">
                    <span className="wa-st-label">Shared Drive folder URL or ID (optional)</span>
                    <input
                      type="text"
                      value={bkFolderId}
                      onChange={(e) => setBkFolderId(e.target.value)}
                      placeholder="Optional Drive folder URL or ID"
                      className="wa-st-input"
                    />
                    <span className="wa-st-hint">
                      Needed only if your Google Service Account hits a personal Drive storage quota error when creating
                      new sheets automatically.
                    </span>
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                    <label className="wa-st-field">
                      <span className="wa-st-label">Daily sync time (24h)</span>
                      <input
                        type="time"
                        value={bkSyncTime}
                        onChange={(e) => setBkSyncTime(e.target.value)}
                        className="wa-st-input"
                      />
                    </label>

                    <label className="wa-st-field">
                      <span className="wa-st-label">Timezone</span>
                      <select
                        value={bkSyncTimezone}
                        onChange={(e) => setBkSyncTimezone(e.target.value)}
                        className="wa-st-input"
                      >
                        {Array.from(
                          new Set(['Asia/Kolkata', 'UTC', 'Asia/Dubai', 'Europe/London', 'America/New_York', bkSyncTimezone]),
                        ).map((tz) => (
                          <option key={tz} value={tz}>{tz}</option>
                        ))}
                      </select>
                    </label>

                    <label className="wa-st-field">
                      <span className="wa-st-label">Contacts tab name</span>
                      <input
                        type="text"
                        value={bkTabName}
                        onChange={(e) => setBkTabName(e.target.value)}
                        placeholder="Contacts"
                        className="wa-st-input"
                      />
                    </label>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, color: '#111b21', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={bkEnabled}
                        onChange={(e) => setBkEnabled(e.target.checked)}
                      />
                      <span>Enable automatic daily backup at scheduled time</span>
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, color: '#111b21', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={bkIncludeLeads}
                        onChange={(e) => setBkIncludeLeads(e.target.checked)}
                      />
                      <span>Also export WhatsApp Enquiries to a second tab</span>
                    </label>
                  </div>

                  <div className="wa-st-form-actions" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <button
                      type="submit"
                      className="wa-bc-primary"
                      disabled={backupSaving || backupCreating || backupSyncing}
                    >
                      {backupSaving ? 'Saving...' : 'Save Settings'}
                    </button>

                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={backupSaving || backupCreating || backupSyncing || (!bkServiceJson.trim() && !backupStatus?.hasCredentials)}
                      onClick={handleCreateBackupSheet}
                    >
                      {backupCreating ? 'Creating Sheet...' : 'Create New Sheet & Sync'}
                    </button>

                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={
                        backupSaving ||
                        backupCreating ||
                        backupSyncing ||
                        (!bkSpreadsheetInput.trim() && !backupStatus?.spreadsheetId)
                      }
                      onClick={handleSyncBackupNow}
                    >
                      {backupSyncing ? 'Syncing...' : 'Backup Now'}
                    </button>
                  </div>
                </form>
              </section>

              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Recent backup runs</h3>
                    <p className="wa-an-desc">Latest automatic daily runs and manual exports.</p>
                  </div>
                  <button type="button" className="wa-bc-act" onClick={loadBackup} disabled={backupLoading}>
                    {backupLoading ? 'Refreshing...' : 'Refresh'}
                  </button>
                </div>

                {backupLogs.length === 0 ? (
                  <p className="wa-st-empty">No backups have run yet.</p>
                ) : (
                  <div className="wa-st-list">
                    {backupLogs.map((log) => (
                      <div key={log.id} className="wa-st-row">
                        <div className="wa-st-row-main">
                          <div className="wa-st-row-name">
                            <strong>
                              {log.trigger === 'SCHEDULED'
                                ? 'Daily auto-backup'
                                : log.trigger === 'CREATE'
                                  ? 'Initial sheet creation'
                                  : 'Manual backup'}
                            </strong>
                            <span style={{ fontSize: 12, color: '#667781' }}>
                              {new Date(log.createdAt).toLocaleString()}
                            </span>
                          </div>
                          <div className="wa-st-row-sub">
                            {log.contactsCount.toLocaleString('en-IN')} contacts ·{' '}
                            {log.leadsCount.toLocaleString('en-IN')} enquiries
                            {log.durationMs != null ? ` · ${(log.durationMs / 1000).toFixed(1)}s` : ''}
                            {log.message ? ` — ${log.message}` : ''}
                          </div>
                        </div>
                        <div className="wa-st-row-tags">
                          <span className={`wa-bc-status ${log.status === 'SUCCESS' ? 'tone-done' : 'tone-fail'}`}>
                            <span className="wa-bc-status-dot" />
                            {log.status === 'SUCCESS' ? 'Success' : 'Failed'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="wa-bc-card">
                <div className="wa-bc-card-head wa-an-card-head">
                  <div>
                    <h3 className="wa-bc-card-title">Quick Google Cloud setup guide</h3>
                    <p className="wa-an-desc">One-time 3-minute setup using a Google Service Account.</p>
                  </div>
                </div>
                <ol className="wa-au-steps wa-st-steps">
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">1</span>
                    <div><p>Open <strong>Google Cloud Console</strong>, select or create a project, and enable <strong>Google Sheets API</strong> and <strong>Google Drive API</strong>.</p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">2</span>
                    <div><p>Go to <strong>IAM &amp; Admin → Service Accounts</strong>, create a Service Account, and create a new <strong>JSON key</strong>.</p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">3</span>
                    <div><p>Upload or paste the downloaded <code className="wa-st-code">.json</code> key file above and enter your email under <strong>Auto-share created sheet</strong>.</p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">4</span>
                    <div><p>Click <strong>Create New Sheet &amp; Sync</strong> (or if using a personal Gmail account without Shared Drive quota, create a blank Google Sheet in your Drive, click <strong>Share → Editor</strong> with the service account email, paste its link above, and click <strong>Backup Now</strong>).</p></div>
                  </li>
                  <li className="wa-au-step">
                    <span className="wa-au-num" aria-hidden="true">5</span>
                    <div><p>Leave <strong>Enable automatic daily backup</strong> checked — every day at your chosen time, all Contacts and Enquiries refresh automatically in the sheet.</p></div>
                  </li>
                </ol>
              </section>
            </>
          )}
        </div>
      </div>

      {/* Invite Member Modal */}
      {isInviteOpen && (
        <div className="modal-overlay" style={{ zIndex: 9999 }}>
          <div className="modal-card" style={{ maxWidth: 460, width: '90%' }}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title">Invite Team Member</h3>
                <p className="modal-subtitle">Generate an access invitation link</p>
              </div>
              <button className="close-btn" onClick={() => setIsInviteOpen(false)}>✕</button>
            </div>

            {!inviteResult ? (
              <form onSubmit={handleCreateInvite}>
                <div className="form-group" style={{ marginBottom: 14 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#0F172A', marginBottom: 6 }}>
                    Work Email Address
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="e.g. member@fgsnlive.com"
                    className="form-input"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                  />
                  <span style={{ fontSize: 11, color: '#64748B', marginTop: 4, display: 'block' }}>
                    An automated branded invitation email with an onboarding link will be sent to this address.
                  </span>
                </div>

                <div className="form-group" style={{ marginBottom: 20 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#0F172A', marginBottom: 6 }}>
                    Assign Role
                  </label>
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as Role)}
                    className="form-input"
                  >
                    <option value="AGENT">Support Agent (Chats & Call Sheets)</option>
                    <option value="MARKETER">Marketing Manager (Broadcasts & Templates)</option>
                    <option value="ADMIN">Operations Admin (Full Access)</option>
                    <option value="VIEWER">Viewer (Read-Only Analytics)</option>
                  </select>
                </div>

                <div className="modal-actions" style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
                  <button type="button" className="btn-secondary" onClick={() => setIsInviteOpen(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary wa-st-btn-icon" disabled={inviteLoading}>
                    {inviteLoading ? 'Sending Invitation...' : (<><Ico size={16}><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" /><polyline points="22,6 12,13 2,6" /></Ico> Send invitation email</>)}
                  </button>
                </div>
              </form>
            ) : (
              <div>
                <div style={{ background: '#f0fdf4', border: '1px solid #86efac', padding: 16, borderRadius: 10, marginBottom: 18 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#15803d', fontWeight: 700, fontSize: 15, marginBottom: 6 }}>
                    <span style={{ display: 'inline-flex' }}><Ico size={16}><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" /><polyline points="22,6 12,13 2,6" /></Ico></span>
                    <span>Invitation Email Sent!</span>
                  </div>
                  <p style={{ fontSize: 13, color: '#334155', lineHeight: 1.5, margin: '0 0 10px 0' }}>
                    {inviteResult.emailMessage || `Invitation email has been sent directly to ${inviteResult.email}.`}
                  </p>
                  <div style={{ display: 'inline-block', background: '#dcfce7', color: '#166534', padding: '3px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700 }}>
                    Assigned Role: {inviteRole}
                  </div>
                </div>

                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 6 }}>
                    Direct Onboarding Link (Backup)
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={inviteResult.inviteLink}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      fontSize: 12,
                      fontFamily: 'monospace',
                      borderRadius: 6,
                      border: '1px solid #CBD5E1',
                      background: '#F8FAFC',
                      color: '#0F172A',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn-secondary wa-st-btn-icon"
                    onClick={() => {
                      navigator.clipboard.writeText(inviteResult.inviteLink);
                      alert('Invitation link copied to clipboard!');
                    }}
                  >
                    <Ico size={16}><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></Ico> Copy link
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setInviteEmail('');
                      setInviteResult(null);
                    }}
                  >
                    + Invite Another
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      setIsInviteOpen(false);
                      setInviteResult(null);
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Payment Method Modal */}
      {isAddPmOpen && (
        <div className="modal-overlay" style={{ zIndex: 9999 }}>
          <div className="modal-card" style={{ maxWidth: 460, width: '90%' }}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title">Add Payment Method</h3>
                <p className="modal-subtitle">Configure billing details for ERP operations</p>
              </div>
              <button className="close-btn" onClick={() => setIsAddPmOpen(false)}>✕</button>
            </div>

            <form onSubmit={handleAddPaymentMethod}>
              <div className="form-group" style={{ marginBottom: 12 }}>
                <label>Method Type</label>
                <select className="form-input" value={pmType} onChange={(e) => setPmType(e.target.value)}>
                  <option value="CREDIT_CARD">Credit Card</option>
                  <option value="DEBIT_CARD">Debit Card</option>
                  <option value="UPI">UPI / NetBanking</option>
                  <option value="META_BILLING">Meta Direct WABA Account ID</option>
                </select>
              </div>

              <div className="form-group" style={{ marginBottom: 12 }}>
                <label>Display Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Corporate Visa Ending in 4242"
                  className="form-input"
                  value={pmName}
                  onChange={(e) => setPmName(e.target.value)}
                />
              </div>

              <div className="form-group" style={{ marginBottom: 12 }}>
                <label>Provider</label>
                <input
                  type="text"
                  required
                  placeholder="VISA / MASTERCARD / RAZORPAY / META"
                  className="form-input"
                  value={pmProvider}
                  onChange={(e) => setPmProvider(e.target.value)}
                />
              </div>

              {pmType !== 'UPI' && pmType !== 'META_BILLING' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                  <div>
                    <label>Last 4 Digits</label>
                    <input
                      type="text"
                      maxLength={4}
                      placeholder="4242"
                      className="form-input"
                      value={pmLast4}
                      onChange={(e) => setPmLast4(e.target.value)}
                    />
                  </div>
                  <div>
                    <label>Expiry Date</label>
                    <input
                      type="text"
                      placeholder="12/28"
                      className="form-input"
                      value={pmExpiry}
                      onChange={(e) => setPmExpiry(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div className="form-group" style={{ marginBottom: 20 }}>
                <label>Billing Email</label>
                <input
                  type="email"
                  required
                  className="form-input"
                  value={pmEmail}
                  onChange={(e) => setPmEmail(e.target.value)}
                />
              </div>

              <div className="modal-actions">
                <button type="button" className="btn-secondary" onClick={() => setIsAddPmOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={savingPm}>
                  {savingPm ? 'Saving...' : 'Save Payment Method'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
