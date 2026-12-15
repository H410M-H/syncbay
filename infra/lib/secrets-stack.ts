import * as cdk from 'aws-cdk-lib';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';

/**
 * Documents all Secrets Manager secrets and SSM parameters used by Syncbay.
 * This stack IMPORTS existing secrets (brownfield) rather than creating new ones.
 * Use this as the single reference for secret ARNs across the codebase.
 */
export class SecretsStack extends cdk.Stack {
  /** Aurora RDS master secret (auto-rotated by RDS) */
  public readonly dbSecret: secretsmanager.ISecret;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ── Aurora DB secret (RDS-managed, auto-rotated) ──────────────────────
    this.dbSecret = secretsmanager.Secret.fromSecretNameV2(
      this, 'DbSecret',
      'rds!cluster-b459a7bb-bd46-49b3-b2db-ca98348577aa'
    );

    // ── Reference outputs ─────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'DbSecretArn', {
      value: this.dbSecret.secretArn,
      description: 'Aurora Serverless v2 master credentials secret ARN',
      exportName: 'syncbay-db-secret-arn',
    });

    // ── Documented secrets (not imported as CDK objects, referenced by name) ─
    // These are set in Amplify Gen3 as build-time secrets or SSM parameters.
    //
    // Name                             | Type       | Rotation
    // -------------------------------- | ---------- | --------
    // CRON_SECRET                      | Amplify    | Manual (redeploy both Lambda + app)
    // NEXTAUTH_SECRET                  | Amplify    | Manual
    // STRIPE_SECRET_KEY                | Amplify    | Stripe dashboard
    // DATABASE_URL / DIRECT_URL        | Amplify    | Follows RDS secret rotation
    // RUNNER_WEBHOOK_SECRET            | Amplify    | Manual (coordinate with runner)
    // R2_ACCESS_KEY_ID/SECRET          | Amplify    | Cloudflare dashboard
    // CLOUDFLARE_API_TOKEN             | Amplify    | Cloudflare dashboard
    // RESEND_API_KEY                   | Amplify    | Resend dashboard

    new cdk.CfnOutput(this, 'SecretInventoryNote', {
      value: 'See infra/lib/secrets-stack.ts for the full secret inventory',
      description: 'All Syncbay secrets are documented in SecretsStack',
    });

    cdk.Tags.of(this).add('Project', 'syncbay');
    cdk.Tags.of(this).add('Component', 'secrets');
    cdk.Tags.of(this).add('Environment', 'production');
  }
}
