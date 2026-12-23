-- Crawls of a recent window stored that window's length and díl titles on the whole serial.
-- Recompute both from all its díly.
UPDATE `shows` SET
  `duration_sec` = coalesce(t.duration_sec, `shows`.`duration_sec`),
  `parts_text` = t.parts_text
FROM (
  SELECT show_id,
         nullif(sum(coalesce(duration_sec, 0)), 0) AS duration_sec,
         group_concat(nullif(trim(title), ''), ' ' || char(10) || ' ') AS parts_text
  FROM (SELECT show_id, duration_sec, title FROM `show_parts` ORDER BY show_id, idx)
  GROUP BY show_id
) AS t
WHERE t.show_id = `shows`.`id`
  AND (`shows`.`duration_sec` IS NOT coalesce(t.duration_sec, `shows`.`duration_sec`)
       OR `shows`.`parts_text` IS NOT t.parts_text);
