import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { createWsAdapter } from './network/client-message-parser.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // WebSocket natif (ws) avec validation Zod de chaque message entrant.
  app.useWebSocketAdapter(createWsAdapter(app));
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
