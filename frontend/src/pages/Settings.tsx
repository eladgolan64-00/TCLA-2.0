import { useState, useEffect, useCallback, useRef } from 'react';
import { Eye, EyeOff, Save, Lock, CheckCircle, AlertCircle, KeyRound, Trash2, ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import Health from './Health';

const MASK = '••••••••';
const PIN_STORAGE_KEY = 'tcla_settings_pin';
const PIN_SESSION_KEY = 'tcla_pin_session';
const DEFAULT_PIN = '1234';

function getStoredPin() {
  return localStorage.getItem(PIN_STORAGE_KEY) || DEFAULT_PIN;
}

interface SettingDef {
  key: string;
  label: string;
  description: string;
  is_sensitive: boolean;
  placeholder?: string;
}

interface SettingGroup {
  id: string;
  label: string;
  description: string;
  keys: string[];
}

interface SettingsData {
  settings: Record<string, string>;
  groups: SettingGroup[];
  defs: SettingDef[];
}

// ── PIN Entry ────────────────────────────────────────────────────────────────

function PinGate({ onUnlock }: { onUnlock: () => void }) {
  const [digits, setDigits] = useState(['', '', '', '']);
  const [error, setError] = useState('');
  const refs = [
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
  ];

  useEffect(() => { refs[0].current?.focus(); }, []);

  function handleDigit(idx: number, val: string) {
    const d = val.replace(/\D/g, '').slice(-1);
    const next = [...digits];
    next[idx] = d;
    setDigits(next);
    setError('');
    if (d && idx < 3) refs[idx + 1].current?.focus();
    if (d && idx === 3) {
      const pin = [...next.slice(0, 3), d].join('');
      verify(pin);
    }
  }

  function handleKey(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      refs[idx - 1].current?.focus();
    }
    if (e.key === 'Enter') {
      verify(digits.join(''));
    }
  }

  function verify(pin: string) {
    if (pin.length < 4) return;
    if (pin === getStoredPin()) {
      sessionStorage.setItem(PIN_SESSION_KEY, '1');
      onUnlock();
    } else {
      setError('PIN שגוי. נסה שוב.');
      setDigits(['', '', '', '']);
      setTimeout(() => refs[0].current?.focus(), 50);
    }
  }

  return (
    <div className="max-w-sm mx-auto mt-20">
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
        <div className="w-12 h-12 rounded-xl bg-indigo-600/20 flex items-center justify-center mx-auto mb-4">
          <Lock size={22} className="text-indigo-400" />
        </div>
        <h2 className="text-base font-semibold text-white mb-1">Settings</h2>
        <p className="text-sm text-gray-500 mb-6">הכנס קוד PIN בן 4 ספרות</p>

        <div className="flex justify-center gap-3 mb-6">
          {digits.map((d, i) => (
            <input
              key={i}
              ref={refs[i]}
              type="password"
              inputMode="numeric"
              maxLength={1}
              value={d}
              onChange={(e) => handleDigit(i, e.target.value)}
              onKeyDown={(e) => handleKey(i, e)}
              className="w-12 h-14 text-center text-xl font-bold bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
            />
          ))}
        </div>

        {error && <p className="text-sm text-red-400 mb-2">{error}</p>}
        <p className="text-xs text-gray-600">ברירת מחדל: 1234</p>
      </div>
    </div>
  );
}

// ── Change PIN Modal ─────────────────────────────────────────────────────────

