import { join } from 'node:path';
import * as cdk from 'aws-cdk-lib';
import {
  aws_budgets as budgets,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as actions,
  aws_dynamodb as dynamodb,
  aws_ecr_assets as assets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  aws_logs_destinations as destinations,
  aws_sns as sns,
} from 'aws-cdk-lib';

const PROJECT = 'todo-app';
const ROUTINE_PARAM = `/${PROJECT}/claude-routine`;
const APP_DIR = join(import.meta.dirname, '../../app');
const NOTIFY_ENTRY = join(import.meta.dirname, '../notify/handler.ts');

export function createStack(app: cdk.App): cdk.Stack {
  const stack = new cdk.Stack(app, PROJECT, {
    env: { region: 'ap-northeast-1' },
    // 共用のECRとS3の中で、この仕組みのものを見分ける
    synthesizer: new cdk.DefaultStackSynthesizer({
      dockerTagPrefix: `${PROJECT}-`,
      bucketPrefix: `${PROJECT}/`,
    }),
  });
  cdk.Tags.of(stack).add('Project', PROJECT);

  // メールアドレスとARNは、テンプレートと画面に出さない
  const email = new cdk.CfnParameter(stack, 'NotifyEmail', { noEcho: true, minLength: 3 });
  // 本人のIAMユーザーかロール。一時的な認証情報（assumed-role）の形は受け付けない
  const operator = new cdk.CfnParameter(stack, 'OperatorRoleArn', {
    noEcho: true,
    allowedPattern: '^arn:aws:iam::[0-9]{12}:(role|user)/.+$',
  });
  const debugError = new cdk.CfnParameter(stack, 'EnableDebugError', {
    default: 'false',
    allowedValues: ['true', 'false'],
  });

  const todos = createTable(stack, 'Todos', 'id');
  const notices = createTable(stack, 'Notices', 'pk', 'expiresAt');

  // アプリ
  const api = createRole(stack, 'Api', `${PROJECT}-api`);
  const apiFunction = new lambda.DockerImageFunction(stack, 'Api', {
    functionName: api.functionName,
    role: api.role,
    logGroup: api.logGroup,
    code: lambda.DockerImageCode.fromImageAsset(APP_DIR, { platform: assets.Platform.LINUX_AMD64 }),
    architecture: lambda.Architecture.X86_64,
    memorySize: 512,
    timeout: cdk.Duration.seconds(10),
    reservedConcurrentExecutions: 5,
    environment: {
      TABLE_NAME: todos.tableName,
      PORT: '8080',
      ENABLE_DEBUG_ERROR: debugError.valueAsString,
      AWS_LWA_READINESS_CHECK_PATH: '/healthz',
    },
  });
  allow(
    api.role,
    ['dynamodb:PutItem', 'dynamodb:Scan', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem'],
    [todos.tableArn],
  );
  const url = apiFunction.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });
  new cdk.CfnOutput(stack, 'ApiUrl', { value: url.url });

  // 通知
  const notify = createRole(stack, 'Notify', `${PROJECT}-notify`);
  const notifyFunction = new nodejs.NodejsFunction(stack, 'Notify', {
    functionName: notify.functionName,
    role: notify.role,
    logGroup: notify.logGroup,
    entry: NOTIFY_ENTRY,
    runtime: lambda.Runtime.NODEJS_24_X,
    architecture: lambda.Architecture.X86_64,
    memorySize: 256,
    timeout: cdk.Duration.seconds(30),
    reservedConcurrentExecutions: 1,
    retryAttempts: 0,
    environment: { NOTICE_TABLE: notices.tableName, ROUTINE_PARAM },
    bundling: {
      format: nodejs.OutputFormat.ESM,
      target: 'node24',
      externalModules: [], // SDKも含め、実行環境の更新に影響されないようにする
      banner: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);",
    },
  });
  allow(notify.role, ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'], [notices.tableArn]);
  allow(
    notify.role,
    ['ssm:GetParameter'],
    [stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: ROUTINE_PARAM.slice(1) })],
  );
  api.logGroup.addSubscriptionFilter('Errors', {
    destination: new destinations.LambdaDestination(notifyFunction),
    filterPattern: logs.FilterPattern.literal('{ $.level = "error" }'),
  });

  // アラーム。アプリの異常は通知Lambdaへ、通知の失敗はメールへ
  const metric = { period: cdk.Duration.minutes(1), statistic: 'Sum' };
  const appAlarms = [
    createAlarm(stack, 'app-failure', apiFunction.metricErrors(metric)),
    createAlarm(stack, 'app-throttle', apiFunction.metricThrottles(metric)),
  ];
  const notifyAlarms = [
    createAlarm(stack, 'notify-failure', notifyFunction.metricErrors(metric)),
    createAlarm(stack, 'notify-dropped', notifyFunction.metric('AsyncEventsDropped', metric)),
  ];
  const topic = new sns.Topic(stack, 'NotifyFailure');
  new sns.CfnSubscription(stack, 'NotifyFailureMail', {
    topicArn: topic.topicArn,
    protocol: 'email',
    endpoint: email.valueAsString,
  });
  for (const alarm of appAlarms) {
    // 指定しないと、2つ目のアラームで許可の名前が重複する
    alarm.addAlarmAction(new actions.LambdaAction(notifyFunction, { useUniquePermissionId: true }));
  }
  for (const alarm of notifyAlarms) alarm.addAlarmAction(new actions.SnsAction(topic));
  topic.addToResourcePolicy(
    new iam.PolicyStatement({
      principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
      actions: ['sns:Publish'],
      resources: [topic.topicArn],
      conditions: {
        StringEquals: { 'aws:SourceAccount': stack.account },
        ArnEquals: { 'aws:SourceArn': notifyAlarms.map((a) => a.alarmArn) },
      },
    }),
  );

  // ローカルのClaude Code用。データと秘密情報は読めない
  const readOnly = new iam.Role(stack, 'ClaudeReadOnly', {
    roleName: `${PROJECT}-claude-readonly`,
    assumedBy: new iam.ArnPrincipal(operator.valueAsString),
    maxSessionDuration: cdk.Duration.hours(1),
  });
  allow(
    readOnly,
    [
      'cloudformation:DescribeStacks',
      'cloudformation:DescribeStackEvents',
      'cloudformation:DescribeStackResources',
      'cloudformation:GetTemplate',
    ],
    [stack.stackId],
  );
  allow(
    readOnly,
    ['lambda:GetFunctionConfiguration', 'lambda:GetFunctionConcurrency', 'lambda:GetPolicy'],
    [apiFunction.functionArn, notifyFunction.functionArn],
  );
  allow(
    readOnly,
    ['logs:DescribeLogStreams', 'logs:FilterLogEvents', 'logs:GetLogEvents'],
    [api.logGroup.logGroupArn, notify.logGroup.logGroupArn],
  );
  allow(
    readOnly,
    ['cloudwatch:DescribeAlarms'],
    [...appAlarms, ...notifyAlarms].map((a) => a.alarmArn),
  );

  createBudget(stack, 'MONTHLY', 5, email.valueAsString, [
    ['ACTUAL', 50],
    ['ACTUAL', 80],
    ['ACTUAL', 100],
    ['FORECASTED', 100],
  ]);
  createBudget(stack, 'DAILY', 0.5, email.valueAsString, [['ACTUAL', 100]]);

  return stack;
}

