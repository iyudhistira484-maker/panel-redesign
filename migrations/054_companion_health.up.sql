CREATE TABLE companion_health_checks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  server_id CHAR(36) NOT NULL,
  protocol ENUM('http','tcp') NOT NULL,
  status ENUM('healthy','unreachable','probe_error') NOT NULL,
  checked_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX companion_health_history (server_id, id)
) ENGINE=InnoDB;
