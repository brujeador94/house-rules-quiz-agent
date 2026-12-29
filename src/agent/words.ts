const COMMON_WORDS = new Set(
  'a an and any are at be by can do does for from get have how i if in is it me my no not of on or our the there to we what when where which who will with you your'.split(' '),
);

/** The words that say what a text is about. "Parking", "parked" and "park" count as one, "party" and "parties" too. */
export function topicWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => !COMMON_WORDS.has(word)).map((word) => word.replace(/ies$/, 'y').replace(/(?<=\p{L}{3})(?:ing|ed|es|s)$/u, '')));
}
