import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { StorageService } from '../common/storage.service';
import { Usage, UsageSchema } from '../common/usage.schema';
import { UsageService } from '../common/usage.service';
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
      { name: Usage.name, schema: UsageSchema },
    ]),
  ],
  controllers: [ImagesController],
  providers: [ImagesService, StorageService, UsageService],
  exports: [ImagesService, StorageService, UsageService],
})
export class ImagesModule {}
