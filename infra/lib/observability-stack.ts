import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatch_actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sns_subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';

export interface ObservabilityProps extends cdk.StackProps {
  cronLambda: lambda.IFunction;
  alertEmail?: string;
}

export class ObservabilityStack extends cdk.Stack {
  public readonly alarmTopic: sns.Topic;

  constructor(scope: Construct, id: string, props: ObservabilityProps) {
    super(scope, id, props);

    // SNS topic for all infrastructure alarms
    this.alarmTopic = new sns.Topic(this, 'AlarmTopic', {
      topicName: 'syncbay-alarms',
      displayName: 'Syncbay Infrastructure Alarms',
    });

    // Optional: subscribe an email to receive alarm notifications
    if (props.alertEmail) {
      this.alarmTopic.addSubscription(
        new sns_subscriptions.EmailSubscription(props.alertEmail)
      );
    }

    // ── Cron Lambda Alarms ────────────────────────────────────────────────────

    const cronErrorAlarm = new cloudwatch.Alarm(this, 'CronErrors', {
      alarmName: 'syncbay-cron-errors',
      metric: props.cronLambda.metricErrors({
        period: cdk.Duration.minutes(5),
        statistic: 'Sum',
      }),
      threshold: 3,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Cron Lambda errors ≥ 3 in a 5-minute window',
    });
    cronErrorAlarm.addAlarmAction(new cloudwatch_actions.SnsAction(this.alarmTopic));
    cronErrorAlarm.addOkAction(new cloudwatch_actions.SnsAction(this.alarmTopic));

    const cronDurationAlarm = new cloudwatch.Alarm(this, 'CronDuration', {
      alarmName: 'syncbay-cron-duration',
      metric: props.cronLambda.metricDuration({
        period: cdk.Duration.minutes(5),
        statistic: 'p95',
      }),
      threshold: 25_000, // 25 seconds (function timeout is 300s)
      evaluationPeriods: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Cron p95 duration > 25s over two consecutive 5-min windows',
    });
    cronDurationAlarm.addAlarmAction(new cloudwatch_actions.SnsAction(this.alarmTopic));

    const cronThrottleAlarm = new cloudwatch.Alarm(this, 'CronThrottles', {
      alarmName: 'syncbay-cron-throttles',
      metric: props.cronLambda.metricThrottles({
        period: cdk.Duration.minutes(5),
        statistic: 'Sum',
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Cron Lambda throttled (concurrency limit reached)',
    });
    cronThrottleAlarm.addAlarmAction(new cloudwatch_actions.SnsAction(this.alarmTopic));

    // ── Composite health alarm ─────────────────────────────────────────────

    const cronHealthAlarm = new cloudwatch.CompositeAlarm(this, 'CronHealth', {
      compositeAlarmName: 'syncbay-cron-health',
      alarmRule: cloudwatch.AlarmRule.anyOf(
        cloudwatch.AlarmRule.fromAlarm(cronErrorAlarm, cloudwatch.AlarmState.ALARM),
        cloudwatch.AlarmRule.fromAlarm(cronThrottleAlarm, cloudwatch.AlarmState.ALARM),
      ),
      alarmDescription: 'Composite: cron errors OR throttles triggered',
    });
    cronHealthAlarm.addAlarmAction(new cloudwatch_actions.SnsAction(this.alarmTopic));

    // ── Dashboard ─────────────────────────────────────────────────────────

    new cloudwatch.Dashboard(this, 'SyncbayDashboard', {
      dashboardName: 'syncbay-infrastructure',
      widgets: [
        [
          new cloudwatch.GraphWidget({
            title: 'Cron Lambda — Invocations & Errors',
            left: [
              props.cronLambda.metricInvocations({ period: cdk.Duration.minutes(5) }),
              props.cronLambda.metricErrors({ period: cdk.Duration.minutes(5) }),
            ],
            width: 12,
          }),
          new cloudwatch.GraphWidget({
            title: 'Cron Lambda — Duration (p50/p95/p99)',
            left: [
              props.cronLambda.metricDuration({ period: cdk.Duration.minutes(5), statistic: 'p50', label: 'p50' }),
              props.cronLambda.metricDuration({ period: cdk.Duration.minutes(5), statistic: 'p95', label: 'p95' }),
              props.cronLambda.metricDuration({ period: cdk.Duration.minutes(5), statistic: 'p99', label: 'p99' }),
            ],
            width: 12,
          }),
        ],
        [
          new cloudwatch.AlarmStatusWidget({
            title: 'Alarm Status',
            alarms: [cronErrorAlarm, cronDurationAlarm, cronThrottleAlarm],
            width: 24,
          }),
        ],
      ],
    });

    // Outputs
    new cdk.CfnOutput(this, 'AlarmTopicArn', {
      value: this.alarmTopic.topicArn,
      description: 'SNS topic for Syncbay infrastructure alarms',
      exportName: 'syncbay-alarm-topic-arn',
    });

    cdk.Tags.of(this).add('Project', 'syncbay');
    cdk.Tags.of(this).add('Component', 'observability');
    cdk.Tags.of(this).add('Environment', 'production');
  }
}
