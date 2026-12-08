import React, { Suspense } from 'react';
import type { Session } from '@supabase/supabase-js';
import { lazyWithRetry } from './lib/chunkRecovery';
import { useTranslation } from 'react-i18next';
import { BrowserRouter, Routes, Route, Link, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { RefreshCw } from 'lucide-react';
import { Toaster } from 'react-hot-toast';
import Auth from './components/Auth';
import ResetPassword from './components/ResetPassword';
import ErrorBoundary from './components/ErrorBoundary';
import LandingPage from './components/LandingPage';
import { supabase, handleSupabaseError, testConnection } from './lib/supabase';
import { toast } from './lib/toast';
import { reportError } from './lib/errorReporting';
import { retryOnNetworkError } from './lib/networkErrors';
import Navbar from './components/Navbar';
import { useModeratorStatus } from './hooks/useModeratorStatus';
import { useModuleRoles } from './core/access/useModuleRoles';
import { can } from './lib/permissions';
import { schedulePrefetchAllRoutes } from './lib/routePrefetch';

// Lazy-loaded: these pull in the heaviest dependencies (react-pdf/pdfjs-dist,
// recharts/@tremor/@visx, framer-motion-heavy pages) and previously shipped
// to every visitor — including anonymous landing-page traffic — regardless
// of whether they were ever used. Splitting them into their own chunks means
// they only download once a signed-in user actually opens that tab.
const LawsRepository = lazyWithRetry(() => import('./components/LawsRepository'));
const JudgmentsPage = lazyWithRetry(() => import('./components/JudgmentsPage'));
const CasesPage = lazyWithRetry(() => import('./components/CasesPage'));
const DashboardLayout = lazyWithRetry(() => import('./components/DashboardLayout'));
const AnalyticsPage = lazyWithRetry(() => import('./components/AnalyticsPage'));
const SubmissionForm = lazyWithRetry(() => import('./components/SubmissionForm'));
const BulkCaseUpload = lazyWithRetry(() => import('./components/forms/BulkCaseUpload'));
const ModerationPage = lazyWithRetry(() => import('./components/ModerationPage'));
const ModeratorAdminPanel = lazyWithRetry(() => import('./components/ModeratorAdminPanel'));
const AdminManagementPanel = lazyWithRetry(() => import('./components/AdminManagementPanel'));
const ResourcesPage = lazyWithRetry(() => import('./components/ResourcesPage'));
const SettingsPage = lazyWithRetry(() => import('./components/SettingsPage'));
const RapidResponseCasesPage = lazyWithRetry(() => import('./components/RapidResponseCasesPage'));
const ScorecardPage = lazyWithRetry(() => import('./scorecard/pages/ScorecardPage'));
const ScorecardAnalysisPage = lazyWithRetry(() => import('./scorecard/pages/AnalysisPage'));
const ScorecardCountryDetailPage = lazyWithRetry(() => import('./scorecard/pages/CountryDetailPage'));
const ScorecardEditorAdminPanel = lazyWithRetry(() => import('./scorecard/components/ScorecardEditorAdminPanel'));
const TermsOfUsePage = lazyWithRetry(() => import('./components/legal/TermsOfUsePage'));
const ModuleRolesAdminPanel = lazyWithRetry(() => import('./core/access/ModuleRolesAdminPanel'));
const AuditLogAdminPanel = lazyWithRetry(() => import('./core/audit/AuditLogAdminPanel'));
const CrossModuleReportPanel = lazyWithRetry(() => import('./core/reporting/CrossModuleReportPanel'));
const IndicatorsPage = lazyWithRetry(() => import('./core/indicators/IndicatorsPage'));
const SawaSawaApp = lazyWithRetry(() => import('./sawasawa/SawaSawaApp'));
const VerifyCertificatePage = lazyWithRetry(() => import('./sawasawa/VerifyCertificatePage'));
const PrivacyPolicyPage = lazyWithRetry(() => import('./components/legal/PrivacyPolicyPage'));

interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  is_moderator: boolean;
  role: string;
  profession: string | null;
  organization: string | null;
  phone_number: string | null;
}

