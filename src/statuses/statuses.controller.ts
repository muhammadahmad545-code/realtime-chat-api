import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ForSignedIn, Me } from '../auth/auth.guard';
import { IdDto } from '../common/rules';
import { NewStatusDto } from './statuses.dto';
import { StatusesService } from './statuses.service';

@ApiTags('Status')
@Controller('statuses')
@ForSignedIn()
export class StatusesController {
  constructor(private readonly statuses: StatusesService) {}

  @Get()
  @ApiOperation({
    summary: 'Your status, and those of people who have written to you',
    description: 'Only of your own you see who has looked at it.',
  })
  all(@Me() me: string) {
    return this.statuses.all(me);
  }

  @Post()
  @ApiOperation({
    summary: 'Show a text or picture for 24 hours',
    description: 'People you have written to in a direct conversation see it.',
  })
  add(@Me() me: string, @Body() dto: NewStatusDto) {
    return this.statuses.add(me, dto);
  }

  @Post(':id/seen')
  @HttpCode(204)
  @ApiOperation({ summary: 'You have looked at it' })
  seen(@Me() me: string, @Param() { id }: IdDto) {
    return this.statuses.see(me, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Take your status away before its time' })
  remove(@Me() me: string, @Param() { id }: IdDto) {
    return this.statuses.remove(me, id);
  }
}
