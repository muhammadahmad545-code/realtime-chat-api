// Characters that take up no space or look like one, such as a zero-width space.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Z}\u2800]/gu;

/** Without spaces around it, and nothing at all when there is nothing to see in it. */
export const tidy = (text: string): string =>
  text.replace(INVISIBLE, '') ? text.trim() : '';

/** The same without line breaks, or invisible characters that turn text around. */
export const oneLine = (text: string): string =>
  tidy(
    text
      .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, ' ')
      .replace(/\s+/g, ' '),
  );
