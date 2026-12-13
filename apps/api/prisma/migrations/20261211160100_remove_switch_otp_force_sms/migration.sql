-- P2-02: SWITCH-OTP-FORCE-SMS was removed by PD-59 (WhatsApp-only messaging; platform spec §14.10). The seed
-- migration 20261210130000_seed_switches stays as applied. plt_switch_change rows for the key, if any, stay
-- as history (append-only).
DELETE FROM "app"."plt_switch" WHERE "key" = 'SWITCH-OTP-FORCE-SMS' AND "scope_id" IS NULL;
