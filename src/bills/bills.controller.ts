import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { IsBoolean, IsInt, Min } from 'class-validator';
import { AuthGuard, Me } from '../auth/auth.guard';
import { MessageIdDto } from '../chat/dto/chat.dto';
import { BillsService } from './bills.service';

class PaidDto {
  /** Not a name: people who deleted their account all have the same one. */
  @ApiProperty({ example: 1, description: 'Which of the shares, from 0' })
  @IsInt()
  @Min(0)
  share: number;

  @ApiProperty({ description: 'false when they have not paid after all' })
  @IsBoolean()
  paid: boolean;
}

@ApiTags('Bills')
@ApiBearerAuth()
@Controller('bills')
@UseGuards(ThrottlerGuard, AuthGuard)
export class BillsController {
  constructor(private readonly bills: BillsService) {}

  @Get()
  @ApiOperation({ summary: 'Bills where you or others still have to pay' })
  open(@Me() me: string) {
    return this.bills.open(me);
  }

  @Put(':id/paid')
  @ApiOperation({ summary: 'Say that someone has given the money back' })
  pay(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { share, paid }: PaidDto,
  ) {
    return this.bills.pay(me, id, share, paid);
  }
}
