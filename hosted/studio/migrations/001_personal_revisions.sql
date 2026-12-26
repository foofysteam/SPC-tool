CREATE TABLE IF NOT EXISTS studio_designs (
  owner_key text PRIMARY KEY,
  revision integer NOT NULL CHECK (revision > 0),
  design jsonb NOT NULL CHECK (octet_length(design::text) <= 8192)
);