// A thin animated bar across the very top of the viewport — a distinct,
// app-wide "something is loading" signal, separate from the in-panel
// spinners/skeletons used for individual data fetches.
const TabFallback = () => {
  const { t } = useTranslation('translation');
  return (
  <div className="fixed top-0 left-0 right-0 z-50 h-1 overflow-hidden bg-primary/15" role="status" aria-label={t('common.loading')}>
    <motion.div
      className="h-full w-1/3 rounded-full bg-primary"
      animate={{ x: ['-100%', '300%'] }}
      transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
    />
  </div>
  );
};

const PageUnavailable = ({ onBack }: { onBack: () => void }) => {
  const { t } = useTranslation('misc');
  return (
    <div role="alert" className="mx-auto mt-10 max-w-md rounded-lg border border-stone-200 bg-white p-6 text-center shadow-sm">
      <h2 className="text-lg font-semibold text-stone-900">{t('app.pageUnavailable')}</h2>
      <p className="mt-2 text-sm text-stone-600">{t('app.pageUnavailableDescription')}</p>
      <button
        onClick={onBack}
        className="mt-4 inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition hover:bg-primary-dark"
      >
        {t('app.backToDashboard')}
      </button>
    </div>
  );
};

const devLog = (...args: unknown[]) => {
  if (import.meta.env.DEV) console.log(...args);
};

