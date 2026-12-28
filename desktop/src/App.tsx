import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { MASCOT_STATES, type AgentRun, type AgeProfile, type AppNotification, type BrowserState, type ChatMessage, type ConnectorInfo, type Conversation, type DocumentRecord, type Goal, type GuardianPublic, type JobRecord, type Language, type MascotState, type MemoryEntry, type ModelSettings, type ModelStatus, type OllamaPreset, type PermissionRequest, type PermissionRule, type Reminder, type SpaceBlock, type SpaceDef, type SpaceRecord, type SpaceTemplate, type ThemeName, type UiSettings } from '../shared/types';
import { api, apiBlob, ApiError, eventsUrl, runtimeDiagnostic, setPin, setToken, streamChat, waitForRuntime } from './api';
import { t } from './i18n';
import { Mascot } from './mascot/Mascot';

type View = 'chat' | 'agent' | 'browser' | 'goals' | 'spaces' | 'connectors' | 'approvals' | 'notifications' | 'guardian' | 'settings';

interface Meta {
  guardian: GuardianPublic;
  ui: UiSettings;
  mascot: { state: MascotState; mouthOpen: number };
  model: ModelSettings;
  secrets: { openai: boolean; anthropic: boolean; gemini: boolean };
}

const NAV: View[] = ['chat', 'agent', 'browser', 'goals', 'spaces', 'connectors', 'approvals', 'notifications', 'guardian', 'settings'];

