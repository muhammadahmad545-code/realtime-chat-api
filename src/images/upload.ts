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
import { ImagesService, MAX_IMAGE_BYTES } from './images.service';

const SLOWEST_UPLOAD_MS = 2 * 60_000;

/**
 * A file is kept in memory while it arrives, so this decides before the first byte is
 * read: not too many at once, and not from someone who has sent too many already.
 */
@Injectable()
export class UploadGuard implements CanActivate {
  constructor(private readonly images: ImagesService) {}

  canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const request = http.getRequest<
      Request & { session?: { user: { username: string } } }
    >();
    if (!request.is('multipart/form-data')) return true;
    const username = request.session?.user.username;
    if (username) this.images.mayUpload(username);
    const done = this.images.arriving.take(
      username ?? `address ${request.ip ?? ''}`,
    );
    if (!done) {
      throw new HttpException(
        'Many files are being sent right now. Please try again in a moment.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const timer = setTimeout(
      () => request.destroy(),
      SLOWEST_UPLOAD_MS,
    ).unref();
    http.getResponse<Response>().once('close', () => {
      clearTimeout(timer);
      done();
    });
    return true;
  }
}

/** Takes one file from the field with this name. */
export const FileUpload = (field: string) =>
  applyDecorators(
    UseGuards(UploadGuard),
    UseInterceptors(
      FileInterceptor(field, {
        // Without the last three, one request could fill the memory with text fields.
        limits: {
          fileSize: MAX_IMAGE_BYTES,
          files: 1,
          fields: 5,
          fieldSize: 1000,
          parts: 6,
        },
      }),
    ),
  );
