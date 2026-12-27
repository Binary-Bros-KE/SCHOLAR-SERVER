-- Grading policies, completion review, semester progression and transcripts are retired:
-- students now progress by cohort, tutor-entered exams, certificates and graduation.
-- One statement without CASCADE, so it fails rather than drop anything still referenced.
DROP TABLE academic_transcripts, transcript_revocations, transcript_commands, transcript_heads,
 completion_decisions, completion_history, completion_commands, completion_heads,
 curriculum_grading_assignments, curriculum_grading_history, grading_policies, grading_commands, grading_heads,
 progression_decisions, progression_history, progression_commands;
