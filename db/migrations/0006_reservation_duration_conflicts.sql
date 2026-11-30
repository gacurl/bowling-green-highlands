LOCK TABLE reservation_requests IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM reservation_requests
    WHERE status = 'accepted'
      AND (
        session_date IS NULL
        OR session_start_minute IS NULL
        OR session_duration_minutes IS NULL
      )
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce reservation duration conflicts: accepted reservations have incomplete session intervals';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM reservation_requests AS first_reservation
    JOIN reservation_requests AS second_reservation
      ON first_reservation.sequence_id < second_reservation.sequence_id
     AND first_reservation.session_date = second_reservation.session_date
     AND first_reservation.session_start_minute
       < second_reservation.session_start_minute
         + second_reservation.session_duration_minutes
     AND second_reservation.session_start_minute
       < first_reservation.session_start_minute
         + first_reservation.session_duration_minutes
    WHERE first_reservation.status = 'accepted'
      AND second_reservation.status = 'accepted'
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce reservation duration conflicts: accepted reservation intervals overlap';
  END IF;
END
$$;

CREATE FUNCTION enforce_reservation_accepted_session_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND OLD.status = 'accepted'
    AND (
      NEW.status IS DISTINCT FROM OLD.status
      OR NEW.requested_dates IS DISTINCT FROM OLD.requested_dates
      OR NEW.session_date IS DISTINCT FROM OLD.session_date
      OR NEW.session_start_minute IS DISTINCT FROM OLD.session_start_minute
      OR NEW.session_duration_minutes
        IS DISTINCT FROM OLD.session_duration_minutes
    )
  THEN
    RAISE EXCEPTION 'Accepted reservation session snapshot is immutable'
      USING
        ERRCODE = '23514',
        CONSTRAINT = 'reservation_requests_accepted_snapshot_immutable';
  END IF;

  IF NEW.status = 'accepted'
    AND (
      NEW.session_date IS NULL
      OR NEW.session_start_minute IS NULL
      OR NEW.session_duration_minutes IS NULL
    )
  THEN
    RAISE EXCEPTION 'Accepted reservations require a complete session interval'
      USING
        ERRCODE = '23514',
        CONSTRAINT = 'reservation_requests_accepted_interval_complete';
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER reservation_requests_require_complete_accepted_interval
BEFORE INSERT ON reservation_requests
FOR EACH ROW
EXECUTE FUNCTION enforce_reservation_accepted_session_integrity();

CREATE TRIGGER reservation_requests_protect_accepted_session
BEFORE UPDATE OF
  status,
  requested_dates,
  session_date,
  session_start_minute,
  session_duration_minutes
ON reservation_requests
FOR EACH ROW
EXECUTE FUNCTION enforce_reservation_accepted_session_integrity();

ALTER TABLE reservation_requests
  ADD CONSTRAINT reservation_requests_no_accepted_session_overlap
  EXCLUDE USING gist (
    int8range(
      (session_date - DATE '2000-01-01')::bigint * 1440
        + session_start_minute::bigint,
      (session_date - DATE '2000-01-01')::bigint * 1440
        + session_start_minute::bigint
        + session_duration_minutes::bigint,
      '[)'
    ) WITH &&
  )
  WHERE (
    status = 'accepted'
    AND session_date IS NOT NULL
    AND session_start_minute IS NOT NULL
    AND session_duration_minutes IS NOT NULL
  );
