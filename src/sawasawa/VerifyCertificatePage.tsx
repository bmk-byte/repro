// Public certificate check: /sawasawa/verify/:code. Shows name, training,
// status and date only (ssc_verify_certificate), to anyone with the code.
import React from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BadgeCheck, XCircle } from 'lucide-react';
import { Card, LoadingState } from '../components/ui';
import { verifyCertificate } from './data/api';
import './i18n';

export default function VerifyCertificatePage() {
  const { code = '' } = useParams();
  const { t, i18n } = useTranslation('sawasawa');
  const [state, setState] = React.useState<'loading' | 'invalid' | Awaited<ReturnType<typeof verifyCertificate>>>('loading');

  React.useEffect(() => {
    let cancelled = false;
    if (!/^[0-9A-Fa-f]{12}$/.test(code)) {
      setState('invalid');
      return;
    }
    verifyCertificate(code)
      .then((r) => !cancelled && setState(r ?? 'invalid'))
      .catch(() => !cancelled && setState('invalid'));
    return () => {
      cancelled = true;
    };
  }, [code]);

  return (
    <main className="min-h-screen bg-stone-50 flex items-center justify-center p-4">
      <Card className="max-w-md w-full text-center">
        <h1 className="text-lg font-semibold mb-4">{t('certificate.checkTitle')}</h1>
        {state === 'loading' && <LoadingState />}
        {state === 'invalid' && (
          <div className="text-danger flex flex-col items-center gap-2"><XCircle className="h-10 w-10" />{t('certificate.notFound')}</div>
        )}
        {state && typeof state === 'object' && (
          <div className="flex flex-col items-center gap-2">
            {state.status === 'certified'
              ? <BadgeCheck className="h-10 w-10 text-success" />
              : <XCircle className="h-10 w-10 text-stone-400" />}
            <p className="text-xl font-medium">{state.full_name}</p>
            <p className="text-stone-600">{state.cycle_title}</p>
            <p className="text-sm">{t(`certStatus.${state.status}`)}{state.certified_at ? ` · ${new Date(state.certified_at).toLocaleDateString(i18n.language)}` : ''}</p>
          </div>
        )}
      </Card>
    </main>
  );
}
