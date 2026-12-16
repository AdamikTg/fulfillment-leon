ALTER TABLE sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('staff','management'));
