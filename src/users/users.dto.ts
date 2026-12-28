import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsString, MaxLength } from 'class-validator';
import { CanBeMissing } from '../common/missing';
import { oneLine, tidy } from '../common/text';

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

export class PrivacyDto {
  @ApiProperty({ required: false, description: 'When you are here' })
  @CanBeMissing()
  @IsBoolean()
  showOnline?: boolean;

  @ApiProperty({ required: false, description: 'What you have read' })
  @CanBeMissing()
  @IsBoolean()
  showReading?: boolean;
}

export class SearchDto {
  @ApiProperty({ required: false, example: 'ahm' })
  @CanBeMissing()
  @Trim()
  @IsString()
  @MaxLength(60)
  q?: string;
}
