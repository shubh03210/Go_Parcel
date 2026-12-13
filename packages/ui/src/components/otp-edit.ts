// The editing rules of the six-box code input (Design Brief §10), as pure functions so they can be tested
// without a browser. The value is the digits entered so far, left to right with no gaps: a box beyond the
// first empty one is never filled (focus is sent back to the first empty box).

export interface OtpEdit {
  /** The new value (digits only, at most `length`). */
  readonly value: string;
  /** The box to focus next (0-based, clamped to the boxes). */
  readonly focus: number;
}

export const onlyDigits = (s: string): string => s.replace(/\D/g, '');

const clamp = (i: number, length: number): number => Math.max(0, Math.min(length - 1, i));

/**
 * Text arrived in box `i` (its whole content after the change). One new digit replaces box `i`; several
 * digits (autofill, a fast keyboard) fill from box `i` on, like a paste. A box that already held a digit
 * reports both digits when the caret was not over the old one: the other one is the new digit.
 */
export function typeAt(value: string, i: number, raw: string, length: number): OtpEdit | undefined {
  const digits = onlyDigits(value).slice(0, length);
  const at = Math.min(i, digits.length);
  let typed = onlyDigits(raw);
  if (typed.length === 0) return undefined;
  const old = digits[at];
  if (typed.length === 2 && old !== undefined && typed.includes(old)) {
    typed = typed[0] === old ? typed.slice(1) : typed.slice(0, 1);
  }
  if (typed.length > 1) {
    const next = (digits.slice(0, at) + typed).slice(0, length);
    return { value: next, focus: clamp(next.length, length) };
  }
  const next = digits.slice(0, at) + typed + digits.slice(at + 1);
  return { value: next.slice(0, length), focus: clamp(at + 1, length) };
}

/** Backspace in box `i`: clears that box, or the one before it when it is empty, and moves back. */
export function backspaceAt(value: string, i: number, length: number): OtpEdit {
  const digits = onlyDigits(value).slice(0, length);
  if (i < digits.length) {
    return { value: digits.slice(0, i) + digits.slice(i + 1), focus: clamp(i, length) };
  }
  if (digits.length === 0) return { value: '', focus: 0 };
  return { value: digits.slice(0, -1), focus: clamp(digits.length - 1, length) };
}

/** A paste anywhere: the digits of the clipboard (spaces, dashes and other text dropped) fill from box 1. */
export function pasteCode(text: string, length: number): OtpEdit | undefined {
  const pasted = onlyDigits(text).slice(0, length);
  if (pasted.length === 0) return undefined;
  return { value: pasted, focus: clamp(pasted.length, length) };
}

/** The box that may take focus when box `i` is chosen: never past the first empty box. */
export function focusableBox(value: string, i: number, length: number): number {
  return clamp(Math.min(i, onlyDigits(value).length), length);
}