function ChangePinSection() {
  const [step, setStep] = useState<'idle' | 'form'>('idle');
  const [current, setCurrent] = useState('');
  const [next1, setNext1] = useState('');
  const [next2, setNext2] = useState('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    if (current !== getStoredPin()) { setErr('הקוד הנוכחי שגוי'); return; }
    if (!/^\d{4}$/.test(next1)) { setErr('הקוד החדש חייב להיות 4 ספרות'); return; }
    if (next1 !== next2) { setErr('הקודים אינם תואמים'); return; }
    localStorage.setItem(PIN_STORAGE_KEY, next1);
    setOk(true);
    setStep('idle');
    setCurrent(''); setNext1(''); setNext2('');
  }

  if (step === 'idle') {
    return (
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-200">קוד PIN לכניסה</p>
          <p className="text-xs text-gray-500 mt-0.5">4 ספרות — ברירת מחדל 1234</p>
        </div>
        <div className="flex items-center gap-3">
          {ok && <span className="text-xs text-emerald-400 flex items-center gap-1"><CheckCircle size={12} /> עודכן</span>}
          <button
            onClick={() => { setStep('form'); setOk(false); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors"
          >
            <KeyRound size={13} />
            שנה PIN
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm font-medium text-gray-200 mb-2">שינוי קוד PIN</p>
      {[
        { label: 'קוד נוכחי', value: current, set: setCurrent },
        { label: 'קוד חדש', value: next1, set: setNext1 },
        { label: 'אישור קוד חדש', value: next2, set: setNext2 },
      ].map(({ label, value, set }) => (
        <div key={label}>
          <label className="text-xs text-gray-400 block mb-1">{label}</label>
          <input
            type="password"
            inputMode="numeric"
            maxLength={4}
            value={value}
            onChange={(e) => set(e.target.value.replace(/\D/g, ''))}
            className="w-32 px-3 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-sm text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 tracking-widest"
            placeholder="••••"
          />
        </div>
      ))}
      {err && <p className="text-sm text-red-400">{err}</p>}
      <div className="flex gap-2">
        <button type="submit" className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm transition-colors">שמור</button>
        <button type="button" onClick={() => setStep('idle')} className="px-4 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-400 text-sm transition-colors">ביטול</button>
      </div>
    </form>
  );
}

// ── Clear All Data Section ───────────────────────────────────────────────────

function ClearDataSection({ token }: { token: string }) {
  const [step, setStep] = useState<'idle' | 'confirm'>('idle');
  const [typed, setTyped] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [errMsg, setErrMsg] = useState('');

  const CONFIRM_WORD = 'מחק';

  async function handleClear() {
    if (typed !== CONFIRM_WORD) return;
    setStatus('loading');
    setErrMsg('');
    try {
      const res = await fetch('/api/data/clear', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      if (res.status === 401) {
        setErrMsg('Unauthorized — בדוק Admin Token');
        setStatus('error');
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setErrMsg(body.error || 'שגיאה במחיקת הנתונים');
        setStatus('error');
        return;
      }
      setStatus('success');
      setStep('idle');
      setTyped('');
      setTimeout(() => setStatus('idle'), 5000);
    } catch {
      setErrMsg('שגיאת רשת');
      setStatus('error');
    }
  }

  if (step === 'idle') {
    return (
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-red-400">מחיקת כל הנתונים</p>
          <p className="text-xs text-gray-500 mt-0.5">
            מחיקה בלתי הפיכה של: לידים, דראפטים, קמפיינים, תור הסקירה, תיבת דואר, פעילות
          </p>
        </div>
        <div className="flex items-center gap-3">
          {status === 'success' && (
            <span className="text-xs text-emerald-400 flex items-center gap-1">
              <CheckCircle size={12} /> נמחק בהצלחה
            </span>
          )}
          <button
            onClick={() => { setStep('confirm'); setStatus('idle'); setErrMsg(''); setTyped(''); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-red-950/50 hover:bg-red-900/50 border border-red-900/50 text-red-400 transition-colors"
          >
            <Trash2 size={13} />
            נקה נתונים
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-red-950/30 border border-red-900/40 rounded-lg p-4">
        <p className="text-sm font-semibold text-red-400 mb-1">אזהרה: פעולה בלתי הפיכה</p>
        <p className="text-xs text-gray-400 leading-relaxed">
          פעולה זו תמחק לצמיתות את כל הלידים, הדראפטים, הקמפיינים, תור הסקירה, תיבת הדואר הנכנס ויומן הפעילות.
          <br />
          <span className="text-gray-300 font-medium">לא יימחקו:</span> תבניות, הגדרות ו-Reply Playbook.
        </p>
      </div>
      <div>
        <label className="text-xs text-gray-400 block mb-1.5">
          הקלד <span className="text-red-400 font-semibold">{CONFIRM_WORD}</span> לאישור
        </label>
        <input
          autoFocus
          type="text"
          value={typed}
          onChange={e => setTyped(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && typed === CONFIRM_WORD && handleClear()}
          placeholder={CONFIRM_WORD}
          className="w-40 px-3 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-sm text-white focus:outline-none focus:ring-1 focus:ring-red-500"
        />
      </div>
      {errMsg && <p className="text-sm text-red-400">{errMsg}</p>}
      <div className="flex gap-2">
        <button
          onClick={handleClear}
          disabled={typed !== CONFIRM_WORD || status === 'loading'}
          className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-red-700 hover:bg-red-600 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm transition-colors"
        >
          <Trash2 size={13} />
          {status === 'loading' ? 'מוחק…' : 'מחק הכל'}
        </button>
        <button
          type="button"
          onClick={() => { setStep('idle'); setTyped(''); setErrMsg(''); }}
          className="px-4 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-400 text-sm transition-colors"
        >
          ביטול
        </button>
      </div>
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────

export default function Settings() {
  const [pinUnlocked, setPinUnlocked] = useState(
    () => sessionStorage.getItem(PIN_SESSION_KEY) === '1'
  );
  const [token, setToken] = useState(() => localStorage.getItem('tcla_admin_token') ?? '');
  const [tokenInput, setTokenInput] = useState('');
  const [data, setData] = useState<SettingsData | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [errMsg, setErrMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [expandedFields, setExpandedFields] = useState<Record<string, boolean>>({});

  const fetchSettings = useCallback(async (t: string) => {
    setLoading(true);
    setErrMsg('');
    try {
      const res = await fetch('/api/settings', {
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
      });
      if (res.status === 401) {
        localStorage.removeItem('tcla_admin_token');
        setToken('');
        setErrMsg('טוקן שגוי. אנא הכנס מחדש.');
        return;
      }
      if (!res.ok) throw new Error(await res.text());
      const json = (await res.json()) as SettingsData;
      setData(json);
      setValues(json.settings);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (pinUnlocked && token) fetchSettings(token);
  }, [pinUnlocked, token, fetchSettings]);

  function submitToken() {
    const t = tokenInput.trim();
    if (!t) return;
    localStorage.setItem('tcla_admin_token', t);
    setToken(t);
    setTokenInput('');
    setErrMsg('');
  }

  async function handleSave() {
    if (!data) return;
    setSaving(true);
    setSaveStatus('idle');
    setErrMsg('');
    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates: values }),
      });
      if (res.status === 401) {
        localStorage.removeItem('tcla_admin_token');
        setToken('');
        return;
      }
      if (!res.ok) throw new Error(await res.text());
      const updated = (await res.json()) as SettingsData;
      setData(updated);
      setValues(updated.settings);
      setSaveStatus('success');
      setTimeout(() => setSaveStatus('idle'), 3000);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Save failed');
      setSaveStatus('error');
    } finally {
      setSaving(false);
    }
  }

  // ── PIN gate ────────────────────────────────────────────────────────────────

  if (!pinUnlocked) {
    return <PinGate onUnlock={() => setPinUnlocked(true)} />;
  }

  // ── Token gate (one-time) ────────────────────────────────────────────────────

  if (!token) {
    return (
      <div className="max-w-md mx-auto mt-16">
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-8">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-600/20 flex items-center justify-center flex-shrink-0">
              <Lock size={16} className="text-indigo-400" />
            </div>
            <h2 className="text-base font-semibold text-white">הגדרת Admin Token</h2>
          </div>
          <p className="text-sm text-gray-400 mb-6 ml-11">
            הכנס את{' '}
            <code className="text-indigo-400 bg-indigo-900/30 px-1 rounded text-xs">
              SETTINGS_ADMIN_TOKEN
            </code>{' '}
            מקובץ <code className="text-gray-300 text-xs">.env</code> — פעולה חד-פעמית.
          </p>
          {errMsg && <p className="text-sm text-red-400 mb-4">{errMsg}</p>}
          <div className="space-y-3">
            <input
              type="password"
              value={tokenInput}
              autoFocus
              onChange={e => setTokenInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && submitToken()}
              placeholder="הדבק את Admin Token…"
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            <button
              onClick={submitToken}
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium px-4 py-2.5 rounded-lg transition-colors"
            >
              אישור
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <span className="text-sm text-gray-500">Loading settings…</span>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="max-w-md mx-auto mt-16">
        <div className="bg-red-950/30 border border-red-900/50 rounded-xl p-6 text-center">
          <p className="text-sm text-red-400 mb-4">{errMsg || 'Failed to load settings'}</p>
          <button
            onClick={() => fetchSettings(token)}
            className="text-sm text-indigo-400 hover:text-indigo-300 transition-colors"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  const defMap = Object.fromEntries(data.defs.map(d => [d.key, d]));

  // ── Main settings UI ────────────────────────────────────────────────────────

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {/* Toolbar */}
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-500">
          שינויים נכנסים לתוקף מיד — אין צורך בהפעלה מחדש.
        </p>
        <div className="flex items-center gap-3">
          {saveStatus === 'success' && (
            <span className="flex items-center gap-1.5 text-sm text-emerald-400">
              <CheckCircle size={13} /> נשמר
            </span>
          )}
          {saveStatus === 'error' && (
            <span className="flex items-center gap-1.5 text-sm text-red-400">
              <AlertCircle size={13} /> {errMsg}
            </span>
          )}
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors"
          >
            <Save size={13} />
            {saving ? 'שומר…' : 'שמור הכל'}
          </button>
        </div>
      </div>

      {/* Section cards */}
      {data.groups.map(group => (
        <div key={group.id} className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-800">
            <h2 className="text-sm font-semibold text-white">{group.label}</h2>
            <p className="text-xs text-gray-500 mt-0.5">{group.description}</p>
          </div>
          <div className="divide-y divide-gray-800/60">
            {group.keys.map(key => {
              const def = defMap[key];
              if (!def) return null;
              const value = values[key] ?? '';
              const isMasked = value === MASK;
              const isVisible = shown[key] ?? false;

              const isLongText = key === 'company_profile' || key === 'signature_html' || key === 'signature_text';
              const isExpanded = expandedFields[key] ?? false;

              return (
                <div key={key} className="px-6 py-4">
                  <div className="flex items-center gap-1.5 mb-1">
                    <label className="text-sm font-medium text-gray-200">
                      {def.label}
                      {def.is_sensitive && <Lock size={11} className="text-gray-600 inline ml-1" />}
                    </label>
                    {(key === 'signature_html' || key === 'signature_text') && value && (
                      <button
                        type="button"
                        onClick={() => setValues(v => ({ ...v, [key]: '' }))}
                        className="flex items-center gap-1 text-xs text-gray-500 hover:text-amber-400 transition-colors"
                        title="Clear and restore built-in default"
                      >
                        <RotateCcw size={11} />
                        Reset to default
                      </button>
                    )}
                    {isLongText && (
                      <button
                        type="button"
                        onClick={() => setExpandedFields(s => ({ ...s, [key]: !s[key] }))}
                        className="ml-auto flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 transition-colors"
                      >
                        {isExpanded ? <><ChevronUp size={12} /> סגור</> : <><ChevronDown size={12} /> פתח</>}
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mb-2">{def.description}</p>
                  <div className="relative">
                    {isLongText ? (
                      isExpanded ? (
                        <textarea
                          value={value}
                          onChange={e => setValues(v => ({ ...v, [key]: e.target.value }))}
                          placeholder={def.placeholder ?? ''}
                          rows={6}
                          className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-vertical leading-relaxed"
                        />
                      ) : (
                        <div
                          onClick={() => setExpandedFields(s => ({ ...s, [key]: true }))}
                          className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-gray-400 cursor-pointer hover:border-indigo-500 transition-colors min-h-[38px] line-clamp-2"
                        >
                          {value || <span className="text-gray-600">{def.placeholder}</span>}
                        </div>
                      )
                    ) : (
                      <>
                        <input
                          type={def.is_sensitive && !isVisible ? 'password' : 'text'}
                          value={value}
                          onFocus={() => {
                            if (isMasked) setValues(v => ({ ...v, [key]: '' }));
                          }}
                          onBlur={() => {
                            if ((values[key] ?? '') === '') {
                              setValues(v => ({ ...v, [key]: MASK }));
                            }
                          }}
                          onChange={e => setValues(v => ({ ...v, [key]: e.target.value }))}
                          placeholder={isMasked ? '(stored — click to replace)' : (def.placeholder ?? '')}
                          className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                          style={def.is_sensitive ? { paddingRight: '2.5rem' } : undefined}
                        />
                        {def.is_sensitive && (
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={() => setShown(s => ({ ...s, [key]: !s[key] }))}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300 transition-colors"
                          >
                            {isVisible ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {/* System Health */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-800">
          <h2 className="text-sm font-semibold text-white">System Health</h2>
          <p className="text-xs text-gray-500 mt-0.5">מצב המערכת וטריגרים ידניים</p>
        </div>
        <div className="px-6 py-5">
          <Health />
        </div>
      </div>

      {/* Security card */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-800">
          <h2 className="text-sm font-semibold text-white">אבטחה</h2>
          <p className="text-xs text-gray-500 mt-0.5">קוד PIN לגישה לדף ההגדרות</p>
        </div>
        <div className="px-6 py-4">
          <ChangePinSection />
        </div>
      </div>

      {/* Danger zone — clear all operational data */}
      <div className="bg-gray-900 border border-red-900/40 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-red-900/40">
          <h2 className="text-sm font-semibold text-red-400">Clear All Data from TCLA</h2>
          <p className="text-xs text-gray-500 mt-0.5">מחיקת כל הנתונים התפעוליים — תבניות, הגדרות ו-Playbook נשמרים</p>
        </div>
        <div className="px-6 py-5">
          <ClearDataSection token={token} />
        </div>
      </div>

      {/* Session footer */}
      <div className="flex justify-between items-center pb-4">
        <button
          onClick={() => {
            localStorage.removeItem('tcla_admin_token');
            setToken('');
            setData(null);
          }}
          className="text-xs text-gray-600 hover:text-gray-400 transition-colors"
        >
          נתק Admin Token
        </button>
        <button
          onClick={() => {
            sessionStorage.removeItem(PIN_SESSION_KEY);
            setPinUnlocked(false);
          }}
          className="text-xs text-gray-600 hover:text-gray-400 transition-colors"
        >
          נעל הגדרות
        </button>
      </div>
    </div>
  );
}
