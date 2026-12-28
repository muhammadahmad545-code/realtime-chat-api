import {
  Body,
  Controller,
  Delete,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, Me } from '../auth/auth.guard';
import {
  DoneDto,
  ListItemDto,
  ListItemIdDto,
  MessageIdDto,
} from '../chat/dto/chat.dto';
import { ListsService } from './lists.service';

@ApiTags('Lists')
@ApiBearerAuth()
@Controller('lists/:id/items')
@UseGuards(ThrottlerGuard, AuthGuard)
export class ListsController {
  constructor(private readonly lists: ListsService) {}

  @Post()
  @ApiOperation({ summary: 'Add something to a list in a chat' })
  add(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { text }: ListItemDto,
  ) {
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
