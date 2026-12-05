ALTER TABLE agents ADD COLUMN claim_hash TEXT;
ALTER TABLE agents ADD COLUMN claim_expires_at INTEGER;
CREATE UNIQUE INDEX agents_claim_hash ON agents(claim_hash) WHERE claim_hash IS NOT NULL;
