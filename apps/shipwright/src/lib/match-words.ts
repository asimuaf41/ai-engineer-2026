// The search rule of the command menus. cmdk's default fuzzy match is very loose: typing "stripe" also finds titles that merely
// contain s-t-r-i-p-e in order. Here every typed word must appear in the item's value or keywords.
export function matchWords(value: string, search: string, keywords?: string[]): number {
  const haystack = `${value} ${keywords?.join(" ") ?? ""}`.toLowerCase();
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => haystack.includes(word)) ? 1 : 0;
}
