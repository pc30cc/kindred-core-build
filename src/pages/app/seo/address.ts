/**
 * Props of an element that shows an address: it reads left to right and keeps
 * its Latin digits in every language. They go on the element that cuts the
 * text, so a long address loses its end and not its host.
 */
export const ADDRESS = { dir: 'ltr', 'data-latin-digits': '' } as const;
