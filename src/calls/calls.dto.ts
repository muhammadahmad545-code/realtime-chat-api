import { IsBoolean, IsObject, IsUUID } from 'class-validator';
import { RoomDto } from '../rooms/rooms.dto';

export class StartCallDto extends RoomDto {
  @IsBoolean()
  video: boolean;
}

export class CallIdDto {
  @IsUUID()
  id: string;
}

export class SignalDto extends CallIdDto {
  /** Between the two browsers. The server passes it on without looking inside. */
  @IsObject()
  data: object;
}
