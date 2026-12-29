import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { CanBeMissing } from '../common/rules';
import { SearchDto } from '../users/users.dto';

export class FindPeopleDto extends SearchDto {
  @ApiProperty({ required: false, description: 'Only locked accounts' })
  @CanBeMissing()
  @IsIn(['true', 'false'])
  locked?: string;
}
