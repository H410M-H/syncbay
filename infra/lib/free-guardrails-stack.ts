import * as accessanalyzer from 'aws-cdk-lib/aws-accessanalyzer';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cdk from 'aws-cdk-lib';
import * as ce from 'aws-cdk-lib/aws-ce';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';

/**
 * Cost + audit guardrails that can deploy independently of SyncbayFreeTier.
 *
 * Why separate: SyncbayFreeTier has never been deployed, while account …6948
 * already has manually created resources with colliding names (ECR
 * syncbay-runner, GitHub OIDC provider, log groups). Deploying that stack
 * as-is would fail or duplicate resources until it is reconciled/imported.
 * Everything here is new-named, alert-only, and inside an always-free or
 * free-monitoring allowance at current scale. No budget *actions* (they can
 * break production), no GuardDuty/Security Hub/Inspector/AWS Config (paid
 * after trial), no customer-managed KMS key ($1/mo), no NAT/WAF/NLB.
 *
 * Deploying this stack is an AWS change and needs H470H's explicit approval
 * for the exact change set (see docs/operations/aws-free-tier-audit.md).
 */
export class FreeGuardrailsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const alertEmail = 'admin@syncbay.app';
    const alarmTopic = new sns.Topic(this, 'GuardrailAlarmTopic', {
      displayName: 'Syncbay cost/audit guardrails',
    });

    // --- Budgets: monitoring + notifications are free; alert-only, so the
    // two free action-enabled budgets are not consumed and nothing can
    // auto-stop production. Thresholds are deliberately tiny: free-tier
    // drift should page us at $1, not at invoice time. Credits can mask
    // gross spend, so also alert on forecast.
    for (const limit of [1, 5, 20]) {
      new budgets.CfnBudget(this, `MonthlyBudget${limit}`, {
        budget: {
          budgetName: `syncbay-monthly-${limit}usd`,
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: limit, unit: 'USD' },
          costTypes: { includeCredit: false, includeRefund: false },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              notificationType: 'ACTUAL',
              comparisonOperator: 'GREATER_THAN',
              threshold: 80,
              thresholdType: 'PERCENTAGE',
            },
            subscribers: [{ subscriptionType: 'EMAIL', address: alertEmail }],
          },
          {
            notification: {
              notificationType: 'FORECASTED',
              comparisonOperator: 'GREATER_THAN',
              threshold: 100,
              thresholdType: 'PERCENTAGE',
            },
            subscribers: [{ subscriptionType: 'EMAIL', address: alertEmail }],
          },
        ],
      });
    }

    // --- Cost Anomaly Detection: no fee of its own. Daily summary, low
    // absolute threshold so a Bedrock-style surprise is caught early.
    // AWS allows only one DIMENSIONAL/SERVICE monitor per account, and
    // …6948 already has Default-Services-Monitor — creating another fails
    // with "Limit exceeded on dimensional spend monitor creation" (first
    // deploy rolled back on exactly this). Reuse the existing monitor when
    // its ARN is supplied via context (set in cdk.json for …6948); pass
    // -c existingAnomalyMonitorArn= (empty) on a fresh account to create one.
    const existingAnomalyMonitorArn = this.node.tryGetContext('existingAnomalyMonitorArn') as string | undefined;
    const anomalyMonitorArn = existingAnomalyMonitorArn
      ? existingAnomalyMonitorArn
      : new ce.CfnAnomalyMonitor(this, 'ServiceAnomalyMonitor', {
          monitorName: 'syncbay-services',
          monitorType: 'DIMENSIONAL',
          monitorDimension: 'SERVICE',
        }).attrMonitorArn;
    new ce.CfnAnomalySubscription(this, 'ServiceAnomalySubscription', {
      subscriptionName: 'syncbay-services-daily',
      monitorArnList: [anomalyMonitorArn],
      subscribers: [{ type: 'EMAIL', address: alertEmail }],
      thresholdExpression: JSON.stringify({
        Dimensions: {
          Key: 'ANOMALY_TOTAL_IMPACT_ABSOLUTE',
          Values: ['5'],
          MatchOptions: ['GREATER_THAN_OR_EQUAL'],
        },
      }),
      frequency: 'DAILY',
    });

    // --- CloudTrail: first copy of management events is free; storage is
    // the only cost, capped by 90-day lifecycle on a private bucket.
    // Management events only — data events (S3/Lambda) are paid and off.
    const auditBucket = new s3.Bucket(this, 'AuditTrailBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [
        { id: 'expire-audit-logs', expiration: cdk.Duration.days(90) },
        { id: 'expire-noncurrent', noncurrentVersionExpiration: cdk.Duration.days(30) },
        { id: 'abort-multipart', abortIncompleteMultipartUploadAfter: cdk.Duration.days(1) },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    new cloudtrail.Trail(this, 'ManagementTrail', {
      trailName: 'syncbay-management-trail',
      bucket: auditBucket,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
      managementEvents: cloudtrail.ReadWriteType.ALL,
      sendToCloudWatchLogs: false, // CloudWatch Logs delivery is paid ingestion
    });

    // --- IAM Access Analyzer external-access findings are free.
    new accessanalyzer.CfnAnalyzer(this, 'ExternalAccessAnalyzer', {
      analyzerName: 'syncbay-external-access',
      type: 'ACCOUNT',
    });

    // --- DynamoDB: always-free allowance is 25 RCU + 25 WCU + 25 GB
    // (provisioned, account-wide). Fixed 5/5, NO autoscaling (autoscaling
    // can silently exceed the allowance), no PITR/backup (paid), TTL on.
    // Use: rate-limit counters, idempotency keys, distributed locks —
    // the Syncbay-native Cache module's first backend.
    const cacheTable = new dynamodb.Table(this, 'CacheTable', {
      tableName: 'syncbay-cache',
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PROVISIONED,
      readCapacity: 5,
      writeCapacity: 5,
      timeToLiveAttribute: 'ttl',
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // --- Alarms: stay within 10 free CloudWatch alarms account-wide.
    // Existing SyncbayFreeTier defines 2 (not yet deployed); this stack
    // adds 3, leaving headroom. Metrics are referenced by name so this
    // stack does not import or collide with manually created resources.
    const alarm = (id: string, metric: cloudwatch.IMetric, threshold: number) =>
      new cloudwatch.Alarm(this, id, {
        metric,
        threshold,
        evaluationPeriods: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction({ bind: () => ({ alarmActionArn: alarmTopic.topicArn }) });

    alarm('CacheWriteThrottleAlarm',
      cacheTable.metric('WriteThrottleEvents', { period: cdk.Duration.minutes(5), statistic: 'Sum' }), 1);
    alarm('CacheReadThrottleAlarm',
      cacheTable.metric('ReadThrottleEvents', { period: cdk.Duration.minutes(5), statistic: 'Sum' }), 1);
    alarm('CronLambdaErrorsAlarm',
      new cloudwatch.Metric({
        namespace: 'AWS/Lambda', metricName: 'Errors',
        dimensionsMap: { FunctionName: 'syncbay-cron' },
        period: cdk.Duration.minutes(5), statistic: 'Sum',
      }), 3);

    // --- Dashboard: first 3 dashboards (≤50 metrics) are free.
    new cloudwatch.Dashboard(this, 'GuardrailsDashboard', {
      dashboardName: 'syncbay-guardrails',
      widgets: [[
        new cloudwatch.GraphWidget({
          title: 'DynamoDB syncbay-cache throttles',
          left: [
            cacheTable.metric('WriteThrottleEvents', { statistic: 'Sum' }),
            cacheTable.metric('ReadThrottleEvents', { statistic: 'Sum' }),
          ],
        }),
        new cloudwatch.GraphWidget({
          title: 'Lambda syncbay-cron errors/invocations',
          left: [
            new cloudwatch.Metric({ namespace: 'AWS/Lambda', metricName: 'Errors', dimensionsMap: { FunctionName: 'syncbay-cron' }, statistic: 'Sum' }),
            new cloudwatch.Metric({ namespace: 'AWS/Lambda', metricName: 'Invocations', dimensionsMap: { FunctionName: 'syncbay-cron' }, statistic: 'Sum' }),
          ],
        }),
      ]],
    });

    new cdk.CfnOutput(this, 'GuardrailAlarmTopicArn', { value: alarmTopic.topicArn });
    new cdk.CfnOutput(this, 'CacheTableName', { value: cacheTable.tableName });
    new cdk.CfnOutput(this, 'AuditTrailBucketName', { value: auditBucket.bucketName });

    cdk.Tags.of(this).add('Component', 'free-tier-guardrails');
    cdk.Tags.of(this).add('CostGuard', 'free-tier-first');
  }
}