function createTable(stack: cdk.Stack, id: string, key: string, ttl?: string): dynamodb.Table {
  return new dynamodb.Table(stack, id, {
    partitionKey: { name: key, type: dynamodb.AttributeType.STRING },
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    timeToLiveAttribute: ttl,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });
}

// CDKに任せると対象の広い管理ポリシーが付くため、ロールを自分で定義する
function createRole(stack: cdk.Stack, id: string, functionName: string) {
  const logGroup = new logs.LogGroup(stack, `${id}Logs`, {
    logGroupName: `/aws/lambda/${functionName}`,
    retention: logs.RetentionDays.TWO_WEEKS,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });
  const role = new iam.Role(stack, `${id}Role`, { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });
  allow(role, ['logs:CreateLogStream', 'logs:PutLogEvents'], [logGroup.logGroupArn]);
  return { functionName, logGroup, role };
}

function allow(role: iam.Role, actionList: string[], resources: string[]): void {
  role.addToPrincipalPolicy(new iam.PolicyStatement({ actions: actionList, resources }));
}

function createAlarm(stack: cdk.Stack, name: string, metric: cloudwatch.Metric): cloudwatch.Alarm {
  return new cloudwatch.Alarm(stack, name, {
    alarmName: `${PROJECT}-${name}`,
    metric,
    threshold: 1,
    evaluationPeriods: 1,
    comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  });
}

function createBudget(
  stack: cdk.Stack,
  timeUnit: 'MONTHLY' | 'DAILY',
  amount: number,
  email: string,
  alerts: ['ACTUAL' | 'FORECASTED', number][],
): void {
  new budgets.CfnBudget(stack, `${timeUnit}Budget`, {
    budget: {
      budgetName: `${PROJECT}-${timeUnit.toLowerCase()}`,
      budgetType: 'COST',
      timeUnit,
      budgetLimit: { amount, unit: 'USD' },
      costFilters: { TagKeyValue: [`user:Project$${PROJECT}`] },
    },
    notificationsWithSubscribers: alerts.map(([notificationType, threshold]) => ({
      notification: { notificationType, threshold, comparisonOperator: 'GREATER_THAN' },
      subscribers: [{ subscriptionType: 'EMAIL', address: email }],
    })),
  });
}
