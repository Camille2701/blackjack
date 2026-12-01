import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { createWsAdapter } from './network/client-message-parser.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // WebSocket natif (ws) avec validation Zod de chaque message entrant.
  app.useWebSocketAdapter(createWsAdapter(app));
  // Arrêt propre sur SIGTERM (docker compose stop / restart) : sans cela, Node lancé
  // comme processus principal du conteneur ignore le signal et Docker attend 10 s
  // avant de le tuer. Déclenche aussi onModuleDestroy (heartbeat, timers des tables).
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 2728);
}
await bootstrap();
