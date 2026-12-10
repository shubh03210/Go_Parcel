// Stage A guard (Plan P1-14; architecture §14.4, G-8; platform spec §7.6; test T-STG-01). Unit: no database.
import 'reflect-metadata';
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import type { AppStage } from '@goparcel/contracts';
import {
  type LiveCredentialCheck,
  LiveCredentialsInAlphaError,
  Stage,
  StageModule,
} from '../../src/platform/stage/index.js';

const razorpay: LiveCredentialCheck = {
  adapter: 'payments.razorpay',
  isLiveCredential: (env) => env['RAZORPAY_KEY_ID']?.startsWith('rzp_live_') === true,
};
const msg91: LiveCredentialCheck = {
  adapter: 'messaging.msg91',
  isLiveCredential: () => {
    throw new Error('cannot read');
  },
};

/** Stands in for provider adapters, which register their checks in onModuleInit. */
const adaptersModule = (checks: LiveCredentialCheck[]) => {
  @Injectable()
  class Adapters implements OnModuleInit {
    constructor(private readonly stage: Stage) {}
    onModuleInit(): void {
      for (const check of checks) this.stage.registerLiveCredentialCheck(check);
    }
  }
  @Module({ providers: [Adapters] })
  class AdaptersModule {}
  return AdaptersModule;
};

const start = async (
  stage: AppStage,
  env: Record<string, string>,
  checks: LiveCredentialCheck[],
) => {
  const mod = await Test.createTestingModule({
    imports: [StageModule.forRoot({ stage, env }), adaptersModule(checks)],
  }).compile();
  mod.useLogger(false);
  try {
    await mod.init();
    return mod.get(Stage).current();
  } finally {
    await mod.close();
  }
};

describe('stage guard (P1-14)', () => {
  it('T-STG-01: alpha + an adapter reporting live credentials → start refused, naming the adapter only', async () => {
    const env = { RAZORPAY_KEY_ID: 'rzp_live_SECRETVALUE' };
    const refusal = start('alpha', env, [razorpay]);
    await expect(refusal).rejects.toBeInstanceOf(LiveCredentialsInAlphaError);
    await expect(refusal).rejects.toThrow(/payments\.razorpay/);
    await expect(refusal).rejects.not.toThrow(/SECRETVALUE|rzp_live/);
  });

  it('T-STG-01: a check that cannot decide counts as live (fail closed)', async () => {
    await expect(start('alpha', {}, [razorpay, msg91])).rejects.toThrow(/messaging\.msg91/);
  });

  it('alpha with sandbox credentials starts; pilot may hold live credentials', async () => {
    expect(await start('alpha', { RAZORPAY_KEY_ID: 'rzp_test_abc' }, [razorpay])).toBe('alpha');
    expect(await start('pilot', { RAZORPAY_KEY_ID: 'rzp_live_abc' }, [razorpay])).toBe('pilot');
  });

  it('an adapter registers its check once', async () => {
    await expect(start('pilot', {}, [razorpay, razorpay])).rejects.toThrow(/registered twice/);
  });
});
