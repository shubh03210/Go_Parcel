-- P5-03 (money spec §5.5 step 4; schema §6.1 `pay_provider_event`): the handler `money.apply-provider-event` sets
-- `processed_at`, but P5-01 made the table fully append-only (`app.plt_reject_change()`). The one change now allowed
-- is setting `processed_at` once, from NULL, with every other column unchanged; any other UPDATE and every DELETE
-- is still rejected, by this trigger for every role (owner included) and by the grants: the worker (which runs the
-- handler) gets UPDATE on that column only, the API none.

CREATE FUNCTION app.pay_provider_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD."processed_at" IS NULL
     AND NEW."processed_at" IS NOT NULL
     AND (to_jsonb(NEW) - 'processed_at') = (to_jsonb(OLD) - 'processed_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'append-only table %: % is not allowed (only setting processed_at once)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER "pay_provider_event_append_only" ON "app"."pay_provider_event";
CREATE TRIGGER "pay_provider_event_append_only" BEFORE UPDATE OR DELETE ON "app"."pay_provider_event"
  FOR EACH ROW EXECUTE FUNCTION app.pay_provider_event_guard();

GRANT UPDATE ("processed_at") ON "app"."pay_provider_event" TO worker_rw;
