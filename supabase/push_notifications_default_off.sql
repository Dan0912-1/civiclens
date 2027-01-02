-- Run once in the Supabase SQL editor: new profiles start with push notifications off.
-- Existing rows are not changed.
alter table user_profiles alter column push_notifications set default false;
