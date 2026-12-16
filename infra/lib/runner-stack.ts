import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as autoscaling from 'aws-cdk-lib/aws-autoscaling';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';

/**
 * ECS EC2 runner stack for Syncbay.
 *
 * Uses host-network mode + Docker-socket mount.  Fargate is not suitable
 * because the runner manages long-lived customer containers and needs
 * privileged access to the Docker daemon.
 *
 * Migration checklist (from deploy/aws/runner/README.md):
 *   1. Fill the placeholder Secrets Manager values from /etc/syncbay/env on EC2.
 *   2. Build & push the runner image (see deploy/aws/runner/README.md).
 *   3. Deploy this stack (`cd infra && cdk deploy SyncbayRunner`).
 *   4. Update Cloudflare DNS: runner.syncbay.app → ALB DNS name (Proxied: OFF).
 *   5. Update Amplify env RUNNER_URL and RUNNER_WEBHOOK_SECRET, then redeploy control plane.
 *   6. Run acceptance tests per the runbook before decommissioning the bare EC2.
 */
export class RunnerStack extends cdk.Stack {
  public readonly cluster: ecs.Cluster;
  public readonly alb: elbv2.ApplicationLoadBalancer;
  public readonly repository: ecr.IRepository;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ── Existing resources ────────────────────────────────────────────────────

    const vpc = ec2.Vpc.fromLookup(this, 'DefaultVpc', { isDefault: true });

    // ECR repository created by CLI; imported here for reference
    this.repository = ecr.Repository.fromRepositoryName(
      this, 'RunnerRepo', 'syncbay-runner'
    );

    const runnerSecret = secretsmanager.Secret.fromSecretNameV2(
      this, 'RunnerSecret', 'syncbay/runner/RUNNER_SECRET'
    );
    const cfTunnelToken = secretsmanager.Secret.fromSecretNameV2(
      this, 'CfTunnelToken', 'syncbay/runner/CLOUDFLARE_TUNNEL_TOKEN'
    );

    const executionRole = iam.Role.fromRoleName(
      this, 'ExecutionRole', 'syncbay-runner-execution'
    );
    const taskRole = iam.Role.fromRoleName(
      this, 'TaskRole', 'syncbay-runner-task'
    );

    // ── Security groups ───────────────────────────────────────────────────────

    const albSg = new ec2.SecurityGroup(this, 'AlbSg', {
      vpc,
      description: 'syncbay-runner ALB — allow HTTPS from internet',
      allowAllOutbound: true,
    });
    albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS from internet');
    albSg.addIngressRule(ec2.Peer.anyIpv6(), ec2.Port.tcp(443), 'HTTPS from internet (IPv6)');

    const ec2Sg = new ec2.SecurityGroup(this, 'RunnerEc2Sg', {
      vpc,
      description: 'syncbay-runner EC2 — allow port 8080 from ALB only',
      allowAllOutbound: true,
    });
    ec2Sg.addIngressRule(albSg, ec2.Port.tcp(8080), 'runner daemon from ALB');

    // ── ACM certificate (DNS validation — add CNAME in Cloudflare manually) ──

    const cert = new acm.Certificate(this, 'RunnerCert', {
      domainName: 'runner.syncbay.app',
      validation: acm.CertificateValidation.fromDns(),
    });

    // ── Application Load Balancer ─────────────────────────────────────────────

    this.alb = new elbv2.ApplicationLoadBalancer(this, 'RunnerAlb', {
      vpc,
      internetFacing: true,
      securityGroup: albSg,
      loadBalancerName: 'syncbay-runner-alb',
    });

    const targetGroup = new elbv2.ApplicationTargetGroup(this, 'RunnerTg', {
      vpc,
      port: 8080,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.INSTANCE,
      healthCheck: {
        path: '/health',
        interval: cdk.Duration.seconds(30),
        healthyHttpCodes: '200',
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    });

    this.alb.addListener('HttpsListener', {
      port: 443,
      certificates: [cert],
      defaultTargetGroups: [targetGroup],
    });

    // Redirect HTTP → HTTPS
    this.alb.addListener('HttpRedirect', {
      port: 80,
      defaultAction: elbv2.ListenerAction.redirect({
        protocol: 'HTTPS',
        port: '443',
        permanent: true,
      }),
    });

    // ── ECS Cluster with EC2 capacity ─────────────────────────────────────────

    this.cluster = new ecs.Cluster(this, 'RunnerCluster', {
      clusterName: 'syncbay-runners',
      vpc,
    });

    const asg = new autoscaling.AutoScalingGroup(this, 'RunnerAsg', {
      vpc,
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.LARGE),
      machineImage: ecs.EcsOptimizedImage.amazonLinux2023(),
      minCapacity: 1,
      maxCapacity: 1,
      desiredCapacity: 1,
      securityGroup: ec2Sg,
      associatePublicIpAddress: true,
      // 50 GB root EBS for Docker images, plus 20 GB extra for runner state
      blockDevices: [
        {
          deviceName: '/dev/xvda',
          volume: autoscaling.BlockDeviceVolume.ebs(50, {
            encrypted: true,
            volumeType: autoscaling.EbsDeviceVolumeType.GP3,
          }),
        },
        {
          deviceName: '/dev/xvdb',
          volume: autoscaling.BlockDeviceVolume.ebs(20, {
            encrypted: true,
            volumeType: autoscaling.EbsDeviceVolumeType.GP3,
          }),
        },
      ],
      // Mount the second EBS at /var/lib/syncbay-runner on first boot
      userData: (() => {
        const ud = ec2.UserData.forLinux();
        ud.addCommands(
          'mkfs.xfs /dev/xvdb || true',
          'mkdir -p /var/lib/syncbay-runner',
          'mount /dev/xvdb /var/lib/syncbay-runner',
          'echo "/dev/xvdb /var/lib/syncbay-runner xfs defaults,nofail 0 2" >> /etc/fstab',
        );
        return ud;
      })(),
    });

