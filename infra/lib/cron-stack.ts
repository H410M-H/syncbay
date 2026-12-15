import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

export class CronStack extends cdk.Stack {
  public readonly cronLambda: lambda.IFunction;
  public readonly cronRole: iam.IRole;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Import existing cron Lambda (nodejs22.x, 300s timeout)
    // This Lambda is invoked by EventBridge Scheduler every 1min (tick) and 15min (sweep)
    // It calls https://syncbay.app/api/cron/tick|sweep with Bearer CRON_SECRET
    this.cronLambda = lambda.Function.fromFunctionArn(
      this, 'SyncbayCronFn',
      `arn:aws:lambda:us-east-1:654574824569:function:syncbay-cron`
    );

    // Import existing execution role
    this.cronRole = iam.Role.fromRoleName(
      this, 'CronLambdaRole', 'syncbay-cron-lambda-role'
    );

    // Document the EventBridge Scheduler schedules as CDK outputs
    // Schedules: syncbay-cron-tick (rate(1 minute)) → /api/cron/tick
    //            syncbay-cron-sweep (rate(15 minutes)) → /api/cron/sweep
    new cdk.CfnOutput(this, 'CronFunctionArn', {
      value: this.cronLambda.functionArn,
      description: 'Syncbay cron Lambda ARN',
      exportName: 'syncbay-cron-arn',
    });

    new cdk.CfnOutput(this, 'CronRoleArn', {
      value: this.cronRole.roleArn,
      description: 'Syncbay cron Lambda execution role ARN',
      exportName: 'syncbay-cron-role-arn',
    });

    // Note: ADOT layer attached for X-Ray tracing
    // Layer: aws-otel-nodejs-amd64-ver-1-18-1:3
    new cdk.CfnOutput(this, 'CronAdotNote', {
      value: 'arn:aws:lambda:us-east-1:901920570463:layer:aws-otel-nodejs-amd64-ver-1-18-1:3',
      description: 'ADOT layer version attached to the cron Lambda',
    });

    cdk.Tags.of(this).add('Project', 'syncbay');
    cdk.Tags.of(this).add('Component', 'cron');
    cdk.Tags.of(this).add('Environment', 'production');
  }
}
