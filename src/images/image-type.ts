export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/**
 * Works out the picture type from the file's first bytes. The name and type sent by
 * the browser are ignored because anyone can fake them.
 */
export function detectImageType(data: Buffer): ImageType | null {
  const text = (start: number, end: number) =>
    data.toString('latin1', start, end);

  if (data.length < 12) return null;
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (text(0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return 'image/gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export type SoundType = 'audio/webm' | 'audio/mp4' | 'audio/ogg';

/** The same for the kinds of sound that browsers record. */
export function detectSoundType(data: Buffer): SoundType | null {
  const text = (start: number, end: number) =>
    data.toString('latin1', start, end);

  if (data.length < 12) return null;
  if (text(0, 4) === '\x1a\x45\xdf\xa3') return 'audio/webm';
  if (text(4, 8) === 'ftyp') return 'audio/mp4';
  if (text(0, 4) === 'OggS') return 'audio/ogg';
  return null;
}
