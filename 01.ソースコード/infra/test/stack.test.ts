import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import cdkJson from '../cdk.json' with { type: 'json' };
import { createStack } from '../lib/stack.ts';

interface Resource {
  Type: string;
  Properties: Record<string, any>;
  DeletionPolicy?: string;
}

let template: Template;
let resources: Record<string, Resource>;
beforeAll(() => {
  template = Template.fromStack(createStack(new App({ context: cdkJson.context })));
  resources = template.toJSON().Resources;
}, 60_000);

const ofType = (type: string) => Object.values(resources).filter((r) => r.Type === type);

describe('IT-10 設定', () => {
  it('Function URLはIAM認証だけ', () => {
    template.allResourcesProperties('AWS::Lambda::Url', { AuthType: 'AWS_IAM' });
    template.resourceCountIs('AWS::Lambda::Url', 1);
  });

  it('Lambdaの上限と再試行', () => {
    template.resourceCountIs('AWS::Lambda::Function', 2); // CDKが補助のLambdaを足していない
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'todo-app-api',
      PackageType: 'Image',
      Architectures: ['x86_64'],
      MemorySize: 512,
      Timeout: 10,
      ReservedConcurrentExecutions: 5,
      Environment: {
        Variables: {
          TABLE_NAME: Match.anyValue(),
          PORT: '8080',
          ENABLE_DEBUG_ERROR: { Ref: 'EnableDebugError' },
          AWS_LWA_READINESS_CHECK_PATH: '/healthz',
        },
      },
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'todo-app-notify',
      Runtime: 'nodejs24.x',
      Architectures: ['x86_64'],
      MemorySize: 256,
      Timeout: 30,
      ReservedConcurrentExecutions: 1,
    });
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', { MaximumRetryAttempts: 0 });
    template.hasParameter('EnableDebugError', { Default: 'false' });
  });

  it('ログは14日', () => {
    template.resourceCountIs('AWS::Logs::LogGroup', 2);
    template.allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 14 });
    template.hasResourceProperties('AWS::Logs::SubscriptionFilter', { FilterPattern: '{ $.level = "error" }' });
  });

  it('テーブルとログは、スタックと一緒に削除される', () => {
    for (const type of ['AWS::DynamoDB::Table', 'AWS::Logs::LogGroup']) {
      expect(ofType(type).map((r) => r.DeletionPolicy)).toEqual(['Delete', 'Delete']);
    }
    for (const r of Object.values(resources)) expect(r.DeletionPolicy).not.toBe('Retain');
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
  });

  it('アラームは4つ。アプリの異常は通知Lambda、通知の失敗はSNS', () => {
    const alarms = ofType('AWS::CloudWatch::Alarm').map(({ Properties: p }) => [
      p.AlarmName,
      p.MetricName,
      p.Statistic,
      p.Period,
      p.Threshold,
      p.TreatMissingData,
      p.AlarmActions.map((a: any) => (a.Ref ? 'sns' : 'lambda')),
    ]);
    const common = ['Sum', 60, 1, 'notBreaching'];
    expect(alarms.sort()).toEqual([
      ['todo-app-app-failure', 'Errors', ...common, ['lambda']],
      ['todo-app-app-throttle', 'Throttles', ...common, ['lambda']],
      ['todo-app-notify-dropped', 'AsyncEventsDropped', ...common, ['sns']],
      ['todo-app-notify-failure', 'Errors', ...common, ['sns']],
    ]);
  });

  it('予算の金額、割合、宛先', () => {
    const budgets = ofType('AWS::Budgets::Budget').map(({ Properties: p }) => ({
      name: p.Budget.BudgetName,
      unit: p.Budget.TimeUnit,
      limit: p.Budget.BudgetLimit,
      filter: p.Budget.CostFilters,
      alerts: p.NotificationsWithSubscribers.map((n: any) => `${n.Notification.NotificationType} ${n.Notification.Threshold}`),
      to: new Set(p.NotificationsWithSubscribers.flatMap((n: any) => n.Subscribers.map((s: any) => s.Address.Ref))),
    }));
    const filter = { TagKeyValue: ['user:Project$todo-app'] };
    const to = new Set(['NotifyEmail']);
    expect(budgets.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'todo-app-daily', unit: 'DAILY', limit: { Amount: 0.5, Unit: 'USD' }, filter, alerts: ['ACTUAL 100'], to },
      {
        name: 'todo-app-monthly',
        unit: 'MONTHLY',
        limit: { Amount: 5, Unit: 'USD' },
        filter,
        alerts: ['ACTUAL 50', 'ACTUAL 80', 'ACTUAL 100', 'FORECASTED 100'],
        to,
      },
    ]);
  });

  it('共通のタグ', () => {
    for (const type of ['AWS::Lambda::Function', 'AWS::DynamoDB::Table', 'AWS::Logs::LogGroup', 'AWS::IAM::Role', 'AWS::SNS::Topic', 'AWS::CloudWatch::Alarm']) {
      template.allResourcesProperties(type, { Tags: Match.arrayWith([{ Key: 'Project', Value: 'todo-app' }]) });
    }
  });

  it('メールアドレスと本人のARNは、値を隠す', () => {
    for (const name of ['NotifyEmail', 'OperatorRoleArn']) {
      template.hasParameter(name, { NoEcho: true, Default: Match.absent() });
    }
  });

  it('本人のARNは、IAMユーザーとロールだけを受け付ける', () => {
    const pattern = new RegExp(template.toJSON().Parameters.OperatorRoleArn.AllowedPattern);
    const iam = 'arn:aws:iam::000000000000';
    for (const arn of [`${iam}:user/name@example.com`, `${iam}:role/name`, `${iam}:role/path/name`]) {
      expect(arn).toMatch(pattern);
    }
    for (const arn of ['*', `${iam}:root`, `${iam}:group/name`, `${iam}:user/`, 'arn:aws:sts::000000000000:assumed-role/name/session']) {
      expect(arn).not.toMatch(pattern);
    }
  });
});

