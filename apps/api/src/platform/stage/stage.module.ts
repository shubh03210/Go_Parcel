import { type DynamicModule, Module } from '@nestjs/common';
import { MetaController } from './meta.controller.js';
import { STAGE_OPTIONS, Stage, type StageOptions } from './stage.js';

/** Both processes; `serveMeta` adds `GET /api/v1/meta` in the HTTP process. */
@Module({})
export class StageModule {
  static forRoot(options: StageOptions & { readonly serveMeta?: boolean }): DynamicModule {
    return {
      module: StageModule,
      global: true,
      controllers: options.serveMeta === true ? [MetaController] : [],
      providers: [{ provide: STAGE_OPTIONS, useValue: options }, Stage],
      exports: [Stage],
    };
  }
}