function DashboardApp() {
  const { t } = useTranslation('misc');
  const [session, setSession] = React.useState<Session | null>(null);
  // Which panel the (unauthenticated) single-viewport landing page is
  // showing — driven by the top Navbar's landing links, not the URL, since
  // the landing page itself never navigates/scrolls.
  const [landingSection, setLandingSection] = React.useState('features');
  // Tab is derived from the URL (not local state) so tabs are deep-linkable
  // and browser back/forward work — e.g. /cases, /judgments, /moderation.
  const navigate = useNavigate();
  const location = useLocation();
  // /repropulse and /repropulse/<tab> are aliases for / and /<tab>, so the
  // module has its own URL space without breaking any existing link.
  const tabPath = location.pathname.replace(/^\/repropulse(?=\/|$)/, '').replace(/\/+$/, '') || '/';
  const activeTab = tabPath === '/' ? 'dashboard' : tabPath.slice(1);
  // Sawa Sawa Champions routes its own sub-pages (/sawasawa/cases, ...), so
  // every /sawasawa/* URL is one tab here.
  const tabKey = activeTab === 'sawasawa' || activeTab.startsWith('sawasawa/') ? 'sawasawa' : activeTab;
  const setActiveTab = React.useCallback(
    (tab: string) => navigate(tab === 'dashboard' ? '/' : `/${tab}`),
    [navigate]
  );
  const [showCaseForm, setShowCaseForm] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = React.useState<boolean | null>(null);
  const [retryCount, setRetryCount] = React.useState(0);
  const maxRetries = 3;
  
  const [dashboardStats, setDashboardStats] = React.useState({
    totalCases: 0,
    totalJudgments: 0
  });
  const [showAuthModal, setShowAuthModal] = React.useState(false);
  const [userProfile, setUserProfile] = React.useState<Profile | null>(null);
  const [authInitialMode, setAuthInitialMode] = React.useState<'signIn' | 'signUp'>('signIn');
  // Tracks whose session we've already set up, so a spurious re-notification
  // of the SAME user (see below) can be told apart from an actual new sign-in.
  const signedInUserId = React.useRef<string | null>(null);

  devLog('App render - connectionStatus:', connectionStatus);
  const retryBaseDelay = 1000; // Base delay in milliseconds
  const retryDelay = retryBaseDelay * Math.pow(2, retryCount); // Exponential backoff

  const { isModerator, isAdmin, isScorecardEditor, loading: moderatorLoading, error: moderatorError } = useModeratorStatus({ isConnected: connectionStatus === true });
  const moduleRoles = useModuleRoles(session?.user.id);
  devLog('App render - moderator status:', { isModerator, moderatorLoading, moderatorError });

  // Warm the lazy-loaded tab chunks in the background once signed in, so
  // switching tabs doesn't show a visible loading flash — see
  // src/lib/routePrefetch.ts. Nav-item hover prefetching (Navbar.tsx) covers
  // the case where a user clicks before this idle-time pass finishes.
  React.useEffect(() => {
    if (!session) return;
    return schedulePrefetchAllRoutes();
  }, [session]);

  // The sign-in screen must never show while a session exists. Several paths
  // open it on a suspected expired login (stale refresh token at start-up,
  // another tab refreshing), but a session can come back afterwards through
  // a silent refresh that never reached the code that hides it, leaving the
  // signed-in navbar above a sign-in form.
  React.useEffect(() => {
    if (session) setShowAuthModal(false);
  }, [session]);

  const checkConnection = React.useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      
      devLog('Checking Supabase connection...');
      const connectionResult = await testConnection();
      devLog('Connection check result:', connectionResult);
      
      if (!connectionResult.success) {
        // Check if this is an authentication error
        if (connectionResult.error && typeof connectionResult.error === 'object' && 
            'type' in connectionResult.error && connectionResult.error.type === 'auth') {
          devLog('Authentication error detected, signing out and showing auth modal');
          // Clear any existing session
          await supabase.auth.signOut();
          setSession(null);
          setUserProfile(null);
          setShowAuthModal(true);
          setAuthInitialMode('signIn');
          setConnectionStatus(true); // Connection is fine, just auth issue
          return;
        }
        
        throw new Error(connectionResult.error?.toString() || 'Unable to connect to the database');
      }
      
      setConnectionStatus(true);
      setRetryCount(0);
      devLog('Connection successful, status set to true');
      
    } catch (err) {
      console.error('Connection check failed:', err);
      setConnectionStatus(false);
      setError('Unable to connect to the database. Please check your internet connection and try again.');
      
      if (retryCount < maxRetries) {
        setTimeout(() => {
          setRetryCount(prev => prev + 1);
          checkConnection();
        }, retryDelay);
      }
    } finally {
      setLoading(false);
    }
  }, [retryCount]);

  React.useEffect(() => {
    devLog('Initial connection check effect running');
    checkConnection();
    // Intentionally run once, not on every `checkConnection` identity
    // change: checkConnection is a useCallback keyed on `retryCount`, so
    // depending on it here re-ran this effect on every retry IN ADDITION
    // to the retry's own internal setTimeout-driven recursive call —
    // firing two overlapping connection checks per retry instead of one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    devLog('Session check effect running, connectionStatus:', connectionStatus);
    if (!connectionStatus) return;

    supabase.auth.getSession().then(({ data: { session }, error }) => {
      // Handle refresh token errors
      if (error && (
        error.message?.includes('Invalid Refresh Token') ||
        error.message?.includes('refresh_token_not_found') ||
        error.code === 'refresh_token_not_found'
      )) {
        devLog('Invalid refresh token detected in session check, signing out...');
        supabase.auth.signOut();
        setSession(null);
        setUserProfile(null);
        setShowAuthModal(true);
        setAuthInitialMode('signIn');
        return;
      }
      
      devLog('Got session:', session ? 'exists' : 'null');
      setSession(session);
      if (session) {
        signedInUserId.current = session.user.id;
        fetchUserProfile(session.user.id);
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      devLog('Auth state changed, event:', event, 'new session:', session ? 'exists' : 'null');
      // Always keep the session object fresh (needed so subsequent API calls
      // use the refreshed access token), but only reset navigation/re-fetch
      // the profile on an actual sign-in.
      setSession(session);

      if (event === 'SIGNED_OUT' || !session) {
        signedInUserId.current = null;
        setUserProfile(null);
        // Start the next person who signs in on this browser from the
        // dashboard, not from whatever (possibly role-locked) tab the
        // previous user was on.
        if (event === 'SIGNED_OUT') setActiveTab('dashboard');
        return;
      }

      // The Supabase SDK fires 'SIGNED_IN' — not just 'TOKEN_REFRESHED' — every
      // time the browser tab regains focus/visibility and the existing session
      // is still valid (see GoTrueClient's _onVisibilityChanged/_recoverAndRefresh).
      // That's indistinguishable from a real sign-in by event name alone, so we
      // instead check whether this is the SAME user we already set up: if so,
      // it's just the SDK re-confirming an existing session, not a fresh
      // sign-in, and should not reset navigation or re-fetch the profile.
      if (event === 'SIGNED_IN' && signedInUserId.current === session.user.id) {
        return;
      }

      signedInUserId.current = session.user.id;

      if (event !== 'SIGNED_IN') {
        // TOKEN_REFRESHED, USER_UPDATED, etc. — session is already updated
        // above; nothing else should change under the user.
        return;
      }

      setShowAuthModal(false);
      // Deliberately no navigation here: the URL already holds the page the
      // user asked for (e.g. a /cases or /moderation link from an email),
      // so signing in takes them there instead of always to the dashboard.
      fetchUserProfile(session.user.id);
    });

    return () => subscription.unsubscribe();
  }, [connectionStatus]);

  const fetchUserProfile = async (userId: string) => {
    if (!connectionStatus) return;
    
    try {
      devLog('Fetching user profile for ID:', userId);
      const { data: existingProfile, error: fetchError } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();
      
      devLog('Profile query result:', existingProfile);
      devLog('Profile query error:', fetchError);
      
      if (fetchError) throw fetchError;
      
      if (!existingProfile) {
        // NOTE: moderator status is decided server-side by a Postgres
        // trigger on INSERT (see supabase/migrations/*_lock_is_moderator_column.sql),
        // based on a trusted allow-list. We no longer send `is_moderator`
        // from the client — any value we sent would be overridden anyway.
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const userOrganization = user.user_metadata?.organization || '';

          const { data: newProfile, error: upsertError } = await supabase
            .from('profiles')
            .upsert([{
              id: userId,
              email: user.email,
              full_name: user.user_metadata?.full_name || '',
              role: 'user',
              profession: user.user_metadata?.profession || '',
              organization: userOrganization,
              phone_number: user.user_metadata?.phone_number || ''
            }], {
              onConflict: 'id',
              ignoreDuplicates: false
            })
            .select()
            .maybeSingle();

          if (upsertError) throw upsertError;
          setUserProfile(newProfile);
        }
      } else {
        // Moderator status changes after signup (e.g. an admin promoting a
        // user) happen through a trusted server-side path, not here.
        setUserProfile(existingProfile);
      }
    } catch (error) {
      console.error('Error fetching user profile:', error);
      devLog('Error details:', JSON.stringify(error));
      setError(handleSupabaseError(error));
    }
  };

  React.useEffect(() => {
    if (!connectionStatus || !session) return;
    
    if (session) {
      // Changing tabs clears an earlier error banner, whichever tab is opened.
      setError(null);
    }

    // Only the dashboard shows these totals. They used to reload on every
    // tab change, so a dropped connection on, say, Rapid Response showed an
    // unrelated "stats failed to load" message and reported an error.
    if (activeTab !== 'dashboard') return;

    let cancelled = false;
    fetchDashboardStats(() => cancelled);
    return () => {
      cancelled = true;
    };
    // Keyed on the user's id, not the session object: that is replaced on
    // every token refresh, which doesn't change the totals.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, session?.user.id, connectionStatus]);

  /** `isCancelled` turns true once the user has left the dashboard. */
  const fetchDashboardStats = async (isCancelled: () => boolean) => {
    if (!connectionStatus) return;
    
    try {
      setLoading(true);

      const stats = await retryOnNetworkError(async () => {
        const [casesResult, judgmentsResult] = await Promise.all([
          supabase
            .from('cases')
            .select('*', { count: 'exact', head: true })
            .eq('moderation_status', 'approved'),
          supabase
            .from('judgments')
            .select('*', { count: 'exact', head: true }),
        ]);

        if (casesResult.error) throw casesResult.error;
        if (judgmentsResult.error) throw judgmentsResult.error;

        return {
          totalCases: casesResult.count || 0,
          totalJudgments: judgmentsResult.count || 0
        };
      });

      if (isCancelled()) return;
      setDashboardStats(stats);

    } catch (error) {
      // Nobody is looking at these totals any more.
      if (isCancelled()) return;

      // Deliberately does NOT call setError() here — that state gates the
      // entire renderContent() output (see the connectionStatus/error
      // branch further down), so a failure fetching two small summary
      // numbers was blanking the whole dashboard behind a generic error
      // banner instead of just showing degraded stats. This fetch's own
      // failure is scoped to the stats widget via `loading`/a toast only.
      console.error('Error fetching dashboard stats:', error);
      reportError(error, { context: 'DashboardApp.fetchDashboardStats', category: 'DATA' });
      toast.error(t('app.statsLoadFailed'));
    } finally {
      // Once cancelled, the next dashboard load owns the loading state.
      if (!isCancelled()) setLoading(false);
    }
  };

  const renderContent = () => {
    if (showAuthModal && !session) {
      return (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.5 }}
          className="flex-1 flex items-center justify-center bg-stone-100"
        >
          <Auth
            onSuccess={() => setShowAuthModal(false)}
            onBack={() => setShowAuthModal(false)} 
            initialMode={authInitialMode}
          />
        </motion.div>
      );
    }

    if (!session) {
      return (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.5 }}
          className="h-full flex flex-col"
        >
          <LandingPage
            activeTab={landingSection}
            onGetStarted={() => {
              setAuthInitialMode('signUp');
              setShowAuthModal(true);
            }}
          />
        </motion.div>
      );
    }

    return (
      <AnimatePresence mode="wait">
        <motion.div
          key={tabKey}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -20 }}
          transition={{ duration: 0.5 }}
        >
          <ErrorBoundary variant="section" name={`tab:${tabKey}`} resetKey={tabKey}>
          <Suspense fallback={<TabFallback />}>
          {(() => {
            // Shown for unknown URLs and for role-locked tabs the user can't
            // open — previously both rendered a blank page. Holds the loading
            // bar until roles are known so permitted users never see it flash.
            const unavailable = moderatorLoading || moduleRoles.loading ? <TabFallback /> : (
              <PageUnavailable onBack={() => setActiveTab('dashboard')} />
            );
            switch (tabKey) {
              case 'dashboard':
                return <DashboardLayout
                  stats={dashboardStats}
                  loading={loading}
                  error={error}
                  setActiveTab={setActiveTab}
                />;

              case 'analytics':
                return <AnalyticsPage isModerator={isModerator} />;

              case 'cases':
                return <CasesPage userProfile={userProfile} />;

              case 'rapid-response':
                return <RapidResponseCasesPage />;

              case 'submit-case':
                return (
                  <div className="max-w-3xl mx-auto px-4">
                    <h2 className="text-2xl font-semibold text-gray-900 mb-6">{t('app.submitCaseForReview')}</h2>
                    <SubmissionForm 
                      type="case"
                      onSuccess={() => setActiveTab('cases')}
                      onCancel={() => setActiveTab('cases')}
                    />
                  </div>
                );

              case 'submit-judgment':
                return (
                  <div className="max-w-3xl mx-auto px-4">
                    <h2 className="text-2xl font-semibold text-gray-900 mb-6">{t('app.submitJudgmentForReview')}</h2>
                    <SubmissionForm 
                      type="judgment"
                      onSuccess={() => setActiveTab('judgments')}
                      onCancel={() => setActiveTab('judgments')}
                    />
                  </div>
                );

              case 'bulk-upload-cases':
                return (
                  <div className="max-w-5xl mx-auto px-4">
                    <h2 className="text-2xl font-semibold text-gray-900 mb-6">{t('app.bulkUploadCases')}</h2>
                    <BulkCaseUpload onDone={() => setActiveTab('cases')} />
                  </div>
                );

              case 'moderation':
                return <ModerationPage />;

              case 'moderator-admin':
                return can({ isModerator, isAdmin }, 'moderator:grant') ? <ModeratorAdminPanel /> : unavailable;

              case 'admin-management':
                return can({ isModerator, isAdmin }, 'admin:grant') ? <AdminManagementPanel /> : unavailable;

              case 'scorecard':
                return isScorecardEditor ? <ScorecardPage /> : unavailable;

              case 'scorecard-editor-admin':
                return can({ isModerator, isAdmin }, 'scorecard-editor:grant') ? <ScorecardEditorAdminPanel /> : unavailable;

              case 'module-roles':
                return isAdmin ? <ModuleRolesAdminPanel /> : unavailable;

              case 'audit-log':
                return isAdmin ? <AuditLogAdminPanel /> : unavailable;

              case 'cross-module-report':
                return isAdmin ? <CrossModuleReportPanel /> : unavailable;

              case 'indicators':
                return <IndicatorsPage />;

              case 'sawasawa':
                // Every signed-in user may open it: people without a Sawa Sawa
                // role only see the join request page, and the database
                // decides what each role can read.
                return moduleRoles.loading ? <TabFallback /> : (
                  <SawaSawaApp userId={session.user.id} grants={moduleRoles.grants} />
                );

              case 'laws':
                return <LawsRepository />;

              case 'judgments':
                return <JudgmentsPage />;
                
              case 'resources':
                return <ResourcesPage />;
                
              case 'settings':
                return <SettingsPage />;

              case 'upload-case':
                return (
                  <div className="space-y-6 px-4">
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                      <div>
                        <h2 className="text-2xl font-semibold text-gray-900">{t('app.uploadCase')}</h2>
                      </div>
                      <button
                        onClick={() => setShowCaseForm(true)}
                        className="px-4 py-2 text-sm font-medium text-white bg-primary rounded-md hover:bg-primary-dark focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary"
                      >
                        {t('app.addNewCase')}
                      </button>
                    </div>

                    {showCaseForm && (
                      <div className="bg-white p-6 rounded-lg shadow-md">
                        <h3 className="text-xl font-semibold mb-6">
                          {t('app.addNewCase')}
                        </h3>
                        <SubmissionForm
                          type="case"
                          isDirectUpload={true}
                          onSuccess={() => setShowCaseForm(false)}
                          onCancel={() => setShowCaseForm(false)}
                        />
                      </div>
                    )}
                  </div>
                );

              default:
                return unavailable;
            }
          })()}
          </Suspense>
          </ErrorBoundary>
        </motion.div>
      </AnimatePresence>
    );
  };

  return (
    <div className="flex flex-col h-screen bg-stone-100">
      <Navbar
        isAuthenticated={!!session}
        isLandingPage={!session && !showAuthModal}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        activeLandingSection={landingSection}
        onLandingSectionChange={setLandingSection}
        isModerator={isModerator}
        isAdmin={isAdmin}
        isScorecardEditor={isScorecardEditor}
        modules={moduleRoles.modules}
        userId={session?.user.id}
        userProfile={userProfile}
        onSignInClick={() => {
          setAuthInitialMode('signIn');
          setShowAuthModal(true);
        }}
      />
      <div
        className={
          !session && !showAuthModal
            ? 'flex-1 min-h-0 overflow-y-auto bg-stone-100 flex flex-col'
            : 'flex-1 overflow-x-hidden overflow-y-auto bg-stone-100 p-4 md:p-6'
        }
      >
          {connectionStatus === false ? (
            <div className="bg-danger-light border border-danger/30 text-danger-dark px-4 py-3 rounded relative" role="alert">
              <div className="flex items-center">
                <div className="flex-1">
                  <strong className="font-bold">{t('app.connectionError')} </strong>
                  <span className="block sm:inline">{t('app.connectionErrorDescription')}</span>
                </div>
                <button
                  onClick={checkConnection}
                  className="ml-4 inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-danger hover:bg-danger-dark focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-danger"
                >
                  <RefreshCw className="w-4 h-4 mr-2" />
                  {t('app.retryConnection')}
                </button>
              </div>
              {retryCount > 0 && retryCount < maxRetries && (
                <p className="mt-2 text-sm">
                  {t('app.retryingConnection', { count: retryCount, max: maxRetries })}
                </p>
              )}
            </div>
          ) : error ? (
            <div className="bg-danger-light border border-danger/30 text-danger-dark px-4 py-3 rounded relative" role="alert">
              <strong className="font-bold">{t('app.error')} </strong>
              <span className="block sm:inline">{error}</span>
            </div>
          ) : (
            renderContent()
          )}
      </div>
      {session && (
        <footer className="flex-shrink-0 border-t border-stone-200 bg-white px-4 py-2 text-xs text-stone-500 flex items-center justify-center gap-4">
          <span>© {new Date().getFullYear()} Afya na Haki</span>
          <Link to="/terms-of-use" className="hover:text-primary">Terms of Use</Link>
          <Link to="/privacy-policy" className="hover:text-primary">Privacy Policy</Link>
        </footer>
      )}
    </div>
  );
}

