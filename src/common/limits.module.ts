import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersModule } from '../users/users.module';
import { StorageService } from './storage.service';
import { Usage, UsageSchema } from './usage.schema';
import { UsageService } from './usage.service';

/** How much the database can still take, and how much of it each person may use. */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Usage.name, schema: UsageSchema }]),
    UsersModule,
  ],
  providers: [StorageService, UsageService],
  exports: [StorageService, UsageService],
})
export class LimitsModule {}
