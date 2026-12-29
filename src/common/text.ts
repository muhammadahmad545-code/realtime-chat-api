// Characters that take up no space or look like one, such as a zero-width space.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Z}\u2800]/gu;

/** Without spaces around it, and nothing at all when there is nothing to see in it. */
export const tidy = (text: string): string =>
  text.replace(INVISIBLE, '') ? text.trim() : '';

/** Without it two names look the same. */
const HIDDEN = [
  /[\u00AD\u115F\u1160\u180E\u200B\u200E\u200F\u2060-\u2065\u3164\uFEFF\uFFA0]+/gu,
  // Emoji and languages such as Urdu need these, but not next to a Latin letter or at an end.
  /(?<=^|[\p{Script=Latin}\p{N}\p{P}\s])(?:\u200C|\u200D|[\uFE00-\uFE0E])+/gu,
  /(?:\u200C|\u200D)+(?=$|[\p{Script=Latin}\p{N}\p{P}\s])/gu,
];
const showAll = (text: string) =>
  HIDDEN.reduce((shown, hidden) => shown.replace(hidden, ''), text);

/** The same without line breaks, or characters that hide or turn text around. */
export const oneLine = (text: string): string =>
  tidy(
    showAll(text.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, ' ')).replace(
      /\s+/g,
      ' ',
    ),
  );
