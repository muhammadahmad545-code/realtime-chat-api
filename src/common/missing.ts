import { ValidateIf } from 'class-validator';

/**
 * The field can be left out. Unlike `@IsOptional()` it does not let `null` through, which
 * would end up in the database.
 */
export const CanBeMissing = () =>
  ValidateIf((_, value: unknown) => value !== undefined);
