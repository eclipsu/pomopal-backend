import { Module } from '@nestjs/common';
import { ImagePipelineService } from './image-pipeline.service';
import { NsfwService } from './nsfw.service';

@Module({
  providers: [ImagePipelineService, NsfwService],
  exports: [ImagePipelineService],
})
export class ImagesModule {}
