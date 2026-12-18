import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const origins = config.get<string>('CORS_ORIGIN');
  app.enableCors({
    origin: origins ? origins.split(',').map((o) => o.trim()) : true,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Tenant-Id'],
  });

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Content Delivery & Publishing Platform')
      .setDescription(
        'Multi-tenant CMS API. Sign in with POST /auth/login and use the token as a Bearer token. ' +
          'Super Admins pick a tenant with the X-Tenant-Id header.',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build(),
  );
  SwaggerModule.setup('docs', app, document);

  app.enableShutdownHooks();
  await app.listen(config.getOrThrow<number>('PORT'));
}
await bootstrap();
