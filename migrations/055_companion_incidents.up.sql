CREATE TABLE companion_incident_notes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  server_id CHAR(36) NOT NULL,
  author_id CHAR(36) NOT NULL,
  note VARCHAR(500) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX companion_incident_history (server_id,id),
  FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE companion_notification_preferences (
  server_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  muted BOOLEAN NOT NULL,
  PRIMARY KEY (server_id,user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
