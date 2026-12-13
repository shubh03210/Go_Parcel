// State carried between the steps of a sign-in or recovery in this tab: the OTP challenge and the selfie step
// token. Memory only (never storage): a reload starts the flow again, and the step token (10 min) never
// outlives the tab.

export interface PendingCode {
  readonly challengeId: string;
  /** E.164, as sent in the OTP request (the verify request repeats it, access spec §4.3). */
  readonly phone: string;
  readonly resendAfterSeconds: number;
  readonly sentAt: number;
  readonly returnTo: string | undefined;
}

export type SelfieKind = 'RECYCLED' | 'RECOVERY' | 'PHONE_CHANGE';
export type SelfieResult = 'MISMATCH' | 'PHONE_IN_USE';

export interface SelfieStep {
  readonly kind: SelfieKind;
  readonly stepToken: string;
  /** The new number (recovery and phone change), sent again on SUBMIT. */
  readonly phone?: string;
  /** The page that started the step and shows its result. */
  readonly origin: '/login/recycled' | '/recover' | '/settings/phone';
  readonly returnTo: string | undefined;
  result?: SelfieResult | undefined;
}

let login: PendingCode | undefined;
let selfie: SelfieStep | undefined;

export const pendingLogin = {
  get: (): PendingCode | undefined => login,
  set: (value: PendingCode | undefined): void => {
    login = value;
  },
};

export const selfieStep = {
  get: (): SelfieStep | undefined => selfie,
  set: (value: SelfieStep | undefined): void => {
    selfie = value;
  },
};
