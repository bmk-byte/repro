// Sawa Sawa Champions module: layout and routes under /sawasawa/*.
// Mounted by App.tsx for signed-in users; people without a Sawa Sawa role
// see the "ask to join" page. Every screen relies on the database for access:
// the menu below only hides what someone could not open anyway.

import React, { Suspense } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ModuleRoleGrant } from '../core/access/moduleRoles';
import { LoadingState } from '../components/ui';
import { lazyWithRetry } from '../lib/chunkRecovery';
import { SscProvider, useSsc } from './SscContext';
import { registerSawasawaPwa } from './pwa';
import { SyncProvider, SyncStatusBar } from './offline/SyncContext';
import './i18n';

const HomePage = lazyWithRetry(() => import('./pages/HomePage'));
const CasesPage = lazyWithRetry(() => import('./pages/cases/CasesPage'));
const CaseForm = lazyWithRetry(() => import('./pages/cases/CaseForm'));
const CaseDetail = lazyWithRetry(() => import('./pages/cases/CaseDetail'));
const EngagementPage = lazyWithRetry(() => import('./pages/engagement/EngagementPage'));
const SessionForm = lazyWithRetry(() => import('./pages/engagement/SessionForm'));
const MeetingForm = lazyWithRetry(() => import('./pages/engagement/MeetingForm'));
const SurveyForm = lazyWithRetry(() => import('./pages/engagement/SurveyForm'));
const TrainingPage = lazyWithRetry(() => import('./pages/training/TrainingPage'));
const CycleDetail = lazyWithRetry(() => import('./pages/training/CycleDetail'));
const ChampionsPage = lazyWithRetry(() => import('./pages/ChampionsPage'));
const ProvidersPage = lazyWithRetry(() => import('./pages/ProvidersPage'));
const SustainabilityPage = lazyWithRetry(() => import('./pages/SustainabilityPage'));
const PlansPage = lazyWithRetry(() => import('./pages/PlansPage'));
const WorkplanPage = lazyWithRetry(() => import('./pages/WorkplanPage'));
const RegistrationsPage = lazyWithRetry(() => import('./pages/RegistrationsPage'));
const JoinPage = lazyWithRetry(() => import('./pages/JoinPage'));
const DashboardPage = lazyWithRetry(() => import('./pages/DashboardPage'));
const ExportsPage = lazyWithRetry(() => import('./pages/ExportsPage'));
const SettingsPage = lazyWithRetry(() => import('./pages/SettingsPage'));
const SyncConflictsPage = lazyWithRetry(() => import('./pages/SyncConflictsPage'));
const KeyRotationPage = lazyWithRetry(() => import('./pages/KeyRotationPage'));

// The forms that work offline. Fetched once while online so the service
// worker has them when the connection drops.
const OFFLINE_FORMS = [
  () => import('./pages/engagement/EngagementPage'),
  () => import('./pages/engagement/SessionForm'),
  () => import('./pages/engagement/MeetingForm'),
  () => import('./pages/engagement/SurveyForm'),
  () => import('./pages/training/CycleDetail'),
];

