// Shared rules of the selfie step (access spec §4.4, §9.1, §9.3): which OTP purpose leads to which re-match
// purpose, and the `context_ref` values that tie a challenge, a step token and its re-match attempts together.
import type { OtpPurpose, SelfieStepPurpose } from '@goparcel/contracts';

/** The OTP purpose whose verify issues a step token of each selfie purpose. */
export const OTP_PURPOSE_OF_STEP: Readonly<Record<SelfieStepPurpose, OtpPurpose>> = {
  RECYCLED_REMATCH: 'LOGIN',
  RECOVERY_REMATCH: 'RECOVERY',
  PHONE_CHANGE_REMATCH: 'PHONE_CHANGE',
};

/** `idn_otp_challenge.context_ref` of a `RECOVERY` or `PHONE_CHANGE` challenge (§4.4): the new number's blind index. */
export const newPhoneContextRef = (phoneHmac: Buffer): string =>
  `new_phone_hmac:${phoneHmac.toString('hex')}`;

/** `kyc_attempt.context_ref` of the re-match attempts of one step token: the challenge that issued it. */
export const stepContextRef = (challengeId: string): string => `step:${challengeId}`;
