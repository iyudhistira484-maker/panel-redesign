ALTER TABLE fixture_zip_operations
  ADD COLUMN stream_cleanup ENUM('legacy','required','confirmed') NOT NULL DEFAULT 'legacy';
