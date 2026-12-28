import { Module } from '@nestjs/common';
import { MoneyDues } from './contracts/index.js';

/**
 * `money` (L2; architecture §6.1). P3-06 creates only the skeleton with the `MoneyDues` contract and its stub (shipments
 * spec §5.4, OP-16); the money module itself is built in P5.
 */
@Module({
  providers: [MoneyDues],
  exports: [MoneyDues],
})
export class MoneyModule {}
