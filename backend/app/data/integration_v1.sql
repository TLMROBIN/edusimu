CREATE TABLE IF NOT EXISTS integration_nonce(
 caller TEXT NOT NULL, nonce TEXT NOT NULL, expires_ms BIGINT NOT NULL,
 PRIMARY KEY(caller,nonce));
CREATE TABLE IF NOT EXISTS integration_preference(
 user_key TEXT PRIMARY KEY NOT NULL, auto_expand INTEGER NOT NULL DEFAULT 0 CHECK(auto_expand IN (0,1)));
CREATE TABLE IF NOT EXISTS integration_nav(
 nav_id TEXT PRIMARY KEY NOT NULL, user_key TEXT NOT NULL, request_id TEXT NOT NULL,
 identity_json TEXT NOT NULL,
 input_hash TEXT NOT NULL, path TEXT NOT NULL, parent_id TEXT, target_key TEXT NOT NULL,
 create_json TEXT, issued_ms BIGINT NOT NULL, expires_ms BIGINT NOT NULL,
 UNIQUE(user_key,request_id));
CREATE TABLE IF NOT EXISTS integration_handoff(
 ticket_hash TEXT PRIMARY KEY NOT NULL, source_app TEXT NOT NULL, request_id TEXT NOT NULL,
 body_hash TEXT NOT NULL, user_key TEXT NOT NULL, nav_id TEXT NOT NULL UNIQUE,
 payload_json TEXT, issued_ms BIGINT NOT NULL, expires_ms BIGINT NOT NULL,
 proof_hash TEXT, epoch_hash TEXT, proof_expires_ms BIGINT,
 consume_hash TEXT, identity_json TEXT NOT NULL,
 consumed_ms BIGINT, consume_id TEXT, result_json TEXT, return_path TEXT,
 nav_expires_ms BIGINT NOT NULL, UNIQUE(source_app,request_id),
 CHECK(expires_ms=issued_ms+300000),
 CHECK((proof_hash IS NULL AND epoch_hash IS NULL AND proof_expires_ms IS NULL)
    OR (proof_hash IS NOT NULL AND epoch_hash IS NOT NULL AND proof_expires_ms IS NOT NULL
      AND length(proof_hash)=64 AND length(epoch_hash)=64 AND proof_expires_ms=issued_ms+120000
      AND consumed_ms IS NULL)),
 CHECK((consumed_ms IS NULL AND consume_id IS NULL AND consume_hash IS NULL AND result_json IS NULL)
    OR (consumed_ms IS NOT NULL AND consume_id IS NOT NULL AND consume_id=nav_id
      AND consume_hash IS NOT NULL AND payload_json IS NULL)));
CREATE TABLE IF NOT EXISTS integration_flow(
 resume_hash TEXT PRIMARY KEY NOT NULL, browser_hash TEXT NOT NULL, state_hash TEXT UNIQUE,
 target_hash TEXT NOT NULL,
 flow_json TEXT NOT NULL, silent_used INTEGER NOT NULL DEFAULT 0 CHECK(silent_used IN (0,1)),
 interactive_used INTEGER NOT NULL DEFAULT 0 CHECK(interactive_used IN (0,1)),
 expires_ms BIGINT NOT NULL, used_ms BIGINT, UNIQUE(browser_hash,target_hash));
CREATE INDEX IF NOT EXISTS idx_flow_expiry ON integration_flow(expires_ms);
CREATE INDEX IF NOT EXISTS idx_ticket_expiry ON integration_handoff(expires_ms);
-- A2
CREATE TABLE IF NOT EXISTS integration_oidc_binding(
 school_id TEXT NOT NULL, issuer TEXT NOT NULL, subject TEXT NOT NULL,
 local_user_id INTEGER NOT NULL REFERENCES users(id),
 PRIMARY KEY(school_id,issuer,subject), UNIQUE(school_id,issuer,local_user_id));
-- B
CREATE TABLE IF NOT EXISTS integration_feed(
 school_id TEXT NOT NULL, seq BIGINT NOT NULL, resource_id TEXT NOT NULL,
 change_json TEXT NOT NULL, PRIMARY KEY(school_id,seq));
CREATE INDEX IF NOT EXISTS idx_feed_latest ON integration_feed(school_id,resource_id,seq);
-- C
CREATE TABLE IF NOT EXISTS integration_node_map(
 node_id INTEGER NOT NULL REFERENCES textbook_nodes(id), code TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected')),
 map_version INTEGER NOT NULL DEFAULT 1 CHECK(map_version>0), PRIMARY KEY(node_id,code));
CREATE TABLE IF NOT EXISTS integration_animation_review(
 animation_id INTEGER PRIMARY KEY REFERENCES animations(id) ON DELETE CASCADE,
 content_hash TEXT, category TEXT NOT NULL DEFAULT 'unknown'
 CHECK(category IN ('physics','astronomy','other','unknown')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected')),
 primary_code TEXT, secondary_json TEXT NOT NULL DEFAULT '[]',
 principle TEXT, prompts_json TEXT NOT NULL DEFAULT '[]', parameter_schema TEXT NOT NULL DEFAULT '{}',
 CHECK(status<>'confirmed' OR category<>'physics' OR
       (content_hash IS NOT NULL AND length(content_hash)=64)));
