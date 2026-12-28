import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { CanBeMissing, Trim, PictureDto } from '../common/rules';

export class NewStatusDto extends PictureDto {
  @ApiProperty({ required: false, maxLength: 300 })
  @CanBeMissing()
  @Trim()
  @IsString()
  @MaxLength(300, { message: 'A status can be up to 300 characters' })
  text?: string;

  @ApiProperty({ required: false, example: 'violet' })
  @CanBeMissing()
  @Matches(/^[a-z]{1,20}$/, { message: 'There is no such colour' })
  colour?: string;
}
