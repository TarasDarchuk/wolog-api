-- Refresh token rotation: a rotated token points at its successor, and every
-- token of one sign-in shares a chain id (null = the chain's first token, whose
-- own id is the chain id).
ALTER TABLE "RefreshToken" ADD COLUMN "replacedById" UUID;
ALTER TABLE "RefreshToken" ADD COLUMN "chainId" UUID;

CREATE INDEX "RefreshToken_chainId_idx" ON "RefreshToken"("chainId");
