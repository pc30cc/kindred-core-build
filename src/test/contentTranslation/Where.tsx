import { useLocation } from 'react-router-dom';

/** The address the page is at, for a test to read. */
export function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}
