import { Controller, Get, Module, type DynamicModule } from '@nestjs/common';
import { Auth, AuthController, SessionGuard } from './auth.js';
import { ChatGateway } from './chat.gateway.js';
import { CONFIG, type AppConfig } from './config.js';
import { Database } from './database.js';
import { Matching, MatchingController } from './matching.js';
import { SafetyController } from './safety.js';
import { Profiles, ProfilesController } from './profiles.js';

@Controller()
class HealthController {
  @Get('health')
  health() {
    return { status: 'ok' };
  }
}

@Module({})
export class AppModule {
  static configure(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      providers: [{ provide: CONFIG, useValue: config }, Database, Auth, SessionGuard, Profiles, Matching, ChatGateway],
      controllers: [HealthController, AuthController, ProfilesController, MatchingController, SafetyController],
    };
  }
}
