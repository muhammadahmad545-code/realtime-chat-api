import { ApiProperty } from '@nestjs/swagger';
import { IsMoment } from '../common/rules';

export class ReminderDto {
  @ApiProperty({ example: '2030-01-31T08:00:00.000Z' })
  @IsMoment()
  at: string;
}
