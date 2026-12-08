// P0-09a: Nest 12 + nestjs-zod 5 (peer range says Nest ^10/^11) + TS 7 decorator metadata.
// Constructor injection below has no @Inject() token, so it only works if design:paramtypes is emitted.
import 'reflect-metadata';
import { Body, Controller, Get, Injectable, Module, Post } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { createZodDto, ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import { DbProbeController } from './db-probe.controller.js';

const CreateBookingSchema = z.object({
  tripId: z.uuid(),
  seats: z.int().min(1).max(4),
  note: z.string().max(200).optional(),
});
export class CreateBookingDto extends createZodDto(CreateBookingSchema) {}

@Injectable()
export class BookingService {
  create(dto: CreateBookingDto) {
    return { status: 'PENDING', ...dto };
  }
}

@Controller()
export class SpikeController {
  constructor(private readonly bookings: BookingService) {}

  @Get('health')
  health() {
    return { ok: true, node: process.version };
  }

  @Post('bookings')
  create(@Body() dto: CreateBookingDto) {
    return this.bookings.create(dto);
  }
}

@Module({
  controllers: [SpikeController, DbProbeController],
  providers: [BookingService, { provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
