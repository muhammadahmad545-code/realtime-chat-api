import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsMongoId,
  IsUUID,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { oneLine, tidy } from './text';

/** Rules that several kinds of input share. */

export const MAX_TEXT = 2000;

/**
 * The field can be left out. Unlike `@IsOptional()` it does not let `null` through, which
 * would end up in the database.
 */
export const CanBeMissing = () =>
  ValidateIf((_, value: unknown) => value !== undefined);

export const Trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? tidy(value) : value,
  );

export const OneLine = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? oneLine(value) : value,
  );

/** Every text in it as one line, without spaces around it. */
export const OneLines = () =>
  Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((text: unknown) =>
          typeof text === 'string' ? oneLine(text) : text,
        )
      : value,
  );

export const IsMoment = () =>
  IsISO8601({ strict: true }, { message: 'Choose a date and a time' });

export class IdDto {
  @IsMongoId()
  id: string;
}

const Pixels = (side: string) =>
  applyDecorators(
    ApiProperty({ required: false, description: `Picture ${side} in pixels` }),
    CanBeMissing(),
    IsInt(),
    Min(1),
    Max(20_000),
  );

export class PictureDto {
  @ApiProperty({
    required: false,
    description: 'Id of a picture sent to POST /chat/images just before',
  })
  @CanBeMissing()
  @IsUUID()
  imageId?: string;

  @Pixels('width')
  imageWidth?: number;

  @Pixels('height')
  imageHeight?: number;
}
