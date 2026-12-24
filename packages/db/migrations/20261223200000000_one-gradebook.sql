-- Up Migration

SELECT set_config('app.bypass_rls', 'on', true);

-- 1. The marks parents were given. Until now the parents' app worked them out
-- from today's marks while the PDF stayed as published, so a correction made
-- the two disagree. Now a report card keeps its marks beside its PDF, and both
-- change when the school publishes again.

ALTER TABLE student_report_cards ADD COLUMN card jsonb;
-- What the parents have not been told about this card yet.
ALTER TABLE student_report_cards ADD COLUMN unannounced text CHECK (unannounced IN ('new', 'corrected'));

-- Cards already made: the marks as parents see them today. The bookkeeping
-- trigger is off so this doesn't count as a change to every row.
ALTER TABLE student_report_cards DISABLE TRIGGER touch_row;
WITH standing AS (
  SELECT student_id, term_id, class_id, round(avg(total), 1) AS average, count(*) AS subjects,
    rank() OVER (PARTITION BY term_id, class_id ORDER BY avg(total) DESC) AS position,
    count(*) OVER (PARTITION BY term_id, class_id) AS class_size
  FROM results WHERE deleted_at IS NULL GROUP BY student_id, term_id, class_id
), own_class AS (
  SELECT DISTINCT ON (s.student_id, s.term_id) s.*, c.name AS class_name
  FROM standing s JOIN classes c ON c.id = s.class_id ORDER BY s.student_id, s.term_id, s.subjects DESC
), marks AS (
  SELECT r.student_id, r.term_id, jsonb_agg(jsonb_build_object(
      'subjectId', r.subject_id, 'subject', sub.name, 'ca', r.ca, 'exam', r.exam,
      'total', round(r.total, 1), 'grade', r.grade, 'remark', r.remark) ORDER BY sub.name) AS results
  FROM results r JOIN subjects sub ON sub.id = r.subject_id
  WHERE r.deleted_at IS NULL GROUP BY r.student_id, r.term_id
)
UPDATE student_report_cards card SET card = jsonb_build_object(
    'className', coalesce(o.class_name, ''), 'average', o.average, 'position', o.position,
    'classSize', coalesce(o.class_size, 0), 'results', coalesce(m.results, '[]'))
FROM student_report_cards c
LEFT JOIN own_class o ON o.student_id = c.student_id AND o.term_id = c.term_id
LEFT JOIN marks m ON m.student_id = c.student_id AND m.term_id = c.term_id
WHERE c.id = card.id;
ALTER TABLE student_report_cards ENABLE TRIGGER touch_row;
ALTER TABLE student_report_cards ALTER COLUMN card SET NOT NULL;

-- 2. Results that kept an old CA after its scores were changed, and totals and
-- grades worked out before rounding to the one decimal that is printed. Terms
-- already published stay as parents saw them, and a result with no CA scores
-- behind it keeps its CA. (From here on the API does this: lib/gradebook.ts.)
WITH from_scores AS (
  SELECT student_id, subject_id, term_id, round(sum(score) * 50 / sum(max_score), 2) AS ca
  FROM ca_score_entries WHERE deleted_at IS NULL GROUP BY student_id, subject_id, term_id
), right_marks AS (
  SELECT r.id, coalesce(s.ca, r.ca) AS ca, round(coalesce(s.ca, r.ca) + r.exam / 2, 1) AS total
  FROM results r
  JOIN terms t ON t.id = r.term_id AND t.results_published_at IS NULL
  LEFT JOIN from_scores s ON s.student_id = r.student_id AND s.subject_id = r.subject_id AND s.term_id = r.term_id
  WHERE r.deleted_at IS NULL
), corrected AS (
  UPDATE results r SET ca = m.ca, total = m.total,
    grade = CASE WHEN m.total >= 80 THEN 'A' WHEN m.total >= 70 THEN 'B' WHEN m.total >= 60 THEN 'C'
                 WHEN m.total >= 50 THEN 'D' WHEN m.total >= 40 THEN 'E' ELSE 'F' END,
    remark = CASE WHEN m.total >= 80 THEN 'Excellent' WHEN m.total >= 70 THEN 'Very Good' WHEN m.total >= 60 THEN 'Good'
                  WHEN m.total >= 50 THEN 'Average' WHEN m.total >= 40 THEN 'Below Average' ELSE 'Unsatisfactory' END
  FROM right_marks m WHERE m.id = r.id AND (r.ca, r.total) IS DISTINCT FROM (m.ca, m.total)
  RETURNING r.school_id
)
INSERT INTO audit_log (school_id, action, entity, data)
SELECT school_id, 'results.recalculated', 'results', jsonb_build_object('count', count(*)) FROM corrected GROUP BY school_id;

SELECT set_config('app.bypass_rls', 'off', true);

-- Down Migration

ALTER TABLE student_report_cards DROP COLUMN unannounced;
ALTER TABLE student_report_cards DROP COLUMN card;