export function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState('');
  const [setupComplete, setSetupComplete] = useState(false);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [view, setView] = useState<View>('chat');
  const [mascot, setMascot] = useState<MascotState>('idle');
  const [mouthOpen, setMouthOpen] = useState(0);
  const [pending, setPending] = useState<PermissionRequest[]>([]);
  const [recent, setRecent] = useState<PermissionRequest[]>([]);
  const [error, setError] = useState('');
  const [approvalPin, setApprovalPin] = useState('');
  const [systemReduced, setSystemReduced] = useState(false);

  const lang: Language = meta?.ui.language ?? 'en';
  const reduced = Boolean(meta?.ui.reducedMotion || systemReduced);
  const theme: ThemeName = meta?.ui.theme ?? 'light';

  const refreshApprovals = useCallback(async () => {
    const data = await api<{ pending: PermissionRequest[]; recent: PermissionRequest[] }>('/api/permissions');
    setPending(data.pending);
    setRecent(data.recent);
  }, []);

  const refreshMeta = useCallback(async () => {
    const next = await api<Meta>('/api/meta');
    setMeta(next);
    setSetupComplete(next.guardian.setupComplete);
    setMascot(next.mascot.state);
    setMouthOpen(next.mascot.mouthOpen);
    return next;
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setSystemReduced(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = lang;
  }, [theme, lang]);

  useEffect(() => {
    let closed = false;
    (async () => {
      try {
        await waitForRuntime();
        const boot = await api<{ token: string; setupComplete: boolean; guardian: GuardianPublic; ui: UiSettings }>(
          '/api/session/bootstrap',
          { method: 'POST' },
        );
        if (closed) return;
        setToken(boot.token);
        setSetupComplete(boot.setupComplete);
        if (boot.setupComplete) {
          await refreshMeta();
          await refreshApprovals();
        } else {
          setMeta({
            guardian: boot.guardian,
            ui: boot.ui,
            mascot: { state: 'idle', mouthOpen: 0 },
            model: {
              provider: 'ollama',
              ollamaUrl: 'http://127.0.0.1:11434',
              ollamaModel: 'qwen2.5:7b',
              ollamaNumCtx: 4096,
              ollamaNumGpu: 99,
              openaiBaseUrl: 'https://api.openai.com/v1',
              openaiModel: 'gpt-4o-mini',
              anthropicModel: 'claude-3-5-haiku-latest',
              geminiModel: 'gemini-2.0-flash',
              temperature: 0.4,
              whisperUrl: '',
            },
            secrets: { openai: false, anthropic: false, gemini: false },
          });
        }
      } catch (err) {
        if (!closed) {
          const detail = err instanceof Error ? err.message : 'ALE AI could not start.';
          const diagnostic = await runtimeDiagnostic();
          setBootError(diagnostic && !detail.includes(diagnostic) ? `${detail} ${diagnostic}` : detail);
        }
      } finally {
        if (!closed) setBooting(false);
      }
    })();
    return () => {
      closed = true;
    };
  }, [refreshApprovals, refreshMeta]);

  useEffect(() => {
    if (!setupComplete || !meta) return;
    const source = new EventSource(eventsUrl());
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as { type?: string; state?: MascotState; mouthOpen?: number; request?: PermissionRequest };
      if (event.type === 'mascot' && event.state) {
        setMascot(event.state);
        setMouthOpen(event.mouthOpen ?? 0);
      }
      if (event.type === 'approval' || event.type === 'approval-resolved' || event.type === 'stop') {
        void refreshApprovals();
      }
      if (event.type === 'stop') setMascot('idle');
    };
    return () => source.close();
  }, [setupComplete, meta, refreshApprovals]);

  const activeApproval = pending[0] ?? null;

  async function resolveApproval(decision: 'approved' | 'rejected' | 'stopped') {
    if (!activeApproval) return;
    setError('');
    if (approvalPin) setPin(approvalPin);
    try {
      const resolved = await api<PermissionRequest>(`/api/permissions/${activeApproval.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      if (decision === 'approved' && !resolved.runId) await executeUserApproval(resolved);
      await refreshApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resolve the approval.');
    }
  }

  if (booting) {
    return (
      <div className="wizard">
        <div className="card wizard-card stack">
          <Mascot state="breathing" reducedMotion={systemReduced} label="Ale" />
          <p>{t(lang, 'boot')}</p>
        </div>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="wizard">
        <div className="card wizard-card stack">
          <Mascot state="error" reducedMotion={systemReduced} label="Ale" />
          <p className="banner">{bootError}</p>
        </div>
      </div>
    );
  }

  if (!setupComplete) {
    return (
      <Wizard
        lang={lang}
        reduced={reduced}
        onDone={async () => {
          await refreshMeta();
          await refreshApprovals();
        }}
      />
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <div className="brand-name">ALE AI</div>
            <div className="brand-tag">{t(lang, 'brand.tagline')}</div>
          </div>
        </div>
        <div className="mascot-stage" data-testid="mascot-stage">
          <Mascot state={activeApproval ? 'waiting_permission' : mascot} mouthOpen={mouthOpen} reducedMotion={reduced} label="Ale" />
        </div>
        <div className="mascot-caption">{activeApproval ? 'waiting_permission' : mascot}</div>
        <nav className="nav">
          {NAV.map((item) => (
            <button key={item} className={view === item ? 'active' : ''} data-testid={`nav-${item}`} onClick={() => setView(item)}>
              {t(lang, `nav.${item}`)}
              {item === 'approvals' && pending.length > 0 ? ` (${pending.length})` : ''}
            </button>
          ))}
        </nav>
      </aside>
      <section className="main">
        <header className="topbar">
          <h1>{t(lang, `nav.${view}`)}</h1>
          <div className="row">
            <ModelChip lang={lang} />
            <button className="btn-secondary" data-testid="theme-toggle" onClick={() => void saveTheme(theme === 'light' ? 'dark' : 'light', refreshMeta)}>
              {theme === 'light' ? t(lang, 'settings.dark') : t(lang, 'settings.light')}
            </button>
            <button
              className="stop-btn"
              data-testid="stop-button"
              onClick={() => {
                void api('/api/stop', { method: 'POST' }).then(() => refreshApprovals());
              }}
            >
              {t(lang, 'stop')}
            </button>
          </div>
        </header>
        <div className="content">
          {error ? <p className="banner">{error}</p> : null}
          {view === 'chat' && <ChatView lang={lang} reduced={reduced} readAloud={Boolean(meta?.ui.readAloud)} onMascot={setMascot} onMouth={setMouthOpen} />}
          {view === 'agent' && <AgentView lang={lang} />}
          {view === 'browser' && <BrowserView lang={lang} onNeedApproval={refreshApprovals} />}
          {view === 'goals' && <GoalsView lang={lang} />}
          {view === 'spaces' && <SpacesView lang={lang} />}
          {view === 'connectors' && <ConnectorsView lang={lang} />}
          {view === 'approvals' && <ApprovalsView lang={lang} pending={pending} recent={recent} />}
          {view === 'notifications' && <NotificationsView lang={lang} />}
          {view === 'guardian' && meta && <GuardianView lang={lang} guardian={meta.guardian} onSaved={refreshMeta} />}
          {view === 'settings' && meta && <SettingsView lang={lang} meta={meta} reduced={reduced} onSaved={refreshMeta} />}
        </div>
      </section>
      {activeApproval ? (
        <div className="modal-backdrop">
          <div className="modal" data-testid="approval-modal" role="dialog" aria-modal="true">
            <Mascot state="waiting_permission" reducedMotion={reduced} label="Ale is waiting" />
            <div>
              <div className="kicker">{t(lang, 'approval.kicker')}</div>
              <h2>{t(lang, 'approval.title')}</h2>
              <p>{activeApproval.description}</p>
              <div className="stack" style={{ marginTop: 12 }}>
                <p><strong>{t(lang, 'approval.reason')}:</strong> {activeApproval.reason}</p>
                <p><strong>{t(lang, 'approval.target')}:</strong> {activeApproval.target || '—'}</p>
                <p><strong>{t(lang, 'approval.files')}:</strong> {activeApproval.files.join(', ') || '—'}</p>
                <div>
                  <strong>{t(lang, 'approval.preview')}</strong>
                  <div className="preview">{activeApproval.preview || '—'}</div>
                </div>
                <p><strong>{t(lang, 'approval.consequences')}:</strong> {activeApproval.consequences}</p>
                {meta?.guardian.pinSet ? (
                  <label>
                    Guardian PIN
                    <input data-testid="approval-pin" inputMode="numeric" value={approvalPin} onChange={(event) => setApprovalPin(event.target.value)} />
                  </label>
                ) : null}
              </div>
              <div className="modal-actions">
                <button className="btn-danger" data-testid="approval-stop" onClick={() => void resolveApproval('stopped')}>
                  {t(lang, 'approval.stop')}
                </button>
                <button className="btn-secondary" data-testid="approval-reject" onClick={() => void resolveApproval('rejected')}>
                  {t(lang, 'approval.reject')}
                </button>
                <button className="btn" data-testid="approval-approve" onClick={() => void resolveApproval('approved')}>
                  {t(lang, 'approval.approve')}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

async function saveTheme(theme: ThemeName, refresh: () => Promise<Meta>) {
  await api('/api/settings/ui', { method: 'PUT', body: JSON.stringify({ theme }) });
  await refresh();
}

async function executeUserApproval(request: PermissionRequest) {
  if (request.actionType === 'browser_navigate' || request.actionType === 'open_url') {
    if (Array.isArray(request.payload.urls)) {
      await api('/api/browser/compare/execute', { method: 'POST', body: JSON.stringify({ requestId: request.id }) });
      return;
    }
    if (typeof request.payload.intervalMinutes === 'number') {
      await api('/api/jobs/execute', { method: 'POST', body: JSON.stringify({ requestId: request.id }) });
      return;
    }
    await api('/api/browser/execute', { method: 'POST', body: JSON.stringify({ requestId: request.id }) });
    return;
  }
  if (request.actionType === 'browser_interact') {
    await api('/api/browser/act', {
      method: 'POST',
      body: JSON.stringify({
        requestId: request.id,
        action: request.payload.action,
        selector: request.payload.selector,
        value: request.payload.value,
      }),
    });
    return;
  }
  if (request.actionType === 'open_app' || request.actionType === 'list_windows' || request.actionType === 'run_script') {
    await api('/api/computer/execute', { method: 'POST', body: JSON.stringify({ requestId: request.id }) });
  }
}

function Wizard({ lang, reduced, onDone }: { lang: Language; reduced: boolean; onDone: () => Promise<void> }) {
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState<AgeProfile>('standard');
  const [guardianName, setGuardianName] = useState('');
  const [pin, setPinValue] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [allowBrowser, setAllowBrowser] = useState(false);
  const [language, setLanguage] = useState<Language>(lang);
  const [error, setError] = useState('');

  async function finish() {
    setError('');
    if ((profile === 'child' || profile === 'teen') && pin !== pinConfirm) {
      setError(t(language, 'wizard.pinMismatch'));
      return;
    }
    try {
      await api('/api/guardian/setup', {
        method: 'POST',
        body: JSON.stringify({
          profile,
          pin: profile === 'standard' ? null : pin,
          guardianName,
          allowBrowser: profile === 'child' ? allowBrowser : true,
          language,
        }),
      });
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed.');
    }
  }

  return (
    <div className="wizard">
      <div className="card wizard-card stack">
        <div className="row">
          <Mascot state={step === 0 ? 'idle' : 'listening'} reducedMotion={reduced} label="Ale" />
          <div>
            <div className="kicker">ALE AI</div>
            <h1>{t(language, 'wizard.welcome')}</h1>
            <p className="muted">{t(language, 'wizard.lead')}</p>
          </div>
        </div>
        {step === 0 ? (
          <>
            <label>
              {t(language, 'settings.language')}
              <select value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
                <option value="en">English</option>
                <option value="it">Italiano</option>
              </select>
            </label>
            <button className="btn" data-testid="wizard-next" onClick={() => setStep(1)}>
              {t(language, 'wizard.next')}
            </button>
          </>
        ) : null}
        {step === 1 ? (
          <>
            <h2>{t(language, 'wizard.who')}</h2>
            <div className="choice-grid">
              {(['child', 'teen', 'standard'] as AgeProfile[]).map((item) => (
                <button
                  key={item}
                  className={`choice ${profile === item ? 'active' : ''}`}
                  data-testid={`wizard-profile-${item}`}
                  onClick={() => setProfile(item)}
                >
                  <strong>{t(language, `wizard.${item}`)}</strong>
                  <p className="small muted">{t(language, `wizard.${item}Help`)}</p>
                </button>
              ))}
            </div>
            <button className="btn" data-testid="wizard-next" onClick={() => setStep(2)}>
              {t(language, 'wizard.next')}
            </button>
          </>
        ) : null}
        {step === 2 ? (
          <>
            {profile !== 'standard' ? (
              <>
                <label>
                  {t(language, 'wizard.guardian')}
                  <input value={guardianName} onChange={(event) => setGuardianName(event.target.value)} />
                </label>
                <label>
                  {t(language, 'wizard.pin')}
                  <input data-testid="wizard-pin" inputMode="numeric" value={pin} onChange={(event) => setPinValue(event.target.value)} />
                </label>
                <label>
                  {t(language, 'wizard.pinConfirm')}
                  <input inputMode="numeric" value={pinConfirm} onChange={(event) => setPinConfirm(event.target.value)} />
                </label>
              </>
            ) : null}
            {profile === 'child' ? (
              <label className="check-row">
                <input type="checkbox" checked={allowBrowser} onChange={(event) => setAllowBrowser(event.target.checked)} />
                {t(language, 'wizard.browser')}
              </label>
            ) : null}
            <h3>{t(language, 'wizard.privacy')}</h3>
            <p className="muted">{t(language, 'wizard.privacyBody')}</p>
            {error ? <p className="banner">{error}</p> : null}
            <button className="btn" data-testid="wizard-finish" onClick={() => void finish()}>
              {t(language, 'wizard.finish')}
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function ModelChip({ lang }: { lang: Language }) {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      void api<ModelStatus>('/api/models/status')
        .then((next) => {
          if (alive) setStatus(next);
        })
        .catch(() => {
          if (alive) setStatus(null);
        });
    };
    load();
    const timer = window.setInterval(load, 15000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);
  const ready = Boolean(status?.ok && status.selectedInstalled);
  return <span className="status-chip">{ready ? `${status?.provider} · ${status?.model}` : t(lang, 'model.offline')}</span>;
}

function ChatView({
  lang,
  reduced,
  readAloud,
  onMascot,
  onMouth,
}: {
  lang: Language;
  reduced: boolean;
  readAloud: boolean;
  onMascot: (state: MascotState) => void;
  onMouth: (value: number) => void;
}) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [stream, setStream] = useState('');
  const [busy, setBusy] = useState(false);
  const [attachments, setAttachments] = useState<Array<{ name: string; mime: string; dataBase64: string }>>([]);
  const [voiceNote, setVoiceNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const loadConversations = useCallback(async () => {
    const list = await api<Conversation[]>('/api/conversations');
    setConversations(list);
    return list;
  }, []);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (!activeId) {
      setMessages([]);
      return;
    }
    void api<ChatMessage[]>(`/api/conversations/${activeId}/messages`).then(setMessages);
  }, [activeId]);

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (busy || (!draft.trim() && attachments.length === 0)) return;
    setBusy(true);
    setStream('');
    onMascot('thinking');
    let conversationId = activeId ?? undefined;
    let assembled = '';
    try {
      await streamChat(
        { conversationId, text: draft, attachments },
        (payload) => {
          if (payload.type === 'conversation' && typeof payload.id === 'string') {
            conversationId = payload.id;
            setActiveId(payload.id);
          }
          if (payload.type === 'user' && payload.message) {
            setMessages((current) => [...current, payload.message as ChatMessage]);
          }
          if (payload.type === 'token' && typeof payload.text === 'string') {
            assembled += payload.text;
            setStream(assembled);
            onMascot('talking');
            onMouth(Math.min(1, 0.2 + (payload.text.match(/[aeiou]/gi)?.length ?? 0) * 0.15));
          }
          if (payload.type === 'run') onMascot('typing');
          if (payload.type === 'error' && typeof payload.message === 'string') setStream(payload.message);
        },
      );
      setDraft('');
      setAttachments([]);
      if (conversationId) {
        setMessages(await api<ChatMessage[]>(`/api/conversations/${conversationId}/messages`));
      }
      await loadConversations();
      if (readAloud && assembled) speak(assembled, lang, onMascot, onMouth, reduced);
    } catch (err) {
      setStream(err instanceof Error ? err.message : 'Chat failed.');
      onMascot('error');
    } finally {
      setBusy(false);
      onMouth(0);
      window.setTimeout(() => onMascot('idle'), 400);
    }
  }

  function listen() {
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) {
      setVoiceNote(t(lang, 'composer.voiceOff'));
      return;
    }
    const recognition = new Speech();
    recognition.lang = lang === 'it' ? 'it-IT' : 'en-US';
    recognition.onstart = () => onMascot('listening');
    recognition.onresult = (result) => {
      const text = result.results[0]?.[0]?.transcript ?? '';
      setDraft((current) => `${current} ${text}`.trim());
    };
    recognition.onend = () => onMascot('idle');
    recognition.start();
  }

  async function onFiles(files: FileList | null) {
    if (!files) return;
    const next = [];
    for (const file of Array.from(files).slice(0, 4)) {
      next.push({ name: file.name, mime: file.type || 'application/octet-stream', dataBase64: await fileToBase64(file) });
    }
    setAttachments(next);
  }

  return (
    <div className="chat-layout">
      <div className="card chat-list">
        <button className="btn" onClick={() => { setActiveId(null); setMessages([]); setStream(''); }}>
          {t(lang, 'chat.new')}
        </button>
        {conversations.map((conversation) => (
          <button key={conversation.id} className={conversation.id === activeId ? 'active' : ''} onClick={() => setActiveId(conversation.id)}>
            {conversation.title}
          </button>
        ))}
      </div>
      <div className="card stack">
        <div className="messages">
          {messages.length === 0 && !stream ? <p className="muted">{t(lang, 'chat.empty')}</p> : null}
          {messages.map((message) => (
            <div key={message.id} className={`bubble ${message.role} ${message.kind === 'guidance' || message.kind === 'safety' ? message.kind : ''}`}>
              {message.content}
              {message.role === 'assistant' ? (
                <div>
                  <button className="btn-secondary" onClick={() => speak(message.content, lang, onMascot, onMouth, reduced)}>
                    {t(lang, 'chat.speak')}
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          {stream ? <div className="bubble assistant">{stream}</div> : null}
        </div>
        {voiceNote ? <p className="small muted">{voiceNote}</p> : null}
        {attachments.length > 0 ? <p className="small muted">{attachments.map((item) => item.name).join(', ')}</p> : null}
        <form className="composer" onSubmit={(event) => void send(event)}>
          <button type="button" className="btn-secondary" onClick={() => fileRef.current?.click()}>
            {t(lang, 'composer.attach')}
          </button>
          <button type="button" className="btn-secondary" onClick={listen}>
            {t(lang, 'composer.voice')}
          </button>
          <textarea
            data-testid="composer-input"
            value={draft}
            placeholder={t(lang, 'composer.placeholder')}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button className="btn" data-testid="composer-send" disabled={busy} type="submit">
            {t(lang, 'composer.send')}
          </button>
        </form>
        <input ref={fileRef} type="file" hidden multiple onChange={(event) => void onFiles(event.target.files)} />
      </div>
    </div>
  );
}

function AgentView({ lang }: { lang: Language }) {
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [goal, setGoal] = useState('');
  const load = useCallback(() => {
    void api<AgentRun[]>('/api/runs').then(setRuns);
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, 2000);
    return () => window.clearInterval(timer);
  }, [load]);
  return (
    <div className="stack">
      <form
        className="card row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!goal.trim()) return;
          void api('/api/agent/runs', { method: 'POST', body: JSON.stringify({ goal }) }).then(() => {
            setGoal('');
            load();
          });
        }}
      >
        <input value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="Describe a task for ALE" />
        <button className="btn" type="submit">Plan and run</button>
      </form>
      {runs.length === 0 ? <p className="muted">{t(lang, 'agent.empty')}</p> : null}
      {runs.map((run) => (
        <article key={run.id} className="card stack">
          <div className="row">
            <strong>{run.goal}</strong>
            <span className="pill">{run.status}</span>
          </div>
          {run.clarifyingQuestion ? <p>{run.clarifyingQuestion}</p> : null}
          {run.steps.map((step) => (
            <div key={step.id} className="row">
              <span className="pill">{step.status}</span>
              <span>{step.description}</span>
            </div>
          ))}
          {run.reply ? <p className="muted">{run.reply}</p> : null}
          {run.error ? <p className="banner">{run.error}</p> : null}
        </article>
      ))}
    </div>
  );
}

function BrowserView({ lang, onNeedApproval }: { lang: Language; onNeedApproval: () => Promise<void> }) {
  const [state, setState] = useState<BrowserState | null>(null);
  const [url, setUrl] = useState('https://example.com');
  const [selector, setSelector] = useState('');
  const [value, setValue] = useState('');
  const [shot, setShot] = useState('');
  const [note, setNote] = useState('');

  const refresh = useCallback(async () => {
    const next = await api<BrowserState>('/api/browser');
    setState(next);
    if (next.hasScreenshot) {
      const blob = await apiBlob(`/api/browser/screenshot?ts=${Date.now()}`);
      setShot((current) => {
        if (current) URL.revokeObjectURL(current);
        return URL.createObjectURL(blob);
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function requestOpen() {
    setNote('');
    await api('/api/browser/navigate', { method: 'POST', body: JSON.stringify({ url }) });
    await onNeedApproval();
  }

  return (
    <div className="grid-2">
      <div className="card stack">
        <div className="row">
          <input value={url} onChange={(event) => setUrl(event.target.value)} />
          <button className="btn" onClick={() => void requestOpen()}>{t(lang, 'browser.go')}</button>
        </div>
        <div className="row">
          <button className="btn-secondary" onClick={() => void api('/api/browser/takeover', { method: 'POST', body: JSON.stringify({ driving: true }) }).then(refresh)}>
            {t(lang, 'browser.take')}
          </button>
          <button className="btn-secondary" onClick={() => void api('/api/browser/takeover', { method: 'POST', body: JSON.stringify({ driving: false }) }).then(refresh)}>
            {t(lang, 'browser.release')}
          </button>
          <button className="btn-danger" onClick={() => void api('/api/browser/stop', { method: 'POST' }).then(refresh)}>
            {t(lang, 'browser.stop')}
          </button>
          <button className="btn-secondary" onClick={() => void api<{ text: string; title: string }>('/api/browser/extract').then((data) => setNote(`${data.title}\n${data.text.slice(0, 1200)}`))}>
            {t(lang, 'browser.extract')}
          </button>
        </div>
        <div className="row">
          <input value={selector} onChange={(event) => setSelector(event.target.value)} placeholder="CSS selector" />
          <input value={value} onChange={(event) => setValue(event.target.value)} placeholder="Text to type" />
          <button
            className="btn-secondary"
            onClick={() =>
              void api('/api/browser/interact', { method: 'POST', body: JSON.stringify({ action: selector && value ? 'type' : 'click', selector, value }) }).then(onNeedApproval)
            }
          >
            Ask to interact
          </button>
        </div>
        {state ? (
          <p className="small muted">
            {state.mode} · {state.detail} · {state.userDriving ? 'You are driving' : 'ALE can drive after approval'} · {state.url || 'No page'}
          </p>
        ) : null}
        {note ? <pre className="preview">{note}</pre> : null}
        {state?.text ? <pre className="preview">{state.text.slice(0, 2000)}</pre> : null}
      </div>
      <div className="card">
        {shot ? <img src={shot} alt="Live browser preview" style={{ width: '100%', borderRadius: 16 }} /> : <p className="muted">The live preview appears after a page opens in Chromium. If Chromium is unavailable, ALE uses a labeled HTTP fetch instead.</p>}
      </div>
    </div>
  );
}

function GoalsView({ lang }: { lang: Language }) {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [title, setTitle] = useState('');
  const [reminder, setReminder] = useState('');
  const [due, setDue] = useState('');
  const [watchUrl, setWatchUrl] = useState('');
  const load = useCallback(async () => {
    setGoals(await api<Goal[]>('/api/goals'));
    setReminders(await api<Reminder[]>('/api/reminders'));
    setJobs(await api<JobRecord[]>('/api/jobs'));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="grid-2">
      <div className="stack">
        <form
          className="card row"
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim()) return;
            void api('/api/goals', { method: 'POST', body: JSON.stringify({ title }) }).then(() => {
              setTitle('');
              return load();
            });
          }}
        >
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t(lang, 'goals.add')} />
          <button className="btn" type="submit">{t(lang, 'goals.add')}</button>
        </form>
        {goals.length === 0 ? <p className="muted">{t(lang, 'goals.empty')}</p> : null}
        {goals.map((goal) => (
          <article key={goal.id} className="card stack">
            <div className="row">
              <strong>{goal.title}</strong>
              <span className="pill">{goal.progress}%</span>
            </div>
            {goal.milestones.map((milestone) => (
              <label key={milestone.id} className="check-row">
                <input
                  type="checkbox"
                  checked={milestone.done}
                  onChange={(event) => void api(`/api/milestones/${milestone.id}`, { method: 'PATCH', body: JSON.stringify({ done: event.target.checked }) }).then(load)}
                />
                {milestone.title}
              </label>
            ))}
            <button
              className="btn-secondary"
              onClick={() => {
                const next = window.prompt('Milestone');
                if (next) void api(`/api/goals/${goal.id}/milestones`, { method: 'POST', body: JSON.stringify({ title: next }) }).then(load);
              }}
            >
              Add milestone
            </button>
          </article>
        ))}
      </div>
      <div className="stack">
        <form
          className="card stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!reminder.trim() || !due) return;
            void api('/api/reminders', { method: 'POST', body: JSON.stringify({ title: reminder, dueAt: new Date(due).toISOString() }) }).then(() => {
              setReminder('');
              return load();
            });
          }}
        >
          <input value={reminder} onChange={(event) => setReminder(event.target.value)} placeholder={t(lang, 'goals.reminder')} />
          <input type="datetime-local" value={due} onChange={(event) => setDue(event.target.value)} />
          <button className="btn" type="submit">{t(lang, 'goals.reminder')}</button>
        </form>
        {reminders.map((item) => (
          <div key={item.id} className="card row">
            <span>{item.title}</span>
            <span className="muted small">{new Date(item.dueAt).toLocaleString()}</span>
            {!item.done ? (
              <button className="btn-secondary" onClick={() => void api(`/api/reminders/${item.id}/done`, { method: 'POST' }).then(load)}>Done</button>
            ) : (
              <span className="pill">done</span>
            )}
          </div>
        ))}
        <form
          className="card stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!watchUrl.trim()) return;
            void api('/api/jobs', { method: 'POST', body: JSON.stringify({ url: watchUrl, title: watchUrl, intervalMinutes: 60 }) });
          }}
        >
          <input value={watchUrl} onChange={(event) => setWatchUrl(event.target.value)} placeholder="https:// page to watch" />
          <button className="btn" type="submit">Watch for changes</button>
        </form>
        {jobs.map((job) => (
          <div key={job.id} className="card row">
            <span>{job.title}</span>
            <span className="pill">{job.status}</span>
            {job.status === 'active' ? (
              <button className="btn-secondary" onClick={() => void api(`/api/jobs/${job.id}/stop`, { method: 'POST' }).then(load)}>Stop</button>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function SpacesView({ lang }: { lang: Language }) {
  const [templates, setTemplates] = useState<SpaceTemplate[]>([]);
  const [spaces, setSpaces] = useState<SpaceRecord[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setTemplates(await api<SpaceTemplate[]>('/api/spaces/templates'));
    setSpaces(await api<SpaceRecord[]>('/api/spaces'));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const open = spaces.find((space) => space.id === openId) ?? null;

  async function save(space: SpaceRecord, definition: SpaceDef) {
    const updated = await api<SpaceRecord>(`/api/spaces/${space.id}`, { method: 'PATCH', body: JSON.stringify({ definition }) });
    setSpaces((current) => current.map((item) => (item.id === updated.id ? updated : item)));
  }

  return (
    <div className="stack" data-testid="spaces-view">
      <div className="card stack">
        <h2>{t(lang, 'spaces.templates')}</h2>
        <div className="template-grid">
          {templates.map((template) => (
            <button
              key={template.id}
              className="choice"
              data-testid={`space-template-${template.id}`}
              onClick={() => void api<SpaceRecord>('/api/spaces', { method: 'POST', body: JSON.stringify({ template: template.id }) }).then((space) => {
                setOpenId(space.id);
                return load();
              })}
            >
              <strong>{template.name}</strong>
              <p className="small muted">{template.description}</p>
            </button>
          ))}
        </div>
      </div>
      <form
        className="card row"
        onSubmit={(event) => {
          event.preventDefault();
          setError('');
          void api<SpaceRecord>('/api/spaces/describe', { method: 'POST', body: JSON.stringify({ description }) })
            .then((space) => {
              setDescription('');
              setOpenId(space.id);
              return load();
            })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not build that space.'));
        }}
      >
        <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t(lang, 'spaces.describe')} />
        <button className="btn" type="submit">{t(lang, 'spaces.build')}</button>
      </form>
      {error ? <p className="banner">{error}</p> : null}
      {spaces.length === 0 ? <p className="muted">{t(lang, 'spaces.empty')}</p> : null}
      <div className="space-grid">
        {spaces.map((space) => (
          <button key={space.id} className="card" onClick={() => setOpenId(space.id)}>
            <strong>{space.name}</strong>
            <p className="small muted">{space.description}</p>
          </button>
        ))}
      </div>
      {open ? (
        <div className="card stack" data-testid="space-open">
          <div className="row">
            <h2>{open.definition.title}</h2>
            <button className="btn-danger" onClick={() => void api(`/api/spaces/${open.id}`, { method: 'DELETE' }).then(() => { setOpenId(null); return load(); })}>
              {t(lang, 'spaces.delete')}
            </button>
          </div>
          <p className="muted">{open.definition.subtitle}</p>
          {open.definition.blocks.map((block, index) => (
            <SpaceBlockView
              key={`${open.id}-${index}`}
              block={block}
              onChange={(next) => {
                const definition = { ...open.definition, blocks: open.definition.blocks.map((item, itemIndex) => (itemIndex === index ? next : item)) };
                void save(open, definition);
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SpaceBlockView({ block, onChange }: { block: SpaceBlock; onChange: (block: SpaceBlock) => void }) {
  if (block.type === 'stats') {
    return (
      <div className="space-block">
        <strong>{block.title}</strong>
        <div className="row">
          {block.items.map((item) => (
            <span key={item.id} className="pill">{item.label}: {item.value}</span>
          ))}
        </div>
      </div>
    );
  }
  if (block.type === 'checklist') {
    return (
      <div className="space-block">
        <strong>{block.title}</strong>
        {block.items.map((item) => (
          <label key={item.id} className="check-row">
            <input
              type="checkbox"
              checked={item.done}
              onChange={(event) =>
                onChange({
                  ...block,
                  items: block.items.map((entry) => (entry.id === item.id ? { ...entry, done: event.target.checked } : entry)),
                })
              }
            />
            {item.label} {item.meta ? <span className="muted small">{item.meta}</span> : null}
          </label>
        ))}
      </div>
    );
  }
  if (block.type === 'notes') {
    return (
      <div className="space-block">
        <strong>{block.title}</strong>
        <textarea value={block.text} onChange={(event) => onChange({ ...block, text: event.target.value })} />
      </div>
    );
  }
  if (block.type === 'meter') {
    const width = Math.max(0, Math.min(100, (block.value / block.max) * 100));
    return (
      <div className="space-block">
        <strong>{block.title}</strong>
        <p className="small muted">{block.label}: {block.value} / {block.max}</p>
        <div className="meter"><span style={{ width: `${width}%` }} /></div>
        <input type="range" min={0} max={block.max} value={block.value} onChange={(event) => onChange({ ...block, value: Number(event.target.value) })} />
      </div>
    );
  }
  if (block.type === 'list') {
    return (
      <div className="space-block">
        <strong>{block.title}</strong>
        {block.items.map((item) => (
          <div key={item.id} className="row">
            <span>{item.text}</span>
            <button className="btn-secondary" onClick={() => onChange({ ...block, items: block.items.filter((entry) => entry.id !== item.id) })}>Remove</button>
          </div>
        ))}
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const input = form.elements.namedItem('item') as HTMLInputElement;
            if (!input.value.trim()) return;
            onChange({ ...block, items: [...block.items, { id: crypto.randomUUID(), text: input.value.trim() }] });
            input.value = '';
          }}
        >
          <input name="item" placeholder={block.placeholder} />
          <button className="btn" type="submit">Add</button>
        </form>
      </div>
    );
  }
  if (block.type === 'habits') {
    return (
      <div className="space-block">
        <strong>{block.title}</strong>
        <div className="habit-grid">
          <span />
          {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => <span key={`${day}-${index}`} className="small muted">{day}</span>)}
          {block.habits.map((habit) => (
            <HabitRow
              key={habit.id}
              name={habit.name}
              checks={habit.checks}
              onToggle={(day) =>
                onChange({
                  ...block,
                  habits: block.habits.map((entry) =>
                    entry.id === habit.id ? { ...entry, checks: entry.checks.map((value, index) => (index === day ? !value : value)) } : entry,
                  ),
                })
              }
            />
          ))}
        </div>
      </div>
    );
  }
  if (block.type === 'savings') {
    const total = block.entries.reduce((sum, entry) => sum + entry.amount, 0);
    return (
      <div className="space-block">
        <strong>{block.title}</strong>
        <p>{total} / {block.goal} {block.currency}</p>
        <div className="meter"><span style={{ width: `${Math.min(100, block.goal ? (total / block.goal) * 100 : 0)}%` }} /></div>
        {block.entries.map((entry) => (
          <div key={entry.id} className="row"><span>{entry.label}</span><span>{entry.amount}</span></div>
        ))}
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const label = (form.elements.namedItem('label') as HTMLInputElement).value.trim();
            const amount = Number((form.elements.namedItem('amount') as HTMLInputElement).value);
            if (!label || !Number.isFinite(amount)) return;
            onChange({ ...block, entries: [...block.entries, { id: crypto.randomUUID(), label, amount }] });
            form.reset();
          }}
        >
          <input name="label" placeholder="Label" />
          <input name="amount" type="number" placeholder="Amount" />
          <button className="btn" type="submit">Add</button>
        </form>
      </div>
    );
  }
  return (
    <div className="space-block">
      <strong>{block.title}</strong>
      {block.items.map((item) => (
        <div key={item.id} className="row"><span className="pill">{item.day} {item.time}</span><span>{item.title}</span></div>
      ))}
    </div>
  );
}

function HabitRow({ name, checks, onToggle }: { name: string; checks: boolean[]; onToggle: (day: number) => void }) {
  return (
    <>
      <span>{name}</span>
      {checks.map((checked, index) => (
        <input key={index} type="checkbox" checked={checked} onChange={() => onToggle(index)} />
      ))}
    </>
  );
}

function ConnectorsView({ lang }: { lang: Language }) {
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [notes, setNotes] = useState<Array<{ name: string; path: string }>>([]);
  const [tasks, setTasks] = useState<Array<{ id: string; title: string; done: boolean }>>([]);
  const [events, setEvents] = useState<Array<{ id: string; title: string; startsAt: string }>>([]);
  const [noteTitle, setNoteTitle] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [eventTitle, setEventTitle] = useState('');
  const [eventStart, setEventStart] = useState('');
  const [configs, setConfigs] = useState<Record<string, Record<string, string>>>({});
  const load = useCallback(async () => {
    setConnectors(await api<ConnectorInfo[]>('/api/connectors'));
    setNotes(await api<Array<{ name: string; path: string }>>('/api/connectors/notes'));
    setTasks(await api<Array<{ id: string; title: string; done: boolean }>>('/api/connectors/tasks'));
    setEvents(await api<Array<{ id: string; title: string; startsAt: string }>>('/api/connectors/calendar'));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="stack">
      {connectors.map((connector) => (
        <article key={connector.id} className="card stack">
          <div className="row">
            <strong>{connector.name}</strong>
            <span className="pill">{connector.status === 'not_configured' ? 'Not configured — requires credentials' : connector.status}</span>
          </div>
          <p className="muted small">{connector.statusDetail}</p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={connector.permissions.read}
              onChange={(event) =>
                void api(`/api/connectors/${connector.id}`, {
                  method: 'PUT',
                  body: JSON.stringify({ permissions: { ...connector.permissions, read: event.target.checked } }),
                }).then(load)
              }
            />
            Read
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={connector.permissions.write}
              onChange={(event) =>
                void api(`/api/connectors/${connector.id}`, {
                  method: 'PUT',
                  body: JSON.stringify({ permissions: { ...connector.permissions, write: event.target.checked } }),
                }).then(load)
              }
            />
            Write
          </label>
          {connector.status !== 'ready' ? (
            <div className="stack">
              {connector.id === 'imap' ? (
                <>
                  <input placeholder="IMAP host" onChange={(event) => setConfigs((current) => ({ ...current, imap: { ...current.imap, imapHost: event.target.value } }))} />
                  <input placeholder="Username" onChange={(event) => setConfigs((current) => ({ ...current, imap: { ...current.imap, username: event.target.value } }))} />
                  <input placeholder="Password" type="password" onChange={(event) => setConfigs((current) => ({ ...current, imap: { ...current.imap, password: event.target.value } }))} />
                </>
              ) : null}
              {connector.id === 'gmail' ? (
                <>
                  <input placeholder="Google client ID" onChange={(event) => setConfigs((current) => ({ ...current, gmail: { ...current.gmail, clientId: event.target.value } }))} />
                  <input placeholder="Google client secret" type="password" onChange={(event) => setConfigs((current) => ({ ...current, gmail: { ...current.gmail, clientSecret: event.target.value } }))} />
                </>
              ) : null}
              {connector.id === 'caldav' ? (
                <>
                  <input placeholder="CalDAV URL" onChange={(event) => setConfigs((current) => ({ ...current, caldav: { ...current.caldav, url: event.target.value } }))} />
                  <input placeholder="Username" onChange={(event) => setConfigs((current) => ({ ...current, caldav: { ...current.caldav, username: event.target.value } }))} />
                  <input placeholder="Password" type="password" onChange={(event) => setConfigs((current) => ({ ...current, caldav: { ...current.caldav, password: event.target.value } }))} />
                </>
              ) : null}
              <div className="row">
                <button
                  className="btn"
                  onClick={() =>
                    void api(`/api/connectors/${connector.id}`, {
                      method: 'PUT',
                      body: JSON.stringify({ config: configs[connector.id] ?? {} }),
                    }).then(load)
                  }
                >
                  {t(lang, 'connectors.save')}
                </button>
                <button className="btn-secondary" onClick={() => void api(`/api/connectors/${connector.id}/test`, { method: 'POST' }).then(load)}>
                  {t(lang, 'connectors.test')}
                </button>
                {connector.id === 'gmail' ? (
                  <button
                    className="btn-secondary"
                    onClick={() =>
                      void api<{ url: string }>('/api/connectors/gmail/start', { method: 'POST' }).then((result) => {
                        window.open(result.url, '_blank', 'noopener');
                      })
                    }
                  >
                    Start Google sign-in
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </article>
      ))}
      <div className="grid-2">
        <div className="card stack">
          <strong>Notes</strong>
          {notes.map((note) => <div key={note.path}>{note.name}</div>)}
          <form className="row" onSubmit={(event) => { event.preventDefault(); void api('/api/connectors/notes', { method: 'POST', body: JSON.stringify({ title: noteTitle, content: '' }) }).then(() => { setNoteTitle(''); return load(); }); }}>
            <input value={noteTitle} onChange={(event) => setNoteTitle(event.target.value)} placeholder="Note title" />
            <button className="btn" type="submit">Save note</button>
          </form>
        </div>
        <div className="card stack">
          <strong>Tasks</strong>
          {tasks.map((task) => (
            <label key={task.id} className="check-row">
              <input type="checkbox" checked={task.done} onChange={(event) => void api(`/api/connectors/tasks/${task.id}`, { method: 'PATCH', body: JSON.stringify({ done: event.target.checked }) }).then(load)} />
              {task.title}
            </label>
          ))}
          <form className="row" onSubmit={(event) => { event.preventDefault(); void api('/api/connectors/tasks', { method: 'POST', body: JSON.stringify({ title: taskTitle }) }).then(() => { setTaskTitle(''); return load(); }); }}>
            <input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} placeholder="Task" />
            <button className="btn" type="submit">Add</button>
          </form>
        </div>
      </div>
      <div className="card stack">
        <strong>Calendar</strong>
        {events.map((event) => <div key={event.id}>{event.title} · {new Date(event.startsAt).toLocaleString()}</div>)}
        <form className="row" onSubmit={(event) => { event.preventDefault(); void api('/api/connectors/calendar', { method: 'POST', body: JSON.stringify({ title: eventTitle, startsAt: new Date(eventStart).toISOString() }) }).then(() => { setEventTitle(''); return load(); }); }}>
          <input value={eventTitle} onChange={(event) => setEventTitle(event.target.value)} placeholder="Event" />
          <input type="datetime-local" value={eventStart} onChange={(event) => setEventStart(event.target.value)} />
          <button className="btn" type="submit">Add event</button>
        </form>
        <button className="btn-secondary" onClick={() => void apiBlob('/api/connectors/calendar/export.ics').then(downloadBlob.bind(null, 'ale-calendar.ics'))}>Export iCal</button>
      </div>
    </div>
  );
}

function ApprovalsView({ lang, pending, recent }: { lang: Language; pending: PermissionRequest[]; recent: PermissionRequest[] }) {
  return (
    <div className="stack">
      {pending.length === 0 ? <p className="muted">{t(lang, 'approval.empty')}</p> : null}
      {pending.map((request) => (
        <article key={request.id} className="card stack">
          <strong>{request.description}</strong>
          <p>{request.reason}</p>
          <p className="small muted">{request.target}</p>
          <pre className="preview">{request.preview}</pre>
        </article>
      ))}
      <h2>{t(lang, 'approval.history')}</h2>
      {recent.slice(0, 12).map((request) => (
        <div key={request.id} className="card row">
          <span>{request.description}</span>
          <span className="pill">{request.status}</span>
        </div>
      ))}
    </div>
  );
}

function NotificationsView({ lang }: { lang: Language }) {
  const [items, setItems] = useState<AppNotification[]>([]);
  const load = useCallback(() => {
    void api<AppNotification[]>('/api/notifications').then(setItems);
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <div className="stack">
      <button className="btn-secondary" onClick={() => void api('/api/notifications/read-all', { method: 'POST' }).then(load)}>{t(lang, 'notifications.read')}</button>
      {items.length === 0 ? <p className="muted">{t(lang, 'notifications.empty')}</p> : null}
      {items.map((item) => (
        <article key={item.id} className="card">
          <strong>{item.title}</strong>
          <p className="muted">{item.body}</p>
        </article>
      ))}
    </div>
  );
}

function GuardianView({ lang, guardian, onSaved }: { lang: Language; guardian: GuardianPublic; onSaved: () => Promise<Meta> }) {
  const [pin, setPinValue] = useState('');
  const [report, setReport] = useState('');
  const [audit, setAudit] = useState<Array<{ id: string; ts: string; actor: string; event: string }>>([]);
  const [rules, setRules] = useState<PermissionRule[]>([]);
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState(guardian);

  useEffect(() => setDraft(guardian), [guardian]);

  async function unlock() {
    await api('/api/guardian/verify-pin', { method: 'POST', body: JSON.stringify({ pin }) });
    setPin(pin);
    setMessage('PIN accepted for this session.');
  }

  return (
    <div className="stack">
      <div className="card stack">
        <p>Profile: {draft.profile}. Purchases stay off.</p>
        {guardian.pinSet ? (
          <div className="row">
            <input value={pin} onChange={(event) => setPinValue(event.target.value)} placeholder="Guardian PIN" inputMode="numeric" />
            <button className="btn-secondary" onClick={() => void unlock().catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'PIN failed'))}>Unlock</button>
          </div>
        ) : null}
        <label>
          Retention days
          <input type="number" value={draft.retentionDays} onChange={(event) => setDraft({ ...draft, retentionDays: Number(event.target.value) })} />
        </label>
        <label className="check-row"><input type="checkbox" checked={draft.allowBrowser} onChange={(event) => setDraft({ ...draft, allowBrowser: event.target.checked })} /> Allow browser</label>
        <label className="check-row"><input type="checkbox" checked={draft.allowVoice} onChange={(event) => setDraft({ ...draft, allowVoice: event.target.checked })} /> Allow voice</label>
        <label className="check-row"><input type="checkbox" checked={draft.allowComputerControl} disabled={draft.profile === 'child'} onChange={(event) => setDraft({ ...draft, allowComputerControl: event.target.checked })} /> Allow computer control</label>
        <label className="check-row"><input type="checkbox" checked={draft.allowExternalConnectors} disabled={draft.profile === 'child'} onChange={(event) => setDraft({ ...draft, allowExternalConnectors: event.target.checked })} /> Allow external connectors</label>
        <button
          className="btn"
          onClick={() =>
            void api('/api/guardian', {
              method: 'POST',
              body: JSON.stringify({
                retentionDays: draft.retentionDays,
                allowBrowser: draft.allowBrowser,
                allowVoice: draft.allowVoice,
                allowComputerControl: draft.allowComputerControl,
                allowExternalConnectors: draft.allowExternalConnectors,
                filterLevel: draft.filterLevel,
              }),
            })
              .then(() => onSaved())
              .catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Could not save'))
          }
        >
          {t(lang, 'guardian.save')}
        </button>
        {message ? <p className="muted">{message}</p> : null}
      </div>
      <div className="card stack">
        <strong>{t(lang, 'guardian.report')}</strong>
        <textarea value={report} onChange={(event) => setReport(event.target.value)} />
        <button className="btn" onClick={() => void api<{ guidance: string }>('/api/reports', { method: 'POST', body: JSON.stringify({ message: report }) }).then((result) => { setMessage(result.guidance); setReport(''); })}>
          {t(lang, 'guardian.report')}
        </button>
      </div>
      <div className="card stack">
        <button className="btn-secondary" onClick={() => void api<typeof audit>('/api/audit').then(setAudit)}>{t(lang, 'guardian.audit')}</button>
        {audit.map((event) => <div key={event.id} className="small">{event.ts} · {event.actor} · {event.event}</div>)}
        <button className="btn-secondary" onClick={() => void api<PermissionRule[]>('/api/permissions/rules').then(setRules)}>Show permission rules</button>
        {rules.map((rule) => (
          <div key={rule.actionType} className="row">
            <span>{rule.actionType}</span>
            <select
              value={rule.mode}
              onChange={(event) =>
                void api('/api/permissions/rules', { method: 'PUT', body: JSON.stringify({ actionType: rule.actionType, mode: event.target.value }) })
                  .then(() => api<PermissionRule[]>('/api/permissions/rules'))
                  .then(setRules)
                  .catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Rule unchanged'))
              }
            >
              <option value="ask">Always ask</option>
              <option value="allow">Allow</option>
              <option value="deny">Deny</option>
            </select>
          </div>
        ))}
        <button className="btn-secondary" onClick={() => void api('/api/privacy/export', { method: 'POST' }).then((data) => downloadBlob('ale-export.json', new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })))}>
          {t(lang, 'guardian.export')}
        </button>
        <button className="btn-danger" onClick={() => void api('/api/privacy/delete', { method: 'POST' }).then(() => setMessage('Chats and spaces were deleted.'))}>
          {t(lang, 'guardian.delete')}
        </button>
      </div>
    </div>
  );
}

function SettingsView({ lang, meta, reduced, onSaved }: { lang: Language; meta: Meta; reduced: boolean; onSaved: () => Promise<Meta> }) {
  const [model, setModel] = useState(meta.model);
  const [presets, setPresets] = useState<OllamaPreset[]>([]);
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [keyName, setKeyName] = useState<'openai_api_key' | 'anthropic_api_key' | 'gemini_api_key'>('openai_api_key');
  const [keyValue, setKeyValue] = useState('');
  const [memory, setMemory] = useState<MemoryEntry[]>([]);
  const [memoryDraft, setMemoryDraft] = useState('');
  const [preview, setPreview] = useState<MascotState>('idle');
  const [pair, setPair] = useState<{ code: string; qrDataUrl: string; expiresAt: string; host?: string; port?: number; addresses?: Array<{ name: string; address: string }>; firewallHint?: string; baseUrl?: string } | null>(null);
  const [pairInfo, setPairInfo] = useState<{ host: string; port: number; addresses: Array<{ name: string; address: string }>; firewallHint: string; lanPairing: boolean } | null>(null);
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [docTitle, setDocTitle] = useState('ALE note');
  const [docBody, setDocBody] = useState('Created with ALE AI.');
  const [docFormat, setDocFormat] = useState('pdf');
  const [computerTarget, setComputerTarget] = useState('notepad');
  const [script, setScript] = useState('echo ALE');

  useEffect(() => {
    setModel(meta.model);
    void api<OllamaPreset[]>('/api/models/presets').then(setPresets);
    void api<ModelStatus>('/api/models/status').then(setStatus);
    void api<MemoryEntry[]>('/api/memory').then(setMemory);
    void api<DocumentRecord[]>('/api/documents').then(setDocs);
    void api<{ host: string; port: number; addresses: Array<{ name: string; address: string }>; firewallHint: string; lanPairing: boolean }>('/api/pair/info').then(setPairInfo).catch(() => setPairInfo(null));
  }, [meta.model, meta.ui.lanPairing]);

  const savedKey = useMemo(() => {
    if (keyName === 'openai_api_key') return meta.secrets.openai;
    if (keyName === 'anthropic_api_key') return meta.secrets.anthropic;
    return meta.secrets.gemini;
  }, [keyName, meta.secrets]);

  return (
    <div className="stack">
      <div className="card stack">
        <h2>{t(lang, 'settings.appearance')}</h2>
        <label>
          {t(lang, 'settings.language')}
          <select
            value={meta.ui.language}
            onChange={(event) => void api('/api/settings/ui', { method: 'PUT', body: JSON.stringify({ language: event.target.value }) }).then(onSaved)}
          >
            <option value="en">English</option>
            <option value="it">Italiano</option>
          </select>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={meta.ui.reducedMotion} onChange={(event) => void api('/api/settings/ui', { method: 'PUT', body: JSON.stringify({ reducedMotion: event.target.checked }) }).then(onSaved)} />
          {t(lang, 'settings.reduced')}
        </label>
        <label className="check-row">
          <input type="checkbox" checked={meta.ui.readAloud} onChange={(event) => void api('/api/settings/ui', { method: 'PUT', body: JSON.stringify({ readAloud: event.target.checked }) }).then(onSaved)} />
          {t(lang, 'settings.readAloud')}
        </label>
        <label className="check-row">
          <input type="checkbox" checked={meta.ui.lanPairing} onChange={(event) => void api('/api/settings/ui', { method: 'PUT', body: JSON.stringify({ lanPairing: event.target.checked }) }).then(onSaved)} />
          Allow iPhone pairing on the local network
        </label>
      </div>
      <div className="card stack">
        <h2>{t(lang, 'settings.model')}</h2>
        <p className="muted">{status?.detail}</p>
        <label>
          {t(lang, 'settings.provider')}
          <select value={model.provider} onChange={(event) => setModel({ ...model, provider: event.target.value as ModelSettings['provider'] })}>
            <option value="ollama">Ollama</option>
            <option value="openai">OpenAI-compatible</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select>
        </label>
        <label>Ollama URL<input value={model.ollamaUrl} onChange={(event) => setModel({ ...model, ollamaUrl: event.target.value })} /></label>
        <label>Ollama model<input value={model.ollamaModel} onChange={(event) => setModel({ ...model, ollamaModel: event.target.value })} /></label>
        {status?.models?.length ? (
          <div className="row">
            {status.models.map((name) => (
              <button key={name} className="btn-secondary" onClick={() => setModel({ ...model, provider: 'ollama', ollamaModel: name })}>
                {name}
              </button>
            ))}
          </div>
        ) : null}
        <button className="btn-secondary" onClick={() => void api<ModelStatus>('/api/models/status').then(setStatus)}>Refresh installed models</button>
        <label>Context tokens<input type="number" value={model.ollamaNumCtx} onChange={(event) => setModel({ ...model, ollamaNumCtx: Number(event.target.value) })} /></label>
        <label>GPU layers<input type="number" value={model.ollamaNumGpu} onChange={(event) => setModel({ ...model, ollamaNumGpu: Number(event.target.value) })} /></label>
        <p className="small muted">{t(lang, 'settings.presets')}</p>
        <div className="row">
          {presets.map((preset) => (
            <button key={preset.id} className="btn-secondary" onClick={() => setModel({ ...model, provider: 'ollama', ollamaModel: preset.id, ollamaNumCtx: preset.numCtx, ollamaNumGpu: preset.numGpu })}>
              {preset.label}
            </button>
          ))}
        </div>
        <label>OpenAI-compatible URL<input value={model.openaiBaseUrl} onChange={(event) => setModel({ ...model, openaiBaseUrl: event.target.value })} /></label>
        <label>OpenAI-compatible model<input value={model.openaiModel} onChange={(event) => setModel({ ...model, openaiModel: event.target.value })} /></label>
        <label>Anthropic model<input value={model.anthropicModel} onChange={(event) => setModel({ ...model, anthropicModel: event.target.value })} /></label>
        <label>Gemini model<input value={model.geminiModel} onChange={(event) => setModel({ ...model, geminiModel: event.target.value })} /></label>
        <button className="btn" onClick={() => void api('/api/settings/model', { method: 'PUT', body: JSON.stringify(model) }).then(onSaved)}>{t(lang, 'settings.save')}</button>
        <label>
          {t(lang, 'settings.key')}
          <select value={keyName} onChange={(event) => setKeyName(event.target.value as typeof keyName)}>
            <option value="openai_api_key">OpenAI-compatible</option>
            <option value="anthropic_api_key">Anthropic</option>
            <option value="gemini_api_key">Gemini</option>
          </select>
        </label>
        {savedKey ? <p className="small muted">{t(lang, 'settings.keySaved')}</p> : null}
        <input type="password" value={keyValue} onChange={(event) => setKeyValue(event.target.value)} />
        <button className="btn-secondary" onClick={() => void api('/api/settings/secret', { method: 'PUT', body: JSON.stringify({ name: keyName, value: keyValue }) }).then(() => { setKeyValue(''); return onSaved(); })}>
          Save key
        </button>
      </div>
      <div className="card stack">
        <h2>{t(lang, 'settings.mascot')}</h2>
        <div className="gallery">
          {MASCOT_STATES.map((state) => (
            <button key={state} data-testid={`mascot-preview-${state}`} onClick={() => setPreview(state)}>
              <Mascot state={state} reducedMotion={reduced} label={state} />
              <div className="small">{state}</div>
            </button>
          ))}
        </div>
        <div className="mascot-stage"><Mascot state={preview} reducedMotion={reduced} label={preview} /></div>
      </div>
      <div className="card stack">
        <h2>Memory</h2>
        {memory.map((entry) => (
          <label key={entry.id} className="check-row">
            <input type="checkbox" checked={entry.enabled} onChange={(event) => void api(`/api/memory/${entry.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: event.target.checked }) }).then(() => api<MemoryEntry[]>('/api/memory')).then(setMemory)} />
            {entry.content}
            <button className="btn-secondary" onClick={() => void api(`/api/memory/${entry.id}`, { method: 'DELETE' }).then(() => api<MemoryEntry[]>('/api/memory')).then(setMemory)}>Delete</button>
          </label>
        ))}
        <form className="row" onSubmit={(event) => { event.preventDefault(); void api('/api/memory', { method: 'POST', body: JSON.stringify({ content: memoryDraft, kind: 'note' }) }).then(() => { setMemoryDraft(''); return api<MemoryEntry[]>('/api/memory'); }).then(setMemory); }}>
          <input value={memoryDraft} onChange={(event) => setMemoryDraft(event.target.value)} placeholder="Remember this" />
          <button className="btn" type="submit">Save memory</button>
        </form>
      </div>
      <div className="card stack">
        <h2>Documents</h2>
        <input value={docTitle} onChange={(event) => setDocTitle(event.target.value)} />
        <textarea value={docBody} onChange={(event) => setDocBody(event.target.value)} />
        <select value={docFormat} onChange={(event) => setDocFormat(event.target.value)}>
          {['pdf', 'markdown', 'docx', 'csv', 'xlsx', 'slides', 'svg', 'code'].map((format) => <option key={format}>{format}</option>)}
        </select>
        <button className="btn" onClick={() => void api('/api/documents/export', { method: 'POST', body: JSON.stringify({ format: docFormat, title: docTitle, body: docBody }) }).then(() => api<DocumentRecord[]>('/api/documents')).then(setDocs)}>Create file</button>
        {docs.map((doc) => (
          <button key={doc.id} className="btn-secondary" onClick={() => void apiBlob(`/api/documents/${doc.id}/download`).then((blob) => downloadBlob(doc.path.split('/').pop() || doc.title, blob))}>
            Download {doc.title} ({doc.format})
          </button>
        ))}
      </div>
      <div className="card stack">
        <h2>Computer</h2>
        <p className="small muted">Opening apps, listing windows, and running scripts always ask first. On this Linux preview, Windows-only actions report that they need Windows.</p>
        <div className="row">
          <input value={computerTarget} onChange={(event) => setComputerTarget(event.target.value)} />
          <button className="btn-secondary" onClick={() => void api('/api/computer/actions', { method: 'POST', body: JSON.stringify({ type: 'open_app', target: computerTarget }) })}>Ask to open app</button>
          <button className="btn-secondary" onClick={() => void api('/api/computer/actions', { method: 'POST', body: JSON.stringify({ type: 'list_windows' }) })}>Ask to list windows</button>
        </div>
        <textarea value={script} onChange={(event) => setScript(event.target.value)} />
        <button className="btn-secondary" onClick={() => void api('/api/computer/actions', { method: 'POST', body: JSON.stringify({ type: 'run_script', script, shell: 'bash' }) })}>Ask to run script</button>
      </div>
      <div className="card stack">
        <h2>{t(lang, 'pair.title')}</h2>
        <p className="muted">Creating a code turns on local-network pairing immediately. No restart is needed.</p>
        {pairInfo ? (
          <>
            <p>iPhone address: <strong>{pairInfo.host}:{pairInfo.port}</strong></p>
            {pairInfo.addresses.length > 1 ? (
              <p className="small muted">Other addresses: {pairInfo.addresses.map((item) => `${item.address} (${item.name})`).join(', ')}</p>
            ) : null}
            {pairInfo.addresses.length === 0 ? <p className="banner">No Wi-Fi or Ethernet IPv4 address was found. Connect this computer to the same network as the iPhone.</p> : null}
            <p className="small muted">{pairInfo.firewallHint}</p>
          </>
        ) : null}
        <button className="btn" onClick={() => void api<{ code: string; qrDataUrl: string; expiresAt: string; host?: string; port?: number; addresses?: Array<{ name: string; address: string }>; firewallHint?: string; baseUrl?: string }>('/api/pair/codes', { method: 'POST' }).then((created) => { setPair(created); void onSaved(); })}>{t(lang, 'pair.make')}</button>
        {pair ? (
          <>
            <p>Code {pair.code}. Expires {new Date(pair.expiresAt).toLocaleTimeString()}.</p>
            {pair.baseUrl ? <p>On the iPhone, use {pair.baseUrl} or scan this QR code.</p> : null}
            <img src={pair.qrDataUrl} alt="Pairing QR code" width={180} height={180} />
          </>
        ) : null}
      </div>
      <div className="card stack">
        <h2>{t(lang, 'settings.about')}</h2>
        <p className="muted">{t(lang, 'settings.aboutBody')}</p>
      </div>
    </div>
  );
}

function speak(text: string, lang: Language, onMascot: (state: MascotState) => void, onMouth: (value: number) => void, reduced: boolean) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang === 'it' ? 'it-IT' : 'en-US';
  utterance.onstart = () => onMascot('talking');
  utterance.onboundary = () => {
    if (!reduced) onMouth(0.7);
    window.setTimeout(() => onMouth(0.15), 90);
  };
  utterance.onend = () => {
    onMouth(0);
    onMascot('idle');
  };
  window.speechSynthesis.speak(utterance);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.split(',')[1] ?? '');
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}

interface SpeechRecognitionLike {
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
}

export { ApiError };
