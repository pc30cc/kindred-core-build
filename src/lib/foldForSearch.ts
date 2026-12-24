/** Lower case, no accents, Persian/Arabic letter forms unified: "Türkiye" ≈ "turkiye", "ي" ≈ "ی". */
export function foldForSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ı/g, 'i')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[‌‏‎]/g, '')
    .toLowerCase()
    .trim();
}
