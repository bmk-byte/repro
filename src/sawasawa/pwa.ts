// Installable Sawa Sawa (brief §2.9): a web manifest and a service worker
// scoped to /sawasawa only, so the rest of the site behaves exactly as
// before. The worker caches the app shell and static assets so the module
// opens on a weak connection; it never caches API responses (Supabase is
// another origin and is left alone), so no case data is stored by it.

let registered = false;

export function registerSawasawaPwa() {
  if (registered || typeof window === 'undefined') return;
  registered = true;

  if (!document.querySelector('link[rel="manifest"][data-sawasawa]')) {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/sawasawa.webmanifest';
    link.dataset.sawasawa = 'true';
    document.head.appendChild(link);
  }

  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sawasawa-sw.js', { scope: '/sawasawa' }).catch(() => {
    // Installing is a convenience; the module works without it.
  });
}
