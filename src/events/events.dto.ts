import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { Answer, ANSWERS } from '../chat/chat.schemas';
import { CanBeMissing } from '../common/rules';

export class AnswerDto {
  @ApiProperty({ enum: ANSWERS, required: false })
  @CanBeMissing()
  @IsIn(ANSWERS)
  answer?: Answer;
}
