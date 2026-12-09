import type { Delivery } from '../../custody/contracts/index.js';
import { pay } from '../../money/contracts/index.js';
export interface Booking {
  delivery: Delivery;
}
export const charge = pay;