function ModuleNav() {
  const { t } = useTranslation('sawasawa');
  const { access } = useSsc();
  const items: { to: string; label: string; show: boolean }[] = [
    { to: '/sawasawa', label: t('nav.home'), show: true },
    { to: '/sawasawa/cases', label: t('nav.cases'), show: access.canSeeCases },
    { to: '/sawasawa/engagement', label: t('nav.engagement'), show: access.canRecordField || access.isCoordinator || access.isProgrammeOfficer },
    { to: '/sawasawa/training', label: t('nav.training'), show: access.canSeeTraining },
    { to: '/sawasawa/champions', label: t('nav.champions'), show: access.supervisedOrgs.length > 0 || access.isCoordinator || access.isProgrammeOfficer },
    { to: '/sawasawa/sustainability', label: t('nav.sustainability'), show: access.canSeeSustainability },
    { to: '/sawasawa/plans', label: t('nav.plans'), show: access.canSeePlans },
    { to: '/sawasawa/workplan', label: t('nav.workplan'), show: access.isCoordinator || access.isProgrammeOfficer || access.fieldOrgs.length > 0 },
    { to: '/sawasawa/dashboard', label: t('nav.dashboard'), show: access.canSeeIndicators },
    { to: '/sawasawa/exports', label: t('nav.exports'), show: access.isCoordinator || access.isMeOfficer || access.supervisedOrgs.length > 0 },
    { to: '/sawasawa/providers', label: t('nav.providers'), show: access.canSeeCases },
    { to: '/sawasawa/registrations', label: t('nav.registrations'), show: access.canReviewRegistrations },
    { to: '/sawasawa/settings', label: t('nav.settings'), show: access.canManageSettings },
    { to: '/sawasawa/conflicts', label: t('nav.conflicts'), show: access.isCoordinator || access.supervisedOrgs.length > 0 },
  ];
  return (
    <nav aria-label={t('nav.label')} className="mb-5 -mx-4 px-4 overflow-x-auto">
      <ul className="flex gap-1 min-w-max border-b border-stone-200">
        {items.filter((i) => i.show).map((i) => (
          <li key={i.to}>
            <NavLink
              to={i.to}
              end={i.to === '/sawasawa'}
              className={({ isActive }) =>
                `block px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${isActive ? 'border-primary text-primary font-medium' : 'border-transparent text-stone-600 hover:text-stone-900'}`
              }
            >
              {i.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function ModuleRoutes() {
  const { access } = useSsc();
  const guard = (allowed: boolean, el: React.ReactNode) => (allowed ? el : <Navigate to="/sawasawa" replace />);
  // Platform admins may reach key rotation without a Sawa Sawa role.
  const keyRotation = <Route path="/sawasawa/key-rotation" element={guard(access.isPlatformAdmin, <KeyRotationPage />)} />;
  if (!access.isMember) {
    return (
      <Routes>
        {keyRotation}
        <Route path="*" element={<JoinPage />} />
      </Routes>
    );
  }
  return (
    <Routes>
      <Route path="/sawasawa" element={<HomePage />} />
      <Route path="/sawasawa/cases" element={guard(access.canSeeCases, <CasesPage />)} />
      <Route path="/sawasawa/cases/new" element={guard(access.canRecordField, <CaseForm />)} />
      <Route path="/sawasawa/cases/:id" element={guard(access.canSeeCases, <CaseDetail />)} />
      <Route path="/sawasawa/engagement" element={<EngagementPage />} />
      <Route path="/sawasawa/engagement/sessions/new" element={guard(access.canRecordField, <SessionForm />)} />
      <Route path="/sawasawa/engagement/meetings/new" element={guard(access.canRecordField, <MeetingForm />)} />
      <Route path="/sawasawa/engagement/surveys/new" element={guard(access.canRecordField, <SurveyForm />)} />
      <Route path="/sawasawa/training" element={guard(access.canSeeTraining, <TrainingPage />)} />
      <Route path="/sawasawa/training/:id" element={guard(access.canSeeTraining, <CycleDetail />)} />
      <Route path="/sawasawa/champions" element={<ChampionsPage />} />
      <Route path="/sawasawa/providers" element={guard(access.canSeeCases, <ProvidersPage />)} />
      <Route path="/sawasawa/sustainability" element={guard(access.canSeeSustainability, <SustainabilityPage />)} />
      <Route path="/sawasawa/plans" element={guard(access.canSeePlans, <PlansPage />)} />
      <Route path="/sawasawa/workplan" element={<WorkplanPage />} />
      <Route path="/sawasawa/registrations" element={guard(access.canReviewRegistrations, <RegistrationsPage />)} />
      <Route path="/sawasawa/join" element={<JoinPage />} />
      <Route path="/sawasawa/dashboard" element={<DashboardPage />} />
      <Route path="/sawasawa/exports" element={<ExportsPage />} />
      <Route path="/sawasawa/settings" element={guard(access.canManageSettings, <SettingsPage />)} />
      {keyRotation}
      <Route path="/sawasawa/conflicts" element={guard(access.isCoordinator || access.supervisedOrgs.length > 0, <SyncConflictsPage />)} />
      <Route path="*" element={<Navigate to="/sawasawa" replace />} />
    </Routes>
  );
}

export default function SawaSawaApp({ userId, grants }: { userId: string; grants: ModuleRoleGrant[] }) {
  const { t } = useTranslation('sawasawa');
  const member = grants.some((g) => g.module === 'sawasawa');
  React.useEffect(() => registerSawasawaPwa(), []);
  React.useEffect(() => {
    if (!member || !navigator.onLine) return;
    const timer = window.setTimeout(() => OFFLINE_FORMS.forEach((load) => void load().catch(() => {})), 3000);
    return () => window.clearTimeout(timer);
  }, [member]);
  return (
    <SscProvider userId={userId} grants={grants}>
      <SyncProvider userId={userId}>
        <div className="max-w-6xl mx-auto px-4">
          <h1 className="text-2xl font-semibold text-stone-900 mb-3">{t('title')}</h1>
          {member && <ModuleNav />}
          {member && <SyncStatusBar userId={userId} />}
          <Suspense fallback={<LoadingState />}>
            <ModuleRoutes />
          </Suspense>
        </div>
      </SyncProvider>
    </SscProvider>
  );
}
