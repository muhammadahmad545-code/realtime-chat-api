import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601, IsMongoId, IsString, Length } from 'class-validator';
import { CanBeMissing } from '../common/missing';
import { RoomDto } from '../rooms/rooms.dto';
import { Trim } from '../users/users.dto';

const LENGTH = 'A message needs 1 to 2000 characters';
const TIME = 'Choose a date and a time';

export class SendLaterDto extends RoomDto {
  @ApiProperty({ example: 'Good morning!', maxLength: 2000 })
  @Trim()
  @IsString()
  @Length(1, 2000, { message: LENGTH })
  content: string;

  @ApiProperty({ example: '2030-01-31T08:00:00.000Z' })
  @IsISO8601({ strict: true }, { message: TIME })
  sendAt: string;
}

export class ChangeLaterDto {
  @ApiProperty({ required: false, maxLength: 2000 })
  @CanBeMissing()
  @Trim()
  @IsString()
  @Length(1, 2000, { message: LENGTH })
  content?: string;

  @ApiProperty({ required: false })
  @CanBeMissing()
  @IsISO8601({ strict: true }, { message: TIME })
  sendAt?: string;
}

export class LaterIdDto {
  @IsMongoId()
  id: string;
}
