import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { StorageService } from '../common/storage.service';
import { User, UserSchema } from '../users/user.schema';
import { ImagePart, ImagePartSchema } from './image-part.schema';
import { Image, ImageSchema } from './image.schema';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Image.name, schema: ImageSchema },
      { name: ImagePart.name, schema: ImagePartSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [ImagesController],
  providers: [ImagesService, StorageService],
  exports: [ImagesService, StorageService],
})
export class ImagesModule {}
