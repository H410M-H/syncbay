import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';

/**
 * Greenfield, free-tier-first Syncbay foundation for account …6948.
 *
 * Default synthesis creates only resources that are free or have a meaningful
 * free allowance at Syncbay's current scale: S3, SQS, ECR, Lambda,
 * EventBridge Scheduler/rules, CloudWatch logs/alarms, SNS, SSM standard
 * parameters and IAM OIDC roles. RDS is created separately through the
 * free-tier console flow because its eligibility depends on the account's
 * Free Tier status. Paid runner/network/cache/build resources live in the
 * legacy stacks and are gated behind explicit CDK context in bin/syncbay.ts.
 */
export class FreeTierStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const artifacts = new s3.Bucket(this, 'ArtifactsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [
        { id: 'expire-noncurrent', noncurrentVersionExpiration: cdk.Duration.days(30) },
        { id: 'abort-multipart', abortIncompleteMultipartUploadAfter: cdk.Duration.days(1) },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const logsBucket = new s3.Bucket(this, 'LogsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ id: 'expire-logs', expiration: cdk.Duration.days(90) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const jobsDlq = new sqs.Queue(this, 'JobsDlq', {
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    const jobs = new sqs.Queue(this, 'JobsQueue', {
      visibilityTimeout: cdk.Duration.minutes(15),
      retentionPeriod: cdk.Duration.days(4),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      deadLetterQueue: { queue: jobsDlq, maxReceiveCount: 5 },
    });

    const runnerRepository = new ecr.Repository(this, 'RunnerRepository', {
      repositoryName: 'syncbay-runner',
      imageScanOnPush: true,
      lifecycleRules: [{ maxImageCount: 10, description: 'Keep newest 10 runner images' }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const alarmTopic = new sns.Topic(this, 'AlarmTopic', { displayName: 'Syncbay alarms' });

    const cronLogGroup = new logs.LogGroup(this, 'CronLogGroup', {
      logGroupName: '/aws/lambda/syncbay-cron',
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // The handler only calls the Vercel control plane. CRON_SECRET is injected
    // at deploy time from SSM/Secrets Manager by the operator; no secret value
    // is committed or synthesized into the template.
    const cron = new lambda.Function(this, 'CronFunction', {
      functionName: 'syncbay-cron',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      timeout: cdk.Duration.seconds(60),
      memorySize: 128,
      logGroup: cronLogGroup,
      environment: {
        CRON_ORIGIN: 'https://www.syncbay.app',
        CRON_SECRET_PARAMETER: '/syncbay/production/CRON_SECRET',
      },
      code: lambda.Code.fromInline(`
const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
const ssm = new SSMClient({});
let cachedSecret;
async function secret() {
  if (!cachedSecret) {
    const out = await ssm.send(new GetParameterCommand({
      Name: process.env.CRON_SECRET_PARAMETER, WithDecryption: true,
    }));
    cachedSecret = out.Parameter.Value;
  }
  return cachedSecret;
}
exports.handler = async (event) => {
  const path = event.path === '/api/cron/sweep' ? event.path : '/api/cron/tick';
  const response = await fetch(new URL(path, process.env.CRON_ORIGIN), {
    headers: { Authorization: 'Bearer ' + await secret() },
    signal: AbortSignal.timeout(55000),
  });
  console.log(JSON.stringify({ path, status: response.status }));
  if (!response.ok) throw new Error('Cron HTTP ' + response.status);
  return { statusCode: response.status };
};`),
    });
    new ssm.StringParameter(this, 'CronSecretParameterName', {
      parameterName: '/syncbay/production/CRON_SECRET_NAME',
      stringValue: 'Set /syncbay/production/CRON_SECRET as SecureString out of band',
      tier: ssm.ParameterTier.STANDARD,
    });
    cron.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ssm:GetParameter'],
      resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter/syncbay/production/CRON_SECRET`],
    }));
    artifacts.grantReadWrite(cron);
    jobs.grantSendMessages(cron);

    new events.Rule(this, 'CronTickRule', {
      schedule: events.Schedule.rate(cdk.Duration.minutes(1)),
      targets: [new targets.LambdaFunction(cron, {
        event: events.RuleTargetInput.fromObject({ path: '/api/cron/tick' }),
      })],
    });
    new events.Rule(this, 'CronSweepRule', {
      schedule: events.Schedule.rate(cdk.Duration.minutes(15)),
      targets: [new targets.LambdaFunction(cron, {
        event: events.RuleTargetInput.fromObject({ path: '/api/cron/sweep' }),
      })],
    });

    new cloudwatch.Alarm(this, 'CronErrorsAlarm', {
      metric: cron.metricErrors({ period: cdk.Duration.minutes(5) }),
      threshold: 3,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction({ bind: () => ({ alarmActionArn: alarmTopic.topicArn }) });
    new cloudwatch.Alarm(this, 'JobsDlqAlarm', {
      metric: jobsDlq.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction({ bind: () => ({ alarmActionArn: alarmTopic.topicArn }) });

    // GitHub OIDC: no long-lived AWS keys in GitHub Actions.
    const githubProvider = new iam.OpenIdConnectProvider(this, 'GitHubOidcProvider', {
      url: 'https://token.actions.githubusercontent.com',
      clientIds: ['sts.amazonaws.com'],
    });
    const githubTrust = (subject: string) => new iam.WebIdentityPrincipal(
      githubProvider.openIdConnectProviderArn,
      {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': subject,
        },
      },
    );

    const cdkDiffRole = new iam.Role(this, 'GitHubCdkDiffRole', {
      roleName: 'syncbay-github-cdk-diff',
      assumedBy: githubTrust('repo:H410M-H/syncbay:pull_request'),
      description: 'Read-only CDK diff for Syncbay pull requests',
      maxSessionDuration: cdk.Duration.hours(1),
    });
    cdkDiffRole.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName('ReadOnlyAccess'));

    const runnerImageRole = new iam.Role(this, 'GitHubRunnerImageRole', {
      roleName: 'syncbay-github-runner-image',
      assumedBy: githubTrust('repo:H410M-H/syncbay:ref:refs/heads/main'),
      description: 'Push Syncbay runner images to ECR from main',
      maxSessionDuration: cdk.Duration.hours(1),
    });
    runnerRepository.grantPullPush(runnerImageRole);
    runnerImageRole.addToPolicy(new iam.PolicyStatement({
      actions: ['ecr:GetAuthorizationToken'],
      resources: ['*'],
    }));

    const deployRole = new iam.Role(this, 'GitHubDeployRole', {
      roleName: 'syncbay-github-deploy',
      assumedBy: githubTrust('repo:H410M-H/syncbay:environment:production'),
      description: 'Deploy Syncbay free-tier CDK stack from production environment',
      maxSessionDuration: cdk.Duration.hours(1),
    });
    deployRole.addToPolicy(new iam.PolicyStatement({
      actions: [
        'cloudformation:CreateChangeSet', 'cloudformation:DescribeChangeSet',
        'cloudformation:ExecuteChangeSet', 'cloudformation:DescribeStacks',
        'cloudformation:DescribeStackEvents', 'cloudformation:GetTemplate',
      ],
      resources: [`arn:aws:cloudformation:${this.region}:${this.account}:stack/SyncbayFreeTier/*`],
    }));

    new cdk.CfnOutput(this, 'ArtifactsBucketName', { value: artifacts.bucketName });
    new cdk.CfnOutput(this, 'LogsBucketName', { value: logsBucket.bucketName });
    new cdk.CfnOutput(this, 'JobsQueueUrl', { value: jobs.queueUrl });
    new cdk.CfnOutput(this, 'JobsDlqUrl', { value: jobsDlq.queueUrl });
    new cdk.CfnOutput(this, 'RunnerEcrUri', { value: runnerRepository.repositoryUri });
    new cdk.CfnOutput(this, 'GitHubCdkDiffRoleArn', { value: cdkDiffRole.roleArn });
    new cdk.CfnOutput(this, 'GitHubRunnerImageRoleArn', { value: runnerImageRole.roleArn });
    new cdk.CfnOutput(this, 'GitHubDeployRoleArn', { value: deployRole.roleArn });
    new cdk.CfnOutput(this, 'AlarmTopicArn', { value: alarmTopic.topicArn });

    cdk.Tags.of(this).add('Component', 'free-tier-foundation');
    cdk.Tags.of(this).add('CostGuard', 'free-tier-first');
  }
}
