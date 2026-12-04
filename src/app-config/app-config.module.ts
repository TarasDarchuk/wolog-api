import { Module } from '@nestjs/common';
import { ClientConfigController } from './app-config.controller.js';

@Module({
  controllers: [ClientConfigController],
})
export class ClientConfigModule {}
