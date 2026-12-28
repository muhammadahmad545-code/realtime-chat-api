import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ForSignedIn, Me } from '../auth/auth.guard';
import { IdDto } from '../common/rules';
import { ChangeLaterDto, SendLaterDto } from './later.dto';
import { LaterService } from './later.service';

@ApiTags('Messages for later')
@Controller('later')
@ForSignedIn()
export class LaterController {
  constructor(private readonly later: LaterService) {}

  @Get()
  @ApiOperation({
    summary: 'Your messages that wait to be sent, soonest first',
  })
  list(@Me() me: string) {
    return this.later.list(me);
  }

  @Post()
  @ApiOperation({ summary: 'Write a message now that is sent at a later time' })
  add(@Me() me: string, @Body() dto: SendLaterDto) {
    return this.later.add(me, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change its text or time' })
  change(
    @Me() me: string,
    @Param() { id }: IdDto,
    @Body() dto: ChangeLaterDto,
  ) {
    return this.later.change(me, id, dto);
  }

  @Post(':id/send')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send it right away' })
  send(@Me() me: string, @Param() { id }: IdDto) {
    return this.later.sendNow(me, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete it without sending' })
  remove(@Me() me: string, @Param() { id }: IdDto) {
    return this.later.remove(me, id);
  }
}