// Rendered once, above the router: react-hot-toast's <Toaster> is a
// portal, not route content, so it must not live inside DashboardApp —
// it previously did, which meant toast.success()/toast.error() calls
// anywhere on the /reset-password route (a sibling route, not a child of
// DashboardApp) had no <Toaster> mounted to render into and silently did
// nothing. This is the single shared toast portal for every route.
const AppToaster = () => (
  <Toaster
    position="top-right"
    toastOptions={{
      duration: 4000,
      style: {
        background: '#fff',
        color: '#524A3C', // stone-700
        boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)',
        border: '1px solid #E7E3DB', // stone-200
        borderRadius: '0.5rem',
        padding: '16px',
        cursor: 'pointer',
      },
      success: {
        iconTheme: {
          primary: '#9C1D20', // primary
          secondary: '#fff',
        },
        style: {
          borderLeft: '4px solid #15803D', // success
        },
      },
      error: {
        iconTheme: {
          primary: '#DC2626', // danger
          secondary: '#fff',
        },
        style: {
          borderLeft: '4px solid #DC2626', // danger
        },
      },
    }}
  />
);

export default function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route
            path="/scorecard/analysis"
            element={
              <ErrorBoundary variant="section" name="ScorecardAnalysisPage">
                <Suspense fallback={<TabFallback />}>
                <ScorecardAnalysisPage />
              </Suspense>
              </ErrorBoundary>
            }
          />
          <Route
            path="/scorecard/analysis/country/:countryId"
            element={
              <ErrorBoundary variant="section" name="ScorecardCountryDetailPage">
                <Suspense fallback={<TabFallback />}>
                <ScorecardCountryDetailPage />
              </Suspense>
              </ErrorBoundary>
            }
          />
          <Route
            path="/sawasawa/verify/:code"
            element={
              <ErrorBoundary variant="section" name="VerifyCertificatePage">
                <Suspense fallback={<TabFallback />}>
                <VerifyCertificatePage />
              </Suspense>
              </ErrorBoundary>
            }
          />
          <Route
            path="/terms-of-use"
            element={
              <ErrorBoundary variant="section" name="TermsOfUsePage">
                <Suspense fallback={<TabFallback />}>
                <TermsOfUsePage />
              </Suspense>
              </ErrorBoundary>
            }
          />
          <Route
            path="/privacy-policy"
            element={
              <ErrorBoundary variant="section" name="PrivacyPolicyPage">
                <Suspense fallback={<TabFallback />}>
                <PrivacyPolicyPage />
              </Suspense>
              </ErrorBoundary>
            }
          />
          <Route path="*" element={<DashboardApp />} />
        </Routes>
      </BrowserRouter>
      <AppToaster />
    </ErrorBoundary>
  );
}