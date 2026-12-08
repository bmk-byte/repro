// Offline entry for the Sawa Sawa field forms: sends straight away when it
// can, otherwise keeps the entry on the phone and sends it when the
// connection returns. See queue.ts for the rules (what may be queued, and
// how retries and conflicts work).

import React from 'react';
import { useTranslation } from 'react-i18next';
import { CloudOff, RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui';
import { isNetworkError } from '../../lib/networkErrors';
import { reportError } from '../../lib/errorReporting';
import { flushQueue, newQueueItem, type QueueItem, type QueueKind } from './queue';
import { discardQueue, queueIsPersistent, queueStore } from './idbStore';
import { directSenders, flagConflict, queuedSenders } from './senders';

export type SaveOutcome = 'sent' | 'queued';

interface SyncValue {
  online: boolean;
  items: QueueItem[];
  /** Sends now, or queues on a network failure. Throws if the server refuses it. */
  save(kind: QueueKind, payload: Record<string, unknown>, id?: string): Promise<SaveOutcome>;
  flush(force?: boolean): Promise<void>;
  discard(id: string): Promise<void>;
}

const Ctx = React.createContext<SyncValue | null>(null);

const AUTO_FLUSH_MS = 30_000;

export function SyncProvider({ userId, children }: { userId: string; children: React.ReactNode }) {
  const [online, setOnline] = React.useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [items, setItems] = React.useState<QueueItem[]>([]);
  const flushing = React.useRef(false);

  const refresh = React.useCallback(async () => {
    try {
      setItems((await queueStore.all()).filter((i) => i.userId === userId).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt)));
    } catch (err) {
      reportError(err, { context: 'sawasawa:offlineQueue.read' });
    }
  }, [userId]);

  const flush = React.useCallback(async (force = false) => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      await flushQueue(queueStore, userId, { senders: queuedSenders, isNetworkError, flagConflict }, { force });
    } catch (err) {
      reportError(err, { context: 'sawasawa:offlineQueue.flush' });
    } finally {
      flushing.current = false;
      await refresh();
    }
  }, [userId, refresh]);

  React.useEffect(() => {
    void flush();
    const goOnline = () => {
      setOnline(true);
      void flush(true);
    };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [flush]);

  // Keep trying while something is waiting (navigator.onLine is not always right).
  const waiting = items.some((i) => i.status === 'pending');
  React.useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => void flush(), AUTO_FLUSH_MS);
    return () => window.clearInterval(timer);
  }, [waiting, flush]);

  const save = React.useCallback(async (kind: QueueKind, payload: Record<string, unknown>, id?: string): Promise<SaveOutcome> => {
    const item = newQueueItem(userId, kind, payload, { id });
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        await directSenders[kind](item);
        return 'sent';
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }
    await queueStore.put(item);
    await refresh();
    return 'queued';
  }, [userId, refresh]);

  const discard = React.useCallback(async (id: string) => {
    await queueStore.remove(id);
    await refresh();
  }, [refresh]);

  const value = React.useMemo<SyncValue>(() => ({ online, items, save, flush, discard }), [online, items, save, flush, discard]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSync(): SyncValue {
  const v = React.useContext(Ctx);
  if (!v) throw new Error('useSync outside SyncProvider');
  return v;
}

/** One line under the module menu: offline, waiting entries, or entries that need attention. */
export function SyncStatusBar({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation('sawasawa');
  const { online, items, flush, discard } = useSync();
  const [open, setOpen] = React.useState(false);
  const [persistent, setPersistent] = React.useState(true);
  React.useEffect(() => {
    void queueIsPersistent().then(setPersistent);
  }, []);

  const pending = items.filter((i) => i.status === 'pending').length;
  const failed = items.filter((i) => i.status === 'failed').length;
  if (online && items.length === 0) return null;

  return (
    <div role="status" className={`mb-4 rounded-lg border px-3 py-2 text-sm ${failed ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
      <div className="flex flex-wrap items-center gap-2">
        {!online && <CloudOff className="h-4 w-4" aria-hidden />}
        <span className="flex-1">
          {!online && <>{t('offline.offline')} </>}
          {pending > 0 && <>{t('offline.waiting', { count: pending })} </>}
          {failed > 0 && <>{t('offline.failed', { count: failed })}</>}
          {!persistent && items.length > 0 && <> {t('offline.notPersistent')}</>}
        </span>
        {items.length > 0 && (
          <>
            <Button size="sm" variant="secondary" onClick={() => void flush(true)} disabled={!online}>
              <RefreshCw className="h-4 w-4" />{t('offline.sendNow')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? t('offline.hide') : t('offline.review')}
            </Button>
          </>
        )}
      </div>
      {open && items.length > 0 && (
        <ul className="mt-2 divide-y divide-stone-200 border-t border-stone-200">
          {items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="font-medium">{t(`offline.kinds.${i.kind}`)}</span>
              <span className="text-stone-600">{new Date(i.queuedAt).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              {i.status === 'failed' && <span className="text-red-800">{i.lastError ?? t('offline.refused')}</span>}
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => {
                if (window.confirm(t('offline.discardConfirm'))) void discard(i.id);
              }}>{t('offline.discard')}</Button>
            </li>
          ))}
          {items.length > 1 && (
            <li className="pt-2">
              <Button size="sm" variant="ghost" onClick={() => {
                if (window.confirm(t('offline.discardAllConfirm', { count: items.length }))) void discardQueue(userId).then(() => flush());
              }}>{t('offline.discardAll')}</Button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
