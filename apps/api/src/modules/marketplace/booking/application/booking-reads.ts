// Booking reads for the P4 screens (marketplace spec §13.1, §13.2; P4-09): one booking and the viewer's list, each
// as the §13.2 body. Not a party → `NOT_FOUND` (arch §9.1). The list is newest first with an opaque cursor.
import {
  BOOKING_STATUSES,
  type BookingListQuery,
  type BookingListResponse,
  type BookingResponse,
  type BookingStatus,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { bookingById, listBookingsOfUser } from '../infrastructure/booking.sql.js';
import { BookingViews } from './booking-views.js';

const DEFAULT_LIMIT = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATUSES = new Set<string>(BOOKING_STATUSES);

const encodeCursor = (id: string): string => Buffer.from(id, 'utf8').toString('base64url');

function decodeCursor(cursor: string): string | null {
  const id = Buffer.from(cursor, 'base64url').toString('utf8');
  return UUID.test(id) ? id : null;
}

function statusesOf(status: string | undefined): BookingStatus[] | null {
  if (status === undefined) return null;
  const list = status.split(',').filter((s): s is BookingStatus => STATUSES.has(s));
  return [...new Set(list)];
}

@Injectable()
export class BookingReads {
  constructor(
    private readonly db: Db,
    private readonly views: BookingViews,
  ) {}

  /** `GET /bookings/{id}`: the booking as the viewer sees it. */
  async get(userId: string, bookingId: string): Promise<BookingResponse> {
    if (!UUID.test(bookingId)) throw new DomainError('NOT_FOUND');
    const [row] = await this.db.query(bookingById, bookingId);
    if (row === undefined) throw new DomainError('NOT_FOUND');
    return this.views.view(row, userId); // not a party → NOT_FOUND
  }

  /** `GET /bookings`: the viewer's bookings (either role unless `role`), newest first. */
  async list(userId: string, query: BookingListQuery): Promise<BookingListResponse> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor === undefined ? null : decodeCursor(query.cursor);
    if (query.cursor !== undefined && after === null) {
      throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
    }
    const rows = await this.db.query(
      listBookingsOfUser,
      userId,
      query.role ?? null,
      statusesOf(query.status),
      query.shipmentId ?? null,
      query.tripId ?? null,
      after,
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: await Promise.all(page.map((row) => this.views.view(row, userId))),
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last.id) : null,
    };
  }
}
