import { restrict } from '../../access/contracts/index.js';
import { fee } from '../domain/rules.js';
export const pay = (): number => (restrict() ? fee : 0);
