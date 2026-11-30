CREATE TABLE companion_quick_actions (
  server_id CHAR(36) NOT NULL,
  request_id CHAR(36) NOT NULL,
  actor_id CHAR(36) NOT NULL,
  status ENUM('pending','verified','rejected') NOT NULL,
  dispatch_finished BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  active_server CHAR(36) GENERATED ALWAYS AS (CASE WHEN status='pending' THEN server_id ELSE NULL END) STORED,
  PRIMARY KEY (server_id,request_id),
  UNIQUE KEY companion_active_action (active_server),
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
