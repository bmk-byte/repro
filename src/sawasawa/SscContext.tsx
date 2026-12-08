import React from 'react';
import type { ModuleRoleGrant } from '../core/access/moduleRoles';
import { sscAccess, type SscAccess } from './access';
import { listDistricts, listOrganisations, myChampion } from './data/api';
import type { Champion, District, Organisation } from './data/types';
import { reportError } from '../lib/errorReporting';
import { cachedList } from './offline/cached';

export interface SscContextValue {
  userId: string;
  access: SscAccess;
  /** The signed-in user's champion record, if they are an SSC. */
  champion: Champion | null;
  organisations: Organisation[];
  districts: District[];
  orgName: (id: string | null | undefined) => string;
  districtName: (id: string | null | undefined) => string;
  refreshChampion: () => void;
}

const Ctx = React.createContext<SscContextValue | null>(null);

export function SscProvider({ userId, grants, children }: { userId: string; grants: ModuleRoleGrant[]; children: React.ReactNode }) {
  const access = React.useMemo(() => sscAccess(grants), [grants]);
  const [champion, setChampion] = React.useState<Champion | null>(null);
  const [organisations, setOrganisations] = React.useState<Organisation[]>([]);
  const [districts, setDistricts] = React.useState<District[]>([]);
  const [tick, setTick] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    Promise.all([cachedList(userId, 'organisations', listOrganisations), cachedList(userId, 'districts', listDistricts)])
      .then(([o, d]) => {
        if (!cancelled) {
          setOrganisations(o);
          setDistricts(d);
        }
      })
      .catch((err) => reportError(err, { context: 'sawasawa:reference' }));
    return () => {
      cancelled = true;
    };
  }, [userId]);

  React.useEffect(() => {
    let cancelled = false;
    cachedList(userId, 'champion', () => myChampion(userId))
      .then((c) => !cancelled && setChampion(c))
      .catch((err) => reportError(err, { context: 'sawasawa:champion' }));
    return () => {
      cancelled = true;
    };
  }, [userId, tick]);

  const value = React.useMemo<SscContextValue>(() => {
    const orgs = new Map(organisations.map((o) => [o.id, o.short_name || o.name]));
    const dists = new Map(districts.map((d) => [d.id, d.name]));
    return {
      userId,
      access,
      champion,
      organisations,
      districts,
      orgName: (id) => (id ? orgs.get(id) ?? '—' : '—'),
      districtName: (id) => (id ? dists.get(id) ?? '—' : '—'),
      refreshChampion: () => setTick((n) => n + 1),
    };
  }, [userId, access, champion, organisations, districts]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSsc(): SscContextValue {
  const v = React.useContext(Ctx);
  if (!v) throw new Error('useSsc outside SscProvider');
  return v;
}
