/**
 * Puts `text` on the clipboard and answers whether it is there. A browser may
 * refuse (no permission, a page without focus), and over plain HTTP there is
 * no clipboard at all: "copied" is said only after a true.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
