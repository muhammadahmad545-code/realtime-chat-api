import { Controller, Delete, Get, HttpCode, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Me, ForSignedIn } from '../auth/auth.guard';
import { SavedService } from './saved.service';
import { IdDto } from '../common/rules';

@ApiTags('Saved messages')
@Controller('saved')
@ForSignedIn()
export class SavedController {
  constructor(private readonly saved: SavedService) {}

  @Get()
  @ApiOperation({ summary: 'Messages you saved, the last one first' })
  list(@Me() me: string) {
    return this.saved.list(me);
  }

  @Get('ids')
  @ApiOperation({ summary: 'Only their ids, to mark them in a chat' })
  ids(@Me() me: string) {
    return this.saved.ids(me);
  }

  @Put(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Save a message for yourself' })
  add(@Me() me: string, @Param() { id }: IdDto) {
    return this.saved.add(me, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Take a message off your list' })
  remove(@Me() me: string, @Param() { id }: IdDto) {
    return this.saved.remove(me, id);
  }
}
