-- Each person has exactly one dashboard per institution: admin, tutor or student.
-- Any extra assignments are dropped, keeping admin over tutor over student.
DELETE FROM workspace_assignments a USING workspace_assignments b
 WHERE a.school_id=b.school_id AND a.user_id=b.user_id AND a.workspace<>b.workspace
   AND array_position(ARRAY['admin','tutor','student'],b.workspace) < array_position(ARRAY['admin','tutor','student'],a.workspace);
CREATE UNIQUE INDEX workspace_assignment_single ON workspace_assignments(school_id,user_id);
