import { BadRequestException } from '@nestjs/common';
import type { Types } from 'mongoose';

/** One message, or all up to one: ids start with the time. */
export type WhichMessages = Types.ObjectId | { $lte: Types.ObjectId };

/** True when MongoDB refused a write because a unique value already exists. */
export const isDuplicateKey = (error: unknown) => hasCode(error, 11000);

/** Finds what someone typed as plain text, so ".*" is not a pattern. */
export function containsText(text: string): RegExp {
  // MongoDB does not accept a pattern with this character.
  const plain = text.replaceAll('\0', '');
  return new RegExp(plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

/**
 * An update that replaces what one person has in a list. In one step, so that two quick
 * clicks can never leave two answers.
 */
export const replaceMine = (list: string, username: string, mine: object[]) => [
  {
    $set: {
      [list]: {
        $concatArrays: [
          {
            $filter: {
              input: `$${list}`,
              cond: { $ne: ['$$this.username', { $literal: username }] },
            },
          },
          { $literal: mine },
        ],
      },
    },
  },
];

/** Says what to do when a search was stopped because it took too long. */
export async function searching<T>(search: PromiseLike<T>): Promise<T> {
  try {
    return await search;
  } catch (error) {
    if (!hasCode(error, 50)) throw error;
    throw new BadRequestException(
      'This took too long, because there is so much to look through. Try a longer word',
    );
  }
}

function hasCode(error: unknown, code: number): boolean {
  return (error as { code?: number } | null)?.code === code;
}
