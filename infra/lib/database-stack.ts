import * as cdk from 'aws-cdk-lib';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

export class DatabaseStack extends cdk.Stack {
  public readonly cluster: rds.IDatabaseCluster;
  public readonly dbSecret: secretsmanager.ISecret;
  public readonly securityGroup: ec2.ISecurityGroup;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Import existing Aurora Serverless v2 cluster (brownfield adoption)
    // Cluster: syncbay-db, aurora-postgresql 16.8, min 0.5 ACU, max 4 ACU
    this.cluster = rds.DatabaseCluster.fromDatabaseClusterAttributes(this, 'SyncbayDb', {
      clusterIdentifier: 'syncbay-db',
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_16_6,
      }),
    });

    // Import existing security group
    this.securityGroup = ec2.SecurityGroup.fromSecurityGroupId(
      this, 'DbSecurityGroup', 'sg-0ed7c805c46314c1b'
    );

    // Import existing RDS-managed secret
    this.dbSecret = secretsmanager.Secret.fromSecretNameV2(
      this, 'DbSecret',
      'rds!cluster-b459a7bb-bd46-49b3-b2db-ca98348577aa'
    );

    // Outputs for reference — hardcoded because fromLookup/fromClusterArn can't resolve endpoint
    new cdk.CfnOutput(this, 'ClusterEndpoint', {
      value: 'syncbay-db.cluster-c25uyqguoatx.us-east-1.rds.amazonaws.com',
      description: 'Aurora Serverless v2 writer endpoint',
      exportName: 'syncbay-db-endpoint',
    });

    new cdk.CfnOutput(this, 'ClusterPort', {
      value: '5432',
      description: 'Aurora cluster port',
      exportName: 'syncbay-db-port',
    });

    new cdk.CfnOutput(this, 'DbSecretArn', {
      value: this.dbSecret.secretArn,
      description: 'ARN of the Aurora Secrets Manager secret',
      exportName: 'syncbay-db-secret-arn',
    });

    // Tag all resources for cost allocation
    cdk.Tags.of(this).add('Project', 'syncbay');
    cdk.Tags.of(this).add('Component', 'database');
    cdk.Tags.of(this).add('Environment', 'production');
  }
}
