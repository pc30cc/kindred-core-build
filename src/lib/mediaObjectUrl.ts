/**
 * Authenticated media source resolver.
 *
 * On the WEB nothing changes: the browser sends the HttpOnly session cookie
 * with `<img src>` / `<video src>` requests, so the proxy URL is used as-is.
 *
 * Inside the NATIVE shell there is no cookie — auth is a Bearer token from the
 * Keychain — and a raw `src` attribute cannot carry a header, so media used to
 * silently 401 and render as "file" placeholders. There we fetch the bytes
 * through `authFetch` once and hand the element a blob: URL instead.
 */
import { useEffect, useState } from 'react';
import { authFetch } from './authFetch';
import { isNativePlatform } from './native';

export function useAuthedMediaSrc(url: string): { src: string | null; failed: boolean } {
  const native = isNativePlatform();
  const [src, setSrc] = useState<string | null>(native ? null : url);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!native) {
      setSrc(url);
      setFailed(false);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setSrc(null);
    setFailed(false);

    authFetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, native]);

  return { src, failed };
}

function saveAs(href: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  a.click();
}

/**
 * Download/open an attachment through the authenticated transport; false when
 * the server does not give it.
 *
 * On the web the browser downloads it itself, so it is asked for first (its
 * first byte): the API is another origin, and an error answer to the link
 * would open in place of the panel.
 */
export async function openAuthedAttachment(url: string, fileName: string): Promise<boolean> {
  try {
    if (!isNativePlatform()) {
      const probe = await authFetch(url, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' });
      void probe.body?.cancel().catch(() => {});
      if (!probe.ok) return false;
      saveAs(url, fileName);
      return true;
    }
    const res = await authFetch(url);
    if (!res.ok) return false;
    const objectUrl = URL.createObjectURL(await res.blob());
    saveAs(objectUrl, fileName);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    return true;
  } catch {
    return false;
  }
}
