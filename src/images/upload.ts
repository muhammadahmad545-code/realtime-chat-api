import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import {
  ImagesService,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
} from './images.service';
import { cutOffWhenStuck } from '../slow-requests';
import { networkOf } from '../common/address';
import { takeSoon } from '../common/slots';

/** Around the file: the names of the fields and the like. */
const WRAPPING_BYTES = 10_000;
const LEAST_COUNTED_BYTES = 512 * 1024;

/**
 * A file is kept in memory while it arrives, so this decides before the first byte is
 * read: not too many at once, and not from someone who has sent too many already.
 */
@Injectable()
export class UploadGuard implements CanActivate {
  constructor(private readonly images: ImagesService) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const request = http.getRequest<
      Request & { session?: { user: { username: string } } }
    >();
    if (!request.is('multipart/form-data')) return true;
    const username = request.session?.user.username;
    if (username) this.images.mayUpload(username);
    // Without a length it could be as big as we allow. Small ones count for more than they
    // are, so that nobody keeps a lot of slow ones open.
    const length =
      Number(request.headers['content-length']) || MAX_DOCUMENT_BYTES;
    const size = Math.max(
      LEAST_COUNTED_BYTES,
      Math.min(length, MAX_DOCUMENT_BYTES),
    );
    const { small, big } = this.images.room;
    const room = length > MAX_IMAGE_BYTES + WRAPPING_BYTES ? big : small;
    const address = `address ${networkOf(request)}`;
    const { socket } = request;
    const done = await takeSoon(
      [
        { slots: room.person, key: username ?? address, size },
        { slots: room.address, key: address, size },
      ],
      this.images.patience,
      () => socket.destroyed,
    );
    if (!done) {
      throw new HttpException(
        'The app is busy right now. Please try again in a moment.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    cutOffWhenStuck(request);
    http.getResponse<Response>().once('close', done);
    return true;
  }
}

/** Takes one file from the field with this name. */
export const FileUpload = (field: string, maxBytes = MAX_IMAGE_BYTES) =>
  applyDecorators(
    UseGuards(UploadGuard),
    UseInterceptors(
      FileInterceptor(field, {
        // Without the last three, one request could fill the memory with text fields.
        limits: {
          fileSize: maxBytes,
          files: 1,
          fields: 5,
          fieldSize: 1000,
          parts: 6,
        },
      }),
    ),
  );
