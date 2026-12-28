import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { MOST_PLACES } from './rules';

export class MoveDto {
  @ApiProperty({
    description:
      'Starting at 0: one of the nine fields in tic-tac-toe, a column in four in a row',
  })
  @IsInt()
  @Min(0)
  @Max(MOST_PLACES - 1)
  place: number;

  @ApiProperty({ description: 'How many moves you see on the board' })
  @IsInt()
  @Min(0)
  @Max(42)
  turn: number;
}
