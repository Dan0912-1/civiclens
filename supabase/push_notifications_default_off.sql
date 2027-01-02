-- Push notifications are opt-in. Applied to production on 2027-01-02.
-- New profiles start with push off, and the profiles that were on only
-- because of the old default (no device was registered) are set to off.
alter table user_profiles alter column push_notifications set default false;
update user_profiles set push_notifications = false where push_notifications is distinct from false;
