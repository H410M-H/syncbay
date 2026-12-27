#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { FreeTierStack } from '../lib/free-tier-stack';
import { FreeGuardrailsStack } from '../lib/free-guardrails-stack';
import { DatabaseStack } from '../lib/database-stack';
import { CronStack } from '../lib/cron-stack';
import { ObservabilityStack } from '../lib/observability-stack';
import { SecretsStack } from '../lib/secrets-stack';
import { RunnerStack } from '../lib/runner-stack';

const app = new cdk.App();

// Current account: SYNCBAY TECHNOLOGIES (…6948). Override with
// -c account=<id> -c region=us-east-1 when bootstrapping another account.
const env = {
  account: app.node.tryGetContext('account') ?? '519613246948',
  region: app.node.tryGetContext('region') ?? 'us-east-1',
};

// Default: free-tier-first foundation only. This is the only stack that may
// be deployed without a separate paid-cost approval.
new FreeTierStack(app, 'SyncbayFreeTier', { env });

// Cost/audit guardrails (Budgets, anomaly detection, CloudTrail, Access
// Analyzer, DynamoDB cache table, alarms/dashboard). Separate stack so it
// can deploy without reconciling SyncbayFreeTier's name collisions with
// manually created resources. Still an AWS change: explicit approval for
// the exact change set before deploy. Never `cdk deploy --all`.
new FreeGuardrailsStack(app, 'SyncbayFreeGuardrails', { env });

// Legacy brownfield stacks import resources from the closed SyncbayInc
// account and/or create paid runner/network resources (ECS/EC2, NLB,
// Global Accelerator, Aurora). They are intentionally gated so a plain
// `cdk deploy --all` cannot recreate paid infrastructure by accident.
// Enable only after explicit cost approval:
//   npx cdk deploy --all -c legacyPaidStacks=true -c account=<id>
if (app.node.tryGetContext('legacyPaidStacks') === 'true') {
  new SecretsStack(app, 'SyncbaySecrets', { env });
  new DatabaseStack(app, 'SyncbayDatabase', { env });
  const cronStack = new CronStack(app, 'SyncbayCron', { env });
  new RunnerStack(app, 'SyncbayRunner', { env });
  new ObservabilityStack(app, 'SyncbayObservability', {
    env,
    cronLambda: cronStack.cronLambda,
  });
}

cdk.Tags.of(app).add('ManagedBy', 'cdk');
cdk.Tags.of(app).add('Repository', 'H410M-H/syncbay');
cdk.Tags.of(app).add('Project', 'Syncbay');
