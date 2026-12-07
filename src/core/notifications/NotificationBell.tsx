import React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Inbox } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../lib/errorReporting';

interface CoreNotification {
  id: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

/** Only in-app paths are followed; anything else is ignored. */
function safeLink(link: string | null): string | null {
  return link && link.startsWith('/') && !link.startsWith('//') ? link : null;
}

/**
 * The signed-in user's notifications from core_notifications (RLS returns
 * only their own; Realtime applies the same rule). Sits beside the existing
 * moderator bell, which is unchanged. Renders nothing until the user has
 * at least one notification, so nothing changes for anyone before modules
 * start sending them.
 */
export default function NotificationBell({ userId }: { userId: string }) {
  const { t } = useTranslation('core');
  const navigate = useNavigate();
  const [items, setItems] = React.useState<CoreNotification[]>([]);
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);

  const load = React.useCallback(async () => {
    const { data, error } = await supabase
      .from('core_notifications')
      .select('id, title, body, link, read_at, created_at')
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) {
      // Before the Phase 1 migrations are applied the table does not exist.
      if (error.code !== '42P01' && error.code !== 'PGRST205') {
        reportError(error, { context: 'NotificationBell.load', category: 'DATA' });
      }
      return;
    }
    setItems((data ?? []) as CoreNotification[]);
  }, []);

  React.useEffect(() => {
    load();
    const channel = supabase
      .channel(`core-notifications-${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'core_notifications', filter: `user_id=eq.${userId}` },
        () => load()
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId, load]);

  React.useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const unread = items.filter((n) => !n.read_at);

  const markRead = async (ids: string[]) => {
    if (!ids.length) return;
    const now = new Date().toISOString();
    setItems((list) => list.map((n) => (ids.includes(n.id) ? { ...n, read_at: n.read_at ?? now } : n)));
    const { error } = await supabase.from('core_notifications').update({ read_at: now }).in('id', ids);
    if (error) reportError(error, { context: 'NotificationBell.markRead', category: 'DATA' });
  };

  if (items.length === 0) return null;

  return (
    <div className="relative" ref={rootRef}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="relative p-2 rounded-md text-stone-600 hover:text-stone-900 hover:bg-stone-100"
        aria-label={t('notifications.open', { count: unread.length })}
      >
        <Inbox className="h-5 w-5" />
        {unread.length > 0 && (
          <span className="absolute -top-0.5 -right-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 text-[10px] font-bold leading-none text-white bg-primary rounded-full">
            {unread.length > 9 ? '9+' : unread.length}
          </span>
        )}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 mt-2 w-80 max-h-96 overflow-auto rounded-lg border border-stone-200 bg-white shadow-raised z-50">
          <div className="flex items-center justify-between px-4 py-3 border-b border-stone-100">
            <span className="text-sm font-semibold text-stone-900">{t('notifications.title')}</span>
            {unread.length > 0 && (
              <button className="text-xs text-primary hover:underline" onClick={() => markRead(unread.map((n) => n.id))}>
                {t('notifications.markAllRead')}
              </button>
            )}
          </div>
          <ul className="divide-y divide-stone-100">
            {items.map((n) => (
              <li key={n.id}>
                <button
                  role="menuitem"
                  className={`w-full text-left px-4 py-3 hover:bg-stone-50 ${n.read_at ? '' : 'bg-primary/5'}`}
                  onClick={() => {
                    markRead([n.id]);
                    const link = safeLink(n.link);
                    if (link) {
                      setOpen(false);
                      navigate(link);
                    }
                  }}
                >
                  <div className="text-sm font-medium text-stone-900">{n.title}</div>
                  {n.body && <div className="text-xs text-stone-600 mt-0.5 line-clamp-2">{n.body}</div>}
                  <div className="text-[11px] text-stone-400 mt-1">{new Date(n.created_at).toLocaleString()}</div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
