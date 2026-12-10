import { type DynamicModule, Module } from '@nestjs/common';
import { MessagingIncidents } from './messaging-incidents.js';
import { SWITCHES_OPTIONS, Switches, type SwitchesOptions } from './switches.js';

/** Both processes. The HTTP process refreshes by expiry only; the worker also on the event (spec §5.6). */
@Module({})
export class SwitchesModule {
  static forRoot(options: SwitchesOptions = {}): DynamicModule {
    return {
      module: SwitchesModule,
      global: true,
      providers: [{ provide: SWITCHES_OPTIONS, useValue: options }, Switches, MessagingIncidents],
      exports: [Switches, MessagingIncidents],
    };
  }
}
