import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ImagePart, ImagePartSchema } from './image-part.schema';
import { Image, ImageSchema } from './image.schema';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { UsersModule } from '../users/users.module';
import { LimitsModule } from '../common/limits.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Image.name, schema: ImageSchema },
      { name: ImagePart.name, schema: ImagePartSchema },
    ]),
    UsersModule,
    LimitsModule,
  ],
  controllers: [ImagesController],
  providers: [ImagesService],
  exports: [ImagesService],
})
export class ImagesModule {}
