import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsString, IsUUID, Length } from 'class-validator';
import { LIST_ITEM_LENGTH } from '../chat/dto/chat.dto';
import { IdDto, OneLine } from '../common/rules';

export class ListItemDto {
  @ApiProperty({ maxLength: 120 })
  @OneLine()
  @IsString()
  @Length(1, 120, { message: LIST_ITEM_LENGTH })
  text: string;
}

export class ListItemIdDto extends IdDto {
  @IsUUID()
  item: string;
}

export class DoneDto {
  @ApiProperty({ description: 'false puts it back on the list' })
  @IsBoolean()
  done: boolean;
}
