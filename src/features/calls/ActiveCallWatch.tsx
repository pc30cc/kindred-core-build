/**
 * Tells a page which conversation the operator's call belongs to (null
 * without one), whether or not its card is on screen. A component of its own,
 * so the page is not drawn again with every change inside the call.
 */
import { useEffect } from 'react';
import { useOperatorCallOptional } from './OperatorCallContext';

export function ActiveCallWatch({ onChange }: { onChange: (conversationId: string | null) => void }) {
  const surface = useOperatorCallOptional()?.surface;
  const conversationId = surface && surface.phase !== 'idle' ? surface.conversationId : null;
  useEffect(() => { onChange(conversationId); }, [conversationId, onChange]);
  return null;
}
