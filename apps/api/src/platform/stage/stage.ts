// Kernel `stage` (architecture §14.4, G-8; platform spec §7.6). In Stage A (alpha) no provider may hold live
// credentials: each provider adapter registers a check, and after every module has initialised the process
// refuses to start if any check reports live credentials, naming the adapter (never the value).
import type { AppStage } from '@goparcel/contracts';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';

export type StageEnv = Readonly<Record<string, string | undefined>>;

export interface LiveCredentialCheck {
  /** Adapter name, e.g. `payments.razorpay`; shown in the refusal. */
  readonly adapter: string;
  /** True when the adapter's configured credentials are live (e.g. a live key prefix). */
  isLiveCredential(env: StageEnv): boolean;
}

export interface StageOptions {
  readonly stage: AppStage;
  /** The process environment the adapters read their credentials from. */
  readonly env: StageEnv;
}

export const STAGE_OPTIONS = Symbol('STAGE_OPTIONS');

export class LiveCredentialsInAlphaError extends Error {
  constructor(readonly adapters: readonly string[]) {
    super(
      `APP_STAGE=alpha but live provider credentials are configured for: ${adapters.join(', ')} ` +
        '(architecture §14.4). Use sandbox credentials or change the stage.',
    );
    this.name = 'LiveCredentialsInAlphaError';
  }
}

@Injectable()
export class Stage implements OnApplicationBootstrap {
  private readonly checks: LiveCredentialCheck[] = [];

  constructor(@Inject(STAGE_OPTIONS) private readonly options: StageOptions) {}

  current(): AppStage {
    return this.options.stage;
  }

  /** Each provider adapter registers its check in onModuleInit. */
  registerLiveCredentialCheck(check: LiveCredentialCheck): void {
    if (this.checks.some((c) => c.adapter === check.adapter)) {
      throw new Error(`live-credential check ${check.adapter} is registered twice`);
    }
    this.checks.push(check);
  }

  /** Throws LiveCredentialsInAlphaError in alpha if any adapter reports live credentials. */
  assertNoLiveCredentials(): void {
    if (this.options.stage !== 'alpha') return;
    const live = this.checks
      .filter((check) => {
        try {
          return check.isLiveCredential(this.options.env);
        } catch {
          return true; // A check that cannot decide is treated as live: fail closed.
        }
      })
      .map((check) => check.adapter);
    if (live.length > 0) throw new LiveCredentialsInAlphaError(live);
  }

  onApplicationBootstrap(): void {
    this.assertNoLiveCredentials();
  }
}
