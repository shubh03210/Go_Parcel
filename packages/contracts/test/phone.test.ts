import { describe, expect, it } from 'vitest';
import { InvalidPhoneError, normalizePhoneE164 } from '../src/phone.js';

describe('phone normalisation (E.164)', () => {
  it('reads every common way of writing one Indian number as the same E.164', () => {
    for (const written of [
      '+919876543210',
      '+91 98765 43210',
      '+91-98765-43210',
      '(+91) 98765 43210',
      '9876543210',
      '09876543210',
      '919876543210',
      '00919876543210',
      ' 98765 43210 ',
    ]) {
      expect(normalizePhoneE164(written), written).toBe('+919876543210');
    }
  });

  it('keeps other countries as given and refuses nonsense', () => {
    expect(normalizePhoneE164('+44 20 7946 0958')).toBe('+442079460958');
    for (const bad of ['', '12345', '+91 12345 67890', '+9198765', 'abc', '+0123456789']) {
      expect(() => normalizePhoneE164(bad), bad).toThrow(InvalidPhoneError);
    }
  });
});
