/** The workspace's guided flows, as what may start one is given them. */
import type { FlowSummary } from '@/lib/widget-flows-api';

export type FlowChoiceOption = Pick<FlowSummary, 'id' | 'name' | 'status'>;

/** The workspace's flows for what may start one; without the plan only what is chosen already is shown. */
export interface FlowOffer {
  /** Undefined while they are read. */
  flows: readonly FlowChoiceOption[] | undefined;
  planned: boolean;
}
/** Something new can start one: there is a flow, and the plan has them. */
export const flowsOffered = (offer: FlowOffer | undefined): offer is FlowOffer & { flows: readonly FlowChoiceOption[] } => !!offer?.planned && !!offer.flows?.length;

/** The one a newly chosen "start a guided flow" begins with: a live one, else the first; '' while there is none. */
export const firstFlow = (offer: FlowOffer | undefined): string => (offer?.flows?.find((f) => f.status === 'live') ?? offer?.flows?.[0])?.id ?? '';
