import { useTranslation } from 'react-i18next';
import { Users } from 'lucide-react';
import { Card, EmptyState } from '../components/ui';

/** Placeholder until the Sawa Sawa Champions screens arrive (Phase 2). */
export default function SawaSawaHome() {
  const { t } = useTranslation('core');
  return (
    <div className="max-w-3xl mx-auto px-4">
      <Card>
        <EmptyState icon={<Users className="h-10 w-10" />} title={t('sawasawa.title')} description={t('sawasawa.comingSoon')} />
      </Card>
    </div>
  );
}
