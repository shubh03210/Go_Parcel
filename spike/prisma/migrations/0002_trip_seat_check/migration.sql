-- Raw object (Prisma cannot model CHECK constraints); registered in raw-objects.yaml.
ALTER TABLE "app"."spk_trip" ADD CONSTRAINT "spk_trip_reserved_within_capacity_chk" CHECK ("reserved" >= 0 AND "reserved" <= "capacity");
