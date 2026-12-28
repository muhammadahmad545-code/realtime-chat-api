import { Body, Controller, Delete, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ForSignedIn, Me } from '../auth/auth.guard';
import { IdDto } from '../common/rules';
import { DoneDto, ListItemDto, ListItemIdDto } from './lists.dto';
import { ListsService } from './lists.service';

@ApiTags('Lists')
@Controller('lists/:id/items')
@ForSignedIn()
export class ListsController {
  constructor(private readonly lists: ListsService) {}

  @Post()
  @ApiOperation({ summary: 'Add something to a list in a chat' })
  add(@Me() me: string, @Param() { id }: IdDto, @Body() { text }: ListItemDto) {
    return this.lists.add(me, id, text);
  }

  @Put(':item')
  @ApiOperation({ summary: 'Tick something off, or put it back' })
  tick(
    @Me() me: string,
    @Param() { id, item }: ListItemIdDto,
    @Body() { done }: DoneDto,
  ) {
    return this.lists.tick(me, id, item, done);
  }

  @Delete(':item')
  @ApiOperation({
    summary: 'Take off what you added, or anything on your own list',
  })
  remove(@Me() me: string, @Param() { id, item }: ListItemIdDto) {
    return this.lists.remove(me, id, item);
  }
}
