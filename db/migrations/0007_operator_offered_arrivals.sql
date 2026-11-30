ALTER TABLE operator_availability
  ADD COLUMN arrival_minutes INTEGER[],
  ADD COLUMN session_duration_minutes INTEGER;

CREATE FUNCTION operator_arrival_minutes_valid(
  arrivals INTEGER[], window_start INTEGER, window_end BIGINT, session_duration INTEGER
) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE STRICT
AS $$
  SELECT array_ndims(arrivals) = 1
    AND cardinality(arrivals) BETWEEN 1 AND 72
    AND NOT EXISTS (
      SELECT 1
      FROM (
        SELECT minute, lag(minute) OVER (ORDER BY position) AS previous_minute
        FROM unnest(arrivals) WITH ORDINALITY AS offered(minute, position)
      ) AS ordered
      WHERE minute IS NULL
        OR minute < window_start
        OR minute::bigint + session_duration > window_end
        OR minute::bigint - previous_minute < session_duration
    );
$$;

ALTER TABLE operator_availability
  DROP CONSTRAINT operator_availability_valid_window,
  ADD CONSTRAINT operator_availability_valid_window CHECK (
    (
      mode = 'unavailable'
      AND start_minute IS NULL
      AND duration_minutes IS NULL
      AND arrival_minutes IS NULL
      AND session_duration_minutes IS NULL
    )
    OR
    (
      mode = 'available'
      AND start_minute IS NOT NULL
      AND start_minute >= 0
      AND start_minute < 1440
      AND duration_minutes IS NOT NULL
      AND duration_minutes >= 20
      AND start_minute::bigint + duration_minutes <= 1440
      AND (
        (
          arrival_minutes IS NULL
          AND session_duration_minutes IS NULL
          AND duration_minutes <= 480
          AND duration_minutes % 20 = 0
        )
        OR
        (
          arrival_minutes IS NOT NULL
          AND session_duration_minutes IS NOT NULL
          AND session_duration_minutes BETWEEN 20 AND 480
          AND operator_arrival_minutes_valid(
            arrival_minutes,
            start_minute,
            start_minute::bigint + duration_minutes,
            session_duration_minutes
          ) IS TRUE
        )
      )
    )
  );
