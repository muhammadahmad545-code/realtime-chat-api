/**
 * The stickers everybody has. The website draws them by these names, see
 * `src/components/StickerPack.tsx` there.
 */
export const PACK = [
  'hello',
  'thumbs-up',
  'love',
  'laughing',
  'thank-you',
  'sorry',
  'good-morning',
  'good-night',
  'party',
  'birthday',
  'crying',
  'angry',
  'shocked',
  'thinking',
  'sleepy',
  'cool',
  'tea-time',
  'on-my-way',
  'busy',
  'well-done',
  'fire',
  'prayer',
  'eid-mubarak',
  'cricket',
] as const;

export const isInPack = (sticker: string) =>
  (PACK as readonly string[]).includes(sticker);
