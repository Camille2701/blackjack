import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { defaultTableGameFactory, TABLE_GAME_FACTORY } from './game/table-game.factory.js';
import { GameGateway } from './gateway/game.gateway.js';

@Module({
  imports: [],
  controllers: [AppController],
  providers: [AppService, GameGateway, { provide: TABLE_GAME_FACTORY, useValue: defaultTableGameFactory }],
})
export class AppModule {}
