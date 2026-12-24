// Characters that take up no space or look like one, such as a zero-width space.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Z}\u2800]/gu;

/** Without spaces around it, and nothing at all when there is nothing to see in it. */
export const tidy = (text: string): string =>
  text.replace(INVISIBLE, '') ? text.trim() : '';
