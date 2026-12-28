import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsInt, Min } from 'class-validator';

export class PaidDto {
  /** Not a name: people who deleted their account all have the same one. */
  @ApiProperty({ example: 1, description: 'Which of the shares, from 0' })
  @IsInt()
  @Min(0)
  share: number;

  @ApiProperty({ description: 'false when they have not paid after all' })
  @IsBoolean()
  paid: boolean;
}
