-- `platform.partitions` (platform spec §5.7) alerts when the DEFAULT partition of a partitioned kernel table
-- holds rows. Runtime roles never read partitions directly (platform spec §2.2, test T-DB-03), so the worker
-- gets only this count, through a function limited to the same tables as plt_ensure_partitions (OP-4).
CREATE FUNCTION app.plt_default_partition_rows(p_table text)
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_rows bigint;
BEGIN
  IF p_table NOT IN ('plt_audit_log', 'trk_analytics_event') THEN
    RAISE EXCEPTION 'partitions are not managed for table %', p_table USING ERRCODE = '22023';
  END IF;
  IF to_regclass('app.' || quote_ident(p_table || '_default')) IS NULL THEN
    RAISE EXCEPTION 'table % has no DEFAULT partition', p_table USING ERRCODE = '42P01';
  END IF;
  EXECUTE format('SELECT count(*) FROM app.%I', p_table || '_default') INTO v_rows;
  RETURN v_rows;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.plt_default_partition_rows(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.plt_default_partition_rows(text) TO worker_rw;
