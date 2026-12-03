import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserWrapped } from 'src/entities/user-wrapped.entity';
import { WrappedController } from './wrapped.controller';
import { WrappedService } from './wrapped.service';

@Module({
  imports: [TypeOrmModule.forFeature([UserWrapped])],
  controllers: [WrappedController],
  providers: [WrappedService],
})
export class WrappedModule {}
