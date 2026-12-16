#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { DatabaseStack } from '../lib/database-stack';
import { CronStack } from '../lib/cron-stack';
import { ObservabilityStack } from '../lib/observability-stack';
import { SecretsStack } from '../lib/secrets-stack';
import { RunnerStack } from '../lib/runner-stack';

const app = new cdk.App();

const usEast1 = {
  account: '654574824569',
  region: 'us-east-1',
};

const apSoutheast2 = {
  account: '654574824569',
  region: 'ap-southeast-2',
};

// ── us-east-1: primary infrastructure ────────────────────────────────────────

const secretsStack = new SecretsStack(app, 'SyncbaySecrets', { env: usEast1 });

const dbStack = new DatabaseStack(app, 'SyncbayDatabase', { env: usEast1 });

const cronStack = new CronStack(app, 'SyncbayCron', { env: usEast1 });

new RunnerStack(app, 'SyncbayRunner', { env: usEast1 });

new ObservabilityStack(app, 'SyncbayObservability', {
  env: usEast1,
  cronLambda: cronStack.cronLambda,
  // alertEmail: 'ops@syncbay.app',  // Uncomment to subscribe
});

// ── Cross-stack dependency documentation ─────────────────────────────────────
// CronStack Lambda reads DATABASE_URL from Amplify env (not cross-stack)
// ObservabilityStack depends on CronStack for the Lambda reference
// SecretsStack is standalone (brownfield imports only)

// Add global tags to all stacks
cdk.Tags.of(app).add('ManagedBy', 'cdk');
cdk.Tags.of(app).add('Repository', 'H410M-H/syncbay');
