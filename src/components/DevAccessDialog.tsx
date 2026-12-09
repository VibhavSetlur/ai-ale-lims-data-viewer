'use client';

import React, { useState } from 'react';
import { AlertCircle, KeyRound, X } from 'lucide-react';
import { BASE_PATH } from '../lib/dataSource';
import { useModalDialog } from './viewers/useModalDialog';

interface DevAccessDialogProps {
  onClose: () => void;
  /** Called after a successful sign-in or sign-out so the shell can revalidate. */
  onSessionChanged?: () => void;
}

type BusyState = 'idle' | 'signin' | 'signout';

async function describeFailure(res: Response): Promise<string> {
  if (res.status === 404) return 'Developer access is not enabled on this server.';
  if (res.status === 401) return 'Invalid developer token.';
  if (res.status === 403) return 'The request was rejected as cross-site. Open the viewer from its own origin and try again.';
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after'));
    return Number.isFinite(retry) && retry > 0
      ? `Too many failed attempts. Try again in ${Math.ceil(retry)} seconds.`
      : 'Too many failed attempts. Wait a minute and try again.';
  }
  if (res.status === 405) return 'The developer access endpoint is unavailable.';
  return `Developer request failed (HTTP ${res.status}).`;
}

/**
 * Hidden developer sign-in. The token is held only in component memory for the
 * POST body; it is never written to localStorage, the URL, or a readable cookie.
 */
export default function DevAccessDialog({ onClose, onSessionChanged }: DevAccessDialogProps) {
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyState>('idle');
  const endpoint = `${BASE_PATH}/api/auth/dev`;

  const close = () => {
    setToken('');
    setError(null);
    onClose();
  };

  useModalDialog(true, close);

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (busy !== 'idle') return;
    setBusy('signin');
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        setToken('');
        onSessionChanged?.();
        onClose();
        return;
      }
      setError(await describeFailure(res));
    } catch {
      setError('Could not reach the server. Check the connection and try again.');
    } finally {
      setBusy('idle');
    }
  };

  const endSession = async () => {
    if (busy !== 'idle') return;
    setBusy('signout');
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: 'DELETE',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (res.ok) {
        setToken('');
        onSessionChanged?.();
        onClose();
        return;
      }
      setError(await describeFailure(res));
    } catch {
      setError('Could not reach the server. Check the connection and try again.');
    } finally {
      setBusy('idle');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/45 backdrop-blur-sm"
      onMouseDown={event => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dev-access-title"
        aria-describedby="dev-access-description"
        className="w-full max-w-sm bg-[var(--surface)] rounded-xl border border-[var(--border)] p-4 text-[12px] text-[var(--text)]"
        style={{ boxShadow: 'var(--shadow-md)' }}
      >
        <div className="flex items-start justify-between gap-2 mb-1">
          <h2 id="dev-access-title" className="text-[14px] font-semibold text-[var(--text)] flex items-center gap-1.5">
            <KeyRound className="w-4 h-4 text-[var(--accent-600)]" />
            Developer access
          </h2>
          <button type="button" onClick={close} className="p-1 rounded hover:bg-[var(--surface-3)]" title="Close" aria-label="Close developer access">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p id="dev-access-description" className="text-[11px] text-[var(--text-soft)] mb-3">
          Enter the server-configured developer token. It is sent once over this origin and is never stored in the browser.
        </p>
        <form onSubmit={submit}>
          <label htmlFor="dev-access-token" className="lims-label block mb-1">Developer token</label>
          <input
            id="dev-access-token"
            type="password"
            value={token}
            onChange={event => { setToken(event.target.value); setError(null); }}
            placeholder="Token"
            autoComplete="off"
            spellCheck={false}
            className="lims-input w-full mb-2"
          />
          {error && (
            <div className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 px-2 py-1.5 rounded mb-2" role="alert">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" /><span>{error}</span>
            </div>
          )}
          <div className="flex gap-2 justify-end">
            <button type="button" className="lims-btn lims-btn-ghost" onClick={close} disabled={busy !== 'idle'}>
              Cancel
            </button>
            <button type="submit" className="lims-btn lims-btn-primary" disabled={busy !== 'idle' || token.length === 0}>
              {busy === 'signin' ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
        <div className="mt-3 pt-2 border-t border-[var(--border)]">
          <button type="button" className="lims-btn lims-btn-ghost w-full justify-center" onClick={endSession} disabled={busy !== 'idle'}>
            {busy === 'signout' ? 'Ending session…' : 'End developer session'}
          </button>
        </div>
      </div>
    </div>
  );
}