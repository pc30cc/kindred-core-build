/**
 * The stores of one plugin that are connected to a workspace.
 *
 * A shop is connected from its own admin, so the page finds out by looking: a
 * read of our own server every few seconds, only until the store is there and
 * its first copy of the products is finished. OpenCart is never polled: its
 * page looks again when it is opened, returned to, or asked.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { storesApi, type StoreConnection, type StoreConnections, type StoreProvider } from './api';
import { isUnderWay, storeProblem } from './storeState';

const LOOK_AGAIN_MS = 10_000;

const storesOf = (provider: StoreProvider, answer: StoreConnections | undefined): StoreConnection[] =>
  (answer?.connections ?? []).filter((store) => store.provider_type === provider);

function lookAgainIn(provider: StoreProvider, answer: StoreConnections | undefined): number | false {
  if (provider === 'opencart' || !answer || answer.entitled === false) return false;
  const stores = storesOf(provider, answer);
  return stores.length === 0 || stores.some(isUnderWay) ? LOOK_AGAIN_MS : false;
}

export function useStores(workspaceId: string, provider: StoreProvider, onChanged?: () => Promise<void>) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['commerce-connections', workspaceId],
    queryFn: () => storesApi.list(workspaceId),
    enabled: !!workspaceId,
    refetchInterval: (current) => lookAgainIn(provider, current.state.data),
  });
  const { data } = query;
  const stores = storesOf(provider, data);

  // Connected, broken or disconnected from the shop's side while the page is
  // open: the header and the menus follow.
  const state = data ? stores.map((store) => `${store.id}:${store.health}:${storeProblem(store)}:${!!store.paused}`).join() : null;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (state === null) return;
    if (seen.current !== null && seen.current !== state) void onChanged?.();
    seen.current = state;
  }, [state, onChanged]);

  /** Everything that shows these stores is read again; resolves once it has been. */
  const refresh = useCallback(
    () => (onChanged ? onChanged() : client.invalidateQueries({ queryKey: ['commerce-connections', workspaceId] })),
    [client, onChanged, workspaceId],
  );

  return {
    stores,
    entitled: data?.entitled !== false,
    features: data?.features ?? { orders: true, customer_history: true },
    loaded: !!data,
    failed: query.isError && !data,
    looking: query.isFetching,
    look: () => void query.refetch(),
    refresh,
  };
}
