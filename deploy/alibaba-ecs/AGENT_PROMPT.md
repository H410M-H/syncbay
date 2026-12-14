# Legacy host notes

This file intentionally no longer contains an active setup prompt. The old Compose-based runner must only be used as a rollback target during migration.

For new runner capacity and the AWS ECS on EC2 migration, follow [`../aws/runner/README.md`](../aws/runner/README.md). Do not copy secrets from the old host into chat, logs, source control or task-definition plaintext. Use AWS Secrets Manager for the ECS task and Amplify environment configuration for the control plane.
