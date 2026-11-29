ALTER TABLE fixture_binary_publications
  ADD COLUMN cleanup_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN phase ENUM('writing','publishing') NOT NULL DEFAULT 'publishing';
