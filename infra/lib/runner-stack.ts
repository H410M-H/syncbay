import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ga from 'aws-cdk-lib/aws-globalaccelerator';
import * as gaEndpoints from 'aws-cdk-lib/aws-globalaccelerator-endpoints';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as autoscaling from 'aws-cdk-lib/aws-autoscaling';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';

/**
 * Syncbay ECS runner stack — NLB + Global Accelerator + 2-instance HA.
 *
 * Traffic path:
 *   Client → Global Accelerator (static anycast IPs, 2 × /32)
 *          → NLB (us-east-1, TLS termination via ACM)
 *          → ECS EC2 host-network instances (port 8080, 2× across AZs)
 *
 * Benefits over previous ALB design:
 *   - Static IPs (GA): no DNS change needed on failover
 *   - NLB: lower latency, no HTTP overhead, handles long SSE streams
 *   - 2 ECS instances: active/active HA (new builds distributed; existing
 *     service state pinned per instance via runnerDriver on Deployment row)
 *   - ACM-managed cert: no self-signed cert in RUNNER_CA_CERT
 *
 * Prerequisites (SCP must allow these services):
 *   elasticloadbalancing:*
 *   globalaccelerator:*
 *
 * Migration checklist:
 *   1. Update SCP p-vrf5ypw2 to allow elasticloadbalancing:* and globalaccelerator:*.
 *   2. Build & push runner image: see deploy/aws/runner/README.md.
 *   3. `cd infra && npm ci && npx cdk deploy SyncbayRunner`
 *   4. Add the ACM certificate CNAME in Cloudflare DNS (from stack output).
 *   5. Wait for ACM cert to validate (green in AWS Console).
 *   6. Add Cloudflare DNS: runner.syncbay.app → Global Accelerator DNS name (DNS-only/grey).
 *   7. Update Amplify env: RUNNER_URL=https://runner.syncbay.app, remove RUNNER_CA_CERT, redeploy CP.
 *   8. Run acceptance tests; decommission bare EC2 i-08b817b3ecfe1c4f7 after soak.
 */
export class RunnerStack extends cdk.Stack {
  public readonly cluster: ecs.Cluster;
  public readonly nlb: elbv2.NetworkLoadBalancer;
  public readonly accelerator: ga.Accelerator;
  public readonly repository: ecr.IRepository;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ── Existing resources ────────────────────────────────────────────────────

    // fromVpcAttributes explicitly marks subnets as PUBLIC so ASG can use associatePublicIpAddress
    const vpc = ec2.Vpc.fromVpcAttributes(this, 'DefaultVpc', {
      vpcId: 'vpc-0e64711d1189d8589',
      availabilityZones: ['us-east-1a', 'us-east-1b', 'us-east-1c', 'us-east-1d', 'us-east-1e', 'us-east-1f'],
      publicSubnetIds: [
        'subnet-00c0b0214fd2fed54',  // us-east-1a
        'subnet-0f59b009503e8b129',  // us-east-1b
        'subnet-0d5e54d30579e6748',  // us-east-1c
        'subnet-0e0a80dac9156894d',  // us-east-1e
        'subnet-04e0271bb5072dad3',  // us-east-1d (us-east-1c in AZ notation)
        'subnet-093b0ff9f86b38aa9',  // us-east-1f
      ],
    });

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

    // ── ACM certificate (DNS validation — add CNAME in Cloudflare) ───────────
    // NLB handles TLS termination: control plane gets a valid AWS-managed cert,
    // no self-signed cert or RUNNER_CA_CERT needed.

    const cert = new acm.Certificate(this, 'RunnerCert', {
      domainName: 'runner.syncbay.app',
      validation: acm.CertificateValidation.fromDns(),
    });

    // ── Security group for ECS EC2 instances ─────────────────────────────────
    // NLB does not have its own SG; source is the NLB's private IPs (VPC CIDR)
    // and the Global Accelerator health-check range (NLB forwards from VPC).

