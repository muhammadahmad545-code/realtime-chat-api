import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength } from 'class-validator';
import { CanBeMissing } from '../common/missing';
import { tidy } from '../common/text';

export const Trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? tidy(value) : value,
  );

/** One line: no line breaks, no invisible characters that turn text around. */
export const OneLine = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? tidy(
          value
            .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, ' ')
            .replace(/\s+/g, ' '),
        )
      : value,
  );

export class ProfileDto {
  @ApiProperty({ required: false, example: 'Ahmad S.', maxLength: 40 })
  @CanBeMissing()
  @OneLine()
  @IsString()
  @MaxLength(40, { message: 'Names can be up to 40 characters' })
  name?: string;

  @ApiProperty({ required: false, example: 'In a meeting', maxLength: 60 })
  @CanBeMissing()
  @OneLine()
  @IsString()
  @MaxLength(60, { message: 'A status can be up to 60 characters' })
  status?: string;

  @ApiProperty({ required: false, maxLength: 200 })
  @CanBeMissing()
  @Trim()
  @IsString()
  @MaxLength(200, { message: 'This can be up to 200 characters' })
  bio?: string;
}

export class SearchDto {
  @ApiProperty({ required: false, example: 'ahm' })
  @CanBeMissing()
  @Trim()
  @IsString()
  @MaxLength(60)
  q?: string;
}
