import { type DynamicModule, Module } from '@nestjs/common';
import { FileIntegrity } from './file-integrity.js';
import { FILES_OPTIONS, Files, type FilesOptions } from './files.js';
import { ObjectStorage } from './object-storage.js';

export interface FilesModuleConfig extends FilesOptions {
  readonly storage: ObjectStorage;
}

/** Both processes; needs the global Outbox and Clock. The worker also runs `files.replicate`. */
@Module({})
export class FilesModule {
  static forRoot(config: FilesModuleConfig): DynamicModule {
    return {
      module: FilesModule,
      global: true,
      providers: [
        { provide: ObjectStorage, useValue: config.storage },
        { provide: FILES_OPTIONS, useValue: { buckets: config.buckets } satisfies FilesOptions },
        Files,
        FileIntegrity,
      ],
      exports: [Files, FileIntegrity, ObjectStorage],
    };
  }
}