    const ec2Sg = new ec2.SecurityGroup(this, 'RunnerEc2Sg', {
      vpc,
      description: 'syncbay-runner EC2 — port 8080 from VPC (NLB internal), 22 for ops',
      allowAllOutbound: true,
    });
    ec2Sg.addIngressRule(ec2.Peer.ipv4('172.31.0.0/16'), ec2.Port.tcp(8080), 'runner daemon from NLB (default VPC CIDR)');
    ec2Sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(22), 'SSH for ops');
    // Customer container ports (Cloudflare Tunnel ingress)
    ec2Sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcpRange(10000, 60000), 'customer app ports via CF tunnel');

    // ── Network Load Balancer ─────────────────────────────────────────────────

    this.nlb = new elbv2.NetworkLoadBalancer(this, 'RunnerNlb', {
      vpc,
      internetFacing: true,
      loadBalancerName: 'syncbay-runner-nlb',
      crossZoneEnabled: true,
    });

    const targetGroup = new elbv2.NetworkTargetGroup(this, 'RunnerTg', {
      vpc,
      port: 8080,
      protocol: elbv2.Protocol.TCP,
      targetType: elbv2.TargetType.INSTANCE,
      healthCheck: {
        protocol: elbv2.Protocol.HTTP,
        path: '/health',
        interval: cdk.Duration.seconds(30),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
      // Preserve client IP so the runner can log real IPs
      preserveClientIp: false,
      // Deregistration delay: short so a stopped ECS task is quickly removed
      deregistrationDelay: cdk.Duration.seconds(30),
    });

    // TLS listener: NLB decrypts with ACM cert, forwards plain HTTP to port 8080
    this.nlb.addListener('TlsListener', {
      port: 443,
      protocol: elbv2.Protocol.TLS,
      certificates: [cert],
      defaultTargetGroups: [targetGroup],
      sslPolicy: elbv2.SslPolicy.TLS13_RES,
    });

    // ── ECS Cluster with 2 EC2 instances (multi-AZ) ───────────────────────────

    this.cluster = new ecs.Cluster(this, 'RunnerCluster', {
      clusterName: 'syncbay-runners',
      vpc,
    });

    const asg = new autoscaling.AutoScalingGroup(this, 'RunnerAsg', {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.LARGE),
      machineImage: ecs.EcsOptimizedImage.amazonLinux2023(),
      minCapacity: 2,
      maxCapacity: 4,
      desiredCapacity: 2,
      securityGroup: ec2Sg,
      associatePublicIpAddress: true,
      blockDevices: [
        {
          deviceName: '/dev/xvda',
          volume: autoscaling.BlockDeviceVolume.ebs(60, {
            encrypted: true,
            volumeType: autoscaling.EbsDeviceVolumeType.GP3,
            iops: 3000,
          }),
        },
        {
          deviceName: '/dev/xvdb',
          volume: autoscaling.BlockDeviceVolume.ebs(30, {
            encrypted: true,
            volumeType: autoscaling.EbsDeviceVolumeType.GP3,
          }),
        },
      ],
      userData: (() => {
        const ud = ec2.UserData.forLinux();
        ud.addCommands(
          'mkfs.xfs /dev/xvdb || true',
          'mkdir -p /var/lib/syncbay-runner',
          'mount /dev/xvdb /var/lib/syncbay-runner',
          'echo "/dev/xvdb /var/lib/syncbay-runner xfs defaults,nofail 0 2" >> /etc/fstab',
          'mkdir -p /var/lib/syncbay-runner/workspace /var/lib/syncbay-runner/launch-specs /var/lib/syncbay-runner/build-cache',
        );
        return ud;
      })(),
    });

    const capacityProvider = new ecs.AsgCapacityProvider(this, 'RunnerCapacityProvider', {
      autoScalingGroup: asg,
      enableManagedTerminationProtection: false,
    });
    this.cluster.addAsgCapacityProvider(capacityProvider);

    // ── CloudWatch Logs ───────────────────────────────────────────────────────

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

    taskDef.addVolume({ name: 'docker-socket', host: { sourcePath: '/var/run/docker.sock' } });
    taskDef.addVolume({ name: 'runner-state', host: { sourcePath: '/var/lib/syncbay-runner' } });
    taskDef.addVolume({ name: 'runner-workspace', host: { sourcePath: '/var/lib/syncbay-runner/workspace' } });

    const container = taskDef.addContainer('runner', {
      image: ecs.ContainerImage.fromEcrRepository(this.repository, 'latest'),
      essential: true,
      privileged: true,
      stopTimeout: cdk.Duration.seconds(120),
      memoryLimitMiB: 4096,
      cpu: 2048,
      portMappings: [{ containerPort: 8080, hostPort: 8080, protocol: ecs.Protocol.TCP }],
      environment: {
        NODE_ENV: 'production',
        RUNNER_HOST: '0.0.0.0',
        RUNNER_PORT: '8080',
        RUNNER_DB_MODE: 'docker',
        RUNNER_AUTO_UPDATE: 'false',
        RUNNER_STATE_DIR: '/var/lib/syncbay-runner',
        WORKSPACE_DIR: '/var/lib/syncbay-runner/workspace',
        TUNNEL_DRIVER: 'cloudflare',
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
        startPeriod: cdk.Duration.seconds(60),
      },
    });

    container.addMountPoints(
      { containerPath: '/var/run/docker.sock', sourceVolume: 'docker-socket', readOnly: false },
      { containerPath: '/var/lib/syncbay-runner', sourceVolume: 'runner-state', readOnly: false },
      { containerPath: '/var/lib/syncbay-runner/workspace', sourceVolume: 'runner-workspace', readOnly: false },
    );

    // ── ECS Service (2 tasks, one per AZ) ─────────────────────────────────────

    const service = new ecs.Ec2Service(this, 'RunnerService', {
      cluster: this.cluster,
      taskDefinition: taskDef,
      desiredCount: 2,
      serviceName: 'syncbay-runner',
      capacityProviderStrategies: [
        { capacityProvider: capacityProvider.capacityProviderName, weight: 1 },
      ],
      enableExecuteCommand: true,
      // Spread tasks across AZs for HA
      placementStrategies: [
        ecs.PlacementStrategy.spreadAcrossInstances(),
      ],
    });

    service.attachToNetworkTargetGroup(targetGroup);

    // ── Global Accelerator ────────────────────────────────────────────────────
    // Provides 2 static anycast IPs routed via AWS backbone. runner.syncbay.app
    // should CNAME to accelerator.dns (or A records to the static IPs).

    this.accelerator = new ga.Accelerator(this, 'RunnerAccelerator', {
      acceleratorName: 'syncbay-runner',
      enabled: true,
    });

    const gaListener = new ga.Listener(this, 'RunnerGaListener', {
      accelerator: this.accelerator,
      portRanges: [{ fromPort: 443, toPort: 443 }],
      protocol: ga.ConnectionProtocol.TCP,
      clientAffinity: ga.ClientAffinity.SOURCE_IP,
    });

    new ga.EndpointGroup(this, 'RunnerGaEndpointGroup', {
      listener: gaListener,
      region: this.region,
      endpoints: [
        new gaEndpoints.NetworkLoadBalancerEndpoint(this.nlb, {
          weight: 100,
          preserveClientIp: false,
        }),
      ],
      healthCheckInterval: cdk.Duration.seconds(30),
      healthCheckProtocol: ga.HealthCheckProtocol.TCP,
      healthCheckPort: 443,
      trafficDialPercentage: 100,
    });

    // ── Outputs ───────────────────────────────────────────────────────────────

    new cdk.CfnOutput(this, 'GlobalAcceleratorDns', {
      value: this.accelerator.dnsName,
      description: 'Set runner.syncbay.app CNAME (DNS-only/grey) to this value',
      exportName: 'syncbay-runner-ga-dns',
    });

    new cdk.CfnOutput(this, 'GlobalAcceleratorIps', {
      value: cdk.Fn.join(', ', this.accelerator.ipv4Addresses ?? []),
      description: 'Static anycast IPs — alternative A records for runner.syncbay.app',
      exportName: 'syncbay-runner-ga-ips',
    });

    new cdk.CfnOutput(this, 'NlbDnsName', {
      value: this.nlb.loadBalancerDnsName,
      description: 'NLB DNS (internal; use GA DNS for public access)',
      exportName: 'syncbay-runner-nlb-dns',
    });

    new cdk.CfnOutput(this, 'AcmCertArn', {
      value: cert.certificateArn,
      description: 'Add the CNAME from ACM Console to Cloudflare DNS to validate',
      exportName: 'syncbay-runner-cert-arn',
    });

    new cdk.CfnOutput(this, 'ClusterName', {
      value: this.cluster.clusterName,
      exportName: 'syncbay-runner-cluster',
    });

    new cdk.CfnOutput(this, 'RepositoryUri', {
      value: this.repository.repositoryUri,
      exportName: 'syncbay-runner-ecr-uri',
    });

    cdk.Tags.of(this).add('Project', 'syncbay');
    cdk.Tags.of(this).add('Component', 'runner');
    cdk.Tags.of(this).add('Environment', 'production');
  }
}
