-- P3-07: one-time projection of the pricing config into the empty price tables (shipments spec §2.5, §8.2, OP-10;
-- Implementation Plan P3-07). `CFG-DISTANCE-BANDS` and `PRICE_TABLE` are the source; the handler
-- `shipments.sync-price-config` projects each change into prc_distance_band / prc_price_table. The
-- `platform.config.changed` events of the deploy that stored their values (P3-02) were handled before the handler
-- existed, so this emits one event per stored key again, through the outbox, for the handler to pick up. It writes
-- no table row itself: the projection stays in one place (the handler).
--   * Nothing is emitted when the keys have no stored value yet (fresh databases, where migrations run before
--     `config:apply`): that `config:apply` emits the events itself.
--   * Nothing is emitted once the price table has rows.
--   * A replay is harmless: the handler leaves a set whose `config_version` is already open alone.
-- aggregate_id = uuidv5(key, CONFIG_AGGREGATE_NAMESPACE) exactly as scripts/config-apply.mts writes it.
INSERT INTO "app"."plt_outbox" ("id", "event_name", "aggregate_type", "aggregate_id", "payload", "created_at")
SELECT gen_random_uuid(), 'platform.config.changed', 'config', k.aggregate_id,
       jsonb_build_object('key', v."key", 'version', v."version"), now()
FROM "app"."plt_config_value" v
JOIN (VALUES
  ('CFG-DISTANCE-BANDS', 'f856125d-c900-5c6e-b9f2-036a7d8693d8'::uuid),
  ('PRICE_TABLE', 'a35135d0-3696-5a85-96e4-bc5cdaf42ac8'::uuid)
) AS k ("key", aggregate_id) ON k."key" = v."key"
WHERE NOT EXISTS (SELECT 1 FROM "app"."prc_price_table");
