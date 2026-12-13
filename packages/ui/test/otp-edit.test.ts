import { describe, expect, it } from 'vitest';
import { backspaceAt, focusableBox, pasteCode, typeAt } from '../src/components/otp-edit.js';

describe('code input editing rules (Design Brief §10, P2-11)', () => {
  it('a typed digit fills the box and moves on; letters are ignored', () => {
    expect(typeAt('', 0, '4', 6)).toEqual({ value: '4', focus: 1 });
    expect(typeAt('48', 2, '3', 6)).toEqual({ value: '483', focus: 3 });
    expect(typeAt('48', 2, 'a', 6)).toBeUndefined();
    // The last box keeps focus.
    expect(typeAt('48310', 5, '7', 6)).toEqual({ value: '483107', focus: 5 });
  });

  it('a digit typed past the first empty box lands in the first empty box', () => {
    expect(typeAt('4', 4, '8', 6)).toEqual({ value: '48', focus: 2 });
  });

  it('typing over a filled box replaces it, whichever side of the old digit the caret was', () => {
    expect(typeAt('483107', 2, '39', 6)).toEqual({ value: '489107', focus: 3 });
    expect(typeAt('483107', 2, '93', 6)).toEqual({ value: '489107', focus: 3 });
    expect(typeAt('483107', 2, '9', 6)).toEqual({ value: '489107', focus: 3 });
  });

  it('several digits at once (autofill) fill from that box on', () => {
    expect(typeAt('', 0, '483107', 6)).toEqual({ value: '483107', focus: 5 });
    expect(typeAt('4', 1, '8310799', 6)).toEqual({ value: '483107', focus: 5 });
  });

  it('Backspace clears the box, or the one before when it is empty, and moves back', () => {
    expect(backspaceAt('12', 2, 6)).toEqual({ value: '1', focus: 1 });
    expect(backspaceAt('123456', 5, 6)).toEqual({ value: '12345', focus: 5 });
    expect(backspaceAt('12345', 5, 6)).toEqual({ value: '1234', focus: 4 });
    expect(backspaceAt('', 0, 6)).toEqual({ value: '', focus: 0 });
  });

  it('a paste with spaces, dashes or text fills every box from the first', () => {
    expect(pasteCode(' 48-31 07 ', 6)).toEqual({ value: '483107', focus: 5 });
    expect(pasteCode('Your GoParcel code is 483107', 6)).toEqual({ value: '483107', focus: 5 });
    expect(pasteCode('483', 6)).toEqual({ value: '483', focus: 3 });
    expect(pasteCode('no digits', 6)).toBeUndefined();
  });

  it('focus never goes past the first empty box', () => {
    expect(focusableBox('', 3, 6)).toBe(0);
    expect(focusableBox('48', 5, 6)).toBe(2);
    expect(focusableBox('483107', 5, 6)).toBe(5);
  });
});
