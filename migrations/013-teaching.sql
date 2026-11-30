CREATE TABLE teaching_heads (school_id UUID PRIMARY KEY REFERENCES schools(id),revision BIGINT NOT NULL DEFAULT 0);
CREATE TABLE teaching_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
CREATE TABLE offering_tutors (
 school_id UUID NOT NULL,offering_id UUID NOT NULL,user_id UUID NOT NULL,version INTEGER NOT NULL DEFAULT 1,active BOOLEAN NOT NULL DEFAULT TRUE,
 PRIMARY KEY(school_id,offering_id,user_id),FOREIGN KEY(school_id,offering_id) REFERENCES academic_entities(school_id,id),
 FOREIGN KEY(school_id,user_id) REFERENCES memberships(school_id,user_id)
);
CREATE TABLE teaching_meetings (
 school_id UUID NOT NULL,id UUID NOT NULL,offering_id UUID NOT NULL,version INTEGER NOT NULL DEFAULT 1,
 weekday INTEGER NOT NULL CHECK(weekday BETWEEN 1 AND 7),start_minute INTEGER NOT NULL CHECK(start_minute BETWEEN 0 AND 1439),end_minute INTEGER NOT NULL CHECK(end_minute BETWEEN 1 AND 1440 AND end_minute>start_minute),
 location TEXT NOT NULL,location_key TEXT NOT NULL,active BOOLEAN NOT NULL DEFAULT TRUE,history JSONB NOT NULL,
 PRIMARY KEY(school_id,id),FOREIGN KEY(school_id,offering_id) REFERENCES academic_entities(school_id,id)
);
CREATE TABLE teaching_plans (
 school_id UUID NOT NULL,offering_id UUID NOT NULL,version INTEGER NOT NULL DEFAULT 1,payload JSONB NOT NULL,
 PRIMARY KEY(school_id,offering_id),FOREIGN KEY(school_id,offering_id) REFERENCES academic_entities(school_id,id)
);
CREATE UNIQUE INDEX course_offering_reference ON course_registrations(school_id,id,offering_id);
CREATE TABLE teaching_marks (
 school_id UUID NOT NULL,id UUID NOT NULL,offering_id UUID NOT NULL,assessment_id UUID NOT NULL,course_id UUID NOT NULL,
 version INTEGER NOT NULL DEFAULT 1,state TEXT NOT NULL CHECK(state IN ('scored','absent')),score_minor INTEGER CHECK(score_minor>=0),history JSONB NOT NULL,
 PRIMARY KEY(school_id,id),UNIQUE(school_id,offering_id,assessment_id,course_id),
 CHECK((state='scored' AND score_minor IS NOT NULL) OR (state='absent' AND score_minor IS NULL)),
 FOREIGN KEY(school_id,offering_id) REFERENCES teaching_plans(school_id,offering_id),
 FOREIGN KEY(school_id,course_id,offering_id) REFERENCES course_registrations(school_id,id,offering_id)
);
CREATE TABLE teaching_attendance (
 school_id UUID NOT NULL,id UUID NOT NULL,offering_id UUID NOT NULL,course_id UUID NOT NULL,day DATE NOT NULL,
 version INTEGER NOT NULL DEFAULT 1,status TEXT NOT NULL CHECK(status IN ('present','absent','late','excused')),history JSONB NOT NULL,
 PRIMARY KEY(school_id,id),UNIQUE(school_id,course_id,day),
 FOREIGN KEY(school_id,course_id,offering_id) REFERENCES course_registrations(school_id,id,offering_id)
);
CREATE TABLE teaching_publications (
 school_id UUID NOT NULL,id UUID NOT NULL,offering_id UUID NOT NULL,version INTEGER NOT NULL DEFAULT 1,status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','withdrawn')),
 payload JSONB NOT NULL,created_by UUID NOT NULL REFERENCES users(id),created_at TIMESTAMPTZ NOT NULL DEFAULT now(),reason TEXT NOT NULL,
 withdrawn_by UUID REFERENCES users(id),withdrawn_at TIMESTAMPTZ,withdraw_reason TEXT,
 PRIMARY KEY(school_id,id),FOREIGN KEY(school_id,offering_id) REFERENCES academic_entities(school_id,id)
);
CREATE UNIQUE INDEX one_live_publication ON teaching_publications(school_id,offering_id) WHERE status='published';
CREATE FUNCTION scholar_publication_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'publication history is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.offering_id<>OLD.offering_id OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at OR NEW.reason<>OLD.reason OR OLD.status='withdrawn' OR NEW.status<>'withdrawn' THEN RAISE EXCEPTION 'publication snapshot is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER publication_immutable BEFORE UPDATE OR DELETE ON teaching_publications FOR EACH ROW EXECUTE FUNCTION scholar_publication_immutable();
