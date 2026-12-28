import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { RoomDto } from '../rooms/rooms.dto';
import { CanBeMissing, Trim, IsMoment, MAX_TEXT } from '../common/rules';

const LENGTH = `A message needs 1 to ${MAX_TEXT} characters`;

export class SendLaterDto extends RoomDto {
  @ApiProperty({ example: 'Good morning!', maxLength: MAX_TEXT })
  @Trim()
  @IsString()
  @Length(1, MAX_TEXT, { message: LENGTH })
  content: string;

  @ApiProperty({ example: '2030-01-31T08:00:00.000Z' })
  @IsMoment()
  sendAt: string;
}

export class ChangeLaterDto {
  @ApiProperty({ required: false, maxLength: MAX_TEXT })
  @CanBeMissing()
  @Trim()
  @IsString()
  @Length(1, MAX_TEXT, { message: LENGTH })
  content?: string;

  @ApiProperty({ required: false })
  @CanBeMissing()
  @IsMoment()
  sendAt?: string;
}
