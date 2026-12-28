import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Me, ForSignedIn } from '../auth/auth.guard';
import { BillsService } from './bills.service';
import { IdDto } from '../common/rules';
import { PaidDto } from './bills.dto';

@ApiTags('Bills')
@Controller('bills')
@ForSignedIn()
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
    @Param() { id }: IdDto,
    @Body() { share, paid }: PaidDto,
  ) {
    return this.bills.pay(me, id, share, paid);
  }
}
