-- Ask CapitolKey questions can be up to 500 characters (2026-11-28).
--
-- The question limit went from 300 to 500 after user testing found long
-- questions were silently cut off at 300 (QUESTION_MAX_CHARS in
-- api/billQuestions.js). A flagged answer stores its question, so the
-- answer_flags check constraint has to allow the same length. Only loosens
-- the limit, so every existing row still passes. Idempotent.

alter table public.answer_flags
  drop constraint if exists answer_flags_question_check;

alter table public.answer_flags
  add constraint answer_flags_question_check
  check (char_length(question) between 1 and 500);
