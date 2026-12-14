-- Allow a service to opt out of push-webhook auto deploys when its GitHub Actions
-- workflow runs tests and triggers the Syncbay deployment through the public API.
ALTER TABLE "services"
ADD COLUMN "autoDeployOnPush" BOOLEAN NOT NULL DEFAULT true;
