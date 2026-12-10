import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { User, UserSchema } from './user.schema';
import { RedisModule } from '../redis/redis.module';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { AdminGuard } from './admin.guard';
import { UserGuard } from './user.guard';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    RedisModule,
    CloudinaryModule,
  ],
  controllers: [AuthController],
  providers: [AuthService, AdminGuard, UserGuard],
  exports: [AuthService, AdminGuard, UserGuard],
})
export class AuthModule {}
