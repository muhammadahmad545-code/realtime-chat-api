import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsString, MaxLength } from 'class-validator';
import { CanBeMissing, OneLine, Trim } from '../common/rules';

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
