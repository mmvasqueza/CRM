-- Local and CI database only: `supabase db reset` runs this after the migrations; production never
-- runs a seed. pgTAP is created here once, so the test files (which `supabase test db` runs in
-- parallel) never race each other to create it ("relation tap_funky does not exist").
create extension if not exists pgtap with schema extensions;
-- The two-session race tests use dblink: created here too, so no test waits on another to create it
-- (a parallel create inside an open transaction could join a cross-session wait — T015 review).
create extension if not exists dblink with schema extensions;
