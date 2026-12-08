// Reference lists that field forms need even with no connection: the last
// copy fetched online is kept (idbStore.ts cache) and used when the network
// is down. Lists only, never case data; cleared on sign-out.

import { isNetworkError } from '../../lib/networkErrors';
import { cacheGet, cachePut } from './idbStore';

export async function cachedList<T>(userId: string, key: string, load: () => Promise<T>): Promise<T> {
  try {
    const value = await load();
    void cachePut(userId, key, value);
    return value;
  } catch (err) {
    if (isNetworkError(err)) {
      const hit = await cacheGet<T>(userId, key);
      if (hit !== null) return hit;
    }
    throw err;
  }
}