describe('IT-11 権限', () => {
  // {"Fn::GetAtt":["Todos1234ABCD","Arn"]} → Todos、文字列の結合 → 末尾の名前
  const resourceName = (r: any): string => {
    if (r['Fn::GetAtt']) return r['Fn::GetAtt'][0].replace(/[0-9A-F]{8}$/, '');
    if (r.Ref) return r.Ref;
    return String(r['Fn::Join'][1].at(-1)).replace(/^.*?:parameter/, '');
  };
  const list = (v: unknown) => (Array.isArray(v) ? v : [v]);

  it('ロールの権限が設計書の表と完全に一致する', () => {
    const actual: Record<string, string[]> = {};
    for (const { Properties: p } of ofType('AWS::IAM::Policy')) {
      const role = p.Roles[0].Ref.replace(/[0-9A-F]{8}$/, '');
      for (const s of p.PolicyDocument.Statement) {
        expect(s.Effect).toBe('Allow');
        for (const a of list(s.Action)) {
          for (const r of list(s.Resource)) (actual[role] ??= []).push(`${a} ${resourceName(r)}`);
        }
      }
    }
    for (const v of Object.values(actual)) v.sort();
    const on = (service: string, actionList: string[], targets: string[]) =>
      targets.flatMap((t) => actionList.map((a) => `${service}:${a} ${t}`));
    expect(actual).toEqual({
      ApiRole: [
        ...on('dynamodb', ['PutItem', 'Scan', 'UpdateItem', 'DeleteItem'], ['Todos']),
        ...on('logs', ['CreateLogStream', 'PutLogEvents'], ['ApiLogs']),
      ].sort(),
      NotifyRole: [
        ...on('dynamodb', ['GetItem', 'PutItem', 'UpdateItem'], ['Notices']),
        ...on('logs', ['CreateLogStream', 'PutLogEvents'], ['NotifyLogs']),
        'ssm:GetParameter /todo-app/claude-routine',
      ].sort(),
      ClaudeReadOnly: [
        ...on('cloudformation', ['DescribeStacks', 'DescribeStackEvents', 'DescribeStackResources', 'GetTemplate'], ['AWS::StackId']),
        ...on('lambda', ['GetFunctionConfiguration', 'GetFunctionConcurrency', 'GetPolicy'], ['Api', 'Notify']),
        ...on('logs', ['DescribeLogStreams', 'FilterLogEvents', 'GetLogEvents'], ['ApiLogs', 'NotifyLogs']),
        ...on('cloudwatch', ['DescribeAlarms'], ['appfailure', 'appthrottle', 'notifyfailure', 'notifydropped']),
      ].sort(),
    });
  });

  it('管理ポリシーと直書きのポリシーがなく、引き受けられる相手が決まっている', () => {
    const principals = ofType('AWS::IAM::Role').map(({ Properties: p }) => {
      expect(p.ManagedPolicyArns).toBeUndefined();
      expect(p.Policies).toBeUndefined();
      return p.AssumeRolePolicyDocument.Statement.map((s: any) => s.Principal);
    });
    expect(principals).toHaveLength(3);
    expect(principals).toEqual(
      expect.arrayContaining([
        [{ Service: 'lambda.amazonaws.com' }],
        [{ Service: 'lambda.amazonaws.com' }],
        [{ AWS: { Ref: 'OperatorRoleArn' } }],
      ]),
    );
  });

  it('通知Lambdaを呼べるのは、アプリのログとアラーム2つだけ', () => {
    const permissions = ofType('AWS::Lambda::Permission').map(({ Properties: p }) => {
      expect(p.Action).toBe('lambda:InvokeFunction');
      return `${p.Principal} ${resourceName(p.SourceArn)} ${p.SourceAccount ? 'account' : ''}`.trim();
    });
    expect(permissions.sort()).toEqual([
      'lambda.alarms.cloudwatch.amazonaws.com appfailure account',
      'lambda.alarms.cloudwatch.amazonaws.com appthrottle account',
      'logs.amazonaws.com ApiLogs',
    ]);
  });

  it('SNSに送れるのは、通知のアラーム2つだけ', () => {
    const statements = ofType('AWS::SNS::TopicPolicy').flatMap((r) => r.Properties.PolicyDocument.Statement);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({
      Action: 'sns:Publish',
      Principal: { Service: 'cloudwatch.amazonaws.com' },
      Condition: { StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } } },
    });
    expect(statements[0].Condition.ArnEquals['aws:SourceArn'].map(resourceName).sort()).toEqual([
      'notifydropped',
      'notifyfailure',
    ]);
  });
});
