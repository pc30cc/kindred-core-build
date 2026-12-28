/** Widget → Shopping: each connected store whose products can be cards, and what its cart still needs. */
import { ArrowUpRight, Store } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { isolateBidi } from '@/lib/bidi';
import { storesApi, type StoreConnection } from '@/features/plugins/stores/api';
import { storeName } from '@/features/plugins/stores/storeState';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { SkeletonCard } from '@/components/common/Skeletons';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CART_SINCE, cardProblem, cartState, hasCards, PRICE_SINCE, priceWait, type CardStoreProvider } from './cartStores';
import { shopWords } from './words';

/** Under the key the stores' own pages read them: a change there is seen here. */
const useStores = (workspaceId: string) => useQuery({ queryKey: ['commerce-connections', workspaceId], queryFn: () => storesApi.list(workspaceId) });

/** At the switch of the product cards, whose words promise a price: a store whose cards have none yet. */
export function CardPriceNote({ workspaceId }: { workspaceId: string }) {
  const { t, locale } = useTranslation();
  const waits = useStores(workspaceId).data?.connections.map(priceWait).find((wait) => wait !== null);
  return waits ? <p data-shop-note="price" className="font-medium text-foreground">{shopWords(t, locale)(`stores.price.${waits}`, { version: PRICE_SINCE })}</p> : null;
}

export function ShopStores({ workspaceId, cartPlanned }: { workspaceId: string; cartPlanned: boolean }) {
  const { t, locale } = useTranslation();
  const w = shopWords(t, locale);
  const wsPath = useWorkspacePath();
  const read = useStores(workspaceId);
  if (!read.data) return read.isError ? <LoadFailed title={w('stores.loadFailed')} onRetry={read.refetch} /> : <SkeletonCard lines={2} />;
  const stores = read.data.connections.filter((store) => hasCards(store.provider_type));

  const says = (store: StoreConnection): string => {
    const problem = cardProblem(store);
    if (problem) return w(`stores.problems.${problem}`);
    const state = cartPlanned ? cartState(store) : null;
    if (!state) return '';
    return w(`stores.cart.${state}`, { version: CART_SINCE[store.provider_type as CardStoreProvider], check: t('plugins.stores.actions.check') });
  };

  return (
    <Card className="card-elevated" data-shop-stores>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Store className="h-4 w-4 text-primary" aria-hidden />{w('stores.title')}</CardTitle>
        {cartPlanned && stores.length > 0 && <CardDescription>{w('stores.description')}</CardDescription>}
      </CardHeader>
      <CardContent>
        {stores.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 basis-60 text-sm text-muted-foreground">{w('stores.none')}</p>
            <Button asChild variant="outline" size="sm" className="h-11 sm:h-9"><Link to={wsPath('/plugins')}>{w('stores.connect')}</Link></Button>
          </div>
        ) : (
          <ul className="space-y-2">
            {stores.map((store) => {
              const name = storeName(store);
              const waits = priceWait(store);
              return (
                <li key={store.id} data-shop-store={store.id} data-cards={cardProblem(store) ?? 'ready'} data-cart={cartPlanned ? cartState(store) : undefined} data-price={waits ?? undefined} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/70 p-3">
                  <div className="min-w-0 flex-1 basis-60 space-y-0.5">
                    <p className="truncate text-start text-sm font-medium"><bdi dir="auto" data-latin-digits="">{name}</bdi></p>
                    <p className="text-xs leading-relaxed text-muted-foreground">{says(store)}</p>
                    {waits && <p className="text-xs leading-relaxed text-muted-foreground">{w(`stores.price.${waits}`, { version: PRICE_SINCE })}</p>}
                  </div>
                  <Button asChild variant="ghost" size="sm" className="h-11 sm:h-8">
                    <Link to={wsPath(`/plugins/${store.provider_type}`)} aria-label={w('stores.openNamed', { name: isolateBidi(name) })}>
                      {w('stores.open')}<ArrowUpRight className="ms-1 h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />
                    </Link>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
