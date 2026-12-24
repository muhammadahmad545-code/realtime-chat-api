import { applyDecorators } from '@nestjs/common';
import { Matches, MaxLength } from 'class-validator';

// Exactly one emoji. Written as text because TypeScript does not know the "v" flag yet.
const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');

export const IsEmoji = () =>
  applyDecorators(
    MaxLength(40),
    Matches(ONE_EMOJI, { message: 'Choose one emoji' }),
  );