    const capacityProvider = new ecs.AsgCapacityProvider(this, 'RunnerCapacityProvider', {
      autoScalingGroup: asg,
      enableManagedTerminationProtection: false,
    });
    this.cluster.addAsgCapacityProvider(capacityProvider);

    // ── CloudWatch Logs group ─────────────────────────────────────────────────

    const logGroup = new logs.LogGroup(this, 'RunnerLogs', {
      logGroupName: '/ecs/syncbay-runner',
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // ── ECS Task Definition ───────────────────────────────────────────────────

    const taskDef = new ecs.Ec2TaskDefinition(this, 'RunnerTaskDef', {
      family: 'syncbay-runner',
      networkMode: ecs.NetworkMode.HOST,
      executionRole,
      taskRole,
    });

    // Docker socket (read-write)
    taskDef.addVolume({ name: 'docker-socket', host: { sourcePath: '/var/run/docker.sock' } });
    // Runner state directory (persistent EBS)
    taskDef.addVolume({ name: 'runner-state', host: { sourcePath: '/var/lib/syncbay-runner' } });
    // Workspace under runner state
    taskDef.addVolume({ name: 'runner-workspace', host: { sourcePath: '/var/lib/syncbay-runner/workspace' } });

    const container = taskDef.addContainer('runner', {
      image: ecs.ContainerImage.fromEcrRepository(this.repository, 'latest'),
      essential: true,
      privileged: true,
      stopTimeout: cdk.Duration.seconds(120),
      memoryLimitMiB: 4096,
      cpu: 2048,
      environment: {
        NODE_ENV: 'production',
        RUNNER_HOST: '0.0.0.0',
        RUNNER_PORT: '8080',
        RUNNER_DB_MODE: 'docker',
        RUNNER_AUTO_UPDATE: 'false',
        RUNNER_STATE_DIR: '/var/lib/syncbay-runner',
        WORKSPACE_DIR: '/var/lib/syncbay-runner/workspace',
        // Tunnel driver: set to 'local' since EC2 has a public IP via ALB.
        // Switch to 'cloudflare' when CLOUDFLARE_TUNNEL_TOKEN is filled in
        // Secrets Manager and *.syncbay.app traffic should route through the tunnel.
        TUNNEL_DRIVER: 'local',
        TUNNEL_INGRESS_URL: 'http://127.0.0.1:8080',
      },
      secrets: {
        RUNNER_SECRET: ecs.Secret.fromSecretsManager(runnerSecret),
        CLOUDFLARE_TUNNEL_TOKEN: ecs.Secret.fromSecretsManager(cfTunnelToken),
      },
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'runner',
      }),
      healthCheck: {
        command: ['CMD-SHELL', 'curl -fsS http://127.0.0.1:8080/health || exit 1'],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        retries: 3,
        startPeriod: cdk.Duration.seconds(45),
      },
    });

    container.addMountPoints(
      { containerPath: '/var/run/docker.sock', sourceVolume: 'docker-socket', readOnly: false },
      { containerPath: '/var/lib/syncbay-runner', sourceVolume: 'runner-state', readOnly: false },
      { containerPath: '/var/lib/syncbay-runner/workspace', sourceVolume: 'runner-workspace', readOnly: false },
    );

    // ── ECS Service ───────────────────────────────────────────────────────────

    const service = new ecs.Ec2Service(this, 'RunnerService', {
      cluster: this.cluster,
      taskDefinition: taskDef,
      desiredCount: 1,
      serviceName: 'syncbay-runner',
      capacityProviderStrategies: [
        { capacityProvider: capacityProvider.capacityProviderName, weight: 1 },
      ],
      enableExecuteCommand: true,
    });

    // Wire ECS service to ALB target group
    service.attachToApplicationTargetGroup(targetGroup);

    // ── Outputs ───────────────────────────────────────────────────────────────

    new cdk.CfnOutput(this, 'AlbDnsName', {
      value: this.alb.loadBalancerDnsName,
      description: 'Point runner.syncbay.app CNAME (Proxied: OFF) at this ALB DNS name',
      exportName: 'syncbay-runner-alb-dns',
    });

    new cdk.CfnOutput(this, 'ClusterName', {
      value: this.cluster.clusterName,
      exportName: 'syncbay-runner-cluster',
    });

    new cdk.CfnOutput(this, 'RepositoryUri', {
      value: this.repository.repositoryUri,
      exportName: 'syncbay-runner-ecr-uri',
    });

    new cdk.CfnOutput(this, 'RunnerSecretArn', {
      value: runnerSecret.secretArn,
      description: 'Fill PLACEHOLDER with real RUNNER_SECRET before first deploy',
      exportName: 'syncbay-runner-secret-arn',
    });

    cdk.Tags.of(this).add('Project', 'syncbay');
    cdk.Tags.of(this).add('Component', 'runner');
    cdk.Tags.of(this).add('Environment', 'production');
  }
}
